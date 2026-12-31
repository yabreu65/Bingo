'use strict';

const Room = require('../../models/Room');
const Player = require('../../models/Player');
const { isRoomHost } = require('../../middleware/socketAuthMiddleware');
const { initialState, transition } = require('../../services/karaokeState');
const { searchVideos, verifyVideo } = require('../../services/youtubeKaraoke');

async function getActor(socket, room, data) {
  if (!socket.roomCode || socket.roomCode !== room.code || !socket.playerId) return null;
  if (socket.playerId === 'tv-display') {
    return socket.tvAuthorized === true ? { role: 'tv' } : null;
  }
  const player = await Player.findOne({ _id: socket.playerId, room: room._id, socketId: socket.id });
  if (!player) return null;
  if (player.isHost && room.host.toString() === player._id.toString() &&
      await isRoomHost(socket, room, data?.hostCapability)) {
    return { role: 'host', id: String(player._id), gameState: room.gameState };
  }
  if (player.isHost) return null;
  return { role: 'player', id: String(player._id), name: String(player.name || 'Participante').slice(0, 100) };
}

function registerKaraokeHandlers(io, socket) {
  let nextSearchAt = 0;
  async function load(data) {
    if (typeof data?.roomCode !== 'string' || !/^[A-Z0-9]{6}$/.test(data.roomCode)) throw new Error('Sala inválida.');
    const room = await Room.findOne({ code: data.roomCode, isActive: true });
    if (!room) throw new Error('Sala no encontrada.');
    const actor = await getActor(socket, room, data);
    if (!actor) throw new Error('No tienes acceso a esta sala.');
    return { room, actor };
  }

  socket.on('karaoke-state-get', async (data, done = () => {}) => {
    if (typeof done !== 'function') return;
    try {
      const { room } = await load(data);
      done({ success: true, state: room.karaoke || initialState() });
    } catch (error) { done({ success: false, error: error.message }); }
  });

  socket.on('karaoke-search', async (data, done = () => {}) => {
    if (typeof done !== 'function') return;
    try {
      const { room, actor } = await load(data);
      if (actor.role !== 'host' || room.karaoke?.mode !== 'karaoke') throw new Error('Solo el organizador puede buscar videos.');
      if (Date.now() < nextSearchAt) throw new Error('Espera un momento antes de buscar de nuevo.');
      nextSearchAt = Date.now() + 2000;
      const results = await searchVideos(data.query);
      done({ success: true, results });
    } catch (error) { done({ success: false, error: error.message }); }
  });

  socket.on('karaoke-action', async (data, done = () => {}) => {
    if (typeof done !== 'function') return;
    try {
      if (!data || !data.action || typeof data.action.type !== 'string') throw new Error('Acción inválida.');
      let { room, actor } = await load(data);
      let action = { ...data.action };
      if (action.type === 'select') {
        if (actor.role !== 'host' || room.karaoke?.mode !== 'karaoke') throw new Error('Solo el organizador puede elegir videos.');
        const video = await verifyVideo(action.videoUrl);
        action = { type: 'select', id: action.id, video: { ...video, title: video.title.slice(0, 100) } };
      }
      let updated;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) ({ room, actor } = await load(data));
        const current = room.karaoke || initialState();
        const next = transition(current, action, actor);
        const revision = current.revision || 0;
        const filter = {
          _id: room._id,
          isActive: true,
          ...(revision ? { 'karaoke.revision': revision } : {
            $or: [{ 'karaoke.revision': 0 }, { karaoke: { $exists: false } }]
          })
        };
        // Karaoke may start only while the room is waiting or the Bingo has finished.
        if (action.type === 'start') filter.gameState = { $in: ['waiting', 'finished'] };
        const update = { $set: { karaoke: next } };
        if (action.type === 'start') update.$set['musicState.isPlaying'] = false;
        updated = await Room.findOneAndUpdate(filter, update, { new: true });
        if (updated) break;
      }
      if (!updated) throw new Error('La cola cambió. Inténtalo de nuevo.');
      io.to(room.code).emit('karaoke-state', updated.karaoke);
      if (action.type === 'start') io.to(room.code).emit('music-sync', { isPlaying: false });
      done({ success: true, state: updated.karaoke });
    } catch (error) {
      done({ success: false, error: error.message || 'No se pudo actualizar el karaoke.' });
    }
  });
}

module.exports = { registerKaraokeHandlers };
