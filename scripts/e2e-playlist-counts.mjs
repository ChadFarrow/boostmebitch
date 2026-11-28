// The track count under every row of /playlists, driven in a real browser
// against a real production build and the REAL collections.
//
//   APP_URL=http://127.0.0.1:<port> npm run e2e:playlistcounts
//   npm run e2e:playlistcounts -- --headed
//
// Chad, 2026-11-28, of the live page: "In some of the playlist on this page,
// don't have the number of tracks listed, like most of them do." The page asked
// `/api/playlist` once per row and stopped at 12 of 25 rows (`MAX_COUNTED_ROWS`,
// deleted), because every one spent the 30-per-minute allowance that OPENING a
// playlist needs. Measured on the live site that day: 12 count requests, all for
// the first 12 rows of ChadF's feed; the 7 Community rows and the last 6 of
// ChadF's got none.
//
// What this pins, at 390 x 844 (CDP device emulation, mobile: true) and at
// 1280 x 900:
//   1. every playlist row the server can read prints "N tracks", and the
//      number is the opened list's own `total` (checked for six rows);
//   2. the page sends NO count request to `/api/playlist`, and at most one
//      `/api/playlist-counts` request per section batch;
//   3. after two reloads a playlist still opens (the old pass spent the
//      bucket the tap needs);
//   4. no horizontal overflow, every row at least 24 x 24, and the count is
//      not cut off by the row's ellipsis;
//   5. a batch the route refuses (a stubbed 429) costs its rows their count:
//      no row prints "0 tracks", and the other section keeps its counts;
//   6. the route itself: a 400 past `PLAYLIST_COUNT_MAX` and for a
//      `javascript:` URL, an absent key (never 0) for a feed it cannot read,
//      `no-store` on such an answer and a public cache on a complete one.
//
// Real data, so it needs the network and the Podcast Index key in .env.local
// (the collections resolve through `/api/publisher` and `/api/search`). It only
// GETs public feeds and our own routes; it signs and publishes nothing. A row
// whose feed this server cannot read (a playlist hosted on the deploy's store,
// with no store configured here) is reported, not failed: it shows no count
// because `/api/playlist` cannot open it either.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL || 'http://localhost:3000';
const HEADED = process.argv.includes('--headed');
const t = checker();

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run build && npm run start\`.`);

const GH = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/';
// The rows Chad named, plus a Community row: the opened list's `total` for each
// is the ground truth for its count.
const TRUTH_URLS = [
  `${GH}LT-music-playlist.xml`,
  `${GH}TFT-music-playlist.xml`,
  `${GH}OBSH-music-playlist.xml`,
  `${GH}Greatest-Hits-music-playlist.xml`,
  `${GH}HGH-hitsgiving-2026-playlist.xml`,
  'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml',
];

// ---- 6. the route, first: its answers decide what the page may show ---------
console.log('--- 6. /api/playlist-counts directly ---');
{
  const q = (urls) => `${APP}/api/playlist-counts?${urls.map((u) => `url=${encodeURIComponent(u)}`).join('&')}`;
  const many = Array.from({ length: 25 }, (_, i) => `${GH}p${i}.xml`);
  const r1 = await fetch(q(many));
  t.equal('25 URLs is a 400', r1.status, 400);
  const r2 = await fetch(q([`${GH}LT-music-playlist.xml`, 'javascript:alert(1)']));
  t.equal('a javascript: URL is a 400', r2.status, 400);
  const r3 = await fetch(`${APP}/api/playlist-counts`);
  t.equal('no URL is a 400', r3.status, 400);
  const dead = 'https://example.invalid/not-a-feed.xml';
  const r4 = await fetch(q([`${GH}OBSH-music-playlist.xml`, dead]));
  const b4 = await r4.json().catch(() => ({}));
  t.equal('a readable and an unreadable feed: 200', r4.status, 200);
  t.ok('the readable feed has a number', Number.isInteger(b4.counts?.[`${GH}OBSH-music-playlist.xml`]), JSON.stringify(b4));
  t.ok('the unreadable feed is ABSENT, never 0', b4.counts && !(dead in b4.counts), JSON.stringify(b4));
  t.equal('an answer with an absent key is no-store', r4.headers.get('cache-control'), 'no-store');
  const r5 = await fetch(q([`${GH}OBSH-music-playlist.xml`]));
  t.ok('a complete answer is publicly cached', /public/.test(r5.headers.get('cache-control') ?? ''), r5.headers.get('cache-control'));
}

// The ground truth, BEFORE the browser runs: the opened list's own `total`.
// Six `/api/playlist` requests, well inside its 30-a-minute bucket.
const truth = {};
const truthTitle = {};
for (const u of TRUTH_URLS) {
  const r = await fetch(`${APP}/api/playlist?url=${encodeURIComponent(u)}&offset=5000&limit=1`).catch(() => null);
  const b = r?.ok ? await r.json().catch(() => null) : null;
  if (typeof b?.total === 'number') { truth[u] = b.total; truthTitle[u] = b.podcast?.title; }
}
t.equal('the six ground-truth totals were read', Object.keys(truth).length, TRUTH_URLS.length);

const { page } = await launchChrome({ name: 'playlist-counts', args: ['--disable-gpu'], headed: HEADED });
const { send, js, until, on } = page;

const reqs = [];
on((m) => {
  if (m.method !== 'Network.requestWillBeSent') return;
  const u = new URL(m.params.request.url);
  if (u.pathname === '/api/playlist' || u.pathname === '/api/playlist-counts') {
    reqs.push({ path: u.pathname, urls: u.searchParams.getAll('url'), offset: u.searchParams.get('offset') });
  }
});
await send('Network.enable');
// A fresh cache per load, so a reload really asks the server again.
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.enable');

/** Every playlist row: its title, the count text it prints, its feed URL is not in the DOM, so key by title. */
const readRows = () => js(`(() => [...document.querySelectorAll('main section')].map((sec) => ({
  heading: sec.querySelector('h2')?.textContent.trim(),
  rows: [...sec.querySelectorAll('ul > li')].filter((li) => li.querySelector('[data-stamp="playlist"]')).map((li) => {
    const name = li.querySelector('button span.font-display');
    const btn = name?.closest('button') ?? li.querySelector('button');
    // The count's own element: the innermost one whose text ends "N track(s)".
    const countEl = [...btn.querySelectorAll('span, div')].reverse().find((e) => /\\d tracks?$/.test(e.textContent.trim()));
    const m = /([\\d,]+) tracks?/.exec(countEl?.textContent ?? '');
    const r = btn.getBoundingClientRect();
    // Cut = an ellipsis hides part of it, or it ends past the text column.
    const col = countEl?.parentElement?.closest('.min-w-0.flex-1');
    const cut = !!countEl && (countEl.scrollWidth > countEl.clientWidth + 1
      || (col && countEl.getBoundingClientRect().right > col.getBoundingClientRect().right + 1));
    return {
      title: name?.textContent.trim() ?? '',
      count: m ? Number(m[1].replace(/,/g, '')) : null,
      cut,
      w: Math.round(r.width), h: Math.round(r.height),
    };
  }),
})))()`);

const settled = () => until(`(() => {
  const secs = [...document.querySelectorAll('main section')];
  return secs.length >= 2 && !document.body.innerText.toLowerCase().includes('loading playlists');
})()`, 60000);

const MOBILE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false };

for (const [label, metrics] of [['390 x 844, mobile', MOBILE], ['1280 x 900', DESKTOP]]) {
  console.log(`--- 1-4. ${label} ---`);
  await send('Emulation.setDeviceMetricsOverride', metrics);
  reqs.length = 0;
  await send('Page.navigate', { url: `${APP}/playlists` });
  t.ok('both sections load', await settled());
  // The counts land after the rows paint.
  await until(`[...document.querySelectorAll('main section ul > li')].filter((li) => li.querySelector('[data-stamp="playlist"]')).every((li) => /\\d tracks?/.test(li.innerText))`, 30000);
  await wait(1500);
  const sections = await readRows();
  const rows = sections.flatMap((s) => s.rows);
  const missing = rows.filter((r) => r.count === null);
  console.log(`      ${rows.length} playlist rows; ${sections.map((s) => `${s.heading}: ${s.rows.length}`).join(', ')}`);
  for (const r of missing) console.log(`      no count: ${r.title}`);
  t.ok('more than 12 playlist rows (the old cap)', rows.length > 12, String(rows.length));
  // A row a hosted-playlist store would answer, on a server with no store: the
  // test rows ChadF's feed lists. Everything else must have its number.
  const storeRows = missing.filter((r) => /test playlist/i.test(r.title));
  t.equal('every playlist row prints a count (store-hosted test rows aside)', missing.length - storeRows.length, 0);
  t.ok('no row is cut so its count is hidden', rows.every((r) => !r.cut), JSON.stringify(rows.filter((r) => r.cut).map((r) => r.title)));
  t.ok('every row is at least 24 x 24', rows.every((r) => r.w >= 24 && r.h >= 24));
  t.equal('no horizontal overflow', await js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`), 0);
  const perRow = reqs.filter((r) => r.path === '/api/playlist');
  t.equal('no count request to /api/playlist', perRow.length, 0, JSON.stringify(perRow.slice(0, 3)));
  const batches = reqs.filter((r) => r.path === '/api/playlist-counts');
  t.ok('the counts came in a few batch requests', batches.length >= 1 && batches.length <= 4, String(batches.length));
  t.ok('every batch is sorted (one set, one query string)', batches.every((b) => JSON.stringify(b.urls) === JSON.stringify([...b.urls].sort())));
  console.log(`      ${batches.length} count request(s): ${batches.map((b) => b.urls.length).join(' + ')} URLs`);

  // 1. The numbers are the opened lists' own totals. Matched by title through
  // the ground truth's own channel title.
  const byTitle = Object.fromEntries(rows.map((r) => [r.title, r.count]));
  for (const u of TRUTH_URLS) {
    const title = truthTitle[u];
    t.equal(`"${title}" prints the opened list's total`, byTitle[title], truth[u]);
  }
}

// ---- 3. two reloads, then open a playlist ----------------------------------
console.log('--- 3. two reloads, then a tap ---');
for (let i = 0; i < 2; i++) {
  await send('Page.navigate', { url: `${APP}/playlists` });
  await settled();
  await wait(3000);
}
const opened = await js(`(() => {
  const li = [...document.querySelectorAll('main section ul > li')].find((x) => /Two for Tunestr/.test(x.innerText));
  li?.querySelector('button span.font-display')?.closest('button')?.click(); return !!li; })()`);
t.ok('a row is there to tap', opened);
t.ok('the playlist opens after two reloads', await until(`document.querySelector('main h2')?.textContent.includes('Two for Tunestr')`, 30000));
t.ok('its tracks load (no 429 from the page route)', await until(`document.querySelectorAll('main li').length > 3 && !/couldn.t load|try again/i.test(document.querySelector('main').innerText.slice(0, 2000))`, 30000));

// ---- 5. a refused batch costs only its rows their count --------------------
console.log('--- 5. one batch answered 429 ---');
await send('Emulation.setDeviceMetricsOverride', MOBILE);
let refused = 0;
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/playlist-counts*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  // Refuse the batch that holds ChadF's Greatest Hits; let the rest through.
  if (request.url.includes(encodeURIComponent('Greatest-Hits-music-playlist.xml'))) {
    refused++;
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 429,
      responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: 'rate limited' })).toString('base64'),
    });
  } else {
    await send('Fetch.continueRequest', { requestId });
  }
});
await send('Page.navigate', { url: `${APP}/playlists` });
await settled();
await wait(8000);
{
  const sections = await readRows();
  const rows = sections.flatMap((s) => s.rows);
  t.ok('the refused batch was asked for', refused >= 1, String(refused));
  t.ok('no row prints 0 tracks for a refused batch', !rows.some((r) => r.title.includes('Greatest Hits') && r.count === 0));
  t.equal('the refused row shows no count', rows.find((r) => r.title.includes('Greatest Hits'))?.count ?? null, null);
  // A section WITH rows: a signed-out "Your playlists" (#673) has none, and
  // `every` is true of an empty list.
  const other = sections.find((s) => s.rows.length > 0 && s.rows.every((r) => !r.title.includes('Greatest Hits')));
  t.ok('the other section keeps its counts', !!other && other.rows.some((r) => r.count !== null), JSON.stringify(other?.rows.slice(0, 3)));
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
