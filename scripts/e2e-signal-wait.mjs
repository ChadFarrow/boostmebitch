// A song or an episode that loses the signal waits up to 45 s, then goes on from the
// same place by itself, and nothing else in the app stops meanwhile.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:signalwait
//   SHOTS=<folder> saves a picture of each state that the listener sees
//   ONLY=1,3 runs those sections; SIZE=desktop runs at 1280x800 (default: a phone, 390x844)
//
// Chad, 2026-12-22, on the installed app with a poor cell connection: "Wait a little but
// don't let it stop the app from working". Before this an episode with a network error
// stopped, and a song whose request failed while the signal was away was called dead.
//
// THE SIGNAL IS A REAL AUDIO SERVER on this machine that paces the file at the speed it
// plays (3 s ahead), so cutting it empties the buffer in seconds as a cell connection
// does. `lose()` cuts every open response, refuses new ones, and fails the page's
// question to our server (`/api/audio-probe`); `navigator.onLine` stays TRUE, which is
// what a weak cell connection looks like. Section 9 uses the browser's own offline mode.
//
// THE CLOCK (scripts/page-clock.mjs). Where a section only needs the app's own time to pass,
// in silence, the page's clock is skipped: each tick and each try still comes. Where the app
// loads the file again in that time it goes at an even 10 times the speed (`quiet`), since
// the media element needs real time to answer. Sections 8 and 13 (sats) are all in real
// time, and so is what sounds and what waits for the browser's own network.
//
// NO MONEY: the wallet is a WebLN stand-in that records each keysend and pays nothing.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, STREAM_PENDING, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:4010';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const DESKTOP = process.env.SIZE === 'desktop';
const t = checker();
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};

// --- the audio host ---------------------------------------------------------
// CD-like PCM (192 KB/s), made as it is sent: Chrome reads 32 KB blocks, so a small file
// at 8 KB/s never starts at the pace it plays.
const SECONDS = 900;
const RATE = 192_000;
const BOTH = 120;
const SHORT = 30; // a downloadable song: sent at once
// Section 14: the same silence at 192 kHz. A block of 32 KB is 43 ms of it, so the element knows the
// length of the file well before it has the 200 ms of sound that it needs to play.
const WIDE = 4;
let wide = 1;
const headerFor = (seconds) => {
  const n = RATE * wide * seconds;
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(48_000 * wide, 24); b.writeUInt32LE(RATE * wide, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
/** Bytes `from`..`to` (not included) of a silent file of `seconds`. */
const bytes = (seconds, from, to) => {
  const out = Buffer.alloc(to - from);
  if (from < 44) headerFor(seconds).copy(out, 0, from, Math.min(44, to));
  return out;
};
let up = true;
let hang = false;     // section 14: the host takes the request and says nothing
let hostDown = false; // section 15: only the audio host is away, our server answers
let slowPlace = null; // section 14: a slow host. The head of the file, block by block, until the element asks for its place
const open = new Set();
/** Every request the element made: `{ k, at, up }`. */
const asked = [];
const host = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const k = Number(u.searchParams.get('k'));
  asked.push({ k, at: Date.now(), up, head: /^bytes=0-$/.test(req.headers.range ?? 'bytes=0-') });
  if (process.env.HOSTLOG) console.log('   host', k, req.method, req.headers.range, up);
  if (!up || hostDown) { req.socket.destroy(); return; }
  if (hang) { open.add(req.socket); return; }
  if (slowPlace && Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0) > RATE * 60) { slowPlace.push(() => host.emit('request', req, res)); return; }
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  if (u.pathname === '/gone.wav') { res.writeHead(404, cors); res.end('gone'); return; }
  if (u.pathname === '/text.wav') { res.writeHead(200, { ...cors, 'content-type': 'audio/mpeg' }); res.end('this is not audio '.repeat(200)); return; }
  const secs = u.pathname === '/short.wav' ? SHORT : u.pathname === '/both.wav' ? BOTH : SECONDS;
  const size = 44 + RATE * wide * secs;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const live = u.pathname === '/live.wav';
  const from = m && !live ? Number(m[1]) : 0;
  const to = m && !live && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  res.writeHead(live ? 200 : m ? 206 : 200, {
    ...cors, 'content-type': 'audio/wav',
    ...(live ? {} : { 'accept-ranges': 'bytes', 'content-length': to - from + 1 }),
    ...(m && !live ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
  });
  // `both`: the element gets it at the speed of play, a download gets it at once.
  if (u.pathname === '/short.wav' || (u.pathname === '/both.wav' && req.headers['sec-fetch-dest'] === 'empty')) { res.end(bytes(secs, from, to + 1)); return; }
  open.add(req.socket);
  const t0 = Date.now();
  let at = from;
  // Section 16: the first 36 KB at 1.5 KB/s, a file whose head comes in over a weak link.
  const SLOW = 36_000;
  const slowSec = u.pathname === '/slow.wav' ? SLOW / 1500 : 0;
  // Section 16: 60 KB/s for a file that plays at 192 KB/s, a weak link that works.
  const pace = u.pathname === '/weak.wav' ? 60_000 : RATE * wide;
  const pump = () => {
    const s = (Date.now() - t0) / 1000;
    if (s < slowSec && from < SLOW) {
      const n = Math.min(to + 1, from + Math.floor(s * 1500));
      if (n > at) { res.write(bytes(secs, at, n)); at = n; }
      return;
    }
    if (slowPlace?.length) return;
    const allowed = Math.min(to + 1, slowPlace ? at + 32_768 : from + 44 + Math.floor((s + (pace === 60_000 ? 0 : 3)) * pace));
    if (allowed > at) { res.write(bytes(secs, at, allowed)); at = allowed; }
    if (at > to) { clearInterval(timer); res.end(); }
  };
  const timer = setInterval(pump, 200);
  pump();
  res.on('close', () => { clearInterval(timer); open.delete(req.socket); });
});
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 4011), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;
const lose = () => { up = false; for (const s of open) s.destroy(); open.clear(); };
const back = () => { up = true; };
const letPlace = () => { const wait = slowPlace; slowPlace = null; for (const go of wait) go(); };

// --- the shows --------------------------------------------------------------
const NODE_A = '02' + 'a1'.repeat(32);
const value = { type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e artist', type: 'node', address: NODE_A, split: 100 }] };
const SHOW_GUID = 'bada5100-0000-4000-8000-000000000001';
const ALBUM_GUID = 'bada5100-0000-4000-8000-000000000002';
const SHOW = { id: 900901, podcastGuid: SHOW_GUID, title: 'E2E Signal Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/show.xml', value };
const ALBUM = { id: 900902, podcastGuid: ALBUM_GUID, title: 'E2E Signal Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/album.xml', value };
const item = (show, k, file, extra = {}) => ({
  id: 99100 + k, guid: `bada5100-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`, podcastGuid: show.podcastGuid, feedId: show.id,
  title: `Signal item ${k}`, episode: k + 1, duration: SECONDS, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: 'audio/wav', value, ...extra,
});
const EPISODES = [item(SHOW, 0, 'a.wav'), item(SHOW, 1, 'a.wav'), item(SHOW, 2, 'gone.wav'), item(SHOW, 3, 'slow.wav'), item(SHOW, 4, 'weak.wav')];
const TRACKS = [item(ALBUM, 10, 'a.wav'), item(ALBUM, 11, 'short.wav', { duration: SHORT }), item(ALBUM, 12, 'gone.wav'), item(ALBUM, 13, 'a.wav'), item(ALBUM, 14, 'text.wav'), item(ALBUM, 15, 'a.wav'), item(ALBUM, 16, 'short.wav', { duration: SHORT })];
const STREAMED = item(ALBUM, 17, 'both.wav', { duration: BOTH });
const WINDOW = { startTime: 300, duration: 590, remotePercentage: 100, remoteItem: { feedGuid: ALBUM_GUID, itemGuid: TRACKS[0].guid } };
const LIVE = item(SHOW, 30, 'live.wav', { liveStatus: 'live', duration: 0 });

const { page } = await launchChrome({ name: 'signalwait', autoplay: true, clock: true, args: ['--disable-gpu'] });
const { send, js, until, on } = page;
const pageErrors = [];
let probes = 0;
let liveItem = false;
let streamed = false; // the end of section 7
let songWindow = false; // section 13
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const json = (o, code = 200) => send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(o) });
  try {
    if (u.port && u.origin !== APP) { await send('Fetch.continueRequest', { requestId }); return; }
    if (u.pathname === '/api/audio-probe') {
      probes++;
      if (!up) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
      if (hostDown) { await json({ status: 503 }); return; }
      await json({ status: /gone\.wav/.test(u.searchParams.get('url') ?? '') ? 404 : 206 });
      return;
    }
    if (!up) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
    const album = (u.searchParams.get('guid') ?? u.searchParams.get('podcastGuid') ?? '') === ALBUM_GUID || u.searchParams.get('id') === String(ALBUM.id);
    if (u.pathname === '/api/by-guid') { await json({ podcast: album ? ALBUM : SHOW }); return; }
    if (u.pathname === '/api/feed') { await json({ podcast: album ? ALBUM : SHOW, episodes: album ? (streamed ? [...TRACKS, STREAMED] : TRACKS) : liveItem ? [LIVE, ...EPISODES] : songWindow ? [{ ...EPISODES[0], valueTimeSplits: [WINDOW] }] : EPISODES }); return; }
    if (u.pathname === '/api/value-splits') {
      await json({ splits: songWindow ? [{ ...WINDOW, title: 'Window song', value }] : [] });
      return;
    }
    if (u.pathname === '/api/item-value') { await json({ read: true, value }); return; }
    if (u.pathname === '/api/live-shows') { await json({ items: [], unverifiedFeeds: 0, truncated: false }); return; }
    if (u.pathname.startsWith('/api/nostr/') || u.pathname.startsWith('/api/lightning/')) { await json({ error: 'e2e' }, 503); return; }
    await json({});
  } catch { /* the page went away under a paused request */ }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${PICK_WEBLN}
  ${SEEN_WHATS_NEW}
  window.__paid = [];
  window.webln = {
    enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: 100000 }),
    keysend: async (a) => { window.__paid.push({ at: Date.now(), amount: Number(a.amount) }); return { preimage: '00'.repeat(32) }; },
    sendPayment: async () => { throw new Error('e2e: keysend only'); }, makeInvoice: async () => { throw new Error('e2e'); },
  };
  window.__msh = {};
  const ms = navigator.mediaSession;
  if (ms) { const orig = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, h) => { window.__msh[a] = h; try { orig(a, h); } catch {} }; }
  // Section 11: a hidden page whose browser refuses to start audio.
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (window.__hidden && this.isConnected) { this.pause(); return Promise.reject(new DOMException('hidden', 'NotAllowedError')); }
    return play.call(this);
  };
})();` });
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', DESKTOP
  ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
  : { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// --- what the page says -----------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const WAITS = `/waiting for signal/i.test(${BAR})`;
// The line on screen, not the status text for a screen reader.
const FULL_WAITS = `[...document.querySelectorAll('[data-fullscreen-player] p')].some((p) => /waiting for signal/i.test(p.textContent))`;
const NO_SIGNAL = `/No signal/.test(${BAR})`;
const TOGGLE = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^(Play|Pause)$/.test(b.getAttribute('aria-label') ?? ''))`;
const wantsPlay = () => js(`${TOGGLE}?.getAttribute('aria-label') === 'Pause'`);
const press = () => js(`(${TOGGLE}.click(), true)`);
const at = () => js(`${AU}?.currentTime ?? -1`);
/** The place the listener sees: the seek bar. */
const place = () => js(`Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1)`);
const barHeight = () => js(`document.querySelector('${MINI_BAR}').getBoundingClientRect().height`);
const nowK = () => js(`Number((/Signal item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
const sounds = async (ms = 1500) => {
  const a = await at(); await wait(ms); const b = await at();
  return !(await js(`${AU}.paused`)) && b > a + ms / 4000;
};
const untilSounds = async (ms) => { for (let i = 0; i < ms; i += 700) if (await sounds(700)) return true; return false; };
const log = () => js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-45).join('\\n         ')`);
/** `ms` of the page's clock in silence, while the app may load the file again. */
const EVEN = { rate: 10 };
const quiet = (ms) => page.skip(ms, EVEN);
/** Seconds on the PAGE's clock until `test`, skipped: only where no sound loads or plays; else with `EVEN`. */
const skipSeconds = async (test, max, how) => { const ms = await page.skipUntil(test, max, how); return ms === null ? null : ms / 1000; };
const GAVE_UP = `${TOGGLE}?.getAttribute('aria-label') !== 'Pause'`;
const seconds = async (fn, max) => { const t0 = Date.now(); while (Date.now() - t0 < max) { if (await fn()) return (Date.now() - t0) / 1000; await wait(200); } return null; };

async function shot(name) {
  if (!process.env.SHOTS) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${DESKTOP ? 'desktop' : 'phone'}.png`, Buffer.from(result.data, 'base64'));
}

async function openShow(guid, seed = {}) {
  back();
  // A file of the same origin runs no code of the app, so nothing writes over the seed.
  await send('Page.navigate', { url: `${APP}/robots.txt` });
  await until('location.pathname === "/robots.txt" && document.readyState === "complete"', 20000, 50);
  await js(`(() => { const keep = localStorage.getItem('bmb:whats_new'); localStorage.clear(); if (keep) localStorage.setItem('bmb:whats_new', keep);
    localStorage.setItem('bmb:webln_picked', 'balance');
    const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, s[k]); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/?podcast=${guid}` });
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes('Signal item'))`, 20000);
  await wait(800);
}
const tapRow = (k) => js(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Signal item ${k}'));
  const b = li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; b?.click(); return !!b; })()`);
/** Play item k and move to `sec`, well past where a lost place would show. */
async function playAt(k, sec) {
  await tapRow(k);
  const ok = await untilSounds(15000);
  t.ok(`item ${k} plays`, ok, ok ? '' : await log());
  if (sec) {
    await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await wait(1500);
    t.ok(`…from ${sec} s`, (await untilSounds(8000)) && (await at()) >= sec - 1, `at ${await at()}`);
  }
}

// ---------------------------------------------------------------------------
if (section(1, 'The signal is lost for 10 s: the episode waits, then goes on by itself')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  const h = await barHeight();
  await js('window.__sameDocument = true');
  lose();
  const shown = await seconds(() => js(WAITS), 20000);
  t.ok('the bar says "waiting for signal"', shown !== null, await log());
  await shot('bar-waiting');
  const held = await place();
  t.equal('❚❚ stays: the player still means to play', await wantsPlay(), true);
  t.equal('the line takes no row of its own: the bar keeps its height', await barHeight(), h);
  t.equal('nothing is wider than the screen', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
  t.equal('navigator.onLine said nothing', await js('navigator.onLine'), true);
  await wait(Math.max(0, 10000 - (shown ?? 0) * 1000));
  t.ok('the place did not move while it waited', Math.abs((await place()) - held) <= 1, `${held} -> ${await place()}`);
  back();
  t.ok('it plays again by itself', await untilSounds(15000), await log());
  const now = await at();
  t.ok('…from the same place', now >= held - 2.5 && now < held + 14, `waited at ${held}, now ${now}`);
  t.ok('the line is gone within a second', await until(`!${WAITS}`, 1000));
  t.equal('no error is left on screen', await js(`/⚠/.test(${BAR})`), false);
  t.equal('the page was never loaded again', await js('window.__sameDocument === true'), true);
}

// ---------------------------------------------------------------------------
if (section(2, 'The signal does not come back: the wait ends after 45 s, and one press goes on')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  lose();
  const from = asked.length;
  const p0 = probes;
  const shown = await seconds(() => js(WAITS), 20000);
  t.ok('it waits', shown !== null, await log());
  const held = await place();
  const ended = await skipSeconds(GAVE_UP, 60000);
  t.ok('the wait ends, about 45 s after it started', ended !== null && ended > 36 && ended < 50, `after ${ended} s`);
  t.ok('…and says why', await js(NO_SIGNAL), await js(BAR));
  await shot('bar-no-signal');
  t.equal('…without the waiting line', await js(WAITS), false);
  t.ok('the place is kept', Math.abs((await place()) - held) <= 1, `${held} -> ${await place()}`);
  t.ok('no tight loop: at most 10 questions and 10 loads of the file', probes - p0 <= 10 && asked.length - from <= 40, `${probes - p0} questions, ${asked.length - from} requests`);
  console.log(`         (${probes - p0} questions to our server, ${asked.length - from} requests of the browser to the audio host)`);
  back();
  await quiet(7000);
  t.equal('the signal is back, and nothing starts by itself', [await wantsPlay(), await sounds()], [false, false]);
  await press();
  t.ok('one press on Play goes on', await untilSounds(15000), await log());
  const now = await at();
  t.ok('…from the place', now >= held - 2.5 && now < held + 16, `held ${held}, now ${now}`);
}

// ---------------------------------------------------------------------------
if (section(3, 'A dead file is handled at once: no 45 s of silence')) {
  await openShow(SHOW_GUID);
  await tapRow(2);
  const told = await seconds(() => js(`/Episode not found/.test(${BAR})`), 20000);
  t.ok('a 404 with nothing after it says so within 4 s', told !== null && told < 4, `${told} s; ${await js(BAR)}`);
  t.equal('…and never said it waits', await js(`(localStorage.getItem('bmb:plog:device') ?? '').includes('signal.shown')`), false);
  t.equal('…and the button reads Play', await wantsPlay(), false);
  // The file is known gone now: a press loads it once, and must not wait for a signal.
  await press();
  await quiet(6000);
  t.equal('Play on a file known gone: no wait, the same words, and Play again',
    [await js(WAITS), await js(`/Episode not found/.test(${BAR})`), await wantsPlay()], [false, true, false], await log());
  await openShow(ALBUM_GUID);
  await tapRow(12);
  const next = await seconds(async () => (await nowK()) === 13, 20000);
  t.ok('a 404 in an album: the next song within 4 s', next !== null && next < 4, `${next} s`);
  await tapRow(14);
  const skipped = await seconds(async () => (await nowK()) === 15, 20000);
  t.ok('a file that is no audio, on a host that answers 200: the next song within 4 s', skipped !== null && skipped < 4, `${skipped} s; ${await log()}`);
  t.ok('…which plays', await untilSounds(10000));
}

// ---------------------------------------------------------------------------
if (section(4, 'Pause ends the wait, and nothing starts by itself later')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const held = await place();
  await quiet(3000);
  await press();
  await wait(200);
  t.equal('the line is gone at once, ▶ shows', [await js(WAITS), await wantsPlay()], [false, false]);
  await wait(1500);
  back();
  await js(`window.dispatchEvent(new Event('online'))`);
  await quiet(8000);
  t.equal('the signal is back: still paused', [await wantsPlay(), await sounds()], [false, false]);
  t.ok('the place is kept', Math.abs((await place()) - held) <= 1, `${held} -> ${await place()}`);
  await press();
  t.ok('Play goes on', await untilSounds(15000), await log());
  t.ok('…from the place', (await at()) >= held - 2.5, `held ${held}, now ${await at()}`);
}

// ---------------------------------------------------------------------------
if (section(5, 'Another song, ⏭ and a seek work during the wait')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await tapRow(1);
  t.ok('a tap on another episode: it is the current one at once', (await seconds(async () => (await nowK()) === 1, 1500)) !== null);
  back();
  t.ok('…and it plays when the signal is back', await untilSounds(20000), await log());
  t.equal('…not the one that waited', await nowK(), 1);
  t.ok('…from its start', (await at()) < 25, `${await at()}`);

  await openShow(ALBUM_GUID);
  await playAt(10, 200);
  lose();
  t.ok('a song waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(i, 500); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(500);
  t.equal('a seek moves the place', await place(), 500);
  back();
  t.ok('…and the song goes on from there', (await untilSounds(20000)) && (await at()) >= 498 && (await at()) < 520, `${await at()}; ${await log()}`);
  lose();
  t.ok('it waits again', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await js(`window.__msh.nexttrack({ action: 'nexttrack' }); true`);
  t.ok('⏭ moves on at once', (await seconds(async () => (await nowK()) === 11, 1500)) !== null);
}

// ---------------------------------------------------------------------------
if (section(6, 'Every page opens during the wait')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  await js('window.__sameDocument = true');
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const held = await place();
  const visited = [];
  for (const href of ['/music', '/podcasts', '/listen']) {
    const tapped = await js(`(() => { const a = [...document.querySelectorAll('a')].find((x) => x.getAttribute('href') === '${href}' && x.getClientRects().length); a?.click(); return !!a; })()`);
    if (tapped && await until(`location.pathname.startsWith('${href}')`, 8000)) visited.push(href);
  }
  t.ok('two or more pages opened', visited.length >= 2, JSON.stringify(visited));
  t.equal('…with no reload, and the bar still waits', [await js('window.__sameDocument === true'), await js(WAITS)], [true, true]);
  await js(`document.querySelector('${MINI_BAR}').click(); true`);
  t.ok('the fullscreen player opens and says it waits', await until(`${FULL_WAITS}`, 5000));
  await wait(500);
  await shot('fullscreen-waiting');
  back();
  t.ok('the episode goes on', await untilSounds(20000), await log());
  t.ok('…from its place', (await at()) >= held - 2.5, `held ${held}, now ${await at()}`);
  t.ok('…and the fullscreen player stops saying it', await until(`!${FULL_WAITS}`, 1000));
}

// ---------------------------------------------------------------------------
if (section(7, 'A downloaded song needs no signal, and the wait goes on to it')) {
  await openShow(ALBUM_GUID);
  for (const k of [16, 11]) {
    const ROW = `[...document.querySelectorAll('li')].find((li) => [...li.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Signal item ${k}') && li.querySelector('button[aria-label^="More actions for "]'))`;
    await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
    await until(`!!document.querySelector('[role="menu"]')`, 5000);
    await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
    t.ok(`song ${k} is downloaded`, await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000), await js(`${ROW}?.textContent`));
  }
  await playAt(10, 200);
  lose();
  t.ok('song 10 waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const moved = await skipSeconds(async () => (await nowK()) === 11, 60000);
  t.ok('after the wait the list goes on with the downloaded song 11', moved !== null && moved > 35, `${moved} s; ${await log()}`);
  t.ok('…which plays with no signal', (await untilSounds(8000)) && await js(`${AU}.currentSrc.startsWith('blob:')`), await log());
  await wait(6000);
  t.equal('…and never waits', [await js(WAITS), await sounds()], [false, true]);

  // Up Next: the item that waited was not heard to its end, so it stays in the list.
  const q = (e, p) => ({ episode: e, podcast: p });
  back();
  await js(`localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify([q(EPISODES[0], SHOW), q(TRACKS[1], ALBUM), q(TRACKS[6], ALBUM), q(EPISODES[1], SHOW)]))}); true`);
  await send('Page.navigate', { url: `${APP}/listen` });
  await until(`document.readyState === "complete"`);
  const HEAD = `[...document.querySelectorAll('button')].find((b) => /^(Play|Resume) Signal item 0$/.test(b.getAttribute('aria-label') ?? ''))`;
  await until(`!!${HEAD}`, 15000);
  await js(`${HEAD}.click()`);
  t.ok('the head of Up Next plays', await untilSounds(15000), await log());
  lose();
  t.ok('…and waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const then = await skipSeconds(async () => (await nowK()) === 11, 60000);
  t.ok('…then the downloaded one plays', then !== null, await log());
  const left = async () => JSON.parse(await js(`localStorage.getItem('bmb:listen_queue:guest') ?? '[]'`)).map((i) => Number(i.episode.title.split(' ').at(-1)));
  t.equal('the item that waited is still in Up Next, below the last downloaded one', await left(), [11, 16, 0, 1]);
  await untilSounds(8000); // before that the element still holds the item that waited
  await js(`(() => { const a = ${AU}; a.currentTime = a.duration - 1; return true; })()`);
  const second = await seconds(async () => (await nowK()) === 16, 15000);
  t.ok('…so the second downloaded one plays directly after the first, with no wait', second !== null && (await untilSounds(8000)) && !(await js(WAITS)), `${second} s; ${await log()}`);
  t.equal('…and is on top', await left(), [16, 0, 1]);

  // It streams, and its download is done meanwhile: a lost signal is no reason to wait.
  back();
  streamed = true;
  await openShow(ALBUM_GUID);
  await playAt(17, 40);
  const ROW = `[...document.querySelectorAll('li')].find((li) => [...li.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Signal item 17') && li.querySelector('button[aria-label^="More actions for "]'))`;
  await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok('song 17 is downloaded while it streams', await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000), await js(`${ROW}?.textContent`));
  t.equal('…and still streams', await js(`${AU}.src.startsWith('blob:')`), false);
  const was = await at();
  lose();
  t.ok('with no signal it goes on from the file', await until(`${AU}.src.startsWith('blob:')`, 30000) && await untilSounds(8000), await log());
  t.ok('…at its place', (await at()) >= was - 2.5, `${was} ${await at()}`);
  streamed = false;
  back();
}

// ---------------------------------------------------------------------------
if (section(8, 'No sats for silence, and no second payment for the same song')) {
  const sats = () => js(`(() => { try { const l = ${STREAM_PENDING}; return l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0; } catch { return -1; } })()`);
  const paid = () => js('window.__paid.reduce((a, p) => a + p.amount, 0)');
  await openShow(SHOW_GUID, { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' });
  await playAt(0, 300);
  await wait(11000);                          // the ledger goes to disk every 10 s
  t.ok('streaming counts while the episode plays', (await sats()) > 0, `${await sats()} sats`);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await wait(11000);
  const s1 = await sats();
  await wait(11000);
  const s2 = await sats();
  t.equal('not one sat more in 11 s of silence', s2, s1);
  t.equal('…and no payment left the wallet', await paid(), 0);
  const heard = (await place()) - 300;
  back();
  t.ok('it goes on', await untilSounds(15000), await log());
  await press();
  await wait(2500);
  t.equal('the pause pays nothing', await paid(), 0);
  await press();
  await wait(4000);
  const total = (await paid()) + (await sats());
  const secondsHeard = (await place()) - 300;
  t.ok('the next press pays for the seconds heard, never for the wait', total > 0 && (await paid()) > 0 && total <= (secondsHeard + 8) * 10, `${total} sats for ${secondsHeard} s (${heard} s before the wait)`);
}

// ---------------------------------------------------------------------------
if (section(13, 'A fixed sum per song: silence is not its end, and two waits do not pay it twice')) {
  // A "song" here is a `valueTimeSplit` window of a show: 300 s to 890 s, all to the artist. No
  // feed says that it is music, so it must play for 30 s before its end earns the sum.
  songWindow = true;
  await openShow(SHOW_GUID, { 'bmb:stream_on': '1', 'bmb:stream_rate': '60', 'bmb:stream_mode': 'track', 'bmb:stream_amount': '100', 'bmb:rail_pref': 'webln' });
  const ledger = () => js(`(() => { const l = ${STREAM_PENDING}; return { owed: l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0, played: Math.round((l?.run?.playedMs ?? 0) / 1000) }; })()`);
  const paid = () => js('window.__paid.reduce((a, p) => a + p.amount, 0)');
  await playAt(0, 310);
  await wait(9000);
  lose();
  t.ok('the song waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await wait(17000);
  const place1 = await place();
  t.ok('more than 30 s went by, and less than 25 s of them were music', place1 - 310 < 25, `${place1 - 310} s of music`);
  const quiet = await ledger();
  t.ok('…and the ledger counted the music, not the silence', quiet.played > 0 && quiet.played <= place1 - 310 + 2, JSON.stringify(quiet));
  t.equal('…so nothing is earned and nothing is paid', [quiet.owed, await paid()], [0, 0]);
  back();
  t.ok('it goes on', await untilSounds(15000), await log());
  const t0 = Date.now();
  lose();
  t.ok('the same song waits a second time', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await wait(8000);
  back();
  t.ok('…and goes on again', await untilSounds(15000), await log());
  await wait(35000);
  // Past the 60 s in which the same song could not be paid again whatever the wait did.
  await wait(Math.max(0, 66000 - (Date.now() - t0)));
  await press();
  await wait(1500);
  await press();
  await wait(4000);
  t.equal('a pause and two waits are no end of the song: nothing is paid', [(await ledger()).owed, await paid()], [0, 0]);
  // Its last 12 seconds, heard to the end of its window.
  await js(`${AU}.currentTime = 878; true`);
  t.ok('the song ends', (await seconds(async () => (await place()) >= 891, 30000)) !== null, `${await place()}`);
  await wait(4000);
  t.equal('one song, two waits: 100 sats, once, when it ends', (await paid()) + (await ledger()).owed, 100);
  t.ok('…and they left the (stub) wallet', (await paid()) > 0, `${await paid()}`);
  t.ok('no second play is counted', (await js(`JSON.parse(localStorage.getItem('bmb:play_history') ?? '[]').length`)) <= 1);
  songWindow = false;
}

// ---------------------------------------------------------------------------
if (section(9, 'The browser\'s own offline mode, and the `online` event')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  await send('Network.enable');
  const net = (offline) => send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await net(true);
  up = false; for (const s of open) s.destroy();
  t.ok('it waits', (await seconds(() => js(WAITS), 25000)) !== null, await log());
  const held = await place();
  await wait(15000);
  up = true;
  await net(false);
  const s = await seconds(() => sounds(500), 15000);
  t.ok('back online: it goes on within 5 s, not at the next slow try', s !== null && s < 5, `${s} s; ${await log()}`);
  t.ok('…from its place', (await at()) >= held - 2.5, `held ${held}, now ${await at()}`);
}

// ---------------------------------------------------------------------------
if (section(10, 'The next song starts with no signal: it waits too, and is not called dead')) {
  await openShow(ALBUM_GUID);
  await playAt(13, 200);
  lose();
  await js(`${AU}.currentTime = ${SECONDS - 0.3}; true`);
  await js(`${AU}.dispatchEvent(new Event('ended')); true`);
  t.ok('the list moved to song 14', (await seconds(async () => (await nowK()) === 14, 5000)) !== null, await log());
  await tapRow(15);
  t.ok('a song tapped with no signal waits', (await seconds(() => js(WAITS), 12000)) !== null, await log());
  await quiet(6000);
  back();
  t.ok('it plays when the signal is back', await untilSounds(20000), await log());
  t.equal('…the same song', await nowK(), 15);
}

// ---------------------------------------------------------------------------
if (section(11, 'A hidden page that may not start audio tries again when it is back on screen')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  await js(`window.__hidden = true; document.dispatchEvent(new Event('visibilitychange')); true`);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const held = await place();
  // Down until the browser itself gives up on the request: before that it goes on
  // without a play() of ours, which nothing can refuse.
  const failed = await seconds(() => js(`!!${AU}.error || /m.error/.test(localStorage.getItem('bmb:plog:device') ?? '')`), 34000);
  t.ok('the browser gave up on the file', failed !== null, await log());
  console.log(`         (after ${failed} s of waiting)`);
  back();
  await quiet(9500);
  t.equal('refused while hidden: it still means to play, and still waits', [await wantsPlay(), await js(WAITS)], [true, true]);
  await js(`window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); true`);
  const s = await seconds(() => sounds(500), 10000);
  t.ok('on screen again: it goes on within 5 s', s !== null && s < 5, `${s} s; ${await log()}`);
  t.ok('…from its place', (await at()) >= held - 2.5 && (await at()) < held + 10, `held ${held}, now ${await at()}`);
}

// ---------------------------------------------------------------------------
if (section(12, 'A live show on a plain audio stream connects again')) {
  liveItem = true;
  await openShow(SHOW_GUID);
  await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Signal item 30/.test(x.closest('li, section, div.card, article')?.textContent ?? '')); b?.click(); return !!b; })()`);
  t.ok('the live show plays', await untilSounds(15000), await log());
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await quiet(3000);
  back();
  t.ok('it plays again by itself', await untilSounds(20000), await log());
  t.ok('…and the line is gone within a second', await until(`!${WAITS}`, 1000));
  liveItem = false;
}

// ---------------------------------------------------------------------------
if (section(14, 'A PAUSED player: a load that fails drops nothing and starts nothing, and a late one does not move the place')) {
  const QUEUE = JSON.stringify([{ episode: EPISODES[0], podcast: SHOW }, { episode: TRACKS[0], podcast: ALBUM }]);
  const queue = async () => JSON.parse(await js(`localStorage.getItem('bmb:listen_queue:guest') ?? '[]'`)).map((i) => i.episode.title);
  // The app opens with no signal: the head of Up Next is put in the bar, paused.
  await openShow(SHOW_GUID, { 'bmb:listen_queue:guest': QUEUE });
  lose();
  await send('Page.navigate', { url: `${APP}/listen` });
  t.ok('the head of Up Next is in the bar', (await seconds(async () => (await nowK()) === 0, 15000)) !== null, await js(BAR));
  t.ok('…and its load failed', await until(`!!${AU}?.error`, 40000), await log());
  await quiet(8000);
  t.equal('Up Next is whole, and nothing started', [await queue(), await nowK(), await wantsPlay()], [['Signal item 0', 'Signal item 10'], 0, false]);
  back();
  await press();
  t.ok('Play plays it when the signal is back', (await untilSounds(15000)) && (await nowK()) === 0, await log());

  // Pause while a load hangs, and the load fails after it.
  await openShow(ALBUM_GUID);
  hang = true;
  await tapRow(13);
  t.ok('a load that hangs waits for the signal', (await seconds(() => js(WAITS), 15000)) !== null, await log());
  await press();
  await wait(500);
  hang = false;
  lose();
  t.ok('the load fails after the pause', await until(`!!${AU}.error`, 40000), await log());
  await quiet(4000);
  t.equal('the same song, paused, with no error text', [await nowK(), await wantsPlay(), await js(`/⚠/.test(${BAR})`)], [13, false, false]);
  back();

  // An episode left at 10:00. RESUME, a pause while that place still loads, and a move to 1:40.
  // The old place then arrived, and its `timeupdate` put the bar back at 10:00.
  // Chrome says that place in a paused element only when the pause came with the jump to it: 0 to 1 ms
  // after, it says 600, and 20 ms after, it says 0 (measured 2026-12-27). So the page presses at the
  // jump, and a press that came too late is made again.
  const move = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  const late = `window.__said.slice(window.__said.findIndex((e) => e.type === 'moved') + 1)`;
  wide = WIDE;
  let asked = false; let moved = -1; let came = false;
  for (let n = 0; n < 5 && !came; n++) {
    await openShow(SHOW_GUID, { 'bmb:resume': JSON.stringify({ [`${SHOW_GUID}::${EPISODES[0].guid}`]: { t: 600, d: SECONDS, at: Date.now() } }) });
    // What the element says, as it says it.
    await js(`(() => { window.__said = []; for (const type of ['loadedmetadata', 'canplay', 'pause', 'timeupdate', 'seeked']) document.addEventListener(type, (e) => {
      if (e.target.tagName === 'AUDIO') window.__said.push({ type, at: Math.round(e.target.currentTime), paused: e.target.paused, rs: e.target.readyState }); }, true);
      document.addEventListener('seeking', () => ${TOGGLE}.click(), { capture: true, once: true }); return 1; })()`);
    slowPlace = [];
    await tapRow(0);
    asked = (await seconds(() => slowPlace.length > 0, 15000)) !== null && await until(`${AU}.paused`, 5000) && (await at()) === 600;
    await move(100);
    moved = await place();
    await js(`(window.__said.push({ type: 'moved' }), 1)`);
    letPlace();
    await until(`${late}.some((e) => e.type === 'canplay')`, 15000);
    came = await js(`${late}.some((e) => e.type === 'timeupdate' && e.at === 600 && e.paused)`);
  }
  t.ok('RESUME asks the host for 10:00, and the pause comes with the jump to it', asked, `at ${await at()} ${await log()}`);
  t.equal('the bar goes to 1:40', moved, 100);
  t.ok('10:00 arrives after the move, and the paused element says so', came, await js(`JSON.stringify(window.__said)`));
  await wait(1500);
  t.equal('the bar stays at 1:40', await place(), 100);
  // The phone locks, or the app closes: a paused element that reads ahead of the bar is no newer place.
  await js(`(window.dispatchEvent(new Event('pagehide')), 1)`);
  t.equal('…and 1:40 is the place that a closing page saves', await js(`JSON.parse(localStorage.getItem('bmb:resume') ?? '{}')['${SHOW_GUID}::${EPISODES[0].guid}']?.t`), 100);
  await press();
  t.ok('▶ plays from 1:40', (await untilSounds(15000)) && Math.abs((await at()) - 100) < 10, `at ${await at()} ${await log()}`);
  wide = 1;
}

// ---------------------------------------------------------------------------
if (section(15, 'The network works and the host does not: the text blames the episode, not the signal')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  hostDown = true;
  for (const s of open) s.destroy();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  const ended = await skipSeconds(GAVE_UP, 60000, EVEN);
  t.ok('the wait ends', ended !== null, await log());
  t.ok('…and names the episode', await js(`/Couldn.t load this episode\\. Press play to try again/.test(${BAR})`), await js(BAR));
  hostDown = false;
  await press();
  t.ok('one press goes on', await untilSounds(15000), await log());
}

// ---------------------------------------------------------------------------
if (section(16, 'A slow file that still downloads is not loaded again')) {
  await openShow(SHOW_GUID);
  const from = asked.length;
  await tapRow(3);
  t.ok('it plays when its head is in', await untilSounds(42000), await log());
  const heads = asked.slice(from).filter((a) => a.k === 3 && a.head).length;
  t.equal('…from ONE load', heads, 1);

  const from2 = asked.length;
  await tapRow(4);
  await wait(24000);
  t.ok('a link slower than the file still plays, with gaps', (await nowK()) === 4 && (await at()) > 4, `at ${await at()}`);
  t.equal('…and is never loaded again', asked.slice(from2).filter((a) => a.k === 4 && a.head).length, 1);
}

// ---------------------------------------------------------------------------
if (section(17, 'A signal that comes and goes: a second loss gets a wait of its own')) {
  await openShow(SHOW_GUID);
  await playAt(0, 300);
  lose();
  t.ok('it waits', (await seconds(() => js(WAITS), 20000)) !== null, await log());
  await quiet(28000);
  back();
  t.ok('the signal is back late, and it goes on', (await seconds(() => js(`!${WAITS}`), 15000)) !== null, await log());
  lose(); // with less than 5 s played since
  t.ok('it waits again', (await seconds(() => js(WAITS), 15000)) !== null, await log());
  await quiet(20000);
  t.equal('…and does not give up on the clock of the first loss', [await wantsPlay(), await js(WAITS)], [true, true], await log());
  back();
  t.ok('it goes on once more', await untilSounds(15000), await log());
}

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed (${DESKTOP ? 'desktop' : 'phone'})`);
host.close();
await exit(t.fails ? 1 : 0);
