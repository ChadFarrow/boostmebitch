// e2e for ⚡ ZAP on a community playlist (components/lists/playlist-zap.tsx), in a
// real browser at 390 x 844 under CDP device emulation (mobile: true).
//
// Needs a dev server started with the switch, on the command line:
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npm run dev -- -p 3125
// The switch-OFF half is a second run against a server started WITHOUT it:
//   npm run dev -- -p 3125   then   node scripts/e2e-playlist-zap.mjs --off
// APP_URL overrides the server, on this machine only (scripts/local-target.mjs).
//
// NO SATS MOVE AND NOTHING REACHES A PUBLIC RELAY OR LNURL SERVER:
//   - `/api/playlist` is answered by CDP Fetch interception with a stub playlist,
//     so no database is needed and the maker is whichever key the test names;
//   - every relay socket the page opens is redirected to a LOCAL relay, which
//     holds the makers' kind:0 events (the page's own dev-server socket is not);
//   - the maker's LNURL endpoints are a `.test` host answered by interception,
//     and `/api/lnurl` is answered with a pay document and counted: no zap uses
//     it, and the /npub page of section 6 asks there once for the key that signs
//     the maker's zap receipts (lib/nostr/zap-signer.ts);
//   - the wallet is a stub `window.webln` that records the invoice it is handed.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools';
import { bech32 } from '@scure/base';
import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

const OFF = process.argv.includes('--off');
const APP = localAppUrl('http://localhost:3125');
await requireApp(APP, `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

// ---- keys and profiles -------------------------------------------------------
const key = () => { const sk = generateSecretKey(); const pk = getPublicKey(sk); return { sk, pk, npub: nip19.npubEncode(pk) }; };
const viewer = key();
const maker = key();     // lud16 on a zap-capable provider
const noZaps = key();    // lud16 on a provider without allowsNostr
const noAddr = key();    // a kind:0 with no Lightning address
const noProfile = key(); // no kind:0 at all: what a guest key looks like
const STUB = 'zap-stub.test';
// LONG on purpose: its LNURL is past bech32's 90-character default, like every
// real address (`sirtjthewrathful@getalby.com` is 100). A short stub address hid
// "Length 100 exceeds limit 90" until Chad hit it on beta (2026-11-25).
const MAKER_LN = 'a-playlist-maker-with-a-long-lightning-name';
const MAKER_NAME = 'E2E Maker';

const relay = createRelay({ port: 0, log: null });
const PORT = await relay.ready;
const LIVE = `ws://127.0.0.1:${PORT}`;
const DEAD = 'ws://127.0.0.1:9'; // discard port: refused at once, so the read is degraded
// A relay that accepts and then never answers: the read waits its full 4 s, as
// it does on a phone behind a slow relay, and then settles degraded.
const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => silent.on('listening', r));
const SILENT = `ws://127.0.0.1:${silent.address().port}`;
// The LIVE relay, answering 2 s late: the zap dialog opens on a cached hint, and
// its Send appears only when the read lands, long after the dialog. The tap
// guard must count from Send's first frame, not the dialog's (`usePayArm`'s
// `active`, lib/use-pay-arm.ts); counted from the dialog, Send would appear armed.
const slow = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((r) => slow.on('listening', r));
slow.on('connection', (client) => {
  const up = new WebSocket(LIVE);
  const queued = [];
  up.on('open', () => { for (const m of queued.splice(0)) up.send(m); });
  client.on('message', (m) => (up.readyState === WebSocket.OPEN ? up.send(m.toString()) : queued.push(m.toString())));
  up.on('message', (m) => setTimeout(() => { if (client.readyState === WebSocket.OPEN) client.send(m.toString()); }, 2000));
  client.on('close', () => up.close());
  up.on('close', () => client.close());
  client.on('error', () => {}); up.on('error', () => {});
});
const SLOW = `ws://127.0.0.1:${slow.address().port}`;
const now = Math.floor(Date.now() / 1000);
const profile = (k, content) => {
  const e = finalizeEvent({ kind: 0, created_at: now - 60, tags: [], content: JSON.stringify(content) }, k.sk);
  relay.events.set(e.id, e);
};
profile(maker, { name: 'e2emaker', display_name: MAKER_NAME, lud16: `${MAKER_LN}@${STUB}` });
profile(noZaps, { name: 'nozaps', lud16: `nozap@${STUB}` });
profile(noAddr, { name: 'noaddr', about: 'no lightning here' });

// ---- stub playlists ----------------------------------------------------------
const ORIGIN = 'https://www.boostmebuddy.com'; // COMMUNITY_FEED_ORIGIN's default
const hosted = () => `${ORIGIN}/feeds/playlists/${randomUUID()}.xml`;
const playlists = new Map();
const stubPlaylist = (feedUrl, title, npubs) => {
  const guid = randomUUID();
  playlists.set(feedUrl, {
    podcast: {
      id: -(Math.floor(Math.random() * 1e9) + 1), podcastGuid: guid, title, description: 'e2e playlist',
      image: '', artwork: '', url: feedUrl, medium: 'musicL', isPreview: true, author: 'Typed Name',
      nostrNpubs: npubs.map((k) => ({ npub: k.npub, pubkey: k.pk })),
    },
    episodes: [], total: 0, offset: 0, nextOffset: null, notFound: 0, couldNotAsk: 0,
  });
  return { feedUrl, guid };
};
const A = stubPlaylist(hosted(), 'Zap Test Brunch', [maker]);
const NOZAPS = stubPlaylist(hosted(), 'No Zaps Here', [noZaps]);
const NOADDR = stubPlaylist(hosted(), 'No Address', [noAddr]);
const NOPROFILE = stubPlaylist(hosted(), 'Guest Made', [noProfile]);
const TWO = stubPlaylist(hosted(), 'Two Keys', [maker, noAddr]);
const THIRD = stubPlaylist('https://feeds.example.org/e2e-playlist.xml', 'Someone Elses Feed', [maker]);
const UNREAD = stubPlaylist(hosted(), 'Relays Down', [maker]);

// ---- stub LNURL ----------------------------------------------------------------
const callbacks = []; // every invoice request the page made
const lnurlProxyHits = [];
/** guid -> what /api/community-playlists/maker-hint answers (absent: 404). */
const makerHints = new Map();
const PAYEE_ZAPPER = getPublicKey(generateSecretKey());
const payRequest = (name, allowsNostr) => ({
  tag: 'payRequest', callback: `https://${STUB}/cb/${name}`, minSendable: 1000, maxSendable: 100_000_000_000,
  metadata: JSON.stringify([['text/plain', `${name} e2e`]]), commentAllowed: 200,
  ...(allowsNostr ? { allowsNostr: true, nostrPubkey: PAYEE_ZAPPER } : {}),
});

// ---- the browser ---------------------------------------------------------------
const { page } = await launchChrome({ name: `playlistzap-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/playlist?*', requestStage: 'Request' },
  { urlPattern: '*/api/lnurl*', requestStage: 'Request' },
  // The stored hint has no database here: each test sets what the route answers.
  { urlPattern: '*/api/community-playlists/maker-hint*', requestStage: 'Request' },
  { urlPattern: `https://${STUB}/*`, requestStage: 'Request' },
] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  let status = 200;
  let body;
  if (u.hostname === STUB) {
    if (u.pathname === `/.well-known/lnurlp/${MAKER_LN}`) body = payRequest('maker', true);
    else if (u.pathname === '/.well-known/lnurlp/nozap') body = payRequest('nozap', false);
    else if (u.pathname.startsWith('/cb/')) {
      callbacks.push(request.url);
      const sats = Number(u.searchParams.get('amount')) / 1000;
      body = { pr: `lnbc${sats * 10}n1pe2estubinvoice`, routes: [] };
    } else { status = 404; body = { status: 'ERROR', reason: 'no such stub' }; }
  } else if (u.pathname === '/api/community-playlists/maker-hint') {
    const h = makerHints.get(u.searchParams.get('guid'));
    if (h) body = h; else { status = 404; body = { error: 'not found' }; }
  } else if (u.pathname.startsWith('/api/lnurl')) {
    // An answer with a key, so that the page does not ask again after 15 s.
    lnurlProxyHits.push(JSON.parse(request.postData ?? '{}').url);
    body = { status: 200, text: JSON.stringify(payRequest('proxy', true)) };
  } else {
    const feed = u.searchParams.get('url');
    if (playlists.has(feed)) body = playlists.get(feed);
    else { status = 404; body = { error: 'not found' }; }
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  });
});

// The signer: whichever key `cur` names, behind a NIP-07 `window.nostr`.
let cur = viewer;
/** While true, the signature of a zap waits in `held`, as a phone signer's approval does. */
let holdZap = false;
const held = [];
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  if (holdZap && fn === 'signEvent' && args[0]?.kind === 9734) { held.push({ rid, tmpl: args[0] }); return; }
  let out, err = null;
  try {
    if (fn === 'getPublicKey') out = cur.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], cur.sk);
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
    // The celebration, recorded rather than watched. A ping is a play() of
    // boost.mp3 that is NOT paused in the same turn (the prime pauses at once,
    // docs/money-boosts.md, "Success celebration"); recorded whether or not the
    // muted, gesture-less play() is then allowed. Confetti is a canvas added to
    // the page, the zap's bolt a [data-zap-bolt] node; each removes itself when
    // it ends, so they are counted as they arrive.
    window.__pings = 0; window.__confetti = 0; window.__bolts = 0;
    const play = HTMLMediaElement.prototype.play, pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function (...a) {
      const el = this, src = el.currentSrc || el.src || '';
      el.__justPlayed = true;
      queueMicrotask(() => { if (el.__justPlayed && /boost\.mp3/.test(src)) window.__pings++; el.__justPlayed = false; });
      return play.apply(el, a);
    };
    HTMLMediaElement.prototype.pause = function (...a) { this.__justPlayed = false; return pause.apply(this, a); };
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) { if (n.nodeName === 'CANVAS') window.__confetti++; if (n.nodeType === 1 && n.hasAttribute('data-zap-bolt')) { window.__bolts++; window.__boltMoves = (n.firstElementChild?.getAnimations?.() ?? []).some((a) => a.effect.getKeyframes().some((k) => k.transform)); } } })
      .observe(document, { childList: true, subtree: true });
    // The stub wallet. It pays nothing: it records the invoice and hands back a preimage.
    window.__paid = [];
    // The picked wallet: a present extension is no wallet until a press picks it (Chad, 2026-12-17).
    try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
    window.webln = {
      enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e stub' } }), getBalance: async () => ({ balance: 0 }),
      sendPayment: async (pr) => { window.__paid.push(pr); return { preimage: 'ab'.repeat(32) }; },
    };
    // Every relay socket goes to THIS machine. The target is read per socket, so a
    // test can take the relays down and bring them back without a reload.
    window.__relayTarget = localStorage.getItem('e2e:relay') || ${JSON.stringify(LIVE)};
    window.__relayAsked = [];
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      if (!local) window.__relayAsked.push(u);
      const target = local ? u : window.__relayTarget;
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const TILE = `document.querySelector('[data-playlist-zap]')`;
const PENDING = `document.querySelector('[data-playlist-zap-pending]')`;
// Since Chad's trial of 2026-12-05 the header is ZAP (or BOOST) and a ⋯, and
// FAV / SHARE / RSS are in the ⋯ menu (docs/ui.md, "Episode detail view").
// ZAP stays out of the menu: it renders its zap dialog inside its own tile.
const SHOW_MORE = `document.querySelector('button[aria-label="More for this show"]')`;
const HEADER_READY = `!!${SHOW_MORE}`;
const setMenu = async (want) => {
  await js(`(() => { const b = ${SHOW_MORE}; if (b && (b.getAttribute('aria-expanded') === 'true') !== ${want}) b.click(); return 1; })()`);
  return waitFor(want ? `!!document.querySelector('[role=menu] .tile')` : `!document.querySelector('[role=menu]')`, 5000);
};
const DIALOG_NAMES = `[...document.querySelectorAll('[role=dialog]')].map((d) => document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '')`;
const zapDialog = `[...document.querySelectorAll('[role=dialog]')].find((d) => (document.getElementById(d.getAttribute('aria-labelledby'))?.textContent ?? '').startsWith('Zap '))`;
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
// The dialog's Send. It is off for 0.7 s after it first shows (the tap guard,
// lib/use-pay-arm.ts), so a press here waits for it to arm, as a reader does.
const ZAP_SEND = `[...(${zapDialog}?.querySelectorAll('button') ?? [])].find((b) => /^Send \\d+ sats$/.test(b.textContent.trim()))`;
const pressSendArmed = async () => {
  const armed = await waitFor(`!!(${ZAP_SEND}) && !(${ZAP_SEND}).disabled`, 5000);
  await js(`(${ZAP_SEND})?.click()`);
  return armed;
};
/**
 * Before the opening press: press Send in the FIRST frame it exists, as a
 * second tap of the opening finger would. `window.__earlySend` records what
 * that press met. The guard must drop it, so nothing may be requested or paid.
 */
const armEarlyPress = () => js(`(() => {
  window.__earlySend = null; const t0 = performance.now(); let dialogAt = null;
  const look = () => {
    if (dialogAt === null && ${zapDialog}) dialogAt = performance.now();
    const b = ${ZAP_SEND};
    if (b) { window.__earlySend = { disabled: b.disabled, ms: Math.round(performance.now() - t0), sinceDialog: Math.round(performance.now() - (dialogAt ?? t0)) }; b.click(); return; }
    if (performance.now() - t0 < 30000) requestAnimationFrame(look);
  };
  requestAnimationFrame(look); return 1;
})()`);
/** The same picture in the light theme too (`bmb:theme`, app/layout.tsx). */
const shotBoth = async (name) => {
  await shot(name);
  if (!process.env.SHOTS) return;
  await js(`(document.documentElement.setAttribute('data-theme', 'light'), 1)`);
  await wait(400);
  await shot(`${name}-light`);
  await js(`(document.documentElement.removeAttribute('data-theme'), 1)`);
};
// SHOTS=<dir> saves the header, the dialog and the zap's bolt as PNGs, for a look by eye.
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(process.env.SHOTS, { recursive: true });
  writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from(result.data, 'base64'));
};

await send('Page.navigate', { url: APP });
await wait(800);
const setup = async ({ as, relayTarget = LIVE }) => {
  cur = as ?? viewer;
  await js(`(() => {
    localStorage.clear();
    localStorage.setItem('e2e:relay', ${JSON.stringify(relayTarget)});
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([LIVE]))});
    ${as ? `localStorage.setItem('bmb:npub', ${JSON.stringify(as.npub)}); localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:${as.npub}', 'off');` : ''}
    return 1; })()`);
};
const open = async (pl) => {
  await send('Page.navigate', { url: `${APP}/?playlist=${encodeURIComponent(pl.feedUrl)}` });
  return waitFor(HEADER_READY, 45000);
};
// "No tile" is only a claim once the read has had its time.
// The pending tile goes too: a place held for a zap that cannot happen is a lie.
const noTileAfterRead = async () => { await wait(6000); return js(`!${TILE} && !${PENDING}`); };
// With no tile, the ⋯ must not keep a row of its own under the title: the
// empty pay column hides and the cluster shrinks to the ⋯ beside the title
// (`:has` in the show header, 2026-12-05).
const moreBesideTitle = () => js(`(() => { const m = ${SHOW_MORE}, h = document.querySelector('header h2'); if (!m || !h) return false;
  const a = m.getBoundingClientRect(), b = h.getBoundingClientRect(); return a.top < b.bottom && a.left > b.left; })()`);
// Where the ⋯ sits IN THE DOCUMENT, to prove the row did not reflow when ZAP arrived.
// Document coordinates, never the viewport's: below 1024 px the episode list
// scrolls itself into view with a SMOOTH scroll when a show opens
// (components/lists/episode-list.tsx), so on a slow first load SHARE could paint
// mid-scroll and a viewport reading moved with the scroll (5 px and 40 px up,
// once each in about ten runs) while the row itself never moved.
const moreRect = () => js(`(() => { const b = ${SHOW_MORE}; if (!b) return null; const r = b.getBoundingClientRect(); return [Math.round(r.left + window.scrollX), Math.round(r.top + window.scrollY), Math.round(r.width)]; })()`);
const cacheProfile = (k, v) => js(`(() => { localStorage.setItem('bmb:profile4:${k.pk}', ${JSON.stringify(JSON.stringify({ t: Date.now(), v }))}); return 1; })()`);
const clickTile = () => js(`(() => { const b = ${TILE}; if (b) b.click(); return !!b; })()`);
const setValue = (sel, v) => js(`(() => { const el = ${sel};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)});
  el.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const RSS_TILE = `button[title="Copy this playlist's RSS feed URL"]`;
const closeDialog = () => js(`(() => { const d = ${zapDialog}; d?.querySelector('button[aria-label=Close]')?.click(); return !!d; })()`);

if (OFF) {
  console.log('--- OFF: a server WITHOUT NEXT_PUBLIC_COMMUNITY_PLAYLISTS: production, where the feeds still play ---');
  await setup({ as: viewer });
  t.ok('the hosted playlist opens', await open(A));
  t.ok('no ZAP tile with the switch off', await noTileAfterRead());
  t.ok('the RSS tile is there with the switch off (every deploy)', await setMenu(true) && await js(`!!document.querySelector(${JSON.stringify(RSS_TILE)})`));
  t.equal('no LNURL request', callbacks.length, 0);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  relay.close();
  await exit(t.fails ? 1 : 0);
}

// ---- 1. signed in, the maker has a zap-capable address -----------------------
console.log('--- 1. signed in: the tile, the dialog, and one stubbed zap (390 x 844) ---');
// The bolt's motion depends on this, so pin it rather than inherit the Mac's setting.
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
await setup({ as: viewer });
t.ok('the hosted playlist opens', await open(A));
// No reflow: the ZAP slot is in the row the moment SHARE is (Chad, 2026-11-25:
// the row painted three tiles and jumped to four "after a bit").
t.ok('the ZAP slot is in the row as soon as the ⋯ paints', await js(`!!(${TILE} || ${PENDING})`));
const shareFirst = await moreRect();
t.ok('the ZAP tile appears once the maker\'s kind:0 is read', await waitFor(TILE, 20000));
t.ok('...the held place is gone', await js(`!${PENDING}`));
t.equal('...and the ⋯ did not move when it arrived', await moreRect(), shareFirst);
// The header row: ZAP beside the ⋯, on one line.
const head = await js(`(() => { const z = ${TILE}, m = ${SHOW_MORE}; if (!z || !m) return null; const a = z.getBoundingClientRect(), b = m.getBoundingClientRect();
  return { zap: [Math.round(a.top), Math.round(a.width), Math.round(a.height)], more: [Math.round(b.top), Math.round(b.width), Math.round(b.height)], leftOf: a.right <= b.left }; })()`);
t.ok('the header is ZAP then ⋯, on one line, each at least 24 x 24', head && head.leftOf && head.zap[0] === head.more[0] && head.zap[1] >= 24 && head.zap[2] >= 24 && head.more[1] >= 24 && head.more[2] >= 24, JSON.stringify(head));
t.ok('the ⋯ opens the menu', await setMenu(true));
// Two different marks: with one, SHARE and RSS read as two SHARE buttons.
t.ok('the RSS tile has its own mark, not the share mark', await js(`(() => {
  const tiles = [...document.querySelectorAll('[role=menu] .tile')];
  const share = tiles.find((x) => /SHARE/.test(x.textContent))?.querySelector('svg')?.innerHTML;
  const rss = document.querySelector(${JSON.stringify(RSS_TILE)})?.querySelector('svg')?.innerHTML;
  return !!share && !!rss && share !== rss; })()`));
t.equal('the tile says ZAP', await js(`${TILE}.innerText.trim()`), 'ZAP');
const row = await js(`(() => { const z = document.querySelector('[role=menu] .tile'); const cells = [...z.parentElement.children].filter((c) => c.getBoundingClientRect().width > 0);
  return { labels: cells.map((c) => c.innerText.trim()), tops: [...new Set(cells.map((c) => Math.round(c.getBoundingClientRect().top)))], w: Math.round(z.getBoundingClientRect().width), h: Math.round(z.getBoundingClientRect().height) }; })()`);
// The RSS tile is on every playlist, on beta and off it, and the address is not
// written out under the title (Chad, 2026-11-25: one control, beside SHARE).
const words = (row?.labels ?? []).map((l) => l.split(/\s+/).pop());
t.equal('the menu is FAV / SHARE / RSS / MUTE MAKER', words, ['FAV', 'SHARE', 'RSS', 'MAKER']);
t.equal('the tiles are on two rows at 390 px', row?.tops.length, 2);
t.ok('no RSS address written out under the title', await js(`!document.querySelector('[data-feed-address]')`));
t.ok('the tile is at least 24 x 24', row && row.w >= 24 && row.h >= 24, JSON.stringify(row));
t.ok('no horizontal overflow at 390 px', await overflowFree());
console.log(`      row: ${JSON.stringify(row)}`);
await shot('1-header');
t.ok('the ⋯ closes the menu again', await setMenu(false));

// The tap guard (Chad, 2026-12-16: "Like the delay idea"): the dialog opens
// payable at 100, and a press on Send the moment it shows must pay nothing.
await armEarlyPress();
t.ok('a press opens the zap dialog', (await clickTile()) && await waitFor(zapDialog, 8000));
t.ok('a press on Send the moment it shows was made', await waitFor(`window.__earlySend`, 8000));
await wait(1500);
t.ok('...it met a Send that is not armed yet', (await js(`window.__earlySend?.disabled`)) === true, JSON.stringify(await js(`window.__earlySend`)));
t.ok('...and it requested no invoice and paid nothing',
  callbacks.length === 0 && (await js(`window.__paid.length`)) === 0 && !(await js(`/zapped/i.test(${zapDialog}?.innerText ?? '')`)),
  JSON.stringify({ callbacks: callbacks.length, paid: await js(`window.__paid`) }));
t.ok('Send arms within a second', await waitFor(`!!(${ZAP_SEND}) && !(${ZAP_SEND}).disabled`, 2000));
t.equal('the dialog names the maker from the kind:0', await js(`${DIALOG_NAMES}.find((n) => n.startsWith('Zap '))`), `Zap ${MAKER_NAME}`);
const sub = await js(`${zapDialog}.innerText`);
t.ok('it says which playlist and which address', sub.includes(`For the playlist “Zap Test Brunch”, to ${MAKER_LN}@zap-stub.test.`), sub);
t.equal('the amount opens at 100 (no saved default)', await js(`${zapDialog}.querySelector('input[type=number]').value`), '100');
t.ok('the dialog fits at 390 px', await overflowFree());
await shot('2-dialog');
// The result of Send is announced (WCAG 4.1.3): both live regions are there BEFORE any
// result, because a region mounted together with its text is often not read out.
t.ok('the result regions are rendered before Send (an empty alert, an empty status)', await js(`(() => { const a = ${zapDialog}.querySelector('[role=alert][data-zap-alert]'); const st = ${zapDialog}.querySelector('[role=status][data-zap-status]'); return !!a && !!st && a.textContent === '' && st.textContent === ''; })()`));
await setValue(`${zapDialog}.querySelector('input[type=text]')`, 'thanks for the brunch');
t.ok('Send names the amount', await js(`[...${zapDialog}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Send 100 sats')`));
t.ok('a deliberate press on the armed Send', await pressSendArmed());
t.ok('the dialog says it zapped', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.equal('...and its status region says so to a screen reader', await js(`${zapDialog}?.querySelector('[role=status][data-zap-status]')?.textContent ?? null`), 'Zapped 100 sats.');
t.ok('...and the lightning bolt strikes', await waitFor(`window.__bolts === 1`, 5000), String(await js(`window.__bolts`)));
t.equal('...and moves (no reduced motion here)', await js(`window.__boltMoves`), true);
t.ok('...and it is the logo bolt, loaded', await js(`(() => { const i = document.querySelector('[data-zap-bolt] img'); return !!i && i.getAttribute('src') === '/icons/bmb/zap-bolt.svg' && i.complete && i.naturalWidth > 0; })()`), await js(`document.querySelector('[data-zap-bolt] img')?.getAttribute('src')`));
const boltStyle = await js(`(() => { const b = document.querySelector('[data-zap-bolt]'); if (!b) return null; const cs = getComputedStyle(b); return { pe: cs.pointerEvents, z: Number(cs.zIndex), w: Math.round(b.firstElementChild.getBoundingClientRect().width) }; })()`);
t.ok('...it blocks no tap and stays under the status-bar strip (z 70)', boltStyle && boltStyle.pe === 'none' && boltStyle.z < 70, JSON.stringify(boltStyle));
await wait(250); await shot('1-bolt');
t.equal('...no confetti: a zap is a bolt, a boost is confetti', await js(`window.__confetti`), 0);
t.equal('...and the boost ping plays once', await js(`window.__pings`), 1);
t.ok('the bolt removes itself', await waitFor(`!document.querySelector('[data-zap-bolt]')`, 4000));
t.ok('the dialog then closes', await waitFor(`!${zapDialog}`, 8000), await js(`${zapDialog}?.innerText`));

t.equal('ONE invoice request reached the maker\'s LNURL callback', callbacks.length, 1);
const cb = new URL(callbacks[0] ?? `https://${STUB}/none`);
t.equal('it asked for 100 sats', cb.searchParams.get('amount'), '100000');
t.equal('the LUD-21 comment is the typed message', cb.searchParams.get('comment'), 'thanks for the brunch');
const zr = JSON.parse(cb.searchParams.get('nostr') ?? '{}');
const tag = (n) => (zr.tags ?? []).filter((x) => x[0] === n);
t.equal('the zap request is a kind:9734', zr.kind, 9734);
t.ok('signed by the VIEWER, and the signature verifies', zr.pubkey === viewer.pk && verifyEvent(zr), zr.pubkey);
t.equal('exactly one p tag: the maker', tag('p').map((x) => x[1]), [maker.pk]);
t.equal('the amount tag', tag('amount').map((x) => x[1]), ['100000']);
const lnurl = bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(`https://${STUB}/.well-known/lnurlp/${MAKER_LN}`)), false);
t.ok('the maker\'s LNURL is past 90 characters (the beta bug)', lnurl.length > 90, String(lnurl.length));
t.equal('the lnurl tag is the maker\'s address', tag('lnurl').map((x) => x[1]), [lnurl]);
t.equal('the lnurl query parameter agrees', cb.searchParams.get('lnurl'), lnurl);
t.equal('the content is the typed message', zr.content, 'thanks for the brunch');
t.equal('no e tag: a profile zap', tag('e').length, 0);
t.equal('no client tag', tag('client').length, 0);
t.equal('the k tag names a podcast guid', tag('k').map((x) => x[1]), ['podcast:guid']);
const iTag = tag('i')[0] ?? [];
t.equal('the i tag names the PLAYLIST', iTag[1], `podcast:guid:${A.guid}`);
// The boost summary receipt's hint (`receiptRefUrls`): `?podcast=`, on the Buddy
// origin from any deploy (`noteBrandFor`), never this dev server's address.
t.equal('...with the Buddy ?podcast= link as its hint', iTag[2], `${ORIGIN}/?podcast=${A.guid}`);
t.ok('relays tag: 1 to 8 relays', tag('relays').length === 1 && tag('relays')[0].length >= 2 && tag('relays')[0].length <= 9);
t.equal('the stub wallet paid exactly that invoice, once', await js(`window.__paid`), ['lnbc1000n1pe2estubinvoice']);
t.equal('the server LNURL fallback was never used', lnurlProxyHits.length, 0);
t.equal('nothing was published to a relay', [...relay.events.values()].filter((e) => e.kind !== 0).map((e) => e.kind), []);

// ---- 2. the provider does not support zaps -------------------------------------
console.log('--- 1b. the dialog goes away with its page, and nobody pressed close ---');
{
  // The playlist's header draws this dialog, so it goes with the page. A signature that comes
  // after that may pay nothing: nothing on screen would say so (`stopUnpaid`, zap-dialog.tsx).
  callbacks.length = 0;
  const paid = await js(`window.__paid.length`);
  holdZap = true;
  t.ok('the dialog opens again', (await clickTile()) && await waitFor(zapDialog, 8000));
  await js(`window.__samePage = 1`);
  t.ok('a press on the armed Send', await pressSendArmed());
  for (let i = 0; i < 80 && !held.length; i++) await wait(100);
  t.equal('the signer is asked once', held.length, 1);
  t.ok('a link of the app is on the page', await js(`(() => { const a = [...document.querySelectorAll('nav a[href^="/"]')].find((x) => x.pathname !== location.pathname); a?.click(); return !!a; })()`));
  t.ok('the page changes, and the dialog goes with it', await waitFor(`location.pathname !== '/' && !${zapDialog}`, 60000));
  t.equal('...with no reload, so the zap could have gone on', await js(`window.__samePage`), 1);
  holdZap = false;
  for (const { rid, tmpl } of held.splice(0)) await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out: finalizeEvent(tmpl, viewer.sk), err: null })})`);
  await wait(4000);
  t.equal('the late signature asked for no invoice', callbacks.length, 0);
  t.equal('...and nothing more reached the wallet', await js(`window.__paid.length`), paid);
}

console.log('--- 2. a provider without allowsNostr: refused before any invoice ---');
callbacks.length = 0;
await setup({ as: viewer });
t.ok('the playlist opens', await open(NOZAPS));
t.ok('the tile appears (the address exists)', await waitFor(TILE, 20000));
t.ok('the dialog opens', (await clickTile()) && await waitFor(zapDialog, 8000));
t.ok('Send arms, and is pressed', await pressSendArmed());
t.ok('the dialog says the provider does not support zaps', await waitFor(`/does not support Nostr zaps/.test(${zapDialog}?.innerText ?? '')`, 10000), await js(`${zapDialog}?.innerText`));
t.ok('...inside the alert region, so a screen reader hears it', await js(`/does not support Nostr zaps/.test(${zapDialog}?.querySelector('[role=alert][data-zap-alert]')?.textContent ?? '')`));
t.equal('no invoice was requested', callbacks.length, 0);
t.equal('the wallet was not asked', await js(`window.__paid.length`), 0);
t.equal('no bolt on a refusal', await js(`window.__bolts`), 0);
t.equal('no ping on a refusal (the prime is not a ping)', await js(`window.__pings`), 0);
t.ok('Send is on again (nothing was attempted)', await js(`![...${zapDialog}.querySelectorAll('button')].find((b) => /^Send /.test(b.textContent.trim()))?.disabled`));
await closeDialog();

// ---- 3. no tile where there is nothing to zap, or nobody to trust ---------------
console.log('--- 3. no tile: no address, no profile, the guest key of this browser, a third-party feed, two keys ---');
await setup({ as: viewer });
t.ok('a maker whose kind:0 has no address: opens', await open(NOADDR));
t.ok('...and shows no tile', await noTileAfterRead());
t.ok('...and the ⋯ sits beside the title, not on a row of its own', await moreBesideTitle());
await setup({ as: viewer });
t.ok('a maker with no kind:0 (a guest key): opens', await open(NOPROFILE));
t.ok('...and shows no tile', await noTileAfterRead());
await setup({ as: viewer });
t.ok('a third-party feed naming the same npub: opens', await open(THIRD));
t.ok('...and shows no tile (the payee guard)', await noTileAfterRead());
// Must still work: a playlist this site does NOT host (a v4vmusic feed, say) keeps
// the RSS tile, which is now its only way to its feed address.
t.ok('...but keeps the RSS tile', await setMenu(true) && await js(`!!document.querySelector(${JSON.stringify(RSS_TILE)})`));
t.ok('...and writes no RSS address under the title', await js(`!document.querySelector('[data-feed-address]')`));
await setup({ as: viewer });
t.ok('a hosted playlist naming TWO keys: opens', await open(TWO));
t.ok('...and shows no tile', await noTileAfterRead());

// This browser's guest key made the playlist: the key is put where the app keeps it.
await setup({});
await js(`new Promise((done, fail) => {
  const req = indexedDB.open('bmb-guest', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('keys', { keyPath: 'id' });
  req.onerror = () => fail(req.error);
  req.onsuccess = async () => {
    const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const tx = req.result.transaction('keys', 'readwrite');
    tx.objectStore('keys').put({ id: 'playlist-v1', pubkey: ${JSON.stringify(maker.pk)}, iv: new Uint8Array(12), ct: new ArrayBuffer(48), wrap });
    tx.oncomplete = () => { req.result.close(); done(1); };
  };
})`);
t.ok('a playlist this browser made with its guest key: opens', await open(A));
t.ok('...and shows no tile, also with an address on that key', await noTileAfterRead());
await js(`new Promise((done) => { const r = indexedDB.deleteDatabase('bmb-guest'); r.onsuccess = r.onerror = r.onblocked = () => done(1); })`);

// ---- 3b. your own playlist (Chad, 2026-12-20) ------------------------------------
console.log('--- 3b. your own playlist: the box names the address, and nothing can be paid ---');
const OWN_BOX = `[...document.querySelectorAll('[role=dialog]')].find((d) => d.querySelector('[data-own-zap]'))`;
const key3 = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: code, ...(type === 'keyDown' && k === 'Enter' ? { text: '\r' } : {}) }); };
callbacks.length = 0;
await setup({ as: maker });
await js(`(localStorage.setItem('bmb:zap_default', '500'), 1)`); // a saved amount must not matter
t.ok('the maker opens their own playlist', await open(A));
t.ok('the tile lights, as it does for other people', await waitFor(TILE, 20000));
t.equal('...and says it is theirs', await js(`[${TILE}.textContent.trim(), ${TILE}.getAttribute('aria-label')]`), ['ZAP', 'ZAP: see where zaps for your playlist go']);
t.ok('no sideways scroll', await overflowFree());
await shotBoth('own-tile');
// The keyboard opens it, and presses on inside it.
await js(`(${TILE}.focus(), 1)`);
await key3('Enter', 13);
t.ok('a press opens the info box', await waitFor(OWN_BOX, 8000));
t.ok('it names the address that other people zap', await waitFor(`${OWN_BOX}.querySelector('[data-own-zap-address]')?.textContent === ${JSON.stringify(`${MAKER_LN}@${STUB}`)}`, 15000), await js(`${OWN_BOX}?.innerText`));
t.ok('...and says you cannot zap it yourself', await js(`/your playlist, so you cannot zap it/.test(${OWN_BOX}.innerText)`));
t.equal('no field, and no button but Close', await js(`[${OWN_BOX}.querySelectorAll('input, textarea, select').length, [...${OWN_BOX}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)]`), [0, ['Close']]);
t.ok('the zap dialog is not there', await js(`!${zapDialog}`));
t.ok('the long address stays inside the box', await js(`(() => { const d = ${OWN_BOX}; return d.scrollWidth <= d.clientWidth; })()`) && await overflowFree());
await shotBoth('own-found');
for (let i = 0; i < 3; i++) { await key3('Tab', 9); await key3('Enter', 13); await wait(250); }
await wait(800);
t.equal('Tab and Enter pay nothing: no invoice, no wallet call', [callbacks.length, await js(`window.__paid.length`)], [0, 0]);
t.ok('...and at no time open the zap dialog', await js(`!${zapDialog}`));
await setup({ as: maker, relayTarget: SILENT });
await cacheProfile(maker, { name: 'e2emaker', lud16: `cached@${STUB}` });
t.ok('a cached profile: opens', await open(A));
t.ok('the tile lights early', await waitFor(TILE, 3500));
await clickTile();
t.ok('before the read lands the box says it is reading, and names no cached address', await waitFor(OWN_BOX, 3000) && await js(`/Reading the Lightning address/.test(${OWN_BOX}.innerText) && !/cached@/.test(${OWN_BOX}.innerText)`), await js(`${OWN_BOX}?.innerText`));
await setup({ as: noAddr });
t.ok('a maker with no address opens their own playlist', await open(NOADDR));
t.ok('the tile says ZAP OFF', await waitFor(`${TILE}?.textContent.trim() === 'ZAP OFF'`, 20000), await js(`${TILE}?.textContent`));
t.ok('no sideways scroll', await overflowFree());
await shotBoth('own-off-tile');
await clickTile();
t.ok('the box says nobody can zap, and why', await waitFor(`/Nobody can zap this playlist: your Nostr profile has no Lightning address/.test(${OWN_BOX}?.innerText ?? '')`, 8000), await js(`${OWN_BOX}?.innerText`));
await shotBoth('own-none');
await setup({ as: maker, relayTarget: DEAD });
t.ok('every relay down: opens', await open(UNREAD));
t.ok('the tile shows', await waitFor(TILE, 30000));
await clickTile();
t.ok('the box says "could not read", never "no address"', await waitFor(`/Could not read your Nostr profile/.test(${OWN_BOX}?.innerText ?? '')`, 30000) && await js(`!/no Lightning address/.test(${OWN_BOX}.innerText)`));
t.equal('nothing was asked of a wallet or a provider in all of 3b', [callbacks.length, await js(`window.__paid.length`)], [0, 0]);

// ---- 4. signed out: the press opens the sign-in sheet -----------------------
console.log('--- 4. signed out ---');
await setup({});
t.ok('signed out, the playlist opens', await open(A));
t.ok('the tile shows', await waitFor(TILE, 20000));
t.ok('a press opens a dialog', (await clickTile()) && await waitFor(`document.querySelector('[role=dialog]')`, 8000));
t.ok('it is the sign-in sheet, not the zap dialog', await js(`!${zapDialog}`), JSON.stringify(await js(DIALOG_NAMES)));
console.log(`      dialogs: ${JSON.stringify(await js(DIALOG_NAMES))}`);

// ---- 5. the relays do not answer: no false "no address" -------------------------
console.log('--- 5. a degraded read: the tile stays, and the dialog does not claim "no address" ---');
callbacks.length = 0;
await setup({ as: viewer, relayTarget: DEAD });
t.ok('the playlist opens with every relay down', await open(UNREAD));
// The slow read is where the held place shows: dimmed, disabled, in the row.
t.ok('while the relays say nothing, the ZAP place is held, disabled', await js(`!!${PENDING} && ${PENDING}.disabled && !${TILE}`));
const shareSlow = await moreRect();
t.ok('the tile shows (an unread profile is not "no address")', await waitFor(TILE, 30000));
t.equal('...and the ⋯ did not move when it arrived', await moreRect(), shareSlow);
t.ok('a press reads again and opens the dialog', (await clickTile()) && await waitFor(zapDialog, 30000));
const unreadText = await js(`${zapDialog}.innerText`);
t.ok('the dialog says it could not read the profile', /Could not read the maker's Nostr profile/.test(unreadText), unreadText);
t.ok('...and never says "no Lightning address"', !/no Lightning address/.test(unreadText));
t.ok('...and offers no Send', await js(`![...${zapDialog}.querySelectorAll('button')].some((b) => /^Send /.test(b.textContent.trim()))`));
await closeDialog();
await js(`window.__relayTarget = ${JSON.stringify(LIVE)}; 1`);
t.ok('relays back: a press reads again and opens the form', (await clickTile()) && await waitFor(`[...(${zapDialog}?.querySelectorAll('button') ?? [])].some((b) => /^Send /.test(b.textContent.trim()))`, 30000));
await closeDialog();
t.equal('no invoice was requested in this section', callbacks.length, 0);

// ---- 6. the note card's zap, now through the same dialog ---------------------
console.log('--- 6. ⚡ zap on a Nostr note: the shared dialog, unchanged for the note card ---');
callbacks.length = 0;
const note = finalizeEvent({ kind: 1, created_at: now - 30, tags: [['t', 'boostagram'], ['amount', '100000']], content: 'e2e boost note for the note-card zap' }, maker.sk);
relay.events.set(note.id, note);
await setup({ as: viewer });
// Under iOS Reduce Motion the bolt once never showed (Chad, 2026-11-25). This
// zap runs with it on: the bolt must still show, standing still.
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await send('Page.navigate', { url: `${APP}/npub/${maker.npub}` });
const ZAP_ACTION = `document.querySelector('article button[aria-label=Zap]')`;
t.ok('the maker\'s boost note shows, with ⚡ zap', await waitFor(ZAP_ACTION, 45000));
// The same guard on the note card's zap: a press on Send the moment it shows pays nothing.
await armEarlyPress();
t.ok('⚡ zap opens the dialog', (await js(`(() => { ${ZAP_ACTION}.click(); return 1; })()`)) && await waitFor(zapDialog, 8000));
t.ok('a press on Send the moment it shows was made', await waitFor(`window.__earlySend`, 8000));
await wait(1500);
t.ok('...it met a Send that is not armed yet, and nothing was requested or paid',
  (await js(`window.__earlySend?.disabled`)) === true && callbacks.length === 0 && (await js(`window.__paid.length`)) === 0,
  JSON.stringify({ early: await js(`window.__earlySend`), callbacks: callbacks.length }));
t.equal('it names the note\'s author', await js(`${DIALOG_NAMES}.find((n) => n.startsWith('Zap '))`), `Zap ${MAKER_NAME}`);
const noteDialog = await js(`${zapDialog}.innerText`);
t.ok('no playlist line on a note zap', !noteDialog.includes('For the playlist'), noteDialog);
t.ok('the note zap\'s placeholder is unchanged', await js(`${zapDialog}.querySelector('input[type=text]').placeholder === 'great post'`));
t.ok('a deliberate press on the armed Send', await pressSendArmed());
t.ok('the note zap says it zapped', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.ok('...with the bolt, under reduced motion too', await waitFor(`window.__bolts === 1`, 5000));
t.equal('...by opacity alone: no scale, no turn', await js(`window.__boltMoves`), false);
await wait(450); // past the 0.3 s fade-in
await shot('6-still-bolt');
await wait(350);
t.ok('...still on screen at 1 s, with the dialog open and its ✓', await js(`!!document.querySelector('[data-zap-bolt]') && !!document.querySelector('[data-zap-done]')`));
t.equal('...and one ping', await js(`window.__pings`), 1);
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
t.ok('the note zap closes', await waitFor(`!${zapDialog}`, 8000), await js(`${zapDialog}?.innerText`));
t.equal('one invoice request', callbacks.length, 1);
const nz = JSON.parse(new URL(callbacks[0] ?? `https://${STUB}/none`).searchParams.get('nostr') ?? '{}');
const ntag = (n) => (nz.tags ?? []).filter((x) => x[0] === n);
t.equal('the e tag is the note', ntag('e').map((x) => x[1]), [note.id]);
t.equal('the p tag is its author', ntag('p').map((x) => x[1]), [maker.pk]);
t.equal('no NIP-73 refs on a note zap', [...ntag('k'), ...ntag('i')].length, 0);
t.equal('the note zap carries the same long lnurl (shared encoder)', ntag('lnurl').map((x) => x[1]), [lnurl]);
t.ok('signed by the viewer', nz.pubkey === viewer.pk && verifyEvent(nz));
t.equal('the stub wallet paid it', await js(`window.__paid`), ['lnbc1000n1pe2estubinvoice']);
t.equal('/api/lnurl got only the /npub page\'s one request, and none for a zap', lnurlProxyHits, [`https://${STUB}/.well-known/lnurlp/${MAKER_LN}`]);

// ---- 7. a hint lights the tile; only the settled read names the payee ---------
console.log('--- 7. the cached kind:0 lights ZAP at once; Send waits for the settled read ---');
// The device's profile cache, as `storage.profile.set` writes it.
callbacks.length = 0;
await setup({ as: viewer, relayTarget: SILENT });
await cacheProfile(maker, { name: 'e2emaker', display_name: MAKER_NAME, lud16: `stale-name@${STUB}` });
t.ok('the playlist opens while every relay is silent', await open(A));
const opened = Date.now();
t.ok('the cached profile lights ZAP well before the read can settle', await waitFor(TILE, 3000) && Date.now() - opened < 3000, `${Date.now() - opened} ms`);
t.ok('...the press opens the dialog', (await clickTile()) && await waitFor(zapDialog, 5000));
t.ok('...which says it is reading the address', await js(`!!${zapDialog}.querySelector('[data-zap-payee-pending]')`), await js(`${zapDialog}?.innerText`));
t.ok('...and offers no Send while it reads', await js(`![...${zapDialog}.querySelectorAll('button')].some((b) => /^Send /.test(b.textContent.trim()))`));
t.ok('when the silent read settles: "could not read", still no Send', await waitFor(`/Could not read the maker's Nostr profile/.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
t.ok('...and no Send', await js(`![...${zapDialog}.querySelectorAll('button')].some((b) => /^Send /.test(b.textContent.trim()))`));
await closeDialog();
t.equal('no invoice was requested on a hint alone', callbacks.length, 0);

await setup({ as: viewer, relayTarget: SLOW });
await cacheProfile(maker, { name: 'e2emaker', display_name: MAKER_NAME, lud16: `stale-name@${STUB}` });
t.ok('a stale cached address, relays that answer 2 s late: the playlist opens', await open(A));
t.ok('...the cached profile lights ZAP', await waitFor(TILE, 3000));
await armEarlyPress();
t.ok('...ZAP opens the form once the read lands', (await clickTile()) && await waitFor(`[...(${zapDialog}?.querySelectorAll('button') ?? [])].some((b) => /^Send /.test(b.textContent.trim()))`, 15000));
t.ok('...a press on Send in the first frame it showed was made', await waitFor(`window.__earlySend`, 5000));
await wait(1500);
{
  const early = await js(`window.__earlySend`);
  t.ok(`...Send showed ${early?.sinceDialog} ms after the dialog (more than the guard's 700), and the press met it NOT armed: the guard counts from Send`,
    early?.disabled === true && early.sinceDialog > 700 && callbacks.length === 0 && (await js(`window.__paid.length`)) === 0,
    JSON.stringify({ early, callbacks: callbacks.length }));
}
t.ok('...a deliberate press on the armed Send', await pressSendArmed());
t.ok('...it zaps', await waitFor(`/zapped 100 sats/i.test(${zapDialog}?.innerText ?? '')`, 15000), await js(`${zapDialog}?.innerText`));
const hz = JSON.parse(new URL(callbacks[0] ?? `https://${STUB}/none`).searchParams.get('nostr') ?? '{}');
t.equal('...to the address the RELAYS hold, never the cached one', (hz.tags ?? []).filter((x) => x[0] === 'lnurl').map((x) => x[1]), [lnurl]);
await waitFor(`!${zapDialog}`, 8000);

// The hint STORED with the playlist (maker_ln), for a first visit: no cache, and
// relays that never answer, so only the stored hint can light the tile.
callbacks.length = 0;
makerHints.set(A.guid, { owner: maker.pk, zappable: true });
await setup({ as: viewer, relayTarget: SILENT });
t.ok('a stored hint, no cache, silent relays: the playlist opens', await open(A));
const opened2 = Date.now();
t.ok('...the stored hint lights ZAP before any relay answers', await waitFor(TILE, 3000) && Date.now() - opened2 < 3000, `${Date.now() - opened2} ms`);
t.ok('...a press shows "reading", no Send', (await clickTile()) && await waitFor(`!!${zapDialog}?.querySelector('[data-zap-payee-pending]')`, 5000)
  && await js(`![...${zapDialog}.querySelectorAll('button')].some((b) => /^Send /.test(b.textContent.trim()))`));
await closeDialog();
t.equal('...and requests no invoice', callbacks.length, 0);
makerHints.set(A.guid, { owner: noAddr.pk, zappable: true });
await setup({ as: viewer, relayTarget: SILENT });
t.ok('a stored hint for ANOTHER owner: the playlist opens', await open(A));
t.ok('...and lights nothing early (the held place stays)', (await wait(2000), await js(`!${TILE} && !!${PENDING}`)));
makerHints.set(A.guid, { owner: maker.pk, zappable: null });
await setup({ as: viewer, relayTarget: SILENT });
t.ok('a database with no maker_ln column (zappable: null): opens', await open(A));
t.ok('...and lights nothing early', (await wait(2000), await js(`!${TILE} && !!${PENDING}`)));
makerHints.delete(A.guid);

await setup({ as: viewer });
await cacheProfile(noAddr, { name: 'noaddr', lud16: `old@${STUB}` });
t.ok('a cached address for a maker who has since removed it: opens', await open(NOADDR));
t.ok('...the settled read takes the tile away', await noTileAfterRead());

console.log(`\n${t.count - t.fails}/${t.count} passed`);
silent.close();
slow.close();
relay.close();
await exit(t.fails ? 1 : 0);
