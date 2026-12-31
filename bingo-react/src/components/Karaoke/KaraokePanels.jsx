import { useState } from 'react';
import useKaraoke from './useKaraoke';
import './Karaoke.css';

const pending = item => ['pending', 'selected'].includes(item.status);

export function KaraokeOrganizer({ karaoke, roomCode, gameState }) {
  const { state, error, action, search } = karaoke;
  const [videoUrls, setVideoUrls] = useState({});
  const [searchResults, setSearchResults] = useState({});
  const [busy, setBusy] = useState(false);
  const list = state?.requests?.filter(pending) || [];
  const current = state?.requests?.find(item => item.id === state.currentId);
  const run = async operation => { setBusy(true); await operation(); setBusy(false); };
  if (!state) return null;
  if (state.mode !== 'karaoke') return ['waiting', 'finished'].includes(gameState) ? (
    <section className="karaoke-panel">
      <h2>Karaoke</h2>
      <p>{gameState === 'waiting' ? 'Canten en esta sala antes de comenzar el bingo.' : 'Comienza el karaoke en esta sala conservando los resultados del bingo.'}</p>
      <button disabled={busy} onClick={() => run(() => action({ type: 'start' }))}>Iniciar Karaoke</button>
      {error && <p role="alert">{error}</p>}
    </section>
  ) : null;
  return (
    <section className="karaoke-panel">
      <h2>Karaoke · sala {roomCode}</h2>
      <p>En la TV: {current ? `${current.playerName} — ${current.song}` : 'Esperando al siguiente cantante'}</p>
      <div className="karaoke-actions">
        {current && <>
          <button disabled={busy} onClick={() => run(() => action({ type: state.playback === 'paused' ? 'resume' : 'pause' }))}>
            {state.playback === 'paused' ? 'Continuar' : 'Pausar'}
          </button>
          <button disabled={busy} onClick={() => run(() => action({ type: 'finish', id: current.id }))}>Saltar canción</button>
          <button disabled={busy} onClick={() => run(() => action({ type: 'retry', id: current.id }))}>Elegir otro video</button>
        </>}
        <button disabled={busy} onClick={() => run(() => action({ type: 'end' }))}>Finalizar Karaoke</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list.length && <p>Todavía no hay solicitudes pendientes.</p>}
      {list.map((item, index) => (
        <article key={item.id} className="karaoke-request">
          <h3>{index + 1}. {item.playerName} · {item.song} — {item.artist}</h3>
          <p>{item.status === 'selected' ? `Video seleccionado: ${item.videoTitle}` : 'Pendiente de seleccionar video'}</p>
          <div className="karaoke-actions">
            <button disabled={busy} onClick={() => run(async () => {
              const found = await search(`${item.song} ${item.artist} karaoke`);
              if (found) setSearchResults(previous => ({ ...previous, [item.id]: found.results }));
            })}>Buscar en YouTube</button>
            <a target="_blank" rel="noreferrer" href={`https://www.youtube.com/results?search_query=${encodeURIComponent(item.song + ' ' + item.artist + ' karaoke')}`}>Buscar en YouTube en otra pestaña</a>
          </div>
          {(searchResults[item.id] || []).map(result => (
            <button className="karaoke-result" key={result.videoId} disabled={busy}
              onClick={() => run(() => action({ type: 'select', id: item.id, videoUrl: result.videoId }))}>
              {result.title} — {result.channel}
            </button>
          ))}
          <label>Enlace de YouTube
            <input value={videoUrls[item.id] || ''} onChange={event => setVideoUrls(previous => ({ ...previous, [item.id]: event.target.value }))} placeholder="https://www.youtube.com/watch?v=…" />
          </label>
          <div className="karaoke-actions">
            <button disabled={busy || !videoUrls[item.id]} onClick={() => run(() => action({ type: 'select', id: item.id, videoUrl: videoUrls[item.id] }))}>Elegir enlace</button>
            <button disabled={busy || item.status !== 'selected' || !!current} onClick={() => run(() => action({ type: 'play', id: item.id }))}>Reproducir en TV</button>
            <button disabled={busy || index === 0} onClick={() => run(() => action({ type: 'move', id: item.id, direction: 'up' }))}>Subir</button>
            <button disabled={busy || index === list.length - 1} onClick={() => run(() => action({ type: 'move', id: item.id, direction: 'down' }))}>Bajar</button>
            <button disabled={busy} onClick={() => run(() => action({ type: 'cancel', id: item.id }))}>Eliminar</button>
          </div>
        </article>
      ))}
    </section>
  );
}

export function KaraokePlayer({ socket, roomCode, playerId }) {
  const { state, error, action } = useKaraoke(socket, roomCode);
  const [song, setSong] = useState('');
  const [artist, setArtist] = useState('');
  const [busy, setBusy] = useState(false);
  if (state?.mode !== 'karaoke') return null;
  const list = state.requests.filter(pending);
  const current = state.requests.find(item => item.id === state.currentId);
  return (
    <section className="karaoke-panel">
      <h2>🎤 Karaoke</h2>
      <p>Cantando: {current ? `${current.playerName} · ${current.song}` : 'Nadie por ahora'}</p>
      <p>Sigue: {list[0] ? `${list[0].playerName} · ${list[0].song}` : 'Sin solicitudes'}</p>
      <form onSubmit={async event => {
        event.preventDefault(); setBusy(true);
        const result = await action({ type: 'request', song, artist });
        if (result) { setSong(''); setArtist(''); }
        setBusy(false);
      }}>
        <label>Canción<input required maxLength={100} value={song} onChange={event => setSong(event.target.value)} /></label>
        <label>Artista<input required maxLength={100} value={artist} onChange={event => setArtist(event.target.value)} /></label>
        <button disabled={busy}>Solicitar canción</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {list.map((item, index) => item.playerId === playerId && (
        <div className="karaoke-request" key={item.id}>
          <p>Posición {index + 1}: {item.song} — {item.artist}</p>
          <button onClick={() => action({ type: 'cancel', id: item.id })}>Cancelar solicitud</button>
        </div>
      ))}
    </section>
  );
}
