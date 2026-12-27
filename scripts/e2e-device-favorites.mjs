// End-to-end for the device-only playlist favorite (`bmb:devfavs`,
// lib/device-favorites.ts): a playlist Podcast Index does not hold still gets a
// heart (Chad, 2026-11-29), saved on this device and NEVER on the shared
// kind:10333 list.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:devfavs                           # headless
//   APP_URL=http://127.0.0.1:5130 npm run e2e:devfavs -- --headed --keep
//
// WHAT IT PINS:
//
//   1. On /playlists a playlist row with no guid has a heart, and a press saves
//      it under `bmb:devfavs:<account>` by feed URL — not in `bmb:favorites`.
//      A not-in-PI feed that is NOT a playlist still has no heart.
//   2. /favorites lists it under "playlists saved on this device", counts it in
//      the total, filters it, and its heart removes it.
//   3. THE MOVE. A device favorite whose feed now renders from a Podcast Index
//      record (a feed id and a guid) moves into the real favorites, with its
//      first `addedAt`, and leaves `bmb:devfavs`.
//   4. A guid-less row whose URL is already a REAL favorite (a rate-limited load
//      builds every row from RSS) shows a filled heart, and a press removes that
//      favorite instead of saving a second copy on the device.
//   5. Signed in, against a local relay and a throwaway key: a device press
//      publishes NO kind:10333; the move publishes one, naming the PI guid.
//      On an account that already HAS a list (mode not seeded: the hydrator
//      reads it from the wire), the move publishes the old entries plus the PI
//      guid. WITH NO PRESS, NOTHING ELSE IS PUBLISHED: with no list, or an empty
//      one that states no mode, the move WAITS, on the first load and on the
//      next (the app has stored its own default 'public' by then), and also when
//      that 'public' came with the settings of another device, also when they
//      arrive after the list was read under Private. Its heart is
//      filled while it waits, and a press takes it off the device and publishes
//      nothing. The next heart makes the list, and the move follows it. No question opens on a page load
//      in any state, also not for a list with both halves or with an encrypted
//      half that opens onto nothing; there a heart asks.
//   6. A waiting playlist belongs to its account. After "sign out" it waits on
//      the device under that account: the signed-out favorites and the next
//      account (a public list, a private one or none, with or without a page load
//      between) have only their own. When the first account comes back, its heart
//      says that it waits.
//      A favorite made while signed out still joins the account that signs in.
//   7. No horizontal overflow at 390 (CDP phone emulation) and 1280, and the
//      device heart clears 24×24.
//
// The playlist rows are STUBBED over CDP `Fetch` (`/api/curated-playlists`, the
// community store, the publisher feed), so the run does not depend on Podcast Index or on
// the feed hosts. NOTHING REACHES A PUBLIC RELAY: `bmb:relays` names only the
// local relay, and the key is generated per run.

import { readFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- the fixture ------------------------------------------------------------
// The curated URLs the Community section reads through `/api/curated-playlists`,
// read from the list itself so the stubs follow it.
const curated = [...readFileSync(new URL('../lib/curated-playlists.ts', import.meta.url), 'utf8')
  .split('export const COMMUNITY_PLAYLIST_URLS')[1]
  .split('];')[0]
  .matchAll(/'(https:\/\/[^']+)'/g)].map((m) => m[1]);
if (curated.length < 5) { console.log('FAIL the curated list has fewer than 5 URLs'); process.exit(1); }
const [NOT_IN_PI, IN_PI, RATE_LIMITED, ALBUM, OTHER] = curated;
const PI_GUID = 'b0b0b0b0-0000-4000-8000-000000000001';
const REAL_GUID = 'c0c0c0c0-0000-4000-8000-000000000002';
const OTHER_GUID = 'f1f1f1f1-0000-4000-8000-000000000004';
const ALBUM_GUID = 'e1e1e1e1-0000-4000-8000-000000000003';
const urlKey = (u) => { const x = new URL(u); return `${x.host}${x.pathname.replace(/\/+$/, '')}${x.search}`; };

const searchAnswer = (q) => {
  if (q === NOT_IN_PI) return { feeds: [{ id: -1001, title: 'E2E not in PI', author: 'e2e maker', url: NOT_IN_PI, medium: 'musicl', isPreview: true }] };
  if (q === IN_PI) return { feeds: [{ id: 7000001, podcastGuid: PI_GUID, title: 'E2E in PI', author: 'e2e maker', url: IN_PI, medium: 'musicL' }] };
  if (q === OTHER) return { feeds: [{ id: 7000003, podcastGuid: OTHER_GUID, title: 'E2E other one', author: 'e2e maker', url: OTHER, medium: 'musicL' }] };
  if (q === RATE_LIMITED) return { feeds: [{ id: -1003, title: 'E2E read from RSS', author: 'e2e maker', url: RATE_LIMITED, medium: 'musicl', isPreview: true }] };
  if (q === ALBUM) return { feeds: [{ id: -1004, title: 'E2E album not in PI', author: 'e2e band', url: ALBUM, medium: 'music', isPreview: true }] };
  return null;
};

// ---- the relay and the key --------------------------------------------------
const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) });
const PORT = await relay.ready;
const person = () => {
  const key = generateSecretKey();
  const pub = getPublicKey(key);
  return { sk: key, pk: pub, npub: nip19.npubEncode(pub), convo: nip44.v2.utils.getConversationKey(key, pub) };
};
const first = person();
const { sk, npub, convo } = first;
/** The person whose key the extension holds. Part 6 changes it. */
let who = first;
const lists = (p = first) => published.filter((e) => e.kind === 10333 && e.pubkey === p.pk);

// ---- the browser ------------------------------------------------------------
const { page } = await launchChrome({ name: 'devfavs', args: ['--disable-gpu'] });
const { send, js, until } = page;
await send('Page.enable');
await send('Runtime.enable');
// "What's new" is a dialog too, and this script counts dialogs.
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
const pageErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
  }
});

// The stubs. Only the reads that build /playlists' rows; everything else is the
// real app.
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/curated-playlists*', requestStage: 'Request' },
  { urlPattern: '*/api/community-playlists*', requestStage: 'Request' },
  { urlPattern: '*/api/publisher?*', requestStage: 'Request' },
  { urlPattern: '*/api/playlist-counts?*', requestStage: 'Request' },
  { urlPattern: '*/api/by-guid*', requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.pathname.startsWith('/api/by-guid')) {
    if (guidStub) {
      const batch = u.pathname.endsWith('/batch');
      const hit = !batch && u.searchParams.get('guid') === PI_GUID;
      await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: batch || hit ? 200 : 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(batch ? { podcasts: {} } : hit ? { podcast: searchAnswer(IN_PI).feeds[0] } : { error: 'not found' })).toString('base64'),
      }).catch(() => { /* the page navigated away */ });
      return;
    }
    await wait(guidHoldMs);
    await send('Fetch.continueRequest', { requestId }).catch(() => { /* the page navigated away */ });
    return;
  }
  let status = 200;
  let body;
  if (u.pathname === '/api/curated-playlists') {
    // The five stubbed entries resolve; the rest of the list is "could not be
    // loaded", as a real route reports a feed it could not read.
    const feeds = curated.map((q) => searchAnswer(q)?.feeds?.[0]).filter(Boolean);
    body = { feeds, listed: new Set(curated).size, couldNotAskPi: false };
  } else if (u.pathname.startsWith('/api/community-playlists')) {
    body = { playlists: [] };
  } else if (u.pathname === '/api/publisher') {
    body = { feeds: [], listed: 0 };
  } else {
    status = 503; body = { error: 'stub' };
  }
  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: status,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  });
});

/** The signer holds the decrypt of the settings this long, and Podcast Index a guid: for an order of two answers. */
let decryptHoldMs = 0;
let guidHoldMs = 0;
/** Part 6 answers a guid itself: a sign-in waits for the titles before it adds a favorite. */
let guidStub = false;

// A window.nostr indistinguishable from an extension (the e2e:favorites signer).
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = who.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], who.convo);
    else if (fn === 'nip44.decrypt') { out = nip44.v2.decrypt(args[1], who.convo); if (/favPrivacy/.test(out)) await wait(decryptHoldMs); }
    else if (fn === 'nip04.encrypt') out = await nip04.encrypt(who.sk, args[0], args[1]);
    else if (fn === 'nip04.decrypt') out = await nip04.decrypt(who.sk, args[0], args[1]);
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => {
      const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
      window.bmbSigner(JSON.stringify({ rid, fn, args }));
    });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (p, t) => call('nip44.encrypt', p, t), decrypt: (p, c) => call('nip44.decrypt', p, c) },
      nip04: { encrypt: (p, t) => call('nip04.encrypt', p, t), decrypt: (p, c) => call('nip04.decrypt', p, c) },
    };
  })();
` });

const t = checker();

const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const desktop = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

/** Clear storage, seed it, then open `path`. `who` is 'guest' or the npub. */
async function open(path, seed = {}, signedIn = false, mode = 'public') {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  // `sessionStorage` too: an earlier part can have left the app's Podcast Index breaker open.
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    ${signedIn ? `
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    ${mode ? `localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, ${JSON.stringify(mode)});` : ''}` : ''}
    for (const [k, v] of Object.entries(${JSON.stringify(seed)})) localStorage.setItem(k, JSON.stringify(v));
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
}

// The row of one playlist on /playlists, by its title.
const ROW = (title) => `[...document.querySelectorAll('li')].find((li) => li.textContent.includes(${JSON.stringify(title)}))`;
const heart = (title) => `${ROW(title)}?.querySelector('button[aria-pressed]')`;
const heartState = (title) => js(`(() => { const b = ${heart(title)}; return b ? JSON.stringify({ pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), title: b.getAttribute('title') }) : null; })()`).then((v) => (v ? JSON.parse(v) : null));
const stored = (key) => js(`localStorage.getItem(${JSON.stringify(key)})`).then((v) => (v ? JSON.parse(v) : null));
const rowsReady = (title) => until(`!!(${ROW(title)})`, 20000);
const overflow = () => js(`JSON.stringify([document.documentElement.scrollWidth, document.documentElement.clientWidth])`).then(JSON.parse);
const box = (expr) => js(`(() => { const r = ${expr}.getBoundingClientRect(); return JSON.stringify([Math.round(r.width), Math.round(r.height)]); })()`).then(JSON.parse);

for (const [width, size] of [['390', phone], ['1280', desktop]]) {
  await size();
  console.log(`\n— signed out, ${width} px —`);

  // 1. The heart on /playlists.
  await open('/playlists');
  await rowsReady('E2E not in PI');
  await rowsReady('E2E in PI');
  t.equal(`${width}: a not-in-PI playlist has an empty device heart`, await heartState('E2E not in PI'), {
    pressed: 'false',
    label: 'Favorite playlist on this device',
    title: 'Favorite on this device (until Podcast Index lists this playlist)',
  });
  t.equal(`${width}: a playlist PI holds keeps the ordinary heart`, (await heartState('E2E in PI'))?.label, 'Favorite playlist');
  await rowsReady('E2E album not in PI');
  t.equal(`${width}: a not-in-PI feed that is no playlist has no heart`, await heartState('E2E album not in PI'), null);
  const [sw, cw] = await overflow();
  t.ok(`${width}: /playlists has no horizontal overflow`, sw <= cw, `scrollWidth ${sw} > clientWidth ${cw}`);
  // The phone chip is a 44×44 square; the desktop 'sm' chip is ~18 px tall by
  // design for EVERY heart (`heartClasses`), so there the device heart must be
  // the same box as the ordinary one beside it.
  const [hw, hh] = await box(heart('E2E not in PI'));
  if (width === '390') t.ok(`${width}: the device heart clears 24×24`, hw >= 24 && hh >= 24, `${hw}×${hh}`);
  else t.equal(`${width}: the device heart is the ordinary heart's box`, [hw, hh], await box(heart('E2E in PI')));

  await js(`${heart('E2E not in PI')}.click()`);
  await wait(300);
  t.equal(`${width}: the press fills the heart`, (await heartState('E2E not in PI'))?.pressed, 'true');
  const devfavs = await stored('bmb:devfavs:guest');
  t.equal(`${width}: the press stores the feed URL under bmb:devfavs:guest`, devfavs?.[urlKey(NOT_IN_PI)] && {
    feedUrl: devfavs[urlKey(NOT_IN_PI)].feedUrl, title: devfavs[urlKey(NOT_IN_PI)].title, medium: devfavs[urlKey(NOT_IN_PI)].medium,
  }, { feedUrl: NOT_IN_PI, title: 'E2E not in PI', medium: 'musicl' });
  const favs = (await stored('bmb:favorites:guest')) ?? {};
  t.ok(`${width}: nothing goes into bmb:favorites`, !Object.values(favs).some((f) => f.url === NOT_IN_PI), JSON.stringify(favs));

  // 2. /favorites.
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until('document.readyState === "complete"');
  await until(`!!document.querySelector('[aria-label="Filter favorites"]')`, 20000);
  await wait(800);
  const heading = await js(`[...document.querySelectorAll('section > button[aria-expanded]')].map((b) => b.querySelector('span')?.textContent.trim().toLowerCase() ?? '').find((s) => s.startsWith('playlists saved on this device')) ?? null`);
  t.equal(`${width}: /favorites has the device section`, heading, 'playlists saved on this device — 1');
  t.ok(`${width}: the total counts it`, /\b1 saved\b/i.test(await js(`document.body.innerText`)));
  t.equal(`${width}: the row's heart is filled`, (await heartState('E2E not in PI'))?.pressed, 'true');
  const [fsw, fcw] = await overflow();
  t.ok(`${width}: /favorites has no horizontal overflow`, fsw <= fcw, `scrollWidth ${fsw} > clientWidth ${fcw}`);
  await js(`(() => { const i = document.querySelector('[aria-label="Filter favorites"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'zzz-no-match'); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(300);
  t.ok(`${width}: a filter that misses says so`, (await js(`document.body.innerText`)).includes('Nothing matches'));
  await js(`(() => { const i = document.querySelector('[aria-label="Filter favorites"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'e2e maker'); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(300);
  t.ok(`${width}: a filter on the maker finds it`, !!(await js(`!!(${ROW('E2E not in PI')})`)));
  await js(`${heart('E2E not in PI')}.click()`);
  await wait(400);
  t.equal(`${width}: its heart removes it`, Object.keys((await stored('bmb:devfavs:guest')) ?? {}).length, 0);
  t.ok(`${width}: the row is gone`, !(await js(`!!(${ROW('E2E not in PI')})`)));

  // 3. The move: a device favorite whose feed now renders from a PI record.
  await open('/playlists', { 'bmb:devfavs:guest': { [urlKey(IN_PI)]: { feedUrl: IN_PI, title: 'E2E in PI', medium: 'musicl', addedAt: 1700000000123 } } });
  await rowsReady('E2E in PI');
  await wait(800);
  const moved = (await stored('bmb:favorites:guest')) ?? {};
  t.equal(`${width}: the move adds the PI favorite with its first addedAt`, moved[PI_GUID] && { url: moved[PI_GUID].url, id: moved[PI_GUID].id, addedAt: moved[PI_GUID].addedAt }, { url: IN_PI, id: 7000001, addedAt: 1700000000123 });
  t.equal(`${width}: the move drops the device entry`, Object.keys((await stored('bmb:devfavs:guest')) ?? {}).length, 0);
  t.equal(`${width}: the moved row's heart is filled`, (await heartState('E2E in PI'))?.pressed, 'true');

  // 4. A guid-less row that is already a real favorite.
  await open('/playlists', { 'bmb:favorites:guest': { [REAL_GUID]: { id: 7000002, podcastGuid: REAL_GUID, title: 'E2E read from RSS', url: RATE_LIMITED, medium: 'musicl', addedAt: 1700000000456 } } });
  await rowsReady('E2E read from RSS');
  await wait(300);
  t.equal(`${width}: a real favorite by URL shows a filled heart`, await heartState('E2E read from RSS'), {
    pressed: 'true', label: 'Unfavorite playlist', title: 'Unfavorite',
  });
  await js(`${heart('E2E read from RSS')}.click()`);
  await wait(300);
  t.ok(`${width}: the press removes that favorite`, !((await stored('bmb:favorites:guest')) ?? {})[REAL_GUID]);
  t.equal(`${width}: and saves no device copy`, Object.keys((await stored('bmb:devfavs:guest')) ?? {}).length, 0);
}

// 5. Signed in: what reaches the relay.
await desktop();
console.log('\n— signed in, local relay —');
await open('/playlists', {}, true);
await rowsReady('E2E not in PI');
await until(`!!document.querySelector('header')`);
await wait(3000);
const before = lists().length;
await js(`${heart('E2E not in PI')}.click()`);
await wait(6000);
t.equal('a device press publishes no kind:10333', lists().length, before);
t.ok('the press is stored for this account', !!((await stored(`bmb:devfavs:${npub}`)) ?? {})[urlKey(NOT_IN_PI)]);
t.equal('the device heart is filled', (await heartState('E2E not in PI'))?.pressed, 'true');

const listWith = (tags, content = '', p = first) => {
  relay.events.clear();
  const ev = finalizeEvent({ kind: 10333, created_at: Math.floor(Date.now() / 1000) - 3600, content, tags: [['alt', 'PC 2.0 Favorites'], ...tags] }, p.sk);
  relay.events.set(ev.id, ev);
};
const DEVICE = (addedAt) => ({ [urlKey(IN_PI)]: { feedUrl: IN_PI, title: 'E2E in PI', medium: 'musicl', addedAt } });
const DEVICE_SEED = { [`bmb:devfavs:${npub}`]: DEVICE(1700000000006) };
const waiting = async () => !!((await stored(`bmb:devfavs:${npub}`)) ?? {})[urlKey(IN_PI)];
const gone = () => until(`!JSON.parse(localStorage.getItem(${JSON.stringify(`bmb:devfavs:${npub}`)}) || '{}')[${JSON.stringify(urlKey(IN_PI))}]`, 20000).catch(() => {});
const question = () => js(`document.querySelectorAll('[role="dialog"]').length`);
const guids = (e) => (e?.tags ?? []).filter((tag) => tag[0] === 'i').map((tag) => tag[1]);
const PI_ID = `podcast:guid:${PI_GUID}`;

// An empty list that STATES its mode: the move may add to it.
listWith([['visibility', 'public']]);
await open('/playlists', {
  [`bmb:devfavs:${npub}`]: {
    [urlKey(NOT_IN_PI)]: { feedUrl: NOT_IN_PI, title: 'E2E not in PI', medium: 'musicl', addedAt: 1700000000001 },
    ...DEVICE(1700000000002),
  },
}, true, null);
await rowsReady('E2E in PI');
await gone();
await wait(6000);
const after = lists();
t.ok('the move publishes a kind:10333', after.length > before, `before ${before}, after ${after.length}`);
t.equal('it names the PI guid and nothing else (the device-only playlist stays off the list)', guids(after.at(-1)), [PI_ID]);
const left = (await stored(`bmb:devfavs:${npub}`)) ?? {};
t.equal('the device keeps only the not-in-PI playlist', Object.keys(left), [urlKey(NOT_IN_PI)]);

// An account that already has a list, mode NOT seeded: the hydrator reads the
// mode from the wire, and the move keeps every entry.
const OLD = ['d1d1d1d1-0000-4000-8000-000000000001', 'd1d1d1d1-0000-4000-8000-000000000002'];
const OLD_TAGS = [['medium', 'podcast'], ...OLD.map((g) => ['i', `podcast:guid:${g}`])];
listWith([['visibility', 'public'], ...OLD_TAGS]);
const beforeList = lists().length;
await open('/playlists', { [`bmb:devfavs:${npub}`]: DEVICE(1700000000003) }, true, null);
await rowsReady('E2E in PI');
await gone();
await wait(6000);
const withList = lists().slice(beforeList);
t.equal('on an account with a list, the move keeps every old entry and adds the PI guid', guids(withList.at(-1)).sort(), [...OLD.map((g) => `podcast:guid:${g}`), PI_ID].sort());
t.equal('...and keeps its visibility', (withList.at(-1)?.tags ?? []).find((tag) => tag[0] === 'visibility'), ['visibility', 'public']);
t.equal('...and no question opened', await question(), 0);

// NOBODY PRESSED, AND NOBODY CHOSE: the move waits.
const settingsNote = () => finalizeEvent({
  kind: 30078, created_at: Math.floor(Date.now() / 1000) - 3600, tags: [['d', 'boostmebitch:settings']],
  content: nip44.v2.encrypt(JSON.stringify({ railPref: 'nwc', favPrivacy: 'public' }), convo),
}, sk);
for (const [name, setUp] of [
  ['no list and no mode', () => relay.events.clear()],
  ['an empty list that states no mode', () => listWith([])],
  ['no list, and "public" in the settings of another device', () => { relay.events.clear(); const e = settingsNote(); relay.events.set(e.id, e); }],
]) {
  setUp();
  const n = lists().length;
  await open('/playlists', { [`bmb:devfavs:${npub}`]: DEVICE(1700000000004) }, true, null);
  await rowsReady('E2E in PI');
  // The read has settled: the app has stored a mode. Then past the 1.5 s debounce.
  t.ok(`${name}: the list was read`, await until(`!!localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)})`, 20000));
  await wait(3500);
  t.equal(`${name}: no question opens on a page load`, await question(), 0);
  t.equal(`${name}: nothing is published`, lists().length, n);
  t.ok(`${name}: the device entry waits`, await waiting());
  t.equal(`${name}: ...and its heart says that it is saved`, await heartState('E2E in PI'), {
    pressed: 'true',
    label: 'Unfavorite playlist on this device',
    title: 'Unfavorite (saved on this device, not on your Nostr list yet)',
  });
  await send('Page.navigate', { url: `${APP}/playlists` });
  await until('document.readyState === "complete"');
  await rowsReady('E2E in PI');
  await wait(4500);
  t.equal(`${name}: nor on the next load`, [lists().length, await waiting(), await question()], [n, true, 0]);
}

const SAVE_NOTICE = `[...document.querySelectorAll('[role="status"] button')].find((b) => /save to nostr/i.test(b.textContent))`;
// THE SETTING CHANGES WHILE THE PAGE LOADS. Private here, an empty list, and the
// settings of another device say public, after the list was read (the signer holds
// them). The list was read under Private, and that answer is no answer for Public.
for (const [name, seed, path, hold] of [
  ['the playlist', DEVICE_SEED, '/', 0],
  // The sign-in upload waits for the titles; the setting arrives in that time.
  ['a favorite of this device', { [`bmb:favorites:${npub}`]: { [REAL_GUID]: { id: 0, podcastGuid: REAL_GUID, addedAt: 1 } } }, '/', 6000],
]) {
  listWith([]);
  const e = settingsNote(); relay.events.set(e.id, e);
  const n = lists().length;
  decryptHoldMs = 3000; guidHoldMs = hold;
  await open(path, seed, true, 'private');
  await wait(1500);
  t.equal(`the setting changes during the load, ${name}: Private at first`, await js(`localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)})`), 'private');
  t.ok(`...${name}: then it is public`, await until(`localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)}) === 'public'`, 20000));
  t.equal(`...${name}: and nothing went out before that`, lists().length, n);
  decryptHoldMs = 0;
  if (!hold) { await js(`window.next.router.push('/playlists')`); await rowsReady('E2E in PI'); }
  await wait(4500 + hold);
  guidHoldMs = 0;
  t.equal(`...${name}: nor after it`, lists().slice(n).map((l) => [guids(l), l.content.length > 0]), []);
  t.ok(`...${name}: it is still on this device`, hold
    ? !!((await stored(`bmb:favorites:${npub}`)) ?? {})[REAL_GUID]
    : await waiting());
  if (!hold) continue;
  // Held, so the page says it, and a press on the notice saves it.
  t.ok(`...${name}: the notice says that it is not on Nostr yet`, await until(`/list on Nostr is empty\\. The favorite on this device is not in it yet/.test(document.querySelector('[role="status"]:has(button)')?.textContent ?? '') && !!${SAVE_NOTICE}`, 8000));
  await js(`${SAVE_NOTICE}?.click()`);
  await wait(4000);
  t.equal(`...${name}: its button saves it`, lists().slice(n).map(guids), [[`podcast:guid:${REAL_GUID}`]]);
}

// The same change, on a private list that HAS an entry: that list says Private
// itself, so the page reads it again, and the favorite goes into the private half.
{
  const INSIDE = 'podcast:guid:c0c0c0c0-0000-4000-8000-0000000000aa';
  listWith([], nip44.v2.encrypt(JSON.stringify([['i', INSIDE]]), convo));
  const e = settingsNote(); relay.events.set(e.id, e);
  const n = lists().length;
  decryptHoldMs = 3000; guidHoldMs = 6000;
  await open('/', { [`bmb:favorites:${npub}`]: { [REAL_GUID]: { id: 0, podcastGuid: REAL_GUID, addedAt: 1 } } }, true, 'private');
  t.ok('a private list with an entry: the setting becomes public during the load', await until(`localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)}) === 'public'`, 20000));
  decryptHoldMs = 0;
  for (let k = 0; k < 100 && lists().length === n; k++) await wait(250);
  guidHoldMs = 0;
  await wait(2500);
  const out = lists().slice(n);
  t.equal('...nothing goes into the open half', out.flatMap(guids), []);
  t.equal('...and the private half holds both', out.length
    ? JSON.parse(nip44.v2.decrypt(out.at(-1).content, convo)).filter((x) => x[0] === 'i').map((x) => x[1]).sort() : 'no list',
  [INSIDE, `podcast:guid:${REAL_GUID}`].sort());
}

// "Not on Nostr" here, and another device's settings say public: the status still
// says 'off' then, and no list was read. The move waits here too.
{
  relay.events.clear();
  const e = settingsNote(); relay.events.set(e.id, e);
  const n = lists().length;
  await open('/', DEVICE_SEED, true, 'off');
  t.ok('"off" here, public from another device: the setting arrives',
    await until(`localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)}) === 'public'`, 20000));
  await js(`window.next.router.push('/playlists')`);
  await rowsReady('E2E in PI');
  await wait(4500);
  t.equal('...and nothing is published, the device entry waits', [lists().length, await waiting()], [n, true]);
}

// A press on the waiting one takes it off this device. Nothing was on a list.
{
  const n = lists().length;
  await js(`${heart('E2E in PI')}.click()`);
  await wait(3500);
  t.equal('a press on the waiting heart: off this device, an empty heart, nothing published',
    [await waiting(), (await heartState('E2E in PI'))?.pressed, lists().length], [false, 'false', n]);
}

// The next heart is the user asking: it makes the list, and the move follows.
relay.events.clear();
const beforeHeart = lists().length;
await open('/playlists', {
  [`bmb:devfavs:${npub}`]: DEVICE(1700000000005),
  [`bmb:favorites:${npub}`]: { [REAL_GUID]: { id: 7000002, podcastGuid: REAL_GUID, title: 'Local', url: 'https://example.com/a.xml', medium: 'music', addedAt: 1 } },
}, true, null);
await rowsReady('E2E in PI');
await wait(4500);
t.equal('with a favorite on the device too, a page load publishes nothing', lists().slice(beforeHeart).map((e) => e.tags), []);
t.equal('...opens no question, and the device entry waits', [await question(), await waiting()], [0, true]);
await js(`${heart('E2E other one')}.click()`);
await gone();
await wait(4000);
t.ok('the next heart publishes', lists().length > beforeHeart);
t.equal('...the list, with all three', guids(lists().at(-1)).sort(), [PI_ID, `podcast:guid:${OTHER_GUID}`, `podcast:guid:${REAL_GUID}`].sort());
t.ok('...and the device entry is gone, now that the list is there', !(await waiting()));

// No mode can be known here, and a favorite waits on the device. A page load
// opened "Where should your favorites live?" for both; a heart does that.
const FAV = { [`bmb:favorites:${npub}`]: { [REAL_GUID]: { id: 7000002, podcastGuid: REAL_GUID, title: 'Local', url: 'https://example.com/a.xml', medium: 'music', addedAt: 1 } } };
for (const [name, tags, inside] of [
  ['a list with both halves', OLD_TAGS, [['i', `podcast:guid:${ALBUM_GUID}`]]],
  ['an encrypted half that opens onto nothing', [], []],
]) {
  listWith(tags, nip44.v2.encrypt(JSON.stringify(inside), convo));
  const n = lists().length;
  await open('/playlists', FAV, true, null);
  await rowsReady('E2E in PI');
  await wait(4500);
  t.equal(`${name}: a page load opens no question and publishes nothing`, [await question(), lists().length], [0, n]);
  await js(`${heart('E2E in PI')}.click()`);
  t.ok(`${name}: a heart asks`, await until(`/Where should your favorites live/.test(document.querySelector('[role="dialog"]')?.textContent ?? '')`, 8000));
  t.equal(`${name}: ...and nothing is published before the answer`, lists().length, n);
}

// The same hollow half, and the button of the notice: it asks as well.
{
  listWith([], nip44.v2.encrypt('[]', convo));
  const n = lists().length;
  await open('/favorites', FAV, true, null);
  const SAVE = `[...document.querySelectorAll('[role="status"] button')].find((b) => /save to nostr/i.test(b.textContent))`;
  t.ok('an encrypted half that opens onto nothing: the notice offers "save to Nostr"', await until(`!!${SAVE}`, 20000));
  await js(`${SAVE}?.click()`);
  t.ok('...which asks where favorites go', await until(`/Where should your favorites live/.test(document.querySelector('[role="dialog"]')?.textContent ?? '')`, 8000));
  await wait(3000);
  t.equal('...and publishes nothing before the answer', lists().length, n);
}

// 6. A WAITING PLAYLIST BELONGS TO ITS ACCOUNT.
console.log('\n— sign out, and another account signs in —');
guidStub = true;
const pressText = (re) => until(`(() => {
  const b = [...document.querySelectorAll('button,[role="menuitem"]')].filter((x) => x.offsetParent).find((x) => ${re}.test(x.innerText.trim()));
  if (!b) return false;
  b.click(); return true; })()`, 10000);
const signOut = async () => {
  await js(`document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')?.click()`);
  await pressText(/^sign out$/i);
  const done = await until(`localStorage.getItem('bmb:npub') === null`, 10000);
  await wait(1000);
  return done;
};
/** Sign `p` in through the dialog, and wait until the app has read the list and has a mode. */
const signIn = async (p) => {
  who = p;
  await pressText(/^sign in/i);
  await pressText(/^◆?\s*sign in with nostr/i);
  await pressText(/browser extension/i);
  return await until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(p.npub)}`, 12000)
    && until(`!!localStorage.getItem('bmb:fav_privacy:' + ${JSON.stringify(p.npub)})`, 20000);
};
const favGuids = async (account) => Object.keys((await stored(`bmb:favorites:${account}`)) ?? {}).sort();
const inside = (e, p) => (e?.content ? JSON.parse(nip44.v2.decrypt(e.content, p.convo)).filter((x) => x[0] === 'i').map((x) => x[1]) : []);
const OLD_ID = `podcast:guid:${OLD[0]}`;
for (const [name, theirList, reload] of [
  ['the next account has a public list', 'public', false],
  ['the same, and the page loads again between', 'public', true],
  ['the next account has a private list', 'private', false],
  ['the next account has no list', 'none', false],
]) {
  const next = person();
  if (theirList === 'public') listWith([['visibility', 'public'], ['medium', 'podcast'], ['i', OLD_ID]], '', next);
  else if (theirList === 'private') listWith([], nip44.v2.encrypt(JSON.stringify([['i', OLD_ID]]), next.convo), next);
  else relay.events.clear();
  const n = published.filter((e) => e.kind === 10333).length;
  who = first;
  await open('/playlists', DEVICE_SEED, true, null);
  await rowsReady('E2E in PI');
  await until(`!!localStorage.getItem(${JSON.stringify(`bmb:fav_privacy:${npub}`)})`, 20000);
  await wait(1000);
  t.equal(`${name}: signed in, the playlist waits`, [await waiting(), (await heartState('E2E in PI'))?.label], [true, 'Unfavorite playlist on this device']);
  t.ok(`${name}: the sign-out`, await signOut());
  t.equal(`${name}: ...it is no signed-out favorite, and it waits for its account`,
    [await favGuids('guest'), await waiting(), (await heartState('E2E in PI'))?.pressed], [[], true, 'false']);
  if (reload) {
    await send('Page.navigate', { url: `${APP}/playlists` });
    await until('document.readyState === "complete"');
    await rowsReady('E2E in PI');
    await wait(500);
  }
  t.ok(`${name}: the next sign-in`, await signIn(next));
  await wait(4500);
  t.equal(`${name}: ...its favorites are its own`, await favGuids(next.npub), theirList === 'none' ? [] : [OLD[0]]);
  t.equal(`${name}: ...nothing is published, and the heart is empty`,
    [published.filter((e) => e.kind === 10333).slice(n).map((e) => [guids(e), inside(e, next)]), (await heartState('E2E in PI'))?.pressed], [[], 'false']);
  t.ok(`${name}: ...and the playlist still waits for the first account`, await waiting());
  if (theirList !== 'none') continue;
  await signOut();
  t.ok('the first account comes back', await signIn(first));
  await wait(1500);
  t.equal('...and its playlist waits, as before', [await waiting(), (await heartState('E2E in PI'))?.label], [true, 'Unfavorite playlist on this device']);
}

// The way that stays: a favorite made while signed out joins the account that signs in.
{
  const next = person();
  listWith([['visibility', 'public'], ['medium', 'podcast'], ['i', OLD_ID]], '', next);
  await open('/playlists');
  await rowsReady('E2E in PI');
  await js(`${heart('E2E in PI')}.click()`);
  await wait(300);
  t.equal('signed out, a heart: the favorite is on this device', await favGuids('guest'), [PI_GUID]);
  t.ok('...then a sign-in', await signIn(next));
  for (let k = 0; k < 60 && !lists(next).length; k++) await wait(250);
  t.equal('...and the favorite is in the list of that account, with what the list had', guids(lists(next).at(-1)).sort(), [PI_ID, OLD_ID].sort());
}

t.equal('no page exception', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
relay.close?.();
await exit(t.fails ? 1 : 0);
