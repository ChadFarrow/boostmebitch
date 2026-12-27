// e2e for /admin's DeMu, New music and Top lists and Chad's red X's (lib/demu-admin.ts,
// lib/demu-admin-api.ts, lib/demu-hides-store.ts, lib/most-favorited-admin.ts,
// docs/ui.md "Admin dashboard"), in a real browser, against a local dev server and a LOCAL
// Postgres. The three tabs save into ONE set of X's; the New music section proves an X
// made on one tab hides on both pages and comes off from the other tab, and the Top
// section proves the same for Podcasts › Top and Music › Top. The server counts Top from the
// public relays; here `BMB_FENCE_RELAY` sends those sockets to this script's own relay,
// which holds two named accounts with the same shows and albums.
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=npub1nzwqkakt2cuhrlwfhme3asrvx4s0xfyadm57tkpu2a39t9hqtahs7fsn89 (the test-only admin
//   key of e2e-community-api.mjs) NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
//   BMB_FENCE_RELAY=ws://127.0.0.1:5138 npm run e2e:server -- dev -p 5137
// and the same COMMUNITY_DB_URL in this script's environment. The database may be
// EMPTY: the first X must make its own table. This script DROPS `demu_hides` at
// the start and deletes its rows at the end, which is why it refuses any database
// that is not on this machine (scripts/local-target.mjs). The dev server asks
// the real Podcast Index for the DeMu roster.
//
// APP_URL overrides the server, on this machine only. SHOT_DIR=/some/dir also writes
// screenshots of the Top tab there (phone and desktop, with one X).
//
// `--db-down`: the second half, against a server whose COMMUNITY_DB_URL points at
// a port nothing serves (`postgres://postgres:test@localhost:1/postgres`): the
// public list still answers, `no-store`.
//
// `--off`: production's setup, a server WITHOUT NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
// and with the same ADMIN_NPUBS (lib/admin-gate.ts): /admin has the DeMu, New music and Top tabs alone,
// it loads, and nothing reads the playlists admin route.
// `--off-no-admin`: the Buddy deploy's setup, switch off and NO ADMIN_NPUBS: /admin
// and /api/demu/admin are a 404. Neither mode touches the database.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import pg from 'pg';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const APP = localAppUrl('http://127.0.0.1:5137');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);
const t = checker();
const OFF = process.argv.includes('--off');

// TEST-ONLY admin key, the one e2e-community-api.mjs prints: public, no value.
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));
const OTHER_SK = generateSecretKey();
let IP = `10.78.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

/** A NIP-98 request from Node, as signedFetch sends it. */
async function call(method, path, { sk = ADMIN_SK, body } = {}) {
  const url = `${APP}${path}`;
  const headers = { 'x-real-ip': IP };
  if (sk) headers.Authorization = await getToken(url, method, (e) => finalizeEvent(e, sk), true, body);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await r.json(); } catch { /* not json */ }
  return { status: r.status, body: json, cache: r.headers.get('cache-control') };
}
const demuIds = async () => {
  const r = await fetch(`${APP}/api/demu`, { headers: { 'x-real-ip': IP, 'cache-control': 'no-cache' } });
  const j = await r.json();
  return { ids: new Set((j.albums ?? []).map((a) => a.id)), answered: j.answered, cache: r.headers.get('cache-control'), raw: j };
};

if (process.argv.includes('--off-no-admin')) {
  t.equal('switch off, no admin named: /admin is a 404', (await fetch(`${APP}/admin`)).status, 404);
  t.equal('and /api/demu/admin, signed by the test admin key, is a 404 too', (await call('GET', '/api/demu/admin')).status, 404);
  t.equal('and /api/most-favorited/admin is a 404 too', (await call('GET', '/api/most-favorited/admin')).status, 404);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  process.exit(t.fails ? 1 : 0);
}

if (process.argv.includes('--db-down')) {
  const d = await demuIds();
  t.ok('database down: /api/demu still answers the list', d.answered === true && d.ids.size > 100, `answered ${d.answered}, ${d.ids.size} albums`);
  t.ok('database down: the answer is no-store, so no CDN keeps a list that may show what Chad hid', /no-store/.test(d.cache ?? ''), d.cache);
  const g = await call('GET', '/api/demu/admin');
  t.ok('database down: /admin says it could not read (a 500), never an empty list of X\'s', g.status === 500, `status ${g.status}`);
  let top = null;
  for (let i = 0; i < 10 && top?.status !== 200; i++) {
    const r = await fetch(`${APP}/api/most-favorited`, { headers: { 'x-real-ip': IP } });
    top = { status: r.status, cache: r.headers.get('cache-control') };
    if (top.status !== 200) await wait(3000);
  }
  t.ok('database down: /api/most-favorited still answers, no-store (Top\'s X\'s were not read)', top?.status === 200 && /no-store/.test(top.cache ?? ''), JSON.stringify(top));
  t.ok('database down: the Top tab\'s read says it could not read (a 500)', (await call('GET', '/api/most-favorited/admin')).status === 500);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

const dbUrl = localDbUrl();
if (!dbUrl && !OFF) {
  console.log('Set COMMUNITY_DB_URL to the local test database (see the top of this file).');
  process.exit(2);
}
const db = OFF ? null : new pg.Client({ connectionString: dbUrl });
await db?.connect();
const tableExists = async () => (await db.query("select to_regclass('public.demu_hides') as t")).rows[0].t !== null;
const rowsInDb = async () => (await tableExists()) ? (await db.query('select kind, key, label, hidden_by from demu_hides order by kind, key')).rows : [];
// Start with NO table, so every run proves that the first X makes it.
if (!OFF) await db.query('drop table if exists demu_hides');

// ---- the API, from Node --------------------------------------------------------
if (!OFF) {
  const roster = await demuIds();
  t.ok('/api/demu answers the roster', roster.answered === true && roster.ids.size > 100, `${roster.ids.size} albums`);
  t.ok('/api/demu carries no generator text', !JSON.stringify(roster.raw).includes('"generator"'));
  t.ok('no X saved: /api/demu is CDN-cacheable (the no-table read is a true "none")', /s-maxage/.test(roster.cache ?? ''), roster.cache);

  const anon = await call('GET', '/api/demu/admin', { sk: null });
  t.equal('unsigned GET: 401', anon.status, 401);
  const anonPost = await call('POST', '/api/demu/admin', { sk: null, body: { kind: 'tag', key: 'x', hidden: true } });
  t.equal('unsigned POST: 401', anonPost.status, 401);
  const other = await call('POST', '/api/demu/admin', { sk: OTHER_SK, body: { kind: 'tag', key: 'sunami', hidden: true } });
  t.equal('a non-admin key: 403', other.status, 403);
  t.equal('a refused POST made no table', await tableExists(), false);

  const bad = [
    { kind: 'genre', key: 'sunami', hidden: true },
    { kind: 'tag', key: '', hidden: true },
    { kind: 'tag', key: 'x'.repeat(201), hidden: true },
    { kind: 'tag', key: 'sunami', hidden: 'yes' },
  ];
  const codes = [];
  for (const body of bad) codes.push((await call('POST', '/api/demu/admin', { body })).status);
  t.equal('a bad kind, an empty or 201-character key, a non-boolean hidden: 400 each', codes, [400, 400, 400, 400]);
  const notListed = await call('POST', '/api/demu/admin', { body: { kind: 'tag', key: '<script>alert(1)</script>', hidden: true } });
  t.equal('an X on a tag the list does not carry: 404, nothing saved', [notListed.status, (await rowsInDb()).length], [404, 0]);
}

// ---- the page, with a fake NIP-07 signer ----------------------------------------
const { page } = await launchChrome({ name: `demuadmin-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
let signs = 0;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = getPublicKey(ADMIN_SK);
    else if (fn === 'signEvent') { signs++; out = finalizeEvent(args[0], ADMIN_SK); }
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
    // Every URL the page fetches, so a test can say which reads a tab made.
    window.__fetched = []; const f0 = window.fetch;
    window.fetch = (u, i) => { window.__fetched.push(String(u instanceof Request ? u.url : u)); return f0(u, i); };
  })();
` });

const SHOT_DIR = process.env.SHOT_DIR;
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
async function shot(name) {
  if (!SHOT_DIR) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}

const waitFor = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const SECTION = `document.querySelector('[data-testid=admin-demu]')`;
const groupRow = (label) => `[...document.querySelectorAll('[data-testid=admin-demu-group]')].find((li) => li.querySelector('summary code')?.textContent === ${JSON.stringify(label)})`;
const tagBox = (label) => `${groupRow(label)}?.querySelector(':scope > [data-testid=demu-x]')`;
const checked = (box) => js(`${box}?.getAttribute('aria-checked') ?? null`);
const redX = (box) => js(`!!${box}?.querySelector('svg')`);
const countLine = () => js(`document.querySelector('[data-testid=admin-demu-count]')?.textContent ?? ''`);
const press = (finder) => js(`(() => { const b = ${finder}; if (b) b.click(); return !!b; })()`);
// A section of the dashboard is a link in its menu (components/admin/admin-shell.tsx).
const MENU = `[...document.querySelectorAll('#admin-menu a')].filter((a) => a.getAttribute('href') !== '/admin')`;
const menuNames = () => js(`${MENU}.map((a) => a.querySelector('span').textContent.trim())`);
const tabSel = (label) => `${MENU}.find((a) => a.querySelector('span').textContent.trim() === ${JSON.stringify(label)})`;
const isSelected = (label) => `${tabSel(label)}?.getAttribute('aria-current') === 'page'`;
const visible = (sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const reads = (part) => js(`(window.__fetched ?? []).filter((u) => u.includes(${JSON.stringify(part)})).length`);
const settled = () => waitFor(`![...document.querySelectorAll('[data-testid=demu-x]')].some((b) => b.disabled && !b.title.startsWith('Always'))`);

const signIn = async () => {
  await send('Page.navigate', { url: `${APP}/` });
  await wait(800);
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:relays', JSON.stringify(['ws://127.0.0.1:1']));
    localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(getPublicKey(ADMIN_SK)))}); localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);
};
const openAdmin = async () => {
  await send('Page.navigate', { url: `${APP}/admin/playlists` });
  t.ok('/admin/playlists opens the Playlists section', await waitFor(isSelected('Playlists'), 30000));
  t.equal('seven sections: Playlists, Not in Podcast Index, Banned, DeMu, New music, Top, Stations', (await menuNames()).filter((n) => n !== 'Clips' && n !== 'Nostr playlists'), ['Playlists', 'Not in Podcast Index', 'Banned', 'DeMu', 'New music', 'Top', 'Stations']);
  // The menu is server HTML; the sign-in is restored later, and the section reads then.
  await waitFor(`(window.__fetched ?? []).some((u) => u.includes('/api/community-playlists/admin'))`, 20000);
  await wait(1500);
  t.equal('the DeMu list is neither drawn nor read before its tab opens', [await js(`!!${SECTION}`), await reads('/api/demu/admin')], [false, 0]);
  const before = signs;
  await press(tabSel('DeMu'));
  const ok = await waitFor(`document.querySelector('[data-testid=admin-demu-count]')`, 45000);
  t.equal('the DeMu tab loads its list at once, with ONE signature (no SHOW, none doubled by StrictMode)', signs - before, 1);
  t.equal('the section is in the URL', await js(`location.pathname`), '/admin/demu');
  return ok;
};

if (OFF) {
  // ---- production's setup: the switch off, an admin named ---------------------------
  const pl = await call('GET', '/api/community-playlists/admin');
  t.equal('switch off: the playlists admin route, signed by the admin, is a 404', pl.status, 404);
  const dm = await call('GET', '/api/demu/admin');
  t.ok('switch off: /api/demu/admin answers the admin', dm.status === 200 && dm.body?.answered === true, `status ${dm.status}, answered ${dm.body?.answered}`);
  await signIn();
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const s0 = signs;
  t.equal('switch off: /admin/playlists is a 404', (await fetch(`${APP}/admin/playlists`)).status, 404);
  await send('Page.navigate', { url: `${APP}/admin#demu` });
  t.ok('switch off: the old link /admin#demu opens DeMu', await waitFor(isSelected('DeMu'), 30000));
  t.equal('switch off: the red X lists only, DeMu, New music and Top', await menuNames(), ['DeMu', 'New music', 'Top']);
  t.ok('switch off: the DeMu list loads by itself', await waitFor(`document.querySelector('[data-testid=admin-demu-count]')`, 45000));
  await wait(1000);
  t.equal('switch off: one signature, and no read of the playlists admin route', [signs - s0, await reads('/api/community-playlists')], [1, 0]);
  t.ok('switch off: no horizontal overflow at 390', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await send('Page.navigate', { url: `${APP}/` });
  await wait(800);
  await js(`localStorage.removeItem('bmb:npub'); localStorage.removeItem('bmb:signer'); 1`);
  await send('Page.navigate', { url: `${APP}/admin` });
  t.ok('switch off, signed out: the page offers SIGN IN (the DeMu tab is the whole page)',
    await waitFor(`[...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'SIGN IN')`, 20000));
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

await signIn();
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
t.ok('the DeMu tab loads the list', await openAdmin());

// ---- tabs: one section at a time, and a return reads nothing ----------------------------
{
  const s0 = signs;
  const r0 = await reads('/api/demu/admin');
  await press(tabSel('Banned'));
  await waitFor(isSelected('Banned'), 5000);
  t.equal('on the Banned tab the DeMu list is hidden', await visible('[data-testid=admin-demu]'), false);
  t.equal('and the address follows', await js(`location.pathname`), '/admin/banned');
  await press(tabSel('DeMu'));
  await waitFor(isSelected('DeMu'), 5000);
  t.equal('back on DeMu: the list is there, with no new read and no new signature',
    [await visible('[data-testid=admin-demu-count]'), signs - s0, (await reads('/api/demu/admin')) - r0], [true, 0, 0]);
  t.equal('and the playlist rows are hidden', await visible('[data-testid=admin-playlists]'), false);
  const s1 = signs;
  await send('Page.reload');
  t.ok('a reload keeps the DeMu tab', await waitFor(isSelected('DeMu'), 30000));
  t.ok('and loads the list again', await waitFor(`document.querySelector('[data-testid=admin-demu-count]')`, 45000));
  await wait(1000);
  t.equal('/admin#demu signs once and never reads the playlists admin route', [signs - s1, await reads('/api/community-playlists/admin')], [1, 0]);
}

const api = (await call('GET', '/api/demu/admin')).body;
const groups = api.groups;
const real = groups.filter((g) => g.key);
const roster = await demuIds();
t.ok('every roster album is listed once, in a group', api.shown + api.hidden === roster.ids.size && api.hidden === 0, `listed ${api.shown + api.hidden}, roster ${roster.ids.size}`);
t.ok('tags on the code list are listed too (Sovereign Feeds, Music Side Project)', ['sovereign feeds', 'music side project'].every((k) => groups.some((g) => g.key === k)));
t.equal('the page draws one group per tag, with the blank group', await js(`document.querySelectorAll('[data-testid=admin-demu-group]').length`), groups.length);
t.equal('the blank group has no box', await js(`${groupRow('(no generator tag)')}?.querySelector(':scope > [data-testid=demu-x]') ?? null`), null);
t.ok('no X is drawn before one is saved', await js(`![...document.querySelectorAll('[data-testid=demu-x]')].some((b) => b.getAttribute('aria-checked') === 'true' && !b.title.startsWith('Always'))`));
// One locked box per line of lib/demu-hide-list.ts (albums and authors), counted from the route's
// answer: a fixed number broke when #761 took the Homegrown Hits line out (20 -> 19).
const codeBoxes = api.code.albums.length + api.code.authors.length;
t.ok('the code hide list is shown as locked X\'s, one per line of lib/demu-hide-list.ts', await js(`(() => { const b = [...document.querySelectorAll('[data-testid=admin-demu-code] [data-testid=demu-x]')];
  return b.length === ${codeBoxes} && b.length >= 15 && b.every((x) => x.disabled && x.getAttribute('aria-checked') === 'true'); })()`), `${codeBoxes} lines`);
const msp = groups.find((g) => g.key === 'music side project');
t.ok('the Music Side Project group names both MSP texts', msp && msp.texts.length >= 2, JSON.stringify(msp?.texts?.map((x) => x.text)));
t.ok('the count line names the albums on /demu', /on \/demu, 0 hidden/.test(await countLine()), await countLine());

// A small tag with 2+ albums, and an album in another group.
const tag = real.filter((g) => !['sovereign feeds', 'music side project', 'demu open source template', 'music index studio'].includes(g.key))
  .find((g) => g.albums.length >= 2) ?? real[real.length - 1];
const other = groups.find((g) => g.key !== tag.key && g.albums.length >= 1 && g.key !== '');
const album = other.albums[0];
console.log(`  (tag "${tag.label}" with ${tag.albums.length} albums; album "${album.title}" under "${other.label}")`);

// ---- a tag X ----------------------------------------------------------------------
{
  const s0 = signs;
  const name0 = await js(`${tagBox(tag.label)}?.getAttribute('aria-label')`);
  await press(tagBox(tag.label));
  await settled();
  t.equal('a tag click: one signature', signs - s0, 1);
  t.equal('the box keeps its name; aria-checked alone carries the state',
    await js(`${tagBox(tag.label)}?.getAttribute('aria-label')`), name0);
  t.equal('the tag box is checked', await checked(tagBox(tag.label)), 'true');
  t.ok('and draws the red X', await redX(tagBox(tag.label)));
  t.equal('the X is in the database: kind tag, the group key, the server\'s label, the admin pubkey',
    (await rowsInDb()).map((r) => [r.kind, r.key, r.label, r.hidden_by]), [['tag', tag.key, tag.label, getPublicKey(ADMIN_SK)]]);
  t.ok('the first X made the table', await tableExists());
  t.ok(`the count line says ${tag.albums.length} hidden`, (await countLine()).includes(`${tag.albums.length} hidden`), await countLine());
  const d = await demuIds();
  t.ok('/api/demu no longer lists any album of the tag', tag.albums.every((a) => !d.ids.has(a.id)) && d.ids.size === roster.ids.size - tag.albums.length, `${d.ids.size} vs ${roster.ids.size}`);
  t.ok('/api/demu stays CDN-cacheable with a tag X applied', /s-maxage/.test(d.cache ?? ''), d.cache);
  await press(`${groupRow(tag.label)}?.querySelector('summary')`);
  t.ok('its albums say "hidden by its tag"', await js(`${groupRow(tag.label)}.innerText.includes('hidden by its tag')`));
}

// ---- an album X ---------------------------------------------------------------------
const albumBox = `[...document.querySelectorAll('[data-testid=admin-demu-group] li')].find((li) => li.querySelector('a')?.href === 'https://podcastindex.org/podcast/${album.id}')?.querySelector('[data-testid=demu-x]')`;
{
  await press(`${groupRow(other.label)}?.querySelector('summary')`);
  await press(albumBox);
  await settled();
  t.equal('the album box is checked', await checked(albumBox), 'true');
  t.ok('/api/demu no longer lists the album', !(await demuIds()).ids.has(album.id));
  t.ok('the database has the album X by its key', (await rowsInDb()).some((r) => r.kind === 'album' && r.key === album.key));
  const d = await demuIds();
  t.ok('the other albums of that group stay', other.albums.slice(1).every((a) => d.ids.has(a.id)));
}

// ---- a failed save draws no X ---------------------------------------------------------
{
  await js(`(() => { const f0 = window.fetch; window.__f0 = f0; window.fetch = (u, i) => (String(u).includes('/api/demu/admin') && i?.method === 'POST')
    ? Promise.resolve(new Response('{"error":"x"}', { status: 500 })) : f0(u, i); return 1; })()`);
  const box = `${groupRow(other.label)}?.querySelector(':scope > [data-testid=demu-x]')`;
  await press(box);
  await settled();
  t.equal('a save that failed: the box stays empty', await checked(box), 'false');
  t.ok('and says nothing changed', await js(`document.querySelector('[data-testid=admin-demu] [role=alert]')?.textContent.includes('Nothing changed')`));
  t.ok('and nothing reached the database', !(await rowsInDb()).some((r) => r.kind === 'tag' && r.key === other.key));
  await js(`window.fetch = window.__f0; 1`);
}

// ---- take the X's off ---------------------------------------------------------------------
{
  await press(tagBox(tag.label));
  await settled();
  t.equal('a second click takes the tag X off', await checked(tagBox(tag.label)), 'false');
  await press(albumBox);
  await settled();
  t.equal('and the album X', await checked(albumBox), 'false');
  t.equal('the database is empty again', (await rowsInDb()).length, 0);
  const d = await demuIds();
  t.ok('/api/demu lists every album again', d.ids.size === roster.ids.size && tag.albums.every((a) => d.ids.has(a.id)) && d.ids.has(album.id));
}

// ---- an orphan X can come off ------------------------------------------------------------
{
  await db.query("insert into demu_hides (kind, key, label, hidden_by) values ('tag', 'a gone tool', 'A Gone Tool', 'x')");
  await send('Page.reload');
  await waitFor(`document.querySelector('[data-testid=admin-demu-orphans]')`, 45000);
  t.ok('a saved X that matches nothing is listed', await js(`document.querySelector('[data-testid=admin-demu-orphans]')?.textContent.includes('A Gone Tool')`));
  await press(`document.querySelector('[data-testid=admin-demu-orphans] summary')`);
  await press(`document.querySelector('[data-testid=admin-demu-orphans] [data-testid=demu-x]')`);
  await settled();
  t.ok('and its X comes off', !(await js(`!!document.querySelector('[data-testid=admin-demu-orphans]')`)) && (await rowsInDb()).length === 0);
}

// ---- the New music tab: the SAME X's, picked from the /music list ---------------------------
// Chad, 2026-12-08: "a New music list in /admin, so you can red X spam there too".
// One set of X's: an X made on either tab hides the album on /demu and /music.
const newMusicIds = async () => {
  const r = await fetch(`${APP}/api/new-music`, { headers: { 'x-real-ip': IP, 'cache-control': 'no-cache' } });
  const j = await r.json();
  return { ids: new Set((j.albums ?? []).map((a) => a.id)), answered: j.answered };
};
const NM = '[data-testid=admin-newmusic]';
const nmGroupRow = (label) => `[...document.querySelectorAll('[data-testid=admin-newmusic-group]')].find((li) => li.querySelector('summary code')?.textContent === ${JSON.stringify(label)})`;
{
  t.equal('New music: an unsigned GET is a 401', (await call('GET', '/api/new-music/admin', { sk: null })).status, 401);
  t.equal('New music: a non-admin key is a 403', (await call('POST', '/api/new-music/admin', { sk: OTHER_SK, body: { kind: 'tag', key: 'wavlake', hidden: true } })).status, 403);
  let nm = null;
  for (let i = 0; i < 10 && !nm?.answered; i++) { nm = (await call('GET', '/api/new-music/admin')).body; if (!nm?.answered) await wait(3000); }
  t.ok('New music: the admin list answers every /music album', nm?.answered === true && nm.shown + nm.hidden > 100, `${nm?.shown} shown`);
  const nmPublic = await newMusicIds();
  t.equal('New music: it lists exactly the albums /api/new-music serves', nm.shown, nmPublic.ids.size);
  const plat = nm.groups.find((g) => g.key === 'wavlake');
  t.ok('the Wavlake group is marked a hosting platform', plat?.platform === true, JSON.stringify(nm.groups.map((g) => [g.key, g.albums.length, g.platform ?? false])));
  t.ok('the Fountain group is marked a hosting platform too', nm.groups.find((g) => g.key === 'fountain')?.platform === true);
  t.ok('a tool group (Music Side Project) is not', nm.groups.some((g) => g.key === 'music side project' && !g.platform));
  const refused = await call('POST', '/api/new-music/admin', { body: { kind: 'tag', key: 'wavlake', hidden: true } });
  t.equal('a tag X on a hosting platform: 400, nothing saved', [refused.status, (await rowsInDb()).length], [400, 0]);
  const viaDemu = await call('POST', '/api/demu/admin', { body: { kind: 'album', key: plat.albums[0].key, hidden: true } });
  t.equal('the DeMu route refuses an X on an album only New music lists (404)', viaDemu.status, 404);

  // A shared tool tag X'd on the New music tab hides its albums on /demu too.
  const demuMsp = api.groups.find((g) => g.key === 'music side project').albums.map((a) => a.id);
  const tagged = await call('POST', '/api/new-music/admin', { body: { kind: 'tag', key: 'music side project', hidden: true } });
  t.ok('a tag X from the New music tab saves (200, the group now hidden)', tagged.status === 200 && tagged.body.groups.find((g) => g.key === 'music side project')?.hidden === true, `status ${tagged.status}`);
  const d = await demuIds();
  t.ok('and /api/demu drops every Music Side Project album too', demuMsp.every((id) => !d.ids.has(id)), `${demuMsp.filter((id) => d.ids.has(id)).length} still there`);
  const off = await call('POST', '/api/new-music/admin', { body: { kind: 'tag', key: 'music side project', hidden: false } });
  t.equal('and the X comes off from the same tab', [off.status, (await rowsInDb()).length], [200, 0]);

  // The page: its own tab, one signature, no tag box on a platform, a filter that finds an album.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const s0 = signs;
  await press(tabSel('New music'));
  t.ok('the New music tab loads its list', await waitFor(`document.querySelector('[data-testid=admin-newmusic-count]')`, 45000));
  t.equal('with ONE signature, and the address /admin/new-music', [signs - s0, await js(`location.pathname`)], [1, '/admin/new-music']);
  t.ok('its count line names /music', /on \/music, 0 hidden/.test(await js(`document.querySelector('[data-testid=admin-newmusic-count]').textContent`)));
  t.equal('the Wavlake group draws NO tag box', await js(`${nmGroupRow(plat.label)}?.querySelector(':scope > [data-testid=demu-x]') ?? null`), null);
  t.ok('and says album X\'s only', await js(`${nmGroupRow(plat.label)}?.querySelector('summary').textContent.includes("album X's only")`));
  const target = plat.albums.find((a) => a.title && a.title.length >= 4) ?? plat.albums[0];
  const words = target.title.slice(0, 24);
  await js(`(() => { const i = document.querySelector('[data-testid=admin-newmusic-filter]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(i, ${JSON.stringify(words)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(500);
  const nmBox = `[...document.querySelectorAll('${NM} [data-testid=admin-newmusic-group] li')].find((li) => li.querySelector('a')?.href === 'https://podcastindex.org/podcast/${target.id}')?.querySelector('[data-testid=demu-x]')`;
  t.ok(`the filter ("${words}") opens the group and shows the album`, await js(`(() => { const b = ${nmBox}; return !!b && b.getClientRects().length > 0; })()`));
  t.ok('and says how many match', /match/.test(await js(`document.querySelector('[data-testid=admin-newmusic-matches]')?.textContent ?? ''`)));
  t.ok('390 px: no horizontal overflow with the filter open', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  t.equal('390 px: the filter, boxes and summaries are at least 24x24', await js(`[...document.querySelectorAll('${NM} [data-testid=demu-x], ${NM} summary, ${NM} input')]
    .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.width < 24 || r.height < 24)).length`), 0);
  const s1 = signs;
  await press(nmBox);
  await settled();
  t.equal('an album X on the New music tab: one signature, the box checked', [signs - s1, await js(`${nmBox}?.getAttribute('aria-checked')`)], [1, 'true']);
  t.ok('the database has it by the album key', (await rowsInDb()).some((r) => r.kind === 'album' && r.key === target.key));
  t.ok('/api/new-music no longer lists the album', !(await newMusicIds()).ids.has(target.id));

  // On the DeMu tab it is an X "not on this list", and it comes off there. That tab
  // was loaded before the X and redraws only at its next read: a reload here.
  await send('Page.navigate', { url: `${APP}/admin#demu` });
  await waitFor(isSelected('DeMu'), 10000);
  await send('Page.reload');
  t.ok('the DeMu tab lists the X under "not on this list"', await waitFor(`document.querySelector('[data-testid=admin-demu-orphans]')?.textContent.includes('not on this list')`, 45000));
  await press(`document.querySelector('[data-testid=admin-demu-orphans] summary')`);
  await press(`document.querySelector('[data-testid=admin-demu-orphans] [data-testid=demu-x]')`);
  await settled();
  t.ok('and it comes off from the DeMu tab', (await rowsInDb()).length === 0 && (await newMusicIds()).ids.has(target.id));
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
}

// ---- Top: the same X's, picked from Podcasts › Top and Music › Top --------------------------
const mostFav = async () => {
  const r = await fetch(`${APP}/api/most-favorited`, { headers: { 'x-real-ip': IP, 'cache-control': 'no-cache' } });
  return { status: r.status, cache: r.headers.get('cache-control'), body: r.status === 200 ? await r.json() : null };
};
const TOPS = '[data-testid=admin-top]';
const topBox = (id) => `[...document.querySelectorAll('${TOPS} [data-testid=admin-top-row]')].find((li) => li.querySelector('a')?.href === 'https://podcastindex.org/podcast/${id}')?.querySelector('[data-testid=demu-x]')`;
const ids = (rows) => rows.map((r) => r.id);
{
  t.equal('Top: an unsigned GET is a 401', (await call('GET', '/api/most-favorited/admin', { sk: null })).status, 401);
  t.equal('Top: a non-admin key is a 403', (await call('POST', '/api/most-favorited/admin', { sk: OTHER_SK, body: { key: 'x', hidden: true } })).status, 403);
  const codes = [];
  for (const body of [{ key: '', hidden: true }, { key: 'x'.repeat(201), hidden: true }, { key: 'x', hidden: 'yes' }]) {
    codes.push((await call('POST', '/api/most-favorited/admin', { body })).status);
  }
  t.equal('Top: an empty or 201-character key, a non-boolean hidden: 400 each', codes, [400, 400, 400]);
  // The count, from this script's relay: two accounts with a name, and the same two shows
  // and two albums. Real ones, because the server asks Podcast Index for their names.
  const relay = createRelay({ port: 5138, log: null });
  await relay.ready;
  const albums = (await (await fetch(`${APP}/api/new-music`, { headers: { 'x-real-ip': IP } })).json()).albums.slice(0, 2).map((a) => a.podcastGuid);
  for (const name of ['One', 'Two']) {
    const sk = generateSecretKey();
    const put = (kind, tags, content) => { const e = finalizeEvent({ kind, created_at: Math.floor(Date.now() / 1000), tags, content }, sk); relay.events.set(e.id, e); };
    put(0, [], JSON.stringify({ name: `E2E ${name}` }));
    put(10333, ['de0bcde8-964b-4d71-9280-85d0ca2682c8', '917393e3-1b1e-5cef-ace4-edaa54e1f810', ...albums].map((g) => ['i', `podcast:guid:${g}`]), '');
  }
  // The PUBLIC route first: `next dev` compiles a route at its first request, and that
  // compile starts the server modules again with no count in hand, so a public route
  // compiled after the admin read counted a second time (and, hearing fewer relays, gave
  // one album fewer). A deploy compiles nothing at run time.
  let pub0 = null;
  for (let i = 0; i < 15 && pub0?.status !== 200; i++) { pub0 = await mostFav(); if (pub0.status !== 200) await wait(3000); }
  t.equal('Top: /api/most-favorited answers a count', pub0?.status, 200);
  let top = null;
  for (let i = 0; i < 15 && !top?.answered; i++) { top = (await call('GET', '/api/most-favorited/admin')).body; if (!top?.answered) await wait(3000); }
  t.ok('Top: the admin list answers the count', top?.answered === true && top.podcasts.length > 0, JSON.stringify(top?.shown));
  t.equal('Top: both read ONE count', top.countedAt, pub0.body.countedAt);
  t.equal('Top: no X yet, so it lists exactly what /api/most-favorited serves',
    [ids(top.podcasts.filter((r) => r.listed)), ids(top.music.filter((r) => r.listed)), top.hidden], [ids(pub0.body.podcasts), ids(pub0.body.music), { podcasts: 0, music: 0 }]);
  // Every candidate has a row, also one below the cut or in a tie Top cannot list, so
  // the spam show in such a tie can still be X'd. Each one not listed says so.
  t.equal('Top: the rows marked listed are the ones the count line says are on Top',
    [top.podcasts.filter((r) => r.listed).length, top.music.filter((r) => r.listed).length], [top.shown.podcasts, top.shown.music]);
  t.ok('Top: an admin row carries a total and no person', [...top.podcasts, ...top.music].every((r) => Object.keys(r).every((k) => ['key', 'hidden', 'listed', 'id', 'title', 'author', 'count'].includes(k))));
  t.ok('Top: no X saved, so the public lists are CDN-cacheable', /s-maxage/.test(pub0.cache ?? ''), pub0.cache);
  const notListed = await call('POST', '/api/most-favorited/admin', { body: { key: 'not-a-feed-on-top', hidden: true } });
  t.equal('Top: an X on a feed Top does not carry: 404, nothing saved', [notListed.status, (await rowsInDb()).length], [404, 0]);

  // The page: its own tab, one signature, a show X'd and taken off by a click.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const s0 = signs;
  await press(tabSel('Top'));
  t.ok('the Top tab loads its list', await waitFor(`document.querySelector('[data-testid=admin-top-count]')`, 45000));
  t.equal('with ONE signature, and the address /admin/top', [signs - s0, await js(`location.pathname`)], [1, '/admin/top']);
  t.equal('it draws a row per show and album', await js(`document.querySelectorAll('${TOPS} [data-testid=admin-top-row]').length`), top.podcasts.length + top.music.length);
  t.equal('a row Top does not list (and no X) says "not on Top"',
    await js(`[...document.querySelectorAll('${TOPS} [data-testid=admin-top-row]')].filter((e) => e.textContent.endsWith(' · not on Top')).length`),
    [...top.podcasts, ...top.music].filter((r) => !r.listed && !r.hidden).length);
  t.ok('390 px: no horizontal overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  t.equal('390 px: every box is at least 24x24', await js(`[...document.querySelectorAll('${TOPS} [data-testid=demu-x]')]
    .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.width < 24 || r.height < 24)).length`), 0);
  // A title link is one line of text, as on the DeMu tab: WCAG 2.5.8's spacing exception,
  // so the centres of two links are at least 24 px apart.
  t.equal('390 px: the title links are at least 24 px apart (WCAG 2.5.8 spacing)', await js(`(() => {
    const c = [...document.querySelectorAll('${TOPS} [data-testid=admin-top-row] a')].map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 0).map((r) => [r.left + r.width / 2, r.top + r.height / 2]);
    let close = 0;
    for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) if (Math.hypot(c[i][0] - c[j][0], c[i][1] - c[j][1]) < 24) close++;
    return close; })()`), 0);
  const show = top.podcasts[0];
  const s1 = signs;
  await press(topBox(show.id));
  await settled();
  t.equal(`an X on the top show (${show.title}): one signature, the box checked`, [signs - s1, await js(`${topBox(show.id)}?.getAttribute('aria-checked')`)], [1, 'true']);
  t.ok('the database has it as an ALBUM row, by the DeMu album key', (await rowsInDb()).some((r) => r.kind === 'album' && r.key === show.key));
  await js(`window.scrollTo(0, 0); 1`);
  await shot('admin-top-phone');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(400);
  await shot('admin-top-desktop');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(400);
  const pub1 = await mostFav();
  t.ok('/api/most-favorited no longer lists the show', !ids(pub1.body.podcasts).includes(show.id));
  const after = (await call('GET', '/api/most-favorited/admin')).body;
  t.equal('and the admin list agrees with it: the cut ran after the X', ids(after.podcasts.filter((r) => r.listed)), ids(pub1.body.podcasts));
  t.ok('the X is drawn on the DeMu tab as one "not on this list" (one spam list)',
    (await call('GET', '/api/demu/admin')).body.orphans.some((o) => o.kind === 'album' && o.key === show.key));
  const s2 = signs;
  await press(topBox(show.id));
  await settled();
  t.equal('the X comes off from the Top tab: one signature, the box clear', [signs - s2, await js(`${topBox(show.id)}?.getAttribute('aria-checked')`)], [1, 'false']);
  t.ok('and the show is back on /api/most-favorited, nothing in the database', ids((await mostFav()).body.podcasts).includes(show.id) && (await rowsInDb()).length === 0);

  // An album: an X made on Top hides it on Music › Top, and it comes off from the DeMu tab.
  if (top.music.length) {
    const album = top.music[0];
    const x = await call('POST', '/api/most-favorited/admin', { body: { key: album.key, hidden: true } });
    t.ok(`an album X from the Top tab (${album.title}) saves`, x.status === 200 && x.body.music.find((r) => r.key === album.key)?.hidden === true, `status ${x.status}`);
    t.ok('and Music › Top drops the album', !ids((await mostFav()).body.music).includes(album.id));
    const viaDemu = await call('POST', '/api/demu/admin', { body: { kind: 'album', key: album.key, hidden: false } });
    t.ok('the DeMu tab takes it off (one list, both ways)', viaDemu.status === 200 && (await rowsInDb()).length === 0 && ids((await mostFav()).body.music).includes(album.id));
  } else {
    t.ok('Music › Top has no album to X now (skipped the album half)', true);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  // The layout checks below measure the DeMu tab.
  await press(tabSel('DeMu'));
  t.ok('back on the DeMu tab', await waitFor(isSelected('DeMu'), 5000));
}

// ---- layout: phone and desktop ------------------------------------------------------------
for (const [name, metrics] of [
  ['390x844 phone', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }],
  ['1280x900 desktop', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }],
]) {
  await send('Emulation.setDeviceMetricsOverride', metrics);
  await wait(400);
  await js(`document.querySelectorAll('[data-testid=admin-demu] details').forEach((d) => { d.open = true; }); 1`);
  await wait(400);
  t.ok(`${name}: no horizontal overflow with every group open`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
    String(await js(`document.documentElement.scrollWidth`)));
  const small = await js(`[...document.querySelectorAll('[data-testid=admin-demu] [data-testid=demu-x], [data-testid=admin-demu] summary')]
    .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && (r.width < 24 || r.height < 24)).length`);
  t.equal(`${name}: every box and summary is at least 24x24`, small, 0);
  const right = await js(`[...document.querySelectorAll('[data-testid=admin-demu] *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).length`);
  t.equal(`${name}: nothing past the right edge`, right, 0);
  const box = await js(`(() => { const r = document.querySelector('[data-testid=admin-demu-group] [data-testid=demu-x]').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
  t.equal(`${name}: a box is 28x28`, box, [28, 28]);
  // The menu's own sizes are scripts/e2e-admin.mjs's.
}

await db.query('delete from demu_hides');
await db.end();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
