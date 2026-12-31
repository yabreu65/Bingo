const logger = require('../../config/logger');
const Room = require('../../models/Room');
const Player = require('../../models/Player');
const Game = require('../../models/Game');
const { getChallengePoints } = require('../../utils/challengeRules');

const matchesBoundRoom = (socket, data) => {
  const requestedRoom = typeof data?.roomCode === 'string' ? data.roomCode.toUpperCase() : '';
  return !!socket.roomCode && requestedRoom === socket.roomCode.toUpperCase();
};

async function findBoundPlayer(socket, data) {
  if (!matchesBoundRoom(socket, data) || !socket.playerId || socket.playerId === 'tv-display' ||
      data?.playerId?.toString() !== socket.playerId.toString()) return null;
  const room = await Room.findOne({ code: socket.roomCode });
  if (!room) return null;
  const player = await Player.findOne({
    _id: socket.playerId,
    room: room._id,
    socketId: socket.id,
    isConnected: true
  });
  return player ? { room, player, playerId: player._id } : null;
}

async function findTriviaActor(socket, data) {
  if (socket.playerId !== 'tv-display') return findBoundPlayer(socket, data);
  if (socket.tvAuthorized !== true || !matchesBoundRoom(socket, data) || !data?.playerId) return null;
  const room = await Room.findOne({ code: socket.roomCode });
  const manualPlayer = room?.manualPlayers?.find((player) => player.playerId === data.playerId);
  return manualPlayer ? { room, playerId: manualPlayer.playerId, manualPlayer } : null;
}

async function findActiveChallengeActor(socket, data) {
  const actor = await findBoundPlayer(socket, data);
  if (!actor) return null;

  const game = await Game.findById(actor.room.currentGame);
  const activeChallenge = game?.activeChallenge;
  const challengePlayerId = activeChallenge?.player?._id || activeChallenge?.player;
  const participantIds = Array.isArray(activeChallenge?.participants)
    ? activeChallenge.participants.map(participant => participant.playerId?.toString())
    : [];
  const isParticipant = activeChallenge?.type === 'group'
    ? participantIds.includes(actor.playerId.toString())
    : challengePlayerId?.toString() === actor.playerId.toString();
  if (!activeChallenge || (!challengePlayerId && !isParticipant) || !isParticipant ||
      (data?.type && data.type !== activeChallenge.type)) return null;

  return { ...actor, game, activeChallenge };
}

async function finishChallengeUnlocked(io, actor, { result, publicResult = result, pointsPlayerIds = [], broadcastResult = true }) {
  const { room, game, activeChallenge } = actor;
  const roomCode = room.code;
  const challengeId = activeChallenge.id;
  const gameHandlers = require('./gameHandlers');

  // Claim completion in MongoDB, not from the pre-lock snapshot. A second
  // process/socket may have read the same active challenge before this lock.
  const claimed = await Game.findOneAndUpdate({
    _id: game._id || room.currentGame,
    'activeChallenge.id': challengeId,
    'activeChallenge.type': activeChallenge.type,
    'activeChallenge.pointsAwarded': { $ne: true }
  }, {
    $set: { activeChallenge: null },
    $push: { gameEvents: {
      type: 'challenge_completed', player: activeChallenge.player,
      data: { challengeId, challengeType: activeChallenge.type, result, responses: activeChallenge.responses || [] },
      timestamp: new Date()
    } }
  }, { new: true });
  if (!claimed) return false;

  activeChallenge.status = 'completed';
  activeChallenge.completedAt = new Date();
  activeChallenge.result = result;
  activeChallenge.pointsAwarded = true;
  game.gameEvents = Array.isArray(game.gameEvents) ? game.gameEvents : [];
  game.gameEvents.push({
    type: 'challenge_completed',
    player: activeChallenge.player,
    data: {
      challengeId,
      challengeType: activeChallenge.type,
      result,
      responses: activeChallenge.responses || []
    },
    timestamp: new Date()
  });
  game.activeChallenge = null;
  // The conditional update above already persisted completion and its event.
  // Do not save a stale game snapshot over a newly created challenge.

  const uniquePlayerIds = [...new Set(pointsPlayerIds.map(playerId => playerId?.toString()).filter(Boolean))];
  for (const playerId of uniquePlayerIds) {
    if (typeof Player.findOneAndUpdate !== 'function') continue;
    await Player.findOneAndUpdate(
      { _id: playerId, room: room._id },
      { $inc: { 'stats.points': result.points || 0, 'stats.challengesCompleted': 1 } }
    );
  }

  if (typeof gameHandlers.clearChallengeTimer === 'function') {
    gameHandlers.clearChallengeTimer(roomCode);
  }
  room.gameState = 'playing';
  if (typeof room.save === 'function') await room.save();

  if (broadcastResult) {
    io.to(roomCode).emit('challenge-result', {
      playerId: activeChallenge.player,
      challengeId,
      result
    });
  }
  io.to(roomCode).emit('challenge-complete', { success: true, result: publicResult });
  io.to(roomCode).emit('challenge-completed', { success: true, result: publicResult });
  io.to(roomCode).emit('game-state-changed', { state: 'playing' });

  const callNextNumber = gameHandlers.immediateNextNumberUnlocked || gameHandlers.immediateNextNumber;
  await callNextNumber(io, roomCode);
  await gameHandlers.scheduleRoomInterval(io, roomCode);
  const { ensureWatchdog } = require('../utils/roomTimer');
  ensureWatchdog(roomCode, (rc) => gameHandlers.scheduleRoomInterval(io, rc), room.config);
  return true;
}

async function finishChallenge(io, actor, options) {
  const gameHandlers = require('./gameHandlers');
  if (typeof gameHandlers.withRoomGameLock === 'function') {
    return gameHandlers.withRoomGameLock(actor.room.code, () => finishChallengeUnlocked(io, actor, options));
  }
  return finishChallengeUnlocked(io, actor, options);
}

async function appendGroupResponse(actor, response) {
  const challengeId = actor.activeChallenge.id;
  const playerId = response.playerId;

  if (actor.game._id && typeof Game.findOneAndUpdate === 'function') {
    const updatedGame = await Game.findOneAndUpdate(
      {
        _id: actor.game._id,
        'activeChallenge.id': challengeId,
        'activeChallenge.type': 'group',
        'activeChallenge.responses.playerId': { $ne: playerId }
      },
      { $push: { 'activeChallenge.responses': response } },
      { new: true }
    );

    return updatedGame
      ? { ...actor, game: updatedGame, activeChallenge: updatedGame.activeChallenge }
      : null;
  }

  const responses = Array.isArray(actor.activeChallenge.responses)
    ? actor.activeChallenge.responses
    : [];
  if (responses.some(existing => existing.playerId?.toString() === playerId.toString())) {
    return null;
  }

  actor.activeChallenge.responses = [...responses, response];
  await actor.game.save();
  return actor;
}

/**
 * Handler para responder un challenge de trivia
 */
function handleChallengeAnswer(io, socket) {
  return async (data) => {
    try {
      if ((data?.challengeId !== undefined &&
           (typeof data.challengeId !== 'string' || data.challengeId.length > 200)) ||
          (data.answer !== undefined && typeof data.answer !== 'string' && !Number.isInteger(data.answer))) {
        return socket.emit('error', { message: 'Datos de respuesta inválidos' });
      }
      const actor = await findActiveChallengeActor(socket, data);
      if (!actor) return socket.emit('error', { message: 'No tienes permisos para responder este challenge' });
      const { challengeId, answer } = data;
      const roomCode = actor.room.code;
      const playerId = actor.playerId;

      if (challengeId && actor.activeChallenge.id && challengeId !== actor.activeChallenge.id) {
        return socket.emit('error', { message: 'El desafío ya no está activo' });
      }

      if (actor.activeChallenge.type === 'riddle') {
        const { evaluateRiddleAnswer, hasRiddleOptions } = require('../../utils/challengeRules');
        const { options, answers } = actor.activeChallenge.data || {};
        if (!hasRiddleOptions(options, answers) || !Number.isInteger(answer) || answer < 0 || answer >= options.length) {
          return socket.emit('error', { message: 'La respuesta de la adivinanza es inválida' });
        }
        const responses = Array.isArray(actor.activeChallenge.responses)
          ? actor.activeChallenge.responses
          : [];
        if (responses.some(response => response.playerId?.toString() === playerId.toString())) {
          return socket.emit('error', { message: 'Ya respondiste este desafío' });
        }
        const selectedAnswer = options[answer];
        const isCorrect = evaluateRiddleAnswer(selectedAnswer, answers);
        const points = getChallengePoints('riddle', { success: isCorrect, configuredPoints: actor.activeChallenge.points });
        actor.activeChallenge.responses = [
          ...responses,
          { playerId, answer: selectedAnswer, success: isCorrect, points, submittedAt: new Date() }
        ];
        actor.activeChallenge.status = 'evaluating';
        actor.activeChallenge.result = { answer: selectedAnswer, success: isCorrect, points };
        const completed = await finishChallenge(io, actor, {
          result: { answer: selectedAnswer, success: isCorrect, points },
          publicResult: {
            playerId,
            playerName: actor.player.name,
            challengeId,
            answer: selectedAnswer,
            success: isCorrect,
            points
          },
          pointsPlayerIds: [playerId],
          broadcastResult: false
        });
        if (!completed) return;
        socket.emit('challenge-result', { playerId, challengeId, result: { answer: selectedAnswer, success: isCorrect, points } });
        io.to(roomCode).emit('challenge-result-public', {
          playerId,
          playerName: actor.player.name,
          challengeId,
          success: isCorrect,
          result: { answer: selectedAnswer }
        });
        io.to(roomCode).emit('riddle-result-public', {
          playerId,
          playerName: actor.player.name,
          challengeId,
          answer: selectedAnswer,
          success: isCorrect,
          points
        });
        return;
      }

      io.to(roomCode).emit('challenge-result', {
        playerId,
        challengeId,
        result: { answer }
      });

      logger.info(`[${roomCode}] Challenge answer submitted`, { playerId, challengeId });
    } catch (error) {
      logger.error('Error in challenge-answer:', error);
      socket.emit('error', { message: 'No se pudo registrar la respuesta del challenge' });
    }
  };
}

/**
 * Handler para marcar un challenge como completado
 */
function handleChallengeComplete(io, socket) {
  return async (data) => {
    try {
      if ((data?.challengeId !== undefined &&
           (typeof data.challengeId !== 'string' || data.challengeId.length > 200)) ||
          typeof data?.type !== 'string') {
        return socket.emit('error', { message: 'Datos de challenge inválidos' });
      }
      const actor = await findActiveChallengeActor(socket, data);
      if (!actor) return socket.emit('error', { message: 'No tienes permisos para completar este challenge' });
      const { challengeId, type } = data;
      const roomCode = actor.room.code;
      const playerId = actor.playerId;

      if (actor.activeChallenge.type === 'riddle') {
        return socket.emit('error', { message: 'Selecciona una opción para responder la adivinanza' });
      }

      if (actor.activeChallenge.type === 'group') {
        const points = getChallengePoints(type, { success: true, configuredPoints: actor.activeChallenge.points });
        const groupActor = await appendGroupResponse(actor, {
          playerId,
          success: true,
          points,
          submittedAt: new Date()
        });
        if (!groupActor) {
          return socket.emit('error', { message: 'Ya respondiste este desafío o ya finalizó' });
        }

        const participantIds = (Array.isArray(groupActor.activeChallenge.participants)
          ? groupActor.activeChallenge.participants
          : [])
          .map(participant => participant.playerId?.toString())
          .filter(Boolean);
        const responseIds = new Set((groupActor.activeChallenge.responses || [])
          .map(response => response.playerId?.toString()));
        const allParticipantsCompleted = participantIds.length > 0 &&
          participantIds.every(participantId => responseIds.has(participantId));

        if (!allParticipantsCompleted) {
          socket.emit('challenge-result', {
            playerId,
            challengeId,
            result: { type, success: true, points }
          });
          return;
        }

        await finishChallenge(io, groupActor, {
          result: { type, success: true, points },
          pointsPlayerIds: groupActor.activeChallenge.responses.map(response => response.playerId)
        });
        logger.info(`[${roomCode}] Group challenge completed`, { playerId, challengeId, type });
        return;
      }

      const points = getChallengePoints(type, { success: true, configuredPoints: actor.activeChallenge.points });
      const responses = Array.isArray(actor.activeChallenge.responses)
        ? actor.activeChallenge.responses
        : [];
      if (responses.some(response => response.playerId?.toString() === playerId.toString())) {
        return socket.emit('error', { message: 'Ya completaste este desafío' });
      }
      actor.activeChallenge.responses = [
        ...responses,
        { playerId, success: true, points, submittedAt: new Date() }
      ];

      const participantIds = actor.activeChallenge.type === 'group'
        ? (Array.isArray(actor.activeChallenge.participants) ? actor.activeChallenge.participants : [])
          .map(participant => participant.playerId?.toString()).filter(Boolean)
        : [playerId.toString()];
      const responseIds = new Set(actor.activeChallenge.responses.map(response => response.playerId?.toString()));
      const allParticipantsCompleted = participantIds.every(participantId => responseIds.has(participantId));
      if (!allParticipantsCompleted) {
        await actor.game.save();
        socket.emit('challenge-result', { playerId, challengeId, result: { type, success: true, points } });
        return;
      }

      await finishChallenge(io, actor, {
        result: { type, success: true, points },
        pointsPlayerIds: actor.activeChallenge.type === 'group'
          ? actor.activeChallenge.responses.map(response => response.playerId)
          : [playerId]
      });

      logger.info(`[${roomCode}] Challenge completed`, { playerId, challengeId, type });
    } catch (error) {
      logger.error('Error in challenge-complete:', error);
      socket.emit('error', { message: 'No se pudo completar el challenge' });
    }
  };
}

/**
 * Handler para completar un karaoke cuando el video termina
 */
function handleKaraokeVideoEnd(io, socket) {
  return async (data) => {
    try {
      const roomCode = typeof data?.roomCode === 'string' ? data.roomCode.toUpperCase() : '';
      if (socket.playerId !== 'tv-display' || socket.tvAuthorized !== true || !matchesBoundRoom(socket, data)) {
        return socket.emit('error', { message: 'Solo la pantalla de TV vinculada puede finalizar el karaoke' });
      }
      const gameHandlers = require('./gameHandlers');

      logger.info(`[${roomCode}] Karaoke video ended, completing challenge early`);

      const room = await Room.findOne({ code: roomCode });
      if (!room) {
        logger.warn(`[${roomCode}] Room not found`);
        return;
      }

      const game = await Game.findById(room.currentGame);
      if (!game) {
        logger.warn(`[${roomCode}] Game not found`);
        return;
      }
      const activeChallenge = game.activeChallenge;
      if (activeChallenge?.type !== 'karaoke') {
        return socket.emit('error', { message: 'No hay un karaoke activo' });
      }

      if (typeof data?.challengeId !== 'string' || data.challengeId !== activeChallenge.id) {
        return socket.emit('error', { message: 'El karaoke ya no está activo' });
      }

      let completedGame;
      if (typeof Game.findOneAndUpdate === 'function') {
        completedGame = await Game.findOneAndUpdate(
          { _id: game._id, 'activeChallenge.id': activeChallenge.id, 'activeChallenge.type': 'karaoke' },
          { $set: { activeChallenge: null } },
          { new: true }
        );
        // Some lightweight test doubles do not implement the update return value.
        if (completedGame === undefined) {
          game.activeChallenge = null;
          await game.save();
          completedGame = game;
        }
      } else {
        game.activeChallenge = null;
        await game.save();
        completedGame = game;
      }
      if (!completedGame) return;

      const karaokePlayerId = activeChallenge.player?._id || activeChallenge.player;
      const karaokePoints = getChallengePoints('karaoke', { success: true, configuredPoints: activeChallenge.points });
      if (karaokePlayerId && typeof Player.findOneAndUpdate === 'function') {
        await Player.findOneAndUpdate(
          { _id: karaokePlayerId, room: room._id },
          { $inc: { 'stats.points': karaokePoints, 'stats.challengesCompleted': 1 } }
        );
      }

      const clearChallengeTimer = require('./gameHandlers').clearChallengeTimer;
      if (typeof clearChallengeTimer === 'function') clearChallengeTimer(roomCode);

      // Reanudar el juego
      room.gameState = 'playing';
      await room.save();

      // IMPORTANTE: Emitir challenge-complete PRIMERO para que el frontend
      // actualice el flag antes de recibir game-state-changed
      io.to(roomCode).emit('challenge-complete', { success: true, result: { points: karaokePoints } });
      io.to(roomCode).emit('challenge-completed', {
        success: true,
        result: { points: karaokePoints }
      });
      io.to(roomCode).emit('game-state-changed', { state: 'playing' });

      // Llamar el siguiente número inmediatamente
      await gameHandlers.immediateNextNumber(io, roomCode);

      // Reanudar el intervalo automático del juego
      await gameHandlers.scheduleRoomInterval(io, roomCode);

      // Asegurar el watchdog
      const { ensureWatchdog } = require('../utils/roomTimer');
      ensureWatchdog(roomCode, (rc) => gameHandlers.scheduleRoomInterval(io, rc), room.config);

      logger.info(`[${roomCode}] Karaoke challenge completed by video end, game resumed`);
    } catch (error) {
      logger.error('Error in karaoke-video-end:', error);
      socket.emit('error', { message: 'No se pudo completar el karaoke' });
    }
  };
}

/**
 * Handler para cuando un jugador responde una trivia
 */
function handleTriviaAnswered(io, socket) {
  return async (data) => {
    try {
      const actor = await findTriviaActor(socket, data);
      if (!actor) return socket.emit('error', { message: 'No tienes permisos para responder esta trivia' });
      const { answer } = data || {};
      const roomCode = actor.room.code;
      const playerId = actor.playerId;
      const game = await Game.findById(actor.room.currentGame);
      const activeChallenge = game?.activeChallenge;
      const challengePlayerId = activeChallenge?.player?._id || activeChallenge?.player;
      if (!activeChallenge || activeChallenge.type !== 'trivia' || !challengePlayerId ||
          challengePlayerId.toString() !== playerId.toString()) {
        return socket.emit('error', { message: 'No tienes permisos para responder esta trivia' });
      }

      const answerNum = Number(answer);
      const correctNum = Number(activeChallenge.data?.correct);
      const options = activeChallenge.data?.options;
      if (!Array.isArray(options) || !Number.isInteger(answerNum) ||
          answerNum < 0 || answerNum >= options.length ||
          !Number.isInteger(correctNum) || correctNum < 0 || correctNum >= options.length) {
        return socket.emit('error', { message: 'Respuesta de trivia inválida' });
      }
      const isCorrect = answerNum === correctNum;
      const challengeStartedAt = activeChallenge.startTime?.getTime?.() ?? null;

      const existingResponses = Array.isArray(activeChallenge.responses) ? activeChallenge.responses : [];
      if (existingResponses.some(response => response.playerId?.toString() === playerId.toString())) {
        return socket.emit('error', { message: 'Ya respondiste este desafío' });
      }
      const points = getChallengePoints('trivia', { success: isCorrect, configuredPoints: activeChallenge.points });
      const response = { playerId, answer: answerNum, success: isCorrect, points, submittedAt: new Date() };
      const claimedGame = await Game.findOneAndUpdate(
        {
          _id: game._id,
          'activeChallenge.id': activeChallenge.id,
          'activeChallenge.type': 'trivia',
          'activeChallenge.player': challengePlayerId,
          'activeChallenge.responses.playerId': { $ne: playerId }
        },
        {
          $push: { 'activeChallenge.responses': response },
          $set: {
            'activeChallenge.status': 'evaluating',
            'activeChallenge.result': { answer: answerNum, success: isCorrect, points }
          }
        },
        { new: true }
      );
      if (!claimedGame) {
        return socket.emit('error', { message: 'Ya respondiste este desafío' });
      }

      if (typeof Player.findOneAndUpdate === 'function' && playerId && actor.room?._id) {
        const statUpdate = {
          'stats.triviaAttempted': 1,
          'stats.points': points
        };
        if (isCorrect) statUpdate['stats.triviaCorrect'] = 1;
        await Player.findOneAndUpdate(
          { _id: playerId, room: actor.room._id },
          { $inc: statUpdate }
        );
      }

      logger.info(`[${roomCode}] Trivia answered`, {
        playerId,
        answerNum,
        isCorrect
      });

      // Crear el objeto de respuesta con valores numéricos
      const publicResponseData = {
        playerId,
        answer: answerNum
      };

      logger.info(`[${roomCode}] Broadcasting trivia result`);

      // Verificar quién está en la sala antes de emitir
      const roomSockets = await io.in(roomCode).fetchSockets();
      logger.info(`[${roomCode}] Sockets in room before emitting trivia-answered:`, roomSockets.length);
      roomSockets.forEach(s => {
        logger.info(`  - Socket ${s.id}: playerId=${s.playerId}`);
      });

      // Emitir a todos en la sala (incluyendo TV) la respuesta
      io.to(roomCode).emit('trivia-answered', publicResponseData);
      // The answer is already validated and recorded: reveal it to the TV
      // immediately instead of waiting for the challenge cleanup timer.
      io.to(roomCode).emit('trivia-result-public', {
        ...publicResponseData,
        challengeId: activeChallenge.id,
        isCorrect,
        points,
        correct: correctNum
      });
      socket.emit('trivia-result', {
        ...publicResponseData,
        correct: correctNum,
        isCorrect,
        points
      });
      logger.info(`[${roomCode}] ✅ trivia-answered emitted to room ${roomCode}`);

      // Esperar un momento antes de limpiar el challenge (para que el sonido se reproduzca)
      setTimeout(async () => {
        try {
          const currentActor = await findTriviaActor(socket, { roomCode, playerId });
          if (!currentActor) return;
          const room = currentActor.room;

          const currentGame = await Game.findById(room.currentGame);
          if (!currentGame) return;
          const currentChallengePlayerId = currentGame.activeChallenge?.player?._id ||
            currentGame.activeChallenge?.player;
          const currentChallengeStartedAt = currentGame.activeChallenge?.startTime?.getTime?.() ?? null;
          if (currentGame.activeChallenge?.type !== 'trivia' || !currentChallengePlayerId ||
              currentChallengePlayerId.toString() !== playerId.toString() ||
              (challengeStartedAt !== null && currentChallengeStartedAt !== challengeStartedAt)) return;

          currentGame.activeChallenge.status = 'completed';
          currentGame.activeChallenge.completedAt = new Date();
          currentGame.activeChallenge.endTime = new Date();
          currentGame.activeChallenge.result = {
            answer: answerNum,
            isCorrect,
            points,
            correct: correctNum
          };

          // Limpiar solo el challenge cuya respuesta acaba de aceptarse.
          currentGame.activeChallenge = null;
          await currentGame.save();

          // Reanudar el juego
          room.gameState = 'playing';
          await room.save();

          // Emitir que el challenge se completó
          io.to(roomCode).emit('challenge-complete', { success: true, result: { isCorrect, points } });
          io.to(roomCode).emit('challenge-completed', { success: true, result: { isCorrect, points } });
          io.to(roomCode).emit('game-state-changed', { state: 'playing' });

          // Continuar con el siguiente número
          const gameHandlers = require('./gameHandlers');
          await gameHandlers.immediateNextNumber(io, roomCode);
          await gameHandlers.scheduleRoomInterval(io, roomCode);

          const { ensureWatchdog } = require('../utils/roomTimer');
          ensureWatchdog(roomCode, (rc) => gameHandlers.scheduleRoomInterval(io, rc), room.config);

          logger.info(`[${roomCode}] Trivia challenge completed, game resumed`);
        } catch (error) {
          logger.error('Error completing trivia challenge asynchronously:', error);
        }
      }, 3000); // Esperar 3 segundos para que el sonido se reproduzca
    } catch (error) {
      logger.error('Error in trivia-answered:', error);
      socket.emit('error', { message: 'No se pudo registrar la respuesta de trivia' });
    }
  };
}

/**
 * Registra todos los handlers de challenges
 * @param {SocketIO} io
 * @param {Socket} socket
 */
function registerChallengeHandlers(io, socket) {
  socket.on('challenge-answer', handleChallengeAnswer(io, socket));
  socket.on('challenge-complete', handleChallengeComplete(io, socket));
  socket.on('trivia-answered', handleTriviaAnswered(io, socket));
  socket.on('karaoke-video-end', handleKaraokeVideoEnd(io, socket));
}

module.exports = {
  registerChallengeHandlers,
  // Exports individuales para testing
  handleChallengeAnswer,
  handleChallengeComplete,
  handleKaraokeVideoEnd
};
