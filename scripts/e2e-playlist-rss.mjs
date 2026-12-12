// The playlist header's RSS control, driven in a real browser against a real
// production build.
//
//   npm run e2e:playlistrss                          # http://localhost:3000
//   APP_URL=http://127.0.0.1:<port> npm run e2e:playlistrss
//   npm run e2e:playlistrss -- --headed              # watch it
//
// Chad, 2026-11-25 on beta, and again 2026-11-28 on the live site of a
// Homegrown Hits playlist: "showing the RSS feed instead of it just being a
// copy RSS button". The header wrote the feed's address out under the title
// with its own COPY (`<FeedAddress>`, deleted), and the tile row held FAV and
// SHARE only. What this pins:
//
//   - NO playlist writes its feed address out anywhere on the page: no
//     `[data-feed-address]`, no element whose text holds the URL, no link to it;
//   - ONE RSS tile, right after SHARE, on every playlist medium and host — a
//     GitHub-hosted musicL list, a list this site hosts, and a third-party list
//     with no Podcast Index guid. Since Chad's trial of 2026-12-05 the tiles
//     are in the header's ⋯ menu (docs/ui.md, "Episode detail view"), so the
//     row read here is the menu's grid, and the header itself holds none;
//   - it copies exactly the feed URL, says COPIED, and wears the RSS mark, not
//     the share mark (two equal marks read as two SHARE buttons);
//   - SHARE copies this site's page of the playlist, never the feed: the guid
//     link, or `/?playlist=<feed url>` for a playlist with no guid (Chad,
//     2026-12-04), and the copied link is the address bar of the open page;
//   - a playlist with no feed URL, or a `javascript:` one, gets NO tile and no
//     empty cell; an album gets none;
//   - at 390 x 844 (CDP device emulation, mobile: true) and at 1280 x 900: no
//     horizontal overflow, every tile at least 24 x 24, the menu wholly on
//     screen — with a value block and a funding link too, the most tiles a
//     playlist has.
//
// Every `/api/*` request is answered at the browser from a canned body, so this
// needs no Podcast Index key, no database and no network. The clipboard is a
// stub that records what was written: headless Chrome refuses a real write
// without a user gesture it believes, which would flash COPY FAILED and prove
// nothing about the string.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL || 'http://localhost:3000';
const HEADED = process.argv.includes('--headed');

const t = checker();

const RSS_TILE = `button[title="Copy this playlist's RSS feed URL"]`;
const SHARE_TILE = `button[title="Copy link to this show"]`;

/** A minimal resolved track, so the list under the header is not empty. */
const track = (feedId, n) => ({
  id: 1000 + n, guid: `track-${feedId}-${n}`, podcastGuid: `album-${n}`, title: `Track ${n}`,
  enclosureUrl: `https://example.com/t${n}.mp3`, feedId, datePublished: 1700000000, duration: 200,
});

const VALUE = {
  type: 'lightning', method: 'keysend', suggested: '0.00000005',
  recipients: [{ name: 'Curator', type: 'node', address: '02' + '1'.repeat(64), split: 100 }],
};

/**
 * The playlists, each answered by `/api/playlist?url=<feedUrl>`. `want` is the
 * tile row's words in order; `rss` is the URL the RSS tile must copy, or null
 * for "no tile at all".
 */
const PLAYLISTS = [
  {
    key: 'github',
    feedUrl: 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/HGH-hitsgiving-2026-playlist.xml',
    podcast: { id: 8132371, podcastGuid: 'e2e-rss-0000-0000-0000-000000000001', title: 'Homegrown Hits - Hitsgiving 2026 (Episode 160)', author: 'ChadF', medium: 'musicl' },
    want: ['FAV', 'SHARE', 'RSS'],
  },
  {
    key: 'hosted',
    // A playlist this site hosts: the shape `communityFeedUrl` writes.
    feedUrl: 'https://www.boostmebitch.com/feeds/playlists/11111111-2222-4333-8444-555555555555.xml',
    podcast: { id: -77, podcastGuid: 'e2e-rss-0000-0000-0000-000000000002', title: 'A Listener Playlist', author: 'Someone', medium: 'musicL', isPreview: true },
    want: ['FAV', 'SHARE', 'RSS'],
  },
  {
    key: 'thirdparty',
    // v4vmusic: no Podcast Index guid, so the heart is the device-only
    // favorite (`bmb:devfavs`, lib/device-favorites.ts; Chad, 2026-11-29), and
    // SHARE copies this site's page by FEED URL, `/?playlist=<feed url>` (Chad,
    // 2026-12-04: "these v4vmusic playlist need a share link for them on bmb
    // with a bmb link"). Until then this row was FAV / RSS.
    feedUrl: 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml',
    podcast: { id: -78, title: 'Christmas', author: 'Sir Libre', medium: 'musicL', isPreview: true },
    want: ['FAV', 'SHARE', 'RSS'],
  },
  {
    key: 'valuefunding',
    // The widest row a playlist has: a value block (BOOST above, STREAM in the
    // row) and a funding link (SUPPORT).
    feedUrl: 'https://example.com/value-playlist.xml',
    podcast: {
      id: 8133000, podcastGuid: 'e2e-rss-0000-0000-0000-000000000003', title: 'A Paid Playlist', author: 'ChadF', medium: 'musicL',
      value: VALUE, funding: [{ url: 'https://example.com/support', message: 'Support' }],
    },
    want: ['FAV', 'SHARE', 'RSS', 'SUPPORT', 'STREAM'],
  },
  {
    key: 'nourl',
    // The record names no feed URL: nothing to copy, so no tile and no cell.
    feedUrl: 'https://example.com/no-url-playlist.xml',
    podcast: { id: 8133001, podcastGuid: 'e2e-rss-0000-0000-0000-000000000004', title: 'No Address Playlist', author: 'ChadF', medium: 'musicL' },
    omitUrl: true,
    want: ['FAV', 'SHARE'],
  },
  {
    key: 'jsurl',
    // A `javascript:` address must never reach the clipboard or an href.
    feedUrl: 'https://example.com/js-url-playlist.xml',
    podcast: { id: 8133002, podcastGuid: 'e2e-rss-0000-0000-0000-000000000005', title: 'Bad Address Playlist', author: 'ChadF', medium: 'musicL' },
    urlOverride: 'javascript:alert(1)',
    want: ['FAV', 'SHARE'],
  },
];
for (const p of PLAYLISTS) {
  if (p.omitUrl) continue;
  p.podcast.url = p.urlOverride ?? p.feedUrl;
}

// An album: no RSS tile, whatever its feed is.
const ALBUM_GUID = 'e2e-rss-album-0000-0000-000000000009';
const ALBUM = {
  id: 9100, podcastGuid: ALBUM_GUID, title: 'An Album', author: 'An Artist', medium: 'music',
  url: 'https://example.com/album.xml',
};

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run build && npm run start\`.`);

const { page } = await launchChrome({ name: 'playlist-rss', args: ['--disable-gpu'], headed: HEADED });
const { send, js, until } = page;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
function answer(pathname, search) {
  const q = new URLSearchParams(search);
  if (pathname === '/api/playlist') {
    const p = PLAYLISTS.find((x) => x.feedUrl === q.get('url') || (x.podcast.url && x.podcast.url === q.get('url')));
    if (!p) return { status: 404, body: { error: 'not found' } };
    return {
      status: 200,
      body: {
        podcast: p.podcast, episodes: [track(p.podcast.id, 0), track(p.podcast.id, 1)], total: 2, offset: 0,
        nextOffset: null, notFound: 0, couldNotAsk: 0, sourceShow: null,
      },
    };
  }
  if (pathname === '/api/by-guid' && q.get('guid') === ALBUM_GUID) return { status: 200, body: { podcast: ALBUM } };
  if (pathname === '/api/by-guid') {
    const p = PLAYLISTS.find((x) => x.podcast.podcastGuid === q.get('guid'));
    return p ? { status: 200, body: { podcast: p.podcast } } : { status: 404, body: { error: 'not found' } };
  }
  if (pathname === '/api/feed' && q.get('id') === String(ALBUM.id)) {
    return { status: 200, body: { podcast: ALBUM, episodes: [track(ALBUM.id, 0), track(ALBUM.id, 1)] } };
  }
  // A record with no usable feed URL cannot reach `/api/playlist` for its rows,
  // so the list falls back to the feed by id: answer it, so the header renders
  // and the row can be read.
  if (pathname === '/api/feed') {
    const p = PLAYLISTS.find((x) => String(x.podcast.id) === q.get('id'));
    if (p) return { status: 200, body: { podcast: p.podcast, episodes: [track(p.podcast.id, 0), track(p.podcast.id, 1)] } };
  }
  if (pathname === '/api/live-shows') return { status: 200, body: { items: [], unverifiedFeeds: 0, truncated: false } };
  return { status: 200, body: {} };
}

// The clipboard stub, before any page script runs.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const clip = {
      writeText: (s) => { window.__copied = String(s); return Promise.resolve(); },
      readText: () => Promise.resolve(window.__copied ?? ''),
    };
    try { Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true }); } catch {}
  })();`,
});
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const { status, body } = answer(u.pathname, u.search);
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: b64(body),
  });
});
await send('Page.enable');

const MOBILE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false };

const SHOW_MORE = 'button[aria-label="More for this show"]';

/** Open the header's ⋯ and wait for its menu. */
const openShowMenu = async () => {
  await js(`(() => { const b = document.querySelector(${JSON.stringify(SHOW_MORE)}); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return 1; })()`);
  return until(`!!document.querySelector('[role="menu"] .tile')`, 5000);
};

/** The tiles: the ⋯ menu's grid, read cell by cell, and the panel's box. */
const readRow = () => js(`(() => {
  const menu = document.querySelector('[role="menu"]');
  const grid = menu && [...menu.querySelectorAll('div.grid')].find((g) => g.querySelector('.tile'));
  if (!grid) return { cells: [], panel: null };
  const cells = [...grid.children].map((c) => {
    const r = c.getBoundingClientRect();
    return { word: c.innerText.trim().split(/\\s+/).pop(), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) };
  });
  const b = menu.getBoundingClientRect();
  const panel = { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom), vw: innerWidth, vh: innerHeight };
  return { cells, panel };
})()`);

/** Tiles left in the header itself: none, since the 2026-12-05 trial. */
const headerTiles = () => js(`(() => { const h = document.querySelector('main h2')?.closest('header'); return h ? [...h.querySelectorAll('.tile')].map((x) => x.innerText.trim()) : null; })()`);

const addressWrittenOut = (url) => js(`(() => {
  const u = ${JSON.stringify(url)};
  if (document.querySelector('[data-feed-address]')) return 'data-feed-address';
  if ([...document.querySelectorAll('a[href]')].some((a) => a.getAttribute('href') === u)) return 'a link to the feed';
  if (document.body.innerText.includes(u)) return 'the URL as text';
  return '';
})()`);

const overflow = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);

async function openPlaylist(p) {
  // A record whose own URL is missing or not http(s) cannot be opened by
  // `?playlist=<url>` (that is the point of it); it opens by guid.
  const link = p.omitUrl || p.urlOverride
    ? `?playlist=${encodeURIComponent(p.podcast.podcastGuid)}`
    : `?playlist=${encodeURIComponent(p.feedUrl)}`;
  await send('Page.navigate', { url: `${APP}/${link}` });
  return until(`(() => { const h = document.querySelector('main h2'); return !!h && h.textContent.includes(${JSON.stringify(p.podcast.title)}); })()`, 30000);
}

for (const [label, metrics] of [['390 x 844, mobile', MOBILE], ['1280 x 900', DESKTOP]]) {
  console.log(`--- ${label} ---`);
  await send('Emulation.setDeviceMetricsOverride', metrics);
  for (const p of PLAYLISTS) {
    console.log(`  [${p.key}] ${p.podcast.title}`);
    if (!t.ok(`${p.key}: the playlist opens`, await openPlaylist(p))) continue;
    // Let the late tiles (the heart, STREAM) settle before the row is read.
    await wait(1500);
    t.equal(`${p.key}: the header holds no tile`, await headerTiles(), []);
    t.ok(`${p.key}: the header's ⋯ opens its menu`, await openShowMenu());
    await wait(300);
    const row = await readRow();
    const words = row.cells.map((c) => c.word);
    t.equal(`${p.key}: the row is ${p.want.join(' / ')}`, words, p.want);
    t.ok(`${p.key}: no empty cell in the row`, row.cells.every((c) => c.w > 0 && c.h > 0 && c.word), JSON.stringify(row.cells));
    t.ok(`${p.key}: every tile is at least 24 x 24`, row.cells.every((c) => c.w >= 24 && c.h >= 24), JSON.stringify(row.cells));
    t.ok(`${p.key}: the menu is wholly on screen`, !!row.panel && row.panel.left >= 0 && row.panel.top >= 0 && row.panel.right <= row.panel.vw && row.panel.bottom <= row.panel.vh, JSON.stringify(row.panel));
    t.equal(`${p.key}: no horizontal overflow`, await overflow(), 0);
    t.equal(`${p.key}: the feed address is not written out`, await addressWrittenOut(p.feedUrl), '');
    t.equal(`${p.key}: exactly one RSS control`, await js(`document.querySelectorAll(${JSON.stringify(RSS_TILE)}).length`), p.want.includes('RSS') ? 1 : 0);
    if (!p.want.includes('RSS')) {
      t.ok(`${p.key}: no javascript: string reached the page`, await js(`![...document.querySelectorAll('[href]')].some((a) => /^javascript:/i.test(a.getAttribute('href')))`));
      continue;
    }
    // RSS sits right after SHARE; where there is no SHARE, right after the
    // heart (a not-in-PI playlist's device-only FAV), or first.
    const at = words.indexOf('RSS');
    const before = words.includes('SHARE') ? 'SHARE' : words.includes('FAV') ? 'FAV' : null;
    t.ok(`${p.key}: RSS follows ${before ?? 'nothing'}`, before ? words[at - 1] === before : at === 0, JSON.stringify(words));
    t.ok(`${p.key}: the RSS tile wears its own mark, not the share mark`, await js(`(() => {
      const rss = document.querySelector(${JSON.stringify(RSS_TILE)})?.querySelector('svg')?.innerHTML;
      const share = [...document.querySelectorAll('[role="menu"] .tile')].find((x) => /SHARE/.test(x.textContent))?.querySelector('svg')?.innerHTML;
      return !!rss && rss !== share; })()`));
    await js(`window.__copied = undefined; document.querySelector(${JSON.stringify(RSS_TILE)}).click(); 1`);
    await until(`window.__copied !== undefined`, 3000);
    t.equal(`${p.key}: RSS copies the feed URL`, await js(`window.__copied ?? null`), p.feedUrl);
    t.ok(`${p.key}: the tile says COPIED`, await until(`document.querySelector(${JSON.stringify(RSS_TILE)})?.innerText.includes('COPIED')`, 3000));
    // SHARE: this site's page, by guid, else by feed URL — and the very address
    // the open page shows, so a copy and a copied address bar are one link.
    if (!p.want.includes('SHARE')) continue;
    const share = new URL('/', APP);
    share.searchParams.set('playlist', p.podcast.podcastGuid ?? p.feedUrl);
    await js(`window.__copied = undefined; document.querySelector(${JSON.stringify(SHARE_TILE)}).click(); 1`);
    await until(`window.__copied !== undefined`, 3000);
    const copied = await js(`window.__copied ?? null`);
    t.equal(`${p.key}: SHARE copies this site's page of the playlist`, copied, share.toString());
    t.equal(`${p.key}: ...which is the open page's address`, await js(`location.href`), copied);
  }

  console.log('  [album]');
  await send('Page.navigate', { url: `${APP}/?album=${ALBUM_GUID}` });
  if (t.ok('album: the album opens', await until(`document.querySelector('main h2')?.textContent.includes('An Album')`, 30000))) {
    await wait(1500);
    t.equal('album: no RSS tile', await js(`document.querySelectorAll(${JSON.stringify(RSS_TILE)}).length`), 0);
    t.equal('album: no horizontal overflow', await overflow(), 0);
  }
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
