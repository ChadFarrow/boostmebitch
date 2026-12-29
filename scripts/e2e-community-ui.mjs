// e2e for the community-playlist screens (maker, home button), in a real browser.
//
// Needs a dev server started with, on the command line (never in .env.local):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres
//   (the local Postgres, with the schema applied: `COMMUNITY_DB_URL=… npm run community:schema`)
//   ADMIN_NPUBS=npub1nzwqkakt2cuhrlwfhme3asrvx4s0xfyadm57tkpu2a39t9hqtahs7fsn89 (the test-only admin key of
//   e2e-community-api.mjs; section 11 signs in with it) NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
//   NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3123 npm run dev -- -p 3123
// APP_URL overrides the server, on this machine only (scripts/local-target.mjs).
//
// The NO-DATABASE half (the switch on, no store: alpha until its COMMUNITY_DB_URL is set) is
// a third run, against the same dev server command WITHOUT COMMUNITY_DB_URL:
//   node scripts/e2e-community-ui.mjs --nodb
// The switch-OFF half is a second run against a second server, in two commands:
//   1. the same dev server command WITHOUT NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on
//   2. node scripts/e2e-community-ui.mjs --off
// (`node scripts/e2e-community-api.mjs --off` is the API half, same server.)
// The signer is a throwaway key behind a fake NIP-07 `window.nostr`, and relays point
// at a LOCAL relay. No EVENT reaches a public relay (checked by the assertion
// 'no event of any kind went to a public relay'). Feed reads and profile reads still reach the
// public network.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, MINI_BAR, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { SMALL_COVER, TWELVE, fixedMedia } from './fixed-feeds.mjs';
import { COMMUNITY_PLAYLIST_URLS } from '../lib/curated-playlists.ts';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';

const OFF = process.argv.includes('--off'); // run against a dev server started WITHOUT the switch
const NODB = process.argv.includes('--nodb'); // the switch ON, and no COMMUNITY_DB_URL (maker, /playlists, a ?playlist= link)
const APP = localAppUrl('http://localhost:3123');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
// A second throwaway key, for "someone else opens my playlist". The fake signer answers with `cur`.
const sk2 = generateSecretKey();
const pk2 = getPublicKey(sk2);
const npub2 = nip19.npubEncode(pk2);
let cur = { sk, pk };
let signCalls = 0; // every signEvent the fake signer was asked for
// A fresh fake client address per run, so the 6-writes-a-minute limit never makes a run wait.
let IP = `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const published = []; // every event that reached the LOCAL relay
const relay = createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) });
const PORT = await relay.ready;

const media = await fixedMedia();
const { page } = await launchChrome({
  name: `communityui-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`,
  args: ['--disable-gpu', ...media.args],
  autoplay: true, // the song preview plays real audio with no user gesture inside the headless tab
});
const { send } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });

// A window.nostr indistinguishable from an extension, reached over a CDP binding.
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = cur.pk;
    else if (fn === 'signEvent') { signCalls++; out = finalizeEvent(args[0], cur.sk); }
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
    window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => window.__silent ? new Promise(() => {}) : call('signEvent', e) };
  })();
` });

const t = checker();
const SONG_SOURCE = TWELVE.url;
const ART_TOO_SMALL = SMALL_COVER;
const KEY = `bmb:playlist_draft:${npub}`;
const editKey = (id) => `${KEY}:${id}`;
await send('Page.navigate', { url: APP });
await wait(500);
await js(`(() => { localStorage.clear(); return 1; })()`);


// ---- helpers ---------------------------------------------------------------
const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await wait(1500); };
const body = () => js(`document.body.innerText`);
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const tooSmall = (sel, w = 24, h = 24) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => { const r = e.getBoundingClientRect(); return r.width < ${w} || r.height < ${h}; }).map((e) => e.textContent.trim() || e.getAttribute('aria-label'))`);
const click = (finder) => js(`(() => { const b = ${finder}; if (b) b.click(); return !!b; })()`);
const byText = (label) => `[...document.querySelectorAll('main button, main a')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
// The open dialogs' accessible names (<ModalShell> wires each to a hidden label).
const DIALOG_NAMES = `[...document.querySelectorAll('[role=dialog]')].map((d) => document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '')`;
// The open dialogs are exactly these, in this order (later = opened later).
const dialogsAre = (...names) => `JSON.stringify(${DIALOG_NAMES}) === ${JSON.stringify(JSON.stringify(names))}`;
const dialogNamed = (name) => `[...document.querySelectorAll('[role=dialog]')].find((d) => document.getElementById(d.getAttribute('aria-labelledby'))?.textContent === ${JSON.stringify(name)})`;
// The dialog is the one a click at its top lands in: it is in front.
const inFront = (name) => `(() => { const d = ${dialogNamed(name)}; if (!d) return false; const r = (d.querySelector('[tabindex="-1"]') ?? d).getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(40, r.height / 2)); return !!hit && d.contains(hit); })()`;
// An open modal is a history entry (components/use-modal-history.ts); a closed one steps off it.
const historyClear = `!(history.state?.bmbModals ?? []).length`;
const setValue = (sel, v) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const rows = () => js(`document.querySelectorAll('[data-song-row]').length`);
const stored = () => js(`localStorage.getItem(${JSON.stringify(KEY)})`).then((v) => (v ? JSON.parse(v) : null));
const seed = (draft, labels = {}) => js(`(() => { localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify({
  draft: ${JSON.stringify(draft)}, editingId: null, expectedUpdatedAt: null, labels: ${JSON.stringify(labels)} })); return 1; })()`);
const signedIn = () => js(`(() => { localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
  localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); localStorage.setItem('bmb:signer', 'nip07'); return 1; })()`);
// The signed-out slot (`bmb:playlist_draft:guest`), and <PublishChecklist>.
const GUEST_KEY = 'bmb:playlist_draft:guest';
const guestStored = () => js(`localStorage.getItem(${JSON.stringify(GUEST_KEY)})`).then((v) => (v ? JSON.parse(v) : null));
const seedGuest = (d, l = {}) => js(`(() => { localStorage.setItem(${JSON.stringify(GUEST_KEY)}, JSON.stringify({
  draft: ${JSON.stringify(d)}, editingId: null, expectedUpdatedAt: null, labels: ${JSON.stringify(l)} })); return 1; })()`);
const check = () => js(`[...document.querySelectorAll('[data-publish-check] [data-check-item]')].map((li) => [li.dataset.checkItem, li.dataset.checkOk === 'true', li.innerText.replace(/\\s+/g, ' ').trim()])`);
const checkState = async () => (await check()).map(([id, ok]) => [id, ok]);
const checkFixes = () => js(`[...document.querySelectorAll('[data-publish-check] [data-check-item] button')].map((b) => b.textContent.trim())`);
const checkButton = (label) => `[...document.querySelectorAll('[data-publish-check] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const pressPublish = async () => (await click(byText('PUBLISH'))) && waitFor(`document.querySelector('[data-publish-check]')`, 5000);
const closeCheck = async () => (await click(checkButton('OK'))) && waitFor(`!document.querySelector('[data-publish-check]')`, 3000);
const countWrites = () => js(`(() => { window.__cpWrites = 0; const f0 = window.fetch; window.fetch = (u, i) => { if (String(u).includes('/api/community-playlists') && i?.method && i.method !== 'GET') window.__cpWrites++; return f0(u, i); }; return 1; })()`);

// ---- twelve invented songs, read by the app's own resolver --------------------
const src = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(SONG_SOURCE)}&limit=40`).then((r) => r.json()).catch(() => ({}));
const real = (src.episodes ?? []).filter((e) => !e.unresolved && e.guid && e.podcastGuid).slice(0, 12);
t.ok('twelve songs to seed with', real.length === 12, `got ${real.length}`);
const songs = real.map((e) => ({ feedGuid: e.podcastGuid, itemGuid: e.guid }));
const labels = Object.fromEntries(real.map((e) => [e.guid, { title: e.title, ...(e.feedTitle ? { artist: e.feedTitle } : {}), ...((e.image || e.feedImage) ? { image: e.image || e.feedImage } : {}) }]));
const withArt = real.filter((e) => e.image || e.feedImage).length;
// Every row keeps a 40 x 40 art box; a row whose song has a cover shows it through /api/art.
const rowArt = () => js(`[...document.querySelectorAll('[data-song-row]')].map((r) => { const b = r.querySelector('[data-song-art]')?.getBoundingClientRect(); const i = r.querySelector('[data-song-art] img'); return { box: !!b && Math.round(b.width) === 40 && Math.round(b.height) === 40, img: i ? i.getAttribute('src').includes('/api/art') : null }; })`);
const draft = (over = {}) => ({ title: 'e2e community playlist', description: 'made by e2e-community-ui', artUrl: null, songs, ...over });

await phone();

if (OFF) {
  console.log('--- OFF. switch off: the old page, byte for byte in what it claims (390 x 844) ---');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => { window.__fetched = []; const f = window.fetch; window.fetch = (...a) => { window.__fetched.push(String(a[0])); return f(...a); }; })();
  ` });
  await js(`localStorage.setItem('bmb:fav_privacy:${npub}', 'public'); 1`);
  await go('/playlists');
  const section = (h) => `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === ${JSON.stringify(h)})`;
  t.ok('the Community section is there', await waitFor(`${section('Community music playlists')}`, 30000));
  t.ok('the blurb', await js(`${section('Community music playlists')}.innerText.includes('Made by listeners, sorted by the app each one was made on.')`));
  // Off, nobody can make a playlist here: no group for this app, and no link to the maker (a 404).
  // The outside apps are COMMUNITY_PLAYLIST_APPS: v4vmusic.com, then podtunes.app (2026-12-08).
  t.equal('off: the outside apps\' groups only (v4vmusic.com, podtunes.app), and no group for this app',
    await waitFor(`${section('Community music playlists')}.querySelectorAll('[data-playlist-app]').length === 2`, 30000)
      && await js(`[...${section('Community music playlists')}.querySelectorAll('[data-playlist-app]')].map((g) => [g.dataset.playlistApp, g.querySelector('h3')?.textContent])`),
    [['v4vmusic', 'Made on v4vmusic.com'], ['podtunes', 'Made on podtunes.app']]);
  t.equal('off: their make links, each in a new tab; none to /playlists/make',
    await js(`[...document.querySelectorAll('a[data-make-playlist]')].map((a) => [a.getAttribute('href'), a.target, a.rel])`),
    [['https://v4vmusic.com/playlists', '_blank', 'noopener noreferrer'], ['https://podtunes.app/playlists', '_blank', 'noopener noreferrer']]);
  // The line is `uppercase` in CSS, and innerText returns the transformed text
  // ("LOADING PLAYLISTS…"), so a case-sensitive test never sees it and the wait
  // ends at once: the count then raced the second section's load (7 of 21).
  await waitFor(`!/loading playlists/i.test(document.body.innerText)`, 60000);
  const rowsAll = `[...document.querySelectorAll('section li')].filter((l) => l.innerText.includes('PLAYLIST'))`;
  const countable = await js(`${rowsAll}.length`);
  t.ok('there are more than 12 playlist rows to count', countable > 12, String(countable));
  // Every row, not the 12 the old per-row pass stopped at (Chad, 2026-11-28).
  t.ok('every playlist row prints a count', await waitFor(`${rowsAll}.filter((l) => /\\d tracks?/.test(l.innerText)).length === ${countable}`, 90000), String(await js(`${rowsAll}.filter((l) => /\\d tracks?/.test(l.innerText)).length`)));
  t.equal('no stored rows, no EDIT', await js(`document.querySelectorAll('a[data-edit-playlist]').length`), 0);
  t.equal('the page never asked the store', await js(`window.__fetched.filter((u) => u.includes('/api/community-playlists')).length`), 0);
  t.ok('off: no horizontal overflow', await overflowFree());
  // The same server command carries ADMIN_NPUBS, and an admin named is what keeps /admin with the
  // switch off: its DeMu tab alone, as on production (lib/admin-gate.ts). The playlist tabs are not there.
  const adminRes = await fetch(`${APP}/admin`);
  const adminHtml = await adminRes.text();
  t.equal('off: /admin with ADMIN_NPUBS is 200 with the hide lists and no playlist section', [adminRes.status, adminHtml.includes('href="/admin/demu"'), adminHtml.includes('href="/admin/playlists"')], [200, true, false]);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

if (NODB) {
  // Chad, 2026-12-08: alpha shows every screen, and a feature still missing its secret
  // says so, never "0 playlists" or a failed save. The server's word is the list
  // route's `configured: false`; the maker then signs and sends nothing.
  console.log('--- NODB. switch on, no store: saving is off, said on the maker and on /playlists (390 x 844) ---');
  const listRes = await fetch(`${APP}/api/community-playlists`).then((r) => r.json()).catch(() => null);
  t.equal('the list route says it has no store', listRes, { playlists: [], configured: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => { window.__cpWrites = 0; const f = window.fetch; window.fetch = (u, i) => { if (String(u).includes('/api/community-playlists') && i?.method && i.method !== 'GET') window.__cpWrites++; return f(u, i); }; })();
  ` });
  const OFF_LINE = 'Saving playlists is off on this site for now. Your playlist stays on this device.';

  // Signed in: a complete playlist, PUBLISH, and the signer is never asked.
  await signedIn();
  await js(`localStorage.setItem('bmb:fav_privacy:${npub}', 'public'); 1`);
  await seed(draft(), labels);
  await go('/playlists/make');
  t.ok('signed in: the form shows the twelve songs', await waitFor(`document.querySelectorAll('[data-song-row]').length === 12`, 30000));
  t.ok('the maker says saving is off, above the form', await waitFor(`/^Saving playlists is off on this site for now\\./.test(document.querySelector('[data-testid=saving-off]')?.innerText ?? '')`, 10000));
  t.ok('a complete playlist: no reason line', await waitFor(`!document.querySelector('[data-testid=why-blocked]')`, 20000));
  t.ok('PUBLISH answers with the off line', (await click(byText('PUBLISH'))) && await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText === ${JSON.stringify(OFF_LINE)}`, 10000),
    await js(`document.querySelector('[data-testid=refusals]')?.innerText ?? '(none)'`));
  t.equal('...the signer was never asked', signCalls, 0);
  t.equal('...and nothing was sent to the store', await js(`window.__cpWrites`), 0);
  t.equal('...the playlist stays on this device', (await stored())?.draft.songs.length, 12);
  t.ok('...no Published screen', await js(`!/published/i.test(document.querySelector('h1, h2')?.textContent ?? '')`));
  t.ok('maker: no horizontal overflow', await overflowFree());

  // Signed out: I DON'T HAVE NOSTR goes the same way, and sends nothing.
  await js(`(() => { localStorage.clear(); return 1; })()`);
  await seedGuest(draft(), labels);
  await go('/playlists/make');
  t.ok('signed out: the :guest draft comes back', await waitFor(`document.querySelectorAll('[data-song-row]').length === 12`, 30000));
  t.ok('signed out: the off line shows too', await waitFor(`!!document.querySelector('[data-testid=saving-off]')`, 10000));
  await waitFor(`document.querySelector('[data-start-choice]')`, 10000);
  await click(`document.querySelector('[data-start-choice]')?.closest('[role=dialog]')?.querySelector('button[aria-label=Close]')`);
  await waitFor(`!document.querySelector('[role=dialog]')`, 3000);
  t.ok('PUBLISH with no choice made still asks first', (await click(byText('PUBLISH'))) && await waitFor(`document.querySelector('[data-start-choice]')`, 5000));
  t.ok('I DON\'T HAVE NOSTR then answers with the off line',
    (await click(`document.querySelector('[data-start-guest]')`))
    && await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText === ${JSON.stringify(OFF_LINE)}`, 10000),
    await js(`document.querySelector('[data-testid=refusals]')?.innerText ?? '(none)'`));
  t.equal('...and nothing was sent to the store', await js(`window.__cpWrites`), 0);

  // /playlists: this app's group names itself, links the maker, and says saving is off, never "0 playlists".
  await go('/playlists');
  const here = `document.querySelector('[data-playlist-app="here"]')`;
  t.ok('/playlists: the group for this app is there', await waitFor(`${here}`, 30000));
  t.ok('...it says saving is off', await waitFor(`${here}?.querySelector('[data-testid=store-off]')?.innerText === 'Saving playlists is off on this site for now, so none show here.'`, 30000));
  t.ok('...with no count and no "could not be loaded" line', await js(`!/\\d+ playlists?\\b/i.test(${here}.innerText) && !${here}.querySelector('[data-testid=store-down]')`), await js(`${here}.innerText`));
  t.equal('...and its maker link', await js(`${here}.querySelector('a[data-make-playlist]')?.getAttribute('href')`), '/playlists/make?new=1');
  t.ok('/playlists: no horizontal overflow', await overflowFree());

  // A shared `?playlist=<guid>` link: a playlist this site hosts is found only
  // through the store, so here it resolves nothing. One line says why, never a
  // silent Home; a show's or an album's own link keeps its plain fall to Home.
  const LINK_OFF = '[data-testid=playlist-link-off]';
  const NO_SUCH = '00000000-0000-4000-8000-000000000845';
  await go(`/?playlist=${NO_SUCH}`);
  t.ok('?playlist=<guid>: the line says saving is off', await waitFor(`document.querySelector('${LINK_OFF}')?.innerText === 'Saving playlists is off on this site for now, so this playlist link opens nothing here.'`, 30000));
  t.equal('...as a status line', await js(`document.querySelector('${LINK_OFF}')?.getAttribute('role')`), 'status');
  t.ok('...and the page is Home, with its search', await js(`!!document.querySelector('h1') && /search/i.test(document.querySelector('h1').innerText)`));
  t.ok('?playlist=<guid>: no horizontal overflow', await overflowFree());
  await go(`/?album=${NO_SUCH}`);
  await wait(6000);
  t.ok('?album=<guid>: no saving-off line', await js(`!document.querySelector('${LINK_OFF}')`));
  // A store answer that lands AFTER the visitor opened something must not bring
  // the line back on the way home: hold the answer 12 s, open a show, go BACK.
  const slow = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => { const f = window.fetch; window.fetch = (u, i) => String(u).includes('/api/community-playlists') && !(i?.method && i.method !== 'GET') ? new Promise((r) => setTimeout(r, 12000)).then(() => f(u, i)) : f(u, i); })();
  ` });
  const slowAt = Date.now();
  await go(`/?playlist=${NO_SUCH}`);
  await waitFor(`!!document.querySelector('input[type=search], main input[placeholder*="earch" i]')`, 30000);
  await js(`(() => { const i = document.querySelector('input[type=search], main input[placeholder*="earch" i]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'invented talk a'); i.dispatchEvent(new Event('input', { bubbles: true })); i.form?.requestSubmit?.(); return 1; })()`);
  await waitFor(`[...document.querySelectorAll('main button')].some((x) => /Invented Talk A/.test(x.innerText))`, 30000);
  const openedEarly = await js(`(() => { const a = [...document.querySelectorAll('main button')].find((x) => /^I?\\s*Invented Talk A/.test(x.innerText.trim())); if (!a) return false; a.click(); return true; })()`);
  t.ok('late store answer: a show opened before it landed', openedEarly && Date.now() - slowAt < 12000, `${Date.now() - slowAt} ms`);
  await wait(Math.max(0, 14000 - (Date.now() - slowAt)));
  await js(`[...document.querySelectorAll('button')].find((x) => /BACK/.test(x.innerText))?.click()`);
  await wait(2500);
  t.ok('late store answer: no saving-off line on the way home', await js(`!document.querySelector('${LINK_OFF}')`));
  if (slow.result?.identifier) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: slow.result.identifier });
  // Podcast Index down is not this cause: a 5xx from /api/by-guid leaves no
  // not-found answer, so the line stays away (last: the 5xx trips the breaker).
  const down = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => { const f = window.fetch; window.fetch = (u, i) => String(u).includes('/api/by-guid') ? Promise.resolve(new Response('{}', { status: 503 })) : f(u, i); })();
  ` });
  await go(`/?playlist=${NO_SUCH}`);
  await wait(6000);
  t.ok('?playlist=<guid> with /api/by-guid down: no saving-off line', await js(`!document.querySelector('${LINK_OFF}')`));
  if (down.result?.identifier) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: down.result.identifier });

  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await exit(t.fails ? 1 : 0);
}

// ---- 1. the maker is on /playlists, not on Home -------------------------------
// + MAKE PLAYLIST was Home's, beside BROWSE PLAYLISTS, until layout B (2026-12-08)
// moved Playlists into the Music tab. Its one copy then showed only to a person with no
// playlist and no draft, so Chad had no way in (2026-12-19). It is at the top of
// /playlists now, for everybody, and always starts a new playlist (`--make`: this part only).
console.log('--- 1. the maker is on /playlists, and Home has no playlist buttons (390 x 844) ---');
await go('/playlists');
t.ok('/playlists links the maker', await waitFor(`!!document.querySelector('[data-playlist-app="here"] a[data-make-playlist]')`), 'not found');
t.ok('/playlists: no horizontal overflow', await overflowFree());
await go('/');
t.equal('home carries no playlist buttons now', await js(`document.body.innerText.includes('+ MAKE PLAYLIST') || document.body.innerText.includes('BROWSE PLAYLISTS')`), false);

const makeNew = `document.querySelector('a[data-make-new]')`;
const shot = async (name) => { if (!process.env.SHOTS) return; const { mkdirSync, writeFileSync } = await import('node:fs'); mkdirSync(process.env.SHOTS, { recursive: true });
  writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
const noStart = async () => { await waitFor(`document.querySelector('[data-start-choice]')`, 10000);
  await click(`document.querySelector('[data-start-choice]')?.closest('[role=dialog]')?.querySelector('button[aria-label=Close]')`); await waitFor(`!document.querySelector('[role=dialog]')`, 3000); };
const titleNow = () => js(`document.querySelector('#pl-title')?.value ?? null`);
const onDevice = () => js(`[...document.querySelectorAll('[data-local-drafts] li p:first-child')].map((e) => e.textContent.trim()).sort()`);
// A person who has an unsent draft already: the one that the button was hidden from.
await seedGuest(draft({ title: 'my last draft' }), labels);
for (const [w, h, name] of [[320, 640, 'small'], [390, 844, 'phone'], [1280, 800, 'desktop']]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 1000 });
  await go('/playlists');
  t.ok(`${w} px: "+ MAKE MUSIC PLAYLIST" is there for a person with a draft`, await waitFor(`${makeNew}?.textContent.trim() === '+ MAKE MUSIC PLAYLIST' && document.querySelector('[data-local-drafts]')`));
  const at = await js(`(() => { const r = ${makeNew}.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width), hit: ${makeNew}.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }; })()`);
  t.ok(`${w} px: ...at the top, with no scroll, and nothing over it (${JSON.stringify(at)})`, at.top < 320 && at.hit && at.h >= (w < 1000 ? 44 : 24));
  t.ok(`${w} px: no horizontal overflow`, await overflowFree());
  await shot(`playlists-${name}`);
}
await phone();
await go('/playlists');
await waitFor(makeNew);
t.ok('a press opens a NEW playlist, not the last draft', (await click(makeNew)) && await waitFor(`location.pathname === '/playlists/make' && document.querySelector('#pl-title')`) && (await titleNow()) === '', String(await titleNow()));
t.equal('...with no songs, in a slot of its own', [await rows(), /^\?draft=new-[\w-]+$/.test(await js('location.search'))], [0, true]);
await noStart();
await setValue('#pl-title', 'the second one'); await wait(300);
await send('Page.reload'); await wait(1500);
t.ok('...and a reload comes back to it', await waitFor(`document.querySelector('#pl-title')?.value === 'the second one'`), String(await titleNow()));
t.equal('the last draft is as it was', (await guestStored())?.draft.title, 'my last draft');
await go('/playlists');
await waitFor(`document.querySelectorAll('[data-local-drafts] li').length === 2`);
t.equal('/playlists lists both', await onDevice(), ['my last draft', 'the second one']);
t.ok('the next press is new again', (await click(makeNew)) && await waitFor(`location.pathname === '/playlists/make' && document.querySelector('#pl-title')`) && (await titleNow()) === '', String(await titleNow()));
await noStart(); // an open dialog is a step of its own
await js('history.back()');
t.ok('BACK is /playlists, in one step', await waitFor(`location.pathname === '/playlists'`, 5000));
t.ok('the link in "Made on" starts a new one too', (await waitFor(`document.querySelector('[data-playlist-app="here"] a[data-make-playlist]')`)) && (await click(`document.querySelector('[data-playlist-app="here"] a[data-make-playlist]')`))
  && await waitFor(`location.pathname === '/playlists/make' && document.querySelector('#pl-title')`) && (await titleNow()) === '', String(await titleNow()));
await go('/playlists/make');
t.ok('the bare address still opens the last draft', await waitFor(`document.querySelector('#pl-title')?.value === 'my last draft'`), String(await titleNow()));
// A playlist that could not be loaded: its button must leave that page's error.
await go('/playlists/make?id=00000000-0000-0000-0000-000000000000');
await waitFor(byText('+ MAKE A NEW MUSIC PLAYLIST'));
t.ok('"+ MAKE A NEW MUSIC PLAYLIST" opens an empty form', (await click(byText('+ MAKE A NEW MUSIC PLAYLIST'))) && await waitFor(`document.querySelector('#pl-title') && location.search.startsWith('?draft=new-')`) && (await titleNow()) === '', String(await titleNow()));
// Signed in, a draft begun signed out stays in sight, beside the account's own unsent one. Both
// were at the bare address: OPEN on either showed the signed-out one, written over the other.
await signedIn();
await seed(draft({ title: "the account's own" }), labels);
await go('/playlists');
const drafts3 = ['my last draft', "the account's own", 'the second one'];
t.ok('signed in: the drafts made signed out are listed, with its own', await waitFor(`document.querySelectorAll('[data-local-drafts] li').length === 3`), JSON.stringify(await onDevice()));
t.equal('...all of them', await onDevice(), drafts3);
for (const title of drafts3) {
  await click(`[...document.querySelectorAll('[data-local-drafts] li')].find((l) => l.innerText.includes(${JSON.stringify(title)}))?.querySelector('a')`);
  t.ok(`OPEN on "${title}" opens that one`, await waitFor(`document.querySelector('#pl-title')?.value === ${JSON.stringify(title)}`, 10000), String(await titleNow()));
  await wait(400);
  await go('/playlists');
  await waitFor(`document.querySelector('[data-local-drafts] li')`);
  t.equal('...and all three are still there', await onDevice(), drafts3);
}
// A browser that refuses every new write of the account's drafts (a full store). The two drafts made
// signed out cannot move, so each stays on the disk: still one row each, OPEN opens that one and
// leaves the account's own, and DISCARD takes out that one and no other (reviews of #977, #979).
await js(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('bmb:playlist_draft')) localStorage.removeItem(k); return 1; })()`);
await seedGuest(draft({ title: 'my last draft' }), labels);
const NAMED = `${GUEST_KEY}:new-e2efull`;
await js(`localStorage.setItem(${JSON.stringify(NAMED)}, localStorage.getItem(${JSON.stringify(GUEST_KEY)}).replace('my last draft', 'a named one')); 1`);
await seed(draft({ title: "the account's own" }), labels);
const full = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k.startsWith('bmb:playlist_draft:npub')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()` });
const onDisk = () => js(`[${JSON.stringify(GUEST_KEY)}, ${JSON.stringify(NAMED)}, ${JSON.stringify(KEY)}].map((k) => JSON.parse(localStorage.getItem(k) ?? 'null')?.draft.title ?? null)`);
const drafts3full = ['a named one', 'my last draft', "the account's own"];
const rowOf = (title) => `[...document.querySelectorAll('[data-local-drafts] li')].find((l) => l.innerText.includes(${JSON.stringify(title)}))`;
await go('/playlists');
await waitFor(`document.querySelector('[data-local-drafts] li')`);
await wait(800);
t.equal('a full store: one row for each draft', await onDevice(), drafts3full);
t.equal('...and each is still on the disk', await onDisk(), ['my last draft', 'a named one', "the account's own"]);
for (const title of drafts3full) {
  await click(`${rowOf(title)}?.querySelector('a')`);
  t.ok(`a full store: OPEN on "${title}" opens that one`, await waitFor(`document.querySelector('#pl-title')?.value === ${JSON.stringify(title)}`, 10000), String(await titleNow()));
  await wait(400);
  await js('history.back()');
  await waitFor(`location.pathname === '/playlists' && document.querySelector('[data-local-drafts] li')`, 10000);
  await wait(400);
  t.equal('...and all three are still listed and on the disk', [await onDevice(), await onDisk()], [drafts3full, ['my last draft', 'a named one', "the account's own"]]);
}
for (const [title, rest, disk] of [['my last draft', ['a named one', "the account's own"], [null, 'a named one', "the account's own"]], ['a named one', ["the account's own"], [null, null, "the account's own"]]]) {
  await click(`${rowOf(title)}?.querySelector('button')`);
  await waitFor(`[...${rowOf(title)}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'YES')`, 3000);
  await click(`[...${rowOf(title)}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'YES')`);
  await wait(600);
  t.equal(`a full store: DISCARD on "${title}" takes out that one, for good`, [await onDevice(), await onDisk()], [rest, disk]);
}
// The signed-out draft changed after its refused move (a sign-out in the same tab): no row shows the newer
// work, so DISCARD of the older copy leaves it, and the next look lists it.
await seedGuest(draft({ title: 'my last draft' }), labels);
await go('/playlists');
await waitFor(rowOf('my last draft')); await wait(600);
await seedGuest(draft({ title: 'newer work' }), labels);
await click(`${rowOf('my last draft')}?.querySelector('button')`);
await waitFor(`[...${rowOf('my last draft')}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'YES')`, 3000);
await click(`[...${rowOf('my last draft')}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'YES')`);
await wait(600);
t.equal('a full store: DISCARD of an older copy leaves the newer work', [await onDevice(), await onDisk()], [['newer work', "the account's own"], ['newer work', null, "the account's own"]]);
// PUBLISH (answered here, never sent) is the end of a draft too: the original did not come back as "not published".
await click(`${rowOf('newer work')}?.querySelector('a')`);
await waitFor(`document.querySelector('#pl-title')?.value === 'newer work'`, 10000);
await wait(600);
await js(`(() => { const f = window.fetch; window.__published = 0; window.fetch = (u, i) => {
  if (String(u).includes('/api/community-playlists') && i?.method === 'POST') { window.__published++; return Promise.resolve(new Response(JSON.stringify({ id: '00000000-0000-4000-8000-0000000000fe', feedUrl: 'https://www.boostmebuddy.com/feeds/playlists/x.xml' }), { status: 201, headers: { 'Content-Type': 'application/json' } })); }
  return f(u, i); }; return 1; })()`);
await click(byText('PUBLISH'));
t.ok('a full store: PUBLISH of a moved draft is answered', await waitFor(`window.__published === 1 && !document.querySelector('#pl-title')`, 15000), await js(`document.querySelector('main')?.innerText.slice(0, 400)`));
t.equal('...and its signed-out original is gone, the account\'s own is not', await onDisk(), [null, null, "the account's own"]);
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: full.result.identifier });
await go('/playlists');
await waitFor(makeNew);
t.ok('signed in: a press is a new playlist', (await click(makeNew)) && await waitFor(`location.pathname === '/playlists/make' && document.querySelector('#pl-title')`) && (await titleNow()) === '', String(await titleNow()));
await js(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('bmb:playlist_draft')) localStorage.removeItem(k); localStorage.removeItem('bmb:npub'); localStorage.removeItem('bmb:signer'); localStorage.removeItem('bmb:relays'); return 1; })()`);
if (process.argv.includes('--make')) { console.log(`\n${t.count - t.fails}/${t.count} passed`); await exit(t.fails ? 1 : 0); }

// ---- 2. signed out: the form works, and PUBLISH lists what is missing ---------
// Chad, 2026-11-15: a press of PUBLISH with something missing opens a popup, and
// "nostr, title and 10 tracks is it". A visitor builds the playlist signed out.
console.log('--- 2. signed out: the form, and the PUBLISH checklist ---');
await go('/playlists/make');
t.ok('signed out: the form appears', await waitFor(`document.querySelector('#pl-title')`));
// <StartChoice> (Chad, 2026-11-19): signed out with no browser key, the maker first asks
// "sign in, or I don't have Nostr". The full test is scripts/e2e-guest-playlist.mjs;
// here, closing it with no choice leaves the form to build on, which the rest relies on.
t.ok('signed out with no browser key: the start choice opens over the form', await waitFor(`document.querySelector('[data-start-choice]')`, 10000));
t.ok('...and closing it with no choice leaves the form',
  (await click(`document.querySelector('[data-start-choice]')?.closest('[role=dialog]')?.querySelector('button[aria-label=Close]')`))
  && await waitFor(`!document.querySelector('[data-start-choice]') && !!document.querySelector('#pl-title')`, 3000));
t.ok('the footer offers the sign-in, to tie the playlist to a Nostr account',
  await js(`/tie this playlist to your Nostr account/i.test(document.querySelector('[data-testid=signed-out-note]')?.innerText ?? '') && !!document.querySelector('[data-testid=signed-out-note] button')`));
t.ok('PUBLISH is on, not disabled', await js(`!${byText('PUBLISH')}.disabled`));
t.equal('the reason line: Add 10 more songs', await js(`document.querySelector('[data-testid=why-blocked]')?.innerText`), 'Add 10 more songs');
t.ok('signed out: no horizontal overflow', await overflowFree());
t.equal('signed out: every button on the page is at least 24 x 24', await tooSmall('main button:not(.btn-inline), main a', 24, 24), []);
await countWrites();
t.ok('PUBLISH with nothing filled in opens the checklist', await pressPublish());
t.equal('it lists the two things, both missing (no sign-in item: no account is needed)', await checkState(), [['title', false], ['songs', false]]);
const c0 = await check();
t.ok('the song line counts: 0 of 10, add 10 more', /0 of 10 now\. Add 10 more\./.test(c0[1]?.[2] ?? ''), c0[1]?.[2]);
t.equal('each missing item has the button that fixes it', await checkFixes(), ['ADD TITLE', '+ ADD SONGS']);
t.equal('...and pressing PUBLISH sent nothing', await js(`window.__cpWrites`), 0);
t.ok('the checklist: no horizontal overflow', await overflowFree());
t.equal('the checklist: every button at least 24 x 24', await tooSmall('[role=dialog] button'), []);
t.ok('ADD TITLE closes it and puts the cursor in the title',
  (await click(checkButton('ADD TITLE'))) && await waitFor(`!document.querySelector('[data-publish-check]') && document.activeElement?.id === 'pl-title'`, 3000));
t.ok('+ ADD SONGS closes it and opens the Add songs sheet',
  (await pressPublish()) && (await click(checkButton('+ ADD SONGS')))
  && await waitFor(`!document.querySelector('[data-publish-check]') && document.querySelector('[role=dialog]')?.innerText.includes('Add songs')`, 5000));
await click(`[...document.querySelectorAll('[role=dialog] [role=tab]')].find((b) => b.textContent.trim() === 'FAVORITES')`);
t.ok('signed out, FAVORITES says to sign in, not "Loading" forever', await waitFor(`document.querySelector('[role=dialog] [data-testid=fav-signed-out]')`, 5000));
await click(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DONE')`);
await waitFor(`!document.querySelector('[role=dialog]')`, 3000);
t.ok('signed out, the upload line names the server', /^to \S+$/.test(await js(`document.querySelector('[data-art-upload-host]')?.innerText ?? ''`)));
// With no choice made, UPLOAD asks "Do you have Nostr?" first: only I DON'T HAVE NOSTR makes the browser key.
t.ok('...and UPLOAD PICTURE with no choice made opens the start choice, not the file picker',
  (await click(`document.querySelector('[data-art-upload]')`)) && await waitFor(`document.querySelector('[data-start-choice]')?.dataset.startChoice === 'upload'`, 3000));
await click(`document.querySelector('[data-start-choice]')?.closest('[role=dialog]')?.querySelector('button[aria-label=Close]')`);
await waitFor(`!document.querySelector('[role=dialog]')`, 3000);

// The playlist built signed out: twelve songs and a title in the :guest slot, as the form writes it.
await seedGuest(draft(), labels);
await go('/playlists/make');
t.ok('signed out, the :guest draft comes back', await waitFor(`document.querySelectorAll('[data-song-row]').length === 12`));
// A later visit with no choice made asks again. Its SIGN IN WITH NOSTR is the site's sign-in.
t.ok('the start choice asks again on a later visit', await waitFor(`document.querySelector('[data-start-choice]')`, 10000));
// The sign-in opens OVER the start choice. Closing the start choice in the same press
// closed the sign-in a moment later (both are history entries: the start choice's step
// back landed after the sign-in had pushed), so this waits, then looks again.
t.ok('its SIGN IN WITH NOSTR opens the site\'s sign-in dialog, over the start choice',
  (await click(`document.querySelector('[data-start-signin]')`))
  && await waitFor(dialogsAre('Do you have Nostr?', 'Sign in'), 5000));
t.ok('...the sign-in is in front', await js(inFront('Sign in')));
t.ok('...and both stay open', (await wait(1500), await js(dialogsAre('Do you have Nostr?', 'Sign in'))));
t.ok('closing the sign-in shows the start choice again, and it stays',
  (await click(`${dialogNamed('Sign in')}?.querySelector('button[aria-label=Close]')`))
  && await waitFor(dialogsAre('Do you have Nostr?'), 3000) && (await wait(1000), await js(dialogsAre('Do you have Nostr?'))));
t.ok('...x on the start choice leaves the form and steps off both history entries',
  (await click(`${dialogNamed('Do you have Nostr?')}?.querySelector('button[aria-label=Close]')`))
  && await waitFor(`!document.querySelector('[role=dialog]') && ${historyClear}`, 3000));
t.ok('...and the start choice does not come back by itself on this page',
  (await wait(800), await js(`!document.querySelector('[data-start-choice]') && !!document.querySelector('#pl-title')`)));
t.ok('a complete playlist: no reason line, nothing is missing', await js(`!document.querySelector('[data-testid=why-blocked]')`));
await setValue('#pl-desc', 'written signed out');
await wait(300);
t.equal('a change signed out is written to the :guest slot', (await guestStored())?.draft.description, 'written signed out');
t.ok('"Sign in with Nostr" in the footer opens the sign-in dialog',
  (await click(`document.querySelector('[data-testid=signed-out-note] button')`))
  && await waitFor(`/Browser Extension/.test(document.querySelector('[role=dialog]')?.innerText ?? '')`, 5000));
t.ok('...it closes, and steps off its history entry',
  (await click(`${dialogNamed('Sign in')}?.querySelector('button[aria-label=Close]')`))
  && await waitFor(`!document.querySelector('[role=dialog]') && ${historyClear}`, 3000));
// Signed out with no choice made, PUBLISH asks first (only I DON'T HAVE NOSTR makes a key).
// The sign-in from there is the path a person who HAS Nostr takes.
t.ok('PUBLISH with no choice made opens the start choice instead of publishing',
  (await click(byText('PUBLISH'))) && await waitFor(`document.querySelector('[data-start-choice]')?.dataset.startChoice === 'publish'`, 3000));
t.ok('...its SIGN IN WITH NOSTR opens the sign-in over it',
  (await click(`document.querySelector('[data-start-signin]')`)) && await waitFor(dialogsAre('Do you have Nostr?', 'Sign in'), 5000)
  && (await wait(800), await js(dialogsAre('Do you have Nostr?', 'Sign in'))));
// Sign in inside the page with the (fake) extension: the work moves to the account.
await js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))}); 1`);
t.ok('the extension sign-in is offered', await click(`[...document.querySelectorAll('[role=dialog] button')].find((b) => /Browser Extension/.test(b.textContent))`));
t.ok('signed in: the footer names the account', await waitFor(`/Signed in as/.test(document.querySelector('main')?.innerText ?? '')`, 20000));
t.ok('...the sign-in closed both dialogs and stepped off their history entries',
  await waitFor(`!document.querySelector('[role=dialog]') && ${historyClear}`, 5000));
t.ok('...and nothing was published: the person presses PUBLISH again', await js(`!document.querySelector('[data-testid=published]')`));
t.equal('...and no browser key was made', await js(`new Promise((r) => { const q = indexedDB.open('bmb-guest', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('keys', { keyPath: 'id' });
  q.onsuccess = () => { const c = q.result.transaction('keys', 'readonly').objectStore('keys').count(); c.onsuccess = () => { q.result.close(); r(c.result); }; }; })`), 0);
t.equal('the work made signed out is still on the form', [await js(`document.querySelector('#pl-desc')?.value`), await rows()], ['written signed out', 12]);
t.equal('it moved to the account slot', (await stored())?.draft.description, 'written signed out');
t.equal('and the :guest slot is empty', await guestStored(), null);
t.ok('no replaced-draft notice: the account had no draft', await js(`!document.querySelector('[data-carry-note]')`));
t.ok('PUBLISH now sends: no reason line', await js(`!document.querySelector('[data-testid=why-blocked]')`));

// The Amber shape: the sign-in reloads the page into a signed-in session, and the
// account has an older unsent draft. The work just done wins, and the page says so.
await js(`(() => { localStorage.removeItem('bmb:npub'); localStorage.removeItem('bmb:signer'); return 1; })()`);
await seed(draft({ title: 'an older unsent draft' }), labels);
await seedGuest(draft({ title: 'made before sign-in' }), labels);
await signedIn();
await go('/playlists/make');
t.ok('a reload into a signed-in session moves the :guest draft', await waitFor(`document.querySelector('#pl-title')?.value === 'made before sign-in'`, 20000),
  await js(`document.querySelector('#pl-title')?.value ?? document.querySelector('main')?.innerText.slice(0, 200)`));
t.ok('and says it replaced an older unsent draft', await js(`/replaced an older unsent draft/.test(document.querySelector('[data-carry-note]')?.innerText ?? '')`));
t.equal('the account slot holds the moved draft; :guest is empty', [(await stored())?.draft.title, await guestStored()], ['made before sign-in', null]);

// Signed out on an EDIT address: editing is the owner's alone.
await js(`(() => { localStorage.removeItem('bmb:npub'); localStorage.removeItem('bmb:signer'); return 1; })()`);
await go('/playlists/make?id=00000000-0000-0000-0000-000000000000');
t.ok('signed out on ?id= (a playlist that does not exist): the page says it could not load it',
  await waitFor(`document.querySelector('main')?.innerText.includes('We could not load that playlist.')`));
t.ok('...with no form, and a way to make a new playlist', await js(`!document.querySelector('#pl-title') && !!${byText('+ MAKE A NEW MUSIC PLAYLIST')}`));
// (A playlist that EXISTS and is not this browser's says "only its maker can change it": scripts/e2e-guest-playlist.mjs.)

// ---- 3. signed in: the saved draft comes back ----------------------------------
console.log('--- 3. signed in: the saved draft ---');
await go('/');
await signedIn();
await seed(draft(), labels);
// For the preview lines: songs 0 and 1 sit in the LISTEN QUEUE (so a preview that advanced would
// start song 1), and song 2 is a saved favorite (the Add songs sheet's FAVORITES tab).
const queueItem = (e) => ({ episode: e, podcast: { id: e.feedId ?? 0, podcastGuid: e.podcastGuid, title: e.feedTitle ?? e.title, image: e.feedImage, medium: 'music' } });
await js(`(() => { localStorage.setItem('bmb:listen_queue:${npub}', ${JSON.stringify(JSON.stringify([queueItem(real[0]), queueItem(real[1])]))});
  localStorage.setItem('bmb:fav_privacy:${npub}', 'public');
  localStorage.setItem('bmb:favepisodes:${npub}', ${JSON.stringify(JSON.stringify({ [real[2].guid]: { itemGuid: real[2].guid, feedGuid: real[2].podcastGuid, title: real[2].title, podcastTitle: real[2].feedTitle, image: real[2].image || real[2].feedImage, medium: 'music', addedAt: 1 } }))}); return 1; })()`);
await go('/playlists/make');
t.ok('the form appears', await waitFor(`document.querySelector('#pl-title')`));
await wait(500);
t.equal('the saved title is back', await js(`document.querySelector('#pl-title').value`), 'e2e community playlist');
t.ok('signed in: no start choice', await js(`!document.querySelector('[data-start-choice]')`));
// Opened as the app opens it (version 1, the store made on upgrade): a read makes the empty
// database, so "no record" is the test, never "no database".
t.equal('...and this browser holds no guest key, so the account alone stopped it', await js(`new Promise((r) => {
  const o = indexedDB.open('bmb-guest', 1);
  o.onupgradeneeded = () => o.result.createObjectStore('keys', { keyPath: 'id' });
  o.onerror = () => r(-1);
  o.onsuccess = () => { const c = o.result.transaction('keys').objectStore('keys').count(); c.onsuccess = () => { o.result.close(); r(c.result); }; };
})`), 0);
t.equal('twelve rows', await rows(), 12);
t.ok('the songs have covers to show', withArt > 0, 'no cover in the source playlist');
await wait(300);
const art3 = await rowArt();
t.ok('every row has a 40 x 40 art box', art3.every((a) => a.box), JSON.stringify(art3));
t.equal('every song with a cover shows it through /api/art', art3.filter((a) => a.img === true).length, withArt);
const numbers = () => js(`[...document.querySelectorAll('[data-song-row] [data-song-number]')].map((n) => n.textContent.trim())`);
t.equal('the rows are numbered 1 to 12', await numbers(), Array.from({ length: 12 }, (_, k) => String(k + 1)));
t.ok('a row shows the saved title, no fetch', (await body()).includes(real[0].title));
const txt = await body();
for (const w of ['TITLE', 'DESCRIPTION', 'PLAYLIST ART LINK', '+ ADD SONGS', 'PUBLISH',
  'Square is preferred, 1400–3000 px. Empty: BMB makes the cover from your songs’ pictures.',
  'Only you can change this playlist.']) t.ok(`copy: ${w}`, txt.includes(w), 'missing');
t.ok('footer names the signer', /Signed in as \S+/.test(txt));
t.equal('row buttons are labelled', await js(`['Move up','Move down','Remove'].map((l) => document.querySelectorAll('[aria-label="' + l + '"]').length)`), [12, 12, 12]);
t.equal('row buttons are at least 32 x 32', await tooSmall('[data-song-row] button', 32, 32), []);
t.equal('every button on the page is at least 24 x 24', await tooSmall('main button, main a', 24, 24), []);
t.ok('maker: no horizontal overflow', await overflowFree());
t.ok('PUBLISH sends with 12 songs and a title: no reason line', await js(`!${byText('PUBLISH')}.disabled && !document.querySelector('[data-testid=why-blocked]')`));

console.log('--- 3b. the song list is readable, and each song previews alone ---');
const alphaOf = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const c = getComputedStyle(el).backgroundColor;
  const m = /^rgba?\\(([^)]*)\\)$/.exec(c); if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean); return p.length > 3 ? Number(p[3]) : 1; }
  const m2 = /\\/\\s*([\\d.]+%?)/.exec(c) || /,\\s*([\\d.]+)\\s*\\)$/.exec(c); if (m2) return m2[1].endsWith('%') ? parseFloat(m2[1]) / 100 : Number(m2[1]); return c === 'transparent' ? 0 : 1; })()`);
const panelAlpha = await alphaOf('[data-songs-panel]');
t.ok('the song list sits on a panel with a background alpha of at least 0.85', panelAlpha !== null && panelAlpha >= 0.85, String(panelAlpha));
t.ok('the panel holds the list and the song count', await js(`(() => { const p = document.querySelector('[data-songs-panel]'); return !!p && !!p.querySelector('ol[aria-label="Songs"]') && /\\d+ songs?/.test(p.innerText); })()`));
t.ok('the artist line is bone/70, not muted', await js(`(() => { const a = document.querySelector('[data-song-row] p.text-xs'); return !!a && a.classList.contains('text-bone/70') && !a.classList.contains('text-muted'); })()`));
const previewBtn = (title, scope = 'main') => `[...document.querySelectorAll(${JSON.stringify(scope + ' [data-song-preview]')})].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(title)})`;
const mini = () => js(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText ?? ''`);
const audioPlaying = `(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0; })()`;
const plog = () => js(`(localStorage.getItem('bmb:plog:device') || '').slice(-1700)`);
const audioState = () => js(`(() => { const a = document.querySelector('audio'); return a ? { paused: a.paused, t: a.currentTime, d: a.duration, ended: a.ended, err: a.error?.code ?? null, rs: a.readyState, seekable: a.seekable.length ? a.seekable.end(0) : 0, src: a.currentSrc.slice(0, 90) } : null; })()`);
t.equal('every row has a preview button with a play label', await js(`[...document.querySelectorAll('[data-song-row] [data-song-preview]')].map((b) => b.getAttribute('aria-label'))`), real.map((e) => `Play ${e.title}`));
t.ok('each preview button shows a visible play glyph', await js(`[...document.querySelectorAll('[data-song-row] [data-song-preview]')].every((b) => b.textContent.includes('▶'))`));
t.equal('preview buttons are 40 x 40', await js(`[...document.querySelectorAll('[data-song-row] [data-song-preview]')].filter((b) => { const r = b.getBoundingClientRect(); return Math.round(r.width) !== 40 || Math.round(r.height) !== 40; }).length`), 0);
t.equal('preview buttons are at least 24 x 24', await tooSmall('[data-song-preview]', 24, 24), []);
// Song 0 is already the CURRENT item here (the listen queue cued it), so the first tap is a toggle on a loaded song.
t.ok('tap the cover: it plays', await click(previewBtn(`Play ${real[0].title}`)));
t.ok('the mini-player shows that song', await waitFor(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes(${JSON.stringify(real[0].title)})`, 40000), await mini());
t.ok('and the button now says Pause', await waitFor(`${previewBtn(`Pause ${real[0].title}`)}`, 20000));
t.ok('with a pause glyph over the cover', await js(`${previewBtn(`Pause ${real[0].title}`)}?.textContent.includes('❚❚')`));
t.ok('the audio is playing', await waitFor(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0; })()`, 40000), JSON.stringify(await audioState()));
t.ok('tap again: it pauses', await click(previewBtn(`Pause ${real[0].title}`)) && await waitFor(`document.querySelector('audio')?.paused === true && ${previewBtn(`Play ${real[0].title}`)}`, 15000), JSON.stringify(await audioState()));
t.ok('the mini-player still shows the song', (await mini()).includes(real[0].title));
t.ok('the preview of a song does not play it at a saved place: it starts at the beginning', (await audioState())?.t < 30);
// "just the song": play it again, then jump to the last half second. Songs 0 and 1 are in the listen
// queue, so a player that advanced would now be playing song 1.
t.ok('tap again: it plays', await click(previewBtn(`Play ${real[0].title}`)) && await waitFor(`document.querySelector('audio') && !document.querySelector('audio').paused`, 20000));
t.ok('the audio has a length', await waitFor(`Number.isFinite(document.querySelector('audio')?.duration) && document.querySelector('audio').duration > 2`, 30000), JSON.stringify(await audioState()));
// The mini-player's own seek slider (setting `audio.currentTime` directly is overwritten by the player's position sync).
await js(`(() => { const a = document.querySelector('audio'); const r = document.querySelector('input[aria-label="Seek"]'); const v = String(a.duration - 0.6);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, v); r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
t.ok('the song reaches its end', await waitFor(`document.querySelector('audio')?.ended === true || (document.querySelector('audio')?.paused && document.querySelector('audio').currentTime >= document.querySelector('audio').duration - 0.2)`, 30000), JSON.stringify(await audioState()) + await plog());
await wait(2500);
const after = await mini();
t.ok('after the end the mini-player still shows the same song', after.includes(real[0].title), after);
t.ok('...and not the next song in the queue', !after.includes(real[1].title) || real[1].title === real[0].title, after);
t.ok('...and the audio is paused, not restarted', (await audioState())?.paused === true, JSON.stringify(await audioState()));
t.ok('...and the button says Play again', await js(`!!${previewBtn(`Play ${real[0].title}`)}`));
await js(`localStorage.removeItem('bmb:listen_queue:${npub}'); 1`);

t.ok('a song that is not loaded yet: tap its cover', await click(previewBtn(`Play ${real[4].title}`)));
t.ok('the mini-player switches to it', await waitFor(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes(${JSON.stringify(real[4].title)})`, 40000), await mini());
t.ok('and its button says Pause', await waitFor(`${previewBtn(`Pause ${real[4].title}`)}`, 20000));
await waitFor(audioPlaying, 40000); // let it really start before the next one: pausing a load in flight leaves the player's own stall guard armed
t.ok('and the first song says Play again', await js(`!!${previewBtn(`Play ${real[0].title}`)}`));
console.log('--- 3c. the Add songs sheet previews too ---');
t.ok('open Add songs', await click(byText('+ ADD SONGS')) && await waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Add songs')`, 10000));
await click(`[...document.querySelectorAll('[role=dialog] [role=tab]')].find((b) => b.textContent.trim() === 'FAVORITES')`);
t.ok('FAVORITES lists the saved song', await waitFor(`document.querySelector('[role=dialog] [aria-label="Saved songs"] [data-add-row]')`, 30000));
t.ok('the favorite row has a preview button', await waitFor(`${previewBtn(`Play ${real[2].title}`, '[role=dialog]')}`, 10000));
t.ok('FAVORITES: tap its cover', await click(previewBtn(`Play ${real[2].title}`, '[role=dialog]')));
t.ok('FAVORITES: the mini-player shows that song (resolved by guid)', await waitFor(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes(${JSON.stringify(real[2].title)})`, 40000), await mini());
t.ok('FAVORITES: the button says Pause', await waitFor(`${previewBtn(`Pause ${real[2].title}`, '[role=dialog]')}`, 20000));
await waitFor(audioPlaying, 40000);
t.ok('the sheet: no horizontal overflow', await overflowFree());
t.equal('the sheet preview buttons are at least 24 x 24', await tooSmall('[role=dialog] [data-song-preview]', 24, 24), []);
await click(previewBtn(`Pause ${real[2].title}`, '[role=dialog]'));
await click(`[...document.querySelectorAll('[role=dialog] [role=tab]')].find((b) => b.textContent.trim() === 'SEARCH')`);
const q = (real[3].feedTitle || real[3].title).slice(0, 40);
await setValue('[role=dialog] [data-add-songs-search]', q);
t.ok('SEARCH: an album is listed', await waitFor(`document.querySelector('[role=dialog] [data-album-row]')`, 40000));
await click(`document.querySelector('[role=dialog] [data-album-row]')`);
t.ok('SEARCH: the album lists tracks with preview buttons', await waitFor(`document.querySelector('[role=dialog] [aria-label="Songs in this album"] [data-song-preview]')`, 40000));
const trackLabel = await js(`document.querySelector('[role=dialog] [aria-label="Songs in this album"] [data-song-preview]').getAttribute('aria-label')`);
const trackTitle = trackLabel.replace(/^Play /, '');
t.ok('SEARCH: tap a track cover', await click(`document.querySelector('[role=dialog] [aria-label="Songs in this album"] [data-song-preview]')`));
t.ok('SEARCH: the mini-player shows that track', await waitFor(`document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes(${JSON.stringify(trackTitle)})`, 40000), `${trackTitle} / ${await mini()}`);
await waitFor(audioPlaying, 40000);
t.ok('SEARCH: its button says Pause', await waitFor(`document.querySelector('[role=dialog] [aria-label="Songs in this album"] [data-song-preview]')?.getAttribute('aria-label') === ${JSON.stringify('Pause ' + trackTitle)}`, 20000), `${trackLabel} / ${await js(`document.querySelector('[role=dialog] [aria-label="Songs in this album"] [data-song-preview]')?.getAttribute('aria-label')`)} / ${JSON.stringify(await audioState())} / ${await plog()}`);
t.ok('the album: no horizontal overflow', await overflowFree());
t.ok('the song of the album plays under its OWN feed, not a playlist', await js(`!document.querySelector(${JSON.stringify(MINI_BAR)})?.innerText.includes('e2e community playlist')`));
await click(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DONE')`);
await wait(500);

console.log('--- 3d. a song that cannot load says so ---');
await js(`localStorage.removeItem('bmb:favepisodes:${npub}'); 1`);
await seed(draft({ songs: [{ feedGuid: real[0].podcastGuid, itemGuid: 'no-such-song-guid-e2e' }, ...songs.slice(0, 9)] }), labels);
await go('/playlists/make');
t.ok('the draft is back', await waitFor(`document.querySelectorAll('[data-song-row]').length === 10`, 20000));
t.ok('tap the broken song', await click(`document.querySelector('[data-song-row] [data-song-preview]')`));
t.ok('it says: Could not load this song.', await waitFor(`document.querySelector('[data-song-row] [data-preview-error]')?.innerText.includes('Could not load this song.')`, 40000));
t.ok('the line is a polite live region', await js(`document.querySelector('[data-song-row] [data-preview-error]')?.getAttribute('aria-live') === 'polite'`));
t.ok('and the button is back to Play', await js(`document.querySelector('[data-song-row] [data-song-preview]').getAttribute('aria-label').startsWith('Play ') && document.querySelector('[data-song-row] [data-song-preview]').textContent.includes('▶')`));
t.ok('and nothing started playing', await js(`!document.querySelector('audio') || document.querySelector('audio').paused`), JSON.stringify(await audioState()));
t.ok('the failed row: no horizontal overflow', await overflowFree());
await seed(draft(), labels);
await go('/playlists/make');
t.ok('the form is back', await waitFor(`document.querySelector('#pl-title')`));
await wait(500);
t.equal('twelve rows again', await rows(), 12);

console.log('--- 4. what PUBLISH still needs ---');
await setValue('#pl-title', '');
await wait(300);
t.ok('no title: PUBLISH stays on', await js(`!${byText('PUBLISH')}.disabled`));
t.ok('and it says Add a title', (await js(`document.querySelector('[data-testid=why-blocked]')?.innerText`)) === 'Add a title');
t.ok('pressing it opens the checklist', await pressPublish());
t.equal('...with only the title missing', await checkState(), [['title', false], ['songs', true]]);
await closeCheck();
await setValue('#pl-title', 'shit mix');
await wait(300);
t.ok('profanity: shows what will publish', (await body()).includes('Will publish as: **** mix'));
// A secret key in the title or the description: refused on screen, before anything is sent.
// A throwaway key made for this line; it belongs to nobody.
const NSEC = nip19.nsecEncode(generateSecretKey());
await js(`window.__cpWrites = 0; const f0 = window.fetch; window.fetch = (u, i) => { if (String(u).includes('/api/community-playlists') && i?.method && i.method !== 'GET') window.__cpWrites++; return f0(u, i); }; 1`);
await setValue('#pl-title', `my mix ${NSEC}`);
await wait(300);
t.equal('an nsec in the title: PUBLISH stays on and the reason names the title',
  await js(`[${byText('PUBLISH')}.disabled, document.querySelector('[data-testid=why-blocked]')?.innerText ?? '']`).then(([d, w]) => [d, /title/i.test(w) && /secret key/i.test(w)]),
  [false, true]);
t.ok('pressing it opens the checklist', await pressPublish());
t.ok('...which names the key under ALSO FIX', await js(`/title holds what looks like a secret key/.test(document.querySelector('[data-publish-check] [data-check-others]')?.innerText ?? '')`));
t.ok('...and never quotes it', !(await js(`document.querySelector('[data-publish-check]')?.innerText ?? ''`)).includes(NSEC));
await wait(300);
t.equal('...and pressing it sends nothing', await js(`window.__cpWrites`), 0);
await closeCheck();
await setValue('#pl-title', 'e2e community playlist');
await setValue('#pl-desc', `my songs, key=nostr:${NSEC.toUpperCase()}`);
await wait(300);
t.equal('an nsec glued into the description: PUBLISH stays on and the reason names the description',
  await js(`[${byText('PUBLISH')}.disabled, document.querySelector('[data-testid=why-blocked]')?.innerText ?? '']`).then(([d, w]) => [d, /description/i.test(w) && /secret key/i.test(w)]),
  [false, true]);
await setValue('#pl-desc', 'made by e2e-community-ui');
await wait(300);
t.ok('without it, the reason line is gone', await js(`!${byText('PUBLISH')}.disabled && !document.querySelector('[data-testid=why-blocked]')`));
await setValue('#pl-title', 'e2e community playlist');
await click(`document.querySelectorAll('[aria-label="Remove"]')[0]`);
await click(`document.querySelectorAll('[aria-label="Remove"]')[0]`);
await wait(300);
t.equal('two removed: ten left, PUBLISH on', await js(`[document.querySelectorAll('[data-song-row]').length, !${byText('PUBLISH')}.disabled]`), [10, true]);
await click(`document.querySelectorAll('[aria-label="Remove"]')[0]`);
await wait(300);
t.equal('nine songs: PUBLISH stays on, says Add 1 more', await js(`[${byText('PUBLISH')}.disabled, document.querySelector('[data-testid=why-blocked]')?.innerText]`), [false, 'Add 1 more song']);
t.ok('pressing it opens the checklist', await pressPublish());
t.equal('...with only the songs missing', await checkState(), [['title', true], ['songs', false]]);
t.ok('...counting 9 of 10', /9 of 10 now\. Add 1 more\./.test((await check())[1]?.[2] ?? ''));
t.equal('...and its fix is + ADD SONGS', await checkFixes(), ['+ ADD SONGS']);
await closeCheck();
const first = real[3].guid; // the one now second
await click(`document.querySelectorAll('[aria-label="Move down"]')[0]`);
await wait(300);
t.ok('down moves a row', (await js(`document.querySelectorAll('[data-song-row]')[1].innerText`)).includes(real[3].title));
t.equal('after a move the numbers still run 1 to 9 in order', await numbers(), Array.from({ length: 9 }, (_, k) => String(k + 1)));
await wait(300);
const saved = await stored();
t.equal('the draft on disk has nine songs and the new order', [saved?.draft.songs.length, saved?.draft.songs[1].itemGuid], [9, first]);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`);
await wait(500);
t.equal('after a reload: same title and nine rows', [await js(`document.querySelector('#pl-title').value`), await rows()], ['e2e community playlist', 9]);

console.log('--- 5. the server says no ---');
await seed(draft({ songs: [...songs.slice(0, 11), { feedGuid: songs[0].feedGuid, itemGuid: 'no-such-song-guid-e2e' }] }), { ...labels, 'no-such-song-guid-e2e': { title: 'Ghost Song' } });
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('PUBLISH'));
t.ok('a song that is not found is named', await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText.includes('Ghost Song')`, 30000));
t.ok('the page stays on the maker', await js(`!document.querySelector('[data-testid=published]')`));
await seed(draft({ artUrl: ART_TOO_SMALL }), labels);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('PUBLISH'));
t.ok('a small picture is refused in words', await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText.includes('The picture must be at least 300 px on its shortest side.')`, 30000));
t.ok('with the cover preview still on screen', await js(`!!document.querySelector('[data-testid=cover-preview]')`));
// A body the server will not read: 500 songs with long item guids pass every rule on the
// page, and the route answers 400 `payload too large`. The page must say so, not "try again".
{
  const huge = Array.from({ length: 500 }, (_, i) => ({ feedGuid: songs[0].feedGuid, itemGuid: `e2e-huge-${i}-${'x'.repeat(600)}` }));
  await seed(draft({ songs: huge }), {});
  await go('/playlists/make');
  await waitFor(`document.querySelectorAll('[data-song-row]').length === 500`, 30000);
  t.ok('a 500-song draft over the size cap: no reason line (every rule on the page passes)', await js(`!${byText('PUBLISH')}.disabled && !document.querySelector('[data-testid=why-blocked]')`));
  await click(byText('PUBLISH'));
  t.ok('the server\'s "payload too large" is shown as: too large, remove some songs',
    await waitFor(`/too large/i.test(document.querySelector('[data-testid=refusals]')?.innerText ?? '') && /remove some songs/i.test(document.querySelector('[data-testid=refusals]')?.innerText ?? '')`, 30000),
    await js(`document.querySelector('[data-testid=refusals]')?.innerText ?? '(no refusal box)'`));
  t.ok('...not the generic "Try again" line', !(await js(`document.querySelector('[data-testid=refusals]')?.innerText ?? ''`)).includes('Could not save the playlist'));
}

console.log('--- 6. a silent signer ---');
await seed(draft(), labels);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await setValue('#pl-desc', 'still here after a timeout');
// 400 ms, not the brief's 5 s: same code path in signedFetch, shorter run.
await js(`window.__silent = true; window.__bmbSignTimeoutMs = 400; 1`);
await click(byText('PUBLISH'));
t.ok('no answer: the page says so', await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText.includes('signer did not answer')`, 10000));
t.ok('and PUBLISH is on again', await js(`!${byText('PUBLISH')}.disabled`));
t.equal('and the 12 rows are still on the page', await rows(), 12);
t.equal('and the draft is still in localStorage', (await stored())?.draft.description, 'still here after a timeout');
await js(`window.__silent = false; delete window.__bmbSignTimeoutMs; 1`);

console.log('--- 7. publish, edit, save, delete ---');
await click(byText('PUBLISH'));
t.ok('a 201 shows the Published view', await waitFor(`document.querySelector('[data-testid=published]')`, 30000));
const pub = await body();
t.ok('with the track count', pub.includes('♫ MUSIC PLAYLIST · 12 TRACKS'));
for (const w of ['PLAY', 'EDIT', 'SHARE', 'COPY', 'Paste this address into any Podcasting 2.0 app to follow the playlist. It updates when you edit it.'])
  t.ok(`published: ${w}`, pub.includes(w), 'missing');
const feedUrl = await js(`document.querySelector('#feed-address').value`);
const id = /feeds\/playlists\/([0-9a-f-]{36})\.xml$/.exec(feedUrl)?.[1];
t.ok('the feed address is the playlist feed', !!id, feedUrl);
t.equal('the feed answers 200', (await fetch(feedUrl)).status, 200);
t.equal('the saved draft is gone', await stored(), null);
// The server announces the feed to Podcast Index at PUBLISH (lib/community/pi-notify.ts);
// the maker sees one status line and no button. A localhost feed is never in the index:
// this is the REAL lookup answering "not listed", so the line says waiting.
t.ok('published: the Podcast Index line says waiting (the real lookup)', await waitFor(`document.querySelector('[data-testid=pi-listing]')?.dataset.pi === 'waiting'`, 20000),
  await js(`document.querySelector('[data-testid=pi-listing]')?.dataset.pi ?? 'no line'`));
t.equal('published: one line of text, no link and no button',
  await js(`(() => { const x = document.querySelector('[data-testid=pi-listing]'); return [x.innerText.trim(), x.querySelectorAll('a, button').length]; })()`),
  ['Podcast Index: waiting. A new playlist can take some minutes to show there.', 0]);
t.ok('published: no add form anywhere on the page', await js(`![...document.querySelectorAll('a')].some((a) => a.href.startsWith('https://podcastindex.org/add'))`));
t.ok('published: no horizontal overflow', await overflowFree());
t.equal('published: controls at least 24 x 24', await tooSmall('main button, main a, main input', 24, 24), []);


console.log('--- 7a. /playlists: listed first, EDIT on your own, hearts (390 x 844) ---');
// A fresh fake address: /api/playlist allows 30 a minute, and a reader opens rows here.
IP = `10.79.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
// Recorders, installed for every later document: each EVENT frame the page sends, with the
// socket it went to; and a switch (localStorage) that fakes the store's answer.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    window.__ws = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (d) { try { if (String(d).startsWith('["EVENT"')) window.__ws.push({ url: this.url, kind: JSON.parse(d)[1].kind }); } catch {} return send.call(this, d); };
    const f = window.fetch;
    window.fetch = (...a) => {
      let mode = null; try { mode = localStorage.getItem('__e2eStore'); } catch {}
      const u = String(a[0]);
      // 'down' is the WHOLE store down: the Community list AND the owner reads
      // ('?owner=') of "Your playlists", as when the database cannot be reached.
      if (mode === 'down' && (u === '/api/community-playlists' || u.startsWith('/api/community-playlists?owner='))) {
        return Promise.resolve(new Response('{}', { status: 503 }));
      }
      // ...and every curated playlist loads then, a made-up row for each one that does not: "N more couldn't be
      // loaded" can only be the store's half folded in. An owner takes a feed away now and then (one is a 404
      // since December 2026), and the page says so, rightly.
      if (mode === 'down' && u === '/api/curated-playlists') {
        return f(...a).then((r) => r.json()).then((d) => {
          const feeds = d.feeds || [], have = new Set(feeds.map((p) => p.url));
          for (const url of ${JSON.stringify(COMMUNITY_PLAYLIST_URLS)}) {
            if (!have.has(url)) feeds.push({ id: 'e2e-' + feeds.length, title: 'E2E curated ' + feeds.length, url, medium: 'musicl', isPreview: true });
          }
          return new Response(JSON.stringify({ ...d, feeds, listed: feeds.length }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
      }
      if (mode && u === '/api/community-playlists') {
        if (mode === 'dupe') return Promise.resolve(new Response(JSON.stringify({ playlists: [{ id: '11111111-1111-4111-8111-111111111111', title: 'DUPE STORED', description: '', feedUrl: 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml', podcastGuid: 'dupe-guid', ownerPubkey: 'a'.repeat(64), ownerNpub: 'npub1dupe', coverUrl: '', songCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] }), { status: 200 }));
      }
      return f(...a);
    };
  })();
` });
const community = `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Community music playlists')`;
const comRows = `[...${community}.querySelectorAll('li')]`;
const plGuid = (await (await fetch(`${APP}/api/community-playlists`)).json()).playlists.find((p) => p.id === id)?.podcastGuid;
t.ok('the stored playlist has a podcastGuid', !!plGuid, String(plGuid));
await js(`localStorage.setItem('bmb:fav_privacy:${npub}', 'public'); 1`);
await go('/playlists');
t.ok('Community lists the new playlist', await waitFor(`${community} && ${comRows}.some((l) => l.innerText.includes('e2e community playlist'))`, 30000));
t.ok('...first', await js(`${comRows}[0].innerText.includes('e2e community playlist')`));
t.ok('the blurb', await js(`${community}.innerText.includes('Made by listeners, sorted by the app each one was made on.')`));
// Chad, 2026-12-04: the Community rows sorted by the app each was made on, this app first.
const group = (k) => `${community}.querySelector('[data-playlist-app="${k}"]')`;
const groupRows = (k) => `[...${group(k)}.querySelectorAll('li')]`;
t.equal('the groups, in order: this app, then v4vmusic.com, then podtunes.app',
  await js(`[...${community}.querySelectorAll('[data-playlist-app]')].map((g) => [g.dataset.playlistApp, g.querySelector('h3')?.textContent])`),
  [['here', 'Made on Boost Me Bitch'], ['v4vmusic', 'Made on v4vmusic.com'], ['podtunes', 'Made on podtunes.app']]);
t.ok('the new playlist is in this app\'s group, and in no other', await js(`${groupRows('here')}.some((l) => l.innerText.includes('e2e community playlist')) && !${groupRows('v4vmusic')}.some((l) => l.innerText.includes('e2e community playlist'))`));
await waitFor(`!/loading playlists/i.test(${community}.innerText)`, 60000);
t.ok('the v4vmusic.com group lists the curated playlists, none with EDIT', await js(`${groupRows('v4vmusic')}.length >= 10 && !${group('v4vmusic')}.querySelector('a[data-edit-playlist]')`), String(await js(`${groupRows('v4vmusic')}.length`)));
t.equal('the make links: this app\'s maker, then v4vmusic.com/playlists and podtunes.app/playlists in a new tab',
  await js(`[...${community}.querySelectorAll('a[data-make-playlist]')].map((a) => [a.closest('[data-playlist-app]').dataset.playlistApp, a.getAttribute('href'), a.target || null])`),
  [['here', '/playlists/make?new=1', null], ['v4vmusic', 'https://v4vmusic.com/playlists', '_blank'], ['podtunes', 'https://podtunes.app/playlists', '_blank']]);
t.equal('each group\'s count line equals its rows', await js(`[...${community}.querySelectorAll('[data-playlist-app]')].map((g) => { const m = /^(\\d+)(?: of \\d+)? playlists?$/mi.exec(g.innerText); return !!m && Number(m[1]) === g.querySelectorAll('li').length; })`), [true, true, true]);
t.equal('the make links are at least 24 px tall', await tooSmall('a[data-make-playlist]', 0, 24), []);
t.equal('exactly one EDIT in the section, on that row', await js(`[${comRows}.filter((l) => l.querySelector('a[data-edit-playlist]')).length, ${comRows}[0].querySelector('a[data-edit-playlist]')?.getAttribute('href')]`), [1, `/playlists/make?id=${id}`]);
t.equal('EDIT is named for its playlist', await js(`${comRows}[0].querySelector('a[data-edit-playlist]')?.getAttribute('aria-label')`), 'Edit e2e community playlist');
t.ok('EDIT is a sibling of the row button, never inside it', await js(`!document.querySelector('li button a[data-edit-playlist], li button [data-edit-playlist]')`));
// #602: a stored row stamps NOT IN PI only on Podcast Index's own "not found"
// (`playlistsNotInPi`). A local test playlist is never in PI, so ask the same
// batch route the page asks, and expect the stamp only when PI answered null.
const piSays = await fetch(`${APP}/api/by-guid/batch?guids=${encodeURIComponent(plGuid)}`).then((r) => r.json()).catch(() => null);
const piMiss = !!piSays?.podcasts && Object.prototype.hasOwnProperty.call(piSays.podcasts, plGuid) && piSays.podcasts[plGuid] === null;
if (piMiss) t.ok('the stored row PI answered "not found" for stamps NOT IN PI', await waitFor(`${comRows}[0].innerText.includes('NOT IN PI')`, 30000));
else t.ok('the stored row PI did not answer "not found" for prints no NOT IN PI', await js(`!${comRows}[0].innerText.includes('NOT IN PI')`));
t.ok('a curated row PI has not indexed still stamps NOT IN PI (the stamp is not suppressed everywhere)', await waitFor(`${comRows}.some((l) => !l.querySelector('a[data-edit-playlist]') && !l.innerText.includes('e2e community playlist') && l.innerText.includes('NOT IN PI'))`, 30000));
t.ok('the stored row shows its track count', await waitFor(`${comRows}[0].innerText.includes('12 tracks')`, 30000));
// Every playlist row is counted: the old pass stopped at 12 (Chad, 2026-11-28),
// and `/api/playlist-counts` has no row cap. `/ \d+ tracks?/` takes "1 track".
t.ok('every playlist row prints a count, past the old 12', await waitFor(`(() => { const r = [...document.querySelectorAll('section li')].filter((l) => l.innerText.includes('PLAYLIST')); return r.length >= 1 && r.filter((l) => /\\d tracks?/.test(l.innerText)).length === r.length; })()`, 90000), await js(`[...document.querySelectorAll('section li')].filter((l) => l.innerText.includes(' tracks')).length + ' of ' + [...document.querySelectorAll('section li')].length`));
t.ok('/playlists: no horizontal overflow', await overflowFree());
t.equal('EDIT is at least 24 x 24', await tooSmall('a[data-edit-playlist]', 24, 24), []);
t.equal('the row heart is at least 24 x 24', await tooSmall('li button[aria-label$="podcast"]', 24, 24), []);
t.ok('the curated section still lists its own', await js(`!!document.querySelector('section h2') && [...document.querySelectorAll('section')].some((s) => s.querySelector('h2')?.textContent === 'Curated music playlists')`));
// someone else sees the row and no EDIT
cur = { sk: sk2, pk: pk2 };
await js(`localStorage.setItem('bmb:npub', ${JSON.stringify(npub2)}); 1`);
await go('/playlists');
t.ok('another key still sees the row', await waitFor(`${community} && ${comRows}.some((l) => l.innerText.includes('e2e community playlist'))`, 30000));
t.ok('the page is signed in as key 2 (account button names it)', await waitFor(`[...document.querySelectorAll('[aria-label^="Account:"]')].some((b) => b.getAttribute('aria-label').includes(${JSON.stringify(npub2.slice(0, 6) + '…' + npub2.slice(-6))}))`, 20000), await js(`[...document.querySelectorAll('[aria-label^="Account:"]')].map((b) => b.getAttribute('aria-label')).join('|')`));
t.equal('...with no EDIT anywhere', await js(`document.querySelectorAll('a[data-edit-playlist]').length`), 0);
cur = { sk, pk };
await js(`localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); 1`);

// the store cannot be reached: the curated rows stay, and the page says something is missing
await js(`localStorage.setItem('__e2eStore', 'down'); 1`);
await go('/playlists');
t.ok('store down: the curated rows are still listed', await waitFor(`${community} && ${comRows}.length >= 1 && !/loading playlists/i.test(${community}.innerText)`, 40000));
t.ok('store down: the line names the missing half, with a RETRY', await js(`${community}.innerText.includes("Music playlists made on Boost Me Bitch couldn't be loaded just now.") && !![...${community}.querySelectorAll('[data-testid=store-down] button')].find((b) => b.textContent.includes('RETRY'))`));
t.ok('store down: the line is in this app\'s group, which prints no count', await js(`!!${group('here')}.querySelector('[data-testid=store-down]') && !/^\\d+ playlists?$/mi.test(${group('here')}.innerText)`));
t.ok('store down: not folded into a count ("1 more")', await js(`!/\\d+ more couldn't be loaded/.test(${community}.innerText) && !/\\d+ of \\d+ playlists/i.test(${community}.innerText)`));
t.ok('store down: no stored row, no EDIT', await js(`!${community}.innerText.includes('e2e community playlist') && !document.querySelector('a[data-edit-playlist]')`));
// "Your playlists" asks the store for the owner's rows on its own: a failed read is
// "couldn't load" with a RETRY, never "No playlists yet" (an empty claim).
const yours = `document.querySelector('[data-your-playlists]')`;
t.ok('store down: Your playlists says its read failed, with a RETRY, never "No music playlists yet"', await waitFor(`!!${yours} && ${yours}.innerText.includes("couldn't load your published music playlists") && [...${yours}.querySelectorAll('button')].some((b) => b.textContent.includes('RETRY')) && !${yours}.innerText.includes('No music playlists yet')`, 20000));
// RETRY once the store answers again: the published row comes back, with its EDIT.
await js(`localStorage.removeItem('__e2eStore'); 1`);
await js(`[...${yours}.querySelectorAll('button')].find((b) => b.textContent.includes('RETRY')).click(); 1`);
t.ok('Your playlists RETRY: the published row comes back, with its EDIT', await waitFor(`${yours}.innerText.includes('e2e community playlist') && !!${yours}.querySelector('a[data-edit-playlist][href="/playlists/make?id=${id}"]')`, 30000));
// a stored playlist and a curated one with the same feed URL: one row
await js(`localStorage.setItem('__e2eStore', 'dupe'); 1`);
await go('/playlists');
t.ok('same feed URL: the stored row shows', await waitFor(`${community} && ${comRows}.some((l) => l.innerText.includes('DUPE STORED'))`, 40000));
await waitFor(`!/loading playlists/i.test(${community}.innerText)`, 40000);
t.equal('same feed URL: it appears once, in this app\'s group, and each group\'s count line equals its rows', await js(`(() => { const counts = [...${community}.querySelectorAll('[data-playlist-app]')].map((g) => { const m = /^(\\d+)(?: of \\d+)? playlists?$/mi.exec(g.innerText); return !!m && Number(m[1]) === g.querySelectorAll('li').length; }); return [${comRows}.filter((l) => l.innerText.includes('DUPE STORED')).length, ${groupRows('here')}.filter((l) => l.innerText.includes('DUPE STORED')).length, counts]; })()`), [1, 1, [true, true, true]]);
t.ok('same feed URL: that row has no EDIT', await js(`!${comRows}[0].querySelector('a[data-edit-playlist]')`));
await js(`localStorage.removeItem('__e2eStore'); 1`);

// favorites, local relay only
await go('/playlists');
await waitFor(`${community} && ${comRows}.some((l) => l.innerText.includes('e2e community playlist'))`, 30000);
const favGuids = (k) => js(`Object.keys(JSON.parse(localStorage.getItem(${JSON.stringify(k + ':' + npub)}) || '{}'))`);
const favEntry = (k, key) => js(`JSON.parse(localStorage.getItem(${JSON.stringify(k + ':' + npub)}) || '{}')[${JSON.stringify(key)}] ?? null`);
t.ok('the row heart (playlist) renders for a stored playlist', await js(`!!${comRows}[0].querySelector('button[aria-label="Favorite playlist"]')`));
await click(`${comRows}[0].querySelector('button[aria-label="Favorite playlist"]')`);
t.ok('row heart: favorites[<playlist podcastGuid>] is set', await waitFor(`JSON.parse(localStorage.getItem('bmb:favorites:${npub}') || '{}')[${JSON.stringify(plGuid)}]`, 15000), JSON.stringify(await favGuids('bmb:favorites')));
t.ok('the favorite is the playlist: its url and the musicL medium', await js(`(() => { const f = JSON.parse(localStorage.getItem('bmb:favorites:${npub}'))[${JSON.stringify(plGuid)}]; return f.url === ${JSON.stringify(feedUrl)} && /^musicl$/i.test(f.medium ?? ''); })()`), JSON.stringify(await favEntry('bmb:favorites', plGuid)));
const waitPublished = async (needle) => { for (let i = 0; i < 40; i++) { const e = published.filter((x) => x.kind === 10333 && JSON.stringify(x.tags).includes(needle)).at(-1); if (e) return e; await wait(250); } return null; };
const favEvent = await waitPublished(plGuid);
t.ok('a kind:10333 reached the LOCAL relay naming the playlist', !!favEvent);
const iAt = (favEvent?.tags ?? []).findIndex((x) => x[0] === 'i' && x[1] === `podcast:guid:${plGuid}`);
t.ok("its `i` tag sits in a run whose medium tag is musicL", iAt > 0 && favEvent.tags[iAt - 1][0] === 'medium' && /^musicl$/i.test(favEvent.tags[iAt - 1][1]), JSON.stringify(favEvent?.tags));
// open the row: the track list plays, 12 rows, header heart is pressed
await click(`${comRows}[0].querySelector(':scope > button')`);
t.ok('opening the row shows its 12 tracks', await waitFor(`document.querySelectorAll('button[aria-label^="More actions for"]').length === 12`, 40000), String(await js(`document.querySelectorAll('button[aria-label^="More actions for"]').length`)));
// The header's ♡ is in its ⋯ menu since the 2026-12-05 trial (docs/ui.md,
// "Episode detail view"); the menu stays open after the heart's press.
const SHOW_MORE = `document.querySelector('button[aria-label="More for this show"]')`;
t.ok('the header ⋯ opens', await click(SHOW_MORE) && await waitFor(`!!document.querySelector('[role=menu] button[aria-label="Unfavorite playlist"]')`, 10000));
t.ok('the header heart is on the open playlist and is pressed', await js(`document.querySelectorAll('button[aria-label="Unfavorite playlist"]').length === 1`));
await click(`document.querySelector('[role=menu] button[aria-label="Unfavorite playlist"]')`);
t.ok('header heart off: the playlist favorite is gone', await waitFor(`!JSON.parse(localStorage.getItem('bmb:favorites:${npub}') || '{}')[${JSON.stringify(plGuid)}]`, 15000));
await click(`document.querySelector('[role=menu] button[aria-label="Favorite playlist"]')`);
t.ok('header heart on: favorites[<playlist podcastGuid>] is set again', await waitFor(`JSON.parse(localStorage.getItem('bmb:favorites:${npub}') || '{}')[${JSON.stringify(plGuid)}]`, 15000));
await click(SHOW_MORE); // closes it, so the row menu below is the only one
// a song's own heart, in its row menu
t.ok('the row menu opens', await click(`document.querySelectorAll('button[aria-label^="More actions for"]')[0]`) && await waitFor(`document.querySelector('[role=menu] button[aria-label="Favorite episode"]')`, 10000));
await click(`document.querySelector('[role=menu] button[aria-label="Favorite episode"]')`);
t.ok('a song heart: favoriteEpisodes[<itemGuid>] is set', await waitFor(`JSON.parse(localStorage.getItem('bmb:favepisodes:${npub}') || '{}')[${JSON.stringify(real[0].guid)}]`, 15000));
const songFav = await favEntry('bmb:favepisodes', real[0].guid);
t.equal("the song's feedGuid is its OWN feed, never the playlist's", [songFav?.feedGuid === real[0].podcastGuid, songFav?.feedGuid !== plGuid], [true, true]);
t.equal("the song favorite carries no medium or feedUrl copied from the playlist", [songFav?.medium ?? null, songFav?.feedUrl ?? null].map((v) => v === null || (v !== feedUrl && !/^musicl$/i.test(String(v)))), [true, true]);
t.ok('the playlist favorite is still there beside it', !!(await favEntry('bmb:favorites', plGuid)));
t.ok('the song favorite reached the LOCAL relay', !!(await waitPublished(real[0].guid)));
const outside = await js(`window.__ws.filter((w) => !/^ws:\\/\\/127\\.0\\.0\\.1:/.test(w.url))`);
t.equal('no event of any kind went to a public relay', outside, []);
t.ok('the local relay is the only one that took EVENTs', await js(`window.__ws.length > 0 && window.__ws.every((w) => w.url.startsWith('ws://127.0.0.1:${PORT}'))`));


// Node-side PUT as the owner: makes the page's version number stale.
const putAsOwner = async (draftBody, expected) => {
  const url = `${APP}/api/community-playlists/${id}`;
  const payload = { draft: draftBody, expectedUpdatedAt: expected };
  const token = await getToken(url, 'PUT', (e) => finalizeEvent(e, sk), true, payload);
  return fetch(url, { method: 'PUT', headers: { authorization: token, 'content-type': 'application/json', 'x-real-ip': IP }, body: JSON.stringify(payload) });
};
const serverVersion = async () => (await (await fetch(`${APP}/api/community-playlists/${id}`)).json()).playlist;
const openEdit = async () => {
  await go(`/playlists/make?id=${id}`);
  return waitFor(`document.querySelector('#pl-title') && !!${byText('SAVE')}`, 20000);
};


console.log('--- 7b. add songs: SEARCH and FAVORITES (390 x 844) ---');
// A fresh, empty draft, a title, and favorites seeded the way the signed-in cache is stored.
const favKey = `bmb:favepisodes:${npub}`;
const favs = Object.fromEntries(real.slice(6, 12).map((e, i) => [e.guid, {
  itemGuid: e.guid, feedGuid: e.podcastGuid, title: e.title, podcastTitle: e.feedTitle ?? 'Artist', medium: 'music', addedAt: 1000 + i }]));
favs['ep-podcast-guid'] = { itemGuid: 'ep-podcast-guid', feedGuid: 'feed-podcast-guid', title: 'A Podcast Episode', medium: 'podcast', addedAt: 5000 };
favs['undef-with-enclosure'] = { itemGuid: 'undef-with-enclosure', feedGuid: 'feed-x', title: 'Undefined Medium Episode', enclosureUrl: 'https://example.com/a.mp3', addedAt: 5002 };
// Their host closed (lib/moved-feeds.ts): left out of Add songs, and still favorites. The third
// moved: its file plays, only its old cover is dead, so it stays.
favs['closed-audio'] = { itemGuid: 'closed-audio', feedGuid: 'feed-c1', title: 'Closed Audio', medium: 'music', enclosureUrl: 'https://op3.dev/e/media.rssblue.com/a.mp3', addedAt: 5003 };
favs['closed-cover'] = { itemGuid: 'closed-cover', feedGuid: 'feed-c2', title: 'Closed Cover Only', medium: 'music', image: 'https://media.rssblue.com/a.jpg', addedAt: 5004 };
favs['no-feed-guid'] = { itemGuid: 'no-feed-guid', title: 'Orphan Track', medium: 'music', addedAt: 5001 };
await go('/');
await js(`localStorage.setItem(${JSON.stringify(favKey)}, ${JSON.stringify(JSON.stringify(favs))}); 1`);
await js(`localStorage.removeItem(${JSON.stringify(KEY)}); 1`);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await setValue('#pl-title', 'sheet playlist');
const dlg = (sel) => `document.querySelector('[role=dialog]')${sel ? '.querySelector(' + JSON.stringify(sel) + ')' : ''}`;
const dlgBtn = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
t.ok('+ ADD SONGS opens the sheet', await click(byText('+ ADD SONGS')) && await waitFor(dlg()));
t.ok('the header reads 0 in sheet playlist', await waitFor(`document.querySelector('[data-testid=add-count]')?.innerText === '0 in sheet playlist'`));
t.ok('the line says both ways in', (await js(`document.querySelector('[role=dialog]').innerText`)).includes('Open an album to pick songs, or press + ADD ALL for the whole album.'));
// a pasted secret key is refused and never fetched
await js(`window.__searchCalls = 0; const f = window.fetch; window.fetch = (...a) => { if (String(a[0]).includes('/api/search')) window.__searchCalls++; return f(...a); }; 1`);
await setValue('[role=dialog] [data-add-songs-search]', 'nsec1' + 'q'.repeat(58));
await wait(700);
t.ok('an nsec is refused in words', await js(`!!document.querySelector('[data-testid=search-secret]')`));
t.equal('and no search request left', await js(`window.__searchCalls`), 0);
await js(`window.__fetch429 = true; if (!window.__origFetch) { window.__origFetch = window.fetch; window.fetch = (...a) => (window.__fetch429 && String(a[0]).includes('/api/search') ? Promise.resolve(new Response('{}', { status: 429 })) : window.__origFetch(...a)); } 1`);
await setValue('[role=dialog] [data-add-songs-search]', 'harbour exercises');
t.ok('a 429 says the search failed, not that nothing matched', await waitFor(`document.querySelector('[role=dialog]').innerText.includes('Search failed. Try again.') && !document.querySelector('[role=dialog]').innerText.includes('No albums found')`, 10000));
await js(`window.__fetch429 = false; 1`);
await setValue('[role=dialog] [data-add-songs-search]', '');
await setValue('[role=dialog] [data-add-songs-search]', 'harbour exercises');
t.ok('SEARCH lists albums', await waitFor(`document.querySelectorAll('[data-album-row]').length > 0`, 30000));
t.equal('the secret message is gone', await js(`!!document.querySelector('[data-testid=search-secret]')`), false);
t.ok('the sheet: no horizontal overflow', await overflowFree() && await js(`(() => { const c = document.querySelector('[role=dialog]'); return c.scrollWidth <= c.clientWidth; })()`));
t.equal('the sheet: every control at least 24 x 24', await tooSmall('[role=dialog] button, [role=dialog] input', 24, 24), []);
// Each + ADD checks the song before it goes in (CHECKING…, then ✓ ADDED or a reason), and a
// press on a row still checking does nothing: add one song at a time.
const addNext = async () => {
  const pressed = await js(`(() => { const b = document.querySelector('[data-add-row] button[aria-label^="Add "]:not([disabled])'); if (b) b.click(); return !!b; })()`);
  return pressed && waitFor(`!document.querySelector('[data-add-row] button[aria-label^="Add "][disabled]')`, 20000);
};
// open an album that has songs
let opened = false;
const nAlbums = await js(`document.querySelectorAll('[data-album-row]').length`);
for (let i = 0; i < Math.min(nAlbums, 12) && !opened; i++) {
  await js(`document.querySelectorAll('[data-album-row]')[${i}].click(); 1`);
  opened = await waitFor(`document.querySelectorAll('[data-add-row] button[aria-label^="Add "]').length >= 6 || ${dlgBtn('← RESULTS')}`, 20000)
    && await js(`document.querySelectorAll('[data-add-row] button[aria-label^="Add "]').length >= 6`);
  if (!opened) { await click(dlgBtn('← RESULTS')); await wait(300); }
}
t.ok('an album opens with at least 6 addable songs', opened);
for (let i = 0; i < 6; i++) await addNext();
t.equal('6 rows flipped to ADDED', await js(`document.querySelectorAll('[data-added]').length`), 6);
t.equal('the header reads 6 in sheet playlist', await js(`document.querySelector('[data-testid=add-count]').innerText`), '6 in sheet playlist');
t.ok('a row has an ADDED label', (await js(`document.querySelector('[data-added]').innerText`)).includes('✓ ADDED'));
await click(dlgBtn('FAVORITES'));
t.ok('FAVORITES lists the six saved songs, no podcast, no orphan', await waitFor(`document.querySelectorAll('[data-add-row]').length === 6`, 10000), await body());
const favText = await js(`document.querySelector('[role=dialog]').innerText`);
t.ok('no podcast episode and no orphan listed', !favText.includes('A Podcast Episode') && !favText.includes('Orphan Track') && !favText.includes('Undefined Medium Episode'));
t.ok('a saved song whose host closed is not offered', !favText.includes('Closed Audio') && !favText.includes('Closed Cover Only'));
t.equal('...one line says how many, with a link to Favorites', await js(`(() => { const p = document.querySelector('[data-fav-left-out]'); return [p?.innerText.trim(), p?.querySelector('a')?.getAttribute('href')]; })()`), ['2 saved songs are left out: their host closed. See Favorites', '/favorites']);
await shot('favorites-left-out-phone');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await wait(300);
await shot('favorites-left-out-desktop'); await phone(); await wait(300);
t.ok('...and they are still favorites', await js(`['closed-audio', 'closed-cover'].every((k) => k in JSON.parse(localStorage.getItem(${JSON.stringify(favKey)})))`));
t.equal('each favorite has + ADD', await js(`document.querySelectorAll('[data-add-row] button[aria-label^="Add "]').length`), 6);
t.equal('favorites: every control at least 24 x 24', await tooSmall('[role=dialog] button', 24, 24), []);
for (let i = 0; i < 6; i++) await addNext();
t.equal('the header reads 12 in sheet playlist', await js(`document.querySelector('[data-testid=add-count]').innerText`), '12 in sheet playlist');
t.equal('six ADDED in favorites', await js(`document.querySelectorAll('[data-added]').length`), 6);
// ✓ ADDED takes the song out again (Chad, 2026-12-19), and + ADD puts it back.
await wait(700);
await click(`document.querySelector('[data-added]')`);
t.ok('a press on ✓ ADDED takes the song out', await waitFor(`document.querySelectorAll('[data-added]').length === 5 && document.querySelector('[data-testid=add-count]').innerText === '11 in sheet playlist'`, 3000));
await addNext();
t.equal('+ ADD puts it back', await js(`document.querySelector('[data-testid=add-count]').innerText`), '12 in sheet playlist');
await click(dlgBtn('DONE'));
await wait(400);
t.ok('DONE closes the sheet', await js(`!document.querySelector('[role=dialog]')`));
t.equal('the maker shows twelve rows', await rows(), 12);
await click(byText('PUBLISH'));
t.ok('PUBLISH succeeds with those 12', await waitFor(`document.querySelector('[data-testid=published]')?.innerText.includes('♫ MUSIC PLAYLIST · 12 TRACKS')`, 30000), await body());
// empty favorites copy — from a user with NO list anywhere. Deleting only this
// device's cache is not that any more: since #601 a load whose device state would
// remove 9 of the 10 entries on the relay's list HOLDS ('mass-removal') and asks,
// and a device whose baseline saw a list never creates one ('create-held'). So the
// relay forgets the list and the device forgets the cache, the baseline and the
// cleared flag; the read then answers "no list", which is what "no saved songs" is.
for (const [id, e] of relay.events) if (e.kind === 10333 && e.pubkey === pk) relay.events.delete(id);
await js(`${JSON.stringify(['bmb:favorites', 'bmb:favepisodes', 'bmb:favbaseline', 'bmb:fav_cleared'].map((k) => `${k}:${npub}`))}.forEach((k) => localStorage.removeItem(k)); localStorage.removeItem(${JSON.stringify(KEY)}); 1`);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('+ ADD SONGS')); await waitFor(dlg());
await click(dlgBtn('FAVORITES')); await wait(300);
t.ok('empty favorites say so, once the read answered', await waitFor(`document.querySelector('[role=dialog]').innerText.includes('No saved songs yet. Tap ♡ on a song to save it.')`, 30000), await js(`document.querySelector('[role=dialog]')?.innerText ?? ''`));

// A song already in the playlist reads ADDED; remove it in the maker and the sheet offers + ADD again.
await js(`localStorage.setItem(${JSON.stringify(favKey)}, ${JSON.stringify(JSON.stringify({ [real[0].guid]: favs[real[0].guid] ?? { itemGuid: real[0].guid, feedGuid: real[0].podcastGuid, title: real[0].title, medium: 'music', addedAt: 1 } }))}); 1`);
await seed(draft({ songs: [songs[0]] }), labels);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('+ ADD SONGS')); await waitFor(dlg());
await click(dlgBtn('FAVORITES'));
t.ok('a song already in the playlist shows ADDED', await waitFor(`document.querySelectorAll('[data-added]').length === 1`, 20000));
await click(dlgBtn('DONE')); await wait(300);
await click(`document.querySelectorAll('[aria-label="Remove"]')[0]`); await wait(300);
await click(byText('+ ADD SONGS')); await waitFor(dlg());
await click(dlgBtn('FAVORITES')); await wait(300);
t.equal('after removing it, the sheet offers + ADD again', await js(`[document.querySelectorAll('[data-added]').length, document.querySelectorAll('[data-add-row] button[aria-label^="Add "]').length]`), [0, 1]);

// Every saved song is on a closed host: "No saved songs yet" would be false. The link leaves the maker.
await js(`localStorage.setItem(${JSON.stringify(favKey)}, ${JSON.stringify(JSON.stringify({ 'closed-audio': favs['closed-audio'] }))}); 1`);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('+ ADD SONGS')); await waitFor(dlg());
await click(dlgBtn('FAVORITES'));
t.ok('all left out: the line alone', await waitFor(`document.querySelector('[data-fav-left-out]')?.innerText.trim() === '1 saved song is left out: its host closed. See Favorites'`, 20000) && await js(`!/No saved songs yet|Loading your saved/.test(document.querySelector('[role=dialog]').innerText)`), await js(`document.querySelector('[role=dialog]').innerText`));
await click(`document.querySelector('[data-fav-left-out] a')`);
t.ok('the link goes to Favorites, and the sheet is closed', await waitFor(`location.pathname === '/favorites' && !document.querySelector('[role=dialog]')`, 20000), await js('location.href'));

// An unanswered favorites read is not "no saved songs": relays that never answer.
await js(`localStorage.removeItem(${JSON.stringify(favKey)}); localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify(['ws://127.0.0.1:1']))}); 1`);
await seed(draft(), labels);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(300);
await click(byText('+ ADD SONGS')); await waitFor(dlg());
await click(dlgBtn('FAVORITES'));
const sawLoading = await waitFor(`document.querySelector('[data-testid=fav-loading]') || document.querySelector('[data-testid=fav-degraded]')`, 20000);
const unanswered = await js(`document.querySelector('[role=dialog]').innerText`);
t.ok('an unanswered read says loading or could-not-read, never "No saved songs yet"', sawLoading && !unanswered.includes('No saved songs yet'), unanswered);
await signedIn();

// A second fake client address for the edit half: the 6-writes-a-minute limit is a window, so a
// run that takes its time before the edits can still land its seventh write inside one.
IP = `10.78.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
console.log('--- 8. edit from the server, two slots, a stale version ---');
await js(`localStorage.removeItem(${JSON.stringify(KEY)}); 1`);
await seed(draft({ title: 'other draft' }), labels);
t.ok('?id=<id> loads with no draft on disk', await openEdit());
t.ok('titles come from the server', await waitFor(`document.querySelector('[data-song-row]')?.innerText.includes(${JSON.stringify(real[0].title)})`, 20000));
t.ok('covers come from the server too', await waitFor(`document.querySelectorAll('[data-song-row] [data-song-art] img').length >= ${withArt}`, 20000), String(await js(`document.querySelectorAll('[data-song-row] [data-song-art] img').length`)));
t.equal('prefilled: title, twelve rows, DELETE offered', [await js(`document.querySelector('#pl-title').value`), await rows(), await js(`!!${byText('DELETE')}`)], ['e2e community playlist', 12, true]);
t.equal('loading wrote no edit draft', await js(`localStorage.getItem(${JSON.stringify(editKey(id))})`), null);
await setValue('#pl-title', 'e2e community playlist v2');
await wait(400);
t.equal('a change writes the edit slot', JSON.parse(await js(`localStorage.getItem(${JSON.stringify(editKey(id))})`))?.draft.title, 'e2e community playlist v2');
t.equal('and leaves the new-draft slot alone', (await stored())?.draft.title, 'other draft');
await click(byText('SAVE'));
t.ok('SAVE shows the Published view with the new title', await waitFor(`document.querySelector('[data-testid=published]')?.innerText.includes('e2e community playlist v2')`, 30000));
t.equal('the edit slot is cleared after a save', await js(`localStorage.getItem(${JSON.stringify(editKey(id))})`), null);
await click(byText('EDIT'));
await waitFor(`!!${byText('SAVE')}`);
await setValue('#pl-title', 'e2e community playlist v3');
// The lookup answers from a stub from here: 'listed' as PI answers a feed it holds,
// '429' as a rate limit does. The wrapper reads the mode on each call.
const piMode = (m) => js(`(() => { if (!window.__piWrapped) { const f0 = window.fetch; window.fetch = (u, i) => { const m = window.__piMode; if (m && String(u).startsWith('/api/by-guid?url=')) return Promise.resolve(m === 'listed' ? new Response(JSON.stringify({ podcast: { id: 920666 } }), { status: 200, headers: { 'content-type': 'application/json' } }) : new Response('{"error":"rate limited"}', { status: 429 })); return f0(u, i); }; window.__piWrapped = true; } window.__piMode = ${JSON.stringify(m)}; return 1; })()`);
await piMode('listed');
await click(byText('SAVE'));
t.ok('a second SAVE works', await waitFor(`document.querySelector('[data-testid=published]')?.innerText.includes('e2e community playlist v3')`, 30000));
t.ok('a listed feed: Podcast Index says listed', await waitFor(`document.querySelector('[data-testid=pi-listing]')?.dataset.pi === 'listed'`, 10000));
t.equal('a listed feed: "In Podcast Index", and the one link opens its PI page',
  await js(`[...document.querySelectorAll('[data-testid=pi-listing] a')].map((a) => [a.href, a.innerText.trim()])`),
  [['https://podcastindex.org/podcast/920666', 'OPEN IN PODCAST INDEX →']]);
t.ok('a listed feed: the line starts "In Podcast Index."', await js(`document.querySelector('[data-testid=pi-listing]').innerText.startsWith('In Podcast Index.')`));
t.equal('a listed feed: controls at least 24 x 24', await tooSmall('main button, main a, main input', 24, 24), []);

await click(byText('EDIT'));
await waitFor(`!!${byText('SAVE')}`);
const cur1 = await serverVersion();
const put = await putAsOwner({ title: 'changed by script', description: cur1.description, artUrl: cur1.artUrl, songs: cur1.songs }, cur1.updatedAt);
t.equal('the script PUT lands', put.status, 200);
await setValue('#pl-title', 'my edit');
await click(byText('SAVE'));
t.ok('a 409 shows the warning', await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText.includes('This playlist changed elsewhere. Your edits are kept; SAVE again to overwrite.')`, 20000));
t.equal('and keeps the form', await js(`document.querySelector('#pl-title').value`), 'my edit');
await wait(500);
await piMode('429');
await click(byText('SAVE'));
t.ok('the next SAVE succeeds', await waitFor(`document.querySelector('[data-testid=published]')?.innerText.includes('my edit')`, 30000));
t.ok('no answer from the lookup (429): the line says waiting, no error, no link', await waitFor(`document.querySelector('[data-testid=pi-listing]')?.dataset.pi === 'waiting'`, 10000)
  && await js(`document.querySelectorAll('[data-testid=pi-listing] a').length === 0 && !/error|fail/i.test(document.querySelector('[data-testid=pi-listing]').innerText)`));
await piMode(null);
t.equal('the server has the user edit', (await serverVersion()).title, 'my edit');

console.log('--- 8b. a draft restored after a change elsewhere ---');
// A third fake address: this half writes three more times.
IP = `10.76.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
await click(byText('EDIT'));
await waitFor(`!!${byText('SAVE')}`);
await setValue('#pl-title', 'draft made before the change');
await wait(400);
t.equal('the edit slot holds the draft', JSON.parse(await js(`localStorage.getItem(${JSON.stringify(editKey(id))})`) ?? 'null')?.draft.title, 'draft made before the change');
const cur2 = await serverVersion();
const put2 = await putAsOwner({ title: 'changed elsewhere again', description: cur2.description, artUrl: cur2.artUrl, songs: cur2.songs }, cur2.updatedAt);
t.equal('meanwhile a script PUT lands', put2.status, 200);
t.ok('reopening the edit page restores the draft', await openEdit() && await waitFor(`document.querySelector('#pl-title')?.value === 'draft made before the change'`, 10000));
await click(byText('SAVE'));
t.ok('SAVE of the restored draft gets the 409 warning, not a silent overwrite',
  await waitFor(`document.querySelector('[data-testid=refusals]')?.innerText.includes('This playlist changed elsewhere. Your edits are kept; SAVE again to overwrite.')`, 20000),
  await js(`document.querySelector('[data-testid=refusals]')?.innerText ?? document.querySelector('main')?.innerText.slice(0, 200)`));
t.equal('...and the other edit is still on the server', (await serverVersion()).title, 'changed elsewhere again');
await wait(500);
if (await js(`!!${byText('SAVE')}`)) await click(byText('SAVE'));
t.ok('the next SAVE overwrites, as the warning said', await waitFor(`document.querySelector('[data-testid=published]')?.innerText.includes('draft made before the change')`, 30000));

console.log('--- 9. someone else ---');
cur = { sk: sk2, pk: pk2 };
await js(`localStorage.setItem('bmb:npub', ${JSON.stringify(npub2)}); 1`);
await go(`/playlists/make?id=${id}`);
t.ok('another key is refused in words', await waitFor(`document.querySelector('main')?.innerText.includes('Only the person who made this playlist can edit it.')`, 20000));
t.ok('and sees no SAVE', await js(`!${byText('SAVE')}`));
cur = { sk, pk };
await js(`localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); 1`);

console.log('--- 10. delete ---');
t.ok('the owner opens it again', await openEdit());
await click(byText('DELETE'));
t.ok('DELETE asks first', await waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Delete this playlist?')`));
t.equal('and nothing is deleted yet', (await fetch(feedUrl)).status, 200);
await click(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'DELETE')`);
t.ok('confirmed: the page says it is gone', await waitFor(`document.body.innerText.includes('music playlist deleted')`, 20000));
t.equal('and the feed answers 410', (await fetch(feedUrl)).status, 410);
t.equal('the edit slot is gone', await js(`localStorage.getItem(${JSON.stringify(editKey(id))})`), null);

// ---- 11. /admin: delete, ban, unban (390 x 844) --------------------------------
console.log('--- 11. /admin ---');
// TEST-ONLY admin key, the same one scripts/e2e-community-api.mjs uses; the dev server's ADMIN_NPUBS is its npub.
const ADMIN_SK = Uint8Array.from(Buffer.from('07'.repeat(32), 'hex'));
const adminPk = getPublicKey(ADMIN_SK);
const sk3 = generateSecretKey();
IP = `10.81.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
await send('Network.setExtraHTTPHeaders', { headers: { 'x-real-ip': IP } });
const nodeIp = `10.82.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const communityFeed = (pid) => `${APP}/feeds/playlists/${pid}.xml`;
const apiPublish = async (key, title) => {
  const url = `${APP}/api/community-playlists`;
  const payload = { draft: draft({ title }) };
  const token = await getToken(url, 'POST', (e) => finalizeEvent(e, key), true, payload);
  const r = await fetch(url, { method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json', 'x-real-ip': nodeIp }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, id: j.id, j };
};
const tag = Math.random().toString(36).slice(2, 7);
const A1 = `e2e admin A1 ${tag}`, A2 = `e2e admin A2 ${tag}`, A4 = `e2e admin A4 ${tag}`, B1 = `e2e admin B1 ${tag}`;
const pa1 = await apiPublish(sk, A1); await wait(1100);
const pa2 = await apiPublish(sk, A2); await wait(1100);
const pb1 = await apiPublish(sk3, B1);
t.ok('three playlists seeded for the admin run', [pa1, pa2, pb1].every((x) => x.status === 201 && x.id), JSON.stringify([pa1.status, pa2.status, pb1.status, pa1.j]));
const as = async (key, hex) => {
  cur = { sk: key, pk: hex };
  await js(`localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(hex))}); localStorage.setItem('bmb:signer', 'nip07'); 1`);
};
const inDialog = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const rowBtn = (pid, label) => `[...document.querySelector('[data-admin-playlist="${pid}"]').querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const adminIds = () => js(`[...document.querySelectorAll('[data-admin-playlist]')].map((e) => e.getAttribute('data-admin-playlist'))`);
// /admin shows one section at a time (components/admin/admin-shell.tsx); each section is drawn only on its tab.
const tabTo = async (label) => {
  const link = `[...document.querySelectorAll('#admin-menu a')].find((a) => a.querySelector('span').textContent.trim() === ${JSON.stringify(label)})`;
  const ok = await js(`(() => { const a = ${link}; a?.click(); return !!a; })()`);
  return ok && waitFor(`${link}?.getAttribute('aria-current') === 'page'`, 10000);
};

// signed out
await js(`localStorage.removeItem('bmb:npub'); localStorage.removeItem('bmb:signer'); 1`);
await go('/admin/playlists');
t.ok('/admin signed out: the page says SIGN IN', await waitFor(`document.querySelector('main')?.innerText.includes('SIGN IN')`, 15000));
t.ok('and the SIGN IN button is there', await click(byText('SIGN IN')));
t.ok('/admin signed out: no horizontal overflow', await overflowFree());

// a non-admin
await as(sk, pk);
await go('/admin/playlists');
t.ok('a non-admin sees: This account is not an admin.', await waitFor(`document.querySelector('main')?.innerText.includes('This account is not an admin.')`, 20000));
t.ok('and no DELETE button', await js(`!${byText('DELETE')}`));

// the admin
await as(ADMIN_SK, adminPk);
await go('/admin/playlists');
t.ok('the admin sees the rows', await waitFor(`document.querySelectorAll('[data-admin-playlist]').length >= 3`, 30000));
const ids = await adminIds();
t.ok('rows are newest first (B1, A2, A1 in that order)', ids.indexOf(pb1.id) < ids.indexOf(pa2.id) && ids.indexOf(pa2.id) < ids.indexOf(pa1.id), ids.join(','));
// The fallback list: Podcast Index does not list a localhost feed, so A1 is in it, with
// its feed address, COPY and PI's own form (Chad adds it by hand; the form has a captcha).
t.ok('admin: the Not in PI tab opens', await tabTo('Not in Podcast Index'));
t.equal('admin: one section at a time: no playlist row on the Not in PI tab', await js(`document.querySelectorAll('[data-admin-playlist]').length`), 0);
t.ok('admin: "Not in Podcast Index" lists a playlist PI does not list', await waitFor(`!!document.querySelector('[data-admin-unlisted="${pa1.id}"]')`, 10000),
  await js(`document.querySelector('[data-testid=admin-pi-unknown]')?.innerText ?? 'no unknown note'`));
t.equal('admin: an unlisted row: its feed address, COPY, and the PI form in a new tab',
  await js(`(() => { const li = document.querySelector('[data-admin-unlisted="${pa1.id}"]'); const a = li.querySelector('a');
    return [li.innerText.includes(${JSON.stringify(communityFeed(pa1.id))}), [...li.querySelectorAll('button')].some((b) => b.textContent.trim() === 'COPY'),
      a && [a.href, a.target, a.rel, a.textContent.trim()], li.innerText.includes('not told yet')]; })()`),
  [true, true, ['https://podcastindex.org/add', '_blank', 'noopener noreferrer', 'OPEN PI FORM →'], true]);
t.ok('admin: back to the Playlists tab', await tabTo('Playlists'));
t.ok('admin: the rows are there again', await waitFor(`document.querySelectorAll('[data-admin-playlist]').length >= 3`, 5000));
const rowText = await js(`document.querySelector('[data-admin-playlist="${pa1.id}"]').innerText`);
t.ok('a row: title, 12 songs, a short npub', rowText.includes(A1) && rowText.includes('12 songs') && rowText.includes('npub1'), rowText);
t.ok('a row: DELETE and BAN MAKER', await js(`!!${rowBtn(pa1.id, 'DELETE')} && !!${rowBtn(pa1.id, 'BAN MAKER')}`));
// A localhost cover is refused by the proxy in dev (safeFetch) and the thumb falls back, so the request is the proof.
t.ok('a row: the cover is asked of /api/art first', await waitFor(`performance.getEntriesByType('resource').some((e) => e.name.includes('/api/art?url=') && e.name.includes(${JSON.stringify(encodeURIComponent(pa1.id))}))`, 15000));
t.equal('admin: every control at least 24 x 24', await tooSmall('main button, main a', 24, 24), []);
t.ok('admin: no horizontal overflow', await overflowFree());
t.ok('the Banned tab is there', await tabTo('Banned'));
t.ok('and says no one is banned', await waitFor(`document.querySelector('main')?.innerText.includes('No one is banned.')`, 5000));
t.ok('admin: the section is in the URL', await js(`location.pathname === '/admin/banned'`));
await tabTo('Playlists');

// DELETE asks first
await click(rowBtn(pa1.id, 'DELETE'));
t.ok('DELETE asks first', await waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Delete this playlist?')`));
t.equal('and nothing is deleted yet', [(await fetch(communityFeed(pa1.id))).status, (await adminIds()).includes(pa1.id)], [200, true]);
t.equal('the dialog buttons are at least 24 x 24', await tooSmall('[role=dialog] button', 24, 24), []);
await click(inDialog('CANCEL'));
t.ok('CANCEL closes it', await waitFor(`!document.querySelector('[role=dialog]')`));
t.equal('and the playlist is still there', (await fetch(communityFeed(pa1.id))).status, 200);
await click(rowBtn(pa1.id, 'DELETE'));
await waitFor(`document.querySelector('[role=dialog]')`);
await click(inDialog('DELETE'));
t.ok('confirmed: the row is gone', await waitFor(`!document.querySelector('[data-admin-playlist="${pa1.id}"]')`, 20000));
t.equal('and its feed answers 410', (await fetch(communityFeed(pa1.id))).status, 410);
t.ok('and the other rows stay', (await adminIds()).includes(pa2.id));

// The maker has TWO playlists left (A2 and A4): the two ban buttons must differ in what they do to the other one.
const pa4 = await apiPublish(sk, A4);
t.ok('a second playlist for the maker', pa4.status === 201 && !!pa4.id, JSON.stringify(pa4.j));
await go('/admin/playlists');
await waitFor(`document.querySelector('[data-admin-playlist="${pa4.id}"]')`, 30000);
const publishRefused = async (title) => {
  await as(sk, pk);
  await seed(draft({ title }), labels);
  await go('/playlists/make');
  await waitFor(`document.querySelector('#pl-title')`); await wait(500);
  await click(byText('PUBLISH'));
  return waitFor(`document.querySelector('main')?.innerText.includes('This account cannot publish playlists.')`, 30000);
};
const unbanFirst = async () => {
  await as(ADMIN_SK, adminPk);
  await go('/admin#banned');
  if (!(await waitFor(`document.querySelectorAll('[data-admin-ban]').length === 1`, 30000))) return false;
  await click(byText('UNBAN'));
  return waitFor(`document.querySelectorAll('[data-admin-ban]').length === 0`, 20000);
};
const onPlaylists = async (titles) => {
  await go('/playlists');
  await waitFor(`document.body.innerText.includes(${JSON.stringify(B1)})`, 60000);
  return js(`${JSON.stringify(titles)}.map((x) => document.body.innerText.includes(x))`);
};

// (a) BAN ONLY: both of the maker's playlists stay
await click(rowBtn(pa2.id, 'BAN MAKER'));
t.ok('BAN asks about the other playlists', await waitFor(`document.querySelector('[role=dialog]')?.innerText.includes("Also delete this person's other playlists?")`));
t.ok('with BAN AND DELETE ALL, BAN ONLY and CANCEL', await js(`['BAN AND DELETE ALL', 'BAN ONLY', 'CANCEL'].every((l) => [...document.querySelectorAll('[role=dialog] button')].some((b) => b.textContent.trim() === l))`));
t.ok('the dialog names the maker by short npub too', await js(`document.querySelector('[role=dialog]').innerText.includes('npub1')`));
t.equal('the three buttons are at least 24 x 24', await tooSmall('[role=dialog] button', 24, 24), []);
await click(inDialog('BAN ONLY'));
await waitFor(`document.querySelector('[data-testid=admin-note]')?.textContent === 'Banned.'`, 20000);
await tabTo('Banned');
t.ok('BAN ONLY: the maker is in the Banned list', await waitFor(`document.querySelectorAll('[data-admin-ban]').length === 1`, 20000));
t.equal('a banned row has UNBAN at least 24 x 24', await tooSmall('[data-admin-ban] button', 24, 24), []);
await tabTo('Playlists');
t.equal('BAN ONLY: both playlists stay in the admin list', [(await adminIds()).includes(pa2.id), (await adminIds()).includes(pa4.id)], [true, true]);
t.equal('BAN ONLY: both feeds still answer 200', [(await fetch(communityFeed(pa2.id))).status, (await fetch(communityFeed(pa4.id))).status], [200, 200]);
t.equal('BAN ONLY: both stay on /playlists', await onPlaylists([A2, A4]), [true, true]);
t.ok('BAN ONLY: the maker PUBLISH is refused', await publishRefused(`e2e admin A3 ${tag}`));
t.ok('UNBAN after BAN ONLY', await unbanFirst());

// (b) BAN AND DELETE ALL, from the row of ONE of the two: both go
await go('/admin/playlists');
await waitFor(`document.querySelector('[data-admin-playlist="${pa4.id}"]')`, 30000);
await click(rowBtn(pa2.id, 'BAN MAKER'));
await waitFor(`document.querySelector('[role=dialog]')`);
await click(inDialog('BAN AND DELETE ALL'));
await waitFor(`document.querySelector('[data-testid=admin-note]')?.textContent.startsWith('Banned.')`, 20000);
await tabTo('Banned');
t.ok('BAN AND DELETE ALL: the maker is in the Banned list', await waitFor(`document.querySelectorAll('[data-admin-ban]').length === 1`, 20000));
await tabTo('Playlists');
t.equal('BOTH of the maker playlists are gone from the admin list', [(await adminIds()).includes(pa2.id), (await adminIds()).includes(pa4.id)], [false, false]);
t.ok('the other maker is untouched', (await adminIds()).includes(pb1.id));
t.equal('BOTH feeds answer 410', [(await fetch(communityFeed(pa2.id))).status, (await fetch(communityFeed(pa4.id))).status], [410, 410]);
t.equal('/playlists shows neither, and still the other maker', await onPlaylists([A2, A4, B1]), [false, false, true]);
const apiList = await fetch(`${APP}/api/community-playlists`, { headers: { 'x-real-ip': nodeIp } }).then((r) => r.json());
t.ok('and the public list agrees', !apiList.playlists.some((p) => [A1, A2, A4].includes(p.title)) && apiList.playlists.some((p) => p.title === B1));
t.ok('BAN AND DELETE ALL: the maker PUBLISH is refused', await publishRefused(`e2e admin A3 ${tag}`));

// UNBAN: publishing works again
t.ok('UNBAN after BAN AND DELETE ALL', await unbanFirst());
await as(sk, pk);
await go('/playlists/make');
await waitFor(`document.querySelector('#pl-title')`); await wait(500);
await click(byText('PUBLISH'));
t.ok('after UNBAN the maker can publish', await waitFor(`document.querySelector('[data-testid=published]')`, 30000));
const feed3 = await js(`document.querySelector('#feed-address').value`);

// clean up what this section made
await as(ADMIN_SK, adminPk);
await go('/admin/playlists');
await waitFor(`document.querySelectorAll('[data-admin-playlist]').length >= 2`, 30000);
for (const pid of [/([0-9a-f-]{36})\.xml$/.exec(feed3)?.[1], pb1.id]) {
  await click(rowBtn(pid, 'DELETE'));
  await waitFor(`document.querySelector('[role=dialog]')`);
  await click(inDialog('DELETE'));
  await waitFor(`!document.querySelector('[data-admin-playlist="${pid}"]')`, 20000);
}
t.equal('cleanup: both test playlists deleted', [(await fetch(feed3)).status, (await fetch(communityFeed(pb1.id))).status], [410, 410]);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
