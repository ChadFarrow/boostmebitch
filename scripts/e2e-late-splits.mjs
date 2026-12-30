// A podcaster corrects an episode's song windows and its chapters file AFTER listeners have
// read them (docs/feeds.md, "A late correction"). How soon does the correction reach a
// listener, and whom do a boost and a streamed sat pay meanwhile?
//
//   npm run build && npm run e2e:latesplits     # --headed to watch
//   ONLY=open390,late runs those sections, REPEAT=5 each of them five times; SIDE=1 runs
//   them one after the other (default: 5 at a time, in ONE browser, each with its own show,
//   clock, storage and wallet); SHOTS=<folder> with ONLY=boostopen390,boostopen1280 saves pictures
//
// Chad, 2026-12-26: "I forgot to add new chapters/VTS for tracks for newest DV ep before i
// pinged apps. So i did add them, but i podpinged but bmb still shows wrong vts for me."
//
// `check:latefix` pins the pure rules. This drives the wiring in the real production build,
// with no network, through FOUR layers that can each keep an old answer:
//   - the feed host and Podcast Index: a preload in the server answers for both, from files
//     that this script rewrites, and refuses every other host;
//   - the server's own feed cache (`rssXmlCache`);
//   - THE CDN: a small proxy here that does what Vercel's does with `s-maxage`,
//     `stale-while-revalidate` and `stale-if-error`. `next start` alone has none, and the
//     cause was in this layer, so a test without it passes on the broken code;
//   - the page.
// All of them read a MOVABLE clock, so "two hours later" costs no time. The browser's own
// HTTP cache keeps real time, so the proxy hands it a short `max-age` as one second, and the
// page's 30 s timer runs every 1.5 s.
//
// No money: the wallet is a WebLN stand-in that records each keysend and pays nothing.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { windowsKey } from '../lib/util.ts';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 4010);
const CDN_PORT = Number(process.env.E2E_CDN_PORT ?? 4011);
const APP = `http://127.0.0.1:${CDN_PORT}`;
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const SIDE = Number(process.env.SIDE ?? 5);
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-latesplits-'));
const file = (n) => join(dir, n);
const MIN = 60_000;
const sections = [];
const section = (name, title, run) => { if (!ONLY.length || ONLY.includes(name)) for (let i = 0; i < Number(process.env.REPEAT ?? 1); i++) sections.push({ name, title, run }); };

// ---- the shows and their songs: one show, with its own albums and hosts, per section -----
const w = (song, at, len) => ({ song, at, len });
const FIRST = [w('A', 10, 290), w('B', 310, 290)];
/** The correction: another song in the first window, the second one moved, a third one added. */
const FIXED = [w('C', 10, 290), w('B', 330, 290), w('D', 700, 200)];
const chaptersOf = (name) => ({ version: '1.2.0', chapters: [{ startTime: 0, title: `${name} intro` }, { startTime: 10, title: `${name} first song` }, { startTime: 310, title: `${name} second song` }] });
const valueBlock = (name, address) => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${name}" type="node" address="${address}" split="100"/>`;
const rss = (o) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${o.title}</title><podcast:guid>${o.guid}</podcast:guid><itunes:author>${o.author}</itunes:author><podcast:medium>${o.medium}</podcast:medium>${o.value ?? ''}${o.items.join('')}</channel></rss>`;

const worlds = [];
/** Writes what the hosts and Podcast Index answer now: every show at once. */
function writeWorld() {
  const all = { docs: {}, piFeeds: [], piEpisodes: [], down: [] };
  for (const s of worlds) {
    if (!s.now) continue;
    Object.assign(all.docs, s.now.docs);
    all.piFeeds.push(...s.now.piFeeds);
    all.piEpisodes.push(...s.now.piEpisodes);
    all.down.push(...s.downHosts);
  }
  writeFileSync(file('world.tmp'), JSON.stringify(all));
  renameSync(file('world.tmp'), file('world.json'));
}

let serverSkew = 0;
/** One section's show: its feed, its one episode, its clock, and how its hosts were read. */
function makeShow() {
  const k = worlds.length + 1;
  const kk = String(k).padStart(2, '0');
  const S = {
    k, id: 900100 + k * 10, guid: `cccccccc-0000-4000-8000-0000000000${kk}`, node: `02${kk.repeat(31)}00`,
    host: `show${kk}.e2e.example`, episodeId: 930000 + k, ep: `late-episode-${kk}`, skewMs: 0, now: null, downHosts: [], answers: [],
  };
  S.songs = Object.fromEntries(['A', 'B', 'C', 'D'].map((key, i) => [key, {
    key, title: `Song ${key}`, artist: `Artist ${key}`, node: `02${kk.repeat(31)}0${i + 1}`, feedId: S.id + i + 1,
    feed: `dddddddd-0000-4000-8000-0000000${kk}00${i + 1}`, item: `song-${kk}-${key}`, host: `album${kk}${key.toLowerCase()}.e2e.example`,
  }]));
  S.chaptersUrl = `https://${S.host}/chapters.json`;
  const published = Math.floor(Date.now() / 1000) - 10 * 3600;
  /** The feed as it is from now on. */
  S.publish = (windows, { chapters = 'Old', chaptersTag = true, chaptersInIndex = true, showPays = false } = {}) => {
    const splits = windows.map(({ song, at, len }) => `<podcast:valueTimeSplit startTime="${at}" duration="${len}" remotePercentage="90"><podcast:remoteItem feedGuid="${S.songs[song].feed}" itemGuid="${S.songs[song].item}"/></podcast:valueTimeSplit>`).join('');
    const item = `<item><guid isPermaLink="false">${S.ep}</guid><title>Late Episode</title><pubDate>${new Date(published * 1000).toUTCString()}</pubDate><itunes:duration>1200</itunes:duration>`
      + `<enclosure url="https://media.e2e.example/${S.ep}.wav" type="audio/wav" length="9600044"/>${chaptersTag ? `<podcast:chapters url="${S.chaptersUrl}" type="application/json+chapters"/>` : ''}`
      + `${valueBlock('Late Show', S.node)}${splits}</podcast:value></item>`;
    const songs = Object.values(S.songs);
    const feed = (id, guid, title, author, medium, host) => ({ id, podcastGuid: guid, title, author, medium, url: `https://${host}/feed.xml`, image: '', artwork: '', dead: 0, lastHttpStatus: 200, episodeCount: 1 });
    S.now = {
      docs: {
        [`${S.host}/feed.xml`]: rss({ title: 'Late Show', guid: S.guid, author: 'Late Host', medium: 'podcast', value: showPays ? `${valueBlock('Late Show', S.node)}</podcast:value>` : '', items: [item] }),
        [`${S.host}/chapters.json`]: JSON.stringify(chaptersOf(chapters)),
        ...Object.fromEntries(songs.map((s) => [`${s.host}/feed.xml`, rss({
          title: `Album ${s.key}`, guid: s.feed, author: s.artist, medium: 'music',
          items: [`<item><guid isPermaLink="false">${s.item}</guid><title>${s.title}</title><itunes:duration>280</itunes:duration><enclosure url="https://media.e2e.example/${s.item}.wav" type="audio/wav" length="1"/>${valueBlock(s.artist, s.node)}</podcast:value></item>`],
        })])),
      },
      piFeeds: [feed(S.id, S.guid, 'Late Show', 'Late Host', 'podcast', S.host), ...songs.map((s) => feed(s.feedId, s.feed, `Album ${s.key}`, s.artist, 'music', s.host))],
      piEpisodes: [
        { id: S.episodeId, guid: S.ep, title: 'Late Episode', feedId: S.id, feedTitle: 'Late Show', podcastGuid: S.guid, duration: 1200, datePublished: published, enclosureUrl: `https://media.e2e.example/${S.ep}.wav`, enclosureType: 'audio/wav', ...(chaptersInIndex ? { chaptersUrl: S.chaptersUrl } : {}) },
        ...songs.map((s, i) => ({ id: 940000 + k * 10 + i, guid: s.item, title: s.title, feedId: s.feedId, feedTitle: `Album ${s.key}`, podcastGuid: s.feed, duration: 280, datePublished: published, image: `https://art.e2e.example/${s.key}.png`, enclosureUrl: `https://media.e2e.example/${s.item}.wav` })),
      ],
    };
    writeWorld();
  };
  /** What a page that holds these windows writes in its addresses. */
  S.key = (windows) => windowsKey(windows.map(({ song, at, len }) => ({ startTime: at, duration: len, remotePercentage: 90, remoteItem: { feedGuid: S.songs[song].feed, itemGuid: S.songs[song].item } })));
  S.correct = (windows = FIXED, more = {}) => S.publish(windows, { chapters: 'New', ...more });
  /** The show's host and its songs' hosts stop to answer. */
  S.down = () => { S.downHosts = [S.host, ...Object.values(S.songs).map((s) => s.host)]; writeWorld(); };
  /** This show's clock goes on at the CDN, and the one server's with it. */
  S.clock = async (ms) => {
    S.skewMs += ms;
    serverSkew += ms;
    writeFileSync(file('skew.json'), String(serverSkew));
    await wait(60);
  };
  /** How often its feed and its chapters file were read since `mark`. */
  S.reads = (mark = 0) => {
    const l = calls().slice(mark);
    return { feed: l.filter((c) => c === `${S.host} /feed.xml`).length, chapters: l.filter((c) => c === `${S.host} /chapters.json`).length };
  };
  const tokens = [S.guid, S.ep, S.host, `d=${S.id}`, `Id=${S.id}`];
  S.owns = (path) => { const p = decodeURIComponent(path); return tokens.some((x) => p.includes(x)); };
  worlds.push(S);
  return S;
}

// ---- the server's side: Podcast Index and every host, out of one file -----------------
writeWorld();
writeFileSync(file('skew.json'), '0');
writeFileSync(file('calls.log'), '');
writeFileSync(file('preload.cjs'), `
const fs = require('node:fs');
const dns = require('node:dns/promises');
const read = (n) => JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + '/' + n, 'utf8'));
const now = Date.now.bind(Date);
let at = 0, last = 0;
function skew() { const n = now(); if (n - at > 20) { at = n; try { last = read('skew.json'); } catch {} } return last; }
Date.now = () => now() + skew();
const fake = (h) => h.endsWith('.e2e.example');
const lookup = dns.lookup;
dns.lookup = async (h, o) => (fake(h) ? (o && o.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }) : lookup(h, o));
require('node:module').syncBuiltinESMExports();
const answer = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  fs.appendFileSync(${JSON.stringify(dir)} + '/calls.log', u.hostname + ' ' + u.pathname + '\\n');
  const world = read('world.json');
  if (fake(u.hostname)) {
    if (world.down.includes(u.hostname)) return new Response('', { status: 503 });
    const doc = world.docs[u.hostname + u.pathname];
    return doc ? new Response(doc, { headers: { 'content-type': u.pathname.endsWith('.json') ? 'application/json' : 'application/rss+xml' } }) : new Response('', { status: 404 });
  }
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const path = u.pathname.replace('/api/1.0', '');
  const q = (n) => u.searchParams.get(n);
  if (path === '/podcasts/byguid') return answer({ status: 'true', feed: world.piFeeds.find((f) => f.podcastGuid === q('guid')) ?? [] });
  if (path === '/podcasts/byfeedid') return answer({ feed: world.piFeeds.find((f) => String(f.id) === q('id')) ?? [] });
  if (path === '/episodes/byfeedid') return answer({ items: world.piEpisodes.filter((e) => q('id').split(',').includes(String(e.feedId))) });
  if (path === '/episodes/byguid') {
    const e = world.piEpisodes.find((x) => x.guid === q('guid') && (x.podcastGuid === q('podcastguid') || String(x.feedId) === q('feedid')));
    return e ? answer({ episode: e }) : answer({ status: 'false' }, 400);
  }
  return answer({});
};
`);
const calls = () => readFileSync(file('calls.log'), 'utf8').split('\n').filter(Boolean);

// ---- the CDN ------------------------------------------------------------------------
const shelf = new Map();
const age = (cc, name) => Number(new RegExp(`(?:^|[ ,])${name}=(\\d+)`).exec(cc ?? '')?.[1] ?? 0);
async function throughCdn(path, headers) {
  const show = worlds.find((s) => s.owns(path));
  const now = () => Date.now() + (show?.skewMs ?? 0);
  const origin = async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { headers });
    const a = { status: r.status, cc: r.headers.get('cache-control') ?? '', type: r.headers.get('content-type') ?? '', body: Buffer.from(await r.arrayBuffer()), at: now() };
    if (show && a.status === 200 && age(a.cc, 's-maxage') > 0 && !/no-store/.test(a.cc)) shelf.set(path, a);
    return a;
  };
  const hit = shelf.get(path);
  const old = hit ? (now() - hit.at) / 1000 : Infinity;
  const fresh = age(hit?.cc, 's-maxage');
  let a;
  if (hit && old < fresh) a = { ...hit, how: 'HIT' };
  else if (hit && old < fresh + age(hit.cc, 'stale-while-revalidate')) {
    void origin().catch(() => {});
    a = { ...hit, how: 'STALE' };
  } else {
    a = { ...await origin(), how: 'MISS' };
    if (a.status >= 500 && hit && old < fresh + age(hit.cc, 'stale-if-error')) a = { ...hit, how: 'STALE-ERROR' };
  }
  show?.answers.push({ path, how: a.how, status: a.status, cc: a.cc });
  return a;
}
const wav = (seconds) => {
  const len = 8000 * seconds;
  const b = Buffer.alloc(44 + len, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + len, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(len, 40);
  return b;
};
const AUDIO = wav(1200);
/** One episode of silence, with ranges, for the player and for a download. */
function sendAudio(req, res) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = range ? Number(range[1]) : 0;
  const to = Math.min(range?.[2] ? Number(range[2]) : AUDIO.length - 1, AUDIO.length - 1);
  res.writeHead(range ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${AUDIO.length}` } : {}) });
  res.end(req.method === 'HEAD' ? undefined : AUDIO.subarray(from, to + 1));
}
const cdn = createServer((req, res) => {
  const path = req.url;
  if (path === '/__media.wav') { sendAudio(req, res); return; }
  if (req.method === 'GET' && path.startsWith('/api/')) {
    const headers = { ...req.headers };
    for (const h of ['host', 'connection', 'accept-encoding', 'if-none-match']) delete headers[h];
    // Each show has listeners of its own, so each has its own rate limit.
    const show = worlds.find((s) => s.owns(path));
    if (show) headers['x-forwarded-for'] = headers['x-real-ip'] = `10.0.0.${show.k}`;
    throughCdn(path, headers).then((a) => {
      // Vercel takes its own directives out. The browser's cache keeps real time, so a short age is one second here.
      const maxAge = age(a.cc, 'max-age');
      const cc = /no-store/.test(a.cc) ? 'no-store' : `public, max-age=${maxAge > 300 ? maxAge : Math.min(maxAge, 1)}`;
      res.writeHead(a.status, { 'content-type': a.type, 'cache-control': cc, 'x-e2e-cdn': a.how, 'x-e2e-cc': a.cc, 'content-length': a.body.length });
      res.end(a.body);
    }).catch(() => { res.writeHead(502); res.end(); });
    return;
  }
  const up = httpRequest({ host: '127.0.0.1', port: PORT, path, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${PORT}` } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
});

let server = null;
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
await new Promise((r) => cdn.listen(CDN_PORT, '127.0.0.1', r));
server = spawn('node_modules/.bin/next', ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
  env: testServerEnv({
    ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${file('preload.cjs')}`.trim(),
    PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '',
  }),
  stdio: process.env.DEBUG ? 'inherit' : 'ignore',
});
for (let i = 0; ; i++) {
  if (await fetch(`http://127.0.0.1:${PORT}/robots.txt`).then(() => true).catch(() => false)) break;
  if (i > 150) throw new Error('next start did not come up');
  await wait(100);
}

// ---- the server and the CDN, with no page -----------------------------------------------
const songsOf = (list) => (list ?? []).map((s) => s.remoteItem.itemGuid.slice(-1)).join('');
const ADDRESSES = [
  ['/api/feed', (S) => `/api/feed?id=${S.id}`, (b) => songsOf(b?.episodes?.[0]?.valueTimeSplits) === 'CBD'],
  ['/api/item-value', (S) => `/api/item-value?feedGuid=${S.guid}&itemGuid=${S.ep}`, (b) => songsOf(b?.valueTimeSplits) === 'CBD'],
  ['/api/item-value, as the player looks for a correction', (S) => `/api/item-value?feedId=${S.id}&itemGuid=${S.ep}&w=${S.key(FIRST)}`, (b) => songsOf(b?.valueTimeSplits) === 'CBD'],
  ['/api/value-splits, as an older build asks', (S) => `/api/value-splits?feedId=${S.id}&episodeId=${S.episodeId}`, (b) => songsOf(b?.splits) === 'CBD'],
  ['/api/chapters', (S) => `/api/chapters?url=${encodeURIComponent(S.chaptersUrl)}`, (b) => b?.chapters?.[0]?.title === 'New intro'],
];
section('api', 'How long each address can answer with the old windows', async (t) => {
  const N = makeShow();
  N.publish(FIRST);
  const windowsFor = async (w) => { const r = await fetch(`${APP}/api/value-splits?feedId=${N.id}&episodeId=${N.episodeId}&w=${N.key(w)}`); return [songsOf((await r.json()).splits), /no-store/.test(r.headers.get('x-e2e-cc'))]; };
  t.equal('a page with the first windows gets those songs, and the CDN may keep them', await windowsFor(FIRST), ['AB', false]);
  N.correct();
  await N.clock(10_000);
  t.equal('a page that knows the new windows gets the new songs at once, though our server read the feed 10 seconds ago', await windowsFor(FIXED), ['CBD', false]);
  t.equal('a page with yet other windows gets the new songs too, and nothing keeps that answer', await windowsFor([w('D', 5, 5)]), ['CBD', true]);

  await Promise.all(ADDRESSES.map(async ([name, path, isNew]) => {
    const ask = async (S) => { const r = await fetch(`${APP}${path(S)}`); return { how: r.headers.get('x-e2e-cdn'), cc: r.headers.get('x-e2e-cc'), body: await r.json().catch(() => null) }; };
    const S = makeShow();
    S.publish(FIRST);
    await ask(S);
    S.correct();
    let m = 0;
    for (; m < 26 * 60;) {
      const step = m < 30 ? 1 : 30;
      m += step;
      await S.clock(step * MIN);
      if (isNew((await ask(S)).body)) break;
    }
    t.ok(`${name}: the correction is there after ${m} min (limit 16)`, m <= 16);
    // Nobody asks for 20 hours: the first listener after that still gets what `stale-while-revalidate` allows.
    const Q = makeShow();
    Q.publish(FIRST);
    await ask(Q);
    Q.correct();
    await Q.clock(20 * 60 * MIN);
    const first = await ask(Q);
    t.ok(`${name}: the first one to ask after 20 hours gets the new answer (CDN: ${first.how}, header: ${first.cc})`, isNew(first.body));
  }));
});

// ---- the page ------------------------------------------------------------------------
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const pageErrors = [];
let chrome = null;

const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
const BAR_BUTTON = (label) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => b.getAttribute('aria-label') === '${label}')`;
const OPEN_PLAYER = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^Open fullscreen player/.test(b.getAttribute('aria-label') ?? ''))`;
const AU = `document.querySelector('${MINI_BAR} audio, audio')`;
const FULL = `document.querySelector('[data-fullscreen-player]')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].find((d) => d.querySelector('input[inputmode="numeric"], input[type="number"]'))`;
const SEND = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
const ROW = `(${FULL}?.querySelector('[data-splits-row] button')?.innerText ?? '')`;
const songOnScreen = (k) => `${ROW}.includes('Song ${k}')`;

/** One listener with an empty browser: a tab, its storage and its wallet. */
async function listener(t, S, px = 390) {
  const space = await chrome.openSpace();
  const page = await space.openTab();
  t.close = space.close;
  // A call that is under way while the tab changes its process can stay without an answer, so none waits for ever.
  const answered = (call, what, ms = 8000) => {
    let timer = null;
    const late = new Promise((r) => { timer = setTimeout(() => { console.log(`  (no answer from the browser: ${what.slice(0, 120)})`); r(); }, ms); });
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  };
  const send = (method, params) => answered(page.send(method, params), `${method} ${params?.url ?? ''}`, 20000);
  const js = (x) => answered(page.js(x), x);
  const tap = async (x) => (await answered(page.tap(x), x)) === true;
  const until = async (x, ms = 20000, step = 250) => { for (const end = Date.now() + ms; Date.now() < end; await wait(step)) if (await js(x)) return true; return false; };
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') { pageErrors.push(`${S.host} ${m.params.exceptionDetails?.url ?? ''} ${(m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)}`); return; }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const reply = (responseCode, headers, body) => send('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: Object.entries({ 'access-control-allow-origin': '*', ...headers }).map(([name, value]) => ({ name, value })), body }).catch(() => {});
    if (u.pathname === '/api/audio-probe') { await reply(200, { 'content-type': 'application/json' }, Buffer.from('{"status":206}').toString('base64')); return; }
    if (u.hostname === 'media.e2e.example' || u.pathname.startsWith('/api/audio')) {
      // From the proxy, never as a body in this call: megabytes of audio through CDP for five tabs hang the browser process.
      await send('Fetch.continueRequest', { requestId, url: `${APP}/__media.wav` }).catch(() => {});
      return;
    }
    if (u.hostname === 'art.e2e.example' || u.pathname === '/api/art') { await reply(200, { 'content-type': 'image/png' }, PIXEL); return; }
    await reply(503, { 'content-type': 'application/json' }, Buffer.from('{"error":"e2e: refused"}').toString('base64'));
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => {
      const real = Date.now.bind(Date);
      Date.now = () => { let s = 0; try { s = Number(localStorage.getItem('e2e:skew') ?? 0); } catch {} return real() + s; };
      const every = window.setInterval.bind(window);
      window.setInterval = (f, ms, ...a) => every((...x) => { if (!window.__asleep) f(...x); }, ms === 30000 ? 1500 : ms, ...a);
    })();
    window.__legs = [];
    ${PICK_WEBLN}
    ${SEEN_WHATS_NEW}
    window.webln = {
      enable: async () => {}, isEnabled: async () => true,
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
      getBalance: async () => ({ balance: 1000000 }),
      keysend: async (a) => { if (window.__slowMs) await new Promise((r) => setTimeout(r, window.__slowMs)); window.__legs.push({ to: a.destination, sats: Number(a.amount), b: JSON.parse((a.customRecords || {})['7629169'] ?? 'null') }); return { preimage: '00'.repeat(32) }; },
      sendPayment: async () => { throw new Error('e2e: keysend only'); },
      makeInvoice: async () => { throw new Error('e2e: keysend only'); },
    };` });
  await send('Fetch.enable', { patterns: ['*://media.e2e.example/*', '*/api/art*', '*/api/audio*', '*://art.e2e.example/*', '*/api/nostr/*', '*/api/lightning/*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: px, height: px < 700 ? 844 : 900, deviceScaleFactor: 1, mobile: px < 700 });

  const L = { send, js, until, tap };
  /** The clocks of the CDN, the server and the page go on. */
  L.later = async (ms) => { await S.clock(ms); await js(`localStorage.setItem('e2e:skew', '${S.skewMs}')`); };
  /** For the review gate: SHOTS=<folder> saves what a person sees. */
  L.shot = async (name) => {
    if (!process.env.SHOTS) return;
    const { result } = await send('Page.captureScreenshot', { format: 'png' }) ?? {};
    if (result?.data) writeFileSync(join(process.env.SHOTS, `${name}-${px < 700 ? 'phone' : 'desktop'}.png`), Buffer.from(result.data, 'base64'));
  };
  L.openEpisode = async () => {
    await send('Page.navigate', { url: `${APP}/?podcast=${S.guid}&episode=${S.ep}` });
    if (!await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 30000)) throw new Error('the episode page did not open');
  };
  L.start = async () => {
    await send('Page.navigate', { url: `${APP}/llms.txt` });
    await until('document.readyState === "complete"');
    await js(`(() => { localStorage.clear(); sessionStorage.clear();
      for (const [k, v] of Object.entries({ 'e2e:skew': '${S.skewMs}', 'bmb:rail_pref': 'webln', 'bmb:stream_on': '1', 'bmb:stream_rate': '1000', 'bmb:share_nostr': '0' })) localStorage.setItem(k, v); return 1; })()`);
    await L.openEpisode();
  };
  /** The fullscreen player, where the splits row is. */
  L.expand = async () => { if (!(await js(`!!${FULL}?.querySelector('[data-splits-row]')`))) await tap(OPEN_PLAYER); return until(`!!${FULL}?.querySelector('[data-splits-row]')`, 10000, 100); };
  L.seek = async (sec) => { await js(`(() => { ${AU}.currentTime = ${sec}; return 1; })()`); await until(`Math.abs(${AU}.currentTime - ${sec}) < 3`, 5000, 100); await wait(600); };
  L.ready = () => until(`(() => { const a = ${AU}; return !!a && a.readyState >= 1 && a.duration > 100; })()`, 20000, 100);
  L.playAt = async (sec) => { await until(`!!(${PLAY})`, 20000); await tap(PLAY); await L.ready(); await L.seek(sec); await L.expand(); };
  L.pause = async () => { await tap(BAR_BUTTON('Pause')); await until(`${AU}?.paused === true`, 5000, 50); await wait(1200); };
  L.play = async () => { await tap(BAR_BUTTON('Play')); return until(`${AU}?.paused === false`, 8000, 50); };
  L.sees = (k, ms = 12000) => until(songOnScreen(k), ms, 100);
  /** What the screen says: the splits row, the art of the bar, and which chapters file is listed. */
  L.screen = () => js(`(() => {
    const art = [...document.querySelectorAll('${MINI_BAR} img')].map((i) => decodeURIComponent(decodeURIComponent(i.getAttribute('src') ?? ''))).map((s) => /art\\.e2e\\.example\\/(\\w)\\.png/.exec(s)?.[1]).find(Boolean) ?? null;
    const chapters = [...new Set([...document.querySelectorAll('[data-fullscreen-player] *, ${MINI_BAR} *')].filter((e) => !e.children.length).map((e) => /(Old|New) (intro|first song|second song)$/.exec(e.textContent.trim())?.[1]).filter(Boolean))].join('+') || null;
    return { row: ${ROW}.replace('▾', '').trim() || null, art, chapters };
  })()`);
  /** Until the screen is `want`, then what it is. */
  L.shows = async (want, ms = 8000) => {
    let now = null;
    for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { now = await L.screen(); if (JSON.stringify(now) === JSON.stringify(want)) break; }
    return now;
  };
  const NAMES = { [S.node]: 'show', ...Object.fromEntries(Object.values(S.songs).map((s) => [s.node, s.key])) };
  L.legCount = () => js('window.__legs.length');
  L.legs = async (mark = 0) => JSON.parse(await js(`JSON.stringify(window.__legs.slice(${mark}))`)).map((l) => ({ to: NAMES[l.to] ?? l.to, sats: l.sats, item: l.b?.remote_item_guid ?? null, action: l.b?.action }));
  /** Sats of a stream since `mark`, sent or still on the disk, per song letter. */
  L.streamed = async (mark = 0) => {
    const out = {};
    for (const l of await L.legs(mark)) if (l.action === 'stream') out[l.to] = (out[l.to] ?? 0) + l.sats;
    const all = await js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).map((k) => JSON.parse(localStorage.getItem(k)))`);
    for (const r of all ?? []) for (const [b, msat] of Object.entries(r.buckets)) {
      // A song that the feed does not name any more has no payee in the record: the show is paid.
      const name = b === '' || !r.payees?.[b] ? 'show' : Object.values(S.songs).find((s) => b === `t:${s.feed}:${s.item}`)?.key ?? b;
      out[name] = (out[name] ?? 0) + Math.round(msat / 1000);
    }
    return out;
  };
  /** Until the stream owes or paid `k` something. */
  L.earns = async (k, mark = 0, ms = 14000) => { let s = {}; for (const end = Date.now() + ms; Date.now() < end; await wait(400)) { s = await L.streamed(mark); if (s[k] > 0) break; } return s; };
  /** BOOST in the player: whom the window names, and whom SEND pays. */
  L.boost = async () => (await L.openBoost()) ?? L.sendBoost();
  L.openBoost = async () => {
    await L.expand();
    await tap(`[...${FULL}.querySelectorAll('button')].find((b) => /boost/i.test(b.getAttribute('aria-label') ?? b.textContent))`);
    if (!await until(`!!${DIALOG}`, 10000, 100)) return { said: 'no window', paid: null };
    await js(`(() => { const f = ${DIALOG}.querySelector('input[inputmode="numeric"], input[type="number"]'); f.focus(); f.select(); return 1; })()`);
    await send('Input.insertText', { text: '100' });
    return null;
  };
  L.sendBoost = async () => {
    if (!await until(`!!(${SEND}) && !(${SEND}).disabled`, 20000, 50)) return { said: 'SEND stays shut', paid: null };
    const said = String(await js(`${DIALOG}.querySelector('[data-boost-target]')?.innerText ?? ${DIALOG}.innerText`)).replace(/\s+/g, ' ').slice(0, 200);
    const mark = await L.legCount();
    await wait(900); // the pay sheet's tap guard
    await L.shot('boost-after');
    await tap(SEND);
    await until(`window.__legs.slice(${mark}).some((l) => l.b?.action === 'boost')`, 10000, 100);
    await wait(700);
    const paid = (await L.legs(mark)).filter((l) => l.action === 'boost').map((l) => `${l.to} ${l.sats}`).join(', ');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until(`!${DIALOG}`, 3000, 100);
    return { said, paid };
  };
  return L;
}

const OLD_SCREEN = { row: 'Splits: Song A', art: 'A', chapters: 'Old' };
const NEW_SCREEN = { row: 'Splits: Song C', art: 'C', chapters: 'New' };
/** A listener who hears Song A at 1:40 of the episode as it first came out. */
async function hearsSongA(t, px) {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S, px);
  await L.start();
  await L.playAt(100);
  t.equal('it plays Song A, with its art and the first chapters', await L.shows(OLD_SCREEN, 15000), OLD_SCREEN);
  return { S, L };
}

for (const px of [390, 1280]) {
  section(`open${px}`, `${px} px: the page stays open and plays, and the correction comes`, async (t) => {
    const { S, L } = await hearsSongA(t, px);
    const first = await L.earns('A');
    t.ok('sats are counted for Song A', first.A > 0, JSON.stringify(first));
    S.correct();
    const mark = await L.legCount();
    await L.later(6 * MIN);
    t.equal('6 minutes later the page shows the new song, its art and the new chapters, with no reload', await L.shows(NEW_SCREEN), NEW_SCREEN);
    const sent = await L.earns('C', mark);
    t.ok('the new artist earns', sent.C > 0, JSON.stringify(sent));
    t.ok('and no streamed sat goes to the old one, nor waits for them', !sent.A, JSON.stringify(sent));
    const b = await L.boost();
    t.ok('the boost window names Song C', /Song C/.test(b.said) && !/Song A/.test(b.said), b.said);
    t.equal('the boost pays its artist and the show', b.paid, 'C 90, show 10');
    await L.seek(320);
    t.ok('the second song starts 20 seconds later than before: at 5:20 it is the show', !(await L.js(songOnScreen('B'))), JSON.stringify(await L.screen()));
    await L.seek(340);
    t.ok('at 5:40 it is Song B', await L.sees('B', 5000), JSON.stringify(await L.screen()));
  });
  section(`reload${px}`, `${px} px: the correction comes, and the listener loads the page again`, async (t) => {
    const { S, L } = await hearsSongA(t, px);
    await L.pause();
    S.correct();
    await L.later(6 * MIN);
    await L.openEpisode();
    await L.ready();
    if (await L.js(`${AU}.paused`)) await L.play();
    await L.seek(100);
    await L.expand();
    t.equal('it shows the new song, its art and the new chapters', await L.shows(NEW_SCREEN, 12000), NEW_SCREEN);
    const mark = await L.legCount();
    t.equal('the boost pays its artist and the show', (await L.boost()).paid, 'C 90, show 10');
    const sent = await L.earns('C', mark);
    t.ok('sats heard now are for the new artist', sent.C > 0, JSON.stringify(sent));
  });
}

section('added', 'The episode had no song windows and no chapters (Chad\'s case)', async (t) => {
  const S = makeShow();
  S.publish([], { chaptersTag: false, chaptersInIndex: false });
  const L = await listener(t, S);
  await L.start();
  await L.playAt(100);
  const none = { row: 'Splits to 1 recipient', art: null, chapters: null };
  t.equal('first the show has it all', await L.shows(none), none);
  S.correct(FIXED, { chaptersInIndex: false });
  await L.later(6 * MIN);
  t.equal('6 minutes later the page shows the song, its art and the chapters', await L.shows(NEW_SCREEN), NEW_SCREEN);
  t.equal('the boost pays its artist', (await L.boost()).paid, 'C 90, show 10');
});

section('removed', 'The feed takes all song windows away', async (t) => {
  const { S, L } = await hearsSongA(t);
  // First the engine counts: with no tick yet, the jump of the clock below and the seek make
  // one tick of 90 seconds for Song A, paid before the page can know of the correction.
  const first = await L.earns('A');
  t.ok('sats are counted for Song A', first.A > 0, JSON.stringify(first));
  S.correct([]);
  const mark = await L.legCount();
  const held = await L.streamed(mark);
  await L.later(6 * MIN);
  const show = { row: 'Splits to 1 recipient', art: null, chapters: 'New' };
  t.equal('6 minutes later the row names the show', await L.shows(show), show);
  // The record on the disk is up to 10 seconds old, and has the show's share of Song A in it.
  let sent = {};
  for (const end = Date.now() + 14000; Date.now() < end; await wait(400)) { sent = await L.streamed(mark); if (sent.show > 0 && !sent.A) break; }
  // Once more: a payment leaves the disk before the wallet has it, and one look can fall in between.
  await wait(1500);
  sent = await L.streamed(mark);
  t.ok('no streamed sat goes to Song A', !sent.A, JSON.stringify(sent));
  t.ok('the show has what was counted for it', sent.show + 1 >= (held.A ?? 0) + (held.show ?? 0), JSON.stringify({ held, sent }));
  t.equal('the boost pays the show', (await L.boost()).paid, 'show 100');
});

for (const px of [390, 1280]) {
  section(`boostopen${px}`, `${px} px: paused for two hours, then BOOST with no reload and no play`, async (t) => {
    const { S, L } = await hearsSongA(t, px);
    await L.shot('player-before');
    await L.pause();
    S.correct();
    await L.later(120 * MIN);
    // The answer about the windows is held for a moment: SEND must wait for it.
    await L.js(`(() => { const f = window.fetch.bind(window); window.fetch = async (u, o) => { if (/item-value/.test(String(u))) await new Promise((r) => { window.__answer = r; }); return f(u, o); }; return 1; })()`);
    await L.openBoost();
    t.equal('while the feed is asked, SEND is shut and the window says why', await L.js(`[(${SEND})?.disabled ?? true, /Checking who this boost pays/.test(${DIALOG}.innerText), /Song A/.test(${DIALOG}.innerText)]`), [true, true, false]);
    await L.shot('boost-asking');
    await L.js('window.__answer(), 1');
    const b = await L.sendBoost();
    t.ok('the window names Song C', /Song C/.test(b.said), b.said);
    t.equal('the boost pays its artist and the show', b.paid, 'C 90, show 10');
    await L.shows(NEW_SCREEN);
    await L.shot('player-after');
  });
}

// The song changes, or the correction leaves no song at this second: then the show is paid.
for (const [name, windows, now] of [['boostwait', FIXED, 'Song C'], ['boostnone', [w('C', 200, 100)], 'Late Show']]) {
  section(name, `The boost window is open while the correction comes: ${now} is paid now`, async (t) => {
    const { S, L } = await hearsSongA(t);
    await L.openBoost();
    const names = (k) => `(${DIALOG}?.querySelector('[data-boost-target]')?.innerText ?? '').includes('${k}')`;
    t.ok('it names Song A', await L.until(names('Song A'), 8000, 50));
    t.ok('SEND is open', await L.until(`(${SEND})?.disabled === false`, 5000, 50));
    S.correct(windows);
    // SEND must shut when the payee changes: a finger can be on its way to it.
    await L.js(`(() => { window.__shut = null; new MutationObserver(() => { if (window.__shut === null && ${DIALOG} && !${names('Song A')}) { const b = ${SEND}; window.__shut = !b || b.disabled; } }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); return 1; })()`);
    await L.later(6 * MIN);
    const said = `(${DIALOG}?.querySelector('[data-songs-changed]')?.textContent ?? '')`;
    t.ok(`a line beside SEND says that it pays ${now} now`, await L.until(`${said}.includes('now pays ${now}')`, 8000, 50), await L.js(said));
    t.equal('SEND is shut in the moment that Song A goes', await L.js('window.__shut'), true);
    await L.shot(`${name}-changed`);
    t.equal('the boost pays who the window names', (await L.sendBoost()).paid, now === 'Song C' ? 'C 90, show 10' : 'show 100');
  });
}

section('slept', 'The page slept while another page sent its sats, and wakes into the correction', async (t) => {
  const { S, L } = await hearsSongA(t);
  const mark = await L.legCount();
  const all = (o) => Object.values(o).reduce((n, v) => n + v, 0);
  for (let n = 0; n < 60 && all(await L.streamed(mark)) < 60; n++) await wait(250); // the engine writes every 10 s
  await L.js('window.__asleep = true, 1');
  const slept = await L.js(`${AU}.currentTime`);
  const had = all(await L.streamed(mark));
  // Another page takes the record and pays it: here the record is gone.
  await L.js(`(Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).forEach((k) => localStorage.removeItem(k)), 1)`);
  S.correct();
  await L.later(6 * MIN);
  await L.js(`document.dispatchEvent(new Event('visibilitychange')), 1`);
  t.ok('it wakes, and the correction is there before the engine looks', await L.sees('C'), JSON.stringify(await L.screen()));
  await L.js('window.__asleep = false, 1');
  await wait(1500);
  const now = all(await L.streamed(mark));
  // The sound went on while the engine slept, so those seconds count: 1,000 sats a minute, from
  // the last tick before the sleep. How long the wake took is a matter of the machine's load.
  const heard = Math.ceil(((await L.js(`${AU}.currentTime`)) - slept + 1.3) * (1000 / 60));
  t.ok(`the ${had} sats that are gone do not come back: only what was heard since`, had >= 60 && now <= heard, `${now} on the disk or sent, at most ${heard} heard since`);
});

section('pausedline', 'Paused for two hours; the correction lands while the payments of the press stand in line', async (t) => {
  const { S, L } = await hearsSongA(t);
  await L.earns('A');
  await wait(9000); // the show's share must be over the floor too: it is paid first
  await L.pause();
  const waits = await L.streamed(await L.legCount());
  S.correct();
  await L.later(120 * MIN);
  const mark = await L.legCount();
  // The wallet needs 4 s for a payment, and the answer about the windows comes in between.
  await L.js(`(() => { window.__slowMs = 4000; const f = window.fetch.bind(window); window.fetch = async (u, o) => { if (/item-value/.test(String(u))) await new Promise((r) => setTimeout(r, 2000)); return f(u, o); }; return 1; })()`);
  await L.play();
  t.ok('the show is paid first', await L.until(`window.__legs.length > ${mark}`, 12000, 50) && (await L.legs(mark))[0].to === 'show', JSON.stringify(await L.legs(mark)));
  t.ok('by then the player names Song C', await L.sees('C'), JSON.stringify(await L.screen()));
  await L.until(`window.__legs.length > ${mark + 1}`, 12000, 100);
  const [host, song] = await L.legs(mark);
  t.ok(`the sats of before the pause go to the receivers saved with them: ${JSON.stringify(waits)}`,
    waits.show >= 10 && waits.A >= 10 && Math.abs(host.sats - waits.show) <= 1 && song?.to === 'A' && Math.abs(song.sats - waits.A) <= 1, JSON.stringify([host, song]));
});

// Twice: the page has the correction before the press; and (`slow`) the CDN still has the old
// feed and the network is slow, so the correction lands while the saved sats wait for the songs.
for (const slow of [false, true]) {
  section(slow ? 'pausedslow' : 'paused', `Paused, the app closed, and opened again ${slow ? 'minutes later: the CDN has the old feed, and the network is slow' : 'two hours later'}`, async (t) => {
    const { S, L } = await hearsSongA(t);
    await L.earns('A');
    await wait(2500);
    await L.pause();
    const waits = (await L.streamed(await L.legCount())).A ?? 0; // what the record holds, not what was sent
    if (slow) await L.later(4 * MIN);
    S.correct();
    if (slow) { await S.clock(1.5 * MIN); await wait(1100); } else await L.later(120 * MIN);
    if (slow) await L.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const f = window.fetch.bind(window); window.fetch = async (u, o) => { while ((/item-value/.test(String(u)) && !window.__look) || (/value-splits/.test(String(u)) && !window.__songs)) await new Promise((r) => setTimeout(r, 50)); return f(u, o); }; })()` });
    await L.send('Page.navigate', { url: `${APP}/` });
    await L.until(`!!(${BAR_BUTTON('Play')})`, 20000);
    await L.expand();
    if (!slow) t.equal('the player comes back with the new song, its art and the new chapters', await L.shows(NEW_SCREEN, 12000), NEW_SCREEN);
    const mark = await L.legCount();
    await L.play();
    if (slow) { await wait(2200); await L.js('window.__look = 1'); await wait(2200); await L.js('window.__songs = 1'); }
    const sent = await L.earns('C', mark);
    t.ok('sats heard now are for the new artist', sent.C > 0, JSON.stringify(sent));
    // Boost invariant 3 (Chad, 2026-12-22): a correction does not touch it.
    await L.until(`window.__legs.some((l) => l.to === '${S.songs.A.node}')`, 8000, 100);
    const old = (await L.legs(mark)).filter((l) => l.action === 'stream' && l.item === S.songs.A.item);
    const got = old.reduce((n, l) => n + l.sats, 0); // the show's share is in its own bucket (`allocationAt`)
    t.ok(`the ${waits} sats of before the pause go once to the artist saved with them: ${JSON.stringify(old.map((l) => [l.to, l.sats]))}`,
      waits >= 10 && Math.abs(got - waits) <= 1 && old.every((l) => l.to === 'A'));
    t.equal('the boost pays its artist', (await L.boost()).paid, 'C 90, show 10');
  });
}

section('late', 'The page is loaded a moment after the correction: the CDN still has the old feed', async (t) => {
  const { S, L } = await hearsSongA(t);
  await L.pause();
  await L.later(4 * MIN);
  S.correct();
  await S.clock(1.5 * MIN); // the server's own copy is over a minute old
  await wait(1100);
  await L.start();
  await L.playAt(100);
  t.ok('the page asks the feed itself, and shows the new song', await L.sees('C'), JSON.stringify(await L.screen()));
  t.equal('the boost pays its artist', (await L.boost()).paid, 'C 90, show 10');
});

const ALL = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /^boost [1-9]\\d* tracks?$/i.test(b.textContent.trim()))`;
async function opensBoostAll(L) {
  const ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ tracks/i.test(b.textContent))`;
  await L.tap(`document.querySelector('button[aria-label="More actions"]')`);
  await L.until(`!!(${ITEM})`, 10000, 100);
  await L.tap(ITEM);
  return L.until(`!!(${ALL}) && !(${ALL}).disabled`, 15000, 100);
}
async function paysAll(L) {
  await wait(900);
  await L.tap(ALL);
  await L.until(`window.__legs.filter((l) => l.b?.action === 'boost').length >= 6`, 15000);
  await wait(500);
  return [...new Set((await L.legs()).filter((l) => l.action === 'boost').map((l) => l.to))].sort();
}

section('boostall', 'The episode page is open and does not play; BOOST ALL two hours later', async (t) => {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S);
  await L.start();
  await wait(800);
  S.correct();
  await L.later(120 * MIN);
  t.ok('the window is ready', await opensBoostAll(L));
  t.equal('it pays the songs of today', await paysAll(L), ['B', 'C', 'D', 'show']);
});

section('boostallopen', 'BOOST ALL is open, and somebody types, while the correction comes', async (t) => {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S);
  await L.start();
  await L.until(`!!(${PLAY})`, 20000);
  await L.tap(PLAY);
  await L.ready();
  await L.seek(100);
  t.ok('the window is ready, with the two songs of the first version', await opensBoostAll(L) && await L.js(`/2 tracks/i.test((${ALL}).textContent)`));
  const BOX = `document.querySelector('[role="dialog"] textarea')`;
  await L.js(`(() => { window.__box = ${BOX}; window.__box.focus(); window.__open = []; new MutationObserver(() => { if (/The podcaster changed the songs/.test(document.body.innerText)) { const b = ${ALL}; window.__open.push(!!b && !b.disabled); } }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); return 1; })()`);
  await L.send('Input.insertText', { text: 'great show' });
  S.correct();
  await L.later(6 * MIN);
  t.ok('the list has the three songs of now', await L.until(`/3 tracks/i.test((${ALL})?.textContent ?? '')`, 15000, 50));
  t.equal('nothing could be sent while the list was read', await L.js('[window.__open.length > 0, window.__open.includes(true)]'), [true, false]);
  t.equal('the box kept its text and the keyboard', await L.js(`[window.__box === ${BOX}, document.activeElement === window.__box, window.__box.value]`), [true, true, 'great show']);
  t.ok('BOOST opens again', await L.until(`!(${ALL}).disabled`, 8000, 50));
  t.equal('a line beside BOOST says what it pays now', await L.js(`document.querySelector('[role="dialog"] [data-songs-changed]')?.textContent`), 'The podcaster changed the songs. This boost now pays 3 tracks.');
  await L.shot('boostall-changed');
  t.equal('it pays the songs of now', await paysAll(L), ['B', 'C', 'D', 'show']);
});

section('boostallfail', 'BOOST ALL is open, and the list cannot be read again after the correction', async (t) => {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S);
  await L.start();
  await L.until(`!!(${PLAY})`, 20000);
  await L.tap(PLAY);
  await L.ready();
  await L.seek(100);
  t.ok('the window is ready', await opensBoostAll(L));
  await L.js(`(() => { const f = window.fetch.bind(window); window.fetch = (u, o) => (/value-splits/.test(String(u)) ? Promise.resolve(new Response('{"error":"e2e"}', { status: 502 })) : f(u, o)); return 1; })()`);
  S.correct();
  await L.later(6 * MIN);
  t.ok('it says that the tracks could not be loaded', await L.until(`/Could not load track data/.test(document.body.innerText)`, 15000, 50));
  t.equal('it does not say that the episode has none, and nothing can be sent', await L.js(`[/No resolvable value blocks/.test(document.body.innerText), !!(${ALL})]`), [false, false]);
});

// A song earns its fixed amount when it ends. With both amounts on that needs the proof that it is
// music: the medium that the app's own server read out of the song's feed.
for (const [name, mode] of [['pertrack', 'track'], ['bothamounts', 'both']]) section(name, mode === 'both' ? 'Sats per track and per minute: the correction takes Song A away while it plays' : 'Sats per track: the correction moves Song B away while it plays', async (t) => {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S);
  await L.start();
  await L.js(`(localStorage.setItem('bmb:stream_mode', '${mode}'), localStorage.setItem('bmb:stream_amount', '200'), localStorage.setItem('bmb:stream_rate', '60'), 1)`);
  await L.openEpisode();
  await L.playAt(100);
  await L.sees('A');
  // The engine counts once a second, so it must see a jump by itself before the clock goes on.
  const jump = async (sec) => { await wait(1200); await L.seek(sec); await wait(1200); };
  // Half a minute heard in one step. The clock goes on in the event that brings the new place, just
  // before the app reads it: a tick of the engine between the two would see a jump, which is a skip.
  const hears = async () => {
    await S.clock(31000);
    await L.js(`(() => {
      const a = ${AU}, to = a.currentTime + 31;
      const there = () => { if (a.currentTime < to) return; localStorage.setItem('e2e:skew', '${S.skewMs}'); for (const e of ['seeking', 'timeupdate']) document.removeEventListener(e, there, true); };
      for (const e of ['seeking', 'timeupdate']) document.addEventListener(e, there, true);
      a.currentTime = to;
      return 1;
    })()`);
    await wait(1500);
  };
  // `earns` stops at the song's own leg. The show's leg of the same payment goes out after it, so
  // look once more: that also shows a payment that would go out twice.
  const all = async () => Object.fromEntries(Object.entries(await L.streamed()).sort());
  const earned = async (k) => { await L.earns(k); await wait(1500); return all(); };
  if (mode === 'both') {
    await hears();
    t.ok('nothing is owed to Song A while it plays', !(await L.streamed()).A, JSON.stringify(await L.streamed()));
    S.correct();
    await L.later(6 * MIN);
    t.ok('Song C comes on the screen', await L.sees('C'));
    await jump(275);
    await hears(); // to 308: Song C ends at 300
    const got = await earned('C');
    t.ok('Song C earns its amount at its end, and the minutes that were heard as Song A go to the show', got.C === 180 && !got.A && !got.B && got.show >= 20 + 31 && got.show <= 20 + 75, JSON.stringify(got));
    return;
  }
  await jump(278);
  await hears(); // to 311: Song A ends at 300, and Song B plays from 310
  t.equal('Song A earns its amount at its end', await earned('A'), { A: 180, show: 20 });
  t.ok('Song B plays', await L.sees('B'));
  S.correct();
  await L.later(6 * MIN);
  t.ok('the correction comes: Song B plays later, at 330', await L.until(`!(${songOnScreen('B')})`, 12000, 100));
  await wait(2500);
  t.equal('...and that is no end of it: nothing is paid for it', await all(), { A: 180, show: 20 });
  await hears();
  t.ok('Song B plays', await L.sees('B'));
  await jump(595);
  await hears(); // to 628: it ends at 620
  t.equal('Song B earns its amount at its end, once', await earned('B'), { A: 180, B: 180, show: 40 });
});

section('download', 'A downloaded episode, played after the correction', async (t) => {
  const S = makeShow();
  S.publish(FIRST);
  const L = await listener(t, S);
  await L.start();
  await L.tap(`document.querySelector('button[aria-label="More actions"]')`);
  const TILE = (label) => `document.querySelector('[role="menu"] button[aria-label^="${label}"], [role="menuitem"][aria-label^="${label}"]')`;
  await L.until(`!!${TILE('Download ')}`, 8000, 100);
  await L.tap(TILE('Download '));
  await wait(300);
  if (!await L.js(`!!document.querySelector('[role="menu"]')`)) await L.tap(`document.querySelector('button[aria-label="More actions"]')`);
  t.ok('it is downloaded', await L.until(`!!${TILE('Remove the download')}`, 20000, 200), await L.js(`[...document.querySelectorAll('[role="menu"] button')].map((b) => b.getAttribute('aria-label')).filter((l) => /download/i.test(l ?? '')).join(' | ')`));
  await wait(1500);
  S.correct();
  await L.later(6 * MIN);
  await L.send('Page.navigate', { url: `${APP}/downloads` });
  const ROW_PLAY = `[...document.querySelectorAll('button')].find((b) => /^(play|resume)\\b.*late episode/i.test(b.getAttribute('aria-label') ?? ''))`;
  await L.until(`!!(${ROW_PLAY})`, 20000);
  await L.tap(ROW_PLAY);
  await L.ready();
  await L.seek(100);
  await L.expand();
  t.equal('it shows the new song, its art and the new chapters', await L.shows(NEW_SCREEN, 12000), NEW_SCREEN);
  t.equal('the boost pays its artist', (await L.boost()).paid, 'C 90, show 10');
});

// The show's own BOOST is about no episode. From #1067 the window asked `useAsPlaying` about
// `undefined`, which threw on its first render, and the whole page was gone (2026-12-26).
for (const px of [390, 1280]) {
  section(`showboost${px}`, `${px} px: BOOST in the header of the show, with no episode chosen`, async (t) => {
    const S = makeShow();
    S.publish(FIRST, { showPays: true });
    const L = await listener(t, S, px);
    const SHOW_BOOST = `document.querySelector('button[title="Boost the show"]')`;
    const boostShow = async () => {
      await L.send('Page.navigate', { url: `${APP}/?podcast=${S.guid}` });
      if (!await L.until(`!!${SHOW_BOOST}`, 15000, 100)) return 'the show has no BOOST';
      await wait(500);
      await L.tap(SHOW_BOOST);
      if (!await L.until(`!!${DIALOG}`, 6000, 100)) return `no window; the page says: ${String(await L.js('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 160)}`;
      await L.shot('showboost');
      await L.js(`(() => { const f = ${DIALOG}.querySelector('input[inputmode="numeric"], input[type="number"]'); f.focus(); f.select(); return 1; })()`);
      await L.send('Input.insertText', { text: '100' });
      const b = await L.sendBoost();
      return /Song/.test(b.said) ? b.said : b.paid;
    };
    await L.start();
    t.equal('with an empty player: the window opens, and the boost pays the show', await boostShow(), 'show 100');
    await L.openEpisode();
    await L.playAt(100);
    t.ok('Song A plays', await L.sees('A'), JSON.stringify(await L.screen()));
    t.equal('with Song A in the player: the same', await boostShow(), 'show 100');
  });
}

section('down', 'The hosts of the show and of its songs stop to answer', async (t) => {
  const { S, L } = await hearsSongA(t);
  S.down();
  const mark = await L.legCount();
  await L.later(20 * MIN);
  await wait(4000);
  t.equal('20 minutes later the song, its art and the chapters are still there', await L.screen(), OLD_SCREEN);
  t.equal('the boost still pays its artist, not the show alone', (await L.boost()).paid, 'A 90, show 10');
  const sent = await L.earns('A', mark);
  t.ok('streamed sats are still for the artist', sent.A > 0, JSON.stringify(sent));
  t.equal('a new reader still gets the chapters, from the CDN\'s copy', await L.js(`fetch('/api/chapters?url=${encodeURIComponent(S.chaptersUrl)}').then((r) => r.json()).then((j) => j.chapters?.[0]?.title ?? null)`), 'Old intro');
});

section('downlate', 'The correction is read, but its songs cannot be read for a while', async (t) => {
  const { S, L } = await hearsSongA(t);
  S.correct([w('C', 10, 290), w('A', 330, 290)]);
  // The page's own check of the windows gets through; every later read of a host fails.
  await L.js(`(() => { const f = window.fetch.bind(window); window.__back = () => { window.fetch = f; }; window.fetch = (u, o) => (/value-splits/.test(String(u)) ? Promise.resolve(new Response('{"error":"e2e"}', { status: 502 })) : f(u, o)); return 1; })()`);
  await L.later(6 * MIN);
  await L.until(`!(${songOnScreen('A')})`, 8000, 100);
  t.ok('Song A leaves the screen at 1:40', !(await L.js(songOnScreen('A'))), JSON.stringify(await L.screen()));
  const b = await L.boost();
  t.ok('a boost there never pays its artist: the song is not known yet, so the show has it', b.paid === 'show 100', JSON.stringify(b));
  await L.js('window.__back(), 1');
  const mark = await L.legCount();
  await L.later(6 * MIN);
  const sent = await L.earns('C', mark);
  t.ok('the songs can be read again: the stream finds Song C by itself', sent.C > 0 && !sent.A, JSON.stringify(sent));
  t.equal('…and so does the boost', (await L.boost()).paid, 'C 90, show 10');
});

section('quiet', 'One hour of play with no correction: how often are the hosts asked?', async (t) => {
  const { S, L } = await hearsSongA(t);
  await wait(1500);
  const mark = calls().length;
  const asked = S.answers.length;
  for (let i = 0; i < 60; i++) { await L.later(MIN); await L.js(`document.dispatchEvent(new Event('visibilitychange'))`); await wait(150); }
  const r = S.reads(mark);
  const by = {};
  for (const a of S.answers.slice(asked)) { const k = a.path.split('?')[0]; by[k] = (by[k] ?? 0) + 1; }
  t.ok(`the show's feed is read ${r.feed} times and its chapters file ${r.chapters} times (limit 13); requests to our server: ${JSON.stringify(by)}`, r.feed <= 13 && r.chapters <= 13);
  t.ok('the row is still Song A', await L.js(songOnScreen('A')));
});

// ---------------------------------------------------------------------------------------------
if (sections.some((s) => s.name !== 'api')) {
  chrome = await launchChrome({
    name: 'latesplits', autoplay: true,
    args: ['--disable-gpu', '--window-size=1280,900', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
}
let fails = 0;
await Promise.all(Array.from({ length: Math.max(1, SIDE) }, async () => {
  for (let s = sections.shift(); s; s = sections.shift()) {
    const lines = [];
    const t = checker((l) => lines.push(l));
    const from = Date.now();
    const limit = new Promise((_, no) => { setTimeout(() => no(new Error('the section did not end in 75 seconds')), 75_000).unref(); });
    try { await Promise.race([s.run(t), limit]); } catch (e) { t.fail('the section ran to its end', e.stack); }
    // A tab that goes on playing takes the time of the others: with 15 of them the browser stopped to answer.
    await t.close?.().catch(() => {});
    fails += t.fails;
    console.log(`\n${s.name}. ${s.title} (${Math.round((Date.now() - from) / 1000)} s)\n${lines.join('\n')}`);
  }
}));
const all = checker();
all.equal('no exception in the page', pageErrors, []);
fails += all.fails;
console.log(fails ? `\n${fails} late-splits check(s) FAILED.` : '\nAll late-splits checks passed.');
await exit(fails ? 1 : 0);
