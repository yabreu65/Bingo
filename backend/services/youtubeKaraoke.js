'use strict';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function parseYouTubeVideoId(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  const value = input.trim();
  if (VIDEO_ID.test(value)) return value;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port))) return null;
  const host = url.hostname.toLowerCase();
  let id;
  if (host === 'youtu.be') {
    id = url.pathname.slice(1);
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else if (url.pathname.startsWith('/shorts/')) id = url.pathname.slice('/shorts/'.length);
    else if (url.pathname.startsWith('/embed/')) id = url.pathname.slice('/embed/'.length);
  }
  return typeof id === 'string' && VIDEO_ID.test(id) ? id : null;
}

class YouTubeKaraokeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function requireKey() {
  const key = process.env.YOUTUBE_DATA_API_KEY;
  if (!key || !key.trim()) throw new YouTubeKaraokeError(
    'La búsqueda y reproducción requieren configurar YouTube Data API en el servidor.', 'API_NOT_CONFIGURED'
  );
  return key.trim();
}

async function youtubeRequest(resource, parameters, fetchImpl = fetch) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  url.searchParams.set('key', requireKey());
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
  } catch {
    throw new YouTubeKaraokeError('No se pudo conectar con YouTube. Inténtalo de nuevo.', 'API_UNAVAILABLE');
  }
  if (!response.ok) {
    throw new YouTubeKaraokeError('YouTube no pudo completar la consulta. Revisa la clave o la cuota.', 'API_ERROR');
  }
  try { return await response.json(); } catch {
    throw new YouTubeKaraokeError('YouTube devolvió una respuesta inválida.', 'API_ERROR');
  }
}

async function searchVideos(query, fetchImpl) {
  if (typeof query !== 'string' || query.trim().length < 2 || query.trim().length > 160) {
    throw new YouTubeKaraokeError('Escribe una búsqueda de entre 2 y 160 caracteres.', 'INVALID_SEARCH');
  }
  const result = await youtubeRequest('search', {
    part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '8', q: query.trim()
  }, fetchImpl);
  return (Array.isArray(result.items) ? result.items : []).filter(item =>
    VIDEO_ID.test(item?.id?.videoId || '')
  ).map(item => ({
    videoId: item.id.videoId,
    title: String(item.snippet?.title || '').slice(0, 200),
    channel: String(item.snippet?.channelTitle || '').slice(0, 150)
  }));
}

async function verifyVideo(input, fetchImpl) {
  const id = parseYouTubeVideoId(input);
  if (!id) throw new YouTubeKaraokeError('Enlace de YouTube inválido.', 'INVALID_VIDEO');
  const result = await youtubeRequest('videos', { part: 'snippet,status', id }, fetchImpl);
  const video = Array.isArray(result.items) ? result.items.find(item => item.id === id) : null;
  if (!video || video.status?.privacyStatus !== 'public' || video.status?.embeddable !== true) {
    throw new YouTubeKaraokeError('Este video no está disponible para reproducirse en la TV.', 'VIDEO_UNAVAILABLE');
  }
  // Fail closed: the API must explicitly report the children's designation.
  if (video.status.madeForKids !== false) {
    throw new YouTubeKaraokeError(
      video.status.madeForKids === true
        ? 'Este video está marcado como contenido para niños y no está disponible en este reproductor.'
        : 'No se pudo verificar la clasificación del video.',
      'VIDEO_CHILD_STATUS'
    );
  }
  return { videoId: id, title: String(video.snippet?.title || '').slice(0, 200) };
}

module.exports = { parseYouTubeVideoId, searchVideos, verifyVideo, YouTubeKaraokeError };
