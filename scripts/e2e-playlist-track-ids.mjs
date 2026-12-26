// A track listed on a PLAYLIST is known by its OWN feed — never the
// playlist's guid on a heart, and never the playlist's id as its feed id.
//
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npm run dev    # in another terminal
//   npm run e2e:playlisttrackids                      # add --headed to watch
//   APP_URL=http://127.0.0.1:4071 npm run e2e:playlisttrackids
//
// BUG 1 (the heart). A track on a `musicL` playlist that names no feed of its
// own took the PLAYLIST's guid as its feed: `<FavEpisodeHeart>`,
// `targetFromEpisode` ("+ PLAYLIST") and `<EpisodeLikeButton>` fell back to
// the container's guid, the rule #883 removed from DOWNLOAD. The heart then
// published that guid, and the playlist's URL, title and `musicl`, as facts
// about the TRACK to kind:10333 — a shared event with no undo. Now such a
// track has no heart and no "+ PLAYLIST": no canonical identifier, no heart.
//
// BUG 2 (the feed id). Measured on production 2026-12-10: 66 of the 67 rows
// `/api/playlist` sent for Lightning Thrashes 001–060 carried the PLAYLIST's
// id as `feedId` (the route stamped its own id on every row it built from the
// playlist database). That id went into downloads, the queue and history, so
// SHOW on `/downloads` opened the playlist, and a boostagram sent from
// `/downloads` or from the queue named the playlist in `feedID` beside the
// album's guid and title. The fixture sends that old row shape on purpose:
// CDN-cached pages, saved downloads and saved queue entries still hold it.
//
// What stays as it was, on purpose: a BOOST pressed on the playlist page names
// the playlist in its primary fields (`podcast`, `feedID`, `url` — where the
// listener was) and the track in `remote_*`. Section 5 pins that.
//
// NOTHING LEAVES THIS MACHINE. Every `/api/*` request is answered here
// (`/api/nostr/*` with 403, counted, and asserted to be zero), the enclosures
// on `media.e2e.invalid` with a silent WAV, and Chrome resolves no host but
// this one and 127.0.0.1. The account is a throwaway key behind a NIP-07
// stand-in, publishing to a relay on this machine only; every WebSocket that
// opened is checked to be local. The wallet is a WebLN stand-in that records
// each keysend and its TLV 7629169 and pays nothing. "Post to Nostr" is off.
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, nip04 } from 'nostr-tools';
import { playlistRowId } from '../lib/util.ts';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const HEADED = process.argv.includes('--headed');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on npm run dev\`.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);

/** 30 s of 8 kHz mono 16-bit silence. */
const WAV = (() => {
  const n = 8000 * 30;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
})();

// ---- the fixture --------------------------------------------------------------
const FEED_URL = 'https://playlists.e2e.invalid/thrashes.xml';
const node = (name, c) => ({
  type: 'lightning', method: 'keysend', suggested: '0.00000005',
  recipients: [{ name, type: 'node', address: '02' + c.repeat(64), split: 100 }],
});
const PLAYLIST = {
  id: 7072339,
  // UUID-shaped, as the wire's are: favorites file an item under a feed only
  // when the feed guid parses (`bareFeedGuid`), and an orphan names no feed.
  podcastGuid: 'e0e0e0e0-0000-4000-8000-000000000001',
  title: 'E2E Thrashes Playlist',
  author: 'A Curator',
  medium: 'musicl',
  url: FEED_URL,
  image: 'https://art.e2e.invalid/curator.jpg',
  artwork: 'https://art.e2e.invalid/curator.jpg',
  value: node('Curator Node', 'c'),
};
const ALBUM_D = { id: 6100004, podcastGuid: 'd0d0d0d0-0000-4000-8000-00000000000d', title: 'E2E Album D', medium: 'music', url: 'https://feeds.e2e.invalid/album-d.xml' };
const track = (L, over) => ({
  guid: `e2e-ids-track-${L}`,
  title: `Track ${L} Song`,
  enclosureUrl: `https://media.e2e.invalid/${L}.wav`,
  enclosureType: 'audio/wav',
  enclosureLength: WAV.length,
  duration: 30,
  datePublished: 1700000000,
  ...over,
});
const TRACKS = {
  // A playlist-database row as production sends it today: its album's guid,
  // the id only the route builds, and the PLAYLIST's id as its feed id.
  D: track('D', { id: playlistRowId(ALBUM_D.podcastGuid, 'e2e-ids-track-D'), feedId: PLAYLIST.id, podcastGuid: ALBUM_D.podcastGuid }),
  // A row Podcast Index resolved with no `podcastGuid`: its own feed id only.
  E: track('E', { id: 5200005, feedId: 6100005 }),
};
const ARTIST = { D: node('Artist D Node', 'a'), E: node('Artist E Node', 'b') };

const asked = [];          // every /api request, as `${pathname}${search}`
const nostrAsked = [];
const exceptions = [];
// Chrome is refused every host but this one, so a public relay's socket is
// CREATED (the app reads profiles from public relays) and never opens.
const socketUrl = new Map();
const opened = [];
const eventFrames = [];

function answer(u) {
  const q = u.searchParams;
  if (u.pathname === '/api/playlist' && q.get('url') === FEED_URL) {
    return { status: 200, body: {
      podcast: PLAYLIST, episodes: [TRACKS.D, TRACKS.E], total: 2, offset: 0,
      nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null,
    } };
  }
  if (u.pathname === '/api/item-value') {
    const L = Object.keys(TRACKS).find((k) => TRACKS[k].guid === q.get('itemGuid'));
    if (q.get('feedGuid') === PLAYLIST.podcastGuid) return { status: 200, body: { read: true, value: null, valueTimeSplits: [] } };
    if (L === 'D' && q.get('feedGuid') === ALBUM_D.podcastGuid) return { status: 200, body: { read: true, value: ARTIST.D, valueTimeSplits: [] } };
    if (L === 'E' && !q.get('feedGuid') && Number(q.get('feedId')) === TRACKS.E.feedId) return { status: 200, body: { read: true, value: ARTIST.E, valueTimeSplits: [] } };
    return { status: 404, body: { error: 'not found' } };
  }
  if (u.pathname === '/api/by-guid' && q.get('guid') === ALBUM_D.podcastGuid) return { status: 200, body: { podcast: ALBUM_D } };
  if (u.pathname === '/api/by-guid') return { status: 404, body: { error: 'not found' } };
  if (u.pathname === '/api/feed' && q.get('id') === String(ALBUM_D.id)) {
    return { status: 200, body: { podcast: ALBUM_D, episodes: [{ ...TRACKS.D, id: 5200004, feedId: ALBUM_D.id, value: ARTIST.D }] } };
  }
  if (u.pathname === '/api/feed' && q.get('id') === String(PLAYLIST.id)) {
    return { status: 200, body: { podcast: PLAYLIST, episodes: [] } };
  }
  if (u.pathname === '/api/feed') return { status: 404, body: { error: 'not found' } };
  if (u.pathname === '/api/live-shows') return { status: 200, body: { items: [], unverifiedFeeds: 0, truncated: false } };
  return { status: 200, body: {} };
}

// ---- the relay and the key ------------------------------------------------------
const published = [];
const relay = createRelay({ port: 0, log: null, onEvent: (e) => published.push(e) });
const PORT = await relay.ready;
const sk = generateSecretKey();
const pk = getPublicKey(sk);
const npub = nip19.npubEncode(pk);
const convo = nip44.v2.utils.getConversationKey(sk, pk);
const lists = () => published.filter((e) => e.kind === 10333 && e.pubkey === pk);

// ---- the browser ------------------------------------------------------------------
const appHost = new URL(APP).hostname;
const { page } = await launchChrome({
  name: 'playlist-track-ids',
  headed: HEADED,
  autoplay: true,
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ${appHost}`],
});
const { send, js, on, until } = page;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');

await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Fetch.enable', {
  patterns: [
    { urlPattern: '*/api/*', requestStage: 'Request' },
    { urlPattern: 'https://media.e2e.invalid/*', requestStage: 'Request' },
    { urlPattern: 'https://art.e2e.invalid/*', requestStage: 'Request' },
  ],
});
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method === 'Network.webSocketCreated') { socketUrl.set(m.params.requestId, m.params.url); return; }
  if (m.method === 'Network.webSocketHandshakeResponseReceived') { opened.push(socketUrl.get(m.params.requestId)); return; }
  if (m.method === 'Network.webSocketFrameSent') {
    const url = socketUrl.get(m.params.requestId) ?? '';
    if (/^\s*\[\s*"EVENT"/.test(m.params.response?.payloadData ?? '')) eventFrames.push(url);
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
    await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.hostname === 'media.e2e.invalid') {
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'audio/wav' },
          { name: 'Content-Length', value: String(WAV.length) },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body: WAV.toString('base64'),
      });
      return;
    }
    if (u.hostname === 'art.e2e.invalid') {
      await send('Fetch.fulfillRequest', { requestId, responseCode: 404, responseHeaders: [], body: '' });
      return;
    }
    asked.push(`${u.pathname}${u.search}`);
    if (u.pathname.startsWith('/api/nostr/')) {
      nostrAsked.push(u.pathname);
      await send('Fetch.fulfillRequest', { requestId, responseCode: 403, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64({ error: 'e2e: no nostr' }) });
      return;
    }
    const { status, body } = answer(u);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: b64(body),
    });
  } catch {
    // The tab navigated away under a paused request.
  }
});

// The signer (a window.nostr no page can tell from an extension) and the wallet.
await send('Runtime.addBinding', { name: 'bmbSigner' });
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
    window.__legs = [];
    // The picked wallet: a present extension is no wallet until a press picks it (Chad, 2026-12-17).
    try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
    window.webln = {
      enable: async () => {},
      isEnabled: async () => true,
      getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
      getBalance: async () => ({ balance: 1000000 }),
      keysend: async (a) => {
        window.__legs.push({ destination: a.destination, amount: Number(a.amount), tlv: (a.customRecords || {})['7629169'] ?? null });
        await new Promise((r) => setTimeout(r, 40));
        return { preimage: '00'.repeat(32) };
      },
      sendPayment: async () => { throw new Error('e2e: keysend only'); },
      makeInvoice: async () => { throw new Error('e2e: keysend only'); },
    };
  })();
` });
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---- helpers ----------------------------------------------------------------------
/** Clear localStorage, sign in with the throwaway key, then open `path`. */
async function open(path) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    localStorage.setItem('bmb:fav_privacy:' + ${JSON.stringify(npub)}, 'public');
    localStorage.setItem('bmb:rail_pref', 'webln');
    localStorage.setItem('bmb:share_nostr', '0');
    return 1; })()`);
  await navigate(path);
}
/** Navigate keeping localStorage (a reload of a saved state). */
async function navigate(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
}
const click = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
const exists = (selector) => js(`!!document.querySelector(${JSON.stringify(selector)})`);
const PLAYLIST_PATH = `/?playlist=${encodeURIComponent(FEED_URL)}`;
async function openPlaylist() {
  await open(PLAYLIST_PATH);
  return until(`(() => { const h = document.querySelector('main h2'); return !!h && h.textContent.includes(${JSON.stringify(PLAYLIST.title)}) && document.body.innerText.includes('Track E Song'); })()`, 90000);
}
async function openMenu(L) {
  const title = TRACKS[L].title;
  await js(`document.querySelector('[role="menu"]') && document.body.click(); 1`);
  return await click(`button[aria-label="More actions for ${title}"]`)
    && await until(`!!document.querySelector('[role="menu"][aria-label="Actions for ${title}"]')`, 5000);
}
const inMenu = (sel) => `[role="menu"] ${sel}`;

/** Every download record, by track letter, read straight from IndexedDB. */
const records = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve({}); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => {
      const out = {};
      for (const r of all.result) out[(r.itemGuid || '').replace('e2e-ids-track-', '')] = r;
      resolve(out);
    };
    all.onerror = () => resolve(null);
  };
})`);
/** Rewrite one stored record, as the code before the fix wrote it. */
const rewriteRecord = (L, patch) => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(false);
  req.onsuccess = () => {
    const tx = req.result.transaction('downloads', 'readwrite');
    const store = tx.objectStore('downloads');
    const g = store.getAll();
    g.onsuccess = () => {
      const r = g.result.find((x) => x.itemGuid === 'e2e-ids-track-${L}');
      if (!r) { resolve(false); return; }
      store.put({ ...r, ...${JSON.stringify(patch)} });
    };
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  };
})`);

const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].pop()`;
/** Opens nothing: types the amount into the open boost modal and presses SEND. */
async function sendBoost() {
  const typed = await js(`(() => {
    const input = [...(${DIALOG}?.querySelectorAll('input') ?? [])].find((i) => i.inputMode === 'numeric' || i.type === 'number');
    if (!input) return false;
    input.focus(); input.select(); return true;
  })()`);
  if (!typed) return null;
  await send('Input.insertText', { text: '100' });
  const SEND = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
  if (!(await until(`!!(${SEND}) && !(${SEND}).disabled`, 20000))) return null;
  const mark = await js('window.__legs.length');
  await js(`(${SEND}).click()`);
  if (!(await until(`window.__legs.length > ${mark}`, 20000))) return null;
  await wait(1500);
  const legs = JSON.parse(await js('JSON.stringify(window.__legs)')).slice(mark);
  await js(`(() => { const b = [...(${DIALOG}?.querySelectorAll('button') ?? [])].find((x) => /^(done|close)$/i.test(x.textContent.trim()) || x.getAttribute('aria-label') === 'Close'); b?.click(); return 1; })()`);
  return legs.map((l) => (l.tlv ? JSON.parse(l.tlv) : null));
}
const dialogText = () => js(`(${DIALOG}?.innerText ?? 'closed').replace(/\\s+/g, ' ').slice(0, 400)`);
const PLAYER_BOOST = `[...document.querySelectorAll('button[title="Send a boost"]')][0]`;
async function boostFromPlayer() {
  if (!(await until(`!!(${PLAYER_BOOST})`, 20000))) return null;
  await js(`(${PLAYER_BOOST}).click(); 1`);
  if (!(await until(`!!(${DIALOG})?.querySelector('input')`, 10000))) return null;
  return sendBoost();
}

// ---------------------------------------------------------------------------
section('1. Bug 1: a playlist track that names no feed gets no heart and no + PLAYLIST');
// ---------------------------------------------------------------------------
if (!t.ok('the playlist opens with its two rows', await openPlaylist())) await exit(1);
await until(`!!document.querySelector('header')`);
await wait(3000); // the favorites read against the local relay
const before = lists().length;
t.ok('E: the row\'s ⋯ menu opens', await openMenu('E'));
const heartE = inMenu('button[aria-label="Favorite episode"]');
const hasHeartE = await exists(heartE);
t.equal('E: no heart in its menu (no feed of its own to name)', hasHeartE, false);
t.equal('E: no + PLAYLIST in its menu', await exists(inMenu('button[aria-label^="Save Track E Song"]')), false);
// The old code drew both. Press the heart if it is there, so the run says
// what it published.
if (hasHeartE) { await click(heartE); await wait(6000); }
const forE = lists().slice(before).flatMap((e) => e.tags).filter((tag) => JSON.stringify(tag).includes(TRACKS.E.guid));
t.equal('E: nothing is published for it', forE, []);
t.ok('no kind:10333 names the playlist as a track\'s feed, or musicl',
  lists().every((e) => !JSON.stringify(e.tags).includes(PLAYLIST.podcastGuid) && !/musicl/i.test(JSON.stringify(e.tags))),
  JSON.stringify(lists().map((e) => e.tags)));

// D names its album: its heart stays, and its favorite carries the album.
t.ok('D: the row\'s ⋯ menu opens', await openMenu('D'));
t.ok('D: its heart is there (its album is its feed)', await exists(inMenu('button[aria-label="Favorite episode"]')));
t.ok('D: its + PLAYLIST is there', await exists(inMenu('button[aria-label^="Save Track D Song"]')));
const mark1 = lists().length;
await click(inMenu('button[aria-label="Favorite episode"]'));
await until(`(() => { const f = JSON.parse(localStorage.getItem('bmb:favepisodes:${npub}') || '{}'); return !!f['${TRACKS.D.guid}']; })()`, 5000);
const favD = JSON.parse(await js(`localStorage.getItem('bmb:favepisodes:${npub}') || '{}'`))[TRACKS.D.guid] ?? null;
t.equal('D: the favorite names its album', favD?.feedGuid, ALBUM_D.podcastGuid);
t.ok('D: the favorite\'s feed id is not the playlist\'s (/favorites opens it)', favD && favD.feedId !== PLAYLIST.id, `feedId ${favD?.feedId}`);
t.ok('D: the favorite carries none of the playlist\'s URL, medium or title',
  favD && favD.feedUrl !== FEED_URL && favD.medium !== 'musicl' && favD.podcastTitle !== PLAYLIST.title, JSON.stringify(favD));
await wait(6000);
const pubD = lists().slice(mark1).at(-1);
t.ok('D: the press publishes a kind:10333 naming D under its album',
  !!pubD && JSON.stringify(pubD.tags).includes(TRACKS.D.guid) && JSON.stringify(pubD.tags).includes(ALBUM_D.podcastGuid),
  JSON.stringify(pubD?.tags));
t.ok('...and not the playlist', !!pubD && !JSON.stringify(pubD.tags).includes(PLAYLIST.podcastGuid));

// ---------------------------------------------------------------------------
section('2. Bug 2: a download keeps the track\'s own feed id, and SHOW opens its album');
// ---------------------------------------------------------------------------
t.ok('D: the row\'s ⋯ menu opens again', await openMenu('D'));
t.ok('D: its DOWNLOAD is pressed', await click(inMenu('button[aria-label^="Download Track D Song "]')));
t.ok('D: the download is stored', await (async () => {
  for (let i = 0; i < 80; i++) { if ((await records())?.D) return true; await wait(250); } return false;
})());
const recD = (await records())?.D ?? {};
t.equal('D: the record names its album', recD.feedGuid, ALBUM_D.podcastGuid);
t.ok('D: the record\'s feed id is not the playlist\'s', recD.feedId !== PLAYLIST.id, `feedId ${recD.feedId}`);

/** SHOW on /downloads for D: what it asks, and what opens. */
async function showFromDownloads(label) {
  await navigate('/downloads');
  if (!t.ok(`${label}: /downloads lists D`, await until(`!!document.querySelector('button[aria-label="Play Track D Song"]')`, 30000))) return;
  const from = asked.length;
  const pressed = await js(`(() => {
    const play = document.querySelector('button[aria-label="Play Track D Song"]');
    let card = play;
    while (card && ![...card.querySelectorAll('button')].some((b) => b.textContent.trim() === 'SHOW')) card = card.parentElement;
    const b = card && [...card.querySelectorAll('button')].find((x) => x.textContent.trim() === 'SHOW');
    if (!b) return false; b.click(); return true;
  })()`);
  t.ok(`${label}: SHOW is pressed`, pressed);
  await until(`!!document.querySelector('main h2')`, 15000);
  await wait(2500);
  const asks = asked.slice(from);
  t.ok(`${label}: SHOW never asks for the playlist`, !asks.includes(`/api/feed?id=${PLAYLIST.id}`), JSON.stringify(asks));
  t.ok(`${label}: SHOW opens the album`, await until(`(document.querySelector('main h2')?.textContent ?? '').includes(${JSON.stringify(ALBUM_D.title)})`, 15000),
    `heading: ${await js(`document.querySelector('main h2')?.textContent ?? ''`)}; asked ${JSON.stringify(asks)}`);
}
await showFromDownloads('D, saved now');

// A download saved before the fix: the record holds the PLAYLIST's id.
t.ok('the record is rewritten as the old code saved it', await rewriteRecord('D', { feedId: PLAYLIST.id }));
await showFromDownloads('D, saved before the fix');

// ---------------------------------------------------------------------------
section('3. Bug 2: BOOST on /downloads names no feed id rather than the playlist\'s');
// ---------------------------------------------------------------------------
// The record still holds the playlist's id from section 2.
await navigate('/downloads');
t.ok('/downloads lists D', await until(`!!document.querySelector('button[aria-label="Play Track D Song"]')`, 30000));
t.ok('D plays from /downloads', await click('button[aria-label="Play Track D Song"]'));
const dl = await boostFromPlayer();
if (t.ok('the boost went out to the stand-in wallet', !!dl?.length, await dialogText())) {
  t.ok('every leg pays D\'s artist only', dl.every((b) => b?.name === 'Artist D Node'), JSON.stringify(dl.map((b) => b?.name)));
  t.ok('no leg names the playlist in feedID', dl.every((b) => b?.feedID !== PLAYLIST.id), JSON.stringify(dl.map((b) => b?.feedID)));
  t.ok('no leg carries a made-up feedID (absent when not known)', dl.every((b) => b && !('feedID' in b)), JSON.stringify(dl.map((b) => b?.feedID)));
  t.ok('no leg names the playlist anywhere', dl.every((b) => !JSON.stringify(b).includes(PLAYLIST.podcastGuid) && !JSON.stringify(b).includes(PLAYLIST.title)));
}

// ---------------------------------------------------------------------------
section('4. Bug 2: the queue keeps the track\'s own show, and BOOST from it names no playlist');
// ---------------------------------------------------------------------------
const QUEUE_KEY = `bmb:listen_queue:${npub}`;
await openPlaylist();
t.ok('D: the row\'s ⋯ menu opens', await openMenu('D'));
t.ok('D: QUEUE is pressed', await click(inMenu('button[aria-label="Add Track D Song to the queue"]')));
await until(`(JSON.parse(localStorage.getItem('${QUEUE_KEY}') || '[]')).length > 0`, 5000);
const queued = JSON.parse(await js(`localStorage.getItem('${QUEUE_KEY}') || '[]'`))[0] ?? null;
t.equal('the queued show is D\'s album', queued?.podcast?.podcastGuid, ALBUM_D.podcastGuid);
t.ok('the queued show\'s id is not the playlist\'s', queued && queued.podcast.id !== PLAYLIST.id, `id ${queued?.podcast?.id}`);
const boostQueue = async (label) => {
  await navigate('/listen');
  // "Play", or "Resume" when the saved player state names D already.
  const ROW = `[...document.querySelectorAll('main button[aria-label]')].find((b) => /^(Play|Resume) Track D Song$/.test(b.getAttribute('aria-label')))`;
  if (!t.ok(`${label}: /listen lists D`, await until(`!!(${ROW})`, 30000),
    await js(`(document.querySelector('main')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 300)`))) return;
  await js(`(${ROW}).click(); 1`);
  const legs = await boostFromPlayer();
  if (t.ok(`${label}: the boost went out to the stand-in wallet`, !!legs?.length, await dialogText())) {
    t.ok(`${label}: every leg pays D's artist only`, legs.every((b) => b?.name === 'Artist D Node'), JSON.stringify(legs.map((b) => b?.name)));
    t.ok(`${label}: no leg names the playlist in feedID`, legs.every((b) => b?.feedID !== PLAYLIST.id), JSON.stringify(legs.map((b) => b?.feedID)));
    t.ok(`${label}: no leg names the playlist anywhere`, legs.every((b) => !JSON.stringify(b).includes(PLAYLIST.podcastGuid)));
  }
};
await boostQueue('queued now');
// A queue entry saved before the fix: the show was the album under the playlist's id.
await js(`(() => { const q = JSON.parse(localStorage.getItem('${QUEUE_KEY}') || '[]');
  if (!q.length) { const item = ${JSON.stringify({ podcast: { ...ALBUM_D, id: PLAYLIST.id, url: undefined }, episode: TRACKS.D })}; q.push({ ...item, addedAt: Date.now() }); }
  for (const it of q) { it.podcast = { ...it.podcast, id: ${PLAYLIST.id} }; it.episode = { ...it.episode, feedId: ${PLAYLIST.id} }; }
  localStorage.setItem('${QUEUE_KEY}', JSON.stringify(q)); return 1; })()`);
await boostQueue('queued before the fix');

// ---------------------------------------------------------------------------
section('5. Must still work: BOOST on the playlist page names the playlist as where the listener was');
// ---------------------------------------------------------------------------
await openPlaylist();
const rowBoost = await js(`(() => {
  const titleEl = [...document.querySelectorAll('main *')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Track D Song');
  let row = titleEl;
  while (row && ![...row.querySelectorAll('button')].some((b) => b.textContent.trim() === 'BOOST')) row = row.parentElement;
  const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent.trim() === 'BOOST');
  if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true;
})()`);
t.ok('D: its row BOOST is pressed', rowBoost);
t.ok('D: the boost modal opens', await until(`!!(${DIALOG})?.querySelector('input')`, 15000));
const row = await sendBoost();
if (t.ok('the boost went out to the stand-in wallet', !!row?.length, await dialogText())) {
  t.ok('every leg pays D\'s artist only, never the curator', row.every((b) => b?.name === 'Artist D Node'), JSON.stringify(row.map((b) => b?.name)));
  t.equal('feedID and podcast name the playlist (where the listener was)', [...new Set(row.map((b) => `${b?.feedID}|${b?.podcast}`))], [`${PLAYLIST.id}|${PLAYLIST.title}`]);
  t.equal('remote_feed_guid and remote_item_guid name the track', [...new Set(row.map((b) => `${b?.remote_feed_guid}|${b?.remote_item_guid}`))], [`${ALBUM_D.podcastGuid}|${TRACKS.D.guid}`]);
}

// ---------------------------------------------------------------------------
section('6. Nothing left this machine');
// ---------------------------------------------------------------------------
// The read index (`/api/nostr/index`) is a read; the signing routes are not.
t.equal('no request to a signing route (site-sign, site-stamp, zap-receipt-sign)',
  nostrAsked.filter((p) => !p.startsWith('/api/nostr/index')), []);
const local = (s) => /^wss?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(s ?? '');
t.ok('every WebSocket that OPENED is local', opened.every(local), JSON.stringify([...new Set(opened)]));
t.ok('every EVENT frame went to the local relay', eventFrames.length > 0 && eventFrames.every((u) => u === `ws://127.0.0.1:${PORT}/`),
  JSON.stringify([...new Set(eventFrames)]));
t.ok('every event the relay got is this run\'s throwaway key', published.every((e) => e.pubkey === pk));
t.equal('no uncaught exception on the page', exceptions, []);

console.log(`\n${t.count - t.fails}/${t.count} checks passed.`);
relay.close?.();
await exit(t.fails ? 1 : 0);
