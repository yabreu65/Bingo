import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const frontend = join(root, 'bingo-react');
const fixture = mkdtempSync(join(frontend, '.tv-responsive-'));
const fixtureName = fixture.slice(frontend.length + 1);
const server = createServer();
await new Promise((resolvePromise, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolvePromise);
});
const port = server.address().port;
await new Promise(resolvePromise => server.close(resolvePromise));

writeFileSync(join(fixture, 'index.html'), '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
writeFileSync(join(fixture, 'fixture.jsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { SocketContext } from '../src/context/SocketContextValue';
import TVDisplay from '../src/components/TVDisplay/TVDisplay';
import '../src/index.css';
import '../src/App.css';
const handlers = {};
window.tvTestHandlers = handlers;
const socket = { connected: true, on: (name, fn) => { handlers[name] = fn; }, off: name => { delete handlers[name]; }, emit: () => {} };
createRoot(document.getElementById('root')).render(
  <SocketContext.Provider value={{ socket }}><TVDisplay roomCode="ABC123" tvSessionToken={'s'.repeat(43)} /></SocketContext.Provider>
);
`);
const vite = spawn(process.execPath, [join(frontend, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: frontend, stdio: 'ignore'
});
let browser;
try {
  const url = `http://127.0.0.1:${port}/${fixtureName}/index.html`;
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url)).ok) { ready = true; break; } } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  assert.ok(ready, 'El servidor de prueba no inició');
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}), args: ['--mute-audio'] });
  const sizes = [[640,360], [768,432], [854,480], [1024,576], [1024,768], [1280,720], [1366,768], [1920,1080], [3840,2160]];
  for (const [width, height] of sizes) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.route(/\/(music|sounds)\//, route => route.abort());
    await page.addInitScript(() => {
      HTMLMediaElement.prototype.play = () => Promise.resolve();
      HTMLMediaElement.prototype.pause = () => {};
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.tvTestHandlers?.['room-info']));
    await page.evaluate(() => window.tvTestHandlers['room-info']({ code: 'ABC123', playerCount: 4, config: { eventMode: 'LOCAL' } }));
    await page.waitForTimeout(650);
    const waiting = await page.evaluate(() => {
      const card = document.querySelector('.qr-content');
      const qr = document.querySelector('.qr-code-container');
      const button = document.querySelector('.tv-remote-audio-setup button');
      const inside = (parent, element) => {
        if (!parent || !element) return false;
        const p = parent.getBoundingClientRect(), r = element.getBoundingClientRect();
        return r.left >= p.left - 1 && r.right <= p.right + 1 && r.top >= p.top - 1 && r.bottom <= p.bottom + 1 &&
          r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      };
      return { qrVisible: inside(card, qr), buttonVisible: inside(card, button), clipped: card.scrollHeight > card.clientHeight + 1 };
    });
    assert.ok(waiting.qrVisible && waiting.buttonVisible && !waiting.clipped, `${width}x${height}: espera recortada ${JSON.stringify(waiting)}`);

    await page.evaluate(() => {
      window.tvTestHandlers['game-state-changed']({ state: 'playing' });
      for (const n of [3,12,17,29,33,48,52,71]) window.tvTestHandlers['number-called']({ number: n });
    });
    await page.waitForTimeout(750);
    const game = await page.evaluate(() => {
      const parent = document.querySelector('.called-numbers-list').getBoundingClientRect();
      const boxes = [...document.querySelectorAll('.called-number-item')].map(e => e.getBoundingClientRect());
      const overlapping = boxes.some((a, i) => boxes.some((b, j) => i < j &&
        a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1));
      const inside = boxes.every(r => r.left >= parent.left - 1 && r.right <= parent.right + 1 && r.top >= parent.top - 1 && r.bottom <= parent.bottom + 1);
      const panels = ['.grid-video','.grid-game-info','.grid-called-numbers'].every(selector => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      });
      return { count: boxes.length, overlapping, inside, panels, documentWidth: document.documentElement.scrollWidth };
    });
    assert.ok(game.count === 8 && !game.overlapping && game.inside && game.panels && game.documentWidth <= width,
      `${width}x${height}: juego no ajustado ${JSON.stringify(game)}`);

    await page.evaluate(() => window.tvTestHandlers['challenge-triggered']({
      type: 'riddle', challengeId: 'test-riddle', duration: 30, player: { id: 'p1', name: 'Yoryi' },
      data: { prompt: 'Tengo ciudades sin casas y ríos sin agua. ¿Qué soy?', options: ['una novela', 'un mapa', 'una ventana', 'una fotografía'] }
    }));
    await page.waitForTimeout(700);
    const challenge = await page.evaluate(() => {
      const card = document.querySelector('.challenge-overlay .challenge-content');
      const timer = card?.querySelector('.challenge-timer');
      const options = [...(card?.querySelectorAll('ol li') || [])];
      const p = card?.getBoundingClientRect();
      const inside = e => { const r = e.getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && r.left >= p.left - 1 && r.right <= p.right + 1; };
      return { options: options.length, optionsVisible: options.every(inside), timerVisible: timer && inside(timer), clipped: card.scrollHeight > card.clientHeight + 1 };
    });
    assert.ok(challenge.options === 4 && challenge.optionsVisible && challenge.timerVisible && !challenge.clipped,
      `${width}x${height}: reto recortado ${JSON.stringify(challenge)}`);
    await page.evaluate(() => {
      window.tvTestHandlers['challenge-complete']({});
      window.tvTestHandlers['challenge-triggered']({
        type: 'trivia', challengeId: 'test-trivia', duration: 30, player: { id: 'p1', name: 'Yoryi' },
        data: { question: '¿Cuál es la capital de Venezuela?', options: ['Caracas', 'Mérida', 'Valencia', 'Barquisimeto'] }
      });
    });
    await page.waitForTimeout(700);
    const trivia = await page.evaluate(() => {
      const card = document.querySelector('.challenge-overlay .challenge-content');
      const options = [...(card?.querySelectorAll('.tv-trivia-option') || [])];
      const p = card?.getBoundingClientRect();
      const inside = element => { const r = element.getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && r.left >= p.left - 1 && r.right <= p.right + 1; };
      const timer = card?.querySelector('.challenge-timer');
      return { count: options.length, optionsVisible: options.every(inside), timerVisible: timer && inside(timer), clipped: card.scrollHeight > card.clientHeight + 1 };
    });
    assert.ok(trivia.count === 4 && trivia.optionsVisible && trivia.timerVisible && !trivia.clipped,
      `${width}x${height}: trivia recortada ${JSON.stringify(trivia)}`);

    await page.evaluate(() => {
      window.tvTestHandlers['challenge-complete']({});
      window.tvTestHandlers['challenge-triggered']({
        type: 'trivia', challengeId: 'manual-trivia', duration: 30,
        player: { id: 'm1', name: 'Ana', isManual: true, cardNumber: 12 },
        data: { question: '¿Cuál es la capital de Venezuela?', options: ['Caracas', 'Mérida', 'Valencia', 'Barquisimeto'] }
      });
    });
    await page.waitForTimeout(700);
    const manual = await page.evaluate(() => {
      const card = document.querySelector('.challenge-overlay .challenge-content');
      const buttons = [...(card?.querySelectorAll('.tv-manual-answer button') || [])];
      const p = card?.getBoundingClientRect();
      const inside = element => { const r = element.getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && r.left >= p.left - 1 && r.right <= p.right + 1; };
      return { count: buttons.length, visible: buttons.every(inside), clipped: card.scrollHeight > card.clientHeight + 1 };
    });
    assert.ok(manual.count === 4 && manual.visible && !manual.clipped,
      `${width}x${height}: trivia manual recortada ${JSON.stringify(manual)}`);

    await page.evaluate(() => {
      window.tvTestHandlers['challenge-complete']({});
      window.tvTestHandlers['tiebreak-started']({});
      window.tvTestHandlers['tiebreak-ready-for-performer']({
        message: '¡Desempate!', performerName: 'Yoryi', performerNumber: 1, totalPerformers: 2, performerId: 'p1'
      });
    });
    await page.waitForTimeout(700);
    const tie = await page.evaluate(() => {
      const overlay = document.querySelector('.tiebreak-overlay');
      const button = overlay?.querySelector('button');
      const r = button?.getBoundingClientRect();
      return { visible: Boolean(r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight),
        clipped: overlay.scrollHeight > overlay.clientHeight + 1 || overlay.scrollWidth > overlay.clientWidth + 1 };
    });
    assert.ok(tie.visible && !tie.clipped, `${width}x${height}: desempate recortado ${JSON.stringify(tie)}`);
    console.log(`OK ${width}x${height}: QR, sonido, juego, adivinanza, trivia y desempate`);
    await page.close();
  }
} finally {
  await browser?.close();
  vite.kill('SIGTERM');
  rmSync(fixture, { recursive: true, force: true });
}
