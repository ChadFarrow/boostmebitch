// Mute and volume (`<VolumeControl>`, docs/ui.md "Mute and volume") in a real
// browser, on a stubbed episode that plays a silent WAV from this script.
//
// What it pins, because each one is wiring a typecheck cannot see:
//   1. the mini-bar shows mute from sm: and the slider from lg:, each at least
//      24×24, and the phone mini-bar shows neither (and does not overflow);
//   2. MUTE mutes the element that plays and says so (aria-pressed, the bolt
//      colour), and a second press unmutes;
//   3. the `m` key toggles it from the page, and not while a field has focus;
//   4. the slider sets the element's volume and `bmb:volume`, its 0 mutes and
//      keeps the last volume, and moving it up unmutes;
//   5. a reload keeps the volume and drops the mute;
//   6. where `volume` is read-only (iOS — faked here by a setter that does
//      nothing, installed before the app runs) the slider is not shown and
//      mute still works.
//
//   npm run dev                  # in another terminal
//   npm run e2e:volume           # APP_URL=http://127.0.0.1:5137 for another port; --headed to watch
//
// The browser comes from scripts/cdp.mjs: muted, on a free debug port, and
// closed on any exit.

import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

function silentWav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = silentWav(300);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const GUID = 'c0de4000-0000-4000-8000-00000000f011';
const EP_GUID = 'c0de4000-0000-4000-8000-00000000f012';
const ID = 900811;
const SHOW = {
  id: ID, podcastGuid: GUID, title: 'E2E Volume Show', author: 'e2e', medium: 'podcast',
  image: 'https://img.example.invalid/show.png', artwork: 'https://img.example.invalid/show.png',
  url: 'https://feeds.example.invalid/volume.xml',
};
const EPISODE = {
  id: 8911, guid: EP_GUID, podcastGuid: GUID, feedId: ID, title: 'Volume episode',
  image: 'https://img.example.invalid/ep.png', enclosureUrl: `${APP}/api/e2e-audio.wav`, duration: 300,
  datePublished: 1763800000,
};

// A setter that does nothing and a getter that says 1: what iOS does.
const READ_ONLY_VOLUME = `(() => {
  const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
  Object.defineProperty(HTMLMediaElement.prototype, 'volume', { configurable: true, get() { return 1; }, set() {} });
  window.__realVolume = d;
})()`;

const t = checker();
const pageErrors = [];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function answer(pathname) {
  if (pathname === '/api/by-guid') return { podcast: SHOW };
  if (pathname === '/api/feed') return { podcast: SHOW, episodes: [EPISODE] };
  if (pathname === '/api/episode-by-guid') return { episode: EPISODE };
  if (pathname === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
  return {};
}

async function open({ name, readOnly = false }) {
  const b = await launchChrome({ name, autoplay: true, args: ['--disable-gpu'] });
  const { page } = b;
  const { send } = page;
  await send('Fetch.enable', { patterns: [
    { urlPattern: '*/api/*', requestStage: 'Request' },
    { urlPattern: '*img.example.invalid*', requestStage: 'Request' },
  ] });
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
      return;
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.hostname === 'img.example.invalid' || u.pathname === '/api/art') {
        await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }], body: PNG.toString('base64') });
        return;
      }
      if (u.pathname === '/api/e2e-audio.wav') {
        const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
        const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
        const start = mm ? Number(mm[1]) : 0;
        const end = mm && mm[2] ? Math.min(Number(mm[2]), AUDIO.length - 1) : AUDIO.length - 1;
        const body = AUDIO.subarray(start, end + 1);
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: mm ? 206 : 200,
          responseHeaders: [
            { name: 'content-type', value: 'audio/wav' },
            { name: 'accept-ranges', value: 'bytes' },
            { name: 'content-length', value: String(body.length) },
            ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
          ],
          body: body.toString('base64'),
        });
        return;
      }
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(answer(u.pathname)) });
    } catch {
      // The page navigated away under a paused request.
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  if (readOnly) await send('Page.addScriptToEvaluateOnNewDocument', { source: READ_ONLY_VOLUME });
  return b;
}

async function playEpisode(page) {
  const { send, js, until } = page;
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${EP_GUID}` });
  // After a reload the episode has a saved position, so the button reads
  // "▶ RESUME" (aria-label "Resume", or "Resume at 0:12") instead of "▶ PLAY".
  const play = `[...document.querySelectorAll('button[aria-label="Play"], button[aria-label^="Resume"]')].find((b) => /PLAY|RESUME/.test(b.textContent))`;
  if (!await until(`!!(${play})`, 60000)) return false;
  await js(`${play}.click()`);
  return until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`, 20000);
}

const box = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2, shown: cs.display !== 'none' && r.width > 0 && r.height > 0, color: cs.color, pressed: e.getAttribute('aria-pressed') }; })()`;
const MUTE = `${MINI_BAR} [data-mute]`;
const SLIDER = `${MINI_BAR} [data-volume]`;
const audioState = `(() => { const a = document.querySelector('audio'); return { muted: a.muted, volume: Math.round(a.volume * 100) / 100 }; })()`;

async function click(page, sel) {
  const r = await page.js(box(sel));
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
}
async function key(page, k, code, vk) {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk });
  if (k.length === 1) await page.send('Input.dispatchKeyEvent', { type: 'char', text: k });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
}

// ---- desktop ---------------------------------------------------------------
{
  const b = await open({ name: 'volume-desktop' });
  const p = b.page;
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  t.ok('desktop: the episode plays', await playEpisode(p));

  console.log('1. The mini-bar shows mute and the slider at 1440px');
  const m0 = await p.js(box(MUTE));
  t.ok('mute is shown in the mini-bar', !!m0?.shown, JSON.stringify(m0));
  t.ok('mute is at least 24×24', m0 && m0.w >= 24 && m0.h >= 24, m0 && `${m0.w}×${m0.h}`);
  t.equal('mute starts unpressed', m0?.pressed, 'false');
  t.equal('mute is named "Mute"', await p.js(`document.querySelector(${JSON.stringify(MUTE)}).getAttribute('aria-label')`), 'Mute');
  const s0 = await p.js(box(SLIDER));
  t.ok('the slider is shown at 1440px', !!s0?.shown, JSON.stringify(s0));
  t.ok('the slider is at least 24px tall', s0 && s0.h >= 24, s0 && `${s0.w}×${s0.h}`);
  t.equal('the slider is named "Volume" and reads 100%', await p.js(`(() => { const s = document.querySelector(${JSON.stringify(SLIDER)}); return [s.getAttribute('aria-label'), s.getAttribute('aria-valuetext'), s.value]; })()`), ['Volume', '100%', '100']);

  console.log('2. MUTE mutes the element and says so; a second press unmutes');
  const fullscreenBefore = await p.js(`!!document.querySelector('[aria-label="Close fullscreen player"]')`);
  await click(p, MUTE);
  await wait(200);
  t.equal('the audio is muted', await p.js(audioState), { muted: true, volume: 1 });
  const m1 = await p.js(box(MUTE));
  t.equal('mute is pressed', m1.pressed, 'true');
  t.ok('pressed mute changes colour', m1.color !== m0.color, `${m0.color} -> ${m1.color}`);
  t.equal('the press did not open the fullscreen player', await p.js(`!!document.querySelector('[aria-label="Close fullscreen player"]')`), fullscreenBefore);
  t.equal('the slider reads Muted', await p.js(`document.querySelector(${JSON.stringify(SLIDER)}).getAttribute('aria-valuetext')`), 'Muted');
  await click(p, MUTE);
  await wait(200);
  t.equal('a second press unmutes', await p.js(audioState), { muted: false, volume: 1 });

  console.log('3. The m key toggles mute, but not while a field has focus');
  await p.js(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`);
  await key(p, 'm', 'KeyM', 77);
  await wait(200);
  t.equal('m mutes', (await p.js(audioState)).muted, true);
  await key(p, 'm', 'KeyM', 77);
  await wait(200);
  t.equal('m again unmutes', (await p.js(audioState)).muted, false);
  await p.js(`(() => { const i = document.createElement('input'); i.id = 'e2e-field'; document.body.appendChild(i); i.focus(); })()`);
  await key(p, 'm', 'KeyM', 77);
  await wait(200);
  t.equal('m typed in a field does not mute', (await p.js(audioState)).muted, false);
  await p.js(`document.getElementById('e2e-field').remove()`);
  // The browser's own buttons (picture-in-picture, a menu) mute the element, not the store.
  const press = (name) => p.js(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => b.getAttribute('aria-label') === '${name}').click()`);
  await p.js(`document.querySelector('audio').muted = true`);
  await press('Pause'); await wait(500); await press('Play'); await wait(1000);
  t.equal("a mute of the browser's own buttons stays after pause and play", await p.js(`[document.querySelector('audio').muted, document.querySelector('audio').paused]`), [true, false]);
  await p.js(`document.querySelector('audio').muted = false`);

  console.log('4. The slider sets the volume and bmb:volume; its 0 mutes and keeps the volume');
  await p.js(`document.querySelector(${JSON.stringify(SLIDER)}).focus()`);
  for (let i = 0; i < 4; i++) await key(p, 'ArrowLeft', 'ArrowLeft', 37);
  await wait(200);
  t.equal('four steps down is 80%', await p.js(audioState), { muted: false, volume: 0.8 });
  t.equal('bmb:volume holds 0.8', await p.js(`localStorage.getItem('bmb:volume')`), '0.8');
  t.equal('the slider reads 80%', await p.js(`document.querySelector(${JSON.stringify(SLIDER)}).getAttribute('aria-valuetext')`), '80%');
  await key(p, 'Home', 'Home', 36);
  await wait(200);
  t.equal('the slider at 0 mutes and keeps 80%', await p.js(audioState), { muted: true, volume: 0.8 });
  t.equal('bmb:volume still holds 0.8', await p.js(`localStorage.getItem('bmb:volume')`), '0.8');
  await click(p, MUTE);
  await wait(200);
  t.equal('MUTE brings back 80%', await p.js(audioState), { muted: false, volume: 0.8 });
  await click(p, MUTE);
  await p.js(`document.querySelector(${JSON.stringify(SLIDER)}).focus()`);
  await key(p, 'ArrowRight', 'ArrowRight', 39);
  await wait(200);
  t.equal('moving the slider up from mute unmutes', (await p.js(audioState)).muted, false);
  await key(p, 'End', 'End', 35);
  await wait(200);
  t.equal('full volume removes bmb:volume', await p.js(`localStorage.getItem('bmb:volume')`), null);
  for (let i = 0; i < 6; i++) await key(p, 'ArrowLeft', 'ArrowLeft', 37);
  await wait(200);
  t.equal('back to 70%', await p.js(audioState), { muted: false, volume: 0.7 });

  console.log('5. A reload keeps the volume and drops the mute');
  await click(p, MUTE);
  await wait(200);
  t.equal('muted before the reload', (await p.js(audioState)).muted, true);
  t.ok('the episode plays again after a reload', await playEpisode(p));
  t.equal('after the reload: 70%, not muted', await p.js(audioState), { muted: false, volume: 0.7 });
  t.equal('mute is unpressed after the reload', (await p.js(box(MUTE)))?.pressed, 'false');
  await b.close();
}

// ---- 1024px: mute and slider; 800px: mute only ---------------------------
{
  const b = await open({ name: 'volume-mid' });
  const p = b.page;
  await p.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 900, deviceScaleFactor: 1, mobile: false });
  t.ok('800px: the episode plays', await playEpisode(p));
  t.ok('800px: mute is shown', !!(await p.js(box(MUTE)))?.shown);
  t.ok('800px: the slider is not shown', !(await p.js(box(SLIDER)))?.shown);
  await b.close();
}

// ---- a phone: no mute in the mini-bar --------------------------------------
{
  const b = await open({ name: 'volume-phone' });
  const p = b.page;
  await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  t.ok('390px: the episode plays', await playEpisode(p));
  t.ok('390px: the mini-bar shows no mute', !(await p.js(box(MUTE)))?.shown);
  t.ok('390px: the mini-bar shows no slider', !(await p.js(box(SLIDER)))?.shown);
  const ov = await p.js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  t.equal('390px: no horizontal overflow', ov, 0);
  await b.close();
}

// ---- iOS: volume is read-only ----------------------------------------------
{
  const b = await open({ name: 'volume-readonly', readOnly: true });
  const p = b.page;
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  t.ok('read-only volume: the episode plays', await playEpisode(p));
  t.ok('read-only volume: mute is shown', !!(await p.js(box(MUTE)))?.shown);
  t.equal('read-only volume: no slider is rendered', await p.js(`!!document.querySelector(${JSON.stringify(SLIDER)})`), false);
  await click(p, MUTE);
  await wait(200);
  t.equal('read-only volume: mute still mutes', (await p.js(audioState)).muted, true);
  await b.close();
}

t.equal('no page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
