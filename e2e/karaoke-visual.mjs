import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const frontend = join(root, 'bingo-react');
const fixture = mkdtempSync(join(frontend, '.karaoke-visual-'));
const fixtureName = fixture.slice(frontend.length + 1);
const portProbe = createServer();
await new Promise((ok, fail) => { portProbe.once('error', fail); portProbe.listen(0, '127.0.0.1', ok); });
const port = portProbe.address().port;
await new Promise(ok => portProbe.close(ok));
writeFileSync(join(fixture, 'index.html'), '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
writeFileSync(join(fixture, 'fixture.jsx'), `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { KaraokePlayer, KaraokeOrganizer } from '../src/components/Karaoke/KaraokePanels';
import KaraokeTV from '../src/components/Karaoke/KaraokeTV';
import useKaraoke from '../src/components/Karaoke/useKaraoke';
import '../src/index.css';
const state = { mode: 'karaoke', revision: 2, roomCode: 'ABC123', playback: 'playing', currentId: 'a',
 requests: [
  { id:'a', playerId:'p1', playerName:'Ana', song:'Mi canción', artist:'Un artista', videoId:'abcdefghijk', status:'playing' },
  { id:'b', playerId:'p2', playerName:'Luis', song:'Otra canción', artist:'Otro artista', status:'pending' }
 ] };
const handlers = {};
const socket = { connected:true, on:(name, fn)=>{handlers[name]=fn}, off:()=>{}, timeout:()=>({emit:()=>{}}) };
window.sendFixture = () => handlers['karaoke-state']?.(state);
window.YT = { PlayerState: { ENDED: 0 }, Player: class {
 constructor(element, options) {
  const frame = document.createElement('iframe'); frame.title = 'Reproductor simulado'; element.replaceWith(frame);
  this.frame=frame; setTimeout(()=>options.events.onReady({target:this}),0);
 }
 playVideo() {} pauseVideo() {} destroy(){ this.frame.remove(); }
}};
function OrganizerFixture() {
 const karaoke = useKaraoke(socket, 'ABC123', 'test');
 return <KaraokeOrganizer karaoke={karaoke} roomCode="ABC123" gameState="finished" />;
}
const view = new URLSearchParams(location.search).get('view');
createRoot(document.getElementById('root')).render(view === 'tv'
 ? <KaraokeTV state={state} action={()=>{}} />
 : view === 'player' ? <KaraokePlayer socket={socket} roomCode="ABC123" playerId="p2" />
 : <OrganizerFixture />);
setTimeout(()=>window.sendFixture(),150);
`);
const vite = spawn(process.execPath, [join(frontend,'node_modules/vite/bin/vite.js'), '--host','127.0.0.1','--port',String(port),'--strictPort'], {cwd:frontend,stdio:'ignore'});
let browser;
try {
  const url = `http://127.0.0.1:${port}/${fixtureName}/index.html`;
  let ready = false;
  for (let i=0; i<100; i++) {
    try { if ((await fetch(url)).ok) { ready=true; break; } } catch {}
    await new Promise(ok=>setTimeout(ok,100));
  }
  assert.ok(ready);
  const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser=await chromium.launch({headless:true,...(existsSync(chrome)?{executablePath:chrome}:{}),args:['--mute-audio']});
  for (const [width,height] of [[640,360],[1280,720],[1920,1080]]) {
    const page=await browser.newPage({viewport:{width,height}});
    await page.goto(url+'?view=tv');
    await page.getByRole('heading',{name:'Ana'}).waitFor();
    const box=await page.locator('.karaoke-video iframe').boundingBox();
    assert.ok(box && box.width>=200 && box.height>=200 && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height+1, `TV ${width}x${height}: ${JSON.stringify(box)}`);
    assert.ok(await page.getByText(/Próximo: Luis/).isVisible());
    await page.close();
  }
  for (const view of ['player','organizer']) {
    const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1});
    await page.goto(url+'?view='+view);
    await page.getByText('Otra canción',{exact:false}).first().waitFor();
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
    assert.ok(!overflow,`${view}: desborde horizontal`);
    if(view==='player') {
      assert.ok(await page.getByRole('button',{name:'Solicitar canción'}).isVisible());
      assert.ok(await page.getByText(/Posición 1/).isVisible());
    } else {
      assert.ok(await page.getByRole('button',{name:'Finalizar Karaoke'}).isVisible());
      assert.ok(await page.getByRole('button',{name:'Buscar en YouTube'}).isVisible());
    }
    await page.close();
  }
  console.log('Karaoke visual PASS: TV 640/1280/1920 y móvil 390, reproductor simulado.');
} finally {
  if(browser) await browser.close();
  vite.kill('SIGTERM');
  rmSync(fixture,{recursive:true,force:true});
}
