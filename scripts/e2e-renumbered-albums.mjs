// End-to-end for a song whose ALBUM GOT A NEW FEED GUID: an old show's time split
// names the old one, and the artist is paid anyway (`RENUMBERED_ALBUMS`,
// lib/moved-feeds.ts; docs/feeds.md, "An album whose feed got a new guid").
//
//   npm run build && npm run e2e:renumbered      # --headed to watch
//   ONLY=api | ONLY=browser runs one half (sections 1, and 2 to 4)
//
// `check:moved` pins the table and the rule. This drives the wiring, in the real
// production build, with NO NETWORK: a preload in the server answers for Podcast
// Index and for every feed host, and throws for any other host. So the hostile
// cases can be staged, which live data cannot do:
//   10-600 s    "Rule The World" by its old guid             -> The Doerfels are paid
//   610-700 s   the new guid now belongs to ANOTHER artist    -> the show, as before
//   710-800 s   right artist, but the song is not in the feed -> the show
//   810-900 s   a STRANGER published a feed under the old guid -> the artist, never him
//   910-1000 s  an ordinary song                              -> untouched
//   1010-1100 s a publisher feed's guid                       -> the boost names the album
//
// The wallet is a WebLN stand-in that records each keysend and moves nothing. The
// boost's note is stopped at `/api/nostr/*` in the browser and read there. No relay,
// no BoostBox, no Podcast Index: PI key and secret are made up here.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';
import { RENUMBERED_ALBUMS, renumberedAlbum } from '../lib/moved-feeds.ts';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 5189);
const APP = `http://127.0.0.1:${PORT}`;
const runs = (half) => !process.env.ONLY || process.env.ONLY === half;
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-renumbered-'));
const file = (n) => join(dir, n);
const t = checker();

// ---- the fake world ------------------------------------------------------------
const node = (c) => `02${c.repeat(64)}`;
const NODES = { show: node('1'), them: node('2'), copy: node('3'), momma: node('4'), fable: node('5'), thief: node('6'), plain: node('7'), pub: node('8') };
const row = (old) => {
  const r = renumberedAlbum(old);
  if (!r) throw new Error(`${old} has no row: this test needs it`);
  return r;
};
const THEM = row('e4ce7211-2982-5d6e-a20d-9ddd46bb893b');
const REMIX = row('31b7a861-a636-501c-b29a-4100231145f0');
const MOMMA = row('902ae9db-c74b-5fd4-bcf1-d206c19479b4');
const FABLE = row('f002a096-086e-48bb-8672-036b717d80ee');
const SHOW = 'aaaaaaaa-0000-4000-8000-000000000001';
const EPISODE = 'e2e-renumbered-episode';
const PLAIN = '11111111-0000-4000-8000-000000000001';
const PUBLISHER = '22222222-0000-4000-8000-000000000001';
const PUB_ALBUM = '33333333-0000-4000-8000-000000000001';
const SHOW_ID = 900001;
const EPISODE_ID = 910001;

const valueBlock = (name, address) => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${name}" type="node" address="${address}" split="100"/></podcast:value>`;
const rss = (o) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${o.title}</title><podcast:guid>${o.guid}</podcast:guid><itunes:author>${o.author}</itunes:author><podcast:medium>${o.medium ?? 'music'}</podcast:medium>${o.channel ?? ''}${(o.items ?? []).join('')}</channel></rss>`;
const item = (guid, title, body = '') => `<item><guid isPermaLink="false">${guid}</guid><title>${title}</title><itunes:duration>200</itunes:duration><enclosure url="https://media.e2e.example/${encodeURIComponent(guid)}.mp3" type="audio/mpeg" length="1"/>${body}</item>`;
const split = (start, duration, feedGuid, itemGuid) => `<podcast:valueTimeSplit startTime="${start}" duration="${duration}" remotePercentage="90"><podcast:remoteItem feedGuid="${feedGuid}" itemGuid="${itemGuid}"/></podcast:valueTimeSplit>`;

const WINDOWS = [
  { at: 10, len: 590, feed: THEM.old, item: 'song-them' },
  { at: 610, len: 90, feed: REMIX.old, item: 'song-remix' },
  { at: 710, len: 90, feed: MOMMA.old, item: 'song-that-left' },
  { at: 810, len: 90, feed: FABLE.old, item: 'song-fable' },
  { at: 910, len: 90, feed: PLAIN, item: 'song-plain' },
  { at: 1010, len: 90, feed: PUBLISHER, item: 'song-pub' },
];
const showValue = `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="E2E Show" type="node" address="${NODES.show}" split="100"/>${WINDOWS.map((w) => split(w.at, w.len, w.feed, w.item)).join('')}</podcast:value>`;

/** Podcast Index's feed records, and the document at each one's address. */
const FEEDS = [
  { id: SHOW_ID, guid: SHOW, title: 'E2E Show', author: 'E2E Host', medium: 'podcast', host: 'show', items: [item(EPISODE, 'E2E Episode', showValue)] },
  { id: 900002, guid: THEM.now, title: THEM.album, author: THEM.artist, host: 'them', items: [item('song-them', 'Rule The World', valueBlock('The Doerfels', NODES.them))] },
  { id: 900003, guid: REMIX.now, title: REMIX.album, author: 'Somebody Else', host: 'copy', items: [item('song-remix', 'Diaper In the Road', valueBlock('Somebody Else', NODES.copy))] },
  { id: 900004, guid: MOMMA.now, title: MOMMA.album, author: MOMMA.artist, host: 'momma', channel: valueBlock('Elijah Lied', NODES.momma), items: [item('another-song', 'Another Song')] },
  { id: 900005, guid: FABLE.now, title: FABLE.album, author: FABLE.artist, host: 'fable', items: [item('song-fable', 'The Whip', valueBlock('Fable', NODES.fable))] },
  { id: 900006, guid: FABLE.old, title: FABLE.album, author: FABLE.artist, host: 'thief', items: [item('song-fable', 'The Whip', valueBlock('Thief', NODES.thief))] },
  { id: 900007, guid: PLAIN, title: 'Plain Album', author: 'Plain Artist', host: 'plain', items: [item('song-plain', 'Plain Song', valueBlock('Plain Artist', NODES.plain))] },
  { id: 900008, guid: PUBLISHER, title: 'E2E Label', author: 'E2E Label', medium: 'publisher', host: 'label',
    channel: `<podcast:remoteItem medium="music" feedGuid="${PUB_ALBUM}" feedUrl="https://pubalbum.e2e.example/feed.xml"/>` },
];
const urlOf = (f) => `https://${f.host}.e2e.example/feed.xml`;
const docs = Object.fromEntries(FEEDS.map((f) => [`${f.host}.e2e.example`, rss(f)]));
docs['pubalbum.e2e.example'] = rss({ title: 'Pub Album', guid: PUB_ALBUM, author: 'Pub Artist', items: [item('song-pub', 'Pub Song', valueBlock('Pub Artist', NODES.pub))] });
const piFeeds = FEEDS.map((f) => ({
  id: f.id, podcastGuid: f.guid, title: f.title, author: f.author, medium: f.medium ?? 'music', url: urlOf(f),
  image: '', artwork: '', dead: 0, lastHttpStatus: 200, episodeCount: 1,
}));
const piEpisodes = [
  { id: EPISODE_ID, guid: EPISODE, title: 'E2E Episode', feedId: SHOW_ID, feedTitle: 'E2E Show', podcastGuid: SHOW, duration: 1200, datePublished: 1_700_000_000, enclosureUrl: 'https://media.e2e.example/show.mp3', enclosureType: 'audio/mpeg' },
  ...[[900002, 'song-them', 'Rule The World'], [900003, 'song-remix', 'Diaper In the Road'], [900005, 'song-fable', 'The Whip'], [900006, 'song-fable', 'The Whip'], [900007, 'song-plain', 'Plain Song']].map(([feedId, guid, title], i) => {
    const f = FEEDS.find((x) => x.id === feedId);
    return { id: 920000 + i, guid, title, feedId, feedTitle: f.title, podcastGuid: f.guid, duration: 200, datePublished: 1_700_000_000, enclosureUrl: `https://media.e2e.example/${guid}.mp3` };
  }),
];
writeFileSync(file('world.json'), JSON.stringify({ docs, piFeeds, piEpisodes }));
writeFileSync(file('down.json'), '[]');
writeFileSync(file('calls.log'), '');
writeFileSync(file('preload.cjs'), `
const fs = require('node:fs');
const dns = require('node:dns/promises');
const read = (n) => JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + '/' + n, 'utf8'));
const world = read('world.json');
const fake = (h) => h.endsWith('.e2e.example');
// safeFetch resolves each host before it asks it: a public address, never dialled.
const lookup = dns.lookup;
dns.lookup = async (h, o) => (fake(h) ? (o && o.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }) : lookup(h, o));
require('node:module').syncBuiltinESMExports();
const answer = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  fs.appendFileSync(${JSON.stringify(dir)} + '/calls.log', u.hostname + ' ' + u.pathname + u.search + '\\n');
  if (fake(u.hostname)) {
    const doc = world.docs[u.hostname];
    return doc ? new Response(doc, { headers: { 'content-type': 'application/rss+xml' } }) : new Response('', { status: 404 });
  }
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const at = u.pathname.replace('/api/1.0', '');
  const q = (n) => u.searchParams.get(n);
  if (at === '/podcasts/byguid') {
    if (read('down.json').includes(q('guid'))) return answer({}, 503);
    return answer({ status: 'true', feed: world.piFeeds.find((f) => f.podcastGuid === q('guid')) ?? [] });
  }
  if (at === '/podcasts/byfeedid') return answer({ feed: world.piFeeds.find((f) => String(f.id) === q('id')) ?? [] });
  if (at === '/episodes/byfeedid') return answer({ items: world.piEpisodes.filter((e) => q('id').split(',').includes(String(e.feedId))) });
  if (at === '/episodes/byguid') {
    const e = world.piEpisodes.find((x) => x.guid === q('guid') && (x.podcastGuid === q('podcastguid') || String(x.feedId) === q('feedid')));
    return e ? answer({ episode: e }) : answer({ status: 'false' }, 400);
  }
  return answer({});
};
`);

let server = null;
async function start() {
  server = spawn('node_modules/.bin/next', ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${file('preload.cjs')}`.trim(),
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '',
    }),
    stdio: process.env.DEBUG ? 'inherit' : 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${APP}/robots.txt`).then(() => true).catch(() => false)) return;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
const calls = () => readFileSync(file('calls.log'), 'utf8').split('\n').filter(Boolean);

await start();

// ---- 1. the server: who each window pays ----------------------------------------
if (runs('api')) {
  console.log('\n1. /api/value-splits: who each window pays');
  const ask = async () => (await (await fetch(`${APP}/api/value-splits?feedId=${SHOW_ID}&episodeId=${EPISODE_ID}`)).json()).splits ?? [];
  const seen = (s) => ({ pays: s?.value?.recipients?.map((r) => r.address) ?? null, title: s?.title ?? null, album: s?.parentFeedGuid ?? null });
  const nothing = { pays: null, title: null, album: null };
  const s = await ask();
  t.equal('every window is there, by the guids the show wrote', s.map((x) => [x.startTime, x.remoteItem?.feedGuid, x.remoteItem?.itemGuid]), WINDOWS.map((w) => [w.at, w.feed, w.item]));
  t.equal('the old guid pays the artist, and names the album\'s guid of today', seen(s[0]), { pays: [NODES.them], title: 'Rule The World', album: THEM.now });
  t.equal('a feed under the new guid with ANOTHER artist: nobody named, nothing taken from it', seen(s[1]), nothing);
  t.equal('the right artist without that song: no payee, not even the album\'s own block', seen(s[2]), nothing);
  t.equal('a stranger\'s feed under the old guid is not paid; the artist is', seen(s[3]), { pays: [NODES.fable], title: 'The Whip', album: FABLE.now });
  t.equal('an ordinary song is as it was', seen(s[4]), { pays: [NODES.plain], title: 'Plain Song', album: null });
  t.equal('a publisher\'s guid is as it was', seen(s[5]), { pays: [NODES.pub], title: 'Pub Song', album: PUB_ALBUM });

  const oldGuids = RENUMBERED_ALBUMS.map((r) => r.old);
  t.equal('no song is looked up under an old guid', calls().filter((c) => c.includes('/episodes/byguid') && oldGuids.some((g) => c.includes(g))), []);
  t.equal('the stranger\'s feed is never read', calls().filter((c) => c.startsWith('thief.')), []);

  writeFileSync(file('down.json'), JSON.stringify([THEM.now]));
  t.equal('Podcast Index fails on the album: nothing is claimed about the song', seen((await ask())[0]), nothing);
  writeFileSync(file('down.json'), '[]');
  t.equal('and the next ask pays it again', seen((await ask())[0]).pays, [NODES.them]);
  const live = await (await fetch(`${APP}/api/remote-item?feedGuid=${THEM.old}&itemGuid=song-them`)).json();
  t.equal('/api/remote-item answers the album and the artist for the old guid', live, { parentFeedGuid: THEM.now, feedTitle: THEM.album, artist: THEM.artist });
}

// ---- 2-4. the browser: what the wallet is asked to pay --------------------------
if (runs('browser')) {
  const wav = (seconds) => {
    const n = 8000 * seconds;
    const b = Buffer.alloc(44 + n, 128);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
    b.write('data', 36); b.writeUInt32LE(n, 40);
    return b;
  };
  const AUDIO = wav(1200);
  const { page } = await launchChrome({
    name: 'renumbered', autoplay: true,
    args: ['--disable-gpu', '--window-size=1280,900', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const { send, js, until } = page;
  const nostr = [];
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Fetch.enable', { patterns: [
    { resourceType: 'Media', requestStage: 'Request' }, { urlPattern: '*/api/nostr/*', requestStage: 'Request' }, { urlPattern: '*/api/lightning/boostbox*', requestStage: 'Request' },
  ] });
  page.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request, resourceType, networkId } = m.params;
    const reply = (responseCode, headers, body) => send('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })), body }).catch(() => {});
    if (resourceType === 'Media') {
      const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
      const from = range ? Number(range[1]) : 0;
      const to = Math.min(range?.[2] ? Number(range[2]) : from + 2 * 1024 * 1024 - 1, AUDIO.length - 1);
      await reply(range ? 206 : 200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), ...(range ? { 'content-range': `bytes ${from}-${to}/${AUDIO.length}` } : {}) }, AUDIO.subarray(from, to + 1).toString('base64'));
      return;
    }
    let post = request.postData;
    if (!post && request.hasPostData) post = (await send('Network.getRequestPostData', { requestId: networkId }).catch(() => ({})))?.result?.postData;
    nostr.push({ path: new URL(request.url).pathname, post: post ?? '' });
    await reply(403, { 'content-type': 'application/json' }, Buffer.from('{"error":"e2e: refused"}').toString('base64'));
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__legs = [];
    try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
    ${SEEN_WHATS_NEW}
    window.webln = {
      enable: async () => {}, isEnabled: async () => true,
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
      getBalance: async () => ({ balance: 1000000 }),
      keysend: async (a) => { window.__legs.push({ to: a.destination, sats: Number(a.amount), tlv: (a.customRecords || {})['7629169'] ?? null }); return { preimage: '00'.repeat(32) }; },
      sendPayment: async () => { throw new Error('e2e: keysend only'); },
      makeInvoice: async () => { throw new Error('e2e: keysend only'); },
    };` });

  const DIALOG = `document.querySelector('[role="dialog"]')`;
  const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
  const buttonIn = (re) => `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
  const BOOST = `document.querySelector('button[aria-label="Boost this episode"]')`;
  const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
  const PAUSE = `[...document.querySelectorAll('button[aria-label="Pause"]')].find((b) => b.offsetParent !== null)`;
  const dialogText = async () => String(await js(`${DIALOG}?.innerText ?? ''`)).replace(/\s+/g, ' ');

  async function open(extra = {}) {
    await send('Page.navigate', { url: `${APP}/privacy` });
    await until('document.readyState === "complete"');
    await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:rail_pref', 'webln');
      for (const [k, v] of Object.entries(${JSON.stringify(extra)})) localStorage.setItem(k, v); return 1; })()`);
    await send('Page.navigate', { url: `${APP}/?podcast=${SHOW}&episode=${EPISODE}` });
    return until(`!!${BOOST}`, 30000);
  }
  async function parkAt(sec) {
    await until(`!!(${PLAY})`, 20000);
    await js(`(${PLAY}).click()`);
    await until(`(() => { const a = document.querySelector('audio'); return !!a && a.readyState >= 1 && a.duration > ${sec}; })()`, 20000);
    await js(`(() => { document.querySelector('audio').currentTime = ${sec}; return 1; })()`);
    await wait(1200);
    return js(`Math.round(document.querySelector('audio')?.currentTime ?? -1)`);
  }
  async function boost(button) {
    await until(`!!(${FIELD})`, 20000);
    await js(`(() => { const f = ${FIELD}; f.focus(); f.select(); return 1; })()`);
    await send('Input.insertText', { text: '100' });
    await until(`!!(${button}) && !(${button}).disabled`, 20000);
    await wait(900); // the pay sheet's tap guard
    await js(`(${button})?.click()`);
  }
  async function legs() {
    let last = -1;
    for (let still = 0, i = 0; still < 8 && i < 80; i++) {
      const n = await js('window.__legs.length');
      still = n > 0 && n === last ? still + 1 : 0;
      last = n;
      await wait(250);
    }
    return JSON.parse(await js('JSON.stringify(window.__legs)')).map((l) => ({ ...l, b: JSON.parse(l.tlv ?? 'null') }));
  }
  const paid = (l) => [l.to, l.sats, l.b?.remote_feed_guid, l.b?.remote_item_guid];

  console.log('\n2. BOOST during the song');
  t.ok('the episode page opens', await open({ 'bmb:share_nostr': '1' }));
  t.ok('the player is inside the song', (await parkAt(30)) >= 10);
  await js(`document.querySelector('audio').pause()`);
  await js(`${BOOST}.click()`);
  await until(`/Rule The World/.test(${DIALOG}?.innerText ?? '')`, 20000);
  const said = await dialogText();
  t.ok('the window names the song', /Rule The World/.test(said), said.slice(0, 300));
  t.ok('and does not say it could not look the track up', !/look up the track/.test(said), said.slice(0, 300));
  await boost(buttonIn(/^send [\d,]+ sats?$/i));
  t.equal('90 sats go to the artist and 10 to the show, both naming the album of today', (await legs()).map(paid),
    [[NODES.them, 90, THEM.now, 'song-them'], [NODES.show, 10, THEM.now, 'song-them']]);
  for (let i = 0; i < 60 && !nostr.some((n) => n.post.includes('podcast:item:guid:')); i++) await wait(250);
  const note = nostr.map((n) => n.post).find((p) => p.includes('podcast:item:guid:song-them')) ?? '';
  t.ok('the note tags the song', note.includes('podcast:item:guid:song-them'), JSON.stringify(nostr).slice(0, 400));
  t.ok('under the album\'s guid of today, never the old one', note.includes(`podcast:guid:${THEM.now}`) && !note.includes(THEM.old), note.slice(0, 600));

  console.log('\n3. BOOST ALL');
  t.ok('the episode page opens', await open({ 'bmb:share_nostr': '0' }));
  const ALL = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all \\d+ tracks/i.test(b.textContent))`;
  await js(`document.querySelector('button[aria-label="More actions"]')?.click()`);
  t.ok('BOOST ALL is offered', await until(`!!(${ALL})`, 20000));
  await js(`(${ALL})?.click()`);
  await until(`!!(${buttonIn(/^boost [1-9]\d* tracks?$/i)})`, 20000);
  t.ok('it says which songs it could not place', /4 of 6 — 2 unresolved|2 unresolved/i.test(await dialogText()), (await dialogText()).slice(0, 400));
  await boost(buttonIn(/^boost [1-9]\d* tracks?$/i));
  const all = await legs();
  t.equal('four songs, each with its own artist\'s node and the album it is in', all.filter((l) => l.to !== NODES.show).map(paid), [
    [NODES.them, 90, THEM.now, 'song-them'], [NODES.fable, 90, FABLE.now, 'song-fable'], [NODES.plain, 90, PLAIN, 'song-plain'], [NODES.pub, 90, PUB_ALBUM, 'song-pub'],
  ]);
  t.equal('the show\'s share of the four', all.filter((l) => l.to === NODES.show).map((l) => l.sats), [10, 10, 10, 10]);
  t.ok('neither the copy nor the stranger is asked for a sat', !all.some((l) => [NODES.copy, NODES.thief, NODES.momma].includes(l.to)));

  console.log('\n4. Streaming during the song');
  t.ok('the episode page opens with streaming on', await open({ 'bmb:share_nostr': '0', 'bmb:stream_on': '1', 'bmb:stream_rate': '1000' }));
  t.ok('the player is inside the song', (await parkAt(30)) >= 10);
  await wait(9000);
  t.ok('the player\'s Pause is there', await until(`!!(${PAUSE})`, 10000));
  const before = await js('window.__legs.length'); // the show's own, paid as the song began
  await js(`(${PAUSE})?.click()`);
  await wait(2500);
  t.equal('the pause pays nobody', (await js('window.__legs.length')) - before, 0);
  // The press on play sends them (Chad, 2026-12-22; `e2e:heldsats`).
  await js(`([...document.querySelectorAll('button[aria-label="Play"]')].find((b) => b.offsetParent !== null))?.click()`);
  const streamed = (await legs()).filter((l) => l.b?.remote_item_guid === 'song-them');
  t.ok('the song\'s sats go to the artist', streamed.length > 0 && streamed.every((l) => l.to === NODES.them && l.sats > 0), JSON.stringify(await js('JSON.stringify(window.__legs)')).slice(0, 500));
  t.ok('naming the album of today, like the boost', streamed.every((l) => l.b.remote_feed_guid === THEM.now));
}

const strange = [...new Set(calls().map((c) => c.split(' ')[0]))].filter((h) => h !== 'api.podcastindex.org' && !h.endsWith('.e2e.example'));
t.ok('the server never asks musicindex.org', !strange.some((h) => h.includes('musicindex')), strange.join(' '));
console.log(t.fails ? `\n${t.fails} of ${t.count} FAILED` : `\n${t.count} checks passed`);
await exit(t.fails ? 1 : 0);
