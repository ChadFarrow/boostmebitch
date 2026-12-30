// The avatar on the now-playing screen opens the account menu the header opens.
//
// Usage:
//   npm run dev                                   # in another terminal
//   npm run e2e:npmenu                            # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:npmenu -- --headed --keep
//
// ASKED FOR (2026-11-13, Chad's iPhone, the now-playing screen): "if I click my
// avatar in the top right, I'd like it to open the same menu that it does on
// the home screen." It was <NostrIdentityChip>, a readout with no press.
//
// WHAT IT PINS:
//   1. The avatar in the player's bar is a menu button, and a press opens the
//      account menu ON TOP of the player, inside the screen, at phone width.
//   2. It is the header's menu: all favorites, downloads, settings, report a bug, sign out
//      — and no theme link, which was asked off this screen before.
//   3. "Downloads" closes the player and opens /downloads.
//   3b, 3c. PLAYLISTS=1, a build with community playlists and clips: "My playlists" and "My
//      bookmarks" close the player and show their part of the page, also when that page is open.
//   4. "sign out" from this menu signs out: `bmb:npub` is gone and the bar
//      offers SIGN IN. Its own copy of the function (`useSignOut`), so it does
//      not depend on a <NostrAuth> being mounted on the route.
//   5. No horizontal overflow at 320 and 390, and the button clears 24×24.
//   8. The wallet balance in the bar opens the wallet modal ON TOP of the
//      player, which stays open under it and after it (2026-11-20, from a live
//      show's now-playing screen: "when I click my wallet here it should open
//      the wallet modal like on the main page"). It was a readout. The live
//      screen and an episode's are the same <FullscreenPlayer> bar.
//
// A throwaway key behind `window.nostr` and an in-memory relay, as e2e:queue
// does it; the album and its audio are answered here. NOTHING reaches a public
// relay or Podcast Index.

import { writeFileSync } from 'node:fs';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

function silentWav(seconds) {
  const rate = 8000;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}
const AUDIO = silentWav(30);
const GUID = 'ac0e4000-0000-4000-8000-000000000001';
const ALBUM = { id: 900993, podcastGuid: GUID, title: 'E2E Menu Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/menu.xml' };
const TRACKS = [0, 1].map((k) => ({
  id: 9300 + k, guid: `ac0e4000-0000-4000-8000-00000000010${k}`, podcastGuid: GUID, feedId: ALBUM.id,
  title: `Menu track ${k}`, episode: k + 1, duration: 30, enclosureUrl: `${APP}/api/e2e-audio.wav?k=${k}`,
}));

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);
const relay = createRelay({ port: 0, log: null, onEvent: () => {} });
const PORT = await relay.ready;

const { page } = await launchChrome({ name: 'npmenu', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];

await send('Page.enable');
await send('Runtime.enable');
await send('Runtime.addBinding', { name: 'bmbSigner' });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const waiting = new Map();
  window.__bmbResolve = (rid, out, err) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); err ? p.reject(new Error(err)) : p.resolve(out); };
  let n = 0;
  const call = (fn, args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = {
    getPublicKey: () => call('getPublicKey', []),
    signEvent: (e) => call('signEvent', [e]),
    nip44: { encrypt: (p, t) => call('nip44.encrypt', [p, t]), decrypt: (p, c) => call('nip44.decrypt', [p, c]) },
    nip04: { encrypt: (p, t) => call('nip04.encrypt', [p, t]), decrypt: (p, c) => call('nip04.decrypt', [p, c]) },
  };
})();` });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method === 'Runtime.bindingCalled' && m.params.name === 'bmbSigner') {
    const { rid, fn, args } = JSON.parse(m.params.payload);
    let out, err = null;
    try {
      if (fn === 'getPublicKey') out = pk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], sk);
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], convo);
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], convo);
      else if (fn === 'nip04.encrypt') out = await nip04.encrypt(sk, args[0], args[1]);
      else if (fn === 'nip04.decrypt') out = await nip04.decrypt(sk, args[0], args[1]);
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await send('Runtime.evaluate', { expression: `window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify(out ?? null)}, ${JSON.stringify(err)})` });
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.pathname === '/api/e2e-audio.wav') {
      const range = Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const mm = range && /bytes=(\d+)-(\d*)/.exec(range);
      const start = mm ? Number(mm[1]) : 0;
      const end = mm && mm[2] ? Math.min(Number(mm[2]), AUDIO.length - 1) : AUDIO.length - 1;
      const body = AUDIO.subarray(start, end + 1);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: mm ? 206 : 200,
        responseHeaders: [
          { name: 'content-type', value: 'audio/wav' }, { name: 'accept-ranges', value: 'bytes' },
          { name: 'content-length', value: String(body.length) },
          ...(mm ? [{ name: 'content-range', value: `bytes ${start}-${end}/${AUDIO.length}` }] : []),
        ],
        body: body.toString('base64'),
      });
      return;
    }
    const answer = u.pathname === '/api/by-guid' ? { podcast: ALBUM }
      : u.pathname === '/api/feed' ? { podcast: ALBUM, episodes: TRACKS }
      : u.pathname === '/api/live-shows' ? { items: [], unverifiedFeeds: 0, truncated: false }
      : null;
    if (answer) {
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(answer) });
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request.
  }
});

// The player's bar is the whole top row: since the UI review of 2026-12-08 its one
// close, the ⌄, sits in the LEFT cluster, so the row is the ⌄'s grandparent. The menu
// button is the account one in it.
const BAR = `document.querySelector('[aria-label="Close fullscreen player"]')?.parentElement?.parentElement`;
const TRIGGER = `${BAR}?.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`;
const MENU = `${BAR}?.querySelector('[role="menu"]')`;

async function signedInPlayerOpen(beforePlay = null) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  // Both: `/playlists` on a server with no Podcast Index key leaves "Podcast Index is down" in the
  // tab's own storage (`bmb:pi:dead`), and the show of the next load would then not open.
  await js(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:${npub}', 'off');
    return 1; })()`);
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes('Menu track 1'))`, 30000);
  await until(`!!document.querySelector('button[aria-label^="Account:"]')`, 30000);
  if (beforePlay) await beforePlay();
  await js(`[...document.querySelectorAll('ul > li')].find((li) => li.textContent.includes('Menu track 0')).click()`);
  await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.2; })()`, 15000);
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
  await until(`!!document.querySelector('[aria-label="Close fullscreen player"]')`, 10000);
  await wait(800);
}

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---------------------------------------------------------------------------
console.log('\n1. The avatar opens the account menu on top of the player');
await signedInPlayerOpen();
t.ok('the avatar in the bar is a menu button', await until(`!!${TRIGGER}`, 10000));
await js(`${TRIGGER}.click()`);
t.ok('a press opens the menu', await until(`!!${MENU}`, 5000));
const geo = JSON.parse(await js(`JSON.stringify((() => {
  const m = ${MENU}; const r = m.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(40, r.height / 2));
  return { inside: r.left >= 0 && r.right <= innerWidth + 0.5 && r.top >= 0, onTop: !!hit && m.contains(hit), w: Math.round(r.width) };
})())`));
t.ok('…inside the screen', geo.inside, JSON.stringify(geo));
t.ok('…and on top of the player, not under it', geo.onTop, JSON.stringify(geo));

// ---------------------------------------------------------------------------
console.log('\n2. It is the header\'s menu');
const items = JSON.parse(await js(`JSON.stringify([...${MENU}.querySelectorAll('button')].map((b) => b.textContent.trim().toLowerCase()))`));
for (const want of ['all favorites', 'downloads', 'settings', 'report a bug', 'sign out']) {
  t.ok(`it offers "${want}"`, items.some((x) => x.includes(want)), JSON.stringify(items));
}
t.ok('no theme link on this screen', !items.some((x) => /light mode|dark mode/.test(x)), JSON.stringify(items));

// ---------------------------------------------------------------------------
console.log('\n2b. "Settings" leaves the player for the page, and Back comes to the episode again');
// The closed player stays in the page, off the screen.
const PLAYER_UP = `(() => { const b = document.querySelector('[aria-label="Close fullscreen player"]'); return !!b && getComputedStyle(b).visibility === 'visible' && b.getBoundingClientRect().top < innerHeight; })()`;
t.ok('the player is up before it', await js(PLAYER_UP));
t.ok('no setting is in the menu itself', !items.some((x) => /who can see them|backup, restore|nostr settings/.test(x)), JSON.stringify(items));
await js(`${MENU}.querySelector('[data-menu-row="settings"]').click()`);
t.ok('the settings page opens, and the player is closed', await until(`location.pathname === '/settings' && !!document.querySelector('[data-settings="list"]') && !${PLAYER_UP}`, 8000));
t.ok('...the song plays on', await js(`document.querySelector('audio')?.paused === false`));
await js('history.back()');
t.ok('back leaves the settings', await until(`!location.pathname.startsWith('/settings')`, 8000));
if (!(await js(PLAYER_UP))) await js(`document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
await until(PLAYER_UP, 10000); await until(`!!${TRIGGER}`, 10000); await wait(800);
await js(`${TRIGGER}.click()`);
await until(`!!${MENU}`, 5000);

// ---------------------------------------------------------------------------
console.log('\n5. Layout');
await js(`${TRIGGER}.click()`); // close it
await wait(300);
for (const [name, width] of [['320', 320], ['390', 390]]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 3, mobile: true });
  await wait(400);
  const m = JSON.parse(await js(`JSON.stringify((() => { const b = ${TRIGGER}.getBoundingClientRect();
    return { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) }; })())`));
  t.equal(`${name}: no horizontal overflow`, m.sw, m.cw);
  t.ok(`${name}: the button is at least 24×24 and on screen`, m.w >= 24 && m.h >= 24 && m.right <= width, JSON.stringify(m));
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---------------------------------------------------------------------------
console.log('\n3. "Downloads" closes the player and opens its page');
await js(`${TRIGGER}.click()`);
await until(`!!${MENU}`, 5000);
// Where the address was at the moment the player closed. A live page
// (`/live/<npub>`, `/stream/<naddr>`) sends a CLOSING player home, and a newer
// push discards the pending one — so the player must close only once the
// address is already the new page (review of #549, found on "my boosts").
// The ROOT's class, not the ✕'s visibility: `invisible` waits out the 300 ms
// slide, `translate-y-full` lands in the render that closes it.
await js(`(() => { window.__closedAt = null;
  const root = document.querySelector('[aria-label="Close fullscreen player"]').closest('div.fixed.inset-x-0.top-0');
  const tick = () => {
    if (root.classList.contains('translate-y-full')) { window.__closedAt = location.pathname; return; }
    requestAnimationFrame(tick); }; requestAnimationFrame(tick); return 1; })()`);
await js(`${MENU}.querySelector('[data-menu-row="downloads"]').click()`);
t.ok('the page opens', await until(`location.pathname === '/downloads'`, 15000), await js('location.pathname'));
// Closed is `invisible` on the player's root (fullscreen-player.tsx), so its ✕
// computes `visibility: hidden`.
t.ok('…and the player is closed, not covering it', await until(`(() => { const x = document.querySelector('[aria-label="Close fullscreen player"]'); return !x || getComputedStyle(x).visibility === 'hidden'; })()`, 5000));
t.ok('…closed only once the address was the new page, so a live page cannot send it home',
  (await js('window.__closedAt')) === '/downloads', await js('window.__closedAt'));

// ---------------------------------------------------------------------------
if (process.env.PLAYLISTS) { // a build with community playlists
  console.log('\n3b. "My playlists" closes the player and shows the section under it');
  await signedInPlayerOpen(() => js(`(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 60); return 1; })()`));
  await js(`${TRIGGER}.click()`);
  await until(`!!${MENU}`, 5000);
  await js(`${MENU}.querySelector('[data-menu-row="my-playlists"]').click()`);
  t.ok('the playlists page opens, and the player is closed', await until(`location.pathname === '/playlists' && !${PLAYER_UP}`, 15000), await js('location.pathname'));
  const GAP = `Math.round(document.querySelector('#my-playlists h2').getBoundingClientRect().top - document.querySelector('nav[aria-label="Music"]').getBoundingClientRect().bottom)`;
  await wait(1200); // past the slide, and the scroll that the player's lock puts back
  t.ok('...with "My music playlists" just under the pinned switch', await js(`Math.abs(${GAP} - 16) <= 2`), String(await js(GAP)));

  // That build has clips too.
  console.log('\n3c. "My bookmarks" closes the player and lands on the heading of the list');
  const HEAD = `document.querySelector('#clip-bookmarks h3')`;
  const LANDED = `location.pathname === '/podcasts/clips' && !${PLAYER_UP} && document.activeElement === ${HEAD} && (() => { const y = ${HEAD}.getBoundingClientRect().top; return y >= document.querySelector('nav[aria-label="Podcasts"]').getBoundingClientRect().bottom && y < innerHeight / 2; })()`;
  const where = () => js(`JSON.stringify([location.pathname + location.hash, ${PLAYER_UP}, Math.round(${HEAD}?.getBoundingClientRect().top), document.activeElement?.outerHTML.slice(0, 90)])`);
  await signedInPlayerOpen(() => js(`(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 60); return 1; })()`));
  for (const from of ['from another page', 'with the clips page open under the player']) {
    await js(`${TRIGGER}.click()`);
    await until(`!!${MENU}`, 5000);
    t.ok(`${from}: the row is right under "My clips"`, await js(`${MENU}.querySelector('[data-menu-row="my-clips"]').nextElementSibling?.dataset.menuRow === 'my-bookmarks'`));
    if (process.env.SHOTS) { await wait(400); writeFileSync(`${process.env.SHOTS}/bookmarks-over-player.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); }
    await js(`${MENU}.querySelector('[data-menu-row="my-bookmarks"]').click()`);
    t.ok('...the player is closed, and the focus is on "Bookmarks", in sight', await until(LANDED, 20000), await where());
    await wait(1200); // past the slide, and the scroll that the player's lock puts back
    t.ok('...and it stays there, with the empty list under it', await js(`${LANDED} && !!document.querySelector('[data-clip-bookmarks-empty]')`), await where());
    await js(`window.scrollTo(0, 0), document.querySelector('[aria-label^="Open fullscreen player"]')?.click()`);
    await until(PLAYER_UP, 10000); await until(`!!${TRIGGER}`, 10000); await wait(800);
  }
}

// ---------------------------------------------------------------------------
console.log('\n4. "sign out" from this menu signs out');
await signedInPlayerOpen();
await js(`${TRIGGER}.click()`);
await until(`!!${MENU}`, 5000);
await js(`[...${MENU}.querySelectorAll('button')].find((b) => /sign out/i.test(b.textContent)).click()`);
t.ok('bmb:npub is gone', await until(`localStorage.getItem('bmb:npub') === null`, 10000));
t.ok('the bar offers SIGN IN instead of the menu', await until(`!${TRIGGER} && /sign in/i.test(${BAR}?.textContent ?? '')`, 10000), await js(`${BAR}?.textContent`));

// ---------------------------------------------------------------------------
console.log('\n6. A phone in landscape: the menu fits and scrolls');
// A `fixed` box never scrolls with the page, so a menu taller than the room
// under the bar left "sign out" and "report a bug" below the edge, unreachable
// (review of #549; the ⋯ panel in the same bar caps itself the same way).
// 200 tall: the rule is that the menu fits and scrolls at ANY height. This
// test account's menu is four buttons (176px); a real one is taller — an open
// mute list, the stale-signer banner, the key export — than the ~320px Safari's
// bars leave in landscape. So the screen shrinks instead of the menu growing.
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 200, deviceScaleFactor: 3, mobile: true });
await signedInPlayerOpen();
await js(`${TRIGGER}.click()`);
t.ok('the menu opens', await until(`!!${MENU}`, 5000));
await wait(300);
const land = JSON.parse(await js(`JSON.stringify((() => { const m = ${MENU}; const r = m.getBoundingClientRect();
  return { bottom: Math.round(r.bottom), vh: innerHeight, scrolls: m.scrollHeight > m.clientHeight + 1 }; })())`));
t.ok('the menu ends inside the screen', land.bottom <= land.vh + 1, JSON.stringify(land));
await js(`(() => { const m = ${MENU}; m.scrollTop = m.scrollHeight; return 1; })()`);
await wait(200);
const so = JSON.parse(await js(`JSON.stringify((() => { const b = [...${MENU}.querySelectorAll('button')].find((x) => /sign out/i.test(x.textContent));
  const r = b?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight } : null; })())`));
t.ok('"sign out" can be scrolled into the screen', !!so && so.bottom <= so.vh + 1 && so.top >= 0, JSON.stringify(so));
await js(`${TRIGGER}.click()`);
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---------------------------------------------------------------------------
console.log('\n7. The notices under the avatar sit under the avatar from the start');
// The anchor for the bunker notices (shown while the menu is CLOSED) took its
// height when the player mounted — mid slide-in, with the root still
// translated a screen down — and kept it until the menu was opened once
// (review of #549). Measured against the root, the slide does not matter.
await signedInPlayerOpen();
const anchor = JSON.parse(await js(`JSON.stringify((() => {
  const box = [...(${BAR}?.querySelectorAll('div.fixed.right-4') ?? [])].find((d) => d.getAttribute('role') !== 'menu');
  const b = ${TRIGGER}?.getBoundingClientRect();
  if (!box || !b) return null;
  return { top: Math.round(box.getBoundingClientRect().top), under: Math.round(b.bottom + 8), vh: innerHeight };
})())`));
t.ok('the closed-menu notice anchor is just under the avatar', !!anchor && Math.abs(anchor.top - anchor.under) <= 2, JSON.stringify(anchor));

// ---------------------------------------------------------------------------
console.log('\n8. The balance in the bar opens the wallet on top of the player');
// A WebLN stand-in that reports a balance and CAN PAY NOTHING. It is enabled in
// module memory only, so each page load connects it once through the header's
// Connect wallet → WebLN, which enables it and closes the modal
// (wallet-modal.tsx, handleWeblnPickerClick) — before the player covers the header.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }),
    getBalance: async () => ({ balance: 2169 }),
    keysend: async () => { throw new Error('e2e: this wallet pays nothing'); },
    sendPayment: async () => { throw new Error('e2e: this wallet pays nothing'); },
    makeInvoice: async () => { throw new Error('e2e: this wallet pays nothing'); },
  };
` });
const WALLET_BTN = `${BAR}?.querySelector('button[aria-label="Manage Lightning wallet"]')`;
const DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
// #617: a modal steps back off its history entry one task after it closes, and
// a modal opened inside that moment is closed by the step. Wait it out.
const NO_MODAL = `!document.querySelector('[role="dialog"]:not([data-fullscreen-player])') && !(history.state?.bmbModals ?? []).length`;
const PLAYER_OPEN = `(() => { const x = document.querySelector('[aria-label="Close fullscreen player"]'); return !!x && getComputedStyle(x).visibility !== 'hidden'; })()`;
await signedInPlayerOpen(async () => {
  await until(`!!document.querySelector('button[aria-label="Connect Lightning wallet"]')`, 15000);
  await js(`document.querySelector('button[aria-label="Connect Lightning wallet"]').click()`);
  await until(`[...(${DIALOG}?.querySelectorAll('button') ?? [])].some((b) => /webln/i.test(b.textContent))`, 10000);
  await js(`[...${DIALOG}.querySelectorAll('button')].find((b) => /webln/i.test(b.textContent)).click()`);
  await until(NO_MODAL, 10000);
});
t.ok('the bar shows the balance as a wallet button', await until(`/2,169/.test(${WALLET_BTN}?.textContent ?? '')`, 15000), await js(`${BAR}?.textContent`));
await js(`${WALLET_BTN}.click()`);
t.ok('a press opens the wallet', await until(`!!document.querySelector('[role="dialog"]:not([data-fullscreen-player])')`, 5000));
await wait(800); // past any history step: the modal must still be there
const w = JSON.parse(await js(`JSON.stringify((() => { const d = ${DIALOG}; if (!d) return null; const r = d.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(60, r.height / 2));
  return { onTop: !!hit && d.contains(hit), player: ${PLAYER_OPEN}, connected: !!d.querySelector('[data-wallet-row]') }; })())`));
t.ok('…and it stays open', !!w, JSON.stringify(w));
t.ok('…on top of the player, not under it', !!w?.onTop, JSON.stringify(w));
t.ok('…with the player still open under it', !!w?.player, JSON.stringify(w));
t.ok('…in its connected view, the one the header opens', !!w?.connected, JSON.stringify(w));
await js(`${DIALOG}?.querySelector('button[aria-label^="Close"]')?.click()`);
t.ok('closing the wallet leaves the player open', (await until(NO_MODAL, 5000)) && (await js(PLAYER_OPEN)));
for (const width of [320, 390, 1280]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: width > 900 ? 1 : 3, mobile: width < 900 });
  await wait(400);
  const m = JSON.parse(await js(`JSON.stringify((() => { const b = ${WALLET_BTN}?.getBoundingClientRect();
    const x = document.querySelector('[aria-label="Close fullscreen player"]').getBoundingClientRect();
    return b ? { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, w: Math.round(b.width), h: Math.round(b.height), closeH: Math.round(x.height), right: Math.round(b.right) } : null; })())`));
  t.equal(`${width}: no horizontal overflow`, m?.sw, m?.cw);
  t.ok(`${width}: the wallet button is at least 24×24, as tall as ✕, and on screen`,
    !!m && m.w >= 24 && m.h >= 24 && m.h === m.closeH && m.right <= width, JSON.stringify(m));
}
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
relay.close?.();
await exit(t.fails ? 1 : 0);
