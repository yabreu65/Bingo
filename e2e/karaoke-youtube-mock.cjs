'use strict';
// Loaded only by the isolated E2E process. Never used by the app or deployment.
const actualFetch = global.fetch;
global.fetch = async (input, options) => {
  const url = new URL(String(input));
  if (url.origin !== 'https://www.googleapis.com' || !url.pathname.startsWith('/youtube/v3/')) {
    return actualFetch(input, options);
  }
  if (process.env.KARAOKE_E2E_MOCK !== '1' || process.env.NODE_ENV !== 'test') {
    throw new Error('Karaoke mock requires isolated test mode');
  }
  if (url.pathname.endsWith('/videos')) {
    return new Response(JSON.stringify({ items: [{
      id: url.searchParams.get('id'),
      status: { privacyStatus: 'public', embeddable: true, madeForKids: false },
      snippet: { title: 'Karaoke de prueba' }
    }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ items: [{
    id: { videoId: 'abcdefghijk' }, snippet: { title: 'Karaoke de prueba', channelTitle: 'Canal de prueba' }
  }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};
