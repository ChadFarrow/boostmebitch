// End-to-end for a favorited SONG that carries no image of its own, on /favorites.
//
// Usage:
//   npm run build && npm run start                # or `npm run dev`
//   APP_URL=http://127.0.0.1:3000 npm run e2e:favsongart
//
// THE BUG (full-code review 2026-11-19, a residual fixed 2026-11-28). A song
// saved with no `image` — `<FavTrackHeart>` saves the time split's, which a
// split may not have, and the hydrator never re-resolves an item this device
// already holds — drew a coloured LETTER on the favorites page. Add songs has
// shown its album's cover since #707 (`useParentFeeds`, `displayImage`); the
// favorites page used the same lookup for the medium only (#706), so the same
// song had its cover in one place and a letter in the other.
//
// THE FIX is display only: the item row draws `displayImage(row, parents)`, the
// parent feed's cover as Podcast Index reports it. Nothing is written to the
// store, so nothing reaches the kind:10333 event.
//
// WHAT IT PINS:
//   1. A titled song with a medium and no image draws an <img> of its album's
//      cover (on main: a letter, and no lookup at all, because the row has a
//      medium).
//   2. An episode with no image draws its show's cover.
//   3. Must still work: a song with its own image keeps it (here a file of the
//      app itself, which `/api/art` refuses as a local address, so the raw URL
//      — the ladder's next rung — is what loads).
//   4. Must still work: a song whose parent PI does not hold keeps the letter —
//      absent is never a guess.
//   5. The stored rows are byte for byte what was seeded: display only.
//   6. The cost is the batch door: ONE `/api/by-guid/batch` request, and no
//      per-guid `/api/by-guid` request.
//   7. Phone (390 wide, CDP `mobile: true`) and desktop (1280): no horizontal
//      overflow, and the covers above at both widths.
//
// Signed out on purpose: no key, so no relay write can happen. The parent
// lookups are read-only Podcast Index calls through the app's own API.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// Real parents, the ones `e2e:favparentmedium` reads (the IAM playlist's
// remote items, and Podcasting 2.0); each has a cover in Podcast Index.
const ALBUM = 'a53d97a2-21a9-5850-957f-20e6e1f1817b'; // Kiss Up - EP
const ALBUM_2 = '0bc8103c-7e22-5a59-b152-04af80746b49'; // No Way Back - Single
const SHOW = '917393e3-1b1e-5cef-ace4-edaa54e1f810'; // Podcasting 2.0
const NOBODY = '00000000-1111-4222-8333-444444444444'; // PI: not found

const OWN_IMAGE = `${APP}/hero.jpg`;
const ROWS = {
  noArt: { itemGuid: 'e5fd3601-e1c7-4bc8-a652-7b050f322802', feedGuid: ALBUM, title: 'E2E Song With No Art', podcastTitle: 'Kiss Up - EP', medium: 'music', addedAt: 4 },
  episode: { itemGuid: 'e2e-fav-song-art-episode', feedGuid: SHOW, title: 'E2E Episode With No Art', podcastTitle: 'Podcasting 2.0', medium: 'podcast', addedAt: 3 },
  ownArt: { itemGuid: 'b93c4a1f-5c84-482c-9ac3-b841405c20b0', feedGuid: ALBUM_2, title: 'E2E Song With Its Own Art', podcastTitle: 'No Way Back - Single', medium: 'music', image: OWN_IMAGE, addedAt: 2 },
  orphan: { itemGuid: 'e2e-fav-song-art-orphan', feedGuid: NOBODY, title: 'E2E Song Nobody Holds', podcastTitle: 'Gone Album', medium: 'music', addedAt: 1 },
};
const itemsSeed = Object.fromEntries(Object.values(ROWS).map((r) => [r.itemGuid, r]));

const { page } = await launchChrome({ name: 'favsongart', args: ['--disable-gpu'] });
const { send, js, until } = page;
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
const t = checker();
const pageErrors = [];
const requests = { batch: 0, single: 0 };
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
  }
  if (m.method === 'Network.requestWillBeSent') {
    const url = m.params.request.url;
    if (url.includes('/api/by-guid/batch')) requests.batch += 1;
    else if (/\/api\/by-guid\?/.test(url)) requests.single += 1;
  }
});

/** The cover of the row titled `title`: its <img> (loaded or not) or its letter. */
const cover = (title) => js(`(() => {
  const li = [...document.querySelectorAll('li')].find((el) => el.textContent.includes(${JSON.stringify(title)}));
  if (!li) return { row: false };
  const img = li.querySelector('img');
  // The cover is the first thing in the row's button: an <img>, or the letter tile.
  const tile = li.querySelector('button')?.firstElementChild;
  if (!img) return { row: true, img: false, letter: tile?.tagName === 'DIV' ? tile.textContent.trim() : null };
  return { row: true, img: true, src: img.currentSrc || img.src, loaded: img.complete && img.naturalWidth > 0 };
})()`);
const loadedImg = (title) => `(() => {
  const li = [...document.querySelectorAll('li')].find((el) => el.textContent.includes(${JSON.stringify(title)}));
  const img = li?.querySelector('img');
  return !!img && img.complete && img.naturalWidth > 0;
})()`;

async function covers(width) {
  // Each cover can take a proxy miss and a fallback; wait for the two that must load.
  await until(loadedImg(ROWS.noArt.title), 20000);
  await until(loadedImg(ROWS.ownArt.title), 20000);
  await until(loadedImg(ROWS.episode.title), 20000);
  const noArt = await cover(ROWS.noArt.title);
  t.ok(`${width}: the song with no image draws its album's cover`, noArt.img && noArt.loaded, JSON.stringify(noArt));
  t.ok(`${width}: ...not its own (it has none) and not the app's file`, noArt.img && !noArt.src.includes('hero.jpg'), JSON.stringify(noArt));
  const ep = await cover(ROWS.episode.title);
  t.ok(`${width}: the episode with no image draws its show's cover`, ep.img && ep.loaded, JSON.stringify(ep));
  const own = await cover(ROWS.ownArt.title);
  t.ok(`${width}: must still work — a song with its own image keeps it`, own.img && own.loaded && own.src.endsWith('/hero.jpg'), JSON.stringify(own));
  const orphan = await cover(ROWS.orphan.title);
  t.ok(`${width}: must still work — a song whose parent PI does not hold keeps the letter`, orphan.row && !orphan.img && orphan.letter === 'E', JSON.stringify(orphan));
  const o = await js(`JSON.stringify({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`).then(JSON.parse);
  t.ok(`${width}: no horizontal overflow`, o.sw <= o.cw, JSON.stringify(o));
}

console.log('\n1. Desktop (1280): the covers of four saved items');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `${APP}/privacy` });
await until('document.readyState === "complete"');
await js(`localStorage.clear();
  localStorage.setItem('bmb:favorites:guest', '{}');
  localStorage.setItem('bmb:favepisodes:guest', ${JSON.stringify(JSON.stringify(itemsSeed))});
  localStorage.setItem('bmb:fav_view', ${JSON.stringify(JSON.stringify({ tab: 'all', split: 'all', sort: 'recent' }))});
  1`);
const seeded = await js(`localStorage.getItem('bmb:favepisodes:guest')`);
requests.batch = 0; requests.single = 0;
await send('Page.navigate', { url: `${APP}/favorites` });
await until('document.readyState === "complete"');
await until(`!!document.querySelector('[aria-label="Filter favorites"]')`);
await until(`[...document.querySelectorAll('li')].some((el) => el.textContent.includes(${JSON.stringify(ROWS.orphan.title)}))`, 15000);
try { await covers('desktop'); } catch (e) { t.ok('desktop: the covers settle', false, String(e?.message ?? e)); }

console.log('\n2. Display only, and the batch door');
await wait(1000);
t.equal('the stored rows are byte for byte what was seeded', await js(`localStorage.getItem('bmb:favepisodes:guest')`), seeded);
t.equal('one /api/by-guid/batch request', requests.batch, 1);
t.equal('no per-guid /api/by-guid request', requests.single, 0);

console.log('\n3. Phone (390 × 844, CDP mobile: true)');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Page.reload');
await until('document.readyState === "complete"');
await until(`[...document.querySelectorAll('li')].some((el) => el.textContent.includes(${JSON.stringify(ROWS.orphan.title)}))`, 15000);
try { await covers('phone'); } catch (e) { t.ok('phone: the covers settle', false, String(e?.message ?? e)); }

t.ok('no uncaught exception in the page', pageErrors.length === 0, JSON.stringify(pageErrors));
await js(`localStorage.clear(); 1`);
console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);
