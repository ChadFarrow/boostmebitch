// Another app takes the phone's audio, or the headphones come out: the player goes to
// PAUSED, keeps its place, and stays there until the listener presses play. After a phone
// call the sound comes back by itself (section 10). Its own pauses never do that.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:outsidepause
//   SHOTS=<folder> saves pictures; ONLY=1,3 runs those sections; SIZE=desktop is 1280x800
//
// Chad, 2026-12-22, on the installed app: "When I switch back to it the app shows the app as
// still playing aka not paused and it starts playing again when I switch back".
//
// WHAT IS EMULATED. No browser here can lose its audio to another app. So `interrupt()`
// pauses the element behind the app's back, and `resumeByPhone()` starts it again as
// - WebKit does (`webkit`): only when the page did not call `pause()` meanwhile
//   (`PlatformMediaSession`: `m_stateToRestore`), measured on an iPhone in issue #647;
// - Android Chrome does (`chrome`): always, when the audio focus comes back.
// Headphones that come out start nothing (`who: null`).
// The real thing needs a phone.
//
// NO MONEY: the wallet is a WebLN stand-in that records each keysend and pays nothing.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, STREAM_PENDING, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const DESKTOP = process.env.SIZE === 'desktop';
const c = checker();
/** `equal` with the playback log beside the two values. */
const t = Object.create(c, { equal: { value: (label, actual, expected, detail = '') => c.ok(label, JSON.stringify(actual) === JSON.stringify(expected),
  `expected ${JSON.stringify(expected)}\n         actual   ${JSON.stringify(actual)}\n         ${detail}`) } });
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

// --- the audio host: silent files, one that is sent as fast as it plays, and a live one -----
const header = (rate, bytes, channels, bits) => {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE((rate * channels * bits) / 8, 28); b.writeUInt16LE((channels * bits) / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36); b.writeUInt32LE(bytes, 40);
  return b;
};
const file = (seconds) => Buffer.concat([header(8000, 8000 * seconds, 1, 8), Buffer.alloc(8000 * seconds, 128)]);
const LONG = file(600);
const SHORT_SEC = 6;
const SHORT = file(SHORT_SEC);
// CD-like for a file that is paced: Chrome reads 32 KB blocks, and 8 KB/s never starts.
const CD = 192_000;
const CD_SIZE = 44 + CD * 600;
const CD_HEAD = header(48_000, CD * 600, 2, 16);
let up = true;
let liveAsked = 0;
/** The answers for this item wait until `letGo()`: a song whose data is still to come. */
let held11 = null;
const letGo = () => { const go = held11 ?? []; held11 = null; for (const fn of go) fn(); };
const open = new Set();
const host = createServer((req, res) => {
  if (!up) { req.socket.destroy(); return; }
  const path = new URL(req.url, 'http://x').pathname;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  if (path === '/text.wav') { res.writeHead(200, { ...cors, 'content-type': 'audio/mpeg' }); res.end('this is not audio '.repeat(4000)); return; }
  if (held11 && req.url.includes('k=11')) { held11.push(() => answer(req, res, path, cors)); return; }
  answer(req, res, path, cors);
});
function answer(req, res, path, cors) {
  open.add(req.socket);
  res.on('close', () => open.delete(req.socket));
  const live = path === '/live.wav';
  const paced = live || path === '/drip.wav';
  const whole = path === '/short.wav' ? SHORT : LONG;
  const size = paced ? CD_SIZE : whole.length;
  const m = live ? null : /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  res.writeHead(m ? 206 : 200, {
    ...cors, 'content-type': 'audio/wav',
    ...(live ? {} : { 'accept-ranges': 'bytes', 'content-length': to - from + 1 }),
    ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
  });
  if (!paced) { res.end(whole.subarray(from, to + 1)); return; }
  // 3 s ahead, then as fast as it plays: a lost signal empties the buffer in seconds.
  if (live) liveAsked++;
  let at = from;
  const t0 = Date.now();
  const pump = () => {
    const next = Math.min(to + 1, from + 44 + Math.floor(((Date.now() - t0) / 1000 + 3) * CD));
    if (next > at) {
      const out = Buffer.alloc(next - at);
      if (at < 44) CD_HEAD.copy(out, 0, at, Math.min(44, next));
      res.write(out);
      at = next;
    }
    if (at > to) { clearInterval(timer); res.end(); }
  };
  const timer = setInterval(pump, 200);
  pump();
  res.on('close', () => clearInterval(timer));
}
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 4012), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;
const lose = () => { up = false; for (const s of open) s.destroy(); open.clear(); };
const back = () => { up = true; };

// --- the shows ----------------------------------------------------------------------------
const value = { type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e artist', type: 'node', address: '02' + 'a1'.repeat(32), split: 100 }] };
const SHOW = { id: 900911, podcastGuid: 'bada5200-0000-4000-8000-000000000001', title: 'E2E Pause Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/pshow.xml', value };
const ALBUM = { id: 900912, podcastGuid: 'bada5200-0000-4000-8000-000000000002', title: 'E2E Pause Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/palbum.xml', value };
const item = (show, k, file, extra = {}) => ({
  id: 99200 + k, guid: `bada5200-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`, podcastGuid: show.podcastGuid, feedId: show.id,
  title: `Pause item ${k}`, episode: k + 1, duration: 600, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: 'audio/wav', value, ...extra,
});
const EPISODES = [
  item(SHOW, 0, 'long.wav'), item(SHOW, 1, 'text.wav'),
  item(SHOW, 2, 'long.wav', { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/long.wav?k=2&video`, height: 180 }] }),
  item(SHOW, 3, 'live.wav', { liveStatus: 'live', duration: 0 }),
  item(SHOW, 4, 'drip.wav'),
];
const TRACKS = [10, 11, 12, 13].map((k) => item(ALBUM, k, k === 13 ? 'long.wav' : 'short.wav', { duration: k === 13 ? 600 : SHORT_SEC }));

const { page } = await launchChrome({ name: 'outsidepause', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until, on } = page;
const pageErrors = [];
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const json = (o, code = 200) => send('Fetch.fulfillRequest', {
    requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64'),
  });
  try {
    if (!up) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
    const q = [...u.searchParams.values()];
    const album = q.includes(ALBUM.podcastGuid) || q.includes(String(ALBUM.id));
    const answers = {
      '/api/by-guid': { podcast: album ? ALBUM : SHOW },
      '/api/feed': { podcast: album ? ALBUM : SHOW, episodes: album ? TRACKS : EPISODES },
      '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
      '/api/live-status': { ok: true, items: [{ guid: EPISODES[3].guid, status: 'live' }] },
    };
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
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
    keysend: async (a) => { window.__paid.push(Number(a.amount)); return { preimage: '00'.repeat(32) }; },
    sendPayment: async () => { throw new Error('e2e: keysend only'); }, makeInvoice: async () => { throw new Error('e2e'); },
  };
  window.__msh = {};
  const ms = navigator.mediaSession;
  if (ms) { const orig = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, h) => { window.__msh[a] = h; try { orig(a, h); } catch {} }; }
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
  window.__see = (v) => { window.__hidden = !v; document.dispatchEvent(new Event('visibilitychange')); if (v) window.dispatchEvent(new Event('focus')); };
  // The elements the page plays, the Android keeper too (it is not in the document).
  const P = HTMLMediaElement.prototype;
  const { play, pause } = P;
  window.__els = new Set();
  let restore = null; // what the phone starts again when it gives the audio back
  P.play = function () { window.__els.add(this); return play.call(this); };
  P.pause = function () { restore?.delete(this); return pause.call(this); };
  window.__interrupt = () => { restore = new Set([...window.__els].filter((e) => !e.paused)); for (const e of restore) pause.call(e); };
  window.__resume = (always) => { const back = always ? [...window.__els].filter((e) => e.isConnected || e.loop) : [...(restore ?? [])]; restore = null; for (const e of back) play.call(e).catch(() => {}); };
})();` });
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', DESKTOP
  ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
  : { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const chromeUA = (await send('Browser.getVersion')).result.userAgent;

// --- what the page says -------------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const VI = `document.querySelector('video')`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const WAITS = `/waiting for signal/i.test(${BAR})`;
const TOGGLE = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^(Play|Pause)$/.test(b.getAttribute('aria-label') ?? ''))`;
/** What the listener sees and hears: the button, the lock screen, and whether the element runs. */
const state = (el = AU) => js(`({ button: ${TOGGLE}?.getAttribute('aria-label'), lock: navigator.mediaSession.playbackState, runs: !!${el} && !${el}.paused })`);
const PAUSED = { button: 'Play', lock: 'paused', runs: false };
const PLAYING = { button: 'Pause', lock: 'playing', runs: true };
const press = () => js(`(${TOGGLE}.click(), true)`);
const at = (el = AU) => js(`${el}?.currentTime ?? -1`);
const place = () => js(`Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1)`);
const nowK = () => js(`Number((/Pause item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
const sounds = async (ms = 1200, el = AU) => { const a = await at(el); await wait(ms); return !(await js(`${el}.paused`)) && (await at(el)) > a + ms / 4000; };
const untilSounds = async (ms, el = AU) => { for (let i = 0; i < ms; i += 600) if (await sounds(600, el)) return true; return false; };
const seconds = async (fn, max) => { const t0 = Date.now(); while (Date.now() - t0 < max) { if (await fn()) return (Date.now() - t0) / 1000; await wait(150); } return null; };
const log = () => js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-40).join('\\n         ')`);
const see = (v) => js(`(window.__see(${v}), 1)`);
const interrupt = () => js(`(window.__interrupt(), 1)`);
const resumeByPhone = (who) => js(`(window.__resume(${who === 'chrome'}), 1)`);
async function shot(name) {
  if (!process.env.SHOTS) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${DESKTOP ? 'desktop' : 'phone'}.png`, Buffer.from(result.data, 'base64'));
}

async function openShow(show, { ua = chromeUA, seed = {}, path } = {}) {
  back();
  await send('Emulation.setUserAgentOverride', { userAgent: ua });
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const seedIt = `(() => { const keep = localStorage.getItem('bmb:whats_new'); localStorage.clear(); sessionStorage.clear(); if (keep) localStorage.setItem('bmb:whats_new', keep);
    localStorage.setItem('bmb:webln_picked', 'balance');
    const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, s[k]); return 1; })()`;
  await js(seedIt); await wait(800); await js(seedIt);
  await send('Page.navigate', { url: `${APP}${path ?? `/?podcast=${show.podcastGuid}`}` });
  if (path) return;
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes('Pause item'))`, 20000);
  await wait(800);
}
const tapRow = (k) => js(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Pause item ${k}'));
  const b = li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; b?.click(); return !!b; })()`);
async function playAt(k, sec) {
  await tapRow(k);
  const ok = await untilSounds(15000);
  t.ok(`item ${k} plays`, ok, ok ? '' : await log());
  if (!sec) return;
  await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec});
    i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  t.ok(`…from ${sec} s`, (await untilSounds(8000)) && (await at()) >= sec - 1, `at ${await at()}`);
}
async function download(k) {
  const ROW = `[...document.querySelectorAll('li')].find((li) => [...li.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Pause item ${k}') && li.querySelector('button[aria-label^="More actions for "]'))`;
  await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok(`item ${k} is downloaded`, await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000), await js(`${ROW}?.textContent`));
}
/** The whole promise: paused now, paused on return, paused when the phone starts it again, and one press plays on. */
async function staysPaused(held, { hidden, who }) {
  t.equal('it is paused: ▶ on the button, paused on the lock screen, no sound', await state(), PAUSED, await log());
  if (hidden) await see(true);
  if (who) await resumeByPhone(who);
  await wait(2500);
  t.equal(who ? 'back on screen, audio free again: still paused' : 'later: still paused', await state(), PAUSED, await log());
  t.ok('the place is kept', Math.abs((await place()) - held) <= 2, `${held} -> ${await place()}`);
  await press();
  t.ok('one press plays on', await untilSounds(8000), await log());
  t.ok('…from the place', (await at()) >= held - 2 && (await at()) < held + 12, `held ${held}, now ${await at()}`);
}

// ---------------------------------------------------------------------------
if (section(1, 'An episode: another app takes the audio, then gives it back')) {
  for (const [name, ua, who] of [['iPhone', IPHONE, 'webkit'], ['Android', ANDROID, 'chrome']]) {
    console.log(`   ${name}, the app is left first`);
    await openShow(SHOW, { ua });
    await playAt(0, 200);
    await see(false);
    await wait(1000);
    t.equal('hidden, it plays on', await state(), PLAYING);
    await interrupt();
    const held = await at();
    await wait(500);
    if (name === 'iPhone') await shot('paused');
    await staysPaused(held, { hidden: true, who });
    console.log(`   ${name}, the headphones come out while the app is on screen`);
    const held2 = await at();
    await interrupt();
    await wait(500);
    await staysPaused(held2, { hidden: false, who: null });
  }
  await js(`(${TOGGLE}.click(), 1)`); await wait(60); await js(`(${TOGGLE}.click(), 1)`);
  await wait(1500);
  t.equal('pause and play pressed quickly: it plays', await state(), PLAYING, await log());
}

// ---------------------------------------------------------------------------
if (section(2, 'A list goes on with the screen locked: its own pauses are not "paused"')) {
  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(ALBUM, { ua });
    await playAt(10);
    await see(false);
    for (const k of [11, 12, 13]) t.ok(`${name}, hidden: song ${k} follows and plays`, (await seconds(async () => (await nowK()) === k, 15000)) !== null && await untilSounds(6000), await log());
    t.equal(`${name}: still playing`, await state(), PLAYING);
    await interrupt();
    await wait(500);
    t.equal(`${name}: then another app takes the audio: paused`, await state(), PAUSED, await log());
    await see(true);
  }
}

// ---------------------------------------------------------------------------
if (section(3, 'A pause during the wait for the signal')) {
  await openShow(SHOW, { ua: IPHONE });
  await playAt(4, 100);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 25000)) !== null, await log());
  t.equal('…and still means to play', (await state()).button, 'Pause');
  const failed = await js(`!!${AU}.error`);
  await see(false);
  await interrupt();
  await wait(2500);
  t.equal('another app takes the audio: paused, and the line is gone', [(await state()).button, (await state()).lock, await js(WAITS)], ['Play', 'paused', false], `element failed before: ${failed}\n${await log()}`);
  const held = await place();
  await see(true);
  back();
  await js(`window.dispatchEvent(new Event('online'))`);
  await resumeByPhone('webkit');
  await wait(8000);
  t.equal('the signal is back: still paused', await state(), PAUSED, await log());
  await press();
  t.ok('one press plays on', await untilSounds(15000), await log());
  t.ok('…from the place', (await at()) >= held - 2.5, `held ${held}, now ${await at()}`);
}

// ---------------------------------------------------------------------------
if (section(4, 'A downloaded song')) {
  await openShow(ALBUM, { ua: IPHONE });
  await download(13);
  await playAt(13, 100);
  t.equal('it plays from the phone', await js(`${AU}.currentSrc.startsWith('blob:')`), true);
  await see(false);
  await wait(500);
  await interrupt();
  const held = await at();
  await wait(500);
  await staysPaused(held, { hidden: true, who: 'webkit' });
}

// ---------------------------------------------------------------------------
if (section(5, 'A live show: paused stays paused, and play goes to the live edge')) {
  await openShow(SHOW, { ua: IPHONE });
  await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Pause item 3/.test(x.closest('li, section, div.card, article')?.textContent ?? '')); b?.click(); return !!b; })()`);
  t.ok('it plays', await untilSounds(15000), await log());
  await see(false);
  await interrupt();
  await wait(500);
  t.equal('paused', await state(), PAUSED, await log());
  await see(true);
  await resumeByPhone('chrome');
  await wait(2500);
  t.equal('on return: still paused', await state(), PAUSED, await log());
  const asked = liveAsked;
  await press();
  t.ok('play connects again, to the live edge', (await untilSounds(10000)) && liveAsked > asked, `${asked} -> ${liveAsked} connections; ${await log()}`);
}

// ---------------------------------------------------------------------------
if (section(6, 'The Android keeper neither holds the audio nor starts again')) {
  const KEEPER = `[...window.__els].find((e) => e.loop && !e.isConnected)`;
  await openShow(SHOW, { ua: ANDROID });
  await playAt(0, 200);
  t.equal('the keeper runs beside the episode', await js(`!${KEEPER}.paused`), true);
  await js(`(HTMLMediaElement.prototype.pause.call(${AU}), 1)`);
  await wait(500);
  t.equal('only the episode is paused from outside: the keeper stops too', await js(`${KEEPER}.paused`), true, await log());
  await see(false);
  await see(true);
  await js(`(HTMLMediaElement.prototype.play.call(${KEEPER}), 1)`);
  await wait(800);
  t.equal('Android starts the keeper alone after the return: it stops again', await js(`${KEEPER}.paused`), true);
  t.equal('…and the episode is paused', await state(), PAUSED);
  await press();
  t.ok('a press plays both', (await untilSounds(8000)) && await js(`!${KEEPER}.paused`), await log());
  await js(`(HTMLMediaElement.prototype.pause.call(${KEEPER}), 1)`);
  await wait(800);
  t.equal('the keeper stops while the episode gives sound: the episode plays on', await state(), PLAYING);
  // An element with no data is not in Chrome's media session, so only the keeper hears of
  // the lost audio: between two songs, or here, in a wait for the signal.
  await openShow(SHOW, { ua: ANDROID });
  await playAt(4, 100);
  lose();
  t.ok('an episode waits for the signal', (await seconds(() => js(WAITS), 25000)) !== null, await log());
  await js(`(HTMLMediaElement.prototype.pause.call(${KEEPER}), 1)`);
  await wait(800);
  t.equal('another app takes the audio from the keeper: paused', [(await state()).button, (await state()).lock, await js(WAITS)], ['Play', 'paused', false], await log());

  // Between two songs the next one has no data yet: its play() waits, and only the keeper hears.
  await openShow(ALBUM, { ua: ANDROID });
  held11 = [];
  await playAt(10);
  await see(false);
  t.ok('the next song is asked for and has no data yet', (await seconds(async () => held11.length > 0 && (await nowK()) === 11, 15000)) !== null && await js(`!${AU}.paused && ${AU}.readyState === 0`), await log());
  await js(`(HTMLMediaElement.prototype.pause.call(${KEEPER}), 1)`);
  await wait(500);
  t.equal('another app takes the audio there: paused', await state(), PAUSED, await log());
  letGo();
  await wait(2500);
  t.equal('…and the song does not start when its data comes', await state(), PAUSED, await log());
  await js(`(HTMLMediaElement.prototype.play.call(${KEEPER}), 1)`);
  t.ok('a call that ends there: the next song plays', (await untilSounds(8000)) && (await nowK()) === 11, await log());
}

// ---------------------------------------------------------------------------
if (section(7, 'Silence costs nothing')) {
  await openShow(SHOW, { ua: IPHONE, seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  const total = () => js(`(() => { const l = ${STREAM_PENDING}; return window.__paid.reduce((a, b) => a + b, 0) + (l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0); })()`);
  await playAt(0, 200);
  await wait(11000); // the ledger goes to disk every 10 s
  t.ok('streaming counts while it plays', (await total()) > 0, `${await total()} sats`);
  await see(false);
  await interrupt();
  await wait(12000);
  const s1 = await total();
  await wait(12000);
  t.equal('not one sat more in 12 s of silence', await total(), s1);
  const heard = (await place()) - 200;
  t.ok('…and what was counted is what was heard, at 10 sats a second', s1 <= (heard + 3) * 10, `${s1} sats for ${heard} s`);
  await resumeByPhone('webkit');
  t.ok('the call ends, the sound comes back', await untilSounds(8000), await log());
  // The press sent what waited, and the next write comes 10 s after it.
  await wait(6000);
  await seconds(async () => (await total()) > s1, 12000);
  const heard2 = (await place()) - 200;
  const s2 = await total();
  t.ok('…and streaming counts again, only what is heard', s2 > s1 && s2 <= (heard2 + 3) * 10, `${s1} -> ${s2} sats for ${heard2} s`);
}

// ---------------------------------------------------------------------------
if (section(8, 'A video on an iPhone')) {
  const VIDEO_BTN = `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => /video/i.test(b.textContent) && b.offsetParent)`;
  const openVideo = async (ua = IPHONE) => {
    await openShow(SHOW, { ua });
    await playAt(2, 100);
    if (!await js(`!!${VIDEO_BTN}`)) await js(`(document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]').click(), 1)`);
    await until(`!!${VIDEO_BTN}`, 8000);
    await js(`(${VIDEO_BTN}.click(), 1)`);
    t.ok('it plays on the <video>', await untilSounds(15000, VI), await log());
  };
  await openVideo();
  // A phone that refuses to start the hidden <video> again (one that allows it: `e2e:bgvideo`, 9).
  await js(`(${VI}.play = function () { return document.visibilityState === 'hidden' ? Promise.reject(new DOMException('no press', 'NotAllowedError')) : HTMLMediaElement.prototype.play.call(this); }, 1)`);
  // WebKit pauses a <video> that leaves the screen, and may do it before the page hears of it.
  await js(`(HTMLMediaElement.prototype.pause.call(${VI}), 1)`);
  await wait(100);
  await see(false);
  t.ok('the phone pauses the <video>, then hides the app: the <audio> takes over', await untilSounds(8000), await log());
  t.equal('…and it still plays', await state(), PLAYING);
  await see(true);
  t.ok('back on screen: the picture plays again', await untilSounds(8000, VI), await log());
  await interrupt();
  await wait(2500);
  t.equal('a call while the video is on screen: paused', await state(VI), PAUSED, await log());
  await resumeByPhone('chrome');
  await wait(1500);
  t.equal('…and it plays again after it', await state(VI), PLAYING, await log());

  // In picture-in-picture the buttons on the picture act on the element, not on the page.
  await openVideo();
  await js(`(Object.defineProperty(${VI}, 'webkitPresentationMode', { configurable: true, get: () => 'picture-in-picture' }), 1)`);
  await js(`(HTMLMediaElement.prototype.pause.call(${VI}), 1)`);
  await wait(500);
  t.equal('❚❚ on the small picture: the app says paused', await state(VI), PAUSED, await log());
  await js(`(HTMLMediaElement.prototype.play.call(${VI}), 1)`);
  t.ok('▶ on the small picture plays', await untilSounds(5000, VI), await log());
  t.equal('…and the app says so', await state(VI), PLAYING);

  // Firefox's own small window does the same, and tells the page nothing at all.
  await openVideo(FIREFOX);
  await js(`(HTMLMediaElement.prototype.pause.call(${VI}), 1)`);
  await wait(500);
  t.equal('Firefox, ❚❚ on its small window: the app says paused', await state(VI), PAUSED, await log());
  await js(`(HTMLMediaElement.prototype.play.call(${VI}), 1)`);
  t.ok('Firefox, ▶ there plays', await untilSounds(5000, VI), await log());
  t.equal('…and the app says so', await state(VI), PLAYING);
}

// ---------------------------------------------------------------------------
if (section(9, 'A download that the browser refused while paused: play does not show ❚❚ over silence')) {
  await openShow(SHOW);
  await download(1);
  // As a download from before the parts (docs/downloads.md): one entry in the Cache API.
  // A refused file in parts streams instead, so it never comes here.
  await js(`(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => r(q.result); });
    const store = db.transaction('downloads', 'readwrite').objectStore('downloads');
    const recs = await new Promise((r) => { const q = store.getAll(); q.onsuccess = () => r(q.result); });
    const rec = recs.find((x) => JSON.stringify(x).includes('Pause item 1"')); // section 4 left one too
    delete rec.store; delete rec.partsRun;
    await new Promise((r) => { store.put(rec).onsuccess = r; });
    db.close();
    await (await caches.open('bmb-downloads-v1')).put(rec.key, new Response('this is not audio '.repeat(4000), { headers: { 'content-type': 'audio/mpeg' } }));
    return 1;
  })()`);
  await js(`localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify([{ episode: EPISODES[1], podcast: SHOW }]))}); true`);
  await send('Page.navigate', { url: `${APP}/listen` });
  t.ok('it is in the bar, paused, and its load failed', await until(`!!${AU}?.error && ${AU}.src.startsWith('blob:')`, 20000), await log());
  t.equal('▶ shows', (await state()).button, 'Play');
  await press();
  await wait(2500);
  t.equal('play is pressed: ▶ again, for no sound can come', [(await state()).button, (await state()).lock], ['Play', 'paused'], await log());
  t.ok('…and the bar says why', await js(`/not found|can't be played|Couldn't load/.test(${BAR})`), await js(BAR));
}

// ---------------------------------------------------------------------------
if (section(10, 'A phone call: paused during it, and the sound comes back by itself after it')) {
  const comesBack = async (held, name) => {
    t.ok(`${name}: the sound comes back`, await untilSounds(8000), await log());
    t.equal('…and the button and the lock screen say so', await state(), PLAYING, await log());
    t.ok('…from the place', (await at()) >= held - 2 && (await at()) < held + 12, `held ${held}, now ${await at()}`);
  };
  for (const [name, ua, who] of [['iPhone', IPHONE, 'webkit'], ['Android', ANDROID, 'chrome']]) {
    await openShow(SHOW, { ua });
    await playAt(0, 200);
    await see(false);
    await wait(500);
    await interrupt();
    let held = await at();
    await wait(3000);
    t.equal(`${name}, locked: paused during the call`, await state(), PAUSED, await log());
    await resumeByPhone(who);
    await comesBack(held, 'the call ends with the phone still locked');
    await wait(1200); // under 1 s the return counts as what started it (RETURN_RACE_MS)
    await see(true);
    await wait(1500);
    t.equal('…and it plays on when the app is opened', await state(), PLAYING, await log());

    await interrupt();
    held = await at();
    await wait(1500);
    t.equal(`${name}, the call is a banner over the app: paused`, await state(), PAUSED, await log());
    await resumeByPhone(who);
    await comesBack(held, 'the call ends');

    await see(false);
    await interrupt();
    await wait(1500);
    await resumeByPhone(who);
    await wait(150);
    await see(true);
    await wait(1500);
    t.equal(`${name}, the start and the return come together, as after another app: paused`, await state(), PAUSED, await log());
    await resumeByPhone('chrome');
    await wait(1500);
    t.equal('…and once back, only the listener starts it', await state(), PAUSED, await log());
    await press();
    t.ok('one press plays on', await untilSounds(8000), await log());

    await press();
    await wait(300);
    await see(false);
    await resumeByPhone('chrome');
    await wait(1500);
    t.equal(`${name}, the listener paused it before: no start of the phone counts`, await state(), PAUSED, await log());
    if (name === 'iPhone') {
      const lines = await js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => / (pause|play)\\.outside/.test(l)).join('\\n')`);
      t.ok('the log says who started, hidden or not, and how long after', /play\.outside .*kind=resume/.test(lines) && /hid=1/.test(lines) && /away=\d/.test(lines), lines);
      t.ok('…with no title and no address', !/Pause item|http/.test(lines), lines);
    }
  }

  const KEEPER = `[...window.__els].find((e) => e.loop && !e.isConnected)`;
  await see(true);
  await press();
  await untilSounds(5000);
  await see(false);
  await interrupt();
  const held = await at();
  await wait(1000);
  await js(`(HTMLMediaElement.prototype.play.call(${KEEPER}), 1)`);
  await comesBack(held, 'Android starts only the keeper again');

  await openShow(SHOW, { ua: IPHONE });
  await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Pause item 3/.test(x.closest('li, section, div.card, article')?.textContent ?? '')); b?.click(); return !!b; })()`);
  t.ok('a live show plays', await untilSounds(15000), await log());
  await see(false);
  await interrupt();
  await wait(2000);
  const asked = liveAsked;
  await resumeByPhone('webkit');
  t.ok('it comes back after the call, at the live edge', (await untilSounds(10000)) && liveAsked > asked, `${asked} -> ${liveAsked}; ${await log()}`);
  t.equal('…and says so', await state(), PLAYING);
}

t.equal('no exception in the page', pageErrors, []);
console.log(t.fails ? `\n${t.fails} outside-pause check(s) FAILED.` : '\nAll outside-pause checks passed.');
host.close();
for (const s of open) s.destroy();
await exit(t.fails ? 1 : 0);
