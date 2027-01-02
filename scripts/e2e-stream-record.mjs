// The public record of a streamed payment, kind 3369 (docs/value-playback.md): one for each payment
// that settled, with the right song and the right sats, and none for anything else. The listener
// chooses who signs it ("When I stream sats"): "My feed" is their key, "Anonymous" the site's, and
// "None" makes none.
//
// Usage (an ALPHA build: only there is the choice):
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010   # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:streamrecord
//   ONLY=songs,fails runs those sections; SHOTS=<folder> saves pictures of the row
//
// Chad, 2026-12-30: "I want 3369 per auto boost", "covers all the same info as the nip 73 post but
// just quiet", "I don't want these pinging the artist", "these should have the same setting as
// boosts do with my feed, anon or none for auto boosts". The first version was switched off on
// 2026-12-11, because a signer asked him out of a background tab.
//
// `check:quietrecord` pins what one record says, `check:stream` its time. This has the wiring: the
// engine, the disk, the signer, the relays, and the choices that stop it.
//
// NO MONEY AND NO PUBLIC RELAY: the wallet is a WebLN stand-in that writes each keysend down, the
// signer is a key made for this run, and both relays are on this machine. The site's route is a
// stand-in too, made of the shipping functions; `e2e:recordsigner` has the real one. NO WAIT: the page has a
// clock that a skip moves, and the sound follows it (`SOUND` of e2e:streamboth).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, verifyEvent } from 'nostr-tools';
import { quietRecord, readSiteRecordAsk, siteRecordFacts } from '../lib/nostr/quiet-record.ts';
import { landingUrl, playsAsTracks, streamSentence } from '../lib/util.ts';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';
import { REST_MS } from './page-clock.mjs';
import { POSTS, goSettings, leaveSettings, openFineTune, postCell } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SHOTS = process.env.SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
/** Sats a minute: 2 a second, so 6 seconds are over the 10 that a payment needs. */
const RATE = 120;

// --- two listeners, and their relays ------------------------------------------------------------
const person = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk), self: nip44.v2.utils.getConversationKey(sk, pk) }; };
const ME = person();
const OTHER = person();
/** The site's key, for an Anonymous record. */
const SITE = person();
let refusal = null;
let offered = 0;
const relay = createRelay({ port: 0, log: null, refuse: (e) => (typeof refusal === 'function' ? refusal(e) : refusal) });
const second = createRelay({ port: 0, log: null, refuse: (e) => { if (e.kind !== 3369) return null; offered += 1; return secondSays; } });
let secondSays = null;
// The two that get boost notes, by their names: what came to each, and what the first one answers.
const named = { onlyboosts: [], wavlake: [] };
let obSays = null;
const ob = createRelay({ port: 0, log: null, refuse: (e) => { named.onlyboosts.push(e); return typeof obSays === 'function' ? obSays(e) : obSays; } });
const wavlake = createRelay({ port: 0, log: null, refuse: (e) => { named.wavlake.push(e); return null; } });
const OB = `ws://127.0.0.1:${await ob.ready}`;
const WAVLAKE = `ws://127.0.0.1:${await wavlake.ready}`;
/** Takes the connection and never says a word. */
const mute = createSocketServer(() => {}); await new Promise((r) => mute.listen(0, '127.0.0.1', r)); mute.unref();
const MUTE = `ws://127.0.0.1:${mute.address().port}`;
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const SECOND = `ws://127.0.0.1:${await second.ready}`;

// --- the audio host: 8 kHz silence ----------------------------------------------------------------
const SECONDS = 700;
const WAV = Buffer.alloc(44 + 8000 * SECONDS, 128);
WAV.write('RIFF', 0); WAV.writeUInt32LE(WAV.length - 8, 4); WAV.write('WAVEfmt ', 8); WAV.writeUInt32LE(16, 16);
WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22); WAV.writeUInt32LE(8000, 24); WAV.writeUInt32LE(8000, 28);
WAV.writeUInt16LE(1, 32); WAV.writeUInt16LE(8, 34); WAV.write('data', 36); WAV.writeUInt32LE(8000 * SECONDS, 40);
const host = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), WAV.length - 1) : WAV.length - 1;
  res.writeHead(m ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${WAV.length}` } : {}) });
  res.end(WAV.subarray(from, to + 1));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;
const SOUND = `(() => {
  const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  const at = new Map();
  const place = (el) => { const s = at.get(el); return !s ? real.get.call(el) : s.since === null ? s.base : s.base + (performance.now() - s.since) / 1000; };
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, get() { return place(this); },
    set(v) { const goes = at.get(this)?.since != null; real.set.call(this, v); at.set(this, { base: Number(v), since: goes ? performance.now() : null }); } });
  document.addEventListener('playing', (e) => { if (at.get(e.target)?.since == null) at.set(e.target, { base: place(e.target), since: performance.now() }); }, true);
  document.addEventListener('pause', (e) => { at.set(e.target, { base: place(e.target), since: null }); }, true);
  document.addEventListener('emptied', (e) => { at.delete(e.target); }, true);
  setInterval(() => { for (const [el, s] of at) if (s.since !== null) el.dispatchEvent(new Event('timeupdate')); }, 500);
})();`;

// --- a show with two songs, an album, a playlist, and a feed opened by its own address ------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
const pays = (...who) => ({ type: 'lightning', method: 'keysend', recipients: who.map(([name, n, split = 100]) => ({ name, type: 'node', address: node(n), split })) });
const uuid = (n) => `bada5500-0000-4000-8000-${String(n).padStart(12, '0')}`;
const feed = (n, title, medium, value) => ({ id: 900980 + n, podcastGuid: uuid(n), title, author: `Maker of ${title}`, medium, url: `https://feeds.example.invalid/r${n}.xml`, value });
const item = (of, k, title, extra = {}) => ({
  id: 99700 + k, guid: uuid(100 + k), podcastGuid: of.podcastGuid, feedId: of.id, title, episode: k + 1, duration: SECONDS,
  enclosureUrl: `${HOST}/a.wav?k=${k}`, enclosureType: 'audio/wav', value: of.value, ...extra,
});
const SHOW = feed(1, 'Record Show', 'podcast', pays(['Show', 90]));
const ALBUM = feed(2, 'Record Album', 'music', pays(['Album', 80, 60], ['Drummer', 81, 40]));
const LIST = feed(3, 'Record List', 'musicL');
const SECRET = { ...feed(4, 'Members Only', 'podcast', pays(['Members', 95])), id: -4, isPreview: true, url: 'https://members.example.invalid/key-abc.xml' };
/** The songs' own feeds, as Podcast Index knows them. The last one is in no directory. */
const FEEDS = [SHOW, ALBUM, LIST, feed(21, 'Album A', 'music'), feed(22, 'Album B', 'music'), feed(31, 'Album T', 'music')];
const song = (n, title, startTime, duration) => ({
  startTime, duration, remotePercentage: 100, title, feedTitle: `Album of ${title}`, feedMedium: 'music',
  remoteItem: { feedGuid: uuid(20 + n), itemGuid: uuid(200 + n), medium: 'music' }, value: pays([title, 30 + n]),
});
const SONGS = [song(1, 'Song A', 30, 60), song(2, 'Song B', 90, 60)];
/** Its feed is in no directory: it can be private. */
const UNKNOWN = [song(9, 'Song X', 30, 60)];
/** Two parts of the show with a song between them, each a minute. */
const TALK = [song(1, 'Song A', 60, 60)];
const listed = (windows) => windows.map(({ value: _, feedMedium: __, ...w }) => w);
const EPISODES = [item(SHOW, 0, 'Record item 0', { valueTimeSplits: listed(SONGS) }), item(SHOW, 1, 'Record item 1'), item(SHOW, 2, 'Record item 2', { valueTimeSplits: listed(UNKNOWN) }), item(SHOW, 4, 'Record item 4', { valueTimeSplits: listed(TALK) })];
const TRACKS = [item(ALBUM, 5, 'Record song 5')];
const ROWS = [item({ id: 901011, podcastGuid: uuid(31), value: pays(['Track', 41]) }, 7, 'Record track 7')];
const MEMBERS = [item(SECRET, 8, 'Members item 8', { valueTimeSplits: listed(SONGS) })];
/** Rows of the queue as a download leaves them (`dbRowToEpisode`): no feed id, with the public show's guid. */
const asCopy = (e) => ({ episode: { ...e, feedId: 0, value: undefined }, podcast: { id: 0, podcastGuid: SHOW.podcastGuid, title: 'Record Show, for members' } });
const COPIES = [item(SHOW, 9, 'Copy item 9', { valueTimeSplits: listed(SONGS) }), { ...item(SHOW, 1, 'Copy item 1, for members'), id: 99799 }].map(asCopy);
const ALL = [...EPISODES, ...TRACKS, ...ROWS, ...MEMBERS];
/** What the site's route finds at Podcast Index: never the members' feed, nor its items. */
const PLACES = {
  feed: async (guid) => { const f = FEEDS.find((x) => x.podcastGuid === guid); return f ? { guid: f.podcastGuid, title: f.title, artist: playsAsTracks(f) ? f.author : undefined } : null; },
  item: async (of, guid) => ALL.find((e) => e.podcastGuid === of && e.guid === guid && !MEMBERS.includes(e))
    ?? SONGS.find((s) => s.remoteItem.feedGuid === of && s.remoteItem.itemGuid === guid) ?? null,
  playlist: async () => null,
};

const chrome = await launchChrome({
  name: `streamrecord-${ONLY.join('-').slice(0, 20) || 'all'}`, autoplay: true, clock: true,
  // The site's records go to the app's own relays, which are public ones: this one stands in for each.
  outsideRelay: RELAY,
  args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
});
const { page } = chrome;
const { send, js, until, tap } = page;
const pageErrors = [];
/** Every keysend, and every kind the page asked its signer for. */
const legs = [];
const asked = [];
let signerOf = ME;
/** 'yes' | 'no' | 'silent' */
let signerSays = 'yes';
/** What the page sent to the site's route, as text, and what that answers: 200 signs. */
const siteAsked = [];
let siteSays = 200;
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method === 'Runtime.bindingCalled' && m.params.name === '__leg') { legs.push(JSON.parse(m.params.payload)); return; }
  if (m.method === 'Runtime.bindingCalled' && m.params.name === '__signer') {
    const { rid, fn, args, hidden } = JSON.parse(m.params.payload);
    let out = null; let err = null;
    if (fn === 'signEvent') {
      asked.push({ kind: args[0]?.kind, hidden });
      if (args[0]?.kind === 3369 && signerSays === 'silent') return;
      if (args[0]?.kind === 3369 && signerSays === 'no') err = 'User rejected';
    }
    try { out = err ? null : fn === 'getPublicKey' ? signerOf.pk : fn === 'signEvent' ? finalizeEvent(args[0], signerOf.sk) : fn === 'encrypt' ? nip44.v2.encrypt(args[1], signerOf.self) : nip44.v2.decrypt(args[1], signerOf.self); }
    catch (e) { err = String(e?.message ?? e); }
    await js(`window.__signed?.(${JSON.stringify(rid)}, ${JSON.stringify(out)}, ${JSON.stringify(err)})`).catch(() => {});
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const json = (o, code = 200) => send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64') });
  try {
    const q = [...u.searchParams.values()];
    const ep = ALL.find((e) => q.includes(e.guid) || q.includes(String(e.id)));
    const is = (f) => q.some((a) => [f.podcastGuid, String(f.id), f.url].includes(a));
    if (u.pathname === '/api/nostr/stream-record-sign') {
      siteAsked.push(request.postData ?? '');
      const ask = readSiteRecordAsk(JSON.parse(request.postData ?? 'null'), Math.floor(Date.now() / 1000) + 3600);
      const facts = siteSays === 200 && ask && await siteRecordFacts(ask, 'BoostMeBitch', PLACES);
      const made = facts && quietRecord(facts, (f, i) => landingUrl(APP, f, i), streamSentence);
      await json(made ? { event: finalizeEvent(made, SITE.sk) } : { error: 'e2e' }, siteSays !== 200 ? siteSays : !ask ? 400 : made ? 200 : 404);
      return;
    }
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
    if (u.pathname === '/api/by-guid' && !is(SECRET)) {
      const podcast = FEEDS.find(is);
      await json(podcast ? { podcast } : { error: 'not found' }, podcast ? 200 : 404);
      return;
    }
    if (u.pathname === '/api/episode-by-guid' && !ep) { await json({ error: 'not found' }, 404); return; }
    // The public feed does not hold it, so it answers with the show's own receivers.
    const copy = !ep && q.some((a) => [COPIES[0].episode.guid, String(COPIES[0].episode.id)].includes(a));
    const at = [[ALBUM, TRACKS], [LIST, []], [SECRET, MEMBERS]].find(([f, items]) => is(f) || items.includes(ep)) ?? [SHOW, EPISODES];
    const answers = {
      '/api/by-guid': { podcast: SECRET }, '/api/feed': { podcast: at[0], episodes: at[1] }, '/api/episode-by-guid': { episode: ep ?? null }, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: ep === EPISODES[0] || ep === MEMBERS[0] || copy ? SONGS : ep === EPISODES[2] ? UNKNOWN : ep === EPISODES[3] ? TALK : [] },
      '/api/remote-item': { artist: `Artist of ${[...SONGS, ...UNKNOWN].find((s) => q.includes(s.remoteItem.itemGuid))?.title ?? 'Track'}` },
      '/api/item-value': { read: true, value: (copy ? SHOW : ep)?.value ?? null, valueTimeSplits: copy ? listed(SONGS) : ep?.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, '/api/live-status': { ok: true, items: [] },
      '/api/playlist': { podcast: LIST, episodes: ROWS, total: 1, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null },
    };
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `{
  const Real = window.WebSocket; const to = (u) => (/^wss:\\/\\/relay\\.onlyboosts\\.social/.test(u) ? localStorage.getItem('e2e:ob') ?? '${OB}' : /^wss:\\/\\/relay\\.wavlake\\.com/.test(u) ? '${WAVLAKE}' : u);
  window.WebSocket = class extends Real { constructor(u, p) { super(to(String(u)), p); } };
}` });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  ${PICK_WEBLN}
  ${SOUND}
  // Each look at the clock is a millisecond later than the one before, as on a busy phone. The
  // engine looked twice when it opened an item, and the first record then had no session (Chad's
  // own record of 2026-12-30). On a fast machine the two looks are mostly the same millisecond.
  const Clock = window.Date; let last = 0;
  const next = () => (last = Math.max(Clock.now(), last + 1));
  window.Date = new Proxy(Clock, { get: (t, k) => (k === 'now' ? next : Reflect.get(t, k)), construct: (t, a) => (a.length ? Reflect.construct(t, a) : new t(next())), apply: () => new Clock(next()).toString() });
  const hidden = () => sessionStorage.getItem('e2e:hidden') === '1';
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return hidden() ? 'hidden' : 'visible'; } });
  const waiting = new Map(); let n = 0;
  window.__signed = (rid, out, err) => { const p = waiting.get(rid); waiting.delete(rid); err ? p?.reject(new Error(err)) : p?.resolve(out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n) + '-' + Math.random(); waiting.set(rid, { resolve, reject }); window.__signer(JSON.stringify({ rid, fn, args, hidden: hidden() })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e), nip44: { encrypt: (p, x) => call('encrypt', p, x), decrypt: (p, x) => call('decrypt', p, x) } };
  window.webln = {
    enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance'] }),
    getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
    sendPayment: async () => { throw new Error('e2e: no invoice is paid here'); },
    keysend: async (a) => {
      const says = window.__wallet?.[a.destination] ?? window.__wallet?.all ?? 'paid';
      window.__leg(JSON.stringify({ to: a.destination, sats: Number(a.amount), says, b: JSON.parse(a.customRecords?.['7629169'] ?? 'null') }));
      if (says === 'silent') await new Promise(() => {});
      if (says === 'refused') throw new Error('insufficient balance');
      return { preimage: '00'.repeat(32) };
    },
  };
})();` });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
for (const name of ['__leg', '__signer']) await send('Runtime.addBinding', { name });
const width = (w, h = 844) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: w < 700 ? 2 : 1, mobile: w < 700 });
await width(375);

// --- what the page does -------------------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;
const plays = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000, 50);
const skip = (ms) => page.skip(ms, { slice: 1000, settle: 5 });
/** What is on its way (a lookup, a signature, a relay's OK) runs on the real clock. */
const rest = () => wait(REST_MS);
const row = (title) => tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === '${title}'));
  return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
const pause = async () => { await tap(button('/^Pause$/')); await until(`${AU}?.paused === true`, 5000, 50); await skip(1500); };
const wallet = (says) => js(`(window.__wallet = ${JSON.stringify(says)}, 1)`);
const hide = (yes) => js(`(sessionStorage.setItem('e2e:hidden', '${yes ? 1 : 0}'), document.dispatchEvent(new Event('visibilitychange')), 1)`);
const settled = async (from, ms = 5000) => { for (const end = Date.now() + ms; legs.length === from && Date.now() < end;) await wait(20); await rest(); };

/** `seconds` of what plays, then a pause and a press on play: the press sends what waits. */
async function hearAndPay(seconds = 10) {
  const from = legs.length;
  await skip(seconds * 1000);
  await pause();
  await tap(button('/^Play$/'));
  await plays();
  await settled(from);
}
const CHOICE_KEY = (who) => `bmb:stream_record_as:${who?.npub ?? 'guest'}`;
const signedIn = (who, o = {}) => ({
  'bmb:npub': who.npub, 'bmb:signer': 'nip07', 'bmb:relays': JSON.stringify([RELAY]), [`bmb:sender_name:${who.npub}`]: 'E2E Listener',
  'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self', 'bmb:stream_name': 'name', [CHOICE_KEY(who)]: 'self',
  'bmb:rail_pref': 'webln', 'bmb:stream_on': '1', 'bmb:stream_rate': String(RATE), ...o,
});
async function open(of) {
  await send('Page.navigate', { url: `${APP}/?podcast=${encodeURIComponent(of.id < 0 ? of.url : of.podcastGuid)}` });
  const title = { [SHOW.id]: 'Record item 0', [ALBUM.id]: 'Record song 5', [LIST.id]: 'Record track 7', [SECRET.id]: 'Members item 8' }[of.id];
  if (!(await until(`document.body?.textContent.includes('${title}') && !!document.querySelector('ul > li')`, 20000))) throw new Error(`${title} is not on the screen`);
  await until(`!localStorage.getItem('bmb:npub') || !!document.querySelector('header button[aria-label^="Account"]')`, 10000);
  await wait(600);
}
async function fresh(seed, of = SHOW) {
  // The old page goes first: one that waits there would go out as soon as the relay takes it.
  await send('Page.navigate', { url: `${APP}/llms.txt` });
  await until('location.pathname === "/llms.txt" && document.readyState === "complete"');
  legs.length = 0; asked.length = 0; signerOf = ME; signerSays = 'yes'; refusal = null; secondSays = null; offered = 0; siteAsked.length = 0; siteSays = 200;
  relay.events.clear(); second.events.clear(); ob.events.clear(); obSays = null; named.onlyboosts.length = 0; named.wavlake.length = 0;
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, v); return 1; })()`);
  await open(of);
}
const begin = async (seed, of, title) => { await fresh(seed, of); await row(title); if (!(await plays())) throw new Error(`${title} does not play: ${await js(`JSON.stringify([${AU}?.paused, ${AU}?.currentTime, ${AU}?.src, document.hidden, [...document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alert"]')].map((d) => d.innerText.slice(0, 200))])`)}`); await wait(400); };

// --- what came out ------------------------------------------------------------------------------
const records = (at = relay) => [...at.events.values()].filter((e) => e.kind === 3369).sort((a, b) => a.created_at - b.created_at);
const asks = () => asked.filter((a) => a.kind === 3369).length;
const waits = () => js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_record:')).map((k) => JSON.parse(localStorage.getItem(k)))`);
const ids = (e) => e.tags.filter((t) => t[0] === 'i').map((t) => t[1].replace('podcast:', ''));
const tag = (e, name) => e.tags.find((t) => t[0] === name)?.[1];
/** The payments that the wallet made: the legs of one boostagram together, and only what was paid. */
const payments = () => {
  const by = new Map();
  for (const l of legs) {
    const p = by.get(l.b.uuid) ?? { sats: 0, action: l.b.action, ts: l.b.ts, name: l.b.sender_name };
    if (l.says === 'paid') p.sats += l.sats;
    by.set(l.b.uuid, p);
  }
  return [...by.values()].filter((p) => p.sats);
};
/** Payments and records, side by side: one each, with the same sats, word, place and name. */
const same = (t, what, got = records()) => {
  const line = (sats, action, ts, name) => `${sats} ${action} at ${ts} by ${name}`;
  t.equal(`${what}: one record for each payment, with its sats, its word, its position and its name`,
    got.map((e) => line(Number(tag(e, 'amount')) / 1000, tag(e, 'action'), tag(e, 'position'), tag(e, 'name'))).sort(),
    payments().map((p) => line(p.sats, p.action, p.ts, p.name)).sort());
};
async function shot(name) {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((r.result ?? r).data, 'base64'));
}
const shotRow = async (name) => { if (!SHOTS) return; await js(`${ROW}.scrollIntoView({ block: 'center' })`); await wait(200); await shot(name); };
const of = (e) => ids(e).join(' ');
const SONG = (n) => `guid:${uuid(20 + n)} item:guid:${uuid(200 + n)}`;
const IN = (k) => `guid:${SHOW.podcastGuid} item:guid:${uuid(100 + k)}`;

const SECTIONS = {
  /** Talk, song A, song B, talk; then an album; then a track of a playlist. */
  async songs(t) {
    await begin(signedIn(ME), SHOW, 'Record item 0');
    const from = await js('Math.floor(Date.now() / 1000)');
    await skip(170_000);
    await hearAndPay(5);
    const got = records();
    same(t, 'a show with two songs');
    const [a] = got.filter((e) => of(e).startsWith(SONG(1)));
    const [b] = got.filter((e) => of(e).startsWith(SONG(2)));
    const show = got.filter((e) => of(e) === IN(0));
    t.equal('the show, song A and song B each have theirs, and nothing else has one', [!!a, !!b, show.length > 0, got.length], [true, true, true, 2 + show.length]);
    if (!a || !b) return;
    t.equal('a song names itself first, then the episode it was heard in', of(a), `${SONG(1)} ${IN(0)}`);
    t.equal('...with one k for each kind, after them', a.tags.map((x) => x[0]).join(' '), 'i i i i k k amount action start end position session app name r alt');
    t.equal('...in the words of the boost note', tag(a, 'alt'), `${Number(tag(a, 'amount')) / 1000} sats streamed to Song A by Artist of Song A from Record item 0 of Record Show via ${tag(a, 'app')}`);
    t.equal('a song is an automatic boost, the talk is a stream', [tag(a, 'action'), tag(show[0], 'action')], ['auto', 'stream']);
    // The old fault: a song's record began at the last payment of the whole item.
    const time = (e) => [Number(tag(e, 'start')) - from, Number(tag(e, 'end')) - from];
    const near = (x, y) => Math.abs(x - y) <= 4;
    t.ok('song A: from its own start to its own end', near(time(a)[0], 30) && near(time(a)[1], 90), String(time(a)));
    t.ok('song B: not the time of song A', near(time(b)[0], 90) && near(time(b)[1], 150), String(time(b)));
    t.ok('120 sats a minute for 60 s: 120 sats', Math.abs(Number(tag(a, 'amount')) / 1000 - 120) <= 6, tag(a, 'amount'));
    t.equal('all of one listen have one session', new Set(got.map((e) => tag(e, 'session'))).size, 1);
    t.equal('the date is the moment of the payment, never before the end', got.every((e) => e.created_at >= Number(tag(e, 'end'))), true);
    t.equal('the listener signed each, once', [got.every((e) => e.pubkey === ME.pk && verifyEvent(e)), asks()], [true, got.length]);
    t.equal('nobody is notified, and no boost reader finds them', got.flatMap((e) => e.tags).filter((x) => ['p', 't', 'q', 'e', 'imeta'].includes(x[0])), []);
    t.equal('nothing waits, and no other kind went out', [(await waits()).length, [...relay.events.values()].filter((e) => e.kind !== 3369).length], [0, 0]);

    await begin(signedIn(ME), ALBUM, 'Record song 5');
    await hearAndPay(20);
    same(t, 'a song of an album');
    t.equal('...it is the song, and its words name the maker and the album', [of(records()[0]), tag(records()[0], 'alt').replace(/^\d+/, 'N')],
      [`guid:${ALBUM.podcastGuid} item:guid:${uuid(105)}`, `N sats streamed to Record song 5 by Maker of Record Album from Record Album via ${tag(records()[0], 'app')}`]);

    await begin(signedIn(ME), LIST, 'Record track 7');
    await hearAndPay(20);
    same(t, 'a track of a playlist');
    t.equal('...its own feed is paid, and the playlist comes last', of(records()[0]), `guid:${uuid(31)} item:guid:${uuid(107)} guid:${LIST.podcastGuid}`);
  },
  /** Per track, the talk of the show pays at its end like a song (Chad, 2026-12-30: "Talking too"). */
  async pertrack(t) {
    await begin(signedIn(ME, { 'bmb:stream_mode': 'track', 'bmb:stream_amount': '200' }), SHOW, 'Record item 4');
    const from = await js('Math.floor(Date.now() / 1000)');
    await skip(125_000);
    await settled(0);
    const got = records();
    same(t, 'the talk and the song after it');
    const [talk] = got.filter((e) => of(e) === IN(4));
    const [a] = got.filter((e) => of(e) === `${SONG(1)} ${IN(4)}`);
    t.equal('one record each, and no other', [!!talk, !!a, got.length], [true, true, 2]);
    if (!talk || !a) return;
    t.equal('the talk names the show and the episode, and no song', [talk.tags.map((x) => x[0]).join(' '), tag(talk, 'action'), tag(talk, 'amount')], ['i i k k amount action start end position session app name r alt', 'stream', '200000']);
    const time = (e) => [Number(tag(e, 'start')) - from, Number(tag(e, 'end')) - from];
    const near = (x, y) => Math.abs(x - y) <= 4;
    t.ok('...from its own start to its own end', near(time(talk)[0], 0) && near(time(talk)[1], 60), String(time(talk)));
    t.ok('the song too', near(time(a)[0], 60) && near(time(a)[1], 120), String(time(a)));
  },
  /** A record says that sats arrived, so only a wallet's yes makes one. */
  async fails(t) {
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await wallet({ all: 'refused' });
    await hearAndPay();
    t.ok('the wallet was asked and refused', legs.length > 0 && !payments().length);
    t.equal('...no record, and the signer was not asked', [records().length, asks()], [0, 0]);
    await wallet({});
    await hearAndPay();
    await hearAndPay();
    t.ok('later payments go through', payments().length > 0);
    same(t, '...and the sats that came back are in one record, once');

    await begin(signedIn(ME), ALBUM, 'Record song 5');
    await wallet({ [node(81)]: 'refused' });
    await hearAndPay(20);
    t.ok('one of two receivers was paid', legs.some((l) => l.says === 'refused') && legs.some((l) => l.says === 'paid'));
    same(t, '...the record has only what arrived');

    await begin(signedIn(ME), SHOW, 'Record item 1');
    await wallet({ all: 'silent' });
    await hearAndPay();
    t.ok('the wallet was asked and does not answer', legs.length > 0 && legs.every((l) => l.says === 'silent'));
    await skip(400_000);
    await rest();
    t.equal('...no record: nobody knows if it was paid', [records().length, asks(), (await waits()).length], [0, 0, 0]);
  },
  /** Each choice that stops it. The payment is the same each time. */
  async off(t) {
    const cases = [
      ['nothing is chosen (as it is at the start)', { [CHOICE_KEY(ME)]: undefined }],
      ['an old yes to the parked receipts', { [CHOICE_KEY(ME)]: undefined, 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1' }],
      ['None', { [CHOICE_KEY(ME)]: 'none' }],
      ['My feed, and streamed payments have no name (None)', { 'bmb:stream_name': 'none' }],
      ['Anonymous, and streamed payments have no name (None)', { [CHOICE_KEY(ME)]: 'site', 'bmb:stream_name': 'none' }],
      ['nobody is signed in, and this account chose My feed', { 'bmb:npub': undefined, 'bmb:signer': undefined }],
      ['nobody is signed in, and a My feed that no guest can have', { 'bmb:npub': undefined, 'bmb:signer': undefined, [CHOICE_KEY(null)]: 'self' }],
    ];
    for (const [what, o] of cases) {
      const seed = Object.fromEntries(Object.entries(signedIn(ME, o)).filter(([, v]) => v !== undefined));
      await begin(seed, SHOW, 'Record item 1');
      await hearAndPay();
      t.equal(`${what}: the sats go out, with no record and no question`, [payments().length > 0, records().length, asks(), siteAsked.length, (await waits()).length], [true, 0, 0, 0, 0]);
    }
    await begin(signedIn(ME, { [CHOICE_KEY(ME)]: 'none', 'bmb:share_nostr': '0' }), SHOW, 'Record item 1');
    await hearAndPay();
    t.equal('None, and boosts on None too: no record, and the payment says "do not post this"', [records().length, legs.length > 0, legs.every((l) => l.b.nostr === false)], [0, true, true]);
    // The word is for the receivers' bots, so a record beside the payment does not take it away.
    await begin(signedIn(ME, { [CHOICE_KEY(ME)]: 'site', 'bmb:share_nostr': '0' }), SHOW, 'Record item 1');
    await hearAndPay();
    t.equal('Anonymous, a payment with the name, and boosts on None: a record, and the payment still says "do not post this"', [records().length > 0, legs.every((l) => l.b.nostr === false && l.b.sender_name)], [true, true]);
    await begin(signedIn(ME, { [CHOICE_KEY(ME)]: 'site', 'bmb:share_nostr': '0', 'bmb:stream_name': 'anonymous' }), SHOW, 'Record item 1');
    await hearAndPay();
    t.equal('...and so does a payment with no name', [records().length > 0, legs.length > 0, legs.every((l) => l.b.nostr === false)], [true, true, true]);
    // It is a choice of its own: the one about boosts does not count here.
    for (const [what, o, word] of [['boosts are on None', { 'bmb:share_nostr': '0' }, false], ['boosts are on Anonymous', { 'bmb:share_nostr_as': 'site' }, 'absent']]) {
      await begin(signedIn(ME, o), SHOW, 'Record item 1');
      await hearAndPay();
      same(t, `${what}, streamed sats on My feed`);
      t.equal('...signed by the listener', records().every((e) => e.pubkey === ME.pk), true);
      t.equal(`...and the payment ${word === false ? 'still says' : 'does not say'} "do not post this"`, [...new Set(legs.map((l) => ('nostr' in l.b ? l.b.nostr : 'absent')))], [word]);
    }
    // A feed that was opened by its own address can hold the listener's key in that address.
    // With boosts on None here, so each payment says so, the song's too.
    const silent = () => legs.length > 0 && legs.every((l) => l.b.nostr === false);
    await begin(signedIn(ME, { 'bmb:share_nostr': '0' }), SECRET, 'Members item 8');
    await skip(97_000);
    await hearAndPay(4);
    const all = records();
    t.equal('a private feed, boosts on None: each payment says "do not post this", the song\'s too', silent(), true);
    t.equal('...and no payment holds the address of that feed, which can be the listener\'s key', [legs.some((l) => l.b.podcast === 'Members Only'), /key-abc/.test(JSON.stringify(legs))], [true, false]);
    t.equal('...nor an id that this app made itself', legs.filter((l) => l.b.feedID <= 0 || l.b.itemID <= 0).map((l) => [l.b.feedID, l.b.itemID]), []);
    t.ok('a private feed is paid and gets no record, but a song in it does', payments().length > all.length && all.length > 0, `${payments().length} payments, ${all.length} records`);
    t.equal('...which says nothing of where it was heard', [all.every((e) => ids(e)[0].startsWith(`guid:${uuid(21)}`) || ids(e)[0].startsWith(`guid:${uuid(22)}`)), /Members|key-abc|item 8/.test(JSON.stringify(all)), JSON.stringify(all).includes(SECRET.podcastGuid)], [true, false, false]);

    // The same out of a download: the copy cannot say that its feed was private.
    const fromQueue = async (n) => {
      await fresh(signedIn(ME, { 'bmb:share_nostr': '0', [`bmb:listen_queue:${ME.npub}`]: JSON.stringify([COPIES[n]]) }));
      await send('Page.navigate', { url: `${APP}/listen` });
      const { title } = COPIES[n].episode;
      if (!(await until(`document.body?.textContent.includes(${JSON.stringify(title)})`, 20000))) throw new Error(`${title} is not in the queue`);
      await wait(600);
      await row(title);
      if (!(await plays())) throw new Error(`${title} does not play`);
      await wait(400);
    };
    await fromQueue(0);
    await skip(97_000);
    await hearAndPay(4);
    const out = records();
    t.equal('...and out of a download, where nothing says that it is private', silent(), true);
    t.ok('a private item out of a download is paid and gets no record, but a song in it does', payments().length > out.length && out.length > 0, `${payments().length} payments, ${out.length} records`);
    t.equal('...which says nothing of where it was heard', [out.every((e) => ids(e)[0].startsWith(`guid:${uuid(21)}`) || ids(e)[0].startsWith(`guid:${uuid(22)}`)), /members|Copy|Record Show/i.test(JSON.stringify(out)), JSON.stringify(out).includes(SHOW.podcastGuid)], [true, false, false]);
    await fromQueue(1);
    await hearAndPay();
    t.equal('...and one that the public feed holds has its record, with the public names', [records().length > 0, records().every((e) => /to Record item 1 from Record Show via/.test(tag(e, 'alt'))), /members/i.test(JSON.stringify(records()))], [true, true, false]);

    await begin(signedIn(ME), SHOW, 'Record item 2');
    await skip(95_000);
    await hearAndPay(5);
    t.equal('a song whose feed no directory has: paid, with no record', [legs.some((l) => l.to === node(39)), records().some((e) => JSON.stringify(e).includes(uuid(29)))], [true, false]);

    // Heard with the name, then as Anonymous, then with the name again.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await skip(8_000);
    const name = async (label) => {
      await goSettings(js, 'wallet');
      await until(`!!document.querySelector('[data-stream-name]')`, 8000);
      await tap(`[...document.querySelectorAll('[data-stream-name] button[aria-pressed]')].find((b) => b.textContent.trim() === '${label}')`);
      await wait(150);
      await leaveSettings(js);
    };
    await name('Anonymous');
    await skip(12_000);
    const back = await js('Math.floor(Date.now() / 1000)');
    await name('My name');
    await hearAndPay(4);
    await hearAndPay(15);
    await hearAndPay(15);
    const seen = records().filter((e) => e.pubkey === ME.pk);
    t.ok('after time as Anonymous the records with the name come back', seen.length > 0, `${payments().length} payments`);
    t.equal('...and not one covers a second of it', seen.filter((e) => Number(tag(e, 'start')) < back), []);
  },
  /** An extension can ask the person, so a hidden tab waits until it is on the screen again. */
  async hidden(t) {
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    await hearAndPay();
    const n = payments().length;
    t.equal('a hidden tab pays, asks nobody, and the records wait on the device', [n > 1, asks(), records().length, (await waits()).length], [true, 0, 0, n]);
    await hide(false);
    await until(`!Object.keys(localStorage).some((k) => k.startsWith('bmb:stream_record:'))`, 8000);
    await rest();
    t.equal('on the screen again: one question for each, and all go out', [asks(), records().length, asked.some((a) => a.kind === 3369 && a.hidden)], [n, n, false]);
    same(t, '...as they were paid');
    // It answered faster than a person can, so it asks nobody.
    await hide(true);
    await hearAndPay();
    t.equal('an extension that answers by itself signs in a hidden tab too', [records().length === payments().length, asked.some((a) => a.kind === 3369 && a.hidden)], [true, true]);
  },
  /** The page closes with records that wait. */
  async closed(t) {
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    const [first] = await waits();
    t.ok('a record waits', !!first && !records().length);
    // The next person on this browser.
    const as = async (who) => {
      await send('Page.navigate', { url: `${APP}/llms.txt` });
      await until('document.readyState === "complete"');
      signerOf = who;
      await js(`(() => { sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(signedIn(who))})) localStorage.setItem(k, v); for (const k of Object.keys(localStorage)) if (k.startsWith('bmb:stream_pending')) localStorage.removeItem(k); return 1; })()`);
      await open(SHOW);
      await skip(5000); await rest();
    };
    await as(OTHER);
    t.equal('another account opens the app: the record stays, and its signer is not asked', [records().length, asks(), (await waits()).length], [0, 0, 1]);
    await as(ME);
    t.equal('the account that paid opens it: the record goes out', [records().length, asks(), (await waits()).length], [1, 1, 0]);
    const [e] = records();
    t.equal('...with the date and the time of the payment, signed by that account', e && [e.pubkey, e.created_at, Number(tag(e, 'start')), Number(tag(e, 'end'))], [ME.pk, first.at, first.start, first.end]);

    // A sign-out in the app, with one that waits.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    const n = (await waits()).length;
    await tap(`document.querySelector('header button[aria-label^="Account"]')`);
    await until(`!!document.querySelector('[data-menu-row="signout"]')`, 5000);
    await tap(`document.querySelector('[data-menu-row="signout"]')`);
    t.ok('the listener signs out', await until(`!localStorage.getItem('bmb:npub')`, 8000));
    await hide(false);
    await skip(3000); await rest();
    t.equal('...what waited is not asked for and not sent, and stays for that account', [n > 0, asks(), records().length, (await waits()).length], [true, 0, 0, n]);
  },
  /** "Anonymous": the site signs, and nothing in it or in the request is about the listener. */
  async anon(t) {
    const as = (o = {}) => signedIn(ME, { [CHOICE_KEY(ME)]: 'site', ...o });
    /** Everything that could point to them, or tie two of their records together. */
    const about = (text) => [ME.npub, ME.pk, 'E2E Listener', 'position', 'start', '"end"', 'name', ...legs.map((l) => l.b.uuid)].filter((x) => x && text.includes(x));
    const bare = (what, got = records()) => {
      t.equal(`${what}: one record for each payment, with its sats and its word`, got.map((e) => `${Number(tag(e, 'amount')) / 1000} ${tag(e, 'action')}`).sort(), payments().map((p) => `${p.sats} ${p.action}`).sort());
      t.equal('...the site signed each, and no signer was asked', [got.every((e) => e.pubkey === SITE.pk && verifyEvent(e)), asks()], [true, 0]);
      t.equal('...nothing about the listener in the record or in the request', [about(JSON.stringify(got)), about(siteAsked.join())], [[], []]);
      t.equal('...and each has a number of its own', new Set(got.map((e) => tag(e, 'session'))).size, got.length);
    };
    await begin(as(), SHOW, 'Record item 0');
    await skip(100_000);
    await hearAndPay(5);
    const got = records();
    bare('a show with a song, paid with the name');
    const a = got.find((e) => of(e).startsWith(SONG(1)));
    t.equal('the song first, then the episode it was heard in, and no time and no place in it', a && [of(a), a.tags.map((x) => x[0]).join(' ')], [`${SONG(1)} ${IN(0)}`, 'i i i i k k amount action session app r alt']);
    t.equal('...in the same words', a && tag(a, 'alt'), `${Number(tag(a ?? got[0], 'amount')) / 1000} sats streamed to Song A by Maker of Album A from Record item 0 of Record Show via BoostMeBitch`);
    await hide(true);
    await hearAndPay();
    t.equal('a hidden tab: they go out too, because nobody is asked', [records().length === payments().length, records().length > got.length, (await waits()).length], [true, true, 0]);

    // The name on the payments says less than the choice here: that one counts.
    await begin(signedIn(ME, { 'bmb:stream_name': 'anonymous' }), SHOW, 'Record item 1');
    await hearAndPay();
    bare('My feed, and streamed payments are Anonymous');
    await openRow();
    t.ok('...and the row says so', /Streamed sats go out as Anonymous, because the name on streamed payments is “Anonymous”/.test(await rowText()), await rowText());
    await shotRow('row-less-phone');

    // Signed out, as with a boost.
    const out = as({ [CHOICE_KEY(null)]: 'site' });
    for (const k of ['bmb:npub', 'bmb:signer', CHOICE_KEY(ME)]) delete out[k];
    await begin(out, SHOW, 'Record item 1');
    await hearAndPay();
    bare('nobody is signed in');

    await begin(as(), SECRET, 'Members item 8');
    await skip(97_000);
    await hearAndPay(4);
    const inSecret = records();
    t.ok('a private feed is paid and gets no record, but a song in it does', payments().length > inSecret.length && inSecret.length > 0, `${payments().length} payments, ${inSecret.length} records`);
    t.equal('...and not one word of it was sent, not to the site\'s own server either', [/Members|key-abc|item 8/.test(JSON.stringify(inSecret) + siteAsked.join()), (JSON.stringify(inSecret) + siteAsked.join()).includes(SECRET.podcastGuid)], [false, false]);

    // Their own relays are a list that points to them, also one that they wrote by hand.
    const own = as({ [`bmb:wrelays:${ME.npub}`]: JSON.stringify([SECOND]), 'bmb:relays': JSON.stringify([SECOND]) });
    await begin(own, SHOW, 'Record item 1');
    await hearAndPay();
    await rest();
    const anonOffered = offered;
    bare('the listener has relays of their own');
    await begin({ ...own, [CHOICE_KEY(ME)]: 'self' }, SHOW, 'Record item 1');
    await hearAndPay();
    await rest();
    t.equal('the listener\'s own write relay gets their record with the name, and none of the site\'s', [offered > 0, anonOffered], [true, 0]);

    // The site cannot sign now: it waits. It can never sign this one: it goes.
    await begin(as(), SHOW, 'Record item 1');
    siteSays = 503;
    await hearAndPay();
    const n = (await waits()).length;
    t.equal('the site has no answer: the record waits', [n > 0, records().length], [true, 0]);
    await openRow();
    t.ok('...and the row says how many', new RegExp(`${n} records? not sent yet. The app tries again by itself`).test(await rowText()), await rowText());
    await shotRow('row-anon-waits-phone');
    siteSays = 200;
    await hide(false);
    await rest(); await rest();
    t.equal('...and goes out later', [records().length, (await waits()).length], [n, 0]);
    await leaveSettings(js);
    siteSays = 404;
    await hearAndPay();
    t.equal('the site refuses one for good: it does not wait', [records().length, (await waits()).length], [n, 0]);

    // A record goes out under the choice it was made with, or not at all.
    await begin(as(), SHOW, 'Record item 1');
    siteSays = 503;
    await hearAndPay();
    t.ok('an Anonymous record waits', (await waits()).length > 0);
    await openRow();
    siteSays = 200;
    await choose('My feed');
    await rest();
    t.equal('My feed is chosen: it is deleted, and never signed by the listener', [(await waits()).length, asks(), records().length], [0, 0, 0]);
    await leaveSettings(js);
    await hide(true);
    signerSays = 'silent';
    await hearAndPay();
    t.ok('a record with the name waits', (await waits()).some((w) => w.as === 'self'));
    const before = siteAsked.length;
    await openRow();
    await choose('Anonymous');
    await rest();
    t.equal('Anonymous is chosen: it is deleted, and the site never hears of it', [(await waits()).length, siteAsked.length - before, records().length], [0, 0, 0]);
  },
  /** One no is a no for all that wait, until the person presses My feed again. */
  async refused(t) {
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    await hearAndPay();
    t.ok('two or more records wait', (await waits()).length > 1);
    signerSays = 'no';
    await hide(false);
    await rest(); await rest();
    t.equal('the person says no to the first: the others are dropped and not asked for', [asks(), records().length, (await waits()).length], [1, 0, 0]);
    signerSays = 'yes';
    const paid = payments().length;
    await hearAndPay();
    t.equal('...and nothing more is asked in this session, while the sats go out', [payments().length > paid, asks(), records().length, (await waits()).length], [true, 1, 0, 0]);
    await openRow();
    t.ok('the row says so', /your signer said no/.test(await rowText()), await rowText());
    t.ok('...and the text above it does not say that they go out', /Streamed sats aren’t posted/.test(await topText()), await topText());
    await shotRow('row-no-phone');
    await choose('My feed');
    t.ok('...and a press on My feed takes it back', !/said no/.test(await rowText()) && /Streamed sats are public too/.test(await topText()), await rowText());
    await leaveSettings(js);
    await hearAndPay();
    await hearAndPay();
    t.ok('...so the next payment has its record', records().length > 0, `${asks()} asked`);

    await begin(signedIn(ME, { 'bmb:share_nostr': '0' }), SHOW, 'Record item 1');
    signerSays = 'silent';
    await hearAndPay();
    t.equal('a signer that says nothing was asked once', asks(), 1);
    await skip(66_000); await rest();
    const held = legs.length;
    await hearAndPay();
    t.equal('...with boosts on None, a payment says "do not post this" here too', [legs.length > held, legs.slice(held).every((l) => l.b.nostr === false)], [true, true]);
    t.equal('...and is not asked again in this session: later records wait', [asks(), records().length, (await waits()).length > 0], [1, 0, true]);
    await openRow();
    t.ok('...and the row says it, with how many wait', /did not answer.*[1-9] records? not sent yet/.test(await rowText()), await rowText());
    await shotRow('row-silent-phone');
    signerSays = 'yes';
    await open(SHOW);
    await skip(3000); await rest();
    t.equal('...until the app is opened again', [records().length > 0, (await waits()).length], [true, 0]);

    // A press on another row of the page is no new yes.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    signerSays = 'no';
    await hearAndPay();
    const said = asks();
    await openRow();
    for (const label of ['Anonymous', 'My feed']) { await tap(postCell('boosts', label)); await wait(200); }
    t.equal('(the choice about boosts was pressed)', await js(`localStorage.getItem('bmb:share_nostr_as')`), 'self');
    await leaveSettings(js);
    await hearAndPay();
    t.equal('a no stays a no when another row is pressed', [said, asks(), records().length], [1, 1, 0]);
    signerSays = 'yes';

    // The signer holds another account now.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    signerOf = OTHER;
    await hearAndPay();
    await hearAndPay();
    t.equal('a signer that answers with another account: no record, and it is asked once', [asks(), records().length, second.events.size], [1, 0, 0]);
    await openRow();
    t.ok('...and the row says what is wrong', /answered with another account/.test(await rowText()), await rowText());
    await shotRow('row-other-phone');
    signerOf = ME;

    // None, with records that wait.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    t.ok('a record waits', (await waits()).length > 0);
    await openRow();
    await choose('None');
    t.equal('None is chosen: it is deleted, and nobody was asked', [(await waits()).length, asks(), records().length], [0, 0, 0]);
  },
  /** A relay that does not take the kind is no failed payment, and is not asked for each one. */
  async relays(t) {
    const two = { 'bmb:relays': JSON.stringify([RELAY, SECOND]) };
    secondSays = 'blocked: kinds not supported';
    await begin(signedIn(ME, two), SHOW, 'Record item 1');
    secondSays = 'blocked: kinds not supported';
    await hearAndPay();
    await hearAndPay();
    await hearAndPay();
    same(t, 'one relay refuses the kind, the other has them all');
    t.equal('...and it was asked once in the session', offered, 1);
    t.equal('...and no payment was made twice', new Set(legs.map((l) => l.b.uuid)).size, legs.length);

    // Nobody takes it now: it stays, signed, and the SAME event goes out later.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    refusal = 'error: try later';
    await hearAndPay();
    const [held] = await waits();
    t.equal('the only relay has a fault: the record waits with its signature', [records().length, !!held?.signed?.sig, asks()], [0, true, 1]);
    refusal = null;
    await hide(false);
    await rest(); await rest();
    t.equal('...and the same event goes out later, with no second question', [records().map((e) => e.id), asks()], [[held?.signed?.id], 1]);

    // One event that no relay will ever take must not stop the ones behind it.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    refusal = 'invalid: bad event id';
    await hearAndPay();
    t.equal('the only relay says no to a record for good: it does not wait', [asks(), records().length, (await waits()).length], [1, 0, 0]);
    refusal = null;
    await hearAndPay();
    t.equal('...and the next one goes out, on the same relay', [asks(), records().length, (await waits()).length], [2, 1, 0]);

    // The same with one relay down: the bad record waits for that one, and the others go out.
    let bad = null;
    await begin(signedIn(ME, two), SHOW, 'Record item 1');
    refusal = (e) => { if (e.kind !== 3369) return null; bad ??= e.id; return e.id === bad ? 'invalid: bad event id' : null; };
    secondSays = 'error: down';
    await hearAndPay();
    await hearAndPay();
    const left = await waits();
    t.equal('one relay says no to a record and the other is down: it waits, and the next one goes out', [left.map((w) => w.signed?.id), records().length, records().some((e) => e.id === bad), asks()], [[bad], 1, false, 2]);

    // The only relay refuses the kind: it is not asked again now, and the row says so.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    refusal = 'blocked: kinds not supported';
    await hearAndPay();
    await hearAndPay();
    t.equal('no relay takes the kind: the second record waits', [asks(), records().length, (await waits()).length], [1, 0, 1]);
    await openRow();
    t.ok('...and the row says so', /your relays refused them.*1 record not sent yet/.test(await rowText()), await rowText());
    await shotRow('row-relays-phone');
  },
  /** relay.onlyboosts.social gets each record too, beside the relays of the list: its answer stops nothing. */
  async onlyboosts(t) {
    const seed = (o = {}) => { const s = signedIn(ME, o); if (!o['bmb:relays']) delete s['bmb:relays']; return s; };
    const id = (list) => list.map((e) => e.id).sort();
    await begin(seed({ [`bmb:wrelays:${ME.npub}`]: JSON.stringify(['wss://relay.onlyboosts.social/', 'wss://relay.wavlake.com']) }), SHOW, 'Record item 1');
    await hearAndPay(); await hearAndPay();
    same(t, 'My feed');
    t.equal('...and the same records went to relay.onlyboosts.social, once each, also when the person lists it', [id(named.onlyboosts), records().length], [id(records()), 2]);
    t.equal('...with no p tag, and no other kind went there', [named.onlyboosts.some((e) => e.tags.some((x) => x[0] === 'p')), named.onlyboosts.every((e) => e.kind === 3369)], [false, true]);
    t.equal('relay.wavlake.com gets none', named.wavlake.length, 0);

    // The site's key is one for all listeners, so its limit (120 an hour) is one for all of them.
    await begin(seed({ [CHOICE_KEY(ME)]: 'site' }), SHOW, 'Record item 1');
    obSays = 'rate-limited: try again later';
    await hearAndPay(); await hearAndPay();
    t.equal('Anonymous, and the limit is reached: each record is on the others, and none waits', [records().length, (await waits()).length, ob.events.size], [2, 0, 0]);
    t.equal('...it was offered each one, signed by the site', [id(named.onlyboosts), named.onlyboosts.every((e) => e.pubkey === SITE.pk)], [id(records()), true]);
    obSays = null;
    await hearAndPay();
    t.equal('...and it gets the next one after the limit', [records().length, ob.events.size], [3, 1]);

  },
  /** It says no, says nothing, or is the only one that answers. */
  async onlyboostsno(t) {
    const seed = (o = {}) => { const s = signedIn(ME, o); if (!o['bmb:relays']) delete s['bmb:relays']; return s; };
    const id = (list) => list.map((e) => e.id).sort();
    // "blocked" can be about ONE show there (its list of excluded ones), and not about the kind.
    await begin(seed(), SHOW, 'Record item 1');
    obSays = 'blocked: excluded from the OnlyBoosts index';
    await hearAndPay();
    obSays = null;
    await hearAndPay();
    t.equal('it blocks one record: that one is on the others, and the next one goes there again', [records().length, (await waits()).length, named.onlyboosts.length, ob.events.size], [2, 0, 2, 1]);

    await begin(seed({ 'e2e:ob': MUTE }), SHOW, 'Record item 1');
    await hearAndPay();
    t.equal('it is silent: nobody waits for it', [records().length, (await waits()).length], [1, 0]);

    await begin(seed(), SHOW, 'Record item 1');
    refusal = 'error: try later';
    await hearAndPay();
    t.equal('it alone took the record: the record waits for the others, signed', [ob.events.size, records().length, (await waits()).map((w) => w.signed?.id)], [1, 0, [...ob.events.keys()]]);
    refusal = null;
    await hide(false); await rest(); await rest();
    t.equal('...and the same event goes out to them later, with one question to the signer', [id(records()), (await waits()).length, asks()], [[...ob.events.keys()], 0, 1]);

    await begin(seed({ 'bmb:relays': JSON.stringify([RELAY]) }), SHOW, 'Record item 1');
    await hearAndPay();
    t.equal('a list that the person wrote by hand is the whole list', [records().length, named.onlyboosts.length], [1, 0]);
  },
  /** The row on the settings page. */
  async row(t) {
    const seed = signedIn(ME); delete seed[CHOICE_KEY(ME)];
    await fresh({ ...seed, 'bmb:stream_receipts': '1' });
    t.ok('the row is on Settings › Nostr', await openRow());
    t.equal('three choices in the table, on None, also with an old yes; and nothing is written down yet', [await options(), await state(), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`)], [['My feed', 'Anonymous', 'None'], 'None', null]);
    const text = await js(`${POSTS}.textContent.replace(/\\s+/g, ' ')`);
    t.ok('it says before a press what a record tells, that it is public for good, and that no timeline has it',
      ['nothing else is posted', 'A choice here also sets streamed sats', 'Posts are public for good', 'Streamed sats say what you heard, when and what you paid', 'a quiet record, not in timelines'].every((w) => text.includes(w)), text);
    const more = await js(`document.querySelector('[data-nostr-more]').textContent.replace(/\\s+/g, ' ')`);
    t.ok('...and "More about what is sent" has all of it, for both signers',
      ['where you heard it (show, episode or playlist)', 'the name on your boosts', 'no name and no key of yours', 'Neither shows in a timeline', 'anyone can look them up'].every((w) => more.includes(w)), more);
    const fits = () => js(`(() => { const d = document.documentElement; return [d.scrollWidth <= d.clientWidth, [...${ROW}.querySelectorAll('button, label')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && b.scrollWidth <= b.clientWidth; })]; })()`);
    t.equal('375 wide: no sideways scroll, and each choice is big enough and whole', await fits(), [true, true]);
    await shotRow('row-none-phone');
    await choose('My feed');
    t.equal('a press chooses it, for this account only, and the old choices stay', [await state(), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`), await js(`localStorage.getItem('${CHOICE_KEY(null)}')`), await js(`localStorage.getItem('bmb:stream_receipts')`)], ['My feed', 'self', null, '1']);
    t.ok('...and the row tells the person of an extension what to allow', /signer asks for kind 3369, choose “always allow”/.test(await rowText()), await rowText());
    await shotRow('row-self-phone');
    await width(1280, 800); await wait(300);
    await shotRow('row-self-desktop');
    await choose('Anonymous');
    t.equal('...Anonymous', [await state(), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`), /kind 3369/.test(await rowText())], ['Anonymous', 'site', false]);
    await shotRow('row-anon-desktop');
    await width(375); await wait(300);
    await shotRow('row-anon-phone');
    await choose('None');
    t.equal('...and None, which is written down as an answer', [await state(), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`)], ['None', 'none']);
    await choose('My feed');
    await tap(`document.querySelector('[data-nostr-reset]')`); await wait(300);
    t.equal('RESET TO DEFAULTS: on None, and as if nothing was ever chosen', [await state(), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`)], ['None', null]);
    // The other states of the row, as pictures and at the same width.
    const looks = async (name, seed, says) => {
      await fresh(seed);
      await openRow();
      const said = await rowText();
      t.ok(`375 wide, ${name}: the row says why, with no sideways scroll`, says.test(said) && await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), said);
      await shotRow(`row-${name}-phone`);
    };
    await looks('no-name', signedIn(ME, { 'bmb:stream_name': 'none' }), /Streamed sats are not posted: the name on streamed payments is “None”/);
    await looks('amber', signedIn(ME, { 'bmb:signer': 'amber', [CHOICE_KEY(ME)]: 'none' }), /can’t go out in your name with Amber/);
    t.equal('...and there is no My feed to press there', [await options(), await js(`!!${choice('My feed')}`)], [['Anonymous', 'None'], false]);
    await looks('amber-self', signedIn(ME, { 'bmb:signer': 'amber' }), /Streamed sats are not posted with Amber: it would open for each payment/);
    await looks('light', signedIn(ME, { 'bmb:theme': 'light' }), /a quiet record/);
    await tap(`document.querySelector('[data-nostr-more] summary')`); await wait(300);
    await js(`document.querySelector('[data-nostr-more]').scrollIntoView({ block: 'center' })`); await wait(200);
    await shot('more-light-phone');
    // Signed out there is no key of one's own.
    const out = signedIn(ME); for (const k of ['bmb:npub', 'bmb:signer']) delete out[k];
    await fresh(out);
    t.ok('signed out the row is there too', await openRow());
    t.equal('...with two choices, on None', [await options(), await state()], [['Anonymous', 'None'], 'None']);
    t.ok('...and it says what is public, of the one that there is', /no name and no key of yours.*It is public for good.*anyone can look it up/.test(await rowText()) && !/My feed|Both/.test(await rowText()), await rowText());
    t.equal('...and it fits, 375 wide', await fits(), [true, true]);
    await js('scrollTo(0, 0)'); await wait(200);
    await shot('signed-out-phone');
    await choose('Anonymous');
    t.equal('...and the answer is the guest\'s, not an account\'s', [await state(), await js(`localStorage.getItem('${CHOICE_KEY(null)}')`), await js(`localStorage.getItem('${CHOICE_KEY(ME)}')`)], ['Anonymous', 'site', 'self']);
    await width(1280, 800); await wait(300);
    await js('scrollTo(0, 0)'); await wait(200);
    await shot('signed-out-desktop');
    await width(375);
    const privacy = async (name, w, h) => {
      await width(w, h);
      await send('Page.navigate', { url: `${APP}/privacy` });
      const P = `[...document.querySelectorAll('p')].find((p) => p.textContent.includes('What I post to Nostr'))`;
      t.ok(`the privacy page names the record, ${w} wide, with no sideways scroll`, await until(`!!${P}`, 10000) && await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
      await js(`${P}?.scrollIntoView({ block: 'center' })`); await wait(400);
      await shot(name);
    };
    await fresh(signedIn(ME));
    await privacy('privacy-phone', 375);
    await privacy('privacy-desktop', 1280, 800);
    await width(375);
  },
};
const ROW = `document.querySelector('[data-choice="streamed"]')`;
// Signed in the choice is a row of the table under "Fine tune", signed out a row of buttons.
const PICKS = `[...(${ROW}?.querySelectorAll('button[aria-pressed], input[type="radio"]') ?? [])].map((b) => ({ is: b.checked ?? b.getAttribute('aria-pressed') === 'true', says: b.getAttribute('aria-label')?.split(': ')[1] ?? b.textContent.trim(), box: b.closest('label') ?? b }))`;
const choice = (label) => `${PICKS}.find((x) => x.says === '${label}')?.box`;
const choose = async (label) => { await tap(choice(label)); await wait(300); };
const openRow = async () => (await goSettings(js, 'nostr')) && (await openFineTune(js)) && until(`!!${ROW}`, 8000);
const rowText = () => js(`(${ROW}?.textContent ?? '').replace(/\\s+/g, ' ')`);
const topText = () => js(`document.querySelector('[data-posts-say]')?.textContent.replace(/\\s+/g, ' ')`);
const options = () => js(`${PICKS}.map((x) => x.says)`);
const state = () => js(`${PICKS}.filter((x) => x.is).map((x) => x.says).join()`);

const t = checker();
for (const name of ONLY) if (!Object.hasOwn(SECTIONS, name)) t.fail(`no section "${name}"`);
for (const [name, run] of Object.entries(SECTIONS)) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  console.log(`\n${name}`);
  const from = Date.now();
  try { await run(t); } catch (e) { t.fail('the section ran to its end', e.stack); }
  console.log(`  (${Math.round((Date.now() - from) / 1000)} s)`);
}
t.equal('no exception in the page', pageErrors, []);
console.log(t.fails ? `\n${t.fails} of ${t.count} stream-record checks FAILED.` : `\nAll ${t.count} stream-record checks passed.`);
host.closeAllConnections();
host.close();
await exit(t.fails ? 1 : 0);
