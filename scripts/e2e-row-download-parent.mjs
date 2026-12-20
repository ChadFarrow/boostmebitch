// A track downloaded from a PLAYLIST keeps its OWN feed, from every control
// that downloads it — never the playlist's guid, title, cover or medium.
//
//   npm run dev                                       # in another terminal
//   npm run e2e:rowdlparent                           # add --headed to watch
//   APP_URL=http://127.0.0.1:4071 npm run e2e:rowdlparent
//
// THE BUG (found by the agent that built DOWNLOAD PLAYLIST, #882). A row's
// own DOWNLOAD — the `⋯` menu's tile, and the fullscreen player's — handed
// `download()` the list's show, which on a playlist page is the PLAYLIST.
// `parentFeed` fell back to that show's guid for a track that names none of
// its own, and then called the playlist its parent: the record took the
// playlist's guid as `feedGuid`, its title, its cover and `musicl` as the
// track's own. #882's playlist button already passed no show; the row and the
// fullscreen tile did not.
//
// WHAT THAT COSTS, MEASURED ON PRODUCTION 2026-12-10. `/downloads` rebuilds
// the episode with `podcastGuid: record.feedGuid`, and the player asks
// `/api/item-value` with that guid. Asked with a playlist's guid (Lightning
// Thrashes 001–060, 287e27fa-…) for one of its tracks, the route answers
// `{ read: true, value: null }` — it reads the playlist, and a list feed's
// channel block is the curator's and never stands in — so BOOST says "Episode
// has no value block" and the ARTIST cannot be paid from `/downloads`. Asked
// with the track's own album guid, it answers the artist's three recipients.
// The curator is not paid either way; the artist is the one who loses.
//
// THE FIXTURE. Every `/api/*` request is answered here, and the enclosures on
// `media.e2e.invalid` with a silent WAV, so this needs no Podcast Index key and
// sends nothing anywhere. No wallet is connected and SEND is never pressed:
// the boost modal is opened only to read who it would pay.
//
//   A  no `podcastGuid`, its own Podcast Index feed id   — the ⋯ menu's tile
//   B  its album's `podcastGuid`, the PLAYLIST's feed id — the ⋯ menu's tile,
//      the shape of a playlist-database row; it must keep its album, as before
//   C  no `podcastGuid`, its own feed id                 — the fullscreen tile
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const HEADED = process.argv.includes('--headed');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);

/** 20 s of 8 kHz mono 16-bit silence, so a played track does not end mid-test. */
const WAV = (() => {
  const n = 8000 * 20;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
})();

const FEED_URL = 'https://playlists.e2e.invalid/curator-playlist.xml';
const value = (name, address) => ({
  type: 'lightning', method: 'keysend', suggested: '0.00000005',
  recipients: [{ name, type: 'node', address, split: 100 }],
});
const PLAYLIST = {
  id: 7072339,
  podcastGuid: 'e2e-rowdl-playlist-0000-000000000001',
  title: 'E2E Curator Playlist',
  author: 'A Curator',
  medium: 'musicl',
  url: FEED_URL,
  image: 'https://art.e2e.invalid/curator.jpg',
  artwork: 'https://art.e2e.invalid/curator.jpg',
  value: value('Curator Node', '02' + 'c'.repeat(64)),
};
const ARTIST = {
  A: value('Artist A Node', '02' + 'a'.repeat(64)),
  B: value('Artist B Node', '02' + 'b'.repeat(64)),
  C: value('Artist C Node', '02' + 'd'.repeat(64)),
};
const track = (L, over) => ({
  guid: `e2e-rowdl-track-${L}`,
  title: `Track ${L} Song`,
  enclosureUrl: `https://media.e2e.invalid/${L}.wav`,
  enclosureType: 'audio/wav',
  enclosureLength: WAV.length,
  duration: 20,
  datePublished: 1700000000,
  ...over,
});
const TRACKS = {
  A: track('A', { id: 5100001, feedId: 6000001 }),
  B: track('B', { id: -1234567, feedId: PLAYLIST.id, podcastGuid: 'e2e-rowdl-album-B' }),
  C: track('C', { id: 5100003, feedId: 6000003 }),
};
const OWN_FEED_ID = { A: 6000001, C: 6000003 };

/** Every `/api/item-value` request, as the player sent it. */
const itemValueAsks = [];
const exceptions = [];

const { page } = await launchChrome({ name: 'rowdl-parent', headed: HEADED, autoplay: true });
const { send, js, on, until } = page;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');

function answer(pathname, q) {
  if (pathname === '/api/playlist' && q.get('url') === FEED_URL) {
    return {
      status: 200,
      body: {
        podcast: PLAYLIST, episodes: [TRACKS.A, TRACKS.B, TRACKS.C], total: 3, offset: 0,
        nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null,
      },
    };
  }
  if (pathname === '/api/item-value') {
    const ask = { itemGuid: q.get('itemGuid'), feedGuid: q.get('feedGuid'), feedId: q.get('feedId') };
    itemValueAsks.push(ask);
    // What production answers: the playlist's own document lists no `<item>`,
    // and its channel block is the curator's, so a track asked under the
    // playlist's guid has nobody to pay.
    if (ask.feedGuid === PLAYLIST.podcastGuid) return { status: 200, body: { read: true, value: null, valueTimeSplits: [] } };
    const L = Object.keys(TRACKS).find((k) => TRACKS[k].guid === ask.itemGuid);
    const own = L && (
      (ask.feedGuid && ask.feedGuid === TRACKS[L].podcastGuid)
      || (!ask.feedGuid && ask.feedId && Number(ask.feedId) === OWN_FEED_ID[L])
    );
    if (own) return { status: 200, body: { read: true, value: ARTIST[L], valueTimeSplits: [] } };
    return { status: 404, body: { error: 'not found' } };
  }
  if (pathname === '/api/live-shows') return { status: 200, body: { items: [], unverifiedFeeds: 0, truncated: false } };
  return { status: 200, body: {} };
}

await send('Runtime.enable');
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
    const { status, body } = answer(u.pathname, u.searchParams);
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: b64(body),
    });
  } catch {
    // The tab navigated away mid-request; nothing is waiting for the answer.
  }
});
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

/** Every download record, by track letter. */
const records = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve({}); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => {
      const out = {};
      for (const r of all.result) {
        const L = (r.itemGuid || '').replace('e2e-rowdl-track-', '');
        out[L] = { feedGuid: r.feedGuid ?? null, feedId: r.feedId ?? null, episodeId: r.episodeId ?? null,
          feedTitle: r.feedTitle ?? null, feedImage: r.feedImage ?? null, feedMedium: r.feedMedium ?? null };
      }
      resolve(out);
    };
    all.onerror = () => resolve(null);
  };
})`);
const stored = (L) => `new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(false);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve(false); return; }
    const g = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    g.onsuccess = () => resolve(g.result.some((r) => r.itemGuid === 'e2e-rowdl-track-${L}'));
    g.onerror = () => resolve(false);
  };
})`;
const click = (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);

/** What the record must say: its own feed, or no feed — never the playlist's. */
function checkRecord(L, rec, want) {
  if (!t.ok(`${L}: a record was written`, !!rec)) return;
  t.ok(`${L}: feedGuid is not the playlist's guid`, rec.feedGuid !== PLAYLIST.podcastGuid, `feedGuid ${rec.feedGuid}`);
  t.equal(`${L}: feedGuid is ${want.feedGuid ?? 'absent'}`, rec.feedGuid, want.feedGuid);
  t.ok(`${L}: feedTitle is not the playlist's title`, rec.feedTitle !== PLAYLIST.title, `feedTitle ${rec.feedTitle}`);
  t.ok(`${L}: feedImage is not the playlist's cover`, rec.feedImage !== PLAYLIST.image, `feedImage ${rec.feedImage}`);
  t.equal(`${L}: feedMedium is unknown, not the playlist's musicl`, rec.feedMedium, null);
  // Its OWN feed id: B's row carries the PLAYLIST's (the playlist-database
  // shape), which is never the id of what a list lists, so B keeps none
  // (`ownFeedId`, `npm run e2e:playlisttrackids`).
  t.equal(`${L}: feedId is ${want.feedId ?? 'absent'}, never the playlist's`, rec.feedId, want.feedId ?? null);
  t.equal(`${L}: episodeId is the one the row was listed under`, rec.episodeId, TRACKS[L].id);
}

// ---------------------------------------------------------------------------
section('1. The ⋯ menu\'s DOWNLOAD on a playlist row, at 390 px');
// ---------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/?playlist=${encodeURIComponent(FEED_URL)}` });
const opened = await until(`(() => { const h = document.querySelector('main h2'); return !!h && h.textContent.includes(${JSON.stringify(PLAYLIST.title)}) && document.body.innerText.includes('Track C Song'); })()`, 60000);
if (!t.ok('the playlist opens with its three rows', opened)) await exit(1);

for (const L of ['A', 'B']) {
  const title = TRACKS[L].title;
  t.ok(`${L}: the row's ⋯ menu opens`, await click(`button[aria-label="More actions for ${title}"]`)
    && await until(`!!document.querySelector('[role="menu"] button[aria-label^="Download ${title} "]')`, 5000));
  t.ok(`${L}: its DOWNLOAD tile is pressed`, await click(`[role="menu"] button[aria-label^="Download ${title} "]`));
  t.ok(`${L}: the download is stored`, await until(stored(L), 20000));
}
const fromMenu = await records();
checkRecord('A', fromMenu?.A, { feedGuid: null, feedId: TRACKS.A.feedId });
// The must-still-work half: a track that names its album keeps it, and the
// playlist's facts stay off it, exactly as before.
checkRecord('B', fromMenu?.B, { feedGuid: TRACKS.B.podcastGuid, feedId: null });

// ---------------------------------------------------------------------------
section('2. The fullscreen player\'s DOWNLOAD, for a track played from the playlist');
// ---------------------------------------------------------------------------
const playedC = await js(`(() => {
  const titleEl = [...document.querySelectorAll('main *')].find((el) => el.children.length === 0 && el.textContent.trim() === 'Track C Song');
  let row = titleEl;
  while (row && !row.querySelector?.('button[title="Play"]')) row = row.parentElement;
  const btn = row?.querySelector('button[title="Play"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
t.ok('C: its row plays', playedC && await until(`!!document.querySelector('button[aria-label="Open fullscreen player: Track C Song"]')`, 15000));
// Below lg: the fullscreen tiles are in the sheet's own ⋯ menu.
t.ok('C: the fullscreen player opens', await click('button[aria-label="Open fullscreen player: Track C Song"]')
  && await until(`!!document.querySelector('button[aria-label="More actions for this episode"]')`, 10000));
t.ok('C: its ⋯ menu opens', await click('button[aria-label="More actions for this episode"]')
  && await until(`!!document.querySelector('button[aria-label^="Download Track C Song "]')`, 10000));
t.ok('C: its DOWNLOAD tile is pressed', await click('button[aria-label^="Download Track C Song "]'));
t.ok('C: the download is stored', await until(stored('C'), 20000));
checkRecord('C', (await records())?.C, { feedGuid: null, feedId: TRACKS.C.feedId });

// ---------------------------------------------------------------------------
section('3. /downloads: the track is not filed under the playlist, and BOOST pays its artist');
// ---------------------------------------------------------------------------
await click('button[aria-label="Close fullscreen player"]');
await send('Page.navigate', { url: `${APP}/downloads` });
// B is a plain row whatever the code does with A and C (its own album, one
// download), so its row is the sign the page has read the library.
t.ok('/downloads lists the downloads', await until(`!!document.querySelector('button[aria-label="Play Track B Song"]')`, 30000));
t.ok('no entry on /downloads is named after the playlist',
  await js(`!document.querySelector('main')?.innerText.includes(${JSON.stringify(PLAYLIST.title)})`),
  await js(`document.querySelector('main')?.innerText.slice(0, 400)`));
// A group of the old code holds A and C closed; open it so the play check below
// still runs against the old code and says what it would pay.
if (!(await js(`!!document.querySelector('button[aria-label="Play Track A Song"]')`))) {
  await js(`[...document.querySelectorAll('main button[aria-controls][aria-expanded="false"]')].forEach((b) => b.click()); 1`);
  await until(`!!document.querySelector('button[aria-label="Play Track A Song"]')`, 5000);
}
const asksBefore = itemValueAsks.length;
t.ok('A: plays from its row', await click('button[aria-label="Play Track A Song"]'));
t.ok('A: the player asks who A pays', await until(`!!document.querySelector('button[aria-label="Open fullscreen player: Track A Song"]')`, 15000)
  && await (async () => { for (let i = 0; i < 40; i++) { if (itemValueAsks.slice(asksBefore).some((a) => a.itemGuid === TRACKS.A.guid)) return true; await wait(250); } return false; })());
const asksA = itemValueAsks.slice(asksBefore).filter((a) => a.itemGuid === TRACKS.A.guid);
t.ok('A: never asked under the playlist\'s guid', asksA.every((a) => a.feedGuid !== PLAYLIST.podcastGuid), JSON.stringify(asksA));
t.ok('A: asked under its own feed', asksA.some((a) => !a.feedGuid && Number(a.feedId) === OWN_FEED_ID.A), JSON.stringify(asksA));
// The player's BOOST names its state in its title (`boostButtonTitle`): the
// mini bar's and the fullscreen sheet's read the same `current`.
const boostTitle = `[...document.querySelectorAll('button[title]')].map((b) => b.title).find((x) => /value block|Send a boost/.test(x)) ?? null`;
t.ok('A: BOOST is offered', await until(`(${boostTitle}) === 'Send a boost'`, 10000), `BOOST title: ${await js(boostTitle)}`);
if (await js(`(${boostTitle}) === 'Send a boost'`)) {
  await js(`[...document.querySelectorAll('button[title="Send a boost"]')][0].click(); 1`);
  // The split shows once there is an amount. No wallet is connected (the modal
  // says NO WALLET) and SEND is never pressed, so nothing can be paid.
  // On ui-batch the wallet sheet opens over the modal when there is none
  // (`use-wallet-first`), so the modal's NO WALLET button is read off the page.
  t.ok('A: the boost modal opens with no wallet', await until(`document.body.innerText.includes('NO WALLET')`, 10000));
  await js(`(() => {
    const input = [...document.querySelectorAll('[role="dialog"] input')].find((i) => i.inputMode === 'numeric' || i.type === 'number');
    if (!input) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(input, '100');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const shown = await until(`document.body.innerText.includes('Artist A Node')`, 10000);
  t.ok('A: the boost would pay A\'s artist', shown,
    await js(`([...document.querySelectorAll('[role="dialog"]')].pop()?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 600)`));
  t.ok('A: the boost would not pay the curator', !(await js(`document.body.innerText.includes('Curator Node')`)));
}

t.equal('no uncaught exception on the page', exceptions, []);
console.log(`\n${t.count - t.fails}/${t.count} checks passed.`);
await exit(t.fails ? 1 : 0);
