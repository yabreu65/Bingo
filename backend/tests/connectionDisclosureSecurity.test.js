jest.mock('../models/Room', () => ({ findOne: jest.fn() }));
jest.mock('../models/Player', () => ({ findOne: jest.fn() }));
jest.mock('../models/Game', () => ({ findById: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn() }));

const Room = require('../models/Room');
const Player = require('../models/Player');
const Game = require('../models/Game');
const { handleSyncGameState } = require('../socket/handlers/connectionHandlers');

afterEach(() => jest.clearAllMocks());

test('restores voting candidates as public identities only for the owning socket', async () => {
  const players = [
    { _id: 'player-a', name: 'Ana', secret: 'private-a' },
    { _id: 'player-b', name: 'Luis', secret: 'private-b' }
  ];
  const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', players };
  Room.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(room) });
  Player.findOne.mockResolvedValue({ ...players[0], bingoCard: { markedCells: [] } });
  Game.findById.mockResolvedValue({ tieBreakActive: true, tieBreakStatus: 'voting', tieCandidates: ['player-b', 'player-a'], tieBreakVotes: [{ voterId: 'player-b', stars: 5 }] });
  const socket = { id: 'socket-a', roomCode: room.code, playerId: 'player-a', emit: jest.fn() };
  const callback = jest.fn();
  await handleSyncGameState({}, socket)({ roomCode: room.code, playerId: 'player-a' }, callback);
  expect(callback.mock.calls[0][0].data.tieBreak.candidates).toEqual([
    { performerId: 'player-b', performerName: 'Luis' },
    { performerId: 'player-a', performerName: 'Ana' }
  ]);
  expect(JSON.stringify(callback.mock.calls)).not.toContain('private-b');
  expect(JSON.stringify(callback.mock.calls)).not.toContain('voterId');
  callback.mockClear();
  socket.emit.mockClear();
  await handleSyncGameState({}, socket)({ roomCode: room.code, playerId: 'player-b' }, callback);
  expect(callback).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
  expect(socket.emit).not.toHaveBeenCalled();
});

test('does not disclose a trivia answer in player state synchronization', async () => {
  const player = { _id: 'player-a', name: 'Guest A', bingoCard: { matrix: [[1]] } };
  const room = {
    _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', gameState: 'paused', players: [player]
  };
  const game = {
    currentNumber: 7,
    calledNumbers: [3, 7],
    activeChallenge: {
      type: 'trivia',
      player: player._id,
      data: { question: 'Question?', options: ['A', 'B'], correct: 1 }
    }
  };
  const roomQuery = { populate: jest.fn().mockResolvedValue(room) };
  Room.findOne.mockReturnValue(roomQuery);
  Player.findOne.mockResolvedValue({ ...player, room: room._id, socketId: 'socket-a', isConnected: true });
  Game.findById.mockResolvedValue(game);
  const socket = {
    id: 'socket-a', roomCode: room.code, playerId: player._id, emit: jest.fn()
  };
  const callback = jest.fn();

  await handleSyncGameState({}, socket)({ roomCode: room.code, playerId: player._id }, callback);

  expect(callback).toHaveBeenCalledWith(expect.objectContaining({
    success: true,
    data: expect.objectContaining({
      activeChallenge: expect.objectContaining({
        type: 'trivia',
        data: { question: 'Question?', options: ['A', 'B'] }
      })
    })
  }));
  expect(JSON.stringify(callback.mock.calls)).not.toContain('"correct":1');
  expect(JSON.stringify(socket.emit.mock.calls)).not.toContain('"correct":1');
});
