#!/usr/bin/env node
/**
 * e2e: nobody waits for a DeMu rebuild, and the list stays the same list.
 *
 * Chad, 2026-12-02: "when i click browse demu that page take a little bit to load". A
 * deploy empties the CDN and every server instance, so the first visitor after one waited
 * 4.4 to 5.4 s for a rebuild. Now the saved copy answers (lib/demu-copy.ts) and the refresh
 * runs after the answer. `check:democopy` pins the rules; this drives the wiring.
 *
 * It starts the REAL production build (`npm run build` first), one server per step, with a
 * preload that replaces three things only:
 * - Podcast Index: a small fake with a slow music list (3 s), which logs every call, so the
 *   request budget is counted and not guessed. No other host is reached;
 * - the Vercel request context: a store in a file, so it outlives a server as the Runtime
 *   Cache outlives a deploy, and a log of CDN drops;
 * - Postgres, in step L only: `pg` answers Chad's X's from a file. No database is reached.
 * The PI key and secret are made up here. Nothing is published, and no browser starts.
 *
 *   npm run build && npm run e2e:democopy
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checker, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';
import { DEMU_HIDE_LIST } from '../lib/demu-hide-list.ts';
import { demuTagGroup } from '../lib/demu-admin.ts';
import { DEMU_PLATFORM_GENERATORS, DEMU_TOOL_GENERATORS, generatorMatches } from '../lib/demu-generators.ts';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 5188);
const APP = `http://127.0.0.1:${PORT}`;
const SLOW_MS = 3000;
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-democopy-'));
const file = (n) => join(dir, n);
const json = (n) => JSON.parse(readFileSync(file(n), 'utf8'));
const put = (n, v) => writeFileSync(file(n), JSON.stringify(v));

const row = (id, extra = {}) => ({
  id, podcastGuid: `guid-${id}`, title: `Album ${id}`, author: `Artist ${id}`, image: `https://art.example/${id}.jpg`,
  artwork: `https://art.example/${id}.jpg`, url: `https://music.example/${id}.xml`, generator: 'Sovereign Feeds',
  dead: 0, newestItemPubdate: 1_760_000_000 + id, episodeCount: id, medium: 'music', lastParseTime: 1, ...extra,
});

/** The fake Podcast Index and the fake store, run inside the server process. */
const PRELOAD = `
const fs = require('node:fs');
const read = (n) => JSON.parse(fs.readFileSync(${JSON.stringify(dir)} + '/' + n, 'utf8'));
const log = (n, line) => fs.appendFileSync(${JSON.stringify(dir)} + '/' + n, line + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answer = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (url.hostname === '127.0.0.1') return new Response('', { status: 404 });
  const pi = read('pi.json');
  const at = url.pathname.replace('/api/1.0', '');
  log('calls.log', at);
  if (pi.down) return new Response('{}', { status: 503 });
  if (url.hostname === 'tracking.podcastindex.org') return answer(pi.music.map((f) => ({ id: f.id })));
  if (url.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + url.hostname);
  if (at === '/podcasts/bymedium') { await sleep(${SLOW_MS}); return answer({ feeds: pi.music }); }
  if (at === '/podcasts/batch/byguid') return answer({ feeds: [...pi.music, ...pi.fresh].map((f) => ({ podcastGuid: f.podcastGuid, valueBlock: '{"model":{"type":"lightning"},"destinations":[{"name":"a"}]}' })) });
  if (at === '/episodes/byfeedid') {
    const ids = url.searchParams.get('id').split(',').map(Number);
    if (ids.includes(743229)) return pi.noClock ? new Response('{}', { status: 503 }) : answer({ items: pi.clock ?? [] });
    if (pi.noTracks) return new Response('{}', { status: 503 });
    if (ids.includes(pi.flood)) return answer({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, feedId: pi.flood })) });
    return answer({ items: (pi.items ?? []).filter((i) => ids.includes(i.feedId)) });
  }
  if (at === '/recent/newfeeds') return answer({ feeds: pi.fresh.map((f) => ({ id: f.id, url: f.url, dead: 0, timeAdded: Math.floor(Date.now() / 1000) })) });
  if (at === '/podcasts/byfeedid') return answer({ feed: pi.fresh.find((f) => String(f.id) === url.searchParams.get('id')) ?? null });
  return answer({});
};
// Chad's red X's live in Postgres. With E2E_HIDES=1 the one query the page makes answers the
// rows of hides.json, so a tag X can be tested with no database. The route loads pg with
// import(), which shares the CJS module cache, so patching the Pool class here reaches it.
if (process.env.E2E_HIDES === '1') {
  const pg = require(require.resolve('pg', { paths: [process.cwd()] }));
  pg.Pool.prototype.query = async () => ({ rows: read('hides.json') });
}
if (process.env.E2E_STORE === '1') {
  globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({
    cache: {
      get: async (k) => (fs.existsSync(${JSON.stringify(dir)} + '/store.json') ? read('store.json')[k] : undefined),
      set: async (k, v, o) => {
        const all = fs.existsSync(${JSON.stringify(dir)} + '/store.json') ? read('store.json') : {};
        all[k] = JSON.parse(JSON.stringify(v));
        fs.writeFileSync(${JSON.stringify(dir)} + '/store.json', JSON.stringify(all));
        log('writes.log', o.name + ' ttl=' + o.ttl);
      },
    },
    purge: { dangerouslyDeleteByTag: async (t) => log('drops.log', String(t)) },
  }) };
}
`;
writeFileSync(file('preload.cjs'), PRELOAD);

let server = null;
async function start({ store = true, env = {} } = {}) {
  for (const n of ['calls.log', 'drops.log', 'writes.log']) writeFileSync(file(n), '');
  server = spawn('node_modules/.bin/next', ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `--require ${file('preload.cjs')}`, E2E_STORE: store ? '1' : '0',
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', COMMUNITY_DB_URL: '', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'e2e', VERCEL_URL: '', ...env,
    }),
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${APP}/robots.txt`).then(() => true).catch(() => false);
    if (up) return;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  const gone = new Promise((r) => s.once('exit', r));
  s.kill('SIGTERM');
  await gone;
}
process.on('exit', () => { server?.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

const lines = (n) => readFileSync(file(n), 'utf8').split('\n').filter(Boolean);
const calls = (path) => lines('calls.log').filter((c) => !path || c === path).length;
async function ask() {
  const t0 = performance.now();
  const r = await fetch(`${APP}/api/demu`);
  const body = await r.json();
  return { ms: performance.now() - t0, body, ids: (body.albums ?? []).map((a) => a.id).sort((a, b) => a - b), cache: r.headers.get('cache-control'), tag: r.headers.get('vercel-cache-tag') };
}
const copy = () => Object.values(json('store.json'))[0];
const editCopy = (fn) => { const all = json('store.json'); const k = Object.keys(all)[0]; fn(all[k]); put('store.json', all); };
const until = async (f, ms = 12_000) => { for (let t = 0; t < ms; t += 100) { if (f()) return true; await wait(100); } return false; };

const t = checker();
const HIDDEN = DEMU_HIDE_LIST[0].guid;
const MUSIC = [
  ...[1, 2, 3, 4].map((id) => row(id)),
  row(5, { generator: 'Wavlake' }),
  row(6, { podcastGuid: HIDDEN }),
];
put('pi.json', { music: MUSIC, fresh: [] });
const LIST = [1, 2, 3, 4];

try {
  console.log('A. no list anywhere: the one case that waits, as before');
  await start();
  const a = await ask();
  t.ok(`waits for the rebuild (${Math.round(a.ms)} ms)`, a.ms >= SLOW_MS);
  t.equal('the list is the rules\' list', a.ids, LIST);
  t.ok('the CDN may keep it, with its tag', /s-maxage=300, stale-while-revalidate=604800/.test(a.cache) && a.tag === 'demu-roster', `${a.cache} ${a.tag}`);
  t.ok('no generator text leaves the server', !JSON.stringify(a.body).includes('Sovereign') && !('texts' in a.body));
  t.ok('the copy is saved', await until(() => existsSync(file('store.json'))));
  t.equal('the copy lives seven days', lines('writes.log')[0], 'demu-roster:1:preview:e2e ttl=604800');
  const build = copy().build;
  await stop();

  console.log('B. a new server of the same deploy');
  await start();
  const b = await ask();
  t.ok(`answers at once (${Math.round(b.ms)} ms)`, b.ms < 1000);
  t.equal('the same ids', b.ids, LIST);
  t.equal('the same answer, byte for byte, but its time', { ...b.body, fetchedAt: 0 }, { ...a.body, fetchedAt: 0 });
  await wait(500);
  t.equal('no Podcast Index call at all', calls(), 0);
  await stop();

  console.log('C. the first visit after a deploy');
  editCopy((c) => { c.build = 'last-deploy'; });
  await start();
  const c = await ask();
  t.ok(`answers at once (${Math.round(c.ms)} ms)`, c.ms < 1000);
  t.equal('the same ids', c.ids, LIST);
  t.equal('an old deploy\'s list is kept 15 s by the CDN and not at all by the browser',
    c.cache, 'public, max-age=0, s-maxage=15, stale-while-revalidate=604800');
  t.equal('the answer has no new field', Object.keys(c.body).sort(), ['albums', 'answered', 'fetchedAt']);
  t.ok('the rebuild runs after the answer and saves its copy', await until(() => copy().build === build));
  t.equal('one rebuild', calls('/podcasts/bymedium'), 1);
  t.ok('and the CDN drops the old deploy\'s list, whose marks and covers may differ', await until(() => lines('drops.log').length === 1));
  const c2 = await Promise.all([ask(), ask(), ask()]);
  t.ok('and the next three visits start nothing', c2.every((x) => x.ms < 500) && calls('/podcasts/bymedium') === 1);
  t.ok('with the usual five minutes', c2.every((x) => /max-age=300, s-maxage=300,/.test(x.cache)), c2[0].cache);
  await stop();

  console.log('D. a new feed, five minutes after the last check');
  put('pi.json', { music: MUSIC, fresh: [row(7), row(8, { medium: 'podcast' })] });
  editCopy((x) => { x.checkedAt -= 6 * 60_000; });
  await start();
  const d = await ask();
  t.ok(`answers at once (${Math.round(d.ms)} ms)`, d.ms < 1000);
  t.equal('with the list as it was', d.ids, LIST);
  t.ok('the check adds the feed after the answer', await until(() => copy().albums.some((x) => x.id === 7)));
  t.ok('and drops the CDN\'s copy', await until(() => lines('drops.log').length === 1));
  t.equal('by its tag, once', lines('drops.log'), ['demu-roster']);
  t.equal('the next visit has it', (await ask()).ids, [...LIST, 7]);
  t.equal('no rebuild', calls('/podcasts/bymedium'), 0);
  t.equal('its generator text is saved with it', copy().texts.find(([id]) => id === 7), [7, 'Sovereign Feeds']);
  await stop();

  console.log('E. the next server does not look the same feeds up again');
  editCopy((x) => { x.checkedAt -= 6 * 60_000; });
  await start();
  t.equal('the added album is there', (await ask()).ids, [...LIST, 7]);
  t.ok('a check ran', await until(() => calls('/recent/newfeeds') === 1));
  await wait(800);
  t.equal('and looked up nothing', calls('/podcasts/byfeedid'), 0);
  await stop();

  console.log('F. Podcast Index is down on the first visit after a deploy');
  put('pi.json', { music: MUSIC, fresh: [], down: true });
  editCopy((x) => { x.build = 'last-deploy'; });
  await start();
  const f = await ask();
  t.ok(`answers at once (${Math.round(f.ms)} ms)`, f.ms < 1000 && f.body.answered === true);
  t.equal('the last known list', f.ids, [...LIST, 7]);
  await wait(1500);
  t.equal('the copy is untouched', copy().build, 'last-deploy');
  const tried = calls('/podcasts/bymedium');
  await ask(); await ask(); await wait(800);
  t.equal('a failed rebuild is not tried again at once', calls('/podcasts/bymedium'), tried);
  t.equal('and nothing is dropped', lines('drops.log'), []);
  t.ok('kept 15 s, so the next visit asks again', /s-maxage=15,/.test(f.cache), f.cache);
  await stop();

  console.log('G. a deploy that hides an album: the hide list runs on the copy');
  put('pi.json', { music: MUSIC, fresh: [], down: true });
  editCopy((x) => { x.albums.find((y) => y.id === 2).podcastGuid = HIDDEN.toUpperCase(); x.texts.find((p) => p[0] === 3)[1] = 'Wavlake'; });
  await start();
  t.equal('the hidden album and the platform album never show', (await ask()).ids, [1, 4, 7]);
  await stop();

  console.log('H. an album that left Podcast Index');
  put('pi.json', { music: MUSIC.filter((x) => x.id !== 4), fresh: [] });
  editCopy((x) => { x.albums.find((y) => y.id === 2).podcastGuid = 'guid-2'; x.texts.find((p) => p[0] === 3)[1] = 'Sovereign Feeds'; });
  await start();
  t.equal('the first visit shows the last known list', (await ask()).ids, [...LIST, 7]);
  t.ok('the rebuild drops the CDN\'s copy', await until(() => lines('drops.log').length === 1));
  t.equal('the next visit does not have it', (await ask()).ids, [1, 2, 3]);
  await stop();

  console.log('H2. a replaced deploy of the live site, opened at its own address');
  editCopy((x) => { x.build = 'next-deploy'; });
  await start({ env: { VERCEL_ENV: 'production', VERCEL_URL: `127.0.0.1:${PORT}` } });
  const prod = Object.keys(json('store.json'));
  const h2 = await ask();
  t.ok('answers', h2.body.answered === true && h2.ids.length === 3);
  await wait(SLOW_MS + 2500);
  t.equal('it saves nothing', [Object.keys(json('store.json')), lines('writes.log')], [prod, []]);
  t.equal('and drops nothing from the live site\'s CDN', lines('drops.log'), []);
  await stop();

  console.log('H3. the same deploy as the live site, at its domain');
  await start({ env: { VERCEL_ENV: 'production', VERCEL_URL: 'app-abc.vercel.app' } });
  await ask();
  t.ok('it saves', await until(() => lines('writes.log').length === 1));
  t.equal('under production\'s own key', lines('writes.log')[0], 'demu-roster:1:production:e2e ttl=604800');
  await stop();
  put('store.json', Object.fromEntries(Object.entries(json('store.json')).filter(([k]) => prod.includes(k))));

  console.log('I. a copy this code did not write whole');
  editCopy((x) => { x.albums[0].medium = 'podcast'; });
  await start();
  const i = await ask();
  t.ok(`is not shown: it rebuilds (${Math.round(i.ms)} ms)`, i.ms >= SLOW_MS);
  t.equal('the right list', i.ids, [1, 2, 3]);
  await stop();

  console.log('I2. three visits at once with no list: one rebuild, one save');
  rmSync(file('store.json'));
  await start();
  const i2 = await Promise.all([ask(), ask(), ask()]);
  t.ok('all three get the list', i2.every((x) => x.ids.length === 3));
  await until(() => lines('writes.log').length > 0);
  await wait(500);
  t.equal('one rebuild', calls('/podcasts/bymedium'), 1);
  t.equal('one save', lines('writes.log').length, 1);
  await stop();

  console.log('J. no store at all (off Vercel): as before');
  await start({ store: false });
  const j = await ask();
  t.ok(`waits for the rebuild (${Math.round(j.ms)} ms)`, j.ms >= SLOW_MS);
  t.equal('the right list', j.ids, [1, 2, 3]);
  t.ok(`the second visit does not (${Math.round((await ask()).ms)} ms)`, calls('/podcasts/bymedium') === 1);
  await stop();

  console.log('K. nothing anywhere and Podcast Index down');
  rmSync(file('store.json'));
  put('pi.json', { music: MUSIC, fresh: [], down: true });
  await start();
  const k = await ask();
  t.ok('"not loaded", never an empty list, and no CDN keeps it', k.body.answered === false && /no-store/.test(k.cache), `${JSON.stringify(k.body)} ${k.cache}`);
  t.ok('and no copy is saved', !existsSync(file('store.json')));
  await stop();
  console.log('M. what is new in an album (lib/demu-new.ts)');
  // The row id is the clock: two million an hour. `clock` is three weeks of a daily podcast.
  const NOW = Math.floor(Date.now() / 1000);
  const HOUR = 3600;
  const idAt = (sec) => 64_117_000_000 + Math.round(((sec - NOW) / HOUR) * 2_000_000);
  const clock = Array.from({ length: 21 }, (_, i) => NOW - 4 * HOUR - i * 24 * HOUR)
    .map((sec) => ({ id: idAt(sec), feedId: 743229, datePublished: sec - 300, dateCrawled: sec }));
  const song = (feedId, k, stored, extra = {}) => ({
    id: idAt(stored) + feedId, feedId, guid: `s-${feedId}-${k}`, title: `Song ${feedId}-${k}`,
    enclosureUrl: `https://a.example/${feedId}-${k}.mp3`, datePublished: stored, dateCrawled: stored, ...extra,
  });
  const items = [1, 2, 3, 4].flatMap((id) => [song(id, 1, NOW - (10 + id) * 24 * HOUR), song(id, 2, NOW - (10 + id) * 24 * HOUR)]);
  const oldAt = (id) => NOW - (10 + id) * 24 * HOUR;
  const seen = (r, id) => r.body.albums.find((x) => x.id === id)?.seenAt ?? 0;
  const about = (x, y) => Math.abs(x - y) < 2 * HOUR;
  const sixHours = () => editCopy((x) => { x.builtAt -= 6 * 3600_000 + 1000; });
  rmSync(file('store.json'), { force: true });
  put('pi.json', { music: MUSIC, fresh: [], clock, items });
  await start();
  const m = await ask();
  t.ok('with the store empty each album is dated by its tracks, none by today', LIST.every((id) => about(seen(m, id), oldAt(id))), JSON.stringify(m.body.albums.map((x) => [x.id, x.seenAt, oldAt(x.id)])));
  t.equal('one read for the tracks and one for the clock', calls('/episodes/byfeedid'), 2);
  t.ok('nothing is counted as a new track', m.body.albums.every((x) => !('newTracks' in x)));
  t.ok('the memory stays on the server', !JSON.stringify(m.body).includes('"known"'));
  t.ok('and is saved with the list', await until(() => existsSync(file('store.json')) && copy().known.length === 4));
  await stop();

  // Album 2 gets a track dated long ago; album 3 is only edited: every row read again just now.
  const added = song(2, 3, NOW - 2 * HOUR, { datePublished: NOW - 250 * 24 * HOUR });
  const edited = items.map((x) => (x.feedId === 3 ? { ...x, dateCrawled: NOW - 60, datePublished: NOW } : x));
  put('pi.json', { music: MUSIC, fresh: [], clock, items: [...edited, added] });
  sixHours();
  await start();
  const served = await ask();
  t.ok(`the visit that finds the list six hours old answers at once (${Math.round(served.ms)} ms)`, served.ms < 1000);
  t.ok('the rebuild drops the CDN\'s copy: the order changed though no album came or went', await until(() => lines('drops.log').length === 1));
  const m2 = await ask();
  t.ok('the album with a new track has today\'s date', about(seen(m2, 2), NOW - 2 * HOUR), `${seen(m2, 2)} ${NOW}`);
  t.equal('and says 1 new track', m2.body.albums.find((x) => x.id === 2).newTracks, 1);
  t.equal('the edited album did not move, nor did any other', [1, 3, 4].map((id) => seen(m2, id)), [1, 3, 4].map((id) => seen(m, id)));
  await stop();

  console.log('M2. its tracks, or the clock, cannot be read');
  for (const [why, patch] of [['the tracks', { noTracks: true }], ['the clock', { noClock: true }]]) {
    put('pi.json', { music: MUSIC, fresh: [], clock, items: [...edited, added], ...patch });
    sixHours();
    const built = copy().builtAt;
    await start();
    await ask();
    t.ok(`${why}: the rebuild still runs`, await until(() => copy().builtAt !== built));
    const x = await ask();
    t.equal(`${why}: every album keeps its date`, LIST.map((id) => seen(x, id)), LIST.map((id) => seen(m2, id)));
    t.equal(`${why}: and its count`, x.body.albums.find((y) => y.id === 2).newTracks, 1);
    t.equal(`${why}: nothing is dropped`, lines('drops.log'), []);
    await stop();
  }

  console.log('M3. the track goes, and comes back under a new row');
  put('pi.json', { music: MUSIC, fresh: [], clock, items: edited });
  sixHours();
  await start();
  await ask();
  t.ok('gone: the album is back where it was', await until(() => about(copy().albums.find((x) => x.id === 2).seenAt, oldAt(2))));
  await stop();
  put('pi.json', { music: MUSIC, fresh: [], clock, items: [...edited, { ...added, id: idAt(NOW - 600), dateCrawled: NOW - 600 }] });
  sixHours();
  await start();
  await ask();
  t.ok('back: at the time it first came, not at the time it returned', await until(() => copy().albums.find((x) => x.id === 2).seenAt === seen(m2, 2)), String(copy().albums.find((x) => x.id === 2).seenAt));
  await stop();

  console.log('M4. the memory outlives a deploy; a feed at a new address is not new');
  editCopy((x) => { x.build = 'last-deploy'; });
  // Album 4's feed moves: a new PI id and address, the same guid, all rows stored again today.
  const movedFeed = row(44, { podcastGuid: 'guid-4', newestItemPubdate: MUSIC[3].newestItemPubdate + 1, episodeCount: 2 });
  const movedSongs = items.filter((x) => x.feedId === 4).map((x) => ({ ...x, feedId: 44, id: idAt(NOW - 900) + x.id % 10 }));
  put('pi.json', { music: [...MUSIC.filter((x) => x.id !== 4), movedFeed], fresh: [], clock, items: [...edited, ...movedSongs] });
  await start();
  await ask();
  t.ok('the moved feed keeps its date', await until(() => copy().albums.some((x) => x.id === 44)) && copy().albums.find((x) => x.id === 44).seenAt === seen(m, 4), JSON.stringify(copy().albums.find((x) => x.id === 44)));
  await stop();

  console.log('M4b. one feed fills a call that the others are in');
  // With two rows of an odd kind, one of them dead and with a listed album's guid.
  const odd = [{ ...row(70), podcastGuid: 'guid-1', generator: 5, dead: 1 }, { ...row(71), generator: null }];
  put('pi.json', { music: [...MUSIC, ...odd], fresh: [], clock, items: edited, flood: 3 });
  sixHours();
  const floodBuilt = copy().builtAt;
  await start();
  await ask();
  t.ok('the rebuild runs', await until(() => copy().builtAt !== floodBuilt));
  t.ok('the call is read again in halves: the other albums are dated by their own tracks', [1, 2, 4].every((id) => about(copy().albums.find((x) => x.id === id).seenAt, oldAt(id))), JSON.stringify(copy().albums.map((x) => [x.id, x.seenAt])));
  t.equal('the one that fills it keeps its date', copy().albums.find((x) => x.id === 3).seenAt, seen(m, 3));
  t.ok('and the extra calls are few', calls('/episodes/byfeedid') <= 2 + 6, String(calls('/episodes/byfeedid')));
  await stop();

  console.log('M5. a new feed is dated by the second Podcast Index added it');
  put('pi.json', { music: MUSIC, fresh: [row(9, { newestItemPubdate: 1 })], clock, items: edited });
  editCopy((x) => { x.checkedAt -= 6 * 60_000; });
  await start();
  await ask();
  t.ok('the check adds it with that date', await until(() => copy().albums.some((x) => x.id === 9)) && Math.abs(copy().albums.find((x) => x.id === 9).seenAt - NOW) < 300, JSON.stringify(copy().albums.find((x) => x.id === 9)));
  await stop();
  rmSync(file('store.json'), { force: true });

  console.log('L. a tag X holds for a feed the new-feed check adds, on the FIRST answer that shows it');
  // Chad X'd the Sunami tag. The feed the check adds is a Sunami feed, so it must never be
  // listed, and a Sovereign Feeds feed added in the same check must be.
  const sunami = demuTagGroup('Sunami 2.1', [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS], generatorMatches);
  t.ok('the Sunami tag has a key', sunami.key !== '', JSON.stringify(sunami));
  const sovereign = demuTagGroup('Sovereign Feeds', [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS], generatorMatches);
  put('hides.json', [{ kind: 'tag', key: sovereign.key }]);
  rmSync(file('store.json'), { force: true });
  put('pi.json', { music: MUSIC, fresh: [] });
  await start({ env: { E2E_HIDES: '1', COMMUNITY_DB_URL: 'postgres://fake/fake' } });
  t.equal('control: a tag X on Sovereign Feeds hides every album the rebuild made', (await ask()).ids, []);
  await stop();
  put('hides.json', [{ kind: 'tag', key: sunami.key }]);
  rmSync(file('store.json'), { force: true });
  await start({ env: { E2E_HIDES: '1', COMMUNITY_DB_URL: 'postgres://fake/fake' } });
  t.equal('the list before the check', (await ask()).ids, LIST);
  t.ok('the copy is saved', await until(() => existsSync(file('store.json'))));
  await stop();
  put('pi.json', { music: MUSIC, fresh: [row(20, { generator: 'Sunami 2.1' }), row(21)] });
  editCopy((x) => { x.checkedAt -= 6 * 60_000; });
  await start({ env: { E2E_HIDES: '1', COMMUNITY_DB_URL: 'postgres://fake/fake' } });
  t.equal('the answer that starts the check has neither', (await ask()).ids, LIST);
  t.ok('the check adds both to the roster', await until(() => copy().albums.some((x) => x.id === 20) && copy().albums.some((x) => x.id === 21)));
  t.equal('with their generator texts', copy().texts.filter(([id]) => id >= 20), [[20, 'Sunami 2.1'], [21, 'Sovereign Feeds']]);
  const l = await ask();
  t.equal('the FIRST answer with a new album: the Sovereign feed shows, the X\'d Sunami feed does not', l.ids, [...LIST, 21]);
  await stop();
} catch (e) {
  t.fail('the run stopped', e?.stack ?? String(e));
}
await stop();
console.log(`\n${t.count} checks, ${t.fails} failed`);
process.exit(t.fails ? 1 : 0);
