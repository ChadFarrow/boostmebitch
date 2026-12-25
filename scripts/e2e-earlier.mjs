// End-to-end for EARLIER, the second list on Podcasts › Following
// (components/earlier-episodes.tsx, lib/earlier-episodes.ts), signed out.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010     # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:earlier
//   ONLY=1,2,3 …                                             # some sections
//   SHOTS=/some/folder …                                     # pictures too
//
// Every `/api/new-episodes*`, `/api/feed`, `/api/art` and media answer is made
// here; Chrome resolves no other host. NOT DRIVEN: a real Podcast Index answer
// (`check:earlier` has its rule for `max`), an iPhone.

import { mkdirSync, writeFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const only = (process.env.ONLY ?? '').split(',').filter(Boolean).map(Number);
const runs = (n) => !only.length || only.includes(n);
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);
const show = (n, title = `Show ${n}`) => ({
  id: 8000 + n, podcastGuid: `e2e-earlier-${n}`, title, author: 'e2e', url: `https://feeds.example.invalid/${n}.xml`,
  image: `https://art.example.invalid/${n}.png`, medium: 'podcast', addedAt: 1700000000000 + n,
});
const ep = (n, days, title = `${n}: day ${days}`) => ({
  id: n * 1000 + days, guid: `e-${n}-${days}`, feedId: 8000 + n, title, datePublished: nowSec() - days * DAY - 600,
  duration: 3000, enclosureUrl: `https://media.example.invalid/${n}-${days}.wav`, enclosureType: 'audio/wav', enclosureLength: 4096,
});
const WAV = (() => { // 90 s of silence, so a resume has somewhere to go
  const n = 90 * 8000; const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b;
})();
/** The FEED's value block: what a play or a queue must carry. The rows never have it. */
const VALUE = { model: { type: 'lightning', method: 'keysend' }, destinations: [{ name: 'e2e host', address: '03'.padEnd(66, 'a'), type: 'node', split: 100 }] };

let feedEpisodes = {}; // feed id -> its episodes, newest first
let dead = new Set(); // feed ids the fill does not cover
let fillDown = false; let holdFill = null;
const asked = { fill: [], since: 0, latest: 0, feed: [] };
const errors = [];
const t = checker();
const { page } = await launchChrome({ name: 'earlier', args: ['--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
const { send, js, until } = page;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url); const q = u.searchParams;
  const json = (body, responseCode = 200) => send('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body) });
  const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
  const of = (id) => feedEpisodes[id] ?? [];
  try {
    if (u.pathname === '/api/new-episodes/earlier') {
      asked.fill.push(ids);
      if (holdFill) await holdFill;
      if (fillDown) return await json({ error: 'down' }, 500);
      const covered = ids.filter((id) => !dead.has(id));
      return await json({ episodes: covered.flatMap((id) => of(id).slice(0, 20)), covered });
    }
    if (u.pathname === '/api/new-episodes') {
      if (q.get('latest') === '1') { asked.latest += 1; return await json({ episodes: ids.flatMap((id) => of(id).slice(0, 1)), covered: ids, truncated: false }); }
      asked.since += 1;
      return await json({ episodes: ids.flatMap((id) => of(id).filter((e) => e.datePublished > Number(q.get('since')))), covered: ids, truncated: false });
    }
    if (u.pathname === '/api/feed') {
      const id = Number(q.get('id')); asked.feed.push(id);
      const n = id - 8000;
      return await json({ podcast: { ...show(n), value: VALUE }, episodes: of(id).map((e) => ({ ...e, enclosureUrl: `${e.enclosureUrl}?from=feed`, value: VALUE })) });
    }
    if (u.pathname === '/api/art') {
      return await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/svg+xml' }],
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#467"/></svg>').toString('base64') });
    }
    if (u.hostname === 'media.example.invalid') {
      // With ranges, or the browser cannot seek to a saved place.
      const range = /bytes=(\d+)-(\d*)/.exec(Object.entries(request.headers).find(([k]) => k.toLowerCase() === 'range')?.[1] ?? '');
      const from = range ? Number(range[1]) : 0; const to = range?.[2] ? Number(range[2]) : WAV.length - 1;
      return await send('Fetch.fulfillRequest', { requestId, responseCode: range ? 206 : 200, body: WAV.subarray(from, to + 1).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'audio/wav' }, { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Accept-Ranges', value: 'bytes' },
          { name: 'Content-Length', value: String(to - from + 1) }, ...(range ? [{ name: 'Content-Range', value: `bytes ${from}-${to}/${WAV.length}` }] : [])] });
    }
    await send('Fetch.continueRequest', { requestId });
  } catch { /* the page navigated away */ }
});
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Runtime.enable'); await send('Network.enable');
await send('Fetch.enable', { patterns: ['*/api/new-episodes*', '*/api/feed?*', '*/api/art*', '*media.example.invalid/*'].map((urlPattern) => ({ urlPattern })) });

const view = (width, height = 844) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 1000 });
/** The app's own switch: `bmb:theme` sets this attribute before the first paint. */
const theme = (v) => js(`document.documentElement.${v === 'light' ? "setAttribute('data-theme', 'light')" : "removeAttribute('data-theme')"}`);
const favs = (list) => JSON.stringify(Object.fromEntries(list.map((f) => [f.podcastGuid, f])));
async function seed(entries, { clear = true } = {}) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { ${clear ? 'localStorage.clear();' : ''} const s = ${JSON.stringify(entries)}; for (const k in s) localStorage.setItem(k, s[k]); return true; })()`);
}
async function open({ settle = true } = {}) {
  await send('Page.navigate', { url: `${APP}/podcasts` });
  await until('document.readyState === "complete"');
  if (settle) { await until(`!!document.querySelector('[data-earlier]')`, 10000); await wait(1600); await until(`!/Getting the/.test(document.querySelector('[data-earlier-state]')?.textContent ?? '')`, 10000); await wait(150); }
}
const state = () => js(`document.querySelector('[data-earlier-state]')?.innerText ?? null`);
const TITLE = '.font-display.line-clamp-2';
const early = () => js(`[...document.querySelectorAll('[data-earlier] li')].map((li) => li.querySelector('${TITLE}').textContent)`);
const fresh = () => js(`[...document.querySelectorAll('#fav-new-list li')].map((li) => li.querySelector('${TITLE}').textContent)`);
const rowText = (title) => js(`[...document.querySelectorAll('[data-earlier] li')].find((li) => li.textContent.includes(${JSON.stringify(title)}))?.innerText ?? ''`);
const press = (label) => js(`(() => { const b = [...document.querySelectorAll('main button')].find((x) => (x.getAttribute('aria-label') || x.textContent.trim()).startsWith(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
const disk = (k) => js(`JSON.parse(localStorage.getItem(${JSON.stringify(k)}) || 'null')`);
const badge = () => js(`[...document.querySelectorAll('nav a')].map((a) => a.getAttribute('aria-label') || a.textContent).find((x) => /podcasts/i.test(x)) ?? ''`);
const overflow = () => js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
async function shot(name) {
  if (!SHOTS) return;
  const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
}
/** A record from before EARLIER: marks at `days` ago for each show, one row waiting. */
const oldRecord = (shows, { days = 1, rows = [], dismissed = [], checkedAt = 0 } = {}) => JSON.stringify({
  checkedAt, marks: Object.fromEntries(shows.map((s) => [s.podcastGuid, nowSec() - days * DAY])),
  seeded: Object.fromEntries(shows.map((s) => [s.podcastGuid, nowSec() - 30 * DAY])), rows, dismissed,
});
const reset = (eps) => { feedEpisodes = eps; dead = new Set(); fillDown = false; holdFill = null; asked.fill = []; asked.since = 0; asked.latest = 0; asked.feed = []; };
await view(390);

if (runs(1)) {
  console.log('\n1. no show, and one show');
  reset({}); await seed({}); await open({ settle: false }); await wait(2500);
  t.equal('no show: no EARLIER and no request', [await js(`!!document.querySelector('[data-earlier]')`), asked.fill.length], [false, 0]);
  const S = show(1, 'Homegrown Hits'); const E = [ep(1, 2, 'Episode 164'), ep(1, 9, 'Episode 163'), ep(1, 16, 'Episode 162')];
  reset({ 8001: E }); await seed({ 'bmb:favorites:guest': favs([S]) }); await open();
  t.equal('NEW EPISODES has the latest, EARLIER the rest', [await fresh(), await early()], [['Episode 164'], ['Episode 163', 'Episode 162']]);
  t.ok('a row says show, date, age and length', /Homegrown Hits[\s\S]*9 days[\s\S]*50/.test(await rowText('Episode 163')), await rowText('Episode 163'));
  t.equal('one fill request', asked.fill, [[8001]]);
  t.ok('no ✕ and no CLEAR in EARLIER', await js(`![...document.querySelectorAll('[data-earlier] button')].some((b) => /^(remove|clear)/i.test(b.getAttribute('aria-label') || b.textContent))`));
  const marksBefore = (await disk('bmb:newmarks:guest')).marks;
  await press('Clear new episodes'); await wait(200);
  t.equal('CLEAR moves it to EARLIER, on top', [await fresh(), await early()], [[], ['Episode 164', 'Episode 163', 'Episode 162']]);
  t.equal('the marks did not move', (await disk('bmb:newmarks:guest')).marks, marksBefore);
  t.ok('no number on the tab', !/\d/.test(await badge()), await badge());
  await shot('one-show-390');
  await open(); t.equal('a reload asks no fill again, and the list stays', [asked.fill.length, await early()], [1, ['Episode 164', 'Episode 163', 'Episode 162']]);
  // Opened by title, and Back.
  await js(`[...document.querySelectorAll('[data-earlier] li button')].find((b) => !b.dataset.coverPlay && b.textContent.includes('Episode 163')).click()`);
  t.ok('the row opens its episode', await until(`location.pathname === '/podcasts/view' && document.body.innerText.includes('Episode 163')`, 8000));
}

if (runs(2)) {
  console.log('\n2. ✕, queue, download, play, played');
  const S = show(1, 'Homegrown Hits'); const E = [2, 9, 16, 23, 30].map((d) => ep(1, d));
  const pk = (d) => `e2e-earlier-1::e-1-${d}`;
  reset({ 8001: E });
  await seed({ 'bmb:favorites:guest': favs([S]), 'bmb:newmarks:guest': oldRecord([S], { days: 2, rows: [E[0]], checkedAt: Date.now() }) });
  await open();
  t.equal('an old record: its row stays in NEW EPISODES', [await fresh(), await early()], [['1: day 2'], ['1: day 9', '1: day 16', '1: day 23', '1: day 30']]);
  await press('Remove 1: day 2 from new episodes'); await wait(200);
  t.equal('✕ moves the row', [await fresh(), (await early())[0]], [[], '1: day 2']);
  await press('Add 1: day 9 to the queue');
  t.ok('queued', await until(`(JSON.parse(localStorage.getItem('bmb:listen_queue:guest') || '[]')).length === 1`, 8000));
  t.ok('through the feed, not from the row', asked.feed.includes(8001), asked.feed);
  t.ok('and the row stays', (await early()).includes('1: day 9'));
  const dl = await js(`[...document.querySelectorAll('[data-earlier] li')][2].querySelector('button[aria-label^="Download"]')?.click() ?? true`);
  t.ok('a download starts and ends', dl && await until(`[...document.querySelectorAll('[data-earlier] li')][2].querySelector('button[aria-label*="emove"]') !== null`, 10000),
    await js(`[...[...document.querySelectorAll('[data-earlier] li')][2].querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`));
  await js(`[...document.querySelectorAll('[data-earlier] li')][3].querySelector('[data-cover-play]').click()`);
  t.ok('the cover plays', await until(`[...document.querySelectorAll('[data-earlier] li')][3].querySelector('[data-cover-play]')?.dataset.coverPlay === 'playing'`, 8000),
    await js(`[...document.querySelectorAll('[data-earlier] [data-cover-play]')].map((b) => b.dataset.coverPlay)`));
  t.ok('the FEED\'s episode, which names its payee, not the row', await js(`[...document.querySelectorAll('audio')].some((a) => a.src.includes('from=feed'))`),
    await js(`[...document.querySelectorAll('audio')].map((a) => a.src)`));
  // DOWNLOAD + QUEUE ALL.
  reset({ 8001: E });
  await seed({ 'bmb:favorites:guest': favs([S]), 'bmb:newmarks:guest': oldRecord([S], { days: 2, rows: E.slice(0, 2), checkedAt: Date.now() }) });
  await open();
  await js(`[...document.querySelectorAll('#fav-new-list button')].find((b) => /QUEUE ALL/.test(b.textContent)).click()`); await wait(300);
  await js(`[...document.querySelectorAll('#fav-new-list button')].find((b) => /^DOWNLOAD \\+ QUEUE$/.test(b.textContent.trim()))?.click()`);
  await until(`document.querySelectorAll('#fav-new-list li').length === 0`, 10000);
  t.equal('DOWNLOAD + QUEUE ALL moves its rows', [await fresh(), (await early()).slice(0, 3)], [[], ['1: day 2', '1: day 9', '1: day 16']]);
  // Half played and played, as the player writes them (`resumeKey`).
  reset({ 8001: E });
  await seed({
    'bmb:favorites:guest': favs([S]), 'bmb:newmarks:guest': oldRecord([S], { days: 0, checkedAt: Date.now() }),
    'bmb:resume': JSON.stringify({ [pk(9)]: { t: 40, d: 90, at: Date.now() } }), 'bmb:played': JSON.stringify({ [pk(16)]: Date.now() }),
  });
  await open();
  t.ok('a half-played row says what is left', /left|stopped at/.test(await rowText('1: day 9')), await rowText('1: day 9'));
  t.ok('a played row says PLAYED', /✓ PLAYED/.test(await rowText('1: day 16')), await rowText('1: day 16'));
  t.ok('another says neither', !/left|PLAYED/.test(await rowText('1: day 23')), await rowText('1: day 23'));
  await js(`[...document.querySelectorAll('[data-earlier] li')][1].querySelector('[data-cover-play]').click()`);
  t.ok('the cover resumes at the saved place', await until(`[...document.querySelectorAll('audio')].some((a) => !a.paused && a.currentTime >= 38)`, 8000),
    await js(`[...document.querySelectorAll('audio')].map((a) => [a.paused, a.currentTime, a.src.slice(-30)])`));
}

if (runs(3)) {
  console.log('\n3. a daily and a monthly show, a show that does not answer');
  const D = show(1, 'Daily Show'); const M = show(2, 'Monthly Show'); const X = show(3, 'Silent Show');
  reset({ 8001: Array.from({ length: 89 }, (_, i) => ep(1, i + 1)), 8002: [ep(2, 25), ep(2, 55), ep(2, 85)] }); dead.add(8003);
  await seed({ 'bmb:favorites:guest': favs([D, M, X]), 'bmb:newmarks:guest': oldRecord([D, M, X], { days: 0, checkedAt: Date.now() }) });
  await open();
  t.ok('a first part, then SHOW MORE', (await early()).length === 12 && await js(`/show 11 more episodes/i.test(document.querySelector('[data-earlier]').innerText)`), await early());
  t.ok('the silent show is named as not answered', /Could not get the earlier episodes of 1 of your 3 shows/.test(await state()), await state());
  await shot('daily-monthly-390');
  await press('show 11 more'); await wait(200);
  const all = await early();
  t.equal('20 of the daily show, all 3 of the monthly one', [all.filter((x) => x.startsWith('1:')).length, all.filter((x) => x.startsWith('2:'))], [20, ['2: day 25', '2: day 55', '2: day 85']]);
  dead.clear(); feedEpisodes[8003] = [ep(3, 4)]; asked.fill = [];
  await press('Try again'); await until(`document.querySelector('[data-earlier]').innerText.includes('3: day 4')`, 5000);
  t.equal('Try again asks only that show', [asked.fill, (await early()).includes('3: day 4')], [[[8003]], true]);
  t.ok('and the sentence goes', !/Could not/.test(await state()), await state());
}

if (runs(4)) {
  console.log('\n4. nothing, loading, failed, offline');
  const S = [show(1), show(2)];
  const rec = () => ({ 'bmb:favorites:guest': favs(S), 'bmb:newmarks:guest': oldRecord(S, { days: 0, checkedAt: Date.now() }) });
  reset({}); let release; holdFill = new Promise((r) => { release = r; });
  await seed(rec()); await open({ settle: false }); await wait(2600);
  t.ok('while it asks: "Getting…", never "nothing"', /Getting the earlier episodes/.test(await state()) && !/No /.test(await state()), await state());
  release(); await wait(500);
  t.ok('every show answered: "No episodes"', /No episodes from your shows in the last 90 days/.test(await state()), await state());
  await shot('nothing-390');
  reset({}); fillDown = true; await seed(rec()); await open();
  t.ok('an outage is not "nothing"', /Could not get the earlier episodes of your shows/.test(await state()) && !/No episodes/.test(await state()), await state());
  await shot('failed-390');
  reset({}); dead.add(8002); await seed(rec()); await open();
  t.ok('one of two silent: no "nothing"', /1 of your 2 shows/.test(await state()) && !/No episodes/.test(await state()), await state());
  reset({}); await seed({ ...rec(), 'bmb:favorites:guest': favs([...S, { ...show(9), id: 0 }]) }); await open();
  t.ok('a show with no Podcast Index id yet limits the claim', /from the shows checked/.test(await state()), await state());
  { const noMedium = { ...show(9), id: 0 }; delete noMedium.medium;
    reset({}); await seed({ ...rec(), 'bmb:favorites:guest': favs([...S, noMedium]) }); await open();
    t.ok('also one with no medium', /from the shows checked/.test(await state()), await state()); }
  // The check asks 7 days back: an episode of day 15 past the mark comes from the fill alone.
  reset({ 8001: [ep(1, 15), ep(1, 45)] }); await seed({ ...rec(), 'bmb:newmarks:guest': oldRecord(S, { days: 44, checkedAt: Date.now() }) }); await open();
  t.equal('a monthly episode no check can bring is not in neither list', [await fresh(), await early()], [[], ['1: day 15', '1: day 45']]);
  reset({ 8001: [ep(1, 3)] }); await seed(rec()); await open();
  await js(`Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); window.dispatchEvent(new Event('offline'))`); await wait(200);
  t.ok('offline: the list stays, and says so', (await early()).length === 1 && /No connection\. This list can be out of date/.test(await state()), await state());
  reset({}); await seed(rec());
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (localStorage.getItem('e2e:offline')) Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true })` });
  await js(`localStorage.setItem('e2e:offline', '1')`); await open({ settle: false }); await wait(2500);
  t.ok('offline from the start: no request, and what to expect', asked.fill.length === 0 && /when you are online again/.test(await state()), await state());
}

if (runs(5)) {
  console.log('\n5. the check keeps it current; a full store');
  const S = [show(1)]; const old = [ep(1, 10), ep(1, 20)];
  reset({ 8001: old }); await seed({ 'bmb:favorites:guest': favs(S), 'bmb:newmarks:guest': oldRecord(S, { days: 10, checkedAt: Date.now() }) }); await open();
  t.equal('two rows', await early(), ['1: day 10', '1: day 20']);
  feedEpisodes[8001] = [ep(1, 0), ...old];
  await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:newmarks:guest')); r.checkedAt = 0; localStorage.setItem('bmb:newmarks:guest', JSON.stringify(r)); })()`);
  await open();
  t.equal('a new one is in NEW EPISODES only, with no fill', [await fresh(), await early(), asked.fill.length], [['1: day 0'], ['1: day 10', '1: day 20'], 1]);
  // Full: other keys take every byte.
  reset({ 8001: [ep(1, 3), ep(1, 12)] });
  await seed({ 'bmb:favorites:guest': favs(S), 'bmb:newmarks:guest': oldRecord(S, { days: 3, rows: [ep(1, 3)], checkedAt: Date.now() }) });
  await js(`(() => { let s = 'x'.repeat(1 << 20), i = 0; while (s.length > 40) { try { localStorage.setItem('zz' + i++, s); } catch { s = s.slice(s.length / 2); } } })()`);
  await open();
  t.equal('no room on disk: the page still lists', [await early(), await disk('bmb:earlier:guest')], [['1: day 12'], null]);
  await press('Remove 1: day 3 from new episodes'); await wait(300);
  t.ok('and ✕ still moves a row', (await early()).includes('1: day 3'), await early());
}

if (runs(6)) {
  console.log('\n6. 40 and 150 shows: requests, size, speed');
  for (const n of [40, 150]) {
    const S = Array.from({ length: n }, (_, i) => show(i + 1));
    reset(Object.fromEntries(S.map((s, i) => [s.id, Array.from({ length: i % 4 === 0 ? 20 : i % 4 === 3 ? 3 : 12 }, (_, k) => ep(i + 1, i % 4 === 0 ? k + 1 : i % 4 === 3 ? 20 + k * 30 : k * 7 + 2))])));
    await seed({ 'bmb:favorites:guest': favs(S), 'bmb:newmarks:guest': oldRecord(S, { days: 0, checkedAt: Date.now() }) });
    await open();
    const r = await disk('bmb:earlier:guest');
    const per = {}; for (const x of r.rows) per[x.feedId] = (per[x.feedId] ?? 0) + 1;
    const chars = await js(`localStorage.getItem('bmb:earlier:guest').length`);
    t.equal(`${n} shows: ${Math.ceil(n / 40)} request(s), every show asked once`, [asked.fill.length, new Set(asked.fill.flat()).size], [Math.ceil(n / 40), n]);
    t.equal('every show is in the list', Object.keys(per).length, n);
    t.ok('at most 800 rows and 480,000 characters', r.rows.length <= 800 && chars < 480_000, [r.rows.length, chars]);
    t.equal('only the first part is drawn', (await early()).length, 12);
    const ms = await js(`(async () => { const t0 = performance.now(); [...document.querySelectorAll('[data-earlier] button')].find((b) => /^show 12 more/i.test(b.textContent)).click(); await new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f))); return Math.round(performance.now() - t0); })()`);
    t.ok(`SHOW MORE draws at once (${ms} ms; ${r.rows.length} rows, ${chars} characters)`, ms < 400, ms);
    if (n === 150) {
      await js(`[...document.querySelectorAll('[data-earlier] li')][20].scrollIntoView({ block: 'center' })`); await wait(300);
      const y = await js(`(() => { const y = Math.round(scrollY); [...document.querySelectorAll('[data-earlier] li')][20].querySelector('button:not([data-cover-play])').click(); return y; })()`);
      await until(`location.pathname === '/podcasts/view' && history.length > 2 && document.body.innerText.includes(': day')`, 8000); await wait(500);
      // Once from the episode to its show, once more to the list.
      for (let i = 0; i < 2 && await js(`location.pathname !== '/podcasts'`); i++) { await js('history.back()'); await wait(700); }
      await until(`document.querySelectorAll('[data-earlier] li').length === 24`, 6000); await wait(600);
      // 52 px of slack: "Nothing new since …" arrives above the list after the place is back.
      const now = await js('Math.round(scrollY)');
      t.ok('Back finds the same length and place, within a row', (await early()).length === 24 && Math.abs(now - y) < 60, [y, now, (await early()).length]);
    }
  }
}

if (runs(7)) {
  console.log('\n7. widths, themes, 200 % text, touch targets');
  const S = [show(1, 'Homegrown Hits'), show(2, 'The Millennial Media Offensive Podcast')];
  reset({ 8001: [ep(1, 1, 'Episode 165: a new one'), ep(1, 2, 'Episode 164: The One With the Long Christmas Title'), ep(1, 9, 'Episode 163')], 8002: [ep(2, 3, 'MMO #190 Supercalifragilisticexpialidocious'), ep(2, 33, 'MMO #180')] });
  const E1 = feedEpisodes[8001];
  await seed({
    'bmb:favorites:guest': favs(S), 'bmb:newmarks:guest': oldRecord(S, { days: 1, rows: [E1[0]], checkedAt: Date.now() }),
    'bmb:played': JSON.stringify({ 'e2e-earlier-1::e-1-2': Date.now() }), 'bmb:resume': JSON.stringify({ 'e2e-earlier-2::e-2-3': { t: 1200, d: 3000, at: Date.now() } }),
  });
  await open();
  for (const [w, h] of [[390, 844], [320, 568], [1280, 900]]) for (const c of ['dark', 'light']) {
    await view(w, h); await theme(c); await wait(300);
    t.equal(`${w} ${c}: no sideways scroll`, await overflow(), 0);
    await js(`document.querySelector('[data-earlier]').scrollIntoView({ block: 'start' }); window.scrollBy(0, -260)`); await wait(150);
    await shot(`page-${w}-${c}`);
  }
  // "1 h 23 min left" beside the buttons, in both lists.
  await seed({ 'bmb:resume': JSON.stringify(Object.fromEntries(['e-1-1', 'e-1-2', 'e-2-3'].map((g) => [`e2e-earlier-${g[2]}::${g}`, { t: 1000, d: 5980, at: Date.now() }]))) }, { clear: false });
  await open();
  for (const w of [320, 360, 390]) {
    await view(w); await wait(250);
    const over = await js(`[...document.querySelectorAll('#fav-new-list li, [data-earlier] li')].flatMap((li) => {
      const btns = [...li.querySelectorAll('button.w-9')].map((b) => b.getBoundingClientRect());
      return [...li.querySelectorAll('span')].filter((s) => /left/.test(s.textContent) && !s.children.length).map((s) => s.getBoundingClientRect())
        .filter((r) => btns.some((b) => r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom)).map((r) => Math.round(r.right)); })`);
    t.equal(`${w}: "1 h 23 min left" is under no button`, [over, await js(`document.querySelectorAll('[data-earlier]').length && /1 ?h/.test(document.querySelector('#fav-new-list li').innerText)`)], [[], true]);
  }
  await view(320, 568); await js(`document.querySelector('#fav-new-list li').scrollIntoView({ block: 'center' })`); await wait(150); await shot('new-row-320');
  await view(390); await theme('dark');
  const small = await js(`[...document.querySelectorAll('[data-earlier] button')].map((b) => { const r = b.getBoundingClientRect(); return [b.getAttribute('aria-label') || b.textContent, Math.round(r.width), Math.round(r.height)]; }).filter((x) => Math.min(x[1], x[2]) < 24)`);
  t.equal('no control under 24 px', small, []);
  await js(`document.documentElement.style.fontSize = '200%'`); await wait(300);
  const toList = async () => { await js(`document.querySelector('[data-earlier] li').scrollIntoView({ block: 'center' })`); await wait(150); };
  await toList();
  const narrow = () => js(`Math.min(...[...document.querySelectorAll('[data-earlier] li ${TITLE}')].map((x) => Math.round(x.getBoundingClientRect().width)))`);
  t.ok('200 % text at 390: the title keeps its width', await narrow() > 150, await narrow());
  t.equal('200 % text at 390: no sideways scroll', await overflow(), 0); await shot('page-390-200pct');
  await view(320, 568); await wait(300); await toList();
  t.equal('200 % text at 320: no sideways scroll', await overflow(), 0); await shot('page-320-200pct');
}

t.equal('no page error', errors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
