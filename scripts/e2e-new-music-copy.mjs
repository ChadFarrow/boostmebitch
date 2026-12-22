#!/usr/bin/env node
/**
 * e2e: the first visitor after a deploy does not wait for the New music list.
 *
 * Chad, 2026-12-22, to "Should I have New music get the same saved copy as DeMu?": "Yes". A
 * deploy empties the CDN and every server instance, and a request with no list waits up to
 * 25 s for a rebuild that reads ~28 MB. Now the saved copy answers (`rosterWithCopy`,
 * lib/pi.ts). `check:democopy` pins the rules; this drives /api/new-music and, in a phone
 * sized browser, /music.
 *
 * The REAL production build, one server per step, with a fake Podcast Index (its music list
 * takes 3 s), a fake store and, for the red X's, a fake `pg` (scripts/roster-server.mjs).
 * Nothing is published.
 *
 *   npm run build && npm run e2e:newmusiccopy
 */
import { existsSync, rmSync } from 'node:fs';
import { checker, exit, launchChrome, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { APP, calls, file, json, lines, PORT, put, row, SLOW_MS, start, stop, until } from './roster-server.mjs';
import { DEMU_HIDE_AUTHORS, DEMU_HIDE_LIST } from '../lib/demu-hide-list.ts';
import { demuAlbumKey, demuTagGroup } from '../lib/demu-admin.ts';
import { DEMU_PLATFORM_GENERATORS, DEMU_TOOL_GENERATORS, generatorMatches } from '../lib/demu-generators.ts';

const KEY = 'new-music:1:preview:e2e';
const HOUR = 3600_000;
const REBUILD = '/podcasts/bymedium';
const X_ENV = { env: { E2E_HIDES: '1', COMMUNITY_DB_URL: 'postgres://fake/fake' } };

async function ask() {
  const t0 = performance.now();
  const r = await fetch(`${APP}/api/new-music`);
  const body = await r.json();
  return { ms: performance.now() - t0, body, ids: (body.albums ?? []).map((a) => a.id).sort((a, b) => a - b), cache: r.headers.get('cache-control'), tag: r.headers.get('vercel-cache-tag') };
}
// New music's copy is the one with no DeMu platform rule: found by the Wavlake album.
const isNew = (c) => c.albums.some((a) => a.id === 5);
const copy = () => Object.values(json('store.json')).find(isNew);
const editCopy = (fn) => { const all = json('store.json'); fn(Object.values(all).find(isNew)); put('store.json', all); };

const t = checker();
// 5 is on Wavlake, which DeMu refuses and New music keeps; 6 is on the code hide list.
const MUSIC = [
  ...[1, 2, 3, 4].map((id) => row(id)),
  row(5, { generator: 'Wavlake', url: 'https://wavlake.com/feed/music/5' }),
  row(6, { podcastGuid: DEMU_HIDE_LIST[0].guid }),
];
const LIST = [1, 2, 3, 4, 5];
const up = (extra = {}) => put('pi.json', { music: MUSIC, fresh: [], ...extra });
const down = () => up({ down: true });

const chrome = await launchChrome({ name: 'newmusiccopy' });
const { page } = chrome;
await page.send('Page.enable');
await page.send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const text = async () => (await page.js('document.body?.innerText')) ?? '';
/** Opens /music as a new visitor and waits for `want` on the page: how long it took. */
async function visit(want) {
  await page.send('Page.navigate', { url: 'about:blank' });
  await page.send('Network.clearBrowserCache');
  const t0 = performance.now();
  await page.send('Page.navigate', { url: `${APP}/music` });
  const seen = await until(async () => (await text()).includes(want), 15_000);
  return { seen, ms: Math.round(performance.now() - t0) };
}

try {
  up();
  console.log('A. no list anywhere: the one case that waits');
  await start();
  const page0 = visit('Album 5');
  t.ok('/music says that it is loading', await until(async () => /loading new music/i.test(await text()), 2800));
  const a0 = await page0;
  t.ok(`then shows the list (${a0.ms} ms)`, a0.seen && a0.ms >= SLOW_MS);
  t.equal('one rebuild', calls(REBUILD), 1);
  t.ok('the copy is saved', await until(() => existsSync(file('store.json'))));
  t.equal('for seven days, under a key of its own', lines('writes.log'), [`${KEY} ttl=604800`]);
  t.equal('with a generator text for every album', copy().texts.length, copy().albums.length);
  const a = await ask();
  t.equal('every host, and not the album on the hide list', a.ids, LIST);
  t.ok('the CDN may keep it, with its tag', /max-age=300, s-maxage=300, stale-while-revalidate=86400/.test(a.cache) && a.tag === 'new-music', `${a.cache} ${a.tag}`);
  const build = copy().build;
  await stop();

  console.log('B. a new server of the same deploy');
  await start();
  const b0 = await visit('Album 5');
  t.ok(`/music shows the list at once (${b0.ms} ms)`, b0.seen && b0.ms < SLOW_MS);
  const b = await ask();
  t.equal('the same answer, byte for byte', b.body, a.body);
  t.equal('the answer has no new field, and no generator text', Object.keys(b.body).sort(), ['albums', 'answered', 'fetchedAt']);
  await wait(500);
  t.equal('no rebuild', calls(REBUILD), 0);
  await stop();

  console.log('C. the first visit after a deploy');
  editCopy((c) => { c.build = 'last-deploy'; });
  await start();
  const c = await ask();
  t.ok(`answers at once (${Math.round(c.ms)} ms)`, c.ms < 1000);
  t.equal('the last known list', c.ids, LIST);
  t.equal('kept 15 s by the CDN and not at all by the browser', c.cache, 'public, max-age=0, s-maxage=15, stale-while-revalidate=86400');
  t.ok('the rebuild runs after the answer and saves its copy', await until(() => copy().build === build));
  t.ok('and drops the CDN\'s copy, by its own tag', await until(() => lines('drops.log').length === 1) && lines('drops.log')[0] === 'new-music', String(lines('drops.log')));
  const c2 = await Promise.all([ask(), ask(), ask()]);
  t.ok('the next visits get the usual five minutes, from one rebuild', c2.every((x) => /max-age=300, s-maxage=300,/.test(x.cache)) && calls(REBUILD) === 1);
  await stop();

  console.log('D. a copy three hours old, and an album that came');
  up({ music: [...MUSIC, row(7)] });
  editCopy((x) => { x.builtAt -= 3 * HOUR + 1000; x.checkedAt = x.builtAt; });
  await start();
  const d = await ask();
  t.ok(`answers at once (${Math.round(d.ms)} ms) with the list as it was`, d.ms < 1000 && d.ids.length === LIST.length);
  t.ok('the rebuild behind it adds the album', await until(() => copy().albums.some((x) => x.id === 7)));
  t.equal('the next visit has it', (await ask()).ids, [...LIST, 7]);
  await stop();

  console.log('E. Podcast Index is down on the first visit after a deploy');
  down();
  editCopy((x) => { x.build = 'last-deploy'; });
  const before = JSON.stringify(copy());
  await start();
  const e0 = await visit('Album 7');
  t.ok(`/music shows the last known list (${e0.ms} ms)`, e0.seen);
  await until(() => calls(REBUILD) === 1);
  await wait(1200);
  await ask(); await ask(); await wait(500);
  t.equal('the failed rebuild is not tried again at once', calls(REBUILD), 1);
  t.ok('and the good copy stays as it was', JSON.stringify(copy()) === before && lines('writes.log').length === 0);
  t.equal('nothing is dropped', lines('drops.log'), []);
  await stop();

  console.log('F. a deploy that hides an album: the rules that need no call run on the copy');
  editCopy((x) => {
    x.albums.find((y) => y.id === 2).podcastGuid = DEMU_HIDE_LIST[0].guid.toUpperCase();
    x.albums.find((y) => y.id === 3).author = DEMU_HIDE_AUTHORS[0];
    x.albums.find((y) => y.id === 4).url = 'https://feeds.rssblue.com/four';
  });
  await start();
  t.equal('a hidden album, a hidden author and a closed host never show', (await ask()).ids, [1, 5, 7]);
  await stop();

  console.log('G. a red X of /admin holds on a list from the copy');
  up();
  rmSync(file('store.json'));
  put('hides.json', []);
  await start(X_ENV);
  t.equal('with no X: every album', (await ask()).ids, LIST);
  await until(() => existsSync(file('store.json')));
  await stop();
  const tag = demuTagGroup('Sunami 2.1', [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS], generatorMatches).key;
  editCopy((x) => { x.texts.find((p) => p[0] === 3)[1] = 'Sunami 2.1'; });
  put('hides.json', [{ kind: 'album', key: demuAlbumKey({ id: 1, podcastGuid: 'guid-1' }) }, { kind: 'tag', key: tag }]);
  await start(X_ENV);
  const g0 = await visit('Album 5');
  const g = await text();
  t.ok('/music shows neither the X\'d album nor the album with the X\'d tag', g0.seen && !/Album [13]\b/.test(g) && /Album 2\b/.test(g) && /Album 4\b/.test(g), g.slice(0, 600));
  t.equal('nor does the answer', (await ask()).ids, [2, 4, 5]);
  t.equal('no rebuild was needed', calls(REBUILD), 0);
  t.ok('the copy keeps them, so an X can come off', [1, 3].every((id) => copy().albums.some((x) => x.id === id)));
  put('hides.json', []);
  await stop();
  await start(X_ENV);
  t.equal('and with the X\'s off they are back', (await ask()).ids, LIST);
  await stop();

  console.log('H. a copy this code did not write whole');
  editCopy((x) => { x.texts = x.texts.slice(1); });
  await start();
  const h = await visit('Album 5');
  t.ok(`is not shown: /music waits for a rebuild (${h.ms} ms)`, h.seen && h.ms >= SLOW_MS);
  t.equal('and has the right list', (await ask()).ids, LIST);
  t.ok('a whole copy takes its place', await until(() => copy().texts.length === LIST.length));
  await stop();

  console.log('I. a replaced deploy of the live site, at its own address, and the live site');
  await start({ env: { VERCEL_ENV: 'production', VERCEL_URL: `127.0.0.1:${PORT}` } });
  t.equal('the old address answers', (await ask()).ids, LIST);
  await wait(1000);
  t.equal('and saves and drops nothing', [lines('writes.log'), lines('drops.log')], [[], []]);
  await stop();
  await start({ env: { VERCEL_ENV: 'production', VERCEL_URL: 'app-abc.vercel.app' } });
  await ask();
  t.ok('the live site saves under production\'s own key', await until(() => lines('writes.log')[0] === 'new-music:1:production:e2e ttl=604800'), String(lines('writes.log')));
  await stop();

  console.log('J. DeMu\'s own copy and New music\'s do not mix');
  rmSync(file('store.json'));
  await start();
  await ask();
  await fetch(`${APP}/api/demu`).then((r) => r.json());
  t.ok('two copies', await until(() => lines('writes.log').length === 2) && new Set(lines('writes.log')).size === 2, String(lines('writes.log')));
  await stop();
  await start();
  const j = await fetch(`${APP}/api/demu`).then((r) => r.json());
  t.equal('DeMu has no Wavlake album, New music has', [j.albums.map((x) => x.id).sort(), (await ask()).ids], [[1, 2, 3, 4], LIST]);
  await stop();

  console.log('K. no copy, and Podcast Index down');
  rmSync(file('store.json'));
  down();
  await start();
  const k0 = await visit('Could not load new music.');
  t.ok('/music says that it could not load, never an empty list', k0.seen);
  const asked = calls(REBUILD);
  const k = await ask();
  t.ok('"not loaded", and no CDN keeps it', k.body.answered === false && /no-store/.test(k.cache), `${JSON.stringify(k.body)} ${k.cache}`);
  t.equal('a second request inside the minute asks Podcast Index nothing', calls(REBUILD), asked);
  t.ok('and no copy is saved', !existsSync(file('store.json')));
  await stop();
} catch (e) {
  t.fail('the run stopped', e?.stack ?? String(e));
}
await stop();
console.log(`\n${t.count} checks, ${t.fails} failed`);
await exit(t.fails ? 1 : 0);
