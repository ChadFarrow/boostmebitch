// The app was closed by the phone and opens again: ▶ in the player bar brings the sound
// back with ONE press, at the place where the listener stopped, on a slow link too
// (docs/ui.md, "A cold start: the first press").
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:coldstart
//   ONLY=1,3 runs those sections; AUDIO_PORT=4013 moves the audio host
//
// Chad, 2026-12-22, on the installed app: "I can't easily pick items back up, the app just
// closes." He wants no new button: "Can't the user just hit play?"
//
// HOW. `Page.crash` ends the page with no `pagehide`, as iOS does. The next load is `/`
// on a slow link (`SLOW`), and the audio host answers late, as a chain of podcast
// redirects does on a weak signal. The press is a real tap, and the browser keeps its own
// autoplay rule and gets the iPhone's stricter one. Each section prints the seconds from the open and from the press, and the
// presses, so the same script measures an older build too.
//
// NOT HERE: what an iPhone does. WebKit's own discard, its audio session, what it loads
// before the press, and the lock screen need the phone.
import { createServer } from 'node:http';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const t = checker();
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};
const SLOW = { offline: false, latency: 400, downloadThroughput: 200_000, uploadThroughput: 60_000 };
const FAST = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const OFFLINE = { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 };

// --- the audio host: 8 kHz silence, with a late first byte ---------------------------------
const RATE = 8000;
/** 16-bit mono of zeros is silence, 8-bit of 128s is too. */
const wav = (seconds, rate = RATE, bits = 8) => {
  const n = (rate * seconds * bits) / 8;
  const b = Buffer.alloc(44 + n, bits === 8 ? 128 : 0);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE((rate * bits) / 8, 28); b.writeUInt16LE(bits / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
const LONG = wav(1800);
const SHORT = wav(6);
// 48 KB/s, because Chrome reads blocks of 32 KB and a paced 8 KB/s never starts.
const LIVE_BYTES = 48_000;
const LIVE = wav(600, LIVE_BYTES / 2, 16);
/** ms before the host answers. */
let late = 0;
let hostDown = false;
/** Every request: which item, from which byte, and when. */
let asked = [];
const host = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const live = u.pathname === '/live.wav';
  const whole = live ? LIVE : u.pathname === '/short.wav' ? SHORT : LONG;
  const m = live ? null : /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), whole.length - 1) : whole.length - 1;
  asked.push({ k: Number(u.searchParams.get('k')), from, at: Date.now() });
  if (hostDown) { req.socket.destroy(); return; }
  if (late) await wait(late);
  if (res.destroyed) return;
  res.writeHead(m ? 206 : 200, {
    ...cors, 'content-type': 'audio/wav',
    ...(live ? {} : { 'accept-ranges': 'bytes', 'content-length': to - from + 1 }),
    ...(m ? { 'content-range': `bytes ${from}-${to}/${whole.length}` } : {}),
  });
  if (!live) { res.end(whole.subarray(from, to + 1)); return; }
  // A live show: 5 s at once, as an Icecast server does, then as fast as it plays.
  let at = 0;
  const t0 = Date.now();
  const pump = () => {
    const next = Math.min(whole.length, Math.floor(((Date.now() - t0) / 1000 + 5) * LIVE_BYTES));
    if (next > at) { res.write(whole.subarray(at, next)); at = next; }
  };
  const timer = setInterval(pump, 200);
  pump();
  res.on('close', () => clearInterval(timer));
});
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 4011), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// --- the shows -----------------------------------------------------------------------------
const show = (n, medium, title) => ({ id: 900920 + n, podcastGuid: `bada5300-0000-4000-8000-00000000000${n}`, title, author: 'e2e', medium, url: `https://feeds.example.invalid/c${n}.xml` });
const SHOW = show(1, 'podcast', 'E2E Cold Show');
const ALBUM = show(2, 'music', 'E2E Cold Album');
const PLAYLIST = show(3, 'musicL', 'E2E Cold Playlist');
const item = (s, k, file, extra = {}) => ({
  id: 99400 + k, guid: `bada5300-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`, podcastGuid: s.podcastGuid, feedId: s.id,
  title: `Cold item ${k}`, episode: k + 1, duration: 1800, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: 'audio/wav', ...extra,
});
const EPISODES = [item(SHOW, 0, 'long.wav'), item(SHOW, 1, 'long.wav'), item(SHOW, 2, 'short.wav', { duration: 6 }), item(SHOW, 3, 'live.wav', { liveStatus: 'live', duration: 0 })];
const TRACKS = [10, 11, 12, 13].map((k) => item(ALBUM, k, 'long.wav'));
const LIST = [20, 21, 22, 23].map((k) => item(show(k - 16, 'music', `Album ${k}`), k, 'long.wav'));
/** What the feed says about the live show, and how late it says it. */
let liveNow = true;
let feedLate = 0;
let feedFails = false;
let feedAsked = 0;

const { page } = await launchChrome({ name: 'coldstart', args: ['--disable-gpu'] });
const { send, js, until, on } = page;
const pageErrors = [];
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const json = (o, code = 200) => send('Fetch.fulfillRequest', {
    requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64'),
  });
  try {
    const q = [...u.searchParams.values()];
    const of = [ALBUM, PLAYLIST].find((s) => q.includes(s.podcastGuid) || q.includes(String(s.id))) ?? SHOW;
    const rows = of === ALBUM ? TRACKS : of === PLAYLIST ? [] : EPISODES.filter((e) => e.liveStatus !== 'live' || liveNow);
    if (u.pathname === '/api/feed' && of === SHOW) {
      feedAsked++;
      if (feedLate) await wait(feedLate);
      if (feedFails) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
    }
    const answers = {
      '/api/by-guid': { podcast: of },
      '/api/feed': { podcast: of, episodes: rows },
      '/api/playlist': { podcast: PLAYLIST, episodes: LIST, total: LIST.length, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null },
      '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value: null },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
      '/api/live-status': { ok: true, items: [{ guid: EPISODES[3].guid, status: liveNow ? 'live' : 'ended' }] },
    };
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});

// What the page saw, by its own clock (ms since the load began): the bar, the source, each
// press on ▶, and the first sound (the element's clock moves while it is not paused).
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  const c = window.__cold = { bar: null, src: null, presses: [], sound: null, from: null, zero: false };
  document.addEventListener('click', (e) => { if (/^Play$/.test(e.target.closest?.('button')?.getAttribute('aria-label') ?? '')) c.presses.push(performance.now()); }, true);
  let last = null;
  setInterval(() => {
    const bar = document.querySelector('${MINI_BAR}');
    const a = bar?.querySelector('audio');
    if (bar && c.bar === null) c.bar = performance.now();
    if (a?.getAttribute('src') && c.src === null) c.src = performance.now();
    if (!a || a.paused) { last = null; return; }
    if (last !== null && a.currentTime > last && a.currentTime - last < 1 && c.sound === null) { c.sound = performance.now(); c.from = a.currentTime; }
    last = a.currentTime;
  }, 25);
  // AN IPHONE'S RULE ON SOUND (WebKit's source, \`playbackStateChangePermitted\`): the first
  // \`play()\` of an element must run inside the press. Not in a later task: this browser
  // would allow that, so the page gets the rule from here.
  let inPress = false;
  const later = new MessageChannel();
  later.port1.onmessage = () => { inPress = false; };
  document.addEventListener('click', () => { inPress = true; later.port2.postMessage(0); }, true);
  const allowed = new WeakSet();
  const { play } = HTMLMediaElement.prototype;
  HTMLMediaElement.prototype.play = function () {
    (window.__plays ??= []).push(inPress ? 'press' : 'later');
    if (inPress) allowed.add(this);
    return allowed.has(this) ? play.call(this) : Promise.reject(new DOMException('e2e: not inside a press', 'NotAllowedError'));
  };
  // The lock-screen buttons.
  window.__msh = {};
  const ms = navigator.mediaSession;
  if (ms) { const orig = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, h) => { window.__msh[a] = h; try { orig(a, h); } catch {} }; }
  // A page whose JavaScript sleeps while its audio plays on: it hears no \`timeupdate\`.
  window.__asleep = false;
  window.addEventListener('timeupdate', (e) => { if (window.__asleep) e.stopImmediatePropagation(); }, true);
})();` });
async function domains() {
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
}
await domains();
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// --- what the page says ----------------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;
const nowK = () => js(`Number((/Cold item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
const at = () => js(`${AU}?.currentTime ?? -1`);
/** The place that the bar SAYS, in seconds: the slider has no length before the file answers. */
const place = async () => ((await js(BAR)).match(/\b\d+(?::\d\d){1,2}\b/)?.[0] ?? '-1').split(':').reduce((a, n) => a * 60 + Number(n), 0);
const paused = () => js(`${AU}?.paused ?? null`);
const cold = () => js('window.__cold');
const log = () => js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-30).join('\\n         ')`);
const line = (code) => js(`(JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => l.split(' ')[1] === ${JSON.stringify(code)}).pop() ?? '').replace(/^\\S+ /, '')`);
const savedAt = (k) => js(`(Object.entries(JSON.parse(localStorage.getItem('bmb:resume') ?? '{}')).find(([n]) => n.endsWith(${JSON.stringify(item(SHOW, k, '').guid)})) ?? [])[1]?.t ?? null`);
/** A real tap on a button of the bar: the browser then allows the sound. */
async function tapBar(re) {
  const p = await js(`(() => { const r = ${button(re)}?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
  if (!p) return false;
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  return true;
}
const click = (expr) => page.tap(expr);
const net = (o) => send('Network.emulateNetworkConditions', o);

async function fresh(path) {
  late = 0; liveNow = true; feedLate = 0; feedFails = false;
  await net(FAST);
  // Emptied on a text file: on any page of the app the player puts the last item back, and
  // writes its place again as that page goes.
  await send('Page.navigate', { url: `${APP}/llms.txt` });
  await until('document.readyState === "complete"');
  await js(`(() => { const w = localStorage.getItem('bmb:whats_new'); localStorage.clear(); sessionStorage.clear(); if (w) localStorage.setItem('bmb:whats_new', w); return 1; })()`);
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.body.textContent.includes('Cold item')`, 20000);
  await wait(800);
}
const tapLive = () => click(`[...document.querySelectorAll('button')].find((x) => /play/i.test(x.getAttribute('aria-label') ?? x.textContent) && /Cold item 3/.test(x.closest('li, section, div.card, article')?.textContent ?? ''))`);
const tapRow = (k) => click(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => new RegExp('Cold item ${k}(\\\\D|$)').test(x.textContent));
  return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
const plays = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.3; })()`, 15000, 100);
async function playAt(k, sec) {
  await tapRow(k);
  t.ok(`item ${k} plays`, await plays(), await log());
  if (sec) {
    await js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec});
      i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await until(`${AU}.currentTime > ${sec} + 0.5`, 8000, 100);
  }
}
/** The phone ends the page (no event reaches it), and the listener opens the app again. */
async function reopen({ link = SLOW, hostLate = 900, hidden = true } = {}) {
  if (hidden) {
    await js(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange')); return 1; })()`);
    await wait(300);
  }
  await Promise.race([send('Page.crash').catch(() => {}), wait(1000)]);
  // sessionStorage goes with a home-screen app that was ended; a crashed tab keeps it. The
  // page that empties it is a text file: any page of the app runs the player, which would
  // put the item back and write its records again.
  await send('Page.navigate', { url: `${APP}/llms.txt` });
  await domains();
  await until('document.readyState === "complete"');
  await js('sessionStorage.clear()');
  await wait(300);
  late = hostLate;
  asked = [];
  feedAsked = 0;
  await net(link);
  void send('Page.navigate', { url: `${APP}/` });
  await until(`location.pathname === '/' && !!document.querySelector('${MINI_BAR}')`, 30000, 50);
}
const secs = (ms) => (ms === null || ms === undefined ? '—' : (ms / 1000).toFixed(1));
const table = [];
/** Press ▶ `after` ms after the bar shows, up to three times, and report. */
async function pressAndMeasure(name, { after = 0, giveUp = 12000 } = {}) {
  if (after) await wait(after);
  let c = null;
  for (let n = 0; n < 3; n++) {
    await tapBar('/^Play$/');
    await until('window.__cold.sound !== null', giveUp, 50);
    c = await cold();
    if (c.sound !== null) break;
  }
  const row = { name, bar: c.bar, src: c.src, presses: c.presses.length, press: c.presses[0], sound: c.sound, from: c.from, requests: asked.length };
  table.push(row);
  console.log(`   open → bar ${secs(row.bar)} s, → source ${secs(row.src)} s · presses ${row.presses} · press → sound ${secs(row.sound === null ? null : row.sound - row.press)} s · from ${row.from?.toFixed(1)} s · host asked ${row.requests}×`);
  if (process.env.PROBE) console.log(`   play() calls: ${await js(`(window.__plays ?? []).join(' ')`)}`);
  t.ok(`${name}: ONE press brings the sound`, row.presses === 1 && row.sound !== null, `${row.presses} presses\n         ${await log()}`);
  return row;
}

// ---------------------------------------------------------------------------------------------
if (section(1, 'An episode: pressed as soon as the bar shows, and a few seconds later')) {
  for (const [name, after, hostLate] of [['at once', 0, 900], ['after 6 s', 6000, 900], ['after 4 s, a very slow host', 4000, 6000]]) {
    await fresh(`/?podcast=${SHOW.podcastGuid}`);
    await playAt(0, 700);
    await tapBar('/^Pause$/');
    await wait(400);
    const held = await at();
    await reopen({ hostLate });
    const early = await place();
    t.ok(`${name}: the bar shows the place before the press`, Math.abs(early - held) <= 2, `${held} -> ${early}`);
    t.ok(`${name}: it waits for ▶`, (await paused()) !== false);
    const r = await pressAndMeasure(`episode, ${name}`, { after, giveUp: 25000 });
    // The symptom of #1022: the press threw the running request away and began again.
    if (hostLate > after) t.equal(`${name}: the file is asked for from its start only once`, asked.filter((q) => q.from === 0).length, 1);
    t.ok(`${name}: from the place`, r.from !== null && Math.abs(r.from - held) <= 2.5, `held ${held}, sound at ${r.from}\n         ${await log()}`);
  }
}

if (section(9, 'The signal was away when the app opened, and is back at the press')) {
  await fresh(`/?podcast=${SHOW.podcastGuid}`);
  await playAt(0, 400);
  await tapBar('/^Pause$/');
  await wait(400);
  const held = await at();
  hostDown = true;
  await reopen();
  t.ok('the file could not be read', await until(`!!${AU}.error`, 8000), await log());
  hostDown = false;
  const r = await pressAndMeasure('episode, first load failed');
  t.ok('from the place', r.from !== null && Math.abs(r.from - held) <= 2.5, `held ${held}, sound at ${r.from}`);
}

if (section(2, 'A downloaded episode, with no network')) {
  await fresh(`/?podcast=${SHOW.podcastGuid}`);
  const ROW = `[...document.querySelectorAll('li')].find((li) => /Cold item 1(\\D|$)/.test(li.textContent) && li.querySelector('button[aria-label^="More actions for "]'))`;
  await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok('it is downloaded', await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 40000), await js(`${ROW}?.textContent`));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await playAt(1, 500);
  await tapBar('/^Pause$/');
  await wait(400);
  const held = await at();
  // The shell of `/` is on the device because the app was opened there before.
  await send('Page.navigate', { url: `${APP}/` });
  await until('document.readyState === "complete"'); await wait(2500);
  await reopen({ link: OFFLINE, hostLate: 0 });
  const r = await pressAndMeasure('downloaded, no network');
  t.ok('from the place', r.from !== null && Math.abs(r.from - held) <= 2.5, `held ${held}, sound at ${r.from}`);
  t.ok('…from the file on the device', await js(`${AU}.src.startsWith('blob:')`) && r.requests === 0, `${r.requests} requests`);
}

if (section(3, 'A playlist, and an album shuffle: the song and its list')) {
  await fresh(`/?podcast=${PLAYLIST.podcastGuid}`);
  await playAt(21);
  await reopen();
  t.equal('playlist: the same song', await nowK(), 21);
  const r = await pressAndMeasure('playlist song');
  t.ok('a song starts at 0:00, as today', r.from !== null && r.from < 2, `at ${r.from}`);
  await click(button('/^Next/')); // a phone's bar hides it; the lock screen presses the same
  t.ok('playlist: ⏭ goes on in the list', await until(`/Cold item 22/.test(${BAR})`, 8000), await js(BAR));

  await fresh(`/?podcast=${ALBUM.podcastGuid}`);
  await click(`document.querySelector('button[data-album-shuffle]')`);
  t.ok('the shuffle plays', await plays(), await log());
  const k = await nowK();
  await reopen();
  t.equal('shuffle: the same song', await nowK(), k);
  await pressAndMeasure('shuffled song');
  t.equal('shuffle: ⏭ is the shuffle\'s', await js(`${button('/^Next/')}?.getAttribute('aria-label')`), 'Next in shuffle');
}

if (section(4, 'A live show stays in the player')) {
  const liveBack = async () => (await js(`!!document.querySelector('${MINI_BAR} [data-live-edge]')`)) && (await nowK()) === 3;
  const playLive = async () => {
    await fresh(`/?podcast=${SHOW.podcastGuid}`);
    await playAt(0, 300);
    await tapLive();
    t.ok('the live show plays', await until(`!!document.querySelector('${MINI_BAR} [data-live-edge]') && !${AU}.paused && ${AU}.currentTime > 0.3`, 15000, 100), await log());
  };
  await playLive();
  await reopen();
  await until(`!!document.querySelector('${MINI_BAR}')`);
  t.ok('the show is back in the bar', await liveBack(), await js(BAR));
  t.ok('…read from its feed', feedAsked > 0, `${feedAsked}`);
  t.equal('…paused: only the listener starts it', await paused(), true);
  await wait(5000);
  const before = asked.length;
  const r = await pressAndMeasure('live show, 5 s later');
  t.ok('…at the live edge: a new connection at the press, not the one of 5 s ago', asked.length > before && (await js(`!/behind/.test(${BAR})`)), `${before} -> ${r.requests}`);

  await playLive();
  liveNow = false;
  await reopen();
  t.equal('it ended meanwhile: the episode before it, as today', [await nowK(), await paused()], [0, true]);
  t.ok('…at its place', Math.abs((await place()) - 300) < 4, `${await place()}`);

  await playLive();
  feedFails = true;
  await reopen();
  t.equal('the feed cannot be read: the episode before it', await nowK(), 0);
  feedFails = false;
  await reopen();
  t.ok('…and the next open brings the show back', await liveBack(), await js(BAR));

  // Streamed sats that were not sent: a paused show in the player would send them at the
  // next song, with no press. Only a balance that the engine can send holds the show back
  // (`streamedSatsWait`): this item's, under a day old, 10 sats or more in one bucket.
  const HOUR = 3_600_000;
  for (const [name, msat, k, age, back] of [
    ['25 streamed sats wait for the show', 25_000, 3, 0, false],
    ['9 sats, which are never sent', 9_900, 3, 0, true],
    ['25 sats of another item', 25_000, 1, 0, true],
    ['25 sats of yesterday', 25_000, 3, 25 * HOUR, true],
  ]) {
    await playLive();
    await js(`localStorage.setItem('bmb:stream_pending', JSON.stringify({ key: '${SHOW.podcastGuid}::${EPISODES[k].guid}', buckets: { '': 200, 'song-a': ${msat} },
      lastTickMs: Date.now() - ${age}, lastPositionSec: 0, lastSettleMs: Date.now() - ${age}, posCarryMs: 0, billedMs: 0 }))`);
    await reopen();
    if (back) t.ok(`${name}: the show comes back`, await liveBack(), await js(BAR));
    else t.equal(`${name}: it stays out of the player, and the log says so`, [await nowK(), await paused(), / held=1/.test(await line('cold'))], [0, true, true]);
  }

  await playLive();
  await tapRow(1);
  await plays();
  await reopen();
  t.equal('another item was played after the show: that one', await nowK(), 1);
}

if (section(5, 'An item that ended')) {
  await fresh(`/?podcast=${SHOW.podcastGuid}`);
  await playAt(2);
  t.ok('it ends', await until(`${AU}.ended`, 12000), await log());
  await wait(500);
  await reopen();
  t.equal('it is still in the bar', await nowK(), 2);
  const r = await pressAndMeasure('ended episode');
  t.ok('from its start', r.from !== null && r.from < 2, `at ${r.from}`);
}

if (section(6, 'Another app took the sound, then the app was closed')) {
  await fresh(`/?podcast=${SHOW.podcastGuid}`);
  await playAt(0, 900);
  await wait(4500);
  await js(`HTMLMediaElement.prototype.pause.call(${AU})`); // from outside: no control of the app
  await wait(400);
  const held = await at();
  t.ok('the store says paused', await js(`!!${button('/^Play$/')}`), await log());
  await reopen({ hidden: false });
  t.ok('the newest place is kept', Math.abs((await place()) - held) <= 1.5, `${held} -> ${await place()}`);
  const r = await pressAndMeasure('after another app');
  t.ok('from the place', r.from !== null && Math.abs(r.from - held) <= 2.5, `held ${held}, sound at ${r.from}`);
}

if (section(7, 'The page slept while the sound went on: the pause saves the element\'s own clock')) {
  for (const [name, stop, unclear] of [
    ['❚❚ on the lock screen', 'window.__msh.pause()'],
    ['another app', `HTMLMediaElement.prototype.pause.call(${AU})`],
    // The store hears of this one 1.5 s later (`PAUSE_SETTLE_MS`), and the phone may put
    // the page to sleep before that: only the element's own `pause` can save the place.
    ['another app, with no data left', `HTMLMediaElement.prototype.pause.call(${AU})`, true],
  ]) {
    await fresh(`/?podcast=${SHOW.podcastGuid}`);
    await playAt(0, 200);
    await wait(1500);
    await js('window.__asleep = true');
    await wait(7000);
    // In one step: between two, the wait for the signal can see the empty element and save.
    await js(`(${unclear ? `Object.defineProperty(${AU}, 'readyState', { configurable: true, get: () => 1 }), ` : ''}${stop}, 1)`);
    await wait(100);
    if (unclear) t.ok(`${name}: the store does not know yet`, await js(`!!${button('/^Pause$/')}`));
    const held = await at();
    const kept = await savedAt(0);
    t.ok(`${name}: the saved place is the newest one`, kept !== null && Math.abs(kept - held) <= 1.5, `heard to ${held}, saved ${kept}`);
  }
}

if (section(8, 'The playback log')) {
  await fresh(`/?podcast=${SHOW.podcastGuid}`);
  await playAt(0, 600);
  await tapBar('/^Pause$/');
  await wait(400);
  await reopen();
  const cl = await line('cold');
  t.ok('one line at the cold start: kind, place, list', /^cold kind=episode at=60\d age=\d+ list=none/.test(cl), cl);
  await pressAndMeasure('episode, for the log');
  await wait(300);
  const s = await line('cold.sound');
  t.ok('one at the first sound: seconds from the load and from the press', /^cold\.sound load=\d+(\.\d)? press=\d+(\.\d)? /.test(s), s);
  const all = await js(`JSON.parse(localStorage.getItem('bmb:plog:device')).filter((l) => /^\\S+ cold/.test(l)).join(' ')`);
  t.ok('no title, address or account in them', !/http|Cold item|npub|E2E/i.test(all), all);
}

console.log('\n   open→bar  press→sound  open→sound  presses');
for (const r of table) console.log(`   ${secs(r.bar).padStart(8)}  ${secs(r.sound === null ? null : r.sound - r.press).padStart(11)}  ${secs(r.sound).padStart(10)}  ${String(r.presses).padStart(7)}  ${r.name}`);
t.equal('no exception in the page', pageErrors, []);
console.log(t.fails ? `\n${t.fails} cold-start check(s) FAILED.` : '\nAll cold-start checks passed.');
host.closeAllConnections();
host.close();
await exit(t.fails ? 1 : 0);
