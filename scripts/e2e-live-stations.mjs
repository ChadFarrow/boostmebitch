// End-to-end for the 24-hour stations of `/live`'s 📻 24/7 tab (lib/live-stations.ts,
// docs/feeds.md "24-hour stations"), in the real production build with NO NETWORK.
//
//   npm run build && npm run e2e:livestations      # --headed to watch
//   ONLY=api | ONLY=desktop | ONLY=phone runs one part, so they can run side by side
//   (E2E_PORT gives each its own port). SHOT_DIR=<dir> saves pictures.
//
// `check:livestations` pins the rules. This drives the wiring: the real route reads a made-up
// Podcast Index and made-up feeds (a preload in the server answers for them, and throws for
// any other host), and the real page draws its answer. Podcast Index lists, on this day:
//   - 24-hour stations: an old one, a new one, "DeMu Radio" (stays) and "Hello Fred DEMO" (hidden)
//   - "Homegrown E2E", ON AIR on Bowl After Bowl's own stream, with its own payee
// and the known-live list holds a station that Podcast Index does not list (the Lightning
// Thrashes case). The start entries of Chad's list are the shipping ones.
//
// Every sound is a silent WAV out of this script, one stream answers 404, and nothing pays.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, pageRefusals, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { testServerEnv } from './test-server.mjs';
import { START_STATIONS } from '../lib/live-stations.ts';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 5191);
const APP = `http://127.0.0.1:${PORT}`;
const runs = (part) => !process.env.ONLY || process.env.ONLY === part;
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-stations-'));
const t = checker();

// ---- the made-up world ----------------------------------------------------------
const node = (c) => `02${c.repeat(64)}`;
const valueBlock = (name, address) => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${name}" type="node" address="${address}" split="100"/></podcast:value>`;
const now = Math.floor(Date.now() / 1000);
const DAY = 86400;
const iso = (s) => new Date(s * 1000).toISOString();
const liveItem = (guid, title, url, start, end, body = '') => `<podcast:liveItem status="live" start="${iso(start)}" end="${iso(end)}"><title>${title}</title><guid isPermaLink="false">${guid}</guid><enclosure url="${url}" type="audio/mpeg" length="1"/>${body}</podcast:liveItem>`;
const rss = (o) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${o.title}</title><podcast:guid>${o.guid}</podcast:guid><podcast:medium>podcast</podcast:medium>${o.channel ?? ''}${o.live ?? ''}<item><guid isPermaLink="false">${o.id}-1</guid><title>Episode one</title><enclosure url="https://media.e2e.example/${o.id}.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`;
const guidOf = (id) => `${String(id).padStart(8, '0')}-0000-4000-8000-000000000001`;
const own = (id) => START_STATIONS.find((s) => s.id === id);
const BAB = own('bowl-after-bowl');
const station = (id, title, host, days) => ({ id, title, url: `https://${host}.e2e.example/feed.xml`, live: liveItem(`st-${id}`, `${title} live`, `https://${host}.e2e.example/stream`, now - days * DAY, now + 400 * DAY), start: now - days * DAY, end: now + 400 * DAY });
const LISTED = [
  station(990001, 'Hello Fred DEMO', 'demo', 1),
  station(990002, 'Old Radio', 'old', 100),
  station(990003, 'New Radio', 'new', 2),
  station(990004, 'DeMu Radio', 'demu', 30),
  { id: 990005, title: 'Homegrown E2E', url: 'https://hgh.e2e.example/feed.xml', start: now - 600, end: now + 7200,
    live: liveItem('hgh-live', 'Homegrown 164', `https://op3.dev/e/${BAB.url.replace('https://', '')}`, now - 600, now + 7200, valueBlock('Homegrown', node('b'))) },
];
// Twelve scheduled shows on the unlisted station's feed, so every number on the strip is a real size.
const pending = Array.from({ length: 12 }, (_, i) => liveItem(`next-${i}`, `Next show ${i + 1}`, 'https://next.e2e.example/s', now + (i + 1) * DAY, now + (i + 1) * DAY + 3600).replace('status="live"', 'status="pending"')).join('');
const UNLISTED = station(990006, 'Thrashing Radio', 'thrash', 200);
UNLISTED.live += pending;
// Hand-listed (HAND_LIVE_FEEDS, Lightning Thrashes), and the shared list does not hold it yet.
const HAND = station(6602332, 'Hand Radio', 'hand', 300);
const SHOWS = START_STATIONS.filter((s) => s.feed).map((s, i) => ({ id: s.feed.id, title: s.feed.title, url: s.feed.url, guid: s.feed.guid, channel: valueBlock(s.feed.title, node(String(i + 1))) }));
const FEEDS = [...LISTED, UNLISTED, HAND, ...SHOWS].map((f) => ({ guid: guidOf(f.id), ...f }));
const world = {
  docs: Object.fromEntries(FEEDS.map((f) => [f.url, rss(f)])),
  piFeeds: FEEDS.map((f) => ({ id: f.id, podcastGuid: f.guid, title: f.title, author: 'E2E', medium: 'podcast', url: f.url, image: '', artwork: '', dead: 0, lastHttpStatus: 200, episodeCount: 1 })),
  piLive: LISTED.map((f, i) => ({ id: 880000 + i, guid: `pi-${f.id}`, title: `${f.title} live`, feedId: f.id, feedTitle: f.title, podcastGuid: guidOf(f.id), startTime: f.start, endTime: f.end, enclosureUrl: `https://media.e2e.example/${f.id}` })),
  known: [{ id: UNLISTED.id, url: UNLISTED.url, podcastGuid: guidOf(UNLISTED.id), title: UNLISTED.title, alwaysOn: true, hasLive: true, hasPending: false }],
  knownKey: createHash('sha256').update('live-feeds:known:v1').digest('hex').slice(0, 32),
};
// Accidentally Interesting's host is DOWN all day: its station plays, and its payee is not known.
const DOWN = own('accidentally-interesting');
delete world.docs[DOWN.feed.url];
writeFileSync(join(dir, 'world.json'), JSON.stringify(world));
writeFileSync(join(dir, 'preload.cjs'), `
const world = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, 'world.json'))}, 'utf8'));
const dns = require('node:dns/promises');
const hosts = new Set(Object.keys(world.docs).map((u) => new URL(u).hostname));
const lookup = dns.lookup;
// safeFetch resolves each host before it asks it: a public address, never dialled.
dns.lookup = async (h, o) => (hosts.has(h) ? (o && o.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }) : lookup(h, o));
require('node:module').syncBuiltinESMExports();
// The Vercel Runtime Cache, holding the known-live list as the 2-hourly check writes it.
globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({ cache: { get: async (k) => (k === world.knownKey ? world.known : null), set: async () => {} } }) };
const answer = (v, status = 200, more = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...more } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (world.docs[u.href]) return new Response(world.docs[u.href], { headers: { 'content-type': 'application/rss+xml' } });
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const at = u.pathname.replace('/api/1.0', '');
  const q = (n) => u.searchParams.get(n);
  if (at === '/episodes/live') return answer({ items: world.piLive });
  if (at === '/podcasts/byfeedid' && q('id') === '990429') return answer({}, 429, { 'retry-after': '1' });
  if (at === '/podcasts/byfeedid') return answer({ feed: world.piFeeds.find((f) => String(f.id) === q('id')) ?? [] });
  if (at === '/podcasts/byguid') return answer({ feed: world.piFeeds.find((f) => f.podcastGuid === q('guid')) ?? [] });
  if (at === '/episodes/byfeedid') return answer({ items: [] });
  return answer({});
};
`);

const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
  env: testServerEnv({
    ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${join(dir, 'preload.cjs')}`.trim(),
    PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '',
    // A store is "configured", and nothing serves it: the list must come from the shared copy.
    COMMUNITY_DB_URL: 'postgres://e2e:e2e@127.0.0.1:1/e2e',
  }),
  stdio: process.env.DEBUG ? 'inherit' : 'ignore',
});
process.on('exit', () => { server.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; ; i++) {
  if (await fetch(`${APP}/robots.txt`).then(() => true, () => false)) break;
  if (i > 150) { console.error('next start did not come up'); process.exit(1); }
  await wait(100);
}

const OWN_NAMES = START_STATIONS.map((s) => s.name);
const REST = ['New Radio', 'DeMu Radio', 'Old Radio', 'Thrashing Radio', 'Hand Radio']; // newest start first
const ALL = OWN_NAMES.length + REST.length;

// ---- 1. the route -----------------------------------------------------------------
if (runs('api')) {
  console.log('\n1. /api/live-shows');
  const r = await fetch(`${APP}/api/live-shows`);
  const { items, knownFeeds, known } = await r.json();
  t.equal('it answers, and a CDN may keep it', [r.status, /s-maxage/.test(r.headers.get('cache-control') ?? '')], [200, true]);
  const stations = items.filter((s) => s.alwaysOn);
  t.equal('his six entries, in his order', stations.filter((s) => s.ownRank !== undefined).map((s) => s.title), OWN_NAMES);
  t.equal('the feeds\' stations, with no demo', stations.filter((s) => s.ownRank === undefined).map((s) => s.feedTitle).sort(), [...REST].sort());
  t.ok('a station that Podcast Index does not list is there for a visitor with no favorites', stations.some((s) => s.feedId === UNLISTED.id && s.verified), JSON.stringify({ known, knownFeeds }));
  t.ok('...and so is a hand-listed one that the shared list does not hold yet', stations.some((s) => s.feedId === HAND.id && s.verified && s.feedTitle === HAND.title));
  const pays = (id) => stations.find((s) => s.feedId === id && s.ownRank !== undefined)?.value?.recipients?.map((x) => x.address) ?? null;
  t.equal('each show\'s station pays that show, from its feed', SHOWS.map((s) => pays(s.id)), [[node('1')], [node('2')], null]);
  t.equal('...and only the one whose feed did not answer is marked as not read', items.filter((s) => s.valueUnread).map((s) => s.feedId), [DOWN.feed.id]);
  t.equal('a station with no show pays nobody', stations.filter((s) => s.feedId === 0).map((s) => s.value), [null, null, null]);
  const hgh = items.find((s) => s.feedId === 990005);
  t.equal('another show on air on the same stream keeps its own row and its own payee', [hgh?.liveStatus, hgh?.alwaysOn ?? null, hgh?.value?.recipients?.[0]?.address], ['live', null, node('b')]);
  t.ok('the CDN answers from an old copy while it asks again', /stale-while-revalidate=86400/.test(r.headers.get('cache-control') ?? ''), r.headers.get('cache-control'));

  // The page's second request: the visitor's own feeds, and nothing for everybody.
  const mine = await fetch(`${APP}/api/live-shows?feeds=990005,990001,990002&only=feeds`);
  const mineSays = await mine.json();
  t.equal('?only=feeds answers those feeds alone, a hidden station left out', mineSays.items.map((s) => s.feedId), [990005, 990002]);
  t.equal('...with the same payee as the shared list', mineSays.items[0]?.value?.recipients?.[0]?.address, node('b'));
  t.equal('...and Podcast Index was not asked for its list', mineSays.rosterRows, 0);
  t.equal('...and no shared cache keeps it', mine.headers.get('cache-control'), 'private, max-age=30');
  t.equal('...also with no feed named', (await fetch(`${APP}/api/live-shows?only=feeds`)).headers.get('cache-control'), 'private, max-age=30');
  const refused = await fetch(`${APP}/api/live-shows?feeds=990429&only=feeds`);
  t.equal('Podcast Index refuses (429): the answer says so, never an empty list', [refused.status, (await refused.json()).items ?? null], [429, null]);
  // The server asks nothing for the second that the refusal named (e2e:liverecord).
  await new Promise((r) => setTimeout(r, 1100));
  const both = await fetch(`${APP}/api/live-shows?feeds=990005`);
  t.equal('?feeds= alone still answers everything, for a page from before', (await both.json()).items.length, items.length);
}

// ---- 2. the page ------------------------------------------------------------------
const wav = (() => {
  const n = 8000 * 120, b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();
const DEAD = own('oo-stream').url;

async function page(size, metrics) {
  console.log(`\n2. the page, ${size}`);
  const relay = createRelay({ port: 0, log: null });
  const relayUrl = `ws://127.0.0.1:${await relay.ready}`;
  const { page: tab } = await launchChrome({
    name: `livestations-${size}`, autoplay: true, outsideRelay: relayUrl,
    args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const { send, js, until } = tab;
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', metrics);
  if (metrics.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const played = [];
  await send('Fetch.enable', { patterns: [{ resourceType: 'Media', requestStage: 'Request' }] });
  tab.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    played.push(request.url);
    const dead = request.url === DEAD;
    const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
    const from = range ? Number(range[1]) : 0, to = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    await send('Fetch.fulfillRequest', dead ? { requestId, responseCode: 404 } : {
      requestId, responseCode: range ? 206 : 200, body: wav.subarray(from, to + 1).toString('base64'),
      responseHeaders: Object.entries({ 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-length': String(to - from + 1), ...(range ? { 'content-range': `bytes ${from}-${to}/${wav.length}` } : {}) }).map(([name, value]) => ({ name, value })),
    }).catch(() => {});
  });
  const shot = async (name) => {
    if (!process.env.SHOT_DIR) return;
    mkdirSync(process.env.SHOT_DIR, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOT_DIR, `${name}-${size}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const chip = (label) => `[...document.querySelectorAll('main button')].find((b) => b.textContent.includes(${JSON.stringify(label)}) && /\\(\\d+\\)/.test(b.textContent))`;
  const cards = `[...document.querySelectorAll('main article')].filter((a) => a.getClientRects().length)`;
  // The line that names a card: the show, or the station when it has no show.
  const names = () => js(`${cards}.map((a) => (a.querySelector('button[title^="Open "], p.font-medium')?.textContent ?? '').trim())`);
  const card = (text) => `${cards}.find((a) => a.textContent.includes(${JSON.stringify(text)}))`;
  const press = (text, label) => js(`(() => { const b = [...(${card(text)}?.querySelectorAll('button') ?? [])].find((x) => x.textContent.includes(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
  const open = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); };
  const openStations = async () => {
    await open('/live');
    const ok = await until(`!!${chip('24/7')}`, 30000);
    await js(`${chip('24/7')}?.click(); 1`);
    await until(`!!${card('Voidzero Community Radio')}`, 10000);
    return ok;
  };
  const playing = (part) => `[...document.querySelectorAll('audio')].some((m) => !m.paused && m.currentTime > 0 && m.currentSrc.includes(${JSON.stringify(part)}))`;

  await open('/privacy');
  await until('document.readyState === "complete"');
  await js(`${SEEN_WHATS_NEW} localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]'); 1`);
  t.ok('/live opens with a 24/7 tab', await openStations());

  // The order. A card with a show names the show.
  const headings = START_STATIONS.map((s) => s.feed?.title ?? s.name);
  t.equal('pinned, his list, then the newest start', await names(), [...headings, ...REST]);
  t.equal('the tabs show their numbers in brackets', await js(`['Live', '24/7'].map((l) => (${chip('24/7')}.parentElement.innerText.match(new RegExp(l.replace('/', '\\\\/') + '\\\\s*\\\\((\\\\d+)\\\\)', 'i')) ?? [])[1])`), ['1', String(headings.length + REST.length)]);
  const ax = (await send('Accessibility.getFullAXTree')).result.nodes.filter((n) => n.role?.value === 'button').map((n) => n.name?.value ?? '');
  t.ok('a screen reader hears the number of stations, and "1 show"', ax.some((n) => /24\/7\s*, /i.test(n) && n.endsWith(`, ${ALL} stations`)) && ax.some((n) => /Live\s*, 1 show$/i.test(n)), ax.filter((n) => /24\/7|Live/i.test(n)).join(' | '));
  t.equal('no start date on a station', await js(`${cards}.filter((a) => /started/i.test(a.innerText)).length`), 0);
  t.ok('no sideways scroll', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), await js('document.documentElement.scrollWidth + " / " + document.documentElement.clientWidth'));
  // WCAG 2.5.8: 24 x 24, or a 24px circle on its centre that meets no other control (the
  // ♡ SHOW chip is 18px tall from sm: on purpose, components/fav-heart.tsx). A phone gets no such pass.
  t.equal('every control on the page is at least 24 x 24', await js(`(() => {
    const all = [...document.querySelectorAll('main button, main a')].map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0);
    const clear = ([e, r]) => all.every(([o, q]) => { if (o === e) return true; const x = r.x + r.width / 2, y = r.y + r.height / 2;
      return Math.hypot(Math.max(q.left - x, 0, x - q.right), Math.max(q.top - y, 0, y - q.bottom)) >= 12; });
    return all.filter((c) => (c[1].width < 24 || c[1].height < 24) && (${metrics.mobile} || !clear(c))).map(([e, r]) => e.textContent.trim() + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  })()`), []);
  const strip = `${chip('24/7')}.parentElement`;
  t.equal('the three tabs stand on one line, inside the page', await js(`(() => { const r = [...${strip}.children].map((e) => e.getBoundingClientRect()); return [new Set(r.map((x) => Math.round(x.top))).size, Math.max(...r.map((x) => x.right)) <= innerWidth - 16]; })()`), [1, true]);
  await shot('stations');
  if (metrics.mobile) {
    await send('Emulation.setDeviceMetricsOverride', { ...metrics, width: 320 });
    await wait(300);
    t.ok('at 320px the tabs wrap and nothing scrolls sideways', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
    await shot('stations-320');
    await send('Emulation.setDeviceMetricsOverride', metrics);
    await wait(300);
  }

  // A station with no feed: it plays where it stands.
  const VZ = 'Voidzero Community Radio';
  t.equal('Voidzero has no show to open, to favorite, to share or to pay', await js(`[...${card(VZ)}.querySelectorAll('button, a, .stamp')].map((e) => (e.getAttribute('aria-label') ?? e.textContent).trim()).filter((x) => !/^Play |▶ PLAY|LIVE/.test(x))`), []);
  t.ok('▶ PLAY is there to press', await press(VZ, 'PLAY'));
  t.ok('...and it plays its stream', await until(playing('listen.voidzero.stream/radio'), 15000));
  t.equal('...on /live, with no page opened', await js('location.pathname + location.search'), '/live');
  t.ok('...and its card says so', await until(`/PLAYING/.test(${card(VZ)}.innerText)`, 5000));
  t.equal('...and no other card does', await js(`${cards}.filter((a) => /PLAYING/.test(a.innerText)).length`), 1);
  const bar = `document.querySelector(${JSON.stringify(MINI_BAR)})`;
  t.ok('the mini player names it', await until(`${bar}?.textContent.includes(${JSON.stringify(VZ)})`, 5000));
  t.equal('...with no BOOST', await js(`[...${bar}.querySelectorAll('button')].filter((b) => /boost|value block/i.test(b.title + b.textContent)).length`), 0);
  t.ok('...and says what it is, not its name twice', await js(`${bar}.textContent.includes('24-hour station')`), await js(`${bar}.textContent`));
  await js(`${bar}.click(); 1`);
  const fs = `document.querySelector('[aria-label="Close fullscreen player"]')`;
  const fsUp = `!!${fs} && getComputedStyle(${fs}).visibility !== 'hidden'`;
  t.ok('the big player opens', await until(fsUp, 10000));
  await wait(600);
  t.equal('...with no BOOST and no line about a feed', await js(`(() => { const up = [...document.querySelectorAll('button, p')].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); return [up.filter((e) => e.tagName === 'BUTTON' && /BOOST/.test(e.textContent)).length, up.filter((e) => /nobody to pay/.test(e.textContent)).length]; })()`), [0, 0]);
  t.equal('...and no ⋯ menu, which would be empty', await js(`document.querySelectorAll('[aria-label="More actions for this episode"]').length`), 0);
  t.ok('...no sideways scroll', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  await shot('player');
  await js(`${fs}.click(); 1`);
  await until(`!(${fsUp})`, 5000);

  // A dead stream breaks nothing.
  t.ok('▶ PLAY on a stream that answers 404', await press('#OO Stream', 'PLAY'));
  await wait(2500);
  t.ok('...it was asked, and the tab still stands with every card', played.includes(DEAD) && (await names()).length === ALL);
  t.ok('...and the next station plays', (await press('Voidzero V4V Music', 'PLAY')) && await until(playing('vz4vmusic'), 15000));

  // A station whose show's feed did not answer: the player says that, not "nobody to pay".
  t.ok('▶ PLAY on the station whose feed is down', await press('Accidentally Interesting', 'PLAY'));
  t.ok('...plays its stream', await until(playing('accidentallyinteresting.com'), 15000));
  await until(`!!${bar}?.querySelector('[data-boost-shut]')`, 5000);
  t.equal('...with BOOST closed because the feed was not read', await js(`${bar}.querySelector('[data-boost-shut]')?.dataset.boostShut ?? null`), 'unread');
  await openStations();

  // A station with a show: the show pays, whoever else is on that stream.
  t.ok('▶ PLAY on Bowl After Bowl', await press('Bowl After Bowl', 'PLAY'));
  t.ok('...plays its stream', await until(playing('stream.bowlafterbowl.com'), 15000));
  t.ok('...and opens the show', await until(`location.search.includes(${JSON.stringify(BAB.feed.guid)})`, 15000), await js('location.href'));
  t.ok('...with an open BOOST', await until(`[...(${bar}?.querySelectorAll('button') ?? [])].some((b) => b.title === 'Send a boost' && !b.disabled)`, 15000));
  t.ok('BOOST is there to press', await js(`(() => { const b = [...${bar}.querySelectorAll('button')].find((x) => x.title === 'Send a boost'); b?.click(); return !!b; })()`));
  t.ok('the boost names Bowl After Bowl and not Homegrown', await until(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.getClientRects().length); return !!d && d.innerText.includes('Bowl After Bowl') && !/Homegrown/.test(d.innerText); })()`, 15000));
  await shot('boost');

  // The Live tab, and a station's row on its own show page.
  await open('/live');
  t.ok('Homegrown is on the Live tab, with its start', await until(`/started/i.test(${card('Homegrown E2E')}?.innerText ?? '')`, 30000));
  await open(`/?podcast=${guidOf(990002)}`);
  t.ok('the show page of a station lists it live', await until(`/Old Radio live/.test(document.querySelector('main')?.innerText ?? '')`, 30000));
  t.ok('...with no "started"', !(await js(`/started/i.test(document.querySelector('main').innerText)`)));
  await shot('show-page');

  // The visitor's favorites come right after the pinned one.
  await js(`localStorage.setItem('bmb:favorites:guest', JSON.stringify({ [${JSON.stringify(guidOf(990002))}]: { id: 990002, podcastGuid: ${JSON.stringify(guidOf(990002))}, title: 'Old Radio', addedAt: 1 } })); 1`);
  await openStations();
  t.ok('a favorite station is second, after the pinned one', await until(`${cards}[1]?.textContent.includes('Old Radio') && ${cards}[0].textContent.includes(${JSON.stringify(VZ)})`, 10000), JSON.stringify(await names()));
  // The Nostr strip: the same numbers, from one show and one station on this machine's relay.
  const seeder = new WebSocket(relayUrl);
  await new Promise((r, j) => { seeder.onopen = r; seeder.onerror = j; });
  for (const [d, title] of [['one', 'E2E Nostr Show'], ['two', '24/7 E2E Chiptune']]) {
    const at = Math.floor(Date.now() / 1000);
    seeder.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 30311, created_at: at, content: '', tags: [['d', d], ['title', title], ['status', 'live'], ['starts', String(at - 600)], ['streaming', `https://s.e2e.invalid/${d}.m3u8`]] }, generateSecretKey())]));
  }
  await wait(300);
  await open('/live');
  const nostr = `[...document.querySelectorAll('main h3')].find((h) => /Live on Nostr/i.test(h.textContent))`;
  t.ok('the Nostr strip counts in brackets too', await until(`(() => { const x = ${nostr}?.parentElement?.innerText ?? ''; return /live\\s*\\(1\\)/i.test(x) && /24\\/7\\s*\\(1\\)/.test(x); })()`, 30000), await js(`${nostr}?.parentElement?.innerText ?? 'no Nostr heading'`));
  await js(`${nostr}?.scrollIntoView(); 1`);
  await shot('nostr-strip');
  // The light theme, for the reviewers' eyes.
  if (process.env.SHOT_DIR) { await js(`localStorage.setItem('bmb:theme', 'light'); 1`); await openStations(); await shot('stations-light'); }
  seeder.close();
  await relay.close();
  t.equal('the page asked for no socket and sent nothing off this machine', pageRefusals.filter((x) => !/^socket/.test(x)), []);
  await tab.send('Browser.close').catch(() => {});
}
if (runs('desktop')) await page('desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
if (runs('phone')) await page('phone', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
