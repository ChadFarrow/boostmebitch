// End-to-end for the iOS "sticky hover": a button switched OFF must not keep
// looking ON on a touch screen (docs/ui.md, "Hover only where a pointer can
// hover").
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:stickyhover
//   APP_URL=http://127.0.0.1:3041 npm run e2e:stickyhover -- --headed --keep
//
// WHY IT EXISTS. iOS applies `:hover` to the element last tapped and keeps it
// there until something else is tapped. Every shared control class drew a
// brighter border on `:hover`, so a toggle just pressed OFF stayed brighter
// than its peers and read as still selected — the SINGLES quick button on
// /favorites (Chad, iPhone, beta, 2026-11-13) and the 3.5×/5× speed tiles
// before it. A `(hover: hover)` media query is the boundary: a phone matches
// `(hover: none)`, a mouse matches `(hover: hover)`.
//
// HOW. iOS's held hover cannot be produced by a synthetic tap in Chrome, so the
// state is FORCED (`CSS.forcePseudoState`) on the button just switched off,
// which is exactly the state iOS leaves it in. Then its computed border, text
// and background are compared with a peer that was never pressed.
//
//   1. PHONE (390×844, touch, `(hover: none)`): SINGLES pressed on, then off,
//      then held in :hover, looks the same as ALBUMS. The episode list's
//      order <Chip>, off and held in :hover, looks as it does unhovered.
//   2. DESKTOP (1280, mouse, `(hover: hover)`): the held hover still brightens
//      the button, so a mouse keeps its feedback (the must-still-work half).
//   Both passes also hold :hover on a test button of EVERY shared control
//   class in globals.css: no change on the phone, a change with the mouse.
//   3. EVERY ON/OFF BUTTON of seven pages (`TOGGLES`: a feed card, a show, an album,
//   an episode, an artist, the player), found by `aria-pressed` (and DOWNLOAD) and not by a
//   list of names, so a new one that keeps its hover fails here: pressed on and off
//   is a held hover on the off state. FAVORITE, QUEUE, LIKE and ♡ ARTIST each stayed
//   pink or yellow after they were switched off (UI check, 2026-12-26).
//
// Signed out, a seeded guest library. Every /api answer is written here and every
// relay socket goes to a relay in this process: nothing leaves the machine.

import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000');
await requireApp(APP, 'Start the app first: npm run dev');

const guid = (prefix, i) => `${prefix}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const SINGLES = [0, 1, 2].map((i) => ({
  itemGuid: guid('single', i), feedGuid: guid('sfeed', i),
  title: `Single ${i}`, podcastTitle: `Album of ${i}`, medium: 'music', addedAt: 1700000000000 + i,
}));
const ALBUM = { id: 900001, podcastGuid: guid('album', 0), title: 'E2E Album', author: 'e2e', medium: 'music', addedAt: 1700000000000 };
const SHOW = { id: 0, podcastGuid: guid('show', 0), title: 'E2E Show', author: 'e2e', medium: 'podcast', addedAt: 1700000000000 };
const TALKS = [0, 1].map((k) => ({
  itemGuid: guid('pep', k), feedGuid: SHOW.podcastGuid, title: `Talk ${k}`, podcastTitle: 'E2E Show',
  medium: 'podcast', addedAt: 1700000000100 + k,
}));

// The pages with on/off buttons, with data of our own.
// Real UUIDs: the app draws no heart for a guid that is not one.
const uuid = (n) => `bada5501-0000-4000-8000-${String(n).padStart(12, '0')}`;
const GUID = { show: uuid(1), album: uuid(2) };
const PODCAST = { id: 900901, podcastGuid: GUID.show, title: 'E2E Toggles', author: 'e2e', medium: 'podcast', url: 'https://feeds.e2e.invalid/toggles.xml' };
const RECORD = { ...PODCAST, id: 900902, podcastGuid: GUID.album, title: 'E2E Record', medium: 'music', url: 'https://feeds.e2e.invalid/record.xml',
  publisherFeed: { feedGuid: uuid(3), feedUrl: 'https://feeds.e2e.invalid/artist.xml' } };
const talk = (feed, i) => ({ id: feed.id * 10 + i, guid: `toggle-${feed.id}-${i}`, podcastGuid: feed.podcastGuid, feedId: feed.id, title: `Item ${i}`, description: 'e2e',
  enclosureUrl: `https://img.e2e.invalid/${i}.mp3`, enclosureType: 'audio/mpeg', duration: 600, datePublished: 1760000000 - i * 86400,
  alternateEnclosures: [{ type: 'video/mp4', source: `https://img.e2e.invalid/${i}.mp4`, default: false }] });
const FEEDS = [PODCAST, RECORD].map((feed) => [feed, [0, 1, 2].map((i) => talk(feed, i))]);
const answer = (u) => {
  const q = [...u.searchParams.values()];
  const hit = FEEDS.find(([f]) => q.includes(f.podcastGuid) || q.includes(f.url) || q.includes(String(f.id)));
  switch (u.pathname) {
    case '/api/by-guid': return hit ? { podcast: hit[0] } : null;
    case '/api/feed': return hit ? { podcast: hit[0], episodes: hit[1] } : null;
    case '/api/episode-by-guid': return hit ? { episode: hit[1].find((e) => q.includes(e.guid)) } : null;
    case '/api/publisher': return { title: 'E2E Artist', guid: RECORD.publisherFeed.feedGuid, feeds: [RECORD], listed: 1 };
    case '/api/value-splits': return { splits: [] };
    case '/api/live-shows': return { items: [], unverifiedFeeds: 0, truncated: false };
    default: return null;
  }
};
const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
const EP = FEEDS[0][1][0];
const LINK = 'https://fountain.fm/episode/e2etoggles';
const NOTE = finalizeEvent({ kind: 1, created_at: Math.floor(Date.now() / 1000) - 60, content: `listen\n\n${LINK}`,
  tags: [['i', `podcast:guid:${GUID.show}`], ['k', 'podcast:guid'], ['i', `podcast:item:guid:${EP.guid}`, LINK], ['k', 'podcast:item:guid']] }, generateSecretKey());
relay.events.set(NOTE.id, NOTE);

const { page } = await launchChrome({
  name: 'stickyhover', outsideRelay: LIVE,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
page.on((m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const u = new URL(m.params.request.url);
  const body = u.pathname.startsWith('/api/') ? answer(u) : null;
  void send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: body ? 200 : 404, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify(body ?? { error: 'e2e' })).toString('base64') }).catch(() => {});
});
const t = checker();
await send('Page.enable');
await send('Runtime.enable');
await send('DOM.enable');
await send('CSS.enable');
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*' }] });
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });

async function openFavorites() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const seed = {
    'bmb:relays': JSON.stringify([LIVE]),
    'bmb:favorites:guest': JSON.stringify({ [ALBUM.podcastGuid]: ALBUM, [SHOW.podcastGuid]: SHOW }),
    'bmb:favepisodes:guest': JSON.stringify(Object.fromEntries([...SINGLES, ...TALKS].map((e) => [e.itemGuid, e]))),
  };
  await js(`(() => { localStorage.clear(); const s = ${JSON.stringify(seed)};
    for (const k in s) localStorage.setItem(k, s[k]); return true; })()`);
  await send('Page.navigate', { url: `${APP}/favorites` });
  await until('document.readyState === "complete"');
  return until(`document.querySelectorAll('[role="group"][aria-label="Go to section"] button').length >= 2`, 15000);
}

const QUICK = `[role="group"][aria-label="Go to section"] button`;
/** 1-based position of the quick button whose word is `word`, or 0. */
const quickIndex = (word) => js(`[...document.querySelectorAll('${QUICK}')].findIndex((b) => b.textContent.trim().toLowerCase() === '${word}') + 1`);
const look = (sel) => js(`(() => { const b = document.querySelector('${sel}'); if (!b) return null;
  const c = getComputedStyle(b); return JSON.stringify({ border: c.borderTopColor, text: c.color, bg: c.backgroundColor }); })()`).then((s) => (s ? JSON.parse(s) : null));

/** Hold :hover on the element, as iOS does after a tap. */
async function forceHover(sel, on = true) {
  // `send` resolves with the whole CDP message; the answer is under `result`.
  const root = (await send('DOM.getDocument', { depth: 0 })).result?.root;
  const nodeId = root && (await send('DOM.querySelector', { nodeId: root.nodeId, selector: sel })).result?.nodeId;
  if (!nodeId) return false;
  await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on ? ['hover'] : [] });
  return true;
}

// The episode list's order <Chip> ("Show oldest first"), OFF by default — the
// app's most-used toggle shape. It is compared with ITSELF, unhovered, because
// it has no peer beside it.
const ORDER_CHIP = 'button[aria-pressed="false"][title="Show oldest first"]';
async function orderChipLooks() {
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID.show}` });
  await until('document.readyState === "complete"');
  if (!(await until(`!!document.querySelector('${ORDER_CHIP}')`, 30000))) return null;
  const plain = await look(ORDER_CHIP);
  await forceHover(ORDER_CHIP);
  await wait(250);
  const held = await look(ORDER_CHIP);
  await forceHover(ORDER_CHIP, false);
  return { plain, held };
}

// EVERY shared control class whose hover moved into the `(hover: hover)` block,
// on a test button of its own, so the rule is proved for each class and not
// only for the two surfaces above. `is-following` is the follow button's
// second state.
const SHARED = ['btn', 'btn-ghost', 'btn-bolt', 'btn-nostr', 'btn-bolt-soft', 'btn-mini', 'tile', 'npub-follow-btn', 'npub-follow-btn is-following'];
async function sharedLooks() {
  await js(`(() => { document.querySelectorAll('[data-e2e-cls]').forEach((b) => b.remove());
    const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:0;top:0;z-index:99;background:#000';
    ${JSON.stringify(SHARED)}.forEach((c, i) => { const b = document.createElement('button'); b.className = c; b.textContent = 'x';
      b.dataset.e2eCls = String(i); box.appendChild(b); });
    document.body.appendChild(box); return true; })()`);
  const out = [];
  for (let i = 0; i < SHARED.length; i++) {
    const sel = `[data-e2e-cls="${i}"]`;
    const plain = await look(sel);
    await forceHover(sel);
    await wait(250);
    const held = await look(sel);
    await forceHover(sel, false);
    out.push({ cls: SHARED[i], plain, held });
  }
  return out;
}

// Each page, what to press on it first, and buttons that must be among the ones found: a
// page that draws none would pass with nothing looked at.
const press = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`;
const TOGGLES = [
  { name: 'a feed card', path: '/', ready: `[data-note-id="${NOTE.id}"] button[aria-pressed][aria-label*="queue"]`, must: ['QUEUE', 'FAVORITE'] },
  { name: 'a show, with a row’s ⋯ open', path: `/?podcast=${GUID.show}`, ready: 'li button[aria-label^="More actions for"]', open: press('li button[aria-label^="More actions for"]'), then: '[role="menu"] button[aria-pressed]', must: ['QUEUE', 'FAV', 'DOWNLOAD'] },
  { name: 'an album', path: `/?podcast=${GUID.album}`, ready: '[data-artist-follow] button', must: ['ARTIST'] },
  { name: 'an episode', path: `/?podcast=${GUID.show}&episode=${EP.guid}`, ready: 'button[aria-label="More actions"]', open: press('button[aria-label="More actions"]'), then: '[role="menu"] button[aria-pressed]', must: ['QUEUE', 'FAV', 'LIKE', 'DOWNLOAD'] },
  { name: 'an artist', path: `/music/artist?feed=${encodeURIComponent(RECORD.publisherFeed.feedUrl)}`, ready: '[data-artist-follow-button]', must: ['FOLLOW'] },
  { name: 'the player', path: `/?podcast=${GUID.show}`, ready: 'li [data-row-play]', open: press('li [data-row-play]'), then: MINI_BAR, open2: press(MINI_BAR), then2: '[data-fullscreen-player] button[aria-label="More actions for this episode"]', open3: press('[data-fullscreen-player] button[aria-label="More actions for this episode"]'), then3: '[role="menu"] button[aria-pressed]', must: ['SHOW', 'EPISODE', 'LIKE'] },
  { name: 'the player’s switch', path: `/?podcast=${GUID.show}`, ready: 'li [data-row-play]', open: press('li [data-row-play]'), then: MINI_BAR, open2: press(MINI_BAR), then2: '[data-video-toggle] button', must: ['VIDEO'] },
];
// DOWNLOAD has no `aria-pressed`: its name says its state.
const ON_OFF = 'button[aria-pressed]:not(:disabled), [data-artist-follow-button], button[aria-label^="Download "]';
/** Every on/off button of the page: its word, its state, and its look without and with a held hover. */
async function toggleLooks({ path, ready, open, then, open2, then2, open3, then3 }) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
  const see = (sel) => until(`!!document.querySelector(${JSON.stringify(sel)})`, 15000);
  await see(ready); await wait(300);
  if (open) { await js(`${open}; 1`); await see(then); await wait(300); }
  if (open2) { await js(`${open2}; 1`); await see(then2); await wait(400); }
  if (open3) { await js(`${open3}; 1`); await see(then3); await wait(300); }
  const looks = () => js(`[...document.querySelectorAll('[data-e2e-onoff]')].map((b) => { const c = getComputedStyle(b);
    return { word: b.innerText.replace(/[^\\p{L}\\p{N} ]/gu, '').trim().toUpperCase(), on: b.getAttribute('aria-pressed'), look: [c.borderTopColor, c.color, c.backgroundColor].join(' ') }; })`);
  await js(`[...document.querySelectorAll('${ON_OFF}')].filter((b) => b.getClientRects().length).forEach((b, i) => { b.dataset.e2eOnoff = i; }); 1`);
  const plain = await looks();
  const root = (await send('DOM.getDocument', { depth: 0 })).result.root.nodeId;
  const ids = (await send('DOM.querySelectorAll', { nodeId: root, selector: '[data-e2e-onoff]' })).result.nodeIds;
  await Promise.all(ids.map((nodeId) => send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })));
  await wait(300);
  const held = await looks();
  return plain.map((p, i) => ({ ...p, held: held[i]?.look }));
}

// ---------------------------------------------------------------------------
console.log('\n1. A phone: a button switched off looks like its peers, even under a held hover');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
t.ok('the quick buttons render', await openFavorites());
t.equal('the emulated phone matches (hover: none), as an iPhone does',
  await js(`matchMedia('(hover: none)').matches && !matchMedia('(hover: hover)').matches`), true);
const si = await quickIndex('singles');
const ai = await quickIndex('albums');
t.ok('SINGLES and ALBUMS are both there', si > 0 && ai > 0, JSON.stringify({ si, ai }));
const SINGLES_BTN = `${QUICK}:nth-of-type(${si})`;
const ALBUMS_BTN = `${QUICK}:nth-of-type(${ai})`;
await js(`document.querySelector('${SINGLES_BTN}').click()`); await wait(300);
t.equal('SINGLES switches on', await js(`document.querySelector('${SINGLES_BTN}').getAttribute('aria-pressed')`), 'true');
await js(`document.querySelector('${SINGLES_BTN}').click()`); await wait(300);
t.equal('…and off again', await js(`document.querySelector('${SINGLES_BTN}').getAttribute('aria-pressed')`), 'false');
t.equal('ALBUMS is off too', await js(`document.querySelector('${ALBUMS_BTN}').getAttribute('aria-pressed')`), 'false');
await forceHover(SINGLES_BTN);
await wait(250); // past `transition`'s 150 ms
const held = await look(SINGLES_BTN);
const peer = await look(ALBUMS_BTN);
await forceHover(SINGLES_BTN, false);
t.equal('SINGLES, off and held in :hover, looks exactly like ALBUMS', held, peer);

const chip = await orderChipLooks();
t.ok('the show page renders its order chip, off', !!chip);
t.equal('the order <Chip>, off and held in :hover, looks exactly as it does unhovered', chip?.held, chip?.plain);

for (const r of await sharedLooks()) {
  t.equal(`.${r.cls.replace(' ', '.')}, held in :hover on a phone, looks as it does unhovered`, r.held, r.plain);
}

const missing = (page, found) => page.must.filter((w) => !found.some((b) => b.word.startsWith(w)));
for (const p of TOGGLES) {
  const found = await toggleLooks(p);
  t.equal(`${p.name}: its on/off buttons are there (${found.map((b) => b.word).join(', ')})`, missing(p, found), []);
  t.equal('...and none of them looks different under a held hover', found.filter((b) => b.look !== b.held), []);
}

// ---------------------------------------------------------------------------
console.log('\n2. A mouse: the hover still shows');
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
t.ok('the quick buttons render', await openFavorites());
t.equal('the desktop matches (hover: hover)', await js(`matchMedia('(hover: hover)').matches`), true);
const si2 = await quickIndex('singles');
const ai2 = await quickIndex('albums');
await forceHover(`${QUICK}:nth-of-type(${si2})`);
await wait(250);
const heldD = await look(`${QUICK}:nth-of-type(${si2})`);
const peerD = await look(`${QUICK}:nth-of-type(${ai2})`);
await forceHover(`${QUICK}:nth-of-type(${si2})`, false);
t.ok('a held hover brightens the border, so a mouse keeps its feedback',
  heldD && peerD && heldD.border !== peerD.border, JSON.stringify({ heldD, peerD }));
const chipD = await orderChipLooks();
t.ok('a held hover still brightens the off order <Chip> with a mouse',
  !!chipD && (chipD.held.border !== chipD.plain.border || chipD.held.text !== chipD.plain.text), JSON.stringify(chipD));

for (const r of await sharedLooks()) {
  t.ok(`.${r.cls.replace(' ', '.')}, held in :hover with a mouse, changes its look`,
    JSON.stringify(r.held) !== JSON.stringify(r.plain), JSON.stringify(r));
}

for (const p of TOGGLES) {
  const found = await toggleLooks(p);
  t.equal(`${p.name}: ${p.must.join(', ')} still answer${p.must.length > 1 ? '' : 's'} a mouse`,
    p.must.filter((w) => !found.some((b) => b.word.startsWith(w) && b.look !== b.held)), []);
}

// ---------------------------------------------------------------------------
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
await exit(t.fails ? 1 : 0);
