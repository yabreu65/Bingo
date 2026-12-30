import { Button } from '../../design-system/primitives';
import './LandingPage.css';

const sampleColumns = ['B', 'I', 'N', 'G', 'O'];
const sampleNumbers = [
  4, 17, 35, 49, 62,
  7, 22, 37, 51, 65,
  9, 25, '★', 53, 68,
  12, 28, 40, 56, 71,
  14, 30, 44, 60, 74,
];

const LandingPage = ({ onStartGame }) => (
  <main className="landing-page" aria-labelledby="landing-title">
    <div className="landing-content">
      <header className="landing-brand">
        <span className="landing-brand-mark" aria-hidden="true">B</span>
        <strong>Bingo Bailable</strong>
        <span className="landing-theme">Tema navideño</span>
      </header>

      <div className="landing-hero">
        <div className="landing-copy">
          <p className="landing-eyebrow">Bingo en vivo</p>
          <h1 id="landing-title">Cantá bingo.<span>Que siga la fiesta.</span></h1>
          <p className="landing-intro">Jugá con amigos, música y retos. El cartón va en el celular; la diversión es de todos.</p>
          <Button className="start-button" onClick={onStartGame}>
            Comenzar a Jugar <span aria-hidden="true">→</span>
          </Button>
          <p className="landing-action-hint">Creá una sala o entrá con un código.</p>
        </div>

        <figure className="landing-board" aria-labelledby="landing-board-caption">
          <figcaption id="landing-board-caption">
            <span>Cartón de ejemplo</span><span aria-hidden="true">01</span>
          </figcaption>
          <div className="landing-board-grid" aria-hidden="true">
            {sampleColumns.map(letter => <span key={letter} className="landing-board-letter">{letter}</span>)}
            {sampleNumbers.map((number, index) => (
              <span key={number} className={index % 6 === 0 ? 'landing-board-cell is-marked' : 'landing-board-cell'}>
                {number}
              </span>
            ))}
          </div>
        </figure>
      </div>

      <ul className="landing-facts" aria-label="Sobre el juego">
        <li><strong>Hasta 50</strong> jugadores</li>
        <li><strong>200</strong> cartones únicos</li>
        <li>En tiempo real</li>
      </ul>
    </div>
  </main>
);

export default LandingPage;
