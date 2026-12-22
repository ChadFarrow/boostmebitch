#!/usr/bin/env node
/**
 * e2e: an album that is on Wavlake and on the artist's own host is one row in each list,
 * and the copy that no list shows still opens by its link, with its own songs and payees.
 *
 * Chad, 2026-12-21: "if we find two copies of something we show the self hosted one over
 * Wavlake". `check:twocopies` pins the rule; this drives the wiring, on the REAL production
 * build, with a preload that answers for Podcast Index, every feed host and the Vercel
 * store from fixtures. No other host is reached, the keys are made up, nothing is published
 * and nothing is paid.
 *
 *   npm run build && npm run e2e:twocopies
 *   SHOT_DIR=/some/dir   also writes screenshots there
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checker, exit, launchChrome, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 4037);
const APP = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR;
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-twocopies-'));
const file = (n) => join(dir, n);
const put = (n, v) => writeFileSync(file(n), JSON.stringify(v));
const report = checker();
const t = { check: (label, cond, got) => report.ok(label, cond, got === undefined ? '' : `got ${typeof got === 'string' ? got : JSON.stringify(got)}`) };

// ── Fixtures: Longy's catalog of 2026-12-21, an artist who did not move, one nobody confirmed ──
const isWavlake = (url) => /(^|\.)wavlake\.com$/.test(new URL(url).hostname);
const catalog = JSON.parse(readFileSync('scripts/fixtures/longy-catalog.json', 'utf8'))
  .map(({ title, artist, url, songs }) => ({ title, artist, url, songs }));
catalog.push(
  { title: 'Potholes', artist: 'Stays Put', url: 'https://wavlake.com/feed/music/stays-1', songs: ['Potholes'] },
  { title: 'Gravel', artist: 'Stays Put', url: 'https://wavlake.com/feed/music/stays-2', songs: ['Gravel', 'Sand'] },
  { title: 'Dust', artist: 'Stays Put', url: 'https://stays-put.example/dust.xml', songs: ['Dust'] },
  { title: 'Anabranch', artist: 'Under the Mulga Groove', url: 'https://wavlake.com/feed/music/mulga-1', songs: ['Anabranch'] },
  { title: 'Anabranch', artist: 'Under the Mulga Groove', url: 'https://feeds.fountain.fm/mulga1', songs: ['Anabranch'] },
);
let wavlakeIds = 1000;
let otherIds = 5000;
const guidOf = (id) => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const feeds = catalog.map((f) => {
  const id = isWavlake(f.url) ? ++wavlakeIds : ++otherIds; // Wavlake's came first, as in Podcast Index
  return { ...f, id, guid: guidOf(id), payee: isWavlake(f.url) ? `wl${id}@wavlake.example` : `own${id}@artist.example` };
});
const now = Math.floor(Date.now() / 1000);
const piRow = (f) => ({
  id: f.id, podcastGuid: f.guid, title: f.title, author: f.artist, description: '', url: f.url, medium: 'music', dead: 0,
  image: '', artwork: '', generator: isWavlake(f.url) ? 'Wavlake' : 'MSP 2.0', newestItemPubdate: now - f.id, episodeCount: f.songs.length,
  valueBlock: '{"destinations":[{"name":"a"}]}', value: { model: { type: 'lightning' }, destinations: [{ name: 'a' }] },
});
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const value = (f) => `<podcast:value type="lightning" method="lnaddress"><podcast:valueRecipient name="${f.payee}" type="lnaddress" address="${f.payee}" split="100"/></podcast:value>`;
const xml = (f) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
<title>${esc(f.title)}</title><itunes:author>${esc(f.artist)}</itunes:author><podcast:guid>${f.guid}</podcast:guid><podcast:medium>music</podcast:medium>${value(f)}
${f.songs.map((s, i) => `<item><title>${esc(s)}</title><guid>${f.id}-${i}</guid><podcast:episode>${i + 1}</podcast:episode><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><enclosure url="https://audio.example/${f.id}/${i}.mp3" type="audio/mpeg" length="1000"/></item>`).join('\n')}
</channel></rss>`;
const isLongy = (artist) => /longy/i.test(artist); // two of the 35 name two more people
const longy = feeds.filter((f) => isLongy(f.artist));
const PUBLISHER = 'https://headstarts.uk/msp/publisher-feeds/both.xml';
const publisherXml = `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Both</title><podcast:medium>publisher</podcast:medium>
${longy.map((f) => `<podcast:remoteItem medium="music" feedGuid="${f.guid}" feedUrl="${esc(f.url)}"/>`).join('\n')}</channel></rss>`;
put('feeds.json', feeds.map((f) => ({ ...f, row: piRow(f), xml: xml(f) })));
writeFileSync(file('publisher.xml'), publisherXml);
put('mode.json', {});

/** The outside world, inside the server process. `mode.json` changes it while the server runs. */
writeFileSync(file('preload.cjs'), `
const fs = require('node:fs');
const dir = ${JSON.stringify(dir)};
const read = (n) => JSON.parse(fs.readFileSync(dir + '/' + n, 'utf8'));
const log = (n, line) => fs.appendFileSync(dir + '/' + n, line + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answer = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
require('node:dns/promises').lookup = async () => [{ address: '93.184.216.34', family: 4 }];
const feeds = read('feeds.json');
const byUrl = new Map(feeds.map((f) => [new URL(f.url).href, f]));
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  const at = url.pathname.replace('/api/1.0', '');
  const q = url.searchParams;
  if (url.hostname === 'tracking.podcastindex.org') return answer(feeds.map((f) => ({ id: f.id })));
  if (url.hostname !== 'api.podcastindex.org') {
    const mode = read('mode.json');
    log('reads.log', url.href);
    if (mode.slowMs) await sleep(mode.slowMs);
    if (url.href === ${JSON.stringify(PUBLISHER)}) return new Response(fs.readFileSync(dir + '/publisher.xml'));
    const f = byUrl.get(url.href);
    if (!f || (mode.gone && url.hostname.endsWith('wavlake.com'))) return new Response('gone', { status: 404 });
    return new Response(f.xml);
  }
  log('pi.log', at);
  if (at === '/search/byterm' || at === '/search/music/byterm') {
    const words = q.get('q').toLowerCase();
    return answer({ feeds: feeds.filter((f) => (f.artist + ' ' + f.title).toLowerCase().includes(words)).map((f) => f.row) });
  }
  if (at === '/podcasts/bymedium') return answer({ feeds: q.get('medium') === 'music' ? feeds.map((f) => f.row) : [] });
  if (at === '/podcasts/batch/byguid') return answer({ feeds: feeds.map((f) => f.row) });
  const one = (f) => answer({ feed: f ? f.row : [] });
  if (at === '/podcasts/byguid') return one(feeds.find((f) => f.guid === q.get('guid')));
  if (at === '/podcasts/byfeedid') return one(feeds.find((f) => String(f.id) === q.get('id')));
  if (at === '/podcasts/byfeedurl') return one(byUrl.get(new URL(q.get('url')).href));
  if (at === '/episodes/byfeedid') {
    const ids = q.get('id').split(',');
    return answer({ items: feeds.filter((f) => ids.includes(String(f.id))).flatMap((f) => f.songs.map((title, i) => ({
      id: f.id * 100 + i, title, guid: f.id + '-' + i, feedId: f.id, podcastGuid: f.guid, feedTitle: f.title, episode: i + 1,
      enclosureUrl: 'https://audio.example/' + f.id + '/' + i + '.mp3', enclosureType: 'audio/mpeg', datePublished: ${now} - f.id, duration: 100 }))) });
  }
  return answer({ feeds: [], items: [] });
};
globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({ cache: {
  get: async (k) => (fs.existsSync(dir + '/store.json') ? read('store.json')[k] : undefined),
  set: async (k, v, o) => {
    const all = fs.existsSync(dir + '/store.json') ? read('store.json') : {};
    all[k] = JSON.parse(JSON.stringify(v));
    fs.writeFileSync(dir + '/store.json', JSON.stringify(all));
    log('writes.log', o.name);
  },
} }) };
`);

// ── The server ───────────────────────────────────────────────────────────────
let server = null;
async function start() {
  for (const n of ['reads.log', 'pi.log', 'writes.log']) writeFileSync(file(n), '');
  server = spawn('node_modules/.bin/next', ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${file('preload.cjs')}`,
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', COMMUNITY_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'e2e', VERCEL_URL: '',
    }),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 150; i++) {
    if (await fetch(`${APP}/manifest.json`).then((r) => r.ok).catch(() => false)) return;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
async function stop() {
  const s = server;
  server = null;
  if (!s) return;
  const gone = new Promise((r) => s.once('exit', r));
  s.kill('SIGTERM');
  await gone;
}
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });

/** Reads of an album's feed; the search also reads the playlists' feeds, which are not this. */
const albumUrls = new Set(feeds.map((f) => new URL(f.url).href));
const reads = () => readFileSync(file('reads.log'), 'utf8').split('\n').filter((u) => albumUrls.has(u));
const forget = (n) => writeFileSync(file(n), '');
async function api(path) {
  const t0 = performance.now();
  const r = await fetch(APP + path);
  const body = await r.json();
  return { body, ms: Math.round(performance.now() - t0), cache: r.headers.get('cache-control') ?? '', status: r.status };
}
const doubles = (rows) => {
  const seen = new Set();
  return rows.map((r) => `${r.author}|${r.title.toLowerCase()}`).filter((k) => seen.has(k) || !seen.add(k));
};
const ofLongy = (rows) => rows.filter((r) => isLongy(r.author));
const wavlakeTapeUp = longy.find((f) => /^tape up/i.test(f.title) && isWavlake(f.url));
const ownTapeUp = longy.find((f) => /^tape up/i.test(f.title) && !isWavlake(f.url));

try {
  // ── A cold, slow set of feeds: the search does not wait for ever, and nothing wrong is kept ──
  put('mode.json', { slowMs: 1500 });
  await start();
  {
    const cold = await api('/api/search?q=longy');
    t.check('feeds that do not answer in time: a pair not read yet has both rows, and the answer comes inside 4 s', cold.body.feeds.length > longy.length - 9 && cold.ms < 4000, [cold.body.feeds.length, cold.ms]);
    t.check('...and no cache keeps that answer', /no-store/.test(cold.cache), cold.cache);
    await wait(6000);
    const next = await api('/api/search?q=longy');
    t.check('the reads finished behind it: the next search has one row per album', next.body.feeds.length === longy.length - 9 && /s-maxage/.test(next.cache), [next.body.feeds.length, next.cache]);
    t.check('what was read is saved', readFileSync(file('writes.log'), 'utf8').includes('album-copies:1:preview:e2e'));
  }

  // ── A new instance: the store answers, no feed is read ──
  await stop();
  put('mode.json', {});
  await start();
  {
    const saved = await api('/api/search?q=longy');
    t.check('a new server instance answers from the store, with no feed read', saved.body.feeds.length === longy.length - 9 && reads().length === 0, [saved.body.feeds.length, reads().length]);
    t.check('each Longy album is listed once', doubles(saved.body.feeds).length === 0, doubles(saved.body.feeds));
    const ids = new Set(saved.body.feeds.map((f) => f.id));
    t.check('the self-hosted "Tape Up" is the one', ids.has(ownTapeUp.id) && !ids.has(wavlakeTapeUp.id));
    const music = await api('/api/search?q=longy&type=music');
    t.check('MUSIC does the same', music.body.feeds.length === longy.length - 9 && doubles(music.body.feeds).length === 0, music.body.feeds.length);

    forget('reads.log');
    const same = await api('/api/search?q=stays');
    const want = feeds.filter((f) => f.artist === 'Stays Put').map((f) => f.id);
    t.check('an artist who did not move: the same rows in the same order, and no feed read', JSON.stringify(same.body.feeds.map((f) => f.id)) === JSON.stringify(want) && reads().length === 0, same.body.feeds.map((f) => f.id));
    const nobody = await api('/api/search?q=mulga');
    t.check('a pair that nobody confirmed stays two rows, and no feed is read', nobody.body.feeds.length === 2 && reads().length === 0, nobody.body.feeds.length);
    const times = [];
    for (let i = 0; i < 15; i++) times.push((await api(`/api/search?q=stays`)).ms);
    console.log(`  info a normal search, the median of 15: ${times.sort((a, b) => a - b)[7]} ms; Longy from the store: ${saved.ms} ms`);

    const pub = await api(`/api/publisher?feedUrl=${encodeURIComponent(PUBLISHER)}`);
    t.check('the publisher page: one row per album, and none counted as missing', pub.body.feeds?.length === longy.length - 9 && pub.body.listed === pub.body.feeds.length && /s-maxage/.test(pub.cache), [pub.body.feeds?.length, pub.body.listed, pub.cache]);
    const fresh = await api('/api/new-music');
    t.check('New music: one row per Longy album, everyone else as before', ofLongy(fresh.body.albums).length === longy.length - 9 && fresh.body.albums.length === feeds.length - 9, [ofLongy(fresh.body.albums).length, fresh.body.albums.length]);

    // Top: a stored count, so no relay is asked.
    const top = (f, count) => ({ guid: f.guid, id: f.id, title: f.title, author: f.artist, medium: 'music', url: f.url, count });
    const all = existsSync(file('store.json')) ? JSON.parse(readFileSync(file('store.json'), 'utf8')) : {};
    all[createHash('sha256').update('most-favorited:1:preview:e2e').digest('hex').slice(0, 32)] = {
      v: 1, countedAt: Date.now(), health: { countedAt: Date.now(), authors: 9, named: 9, eventRelays: 5, profileRelays: 3 }, podcasts: [],
      music: [top(wavlakeTapeUp, 5), top(ownTapeUp, 3), top(feeds.find((f) => f.title === 'Gravel'), 4)],
    };
    put('store.json', all);
    const best = await api('/api/most-favorited');
    t.check('Top: one row for the album, with its own count, highest first, and no feed address', JSON.stringify(best.body.music?.map((r) => [r.id, r.count, 'url' in r])) === JSON.stringify([[feeds.find((f) => f.title === 'Gravel').id, 4, false], [ownTapeUp.id, 3, false]]), best.body.music);
  }

  // ── Wavlake answers 404 for its copy: Podcast Index still knows its songs ──
  await stop();
  rmSync(file('store.json'), { force: true });
  put('mode.json', { gone: true });
  await start();
  {
    const gone = await api('/api/search?q=tape%20up');
    t.check('a Wavlake feed that is gone still gives way', JSON.stringify(gone.body.feeds.map((f) => f.id)) === JSON.stringify([ownTapeUp.id]), gone.body.feeds.map((f) => f.id));
  }
  put('mode.json', {});

  // ── The browser ──
  const { page } = await launchChrome({ name: 'twocopies', args: ['--window-size=1280,900', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const { send, js, jsOrThrow, until } = page;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
  const shot = async (name) => {
    if (!SHOT_DIR) return;
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (r.result?.data) writeFileSync(join(SHOT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const go = async (path) => {
    await send('Page.navigate', { url: APP + path });
    await wait(300);
    await until('document.readyState === "complete"', 20000);
  };
  const SEARCH = 'input[type="search"], input[placeholder*="earch"]';
  async function search(words, rowsWanted) {
    await go('/');
    await until(`!!document.querySelector('${SEARCH}')`, 15000);
    await jsOrThrow(`document.querySelector('${SEARCH}').focus()`);
    await send('Input.insertText', { text: words });
    await until(`document.querySelectorAll('[data-cover-play], main li').length >= ${rowsWanted}`, 15000);
    await wait(500);
  }
  const titles = () => jsOrThrow(`[...document.querySelectorAll('main li')].map((li) => li.querySelector('span.font-display.leading-tight')?.textContent.trim()).filter(Boolean)`);
  const sideways = () => js('document.documentElement.scrollWidth - document.documentElement.clientWidth');

  for (const [name, w, h, mobile] of [['phone', 390, 844, true], ['desktop', 1280, 900, false]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await search('longy', longy.length - 9);
    const seen = (await titles()).map((s) => s.toLowerCase());
    t.check(`${name}: the search for Longy shows ${longy.length - 9} albums`, seen.length === longy.length - 9, seen);
    t.check(`${name}: "Tape Up" stands there once, and no title stands there twice`, seen.filter((s) => s === 'tape up').length === 1 && new Set(seen).size === seen.length, seen);
    t.check(`${name}: nothing goes out of the screen at the side`, (await sideways()) <= 0, await sideways());
    await shot(`longy-${name}`);
    await search('stays', 3);
    t.check(`${name}: the artist who did not move has the same three rows`, JSON.stringify(await titles()) === JSON.stringify(['Potholes', 'Gravel', 'Dust']), await titles());
    await shot(`stays-put-${name}`);

    await go(`/?podcast=${wavlakeTapeUp.guid}`);
    const opened = await until(`document.body.innerText.includes(${JSON.stringify(wavlakeTapeUp.songs[1])})`, 15000);
    t.check(`${name}: the hidden Wavlake copy opens by its direct link, with its songs`, opened);
    await shot(`hidden-copy-${name}`);
  }
  const feed = await api(`/api/feed?id=${wavlakeTapeUp.id}`);
  const payees = new Set(feed.body.episodes.flatMap((e) => (e.value?.recipients ?? []).map((r) => r.address)));
  t.check('...and pays its own payee, not the self-hosted copy\'s', payees.size === 1 && payees.has(wavlakeTapeUp.payee), [...payees]);
} catch (e) {
  t.check('the script ran to its end', false, e instanceof Error ? e.stack : String(e));
}
await stop();
console.log(report.fails ? `\n${report.fails} of ${report.count} FAILED` : `\nall ${report.count} passed`);
await exit(report.fails ? 1 : 0);
