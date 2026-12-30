jest.mock('../models/Room', () => ({ findOne: jest.fn() }));
jest.mock('../models/Player', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Game', () => ({ findById: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../socket/handlers/gameHandlers', () => ({ immediateNextNumber: jest.fn(), scheduleRoomInterval: jest.fn() }));
jest.mock('../socket/utils/roomTimer', () => ({ ensureWatchdog: jest.fn(), getIntervalMs: jest.fn(() => 1000), createRoomInterval: jest.fn(), clearRoomInterval: jest.fn() }));
const Room = require('../models/Room');
const Player = require('../models/Player');
const Game = require('../models/Game');
const { handleChallengeAnswer, handleChallengeComplete } = require('../socket/handlers/challengeHandlers');
const { normalizeContent, contentToChallenge } = require('../utils/adminCatalog');
const { CHALLENGE_POOLS } = require('../constants');
const { selectRandomChallenge, createChallengeData } = require('../socket/utils/challengeSelector');
const { stripTriviaAnswers } = require('../utils/publicData');
const { triggerChallenge, clearChallengeTimer } = jest.requireActual('../socket/handlers/gameHandlers');
const { createRoomInterval } = require('../socket/utils/roomTimer');

describe('opciones de adivinanzas', () => {
  test('cada adivinanza incluida ofrece opciones distintas y oculta su respuesta', () => {
    for (const item of CHALLENGE_POOLS.riddle) {
      const { challenge } = selectRandomChallenge('riddle', { riddle: [item] });
      const event = createChallengeData('riddle', { _id: 'p1', name: 'Jugador' }, challenge);
      expect(event.data.options.length).toBeGreaterThanOrEqual(2);
      expect(new Set(event.data.options).size).toBe(event.data.options.length);
      expect(event.data).not.toHaveProperty('answers');
      expect(event.data).not.toHaveProperty('correct');
      expect(challenge.answers.some(answer => event.data.options.includes(answer))).toBe(true);
      const restored = stripTriviaAnswers({ type: 'riddle', data: challenge });
      expect(restored.data.options).toEqual(event.data.options);
      expect(restored.data).not.toHaveProperty('answers');
      expect(restored.data).not.toHaveProperty('correct');
    }
  });

  describe('asignación pública de retos', () => {
    let room, game, emit, io;
    const run = async (type, players, manualPlayers, usedPlayers = []) => {
      room = { code: 'ROOM', currentGame: 'game', players, manualPlayers, config: {}, gameState: 'playing', save: jest.fn() };
      game = { availablePools: require('../socket/utils/challengeSelector').initializeChallengePools(), usedPlayers, numbersSinceChallenge: 3, save: jest.fn() };
      Room.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(room) });
      Game.findById.mockResolvedValue(game);
      emit = jest.fn();
      io = { to: jest.fn(() => ({ emit })), in: jest.fn(() => ({ fetchSockets: jest.fn().mockResolvedValue([]) })) };
      await triggerChallenge(io, 'ROOM', { type });
    };
    beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
    afterEach(() => { clearChallengeTimer('ROOM'); jest.useRealTimers(); });

    test('asigna adivinanza al jugador digital aunque el manual no haya participado', async () => {
      await run('riddle', [{ _id: 'digital', name: 'Ana', cardNumber: 1, isConnected: true, socketId: 'socket-digital' }], [{ playerId: 'manual', playerName: 'Luis', cardNumber: 2 }], ['digital']);
      expect(game.activeChallenge.player).toBe('digital');
      expect(io.to).toHaveBeenCalledWith('socket-digital');
      expect(emit).toHaveBeenCalledWith('challenge-triggered', expect.objectContaining({ type: 'riddle', player: expect.objectContaining({ id: 'digital' }) }));
    });

    test('omite adivinanza sin jugador digital y reanuda el sorteo sin alterar reservas', async () => {
      await run('riddle', [], [{ playerId: 'manual', playerName: 'Luis', cardNumber: 2 }]);
      expect(game.activeChallenge).toBeUndefined();
      expect(game.numbersSinceChallenge).toBe(0);
      expect(game.lastChallengeType).toBe('riddle');
      expect(game.availablePools.riddle).toHaveLength(CHALLENGE_POOLS.riddle.length);
      expect(game.usedPlayers).toEqual([]);
      expect(game.save).toHaveBeenCalled();
      expect(createRoomInterval).toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalledWith('challenge-triggered', expect.anything());
    });

    test('omite adivinanza si el jugador conectado no tiene socket de jugador', async () => {
      await run('riddle', [{ _id: 'digital', name: 'Ana', cardNumber: 1, isConnected: true }], []);
      expect(game.activeChallenge).toBeUndefined();
      expect(game.numbersSinceChallenge).toBe(0);
      expect(createRoomInterval).toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalledWith('challenge-triggered', expect.anything());
    });

    test('mantiene al jugador manual elegible para trivia', async () => {
      await run('trivia', [], [{ playerId: 'manual', playerName: 'Luis', cardNumber: 2 }]);
      expect(game.activeChallenge).toEqual(expect.objectContaining({ type: 'trivia', player: 'manual' }));
    });
  });

  test('requiere opciones distintas con exactamente una respuesta aceptada', () => {
    const base = { statement: '¿Qué soy?', acceptedAnswers: ['reloj'] };
    expect(() => normalizeContent('riddle', base)).toThrow();
    expect(() => normalizeContent('riddle', { ...base, options: ['reloj', 'RELOJ'] })).toThrow();
    expect(() => normalizeContent('riddle', { ...base, options: ['nube', 'árbol'] })).toThrow();
    expect(normalizeContent('riddle', { ...base, options: ['nube', 'reloj'] }).options).toEqual(['nube', 'reloj']);
  });

  test('no selecciona adivinanzas antiguas sin opciones', () => {
    const old = { prompt: 'Antigua', answers: ['reloj'] };
    const pools = { riddle: [old], trivia: [{ question: 'x' }] };
    expect(selectRandomChallenge('riddle', pools).challenge).toBeNull();
    expect(pools.riddle).toEqual([old]);
    expect(old).toEqual({ prompt: 'Antigua', answers: ['reloj'] });
  });

  test('mantiene catálogo administrado y selecciona el reto válido después del antiguo', () => {
    const legacy = { kind: 'riddle', statement: 'Antigua', acceptedAnswers: ['sol'] };
    const valid = normalizeContent('riddle', { statement: '¿Qué soy?', acceptedAnswers: ['reloj'], options: ['nube', 'reloj'], points: 75, timeLimit: 45 });
    const pools = { riddle: [contentToChallenge(legacy), contentToChallenge(valid)] };
    const { challenge } = selectRandomChallenge('riddle', pools);
    expect(challenge).toEqual(expect.objectContaining({ prompt: '¿Qué soy?', answers: ['reloj'], points: 75, duration: 45 }));
    expect(challenge.options).toEqual(expect.arrayContaining(['nube', 'reloj']));
    expect(pools.riddle).toHaveLength(1);
    expect(legacy).toEqual({ kind: 'riddle', statement: 'Antigua', acceptedAnswers: ['sol'] });
  });

  test('oculta respuestas de las reservas públicas sin modificar los datos privados', () => {
    const game = { availablePools: { riddle: [{ prompt: 'P', options: ['reloj', 'nube'], answers: ['reloj'] }] } };
    const publicGame = stripTriviaAnswers(game);
    expect(publicGame.availablePools.riddle[0]).toEqual({ prompt: 'P', options: ['reloj', 'nube'] });
    expect(game.availablePools.riddle[0].answers).toEqual(['reloj']);
  });

  test('impide completar una adivinanza sin seleccionar una opción', async () => {
    jest.clearAllMocks();
    const activeChallenge = { id: 'r1', type: 'riddle', player: 'p1', data: { options: ['reloj', 'nube'], answers: ['reloj'] }, responses: [] };
    Room.findOne.mockResolvedValue({ _id: 'room', code: 'ROOM', currentGame: 'game' });
    Player.findOne.mockResolvedValue({ _id: 'p1', name: 'Ana' });
    Game.findById.mockResolvedValue({ _id: 'game', activeChallenge });
    const socket = { id: 's', roomCode: 'ROOM', playerId: 'p1', emit: jest.fn() };
    const emit = jest.fn();
    await handleChallengeComplete({ to: () => ({ emit }) }, socket)({ roomCode: 'ROOM', playerId: 'p1', challengeId: 'r1', type: 'riddle' });
    expect(socket.emit).toHaveBeenCalledWith('error', { message: 'Selecciona una opción para responder la adivinanza' });
    expect(Game.findOneAndUpdate).not.toHaveBeenCalled();
    expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
    expect(activeChallenge.responses).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  test.each([[0, true, 'reloj'], [1, false, 'nube']])('evalúa la opción %i en el servidor', async (index, success, label) => {
    const activeChallenge = { id: 'r1', type: 'riddle', player: 'p1', data: { prompt: 'P', options: ['reloj', 'nube'], answers: ['reloj'] }, responses: [] };
    Room.findOne.mockResolvedValue({ _id: 'room', code: 'ROOM', currentGame: 'game', save: jest.fn() });
    Player.findOne.mockResolvedValue({ _id: 'p1', name: 'Ana' });
    Game.findById.mockResolvedValue({ _id: 'game', activeChallenge });
    Game.findOneAndUpdate.mockResolvedValue({});
    const socket = { id: 's', roomCode: 'ROOM', playerId: 'p1', emit: jest.fn() };
    const emit = jest.fn();
    await handleChallengeAnswer({ to: () => ({ emit }) }, socket)({ roomCode: 'ROOM', playerId: 'p1', challengeId: 'r1', answer: index, correct: !success });
    expect(emit).toHaveBeenCalledWith('riddle-result-public', expect.objectContaining({ challengeId: 'r1', playerId: 'p1', playerName: 'Ana', answer: label, success, points: success ? 30 : 0 }));
  });

  test.each(['reloj', -1, 2])('rechaza entrada inválida %s sin guardar ni emitir resultado', async (answer) => {
    jest.clearAllMocks();
    const activeChallenge = { id: 'r1', type: 'riddle', player: 'p1', data: { options: ['reloj', 'nube'], answers: ['reloj'] }, responses: [] };
    Room.findOne.mockResolvedValue({ _id: 'room', code: 'ROOM', currentGame: 'game' });
    Player.findOne.mockResolvedValue({ _id: 'p1', name: 'Ana' });
    Game.findById.mockResolvedValue({ _id: 'game', activeChallenge });
    const socket = { id: 's', roomCode: 'ROOM', playerId: 'p1', emit: jest.fn() };
    const emit = jest.fn();
    await handleChallengeAnswer({ to: () => ({ emit }) }, socket)({ roomCode: 'ROOM', playerId: 'p1', challengeId: 'r1', answer });
    expect(socket.emit).toHaveBeenCalledWith('error', { message: 'La respuesta de la adivinanza es inválida' });
    expect(Game.findOneAndUpdate).not.toHaveBeenCalled();
    expect(Player.findOneAndUpdate).not.toHaveBeenCalled();
    expect(activeChallenge.responses).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });
});
