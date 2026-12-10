// A `musicL` playlist shows EVERY track once it is open, with no LOAD MORE
// press, and its DOWNLOAD PLAYLIST sits on the row of ⤮ and ↻, driven in a real
// browser against canned `/api/*` answers.
//
// THE ASK (Chad, 2026-12-10, Nate Johnivan's 160-track playlist): "is there a
// reason why it only shows so many at a time and I have to go to the bottom and
// hit show more … we can just load it once, when I go view the page", and "Can
// the download info just be to the right of that since there's empty space".
//
// WHAT IT PINS:
//   1. A 161-row playlist (160 tracks + 1 Podcast Index does not hold): every
//      row is listed with no press, in 3 requests (page 0 at limit=50, then two
//      at limit=100), one at a time; no "Load more tracks" button ever shows,
//      and the "loading tracks… N of M" line shows while pages load and goes.
//   2. Scroll to the bottom, play the second-to-last track, and ⏭ moves to the
//      last one: the queue holds the whole list.
//   3. A 400-track playlist: every row in 5 requests, all back to back.
//   4. Phone emulation (390×844): no sideways overflow; DOWNLOAD PLAYLIST is on
//      the row of ⤮ and ↻, to their right, and so is its question after a press.
//   5. Phone: DOWNLOAD every track (canned audio) with no further page read;
//      "✓ All 160 tracks downloaded" and its "1 track is left out" line sit
//      there too.
//
// Every `/api/*` request is answered from a canned body (each playlist page
// after a 600 ms wait, like a real resolve), so this needs no Podcast Index key
// and no network. The tab is muted. No boost is sent.
//
//   npm run dev   (or `npm run build && npm run start`; any server on BMB_APP)
//   BMB_APP=http://localhost:3000 npm run e2e:playlistall
//   SHOTS=<dir> also saves the review-gate shots there: playlist-desktop.png
//   (1280×800), playlist-phone.png, playlist-question-phone.png and
//   playlist-downloaded-phone.png, playlist-loading-phone.png (390×844, scale 3).

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.BMB_APP ?? process.env.E2E_APP ?? 'http://localhost:3000';
const SHOTS = process.env.SHOTS ?? '';
const PAGE_WAIT_MS = 600;
const AUDIO = readFileSync(new URL('../public/boost.mp3', import.meta.url));

/** Two playlists, by guid: the size of Nate's list, and one past 300. */
const LISTS = {
  'bdf5a0f9-d803-5d6d-81b6-d99bfba58e41': { tracks: 160, unresolved: 1 },
  'bdf5a0f9-d803-5d6d-81b6-d99bfba58e42': { tracks: 400, unresolved: 0 },
};
const podcastOf = (guid) => ({
  id: 7683000 + Object.keys(LISTS).indexOf(guid), podcastGuid: guid,
  title: `E2E Playlist ${LISTS[guid].tracks}`, author: 'E2E', description: '',
  medium: 'musicl', url: `https://example.com/e2e-all-${guid}.xml`, image: '',
});
const rowsOf = (guid) => {
  const p = podcastOf(guid);
  const rows = [];
  for (let n = 0; n < LISTS[guid].tracks; n += 1) {
    rows.push({
      id: 1000 + n, guid: `track-${n}`, podcastGuid: `album-${n % 40}`, title: `Track ${n}`,
      enclosureUrl: `https://media.e2e.invalid/t-${n}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: AUDIO.length, feedId: p.id,
      datePublished: 1697414400 + n, duration: 1,
    });
  }
  for (let n = 0; n < LISTS[guid].unresolved; n += 1) {
    rows.push({ id: -(5000 + n), guid: `gone-${n}`, podcastGuid: 'album-gone', title: '', enclosureUrl: '', feedId: p.id, unresolved: 'not-found' });
  }
  return rows;
};
const guidOfUrl = (url) => Object.keys(LISTS).find((g) => url.includes(g));

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` or \`npm run build && npm run start\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);

const { page, close } = await launchChrome({ name: 'playlist-load-all', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until } = page;

// Every /api/playlist request: [offset, limit, startedAt, endedAt].
const asks = [];
let inFlight = 0;
let maxInFlight = 0;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
async function answer(pathname, q) {
  if (pathname === '/api/by-guid') {
    const g = guidOfUrl(q.toString());
    return [200, { podcast: g ? podcastOf(g) : null }];
  }
  if (pathname === '/api/feed') {
    const g = guidOfUrl(q.toString()) ?? Object.keys(LISTS).find((k) => String(podcastOf(k).id) === q.get('id'));
    return [200, { podcast: g ? podcastOf(g) : null, episodes: [] }];
  }
  if (pathname === '/api/playlist') {
    const g = guidOfUrl(q.get('url') ?? '');
    if (!g) return [404, { error: 'not found' }];
    const offset = Number(q.get('offset') ?? 0);
    const limit = Number(q.get('limit') ?? 100);
    const entry = [offset, limit, Date.now(), 0];
    asks.push(entry);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await wait(PAGE_WAIT_MS);
    inFlight -= 1;
    entry[3] = Date.now();
    const all = rowsOf(g);
    const rows = all.slice(offset, offset + limit);
    const next = offset + rows.length < all.length ? offset + rows.length : null;
    return [200, {
      podcast: podcastOf(g), episodes: rows, total: all.length, offset, nextOffset: next,
      notFound: rows.filter((r) => r.unresolved).length, couldNotAsk: 0, sourceShow: null,
    }];
  }
  if (pathname === '/api/live-shows') return [200, { items: [], unverifiedFeeds: 0, truncated: false }];
  return [200, {}];
}
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: 'https://media.e2e.invalid/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.hostname === 'media.e2e.invalid') {
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [
        { name: 'content-type', value: 'audio/mpeg' },
        { name: 'accept-ranges', value: 'none' },
        { name: 'content-length', value: String(AUDIO.length) },
      ],
      body: AUDIO.toString('base64'),
    });
    return;
  }
  const [status, body] = await answer(u.pathname, u.searchParams);
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: b64(body),
  });
});
await send('Page.enable');
await send('Runtime.enable');

const ROWS = `document.querySelectorAll('ul.divide-y > li').length`;
const LOAD_MORE = `[...document.querySelectorAll('button')].some((b) => /load more tracks/i.test(b.textContent ?? ''))`;
const STATUS = `[...document.querySelectorAll('[role=status]')].some((el) => /loading tracks…/.test(el.textContent ?? ''))`;

/** Open a playlist and wait for `want` rows; watches for a LOAD MORE button the whole time. */
async function openAll(guid, want, statusShot = '') {
  asks.length = 0;
  maxInFlight = 0;
  const t0 = Date.now();
  await send('Page.navigate', { url: `${APP}/?podcast=${guid}` });
  let sawButton = false;
  let sawStatus = false;
  let firstRowsAt = 0;
  let rows = 0;
  while (Date.now() - t0 < 60_000) {
    rows = (await js(ROWS)) ?? 0;
    if (rows > 0 && !firstRowsAt) firstRowsAt = Date.now();
    if (await js(LOAD_MORE)) sawButton = true;
    if (await js(STATUS)) {
      if (!sawStatus && statusShot) {
        await js(`[...document.querySelectorAll('[role=status]')].find((el) => /loading tracks…/.test(el.textContent ?? ''))?.scrollIntoView({ block: 'center' })`);
        await shot(statusShot);
      }
      sawStatus = true;
    }
    if (rows >= want) break;
    await wait(50);
  }
  return { rows, ms: Date.now() - t0, firstMs: firstRowsAt ? firstRowsAt - t0 : -1, sawButton, sawStatus };
}

async function shot(name) {
  if (!SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (r.result?.data) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}

try {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  // ----------------------------------------------------------------------------------
  section('1. A 161-row playlist lists every row with no press');
  const g160 = Object.keys(LISTS)[0];
  const a = await openAll(g160, 161);
  console.log(`     first rows ${a.firstMs} ms, all 161 rows ${a.ms} ms, requests ${JSON.stringify(asks.map(([o, l]) => [o, l]))}`);
  t.equal('all 161 rows are listed', a.rows, 161);
  t.ok('no "Load more tracks" button showed at any time', !a.sawButton);
  t.ok('the "loading tracks… N of M" line showed while pages loaded', a.sawStatus);
  await wait(300);
  t.ok('...and is gone when every row is in', !(await js(STATUS)));
  t.equal('3 requests: page 0 at 50, then pages of 100', asks.map(([o, l]) => [o, l]), [[0, 50], [50, 100], [150, 100]]);
  t.equal('one page at a time, never two at once', maxInFlight, 1);
  // From the first rows on screen, so the app's own start (slow on a dev server) is not counted.
  t.ok('every row within 4 s of the first rows (2 more pages of 600 ms)', a.ms - a.firstMs < 4_000, `${a.ms - a.firstMs} ms`);
  await js(`window.scrollTo(0, 0)`);
  await shot('playlist-desktop');

  // ----------------------------------------------------------------------------------
  section('2. Scroll to the bottom, play, and ⏭ through the end of the list');
  await js(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await wait(300);
  t.ok('the last track is on screen after the scroll', await js(`(() => {
    const row = [...document.querySelectorAll('ul.divide-y > li')].find((el) => el.textContent.includes('Track 159'));
    if (!row) return false;
    const r = row.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight;
  })()`));
  const clicked = await js(`(() => {
    const row = [...document.querySelectorAll('ul.divide-y > li')].find((el) => el.textContent.includes('Track 158'));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  t.ok('Track 158 was pressed', clicked);
  t.ok('the mini player plays Track 158', await until(`document.querySelector('[data-mini-player]')?.textContent?.includes('Track 158')`, 10000));
  const nextBtn = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '⏭' && b.offsetParent && !b.disabled)`;
  t.ok('⏭ is enabled on the second-to-last track', await until(`!!${nextBtn}`, 5000));
  await js(`${nextBtn}?.click()`);
  t.ok('⏭ moves to Track 159, the last track', await until(`document.querySelector('[data-mini-player]')?.textContent?.includes('Track 159')`, 10000));

  // ----------------------------------------------------------------------------------
  section('3. A 400-track playlist lists every row with no press');
  const g400 = Object.keys(LISTS)[1];
  const b = await openAll(g400, 400);
  console.log(`     first rows ${b.firstMs} ms, all 400 rows ${b.ms} ms, requests ${JSON.stringify(asks.map(([o, l]) => [o, l]))}`);
  t.equal('all 400 rows are listed', b.rows, 400);
  t.ok('no "Load more tracks" button showed at any time', !b.sawButton);
  t.equal('5 requests: page 0 at 50, then pages of 100', asks.map(([o, l]) => [o, l]), [[0, 50], [50, 100], [150, 100], [250, 100], [350, 100]]);
  const gaps = asks.slice(1).map((x, i) => x[2] - asks[i][3]);
  t.ok('the pages after page 0 run back to back (each starts within 1 s of the last)', gaps.every((ms) => ms < 1_000), JSON.stringify(gaps));
  t.ok('every row within 8 s of the first rows (4 more pages of 600 ms)', b.ms - b.firstMs < 8_000, `${b.ms - b.firstMs} ms`);

  // ----------------------------------------------------------------------------------
  section('4. Phone (390×844): no overflow, DOWNLOAD PLAYLIST to the right of ⤮ and ↻');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  const c = await openAll(g160, 161, 'playlist-loading-phone');
  console.log(`     phone: all 161 rows ${c.ms} ms`);
  t.equal('all 161 rows are listed on the phone', c.rows, 161);
  await js(`window.scrollTo(0, 0)`);
  await wait(300);
  t.ok('no sideways overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
    `${await js('document.documentElement.scrollWidth')} > ${await js('document.documentElement.clientWidth')}`);
  const ROW_GEOM = `(() => {
    const row = document.querySelector('[data-playlist-actions]');
    if (!row) return null;
    const kids = [...row.children];
    const btns = kids.filter((k) => k.tagName === 'BUTTON');
    const dl = kids.find((k) => /DOWNLOAD|Download/.test(k.textContent ?? ''));
    if (btns.length < 2 || !dl) return { kids: kids.length, btns: btns.length, dl: !!dl };
    const rep = btns[1].getBoundingClientRect();
    const d = dl.getBoundingClientRect();
    return { repRight: Math.round(rep.right), repTop: Math.round(rep.top), repBottom: Math.round(rep.bottom), dlLeft: Math.round(d.left), dlTop: Math.round(d.top), dlRight: Math.round(d.right), rowRight: Math.round(row.getBoundingClientRect().right), text: dl.textContent.trim().slice(0, 120) };
  })()`;
  const ready = await until(`(() => { const g = ${ROW_GEOM}; return !!(g && g.dlLeft); })()`, 10000);
  const g1 = await js(ROW_GEOM);
  console.log(`     row: ${JSON.stringify(g1)}`);
  t.ok('DOWNLOAD PLAYLIST renders in the playlist action row', ready, JSON.stringify(g1));
  t.ok('...to the right of ↻ REPEAT', g1 && g1.dlLeft >= g1.repRight, JSON.stringify(g1));
  t.ok('...on the same line (its top above the bottom of ↻)', g1 && g1.dlTop < g1.repBottom, JSON.stringify(g1));
  t.ok('...and inside the row', g1 && g1.dlRight <= g1.rowRight + 1, JSON.stringify(g1));
  await shot('playlist-phone');
  await js(`[...document.querySelectorAll('[data-playlist-actions] button')].find((b) => /DOWNLOAD PLAYLIST/.test(b.textContent ?? ''))?.click()`);
  t.ok('the press asks the question', await until(`/Download \\d+ tracks/.test(document.querySelector('[data-playlist-actions]')?.textContent ?? '')`, 5000),
    (await js(`document.querySelector('[data-playlist-actions]')?.textContent`)) ?? '');
  const g2 = await js(ROW_GEOM);
  console.log(`     question: ${JSON.stringify(g2)}`);
  t.ok('the question sits to the right of ↻ too, on the same line', g2 && g2.dlLeft >= g2.repRight && g2.dlTop < g2.repBottom, JSON.stringify(g2));
  t.ok('no sideways overflow with the question open', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await shot('playlist-question-phone');
  await js(`[...document.querySelectorAll('[data-playlist-actions] button')].find((b) => b.textContent.trim() === 'CANCEL')?.click()`);
  t.ok('CANCEL puts DOWNLOAD PLAYLIST back', await until(`/DOWNLOAD PLAYLIST/.test(document.querySelector('[data-playlist-actions]')?.textContent ?? '')`, 5000));

  // ----------------------------------------------------------------------------------
  section('5. Phone: every track downloaded, the state line stays on the row');
  const pressDl = (word) => js(`[...document.querySelectorAll('[data-playlist-actions] button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(word)}))?.click()`);
  const asksBeforePress = asks.length;
  await pressDl('↓DOWNLOAD PLAYLIST');
  await until(`[...document.querySelectorAll('[data-playlist-actions] button')].some((b) => b.textContent.trim() === 'DOWNLOAD')`, 5000);
  await pressDl('DOWNLOAD');
  const done = await until(`/All 160 tracks downloaded/i.test(document.querySelector('[data-playlist-actions]')?.textContent ?? '')`, 120000);
  t.ok('"✓ All 160 tracks downloaded" shows', done, (await js(`document.querySelector('[data-playlist-actions]')?.textContent`)) ?? '');
  const g3 = await js(ROW_GEOM.replace('/DOWNLOAD|Download/', '/downloaded/i'));
  console.log(`     done: ${JSON.stringify(g3)}`);
  t.ok('...with its "1 track is left out" line', /1 track is left out/.test(g3?.text ?? ''), JSON.stringify(g3));
  t.ok('...to the right of ↻ REPEAT, on the same line', g3 && g3.dlLeft >= g3.repRight && g3.dlTop < g3.repBottom, JSON.stringify(g3));
  t.ok('no sideways overflow', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  t.equal('the press read no page: it used the rows the list had loaded', asks.length - asksBeforePress, 0);
  await shot('playlist-downloaded-phone');
} finally {
  await close();
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
