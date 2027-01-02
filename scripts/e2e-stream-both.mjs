// Streaming sats with its two amounts, per minute OR per track: who gets how many sats, in the
// real build (docs/streaming.md, "Two amounts, one at a time").
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:streamboth
//   ONLY=show,reload runs those sections; AUDIO_PORT=4015 moves the audio host;
//   ONLY=maker needs a build with the clips on (NEXT_PUBLIC_CLIPS=on), so it runs only when asked
//   SHOTS=<folder> also writes pictures of the two rows
//
// Chad, 2026-12-30: "Shouldn't it be either per track or per minute?", "You shouldn't have both one at
// once", "Per track should do per valueblock change", and of the talk between the songs: "Talking
// too". "If I set per track to 100 every track and talking part get 100 sats when it's over." His
// rule of 2026-12-29 stays: a track that is skipped pays nothing. And in the evening: "This per track
// setting should only apply to Podcast that play music. And then anything that doesn't... play music
// should just be a per minute if the user wants."
// `check:stream` plays shows against the pure rule. This has the wiring: the song windows that
// load late, a reload, the player's own end of an item, the disk, and the switches on the screen.
//
// NO MONEY: the wallet is a WebLN stand-in that writes each keysend down and pays nothing. Every
// `/api/*` is answered here and the audio is silence from this machine.
//
// NO WAIT: the page has a clock that a skip moves, and the sound follows that clock (`SOUND`),
// so eight minutes of a show take some seconds. At the end of a file the real element goes to its
// real end, so the browser fires its own `ended` and the player moves on as it does for a person.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { goSettings } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SHOTS = process.env.SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// 1 sat a second and 300 a song. A song of 180 seconds costs 180 by the minute, so no wrong way
// to count comes out at the right number.
const RATE = 60;
const TRACK = 300;

// --- the audio host: 8 kHz silence ----------------------------------------------------------
const SECONDS = 700;
const SONG_SECONDS = 200;
const silence = (seconds) => {
  const b = Buffer.alloc(44 + 8000 * seconds, 128);
  b.write('RIFF', 0); b.writeUInt32LE(b.length - 8, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(8000 * seconds, 40);
  return b;
};
const LONG = silence(SECONDS);
const SHORT = silence(SONG_SECONDS);
const BIT = silence(3);
const host = createServer((req, res) => {
  const WAV = req.url.startsWith('/song.wav') ? SHORT : req.url.startsWith('/bit.wav') ? BIT : LONG;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), WAV.length - 1) : WAV.length - 1;
  res.writeHead(m ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${WAV.length}` } : {}) });
  res.end(WAV.subarray(from, to + 1));
});
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 4015), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

/** Runs in the page: a sound that plays goes on with the page's clock, also in a skip. */
const SOUND = `(() => {
  const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  const at = new Map(); // element -> { base, since }: since null = it stands still
  const end = (el) => (Number.isFinite(el.duration) ? el.duration : Infinity);
  const place = (el) => { const s = at.get(el); return !s ? real.get.call(el) : s.since === null ? s.base : Math.min(end(el), s.base + (performance.now() - s.since) / 1000); };
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
    configurable: true, get() { return place(this); },
    set(v) { const goes = at.get(this)?.since != null; real.set.call(this, v); at.set(this, { base: Number(v), since: goes ? performance.now() : null }); },
  });
  document.addEventListener('playing', (e) => { if (at.get(e.target)?.since == null) at.set(e.target, { base: place(e.target) < end(e.target) ? place(e.target) : real.get.call(e.target), since: performance.now() }); }, true);
  document.addEventListener('pause', (e) => { at.set(e.target, { base: place(e.target), since: null }); }, true);
  document.addEventListener('emptied', (e) => { at.delete(e.target); }, true);
  // Play after the end: the browser goes back to the start by itself.
  document.addEventListener('seeking', (e) => { if (at.get(e.target)?.base >= end(e.target) && real.get.call(e.target) < 1) at.delete(e.target); }, true);
  setInterval(() => { for (const [el, s] of at) if (s.since !== null) {
    if (place(el) < end(el)) { el.dispatchEvent(new Event('timeupdate')); continue; }
    at.set(el, { base: end(el), since: null });
    real.set.call(el, el.duration); // the browser ends it, with its own events
  } }, 500);
})();`;

// --- the show, the album, and who each of them pays --------------------------------------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
const names = new Map();
const pays = (who, n) => { names.set(node(n), who); return { type: 'lightning', method: 'keysend', recipients: [{ name: who, type: 'node', address: node(n), split: 100 }] }; };
const guid = (k) => `bada5500-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`;
const SHOW = { id: 900960, podcastGuid: 'bada5500-0000-4000-8000-000000000001', title: 'E2E Song Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/b1.xml', value: pays('Show', 90) };
const ALBUM = { id: 900961, podcastGuid: 'bada5500-0000-4000-8000-000000000002', title: 'E2E Song Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/b2.xml', value: pays('Album', 80) };
const window_ = (n, who, startTime, duration, remotePercentage, feedMedium) => ({
  startTime, duration, remotePercentage, title: `${who} title`, feedTitle: `${who} feed`, feedMedium,
  remoteItem: { feedGuid: `bada5500-0000-4000-8000-00000000020${n}`, itemGuid: guid(70 + n) }, value: pays(who, 30 + n),
});
/** One minute of talk, song A, 40 seconds of another podcast, song B, and four minutes of talk to the end. */
const WINDOWS = [
  window_(1, 'Artist A', 60, 180, 90, 'music'),
  window_(2, 'Promo', 240, 40, 100, 'podcast'),
  window_(3, 'Artist B', 280, 180, 90, 'music'),
];
/** Its last song goes on to the end of the file. */
const LAST = [window_(4, 'Artist C', 500, SECONDS - 500, 90, 'music')];
/** Song A, then a minute of a song that names nobody to pay, then talk. */
const GAP = [window_(1, 'Artist A', 60, 180, 90, 'music'), { ...window_(5, 'Nobody', 240, 60, 90, 'music'), value: undefined }];
const listed = (windows) => windows.map(({ value: _, feedMedium: __, ...w }) => w);
const item = (feed, k, title, extra = {}) => ({
  id: 99600 + k, guid: guid(k), podcastGuid: feed.podcastGuid, feedId: feed.id, title, episode: k + 1, duration: SECONDS,
  enclosureUrl: `${HOST}/long.wav?k=${k}`, enclosureType: 'audio/wav', value: feed.value, ...extra,
});
/** A track of a playlist is in a feed of its own, and that feed is paid. */
const LIST = { id: 900962, podcastGuid: 'bada5500-0000-4000-8000-000000000003', title: 'E2E Song List', author: 'e2e', medium: 'musicL', url: 'https://feeds.example.invalid/b3.xml' };
const TRACKS = [7, 8, 9].map((k) => ({
  ...item({ id: 900970 + k, podcastGuid: `bada5500-0000-4000-8000-00000000030${k}`, value: pays(`Artist ${k}`, 40 + k) }, k, `Both track ${k}`),
  duration: SONG_SECONDS, enclosureUrl: `${HOST}/song.wav?k=${k}`,
}));
const EPISODES = [item(SHOW, 0, 'Both item 0', { valueTimeSplits: listed(WINDOWS) }), item(SHOW, 1, 'Both item 1'), item(SHOW, 2, 'Both item 2', { valueTimeSplits: listed(LAST) }), item(SHOW, 3, 'Both item 3', { valueTimeSplits: listed(GAP) }),
  // A broadcast whose push channel cannot connect: the test browser refuses each outside socket.
  item(SHOW, 4, 'Both item 4', { liveStatus: 'live', liveStartTime: Math.floor(Date.now() / 1000) - 600, liveValue: { uri: 'https://channel.example.invalid/event?event_id=e2e', protocol: 'socket.io' } }),
  // …and one with no such channel: its feed is all it says.
  item(SHOW, 16, 'Both item 16', { liveStatus: 'live', liveStartTime: Math.floor(Date.now() / 1000) - 600 })];
/** A podcast with no songs in it. */
const TALKS = { id: 900965, podcastGuid: 'bada5500-0000-4000-8000-000000000005', title: 'E2E Talk Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/b5.xml', value: pays('Host', 91) };
const TALK_ITEMS = [item(TALKS, 17, 'Both talk 17'), item(TALKS, 18, 'Both talk 18')];
/** One that sends two shares to other podcasts, and the second takes no payments. A window says no medium: only the answer about it does. */
const SHARER = { id: 900966, podcastGuid: 'bada5500-0000-4000-8000-000000000006', title: 'E2E Share Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/b6.xml', value: pays('Sharer', 92) };
const SHARES = [window_(6, 'Guest', 60, 40, 50, 'podcast'), { ...window_(7, 'Quiet', 200, 40, 50, 'podcast'), value: undefined }];
const SHARE_ITEMS = [item(SHARER, 19, 'Both share 19', { valueTimeSplits: listed(SHARES) })];
/** An album of six files of three seconds. */
const BITS = { id: 900964, podcastGuid: 'bada5500-0000-4000-8000-000000000004', title: 'E2E Bit Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/b4.xml', value: pays('Bits', 60) };
const BIT_SONGS = [10, 11, 12, 13, 14, 15].map((k) => ({ ...item(BITS, k, `Both bit ${k}`), duration: 3, enclosureUrl: `${HOST}/bit.wav?k=${k}` }));
const SONGS = [5, 6].map((k) => ({ ...item(ALBUM, k, `Both song ${k}`), duration: SONG_SECONDS, enclosureUrl: `${HOST}/song.wav?k=${k}` }));

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';

const chrome = await launchChrome({
  name: 'streamboth', autoplay: true, clock: true,
  args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const pageErrors = [];
const { page } = chrome;
const { send, js, until, tap } = page;
/** A second of the show at a time: the engine counts once a second, and the sound goes on with it. */
const skip = (ms) => page.skip(ms, { slice: 1000, settle: 5 });
const legs = [];
let splitsLate = 0;
/** The feed says that the live show is over. */
let liveOver = false;
/** The song that the feed of the live show names now, if any. */
let liveSong = null;
page.on(async (m) => {
  if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { legs.push(JSON.parse(m.params.payload)); return; }
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const json = (o, code = 200) => send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64') });
  try {
    const asked = [...u.searchParams.values()];
    const ep = [...EPISODES, ...SONGS, ...BIT_SONGS, ...TRACKS, ...TALK_ITEMS, ...SHARE_ITEMS].find((e) => asked.includes(e.guid) || asked.includes(String(e.id)));
    const album = SONGS.includes(ep) || [ALBUM.podcastGuid, String(ALBUM.id)].some((id) => asked.includes(id));
    const bits = BIT_SONGS.includes(ep) || [BITS.podcastGuid, String(BITS.id)].some((id) => asked.includes(id));
    const talks = TALK_ITEMS.includes(ep) || [TALKS.podcastGuid, String(TALKS.id)].some((id) => asked.includes(id));
    const shares = SHARE_ITEMS.includes(ep) || [SHARER.podcastGuid, String(SHARER.id)].some((id) => asked.includes(id));
    const list = asked.some((a) => [LIST.podcastGuid, String(LIST.id), LIST.url].includes(a));
    const feed = album ? { podcast: ALBUM, episodes: SONGS } : bits ? { podcast: BITS, episodes: BIT_SONGS } : talks ? { podcast: TALKS, episodes: TALK_ITEMS } : shares ? { podcast: SHARER, episodes: SHARE_ITEMS } : list ? { podcast: LIST, episodes: [] } : { podcast: SHOW, episodes: EPISODES };
    if (u.pathname === '/api/value-splits' && splitsLate) await page.hold(splitsLate);
    const answers = {
      '/api/by-guid': { podcast: feed.podcast }, '/api/episode-by-guid': { episode: ep ?? null }, '/api/feed': feed, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: ep === EPISODES[0] ? WINDOWS : ep === EPISODES[2] ? LAST : ep === EPISODES[3] ? GAP : ep === SHARE_ITEMS[0] ? SHARES : [] },
      '/api/item-value': { read: true, value: ep?.value ?? null, valueTimeSplits: ep?.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, '/api/live-status': { ok: true, items: EPISODES.slice(4).map((e) => ({ guid: e.guid, status: 'live' })) },
      '/api/live-value': { split: liveSong, signal: liveSong ? 'remote-item' : 'none', value: SHOW.value, liveStatus: liveOver ? 'ended' : 'live' },
      '/api/btc-usd': { usd: 90_000 },
      '/api/playlist': { podcast: LIST, episodes: TRACKS, total: TRACKS.length, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null },
    };
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  ${PICK_WEBLN}
  ${SOUND}
  // An iPhone with the page in the background, as far as the page can see it.
  const ua = navigator.userAgent;
  Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, get() { return window.__iphone ? ${JSON.stringify(IPHONE_UA)} : ua; } });
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return window.__iphone ? 'hidden' : 'visible'; } });
  window.webln = {
    enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance'] }),
    getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
    sendPayment: async () => { throw new Error('e2e: no invoice is paid here'); },
    keysend: async (a) => { window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount), b: JSON.parse(a.customRecords?.['7629169'] ?? 'null') }));
      if (window.__hold) await new Promise((r) => { (window.__held ??= []).push(r); });
      return { preimage: '00'.repeat(32) }; },
  };
})();` });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
await send('Page.enable'); await send('Runtime.enable'); await send('Runtime.addBinding', { name: '__leg' });
const phone = (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 667, deviceScaleFactor: 3, mobile: true });
await phone(375);

// --- what the page says and does --------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;
const at = () => js(`${AU}?.currentTime ?? -1`);
const plays = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000, 50);
const press = async () => { await tap(button('/^Play$/')); return plays(); };
const pause = async () => { await tap(button('/^Pause$/')); await until(`${AU}?.paused === true`, 5000, 50); await skip(1500); await wait(200); };
const tapRow = (title) => tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === '${title}'));
  return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
/**
 * Listen on until the sound is at `sec`. A long skip ends late, because real time passes between its
 * steps too: 0.3 to 0.7 s over 5 minutes of an empty page, and more than 4 s beside other tests, past
 * the end of the show. So the last 10 s are measured again.
 */
async function hearTo(sec) {
  for (const stop of [sec - 10, sec]) {
    const left = stop - await at();
    if (left > 0) await skip(left * 1000);
  }
  await wait(300); // a payment that this second started
}
/**
 * Another item plays: what was owed for the one before goes out on the engine's next tick, so up
 * to a second after the press (0.7 s on the laptop, which a wait of 0.5 s called "not paid").
 * Wait for it, up to 5 s, then hear three more ticks: a second payment would come in those.
 */
async function leaveFor(title) {
  const from = legs.length;
  const pressed = Date.now();
  await tapRow(title);
  await plays();
  while (legs.length === from && Date.now() - pressed < 5000) await wait(20);
  const ms = legs.length > from ? Date.now() - pressed : null;
  console.log(`         ${ms === null ? 'no payment in 5 s' : `paid ${ms} ms after the press`}`);
  await skip(3000);
  await wait(300);
}
/** Which item the element has: the number in its address. */
const playingK = (k) => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2 && a.currentSrc.endsWith('?k=${k}'); })()`, 15000, 50);
/** Until the wallet was asked, with a limit; then three more ticks, in which a second payment would come. */
async function settled(from) {
  for (const end = Date.now() + 5000; legs.length === from && Date.now() < end;) await wait(20);
  await skip(3000);
  await wait(300);
}
/** The listener's own drag. A jump back that no control asked for is put back by the player (`lastGoodPos`). */
const goTo = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const stored = () => js(`Object.fromEntries(Object.keys(localStorage).filter((k) => /^bmb:stream_(on|mode|rate|amount)/.test(k)).sort().map((k) => [k.slice(4), localStorage.getItem(k)]))`);
/** Unsent sats, by who gets them. */
const waiting = () => js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).map((k) => JSON.parse(localStorage.getItem(k)).buckets)`)
  .then((all) => all.reduce((n, b) => n + Object.values(b).reduce((x, y) => x + y, 0), 0) / 1000);
/** The wallet keeps each payment on its way, until it answers them all. */
const walletWaits = () => js('(window.__hold = true, 1)');
const walletAnswers = () => js('(window.__hold = false, (window.__held ?? []).splice(0).forEach((r) => r()), 1)');
/** The line in the fullscreen player: what streams, and when it goes out. */
async function meter(picture) {
  const LINE = `[...document.querySelectorAll('[data-fullscreen-player] span')].find((e) => /^≋ (not )?streaming/.test(e.textContent))?.parentElement`;
  await tap(button('/^Open fullscreen player/'));
  await until(`!!${LINE}`, 8000, 50);
  const text = await js(`${LINE}?.textContent ?? ''`);
  if (SHOTS && picture) {
    for (const [name, view] of [['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
      await send('Emulation.setDeviceMetricsOverride', view);
      await wait(500);
      await js(`${LINE}?.scrollIntoView({ block: 'center' })`);
      await wait(200);
      await shot(`${picture}-${name}`);
    }
    await phone(375);
    await wait(300);
  }
  await tap(`document.querySelector('button[aria-label="Close fullscreen player"]')`);
  await wait(400);
  return text;
}
/** The mini bar's line: what streams now. */
const says = () => js(`[...document.querySelectorAll('${MINI_BAR} [title^="Streaming "]')].map((e) => e.title)[0] ?? null`);
const paid = (from = 0) => {
  const by = {};
  for (const l of legs.slice(from)) { const who = names.get(l.to) ?? l.to; by[who] = (by[who] ?? 0) + l.sats; }
  return Object.fromEntries(Object.entries(by).sort());
};
async function fresh(seed, feed = SHOW) {
  splitsLate = 0; legs.length = 0;
  await send('Page.navigate', { url: `${APP}/llms.txt` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({ 'bmb:rail_pref': 'webln', ...seed })})) localStorage.setItem(k, v); return 1; })()`);
  await openFeed(feed);
}
async function openFeed(feed) {
  await send('Page.navigate', { url: `${APP}/?podcast=${feed.podcastGuid}` });
  await until(`location.pathname === '/' && document.body.textContent.includes('${feed === ALBUM ? 'Both song 5' : feed === BITS ? 'Both bit 10' : feed === LIST ? 'Both track 7' : feed === TALKS ? 'Both talk 17' : feed === SHARER ? 'Both share 19' : 'Both item 0'}')`, 20000);
  await wait(600);
}
/** The app opens again where the item stood, and the listener presses play. */
async function reopen(late) {
  splitsLate = late;
  await send('Page.navigate', { url: `${APP}/` });
  await until(`location.pathname === '/' && !!document.querySelector('${MINI_BAR}')`, 30000, 50);
  await wait(800);
}
const PER_TRACK = (o = {}) => ({ 'bmb:stream_on': '1', 'bmb:stream_mode': 'track', 'bmb:stream_rate': String(RATE), 'bmb:stream_amount': String(TRACK), ...o });
/** Minutes: a whole second at each end of a part can land on either side. */
const about = (n, want, slack = 2) => Math.abs((n ?? 0) - want) <= slack;
const shot = async (name) => {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((r.result ?? r).data, 'base64'));
};

/** The two rows, in Settings or in the window of one show. */
const TOP = `([...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1) ?? document.querySelector('[data-settings-group="wallet"]'))`;
const ROW = (unit) => `${TOP}?.querySelector('[data-stream-amount="${unit}"]')`;
const SWITCH = (unit) => `${ROW(unit)}?.querySelector('[role="switch"]')`;
const rows = (look = false) => js(`(() => { const one = (r) => r && { on: r.querySelector('[role="switch"]').getAttribute('aria-checked') === 'true', sats: r.querySelector('input').value, usd: r.querySelector('[data-stream-usd]')?.textContent ?? null, locked: r.querySelector('input').disabled || r.querySelector('[role="switch"]').disabled };
  const look = (r) => r && { box: r.querySelector('[data-row-onoff]').textContent, idle: r.querySelector('[data-stream-idle]')?.textContent ?? null, heard: document.getElementById(r.querySelector('[role="switch"]').getAttribute('aria-describedby'))?.textContent ?? null, colour: getComputedStyle(r.querySelector('[data-row-onoff]')).color, edge: getComputedStyle(r.querySelector('[data-row-onoff]')).borderStyle };
  return ${look ? 'look' : 'one'}(${ROW('rate')}) && { minute: ${look ? 'look' : 'one'}(${ROW('rate')}), track: ${look ? 'look' : 'one'}(${ROW('track')}) }; })()`);
/** How far the two number boxes stand from one line. */
const BOXES = `(() => { const [a, b] = [...${TOP}.querySelectorAll('[data-stream-amount] input')].map((e) => Math.round(e.getBoundingClientRect().left)); return a - b; })()`;
/** What the box of each row looks like, and what stands under it. */
const looks = () => rows(true);
/** What a screen reader hears after a press. */
const said = () => js(`${TOP}.querySelector('[data-stream-said][role="status"]')?.textContent ?? null`);
const words = () => js(`${TOP}.textContent.replace(/\\s+/g, ' ')`);
const flip = async (unit) => { await tap(SWITCH(unit)); await wait(150); };
/** The window of the show that is on the screen; what plays goes on. */
async function openDialog() {
  await tap(`document.querySelector('button[aria-label="More for this show"]')`);
  await openStream();
}
async function openStream() {
  const TILE = `[...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) => /STREAM/.test(b.textContent))`;
  await until(`!!${TILE}`, 8000);
  await tap(TILE);
  await until(`!!${ROW('track')}`, 8000);
}
const closeDialog = async () => { await js(`${TOP}.querySelector('button[aria-label="Close"]').click()`); await wait(400); };
/** The picture in the dark and in the light theme, on a phone and on a desktop. */
async function shots(name) {
  if (!SHOTS) return;
  for (const theme of ['dark', 'light']) {
    await js(theme === 'light' ? `(document.documentElement.dataset.theme = 'light', 1)` : `(delete document.documentElement.dataset.theme, 1)`);
    for (const [size, view] of [['375', { width: 375, height: 667, deviceScaleFactor: 2, mobile: true }], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
      await send('Emulation.setDeviceMetricsOverride', view);
      await wait(200);
      await js(`${ROW('rate')}.scrollIntoView({ block: 'center' })`);
      await wait(150);
      await shot(`${name}-${size}-${theme}`);
    }
  }
  await js(`(delete document.documentElement.dataset.theme, 1)`);
  await phone(375);
  await wait(200);
}

const SECTIONS = {
  async show(t) {
    await fresh(PER_TRACK());
    await tapRow('Both item 0');
    t.ok('the show plays', await plays());
    await hearTo(30);
    t.ok('in the talk the player says the amount per track', /^Streaming 300 sats\/track ≈ USD 0\.3\/track/.test(await says() ?? ''), await says());
    const talk = await meter('meter-talk');
    t.ok('...and that the end of this part sends it', / · 300 sats when this part ends$/.test(talk), talk);
    await hearTo(55);
    t.equal('before its end the talk has paid nothing', paid(), {});
    await hearTo(70);
    t.equal('the talk is over: the show has the amount, once', paid(), { Show: 300 });
    t.ok('in a song it names the song', /^Streaming 300 sats\/track ≈ USD 0\.3\/track .*to Artist A title/.test(await says() ?? ''), await says());
    const line = await meter('meter-show');
    t.ok('...and what its end sends', /to Artist A title · 300 sats when the track ends$/.test(line), line);
    await hearTo(235);
    t.equal('175 seconds into the song nothing is paid for it', paid()['Artist A'], undefined);
    await hearTo(243);
    t.equal('...and at its end the artist has 90 % of the amount', paid()['Artist A'], 270);
    await hearTo(480);
    t.equal('the other podcast had 40 seconds: an amount too, and song B as song A', [paid().Promo, paid()['Artist B']], [300, 270]);
    t.equal('the last talk plays, and has paid nothing yet', paid().Show, 300 + 30 + 30);
    await pause();
    await press();
    t.equal('a pause in the talk pays nothing for it', paid().Show, 360);
    await hearTo(SECONDS - 4);
    t.equal('4 seconds before the end of the show neither', paid().Show, 360);
    const mark = legs.length;
    await skip(5000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await settled(mark);
    const got = paid();
    console.log(`         ${JSON.stringify(got)}`);
    t.equal('the whole show: five parts, five amounts, and nothing else', [got, await waiting()], [{ 'Artist A': 270, 'Artist B': 270, Promo: 300, Show: 660 }, 0]);
    t.equal('each payment names its own receiver\'s song or the show', [...new Set(legs.map((l) => `${names.get(l.to)}: ${l.b?.action}`))].sort(), ['Artist A: stream', 'Artist B: stream', 'Promo: stream', 'Show: stream']);

    await fresh(PER_TRACK({ 'bmb:stream_mode': 'rate' }));
    await tapRow('Both item 0');
    await plays();
    await hearTo(30);
    t.ok('per minute: the player says the amount per minute', /^Streaming 60 sats\/min ≈ USD 3\.2\/h/.test(await says() ?? ''), await says());
    await hearTo(480);
    await pause();
    await press();
    await skip(1500); await wait(500);
    const by = paid();
    console.log(`         ${JSON.stringify(by)}`);
    t.ok('per minute: each second heard, songs and talk, and no amount per track', about(by['Artist A'], 162) && about(by['Artist B'], 162) && about(by.Promo, 40) && about(by.Show, 60 + 20 + 36, 4), JSON.stringify(by));
  },
  /** Chad, 2026-12-30: per track is only for what plays music, and all else streams per minute "if the user wants". */
  async nosongs(t) {
    await fresh(PER_TRACK(), TALKS);
    await tapRow('Both talk 17');
    t.ok('a podcast with no songs plays, with "Per track" on', await plays());
    await hearTo(100);
    t.equal('the mini-player has no streaming mark, as while streaming is off', await says(), null);
    const line = await meter('meter-nosongs');
    const WHY = '≋ not streaming · per track is only for music, and this has no songs. To stream it per minute: the ⋯ menu, then ≋\u00a0STREAM';
    t.equal('the player says that nothing streams, why, and what to do', line, WHY);
    await hearTo(SECONDS - 4);
    await skip(5000);
    t.ok('it is heard to its end', await until(`${AU}?.paused === true`, 8000, 50));
    await skip(3000); await wait(400);
    t.equal('...and nothing is paid, and nothing waits', [paid(), await waiting()], [{}, 0]);

    await fresh(PER_TRACK(), TALKS);
    await openDialog();
    const NONE = 'The app found no songs here, so this pays nothing.';
    const row = (await looks()).track;
    t.equal('its window: the row that is picked does not say ON, and says why', [row.box, row.idle, row.heard, row.edge], ['Picked', NONE, NONE, 'dashed']);
    t.ok('...and the line says that nothing streams', /Per track is only for music, and the app found no songs here, so nothing streams\./.test(await words()), await words());
    const PRESS = `[...${TOP}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Stream this show at ${RATE} sats/min')`;
    t.ok('the way out is 44 px high, and there is no sideways scroll', await js(`${PRESS}.getBoundingClientRect().height >= 44 && document.documentElement.scrollWidth === document.documentElement.clientWidth`), await js(`${PRESS}.getBoundingClientRect().height`));
    t.equal('the two number boxes stand under each other', await js(BOXES), 0);
    await shots('dialog-nosongs');
    await tap(PRESS);
    await wait(300);
    const now = await stored();
    t.equal('one press: per minute for this show alone. It has no ON of its own, and the default stays', [now[`stream_on:${TALKS.podcastGuid}`] ?? null, now[`stream_mode:${TALKS.podcastGuid}`], now.stream_mode, (await looks()).minute.box], [null, 'rate', 'track', 'On']);
    t.equal('...a screen reader hears it, and the focus is on the row that went on', [await said(), await js(`document.activeElement === ${SWITCH('rate')}`)], ['This show now streams per minute.', true]);
    await shots('dialog-nosongs-minute');
    await flip('track');
    t.ok('...its own "Per track" says the same as the default did', (await looks()).track.idle === NONE && /Per track is only for music/.test(await words()) && await js(`!!${PRESS}`), await words());
    await flip('rate');
    await closeDialog();
    await tapRow('Both talk 17');
    await plays();
    await hearTo(100);
    t.ok('now the player says 60 sats a minute', /^Streaming 60 sats\/min/.test(await says() ?? ''), await says());
    await pause();
    await press();
    await settled(0);
    t.ok('...and 100 seconds cost 100 sats', about(paid().Host, 100, 3), JSON.stringify(paid()));

    // The review of #1142: the window read the feed's own list, which names no medium, and it said
    // "Per track ON" beside a player that said "not streaming".
    await fresh(PER_TRACK(), SHARER);
    await tapRow('Both share 19');
    await plays();
    await hearTo(80);
    t.equal('while a share plays, the line does not say that money goes to it', await meter(), WHY);
    await hearTo(300);
    t.equal('an episode that only sends shares to other podcasts has no songs either', [await meter('meter-shares'), paid(), await waiting()], [WHY, {}, 0]);
    await tap(button('/^Open fullscreen player/'));
    await tap(`document.querySelector('button[aria-label="More actions for this episode"]')`);
    await openStream();
    const sameWords = async () => [(await looks()).track.box, (await looks()).track.idle, await js(`!!${PRESS}`)];
    t.equal('...the window that the player opens says the same, with the way out', await sameWords(), ['Picked', NONE, true]);
    await shots('dialog-shares');
    await send('Page.navigate', { url: `${APP}/?podcast=${SHARER.podcastGuid}&episode=${SHARE_ITEMS[0].guid}` });
    await until(`!!document.querySelector('button[aria-label="More actions"]')`, 20000);
    await wait(600);
    await tap(`document.querySelector('button[aria-label="More actions"]')`);
    await openStream();
    t.equal('...and so does the one of the episode page', await sameWords(), ['Picked', NONE, true]);

    await fresh(PER_TRACK({ [`bmb:stream_on:${TALKS.podcastGuid}`]: '1', [`bmb:stream_mode:${TALKS.podcastGuid}`]: 'rate' }), TALKS);
    await tapRow('Both talk 18');
    await plays();
    await hearTo(50);
    await openDialog();
    await flip('track');
    await closeDialog();
    await skip(1500); // the engine takes a changed setting on its next tick
    const owed = await meter();
    t.ok('per minute, then per track: the minutes stay owed, and the line says that nothing more streams', /^≋ not streaming · (49|5\d) sats accrued · per track is only for music, /.test(owed), owed);
    const mark = await js(`[...document.querySelectorAll('${MINI_BAR} [title*="treaming"]')].map((e) => [e.textContent.trim(), e.title])[0] ?? null`);
    t.ok('...and the mini-player keeps its mark for them, with the same words', /^≋ (49|5\d)$/.test(mark?.[0]) && /^Not streaming · (49|5\d) sats accrued · per track is only for music, /.test(mark?.[1]), JSON.stringify(mark));
    await pause();
    await press();
    await skip(1500); await wait(400);
    t.ok('...they go out once, and the mark goes with them', about(paid().Host ?? 0, 52, 5) && await says() === null && await js(`document.querySelectorAll('${MINI_BAR} [title*="treaming"]').length`) === 0, JSON.stringify(paid()));
  },
  /** The last part of a show ends with the show. */
  async lastpart(t) {
    await fresh(PER_TRACK());
    await tapRow('Both item 3');
    t.ok('a show with a song plays', await plays());
    await goTo(310);
    await hearTo(400);
    t.ok('in its last talk the player says that the end of this part sends the amount', / · 300 sats when this part ends$/.test(await says() ?? ''), await says());
    await reopen(0);
    t.ok('the app opens again at its place', await press() && about(await at(), 400, 6), `${await at()}`);
    await hearTo(SECONDS - 4);
    t.equal('4 seconds before its end nothing is paid', paid(), {});
    await skip(5000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await settled(0);
    t.equal('its end pays the amount once, to the show', [legs.length, paid(), await waiting()], [1, { Show: 300 }, 0]);
    await fresh(PER_TRACK());
    await tapRow('Both item 3');
    await plays();
    await goTo(310);
    await hearTo(400);
    await goTo(SECONDS - 5);
    await skip(6000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await skip(3000); await wait(400);
    t.equal('a drag to its last 5 seconds pays nothing', [paid(), await waiting()], [{}, 0]);
  },
  async skipped(t) {
    // Where the listener leaves song A, which ends at 240, and what he heard of it by then.
    const cases = [
      ['left after 20 seconds', 80, 465, 20],
      ['left after 100 seconds', 160, 465, 100],
      ['a drag to its last 3 seconds, which then play', 160, 237, 103],
    ];
    for (const mode of ['rate', 'track']) for (const [what, until_, to, heard] of cases) {
      await fresh(PER_TRACK({ 'bmb:stream_mode': mode }));
      await tapRow('Both item 0');
      await plays();
      await wait(600); // the songs are read
      await goTo(60);
      await hearTo(until_);
      await goTo(to);
      await skip(6000); await wait(400);
      if (mode === 'rate') { await pause(); await press(); await skip(1500); await wait(400); }
      const got = paid();
      if (mode === 'rate') t.ok(`per minute, a song ${what}: its ${heard} seconds`, about(got['Artist A'], heard * 0.9, 3), JSON.stringify(got));
      else t.equal(`per track, a song ${what}: nothing is paid and nothing waits`, [got, await waiting()], [{}, 0]);
    }
    await fresh(PER_TRACK());
    await tapRow('Both item 0');
    await plays();
    await wait(600);
    await hearTo(50);
    await goTo(100);
    await hearTo(243);
    t.equal('per track, 50 seconds of talk and then a drag into the song: the talk pays nothing, the song its amount', [paid(), await waiting()], [{ 'Artist A': 270, Show: 30 }, 0]);
  },
  /** A song that names nobody is asked for again for as long as the item plays: no answer comes. */
  async nopayee(t) {
    const begins = async () => {
      await fresh(PER_TRACK());
      await tapRow('Both item 3');
      await plays();
      await wait(600);
      await goTo(60);
    };
    await begins();
    await hearTo(235);
    t.equal('before its end nothing is paid for song A', paid(), {});
    await hearTo(246);
    t.equal('it is paid at its end, also when the next song names nobody', paid(), { 'Artist A': 270, Show: 30 });
    await hearTo(270);
    const NOBODY = / · nobody to pay for this part yet$/;
    const none = [await says() ?? '', await meter('meter-nobody')];
    t.ok('...in it the player says that nobody is paid, and names no time of a payment', none.every((x) => NOBODY.test(x)), JSON.stringify(none));
    await hearTo(330);
    t.equal('...and once. The minute of the song that names nobody is no talk: the show gets nothing for it', [paid(), await waiting()], [{ 'Artist A': 270, Show: 30 }, 0]);
    await hearTo(SECONDS - 4);
    await skip(5000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await skip(3000); await wait(400);
    t.equal('the talk after it pays its own amount at the end', paid(), { 'Artist A': 270, Show: 330 });
    await begins();
    await hearTo(90);
    await goTo(280);
    await hearTo(306);
    t.equal('a drag into that song is a skip of song A: nothing', [paid(), await waiting()], [{}, 0]);
  },
  /** Nobody says what plays: nothing is counted, and the player must not name a payment. */
  async channel(t) {
    await fresh(PER_TRACK());
    await tapRow('Both item 4');
    t.ok('a live show plays, and its push channel cannot connect', await plays());
    await skip(40_000); await wait(300);
    const lines = [await says() ?? '', await meter('meter-channel')];
    t.ok('per track the player says that it waits for that channel, and names no time of a payment', lines.every((x) => / · waiting for the show's live channel, nothing is counted yet$/.test(x)), JSON.stringify(lines));
    t.equal('...and nothing is paid, and nothing waits', [paid(), await waiting()], [{}, 0]);
    t.equal('the mini-player shows its mark and no "0", which reads as free', await js(`[...document.querySelectorAll('${MINI_BAR} [title^="Streaming "]')].map((e) => e.textContent.trim())[0]`), '≋');
    await fresh(PER_TRACK());
    await tapRow('Both item 16');
    t.ok('a live show with no such channel plays', await plays());
    await skip(40_000); await wait(300);
    const LATER = / · per track is only for music, so this part pays only if a song comes next$/;
    const talk = [await says() ?? '', await meter('meter-nosong-yet')];
    t.ok('it has played no song: the player says that this part pays only if one comes next', talk.every((x) => LATER.test(x)), JSON.stringify(talk));
    liveOver = true;
    for (let i = 0; i < 12 && await says(); i += 1) { await skip(10_000); await wait(200); }
    await skip(3000); await wait(300);
    t.equal('the feed says that the show is over while it plays: a show without a song pays nothing', [await says(), paid(), await waiting()], [null, {}, 0]);
    liveOver = false;
    await fresh(PER_TRACK());
    await tapRow('Both item 16');
    await plays();
    await skip(40_000); await wait(300);
    liveSong = WINDOWS[0];
    for (let i = 0; i < 12 && !legs.length; i += 1) { await skip(10_000); await wait(200); }
    await skip(3000); await wait(300);
    t.equal('the feed names a song: the talk before it was a part of a music show, and pays once', paid(), { Show: 300 });
    await skip(40_000); await wait(300);
    t.ok('...the player says what the song sends at its end', / · 300 sats when the block changes · to Artist A title$/.test(await says() ?? ''), await says());
    liveOver = true;
    for (let i = 0; i < 12 && legs.length < 3; i += 1) { await skip(10_000); await wait(200); }
    await skip(3000); await wait(300);
    t.equal('...and the end of the show is the end of that song: its amount, once', [paid(), await waiting()], [{ 'Artist A': 270, Show: 330 }, 0]);
    liveSong = null;
    liveOver = false;
  },
  /** A feed says how long its songs are, so it must not say how often the listener pays. */
  async bits(t) {
    await fresh(PER_TRACK(), BITS);
    await tapRow('Both bit 10');
    t.ok('an album of six files of 3 seconds plays', await playingK(10));
    const OVER = `${AU}.paused && ${AU}.currentSrc.endsWith('?k=15')`;
    for (let i = 0; i < 60 && !(await js(OVER)); i += 1) await skip(1000);
    t.ok('...to its end', await js(OVER), await js(`${AU}.currentSrc`));
    await settled(0);
    t.equal('three of the six cost the fixed amount, and no more', [legs.length, paid()], [3, { Bits: 900 }]);
  },
  /** Chad, 2026-12-22: nothing is sent while the player is paused. Payments go one at a time. */
  async line(t) {
    const first = async () => { for (let i = 0; i < 100 && !legs.length; i += 1) await wait(50); };
    await fresh(PER_TRACK(), LIST);
    await tapRow('Both track 7');
    await playingK(7);
    await walletWaits();
    await goTo(SONG_SECONDS - 14);
    await skip(15000);
    t.ok('track 7 ends, and track 8 plays', await playingK(8));
    await first();
    await goTo(SONG_SECONDS - 14);
    await skip(15000);
    t.ok('track 8 ends while the wallet still has the payment for track 7, and track 9 plays', await playingK(9));
    t.equal('...so only that one is on its way', paid(), { 'Artist 7': 300 });
    await pause();
    await walletAnswers();
    await skip(3000); await wait(500);
    t.equal('the listener paused: the payment for track 8 is not sent', paid(), { 'Artist 7': 300 });
    t.equal('...and its sats wait', await waiting(), 300);
    const mark = legs.length;
    await press();
    await settled(mark);
    t.equal('the next press sends it, once', [paid(mark), await waiting()], [{ 'Artist 8': 300 }, 0]);

    // The last item stops by itself, and nobody may press play again.
    await fresh(PER_TRACK());
    await tapRow('Both item 2');
    await plays();
    await wait(600);
    await walletWaits();
    await goTo(SECONDS - 14);
    await skip(15000);
    t.ok('the last song ends with its show, and nothing plays after it', await until(`${AU}?.paused === true`, 8000, 50));
    await first();
    t.equal('...one of its two payments is on its way', legs.length, 1);
    await walletAnswers();
    await skip(3000); await wait(500);
    t.equal('...and the other one follows with no press', paid(), { 'Artist C': 270, Show: 30 });

    // The same item plays again, as one track on repeat does: from there on a pause is the listener's.
    await fresh(PER_TRACK());
    await tapRow('Both item 2');
    await plays();
    await wait(600);
    await walletWaits();
    await goTo(SECONDS - 14);
    await skip(15000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await first();
    await press();
    await skip(3000);
    t.ok('it ends again, and the listener plays 3 seconds from its start', await at() > 2 && await at() < 30, `${await at()}`);
    await pause();
    await walletAnswers();
    await skip(3000); await wait(500);
    const sent = legs.length;
    t.equal('...then pauses: the payment in line is not sent', [sent, Object.values(paid())[0] + await waiting()], [1, 300]);
    await press();
    await settled(sent);
    t.equal('...and the next press sends it, once', [paid(), await waiting()], [{ 'Artist C': 270, Show: 30 }, 0]);
  },
  async reload(t) {
    const begins = async () => {
      await fresh(PER_TRACK());
      await tapRow('Both item 0');
      await plays();
      await wait(600);
      await goTo(60);
      await hearTo(100);
      await reopen(3000);
      t.ok('the app opens again in the song', await press() && about(await at(), 100, 6), `${await at()}`);
      t.equal('...and that press pays nothing for it', paid(), {});
    };
    await begins();
    await hearTo(180);
    await pause();
    await press();
    t.equal('a pause in the song pays nothing for it either', paid(), {});
    await hearTo(270);
    t.equal('a reload in the middle of a song, with the songs read late: paid once, at its end', paid(), { 'Artist A': 270, Show: 30 });
    await begins();
    await hearTo(160);
    await goTo(465);
    await skip(3000); await wait(400);
    t.equal('skipped after the reload, it costs nothing', [paid(), await waiting()], [{}, 0]);
  },
  /**
   * Chad's own two payments of 2026-12-30, on his iPhone: 99 sats for one song and 101 for the next.
   * He had heard 2 seconds of the second one by the minute, before he turned per track on.
   */
  async change(t) {
    const own = { [`bmb:stream_on:${SHOW.podcastGuid}`]: '1', [`bmb:stream_mode:${SHOW.podcastGuid}`]: 'rate' };
    await fresh(PER_TRACK(own));
    await tapRow('Both item 0');
    await plays();
    await wait(600);
    await goTo(280);
    await skip(3000);
    await goTo(60);
    await hearTo(70);
    await openDialog();
    await flip('track');
    t.equal('per track goes on for this show while song A plays, and per minute goes off: as the default, so the show has no pick of its own now', [(await stored())[`stream_mode:${SHOW.podcastGuid}`] ?? null, (await rows()).minute.on, (await rows()).track.on], [null, false, true]);
    await closeDialog();
    await hearTo(470);
    const got = paid();
    console.log(`         ${JSON.stringify(got)}`);
    t.equal('song A costs one amount: its first seconds by the minute are part of it', got['Artist A'], 270);
    t.ok('song B costs one amount, and the few seconds of the visit before', got['Artist B'] > 270 && got['Artist B'] <= 275, `${got['Artist B']}`);

    // Chad, 2027-01-01: the show has nothing of its own, and the default is per track.
    await fresh(PER_TRACK());
    await tapRow('Both item 0');
    await plays();
    await wait(600);
    await goTo(60);
    await hearTo(160);
    await openDialog();
    await flip('rate');
    await closeDialog();
    await hearTo(300);
    await pause();
    await press();
    await skip(1500); await wait(400);
    t.ok('the other way, 80 seconds before the end of the song: those seconds, and no amount', about(paid()['Artist A'], 72, 4), JSON.stringify(paid()));

    await fresh(PER_TRACK());
    await tapRow('Both item 0');
    await plays();
    await wait(600);
    await goTo(60);
    await hearTo(160);
    await openDialog();
    await flip('rate');
    await closeDialog();
    await hearTo(220);
    await openDialog();
    await flip('track');
    await closeDialog();
    await hearTo(310);
    await pause();
    await press();
    await skip(1500); await wait(400);
    t.equal('there and back in one song: its end costs the amount, and the minute in between is a part of it', paid()['Artist A'], 270);
  },
  async album(t) {
    await fresh(PER_TRACK(), ALBUM);
    await tapRow('Both song 5');
    t.ok('a song of an album plays', await plays());
    await hearTo(100);
    const line = await meter('meter-album');
    const title = await says() ?? '';
    t.ok('the player says what its end sends', /^Streaming 300 sats\/track/.test(title) && / · 300 sats when the track ends$/.test(title) && / · 300 sats when the track ends$/.test(line), `${title} | ${line}`);
    if (SHOTS) await shot('bar-album');
    const chip = await js(`[...document.querySelectorAll('${MINI_BAR} [title^="Streaming "]')][0]?.textContent ?? ''`);
    t.equal('...and the bar does not say 0 for a song that will cost 300', chip, '≋ 300/track');
    await hearTo(SONG_SECONDS - 4);
    t.equal('4 seconds before its end nothing is paid', paid(), {});
    await skip(5000);
    t.ok('it ends, and the next one plays', await playingK(6));
    await settled(0);
    t.equal('it costs the amount, once', paid(), { Album: 300 });

    let mark = legs.length;
    await hearTo(100);
    await leaveFor('Both song 5');
    t.equal('the next one, skipped after 100 seconds, costs nothing, and nothing waits', [paid(mark), await waiting()], [{}, 0]);

    await tapRow('Both song 6');
    await playingK(6);
    await wait(300);
    mark = legs.length;
    await goTo(0);
    await hearTo(SONG_SECONDS - 2);
    await skip(3000);
    await until(`${AU}?.paused === true`, 8000, 50);
    await settled(mark);
    t.equal('the last song of the album: its end pays at once, with nothing after it, and nothing waits', [paid(mark), await waiting()], [{ Album: 300 }, 0]);
  },
  async playlist(t) {
    await fresh(PER_TRACK(), LIST);
    await tapRow('Both track 7');
    t.ok('a track of a playlist plays', await playingK(7));
    await skip((SONG_SECONDS + 1) * 1000);
    t.ok('it ends, and the next one plays', await playingK(8));
    await settled(0);
    t.equal('its own artist has the fixed amount', paid(), { 'Artist 7': 300 });
    // The app moves on a second BEFORE the end here, so there is no `ended` (docs/ui.md, #647).
    await js(`(window.__iphone = true, document.dispatchEvent(new Event('visibilitychange')), 1)`);
    const mark = legs.length;
    await skip((SONG_SECONDS + 1) * 1000);
    t.ok('an iPhone with the app in the background moves on to track 9', await playingK(9));
    await settled(mark);
    t.equal('...and the track before it is paid like one that ended', paid(mark), { 'Artist 8': 300 });
    t.ok('...by the early move', await js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').some((l) => /advance via=tracks early=1/.test(l))`));
  },
  /** The clip maker holds an episode for a clip, and nothing plays after its end (`makerHolds`). */
  async maker(t) {
    const [, TALK, ENDS] = EPISODES;
    const mark = { id: 'e2e-1', at: 1_798_000_000_000, t: 600, feedGuid: SHOW.podcastGuid, itemGuid: ENDS.guid, feedId: SHOW.id, itemId: ENDS.id, enclosureUrl: ENDS.enclosureUrl, durationSec: SECONDS, episodeTitle: ENDS.title, showTitle: SHOW.title };
    const SHEET = `document.querySelector('[data-clip-sheet]')`;
    /** Who got what for one episode. */
    const of = (ep, from = 0) => {
      const by = {};
      for (const l of legs.slice(from)) if (l.b?.episode === ep.title) by[names.get(l.to)] = (by[names.get(l.to)] ?? 0) + l.sats;
      return Object.fromEntries(Object.entries(by).sort());
    };
    for (const mode of ['rate', 'track']) {
      await fresh(PER_TRACK({ 'bmb:stream_mode': mode, 'bmb:clip_bookmarks': JSON.stringify({ marks: [mark], gone: [] }) }));
      await tapRow(TALK.title);
      t.ok(`${mode}: an episode of talk plays`, await playingK(1));
      await hearTo(50);
      await pause();
      await send('Page.navigate', { url: `${APP}/podcasts/clips` });
      const MAKE = `document.querySelector('[data-clip-bookmark-make]')`;
      t.ok('the bookmark of another episode is in My clips', await until(`!!${MAKE} && !!${AU}`, 20000));
      await tap(MAKE);
      if (!t.ok('the clip maker opens for it', await until(`!!${SHEET}`, 15000), await js(`document.querySelector('[data-clip-bookmark-problem]')?.textContent ?? ''`))) return;
      await wait(600);
      await tap(`document.querySelector('[data-clip-toggle]')`);
      t.ok('...and plays from a minute before the bookmark, in the last song', await playingK(2) && about(await at(), 540, 4), `${await at()}`);
      await hearTo(SECONDS - 4);
      t.equal('4 seconds before its end nothing is paid for it', of(ENDS), {});
      const from = legs.length;
      await skip(5000);
      t.ok('it ends there: the maker stays open, and nothing plays after it', await until(`${AU}?.paused === true`, 8000, 50) && await js(`!!${SHEET} && ${AU}.currentSrc.endsWith('?k=2')`));
      await settled(from);
      if (mode === 'rate') t.ok('...and its song is paid the seconds heard', about(of(ENDS)['Artist C'], 144, 5) && about(of(ENDS).Show, 16, 3), JSON.stringify(of(ENDS)));
      else t.equal('...and its song is paid the amount per track, once', of(ENDS), { 'Artist C': 270, Show: 30 });
      if (mode === 'rate') t.ok('the talk that the maker took out of the player costs its 50 seconds', about(of(TALK).Show, 50, 3), JSON.stringify(of(TALK)));
      else t.equal('the talk that the maker took out of the player costs nothing', of(TALK), {});
      const closed = legs.length;
      await tap(`document.querySelector('[data-clip-cancel]')`);
      t.ok('the maker closes, and the talk is back, paused', await until(`!${SHEET} && ${AU}?.paused === true && ${AU}.currentSrc.endsWith('?k=1')`, 10000), await js(`${AU}?.currentSrc`));
      await skip(3000); await wait(300);
      t.equal('...which pays nothing, and nothing waits', [paid(closed), Math.floor(await waiting())], [{}, 0]);
      await press();
      t.ok('it goes on from its place', await playingK(1) && about(await at(), 50, 5), `${await at()}`);
      await hearTo(80);
      await pause();
      await press();
      await skip(3000); await wait(300);
      if (mode === 'rate') t.ok('...and costs its next 30 seconds, and the song nothing more', about(of(TALK, closed).Show, 30, 5) && !of(ENDS, closed)['Artist C'], JSON.stringify([of(TALK, closed), of(ENDS, closed)]));
      else t.equal('...and costs nothing, as the song does', paid(closed), {});
    }
  },
  async switches(t) {
    await fresh({});
    t.ok('Settings, Wallet and payments', await goSettings(js, 'wallet'));
    // The price comes after the rows.
    await until(`!!${ROW('track')}?.querySelector('[data-stream-usd]')`, 8000);
    t.equal('a new device: per minute at 10 is on, per track at 100 is off', await rows(), {
      minute: { on: true, sats: '10', usd: '≈ USD 0.5/h', locked: false }, track: { on: false, sats: '100', usd: '≈ USD 0.09/track', locked: false },
    });
    t.equal('there is no menu for the unit', await js(`${TOP}.querySelectorAll('select[aria-label="Streaming unit"]').length`), 0);
    const OFF = 'Streaming is off, so this pays nothing.';
    const grey = (await looks()).track.colour;
    t.equal('streaming is off: the row that is picked says so, in the colour of an OFF, and a screen reader hears why', await looks(), {
      minute: { box: 'Picked', idle: OFF, heard: OFF, colour: grey, edge: 'dashed' }, track: { box: 'Off', idle: null, heard: null, colour: grey, edge: 'solid' },
    });
    t.equal('...and the two number boxes stand under each other', await js(BOXES), 0);
    await shots('settings-off');
    await tap(`${TOP}.querySelector('[data-menu-row="streaming"]')`);
    await wait(150);
    const on = await looks();
    t.equal('streaming goes on: now it says ON, in another colour, and the line under it is gone', [on.minute.box, on.minute.idle, on.minute.edge, on.minute.colour !== grey, on.track.box], ['On', null, 'solid', true, 'Off']);
    await flip('track');
    t.equal('per track goes on, and per minute goes off', [(await rows()).minute.on, (await rows()).track.on, (await stored()).stream_mode], [false, true, 'track']);
    t.equal('...and a screen reader hears of the row that nobody pressed', await said(), 'Per minute is now off.');
    t.ok('the line says what pays, and what pays nothing', /Sends 100 sats at the end of each song, and of each part of the show between songs that runs 30 seconds or more\. What you skip pays nothing\. A show with no songs streams nothing\. To stream one per minute, use ≋ STREAM on that show\./.test(await words()), await words());
    await shots('settings-track');
    await js(`${ROW('track')}.querySelector('input').focus()`);
    await js(`${ROW('track')}.querySelector('input').select()`);
    await send('Input.insertText', { text: '250' });
    await wait(150);
    t.ok('while it is typed, the line and the cost say the new number', /Sends 250 sats at the end/.test(await words()) && (await rows()).track.usd === '≈ USD 0.2/track', JSON.stringify(await rows()));
    await flip('rate');
    t.equal('per minute goes on by a tap that leaves the field no blur: the typed number is stored, and both numbers stay', await stored(), { stream_amount: '250', stream_mode: 'rate', stream_on: '1', stream_rate: '10' });
    t.equal('...per track goes off, and a screen reader hears it', [(await rows()).track.on, (await rows()).track.sats, await said()], [false, '250', 'Per track is now off.']);
    await flip('rate');
    t.equal('both off', [(await stored()).stream_mode, await said()], ['none', 'Both amounts are off, so nothing streams.']);
    t.ok('...and the line says that nothing streams', /Both amounts are off, so nothing streams\./.test(await words()), await words());
    t.equal('...so the ON of the main switch is grey, with a dashed edge', await js(`(() => { const b = ${TOP}.querySelector('[data-menu-row="streaming"] [data-row-onoff]'), c = getComputedStyle(b);
      return [b.textContent, c.borderTopStyle, c.color === getComputedStyle(${ROW('rate')}.querySelector('[data-row-onoff]')).color]; })()`), ['On', 'dashed', true]);
    await shots('settings-none');
    await js(`${SWITCH('rate')}.focus()`);
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, ...(type === 'keyDown' ? { text: ' ' } : {}) });
    await wait(200);
    t.equal('Space turns a row on', (await stored()).stream_mode, 'rate');
    t.equal('each switch has the name of its row', await js(`[${SWITCH('rate')}, ${SWITCH('track')}].map((b) => document.getElementById(b.getAttribute('aria-labelledby'))?.textContent)`), ['Per minute', 'Per track']);
    for (const width of [375, 320]) {
      await phone(width);
      await wait(250);
      t.equal(`${width} px: no sideways scroll, and each control is 44 px high`, await js(`[document.documentElement.scrollWidth - document.documentElement.clientWidth,
        [...document.querySelectorAll('[data-stream-amount] input, [data-stream-amount] button')].filter((e) => { const r = e.getBoundingClientRect(); return r.height < 44 || r.width < 44 || r.right > document.documentElement.clientWidth; }).length]`), [0, 0]);
    }
    await phone(375);
    // The default is off and one show is on by itself: it takes the default's amount, or has its own.
    for (const [what, own, heard] of [
      ['with no amount of its own', {}, 'Both amounts are off, so nothing streams.'],
      ['with an amount of its own', { [`bmb:stream_mode:${SHOW.podcastGuid}`]: 'track', [`bmb:stream_amount:${SHOW.podcastGuid}`]: '500' }, 'Both amounts are off by default. A show with a setting of its own can still stream.'],
    ]) {
      await fresh({ 'bmb:stream_mode': 'track', 'bmb:stream_amount': '300', [`bmb:stream_on:${SHOW.podcastGuid}`]: '1', ...own });
      await goSettings(js, 'wallet');
      await until(`!!${ROW('track')}`, 8000);
      const row = (await looks()).track;
      const CAN = 'Streaming is off by default, but a show that you turned on can still use this.';
      t.equal(`one show is on by itself, ${what}: the picked row does not say that it pays nothing`, [row.box, row.idle, row.heard], ['Picked', CAN, CAN]);
      if (!Object.keys(own).length) await shots('settings-one-show-on');
      await flip('track');
      t.equal('...and both off says what is true for that show', await said(), heard);
    }
    await fresh({ 'bmb:stream_on': '1', 'bmb:stream_mode': 'rate' });
    await goSettings(js, 'wallet');
    await until(`!!${ROW('rate')}`, 8000);
    t.ok('a reload keeps the choice', await js('(window.__old = true, location.reload(), 1)') && await until(`!window.__old && !!${ROW('rate')}`, 15000) && (await rows()).minute.on === true && (await rows()).track.on === false, JSON.stringify(await rows()));
  },
  async before(t) {
    const cases = [
      ['an amount per minute', { 'bmb:stream_on': '1', 'bmb:stream_rate': '50' }, [true, '50', false, '100']],
      ['an amount per track', { 'bmb:stream_on': '1', 'bmb:stream_rate': '50', 'bmb:stream_mode': 'track', 'bmb:stream_amount': '250' }, [false, '50', true, '250']],
      // Alpha and beta had both at once, 29 and 30 December 2026.
      ['both amounts on: per minute', { 'bmb:stream_on': '1', 'bmb:stream_rate': '50', 'bmb:stream_mode': 'both', 'bmb:stream_amount': '250' }, [true, '50', false, '250']],
    ];
    for (const [what, seed, want] of cases) {
      await fresh(seed);
      const was = await stored();
      await goSettings(js, 'wallet');
      await until(`!!${ROW('track')}`, 8000);
      const r = await rows();
      t.equal(`a device from before with ${what}: that one is on, at its number`, [r.minute.on, r.minute.sats, r.track.on, r.track.sats], want);
      t.equal('...and nothing was written', await stored(), was);
    }
    for (const [what, seed] of [['a device from before', { 'bmb:stream_on': '1', 'bmb:stream_rate': String(RATE) }], ['a device that had both on', PER_TRACK({ 'bmb:stream_mode': 'both' })]]) {
      await fresh(seed);
      await tapRow('Both item 0');
      await plays();
      await wait(600);
      await goTo(60);
      await hearTo(250);
      await pause();
      await press();
      await skip(1500); await wait(400);
      t.ok(`${what}: 180 seconds of a song cost 180 sats, also when it ends`, about(paid()['Artist A'], 162), JSON.stringify(paid()));
    }
  },
  async oneshow(t) {
    const KEY = SHOW.podcastGuid;
    await fresh(PER_TRACK());
    await openDialog();
    await until(`!!${ROW('track')}?.querySelector('[data-stream-usd]')`, 8000); // the price comes after the rows
    t.equal('a show with nothing of its own shows the default in its two rows, and they are not locked', await rows(), {
      minute: { on: false, sats: '60', usd: '≈ USD 3.2/h', locked: false }, track: { on: true, sats: '300', usd: '≈ USD 0.3/track', locked: false },
    });
    t.ok('...and says so', /On, as in Settings\. .*Sends 300 sats at the end of each song/.test(await words()), await words());
    await shots('dialog-following');
    const lit = (await looks()).track.colour;
    await tap(`${TOP}.querySelector('[role="switch"][aria-label="Streaming payments"]')`); // on by the default -> off for this show
    await wait(150);
    // Chad's screenshot of 2026-12-30: his show was off, and "Per track" said ON in yellow.
    const idle = await looks();
    t.equal('off for this show: the row that is picked does not say ON, and says why nothing goes out', [idle.track.box, idle.track.idle, idle.track.heard, idle.track.colour === idle.minute.colour, idle.track.colour !== lit], ['Picked', 'Streaming is off for this show, so this pays nothing.', 'Streaming is off for this show, so this pays nothing.', true, true]);
    t.equal('...and both amounts can be read', [(await rows()).minute.sats, (await rows()).track.sats], ['60', '300']);
    await shots('dialog-off');
    await tap(`${TOP}.querySelector('[role="switch"][aria-label="Streaming payments"]')`);
    await wait(150);
    await flip('rate');
    t.equal('its own choice stands beside the default, and the other row went off', [(await stored())[`stream_mode:${KEY}`], (await stored()).stream_mode, (await rows()).track.on, await said()], ['rate', 'track', false, 'Per track is now off.']);
    await shots('dialog-minute');
    await flip('rate');
    t.ok('both off: nothing streams on this show', /Both amounts are off, so nothing streams on this show\./.test(await words()), await words());
    await shots('dialog-none');
    t.equal('no sideways scroll', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
    await closeDialog();
    await tapRow('Both item 0');
    await plays();
    await hearTo(120);
    t.equal('...and nothing does: no payment, nothing waits, no line in the player', [paid(), await waiting(), await says()], [{}, 0, null]);
  },
};

const t = checker();
for (const name of ONLY) if (!Object.hasOwn(SECTIONS, name)) t.fail(`no section "${name}"`);
for (const [name, run] of Object.entries(SECTIONS)) {
  if (ONLY.length ? !ONLY.includes(name) : name === 'maker') continue;
  console.log(`\n${name}`);
  const from = Date.now();
  try { await run(t); } catch (e) { t.fail('the section ran to its end', e.stack); }
  console.log(`  (${Math.round((Date.now() - from) / 1000)} s)`);
}
t.equal('no exception in the page', pageErrors, []);
console.log(t.fails ? `\n${t.fails} of ${t.count} stream-both checks FAILED.` : `\nAll ${t.count} stream-both checks passed.`);
host.closeAllConnections();
host.close();
await exit(t.fails ? 1 : 0);
