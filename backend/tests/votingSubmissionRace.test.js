jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const Room = require('../models/Room');
const Game = require('../models/Game');
const Player = require('../models/Player');
const Vote = require('../models/Vote');
const { castVote, endVoting } = require('../socket/handlers/votingHandlers');
const votingService = require('../services/votingService');
const { createHostCapabilityHash } = require('../middleware/socketAuthMiddleware');

jest.setTimeout(120000);
let mongo, room, game, performer, voters, vote, io, broadcast, host;
const capability = 'host-secret';

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('voting_race'));
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
afterEach(() => jest.restoreAllMocks());

beforeEach(async () => {
  await Promise.all([Room.deleteMany({}), Game.deleteMany({}), Player.deleteMany({}), Vote.deleteMany({})]);
  const hostId = new mongoose.Types.ObjectId();
  room = new Room({ code: 'RACE01', name: 'Room', host: hostId });
  room.hostCapabilityHash = createHostCapabilityHash(capability, room._id);
  await room.save();
  performer = await Player.create({ name: 'Performer', room: room._id });
  voters = await Promise.all([1, 2].map(i => Player.create({ name: `Voter ${i}`, room: room._id, socketId: `voter-${i}`, isConnected: true })));
  game = await Game.create({ room: room._id, status: 'active' });
  vote = await Vote.create({ gameId: game._id, roomCode: room.code, challengeType: 'dance', challengeText: 'Dance', performerId: performer._id, performerName: performer.name });
  game.activeVoting = { voteId: vote._id, endTime: new Date(Date.now() + 60000), totalVoters: 2, votesReceived: 0 };
  await game.save();
  room.currentGame = game._id;
  await room.save();
  broadcast = jest.fn();
  io = { to: jest.fn(() => ({ emit: broadcast })) };
  host = { id: 'host', roomCode: room.code, playerId: hostId.toString(), emit: jest.fn() };
});

const voterSocket = (player, index) => ({ id: `voter-${index}`, roomCode: room.code, playerId: player._id.toString(), emit: jest.fn() });
const cast = (socket, stars) => castVote(io, socket, { voteId: vote._id.toString(), voterId: socket.playerId, stars });
const close = () => endVoting(io, host, { roomCode: room.code, voteId: vote._id.toString(), hostCapability: capability });
const result = () => broadcast.mock.calls.filter(([name]) => name === 'votingResults');

// Hold document saves immediately before persistence, without blocking a concurrent close.
function pauseVoteSaves(count) {
  let reached;
  const ready = new Promise(resolve => { reached = resolve; });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const original = Vote.prototype.save;
  let pending = count;
  jest.spyOn(Vote.prototype, 'save').mockImplementation(async function (...args) {
    if (!this.isComplete && this.isModified('votes') && pending > 0) {
      if (--pending === 0) reached();
      await gate;
    }
    return original.apply(this, args);
  });
  return { ready, release };
}

test('closing before a pending submission persists rejects it without modifying the result', async () => {
  const socket = voterSocket(voters[0], 1);
  const barrier = pauseVoteSaves(1);
  const submitting = cast(socket, 5);
  await barrier.ready;
  await close();
  barrier.release();
  await submitting;
  const stored = await Vote.findById(vote._id);
  expect(result()).toHaveLength(1);
  expect(result()[0][1]).toEqual(expect.objectContaining({ totalVotes: 0, bonusPoints: 0 }));
  expect(stored.isComplete).toBe(true);
  expect(stored.votes).toHaveLength(0);
  expect(stored.totalVotes).toBe(0);
  expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
  expect(socket.emit).not.toHaveBeenCalledWith('voteConfirmed', expect.anything());
});

test('a vote committed before close is confirmed without restoring closed game state', async () => {
  const socket = voterSocket(voters[0], 1);
  let reached, release;
  const ready = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const submit = votingService.submitVote;
  jest.spyOn(votingService, 'submitVote').mockImplementation(async (...args) => {
    const accepted = await submit(...args);
    reached();
    await gate;
    return accepted;
  });
  const submitting = cast(socket, 5);
  await ready;
  await close();
  release();
  await submitting;
  const stored = await Vote.findById(vote._id);
  const closedGame = await Game.findById(game._id);
  expect(stored.votes).toHaveLength(1);
  expect(stored.totalVotes).toBe(1);
  expect(result()[0][1]).toEqual(expect.objectContaining({ totalVotes: 1, bonusPoints: 50 }));
  expect(closedGame.activeVoting?.voteId).toBeUndefined();
  expect(socket.emit).toHaveBeenCalledWith('voteConfirmed', expect.any(Object));
  expect((await Player.findById(performer._id)).stats.points).toBe(50);
});

test('concurrent different voters are both recorded with consistent statistics before close', async () => {
  const a = voterSocket(voters[0], 1), b = voterSocket(voters[1], 2);
  const barrier = pauseVoteSaves(2);
  const pending = Promise.all([cast(a, 5), cast(b, 3)]);
  await barrier.ready;
  barrier.release();
  await pending;
  await close();
  const stored = await Vote.findById(vote._id);
  expect(a.emit).toHaveBeenCalledWith('voteConfirmed', expect.any(Object));
  expect(b.emit).toHaveBeenCalledWith('voteConfirmed', expect.any(Object));
  expect(stored.votes).toHaveLength(2);
  expect(stored.totalVotes).toBe(2);
  expect(stored.averageStars).toBe(4);
  expect(result()[0][1]).toEqual(expect.objectContaining({ totalVotes: 2, averageStars: 4, bonusPoints: 40 }));
  expect((await Player.findById(performer._id)).stats.points).toBe(40);
});

test('concurrent duplicate submissions record only one vote', async () => {
  const a = voterSocket(voters[0], 1), b = voterSocket(voters[0], 1);
  const barrier = pauseVoteSaves(2);
  const pending = Promise.all([cast(a, 5), cast(b, 5)]);
  await barrier.ready;
  barrier.release();
  await pending;
  await close();
  const stored = await Vote.findById(vote._id);
  expect(stored.votes).toHaveLength(1);
  expect(stored.totalVotes).toBe(1);
  expect([a, b].filter(socket => socket.emit.mock.calls.some(([event]) => event === 'voteConfirmed'))).toHaveLength(1);
  expect(result()[0][1]).toEqual(expect.objectContaining({ totalVotes: 1, bonusPoints: 50 }));
});
