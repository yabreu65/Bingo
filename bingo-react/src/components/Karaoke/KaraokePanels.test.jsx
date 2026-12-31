import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KaraokeOrganizer } from './KaraokePanels';

const karaoke = { state: { mode: 'bingo', requests: [] }, error: '', action: vi.fn(), search: vi.fn() };

describe('Acceso al karaoke', () => {
  it.each(['waiting', 'finished'])('ofrece karaoke cuando el bingo está en estado %s', gameState => {
    const { unmount } = render(<KaraokeOrganizer karaoke={karaoke} roomCode="ABC123" gameState={gameState} />);
    expect(screen.getByRole('button', { name: 'Iniciar Karaoke' })).toBeInTheDocument();
    unmount();
  });

  it.each(['playing', 'paused'])('no ofrece iniciar karaoke durante el bingo en estado %s', gameState => {
    const { unmount } = render(<KaraokeOrganizer karaoke={karaoke} roomCode="ABC123" gameState={gameState} />);
    expect(screen.queryByRole('button', { name: 'Iniciar Karaoke' })).not.toBeInTheDocument();
    unmount();
  });
});
