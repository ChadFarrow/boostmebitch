// /admin › Clips in a real browser (components/clips/admin-clips.tsx; docs/feeds.md, "Clips").
//
// ASKED FOR (bob, 2026-12-12): a Clips tab on /admin with DELETE and BAN, before the alpha
// site gets the real community database, so a bad clip can be taken down from the site.
//
// WHAT IT PINS, at 390 x 844 (CDP device emulation, mobile):
//   1. A non-admin on /admin#clips reads "This account is not an admin." and no DELETE.
//   2. The admin sees a Clips tab right after Playlists, and the seeded clips, newest first:
//      the title, the episode, the maker's short npub, the length, no LINK ONLY mark (every
//      clip is public since 2026-12-12), and OPEN linked to /clip/<id>. No sideways scroll; every control >= 24 x 24.
//   3. DELETE asks first; CANCEL keeps the row; DELETE removes it, the note says so, and
//      its link answers 410.
//   4. BAN MAKER asks with three choices; BAN AND DELETE ALL removes every row of that
//      maker ("Banned. 2 clips deleted.") and the Banned tab lists them; the other
//      maker's row stays.
//   5. A maker banned with BAN ONLY keeps the row, marked MAKER BANNED, with UNBAN MAKER;
//      UNBAN MAKER clears the mark.
//   6. Not one WebSocket left this machine (the page's WebSocket points every non-local
//      address at a closed local port), and nothing threw.
// `--off`: against a server WITHOUT NEXT_PUBLIC_CLIPS=on, /admin has no Clips tab.
//
//   COMMUNITY_DB_URL=<LOCAL postgres> ADMIN_NPUBS=<ADMIN_NPUB printed by e2e:clipsapi> \
//   NEXT_PUBLIC_CLIPS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npm run dev -- -p 3123
//   npm run e2e:clipsadmin            # SHOTS_DIR=<dir> saves phone + desktop pictures
//
// It writes clips and bans throwaway keys, so it refuses a non-local APP_URL. It needs
// Podcast Index (each save is checked there) and the schema applied to the LOCAL Postgres.
import { randomBytes } from 'node:crypto';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { getToken } from 'nostr-tools/nip98';
import { npubEncode } from 'nostr-tools/nip19';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const OFF = process.argv.includes('--off');
/** The TEST-ONLY admin key of scripts/e2e-clips-api.mjs and e2e-community-ui.mjs. */
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));
const FEED = '2d418249-453a-5714-8abc-5b657570b641';
const ITEM = 'https://bowlafterbowl.com/episodes/episode-456/';
const newKey = () => Uint8Array.from(randomBytes(32));
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let sent = 0;
const nextIp = () => `10.${IP_RUN}.${Math.floor(sent++ / 5) % 250}.9`;

await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start the dev server as this script's header says.`);

async function call(method, path, sk, body) {
  const url = `${APP}${path}`;
  const h = { 'Content-Type': 'application/json', 'x-real-ip': nextIp() };
  if (sk) h.Authorization = await getToken(url, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
// The server replaces the enclosure and the snapshot with what Podcast Index lists.
const draft = (title, visibility = 'public') => ({
  feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://cdn.example.com/x.mp3', durationSec: 3600,
  startSec: 60, endSec: 90, title, visibility, ownerName: '', snapshot: { episodeTitle: 'x', showTitle: 'x' },
});

const t0 = checker();
/** On a failed check, the page state: an open dialog, the note, the rows. */
const dump = () => js(`JSON.stringify({ dialog: [...document.querySelectorAll('[role=dialog] button')].map((b) => b.textContent.trim()),
  note: document.querySelector('[data-testid=admin-clips-note]')?.innerText ?? null, rows: document.querySelectorAll('[data-admin-clip]').length })`);
const t = { ...t0, get fails() { return t0.fails; }, get count() { return t0.count; },
  ok: async (l, c, d = '') => t0.ok(l, c, d || (!c ? `page: ${await dump()}` : '')) };
const { page } = await launchChrome({ name: 'clips-admin', args: ['--disable-gpu'] });
const { send, js, until } = page;
const exceptions = [];
let cur = { sk: newKey() };
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
// The admin route allows 30 a minute per address: two runs in a row from one address hit it
// (every action is a POST and a GET), and read as "It may not have worked." — a new address per run.
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': `10.${IP_RUN}.251.${1 + (randomBytes(1)[0] % 250)}` } });
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = getPublicKey(cur.sk);
    else if (fn === 'signEvent') out = finalizeEvent(args[0], cur.sk);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  // A fake NIP-07 extension, answered by this script's throwaway keys over a CDP binding.
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); if (!p) return; r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
  // No socket leaves this machine: a throwaway key's sign-in must not reach a public relay.
  const WS = window.WebSocket; window.__refusedWs = 0; window.__wsGuard = true;
  window.WebSocket = function (url, p) {
    const h = new URL(url, location.href).hostname;
    if (h !== 'localhost' && h !== '127.0.0.1' && h !== '[::1]') { window.__refusedWs++; url = 'ws://127.0.0.1:9/refused'; }
    return new WS(url, p);
  };
  window.WebSocket.prototype = WS.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
})();` });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

const SHOTS = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data ?? r.data;
  if (data) writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
const tap = async (find) => {
  const at = await js(`(() => { const el = ${find}; if (!el) return null; el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  if (!at) return false;
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  return true;
};
const signInAs = async (sk) => {
  cur = { sk };
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until(`document.readyState === 'complete'`, 15000);
  await js(`(() => { localStorage.clear(); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(['ws://127.0.0.1:9/none']))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npubEncode(getPublicKey(sk)))}); localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);
};
const MENU = `[...document.querySelectorAll('#admin-menu a')]`;
const tabs = () => js(`${MENU}.map((a) => a.querySelector('span').textContent.trim())`);
const tabTo = async (label) => {
  const find = `${MENU}.find((a) => a.querySelector('span').textContent.trim() === ${JSON.stringify(label)})`;
  return (await js(`(() => { const a = ${find}; a?.click(); return !!a; })()`)) && until(`${find}?.getAttribute('aria-current') === 'page'`, 10000);
};
const row = (id) => `document.querySelector('[data-admin-clip="${id}"]')`;
const rowBtn = (id, word) => `[...(${row(id)}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(word)})`;
const inDialog = (word) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(word)})`;
/** A person's pace after a dialog closes. The closed dialog steps back off its history entry
 *  one task later (components/use-modal-history.ts, rule 3), and a tap in that same instant
 *  missed once (no request went, and the note stayed empty). */
const settle = () => until(`!document.querySelector('[role=dialog]')`, 5000).then(() => wait(700));
const note = () => js(`document.querySelector('[data-testid=admin-clips-note]')?.innerText ?? ''`);

if (OFF) {
  console.log(`\nswitch OFF against ${APP}`);
  await signInAs(ADMIN_SK);
  await send('Page.navigate', { url: `${APP}/admin#clips` });
  await until(`document.querySelectorAll('#admin-menu a').length > 0`, 20000);
  await t.ok('/admin has no Clips tab with the switch off', !(await tabs()).includes('Clips'), JSON.stringify(await tabs()));
  await exit(t.fails ? 1 : 0);
}

console.log(`\n/admin › Clips against ${APP}`);
const makerA = newKey(), makerB = newKey(), makerC = newKey();
const seeded = [];
for (const [sk, title, vis] of [[makerA, 'admin-e2e A1', 'public'], [makerA, 'admin-e2e A2', 'public'], [makerB, 'admin-e2e B1', 'public'], [makerC, 'admin-e2e C1', 'public']]) {
  const r = await call('POST', '/api/clips', sk, { draft: draft(title, vis) });
  seeded.push(r.body?.id);
  await wait(1100); // distinct created_at, so the order is known
}
const [a1, a2, b1, c1] = seeded;
await t.ok('four clips seeded', seeded.every(Boolean), JSON.stringify(seeded));

// 1. a non-admin
await signInAs(newKey());
await send('Page.navigate', { url: `${APP}/admin#clips` });
await t.ok('a non-admin reads: This account is not an admin.', await until(`document.querySelector('main')?.innerText.includes('This account is not an admin.')`, 25000));
await t.ok('...and no DELETE', await js(`![...document.querySelectorAll('main button')].some((b) => b.textContent.trim() === 'DELETE')`));

// 2. the admin
await signInAs(ADMIN_SK);
await send('Page.navigate', { url: `${APP}/admin#clips` });
await t.ok('the admin sees the clip rows', await until(`document.querySelectorAll('[data-admin-clip]').length >= 4`, 30000));
const tl = await tabs();
t.equal('Clips is the last section of the menu', tl.at(-1), 'Clips');
await t.ok('the URL hash opened the Clips tab', await js(`document.querySelector('#admin-menu a[aria-current=page]')?.getAttribute('href') === '/admin/clips'`));
const order = await js(`[...document.querySelectorAll('[data-admin-clip]')].map((e) => e.getAttribute('data-admin-clip'))`);
await t.ok('newest first (C1, B1, A2, A1)', [c1, b1, a2, a1].every((id, i, l) => i === 0 || order.indexOf(l[i - 1]) < order.indexOf(id)), order.join(','));
const a2Text = await js(`${row(a2)}.innerText`);
await t.ok('a row: title, the episode from Podcast Index, a short npub, 0:30',
  a2Text.includes('admin-e2e A2') && /Episode 456/i.test(a2Text) && a2Text.includes('npub1') && a2Text.includes('0:30'), a2Text);
await t.ok('no row says LINK ONLY (every clip is public)', !(await js(`document.querySelector('main')?.innerText ?? ''`)).includes('LINK ONLY'));
t.equal('OPEN links to the clip page', await js(`${row(a1)}.querySelector('a[data-admin-clip-open]')?.getAttribute('href')`), `/clip/${a1}`);
await t.ok('no sideways scroll', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
t.equal('every control at least 24 x 24', await js(`[...document.querySelectorAll('main button, main a')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.width < 24 || r.height < 24); }).map((e) => e.textContent.trim())`), []);
await js(`window.scrollTo(0, 0); 1`);
await shot('admin-clips-phone');

// 3. DELETE
await tap(rowBtn(b1, 'DELETE'));
await t.ok('DELETE asks first', await until(`!!(${inDialog('DELETE')})`, 3000));
await shot('admin-clips-delete-phone');
await tap(inDialog('CANCEL'));
await t.ok('CANCEL keeps the row', await until(`!document.querySelector('[role=dialog]')`, 3000) && await js(`!!${row(b1)}`));
await settle();
await tap(rowBtn(b1, 'DELETE'));
await until(`!!(${inDialog('DELETE')})`, 3000);
await tap(inDialog('DELETE'));
await t.ok('DELETE removes the row', await until(`!${row(b1)}`, 15000));
await settle();
t.equal('...and the note says so', await note(), 'Clip deleted.');
t.equal('...and its link answers 410', (await call('GET', `/api/clips/${b1}`)).status, 410);

// 4. BAN AND DELETE ALL
await tap(rowBtn(a1, 'BAN MAKER'));
await t.ok('BAN MAKER asks with three choices', await until(`!!(${inDialog('BAN AND DELETE ALL')}) && !!(${inDialog('BAN ONLY')}) && !!(${inDialog('CANCEL')})`, 3000));
await t.ok('...and says a ban leaves published playlists up (it hides clips only)',
  await js(`(document.querySelector('[role=dialog]')?.innerText ?? '').includes('Playlists they already published stay up')`));
await shot('admin-clips-ban-phone');
await tap(inDialog('BAN AND DELETE ALL'));
await t.ok('every row of that maker goes', await until(`!${row(a1)} && !${row(a2)}`, 15000));
await settle();
t.equal('...and the note counts them', await note(), 'Banned. 2 clips deleted.');
await t.ok('the other maker\'s row stays', await js(`!!${row(c1)}`));
if (await tabTo('Banned')) {
  await t.ok('the Banned tab lists the maker', await until(`!!document.querySelector('[data-admin-ban="${getPublicKey(makerA)}"]')`, 15000));
  await tabTo('Clips');
} else t.fail('the Banned tab opens', 'no tab');

// 5. BAN ONLY, then UNBAN MAKER
await tap(rowBtn(c1, 'BAN MAKER'));
await until(`!!(${inDialog('BAN ONLY')})`, 3000);
await tap(inDialog('BAN ONLY'));
await t.ok('BAN ONLY keeps the row, marked MAKER BANNED', await until(`(${row(c1)}?.innerText ?? '').includes('MAKER BANNED')`, 15000));
await settle();
await t.ok('...with UNBAN MAKER in place of BAN MAKER', await js(`!!${rowBtn(c1, 'UNBAN MAKER')} && !${rowBtn(c1, 'BAN MAKER')}`));
await shot('admin-clips-banned-phone');
await tap(rowBtn(c1, 'UNBAN MAKER'));
await t.ok('UNBAN MAKER clears the mark', await until(`!(${row(c1)}?.innerText ?? '').includes('MAKER BANNED') && !!${rowBtn(c1, 'BAN MAKER')}`, 15000));

if (SHOTS) {
  // The account menu's "My clips" row (its ScissorsIcon), signed in, at phone width.
  // Mark the "What's new" note seen first (it covers a first visit), then open the menu.
  const { readFileSync } = await import('node:fs');
  const WHATS_NEW_ID = /id: '([^']+)'/.exec(readFileSync(new URL('../lib/whats-new.ts', import.meta.url), 'utf8'))?.[1] ?? '';
  await js(`(() => { localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)}); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/podcasts/clips` });
  const acct = `document.querySelector('button[aria-label^="Account"]')`;
  await until(`!!${acct}`, 20000);
  await wait(1000);
  for (let i = 0; i < 3 && !(await js(`!!document.querySelector('[data-menu-row="my-clips"]')`)); i++) {
    await tap(acct);
    await until(`!!document.querySelector('[data-menu-row="my-clips"]')`, 3000);
  }
  await wait(400);
  await shot('account-menu-phone');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${APP}/admin#clips` });
  await until(`!!${row(c1)}`, 30000);
  await wait(500);
  await shot('admin-clips-desktop');
}

// Clean up: the clips this run left, and the ban.
await call('POST', '/api/clips/admin', ADMIN_SK, { action: 'delete', id: c1 });
await call('POST', '/api/clips/admin', ADMIN_SK, { action: 'unban', pubkey: getPublicKey(makerA) });

// 6.
// Every socket goes through the guard, which points a non-local one at a closed local port.
await t.ok('the socket guard was in the page (no socket left this machine)', await js(`window.__wsGuard === true && window.WebSocket.name !== 'WebSocket'`));
console.log(`  (${await js('window.__refusedWs')} public relay socket(s) refused)`);
t.equal('nothing threw', exceptions, []);
console.log(t.fails ? `\n${t.fails} check(s) FAILED.` : `\nAll ${t.count} checks passed.`);
await exit(t.fails ? 1 : 0);
