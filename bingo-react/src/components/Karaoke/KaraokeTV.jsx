import { useEffect, useRef, useState } from 'react';
import './Karaoke.css';

let playerApiPromise;
function loadPlayerApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!playerApiPromise) playerApiPromise = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { previous?.(); resolve(window.YT); };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => { playerApiPromise = null; reject(new Error('No se pudo cargar YouTube.')); };
    document.head.appendChild(script);
  });
  return playerApiPromise;
}

export default function KaraokeTV({ state, action }) {
  const current = state.requests.find(item => item.id === state.currentId);
  const next = state.requests.find(item => ['pending', 'selected'].includes(item.status));
  const container = useRef(null);
  const player = useRef(null);
  const playbackRef = useRef(state.playback);
  const actionRef = useRef(action);
  const [message, setMessage] = useState('');
  useEffect(() => { playbackRef.current = state.playback; }, [state.playback]);
  useEffect(() => { actionRef.current = action; }, [action]);

  useEffect(() => {
    if (!current?.videoId || !container.current) return;
    let disposed = false;
    const element = document.createElement('div');
    container.current.replaceChildren(element);
    loadPlayerApi().then(YT => {
      if (disposed) return;
      setMessage('');
      player.current = new YT.Player(element, {
        videoId: current.videoId,
        playerVars: { autoplay: 0, controls: 1, playsinline: 1, origin: window.location.origin },
        events: {
          onReady: event => {
            if (playbackRef.current === 'playing') event.target.playVideo();
          },
          onStateChange: event => {
            if (event.data === YT.PlayerState.ENDED) actionRef.current({ type: 'finish', id: current.id });
          },
          onAutoplayBlocked: () => setMessage('Para comenzar, pulsa reproducir en el video de YouTube.'),
          onError: () => setMessage('Este video no se puede reproducir aquí. El organizador puede elegir otro o saltarlo.')
        }
      });
    }).catch(() => { if (!disposed) setMessage('No se pudo cargar YouTube. Revisa la conexión de la TV.'); });
    return () => { disposed = true; player.current?.destroy(); player.current = null; };
  }, [current?.id, current?.videoId]);

  useEffect(() => {
    if (!player.current) return;
    if (state.playback === 'paused') player.current.pauseVideo?.();
    else if (state.playback === 'playing') player.current.playVideo?.();
  }, [state.playback]);

  return (
    <main className="karaoke-tv">
      <header><h1>🎤 Karaoke</h1><p>Sala {state.roomCode}</p></header>
      {current ? <>
        <div className="karaoke-tv-details">
          <h2>{current.playerName}</h2><p>{current.song} — {current.artist}</p>
        </div>
        <div className="karaoke-video" ref={container} />
        {message && <p role="alert">{message}</p>}
      </> : <div className="karaoke-tv-wait">Esperando al siguiente cantante</div>}
      <footer>Próximo: {next ? `${next.playerName} · ${next.song}` : 'aún no hay solicitudes'}</footer>
    </main>
  );
}
