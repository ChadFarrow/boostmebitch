// The public record of a streamed payment, kind 3369 (docs/value-playback.md): one for each payment
// that settled, with the right song and the right sats, and none for anything else.
//
// Usage (an ALPHA build: only there is the switch):
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010   # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:streamrecord
//   ONLY=songs,fails runs those sections; SHOTS=<folder> saves pictures of the switch
//
// Chad, 2026-12-30: "I want 3369 per auto boost", "covers all the same info as the nip 73 post but
// just quiet", "I don't want these pinging the artist". The first version was switched off on
// 2026-12-11, because a signer asked him out of a background tab.
//
// `check:quietrecord` pins what one record says, `check:stream` its time. This has the wiring: the
// engine, the disk, the signer, the relays, and the choices that stop it.
//
// NO MONEY AND NO PUBLIC RELAY: the wallet is a WebLN stand-in that writes each keysend down, the
// signer is a key made for this run, and both relays are on this machine. NO WAIT: the page has a
// clock that a skip moves, and the sound follows it (`SOUND` of e2e:streamboth).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, verifyEvent } from 'nostr-tools';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';
import { REST_MS } from './page-clock.mjs';
import { goSettings, leaveSettings } from './settings-nav.mjs';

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
let refusal = null;
let offered = 0;
const relay = createRelay({ port: 0, log: null, refuse: () => refusal });
const second = createRelay({ port: 0, log: null, refuse: (e) => { if (e.kind !== 3369) return null; offered += 1; return secondSays; } });
let secondSays = null;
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
const listed = (windows) => windows.map(({ value: _, feedMedium: __, ...w }) => w);
const EPISODES = [item(SHOW, 0, 'Record item 0', { valueTimeSplits: listed(SONGS) }), item(SHOW, 1, 'Record item 1'), item(SHOW, 2, 'Record item 2', { valueTimeSplits: listed(UNKNOWN) })];
const TRACKS = [item(ALBUM, 5, 'Record song 5')];
const ROWS = [item({ id: 901011, podcastGuid: uuid(31), value: pays(['Track', 41]) }, 7, 'Record track 7')];
const MEMBERS = [item(SECRET, 8, 'Members item 8', { valueTimeSplits: listed(SONGS) })];
/** Rows of the queue as a download leaves them (`dbRowToEpisode`): no feed id, with the public show's guid. */
const asCopy = (e) => ({ episode: { ...e, feedId: 0, value: undefined }, podcast: { id: 0, podcastGuid: SHOW.podcastGuid, title: 'Record Show, for members' } });
const COPIES = [item(SHOW, 9, 'Copy item 9', { valueTimeSplits: listed(SONGS) }), { ...item(SHOW, 1, 'Copy item 1, for members'), id: 99799 }].map(asCopy);
const ALL = [...EPISODES, ...TRACKS, ...ROWS, ...MEMBERS];

const chrome = await launchChrome({
  name: `streamrecord-${ONLY.join('-').slice(0, 20) || 'all'}`, autoplay: true, clock: true,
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
      '/api/value-splits': { splits: ep === EPISODES[0] || ep === MEMBERS[0] || copy ? SONGS : ep === EPISODES[2] ? UNKNOWN : [] },
      '/api/remote-item': { artist: `Artist of ${[...SONGS, ...UNKNOWN].find((s) => q.includes(s.remoteItem.itemGuid))?.title ?? 'Track'}` },
      '/api/item-value': { read: true, value: (copy ? SHOW : ep)?.value ?? null, valueTimeSplits: copy ? listed(SONGS) : ep?.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, '/api/live-status': { ok: true, items: [] },
      '/api/playlist': { podcast: LIST, episodes: ROWS, total: 1, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null },
    };
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${SEEN_WHATS_NEW}
  ${PICK_WEBLN}
  ${SOUND}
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
const SWITCH_KEY = (who) => `bmb:nostr_send:streamed:${who.npub}`;
const signedIn = (who, o = {}) => ({
  'bmb:npub': who.npub, 'bmb:signer': 'nip07', 'bmb:relays': JSON.stringify([RELAY]), [`bmb:sender_name:${who.npub}`]: 'E2E Listener',
  'bmb:share_nostr': '1', 'bmb:share_nostr_as': 'self', 'bmb:stream_name': 'name', [SWITCH_KEY(who)]: '1',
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
  legs.length = 0; asked.length = 0; signerOf = ME; signerSays = 'yes'; refusal = null; secondSays = null; offered = 0;
  relay.events.clear(); second.events.clear();
  await send('Page.navigate', { url: `${APP}/llms.txt` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, v); return 1; })()`);
  await open(of);
}
const begin = async (seed, of, title) => { await fresh(seed, of); await row(title); if (!(await plays())) throw new Error(`${title} does not play`); await wait(400); };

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
      ['the switch is off (as it is at the start)', { [SWITCH_KEY(ME)]: undefined }],
      ['an old yes to the parked receipts', { [SWITCH_KEY(ME)]: undefined, 'bmb:stream_receipts': '1', 'bmb:stream_summaries': '1' }],
      ['streamed payments are Anonymous', { 'bmb:stream_name': 'anonymous' }],
      ['streamed payments have no name (None)', { 'bmb:stream_name': 'none' }],
      ['boosts are on "Don\'t post"', { 'bmb:share_nostr': '0' }],
      ['boosts are on Anonymous', { 'bmb:share_nostr_as': 'site' }],
      ['nobody is signed in', { 'bmb:npub': undefined, 'bmb:signer': undefined }],
    ];
    for (const [what, o] of cases) {
      const seed = Object.fromEntries(Object.entries(signedIn(ME, o)).filter(([, v]) => v !== undefined));
      await begin(seed, SHOW, 'Record item 1');
      await hearAndPay();
      t.equal(`${what}: the sats go out, with no record and no question`, [payments().length > 0, records().length, asks(), (await waits()).length], [true, 0, 0, 0]);
    }
    // A feed that was opened by its own address can hold the listener's key in that address.
    await begin(signedIn(ME), SECRET, 'Members item 8');
    await skip(97_000);
    await hearAndPay(4);
    const all = records();
    t.ok('a private feed is paid and gets no record, but a song in it does', payments().length > all.length && all.length > 0, `${payments().length} payments, ${all.length} records`);
    t.equal('...which says nothing of where it was heard', [all.every((e) => ids(e)[0].startsWith(`guid:${uuid(21)}`) || ids(e)[0].startsWith(`guid:${uuid(22)}`)), /Members|key-abc|item 8/.test(JSON.stringify(all)), JSON.stringify(all).includes(SECRET.podcastGuid)], [true, false, false]);

    // The same out of a download: the copy cannot say that its feed was private.
    const fromQueue = async (n) => {
      await fresh(signedIn(ME, { [`bmb:listen_queue:${ME.npub}`]: JSON.stringify([COPIES[n]]) }));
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
    const seen = records();
    t.ok('after time as Anonymous the records come back', seen.length > 0, `${payments().length} payments`);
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
  /** One no is a no for all that wait, until the person turns the switch on again. */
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
    t.ok('the switch says so', /your signer said no/.test(await rowText()), await rowText());
    await shotRow('row-no-phone');
    await tap(TOGGLE); await wait(200); await tap(TOGGLE); await wait(200);
    await leaveSettings(js);
    await hearAndPay();
    await hearAndPay();
    t.ok('off and on again: the next payment has its record', records().length > 0, `${asks()} asked`);

    await begin(signedIn(ME), SHOW, 'Record item 1');
    signerSays = 'silent';
    await hearAndPay();
    t.equal('a signer that says nothing was asked once', asks(), 1);
    await skip(66_000); await rest();
    await hearAndPay();
    t.equal('...and is not asked again in this session: later records wait', [asks(), records().length, (await waits()).length > 0], [1, 0, true]);
    await openRow();
    t.ok('...and the row says it, with how many wait', /did not answer.*[1-9] not sent yet/.test(await rowText()), await rowText());
    await shotRow('row-silent-phone');
    signerSays = 'yes';
    await open(SHOW);
    await skip(3000); await rest();
    t.equal('...until the app is opened again', [records().length > 0, (await waits()).length], [true, 0]);

    // The signer holds another account now.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    signerOf = OTHER;
    await hearAndPay();
    await hearAndPay();
    t.equal('a signer that answers with another account: no record, and it is asked once', [asks(), records().length, second.events.size], [1, 0, 0]);
    await openRow();
    t.ok('...and the switch says what is wrong', /answered with another account/.test(await rowText()), await rowText());
    await shotRow('row-other-phone');
    signerOf = ME;

    // The switch goes off with records that wait.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    await hide(true);
    await hearAndPay();
    t.ok('a record waits', (await waits()).length > 0);
    await openRow();
    await tap(TOGGLE); await wait(300);
    t.equal('the switch goes off: it is deleted, and nobody was asked', [(await waits()).length, asks(), records().length], [0, 0, 0]);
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

    // The only relay refuses the kind: it is not asked again now, and the row says so.
    await begin(signedIn(ME), SHOW, 'Record item 1');
    refusal = 'blocked: kinds not supported';
    await hearAndPay();
    await hearAndPay();
    t.equal('no relay takes the kind: the second record waits', [asks(), records().length, (await waits()).length], [1, 0, 1]);
    await openRow();
    t.ok('...and the row says so', /Your relays refused these records.*1 not sent yet/.test(await rowText()), await rowText());
    await shotRow('row-relays-phone');
  },
  /** The switch on the settings page. */
  async row(t) {
    const seed = signedIn(ME); delete seed[SWITCH_KEY(ME)];
    await fresh({ ...seed, 'bmb:stream_receipts': '1' });
    t.ok('the switch is on Settings › Nostr', await openRow());
    t.equal('...off, also with an old yes to the parked receipts', await state(), 'false');
    const text = await rowText();
    t.ok('it says before the press that the record is public, for good, what it shows, and that no timeline has it',
      ['public', 'for good', 'does not show in your timeline', 'anyone can look up', 'what you listened to', 'what you paid', '“always allow” there for kind 3369'].every((w) => text.includes(w)), text);
    const fits = () => js(`(() => { const r = ${TOGGLE}.getBoundingClientRect(); const d = document.documentElement; return [d.scrollWidth <= d.clientWidth, r.width >= 24 && r.height >= 24]; })()`);
    t.equal('375 wide: no sideways scroll, and the switch is big enough', await fits(), [true, true]);
    await js(`${ROW}.scrollIntoView({ block: 'center' })`); await wait(200);
    await shot('row-off-phone');
    await tap(TOGGLE); await wait(200);
    t.equal('a press turns it on, for this account only, and the old choice stays', [await state(), await js(`localStorage.getItem('${SWITCH_KEY(ME)}')`), await js(`localStorage.getItem('bmb:stream_receipts')`)], ['true', '1', '1']);
    await shot('row-on-phone');
    const nostr = (label) => tap(`[...document.querySelectorAll('[data-menu-screen="posting"] button[aria-pressed]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
    await nostr('Anonymous'); await wait(200);
    t.ok('boosts on Anonymous: the row says that nothing goes out', /Nothing goes out, and nothing is kept for later.*Anonymous/.test(await rowText()), await rowText());
    await shot('row-held-phone');
    await nostr('My feed'); await wait(200);
    await width(1280, 800); await wait(300);
    await js(`${ROW}.scrollIntoView({ block: 'center' })`); await wait(200);
    await shot('row-on-desktop');
    await width(375);
    await tap(TOGGLE); await wait(200);
    t.equal('...and off again', await state(), 'false');
    // The other states of the row, as pictures and at the same width.
    const looks = async (name, seed, says) => {
      await fresh(seed);
      await openRow();
      const said = await rowText();
      t.ok(`375 wide, ${name}: the row says why, with no sideways scroll`, says.test(said) && await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), said);
      await shotRow(`row-${name}-phone`);
    };
    await looks('dont-post', signedIn(ME, { 'bmb:share_nostr': '0' }), /Nothing goes out.*Don’t post/);
    await looks('name', signedIn(ME, { 'bmb:stream_name': 'anonymous' }), /Nothing goes out.*My name/);
    await looks('amber', signedIn(ME, { 'bmb:signer': 'amber' }), /No public record with Amber.*Your sats still stream/);
    await looks('light', signedIn(ME, { 'bmb:theme': 'light' }), /public record/);
    await tap(`document.querySelector('[data-nostr-more] summary')`); await wait(300);
    await js(`document.querySelector('[data-nostr-more]').scrollIntoView({ block: 'center' })`); await wait(200);
    await shot('more-light-phone');
    const privacy = async (name, w, h) => {
      await width(w, h);
      await send('Page.navigate', { url: `${APP}/privacy` });
      const P = `[...document.querySelectorAll('p')].find((p) => p.textContent.includes('When I stream sats'))`;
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
const ROW = `document.querySelector('[data-nostr-send="streamed"]')`;
const TOGGLE = `(${ROW}?.matches('button,[role="switch"]') ? ${ROW} : ${ROW}?.querySelector('[role="switch"], button'))`;
const openRow = async () => (await goSettings(js, 'nostr')) && until(`!!${ROW}`, 8000);
const rowText = () => js(`(${ROW}?.textContent ?? '').replace(/\\s+/g, ' ')`);
const state = () => js(`${TOGGLE}?.getAttribute('aria-checked') ?? null`);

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
