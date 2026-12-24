// An item whose MAIN file is a video: it starts with its picture, has the Audio | Video
// switch, and never stops the music.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:mainvideo
//   SHOTS=<folder> saves pictures; ONLY=1,3 runs those sections; SIZE=desktop is 1280x800;
//   MEDIA_PORT=<port> lets two runs go side by side. Needs ffmpeg.
//
// Chad, 2026-12-24, about HeyCitizen's "It's Christmastime Again! (video)" (the one
// enclosure is `video/mp4`, no <podcast:alternateEnclosure>): "does this have a video with
// it?" The app played the sound and offered no picture. And: "If that's video first should
// we show video first?" Yes.
//
// WHAT IS EMULATED. No page here can go to the background, and this Chrome starts every
// element. So `see(false)` reports a hidden page, an iPhone or Android user agent turns the
// phone rules on, and `refuse` makes one element's `play()` fail as WebKit does before a
// press (`NotAllowedError`). An iPhone, its Low Power Mode and an Android phone are not
// tested here. The answers of /api/* are made in the browser: no Podcast Index key.
//
// NO MONEY: the wallet is a WebLN stand-in that records each keysend and pays nothing.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, STREAM_PENDING, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const DESKTOP = process.env.SIZE === 'desktop';
const c = checker();
const t = Object.create(c, { equal: { value: (label, actual, expected, detail = '') => c.ok(label, JSON.stringify(actual) === JSON.stringify(expected),
  `expected ${JSON.stringify(expected)}\n         actual   ${JSON.stringify(actual)}\n         ${detail}`) } });
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

// --- the media: made here, never a real feed's file ----------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'bmb-mainvideo-'));
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart'];
const video = (name, size, sec) => ff('-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=${sec}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${sec}`, ...X264, join(dir, name));
const SHORT_SEC = 6;
video('long.mp4', '320x180', 240);
video('short.mp4', '320x180', SHORT_SEC);
video('square.mp4', '240x240', 60);
ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=60', '-c:a', 'aac', '-b:a', '48k', join(dir, 'sound.mp4'));
ff('-f', 'lavfi', '-i', `sine=frequency=330:duration=${SHORT_SEC}`, '-b:a', '48k', join(dir, 'short.mp3'));
ff('-f', 'lavfi', '-i', 'sine=frequency=330:duration=240', '-b:a', '48k', join(dir, 'long.mp3'));
const FILES = Object.fromEntries(['long.mp4', 'short.mp4', 'square.mp4', 'sound.mp4', 'short.mp3', 'long.mp3'].map((n) => [n, readFileSync(join(dir, n))]));
FILES['broken.mp4'] = Buffer.from('this is not a video '.repeat(4000));
rmSync(dir, { recursive: true, force: true });
const COVER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a7"/><circle cx="5" cy="5" r="3" fill="#fc0"/></svg>');

let up = true;
/** Answers for `k=6` wait here until `letGo()`: a file whose first byte is late. */
let late = null;
const letGo = () => { const go = late ?? []; late = null; for (const fn of go) fn(); };
const sockets = new Set();
const host = createServer((req, res) => {
  if (!up) { req.socket.destroy(); return; }
  sockets.add(req.socket);
  res.on('close', () => sockets.delete(req.socket));
  const u = new URL(req.url, 'http://x');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges', 'cache-control': 'no-store' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const answer = () => {
    const body = FILES[u.pathname.slice(1)];
    if (!body) { res.writeHead(404, cors); res.end(); return; }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const from = m ? Number(m[1]) : 0;
    const to = m && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    res.writeHead(m ? 206 : 200, { ...cors, 'content-type': u.pathname.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1,
      ...(m ? { 'content-range': `bytes ${from}-${to}/${body.length}` } : {}) });
    res.end(body.subarray(from, to + 1));
  };
  if (late && u.searchParams.get('k') === '6') { late.push(answer); return; }
  answer();
});
await new Promise((r) => host.listen(Number(process.env.MEDIA_PORT ?? 4012), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;
const lose = () => { up = false; for (const s of sockets) s.destroy(); sockets.clear(); };
const back = () => { up = true; };

// --- the shows ----------------------------------------------------------------------------
const value = { type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e artist', type: 'node', address: '02' + 'a1'.repeat(32), split: 100 }] };
const image = 'https://covers.example.invalid/a.svg';
const SHOW = { id: 900921, podcastGuid: 'bada5300-0000-4000-8000-000000000001', title: 'E2E Video Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/vshow.xml', image, value };
const ALBUM = { id: 900922, podcastGuid: 'bada5300-0000-4000-8000-000000000002', title: 'E2E Video Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/valbum.xml', image, value };
const item = (show, k, file, duration, extra = {}) => ({
  id: 99300 + k, guid: `bada5300-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`, podcastGuid: show.podcastGuid, feedId: show.id,
  title: `Video item ${k}`, episode: k + 1, duration, image, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: file.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4', value, ...extra,
});
const EPISODES = [
  item(SHOW, 0, 'long.mp4', 240), item(SHOW, 1, 'long.mp3', 240),
  item(SHOW, 2, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/long.mp4?k=2&video`, height: 180 }] }),
  item(SHOW, 3, 'square.mp4', 60), item(SHOW, 4, 'sound.mp4', 60), item(SHOW, 5, 'broken.mp4', 60), item(SHOW, 6, 'long.mp4', 240),
  item(SHOW, 7, 'long.mp4', 240, { alternateEnclosures: [{ type: 'application/x-mpegURL', title: 'HLS', source: `${HOST}/gone.m3u8`, height: 720 }] }),
  item(SHOW, 8, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/sound.mp4?k=8&video`, height: 180 }] }),
];
const TRACKS = [item(ALBUM, 10, 'short.mp3', SHORT_SEC), item(ALBUM, 11, 'short.mp4', SHORT_SEC), item(ALBUM, 12, 'short.mp3', SHORT_SEC), item(ALBUM, 13, 'long.mp4', 240)];

const { page } = await launchChrome({ name: 'mainvideo', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until, on } = page;
const pageErrors = [];
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: 'https://covers.example.invalid/*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const send200 = (type, body, code = 200) => send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: type }], body: Buffer.from(body).toString('base64') });
  const json = (o, code) => send200('application/json', JSON.stringify(o), code);
  try {
    if (!up) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
    if (u.pathname === '/api/art' || u.host === 'covers.example.invalid') { await send200('image/svg+xml', COVER); return; }
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
    const q = [...u.searchParams.values()];
    const album = q.includes(ALBUM.podcastGuid) || q.includes(String(ALBUM.id));
    const podcast = album ? ALBUM : SHOW;
    const episodes = album ? TRACKS : EPISODES;
    const answers = {
      '/api/by-guid': { podcast },
      '/api/feed': { podcast, episodes },
      '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    };
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${PICK_WEBLN}
  ${SEEN_WHATS_NEW}
  window.__paid = [];
  window.webln = {
    enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: 100000 }),
    keysend: async (a) => { window.__paid.push(a); return { preimage: '00'.repeat(32) }; },
    sendPayment: async () => { throw new Error('e2e: keysend only'); }, makeInvoice: async () => { throw new Error('e2e'); },
  };
  window.__msh = {};
  const ms = navigator.mediaSession;
  if (ms) { const orig = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, h) => { window.__msh[a] = h; try { orig(a, h); } catch {} }; }
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
  window.__see = (v) => { window.__hidden = !v; document.dispatchEvent(new Event('visibilitychange')); if (v) window.dispatchEvent(new Event('focus')); };
  // An iPhone starts an element by itself only after a press started that element once.
  // 'video' or 'both': that element refuses. Read from storage, so it holds at a load too.
  const P = HTMLMediaElement.prototype;
  const { play } = P;
  window.__plays = [];
  P.play = function () {
    const tag = this.tagName.toLowerCase();
    const no = window.__refuse === 'both' || window.__refuse === tag;
    window.__plays.push(tag + (no ? ' refused' : '') + (this.hasAttribute('src') ? '' : ' empty'));
    if (no) return Promise.reject(new DOMException('e2e: a press must start it', 'NotAllowedError'));
    return play.call(this);
  };
})();` });
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', DESKTOP
  ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
  : { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const chromeUA = (await send('Browser.getVersion')).result.userAgent;

// --- what the page says -------------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const VI = `document.querySelector('video')`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const TOGGLE = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^(Play|Pause)$/.test(b.getAttribute('aria-label') ?? ''))`;
const STAGE = `document.querySelector('.video-stage')`;
const SWITCH = (word) => `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => /${word}/i.test(b.textContent) && b.offsetParent)`;
/** Which element plays, and what the small player shows. */
const tile = `(() => { const v = ${VI}; const box = v?.closest('${MINI_BAR}') ? v.parentElement.closest('.w-12') : null;
  const img = box?.querySelector('img') ?? null; if (box) return img ? 'cover over video' : 'video'; return document.querySelector('${MINI_BAR} img') ? 'cover' : 'empty'; })()`;
const which = () => js(`(() => { const a = ${AU}, v = ${VI}; return (v && !v.paused ? 'video' : '') + (a && !a.paused ? 'audio' : '') || 'none'; })()`);
const at = (el) => js(`${el}?.currentTime ?? -1`);
const place = () => js(`Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1)`);
const nowK = () => js(`Number((/Video item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
const sounds = async (el, ms = 900) => { const a = await at(el); await wait(ms); return !(await js(`${el}?.paused ?? true`)) && (await at(el)) > a + ms / 4000; };
const untilSounds = async (el, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) if (await sounds(el, 500)) return true; return false; };
const seconds = async (fn, max) => { const t0 = Date.now(); while (Date.now() - t0 < max) { if (await fn()) return (Date.now() - t0) / 1000; await wait(100); } return null; };
const log = () => js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-30).join('\\n         ')`);
const see = (v) => js(`(window.__see(${v}), 1)`);
const press = () => js(`(${TOGGLE}.click(), true)`);
/** The picture is really drawn: the frame the element holds has more than one colour. */
const pictureShows = () => js(`(() => { const v = ${VI}; if (!v || !v.videoWidth || v.readyState < 2) return false;
  const c = document.createElement('canvas'); c.width = 16; c.height = 9; const x = c.getContext('2d');
  try { x.drawImage(v, 0, 0, 16, 9); return new Set(x.getImageData(0, 0, 16, 9).data).size > 8; } catch { return true; } })()`);
async function shot(name) {
  if (!process.env.SHOTS) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${DESKTOP ? 'desktop' : 'phone'}.png`, Buffer.from(result.data, 'base64'));
}
async function openShow(show, { ua = chromeUA, seed = {} } = {}) {
  back();
  await send('Emulation.setUserAgentOverride', { userAgent: ua });
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const seedIt = `(() => { const keep = localStorage.getItem('bmb:whats_new'); localStorage.clear(); sessionStorage.clear(); if (keep) localStorage.setItem('bmb:whats_new', keep);
    localStorage.setItem('bmb:webln_picked', 'balance');
    const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, s[k]); return 1; })()`;
  await js(seedIt); await wait(500); await js(seedIt);
  await send('Page.navigate', { url: `${APP}/?podcast=${show.podcastGuid}` });
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes('Video item'))`, 20000);
  await wait(600);
}
const tapRow = (k, press = false) => (press ? pressed : js)(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => new RegExp('Video item ${k}(\\\\D|$)').test(x.textContent));
  const b = li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; b?.click(); return !!b; })()`);
const pressed = (expression) => send('Runtime.evaluate', { expression, userGesture: true, returnByValue: true });
const seek = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec});
  i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
async function openFull() {
  await js(`(document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]').click(), 1)`);
  await wait(900);
}
async function choose(word) {
  if (!await js(`!!${SWITCH(word)}`)) await openFull();
  await until(`!!${SWITCH(word)}`, 5000);
  return js(`(${SWITCH(word)}?.click(), !!${SWITCH(word)})`);
}
/** The stage in the full-screen player: its box, and whether the cover stands over it. */
const stage = () => js(`(() => { const s = ${STAGE}; if (!s) return null; const r = s.getBoundingClientRect();
  return { cover: !!s.querySelector('img'), video: !!s.querySelector('video'), ratio: Math.round((r.width / r.height) * 100) / 100, black: getComputedStyle(s).backgroundColor === 'rgb(0, 0, 0)', inView: r.left >= 0 && r.right <= innerWidth + 1 }; })()`);

// ---------------------------------------------------------------------------
if (section(1, 'The main file is a video: it starts with the picture, and the switch is there')) {
  await openShow(SHOW);
  await tapRow(0);
  const plays = (await seconds(async () => (await which()) !== 'none', 15000)) !== null && (await untilSounds(VI, 5000) || await untilSounds(AU, 3000));
  t.ok('a tap on the row plays it', plays, await log());
  t.equal('…on the <video>, and the <audio> is silent', await which(), 'video', await log());
  t.ok('…with a picture', await pictureShows());
  t.equal('the small player shows the picture', await js(tile), 'video');
  t.equal('the full-screen player did not open by itself', await js(`(() => { const s = document.querySelector('[data-video-toggle]'); return [...document.querySelectorAll('.video-stage')].some((x) => { const r = x.getBoundingClientRect(); return r.top < innerHeight - 10 && r.bottom > 0; }); })()`), false);
  await shot('mini');
  await openFull();
  t.ok('full screen: the switch', await js(`!!${SWITCH('Video')}`));
  t.equal('…says Video', await js(`${SWITCH('Video')}?.getAttribute('aria-pressed')`), 'true');
  t.ok('…both halves are 24 px or more', await js(`[${SWITCH('Audio')}, ${SWITCH('Video')}].every((b) => { const r = b?.getBoundingClientRect(); return r && r.width >= 24 && r.height >= 24; })`));
  t.equal('…the stage is the picture, 16:9, no cover', await stage(), { cover: false, video: true, ratio: 1.78, black: false, inView: true });
  t.ok('…and it plays on in there', await untilSounds(VI), await log());
  t.ok('…with the browser\'s full-screen button on it', await js(`!!${STAGE}?.querySelector('button[aria-label="Full screen"]')`));
  t.ok('no sideways scroll', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  await shot('full');

  await openShow(SHOW);
  await tapRow(7);
  t.ok('with a (dead) HLS extra beside it, the main file still plays, as a picture', await untilSounds(VI) && await js(`${VI}.currentSrc.includes('long.mp4?k=7')`), await log());

  console.log('   an ordinary episode, and one with an extra video, as before');
  await openShow(SHOW);
  await tapRow(1);
  t.ok('an audio episode plays on the <audio>', await untilSounds(AU), await log());
  await openFull();
  t.equal('…with no switch and no stage', [await js(`!!${SWITCH('Video')}`), await stage()], [false, null]);
  await openShow(SHOW);
  await tapRow(2);
  t.ok('an audio episode with an extra video starts with the sound', await untilSounds(AU) && (await which()) === 'audio', await log());
  await choose('Video');
  t.ok('…and Video shows it', await untilSounds(VI), await log());
  t.equal('…from the extra file', await js(`${VI}.currentSrc.includes('&video')`), true);
}

// ---------------------------------------------------------------------------
if (section(2, 'Video, Audio, Video: the place stays, and nothing is paid twice')) {
  await openShow(SHOW, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  await tapRow(0);
  await untilSounds(VI);
  const t0 = Date.now();
  await seek(100);
  t.ok('the seek bar moves the picture', (await seconds(async () => (await at(VI)) >= 100, 6000)) !== null && await untilSounds(VI), await log());
  let from = await at(VI);
  await choose('Audio');
  t.ok('Audio: the sound goes on, on the <audio>', await untilSounds(AU) && (await which()) === 'audio', await log());
  t.ok('…at the same place', Math.abs((await at(AU)) - from) < 6, `${from} -> ${await at(AU)}`);
  t.equal('…with the cover back, and no stage', await stage(), null);
  await js(`window.__msh.pause?.()`);
  await wait(600);
  t.equal('the lock screen pauses it', await which(), 'none');
  await js(`window.__msh.play?.()`);
  t.ok('…and plays it, still as sound: the choice holds', await untilSounds(AU) && (await which()) === 'audio', await log());
  from = await at(AU);
  await choose('Video');
  t.ok('Video: the picture again', await untilSounds(VI) && (await which()) === 'video', await log());
  t.ok('…at the same place', Math.abs((await at(VI)) - from) < 6, `${from} -> ${await at(VI)}`);
  from = await at(VI);
  await js(`window.__msh.seekforward?.({})`);
  t.ok('the lock screen skips ahead in the picture', (await seconds(async () => (await at(VI)) > from + 8, 5000)) !== null, `${from} -> ${await at(VI)}`);
  await js(`window.__msh.pause?.()`);
  await wait(600);
  t.equal('…and pauses it', [await which(), await js(`navigator.mediaSession.playbackState`)], ['none', 'paused']);
  await js(`window.__msh.play?.()`);
  await untilSounds(VI);
  await wait(Math.max(0, 23000 - (Date.now() - t0)));
  const sats = await js(`(() => { const l = ${STREAM_PENDING}; return window.__paid.reduce((a, b) => a + Number(b.amount), 0) + (l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0); })()`);
  const wall = (Date.now() - t0) / 1000;
  t.ok('streamed sats: some, and never more than the seconds on the clock (10 a second)', sats > 50 && sats <= (wall + 4) * 10, `${sats} sats in ${wall} s`);
  console.log('   another item, then this one again');
  await choose('Audio');
  await untilSounds(AU);
  await openShow(SHOW);
  await tapRow(1); await untilSounds(AU);
  await tapRow(0);
  t.ok('the next play starts with the picture again', await untilSounds(VI) && (await which()) === 'video', await log());
}

// ---------------------------------------------------------------------------
if (section(3, 'The first second: the cover, not a black box')) {
  await openShow(SHOW);
  late = [];
  await tapRow(6);
  await seconds(async () => late?.length > 0, 8000);
  await wait(800);
  t.equal('the small player shows the cover over the video', await js(tile), 'cover over video');
  await openFull();
  t.equal('the full-screen stage shows the cover too', await stage(), { cover: true, video: true, ratio: 1.78, black: false, inView: true });
  await shot('first-second');
  const box = await js(`(() => { const r = ${STAGE}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })()`);
  letGo();
  t.ok('the file arrives: it plays', await untilSounds(VI), await log());
  t.equal('…and the picture takes the place of the cover', await stage(), { cover: false, video: true, ratio: 1.78, black: false, inView: true });
  t.equal('…in the same box', await js(`(() => { const r = ${STAGE}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })()`), box);
}

// ---------------------------------------------------------------------------
if (section(4, 'A square picture, a "video" with only sound, a broken file')) {
  await openShow(SHOW);
  await tapRow(3);
  t.ok('a square video plays with its picture', await untilSounds(VI) && await pictureShows(), await log());
  await openFull();
  t.equal('…its bars are not black, and it is not stretched', [await stage(), await js(`getComputedStyle(${VI}).objectFit`), await js(`getComputedStyle(${VI}).backgroundColor`)],
    [{ cover: false, video: true, ratio: 1.78, black: false, inView: true }, 'contain', 'rgba(0, 0, 0, 0)']);
  await shot('square');

  await openShow(SHOW);
  await tapRow(4);
  await openFull();
  t.ok('a video/mp4 with only sound plays', (await seconds(async () => (await which()) !== 'none', 12000)) !== null, await log());
  t.ok('…and the ordinary cover comes back, with no switch', (await seconds(async () => (await stage()) === null && !(await js(`!!${SWITCH('Video')}`)), 6000)) !== null, JSON.stringify(await stage()));
  t.equal('…in the small player too', await js(tile), 'cover');
  const s0 = await place();
  await wait(2500);
  t.ok('…while the sound goes on', (await place()) > s0 && (await which()) !== 'none', `${s0} -> ${await place()}; ${await log()}`);
  await shot('sound-only');
  await js(`window.__msh.pause?.()`); await wait(400);
  await js(`window.__msh.play?.()`);
  t.ok('…pause and play work', (await seconds(async () => (await which()) !== 'none', 5000)) !== null);

  console.log('   an EXTRA video with only sound');
  await openShow(SHOW);
  await tapRow(8);
  await untilSounds(AU);
  await choose('Video');
  await seconds(async () => (await which()) === 'video', 6000);
  await wait(2500);
  t.equal('it plays on where it is, and the way back to Audio stays', [await which(), await js(`!!${SWITCH('Audio')}`)], ['video', true]);
  await choose('Audio');
  t.ok('…Audio plays the episode', await untilSounds(AU) && (await which()) === 'audio', await log());

  await openShow(SHOW);
  await tapRow(5);
  t.ok('a file that is no video at all: an error in words, and paused', (await seconds(() => js(`/⚠/.test(${BAR}) || /couldn.t|could not|can.t|failed|unavailable|error/i.test(${BAR})`), 20000)) !== null, `${await js(BAR)}\n${await log()}`);
  t.equal('…nothing plays', await which(), 'none');
  t.equal('…and there is no switch to a picture that cannot play', await js(`!!${SWITCH('Video')}`), false);
}

// ---------------------------------------------------------------------------
if (section(5, 'An album with one video: it goes on, on screen and with the phone locked')) {
  await openShow(ALBUM);
  await tapRow(10);
  t.ok('song 10 is sound', await untilSounds(AU), await log());
  t.ok('song 11 follows, with its picture', (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(VI, 5000), await log());
  t.ok('song 12 follows it, as sound', (await seconds(async () => (await nowK()) === 12, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  t.ok('song 13, the last, with its picture', (await seconds(async () => (await nowK()) === 13, 12000)) !== null && await untilSounds(VI, 5000), await log());
  await seek(236);
  t.ok('its end stops the player', (await seconds(async () => (await which()) === 'none' && (await js(`${TOGGLE}?.getAttribute('aria-label')`)) === 'Play', 12000)) !== null, await log());

  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(ALBUM, { ua });
    await tapRow(10);
    await untilSounds(AU);
    await see(false);
    t.ok(`${name}, locked: song 11 plays, as sound`, (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
    await see(true);
    t.ok(`${name}: back on screen, its picture shows`, await untilSounds(VI, 5000) && (await which()) === 'video', await log());
    await see(false);
    t.ok(`${name}, locked again: song 12, then 13, as sound`, (await seconds(async () => (await nowK()) === 12, 14000)) !== null && await untilSounds(AU, 5000)
      && (await seconds(async () => (await nowK()) === 13, 14000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  }
}

// ---------------------------------------------------------------------------
if (section(6, 'A phone that will not start a <video> by itself')) {
  await openShow(ALBUM, { ua: IPHONE });
  await tapRow(10);
  await untilSounds(AU);
  await js(`(window.__refuse = 'video', 1)`);
  t.ok('song 11 plays, as sound', (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  await js(`(window.__refuse = '', 1)`);
  await openFull();
  t.equal('…the switch says Audio', await js(`${SWITCH('Audio')}?.getAttribute('aria-pressed')`), 'true');
  await choose('Video');
  t.ok('…and one press shows the picture', await untilSounds(VI, 5000), await log());
  t.ok('…and song 12 follows', (await seconds(async () => (await nowK()) === 12, 14000)) !== null && await untilSounds(AU, 5000), await log());

  console.log('   a press starts the picture: the <audio> is unlocked in the same press');
  await openShow(SHOW, { ua: IPHONE });
  await js(`(window.__plays.length = 0, 1)`);
  await tapRow(0, true); // the unlock asks the browser whether a press is on
  t.ok('it plays', await untilSounds(VI), await log());
  t.ok('…and the empty <audio> got its play() too', (await js('window.__plays')).includes('audio empty'), JSON.stringify(await js('window.__plays')));
  t.equal('…and makes no sound', await which(), 'video');

  console.log('   nothing may start: it waits for ▶');
  await openShow(SHOW, { ua: IPHONE });
  await js(`(window.__refuse = 'both', 1)`);
  await tapRow(0);
  t.ok('paused, no error', (await seconds(async () => (await js(`${TOGGLE}?.getAttribute('aria-label')`)) === 'Play', 6000)) !== null, await log());
  t.equal('…with the cover, not a black box', await js(tile), 'cover over video');
  await js(`(window.__refuse = '', 1)`);
  await press();
  t.ok('▶ plays it', (await seconds(async () => (await which()) !== 'none', 6000)) !== null, await log());
}

// ---------------------------------------------------------------------------
if (section(7, 'The app goes to the background and comes back')) {
  for (const [name, ua, el] of [['iPhone', IPHONE, 'audio'], ['Android', ANDROID, 'audio'], ['desktop', chromeUA, 'video']]) {
    await openShow(SHOW, { ua });
    await tapRow(0);
    await untilSounds(VI);
    await seek(120);
    await seconds(async () => (await at(VI)) >= 120, 6000);
    const p0 = await at(VI);
    await see(false);
    t.ok(`${name}, hidden: it plays on the <${el}>`, await untilSounds(el === 'audio' ? AU : VI, 6000) && (await which()) === el, await log());
    t.ok('…at its place', Math.abs((await place()) - p0) < 6, `${p0} -> ${await place()}`);
    await wait(1000);
    await see(true);
    t.ok('…back: the picture plays at its place', await untilSounds(VI, 6000) && (await which()) === 'video' && Math.abs((await at(VI)) - p0) < 12, `${p0} -> ${await at(VI)}; ${await log()}`);
  }
}

// ---------------------------------------------------------------------------
if (section(11, 'Paused, locked, and Play on the lock screen; the place never falls to 0')) {
  /** Every place the store says, as the seek bar shows it: also one that stands for a moment. */
  const watchPlace = () => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); window.__places = [];
    window.__mo?.disconnect(); window.__mo = new MutationObserver(() => window.__places.push(Number(i.value))); window.__mo.observe(i, { attributes: true }); return 1; })()`);
  const lowest = () => js(`Math.min(...window.__places)`);
  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(SHOW, { ua });
    await tapRow(0);
    await untilSounds(VI);
    await seek(150);
    await seconds(async () => (await at(VI)) >= 151, 6000);
    await wait(1500);
    await watchPlace();
    for (const v of [false, true, false, true]) { await see(v); await untilSounds(v ? VI : AU, 6000); }
    t.ok(`${name}: locked and back twice, and the place never falls back`, (await lowest()) >= 149, `lowest ${await lowest()}; ${JSON.stringify(await js('window.__places'))}`);
    await js(`window.__msh.pause?.()`);
    await wait(700);
    const held = await place();
    await see(false);
    await wait(500);
    t.equal(`${name}: paused, then locked: silent`, await which(), 'none');
    await js(`window.__msh.play?.()`);
    t.ok('…Play on the lock screen plays the sound, on the <audio>', await untilSounds(AU, 6000) && (await which()) === 'audio', await log());
    t.ok('…from its place', Math.abs((await at(AU)) - held) < 6, `${held} -> ${await at(AU)}`);
    await see(true);
    t.ok('…and the picture is back with the app', await untilSounds(VI, 6000) && (await which()) === 'video', await log());
  }
  console.log('   the phone drops the buffer of a paused video');
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  // The element, not the seek bar: 15 s after a control a jump still counts as the listener's.
  await js(`(${VI}.currentTime = 180, 1)`);
  await seconds(async () => (await place()) >= 181, 6000);
  await js(`(${VI}.currentTime = 0, 1)`);
  t.ok('a jump to 0 that nobody asked for is put back', (await seconds(async () => (await at(VI)) >= 180, 6000)) !== null, `${await at(VI)}`);
  console.log('   the iPhone\'s own full screen: its seek bar moves the element, and says nothing to the page');
  await js(`(Object.defineProperty(${VI}, 'webkitDisplayingFullscreen', { value: true, configurable: true }), ${VI}.currentTime = 0, 1)`);
  await wait(3000);
  const back = await at(VI);
  t.ok('a drag back to the start stays', back > 0 && back < 10 && (await place()) < 10, `${back}, bar ${await place()}`);
}

// ---------------------------------------------------------------------------
if (section(8, 'A download: the picture comes from the phone, also with no signal')) {
  await openShow(SHOW);
  const ROW = `[...document.querySelectorAll('li')].find((li) => /Video item 0(\\D|$)/.test(li.textContent) && li.querySelector('button[aria-label^="More actions for "]'))`;
  await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok('it is downloaded', await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000), await js(`${ROW}?.textContent`));
  lose();
  await tapRow(0);
  t.ok('no signal: it plays, with its picture', await untilSounds(VI) && await pictureShows(), await log());
  t.equal('…from the download', await js(`${VI}.currentSrc.startsWith('blob:')`), true);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 100, 5000);
  await choose('Audio');
  t.ok('Audio: the same file, as sound, at its place', await untilSounds(AU) && (await at(AU)) >= 99 && await js(`${AU}.currentSrc.startsWith('blob:')`), await log());
  await choose('Video');
  t.ok('Video: the picture again, at its place', await untilSounds(VI) && (await at(VI)) >= 99 && await js(`${VI}.currentSrc.startsWith('blob:')`), await log());
  await shot('offline');
  back();
}

// ---------------------------------------------------------------------------
if (section(9, 'A reload, and a clip of the time')) {
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  await seek(90);
  await seconds(async () => (await at(VI)) >= 91, 6000);
  await js(`window.__msh.pause?.()`);
  await wait(800);
  const held = await place();
  await send('Page.reload');
  t.ok('after a reload the item is there, paused, at its place', await until(`!!document.querySelector('${MINI_BAR}') && Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1) > 80`, 20000), `${held}; ${await js(BAR)}`);
  t.equal('…with no sound', await which(), 'none');
  t.ok('…and never a black box', ['video', 'cover over video'].includes(await js(tile)), await js(tile));
  await press();
  t.ok('▶ plays the picture from the place', await untilSounds(VI) && Math.abs((await at(VI)) - held) < 8, `${held} -> ${await at(VI)}; ${await log()}`);
  await tapRow(1); await untilSounds(AU);
  await tapRow(0);
  t.ok('another item and back: the resume place', await untilSounds(VI) && (await at(VI)) > 85, `${await at(VI)}`);
}

// ---------------------------------------------------------------------------
if (section(10, 'A boost and a clip on the picture')) {
  await openShow(SHOW, { seed: { 'bmb:rail_pref': 'webln' } });
  await tapRow(0);
  await untilSounds(VI);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 101, 6000);
  await js(`([...document.querySelectorAll('${MINI_BAR} button')].find((b) => /boost/i.test(b.getAttribute('aria-label') ?? b.title ?? b.textContent))?.click(), 1)`);
  const SEND = `[...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
  t.ok('BOOST opens over the picture', await until(`!!document.querySelector('[role="dialog"] input')`, 8000));
  await js(`(document.querySelector('[role="dialog"] input[type="number"], [role="dialog"] input[inputmode="numeric"]')?.focus(), document.activeElement?.select?.(), 1)`);
  await send('Input.insertText', { text: '100' });
  await until(`!!(${SEND}) && !(${SEND}).disabled`, 8000);
  await wait(900); // SEND's tap guard
  const p1 = await at(VI);
  await js(`(${SEND}.click(), 1)`);
  await seconds(async () => (await js('window.__paid.length')) > 0, 10000);
  const sent = await js(`window.__paid.map((x) => { const v = x.customRecords?.['7629169']; try { return { sats: Number(x.amount), ...JSON.parse(v.trim().startsWith('{') ? v : new TextDecoder().decode(Uint8Array.from(v.match(/../g), (h) => parseInt(h, 16)))) }; } catch { return { raw: String(v).slice(0, 80) }; } })`);
  t.equal('one boost of 100 sats goes to the stand-in wallet', sent.map((x) => [x.sats, x.action]), [[100, 'boost']], JSON.stringify(sent));
  t.ok('…at the second the picture is at', Math.abs(Number(sent[0]?.ts) - p1) < 25, `ts ${sent[0]?.ts}, picture ${p1}`);
  t.equal('…and the picture plays on', await which(), 'video', await log());

  // Clips are behind a switch: build with NEXT_PUBLIC_CLIPS=on for this half.
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 101, 6000);
  await openFull();
  await js(`(document.querySelector('button[aria-label="More actions for this episode"]').click(), 1)`);
  if (!await until(`!!document.querySelector('[data-clip-tile]')`, 3000)) console.log('  --   not tested: a clip (this build has no NEXT_PUBLIC_CLIPS=on)');
  else {
    await js(`(document.querySelector('[data-clip-tile]').click(), 1)`);
    await until(`!!document.querySelector('[data-clip-preview="end"]')`, 5000);
    await js(`(document.querySelector('[data-clip-preview="end"]').click(), 1)`);
    const played = await seconds(async () => (await which()) === 'video', 6000);
    const stopped = await seconds(async () => (await which()) === 'none', 12000);
    t.ok('a clip plays on the picture and stops at its end', played !== null && stopped !== null, await log());
  }
}

t.equal('no exception in the page', pageErrors.filter((e) => !/AbortError|NotAllowedError/.test(e)), []);
host.close();
console.log(t.fails ? `\n${t.fails} main-video browser check(s) FAILED.` : `\nAll ${t.count} main-video browser checks passed.`);
await exit(t.fails ? 1 : 0);
