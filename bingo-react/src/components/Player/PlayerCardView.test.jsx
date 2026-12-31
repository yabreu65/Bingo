import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PlayerCardView from './PlayerCardView';

const handlers = {};
const socket = {
  on: vi.fn((name, fn) => { handlers[name] = fn; }),
  off: vi.fn((name, fn) => { if (!fn || handlers[name] === fn) delete handlers[name]; }),
  emit: vi.fn(), connected: true
};
const joinRoom = vi.fn();
vi.mock('../../context/useSocket', () => ({ useSocket: () => ({ socket, joinRoom }) }));
vi.mock('../Challenges/ChallengeModal', () => ({ default: ({ externalTimeLeft }) => <div data-testid="challenge-clock">{externalTimeLeft ?? 'sin cuenta'}</div> }));
vi.mock('../Voting/VotingModal', () => ({ default: () => null }));
vi.mock('../Music/SyncedMusicPlayer', () => ({ default: () => <div data-testid="player-music-control" /> }));

const roomData = {
  roomCode: 'ABC123', playerId: 'p1', playerName: 'Ana', playerCapability: 'player-secret', cardNumber: 1,
  gameState: 'playing', room: { config: { gameModes: ['line', 'fourCorners'] } },
  bingoCard: { matrix: Array.from({ length: 5 }, (_, col) => Array.from({ length: 5 }, (_, row) => col === 2 && row === 2 ? 'BINGO' : col * 5 + row + 1)), markedCells: [[2, 2]] }
};

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([403, 404])('verifies a failed player join and handles only definitive status %s', async (status) => {
  const onSessionInvalid = vi.fn();
  const fetch = vi.fn().mockResolvedValue({ ok: false, status });
  vi.stubGlobal('fetch', fetch);
  render(<PlayerCardView roomData={roomData} onSessionInvalid={onSessionInvalid} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: false, error: 'Jugador ya conectado' }));
  await waitFor(() => expect(onSessionInvalid).toHaveBeenCalledWith({ roomCode: 'ABC123', playerId: 'p1' }));
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/players/p1'), { headers: { 'x-player-capability': 'player-secret' } });
  expect(joinRoom).toHaveBeenCalledTimes(1);
});

it('retains saved marks on temporary errors and checks on reconnect without another join', async () => {
  const session = { roomCode: 'ABC123', playerId: 'p1', playerCapability: 'player-secret', bingoCard: roomData.bingoCard };
  localStorage.setItem('bingo_session', JSON.stringify(session));
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: false, status: 500 });
  vi.stubGlobal('fetch', fetch);
  const onSessionInvalid = vi.fn();
  render(<PlayerCardView roomData={roomData} onSessionInvalid={onSessionInvalid} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: false, error: 'Credencial inválida' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await act(async () => { await handlers.connect(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(joinRoom).toHaveBeenCalledTimes(1);
  expect(onSessionInvalid).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('bingo_session')).bingoCard.markedCells).toEqual([{ row: 2, col: 2 }]);
  expect(JSON.parse(localStorage.getItem('bingo_session')).playerCapability).toBe('player-secret');
});

it('detects a revoked player on reconnect without emitting another join', async () => {
  const fetch = vi.fn().mockResolvedValue({ status: 403 });
  vi.stubGlobal('fetch', fetch);
  const onSessionInvalid = vi.fn();
  render(<PlayerCardView roomData={roomData} onSessionInvalid={onSessionInvalid} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: true }));
  await act(async () => { await handlers.connect(); });
  expect(onSessionInvalid).toHaveBeenCalledWith({ roomCode: 'ABC123', playerId: 'p1' });
  expect(joinRoom).toHaveBeenCalledTimes(1);
});

it('ignores a response for an earlier player capability', async () => {
  let resolve;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(done => { resolve = done; })));
  const onSessionInvalid = vi.fn();
  const { rerender } = render(<PlayerCardView roomData={roomData} onSessionInvalid={onSessionInvalid} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: false }));
  rerender(<PlayerCardView roomData={{ ...roomData, playerCapability: 'new-capability' }} onSessionInvalid={onSessionInvalid} />);
  await act(async () => resolve({ status: 403 }));
  expect(onSessionInvalid).not.toHaveBeenCalled();
});

it('ignores a late rejection after unmount', async () => {
  let resolve;
  vi.stubGlobal('fetch', vi.fn(() => new Promise(done => { resolve = done; })));
  const onSessionInvalid = vi.fn();
  const { unmount } = render(<PlayerCardView roomData={roomData} onSessionInvalid={onSessionInvalid} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: false }));
  unmount();
  await act(async () => resolve({ status: 403 }));
  expect(onSessionInvalid).not.toHaveBeenCalled();
});

it('still synchronizes on successful player join without an authorization request', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<PlayerCardView roomData={roomData} onSessionInvalid={vi.fn()} />);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  act(() => joinRoom.mock.calls[0][3]({ success: true }));
  expect(socket.emit).toHaveBeenCalledWith('sync-game-state', { roomCode: 'ABC123', playerId: 'p1' }, expect.any(Function));
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['optional', 'disabled'])('does not show player music controls when playback is %s', (playerPlayback) => {
  const playerRoom = { ...roomData, room: { config: { gameModes: ['line'], multimediaPolicy: { playerPlayback } } } };
  render(<PlayerCardView roomData={playerRoom} />);
  expect(screen.queryByTestId('player-music-control')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /CANTAR BINGO/ })).toBeInTheDocument();
});

it('keeps the bingo action outside the card and claims the chosen mode', () => {
  const { container } = render(<PlayerCardView roomData={roomData} />);
  const scroll = container.querySelector('.player-game-scroll');
  const controls = container.querySelector('.player-bottom-controls');
  expect(scroll).toContainElement(screen.getAllByTestId('bingo-card-cell')[0]);
  expect(scroll).not.toContainElement(controls);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: /CANTAR BINGO/ }));
  const dialog = screen.getByRole('dialog', { name: /modalidad completaste/i });
  fireEvent.click(within(dialog).getByRole('button', { name: '4 ESQUINAS' }));
  expect(socket.emit).toHaveBeenCalledWith('claim-bingo', expect.objectContaining({ bingoType: 'fourCorners' }));
  expect(screen.queryByRole('dialog', { name: /modalidad completaste/i })).not.toBeInTheDocument();
});

it('claims the sole selected mode directly', () => {
  const singleMode = { ...roomData, room: { config: { gameModes: ['line'] } } };
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<PlayerCardView roomData={singleMode} />);
  fireEvent.click(screen.getByRole('button', { name: /CANTAR BINGO/ }));
  expect(socket.emit).toHaveBeenCalledWith('claim-bingo', expect.objectContaining({ bingoType: 'line' }));
  expect(screen.queryByRole('dialog', { name: /modalidad completaste/i })).not.toBeInTheDocument();
});

it('keeps the bingo action visible and disables it while waiting or paused', () => {
  render(<PlayerCardView roomData={{ ...roomData, gameState: 'waiting' }} />);
  const button = screen.getByRole('button', { name: /CANTAR BINGO/ });
  expect(button).toBeDisabled();
  expect(screen.getByText(/Disponible cuando comience/)).toBeInTheDocument();
  act(() => handlers['game-state-changed']({ state: 'playing' }));
  expect(button).toBeEnabled();
  fireEvent.click(button);
  expect(screen.getByRole('dialog', { name: /modalidad completaste/i })).toBeInTheDocument();
  act(() => handlers['game-state-changed']({ state: 'paused' }));
  expect(button).toBeDisabled();
  expect(screen.getByText(/Disponible cuando se reanude/)).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: /modalidad completaste/i })).not.toBeInTheDocument();
  act(() => handlers['game-state-changed']({ state: 'playing' }));
  expect(button).toBeEnabled();
  expect(screen.queryByRole('dialog', { name: /modalidad completaste/i })).not.toBeInTheDocument();
});

it('does not replace a newer game start with an older sync response', async () => {
  let syncCallback;
  joinRoom.mockImplementationOnce((code, id, credentials, callback) => callback({ success: true }));
  socket.emit.mockImplementationOnce((event, payload, callback) => {
    if (event === 'sync-game-state') syncCallback = callback;
  });
  render(<PlayerCardView roomData={{ ...roomData, gameState: 'waiting' }} />);
  await waitFor(() => expect(syncCallback).toBeTypeOf('function'));
  act(() => handlers['game-state-changed']({ state: 'playing' }));
  expect(screen.getByRole('button', { name: /CANTAR BINGO/ })).toBeEnabled();
  act(() => syncCallback({ success: true, data: { gameState: 'waiting' } }));
  expect(screen.getByRole('button', { name: /CANTAR BINGO/ })).toBeEnabled();
});

it('keeps the local exit action inside the player header', () => {
  const onLocalExit = vi.fn();
  const { container } = render(<PlayerCardView roomData={roomData} onLocalExit={onLocalExit} />);
  const button = screen.getByRole('button', { name: 'Salir' });
  expect(container.querySelector('.player-header')).toContainElement(button);
  fireEvent.click(button);
  expect(onLocalExit).toHaveBeenCalledTimes(1);
});

it('shows the active winning patterns before a claim and updates them on sync', () => {
  render(<PlayerCardView roomData={roomData} />);
  expect(screen.getByText('Patrones para ganar: LÍNEA, 4 ESQUINAS')).toBeInTheDocument();
  act(() => handlers['game-state-update']({ gameModes: ['centralCross'] }));
  expect(screen.getByText('Patrón para ganar: CRUZ CENTRAL')).toBeInTheDocument();
  expect(screen.queryByText(/Patrones para ganar/)).not.toBeInTheDocument();
  act(() => handlers['game-state-update']({ gameModes: ['full'] }));
  expect(screen.getByText('Patrón para ganar: CARTÓN LLENO')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /CANTAR BINGO/ })).toBeInTheDocument();
});

it('waits for the initial connection before joining so the provider does not also rejoin', async () => {
  socket.connected = false;
  render(<PlayerCardView roomData={roomData} />);
  await act(async () => {});
  expect(joinRoom).not.toHaveBeenCalled();
  socket.connected = true;
  await act(async () => { handlers.connect(); });
  expect(joinRoom).toHaveBeenCalledTimes(1);
});

it('joins once under StrictMode and receives the active ballot during sync', async () => {
  joinRoom.mockImplementationOnce((code, id, credentials, callback) => callback({ success: true }));
  socket.emit.mockImplementationOnce((event, payload, callback) => {
    if (event === 'sync-game-state') {
      handlers['game-state-update']?.({ tieBreak: { active: true, status: 'voting', candidates: [
        { performerId: 'p1', performerName: 'Ana' }, { performerId: 'p2', performerName: 'Luis' }
      ] } });
      callback({ success: true, data: {} });
    }
  });
  render(<StrictMode><PlayerCardView roomData={roomData} /></StrictMode>);
  await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1));
  expect(screen.getByText(/👤 Ana/)).toBeInTheDocument();
  expect(screen.getByText(/👤 Luis/)).toBeInTheDocument();
});

it('restores named tie-break candidates and sends votes for their identities', () => {
  render(<PlayerCardView roomData={roomData} />);
  act(() => handlers['game-state-update']({ tieBreak: { active: true, status: 'voting', candidates: [
    { performerId: 'p1', performerName: 'Ana' }, { performerId: 'p2', performerName: 'Luis' }
  ] } }));
  expect(screen.getByText(/👤 Ana/)).toBeInTheDocument();
  expect(screen.getByText(/👤 Luis/)).toBeInTheDocument();
  const buttons = screen.getByRole('dialog', { name: 'Votación de desempate' }).querySelectorAll('button');
  expect(buttons).toHaveLength(10);
  fireEvent.click(buttons[4]);
  fireEvent.click(buttons[9]);
  expect(socket.emit).toHaveBeenCalledWith('cast-tiebreak-vote', { roomCode: 'ABC123', voterId: 'p1', performerId: 'p1', stars: 5 });
  expect(socket.emit).toHaveBeenCalledWith('cast-tiebreak-vote', { roomCode: 'ABC123', voterId: 'p1', performerId: 'p2', stars: 5 });
  expect(screen.getByText(/Has votado por todos/)).toBeInTheDocument();
});

it('shows the verified winning mode from the server', () => {
  render(<PlayerCardView roomData={roomData} />);
  act(() => handlers['bingo-verified']({ playerId: 'p1', bingoType: 'fourCorners' }));
  expect(screen.getByText(/Patrón ganador: 4 ESQUINAS/)).toBeInTheDocument();
});

it('sincroniza la cuenta regresiva de un reto con los eventos del servidor', () => {
  render(<PlayerCardView roomData={roomData} />);
  act(() => handlers['challenge-triggered']({ type: 'dance', duration: 47, player: { id: 'p1' } }));
  expect(screen.getByTestId('challenge-clock')).toHaveTextContent('47');
  act(() => handlers['challenge-countdown']({ timeLeft: 31 }));
  expect(screen.getByTestId('challenge-clock')).toHaveTextContent('31');
  act(() => handlers['challenge-countdown']({ timeLeft: -1 }));
  expect(screen.getByTestId('challenge-clock')).toHaveTextContent('31');
  act(() => handlers['challenge-complete']({}));
  expect(screen.queryByTestId('challenge-clock')).not.toBeInTheDocument();
});
