// End-to-end for `<PodcastCover repairGuid>` (lib/cover-repair.ts): a cover
// whose stored addresses are all dead asks ONCE for the feed's current cover.
//
// Usage:
//   npm run build && npm start                    # in another terminal
//   npm run e2e:coverrepair                       # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:coverrepair -- --headed --keep
//
// THE FAULT IT WAS WRITTEN AGAINST. Chad, 2026-12-08, on Podcasts › Top: "The
// Bowl After Bowl artwork isn't loading here." The publisher had moved the
// cover that day; the old podbean address answered 403 from its origin, while
// the Top count, `bmb:pmeta` and the read index behind `/api/by-guid/batch`
// each kept the old address for up to a week. The row drew its letter tile.
//
// WHAT IT PINS, with every network answer it reads stubbed (nothing leaves the
// machine, nothing is published, signed out):
//   1. a dead cover asks `/api/by-guid` once and ends on the new cover;
//   2. a cover that loads asks nothing;
//   3. a new cover that is dead too ends on the letter tile, after ONE ask;
//   4. a not-found answer ends on the letter tile, after one ask;
//   5. leaving the page and coming back (no reload) asks nothing more, and the
//      new cover still shows: the session map serves the remounted rows;
//   6. Podcasts › Recommended: a row named by guid and a row named by its feed
//      ADDRESS (Podcast Index does not hold the guid the podroll declares) each
//      ask once, by the guid of the record they show, never the declared one;
//   7. offline, a dead cover asks nothing and ends on the letter tile.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run build && npm start\` in another terminal.`);

const ART = 'https://art.e2e.invalid';
// A 2x2 PNG, so a loaded <img> has a natural width.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGNgYGD4z8DAwMAAAA4AAQKpvd8AAAAASUVORK5CYII=';

const G = {
  moved: 'e2e00000-0000-4000-8000-000000000001', // dead cover, current cover loads
  fine: 'e2e00000-0000-4000-8000-000000000002', // cover loads: no ask
  bothDead: 'e2e00000-0000-4000-8000-000000000003', // current cover is dead too
  gone: 'e2e00000-0000-4000-8000-000000000004', // /api/by-guid answers not found
};
const row = (guid, id, title, image, count) => ({ guid, id, title, author: 'E2E', medium: 'podcast', image, count });
const MF = {
  countedAt: Date.UTC(2026, 11, 8, 23, 0, 0),
  podcasts: [
    row(G.moved, 9001, 'Moved Cover', `${ART}/dead-moved.jpg`, 9),
    row(G.fine, 9002, 'Fine Cover', `${ART}/ok-fine.png`, 8),
    row(G.bothDead, 9003, 'Both Dead', `${ART}/dead-both.jpg`, 7),
    row(G.gone, 9004, 'Gone Feed', `${ART}/dead-gone.jpg`, 6),
  ],
  music: [],
};
// Podcasts › Recommended: one saved show whose podroll lists two shows.
const R = {
  source: 'e2e00000-0000-4000-8000-000000000010', // the saved show
  byGuid: 'e2e00000-0000-4000-8000-000000000011', // PI holds this guid
  declared: 'e2e00000-0000-4000-8000-000000000012', // PI does not hold this guid...
  real: 'e2e00000-0000-4000-8000-000000000013', // ...but holds the feed under this one
};
const R2_URL = `${ART}/rec-by-address.xml`;
const show = (guid, id, title, image) => ({ id, podcastGuid: guid, title, author: 'E2E', url: `${ART}/${id}.xml`, image, medium: 'podcast' });
/** `/api/by-guid/batch` (GET, by guid): a record, null (not found), or absent. */
const BATCH = {
  [R.source]: show(R.source, 9100, 'Rec Source', `${ART}/ok-source.png`),
  [R.byGuid]: show(R.byGuid, 9101, 'Rec By Guid', `${ART}/dead-rec1.jpg`),
  [R.declared]: null,
};
/** The same door as POST, by feed address (`url:` keys). */
const BY_ADDRESS = { [`url:${R2_URL}`]: show(R.real, 9102, 'Rec By Address', `${ART}/dead-rec2.jpg`) };
const PODROLLS = { [R.source]: [{ feedGuid: R.byGuid }, { feedGuid: R.declared, feedUrl: R2_URL }] };
const GUEST_FAVS = { [R.source]: { ...BATCH[R.source], addedAt: 1 } };

/** `/api/by-guid?guid=` (the repair's read): the feed's CURRENT record. */
const CURRENT = {
  [G.moved]: `${ART}/ok-moved-new.png`,
  [G.bothDead]: `${ART}/dead-both-new.jpg`,
  [R.byGuid]: `${ART}/ok-rec1-new.png`,
  [R.real]: `${ART}/ok-rec2-new.png`,
};

const asks = {};
const { page } = await launchChrome({
  name: 'coverrepair',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, on, until } = page;
const t = checker();
const pageErrors = [];
const b64 = (s) => Buffer.from(s).toString('base64');
const fulfill = (requestId, responseCode, type, body) => send('Fetch.fulfillRequest', {
  requestId, responseCode, responseHeaders: [{ name: 'content-type', value: type }], body,
});

on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  // `/api/art?url=<cover>` and the raw cover both carry the cover's name.
  const target = u.pathname === '/api/art' ? (u.searchParams.get('url') ?? '') : request.url;
  try {
    if (u.pathname === '/api/most-favorited') return void await fulfill(requestId, 200, 'application/json', b64(JSON.stringify(MF)));
    if (u.pathname === '/api/podrolls') return void await fulfill(requestId, 200, 'application/json', b64(JSON.stringify({ podrolls: PODROLLS })));
    if (u.pathname === '/api/by-guid/batch') {
      const keys = request.method === 'POST'
        ? (JSON.parse(request.postData ?? '{}').guids ?? [])
        : (u.searchParams.get('guids') ?? '').split(',');
      const table = request.method === 'POST' ? BY_ADDRESS : BATCH;
      const podcasts = {};
      for (const k of keys) if (k in table) podcasts[k] = table[k];
      return void await fulfill(requestId, 200, 'application/json', b64(JSON.stringify({ podcasts })));
    }
    if (u.pathname === '/api/by-guid') {
      const g = u.searchParams.get('guid') ?? '';
      asks[g] = (asks[g] ?? 0) + 1;
      const image = CURRENT[g];
      if (!image) return void await fulfill(requestId, 404, 'application/json', b64(JSON.stringify({ error: 'not found' })));
      return void await fulfill(requestId, 200, 'application/json', b64(JSON.stringify({
        podcast: { id: 9000, podcastGuid: g, title: 'x', author: 'E2E', url: `${ART}/feed.xml`, image, artwork: image, medium: 'podcast' },
      })));
    }
    if (target.startsWith(ART)) {
      if (target.includes('/dead-')) return void await fulfill(requestId, 403, 'text/plain', b64('Forbidden'));
      return void await fulfill(requestId, 200, 'image/png', PNG);
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request. Nothing to answer.
  }
});

await send('Page.enable');
await send('Runtime.enable');
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/most-favorited*', requestStage: 'Request' },
  { urlPattern: '*/api/podrolls*', requestStage: 'Request' },
  { urlPattern: '*/api/by-guid*', requestStage: 'Request' },
  { urlPattern: '*/api/art*', requestStage: 'Request' },
  { urlPattern: `${ART}/*`, requestStage: 'Request' },
] });
// Phone width first.
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

/** Each Top row: its title, and whether its cover is a loaded image or the letter tile. */
const COVERS = `JSON.stringify([...document.querySelectorAll('[data-most-favorited="podcasts"] li')].map((li) => {
  const img = li.querySelector('img');
  return {
    title: li.querySelector('[data-most-favorited-title]')?.textContent ?? '',
    img: img ? { src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0, pending: !img.complete } : null,
  };
}))`;
const covers = async () => JSON.parse(await js(COVERS));
const byTitle = (list, title) => list.find((c) => c.title === title);
/** A cover at rest: a loaded image or the tile, never an <img> still loading or one that failed. */
const atRest = `(() => { const c = JSON.parse(${COVERS}); return c.length === 4 && c.every((x) => !x.img || x.img.loaded); })()`;

async function load(path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === "complete"`, 30000);
}

// ---- online -----------------------------------------------------------------
console.log('\nonline, Podcasts › Top');
await load('/podcasts/most-favorited');
const rested = await until(atRest, 30000);
t.ok('every cover comes to rest (a loaded image or the letter tile)', rested, JSON.stringify(await covers()));
await wait(1500); // room for a second ask that must not come
let c = await covers();
const moved = byTitle(c, 'Moved Cover');
t.ok('1. a dead cover ends on the feed\'s CURRENT cover', moved?.img?.loaded && moved.img.src.includes('ok-moved-new.png'), JSON.stringify(moved));
t.equal('   ...after one /api/by-guid ask', asks[G.moved] ?? 0, 1);
const fine = byTitle(c, 'Fine Cover');
t.ok('2. a cover that loads keeps its own address', fine?.img?.loaded && fine.img.src.includes('ok-fine.png'), JSON.stringify(fine));
t.equal('   ...and asks nothing', asks[G.fine] ?? 0, 0);
t.equal('3. a current cover that is dead too ends on the letter tile', byTitle(c, 'Both Dead')?.img ?? null, null);
t.equal('   ...after ONE ask, not one per failure', asks[G.bothDead] ?? 0, 1);
t.equal('4. a not-found answer ends on the letter tile', byTitle(c, 'Gone Feed')?.img ?? null, null);
t.equal('   ...after one ask', asks[G.gone] ?? 0, 1);

// Leave Top by its tab row and come back, with no reload: every row mounts a
// NEW cover, whose stored address fails again. "Once per guid" is for this.
await js(`window.__e2eSameDocument = 1`);
await js(`document.querySelector('a[href="/podcasts/recommended"]')?.click()`);
const left = await until(`location.pathname === '/podcasts/recommended' && !document.querySelector('[data-most-favorited]')`, 15000);
await js(`document.querySelector('a[href="/podcasts/most-favorited"]')?.click()`);
const back = await until(`location.pathname === '/podcasts/most-favorited'`, 15000) && await until(atRest, 30000);
await wait(1500);
t.ok('5. left Top and came back in the same document', left && back && await js(`window.__e2eSameDocument === 1`));
t.equal('   ...and asked nothing more', [asks[G.moved], asks[G.bothDead], asks[G.gone], asks[G.fine] ?? 0], [1, 1, 1, 0]);
const remounted = byTitle(await covers(), 'Moved Cover');
t.ok('   ...and the new cover still shows', remounted?.img?.loaded && remounted.img.src.includes('ok-moved-new.png'), JSON.stringify(remounted));

// ---- Recommended --------------------------------------------------------------
console.log('\nPodcasts › Recommended');
await js(`localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(GUEST_FAVS))})`);
await load('/podcasts/recommended');
const REC = `JSON.stringify([...document.querySelectorAll('[data-recommended-row]')].map((li) => {
  const img = li.querySelector('img');
  return { guid: li.getAttribute('data-recommended-row'), img: img ? { src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 } : null };
}))`;
const recAtRest = `(() => { const c = JSON.parse(${REC}); return c.length === 2 && c.every((x) => x.img && x.img.loaded); })()`;
t.ok('two rows, each on a loaded image', await until(recAtRest, 40000), await js(REC));
await wait(1500);
const rec = JSON.parse(await js(REC));
const recOf = (g) => rec.find((r) => r.guid === g);
t.ok('6. a row named by guid ends on its current cover', recOf(R.byGuid)?.img?.src.includes('ok-rec1-new.png'), JSON.stringify(recOf(R.byGuid)));
t.equal('   ...after one ask', asks[R.byGuid] ?? 0, 1);
t.ok('   a row named by its feed address ends on its current cover', recOf(R.declared)?.img?.src.includes('ok-rec2-new.png'), JSON.stringify(recOf(R.declared)));
t.equal('   ...asked by the guid of the record it shows, once', asks[R.real] ?? 0, 1);
t.equal('   ...never by the guid the podroll declares', asks[R.declared] ?? 0, 0);
t.equal('   the saved show asks nothing', asks[R.source] ?? 0, 0);
const asked = Object.values(asks).reduce((a, b) => a + b, 0);

// ---- offline ----------------------------------------------------------------
// `navigator.onLine` false before any script runs; the stubs still answer, so
// the rows draw and every cover fails exactly as it did online.
console.log('\noffline (navigator.onLine false)');
const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => false });`,
});
await load('/podcasts/most-favorited');
const restedOff = await until(atRest, 30000);
await wait(1500);
c = await covers();
const askedOff = Object.values(asks).reduce((a, b) => a + b, 0) - asked;
t.ok('the rows draw', restedOff && c.length === 4, JSON.stringify(c));
t.equal('7. offline, a dead cover asks nothing', askedOff, 0);
t.equal('   ...and ends on the letter tile', byTitle(c, 'Moved Cover')?.img ?? null, null);
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

t.equal('no page error', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
