import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LandingPage from './LandingPage';

it('muestra la portada y distingue el cartón de ejemplo de una partida activa', () => {
  const { container } = render(<LandingPage onStartGame={vi.fn()} />);

  expect(container.querySelector('.snow-container, .snowflakes-container, .snowflake')).toBeNull();
  expect(screen.getByText('Bingo Bailable')).toBeInTheDocument();
  expect(screen.getByText(/Tema navideño/i)).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1, name: /Cantá bingo.*Que siga la fiesta/i })).toBeInTheDocument();
  const sample = screen.getByRole('figure', { name: /Cartón de ejemplo/i });
  expect(within(sample).queryByRole('button')).not.toBeInTheDocument();
});

it('mantiene la acción de entrada y no la retrasa con animaciones', () => {
  const start = vi.fn();
  render(<LandingPage onStartGame={start} />);
  fireEvent.click(screen.getByRole('button', { name: 'Comenzar a Jugar' }));
  expect(start).toHaveBeenCalledTimes(1);
});
