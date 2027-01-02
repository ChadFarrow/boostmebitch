// End-to-end for what the live check remembers of a show (lib/live-feed-record.ts, docs/feeds.md
// "What the live check remembers"), on the real production build with NO NETWORK.
//
//   npm run build && npm run e2e:liverecord      # ONLY=api | page | load runs one part
//
// `check:liverecord` pins the rules. This drives the wiring: the real routes and the real page
// against a made-up Podcast Index that counts its calls, made-up feeds, and a server clock that
// this script moves. It shows that the FEED still says who is on air and who is paid, a minute
// after Podcast Index was last asked and an hour before it is asked again.
//
// `load` is the measurement: 30 listeners with 20 favorites each keep the Live page open for
// 5 minutes. It prints the number of calls, also on a build from before this existed.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, wait } from './cdp.mjs';
import { testServerEnv } from './test-server.mjs';

if (!existsSync('.next/BUILD_ID')) {
  console.error('No build. Run npm run build first.');
  process.exit(1);
}
const PORT = Number(process.env.E2E_PORT ?? 5197);
const APP = `http://127.0.0.1:${PORT}`;
const runs = (part) => !process.env.ONLY || process.env.ONLY.split(',').includes(part);
const dir = mkdtempSync(join(tmpdir(), 'bmb-e2e-liverecord-'));
const t = checker();

// ---- the made-up world ----------------------------------------------------------
const node = (c) => `02${c.repeat(64)}`;
const block = (name, address) => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${name}" type="node" address="${address}" split="100"/></podcast:value>`;
const now = Math.floor(Date.now() / 1000);
const iso = (s) => new Date(s * 1000).toISOString();
const guidOf = (id) => `${String(id).padStart(8, '0')}-0000-4000-8000-000000000001`;
const urlOf = (id, host = 'old') => `https://${host}.e2e.example/${id}.xml`;
/** A feed whose one live item has this `status` and pays `payee`; no status: no live item. */
const rss = (id, status, payee = node('b')) => `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Show ${id}</title><podcast:guid>${guidOf(id)}</podcast:guid>${
  status ? `<podcast:liveItem status="${status}" start="${iso(status === 'live' ? now - 600 : now + 86400)}" end="${iso(status === 'live' ? now + 36000 : now + 90000)}"><title>Show ${id} tonight</title><guid isPermaLink="false">live-${id}</guid><enclosure url="https://media.e2e.example/${id}" type="audio/mpeg" length="1"/>${block('Host', payee)}</podcast:liveItem>` : ''
}<item><guid isPermaLink="false">${id}-1</guid><title>Episode one</title><enclosure url="https://media.e2e.example/${id}.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`;
// Podcast Index names a payee of its own, which nobody may ever see or pay.
const STALE_PAYEE = node('9');

writeFileSync(join(dir, 'preload.cjs'), `
const w = { docs: {}, moved: {}, gone: [], refuse: null, skew: 0 };
let calls = [];
const real = Date.now;
Date.now = () => real() + w.skew;
if (process.send) process.on('message', (m) => {
  Object.assign(w.docs, m.docs); delete m.docs; Object.assign(w.moved, m.moved); delete m.moved;
  w.skew += m.later ?? 0; delete m.later; Object.assign(w, m);
  process.send({ calls }); calls = [];
});
const dns = require('node:dns/promises');
const lookup = dns.lookup;
// safeFetch resolves each host before it asks it: a public address, never dialled.
dns.lookup = async (h, o) => (h.endsWith('.e2e.example') ? (o && o.all ? [{ address: '93.184.216.34', family: 4 }] : { address: '93.184.216.34', family: 4 }) : lookup(h, o));
require('node:module').syncBuiltinESMExports();
const json = (v, status = 200, headers = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const QUIET = ${JSON.stringify(rss(0))};
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (u.hostname.endsWith('.e2e.example')) {
    if (w.gone.includes(u.href)) return new Response('gone', { status: 404 });
    return new Response(w.docs[u.href] ?? QUIET, { headers: { 'content-type': 'application/rss+xml' } });
  }
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const at = u.pathname.replace('/api/1.0', ''), id = Number(u.searchParams.get('id'));
  if (at === '/podcasts/byfeedid') calls.push(id); else calls.push(at);
  await new Promise((r) => setTimeout(r, 30)); // so that requests can meet
  if (w.refuse) return json({}, 429, { 'retry-after': w.refuse });
  if (at === '/episodes/live') return json({ items: [] });
  if (at === '/podcasts/byfeedid' && (id >= 990000 || w.moved[id])) return json({ feed: {
    id, podcastGuid: '', title: 'Show ' + id, author: 'E2E', medium: 'podcast', url: w.moved[id] ?? 'https://old.e2e.example/' + id + '.xml', image: '', artwork: '',
    value: { model: { type: 'lightning', method: 'keysend' }, destinations: [{ name: 'Stale', type: 'node', address: ${JSON.stringify(STALE_PAYEE)}, split: 100 }] },
  } });
  if (at === '/podcasts/byfeedid') return json({ feed: [] });
  return json({});
};
`);

const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT), '-H', '127.0.0.1'], {
  env: testServerEnv({
    ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${join(dir, 'preload.cjs')}`.trim(),
    PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '',
  }),
  stdio: [...(process.env.DEBUG ? ['inherit', 'inherit', 'inherit'] : ['ignore', 'ignore', 'ignore']), 'ipc'],
});
process.on('exit', () => { server.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
for (let i = 0; ; i++) {
  if (await fetch(`${APP}/robots.txt`).then(() => true, () => false)) break;
  if (i > 150) { console.error('next start did not come up'); process.exit(1); }
  await wait(100);
}
/** Change the world; answers what Podcast Index was asked since the last time. */
const world = (change = {}) => new Promise((r) => { server.once('message', (m) => r(m.calls)); server.send(change); });
const MIN = 60_000;

const mine = async (...ids) => {
  const r = await fetch(`${APP}/api/live-shows?feeds=${ids.join(',')}&only=feeds`);
  return { status: r.status, cache: r.headers.get('cache-control'), ...(await r.json()) };
};
const live = (a) => (a.items ?? []).filter((s) => s.liveStatus === 'live').map((s) => s.feedId).sort();
const payee = (a, id) => a.items?.find((s) => s.feedId === id)?.value?.recipients?.[0]?.address ?? null;

// ---- 1. the routes ----------------------------------------------------------------
if (runs('api')) {
  console.log('\n1. /api/live-shows: the feed says who is on air, and Podcast Index is asked once');
  const A = 990001, B = 990002;
  await world({ docs: { [urlOf(A)]: rss(A), [urlOf(B)]: rss(B, 'pending') } });
  const first = await mine(A, B);
  t.equal('nobody is on air, and one show has a schedule', [live(first), first.items.map((s) => s.liveStatus)], [[], ['pending']]);
  t.equal('Podcast Index was asked once for each show', (await world({ later: MIN, docs: { [urlOf(A)]: rss(A, 'live') } })).sort(), [A, B]);
  const on = await mine(A, B);
  t.equal('a minute later a show is on air, from its feed', [live(on), on.items.find((s) => s.feedId === A)?.feedTitle], [[A], `Show ${A}`]);
  t.equal('...with nothing asked of Podcast Index', await world({ later: MIN, docs: { [urlOf(A)]: rss(A, 'live', node('c')) } }), []);
  t.equal('the feed named the payee', payee(on, A), node('b'));
  const other = await mine(A);
  t.equal('the feed changes the payee: the next answer has the new one', payee(other, A), node('c'));
  t.equal('...and the payee that Podcast Index lists is in no answer', [first, on, other].some((a) => JSON.stringify(a).includes(STALE_PAYEE)), false);
  await world({ later: MIN, docs: { [urlOf(A)]: rss(A) } });
  t.equal('the show ends: a minute later it is gone', live(await mine(A, B)), []);
  t.equal('...still with nothing asked', await world({ later: 61 * MIN }), []);
  await mine(A, B);
  t.equal('after an hour it asks again', (await world()).sort(), [A, B]);
  await Promise.all([mine(990003), mine(990003), mine(990003)]);
  t.equal('three listeners at the same moment: one call', await world(), [990003]);

  console.log('\n2. A show that moves');
  const M = 990010, D = 990011;
  await world({ docs: { [urlOf(M)]: rss(M, 'live'), [urlOf(D)]: rss(D) } });
  t.equal('it is on air at the old address', live(await mine(M, D)), [M]);
  await world({ later: 6 * MIN, gone: [urlOf(M), urlOf(D)], moved: { [M]: urlOf(M, 'new') }, docs: { [urlOf(M, 'new')]: rss(M, 'live', node('d')) } });
  const moved = await mine(M, D);
  t.equal('the old address fails: the new one is read at once', [live(moved), moved.items[0]?.feedUrl, payee(moved, M)], [[M], urlOf(M, 'new'), node('d')]);
  t.equal('...for one call each, also for a host that is only down', (await world({ later: MIN })).sort(), [M, D]);
  t.equal('the next poll has the new address', live(await mine(M, D)), [M]);
  t.equal('...and asks nothing, while the other host is still down', await world(), []);

  // The feed at the remembered address names the payee, so that address may not get old on air.
  const P = 990012;
  await world({ docs: { [urlOf(P)]: rss(P, 'live') } });
  await mine(P);
  await world({ later: 10 * MIN, moved: { [P]: urlOf(P, 'new') }, docs: { [urlOf(P, 'new')]: rss(P, 'live', node('e')) } });
  t.equal('a show on air moves, and its old feed still answers: for 15 minutes nothing is asked', [live(await mine(P)), await world({ later: 6 * MIN })], [[P], []]);
  const paid = await mine(P);
  t.equal('...then the feed of today names the payee', [live(paid), payee(paid, P)], [[P], node('e')]);
  t.equal('...for one call', await world({ later: MIN }), [P]);
  await mine(P);
  t.equal('...and none a minute later', await world(), []);
  // A station of the hand-made list is no live item: its payee is the show's own block.
  const O = 150842;
  const channel = (to) => rss(O).replace('<item>', `${block('Host', to)}<item>`);
  const station = async () => payee(await (await fetch(`${APP}/api/live-shows`)).json(), O);
  await world({ moved: { [O]: urlOf(O) }, docs: { [urlOf(O)]: channel(node('b')) } });
  const before = await station();
  await world({ later: 16 * MIN, moved: { [O]: urlOf(O, 'new') }, docs: { [urlOf(O, 'new')]: channel(node('e')) } });
  t.equal('a station of the shared list, whose show moved: after 15 minutes too', [before, await station()], [node('b'), node('e')]);
  await world();

  console.log('\n3. Podcast Index refuses');
  const N = 990020;
  await world({ refuse: '90', docs: { [urlOf(N)]: rss(N, 'live') } });
  const part = await mine(M, N);
  t.equal('the known show is served, and the one nobody could ask about is named', [part.status, live(part), part.notAsked], [200, [M], [N]]);
  t.equal('...and no cache keeps that answer', part.cache, 'no-store');
  t.equal('a show that is not known at all: the refusal, never an empty list', [(await mine(N)).status, (await mine(N)).items ?? null], [429, null]);
  t.equal('...for one call in all', await world(), [N]);
  t.equal('the shared list asks nothing either', [(await fetch(`${APP}/api/live-shows`)).status, await world({ later: 91_000, refuse: null })], [429, []]);
  const back = await mine(M, N);
  t.equal('after the time it named, the show is there', [live(back), back.notAsked ?? null], [[M, N], null]);
  await world({ later: 62 * MIN, refuse: '90' });
  const old = await mine(M, N);
  t.equal('a refusal after the hour: the old records serve, and that is a whole answer', [live(old), old.notAsked ?? null, old.cache], [[M, N], null, 'private, max-age=30']);
  await world({ refuse: null, later: 91_000 });

  console.log('\n4. The two routes beside it');
  const S = 990030;
  await world({ docs: { [urlOf(S)]: rss(S, 'live') } });
  const status = async () => (await (await fetch(`${APP}/api/live-status?id=${S}`)).json()).items?.map((i) => i.status);
  t.equal('/api/live-status: on air', await status(), ['live']);
  await world({ later: MIN, docs: { [urlOf(S)]: rss(S, 'live', node('e')) } });
  const value = async () => { const r = await (await fetch(`${APP}/api/live-value?feedId=${S}&guid=live-${S}`)).json(); return r.value?.recipients?.[0]?.address; };
  t.equal('/api/live-value pays who the feed names', await value(), node('e'));
  t.equal('...and asks Podcast Index for the address of the feed', await world({ later: MIN, docs: { [urlOf(S)]: rss(S) } }), [S]);
  t.equal('/api/live-status: ended, from the feed', await status(), []);
  t.equal('...with nothing asked', await world(), []);
  await value();
  t.equal('/api/live-value asks each time', await world(), [S]);
}

// ---- 2. the page ------------------------------------------------------------------
if (runs('page')) {
  console.log('\n5. The Live page of a listener with favorites');
  const A = 990101, B = 990102, NEW = 990103;
  await world({ docs: { [urlOf(A)]: rss(A, 'pending'), [urlOf(B)]: rss(B, 'pending'), [urlOf(NEW)]: rss(NEW, 'live') } });
  const { page } = await launchChrome({ name: 'liverecord', clock: true, args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const { send, js, until, skip } = page;
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // The shared list comes from the CDN, which is not here: an empty one, made now.
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/live-shows', requestStage: 'Request' }] });
  page.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, body: Buffer.from('{"items":[],"unverifiedFeeds":0,"truncated":false,"rosterFeeds":9,"podping":"ok"}').toString('base64'), responseHeaders: [{ name: 'content-type', value: 'application/json' }] }).catch(() => {});
  });
  const has = (id) => `[...document.querySelectorAll('main article')].some((a) => a.textContent.includes('Show ${id}'))`;
  const tab = (label) => `[...document.querySelectorAll('main button[aria-pressed]')].find((b) => b.textContent.includes('${label}'))`;
  const banner = `/Couldn.t check what.s on air/.test(document.body.innerText)`;
  const shot = async (name) => {
    if (!process.env.SHOT_DIR) return;
    mkdirSync(process.env.SHOT_DIR, { recursive: true });
    writeFileSync(join(process.env.SHOT_DIR, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  };
  const open = async (...ids) => {
    await send('Page.navigate', { url: `${APP}/privacy` });
    await until(`location.pathname === '/privacy' && document.readyState === 'complete'`, 30000);
    const favs = Object.fromEntries(ids.map((id, i) => [guidOf(id), { id, podcastGuid: guidOf(id), title: `Show ${id}`, addedAt: i + 1 }]));
    await js(`${SEEN_WHATS_NEW} localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]'); localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))}); 1`);
    await world();
    await send('Page.navigate', { url: `${APP}/live` });
  };
  const ours = (calls) => calls.filter((c) => c >= 990100).sort();
  /** A minute on the page and on the server, and with it the page's next poll. */
  const poll = async (change = {}) => { await world({ later: MIN, ...change }); await skip(61_000); };

  await open(A, B);
  t.ok('two favorites with a schedule', await until(`${has(A)} && ${has(B)}`, 30000));
  t.equal('Podcast Index is asked once for each', ours(await world()), [A, B]);
  await poll({ docs: { [urlOf(A)]: rss(A, 'live') } });
  t.ok('a favorite goes live: the next poll has it on Live', await until(`/\\(1\\)/.test(${tab('Live')}?.textContent) && (${tab('Live')}.click(), true) && ${has(A)}`, 10000));
  await poll({ later: 6 * MIN, gone: [urlOf(A)], moved: { [A]: urlOf(A, 'new') }, docs: { [urlOf(A, 'new')]: rss(A, 'live') } });
  await wait(500);
  t.equal('its feed moves: it stays on air, for one call', [await js(has(A)), ours(await world())], [true, [A]]);
  await shot('live');

  await world({ refuse: '90' });
  await open(A, B, NEW);
  t.ok('a new favorite while Podcast Index refuses: the page shows what it has', await until(has(A), 30000));
  t.equal('...says that it could not check everything, and asked one time', [await until(banner, 5000), await js(has(NEW)), ours(await world({ refuse: null, later: 91_000 }))], [true, false, [NEW]]);
  await shot('refused');
  await js(`[...document.querySelectorAll('main button')].find((b) => b.textContent.includes('RETRY'))?.click(); 1`);
  t.ok('RETRY after the refusal brings it', await until(`${has(NEW)} && ${has(A)} && !(${banner})`, 10000));

  await poll({ docs: { [urlOf(A, 'new')]: rss(A) } });
  t.ok('the first show ends: the next poll takes it off', await until(`!(${has(A)}) && ${has(NEW)}`, 10000));
  t.ok('no sideways scroll at 390px', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  await page.send('Browser.close').catch(() => {});
}

// ---- 3. the measurement -------------------------------------------------------------
if (runs('load')) {
  console.log('\n6. 30 listeners, 20 favorites each, 5 minutes');
  for (const [what, base, pool, most] of [['each with their own shows', 991000, 600, 600], ['shows from the same hundred', 992000, 100, 100]]) {
    await world({ later: MIN });
    let calls = 0, answers = 0;
    for (let minute = 0; minute < 5; minute++) {
      const all = await Promise.all(Array.from({ length: 30 }, (_, n) => mine(...Array.from({ length: 20 }, (_, i) => base + ((n * 20 + i) % pool)))));
      answers += all.filter((a) => a.status === 200).length;
      calls += (await world({ later: MIN })).length;
    }
    console.log(`  ${what}: ${calls} calls to Podcast Index for ${answers} answers`);
    t.ok(`${what}: one call for a show`, answers === 150 && calls <= most, `${calls} calls, ${answers} answers`);
  }
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
