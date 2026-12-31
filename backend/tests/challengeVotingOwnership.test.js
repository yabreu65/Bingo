jest.mock('../models/Room', () => ({ findOne: jest.fn() }));
jest.mock('../models/Player', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Game', () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn()
}));
jest.mock('../models/Vote', () => ({ findById: jest.fn() }));
jest.mock('../services/votingService', () => ({
  hasVoted: jest.fn(),
  submitVote: jest.fn(),
  createVoting: jest.fn(),
  completeVoting: jest.fn(),
  getSpecialRankings: jest.fn(),
  getGameVotings: jest.fn()
}));
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), logGameEvent: jest.fn() }));
jest.mock('../socket/utils/roomTimer', () => ({ clearAllRoomTimers: jest.fn(), ensureWatchdog: jest.fn() }));
jest.mock('../socket/handlers/gameHandlers', () => ({
  immediateNextNumber: jest.fn().mockResolvedValue(undefined),
  scheduleRoomInterval: jest.fn().mockResolvedValue(undefined)
}));

const Room = require('../models/Room');
const Player = require('../models/Player');
const Game = require('../models/Game');
const Vote = require('../models/Vote');
const votingService = require('../services/votingService');
const gameHandlers = require('../socket/handlers/gameHandlers');
const {
  registerChallengeHandlers,
  handleChallengeAnswer,
  handleChallengeComplete,
  handleKaraokeVideoEnd
} = require('../socket/handlers/challengeHandlers');
const {
  castVote,
  startVoting,
  endVoting,
  getSpecialRankings,
  getGameVotings
} = require('../socket/handlers/votingHandlers');
const { handleCastTiebreakVote } = require('../socket/handlers/bingoHandlers');

const makeSocket = (overrides = {}) => ({
  id: 'socket-a',
  roomCode: 'ROOMA1',
  playerId: 'player-a',
  emit: jest.fn(),
  on: jest.fn(),
  ...overrides
});
const makeIO = () => {
  const emit = jest.fn();
  return {
    io: {
      to: jest.fn(() => ({ emit })),
      in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([]) }))
    },
    emit
  };
};

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('challenge and voting socket identity', () => {
  test('rejects another player’s challenge answer and completion', async () => {
    const socket = makeSocket({ playerId: 'player-attacker' });
    const { io, emit } = makeIO();

    await handleChallengeAnswer(io, socket)({
      roomCode: 'ROOMA1', playerId: 'player-victim', challengeId: 'challenge-a', answer: 'yes'
    });
    await handleChallengeComplete(io, socket)({
      roomCode: 'ROOMA1', playerId: 'player-victim', challengeId: 'challenge-a', type: 'dance'
    });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(io.to).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(Room.findOne).not.toHaveBeenCalled();
  });

  test('rejects a stale digital player from answering trivia before broadcasting or scheduling game changes', async () => {
    jest.useFakeTimers();
    const socket = makeSocket({ id: 'socket-old' });
    const { io, emit } = makeIO();

    registerChallengeHandlers(io, socket);
    const triviaAnswered = socket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1];
    await triviaAnswered({ roomCode: 'ROOMA1', playerId: 'player-a', answer: 2, correct: 2 });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(io.to).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('rejects uncredentialed voting start/end requests before changing voting state', async () => {
    const room = { _id: 'room-a', code: 'ROOMA1', hostCapabilityHash: 'stored-hash', players: [] };
    const roomQuery = {
      select: jest.fn(() => roomQuery),
      populate: jest.fn().mockResolvedValue(room)
    };
    Room.findOne.mockReturnValue(roomQuery);
    const socket = makeSocket({ playerId: 'player-attacker' });
    const { io } = makeIO();

    await startVoting(io, socket, {
      roomCode: room.code,
      challengeType: 'dance',
      performerId: 'player-a',
      performerName: 'Player A'
    });
    await endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a' });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'INSUFFICIENT_PERMISSIONS' })
    }));
    expect(Game.findOne).not.toHaveBeenCalled();
    expect(votingService.createVoting).not.toHaveBeenCalled();
    expect(votingService.completeVoting).not.toHaveBeenCalled();
  });

  test('rejects challenge answer and completion events from a non-performer', async () => {
    const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a' };
    const player = { _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true };
    const game = { activeChallenge: { type: 'dance', player: 'player-victim' } };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    const socket = makeSocket({ playerId: player._id });
    const { io } = makeIO();

    await handleChallengeAnswer(io, socket)({
      roomCode: room.code, playerId: player._id, challengeId: 'challenge-a', answer: 'yes'
    });
    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: player._id, challengeId: 'challenge-a', type: 'dance'
    });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(io.to).not.toHaveBeenCalled();
  });

  test('preserves challenge answer and completion events for the active performer', async () => {
    const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a' };
    const player = { _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true };
    const game = { activeChallenge: { type: 'dance', player: player._id } };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();

    await handleChallengeAnswer(io, socket)({
      roomCode: room.code, playerId: player._id, challengeId: 'challenge-a', answer: 'yes'
    });
    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: player._id, challengeId: 'challenge-a', type: 'dance'
    });

    expect(emit).toHaveBeenCalledWith('challenge-result', expect.objectContaining({
      playerId: player._id, challengeId: 'challenge-a'
    }));
    expect(socket.emit).not.toHaveBeenCalledWith('error', expect.any(Object));
  });

  test('does not let a non-performer complete another player’s trivia challenge', async () => {
    jest.useFakeTimers();
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      manualPlayers: []
    };
    const player = {
      _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true
    };
    const game = {
      activeChallenge: {
        type: 'trivia', player: 'player-victim',
        data: { question: 'Question?', options: ['A', 'B'], correct: 1 }
      }
    };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();
    registerChallengeHandlers(io, socket);
    const triviaAnswered = socket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1];

    await triviaAnswered({ roomCode: room.code, playerId: player._id, answer: 1, correct: 1 });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(io.to).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('uses the stored trivia answer instead of a client-supplied correct value', async () => {
    jest.useFakeTimers();
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      manualPlayers: []
    };
    const player = {
      _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true
    };
    const game = {
      _id: 'game-a',
      activeChallenge: {
        id: 'trivia-a', type: 'trivia', player: player._id, responses: [],
        data: { question: 'Question?', options: ['A', 'B'], correct: 1 }
      }
    };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    Game.findOneAndUpdate.mockResolvedValue({ activeChallenge: game.activeChallenge });
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();
    registerChallengeHandlers(io, socket);
    const triviaAnswered = socket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1];

    await triviaAnswered({ roomCode: room.code, playerId: player._id, answer: 1, correct: 0 });

    expect(emit).toHaveBeenCalledWith('trivia-answered', {
      playerId: player._id, answer: 1
    });
    expect(emit).not.toHaveBeenCalledWith('trivia-answered', expect.objectContaining({
      correct: expect.anything(), isCorrect: expect.anything()
    }));
    expect(socket.emit).toHaveBeenCalledWith('trivia-result', expect.objectContaining({
      playerId: player._id, answer: 1, correct: 1, isCorrect: true
    }));
  });

  test.each([[1, true], [0, false]])('broadcasts the validated trivia result immediately for answer %s', async (answer, isCorrect) => {
    jest.useFakeTimers();
    const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', manualPlayers: [], save: jest.fn() };
    const player = { _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true };
    const challenge = { id: 'trivia-a', type: 'trivia', player: player._id, responses: [],
      data: { question: 'Question?', options: ['A', 'B'], correct: 1 } };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue({ _id: 'game-a', activeChallenge: challenge, save: jest.fn() });
    Game.findOneAndUpdate.mockResolvedValue({ activeChallenge: challenge });
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();
    registerChallengeHandlers(io, socket);
    await socket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1]({
      roomCode: room.code, playerId: player._id, answer
    });
    expect(emit).toHaveBeenCalledWith('trivia-result-public', expect.objectContaining({
      challengeId: challenge.id, playerId: player._id, answer, isCorrect, correct: 1
    }));
    expect(emit.mock.calls.filter(([event]) => event === 'trivia-result-public')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(3000);
    expect(emit.mock.calls.filter(([event]) => event === 'trivia-result-public')).toHaveLength(1);
    expect(emit).toHaveBeenCalledWith('challenge-complete', expect.any(Object));
  });

  test('does not award trivia points when another request already claimed the response', async () => {
    jest.useFakeTimers();
    const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', manualPlayers: [] };
    const player = { _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true };
    const challenge = {
      id: 'trivia-a', type: 'trivia', player: player._id, startTime: new Date(),
      data: { question: 'Question?', options: ['A', 'B'], correct: 1 }, responses: []
    };
    const game = { _id: 'game-a', activeChallenge: challenge, save: jest.fn() };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    Game.findOneAndUpdate.mockResolvedValue(null);
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();
    registerChallengeHandlers(io, socket);
    const triviaAnswered = socket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1];

    await triviaAnswered({ roomCode: room.code, playerId: player._id, answer: 1 });

    expect(Game.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: game._id,
        'activeChallenge.id': challenge.id,
        'activeChallenge.responses.playerId': { $ne: player._id }
      }),
      expect.any(Object),
      { new: true }
    );
    expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('error', { message: 'Ya respondiste este desafío' });
    expect(emit).not.toHaveBeenCalled();
    expect(game.save).not.toHaveBeenCalled();
  });

  test('evaluates riddles server-side without broadcasting the accepted answers', async () => {
    Game.findOneAndUpdate.mockResolvedValue({ _id: 'game-a', activeChallenge: null });
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      save: jest.fn().mockResolvedValue(undefined)
    };
    const player = {
      _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true
    };
    const game = {
      activeChallenge: {
        id: 'riddle-a', type: 'riddle', player: player._id,
        data: { prompt: '¿Qué tiene hojas y no es árbol?', answers: ['libro'], options: ['árbol', 'libro', 'nube'] },
        responses: []
      },
      save: jest.fn().mockResolvedValue(undefined)
    };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(player);
    Game.findById.mockResolvedValue(game);
    const socket = makeSocket({ playerId: player._id });
    const { io, emit } = makeIO();

    await handleChallengeAnswer(io, socket)({
      roomCode: room.code, playerId: player._id, challengeId: 'riddle-a', answer: 1
    });

    expect(socket.emit).toHaveBeenCalledWith('challenge-result', expect.objectContaining({
      result: expect.objectContaining({ success: true, points: 30 })
    }));
    expect(emit).toHaveBeenCalledWith('challenge-result-public', expect.objectContaining({
      result: { answer: 'libro' }
    }));
    expect(emit).not.toHaveBeenCalledWith('challenge-result-public', expect.objectContaining({
      result: expect.objectContaining({ success: true })
    }));
    expect(game.save).not.toHaveBeenCalled();
  });

  test('requires every group participant before completing a group challenge', async () => {
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      save: jest.fn().mockResolvedValue(undefined)
    };
    const playerA = { _id: 'player-a', room: room._id, socketId: 'socket-a', isConnected: true };
    const game = {
      activeChallenge: {
        id: 'group-a', type: 'group', player: playerA._id,
        participants: [
          { playerId: 'player-a', playerName: 'A' },
          { playerId: 'player-b', playerName: 'B' }
        ], responses: []
      },
      save: jest.fn().mockResolvedValue(undefined)
    };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(playerA);
    Game.findById.mockResolvedValue(game);
    const socket = makeSocket({ playerId: playerA._id });
    const { io, emit } = makeIO();

    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: playerA._id, challengeId: 'group-a', type: 'group'
    });

    expect(game.activeChallenge.responses).toHaveLength(1);
    expect(game.save).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalledWith('challenge-completed', expect.anything());
  });

  test('atomically records the final group response and awards each participant once', async () => {
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      save: jest.fn().mockResolvedValue(undefined)
    };
    const playerB = { _id: 'player-b', room: room._id, socketId: 'socket-b', isConnected: true };
    const updatedGame = {
      _id: 'game-a',
      activeChallenge: {
        id: 'group-a', type: 'group', player: 'player-a',
        participants: [
          { playerId: 'player-a', playerName: 'A' },
          { playerId: 'player-b', playerName: 'B' }
        ],
        responses: [
          { playerId: 'player-a', success: true, points: 50 },
          { playerId: 'player-b', success: true, points: 50 }
        ]
      },
      save: jest.fn().mockResolvedValue(undefined)
    };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(playerB);
    Game.findById.mockResolvedValue({
      _id: 'game-a',
      activeChallenge: updatedGame.activeChallenge
    });
    Game.findOneAndUpdate.mockResolvedValue(updatedGame);
    const socket = makeSocket({ id: 'socket-b', playerId: playerB._id });
    const { io, emit } = makeIO();

    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: playerB._id, challengeId: 'group-a', type: 'group'
    });

    expect(Game.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: 'game-a',
        'activeChallenge.id': 'group-a',
        'activeChallenge.type': 'group',
        'activeChallenge.responses.playerId': { $ne: 'player-b' }
      },
      { $push: { 'activeChallenge.responses': expect.objectContaining({ playerId: 'player-b', points: 50 }) } },
      { new: true }
    );
    expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'player-a', room: room._id },
      { $inc: { 'stats.points': 50, 'stats.challengesCompleted': 1 } }
    );
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'player-b', room: room._id },
      { $inc: { 'stats.points': 50, 'stats.challengesCompleted': 1 } }
    );
    expect(updatedGame.activeChallenge).toBeNull();
    expect(updatedGame.save).not.toHaveBeenCalled();
    expect(Game.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ 'activeChallenge.id': 'group-a', 'activeChallenge.pointsAwarded': { $ne: true } }),
      expect.objectContaining({ $set: { activeChallenge: null }, $push: { gameEvents: expect.any(Object) } }),
      { new: true }
    );
    expect(emit).toHaveBeenCalledWith('challenge-completed', expect.objectContaining({
      success: true,
      result: { type: 'group', success: true, points: 50 }
    }));
  });

  test('awards a configured group score once per participant', async () => {
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a',
      save: jest.fn().mockResolvedValue(undefined)
    };
    const playerB = { _id: 'player-b', room: room._id, socketId: 'socket-b', isConnected: true };
    const activeChallenge = {
      id: 'group-configured', type: 'group', player: 'player-a', points: 100,
      participants: [
        { playerId: 'player-a', playerName: 'A' },
        { playerId: 'player-b', playerName: 'B' }
      ],
      responses: [
        { playerId: 'player-a', success: true, points: 100 },
        { playerId: 'player-b', success: true, points: 100 }
      ]
    };
    const updatedGame = { _id: 'game-a', activeChallenge, save: jest.fn().mockResolvedValue(undefined) };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(playerB);
    Game.findById.mockResolvedValue({ _id: 'game-a', activeChallenge });
    Game.findOneAndUpdate.mockResolvedValue(updatedGame);
    const socket = makeSocket({ id: 'socket-b', playerId: playerB._id });
    const { io } = makeIO();

    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: playerB._id, challengeId: activeChallenge.id, type: 'group'
    });

    expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'player-a', room: room._id },
      { $inc: { 'stats.points': 100, 'stats.challengesCompleted': 1 } }
    );
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'player-b', room: room._id },
      { $inc: { 'stats.points': 100, 'stats.challengesCompleted': 1 } }
    );
  });

  test('rejects a duplicate group response after the atomic guard loses the race', async () => {
    const room = { _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a' };
    const playerB = { _id: 'player-b', room: room._id, socketId: 'socket-b', isConnected: true };
    Room.findOne.mockResolvedValue(room);
    Player.findOne.mockResolvedValue(playerB);
    Game.findById.mockResolvedValue({
      _id: 'game-a',
      activeChallenge: {
        id: 'group-a', type: 'group', player: 'player-a',
        participants: [{ playerId: 'player-a' }, { playerId: 'player-b' }],
        responses: [{ playerId: 'player-a' }]
      }
    });
    Game.findOneAndUpdate.mockResolvedValue(null);
    const socket = makeSocket({ id: 'socket-b', playerId: playerB._id });
    const { io } = makeIO();

    await handleChallengeComplete(io, socket)({
      roomCode: room.code, playerId: playerB._id, challengeId: 'group-a', type: 'group'
    });

    expect(socket.emit).toHaveBeenCalledWith('error', {
      message: 'Ya respondiste este desafío o ya finalizó'
    });
  });

  test('rejects a host ending a voting record belonging to a different room', async () => {
    const hostCapability = 'host-secret';
    const room = {
      _id: 'room-a', code: 'ROOMA1',
      hostCapabilityHash: require('../middleware/socketAuthMiddleware')
        .createHostCapabilityHash(hostCapability, 'room-a')
    };
    Room.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(room) });
    Vote.findById.mockResolvedValue({ _id: 'vote-b', roomCode: 'ROOMB2' });
    const socket = makeSocket({ playerId: 'host-a' });
    const { io } = makeIO();

    await endVoting(io, socket, {
      roomCode: room.code, voteId: 'vote-b', hostCapability
    });

    expect(Vote.findById).toHaveBeenCalledWith('vote-b');
    expect(votingService.completeVoting).not.toHaveBeenCalled();
    expect(Game.findOne).not.toHaveBeenCalled();
    expect(io.to).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
  });

  test('awards a voting bonus only once when completion events race', async () => {
    const hostCapability = 'host-secret';
    const room = {
      _id: 'room-a', code: 'ROOMA1', host: 'host-a', currentGame: 'game-a',
      hostCapabilityHash: require('../middleware/socketAuthMiddleware')
        .createHostCapabilityHash(hostCapability, 'room-a')
    };
    const game = { _id: 'game-a', activeVoting: { voteId: 'vote-a' }, completedVotes: [] };
    const player = { _id: 'player-a', room: room._id, stats: { points: 10 } };
    const results = {
      voteId: 'vote-a', performerId: player._id, performerName: 'Player A',
      challengeType: 'dance', totalVotes: 1, averageStars: 5, bonusPoints: 5, distribution: {}
    };
    Room.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(room) });
    Vote.findById.mockResolvedValue({ _id: 'vote-a', roomCode: room.code });
    votingService.completeVoting.mockResolvedValue(results);
    const transaction = jest.spyOn(require('mongoose').connection, 'transaction')
      .mockImplementation(fn => fn({}));
    Game.findOne.mockResolvedValue(game);
    Game.findOneAndUpdate.mockResolvedValueOnce(game).mockResolvedValueOnce(null);
    jest.spyOn(Player, 'findOneAndUpdate').mockResolvedValue(player);
    const socket = makeSocket({ playerId: 'host-a' });
    const { io } = makeIO();

    await Promise.all([
      endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability }),
      endVoting(io, socket, { roomCode: room.code, voteId: 'vote-a', hostCapability })
    ]);

    expect(Game.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(Player.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: player._id, room: room._id },
      { $inc: { 'stats.points': results.bonusPoints } },
      { session: {} }
    );
    transaction.mockRestore();
  });

  test('blocks voting-stat reads for a room other than the socket-bound room', async () => {
    const roomB = { _id: 'room-b', code: 'ROOMB2' };
    const game = { _id: 'game-b' };
    const query = { sort: jest.fn().mockResolvedValue(game) };
    Room.findOne.mockResolvedValue(roomB);
    Game.findOne.mockReturnValue(query);
    votingService.getSpecialRankings.mockResolvedValue([{ playerName: 'Private B' }]);
    votingService.getGameVotings.mockResolvedValue([{ performerName: 'Private B' }]);
    const socket = makeSocket({ roomCode: 'ROOMA1' });
    const { io } = makeIO();

    await getSpecialRankings(io, socket, { roomCode: 'ROOMB2' });
    await getGameVotings(io, socket, { roomCode: 'ROOMB2' });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(socket.emit).not.toHaveBeenCalledWith('specialRankings', expect.anything());
    expect(socket.emit).not.toHaveBeenCalledWith('gameVotings', expect.anything());
    expect(Room.findOne).not.toHaveBeenCalled();
    expect(Game.findOne).not.toHaveBeenCalled();
    expect(votingService.getSpecialRankings).not.toHaveBeenCalled();
    expect(votingService.getGameVotings).not.toHaveBeenCalled();
  });

  test('preserves voting-stat reads for the socket-bound room', async () => {
    const room = { _id: 'room-a', code: 'ROOMA1' };
    const game = { _id: 'game-a' };
    const query = { sort: jest.fn().mockResolvedValue(game) };
    const rankings = [{ playerName: 'Guest A' }];
    const votings = [{ performerName: 'Guest A' }];
    Room.findOne.mockResolvedValue(room);
    Game.findOne.mockReturnValue(query);
    votingService.getSpecialRankings.mockResolvedValue(rankings);
    votingService.getGameVotings.mockResolvedValue(votings);
    const socket = makeSocket({ roomCode: room.code });
    const { io } = makeIO();

    await getSpecialRankings(io, socket, { roomCode: room.code.toLowerCase() });
    await getGameVotings(io, socket, { roomCode: room.code });

    expect(socket.emit).toHaveBeenCalledWith('specialRankings', rankings);
    expect(socket.emit).toHaveBeenCalledWith('gameVotings', { votings, total: 1 });
  });

  test('rejects spoofed regular and tie-break voter IDs before recording votes', async () => {
    const socket = makeSocket({ playerId: 'player-attacker' });
    const { io } = makeIO();

    await castVote(io, socket, {
      voteId: 'vote-a', voterId: 'player-victim', voterName: 'Victim', stars: 5
    });
    await handleCastTiebreakVote(io, socket)({
      roomCode: 'ROOMA1', voterId: 'player-victim', performerId: 'performer-a', stars: 5
    });

    expect(socket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(Vote.findById).not.toHaveBeenCalled();
    expect(votingService.hasVoted).not.toHaveBeenCalled();
    expect(votingService.submitVote).not.toHaveBeenCalled();
    expect(Room.findOne).not.toHaveBeenCalled();
    expect(Game.findById).not.toHaveBeenCalled();
  });

  test('keeps TV karaoke completion restricted to the TV socket bound to that room', async () => {
    const playerSocket = makeSocket({ roomCode: 'ROOMA1', playerId: 'player-a' });
    const { io } = makeIO();

    await handleKaraokeVideoEnd(io, playerSocket)({ roomCode: 'ROOMA1' });

    expect(playerSocket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(Room.findOne).not.toHaveBeenCalled();

    const unauthorizedTvSocket = makeSocket({
      roomCode: 'ROOMA1', playerId: 'tv-display', tvAuthorized: false
    });
    await handleKaraokeVideoEnd(io, unauthorizedTvSocket)({ roomCode: 'ROOMA1' });
    expect(unauthorizedTvSocket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(Room.findOne).not.toHaveBeenCalled();

    const tvSocket = makeSocket({ roomCode: 'ROOMA1', playerId: 'tv-display', tvAuthorized: true });
    await handleKaraokeVideoEnd(io, tvSocket)({ roomCode: 'ROOMB2' });
    expect(tvSocket.emit).toHaveBeenCalledWith('error', expect.any(Object));
    expect(Room.findOne).not.toHaveBeenCalled();
  });

  test('preserves valid TV/manual-player trivia and karaoke completion', async () => {
    const room = {
      _id: 'room-a',
      code: 'ROOMA1',
      currentGame: 'game-a',
      gameState: 'paused',
      config: {},
      manualPlayers: [{ playerId: 'manual-1', playerName: 'Paper guest' }],
      save: jest.fn().mockResolvedValue(undefined)
    };
    const game = {
      _id: 'game-a',
      activeChallenge: {
        id: 'karaoke-current', type: 'trivia', player: 'manual-1', startTime: new Date(), responses: [],
        data: { question: 'Question?', options: ['A', 'B', 'C'], correct: 2 }
      },
      save: jest.fn().mockResolvedValue(undefined)
    };
    Room.findOne.mockResolvedValue(room);
    Game.findById.mockResolvedValue(game);
    Game.findOneAndUpdate.mockResolvedValueOnce({ activeChallenge: game.activeChallenge });
    const tvSocket = makeSocket({ playerId: 'tv-display', tvAuthorized: true });
    const { io, emit } = makeIO();
    jest.useFakeTimers();

    registerChallengeHandlers(io, tvSocket);
    const triviaAnswered = tvSocket.on.mock.calls.find(([event]) => event === 'trivia-answered')[1];
    await triviaAnswered({ roomCode: 'ROOMA1', playerId: 'manual-1', answer: 2, correct: 2 });
    expect(emit).toHaveBeenCalledWith('trivia-answered', expect.objectContaining({ playerId: 'manual-1' }));

    game.activeChallenge.type = 'karaoke';
    await handleKaraokeVideoEnd(io, tvSocket)({ roomCode: 'ROOMA1', challengeId: 'karaoke-current' });
    expect(emit).toHaveBeenCalledWith('challenge-completed', {
      success: true,
      result: { points: 75 }
    });
    expect(game.save).toHaveBeenCalledTimes(1);
    expect(Player.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'manual-1', room: room._id },
      { $inc: { 'stats.points': 75, 'stats.challengesCompleted': 1 } }
    );
    expect(room.save).toHaveBeenCalledTimes(1);
    expect(gameHandlers.immediateNextNumber).toHaveBeenCalledWith(io, 'ROOMA1');
  });

  test('rejects a delayed karaoke end event from an earlier challenge', async () => {
    const room = {
      _id: 'room-a', code: 'ROOMA1', currentGame: 'game-a', config: {},
      save: jest.fn().mockResolvedValue(undefined)
    };
    const game = {
      activeChallenge: { id: 'karaoke-new', type: 'karaoke', player: 'player-a', points: 75 },
      save: jest.fn().mockResolvedValue(undefined)
    };
    Room.findOne.mockResolvedValue(room);
    Game.findById.mockResolvedValue(game);
    const tvSocket = makeSocket({ playerId: 'tv-display', tvAuthorized: true });
    const { io } = makeIO();

    await handleKaraokeVideoEnd(io, tvSocket)({ roomCode: 'ROOMA1', challengeId: 'karaoke-old' });

    expect(tvSocket.emit).toHaveBeenCalledWith('error', { message: 'El karaoke ya no está activo' });
    expect(game.activeChallenge).toEqual(expect.objectContaining({ id: 'karaoke-new' }));
    expect(game.save).not.toHaveBeenCalled();
    expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
