const { initialState, transition } = require('../services/karaokeState');

const host = { role: 'host', gameState: 'finished' };
const ana = { role: 'player', id: 'ana', name: 'Ana' };
const luis = { role: 'player', id: 'luis', name: 'Luis' };
const act = (state, action, actor = host, now = 30000) => transition(state, action, actor, now);

test('full queue lifecycle, ownership, reordering and returning to bingo', () => {
  let state = act(initialState(), { type: 'start' });
  state = act(state, { type: 'request', song: 'Mi canción', artist: 'Artista' }, ana);
  state = act(state, { type: 'request', song: 'Otra canción', artist: 'Artista' }, luis);
  const [a, b] = state.requests.map(item => item.id);
  expect(() => act(state, { type: 'cancel', id: a }, luis)).toThrow();
  expect(() => act(state, { type: 'play', id: a }, ana)).toThrow();
  state = act(state, { type: 'move', id: b, direction: 'up' });
  expect(state.requests.map(item => item.id)).toEqual([b, a]);
  state = act(state, { type: 'select', id: b, video: { videoId: 'abcdefghijk', title: 'Video' } });
  state = act(state, { type: 'play', id: b });
  expect(state).toMatchObject({ currentId: b, playback: 'playing' });
  state = act(state, { type: 'pause' });
  expect(state.playback).toBe('paused');
  state = act(state, { type: 'resume' });
  state = act(state, { type: 'finish', id: b }, { role: 'tv' });
  state = act(state, { type: 'cancel', id: a }, ana);
  state = act(state, { type: 'end' });
  expect(state.mode).toBe('bingo');
  expect(state.requests.map(item => item.status)).toEqual(['finished', 'cancelled']);
});

test('prevents starting during bingo and multiple or abusive requests', () => {
  expect(() => act(initialState(), { type: 'start' }, { role: 'host', gameState: 'playing' })).toThrow();
  expect(() => act(initialState(), { type: 'start' }, { role: 'host', gameState: 'paused' })).toThrow();
  expect(act(initialState(), { type: 'start' }, { role: 'host', gameState: 'waiting' }).mode).toBe('karaoke');
  let state = act(initialState(), { type: 'start' });
  state = act(state, { type: 'request', song: 'Uno', artist: 'Artista' }, ana);
  expect(() => act(state, { type: 'request', song: 'Uno', artist: 'Artista' }, ana, 50000)).toThrow();
  expect(() => act(state, { type: 'request', song: 'Dos', artist: 'Artista' }, ana, 30001)).toThrow();
  state = act(state, { type: 'request', song: 'Dos', artist: 'Artista' }, ana, 50000);
  expect(() => act(state, { type: 'request', song: 'Tres', artist: 'Artista' }, ana, 70000)).toThrow();
});

test('cannot finish a different or already finished current song', () => {
  let state = act(initialState(), { type: 'start' });
  state = act(state, { type: 'request', song: 'Uno', artist: 'Artista' }, ana);
  const id = state.requests[0].id;
  state = act(state, { type: 'select', id, video: { videoId: 'abcdefghijk', title: 'Video' } });
  state = act(state, { type: 'play', id });
  expect(() => act(state, { type: 'finish', id: 'another' }, { role: 'tv' })).toThrow();
  expect(() => act(state, { type: 'play', id })).toThrow();
});
