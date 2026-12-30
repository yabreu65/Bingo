jest.mock('../models/Room', () => ({ findOne: jest.fn() }));
jest.mock('../models/Game', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Player', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Vote', () => ({ findById: jest.fn() }));
jest.mock('../services/votingService', () => ({ createVoting: jest.fn(), completeVoting: jest.fn(), hasVoted: jest.fn(), submitVote: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn() }));

const mongoose = require('mongoose');
const Room = require('../models/Room');
const Game = require('../models/Game');
const Player = require('../models/Player');
const Vote = require('../models/Vote');
const service = require('../services/votingService');
const { createHostCapabilityHash } = require('../middleware/socketAuthMiddleware');
const { startVoting, endVoting, castVote } = require('../socket/handlers/votingHandlers');

let room, game, socket, io, emit, results, points;
const capability = 'host-secret';

beforeEach(() => {
  jest.useFakeTimers();
  room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', host: 'host-a',
    hostCapabilityHash: createHostCapabilityHash(capability, 'room-a'),
    players: [{ _id: 'player-a', name: 'Player A', isConnected: true }] };
  game = { _id: 'game-a', activeChallenge: { type: 'dance', player: 'player-a', text: 'Dance' },
    save: jest.fn().mockResolvedValue(undefined) };
  socket = { id: 'host-socket', roomCode: room.code, playerId: 'host-a', emit: jest.fn() };
  emit = jest.fn();
  io = { to: jest.fn(() => ({ emit })) };
  points = 0;
  results = { voteId: 'vote-a', performerId: 'player-a', performerName: 'Player A',
    challengeType: 'dance', totalVotes: 0, averageStars: 0, bonusPoints: 5, distribution: {} };
  jest.spyOn(mongoose.connection, 'transaction').mockImplementation(async fn => {
    const activeVoting = game.activeVoting && { ...game.activeVoting };
    const previousPoints = points;
    try { return await fn({}); } catch (error) {
      game.activeVoting = activeVoting;
      points = previousPoints;
      throw error;
    }
  });
  Room.findOne.mockImplementation(() => {
    const query = Promise.resolve(room);
    query.select = () => query;
    query.populate = () => query;
    return query;
  });
  Game.findOne.mockResolvedValue(game);
  Game.findOneAndUpdate.mockImplementation(async filter => {
    if (room.currentGame !== game._id || game.activeVoting?.voteId !== filter['activeVoting.voteId']) return null;
    game.activeVoting = null;
    return game;
  });
  Vote.findById.mockResolvedValue({ roomCode: room.code });
  service.createVoting.mockResolvedValue({ _id: 'vote-a' });
  service.completeVoting.mockResolvedValue(results);
  Player.findOneAndUpdate.mockImplementation(async (filter, update) => {
    points += update.$inc['stats.points'];
    return {};
  });
});

afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); jest.resetAllMocks(); });

async function start() {
  await startVoting(io, socket, { roomCode: room.code, challengeType: 'dance', performerId: 'player-a', hostCapability: capability });
}
const resultEvents = () => emit.mock.calls.filter(([event]) => event === 'votingResults');

test('completion service reads and saves the vote in the supplied transaction session', async () => {
  const session = {};
  const vote = { _id: 'vote-a', votes: [], performerId: 'player-a', calculateStats: jest.fn(),
    save: jest.fn().mockResolvedValue(undefined) };
  const query = { session: jest.fn().mockResolvedValue(vote) };
  Vote.findById.mockReturnValue(query);
  const actualService = jest.requireActual('../services/votingService');
  const completed = await actualService.completeVoting('vote-a', session);
  expect(query.session).toHaveBeenCalledWith(session);
  expect(vote.save).toHaveBeenCalledWith({ session });
  expect(vote.isComplete).toBe(true);
  expect(completed.voteId).toBe('vote-a');
});

test('publishes one result at expiry without a host request', async () => {
  await start();
  await jest.advanceTimersByTimeAsync(14999);
  expect(resultEvents()).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(1);
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(1);
});

test('manual close remains host-only and overlapping close publishes and awards once', async () => {
  await start();
  const outsider = { ...socket, playerId: 'outsider', emit: jest.fn() };
  await endVoting(io, outsider, { roomCode: room.code, voteId: 'vote-a' });
  expect(outsider.emit).toHaveBeenCalledWith('error', expect.any(Object));
  expect(resultEvents()).toHaveLength(0);
  await Promise.all([
    endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability }),
    endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability })
  ]);
  await jest.advanceTimersByTimeAsync(15000);
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(1);
});

test('a deadline overlapping a slow manual close emits only once', async () => {
  await start();
  let finish;
  service.completeVoting.mockImplementation(() => new Promise(resolve => { finish = () => resolve(results); }));
  const closing = endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability });
  for (let i = 0; i < 10 && !finish; i++) await Promise.resolve();
  expect(finish).toBeDefined();
  await jest.advanceTimersByTimeAsync(15000);
  finish();
  await closing;
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(service.completeVoting).toHaveBeenCalledTimes(1);
  expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(1);
});

test.each(['completion', 'award'])('a transient %s failure leaves manual completion retryable', async failure => {
  await start();
  if (failure === 'completion') service.completeVoting.mockRejectedValueOnce(new Error('temporary'));
  else Player.findOneAndUpdate.mockRejectedValueOnce(new Error('temporary'));
  await endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability });
  expect(socket.emit).toHaveBeenCalledWith('error', { message: 'Error finalizando votación' });
  expect(resultEvents()).toHaveLength(0);
  expect(game.activeVoting?.voteId).toBe('vote-a');
  await endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability });
  await jest.advanceTimersByTimeAsync(15000);
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(game.activeVoting).toBeNull();
  expect(points).toBe(5);
});

test('a transient deadline room lookup failure retries and publishes once', async () => {
  await start();
  Room.findOne.mockRejectedValueOnce(new Error('temporary'));
  await jest.advanceTimersByTimeAsync(15000);
  expect(resultEvents()).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(10000);
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(1);
  expect(points).toBe(5);
});

test('bounded deadline lookup failures leave manual completion available', async () => {
  await start();
  for (let i = 0; i < 4; i++) Room.findOne.mockRejectedValueOnce(new Error('temporary'));
  await jest.advanceTimersByTimeAsync(22000);
  expect(resultEvents()).toHaveLength(0);
  expect(jest.getTimerCount()).toBe(0);
  expect(game.activeVoting.voteId).toBe('vote-a');
  await endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability: capability });
  expect(resultEvents()).toEqual([['votingResults', results]]);
  expect(points).toBe(5);
});

test('a vote reaching the deadline check at expiry is rejected without changing the vote', async () => {
  await start();
  const voter = { _id: 'voter-a', name: 'Voter', isConnected: true };
  const voterSocket = { id: 'voter-socket', roomCode: room.code, playerId: voter._id, emit: jest.fn() };
  Player.findOne.mockResolvedValue(voter);
  Vote.findById.mockResolvedValue({ roomCode: room.code, performerId: 'player-a' });
  jest.setSystemTime(game.activeVoting.endTime);
  await castVote(io, voterSocket, { voteId: 'vote-a', voterId: voter._id, stars: 5 });
  expect(voterSocket.emit).toHaveBeenCalledWith('error', { message: 'La votación ya terminó' });
  expect(service.submitVote).not.toHaveBeenCalled();
  expect(resultEvents()).toHaveLength(0);
});

test('an old deadline cannot close a replacement vote', async () => {
  await start();
  game.activeVoting = { voteId: 'vote-new' };
  await jest.advanceTimersByTimeAsync(15000);
  expect(resultEvents()).toHaveLength(0);
  expect(service.completeVoting).not.toHaveBeenCalled();
  expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
});

test('an old deadline cannot complete or publish after the room is reset', async () => {
  await start();
  room.currentGame = 'game-new';
  await jest.advanceTimersByTimeAsync(15000);
  expect(resultEvents()).toHaveLength(0);
  expect(service.completeVoting).not.toHaveBeenCalled();
  expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
});
