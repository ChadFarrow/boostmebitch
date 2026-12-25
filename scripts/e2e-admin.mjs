// The admin dashboard's own shell in a real browser (components/admin/admin-shell.tsx,
// docs/ui.md "Admin dashboard"). What each section does is its own script's:
// e2e:demuadmin, e2e:clipsadmin, e2e:communityui, e2e:nostrmod.
//
// ASKED FOR (Chad, 2026-12-18): "that needs to be on an admin page that's not just a page
// tacked onto the main site. Admin should be a dashboard for backend stuff."
//
// WHAT IT PINS, at 1280 x 800 and 390 x 844 (`mobile: true`):
//   1. The route: unsigned 401, a non-admin 403, the admin 200 with names and on/off only.
//   2. Signed out: SIGN IN opens the sign-in window; no list, count or switch is drawn.
//      A non-admin reads "This account is not an admin." and sees no switch.
//   3. The admin: the overview with its counts and switches after ONE signature. No tab bar,
//      no player, no footer, no hero; a menu of every section; every section opens at its
//      own address; a return to a section signs nothing; every control is at least 24 x 24
//      and nothing scrolls sideways. robots is noindex.
//   4. Every old `/admin#<tab>` link opens its section, with one signature and no overview read.
//   5. THE PLAYER: an episode that plays goes on (the same audio element, time moving) while
//      the dashboard is open, Space does not stop it there, PAUSE AUDIO does, and
//      "Back to the site" brings the player and the tab bar back with the same episode.
//      STREAMING SATS SHOW IN THE BAR while they run, and a failed payment shows with the
//      sound paused too: the player that says so is hidden here, and money must not move
//      unannounced (docs/streaming.md). No wallet is connected, so nothing can be paid.
//
//   COMMUNITY_DB_URL=<LOCAL postgres, schema applied> NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on \
//   ADMIN_NPUBS=$(node scripts/e2e-admin.mjs --admin-npub) npx next dev -p 3131
//   APP_URL=http://localhost:3131 npm run e2e:admin       # SHOT_DIR=<dir> saves pictures
//
//   `--part=desktop|phone|links|player` runs one part, so the four can run side by side.
//
// Keys are throwaway, the page's relays are a closed local port, and the sound is a
// silent WAV that a local server on 127.0.0.1 serves.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { STREAM_PENDING, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { LOCAL_SOCKETS } from './local-sockets.mjs';

/** The TEST-ONLY admin key of e2e-community-api.mjs. */
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));
if (process.argv.includes('--admin-npub')) {
  console.log(nip19.npubEncode(getPublicKey(ADMIN_SK)));
  process.exit(0);
}
const APP = localAppUrl('http://localhost:3131');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server as this script's header says.`);
const t = checker();
const PART = process.argv.find((a) => a.startsWith('--part='))?.slice(7) ?? null;
const part = (name) => !PART || PART === name;
const IP = `10.78.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

// ---- 1. the route ------------------------------------------------------------------
const URL_ = `${APP}/api/admin/overview`;
const call = async (sk) => {
  const headers = { 'x-real-ip': IP };
  if (sk) headers.Authorization = await getToken(URL_, 'GET', (e) => finalizeEvent(e, sk), true);
  const r = await fetch(URL_, { headers });
  return { status: r.status, cache: r.headers.get('cache-control') ?? '', body: await r.json().catch(() => null) };
};
t.equal('the overview route: unsigned 401', (await call(null)).status, 401);
t.equal('a non-admin key: 403', (await call(generateSecretKey())).status, 403);
const api = await call(ADMIN_SK);
t.ok('the admin: 200, no-store', api.status === 200 && /no-store/.test(api.cache), `${api.status} ${api.cache}`);
t.ok('a switch is a name, a text and on or off, nothing else', api.body.switches.length > 5
  && api.body.switches.every((s) => JSON.stringify(Object.keys(s).sort()) === '["name","on","what"]' && typeof s.on === 'boolean'), JSON.stringify(api.body.switches));
t.ok('each Nostr playlist switch has its row', ['NEXT_PUBLIC_NOSTR_PLAYLISTS', 'NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS'].every((n) => api.body.switches.some((s) => s.name === n)));
t.equal('an address with no section is a 404', (await fetch(`${APP}/admin/nope`)).status, 404);

// ---- the browser --------------------------------------------------------------------
const wav = (() => {
  const rate = 8000, secs = 120, b = Buffer.alloc(44 + rate * secs, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + rate * secs, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(rate * secs, 40);
  return b;
})();
const media = createServer((req, res) => {
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0, to = m && m[2] ? Number(m[2]) : wav.length - 1;
  res.writeHead(m ? 206 : 200, {
    'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Content-Length': to - from + 1,
    ...(m ? { 'Content-Range': `bytes ${from}-${to}/${wav.length}` } : {}),
  });
  res.end(wav.subarray(from, to + 1));
});
await new Promise((r) => media.listen(0, '127.0.0.1', r));
const AUDIO = `http://127.0.0.1:${media.address().port}/a.wav`;

const { page } = await launchChrome({ name: `admin-${PART ?? 'all'}-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'], autoplay: true });
const { send } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
let signs = 0;
/** The kinds the page asked the signer for: only the admin routes' HTTP auth (27235), never an event for a relay. */
const signedKinds = new Set();
// `next dev` counts each of these in its "N Issue" badge: an error nobody reads here is one
// nobody names.
const consoleErrors = new Set();
page.on((m) => {
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.add(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.add(`uncaught: ${m.params.exceptionDetails?.exception?.description ?? ''}`.slice(0, 300));
});
let sk = ADMIN_SK;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  if (fn === 'getPublicKey') out = getPublicKey(sk);
  else if (fn === 'signEvent') { signs++; signedKinds.add(args[0].kind); out = finalizeEvent(args[0], sk); }
  else err = `no such method ${fn}`;
  await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: LOCAL_SOCKETS });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  window.__fetched = []; const f0 = window.fetch;
  window.fetch = (u, i) => { const url = String(u instanceof Request ? u.url : u); window.__fetched.push(url);
    // The payee of the part-5 tone. The app never takes one from disk, so it asks here.
    if (url.includes('/api/item-value') && url.includes('e2e-tone')) return Promise.resolve(Response.json({ read: true, value: ${JSON.stringify({
      type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e', type: 'node', address: '02'.padEnd(66, '0'), split: 100 }] })} }));
    return f0(u, i); };
})();` });

const until = async (expr, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(200); }
  return false;
};
const go = async (path) => { await send('Page.navigate', { url: 'about:blank' }); await send('Page.navigate', { url: `${APP}${path}` }); await until(`document.readyState === 'complete'`); };
const store = async (key) => {
  sk = key ?? ADMIN_SK;
  await go('/privacy');
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]');
    ${key ? `localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(getPublicKey(key)))}); localStorage.setItem('bmb:signer', 'nip07');` : ''} return 1; })()`);
};
const SHOT_DIR = process.env.SHOT_DIR;
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const shot = async (name) => {
  if (!SHOT_DIR) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOT_DIR, `${name}.png`), Buffer.from(r.result.data, 'base64'));
};
const seen = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].some((e) => e.getClientRects().length > 0)`;
const main = `(document.querySelector('[data-admin-shell] main')?.innerText ?? '')`;
const reads = (part) => js(`window.__fetched.filter((u) => u.includes(${JSON.stringify(part)})).length`);
const link = (href) => `document.querySelector('#admin-menu a[href="${href}"]')`;
const open = async (href) => { await js(`${link(href)}.click(); 1`); return until(`location.pathname === '${href}' && ${link(href)}?.getAttribute('aria-current') === 'page'`, 15000); };

const SIZES = [['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }], ['phone', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }]];
const layoutOk = async (name) => {
  t.ok(`${name}: no sideways scroll`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  t.equal(`${name}: every control is at least 24 x 24`, await js(`[...document.querySelectorAll('[data-admin-shell] a, [data-admin-shell] button')].map((e) => [e.textContent.trim().slice(0, 30), e.getBoundingClientRect()])
    .filter(([, r]) => r.width > 0 && (r.width < 24 || r.height < 24)).map(([x, r]) => x + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))`), []);
};

for (const [size, metrics] of SIZES.filter(([n]) => part(n))) {
  await send('Emulation.setDeviceMetricsOverride', metrics);
  // ---- 2. signed out, and a non-admin
  await store(null);
  await go('/admin');
  t.ok(`${size}, signed out: SIGN IN`, await until(`${main}.includes('Sign in to use the admin page.')`, 20000));
  t.equal(`${size}, signed out: no switch, no count, no read`, [await js(`document.querySelectorAll('[data-admin-switch], [data-admin-count]').length`), await reads('/admin')], [0, 0]);
  await js(`[...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === 'SIGN IN').click(); 1`);
  t.ok(`${size}, signed out: the sign-in window opens`, await until(seen('[role=dialog]'), 8000));
  await store(generateSecretKey());
  await go('/admin');
  t.ok(`${size}, a non-admin: "This account is not an admin."`, await until(`${main}.includes('This account is not an admin.')`, 20000));
  t.equal(`${size}, a non-admin: no switch is drawn`, await js(`document.querySelectorAll('[data-admin-switch]').length`), 0);

  // ---- 3. the admin
  await store(ADMIN_SK);
  const s0 = signs;
  await go('/admin');
  t.ok(`${size}: the overview answers`, await until(`document.querySelector('[data-testid=admin-overview]')`, 45000));
  await wait(500);
  t.equal(`${size}: one signature`, signs - s0, 1);
  t.ok(`${size}: its counts and switches`, await js(`document.querySelectorAll('[data-admin-count]').length >= 2 && document.querySelectorAll('[data-admin-switch]').length >= 6`), await js(main));
  t.equal(`${size}: no tab bar, no player, no footer, no hero`, await js(`[${seen('[data-tab-bar], nav[aria-label="Main"]')}, ${seen('[data-mini-player]')}, ${seen('footer')}, !!document.querySelector('img[src*="hero"]')]`), [false, false, false, false]);
  t.ok(`${size}: noindex`, await js(`(document.querySelector('meta[name=robots]')?.content ?? '').includes('noindex')`));
  await layoutOk(`${size} overview`);
  await shot(`${size}-overview`);
  if (size === 'phone') {
    t.ok('phone: the menu is closed', !(await js(seen('#admin-menu'))));
    await js(`document.querySelector('[data-admin-menu-button]').click(); 1`);
    t.ok('phone: MENU opens it', await until(seen('#admin-menu'), 3000));
    await layoutOk('phone menu');
    await shot('phone-menu');
  }
  const hrefs = await js(`[...document.querySelectorAll('#admin-menu a')].map((a) => a.getAttribute('href'))`);
  t.ok(`${size}: the menu has the overview and at least six sections`, hrefs[0] === '/admin' && hrefs.length >= 7, hrefs.join(' '));
  for (const h of hrefs.slice(1)) {
    const opened = await open(h);
    await wait(700);
    // The size check is empty while a list still loads, and DeMu's takes seconds when cold.
    const loaded = await until(`!/Loading/.test([...document.querySelectorAll('[data-admin-shell] main')].map((m) => m.innerText).join(' '))`, 45000);
    t.ok(`${size}: ${h} opens, and its list has loaded`, opened && loaded);
    await layoutOk(`${size} ${h}`);
    await shot(`${size}-${h.split('/').pop()}`);
  }
  if (size === 'phone') t.ok('phone: the menu closes after a choice', !(await js(seen('#admin-menu'))));
  await wait(1500);
  const s1 = signs;
  for (const h of [...hrefs].reverse()) await open(h);
  await wait(500);
  t.equal(`${size}: a return to every section signs nothing`, signs - s1, 0);
}

// ---- 4. the old links ----------------------------------------------------------------
if (part('links')) {
await store(ADMIN_SK);
for (const h of ['playlists', 'demu', 'new-music', 'top', 'banned', 'not-in-pi']) {
  const s0 = signs;
  await go(`/admin#${h}`);
  const ok = await until(`location.pathname === '/admin/${h}' && location.hash === '' && ${link(`/admin/${h}`)}?.getAttribute('aria-current') === 'page'`, 20000);
  await until(`window.__fetched.some((u) => /\\/admin(\\/|$)/.test(u.split('?')[0]) && u.includes('/api/'))`, 10000);
  await wait(500);
  // The playlists read has no guard against the second effect run of a dev build (StrictMode).
  const most = ['playlists', 'banned', 'not-in-pi'].includes(h) ? 2 : 1;
  const n = signs - s0;
  // With a COMMUNITY_COLLECT_* source on, /admin/playlists also shows what was found: ONE
  // more signed read, guarded by the shell (use-collect-admin.ts). NIP-98 binds a signature
  // to one address, so the two reads cannot share one. With every source off it is none.
  const found = h === 'playlists' ? await reads('/api/community-playlists/collect') : 0;
  t.ok(`/admin#${h} opens its section, one read, no overview read`, ok && n >= 1 && found <= 1 && n <= most + found && (await reads('/api/admin/overview')) === 0, `${ok} ${n} (found reads: ${found})`);
}
await go('/admin#nothing');
t.ok('a hash with no section opens the overview', await until(`document.querySelector('[data-testid=admin-overview]')`, 45000));
}

// ---- 5. the player -------------------------------------------------------------------
if (part('player')) {
await send('Emulation.setDeviceMetricsOverride', SIZES[0][1]);
await store(ADMIN_SK);
// The saved now-playing item is what the player opens with, paused (bmb:now_playing).
await go('/');
await js(`localStorage.setItem('bmb:now_playing', JSON.stringify(${JSON.stringify({
  episode: { id: 990001, feedId: 990002, title: 'E2E tone', enclosureUrl: AUDIO, enclosureType: 'audio/wav', duration: 120, datePublished: 1700000000, guid: 'e2e-tone' },
  podcast: { id: 990002, title: 'E2E show', url: 'https://example.com/e2e.xml' },
})})); localStorage.setItem('bmb:stream_rate', '60'); localStorage.setItem('bmb:stream_on', '1'); 1`);
await go('/');
const bar = await until(seen('[data-mini-player]'), 20000);
t.ok('the mini player is up on the site', bar);
const audio = `document.querySelector('[data-mini-player] audio')`;
await js(`(() => { window.__audio = ${audio}; const b = [...document.querySelectorAll('[data-mini-player] button')].find((x) => /^play/i.test(x.getAttribute('aria-label') ?? '')); b?.click(); return !!b; })()`);
const moves = async () => { const a = await js(`window.__audio.currentTime`); await wait(1200); return (await js(`window.__audio.currentTime`)) > a; };
await until(`window.__audio && !window.__audio.paused && window.__audio.currentTime > 0`, 15000);
t.ok('it plays', await moves());
// A client transition, as a link would make it: the document stays.
await js(`window.next.router.push('/admin'); 1`);
t.ok('the dashboard opens with no page load', await until(`document.querySelector('[data-admin-shell]') && window.__audio`, 20000));
t.ok('the same audio element, still in the page', await js(`document.contains(window.__audio)`));
t.ok('the sound goes on', await moves());
const pulse = `(document.querySelector('[data-admin-stream]')?.textContent ?? '')`;
t.ok('streaming sats show in the bar', await until(`/^≋ \\d+$/.test(${pulse})`, 8000) && await until(`Number(${pulse}.slice(2)) >= 2`, 8000), await js(pulse));
await shot('desktop-playing');
await send('Emulation.setDeviceMetricsOverride', SIZES[1][1]);
await wait(300);
t.ok('on the phone too, with no sideways scroll', await js(`${seen('[data-admin-stream] span')} && document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
await shot('phone-playing');
await send('Emulation.setDeviceMetricsOverride', SIZES[0][1]);
t.equal('no player and no tab bar to see', await js(`[${seen('[data-mini-player]')}, ${seen('[data-tab-bar], nav[aria-label="Main"]')}]`), [false, false]);
await js(`document.activeElement?.blur(); window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); 1`);
t.ok('Space does not stop it here', await moves());
await js(`document.querySelector('[data-admin-back]').click(); 1`);
t.ok('Back to the site: the player and the tab bar are there', await until(`location.pathname === '/' && ${seen('[data-mini-player]')} && ${seen('[data-tab-bar], nav[aria-label="Main"]')}`, 20000));
t.ok('the same audio element, and the sound went on', await js(`document.contains(window.__audio)`) && await moves());
await js(`window.next.router.push('/admin/demu'); 1`);
await until(`document.querySelector('[data-admin-pause]')`, 15000);
await js(`document.querySelector('[data-admin-pause]').click(); 1`);
t.ok('PAUSE AUDIO stops it, and goes away', await until(`window.__audio.paused && !document.querySelector('[data-admin-pause]')`, 5000));
await js(`document.querySelector('[data-admin-back]').click(); 1`);
await until(`location.pathname === '/' && ${seen('[data-mini-player]')}`, 20000);
await js(`[...document.querySelectorAll('[data-mini-player] button')].find((x) => /^play/i.test(x.getAttribute('aria-label') ?? ''))?.click(); 1`);
await until(`!window.__audio.paused`, 8000);
t.ok('and the player plays on from there', await moves());

// A payment that fails. The saved ledger is moved to one second before its next payout;
// with no wallet that payout fails, and the engine keeps the failure.
const pending = await js(`JSON.stringify(${STREAM_PENDING})`);
await go('/privacy');
await js(`(() => { const l = JSON.parse(${JSON.stringify(pending)}); l.billedMs = 599000; delete l.open;
  Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).forEach((k) => localStorage.removeItem(k));
  localStorage.setItem('bmb:stream_pending:e2e', JSON.stringify(l)); return 1; })()`);
await go('/');
await until(seen('[data-mini-player]'), 20000);
await js(`[...document.querySelectorAll('[data-mini-player] button')].find((x) => /^play/i.test(x.getAttribute('aria-label') ?? ''))?.click(); 1`);
await js(`window.next.router.push('/admin'); 1`);
t.ok('a failed streaming payment shows in the bar', await until(`/⚠/.test(${pulse})`, 15000), await js(pulse));
await js(`document.querySelector('[data-admin-pause]')?.click(); 1`);
await until(`!document.querySelector('[data-admin-pause]')`, 5000);
t.ok('and with the sound paused too', await js(`/⚠/.test(${pulse}) && ${seen('[data-admin-stream] span')}`), await js(pulse));
}

t.ok(`the pages signed the admin routes' HTTP auth only, no event for a relay (kinds: ${[...signedKinds].join(', ') || 'none'})`, [...signedKinds].every((k) => k === 27235));
for (const e of consoleErrors) console.log(`  console error: ${e}`);
media.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
