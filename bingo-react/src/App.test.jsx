import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import GameScreen from './components/Game/GameScreen';

const state = vi.hoisted(() => ({ leaveRoom: vi.fn(), socket: { on: vi.fn(), off: vi.fn() }, game: { gameState: 'registration', players: [], currentNumber: null, calledNumbers: [], timeRemaining: 0, config: { timeBetweenNumbers: 30 }, getRankedPlayers: () => [] } }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), loading: vi.fn() }, Toaster: () => null }));
vi.mock('./context/useGame', () => ({ useGame: () => state.game }));
vi.mock('./components/BingoCard/BingoCard', () => ({ default: () => null }));
vi.mock('./components/Challenges/ChallengeModal', () => ({ default: () => null }));
vi.mock('./components/Ranking/Leaderboard', () => ({ default: () => null }));
vi.mock('./components/UI/Modal', () => ({ default: () => null }));
vi.mock('./components/UI/Confetti', () => ({ default: () => null }));
vi.mock('./components/Music/MusicPlayer', () => ({ default: () => null }));
vi.mock('./context/useSocket', () => ({ useSocket: () => ({ socket: state.socket, leaveRoom: state.leaveRoom }) }));
vi.mock('./components/Player/PlayerCardView', () => ({ default: ({ roomData, onSessionInvalid, onLocalExit }) => <div>Cartón {roomData.cardNumber} marcas {roomData.bingoCard.markedCells.length}<button onClick={() => onSessionInvalid({ roomCode: roomData.roomCode, playerId: roomData.playerId })}>Simular rechazo de jugador</button><button onClick={onLocalExit}>Salir de este dispositivo</button></div> }));
vi.mock('./components/Organizer/OrganizerDashboard', () => ({ default: ({ roomData, onSessionInvalid }) => <button onClick={() => onSessionInvalid({ roomCode: roomData.roomCode, playerId: roomData.playerId })}>Simular rechazo definitivo</button> }));
vi.mock('./components/Landing/LandingPage', () => ({ default: () => <div>Inicio</div> }));
vi.mock('./components/TVDisplay/TVDisplay', () => ({ default: ({ tvSessionToken }) => <div>TV {tvSessionToken || 'sin sesión'}</div> }));

afterEach(() => { localStorage.clear(); sessionStorage.clear(); window.history.replaceState({}, '', '/'); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('uses Bingo Bailable as the game title while keeping holiday decoration', () => {
  render(<GameScreen />);
  expect(screen.getByRole('heading', { name: '🎄 Bingo Bailable 🎅' })).toBeInTheDocument();
});

it('retains an incomplete player session on network failure and retries with the capability', async () => {
  const session = { roomCode: 'ABC123', playerId: 'p1', playerCapability: 'capability', cardNumber: 4, bingoCard: { markedCells: [[1, 2]] } };
  localStorage.setItem('bingo_session', JSON.stringify(session));
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ player: { cardNumber: 4, bingoCard: { matrix: [[1]], markedCells: [] } } }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ room: {} }) });
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  const retry = await screen.findByRole('button', { name: /reintentar/i });
  expect(JSON.parse(localStorage.getItem('bingo_session'))).toEqual(session);
  fireEvent.click(retry);
  expect(await screen.findByText('Cartón 4 marcas 1')).toBeInTheDocument();
  expect(fetch.mock.calls[1][1].headers['x-player-capability']).toBe('capability');
  expect(JSON.parse(localStorage.getItem('bingo_session')).playerCapability).toBe('capability');
});

it('keeps a temporary TV session after network failure and retries renewal', async () => {
  window.history.replaceState({}, '', '/tv/ABC123');
  const token = 's'.repeat(43);
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  const stored = { token, expiresAt };
  sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify(stored));
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ok: true, json: async () => ({ expiresAt })
  });
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /reintentar autorización/i }));
  expect(await screen.findByText(`TV ${token}`)).toBeInTheDocument();
  expect(JSON.parse(sessionStorage.getItem('bingo-tv-session:ABC123')).token).toBe(token);
  expect(fetch.mock.calls[1][1].headers['x-tv-session-token']).toBe(token);
});

it('does not write or schedule a pending TV renewal after unmount', async () => {
  window.history.replaceState({}, '', '/tv/ABC123');
  const token = 's'.repeat(43);
  const stored = { token, expiresAt: new Date(Date.now() + 3600000).toISOString() };
  sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify(stored));
  let resolveFetch;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { resolveFetch = resolve; })));
  const { unmount } = render(<App />);
  await waitFor(() => expect(resolveFetch).toBeTypeOf('function'));
  unmount();
  const timers = vi.spyOn(window, 'setTimeout');
  await act(async () => resolveFetch({ ok: true, json: async () => ({ expiresAt: new Date(Date.now() + 7200000).toISOString() }) }));
  expect(JSON.parse(sessionStorage.getItem('bingo-tv-session:ABC123'))).toEqual(stored);
  expect(timers).not.toHaveBeenCalled();
  timers.mockRestore();
});

it('ignores a scheduled renewal response after unmount', async () => {
  vi.useFakeTimers();
  try {
    window.history.replaceState({}, '', '/tv/ABC123');
    const token = 's'.repeat(43);
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify({ token, expiresAt }));
    let resolveRenewal;
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ expiresAt }) })
      .mockImplementationOnce(() => new Promise(resolve => { resolveRenewal = resolve; }));
    vi.stubGlobal('fetch', fetch);
    const { unmount } = render(<App />);
    await act(async () => {});
    expect(screen.getByText(`TV ${token}`)).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(30000); });
    expect(resolveRenewal).toBeTypeOf('function');
    unmount();
    await act(async () => resolveRenewal({ ok: true, json: async () => ({ expiresAt: new Date(Date.now() + 3600000).toISOString() }) }));
    expect(JSON.parse(sessionStorage.getItem('bingo-tv-session:ABC123'))).toEqual({ token, expiresAt });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('restores a TV session under StrictMode without losing its pending request', async () => {
  window.history.replaceState({}, '', '/tv/ABC123');
  const token = 's'.repeat(43);
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify({ token, expiresAt }));
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ expiresAt }) });
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText(`TV ${token}`)).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('claims a one-use TV link only once under StrictMode', async () => {
  const claim = 'c'.repeat(43);
  const token = 's'.repeat(43);
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  window.history.replaceState({}, '', `/tv/ABC123?tvToken=${claim}`);
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tvSessionToken: token, expiresAt }) });
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText(`TV ${token}`)).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/claim'))).toHaveLength(1);
  expect(window.location.search).toBe('');
});

it('requires a new TV link after definitive renewal rejection', async () => {
  window.history.replaceState({}, '', '/tv/ABC123');
  sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify({ token: 's'.repeat(43), expiresAt: new Date(Date.now() + 3600000).toISOString() }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: 'expirada' }) }));
  render(<App />);
  await waitFor(() => expect(sessionStorage.getItem('bingo-tv-session:ABC123')).toBeNull());
  expect(screen.queryByRole('button', { name: /reintentar autorización/i })).not.toBeInTheDocument();
});

it('clears a revoked temporary TV token after the socket event', async () => {
  window.history.replaceState({}, '', '/tv/ABC123');
  const token = 's'.repeat(43);
  const expiresAt = new Date(Date.now() + 3600000).toISOString();
  sessionStorage.setItem('bingo-tv-session:ABC123', JSON.stringify({ token, expiresAt }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ expiresAt }) }));
  const handlers = {};
  state.socket.on.mockImplementation((event, handler) => { handlers[event] = handler; });
  render(<App />);
  expect(await screen.findByText(`TV ${token}`)).toBeInTheDocument();
  act(() => handlers['tv-authorization-revoked']());
  expect(sessionStorage.getItem('bingo-tv-session:ABC123')).toBeNull();
  expect(screen.getByText('TV sin sesión')).toBeInTheDocument();
});

it('clears an incomplete session only after definitive authorization rejection', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'p1', playerCapability: 'capability', cardNumber: 4 }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
  render(<App />);
  expect(await screen.findByText('Inicio')).toBeInTheDocument();
  expect(localStorage.getItem('bingo_session')).toBeNull();
});

it('offers the same scoped invalid-session callback to the player view', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'p1', playerCapability: 'capability', cardNumber: 4, bingoCard: { matrix: [[1]], markedCells: [[1, 2]] } }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Simular rechazo de jugador' }));
  expect(await screen.findByText('Inicio')).toBeInTheDocument();
  expect(localStorage.getItem('bingo_session')).toBeNull();
  expect(state.leaveRoom).toHaveBeenCalled();
});

it('clears the matching host session after definitive live rejection', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'host1', hostCapability: 'host-secret', isHost: true }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'Simular rechazo definitivo' }));
  expect(await screen.findByText('Inicio')).toBeInTheDocument();
  expect(localStorage.getItem('bingo_session')).toBeNull();
  expect(state.leaveRoom).toHaveBeenCalled();
});

it('does not erase a different saved session when an old host is rejected', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'host1', hostCapability: 'host-secret', isHost: true }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  render(<App />);
  const reject = await screen.findByRole('button', { name: 'Simular rechazo definitivo' });
  const other = { roomCode: 'OTHER1', playerId: 'other', playerCapability: 'other-capability', isHost: false };
  localStorage.setItem('bingo_session', JSON.stringify(other));
  fireEvent.click(reject);
  expect(JSON.parse(localStorage.getItem('bingo_session'))).toEqual(other);
});

it('recognizes definitive revocation for a complete saved player session', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'p1', playerCapability: 'capability', cardNumber: 4, bingoCard: { matrix: [[1]], markedCells: [[1, 2]] } }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
  render(<App />);
  expect(await screen.findByText('Inicio')).toBeInTheDocument();
  expect(localStorage.getItem('bingo_session')).toBeNull();
});

it('restores a complete player session and offers local exit without deleting the server player', async () => {
  localStorage.setItem('bingo_session', JSON.stringify({ roomCode: 'ABC123', playerId: 'p1', playerCapability: 'capability', cardNumber: 4, bingoCard: { matrix: [[1]], markedCells: [[1, 2]] } }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.stubGlobal('confirm', vi.fn(() => true));
  render(<App />);
  expect(await screen.findByText('Cartón 4 marcas 1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /salir de este dispositivo/i }));
  await waitFor(() => expect(localStorage.getItem('bingo_session')).toBeNull());
  expect(await screen.findByText('Inicio')).toBeInTheDocument();
  expect(state.leaveRoom).toHaveBeenCalled();
});
