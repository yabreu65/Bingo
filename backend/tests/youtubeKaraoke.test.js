const { parseYouTubeVideoId, searchVideos, verifyVideo } = require('../services/youtubeKaraoke');

describe('YouTube karaoke validation', () => {
  const key = process.env.YOUTUBE_DATA_API_KEY;
  beforeEach(() => { process.env.YOUTUBE_DATA_API_KEY = 'test-key'; });
  afterAll(() => {
    if (key === undefined) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = key;
  });

  test.each([
    ['https://www.youtube.com/watch?v=abcdefghijk&t=30', 'abcdefghijk'],
    ['https://youtu.be/abcdefghijk', 'abcdefghijk'],
    ['https://m.youtube.com/shorts/abcdefghijk', 'abcdefghijk'],
    ['abcdefghijk', 'abcdefghijk'],
    ['https://youtube.com.evil.test/watch?v=abcdefghijk', null],
    ['https://youtube.com@evil.test/watch?v=abcdefghijk', null],
    ['https://youtu.be/abcdefghijk/extra', null],
    ['javascript:alert(1)', null]
  ])('parse %s', (input, expected) => expect(parseYouTubeVideoId(input)).toBe(expected));

  test('filters search to embeddable videos without exposing the key', async () => {
    const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
      items: [{ id: { videoId: 'abcdefghijk' }, snippet: { title: 'Canción', channelTitle: 'Canal' } }]
    }) });
    const results = await searchVideos('canción karaoke', mock);
    expect(results).toEqual([{ videoId: 'abcdefghijk', title: 'Canción', channel: 'Canal' }]);
    const url = mock.mock.calls[0][0];
    expect(url.searchParams.get('videoEmbeddable')).toBe('true');
    expect(JSON.stringify(results)).not.toContain('test-key');
  });

  test('accepts only public embeddable videos with verified non-child status', async () => {
    const makeResponse = status => jest.fn().mockResolvedValue({
      ok: true, json: async () => ({ items: [{ id: 'abcdefghijk', status, snippet: { title: 'Canción' } }] })
    });
    const valid = { privacyStatus: 'public', embeddable: true, madeForKids: false };
    await expect(verifyVideo('https://youtu.be/abcdefghijk', makeResponse(valid)))
      .resolves.toEqual({ videoId: 'abcdefghijk', title: 'Canción' });
    for (const status of [
      { ...valid, embeddable: false },
      { ...valid, privacyStatus: 'private' },
      { ...valid, madeForKids: true },
      { privacyStatus: 'public', embeddable: true }
    ]) await expect(verifyVideo('abcdefghijk', makeResponse(status))).rejects.toThrow();
  });

  test('fails closed when the server key is missing or YouTube is unreachable', async () => {
    delete process.env.YOUTUBE_DATA_API_KEY;
    await expect(verifyVideo('abcdefghijk')).rejects.toMatchObject({ code: 'API_NOT_CONFIGURED' });
    process.env.YOUTUBE_DATA_API_KEY = 'test-key';
    await expect(verifyVideo('abcdefghijk', jest.fn().mockRejectedValue(new Error('network'))))
      .rejects.toMatchObject({ code: 'API_UNAVAILABLE' });
  });
});
