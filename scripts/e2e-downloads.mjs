// Drives the REAL downloads storage layer in a real browser.
//
//   npm run build && npm start          # in another terminal
//   npm run e2e:downloads
//
// WHY THIS IS AN E2E AND NOT A `check:*`. `check:downloads` pins the three pure
// decisions in `lib/downloads/download-rules.ts`, and that is all a check script
// can reach: `download-manager.ts` imports `../util`, so plain Node will not
// load it. Everything below is wiring — whether the database is really created
// with the schema the code believes it has, whether the cache buckets are
// writable under their exact names, whether a stored blob comes back as
// playable bytes, and whether an evicted download is distinguishable from one
// that was never taken. None of that is visible from a unit test, and all of it
// is on-disk state that outlives the tab.
//
// THE ASSERTIONS GO THROUGH THE BROWSER'S OWN APIs, NOT THE APP'S. That is
// deliberate and it is the same rule as "build a fixture from the WIRE": this
// file opens `BmbDownloadsDB` and `bmb-downloads-v1` by name, exactly as a
// future reader of that storage would. If someone renames one, the app keeps
// working against fresh empty storage and every listener's library silently
// disappears — a round trip through the app's own helpers could not see that,
// because it would rename both sides at once.
//
// E2E_DOWNLOADS_FULL=1 adds sections 5-7: a real episode downloaded to
// completion, played from local bytes, then evicted behind the app's back. That
// is the crown-jewel path and it is opt-in because it pulls ~160 MB from a real
// host — which would be a rude default for a feature whose whole purpose is
// that bandwidth is scarce. Run it before shipping anything under lib/downloads.
//
// The browser comes from scripts/cdp.mjs: CHROME_PATH, else the usual install
// paths. It gets a free debug port and a fresh profile per run, is muted, and is
// closed on any exit — which is what retired this file's own busy-port guard:
// a Chrome left over from an earlier run used to hold the fixed port and the
// profile, so the new one exited and the assertions quietly attached to the OLD
// browser's storage. Nothing can attach to a port this run did not choose.
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { storedFiles } from './dl-storage.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm start\` (after \`npm run build\`) in another terminal.`);

const { page } = await launchChrome({ name: 'downloads', args: ['--window-size=1200,900'] });
const { send, js } = page;
const tab1 = page; // section 8 has a `page` of its own
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push(m.params.exceptionDetails?.exception?.description ?? JSON.stringify(m.params.exceptionDetails));
  }
});

const t = checker();
const check = (label, actual, expected) => t.equal(label, actual, expected);
const section = (n) => console.log(`\n${n}`);

// A LOAD ENDS AT ITS SIGN, NOT AFTER A FIXED SLEEP. Each load slept 4 to 9 s, and the sign was
// there after 1 to 3. The check after it stays as it was, so a sign that never comes is a red
// check, after the 20 s here. A wait that proves that something does NOT happen stays a sleep.
const loaded = (tab, sign, ms = 20000) => tab.until(`document.readyState === 'complete' && (${sign})`, ms, 100);
/** The worker claims the page as the last step of `activate`: its install and its cleanup are over. */
const WORKER = `!!navigator.serviceWorker.controller`;
/** /downloads has read its database, and there is nothing in it. */
const EMPTY = `document.querySelector('h1')?.nextElementSibling?.textContent?.trim() === 'Nothing downloaded yet'`;
/** The app is mounted and knows that it is offline. */
const OFFLINE_DOCK = `!!document.querySelector('nav[aria-label="Main"] a[href="/podcasts/saved"]')`;
const rowPlays = (title) => `!!document.querySelector('button[aria-label="Play ${title}"]')`;

await send('Page.enable'); await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/` });
await loaded(tab1, `indexedDB.databases().then((l) => l.some((d) => d.name === 'BmbDownloadsDB'))`);

// ---------------------------------------------------------------------------
section('1. The app itself creates the database, before anything is downloaded');
// ---------------------------------------------------------------------------
{
  // `<Player>` returns null until an episode is selected, but its hooks run
  // regardless — which is what puts the hydrate effect ahead of the first tap.
  // If this fails, that effect stopped running, and `localKeyFor` will answer
  // `undefined` on the first play of every session: an IndexedDB read in front
  // of `el.src`, which is what the synchronous path exists to avoid.
  const schema = await js(`
    new Promise((resolve) => {
      const req = indexedDB.open('BmbDownloadsDB');
      req.onsuccess = () => {
        const db = req.result;
        const names = [...db.objectStoreNames];
        const indexes = names.includes('downloads')
          ? [...db.transaction('downloads','readonly').objectStore('downloads').indexNames]
          : null;
        const keyPath = names.includes('downloads')
          ? db.transaction('downloads','readonly').objectStore('downloads').keyPath
          : null;
        resolve({ version: db.version, names, indexes, keyPath });
      };
      req.onerror = () => resolve({ error: String(req.error) });
    })
  `);
  check('created at v1, one store keyed by \`key\`, no indexes', schema,
    { version: 1, names: ['downloads'], indexes: [], keyPath: 'key' });
  check('no uncaught exceptions on boot', exceptions, []);
}

// ---------------------------------------------------------------------------
section('2. A stored download round-trips as PLAYABLE bytes');
// ---------------------------------------------------------------------------
{
  // The bytes go in under the Cache API bucket name the shipping code uses, and
  // come back out as a blob URL — which is the whole contract the player
  // depends on. A `Response` that stores but reads back empty (an opaque
  // cross-origin one, for instance) would pass a naive "is it in the cache"
  // test and fail here.
  const out = await js(`
    (async () => {
      const KEY = 'https://example.invalid/ep.mp3';
      const cache = await caches.open('bmb-downloads-v1');
      const bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01, 0x02, 0x03]);
      await cache.put(KEY, new Response(new Blob([bytes], { type: 'audio/mpeg' }), { headers: { 'content-type': 'audio/mpeg' } }));
      const hit = await cache.match(KEY);
      const blob = await hit.blob();
      const url = URL.createObjectURL(blob);
      const readBack = new Uint8Array(await blob.arrayBuffer());
      URL.revokeObjectURL(url);
      return { size: blob.size, type: blob.type, isBlobUrl: url.startsWith('blob:'), first: readBack[0], last: readBack[7] };
    })()
  `);
  check('eight bytes, audio/mpeg, and a blob: URL', out,
    { size: 8, type: 'audio/mpeg', isBlobUrl: true, first: 255, last: 3 });
}

// ---------------------------------------------------------------------------
section('3. An EVICTED download is distinguishable from one never taken');
// ---------------------------------------------------------------------------
{
  // iOS drops an origin's bytes without touching IndexedDB, so this exact split
  // state — record present, bytes gone — is the ordinary one, not a corruption.
  // `resolveSource` reads the `null` and forgets the record so the player
  // streams. If `match` ever started answering something truthy for a missing
  // entry, that self-heal would never fire and playback would attach an empty
  // source instead.
  const out = await js(`
    (async () => {
      const KEY = 'https://example.invalid/ep.mp3';
      const cache = await caches.open('bmb-downloads-v1');
      await cache.delete(KEY);
      const hit = await cache.match(KEY);
      return { hit: hit === undefined ? 'undefined' : typeof hit };
    })()
  `);
  check('a deleted entry matches as undefined, not an empty response', out, { hit: 'undefined' });
}

// ---------------------------------------------------------------------------
section('4. Both cache buckets exist under their exact names');
// ---------------------------------------------------------------------------
{
  // Spelled out here rather than imported, so a rename in the shipping code
  // fails this test instead of silently renaming both sides at once.
  const buckets = await js(`
    (async () => {
      await caches.open('bmb-downloads-art-v1');
      await caches.open('bmb-downloads-doc-v1');
      return (await caches.keys()).filter(k => k.startsWith('bmb-downloads')).sort();
    })()
  `);
  check('all three buckets, under their exact names', buckets,
    ['bmb-downloads-art-v1', 'bmb-downloads-doc-v1', 'bmb-downloads-v1']);
}

// ---------------------------------------------------------------------------
// THE ROW'S DOWNLOAD IS IN ITS ⋯ MENU. Since #461 (Next UI, 2026-10-01) an
// episode row keeps only BOOST on the line; DOWNLOAD is a tile in the row's ⋯
// menu (`components/lists/episode-row-menu.tsx`), rendered only while that
// menu is OPEN, and the row says the state on its date line instead
// (`<DownloadMark>`: "✓ downloaded"). And a row no longer carries an `<h3>`:
// it is an `<li>` whose first button is Play (Pause while it plays), with the
// ⋯ trigger last — absent when the menu would be empty. Sections 5-7, 9 and
// 10 looked for an h3 row and a `Download` button on it, found neither, and
// failed 13 checks without a download ever starting — reading as a broken
// downloads feature.
const ROWS = `[...document.querySelectorAll('li')].filter((li) => li.querySelector('button[data-row-play][aria-label^="Play "], button[data-row-play][aria-label^="Pause "], button[aria-label^="More actions for "]'))`;
const ROW_MENU = (i) => `${ROWS}[${i}]?.querySelector('button[aria-label^="More actions for "]')`;
const OPEN_MENU = `document.querySelector('[role="menu"]')`;
// The idle tile's name; "Download of … failed" also starts with "Download ".
const MENU_DOWNLOAD = `[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')].find((b) => /to play without a connection/.test(b.getAttribute('aria-label')))`;
const DOWNLOADED_ROW = `${ROWS}.find((li) => /✓ downloaded/.test(li.textContent || ''))`;

/** Open row `i`'s ⋯ menu; false when the row has none (nothing to offer). */
async function openRowMenu(i) {
  if (await js(`!!${OPEN_MENU}`)) await closeRowMenu();
  const has = await js(`(() => { const b = ${ROW_MENU(i)}; if (!b) return false; b.click(); return true; })()`);
  if (!has) return false;
  for (let k = 0; k < 20 && !(await js(`!!${OPEN_MENU}`)); k++) await wait(100);
  return js(`!!${OPEN_MENU}`);
}
/** The trigger toggles; a script click fires no pointerdown, so no outside-click race. */
async function closeRowMenu() {
  await js(`(() => { const b = document.querySelector('button[aria-label^="More actions for "][aria-expanded="true"]'); b?.click(); return true; })()`);
  for (let k = 0; k < 20 && (await js(`!!${OPEN_MENU}`)); k++) await wait(100);
}
/** Per row: is it a live/upcoming/pending item, and does its own menu offer a download? */
async function rowsOfferingDownload() {
  const rows = await js(`${ROWS}.length`);
  const out = [];
  for (let i = 0; i < rows; i++) {
    const live = await js(`/LIVE|UPCOMING|PENDING/i.test(${ROWS}[${i}].textContent || '')`);
    const offers = !!(await openRowMenu(i)) && await js(`!!${MENU_DOWNLOAD}`);
    out.push({ live, offers });
  }
  await closeRowMenu();
  return out;
}
/** Press DOWNLOAD in the first row whose menu offers it; the menu closes itself. */
async function downloadFirstOffered() {
  const rows = await js(`${ROWS}.length`);
  for (let i = 0; i < rows; i++) {
    if (!(await openRowMenu(i))) continue;
    if (await js(`(() => { const b = ${MENU_DOWNLOAD}; if (!b) return false; b.click(); return true; })()`)) return true;
  }
  await closeRowMenu();
  return false;
}
/** Wait for a row's date line to say "✓ downloaded" (up to four minutes). */
async function waitDownloaded() {
  for (let i = 0; i < 120; i++) {
    if (await js(`!!${DOWNLOADED_ROW}`)) return true;
    await wait(2000);
  }
  return false;
}
/** The downloaded row's own tile, read where it lives: in its open menu. */
async function downloadedRowMenuSaysRemove() {
  const i = await js(`${ROWS}.indexOf(${DOWNLOADED_ROW})`);
  if (i < 0 || !(await openRowMenu(i))) return false;
  const says = await js(`!!document.querySelector('[role="menu"] button[aria-label^="Remove the download"]')`);
  await closeRowMenu();
  return says;
}

// ---------------------------------------------------------------------------
if (process.env.E2E_DOWNLOADS_FULL === '1') {
  // A real show, reached by deep link. `<HomePage>`'s mount effect is the one
  // thing that restores `?podcast=`, so this only works on `/`.
  const GUID = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f'; // Homegrown Hits
  await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
  await wait(14000);

  section('5. A live item offers NO download, whatever its status');
  {
    // Measured 2026-09-09: episode 150 sat at `status="pending"` pointing at an
    // endless icecast stream that ends in `.mp3` and answers 200. Nothing about
    // the URL says "not a file". If this count ever equals the row count, the
    // liveStatus refusal has been narrowed back to `'live'` and the button is
    // offering to download a stream that never ends.
    // Asked per row, not as a count against the row total: the show's live
    // item comes and goes (Episode 157 sat PENDING on 2026-10-31), and a count
    // can only fail on a day the page happens to list one.
    const rows = await rowsOfferingDownload();
    const liveRows = rows.filter((r) => r.live);
    check('at least one ordinary row offers a download', rows.some((r) => !r.live && r.offers), true);
    check('no LIVE, UPCOMING or PENDING row offers one', liveRows.filter((r) => r.offers).length, 0);
    console.log(`        (${rows.filter((r) => r.offers).length} of ${rows.length} rows offer one; ${liveRows.length} live, upcoming or pending`
      + (liveRows.length ? ')' : ' — so the refusal half had nothing to test today)'));
  }

  section('6. A real episode downloads, and is stored with its value block');
  let record = null;
  {
    check('a row\'s ⋯ menu offers DOWNLOAD, and it starts', await downloadFirstOffered(), true);
    check('the row says it is downloaded', await waitDownloaded(), true);
    check('the button reached its downloaded state', await downloadedRowMenuSaysRemove(), true);
    // The bytes are PARTS in IndexedDB since PR 3 of #821 (scripts/dl-storage.mjs
    // reads either store, by name), so the count is of stored FILES.
    const files = (await js(storedFiles({ hash: false })))?.files ?? [];
    record = await js(`
      (async () => {
        const files = ${JSON.stringify(files)};
        const recs = await new Promise((resolve) => {
          const req = indexedDB.open('BmbDownloadsDB');
          req.onsuccess = () => {
            const g = req.result.transaction('downloads','readonly').objectStore('downloads').getAll();
            g.onsuccess = () => resolve(g.result); g.onerror = () => resolve([]);
          };
          req.onerror = () => resolve([]);
        });
        const r = recs[0];
        return {
          // Reported, not just compared: a storage assertion that fails without
          // saying WHAT it saw sends the next reader guessing at whether the
          // record, the bytes or the key was the missing half.
          files: files.length,
          store: files[0]?.store ?? null,
          records: recs.length,
          keyIsEnclosureUrl: !!r && files.some((f) => f.key === r.key),
          bytesMatchRecord: !!files[0] && !!r && files[0].size === r.sizeBytes,
          type: files[0]?.type ?? null,
          hasValue: !!r?.value,
          hasFeedGuid: !!r?.feedGuid,
          // The id it was LISTED under, never the feed id: see downloadEpisodeId.
          episodeIdKept: typeof r?.episodeId === 'number' && r.episodeId !== 0 && r.episodeId !== r.feedId,
        };
      })()
    `);
    // The value block is the deliberate divergence from StableKraft, which
    // stores none — so a track played from its downloads page has no recipients
    // and cannot be boosted correctly.
    check('stored as parts under its enclosure URL, bytes match, value block kept', record, {
      files: 1, store: 'parts', records: 1,
      keyIsEnclosureUrl: true, bytesMatchRecord: true, type: 'audio/mpeg', hasValue: true, hasFeedGuid: true,
      episodeIdKept: true,
    });
  }

  section('7. It PLAYS from local bytes, and an eviction falls back to the network');
  {
    const play = `
      (() => {
        const rows = [...document.querySelectorAll('li')];
        const row = ${DOWNLOADED_ROW} || rows[0];
        (row.querySelector('h3, button, a') || row).click();
        return true;
      })()`;
    await js(play);
    await wait(6000);
    const played = await js(`
      (() => { const a = document.querySelector('audio');
        return a ? { isBlob: a.src.startsWith('blob:'), decoded: a.readyState >= 1 && a.duration > 60 } : null; })()
    `);
    // readyState + a real duration is what separates "attached a blob URL" from
    // "attached a blob URL the decoder could actually read".
    check('audio.src is a blob: URL the decoder read', played, { isBlob: true, decoded: true });

    // iOS drops an origin's bytes without touching IndexedDB. This is that exact
    // split state, produced deliberately: the record stays, its bytes go —
    // wherever they were (the parts database closes the app's connection on
    // `versionchange`, so the delete is not blocked).
    await js(`(async () => {
      const c = await caches.open('bmb-downloads-v1'); for (const r of await c.keys()) await c.delete(r);
      await new Promise((r) => { const d = indexedDB.deleteDatabase('BmbDownloadPartsDB'); d.onsuccess = d.onerror = d.onblocked = () => r(); });
      return true; })()`);
    await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
    await wait(14000);
    await js(play);
    await wait(6000);
    const healed = await js(`
      (async () => {
        const a = document.querySelector('audio');
        const left = await new Promise((resolve) => {
          const req = indexedDB.open('BmbDownloadsDB');
          req.onsuccess = () => { const g = req.result.transaction('downloads','readonly').objectStore('downloads').getAll(); g.onsuccess = () => resolve(g.result.length); };
          req.onerror = () => resolve(-1);
        });
        return { isBlob: a ? a.src.startsWith('blob:') : null, isHttp: a ? a.src.startsWith('http') : null, recordsLeft: left };
      })()
    `);
    check('streams instead, and forgets the orphaned record', healed,
      { isBlob: false, isHttp: true, recordsLeft: 0 });
  }
} else {
  console.log('\n(sections 5-7 skipped — set E2E_DOWNLOADS_FULL=1 to download a real ~160 MB episode)');
}

// ---------------------------------------------------------------------------
section('8. /downloads and the dock, at a real phone viewport');
// ---------------------------------------------------------------------------
{
  // A REAL phone viewport, via CDP device emulation. `--window-size` does not
  // give one: Chrome lays the page out at its default width and crops the
  // screenshot, which reads as a broken layout and has produced a wrong
  // conclusion in this repo before.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(tab1, EMPTY);
  const page = await js(`
    (() => {
      const nav = document.querySelector('nav[aria-label="Main"]');
      const items = nav ? [...nav.querySelectorAll('a,button')] : [];
      const doc = document.documentElement;
      return {
        heading: document.querySelector('h1')?.textContent ?? null,
        tabs: items.length,
        // WCAG 2.5.8 is 24x24. The dock's own comment says the floor is not
        // threatened until SEVEN tabs; this is the measurement behind that.
        smallestTab: items.length ? Math.min(...items.map(e => Math.round(Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height)))) : 0,
        current: nav?.querySelector('[aria-current="page"]')?.textContent?.trim() ?? null,
        overflow: doc.scrollWidth - doc.clientWidth,
      };
    })()
  `);
  // Since the Saved pages (2026-12-08) there is no Library tab: /downloads is
  // reached from Music › Saved and Podcasts › Saved, and lights no tab; the
  // page's own switch marks Downloaded (e2e:layout).
  check('five tabs, all clearing 24px, no tab current, no overflow at 390px', page,
    { heading: 'Downloads', tabs: 5, smallestTab: 56, current: null, overflow: 0 });

  // "Nothing downloaded yet" is a CLAIM about the listener's library, and it may
  // only be made once the read has answered — see `downloadManager.ready()`.
  const empty = await js(`document.querySelector('h1')?.nextElementSibling?.textContent?.trim() ?? null`);
  check('an empty library says so only after the read landed', empty, 'Nothing downloaded yet');
}

if (process.env.E2E_DOWNLOADS_FULL === '1') {
  section('9. A downloaded episode is listed, plays IN PLACE, and can be deleted');
  {
    const GUID = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
    await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
    await wait(14000);
    await downloadFirstOffered();
    await waitDownloaded();
    await send('Page.navigate', { url: `${APP}/downloads` });
    await wait(5000);
    const listed = await js(`
      (() => {
        const li = document.querySelector('ul li');
        const doc = document.documentElement;
        return {
          rows: document.querySelectorAll('ul li').length,
          saysSize: /[0-9]+ (MB|GB)/.test(document.querySelector('h1')?.nextElementSibling?.textContent ?? ''),
          // The quota is named as the browser's LIMIT, never as free space.
          saysDevice: [...document.querySelectorAll('p')].some(p => /stored by this site\. This browser lets it keep up to .*the device can fill up first/.test(p.textContent)),
          // Eviction is expected on iOS rather than exceptional, so the page
          // says so before it happens.
          saysEviction: [...document.querySelectorAll('p')].some(p => /remove downloads to free space/.test(p.textContent)),
          overflow: doc.scrollWidth - doc.clientWidth,
          rowOverflow: li ? li.scrollWidth - li.clientWidth : null,
        };
      })()
    `);
    check('one row, a size, the device figure, the iOS notice, no overflow', listed,
      { rows: 1, saysSize: true, saysDevice: true, saysEviction: true, overflow: 0, rowOverflow: 0 });

    await js(`document.querySelector('ul li button[aria-label^="Play"]').click(); true`);
    await wait(6000);
    const inPlace = await js(`
      (() => { const a = document.querySelector('audio');
        return { path: location.pathname, isBlob: a ? a.src.startsWith('blob:') : null, decoded: a ? (a.readyState >= 1 && a.duration > 60) : null }; })()
    `);
    // Playing must NOT navigate: <Player> is in the root layout, so the audio
    // starts here and the mini-player appears over this list.
    check('plays from local bytes without leaving /downloads', inPlace,
      { path: '/downloads', isBlob: true, decoded: true });

    // Two presses, not window.confirm — a native dialog in the installed PWA is
    // a system sheet over the app.
    await js(`[...document.querySelectorAll('button')].find(x => /DELETE ALL/.test(x.textContent||''))?.click(); true`);
    await wait(400);
    const armed = await js(`[...document.querySelectorAll('button')].some(b => /REALLY DELETE ALL/.test(b.textContent||''))`);
    check('DELETE ALL arms rather than deleting', armed, true);
    await js(`[...document.querySelectorAll('button')].find(x => /REALLY DELETE ALL/.test(x.textContent||''))?.click(); true`);
    await wait(2500);
    check('...and the second press empties the library',
      await js(`document.querySelectorAll('ul li').length`), 0);
  }

  section('10. Chapters and the cover come with it, and survive going OFFLINE');
  {
    const GUID = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
    await send('Page.navigate', { url: `${APP}/?podcast=${GUID}` });
    await wait(14000);
    await downloadFirstOffered();
    await waitDownloaded();
    // The extras are fetched AFTER the record is written, so the button turning
    // green is not proof they landed. Give them their own moment.
    await wait(4000);

    const cached = await js(`
      (async () => {
        const doc = await caches.open('bmb-downloads-doc-v1');
        const art = await caches.open('bmb-downloads-art-v1');
        const docKeys = (await doc.keys()).map(r => new URL(r.url).pathname + new URL(r.url).search.slice(0, 22));
        const artHit = (await art.keys()).length;
        const rec = await new Promise((resolve) => {
          const req = indexedDB.open('BmbDownloadsDB');
          req.onsuccess = () => { const g = req.result.transaction('downloads','readonly').objectStore('downloads').getAll(); g.onsuccess = () => resolve(g.result[0] ?? null); };
          req.onerror = () => resolve(null);
        });
        return {
          cachedChapters: docKeys.some(k => k.startsWith('/api/chapters')),
          // Art is NOT asserted, and that is deliberate — see the check below.
          artEntries: artHit,
          // The record must NAME what it cached, or nothing can delete it later.
          recordNamesDocs: Array.isArray(rec?.docKeys) && rec.docKeys.length > 0,
          recordKeepsChaptersUrl: !!rec?.chaptersUrl,
          // The audio is the download; everything else is an extra hanging off it.
          audioStored: !!rec && rec.sizeBytes > 1000,
        };
      })()
    `);
    // ART IS BEST-EFFORT AND IS DELIBERATELY NOT ASSERTED. Measured 2026-09-09:
    // Homegrown Hits' episode cover is a 19 MB GIF that `/api/art` answers 502
    // for, and the feed-level PNG failed the same way from this machine. That is
    // the artwork proxy's own behaviour, and the rule it is under everywhere in
    // this app is that a failing route costs appearance and nothing else. So the
    // invariant worth pinning is the one below: a cover that could not be
    // fetched leaves the download, its record and its documents intact.
    check('a failing cover costs the download nothing', {
      cachedChapters: cached.cachedChapters,
      recordNamesDocs: cached.recordNamesDocs,
      recordKeepsChaptersUrl: cached.recordKeepsChaptersUrl,
      audioStored: cached.audioStored,
    }, { cachedChapters: true, recordNamesDocs: true, recordKeepsChaptersUrl: true, audioStored: true });
    console.log(`        (art entries cached: ${cached.artEntries} — informational, see above)`);

    // PLANT A COVER IF THE PROXY GAVE US NONE, because what the next check is
    // about is the WIRING, not the proxy. `/api/art` answers 502 for both of
    // this show's covers from some machines (see above), so asserting on a real
    // one would make the check pass or fail for a reason that has nothing to do
    // with the code under test. A 1x1 PNG is a real decodable image, which is
    // what the <img> ladders need in order to stop on it.
    await js(`
      (async () => {
        const art = await caches.open('bmb-downloads-art-v1');
        if ((await art.keys()).length) return 'already had one';
        const rec = await new Promise((resolve) => {
          const req = indexedDB.open('BmbDownloadsDB');
          req.onsuccess = () => { const g = req.result.transaction('downloads','readonly').objectStore('downloads').getAll(); g.onsuccess = () => resolve(g.result[0] ?? null); };
          req.onerror = () => resolve(null);
        });
        if (!rec) return 'no record';
        const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await art.put(rec.key, new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
        return 'planted';
      })()
    `);

    // THE ACTUAL CLAIM. Everything above proves bytes were stored; only this
    // proves they are reachable when the network is not. `Network.emulate` is
    // used rather than DevTools' Offline toggle because that leaves already-open
    // sockets alive, which has produced a false pass in this repo before.
    await send('Network.enable');
    // CLEAR THE HTTP CACHE FIRST, or this section grades Chrome instead of the
    // app. `Network.emulateNetworkConditions` stops the network; it does not
    // stop the browser's own disk cache, which answers `/api/art` and the feed
    // happily while "offline". That is a false pass by exactly the mechanism
    // the note above warns about, and it hid a real fault: the downloaded cover
    // was never wired to the player, and nobody saw it here because Chrome had
    // the proxied PNG in cache. An iPhone launching cold has no such cache.
    await send('Network.clearBrowserCache');
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    // MOVE `current` OFF the downloaded episode first. Section 9 played it, so
    // this load REVEALS it — paused, on the network source it was revealed
    // with — and its row's first button (↺ Resume) restarts THAT element rather
    // than re-sourcing it from the download. This line used to press the first
    // row's first button, which moved `current` while row 0 was a playable
    // episode; on 2026-10-31 row 0 was Episode 157, PENDING, whose Play does
    // nothing, and the check below then graded the network source.
    const moved = await js(`(() => {
      const dl = ${DOWNLOADED_ROW};
      const other = ${ROWS}.find((li) => li !== dl && !/LIVE|UPCOMING|PENDING/i.test(li.textContent || '')
        && li.querySelector('button[data-row-play][aria-label^="Play "]:not([disabled])'));
      other?.querySelector('button[data-row-play][aria-label^="Play "]').click();
      return !!other;
    })()`);
    check('another episode takes the player first', moved, true);
    await wait(2000);
    await js(`
      (() => {
        const row = ${DOWNLOADED_ROW};
        (row?.querySelector('h3, button, a') || row)?.click();
        return true;
      })()
    `);
    await wait(8000);
    const offline = await js(`
      (() => {
        const a = document.querySelector('audio');
        return {
          isBlob: a ? a.src.startsWith('blob:') : null,
          decoded: a ? (a.readyState >= 1 && a.duration > 60) : null,
        };
      })()
    `);
    check('it still plays, from local bytes, with the network cut at the browser',
      offline, { isBlob: true, decoded: true });

    const chaptersOffline = await js(`
      (async () => {
        const doc = await caches.open('bmb-downloads-doc-v1');
        const key = (await doc.keys()).map(r => r.url).find(u => u.includes('/api/chapters'));
        if (!key) return { hit: false };
        // Exactly the request useChapters makes, answered from the cache while
        // the network is down. A live fetch of the same URL would reject.
        const hit = await doc.match(key);
        const body = hit ? await hit.json() : null;
        // cache:reload FORCES the network. Without it the browser's own
        // HTTP cache answers happily while offline, and the probe proves
        // nothing about whether the network is really down — which is exactly
        // what it did on the first run of this section.
        let liveFailed = false;
        try { await fetch(key, { cache: 'reload' }); } catch { liveFailed = true; }
        return { hit: !!hit, chapters: Array.isArray(body?.chapters) && body.chapters.length > 0, liveFailed };
      })()
    `);
    check('the chapters document answers from cache while a live fetch cannot',
      chaptersOffline, { hit: true, chapters: true, liveFailed: true });


    // THE COVER REACHES THE PLAYER, not just /downloads. Every download stores
    // its cover, and for a while only `coverUrlFor` on the downloads page could
    // read it — so an offline launch played from local bytes under a coloured
    // initial tile, beside a /downloads row rendering the very same bytes.
    // Reported from an iPhone in airplane mode.
    //
    // IT HAS TO BE A COLD RENDER, and that is the whole reason this navigates.
    // Cutting the network does not fail an <img> that already loaded: it stays
    // `complete`, no `error` fires, and the onError ladder never advances. So
    // asserting on the page that was already open grades nothing. `/downloads`
    // is in the worker's PAGES cache from section 9, so it really is served
    // offline and every image on it is fetched fresh.
    //
    // Counted OUTSIDE `li`, because the rows are the surface that always
    // worked. What is under test is the mini bar and the (mounted) fullscreen
    // hero — the two that paint now-playing art, where one being wired is not
    // enough.
    await send('Page.navigate', { url: `${APP}/downloads` });
    await wait(8000);
    await js(`document.querySelector('button[aria-label^="Play "]')?.click(); true`);
    await wait(5000);
    const covers = await js(`
      (() => {
        const outside = [...document.querySelectorAll('img')].filter((i) => !i.closest('li'));
        return {
          local: outside.filter((i) => i.src.startsWith('blob:')).length,
          outside: outside.length,
        };
      })()
    `);
    check('the downloaded cover reaches the player, not just /downloads',
      { anyLocal: covers.local > 0 }, { anyLocal: true });

    // THE LOCK SCREEN TOO, and it cannot inherit the fix above: it has no
    // element, so no onError ladder falls through to the stored cover. Its ONE
    // artwork entry was an /api/art URL nothing answers offline, and a Pixel 6
    // in airplane mode showed a blank media notification over a download
    // playing from local bytes. `onLine` is asserted beside it because the hook
    // switches on `navigator.onLine`: if the emulation stopped setting it, this
    // would fail on the cause rather than on the symptom.
    const lock = await js(`
      (() => {
        const art = navigator.mediaSession?.metadata?.artwork ?? [];
        return { onLine: navigator.onLine, oneBlob: art.length === 1 && art[0].src.startsWith('blob:') };
      })()
    `);
    check('offline, the lock screen takes the downloaded cover', lock, { onLine: false, oneBlob: true });


    await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
}

// ---------------------------------------------------------------------------
section('11. The service worker: offline launch, and cleanup that spares downloads');
// ---------------------------------------------------------------------------
{
  await send('Emulation.clearDeviceMetricsOverride', {});
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, WORKER);

  // The worker is served from a route so it can carry a build id. Without one
  // it could never clean up after an older deploy.
  const control = await js(`
    (async () => {
      const reg = await navigator.serviceWorker.ready;
      const src = await (await fetch('/sw.js')).text();
      const version = (src.match(/const VERSION = "([^"]+)"/) || [])[1] ?? null;
      return { controlled: !!navigator.serviceWorker.controller, scope: new URL(reg.scope).pathname, version };
    })()
  `);
  check('it controls the page, at scope /, with a build id',
    { controlled: control.controlled, scope: control.scope, hasVersion: !!control.version },
    { controlled: true, scope: '/', hasVersion: true });

  // What it did and did NOT keep. `/api/*` is the one that would be a real bug:
  // a cached /api/feed serves a stale episode list and /api/live-status would
  // report a finished show as live.
  const held = await js(`
    (async () => {
      await fetch('/api/live-status?ids=none').catch(() => {});
      await new Promise(r => setTimeout(r, 1500));
      const out = { static: 0, pages: 0, api: 0, crossOrigin: 0 };
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-')) continue;
        for (const req of await (await caches.open(n)).keys()) {
          const u = new URL(req.url);
          if (u.origin !== location.origin) out.crossOrigin++;
          else if (u.pathname.startsWith('/api/')) out.api++;
          else if (u.pathname.startsWith('/_next/static/')) out.static++;
          else out.pages++;
        }
      }
      return out;
    })()
  `);
  check('static and page entries kept; nothing from /api/ and nothing cross-origin',
    { hasStatic: held.static > 0, hasPages: held.pages > 0, api: held.api, crossOrigin: held.crossOrigin },
    { hasStatic: true, hasPages: true, api: 0, crossOrigin: 0 });

  // A COLD LAUNCH ON A WORKER THAT HAS ONLY EVER SEEN ONE LOAD.
  //
  // This is the shape that actually ships and the one this file used to miss.
  // The assertion below it navigated to `/` on a profile that had already
  // loaded it many times under an active worker, so PAGES held it and the
  // no-cache branch was never reached. On a phone it is reached on the FIRST
  // try: the document of a first visit is fetched before the worker controls
  // the page, so it never enters PAGES, and the next launch in airplane mode
  // got "FetchEvent.respondWith received an error: TypeError: Load failed" —
  // a worse screen than no worker at all. Measured on an iPhone, not here.
  //
  // So: tear the worker and its caches down, load ONCE, then cut the network.
  // The deep link is the second half — a navigation whose exact URL was never
  // cached must fall back to the shell rather than reject.
  await js(`
    (async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const n of await caches.keys()) if (n.startsWith('bmb-sw-')) await caches.delete(n);
      return true;
    })()
  `);
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, WORKER);
  const freshShell = await js(`
    (async () => {
      await navigator.serviceWorker.ready;
      let shell = false, downloads = false, saved = false;
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-pages-')) continue;
        const c = await caches.open(n);
        if (await c.match('/')) shell = true;
        if (await c.match('/downloads')) downloads = true;
        if (await c.match('/podcasts/saved')) saved = true;
      }
      return { shell, downloads, saved };
    })()
  `);
  // Both, and `/downloads` for its own reason: it is the route whose purpose is
  // to work without a network, and a client-side tab change that loses its RSC
  // fetch falls back to a real navigation, which must land on that route's own
  // document rather than on the shell. `/podcasts/saved` since the Saved pages
  // (2026-12-08): it is where the Podcasts tab goes offline, with DOWNLOADED
  // first (e2e:layout §8 checks the other precached documents).
  check('a first load leaves the precached documents behind',
    freshShell, { shell: true, downloads: true, saved: true });

  await send('Network.enable');
  // Empty the browser's own disk cache first, or this grades Chrome. Cutting
  // the network does not stop it answering, and a phone launching the installed
  // app cold has nothing equivalent. Section 10 carries the same note.
  await send('Network.clearBrowserCache');
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, OFFLINE_DOCK);
  const coldLaunch = await js(`
    (() => ({
      hasDock: !!document.querySelector('nav[aria-label="Main"]'),
      // The dock's OFFLINE target: only a mounted app that read navigator.onLine
      // points Podcasts at Saved (it was Library at /downloads until 2026-12-08).
      reactMounted: !!document.querySelector('nav[aria-label="Main"] a[href="/podcasts/saved"]'),
    }))()
  `);
  check('...and that shell boots the app with the network cut',
    coldLaunch, { hasDock: true, reactMounted: true });

  // TAPPING A DOCK TAB IS NOT THE SAME REQUEST AS OPENING ITS URL. The checks
  // above use Page.navigate, which is a DOCUMENT request; the dock is a Next
  // <Link>, and a client-side route change fetches an RSC payload instead.
  //
  // Prune PAGES down to what `install` precached before tapping. A warm profile
  // has /downloads' prefetched RSC payload sitting in there and the tap works
  // on that, which is why this passed while a phone could not open the tab.
  // What must hold is that the DOCK still works with only the precache.
  await js(`
    (async () => {
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-pages-')) continue;
        const c = await caches.open(n);
        for (const req of await c.keys()) {
          const u = new URL(req.url);
          if (!(u.pathname === '/' && !u.search)) await c.delete(req);
        }
      }
      // ...and drop the /podcasts/saved ROUTE CHUNK (the offline Podcasts
      // tab's page; /downloads until the Library tab went). Chrome prefetches
      // every dock <Link> on the first load, so its chunk and payload are
      // already in these caches and the tap works on them. A phone that never
      // prefetched has neither, and then the tap needs a network nobody has.
      for (const n of await caches.keys()) {
        if (!n.startsWith('bmb-sw-static-')) continue;
        const c = await caches.open(n);
        for (const req of await c.keys()) {
          if (req.url.includes('/podcasts/saved/')) await c.delete(req);
        }
      }
      return true;
    })()
  `);
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/podcasts/saved"]')?.click(); true`);
  await tab1.until(`location.pathname === '/podcasts/saved' && /^library/.test(document.querySelector('h1, h2')?.textContent ?? '')`, 5000);
  const tabHop = await js(`
    (() => ({
      path: location.pathname,
      heading: (document.querySelector('h1, h2')?.textContent || '').slice(0, 20),
    }))()
  `);
  // NOTE: this cannot currently go red here. Chrome prefetches every dock
  // <Link> on the first load, so the tap is served from the router's own cache
  // however much of ours is pruned above — which is exactly why the iPhone
  // report could not be reproduced on this machine. It is kept because the
  // invariant is real and a future change that breaks it on a warm profile too
  // should not pass silently.
  check('the Podcasts tab opens Library with the network cut',
    tabHop, { path: '/podcasts/saved', heading: 'library.' });

  await send('Page.navigate', { url: `${APP}/?podcast=never-cached-guid` });
  await loaded(tab1, `!!document.querySelector('nav[aria-label="Main"]')`);
  // ASSERT ON THE NAVIGATION ENTRY, NOT ON `location`. The shell boots the real
  // app, which tries to restore `?podcast=` and cannot — it is offline — and
  // <HomePage>'s URL mirror then strips the param with `replaceState`. So
  // `location.search` is legitimately empty here and says nothing about the
  // worker. `PerformanceNavigationTiming.name` is the URL that was actually
  // REQUESTED, which `replaceState` does not rewrite.
  const deepLink = await js(`
    (() => {
      const nav = performance.getEntriesByType('navigation')[0];
      return {
        hasDock: !!document.querySelector('nav[aria-label="Main"]'),
        requested: nav ? new URL(nav.name).search : null,
      };
    })()
  `);
  check('a deep link nobody cached falls back to the shell, not an error page',
    deepLink, { hasDock: true, requested: '?podcast=never-cached-guid' });
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, WORKER);

  // THE POINT OF THE WHOLE PHASE. A cold load with no network — which is what
  // launching the installed app on a plane is — must still produce a document.
  await send('Network.enable');
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, OFFLINE_DOCK);
  const offlineLaunch = await js(`
    (() => ({
      title: document.title.slice(0, 30),
      hasDock: !!document.querySelector('nav[aria-label="Main"]'),
      // The dock's OFFLINE target: only a mounted app that read navigator.onLine
      // points Podcasts at Saved (it was Library at /downloads until 2026-12-08).
      reactMounted: !!document.querySelector('nav[aria-label="Main"] a[href="/podcasts/saved"]'),
    }))()
  `);
  check('the app still boots with the network cut, dock and all',
    { hasDock: offlineLaunch.hasDock, reactMounted: offlineLaunch.reactMounted },
    { hasDock: true, reactMounted: true });
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // A deploy's cleanup, without needing a second deploy: plant the caches of two
  // older builds plus one of the DOWNLOAD buckets, then make the worker install
  // again. `activate` must take the older one, keep the newer one (a page of the
  // build before this one can still be open), and leave the bucket — the prefix
  // test is narrow on purpose, because those are the user's own files.
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, WORKER);
  await wait(1000); // no answer of this load is still on its way into a cache that goes now
  await js(`
    (async () => {
      // caches.keys() answers in the order they were made: this build's go
      // first, or the worker would read it as the oldest.
      for (const n of await caches.keys()) if (n.startsWith('bmb-sw-')) await caches.delete(n);
      for (const build of ['anolderbuild', 'thebuildbefore']) {
        await (await caches.open('bmb-sw-static-' + build)).put('/planted', new Response('x'));
      }
      const mine = await caches.open('bmb-downloads-v1');
      await mine.put('https://example.invalid/keep.mp3', new Response('keep'));
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      return true;
    })()
  `);
  await send('Page.navigate', { url: `${APP}/` });
  await loaded(tab1, WORKER);
  const swept = await js(`
    (async () => {
      await navigator.serviceWorker.ready;
      await new Promise(r => setTimeout(r, 2000));
      const names = await caches.keys();
      const downloads = await caches.open('bmb-downloads-v1');
      return {
        staleGone: !names.includes('bmb-sw-static-anolderbuild'),
        previousKept: names.includes('bmb-sw-static-thebuildbefore'),
        currentKept: names.some(n => /^bmb-sw-static-(?!thebuildbefore)/.test(n)),
        downloadsUntouched: !!(await downloads.match('https://example.invalid/keep.mp3')),
      };
    })()
  `);
  check('the older build is swept, the one before this and the current one kept, downloads untouched',
    swept, { staleGone: true, previousKept: true, currentKept: true, downloadsUntouched: true });
}

// ---------------------------------------------------------------------------
section('12. Two downloads of one show, back to back: the first one\'s time stays its own');
// ---------------------------------------------------------------------------
{
  // `#389` and `#414` (resume position) were never on one branch until the
  // re-land, and they meet here. A download's local source attaches
  // ASYNCHRONOUSLY, so for a moment after the tap `el.src` is still the
  // previous episode — and the source effect has just reset `lastTick`, so that
  // file's next `timeupdate` becomes the NEW episode's `positionSec`. The resume
  // writer then saves the old time under the new episode (a jump of 10 s or
  // more is a periodic write). `pendingLocalSrc` in `<Player>` is the guard.
  //
  // Real audio is needed for `timeupdate`s, and none from the network: two
  // 60-second silent WAVs generated in the page, seeded exactly where
  // `download-manager` would put them. The second one's local read is delayed
  // 1.5 s, because the real one is 10–300 ms and would make this a coin toss.
  // Its own browser, with autoplay, so no earlier section's state is in play.
  const { page: p2 } = await launchChrome({ name: 'downloads-pair', autoplay: true, args: ['--window-size=1200,900'] });
  const ex2 = [];
  p2.on((m) => { if (m.method === 'Runtime.exceptionThrown') ex2.push(m.params.exceptionDetails?.exception?.description ?? ''); });
  await p2.send('Page.enable'); await p2.send('Runtime.enable');
  await p2.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p2, EMPTY);
  const FEED = 'e2e-pair-feed-guid';
  const A = { url: 'https://example.invalid/pair-a.wav', guid: 'e2e-pair-a', title: 'Pair A', id: 910000001 };
  const B = { url: 'https://example.invalid/pair-b.wav', guid: 'e2e-pair-b', title: 'Pair B', id: 910000002 };
  const seeded = await p2.js(`
    (async () => {
      const wav = (sec, rate = 8000) => {
        const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
        v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
        return new Blob([buf], { type: 'audio/wav' });
      };
      const cache = await caches.open('bmb-downloads-v1');
      const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      let t = 1;
      for (const e of [${JSON.stringify(A)}, ${JSON.stringify(B)}]) {
        const blob = wav(60);
        await cache.put(e.url, new Response(blob, { headers: { 'content-type': 'audio/wav' } }));
        await new Promise((res, rej) => {
          const tx = db.transaction('downloads', 'readwrite');
          tx.objectStore('downloads').put({
            key: e.url, enclosureUrl: e.url, enclosureType: 'audio/wav', sizeBytes: blob.size,
            createdAt: t++, itemGuid: e.guid, feedGuid: ${JSON.stringify(FEED)}, feedId: 424242,
            episodeId: e.id, title: e.title, feedTitle: 'E2E Pair Show', duration: 60,
          });
          tx.oncomplete = res; tx.onerror = () => rej(tx.error);
        });
      }
      return (await cache.keys()).length;
    })()
  `);
  check('two WAV downloads seeded', seeded >= 2, true);
  await p2.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p2, `[...document.querySelectorAll('li button[aria-expanded]')].some((b) => b.textContent.includes('E2E Pair Show'))`);
  // Two downloads of ONE show are one CLOSED entry on /downloads now
  // (docs/downloads.md, "A show with two or more downloads is ONE entry that
  // opens"), so the rows are pressed the way a person reaches them: open the
  // show first. Before grouping, this section found both rows on the page.
  check('the two downloads of one show are one closed entry, and it opens', await p2.js(`(() => {
    const g = [...document.querySelectorAll('li button[aria-expanded]')].find((b) => b.textContent.includes('E2E Pair Show'));
    if (!g || g.getAttribute('aria-expanded') !== 'false') return false;
    g.click();
    return true;
  })()`), true);
  await wait(600);

  const playRow = (title) => p2.js(`(() => { const b = document.querySelector('button[aria-label="Play ${title}"]'); b && b.click(); return !!b; })()`);
  const audio = () => p2.js(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused, blob: a.src.startsWith('blob:'), ready: a.readyState } : null; })()`);

  check('Pair A has a Play control', await playRow('Pair A'), true);
  await p2.until(`(() => { const a = document.querySelector('audio'); return a && a.readyState >= 1 && !a.paused && a.src.startsWith('blob:'); })()`, 10000);
  // Past the 15 s write floor, so A has a place worth saving.
  await p2.js(`(() => { document.querySelector('audio').currentTime = 20; return true; })()`);
  await wait(1500);
  const a1 = await audio();
  check('A plays from local bytes, at ~20 s', !!a1 && a1.blob && !a1.paused && a1.t >= 20 && a1.t < 25, true);

  // Record EVERY write, not the endpoint: the fault is a transient.
  await p2.js(`(() => {
    window.__resumeWrites = [];
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === 'bmb:resume') window.__resumeWrites.push(v); return orig.call(this, k, v); };
    const match = Cache.prototype.match;
    Cache.prototype.match = function (req, opts) {
      const u = typeof req === 'string' ? req : req.url;
      const hit = match.call(this, req, opts);
      return u && u.includes('pair-b') ? new Promise((r) => setTimeout(() => r(hit), 1500)) : hit;
    };
    return true;
  })()`);
  check('Pair B has a Play control', await playRow('Pair B'), true);
  await wait(5000);
  const b1 = await audio();
  const writes = await p2.js(`(window.__resumeWrites || []).map((v) => { try { return JSON.parse(v); } catch { return null; } })`);
  const at = (m, guid) => { if (!m) return null; const k = Object.keys(m).find((k) => k.endsWith('::' + guid)); return k ? m[k].t : null; };
  const bTimes = (writes || []).map((m) => at(m, B.guid)).filter((t) => t !== null);
  const aTimes = (writes || []).map((m) => at(m, A.guid)).filter((t) => t !== null);
  check('B plays from its own start once its source attaches', !!b1 && b1.blob && b1.t < 10, true);
  check('A was saved at ~20 s when B replaced it', aTimes.some((t) => t >= 20 && t < 25), true);
  check("B never had A's time written under it", bTimes.filter((t) => t >= 15), []);
  check('no uncaught exceptions in the pair browser', ex2, []);
  await p2.close();
}

// ---------------------------------------------------------------------------
console.log(`\n13. A PANE THAT CANNOT LOAD COSTS THE PANE, NOT PLAYBACK`);
// ---------------------------------------------------------------------------
// Reported from an iPhone on 2026-09-20, in airplane mode, playing a DOWNLOADED
// episode: "when I click the now playing bar at the bottom it stops playing and
// the now playing bar goes away" — and, asked to describe it, "it flashes open,
// then vanishes". Fine on wifi.
//
// <FullscreenPlayer> loads five panes with next/dynamic. Measured: opening the
// player issues EXACTLY ONE network request, a lazy pane chunk. Offline that
// request fails, `import()` rejects, React raises it as a throw — and <Player>
// sits behind <ErrorBoundary label="Player"> with a `null` fallback, so the
// throw unmounted the whole player INCLUDING the <audio> element that was
// playing. Losing a tab took playback with it.
//
// The chunk is blocked with Network.setBlockedURLs rather than by going offline:
// the app's own chunks are already loaded by this point, so the only chunk
// requested from here IS the pane. Blocking it is the offline condition,
// isolated, and it does not also break the blob the episode plays from.
//
// RUN THIS AGAINST THE UNFIXED BUILD BEFORE TRUSTING IT. With the per-pane
// boundaries reverted it reports audio:null, bar:false, expanded:false — the
// report verbatim.
{
  // Its own browser, with autoplay allowed — section 12's pattern. A blocked
  // chunk list is per-browser, so it cannot leak into the sections above.
  const { page: p3 } = await launchChrome({ name: 'downloads-pane', autoplay: true, args: ['--window-size=1200,900'] });
  const ex3 = [];
  const caught = [];
  p3.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') ex3.push(m.params.exceptionDetails?.exception?.description ?? '');
    if (m.method === 'Runtime.consoleAPICalled') {
      const t = (m.params.args || []).map((a) => String(a.value ?? '')).join(' ');
      if (t.includes('[boundary]')) caught.push(t.slice(0, 80));
    }
  });
  await p3.send('Page.enable'); await p3.send('Runtime.enable'); await p3.send('Network.enable');
  // HOLD OFF `warmPlayerPanes`, or this section cannot test what it is for.
  // The warm-up imports the five pane modules on idle, and once imported they
  // are in the JS module registry — no later blocking can make them fail. It
  // waits on `navigator.serviceWorker.ready`, so a promise that never settles
  // is an exact, code-free off switch: nothing in the app changes, the warm-up
  // simply never schedules. (Without this the section passes for the wrong
  // reason, reporting that no pane failed — which is true, and proves nothing
  // about the boundary.)
  await p3.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true, get: () => new Promise(() => {}) }); } catch {}`,
  });
  await p3.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p3, EMPTY);

  const PANE = { url: 'https://example.invalid/pane-a.wav', guid: 'e2e-pane-a', title: 'Pane A', id: 930000001 };
  await p3.js(`
    (async () => {
      const wav = (sec, rate = 8000) => {
        const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
        v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
        return new Blob([buf], { type: 'audio/wav' });
      };
      const cache = await caches.open('bmb-downloads-v1');
      const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const e = ${JSON.stringify(PANE)}; const blob = wav(60);
      await cache.put(e.url, new Response(blob, { headers: { 'content-type': 'audio/wav' } }));
      await new Promise((res, rej) => {
        const tx = db.transaction('downloads', 'readwrite');
        tx.objectStore('downloads').put({
          key: e.url, enclosureUrl: e.url, enclosureType: 'audio/wav', sizeBytes: blob.size,
          createdAt: 1, itemGuid: e.guid, feedGuid: 'e2e-pane-feed', feedId: 424244,
          episodeId: e.id, title: e.title, feedTitle: 'Pane Show', duration: 60,
        });
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
    })()
  `);
  await p3.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p3, rowPlays(PANE.title));
  check('the seeded row offers Play', await p3.js(`(() => { const b = document.querySelector('button[aria-label="Play Pane A"]'); b && b.click(); return !!b; })()`), true);
  await wait(3000);
  const pre = await p3.js(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused } : null; })()`);
  check('it is playing before the tap', !!pre && pre.paused === false, true);

  await p3.send('Network.setBlockedURLs', { urls: ['*/_next/static/chunks/*'] });
  const box = await p3.js(`(() => { const d = document.querySelector(${JSON.stringify(MINI_BAR)});
    if (!d) return null; const r = d.getBoundingClientRect();
    return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
  // A REAL gesture: the bar's inner controls stopPropagation, so element.click()
  // on the wrong child expands nothing and the section would pass against the bug.
  if (box) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p3.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
  }
  await wait(2500);
  for (const label of ['Tracks', 'Chapters', 'Transcript', 'Boosts', 'About']) {
    await p3.js('(() => { const t = [...document.querySelectorAll(\'button\')].find((x) => new RegExp(' + JSON.stringify(label) + ', \'i\').test((x.textContent || \'\').trim())); t && t.click(); return !!t; })()');
    await wait(900);
  }
  const post = await p3.js(`(() => { const a = document.querySelector('audio');
    return { audio: a ? { t: a.currentTime, paused: a.paused } : null,
             bar: !!document.querySelector(${JSON.stringify(MINI_BAR)}),
             expanded: !!document.querySelector('button[aria-label="Close fullscreen player"]'),
             says: /could not load/i.test(document.body.innerText) }; })()`);

  check('a lazy pane chunk really did fail to load', caught.length > 0, true);
  check('the mini-bar SURVIVES it', post.bar, true);
  check('the <audio> element survives and is still playing', !!post.audio && post.audio.paused === false, true);
  check('...and its position advanced past where it was', !!post.audio && post.audio.t > pre.t, true);
  check('the fullscreen player is still open', post.expanded, true);
  check('the dead pane says so rather than going blank', post.says, true);
  check('no uncaught exceptions in the pane browser', ex3, []);
  await p3.send('Network.setBlockedURLs', { urls: [] });
  // the browser closes with the process; cdp.mjs tracks it
}

// ---------------------------------------------------------------------------
console.log(`\n14. THE PLAYER OFFERS A WAY BACK WHEN THE ELEMENT HAS LOST THE PLACE`);
// ---------------------------------------------------------------------------
// Reported 2026-09-21: "I was listening to this downloaded episode but when I
// went back to it and hit play it just started over… The episode was at 17
// minutes." The press was on the now-playing bar.
//
// THAT PRESS IS `togglePlay()`. It flips the element's play state and NEVER
// consults the saved point, which is read only when playback is STARTED from a
// list row or an episode page. So once the element had been reset to the start
// the saved position sat in storage unreachable, and nothing on that screen
// could get back to it. `<FullscreenPlayer>`'s ↺ Resume control is the way back.
//
// The saved entry is WRITTEN DIRECTLY rather than played to: the state under
// test is storage-ahead-of-element, and reaching it by playing would take four
// minutes and still not prove the comparison this control is built on.
{
  const { page: p4 } = await launchChrome({ name: 'downloads-resume', autoplay: true, args: ['--window-size=1200,900'] });
  const ex4 = [];
  p4.on((m) => { if (m.method === 'Runtime.exceptionThrown') ex4.push(m.params.exceptionDetails?.exception?.description ?? ''); });
  await p4.send('Page.enable'); await p4.send('Runtime.enable');
  await p4.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p4, EMPTY);

  const RC = { url: 'https://example.invalid/rc-a.wav', guid: 'e2e-rc-a', title: 'RC A', id: 970000001 };
  await p4.js(`
    (async () => {
      const wav = (sec, rate = 8000) => {
        const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0,'RIFF'); v.setUint32(4,36+n*2,true); w(8,'WAVE'); w(12,'fmt ');
        v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
        v.setUint32(24,rate,true); v.setUint32(28,rate*2,true); v.setUint16(32,2,true);
        v.setUint16(34,16,true); w(36,'data'); v.setUint32(40,n*2,true);
        return new Blob([buf], { type: 'audio/wav' });
      };
      const cache = await caches.open('bmb-downloads-v1');
      const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const e = ${JSON.stringify(RC)}; const blob = wav(600);
      await cache.put(e.url, new Response(blob, { headers: { 'content-type': 'audio/wav' } }));
      await new Promise((res, rej) => {
        const tx = db.transaction('downloads', 'readwrite');
        tx.objectStore('downloads').put({
          key: e.url, enclosureUrl: e.url, enclosureType: 'audio/wav', sizeBytes: blob.size,
          createdAt: 1, itemGuid: e.guid, feedGuid: 'rc-feed-guid', feedId: 555002,
          episodeId: e.id, title: e.title, feedTitle: 'RC Show', duration: 600,
        });
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      localStorage.setItem('bmb:resume', JSON.stringify({
        'rc-feed-guid::e2e-rc-a': { t: 254, d: 600, at: Date.now() },
      }));
    })()
  `);
  await p4.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p4, rowPlays(RC.title));
  check('the seeded row offers Play', await p4.js(`(() => { const b = document.querySelector('button[aria-label="Play RC A"]'); b && b.click(); return !!b; })()`), true);
  await wait(3500);
  // Put the element at the start and KEEP it there, which now takes effort:
  // <Player> restores a playhead that jumps backwards with no control pressed,
  // and stands down only after RESTORE_MAX_TRIES. Four knocks exhaust it, which
  // is the state this control exists for — the restore could not fix it, so the
  // listener needs a way back by hand.
  for (let i = 0; i < 4; i++) {
    await p4.js(`(() => { const a = document.querySelector('audio'); if (a) a.currentTime = 5; return true; })()`);
    await wait(700);
  }
  await wait(2000);

  const box4 = await p4.js(`(() => { const d = document.querySelector(${JSON.stringify(MINI_BAR)});
    if (!d) return null; const r = d.getBoundingClientRect();
    return { x: Math.round(r.x + r.width * 0.45), y: Math.round(r.y + 22) }; })()`);
  if (box4) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p4.send('Input.dispatchMouseEvent', { type, x: box4.x, y: box4.y, button: 'left', clickCount: 1 });
    }
  }
  await wait(2500);
  const offered = await p4.js(`(() => {
    const r = [...document.querySelectorAll('button')].find((x) => /resume/i.test((x.textContent || '').trim()));
    return { label: r ? r.textContent.trim() : null,
             h: r ? +r.getBoundingClientRect().height.toFixed(1) : null }; })()`);
  check('the ↺ Resume control is offered', !!offered.label, true);
  check('...and names the saved time', !!offered.label && offered.label.includes('4:14'), true);
  // WCAG 2.5.8, the rule every control in this repo answers to.
  check('...and clears the 24px floor', !!offered.h && offered.h >= 24, true);

  await p4.js(`(() => { const r = [...document.querySelectorAll('button')].find((x) => /resume/i.test((x.textContent || '').trim())); r && r.click(); return !!r; })()`);
  await wait(2500);
  const taken = await p4.js(`(() => { const a = document.querySelector('audio');
    const r = [...document.querySelectorAll('button')].find((x) => /resume/i.test((x.textContent || '').trim()));
    return { at: a ? a.currentTime : null, paused: a ? a.paused : null, stillOffered: !!r }; })()`);
  check('pressing it jumps to the saved point', !!taken.at && Math.abs(taken.at - 254) < 8, true);
  check('the offer clears once taken', taken.stillOffered, false);
  check('and playback is not interrupted', taken.paused, false);
  check('no uncaught exceptions in the resume browser', ex4, []);
}

// ---------------------------------------------------------------------------
console.log(`\n15. DELETE AFTER PLAYING: OFF BY DEFAULT, PODCASTS ONLY, UNKNOWN KEPT`);
// ---------------------------------------------------------------------------
// Issue #460: "a setting that deletes a download after i finish playing it".
// docs/downloads.md, "Delete after playing is the listener's rule, never ours".
// Three 3-second WAVs, seeded where download-manager would put them: a podcast
// episode, an album track, and a record from before `feedMedium` existed. All
// three are played FROM /downloads, where the player's show is rebuilt with no
// medium — the case where only the record can tell an album from a podcast.
{
  const { page: p5 } = await launchChrome({ name: 'downloads-delafter', autoplay: true, args: ['--window-size=1200,900'] });
  const ex5 = [];
  p5.on((m) => { if (m.method === 'Runtime.exceptionThrown') ex5.push(m.params.exceptionDetails?.exception?.description ?? ''); });
  await p5.send('Page.enable'); await p5.send('Runtime.enable');
  await p5.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p5, EMPTY);
  const POD = { url: 'https://example.invalid/del-pod.wav', guid: 'e2e-del-pod', title: 'Del Pod', feed: 'e2e-del-pod-feed', medium: '' };
  const ALB = { url: 'https://example.invalid/del-alb.wav', guid: 'e2e-del-alb', title: 'Del Album Track', feed: 'e2e-del-alb-feed', medium: 'music' };
  const OLD = { url: 'https://example.invalid/del-old.wav', guid: 'e2e-del-old', title: 'Del Old', feed: 'e2e-del-old-feed' };
  await p5.js(`
    (async () => {
      const wav = (sec, rate = 8000) => {
        const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
        v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
        return new Blob([buf], { type: 'audio/wav' });
      };
      const cache = await caches.open('bmb-downloads-v1');
      const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      let t = 1;
      for (const e of [${JSON.stringify(POD)}, ${JSON.stringify(ALB)}, ${JSON.stringify(OLD)}]) {
        const blob = wav(3);
        await cache.put(e.url, new Response(blob, { headers: { 'content-type': 'audio/wav' } }));
        const rec = {
          key: e.url, enclosureUrl: e.url, enclosureType: 'audio/wav', sizeBytes: blob.size,
          createdAt: t++, itemGuid: e.guid, feedGuid: e.feed, feedId: 424200 + t,
          episodeId: 920000000 + t, title: e.title, feedTitle: e.title + ' Show', duration: 3,
        };
        if ('medium' in e) rec.feedMedium = e.medium;
        await new Promise((res, rej) => {
          const tx = db.transaction('downloads', 'readwrite');
          tx.objectStore('downloads').put(rec);
          tx.oncomplete = res; tx.onerror = () => rej(tx.error);
        });
      }
      return true;
    })()
  `);
  await p5.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p5, rowPlays(OLD.title));

  const sw = () => p5.js(`(() => { const b = document.querySelector('button[role="switch"]'); return b ? { on: b.getAttribute('aria-checked'), text: b.textContent.trim(), h: b.getBoundingClientRect().height } : null; })()`);
  const stored = (url) => p5.js(`(async () => {
    const c = await caches.open('bmb-downloads-v1');
    const bytes = !!(await c.match(${JSON.stringify(url)}));
    const db = await new Promise((res, rej) => { const r = indexedDB.open('BmbDownloadsDB'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rec = await new Promise((res) => { const q = db.transaction('downloads').objectStore('downloads').get(${JSON.stringify(url)}); q.onsuccess = () => res(!!q.result); q.onerror = () => res(null); });
    return { bytes, rec };
  })()`);
  const playToEnd = async (title) => {
    const pressed = await p5.js(`(() => { const b = document.querySelector('button[aria-label="Play ${title}"]'); b && b.click(); return !!b; })()`);
    if (!pressed) return false;
    await p5.until(`(() => { const a = document.querySelector('audio'); return a && a.src.startsWith('blob:') && !a.paused; })()`, 10000);
    const ended = await p5.until(`(() => { const a = document.querySelector('audio'); return a && a.ended; })()`, 15000);
    await wait(1500);
    return ended;
  };

  const s0 = await sw();
  check('the switch renders, OFF by default', s0 && s0.on, 'false');
  check('...and clears the 24px floor', !!s0 && s0.h >= 24, true);
  check('switch OFF: a podcast episode plays to the end', await playToEnd(POD.title), true);
  check('...and its download is kept', await stored(POD.url), { bytes: true, rec: true });

  await p5.js(`(() => { document.querySelector('button[role="switch"]').click(); return true; })()`);
  await wait(300);
  check('pressing it turns it ON', (await sw())?.on, 'true');
  check('...and it reaches disk', await p5.js(`localStorage.getItem('bmb:dl_delete_played')`), '1');

  check('switch ON: the podcast episode plays to the end', await playToEnd(POD.title), true);
  check('...and its download is deleted, bytes and record', await stored(POD.url), { bytes: false, rec: false });
  check('...and its row leaves /downloads', await p5.js(`!document.querySelector('button[aria-label="Play ${POD.title}"]')`), true);
  check('the album track plays to the end', await playToEnd(ALB.title), true);
  check('...and is kept (its record says music)', await stored(ALB.url), { bytes: true, rec: true });
  check('the pre-feedMedium record plays to the end', await playToEnd(OLD.title), true);
  check('...and is kept (medium unknown)', await stored(OLD.url), { bytes: true, rec: true });

  await p5.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p5, `!!document.querySelector('button[role="switch"]')`);
  check('the setting survives a reload', (await sw())?.on, 'true');
  await p5.js(`(() => { document.querySelector('button[role="switch"]').click(); return true; })()`);
  await wait(300);
  check('turning it OFF removes the key', await p5.js(`localStorage.getItem('bmb:dl_delete_played')`), null);
  check('no uncaught exceptions in the delete-after-playing browser', ex5, []);
  await p5.close();
}

// ---------------------------------------------------------------------------
console.log(`\n16. A DOWNLOAD STORED AS PARTS: IT PLAYS, A BROKEN ONE STREAMS, EVERY DELETE TAKES ITS PARTS`);
// ---------------------------------------------------------------------------
// PR 2 of the plan in #821 (docs/downloads.md, "A download stored as parts").
// The parts are seeded here by the browser's own IndexedDB API under the exact
// names, as every section above seeds the Cache API — so the broken, refused
// and orphaned shapes can be made on purpose (the writer, PR 3, is driven by
// e2e:audiopieces, e2e:storagefull, e2e:slowdl and e2e:dlmemory):
// `BmbDownloadPartsDB` v1, store `parts` keyed by [key, run, index].
// The database itself must be the APP's: the sweep opens it 15 s after the
// first good library read, and this section waits for that before it writes.
{
  const { page: p6 } = await launchChrome({ name: 'downloads-parts', autoplay: true, args: ['--window-size=1200,900'] });
  const ex6 = [];
  p6.on((m) => { if (m.method === 'Runtime.exceptionThrown') ex6.push(m.params.exceptionDetails?.exception?.description ?? ''); });
  // The refused file's ENCLOSURE is served, through CDP, so its fallback can be
  // seen to PLAY: a 120 s WAV, with byte ranges. Every other host stays unreachable.
  const STREAM = (() => {
    const n = 120 * 8000, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24);
    b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(((i * 53) % 1800) - 900, 44 + i * 2);
    return b;
  })();
  p6.on((m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(m.params.request.headers ?? {}).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
    const s0 = range ? +range[1] : 0;
    const e0 = range && range[2] ? Math.min(+range[2], STREAM.length - 1) : STREAM.length - 1;
    const headers = [
      { name: 'Content-Type', value: 'audio/wav' }, { name: 'Accept-Ranges', value: 'bytes' },
      { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Length', value: String(e0 - s0 + 1) },
      ...(range ? [{ name: 'Content-Range', value: `bytes ${s0}-${e0}/${STREAM.length}` }] : []),
    ];
    void p6.send('Fetch.fulfillRequest', {
      requestId: m.params.requestId, responseCode: range ? 206 : 200, responseHeaders: headers,
      body: STREAM.subarray(s0, e0 + 1).toString('base64'),
    });
  });
  await p6.send('Page.enable'); await p6.send('Runtime.enable');
  await p6.send('Fetch.enable', { patterns: [{ urlPattern: '*://example.invalid/parts-refused.wav*' }] });
  await p6.send('Page.navigate', { url: `${APP}/downloads` });
  await loaded(p6, EMPTY);

  const made = await p6.until(`indexedDB.databases().then((l) => l.some((d) => d.name === 'BmbDownloadPartsDB'))`, 30000, 500);
  check('the app creates BmbDownloadPartsDB itself (the sweep, after the first good read)', made, true);
  const partsSchema = await p6.js(`new Promise((resolve) => {
    const r = indexedDB.open('BmbDownloadPartsDB');
    r.onsuccess = () => {
      const db = r.result;
      const names = [...db.objectStoreNames].sort();
      const shape = (n) => { if (!names.includes(n)) return null; const s = db.transaction(n).objectStore(n); return { keyPath: s.keyPath, indexes: [...s.indexNames] }; };
      const out = { version: db.version, names, parts: shape('parts'), partials: shape('partials') };
      db.close();
      resolve(out);
    };
    r.onerror = () => resolve({ error: String(r.error) });
  })`);
  check('...at v1, two stores, the parts keyed by [key, run, index], no index anywhere', partsSchema, {
    version: 1, names: ['partials', 'parts'],
    parts: { keyPath: ['key', 'run', 'index'], indexes: [] },
    partials: { keyPath: 'key', indexes: [] },
  });

  const OLD = { url: 'https://example.invalid/parts-old.wav', guid: 'e2e-parts-old', title: 'Parts Old Way', feed: 'e2e-parts-old-feed' };
  const GOOD = { url: 'https://example.invalid/parts-good.wav', guid: 'e2e-parts-good', title: 'Parts Good', feed: 'e2e-parts-good-feed' };
  const BROKEN = { url: 'https://example.invalid/parts-broken.wav', guid: 'e2e-parts-broken', title: 'Parts Broken', feed: 'e2e-parts-broken-feed' };
  const REFUSED = { url: 'https://example.invalid/parts-refused.wav', guid: 'e2e-parts-refused', title: 'Parts Refused', feed: 'e2e-parts-refused-feed' };
  const HOUR = 60 * 60 * 1000;
  // Shared by the seed and the checks below: open by name, never through the app.
  const IDB = `
    const openDb = (name) => new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = (db, store, range) => new Promise((res, rej) => { const q = db.transaction(store).objectStore(store).getAll(range); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const put = (db, store, rows) => new Promise((res, rej) => { const tx = db.transaction(store, 'readwrite'); for (const r of rows) tx.objectStore(store).put(r); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    const sum = async (blob) => { const b = new Uint8Array(await blob.arrayBuffer()); let h = 0; for (let i = 0; i < b.length; i++) h = (h * 31 + b[i]) >>> 0; return h; };
  `;
  const seeded = await p6.js(`(async () => {
    ${IDB}
    // A 60 s WAV whose samples are not all alike, so parts joined in the wrong
    // order cannot sum to the same checksum.
    const wav = (sec, rate = 8000) => {
      const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
      v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, ((i * 37) % 2000) - 1000, true);
      return new Blob([buf], { type: 'audio/wav' });
    };
    const cut = (blob, key, run, sizes, writtenAt) => {
      const rows = []; let start = 0;
      sizes.forEach((bytes, index) => { rows.push({ key, run, index, start, bytes, blob: blob.slice(start, start + bytes), writtenAt }); start += bytes; });
      return rows;
    };
    const now = Date.now();
    const file = wav(60);
    const size = file.size;
    const three = [400000, 400000, size - 800000];
    const parts = await openDb('BmbDownloadPartsDB');
    const recs = await openDb('BmbDownloadsDB');
    const cache = await caches.open('bmb-downloads-v1');
    // Stored under a HOSTILE host type, as the Cache path kept a direct
    // download's raw content-type before #824: the reader must re-type it.
    await cache.put(${JSON.stringify(OLD.url)}, new Response(file, { headers: { 'content-type': 'text/html' } }));
    await put(parts, 'parts', [
      ...cut(file, ${JSON.stringify(GOOD.url)}, 'run-good', three, now - 2 * ${HOUR}),
      // Two orphan runs of the same file: one quiet for two hours, one written a moment ago.
      ...cut(file, ${JSON.stringify(GOOD.url)}, 'run-old', [400000, 400000], now - 2 * ${HOUR}),
      ...cut(file, ${JSON.stringify(GOOD.url)}, 'run-young', [400000], now),
      // The middle part is missing.
      ...cut(file, ${JSON.stringify(BROKEN.url)}, 'run-b', three, now).filter((p) => p.index !== 1),
      // Whole, and not audio: the element refuses it.
      ...cut(new Blob([new Uint8Array(size).fill(7)], { type: 'audio/wav' }), ${JSON.stringify(REFUSED.url)}, 'run-r', three, now),
    ]);
    await put(parts, 'partials', [{ key: 'https://example.invalid/parts-partial.wav', run: 'run-p' }]);
    let t = 1;
    const rec = (e, extra) => ({
      key: e.url, enclosureUrl: e.url, enclosureType: 'audio/wav', sizeBytes: size,
      createdAt: t++, itemGuid: e.guid, feedGuid: e.feed, feedId: 434300 + t,
      episodeId: 930000000 + t, title: e.title, feedTitle: e.title + ' Show', duration: 60, feedMedium: '', ...extra,
    });
    await put(recs, 'downloads', [
      rec(${JSON.stringify(OLD)}, {}),
      rec(${JSON.stringify(GOOD)}, { store: 'parts', partsRun: 'run-good', storedType: 'audio/wav' }),
      rec(${JSON.stringify(BROKEN)}, { store: 'parts', partsRun: 'run-b', storedType: 'audio/wav' }),
      rec(${JSON.stringify(REFUSED)}, { store: 'parts', partsRun: 'run-r', storedType: 'audio/wav' }),
    ]);
    parts.close(); recs.close();
    return { size, sum: await sum(file) };
  })()`);
  check('four downloads seeded: one the old way, three as parts', typeof seeded?.sum, 'number');

  await p6.send('Page.navigate', { url: `${APP}/downloads` });
  let loadedAt = Date.now();
  await p6.until(`!!document.querySelector('button[aria-label="Play ${GOOD.title}"]')`, 15000);

  const stored = (url) => p6.js(`(async () => {
    ${IDB}
    const recs = await openDb('BmbDownloadsDB');
    const parts = await openDb('BmbDownloadPartsDB');
    const rec = (await all(recs, 'downloads')).some((r) => r.key === ${JSON.stringify(url)});
    const runs = [...new Set((await all(parts, 'parts', IDBKeyRange.bound([${JSON.stringify(url)}], [${JSON.stringify(url)}, []]))).map((p) => p.run + ':' + p.index))].sort();
    recs.close(); parts.close();
    return { rec, parts: runs };
  })()`);
  const press = (title) => p6.js(`(() => { const b = document.querySelector('button[aria-label="Play ${title}"]'); b && b.click(); return !!b; })()`);
  const el = () => p6.js(`(() => { const a = document.querySelector('audio'); return a ? { src: a.src, blob: a.src.startsWith('blob:'), t: a.currentTime, d: a.duration, paused: a.paused, err: a.error ? a.error.code : null } : null; })()`);

  check('the old-way download has a Play control', await press(OLD.title), true);
  check('...and plays from local bytes, all 60 s of it',
    await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src.startsWith('blob:') && !a.paused && a.duration > 59; })()`, 10000), true);
  // The URL is this origin's: a stored `text/html` must never come back as one
  // (`blobMediaType` in getObjectUrl); the feed's enclosure type replaces it.
  check('...as the feed\'s audio type, never the stored text/html',
    await p6.js(`fetch(document.querySelector('audio').src).then((r) => r.blob()).then((b) => b.type).catch((e) => String(e))`), 'audio/wav');

  check('the parts download has a Play control', await press(GOOD.title), true);
  check('...and plays from local bytes, all 60 s of it',
    await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src.startsWith('blob:') && !a.paused && a.duration > 59 && a.currentTime < 30; })()`, 10000), true);
  // One retry, LOGGED: twice (PR 2 and PR 3 of #821) this `fetch` of the
  // playing blob: URL failed ("Failed to fetch") with another heavy Chrome
  // running beside this one, while the element went on reading the same parts.
  // 240 reads during deletes in one store did not fail (2026-12-06), so the
  // sweep is not the cause. Alone it has never failed.
  const readJoined = () => p6.js(`(async () => { ${IDB} try { const b = await (await fetch(document.querySelector('audio').src)).blob(); return { size: b.size, type: b.type, sum: await sum(b) }; } catch (e) { return { error: String(e), src: document.querySelector('audio')?.src }; } })()`);
  let joined = await readJoined();
  if (joined?.error) {
    console.log(`  (the join read failed once and is retried: ${joined.error})`);
    await wait(1000);
    joined = await readJoined();
  }
  check('...its three parts join to the very file, in order, with the stored type', joined, { size: seeded?.size, type: 'audio/wav', sum: seeded?.sum });
  // The last part starts at byte 800,000: (800000 - 44) / 16000 = 49.997 s.
  await p6.js(`(() => { document.querySelector('audio').currentTime = 55; return true; })()`);
  const inLast = await p6.until(`(() => { const a = document.querySelector('audio'); return a.currentTime > 56 && !a.paused && !a.error; })()`, 6000);
  check('...and a seek into its LAST part plays on', inLast, true);

  check('a parts download with a missing part has a Play control', await press(BROKEN.title), true);
  await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src === ${JSON.stringify(BROKEN.url)}; })()`, 10000);
  check('...streams instead (the enclosure, not a blob)', (await el())?.src, BROKEN.url);
  await wait(500);
  check('...and is forgotten: no record, no part left', await stored(BROKEN.url), { rec: false, parts: [] });

  // On a FRESH page with an EMPTY player, at phone width: the fault below
  // needs an element that holds no source when the press runs `play()`. So the
  // page must not reopen the last episode (`bmb:now_playing`): it reopens the
  // dead stream above, and a press after a dead item is refused at once, before
  // the download's source attaches — an older fault of its own, not this one.
  await p6.js(`(localStorage.removeItem('bmb:now_playing'), true)`);
  await p6.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await p6.send('Page.navigate', { url: `${APP}/downloads` });
  loadedAt = Date.now();
  await p6.until(`!!document.querySelector('button[aria-label="Play ${REFUSED.title}"]')`, 15000);
  check('the player is empty before the press', await p6.js(`!document.querySelector('audio')`), true);
  check('a parts download the element refuses has a Play control', await press(REFUSED.title), true);
  const fellBack = await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src === ${JSON.stringify(REFUSED.url)}; })()`, 10000);
  check('...streams instead, once refused', fellBack, true);
  // The refused file's own play() calls are rejected AFTER the fallback parked
  // the element. The one made before its bytes attached saw an empty element,
  // and once read as current and paused the store: the stream sat at 0:00
  // under ▶ (`pauseIfStillCurrent`).
  const streams = await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src === ${JSON.stringify(REFUSED.url)} && !a.paused && a.currentTime > 1; })()`, 10000);
  check('...and the stream PLAYS: the refused file\'s play() calls do not pause it', streams, true);
  if (!streams) {
    console.log('         element:', JSON.stringify(await el()));
    console.log('         playback log, last 30 lines:');
    for (const l of JSON.parse((await p6.js(`localStorage.getItem('bmb:plog:device') || '[]'`)) || '[]').slice(-30)) console.log('           ' + l);
  }
  await p6.js(`(() => { const a = document.querySelector('audio'); a && a.pause(); return true; })()`);
  await p6.send('Emulation.clearDeviceMetricsOverride');
  const plog = await p6.js(`localStorage.getItem('bmb:plog:device') || ''`);
  check('...and the playback log says why (src.localfail)', /src\.localfail/.test(plog), true);
  check('...and its download is KEPT for the next play', await stored(REFUSED.url), { rec: true, parts: ['run-r:0', 'run-r:1', 'run-r:2'] });

  // The sweep runs once per page load, 15 s after its first good read.
  await wait(Math.max(0, loadedAt + 18000 - Date.now()));
  check('the sweep deleted the run quiet for two hours, and kept the young run and the live one',
    await stored(GOOD.url), { rec: true, parts: ['run-good:0', 'run-good:1', 'run-good:2', 'run-young:0'] });

  // Delete after playing takes the parts; the element that just played them
  // still replays (docs/downloads.md, "The bytes go; the playing element does
  // not notice" — measured here for IndexedDB Blobs).
  await p6.js(`(() => { document.querySelector('button[role="switch"]').click(); return true; })()`);
  await wait(300);
  check('delete after playing is ON', await p6.js(`localStorage.getItem('bmb:dl_delete_played')`), '1');
  await press(GOOD.title);
  await p6.until(`(() => { const a = document.querySelector('audio'); return !!a && a.src.startsWith('blob:') && !a.paused && a.duration > 59; })()`, 10000);
  await p6.js(`(() => { const a = document.querySelector('audio'); a.currentTime = a.duration - 2; return true; })()`);
  check('the parts download plays to the end', await p6.until(`document.querySelector('audio').ended`, 10000), true);
  await wait(1500);
  check('...and its record and EVERY part go', await stored(GOOD.url), { rec: false, parts: [] });
  const replay = await p6.js(`(async () => {
    const a = document.querySelector('audio');
    if (!a.src.startsWith('blob:')) return 'no blob';
    a.currentTime = 0;
    const play = document.querySelector('${MINI_BAR} button[aria-label="Play"]');
    if (!play) return 'no Play button';
    play.click();
    await new Promise((r) => setTimeout(r, 2500));
    return a.currentTime > 1 && !a.error ? 'replays' : 'stuck at ' + a.currentTime + ' err ' + (a.error && a.error.code);
  })()`);
  check('...and the element that played them still replays', replay, 'replays');
  await p6.js(`(() => { document.querySelector('button[role="switch"]').click(); return true; })()`);
  await wait(300);

  // DELETE ALL: two presses. Every record, every part, every partials row.
  await p6.send('Page.navigate', { url: `${APP}/downloads` });
  await p6.until(`[...document.querySelectorAll('button')].some((x) => /DELETE ALL/.test(x.textContent || ''))`, 15000);
  await p6.js(`[...document.querySelectorAll('button')].find((x) => /DELETE ALL/.test(x.textContent || ''))?.click(); true`);
  await wait(400);
  await p6.js(`[...document.querySelectorAll('button')].find((x) => /REALLY DELETE ALL/.test(x.textContent || ''))?.click(); true`);
  await wait(2500);
  const left = await p6.js(`(async () => {
    ${IDB}
    const recs = await openDb('BmbDownloadsDB');
    const parts = await openDb('BmbDownloadPartsDB');
    const out = { records: (await all(recs, 'downloads')).length, parts: (await all(parts, 'parts')).length, partials: (await all(parts, 'partials')).length };
    recs.close(); parts.close();
    return out;
  })()`);
  check('DELETE ALL empties the records, the parts and the partials', left, { records: 0, parts: 0, partials: 0 });
  check('no uncaught exceptions in the parts browser', ex6, []);
  await p6.close();
}

check('no uncaught exceptions overall', exceptions, []);
console.log(t.fails ? `\nDOWNLOADS E2E FAILED (${t.fails})` : '\nDOWNLOADS E2E OK');
await exit(t.fails ? 1 : 0);
