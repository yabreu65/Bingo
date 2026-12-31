'use strict';

const crypto = require('crypto');

const initialState = () => ({ mode: 'bingo', revision: 0, currentId: null, playback: 'stopped', requests: [] });
const fail = message => { throw new Error(message); };
const active = request => ['pending', 'selected'].includes(request.status);
const text = (value, label) => {
  if (typeof value !== 'string') fail(`Escribe ${label}.`);
  const result = value.trim().replace(/\s+/g, ' ');
  if (result.length < 1 || result.length > 100) fail(`${label} debe tener entre 1 y 100 caracteres.`);
  return result;
};

/**
 * Pure domain transition. Identity is supplied by an authenticated socket,
 * never by fields in the request. The caller persists with revision CAS.
 */
function transition(previous, action, actor, now = Date.now()) {
  const state = structuredClone(previous || initialState());
  state.requests ||= [];
  const isHost = actor?.role === 'host';
  const isPlayer = actor?.role === 'player' && actor.id;
  const isTv = actor?.role === 'tv';
  const hostOnly = () => { if (!isHost) fail('Solo el organizador puede realizar esta acción.'); };
  const inKaraoke = () => { if (state.mode !== 'karaoke') fail('El karaoke no está activo.'); };
  const requestById = () => state.requests.find(item => item.id === action.id) || fail('Solicitud no encontrada.');

  switch (action.type) {
    case 'start':
      hostOnly();
      if (!['waiting', 'finished'].includes(actor.gameState)) fail('Finaliza la partida antes de iniciar el karaoke.');
      if (state.mode === 'karaoke') fail('El karaoke ya está activo.');
      state.mode = 'karaoke';
      break;
    case 'end':
      hostOnly(); inKaraoke();
      if (state.currentId) {
        const current = state.requests.find(item => item.id === state.currentId);
        if (current?.status === 'playing') current.status = 'finished';
      }
      state.currentId = null;
      state.playback = 'stopped';
      state.mode = 'bingo';
      break;
    case 'request': {
      inKaraoke();
      if (!isPlayer) fail('Solo un participante puede solicitar canciones.');
      if (state.requests.length >= 250) fail('La cola alcanzó su límite.');
      if (state.requests.filter(item => item.playerId === actor.id && active(item)).length >= 2) {
        fail('Puedes tener hasta dos solicitudes pendientes.');
      }
      const song = text(action.song, 'La canción');
      const artist = text(action.artist, 'El artista');
      const duplicate = state.requests.some(item => item.playerId === actor.id && active(item) &&
        item.song.toLocaleLowerCase() === song.toLocaleLowerCase() &&
        item.artist.toLocaleLowerCase() === artist.toLocaleLowerCase());
      if (duplicate) fail('Ya solicitaste esa canción.');
      const last = state.requests.filter(item => item.playerId === actor.id).at(-1);
      if (last && now - last.createdAt < 10000) fail('Espera unos segundos antes de otra solicitud.');
      state.requests.push({ id: crypto.randomUUID(), playerId: actor.id, playerName: actor.name,
        song, artist, status: 'pending', videoId: null, videoTitle: null, createdAt: now });
      break;
    }
    case 'cancel': {
      inKaraoke();
      const request = requestById();
      if (!isHost && !(isPlayer && request.playerId === actor.id)) fail('No puedes cancelar esta solicitud.');
      if (!active(request)) fail('Solo se pueden cancelar solicitudes pendientes.');
      request.status = 'cancelled';
      break;
    }
    case 'select': {
      hostOnly(); inKaraoke();
      const request = requestById();
      if (!active(request)) fail('La solicitud ya no está pendiente.');
      if (!/^[A-Za-z0-9_-]{11}$/.test(action.video?.videoId || '')) fail('Video inválido.');
      request.videoId = action.video.videoId;
      request.videoTitle = text(action.video.title || 'Video de YouTube', 'El título');
      request.status = 'selected';
      break;
    }
    case 'play': {
      hostOnly(); inKaraoke();
      if (state.currentId) fail('Finaliza o salta la canción actual primero.');
      const request = requestById();
      if (request.status !== 'selected') fail('Primero selecciona un video.');
      request.status = 'playing';
      state.currentId = request.id;
      state.playback = 'playing';
      break;
    }
    case 'pause':
    case 'resume':
      hostOnly(); inKaraoke();
      if (!state.currentId) fail('No hay una canción actual.');
      state.playback = action.type === 'pause' ? 'paused' : 'playing';
      break;
    case 'retry': {
      hostOnly(); inKaraoke();
      if (!state.currentId || state.currentId !== action.id) fail('La canción ya no está activa.');
      const request = requestById();
      request.status = 'pending';
      request.videoId = null;
      request.videoTitle = null;
      state.currentId = null;
      state.playback = 'stopped';
      break;
    }
    case 'finish':
      inKaraoke();
      if (!isHost && !isTv) fail('No tienes permiso para finalizar la canción.');
      if (!state.currentId || state.currentId !== action.id) fail('La canción ya no está activa.');
      requestById().status = 'finished';
      state.currentId = null;
      state.playback = 'stopped';
      break;
    case 'move': {
      hostOnly(); inKaraoke();
      const request = requestById();
      if (!active(request) || !['up', 'down'].includes(action.direction)) fail('No se puede mover esta solicitud.');
      const pending = state.requests.filter(active);
      const index = pending.indexOf(request);
      const adjacent = pending[index + (action.direction === 'up' ? -1 : 1)];
      if (!adjacent) fail('La solicitud ya está en el extremo de la cola.');
      const a = state.requests.indexOf(request), b = state.requests.indexOf(adjacent);
      [state.requests[a], state.requests[b]] = [state.requests[b], state.requests[a]];
      break;
    }
    default: fail('Acción de karaoke desconocida.');
  }
  state.revision = (state.revision || 0) + 1;
  return state;
}

module.exports = { initialState, transition };
