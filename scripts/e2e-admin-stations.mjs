// End-to-end for /admin › Stations (components/admin/admin-stations.tsx, app/api/live-shows/admin,
// lib/live-stations-store.ts; docs/feeds.md "24-hour stations"), in the real production build,
// with a LOCAL Postgres and no network.
//
//   npm run build
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres npm run e2e:adminstations
//   (--headed to watch, SHOT_DIR=<dir> saves pictures)
//   ONLY=api | desktop | phone runs one part. Side by side, each needs a database and an
//   E2E_PORT of its own (it takes two ports: the second server is part of api).
//
// The database may be EMPTY: the first save must make its own table. This script DROPS
// `live_stations` at its start and its end, so it refuses a database that is not on this machine.
//
// It drives: the guard of both routes; every refusal of an address, also a public name that
// points at a private address; add, change, pin, remove, hide and show, each one read back from
// the database AND from the public /api/live-shows; that a show's payee comes from its feed,
// whatever the request says; a second server that never saved (the shared copy); a database that
// goes away; and the section itself at desktop and phone size. The signer is a throwaway one in
// this script, and every sound is a silent WAV out of it.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { checker, exit, launchChrome, wait } from './cdp.mjs';
import { localDbUrl } from './local-target.mjs';
import { testServerEnv } from './test-server.mjs';
import { START_STATIONS } from '../lib/live-stations.ts';

if (!existsSync('.next/BUILD_ID')) { console.error('No build. Run npm run build first.'); process.exit(1); }
const DB = localDbUrl();
if (!DB) { console.error('Set COMMUNITY_DB_URL to the local test database (see the top of this file).'); process.exit(2); }
const PORT = Number(process.env.E2E_PORT ?? 5193);
const runs = (part) => !process.env.ONLY || process.env.ONLY === part;
const t = checker();
const dir = mkdtempSync(join(tmpdir(), 'bmb-adminstations-'));
const ADMIN = generateSecretKey(), OTHER = generateSecretKey();

// ---- the made-up world ----------------------------------------------------------
const now = Math.floor(Date.now() / 1000), DAY = 86400;
const node = (c) => `02${c.repeat(64)}`;
const value = (name, address) => `<podcast:value type="lightning" method="keysend"><podcast:valueRecipient name="${name}" type="node" address="${address}" split="100"/></podcast:value>`;
const guidOf = (id) => `${String(id).padStart(8, '0')}-0000-4000-8000-000000000001`;
const feed = (id, title, host, live) => ({
  id, title, url: `https://${host}.e2e.example/feed.xml`,
  xml: `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>${title}</title><podcast:guid>${guidOf(id)}</podcast:guid><podcast:medium>podcast</podcast:medium>${value(title, node('c'))}${live ? `<podcast:liveItem status="live" start="${new Date((now - live * DAY) * 1000).toISOString()}" end="${new Date((now + 400 * DAY) * 1000).toISOString()}"><title>${title} live</title><guid isPermaLink="false">st-${id}</guid><enclosure url="https://${host}.e2e.example/stream" type="audio/mpeg" length="1"/></podcast:liveItem>` : ''}<item><guid isPermaLink="false">${id}-1</guid><title>One</title><enclosure url="https://m.e2e.example/1.mp3" type="audio/mpeg" length="1"/></item></channel></rss>`,
  live,
});
const FEEDS = [feed(990001, 'Hello Fred DEMO', 'demo', 1), feed(990002, 'Old Radio', 'old', 100), feed(990003, 'New Radio', 'new', 2), feed(990010, 'Picked Show', 'picked', 0), feed(990011, 'Big Show', 'big', 0)];
// Over the 8 MB that a live read keeps whole: only its live items are kept, so its payee is not read.
FEEDS.at(-1).xml = FEEDS.at(-1).xml.replace('<item>', `<podcast:liveItem status="ended" start="2026-01-01T00:00:00Z" end="2026-01-01T01:00:00Z"><title>Over</title><guid>big-1</guid></podcast:liveItem>${`<item><title>${'x'.repeat(1000)}</title></item>`.repeat(8700)}<item>`);
const world = {
  docs: Object.fromEntries(FEEDS.map((f) => [f.url, f.xml])),
  piFeeds: FEEDS.map((f) => ({ id: f.id, podcastGuid: guidOf(f.id), title: f.title, author: 'E2E', medium: 'podcast', url: f.url, image: '', artwork: '', dead: 0, lastHttpStatus: 200, episodeCount: 1 })),
  piLive: FEEDS.filter((f) => f.live).map((f, i) => ({ id: 880000 + i, guid: `pi-${f.id}`, title: `${f.title} live`, feedId: f.id, feedTitle: f.title, podcastGuid: guidOf(f.id), startTime: now - f.live * DAY, endTime: now + 400 * DAY, enclosureUrl: `https://m.e2e.example/${f.id}` })),
  names: { 'inside.e2e.example': '10.0.0.5' },
  shared: join(dir, 'shared.json'),
};
for (const h of ['radio', 'radio2', 'web', ...FEEDS.map((f) => new URL(f.url).hostname.split('.')[0])]) world.names[`${h}.e2e.example`] = '93.184.216.34';
writeFileSync(join(dir, 'world.json'), JSON.stringify(world));
writeFileSync(join(dir, 'preload.cjs'), `
const fs = require('node:fs');
const world = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, 'world.json'))}, 'utf8'));
const dns = require('node:dns/promises');
const lookup = dns.lookup;
dns.lookup = async (h, o) => {
  if (h === '127.0.0.1' || h === 'localhost') return lookup(h, o);
  const address = world.names[h];
  if (!address) throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
  return o && o.all ? [{ address, family: 4 }] : { address, family: 4 };
};
require('node:module').syncBuiltinESMExports();
// The Vercel Runtime Cache, one for both servers: a file.
const all = () => { try { return JSON.parse(fs.readFileSync(world.shared, 'utf8')); } catch { return {}; } };
globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({ cache: {
  get: async (k) => all()[k] ?? null,
  set: async (k, v) => fs.writeFileSync(world.shared, JSON.stringify({ ...all(), [k]: v })),
} }) };
const answer = (v) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (world.docs[u.href]) return new Response(world.docs[u.href], { headers: { 'content-type': 'application/rss+xml' } });
  if (u.hostname !== 'api.podcastindex.org') throw new Error('no network in this test: ' + u.hostname);
  const at = u.pathname.replace('/api/1.0', '');
  const q = (n) => u.searchParams.get(n);
  if (at === '/episodes/live') return answer({ items: world.piLive });
  if (at === '/podcasts/byfeedid') return answer({ feed: world.piFeeds.find((f) => String(f.id) === q('id')) ?? [] });
  if (at === '/podcasts/byguid') return answer({ feed: world.piFeeds.find((f) => f.podcastGuid === q('guid')) ?? [] });
  if (at === '/search/byterm') return answer({ feeds: world.piFeeds.filter((f) => f.title.toLowerCase().includes(q('q').toLowerCase())) });
  return answer({ feeds: [], items: [] });
};
`);

const servers = [];
async function serve(port, env = {}) {
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    env: testServerEnv({
      ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${join(dir, 'preload.cjs')}`.trim(),
      PODCAST_INDEX_KEY: 'E2E', PODCAST_INDEX_SECRET: 'E2E', PLAYLIST_DB_URL: '', NOSTR_INDEX_URL: '', VERCEL_URL: '',
      COMMUNITY_DB_URL: DB, ADMIN_NPUBS: nip19.npubEncode(getPublicKey(ADMIN)), ...env,
    }),
    stdio: process.env.DEBUG ? 'inherit' : 'ignore',
  });
  servers.push(child);
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${port}/robots.txt`).then(() => true, () => false)) return `http://127.0.0.1:${port}`;
    await wait(100);
  }
  throw new Error('next start did not come up');
}
process.on('exit', () => { for (const s of servers) s.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));

const db = new pg.Client({ connectionString: DB });
await db.connect();
await db.query('drop table if exists live_stations');
const hasTable = async () => (await db.query("select to_regclass('public.live_stations') as t")).rows[0].t !== null;
const rows = async () => ((await hasTable()) ? (await db.query('select kind, id, body, saved_by from live_stations order by added_at')).rows : []);

// The second server has the same shared copy and a database that nothing serves.
const [APP, FAR] = await Promise.all([serve(PORT), runs('api') && serve(PORT + 1, { COMMUNITY_DB_URL: 'postgres://e2e:e2e@127.0.0.1:1/e2e' })]);
const GET = '/api/live-shows', POST = '/api/live-shows/admin';
let ip = 1; // a new address for each call, so the rate limit is not what answers
async function call(method, path, { sk = ADMIN, body, query = '', app = APP, headers: more } = {}) {
  const url = `${app}${path}`;
  const headers = { 'x-real-ip': `10.9.${ip >> 8}.${ip++ & 255}`, ...more };
  if (sk) headers.Authorization = await getToken(url, method, (e) => finalizeEvent(e, sk), true, body);
  if (body !== undefined) headers['Content-Type'] ??= 'application/json';
  const r = await fetch(url + query, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), cache: r.headers.get('cache-control') ?? '' };
}
const list = (o) => call('GET', GET, { query: '?stations=all', ...o });
const send = (body, o) => call('POST', POST, { body, ...o });
const tab = async (app = APP) => (await call('GET', GET, { sk: null, app })).body.items.filter((s) => s.alwaysOn);
const titles = async (app) => (await tab(app)).map((s) => s.title);
const split = async () => { const all = await tab(); return [all.filter((s) => s.ownRank !== undefined), all.filter((s) => s.ownRank === undefined)].map((x) => x.map((s) => s.title)); };
const START = START_STATIONS.map((s) => s.name);

// ---- 1. the guard -----------------------------------------------------------------
if (runs('api')) {
  console.log('\n1. the guard');
  const save = { action: 'save', name: 'X', url: 'https://radio.e2e.example/x' };
  t.equal('the list: unsigned 401, another account 403', [(await list({ sk: null })).status, (await list({ sk: OTHER })).status], [401, 403]);
  t.equal('a change: unsigned 401, another account 403, not JSON 415', [(await send(save, { sk: null })).status, (await send(save, { sk: OTHER })).status, (await send(save, { headers: { 'Content-Type': 'text/plain' } })).status], [401, 403, 415]);
  const token = await getToken(`${APP}${POST}`, 'POST', (e) => finalizeEvent(e, ADMIN), true, save);
  const other = await fetch(`${APP}${POST}`, { method: 'POST', headers: { 'x-real-ip': '10.8.0.1', 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify({ ...save, name: 'Y' }) });
  t.equal('a signature for another body: 401', other.status, 401);
  t.equal('none of them made the table', await hasTable(), false);
  const l = await list();
  t.ok('the admin: 200, never cached', l.status === 200 && /no-store/.test(l.cache), `${l.status} ${l.cache}`);
  t.equal('his six start entries', l.body.own.map((s) => s.name), START);
  t.equal('every station of the feeds, the hidden one with its reason', l.body.stations.map((s) => [s.feedTitle, s.reason]).sort(), [['Hello Fred DEMO', 'The title says "demo"'], ['New Radio', null], ['Old Radio', null]]);
  const pub = await call('GET', GET, { sk: null });
  t.ok('the public answer names no hidden station and no choice', !/DEMO|decisions|reason/.test(JSON.stringify(pub.body)));
}

// ---- 2. each change ----------------------------------------------------------------
if (runs('api')) {
  console.log('\n2. each change');
  const refuse = async (name, body, status, words) => {
    const r = await send({ action: 'save', name: 'X', ...body });
    t.ok(`refused: ${name}`, r.status === status && (r.body?.error ?? '').includes(words), `${r.status} ${r.body?.error}`);
  };
  await refuse('a script address', { url: 'javascript:alert(1)' }, 400, 'must start with');
  await refuse('this server', { url: 'http://localhost:3355/' }, 400, 'private network');
  await refuse('a home network address', { url: 'http://192.168.0.243/s' }, 400, 'private network');
  await refuse('a public name that points inside', { url: 'https://inside.e2e.example/s' }, 400, 'private network');
  await refuse('a name with no server', { url: 'https://nobody.e2e.example/s' }, 400, 'No server was found');
  await refuse('a name that is too long', { url: 'https://radio.e2e.example/x', name: 'x'.repeat(101) }, 400, 'longer than 100');
  await refuse('an address that is in the list, in another spelling', { url: 'http://Listen.voidzero.stream/radio/' }, 409, 'Voidzero Community Radio');
  await refuse('a picture address that points inside', { url: 'https://radio.e2e.example/x', image: 'https://inside.e2e.example/p.png' }, 400, 'picture address is on a private network');
  await refuse('a secret key behind other text', { url: 'https://radio.e2e.example/x', name: `my key ${nip19.nsecEncode(OTHER)}` }, 400, 'secret key');
  await refuse('a show Podcast Index does not have', { url: 'https://radio.e2e.example/x', feedId: 12345 }, 400, 'no feed');
  t.equal('an entry that is not there, an action that is not one, a key that is not one',
    [(await send({ action: 'remove', id: 'nope' })).status, (await send({ action: 'save', id: 'nope', name: 'X', url: 'https://radio.e2e.example/x' })).status, (await send({ action: 'drop' })).status, (await send({ action: 'feed', key: 'x y', hidden: true })).status], [404, 404, 400, 400]);
  t.equal('no refusal made the table', await hasTable(), false);

  const r = await send({ action: 'save', url: 'https://radio.e2e.example/picked', feedId: 990010, feed: { id: 990010, url: 'https://evil.example/f' }, value: { recipients: [{ address: node('e') }] } });
  t.equal('a station with a show and no name takes the show\'s name', [r.status, r.body.own.at(-1).name, r.body.own.length], [200, 'Picked Show 24/7', 7]);
  const s = (await tab()).find((x) => x.title === 'Picked Show 24/7');
  t.equal('...it is on /live at once, and pays what the SHOW\'s feed says, not what the request said', [s?.value?.recipients.map((x) => x.address), s?.feedId], [[node('c')], 990010]);
  t.equal('...the feed address came from Podcast Index', (await rows())[0].body.feed.url, FEEDS[3].url);
  t.equal('...and the row says who saved it', (await rows())[0].saved_by, getPublicKey(ADMIN));
  const id = r.body.own.at(-1).id;
  await send({ action: 'save', name: 'Second', url: 'https://radio2.e2e.example/s' });
  await send({ action: 'save', id, name: 'Picked again', url: 'https://radio.e2e.example/picked', feedId: 990010, pinned: true });
  t.equal('a changed entry keeps its place', (await list()).body.own.slice(6).map((x) => [x.name, x.pinned ?? false]), [['Picked again', true], ['Second', false]]);
  await send({ action: 'save', id: 'oo-stream', name: 'OO', url: START_STATIONS[2].url });
  await send({ action: 'remove', id: 'voidzero-v4v-music' });
  await send({ action: 'remove', id });
  t.equal('a start entry can be changed and removed, and an added one removed', (await split())[0], [START[0], 'OO', ...START.slice(3), 'Second']);
  await send({ action: 'save', name: 'Big', url: 'https://radio.e2e.example/big', feedId: 990011 });
  const big = (await tab()).find((x) => x.title === 'Big');
  t.equal('a show feed over 8 MB: its payee is "not read", never "nobody to pay"', [big?.value, big?.valueUnread], [null, true]);
  await send({ action: 'remove', id: (await list()).body.own.at(-1).id });
  const key = (f) => `${f.id}|${new URL(f.url).hostname}/stream`;
  await send({ action: 'feed', key: key(FEEDS[0]), hidden: false, title: 'Hello Fred DEMO live' });
  await send({ action: 'feed', key: key(FEEDS[1]), hidden: true, title: 'Old Radio live' });
  t.equal('the demo is shown, and Old Radio is hidden', (await split())[1].sort(), ['Hello Fred DEMO live', 'New Radio live']);
  t.equal('/admin still lists both', (await list()).body.stations.length, 3);
  t.equal('a server that never saved, with its database down, answers the same from the shared copy', await titles(FAR), await titles());
  t.equal('...and its /admin says that it could not read, never an empty list', (await list({ app: FAR })).status, 500);
}

// ---- 3. the section ----------------------------------------------------------------
const wav = (() => {
  const n = 8000 * 60, b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
})();

async function section(size, metrics) {
  console.log(`\n3. the section, ${size}`);
  if (await hasTable()) await db.query('delete from live_stations');
  const { page } = await launchChrome({ name: `adminstations-${size}`, autoplay: true, args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const { send: cdp, js, until } = page;
  for (const d of ['Page', 'Runtime', 'Network']) await cdp(`${d}.enable`);
  await cdp('Network.setBypassServiceWorker', { bypass: true });
  await cdp('Emulation.setDeviceMetricsOverride', metrics);
  let signs = 0;
  await cdp('Runtime.addBinding', { name: 'bmbSigner' });
  page.on(async (m) => {
    if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
      const { rid, fn, args } = JSON.parse(m.params.payload);
      if (fn === 'signEvent') signs++;
      await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(fn === 'signEvent' ? finalizeEvent(args[0], ADMIN) : getPublicKey(ADMIN))})`);
    }
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
    const from = range ? Number(range[1]) : 0, to = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    const html = request.url.includes('web.e2e.example');
    await cdp('Fetch.fulfillRequest', {
      requestId, responseCode: range && !html ? 206 : 200, body: html ? Buffer.from('<!doctype html><p>A web page</p>').toString('base64') : wav.subarray(from, to + 1).toString('base64'),
      responseHeaders: Object.entries(html ? { 'content-type': 'text/html' } : { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': String(to - from + 1), ...(range ? { 'content-range': `bytes ${from}-${to}/${wav.length}` } : {}) }).map(([name, v]) => ({ name, value: v })),
    }).catch(() => {});
  });
  await cdp('Fetch.enable', { patterns: [{ resourceType: 'Media', requestStage: 'Request' }] });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { waiting.get(rid)?.(r); waiting.delete(rid); };
    const ask = (fn, ...args) => new Promise((resolve) => { const rid = 'r' + (++n); waiting.set(rid, resolve); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = { getPublicKey: () => ask('getPublicKey'), signEvent: (e) => ask('signEvent', e) };
    window.__asked = []; const f0 = window.fetch;
    window.fetch = (u, i) => { window.__asked.push(String(u instanceof Request ? u.url : u)); return f0(u, i); };
  })();` });
  const shot = async (name) => {
    if (!process.env.SHOT_DIR) return;
    mkdirSync(process.env.SHOT_DIR, { recursive: true });
    const r = await cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOT_DIR, `${name}-${size}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const go = async (path) => { await cdp('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"'); };
  const root = `document.querySelector('[data-testid=admin-stations]')`;
  const button = (label, inside = root) => `[...(${inside}?.querySelectorAll('button') ?? [])].find((b) => b.getClientRects().length && (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(label)})`;
  const press = (label, inside) => js(`(() => { const b = ${button(label, inside)}; if (!b || b.disabled) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
  const type = async (field, v) => {
    await js(`(() => { const i = ${root}.querySelector('[data-field=${field}]'); i.scrollIntoView({ block: 'center' }); i.focus(); i.select(); })()`);
    if (v) await cdp('Input.insertText', { text: v });
    else await js(`document.execCommand('delete'); 1`);
  };
  const said = `(${root}?.querySelector('[data-testid=admin-stations-note]')?.textContent ?? '')`;
  const names = () => js(`[...${root}.querySelectorAll('[data-station] > p:first-child')].map((p) => p.firstChild.textContent)`);
  const line = `[...${root}.querySelectorAll('[data-testid=stream-test]')].map((p) => p.textContent).join('')`;
  const layout = async (name) => {
    t.equal(`${name}: nothing scrolls sideways`, await js('[document.documentElement.scrollWidth <= document.documentElement.clientWidth, [...document.querySelectorAll("[data-admin-shell] main *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > innerWidth + 1).length]'), [true, 0]);
    t.equal(`${name}: every control is at least 24 x 24`, await js(`[...document.querySelectorAll('[data-admin-shell] a, [data-admin-shell] button, [data-admin-shell] input, [role=dialog] button')]
      .map((e) => [e, (e.type === 'checkbox' ? e.closest('label') : e).getBoundingClientRect()]).filter(([, r]) => r.width > 0 && (r.width < 24 || r.height < 24)).map(([e, r]) => e.textContent.trim() + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))`), []);
  };

  await go('/privacy');
  await js(`localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]'); 1`);
  await go('/admin/stations');
  t.ok('signed out: SIGN IN, and no list', await until(`/Sign in to use the admin page/.test(document.querySelector('main')?.innerText ?? '')`, 20000) && !(await js(`!!${root}`)));
  await js(`localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(getPublicKey(ADMIN)))}); localStorage.setItem('bmb:signer', 'nip07'); 1`);
  await go('/admin/stations');
  t.ok('the list loads', await until(`!!${root}?.querySelector('[data-station]')`, 30000), await js('document.querySelector("main").innerText'));
  t.equal('...after one signature', signs, 1);
  t.equal('his six stations, the first one pinned', [await names(), await js(`${root}.querySelectorAll('[data-station] .stamp').length`)], [START, 1]);
  t.ok('the demo is under HIDDEN, with why', await js(`(() => { const r = ${root}.querySelector('[data-feed-station^="990001|"]'); return r.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'true' && r.textContent.includes('The title says "demo"') && /hidden \\(1\\)/i.test(r.closest('ul').previousElementSibling.textContent); })()`));
  await layout(size);
  await shot('admin-stations');

  // The test sound.
  t.ok('▶ PLAY on a station', await press(`Play ${START[0]}`));
  t.ok('...says "It plays."', await until(`${line} === 'It plays.'`, 10000), await js(line));
  await js(`document.querySelector('#admin-menu a[href="/admin/top"]').click(); 1`);
  t.ok('another section: the sound stops', await until(`location.pathname === '/admin/top' && !document.querySelector('[data-station-test]')`, 10000));
  await js(`document.querySelector('#admin-menu a[href="/admin/stations"]').click(); 1`);
  await until(`location.pathname === '/admin/stations'`, 10000);
  await press('ADD A STATION');
  await until(`!!${root}.querySelector('[data-testid=station-form]')`, 3000);
  await type('url', 'https://radio.e2e.example/new');
  await press('Play this address');
  const played = await until(`${line} === 'It plays.'`, 10000);
  await press('LOAD AGAIN');
  t.ok('LOAD AGAIN with the form open and a sound: the sound stops', played && await until(`!!${root}.querySelector('[data-station]') && !${root}.querySelector('[data-testid=station-form]') && !document.querySelector('[data-station-test]')`, 10000));
  const before = signs;

  // Add one, with its mistakes.
  t.ok('ADD A STATION opens the form', await press('ADD A STATION') && await until(`!!${root}.querySelector('[data-testid=station-form]')`, 3000));
  await type('url', 'https://web.e2e.example/player');
  await press('Play this address');
  t.ok('a web page does not play, and the page says so in words', await until(`/^This address does not play\\. No sound was found there/.test(${line})`, 10000), await js(line));
  await shot('admin-stations-fails');
  await type('url', 'http://192.168.0.243/radio');
  await type('name', 'Home');
  await press('SAVE');
  const alert = `(${root}.querySelector('[data-testid=station-form] [role=alert]')?.textContent ?? '')`;
  t.ok('a home address: the form says why, and stays open', await until(`/private network/.test(${alert})`, 10000), await js(alert));
  const nsec = nip19.nsecEncode(generateSecretKey());
  const asked = await js('window.__asked.length'), signed = signs;
  await type('name', nsec);
  await press('SAVE');
  await type('show', nsec);
  await press('FIND');
  await wait(500);
  t.equal('a secret key in a box: said, nothing sent, nothing signed', [await js(`/secret key/.test(${root}.querySelector('[data-testid=station-form]').innerText)`), await js('window.__asked.length') - asked, signs - signed], [true, 0, 0]);
  await type('show', 'picked');
  await press('FIND');
  t.ok('FIND lists the show', await until(`!!${button('Picked Show · E2E')}`, 10000));
  await press('Picked Show · E2E');
  t.ok('...and a pick keeps the keyboard in the form', await until(`document.activeElement.textContent === 'NO SHOW'`, 2000));
  await type('url', 'https://radio.e2e.example/new');
  await type('name', '');
  await press('Play this address');
  t.ok('the name it will get is said before SAVE', await js(`${root}.querySelector('[data-testid=station-form]').innerText.includes('"Picked Show 24/7"')`));
  t.ok('the new address plays', await until(`${line} === 'It plays.'`, 10000));
  await layout(`${size}, the form`);
  await shot('admin-stations-form');
  await press('SAVE');
  t.ok('SAVE: it is in the list, and the form closes', await until(`${said} === 'Added.' && !${root}.querySelector('[data-testid=station-form]')`, 10000), await js(said));
  t.equal('...at the end, under the show\'s name', await names(), [...START, 'Picked Show 24/7']);
  t.ok('...and the keyboard is back on ADD A STATION', await until(`document.activeElement.textContent.trim() === 'ADD A STATION'`, 2000));
  t.equal('...and the sound stopped', await js(`document.querySelectorAll('[data-station-test]').length`), 0);

  // Change it, hide one, show one, remove one.
  await press('Change Picked Show 24/7');
  await until(`!!${root}.querySelector('[data-testid=station-form]')`, 3000);
  await type('name', '<b>Bold</b> & co');
  await js(`${root}.querySelector('[data-testid=station-form] input[type=checkbox]').click(); 1`);
  await press('SAVE');
  t.ok('CHANGE: the new name, as plain text, and PINNED', await until(`${said} === 'Changed.' && [...${root}.querySelectorAll('[data-station]')].at(-1).innerText.startsWith('<b>Bold</b> & co') && /PINNED/.test([...${root}.querySelectorAll('[data-station]')].at(-1).innerText)`, 10000), await js(`[...${root}.querySelectorAll('[data-station]')].at(-1).innerText`));
  const box = (id) => `${root}.querySelector('[data-feed-station^="${id}|"] [role=checkbox]')`;
  await js(`${box(990001)}.click(); 1`);
  await wait(200);
  await js(`${box(990001)}.scrollIntoView({ block: 'end' }); 1`);
  const noteBox = `${root}.querySelector('[data-testid=admin-stations-note]').getBoundingClientRect()`;
  t.ok('a click on the demo\'s X shows it', await until(`${said} === 'Shown.' && ${box(990001)}.getAttribute('aria-checked') === 'false'`, 10000), await js(said));
  t.ok('...the keyboard stays on its box, in the other list', await until(`document.activeElement === ${box(990001)}`, 2000));
  t.ok('...and the line that says so is on the screen', await js(`(() => { const r = ${noteBox}; return r.top >= 0 && r.bottom <= innerHeight; })()`));
  await shot('admin-stations-feeds');
  await js(`${box(990002)}.click(); 1`);
  t.ok('a click on another box hides it', await until(`${said} === 'Hidden.' && ${box(990002)}.getAttribute('aria-checked') === 'true'`, 10000), await js(said));
  await press(`Remove ${START[1]}`);
  const dialog = `[...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length)`;
  t.ok('REMOVE asks first', await until(`/Remove this station\\?/.test(${dialog}?.innerText ?? '')`, 5000));
  await layout(`${size}, the question`);
  await shot('admin-stations-remove');
  await press('REMOVE', dialog);
  t.ok('...then it is gone', await until(`${said} === 'Removed.'`, 10000), await js(said));
  t.equal('one signature for each change', signs - before, 6); // the refused one was signed too
  await shot('admin-stations-after');

  // What a visitor gets.
  t.equal('/live has it all', (await titles()).sort(), [START[0], ...START.slice(2), '<b>Bold</b> & co', 'Hello Fred DEMO live', 'New Radio live'].sort());
  await go('/live');
  const chip = `[...document.querySelectorAll('main button')].find((b) => /24\\/7/.test(b.textContent) && /\\(\\d+\\)/.test(b.textContent))`;
  await until(`!!${chip}`, 30000);
  await js(`${chip}.click(); 1`);
  const cards = `[...document.querySelectorAll('main article')].filter((a) => a.getClientRects().length)`;
  t.ok('the page draws the two pinned ones first', await until(`${cards}.length === 8 && ${cards}[0].innerText.includes(${JSON.stringify(START[0])}) && ${cards}[1].innerText.includes('Picked Show')`, 15000), await js(`${cards}.map((c) => c.innerText.split('\\n').slice(0, 3).join('/')).join(' | ')`));
  await cdp('Browser.close').catch(() => {});
}
if (runs('desktop')) await section('desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
if (runs('phone')) await section('phone', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

await db.query('drop table if exists live_stations');
await db.end();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
