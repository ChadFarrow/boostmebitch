// e2e for /admin's DeMu list and Chad's red X's (lib/demu-admin.ts,
// lib/demu-hides-store.ts, docs/ui.md "Admin page"), in a real browser, against a
// local dev server and a LOCAL Postgres.
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   ADMIN_NPUBS=npub1nzwqkakt2cuhrlwfhme3asrvx4s0xfyadm57tkpu2a39t9hqtahs7fsn89 (the test-only admin
//   key of e2e-community-api.mjs) NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npm run dev -- -p 5137
// and the same COMMUNITY_DB_URL in this script's environment. The database may be
// EMPTY: the first X must make its own table. This script DROPS `demu_hides` at
// the start and deletes its rows at the end, which is why it refuses any database
// that is not on this machine (scripts/local-target.mjs). The dev server asks
// the real Podcast Index for the DeMu roster.
//
// APP_URL overrides the server, on this machine only.
//
// `--db-down`: the second half, against a server whose COMMUNITY_DB_URL points at
// a port nothing serves (`postgres://postgres:test@localhost:1/postgres`): the
// public list still answers, `no-store`.
//
// `--off`: production's setup, a server WITHOUT NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
// and with the same ADMIN_NPUBS (lib/admin-gate.ts): /admin has the DeMu tab alone,
// it loads, and nothing reads the playlists admin route.
// `--off-no-admin`: the Buddy deploy's setup, switch off and NO ADMIN_NPUBS: /admin
// and /api/demu/admin are a 404. Neither mode touches the database.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import pg from 'pg';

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
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  process.exit(t.fails ? 1 : 0);
}

if (process.argv.includes('--db-down')) {
  const d = await demuIds();
  t.ok('database down: /api/demu still answers the list', d.answered === true && d.ids.size > 100, `answered ${d.answered}, ${d.ids.size} albums`);
  t.ok('database down: the answer is no-store, so no CDN keeps a list that may show what Chad hid', /no-store/.test(d.cache ?? ''), d.cache);
  const g = await call('GET', '/api/demu/admin');
  t.ok('database down: /admin says it could not read (a 500), never an empty list of X\'s', g.status === 500, `status ${g.status}`);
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
const tabSel = (label) => `[...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const isSelected = (label) => `${tabSel(label)}?.getAttribute('aria-selected') === 'true'`;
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
  await send('Page.navigate', { url: `${APP}/admin` });
  t.ok('/admin opens on the Playlists tab', await waitFor(isSelected('Playlists'), 30000));
  t.equal('four tabs: Playlists, DeMu, Banned, Not in PI', await js(`[...document.querySelectorAll('[role=tab]')].map((b) => b.textContent.trim())`), ['Playlists', 'DeMu', 'Banned', 'Not in PI']);
  await wait(1500);
  t.equal('the DeMu list is neither drawn nor read before its tab opens', [await js(`!!${SECTION}`), await reads('/api/demu/admin')], [false, 0]);
  const before = signs;
  await press(tabSel('DeMu'));
  const ok = await waitFor(`document.querySelector('[data-testid=admin-demu-count]')`, 45000);
  t.equal('the DeMu tab loads its list at once, with ONE signature (no SHOW, none doubled by StrictMode)', signs - before, 1);
  t.equal('the tab is in the URL', await js(`location.hash`), '#demu');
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
  // A hash that names a tab this deploy does not have opens the one it has.
  await send('Page.navigate', { url: `${APP}/admin#playlists` });
  t.ok('switch off: /admin#playlists opens the DeMu tab', await waitFor(isSelected('DeMu'), 30000));
  t.equal('switch off: one tab only, DeMu', await js(`[...document.querySelectorAll('[role=tab]')].map((b) => b.textContent.trim())`), ['DeMu']);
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
  t.equal('and the hash follows', await js(`location.hash`), '#banned');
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
  const tabSizes = await js(`[...document.querySelectorAll('[role=tab]')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })`);
  t.ok(`${name}: every tab is 44 px tall and at least 24 px wide`, tabSizes.every(([w, h]) => h === 44 && w >= 24), JSON.stringify(tabSizes));
}

// ---- a link to the last tab, on a phone: the tab is scrolled into view ---------------------
{
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`window.scrollTo(0, 0); 1`);
  await send('Page.navigate', { url: `${APP}/admin#not-in-pi` });
  t.ok('a typed hash switches the tab (hashchange)', await waitFor(isSelected('Not in PI'), 10000));
  await wait(500);
  const inView = await js(`(() => { const s = document.querySelector('[role=tablist]').getBoundingClientRect(); const r = ${tabSel('Not in PI')}.getBoundingClientRect();
    return r.left >= s.left - 1 && r.right <= s.right + 1; })()`);
  t.ok('390 px: the Not in PI tab is inside the strip, not past its edge', inView);
  t.ok('390 px: no horizontal overflow with the tabs', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
}

await db.query('delete from demu_hides');
await db.end();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
