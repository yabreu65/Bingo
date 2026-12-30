import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import ChallengeModal from './ChallengeModal';

vi.mock('../../context/useGame', () => ({ useGame: () => ({}) }));
vi.mock('../Music/DeezerPlayer', () => ({ default: () => null }));
vi.mock('../Recording/RecordingChallenge', () => ({ default: () => null }));

describe('adivinanza', () => {
  it('permite seleccionar una opción sin escribir la respuesta', () => {
    const complete = vi.fn();
    render(<ChallengeModal externalCompleteChallenge={complete} externalActiveChallenge={{
      type: 'riddle', player: { name: 'Ana' }, data: { prompt: '¿Qué soy?', options: ['reloj', 'árbol', 'nube'] }
    }} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'árbol' }));
    expect(complete).toHaveBeenCalledWith(true, 1);
  });

  it('muestra indisponibilidad para un reto antiguo sin opciones', () => {
    const complete = vi.fn();
    render(<ChallengeModal externalCompleteChallenge={complete} externalActiveChallenge={{ type: 'riddle', player: { name: 'Ana' }, data: { prompt: '¿Qué soy?' } }} />);
    expect(screen.getByText(/adivinanza no disponible/i)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([[true, 'correcta'], [false, 'incorrecta']])('muestra el resultado recibido %s', (success, message) => {
    render(<ChallengeModal externalTriviaResult={{ result: { answer: 'reloj', success } }} externalActiveChallenge={{ type: 'riddle', player: { name: 'Ana' }, data: { prompt: '¿Qué soy?', options: ['reloj', 'nube'] } }} />);
    expect(screen.getByText(new RegExp(`respuesta ${message}`, 'i'))).toBeTruthy();
  });
});
