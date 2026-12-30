import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import QuickJoin from './QuickJoin';

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key, callback) => callback() } }); });

describe('QuickJoin', () => {
  it('shows validation errors before making network requests', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<QuickJoin roomCode="ABC123" onJoinComplete={vi.fn()} />);

    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));

    expect(screen.getByText('Por favor ingresa tu nombre')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates a QR guest name before admission without discarding it', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<QuickJoin roomCode="ABC123" onJoinComplete={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana!' } });
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '42' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    expect(screen.getByText('El nombre solo puede contener letras, números y espacios')).toBeInTheDocument();
    expect(screen.getByLabelText('Tu Nombre')).toHaveValue('Ana!');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects card numbers outside the supported range', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<QuickJoin roomCode="ABC123" onJoinComplete={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '201' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));

    expect(screen.getByText('El número de cartón debe estar entre 1 y 200')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('joins the room and selects the requested card with its player capability', async () => {
    const onJoinComplete = vi.fn();
    const playerCapability = 'j'.repeat(43);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          player: { _id: 'player-1' },
          room: { code: 'ABC123' },
          playerCapability
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ bingoCard: { matrix: [], markedCells: [] } }),
      });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('requestAnimationFrame', (callback) => callback());

    render(<QuickJoin roomCode="abc123" onJoinComplete={onJoinComplete} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '42' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(fetchMock.mock.calls[0][0]).toContain('/api/rooms/join');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      roomCode: 'ABC123',
      playerName: 'Ana',
      admissionToken: expect.stringMatching(/^ABC123\.[A-Za-z0-9_-]{43}$/),
    });
    expect(fetchMock.mock.calls[1][0]).toContain('/api/rooms/ABC123/select-card');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      playerId: 'player-1',
      cardNumber: 42,
    });
    expect(fetchMock.mock.calls[1][1].headers).toEqual(expect.objectContaining({
      'x-player-capability': playerCapability
    }));
    await waitFor(() => expect(onJoinComplete).toHaveBeenCalledWith(expect.objectContaining({
      playerCapability
    })));
  });
  it('completes the first automatic selection without waiting for an animation frame', async () => {
    const onJoinComplete = vi.fn();
    const bingoCard = { matrix: [[7]] };
    let resolveCard;
    const cardResponse = new Promise(resolve => { resolveCard = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ player: { _id: 'p', name: 'Ana' }, room: { code: 'ABC123', config: { automaticCards: true } }, playerCapability: 'j'.repeat(43) }) })
      .mockReturnValueOnce(cardResponse);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    render(<QuickJoin roomCode="ABC123" onJoinComplete={onJoinComplete} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByLabelText(/asignación automática/i));
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Tu Nombre')).toBeDisabled();
    expect(onJoinComplete).not.toHaveBeenCalled();
    resolveCard({ ok: true, json: async () => ({ cardNumber: 7, bingoCard }) });
    await waitFor(() => expect(onJoinComplete).toHaveBeenCalledTimes(1));
    expect(onJoinComplete).toHaveBeenCalledWith(expect.objectContaining({
      playerId: 'p', playerName: 'Ana', cardNumber: 7, bingoCard, playerCapability: 'j'.repeat(43)
    }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('allows an automatic card only when the joined room permits it', async () => {
    const onJoinComplete = vi.fn();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ player: { _id: 'p', name: 'Ana' }, room: { code: 'ABC123', config: { automaticCards: true } }, playerCapability: 'j'.repeat(43) }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ cardNumber: 7, bingoCard: { matrix: [[7]] } }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('requestAnimationFrame', callback => callback());
    render(<QuickJoin roomCode="ABC123" onJoinComplete={onJoinComplete} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByLabelText(/asignación automática/i));
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ playerId: 'p', automatic: true });
    await waitFor(() => expect(onJoinComplete).toHaveBeenCalledWith(expect.objectContaining({ playerName: 'Ana', cardNumber: 7 })));
  });

  it('keeps the entered name when a card is unavailable and retries with the same player', async () => {
    const onJoinComplete = vi.fn();
    const guest = { player: { _id: 'p', name: 'Ana' }, room: { code: 'ABC123' }, playerCapability: 'j'.repeat(43) };
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => guest })
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Cartón ocupado' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => guest })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ cardNumber: 43, bingoCard: { matrix: [[43]] } }) });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('requestAnimationFrame', callback => callback());
    render(<QuickJoin roomCode="ABC123" onJoinComplete={onJoinComplete} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '42' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    await screen.findByText('Cartón ocupado');
    expect(screen.getByLabelText('Tu Nombre')).toHaveValue('Ana');
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '43' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    await waitFor(() => expect(onJoinComplete).toHaveBeenCalledWith(expect.objectContaining({ playerName: 'Ana', cardNumber: 43 })));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).admissionToken).toBe(JSON.parse(fetchMock.mock.calls[0][1].body).admissionToken);
  });

  it('recovers the persisted card without selecting it again on retry', async () => {
    const onJoinComplete = vi.fn();
    const bingoCard = { matrix: [[1]], markedCells: [[2, 2], [0, 0]] };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      player: { _id: 'same-player', name: 'Ana', cardNumber: 8, bingoCard },
      room: { code: 'ABC123' }, playerCapability: 'j'.repeat(43)
    }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<QuickJoin roomCode="ABC123" onJoinComplete={onJoinComplete} />);
    fireEvent.change(screen.getByLabelText('Tu Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText(/número de cartón/i), { target: { value: '42' } });
    fireEvent.submit(screen.getByRole('button', { name: /unirse al juego/i }).closest('form'));
    await waitFor(() => expect(onJoinComplete).toHaveBeenCalledWith(expect.objectContaining({
      playerId: 'same-player', cardNumber: 8, bingoCard
    })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

});
