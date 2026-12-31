import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import toast from 'react-hot-toast';
import OrganizerDashboard from './OrganizerDashboard';

const socketTest = vi.hoisted(() => {
  const listeners = {};
  return {
    listeners,
    socket: { on: vi.fn((name, callback) => { listeners[name] = callback; }), off: vi.fn(), emit: vi.fn() },
    joinRoom: vi.fn()
  };
});

vi.mock('../../context/useSocket', () => ({
  useSocket: () => ({ socket: socketTest.socket, joinRoom: socketTest.joinRoom })
}));

vi.mock('../../utils/networkUtils', () => ({ getShareableUrl: () => 'http://192.0.2.15:5190' }));
vi.mock('../../context/SocketContext', () => ({ SocketProvider: ({ children }) => children }));
vi.mock('../TVDisplay/TVDisplay', () => ({ default: ({ roomCode, tvCapability }) => (
  <p>{roomCode === 'ABC123' && tvCapability === 'tv-only' ? 'TV de la sala' : 'TV sin autorización'}</p>
) }));

vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn(), info: vi.fn() }
}));

const roomData = {
  roomCode: 'ABC123',
  playerId: 'owner-1',
  playerName: 'Organizador',
  hostCapability: 'test-only',
  tvCapability: 'tv-only',
  isHost: true,
  room: {
    code: 'ABC123',
    players: [{ _id: 'owner-1', name: 'Organizador', isHost: true, isConnected: true }],
    config: { gameMode: 'line', gameModes: ['line', 'fourCorners', 'centralCross'], eventMode: 'LOCAL' }
  }
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Organizador: autorización de sesión', () => {
  it('verifica un rechazo inicial sin interpretar el mensaje y notifica solo un 403 definitivo', async () => {
    const onSessionInvalid = vi.fn();
    const fetch = vi.fn((url) => Promise.resolve(url.includes('/api/players/')
      ? { ok: false, status: 403 }
      : { ok: true, json: async () => ({ players: [], availableCards: [] }) }));
    vi.stubGlobal('fetch', fetch);
    render(<OrganizerDashboard roomData={roomData} onSessionInvalid={onSessionInvalid} />);
    await waitFor(() => expect(socketTest.joinRoom).toHaveBeenCalled());
    act(() => socketTest.joinRoom.mock.calls[0][3]({ success: false, error: 'error genérico' }));
    await waitFor(() => expect(onSessionInvalid).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/players/owner-1'), {
      headers: { 'x-room-host-capability': 'test-only' }
    });
    expect(onSessionInvalid).toHaveBeenCalledWith({ roomCode: 'ABC123', playerId: 'owner-1' });
  });

  it('preserva la sesión ante error temporal y verifica otra vez al reconectar', async () => {
    const onSessionInvalid = vi.fn();
    const verification = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: false, status: 403 });
    const fetch = vi.fn((url) => url.includes('/api/players/') ? verification() : Promise.resolve({ ok: true, json: async () => ({ players: [], availableCards: [] }) }));
    vi.stubGlobal('fetch', fetch);
    render(<OrganizerDashboard roomData={roomData} onSessionInvalid={onSessionInvalid} />);
    await waitFor(() => expect(socketTest.joinRoom).toHaveBeenCalled());
    act(() => socketTest.joinRoom.mock.calls[0][3]({ success: false, error: 'Credencial de anfitrión inválida' }));
    await waitFor(() => expect(verification).toHaveBeenCalledTimes(1));
    expect(onSessionInvalid).not.toHaveBeenCalled();
    await act(async () => { await socketTest.listeners.connect(); });
    await waitFor(() => expect(onSessionInvalid).toHaveBeenCalledTimes(1));
  });

  it('no invalida la sesión por un error 500 ni por una respuesta tardía tras desmontar', async () => {
    const onSessionInvalid = vi.fn();
    let resolveVerification;
    const fetch = vi.fn((url) => url.includes('/api/players/')
      ? new Promise(resolve => { resolveVerification = resolve; })
      : Promise.resolve({ ok: true, json: async () => ({ players: [], availableCards: [] }) }));
    vi.stubGlobal('fetch', fetch);
    const { unmount } = render(<OrganizerDashboard roomData={roomData} onSessionInvalid={onSessionInvalid} />);
    await waitFor(() => expect(socketTest.joinRoom).toHaveBeenCalled());
    act(() => socketTest.joinRoom.mock.calls[0][3]({ success: false }));
    await act(async () => resolveVerification({ ok: false, status: 500 }));
    expect(onSessionInvalid).not.toHaveBeenCalled();
    act(() => { socketTest.listeners.connect(); });
    unmount();
    await act(async () => resolveVerification({ ok: false, status: 403 }));
    expect(onSessionInvalid).not.toHaveBeenCalled();
  });

  it('restaura el estado final sin duplicar la unión bajo StrictMode', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ players: [], availableCards: [] }) }));
    render(<StrictMode><OrganizerDashboard roomData={roomData} onSessionInvalid={vi.fn()} /></StrictMode>);
    await waitFor(() => expect(socketTest.joinRoom).toHaveBeenCalledTimes(1));
    act(() => socketTest.joinRoom.mock.calls[0][3]({ success: true }));
    const sync = socketTest.socket.emit.mock.calls.find(([event]) => event === 'sync-dashboard');
    expect(sync).toBeDefined();
    act(() => sync[2]({ success: true, data: { room: roomData.room, gameState: 'finished', currentNumber: 42, calledNumbers: [12, 42] } }));
    expect(screen.getByText('Finalizado')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThan(0);
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('mantiene sincronización al unirse correctamente', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ players: [], availableCards: [] }) });
    vi.stubGlobal('fetch', fetch);
    render(<OrganizerDashboard roomData={roomData} onSessionInvalid={vi.fn()} />);
    await waitFor(() => expect(socketTest.joinRoom).toHaveBeenCalled());
    act(() => socketTest.joinRoom.mock.calls[0][3]({ success: true }));
    expect(socketTest.socket.emit).toHaveBeenCalledWith('sync-dashboard', expect.objectContaining({ roomCode: 'ABC123' }), expect.any(Function));
    expect(fetch.mock.calls.filter(([url]) => url.includes('/api/players/'))).toHaveLength(0);
  });
});

describe('Organizador: jerarquía visual y navegación móvil', () => {
  it('ofrece cuatro secciones móviles con Juego como sección inicial', () => {
    const { container } = render(<OrganizerDashboard roomData={roomData} />);
    const dashboard = container.querySelector('.organizer-dashboard');
    expect(dashboard).toHaveAttribute('data-mobile-view', 'juego');
    const nav = screen.getByRole('navigation', { name: 'Secciones del organizador' });
    expect(nav.querySelectorAll('button')).toHaveLength(4);
    const juego = screen.getByRole('button', { name: /Juego/i });
    expect(juego).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Retos/i }));
    expect(dashboard).toHaveAttribute('data-mobile-view', 'retos');
    expect(screen.getByRole('button', { name: /Retos/i })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Jugadores/i }));
    expect(dashboard).toHaveAttribute('data-mobile-view', 'jugadores');
    fireEvent.click(screen.getByRole('button', { name: /Acceso/i }));
    expect(dashboard).toHaveAttribute('data-mobile-view', 'acceso');
    fireEvent.click(juego);
    expect(dashboard).toHaveAttribute('data-mobile-view', 'juego');
  });

  it('coloca número y controles antes de los retos, con panes independientes', () => {
    const { container } = render(<OrganizerDashboard roomData={roomData} />);
    const panes = [...container.querySelectorAll('.organizer-main > .organizer-pane')];
    expect(panes.map(node => node.getAttribute('data-mobile-section'))).toEqual(['juego', 'retos', 'juego']);
    expect(panes[0]).toHaveTextContent('Número Cantado');
    expect(panes[0]).toHaveTextContent('Controles del Juego');
    expect(panes[1]).toHaveTextContent('Eventos Especiales');
    expect(panes[1]).toHaveTextContent('Lanzar Karaoke');
    expect(panes[1]).not.toHaveTextContent('Canto congelado');
    const aside = container.querySelector('.organizer-aside');
    expect([...aside.querySelectorAll(':scope > [data-mobile-section]')].map(el => el.dataset.mobileSection))
      .toEqual(['acceso', 'jugadores']);
    const actions = container.querySelector('.organizer-access-actions');
    expect(actions).toHaveClass('flex', 'flex-col', 'gap-2');
    expect(actions.querySelectorAll('button')).toHaveLength(2);
    expect(actions).toHaveTextContent('Copiar URL');
    expect(actions).toHaveTextContent('Abrir TV');
    expect(container).not.toHaveTextContent('Playlist A');
    expect(container).toHaveTextContent('Repertorio');
  });
});

it("keeps device exit in the organizer header and explains the pre-game number", () => {
  const { container } = render(<OrganizerDashboard roomData={roomData} onLocalExit={vi.fn()} />);
  expect(container.querySelector(".organizer-header")).toHaveTextContent("Panel del organizador");
  expect(container.querySelector(".organizer-header button.organizer-device-exit")).toHaveTextContent("Salir de este dispositivo");
  expect(container.querySelector(".organizer-current-number")).toHaveTextContent("El primer número aparecerá al iniciar la partida.");
});


describe('Organizador: abrir TV local', () => {
  it('abre la TV en el origen del panel sin credenciales en el enlace', () => {
    const popup = { postMessage: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(popup);
    try {
      render(<OrganizerDashboard roomData={roomData} />);
      fireEvent.click(screen.getByRole('button', { name: 'Abrir TV' }));
      fireEvent.click(screen.getByRole('button', { name: 'Abrir TV en otra ventana' }));
      expect(open).toHaveBeenCalledWith(`${window.location.origin}/tv/ABC123`, 'bingo-tv-ABC123');
      act(() => window.dispatchEvent(new MessageEvent('message', {
        origin: window.location.origin,
        source: popup,
        data: { type: 'bingo-tv-ready', roomCode: 'ABC123' }
      })));
      expect(screen.queryByRole('dialog', { name: 'Pantalla de TV' })).not.toBeInTheDocument();
    } finally { open.mockRestore(); }
  });

  it('muestra la TV autorizada en el panel sin depender de ventanas nuevas y permite cerrarla', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      render(<OrganizerDashboard roomData={roomData} />);
      fireEvent.click(screen.getByRole('button', { name: 'Abrir TV' }));
      expect(await screen.findByText('TV de la sala')).toBeVisible();
      expect(screen.getByRole('dialog', { name: 'Pantalla de TV' })).toBeVisible();
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Abrir TV en otra ventana' }));
      expect(open).toHaveBeenCalledOnce();
      expect(screen.getByRole('dialog', { name: 'Pantalla de TV' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Volver al panel' }));
      expect(screen.queryByRole('dialog', { name: 'Pantalla de TV' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Abrir TV' })).toBeVisible();
    } finally { open.mockRestore(); }
  });
});

describe('Organizador: copiar enlaces', () => {
  it('confirma solo cuando el portapapeles copió el enlace', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<OrganizerDashboard roomData={roomData} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar URL' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('http://192.0.2.15:5190/player/ABC123'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('URL copiada!', expect.any(Object)));
    expect(screen.queryByLabelText('Enlace para copiar manualmente')).not.toBeInTheDocument();
  });

  it('muestra el enlace seleccionable si el portapapeles es rechazado', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<OrganizerDashboard roomData={roomData} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar URL' }));
    const input = await screen.findByLabelText('Enlace para copiar manualmente');
    expect(input).toHaveValue('http://192.0.2.15:5190/player/ABC123');
    expect(toast.success).not.toHaveBeenCalledWith('URL copiada!', expect.any(Object));
  });

  it('utiliza la copia alternativa del navegador en una red local HTTP', async () => {
    vi.stubGlobal('navigator', {});
    const copy = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', { value: copy, configurable: true });
    try {
      render(<OrganizerDashboard roomData={roomData} />);
      fireEvent.click(screen.getByRole('button', { name: 'Copiar URL' }));
      expect(copy).toHaveBeenCalledWith('copy');
      expect(toast.success).toHaveBeenCalledWith('URL copiada!', expect.any(Object));
      expect(screen.queryByLabelText('Enlace para copiar manualmente')).not.toBeInTheDocument();
    } finally {
      delete document.execCommand;
    }
  });

  it('permite seleccionar el enlace cuando no existe API de portapapeles', async () => {
    vi.stubGlobal('navigator', {});
    render(<OrganizerDashboard roomData={roomData} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar URL' }));
    expect(await screen.findByLabelText('Enlace para copiar manualmente')).toHaveValue('http://192.0.2.15:5190/player/ABC123');
  });
});

describe('Organizador: enlace temporal de TV visible', () => {
  it.each(['LOCAL', 'REMOTE_PRESENTIAL', 'DISTRIBUTED', undefined])(
    'muestra la opción en la modalidad %s',
    (mode) => {
      const room = { ...roomData, room: { ...roomData.room, config: { ...roomData.room.config, eventMode: mode } } };
      render(<OrganizerDashboard roomData={room} />);
      expect(screen.getByRole('button', { name: 'Generar enlace TV' })).toBeVisible();
    }
  );

  it('genera el enlace desde una sala local y mantiene la opción disponible', async () => {
    const token = 'a'.repeat(43);
    const fetchMock = vi.fn(url => Promise.resolve(url.endsWith('/tv-authorization')
      ? { ok: true, json: async () => ({ tvToken: token, expiresAt: new Date(Date.now() + 60000).toISOString() }) }
      : { ok: true, json: async () => ({ players: [], availableCards: [] }) }));
    vi.stubGlobal('fetch', fetchMock);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<OrganizerDashboard roomData={roomData} />);
      fireEvent.click(screen.getByRole('button', { name: 'Generar enlace TV' }));
      expect(await screen.findByLabelText('Enlace temporal de TV')).toHaveValue(
        `http://192.0.2.15:5190/tv/ABC123?tvToken=${token}`
      );
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/rooms/ABC123/tv-authorization'), expect.objectContaining({
        method: 'POST', headers: { 'x-room-host-capability': 'test-only' }
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Generar nuevo enlace TV' }));
      expect(confirm).toHaveBeenCalled();
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/tv-authorization'))).toHaveLength(1);
    } finally { confirm.mockRestore(); }
  });
});
