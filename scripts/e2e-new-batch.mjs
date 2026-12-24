// Drives DOWNLOAD + QUEUE ALL on Favorites › NEW EPISODES (#793) in a real
// browser at phone width, with the routes and the audio bytes answered here.
//
// WHY AN E2E AND NOT ONLY A `check:*`. `newEpisodesBatchPlan` and `batchStep`
// are pinned by `npm run check:downloads`: which rows a press works on, what it
// charges, and when a row may leave the list. Everything below is the WIRING no
// pure function can see — that the first press spends nothing, that the rows go
// one at a time in list order, that a row leaves only AFTER its download is
// stored and its episode is queued, that what goes into the queue is the FEED's
// episode and not Podcast Index's record, and what STOP, a full queue, a row's
// own running download, a ✕ mid-run and a reload each leave behind.
//
// THE REQUEST. From the installed Buddy app on Android, #793: remove what you do
// not want from NEW EPISODES, then *"click a button that would automate the
// download, add to queue, and remove from list in that order for each
// episode."*
//
// THE FIXTURE. Signed out, so favorites, the list and the queue live under
// `:guest` and nothing reaches a relay. The list is seeded on disk with a fresh
// `checkedAt`, so the section paints it and asks Podcast Index nothing.
//
// THE AUDIO IS A REAL FILE: a quarter second of silent WAV, exactly 4096 bytes.
// Adding to an idle queue selects its head (`revealQueue`), and `<Player>`
// loads it; bytes the element cannot decode are a dead track, which the player
// drains from the queue (`skipDeadTrack`). Zeros as the fixture made every
// first queued episode vanish — the test's fault, not the feature's.
// `/api/feed` is answered here with each row's FEED episode, whose `id` differs
// from the row's — that is how the queue check tells the two apart. The
// enclosures live on `media.e2e.invalid` and CDP answers each with 4 KB after
// 400 ms (a 404 for the one that must fail), so a parallel queue would show as
// two requests paused at once, and a run costs kilobytes.
//
//   npm run dev                                         # in another terminal
//   npm run e2e:newbatch                                # add --headed to watch
//   APP_URL=http://127.0.0.1:3793 npm run e2e:newbatch
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, storedFiles } from './dl-storage.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const HOLD_MS = 400;
/** 0.25 s of 8 kHz mono 16-bit silence: a 44-byte header + 4052 bytes = 4096. */
const BODY = (() => {
  const n = 2026;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b.toString('base64');
})();
const CAP = 50; // LISTEN_QUEUE_CAP
const nowSec = () => Math.floor(Date.now() / 1000);

// ---- the fixture ----------------------------------------------------------
// One show per row, so `/api/feed?id=` answers one episode per show.
const ids = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const showOf = (L) => ({
  id: 7900 + ids.indexOf(L), podcastGuid: `e2e-batch-show-${L}`, title: `Batch Show ${L}`,
  author: 'e2e', url: `https://feeds.e2e.invalid/show-${L}.xml`, medium: 'podcast', addedAt: 1700000000000,
});
const media = (L) => `https://media.e2e.invalid/ep-${L}.wav`;
/** Letters whose enclosure is an HLS manifest (section 13): it plays, so the
 *  press queues it; there is no file, so it never fetches it. */
const streamLetters = new Set();
const streamUrl = (L) => `https://media.e2e.invalid/ep-${L}/index.m3u8`;
/** Podcast Index's record, as the list holds it. `guid: ''` for the row with none. */
const row = (L, i, { guid = `e2e-batch-ep-${L}` } = {}) => ({
  id: 880000 + ids.indexOf(L), guid, feedId: showOf(L).id, title: `Episode ${L}`,
  datePublished: nowSec() - 3600 * (i + 1), duration: 600,
  ...(streamLetters.has(L)
    ? { enclosureUrl: streamUrl(L), enclosureType: 'application/x-mpegURL', enclosureLength: 0 }
    : { enclosureUrl: media(L), enclosureType: 'audio/wav', enclosureLength: 4096 }),
});
/** The FEED's episode for the same item: same guid and file, a different `id`. */
const feedEpisode = (L) => ({ ...row(L, 0), id: 1880000 + ids.indexOf(L), ...(moved.has(L) ? { enclosureUrl: `https://media.e2e.invalid/ep-${L}/moved.wav` } : {}) });
/** Letters whose feed names a NEW file, which the row does not know yet (section 12b). */
const moved = new Set();
const FAIL = new Set(['D']);

// ---- the browser ----------------------------------------------------------
const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'newbatch' });
const { send, js, on } = page;

const exceptions = [];
const requests = [];          // enclosure requests, by letter, in the order paused
const requestTypes = [];      // the same, as `<letter>:<resourceType>` (section 13)
const feedAsks = [];          // /api/feed?id= asks
let inFlight = 0;
let maxInFlight = 0;
const held = new Map();       // letter -> release(), for a request held until told
const holdNext = new Set();   // letters whose next request is held
const feedHeld = new Map();   // letter -> release(), for a held /api/feed answer
const feedHoldNext = new Set(); // letters whose next /api/feed answer is held (13b)
const snapshots = {};         // letter -> { rows, queue } read when its request arrived
let snapshotOn = false;
let holdPass = false;         // hold every /api/new-episodes ask until releasePass()
const passHeld = [];
const releasePass = () => { holdPass = false; for (const r of passHeld.splice(0)) r(); };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const letterOf = (url) => (url.match(/ep-([A-Z])(?:\.wav|\/)/) ?? [])[1];

const visibleRows = `[...document.querySelectorAll('#fav-new-list li')].map((li) => (li.querySelector('.font-display.line-clamp-2')?.textContent ?? '').replace('Episode ', ''))`;
const queueOnDisk = `JSON.parse(localStorage.getItem('bmb:listen_queue:guest') || '[]').map((i) => (i.episode.guid || '').replace('e2e-batch-ep-', ''))`;

on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  try {
    if (u.hostname === 'media.e2e.invalid' && u.pathname.startsWith('/filler-')) {
      // The filler queue's audio (section 5): the player loads its head.
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'audio/wav' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
        body: BODY,
      });
      return;
    }
    if (u.hostname === 'media.e2e.invalid') {
      const L = letterOf(request.url);
      requests.push(L);
      requestTypes.push(`${L}:${m.params.resourceType}`);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (snapshotOn) snapshots[L] = { rows: await js(visibleRows), queue: await js(queueOnDisk) };
      if (holdNext.has(L)) {
        holdNext.delete(L);
        await new Promise((resolve) => held.set(L, resolve));
      } else {
        await wait(HOLD_MS);
      }
      inFlight -= 1;
      if (FAIL.has(L)) {
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 404,
          responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'text/plain' }],
          body: Buffer.from('gone').toString('base64'),
        });
        return;
      }
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'audio/wav' },
          { name: 'Content-Length', value: '4096' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body: BODY,
      });
      return;
    }
    if (u.pathname === '/api/feed' && u.searchParams.get('id')) {
      const id = Number(u.searchParams.get('id'));
      const L = ids[id - 7900];
      feedAsks.push(L);
      if (L && feedHoldNext.has(L)) {
        feedHoldNext.delete(L);
        await new Promise((resolve) => feedHeld.set(L, resolve));
      }
      const body = L ? { podcast: { ...showOf(L), addedAt: undefined }, episodes: [feedEpisode(L)] } : { error: 'not found' };
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: L ? 200 : 404,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(body),
      });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      if (holdPass) await new Promise((resolve) => passHeld.push(resolve));
      const asked = (u.searchParams.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64({ episodes: [], covered: asked, truncated: false }),
      });
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request (section 8 does this).
  }
});

await send('Page.enable');
// The "What's new" card opens 1.5 s after a load, over the button that `press` clicks.
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*media.e2e.invalid/*', requestStage: 'Request' },
  { urlPattern: '*/api/feed*', requestStage: 'Request' },
  { urlPattern: '*/api/new-episodes*', requestStage: 'Request' },
] });

// ---- helpers --------------------------------------------------------------
const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(200);
  }
};
/** Seed favorites, the list and the queue, then open /podcasts (the Podcasts tab, layout B). */
/**
 * A fresh section: the rows, the favorites and the queue. The downloads stay
 * from section to section unless `freshDownloads`, which deletes them from a
 * page that runs no app code (`/manifest.json`): since PR 4 of #821 an app page
 * starts again, by itself, any download an earlier section left unfinished.
 */
async function open(letters, { noGuid = [], queue = [], checkedAt = Date.now(), expect = 'button', freshDownloads = false, albums = [] } = {}) {
  requests.length = 0;
  requestTypes.length = 0;
  feedAsks.length = 0;
  maxInFlight = 0;
  for (const k of Object.keys(snapshots)) delete snapshots[k];
  if (freshDownloads) {
    await send('Page.navigate', { url: `${APP}/manifest.json` });
    await until('document.readyState === "complete"');
    await js(`(async () => { ${RESET_DOWNLOADS} return true; })()`);
  }
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  // `albums`: letters whose favorite is a MUSIC album, so its new row is a
  // track that Music › For you paints, not Podcasts (PR 3b).
  const favs = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, { ...showOf(L), ...(albums.includes(L) ? { medium: 'music' } : {}) }]));
  const marks = Object.fromEntries(letters.map((L) => [showOf(L).podcastGuid, nowSec()]));
  const rec = {
    checkedAt, marks, seeded: marks,
    rows: letters.map((L, i) => row(L, i, noGuid.includes(L) ? { guid: '' } : {})),
  };
  await js(`(() => { localStorage.clear();
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(rec))});
    localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify(queue))});
    return true; })()`);
  await send('Page.navigate', { url: `${APP}/podcasts` });
  const shown = await until(`!!document.querySelector('[data-batch="${expect}"]')`, 45000);
  if (!shown) {
    t.fail(`the section rendered [data-batch="${expect}"] within 45 s`,
      JSON.stringify(await js(`document.body.innerText.slice(0, 400)`)));
    console.log(`\nStopped: every later check needs that control. ${t.fails} of ${t.count} checks FAILED.`);
    await exit(1);
  }
  // Past the section's settle window, so its throttled repaint has landed.
  await wait(1600);
}
/** A real pointer press on the first button whose text or label matches. */
async function press(re, within = 'document') {
  const at = await js(`(() => {
    const b = [...${within === 'document' ? 'document' : `document.querySelector(${JSON.stringify(within)})`}.querySelectorAll('button')]
      .find((x) => ${re}.test((x.textContent || '').trim()) || ${re}.test(x.getAttribute('aria-label') || ''));
    if (!b) return null;
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!at) return false;
  await wait(250);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }
  return true;
}
const batchText = (which) => js(`document.querySelector('[data-batch="${which}"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
/** Parts that no record names: what a failed or cancelled download left behind (scripts/dl-storage.mjs). */
const leftovers = async () => (await js(storedFiles({ hash: false })))?.orphans ?? null;
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve(null);
  req.onsuccess = () => {
    const db = req.result;
    if (![...db.objectStoreNames].includes('downloads')) { resolve([]); return; }
    const all = db.transaction('downloads', 'readonly').objectStore('downloads').getAll();
    all.onsuccess = () => resolve(all.result.map((r) => (r.itemGuid || '').replace('e2e-batch-ep-', '')).filter((g) => g.length === 1).sort());
    all.onerror = () => resolve(null);
  };
})`);
const diskRows = () => js(`(JSON.parse(localStorage.getItem('bmb:newmarks:guest') || '{}').rows || []).map((r) => r.title.replace('Episode ', ''))`);
const startRun = async () => {
  await press('/DOWNLOAD \\+ QUEUE ALL/');
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  await press('/^(DOWNLOAD \\+ QUEUE|ADD TO QUEUE)$/');
};
const waitDone = () => until(`!!document.querySelector('[data-batch="done"]')`, 30000);

// ---------------------------------------------------------------------------
section('1. The control: count and size before the press, at phone width');
// ---------------------------------------------------------------------------
await open(['A', 'B', 'C', 'D', 'E'], { noGuid: ['E'] });
{
  const btn = await js(`(() => { const b = document.querySelector('[data-batch="button"]'); const r = b.getBoundingClientRect();
    return { text: b.textContent.replace(/\\s+/g, ' ').trim(), label: b.getAttribute('aria-label'), h: r.height, w: r.width,
      firstRowTop: document.querySelector('#fav-new-list li')?.getBoundingClientRect().top ?? 0, top: r.top }; })()`);
  // textContent: the three spans sit in a flex row whose gap is CSS, not text.
  t.equal('the button names the action, the count and the size', btn.text, '↓DOWNLOAD + QUEUE ALL· 4 · 16 KB');
  t.equal('the label starts with the visible words, then the count and size (label in name)', btn.label, 'Download + queue all: 4 episodes, 16 KB');
  t.ok('a row with no guid is not counted (4 of 5 rows)', /: 4 episodes/.test(btn.label), btn.label);
  t.ok('it sits ABOVE the rows', btn.top < btn.firstRowTop, JSON.stringify(btn));
  t.ok('it is a full-width touch target, at least 24×24', btn.h >= 24 && btn.w >= 300, JSON.stringify(btn));
  t.equal('no horizontal overflow at 390px', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
}

// ---------------------------------------------------------------------------
section('2. The first press spends nothing: it asks, with the size');
// ---------------------------------------------------------------------------
{
  await press('/DOWNLOAD \\+ QUEUE ALL/');
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  const ask = await batchText('ask');
  t.ok('the question names the count and the size', /^Download 4 episodes \(16 KB\) and add them to the queue\?/.test(ask ?? ''), ask);
  t.ok('...says each row leaves the list, and to keep the app open',
    /leaves this list when it is in the queue/.test(ask ?? '') && /Keep the app open/.test(ask ?? ''), ask);
  await wait(800);
  t.equal('...and no episode was requested', requests.length, 0);
  t.equal('...and no feed was loaded', feedAsks.length, 0);
  t.equal('no horizontal overflow with the question open', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  await press('/^CANCEL$/');
  t.ok('CANCEL puts the button back', !!(await until(`!!document.querySelector('[data-batch="button"]')`, 3000)));
  t.equal('...and spent nothing', requests.length, 0);
}

// ---------------------------------------------------------------------------
section('3. The run: one at a time, in list order; a row leaves only once stored AND queued');
// ---------------------------------------------------------------------------
{
  snapshotOn = true;
  await startRun();
  const progress = await until(`document.querySelector('[data-batch="running"]')?.textContent ?? ''`, 5000);
  t.ok('a progress line with STOP replaces the button', /of 4/.test(progress ?? '') && /STOP/.test(progress ?? ''), progress);
  const done = await waitDone();
  snapshotOn = false;
  t.ok('the run ends', !!done);
  t.equal('every downloadable row was requested once, in list order', requests, ['A', 'B', 'C', 'D']);
  t.equal('...one at a time', maxInFlight, 1);
  t.equal('while A downloaded, A was still on the list and nothing was queued', snapshots.A, { rows: ['A', 'B', 'C', 'D', 'E'], queue: [] });
  t.equal('when B started, A had left the list AND was in the queue', snapshots.B, { rows: ['B', 'C', 'D', 'E'], queue: ['A'] });
  t.equal('the failed row and the row with no guid stay on screen', await js(visibleRows), ['D', 'E']);
  t.equal('...and on disk', await diskRows(), ['D', 'E']);
  t.equal('the queue holds the three that finished, in list order', await js(queueOnDisk), ['A', 'B', 'C']);
  t.equal('what was queued is the FEED\'s episode, not Podcast Index\'s record',
    await js(`JSON.parse(localStorage.getItem('bmb:listen_queue:guest')).map((i) => i.episode.id)`),
    [feedEpisode('A').id, feedEpisode('B').id, feedEpisode('C').id]);
  t.equal('the three are on the device', await stored(), ['A', 'B', 'C']);
  t.equal('the removed rows are dismissed, so the next pass does not bring them back',
    await js(`(JSON.parse(localStorage.getItem('bmb:newmarks:guest')).dismissed || []).filter((k) => /e2e-batch-ep-[ABC]$/.test(k)).length`), 3);
  const summary = await batchText('done');
  t.ok('the closing sentence counts what moved', /✓ 3 episodes added to the queue\./.test(summary ?? ''), summary);
  t.ok('...and names the failure and its cause', /1 could not be done and stays on the list: media\.e2e\.invalid answered 404\./.test(summary ?? ''), summary);
  t.ok('the failed row shows its own error', /answered 404/.test(await js(`[...document.querySelectorAll('#fav-new-list li')][0]?.textContent ?? ''`) ?? ''));
  // #795 review: the row's error used to stack under its 36px ↓ at 22ch wide,
  // which crushed the title to "A fee…" on a phone. It is a full line under
  // the row now, so the title keeps its width: 140px at 390, the same as a
  // row with no error (358 less the padding, the cover and three 36px controls).
  const failedRow = await js(`(() => {
    const li = document.querySelector('#fav-new-list li');
    const title = li.querySelector('.font-display.line-clamp-2').getBoundingClientRect();
    // The LINE under the row: the message (the alert) and its RETRY.
    const alert = li.querySelector('[role="alert"]').parentElement.getBoundingClientRect();
    return { titleW: Math.round(title.width), alertBelow: alert.top >= title.bottom - 1, alertW: Math.round(alert.width) };
  })()`);
  t.ok('the failed row keeps its title wide, with the message on its own line below',
    failedRow.titleW >= 120 && failedRow.alertBelow && failedRow.alertW >= 250, JSON.stringify(failedRow));
  const again = await js(`document.querySelector('[data-batch="button"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`);
  t.equal('the button is back, for the row that failed', again, '↓DOWNLOAD + QUEUE ALL· 1 · 4.1 KB');
  t.equal('no horizontal overflow after the run', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  await send('Page.reload');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await wait(1600);
  t.equal('after a reload the list is still the two that stayed', await js(visibleRows), ['D', 'E']);
}

// ---------------------------------------------------------------------------
section('4. STOP cancels the running download and keeps what finished');
// ---------------------------------------------------------------------------
await open(['F', 'G', 'H']);
{
  holdNext.add('G');
  await startRun();
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('G') && Date.now() < end) await wait(100); return held.has('G'); })();
  t.ok('the run reached G', reached);
  await press('/^STOP$/');
  await waitDone();
  held.get('G')?.();
  held.delete('G');
  await wait(600);
  t.equal('H was never requested', requests, ['F', 'G']);
  t.equal('G and H stay on the list', await js(visibleRows), ['G', 'H']);
  t.equal('F is in the queue', await js(queueOnDisk), ['F']);
  t.equal('only F is on the device: G\'s download was cancelled', await stored(), ['A', 'B', 'C', 'F']);
  t.equal('...and no part of G is left behind', await leftovers(), []);
  const summary = await batchText('done');
  t.ok('the sentence says it stopped, and what moved', /Stopped\. 1 episode added to the queue\. The rest stay on the list\./.test(summary ?? ''), summary);
}

// ---------------------------------------------------------------------------
section('5. A full queue stops the run BEFORE the next download');
// ---------------------------------------------------------------------------
{
  const filler = Array.from({ length: CAP - 1 }, (_, i) => ({
    episode: { id: 990000 + i, guid: `filler-${i}`, title: `Filler ${i}`, enclosureUrl: `https://media.e2e.invalid/filler-${i}.wav`, feedId: 1 },
    podcast: { id: 1, title: 'Filler', podcastGuid: 'filler-show' },
  }));
  await open(['I', 'J'], { queue: filler });
  // #800: the plan stops where the run will, so the button, the size and the
  // room check are for I alone, and the question names the row left behind.
  const label = await batchText('button');
  t.ok('the button counts the 1 row the queue has room for', /QUEUE ALL\s*· 1( ·|$)/.test(label ?? ''), label);
  await press('/DOWNLOAD \\+ QUEUE ALL/');
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  const ask = await batchText('ask');
  t.ok('the question asks about 1 episode', /^Download 1 episode \(/.test(ask ?? ''), ask);
  t.ok('the question says 1 stays on the list', /The queue has room for 1 more, so 1 stays on this list\./.test(ask ?? ''), ask);
  await press('/^(DOWNLOAD \\+ QUEUE|ADD TO QUEUE)$/');
  await waitDone();
  t.equal('I was downloaded and queued; J was never requested', requests, ['I']);
  t.equal('J stays on the list', await js(visibleRows), ['J']);
  t.equal('the queue is at its cap', await js(`JSON.parse(localStorage.getItem('bmb:listen_queue:guest')).length`), CAP);
  const summary = await batchText('done');
  t.ok('the sentence names the full queue', /The queue is full \(50\)\. 1 episode added to the queue\./.test(summary ?? ''), summary);
}

// ---------------------------------------------------------------------------
section('5b. A queue already full: no button, a line that says why, nothing requested');
// ---------------------------------------------------------------------------
{
  const filler = Array.from({ length: CAP }, (_, i) => ({
    episode: { id: 991000 + i, guid: `filler-full-${i}`, title: `Filler ${i}`, enclosureUrl: `https://media.e2e.invalid/filler-full-${i}.wav`, feedId: 1 },
    podcast: { id: 1, title: 'Filler', podcastGuid: 'filler-show' },
  }));
  await open(['X', 'Y'], { queue: filler, expect: 'full' });
  t.equal('no DOWNLOAD + QUEUE ALL button', await js(`!!document.querySelector('[data-batch="button"]')`), false);
  const line = await batchText('full');
  t.ok('the line names the full queue and Up Next', /^The queue is full \(50\)\. Play or remove an episode in Up Next/.test(line ?? ''), line);
  t.equal('both rows stay on the list', await js(visibleRows), ['X', 'Y']);
  t.equal('nothing was requested', requests, []);
}

// ---------------------------------------------------------------------------
section('6. A row whose own ↓ is already running: the run waits for THAT download');
// ---------------------------------------------------------------------------
await open(['K', 'L']);
{
  holdNext.add('K');
  t.ok('the row\'s own DOWNLOAD was pressed', await press('/^Download Episode K/'));
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('K') && Date.now() < end) await wait(100); return held.has('K'); })();
  t.ok('its request is in flight', reached);
  await startRun();
  await wait(1500);
  t.equal('the run asked nothing new while K was still downloading', requests, ['K']);
  t.equal('...and K is still on the list', (await js(visibleRows)).includes('K'), true);
  held.get('K')?.();
  held.delete('K');
  await waitDone();
  t.equal('K was fetched ONCE, then L', requests, ['K', 'L']);
  t.equal('both left the list', await js(visibleRows), []);
  t.equal('both are queued, in list order', await js(queueOnDisk), ['K', 'L']);
}

// ---------------------------------------------------------------------------
section('7. ✕ during a run: that row is not downloaded, queued or kept');
// ---------------------------------------------------------------------------
await open(['M', 'N', 'O']);
{
  holdNext.add('M');
  await startRun();
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('M') && Date.now() < end) await wait(100); return held.has('M'); })();
  t.ok('the run reached M', reached);
  t.ok('✕ on O was pressed', await press('/^Remove Episode O from new episodes$/'));
  await wait(300);
  held.get('M')?.();
  held.delete('M');
  await waitDone();
  t.equal('O was never requested', requests, ['M', 'N']);
  t.equal('O is not in the queue', await js(queueOnDisk), ['M', 'N']);
  t.equal('the list is empty', await js(visibleRows), []);
}

// ---------------------------------------------------------------------------
section('8. A reload mid-run keeps every row that was not finished');
// ---------------------------------------------------------------------------
await open(['P', 'Q', 'R']);
{
  holdNext.add('Q');
  await startRun();
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('Q') && Date.now() < end) await wait(100); return held.has('Q'); })();
  t.ok('the run reached Q', reached);
  // Release Q only once the old page is GONE: released first, it can finish
  // and queue Q in the old page before the reload unloads it.
  await js('window.__oldPage = 1');
  await send('Page.reload');
  await until('document.readyState !== "loading" && !window.__oldPage', 20000);
  held.get('Q')?.();
  held.delete('Q');
  await until(`!!document.querySelector('#fav-new-list li')`, 20000);
  await wait(1600);
  t.equal('Q and R stay on the list', await js(visibleRows), ['Q', 'R']);
  t.equal('P is in the queue', await js(queueOnDisk), ['P']);
  t.ok('the button offers the two that are left', /· 2 ·/.test(await js(`document.querySelector('[data-batch="button"]')?.textContent ?? ''`) ?? ''));
  // PR 4 of #821: the DOWNLOAD that was running goes on by itself after the
  // reload. The run does not: Q is stored, and neither queued nor taken off.
  const qStored = await until(`(async () => (await ${storedFiles({ hash: false })}).files.some((f) => /ep-Q\./.test(f.key)) || null)()`, 20000);
  t.ok('Q\'s download goes on by itself after the reload, and is stored', !!qStored);
  t.equal('...but the run does not come back: Q is not queued, and stays on the list', [await js(queueOnDisk), await js(visibleRows)], [['P'], ['Q', 'R']]);
}

// ---------------------------------------------------------------------------
section('9. Leaving the page does not stop the run, and a pass that was running does not paint its rows back');
// ---------------------------------------------------------------------------
// The two claims no section above reaches: the run is a module, so a client
// navigation away from /podcasts is not a stop; and a check pass copies the
// rows when it starts, so the one that was running when the run removed them
// must re-read `dismissed` from disk before it writes the list back. A stale
// `checkedAt` makes the section start a pass, and its request is held until
// the run has finished with the page away — so the write that could repaint
// the rows comes from a pass whose component is gone.
holdPass = true;
await open(['S', 'T'], { checkedAt: 1 });
{
  const asked = await (async () => { const end = Date.now() + 15000; while (!passHeld.length && Date.now() < end) await wait(100); return passHeld.length > 0; })();
  t.ok('a check pass is running, its request held', asked);
  holdNext.add('S');
  await startRun();
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('S') && Date.now() < end) await wait(100); return held.has('S'); })();
  t.ok('the run reached S', reached);
  // Any dock tab is a client navigation. Up Next, because its page asks no
  // server for anything (the Library tab this used went with the Saved pages).
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/listen"]').click()`);
  t.ok('the dock\'s Up Next tab took the page to /listen (a client navigation)', !!(await until(`location.pathname === '/listen' && !document.querySelector('#fav-new-list')`, 10000)));
  t.equal('...without a reload: the run\'s module state is the same page\'s', await js('performance.getEntriesByType("navigation").length'), 1);
  held.get('S')?.();
  held.delete('S');
  const both = await until(`${queueOnDisk}.length === 2`, 15000);
  t.ok('the run went on with the page away: S and T are queued', !!both);
  t.equal('...in list order', await js(queueOnDisk), ['S', 'T']);
  t.equal('both rows left the list on disk', await diskRows(), []);
  releasePass();
  const wrote = await until(`JSON.parse(localStorage.getItem('bmb:newmarks:guest')).checkedAt > 1000`, 15000);
  t.ok('the held pass finished and wrote the list', !!wrote);
  await wait(500);
  t.equal('...and did not write S and T back', await diskRows(), []);
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/podcasts"]').click()`);
  await until(`location.pathname === '/podcasts'`, 10000);
  await wait(2000);
  t.equal('back on /podcasts, neither row is shown', await js(visibleRows), []);
  t.equal('...and the finished run\'s sentence was forgotten when the page was left', await js(`!!document.querySelector('[data-batch="done"]')`), false);
}

// ---------------------------------------------------------------------------
section('10. STOP while the run waits behind ANOTHER download stops at once');
// ---------------------------------------------------------------------------
// The engine runs one download at a time. U's download waits behind V's, which
// the row's own ↓ started; a cancel used to be seen only when the slot came, so
// STOP did nothing until somebody else's episode finished.
await open(['U', 'V']);
{
  holdNext.add('V');
  t.ok('V\'s own DOWNLOAD was pressed', await press('/^Download Episode V/'));
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('V') && Date.now() < end) await wait(100); return held.has('V'); })();
  t.ok('V\'s request is in flight', reached);
  await startRun();
  const waiting = await until(`/Waiting for another download/.test(document.querySelector('[data-batch="running"]')?.textContent ?? '')`, 10000);
  t.ok('the run says U is waiting for another download', !!waiting);
  await press('/^STOP$/');
  const stopped = await until(`!!document.querySelector('[data-batch="done"]')`, 3000);
  t.ok('STOP ends the run within 3 s, with V still downloading', !!stopped && held.has('V'));
  t.equal('U was never requested', requests, ['V']);
  t.equal('U stays on the list', (await js(visibleRows)).includes('U'), true);
  held.get('V')?.();
  held.delete('V');
  await until(`!document.querySelector('[aria-label^="Download Episode V"]')`, 10000);
  await wait(500);
  t.equal('V\'s own download still finished, and nothing was queued', { stored: (await stored()).includes('V'), queue: await js(queueOnDisk) }, { stored: true, queue: [] });
  t.ok('U\'s own ↓ works again after the cancel', await press('/^Download Episode U/'));
  const fetched = await (async () => { const end = Date.now() + 10000; while (!requests.includes('U') && Date.now() < end) await wait(100); return requests.includes('U'); })();
  t.ok('...and requests U', fetched);
}

// ---------------------------------------------------------------------------
section('11. Every row is on screen, and the press works on the whole list');
// ---------------------------------------------------------------------------
// Chad, 2026-12-05, after a sign-in showed 35: "it might as well just load the
// whole list since that's on one page now." No page of 12, no SHOW MORE.
await open('ABCDEFGHIJKLMN'.split(''));
{
  t.equal('14 rows, all 14 shown', await js(visibleRows), 'ABCDEFGHIJKLMN'.split(''));
  t.equal('no SHOW MORE', await js(`[...document.querySelectorAll('button')].some((b) => /^SHOW MORE/.test(b.textContent.trim()))`), false);
  const label = await js(`document.querySelector('[data-batch="button"]').getAttribute('aria-label')`);
  t.ok('the button counts all 14', /: 14 episodes/.test(label ?? ''), label);
}

// ---------------------------------------------------------------------------
section('12. STOP never cancels a download the listener started with the row\'s own ↓');
// ---------------------------------------------------------------------------
// The run joins that download (section 6). STOP stops the RUN — and the wait —
// at once, and the listener's own download goes on to the end.
await open(['W', 'G']);
{
  holdNext.add('W');
  t.ok('W\'s own DOWNLOAD was pressed', await press('/^Download Episode W/'));
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('W') && Date.now() < end) await wait(100); return held.has('W'); })();
  t.ok('W\'s request is in flight', reached);
  await startRun();
  t.ok('the run is on W', !!(await until(`/1 of 2 · Downloading/.test(document.querySelector('[data-batch="running"]')?.textContent ?? '')`, 10000)));
  await press('/^STOP$/');
  const stopped = await until(`!!document.querySelector('[data-batch="done"]')`, 3000);
  t.ok('STOP ends the run within 3 s, with W still downloading', !!stopped && held.has('W'));
  held.get('W')?.();
  held.delete('W');
  await until(`!document.querySelector('[aria-label^="Download Episode W"]')`, 10000);
  await wait(500);
  t.equal('W\'s own download finished: STOP did not cancel it', (await stored()).includes('W'), true);
  t.equal('G was never requested, and nothing was queued', { requests, queue: await js(queueOnDisk) }, { requests: ['W'], queue: [] });
  t.equal('both rows stay on the list', await js(visibleRows), ['W', 'G']);
}

// ---------------------------------------------------------------------------
section('12b. STOP after the feed moved the file: it stops the NEW download, not the failed old one');
// ---------------------------------------------------------------------------
// The row's own ↓ fails at the old address. The run then loads the feed, which names
// the new file. The run and STOP must hold the key of THAT download: the third review of
// #1034 found that they held the failed one, and the new file went on after STOP.
await open(['T', 'U'], { freshDownloads: true });
{
  const reach = async (L) => { const end = Date.now() + 10000; while (!held.has(L) && Date.now() < end) await wait(100); return held.has(L); };
  FAIL.add('T');
  t.ok('T\'s own DOWNLOAD was pressed', await press('/^Download Episode T/'));
  t.ok('...and failed at the old address', !!(await until(`/answered 404/.test(document.querySelector('#fav-new-list')?.textContent ?? '')`, 10000)));
  FAIL.delete('T');
  moved.add('T');
  holdNext.add('T');
  await startRun();
  t.ok('the run asks for the new file', await reach('T'));
  await press('/^STOP$/');
  t.ok('STOP ends the run', !!(await until(`!!document.querySelector('[data-batch="done"]')`, 3000)));
  held.get('T')?.();
  held.delete('T');
  await wait(1500);
  t.equal('the new download did not go on: nothing is on the device', await stored(), []);
  t.equal('...and no part of it is left behind', await leftovers(), []);
  t.equal('both rows stay on the list, and nothing is queued', [await js(visibleRows), await js(queueOnDisk)], [['T', 'U'], []]);
  moved.delete('T');
}

// ---------------------------------------------------------------------------
section('13. A stream is queued, not downloaded, and the button says both counts');
// ---------------------------------------------------------------------------
// Chad, 2026-12-05, on "Jorfest 2026" (Pixel Palace), an <item> whose enclosure
// is a Cloudflare Stream HLS manifest: the button said 34 over a list of 35.
// "You can queue it, but you can't download." So the press queues it with no
// download, and the button and the line under it say why the counts differ.
// Z has no guid: the press leaves it, and the line names it.
streamLetters.add('X');
// One episode ahead in the queue, so the PLAYER loads that one: as the queue's
// head, X would be loaded by the player (a Media request), which is playback,
// not the press downloading it.
const head = [{
  episode: { id: 992000, guid: 'filler-head', title: 'Filler head', enclosureUrl: 'https://media.e2e.invalid/filler-head.wav', feedId: 1 },
  podcast: { id: 1, title: 'Filler', podcastGuid: 'filler-show' },
}];
await open(['X', 'Y', 'Z'], { noGuid: ['Z'], queue: head });
{
  const btn = await batchText('button');
  t.ok('the button says both counts', /QUEUE ALL 2 ?· DOWNLOAD 1 · \S+/.test(btn ?? ''), btn);
  const label = await js(`document.querySelector('[data-batch="button"]').getAttribute('aria-label')`);
  t.ok('its name starts with its visible words', /^Queue all 2, download 1, /.test(label ?? ''), label);
  t.equal('the line under it names the stream and the row it leaves', await batchText('notes'),
    '1 stream goes in Up Next but does not download. “Episode Z” stays on this list: it cannot be loaded from its feed.');
  t.ok('QUEUE ALL was pressed', await press('/QUEUE ALL 2/'));
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  const ask = await batchText('ask');
  t.ok('the question downloads 1 and queues 2', /Download 1 episode \(.+\) and add all 2 to the queue\?/.test(ask ?? ''), ask);
  t.ok('...and says the stream has nothing to download', /1 stream goes in the queue with nothing to download\./.test(ask ?? ''), ask);
  t.equal('the line under the button is not shown over the question', await js(`!!document.querySelector('[data-batch="notes"]')`), false);
  await press('/^DOWNLOAD \\+ QUEUE$/');
  t.ok('the run ends', !!(await waitDone()));
  t.equal('the closing sentence counts the stream apart', await batchText('done'),
    '✓ 2 episodes added to the queue: 1 downloaded, 1 stream with nothing to download.');
  t.equal('only Y\'s file was fetched: the stream was never requested', requestTypes, ['Y:XHR']);
  t.equal('both are in the queue after its head, in list order', await js(queueOnDisk), ['filler-head', 'X', 'Y']);
  t.equal('Y is on the device, X is not', { Y: (await stored()).includes('Y'), X: (await stored()).includes('X') }, { Y: true, X: false });
  t.equal('X and Y left the list; Z stays', { shown: await js(visibleRows), disk: await diskRows() }, { shown: ['Z'], disk: ['Z'] });
  t.equal('no button for a list the press cannot take, and the line still says why', await batchText('notes'),
    '“Episode Z” stays on this list: it cannot be loaded from its feed.');
}
// A list of streams only: nothing to download, nothing to charge.
await open(['X'], { queue: head });
{
  t.ok('the button queues 1 and names no download or size', /QUEUE ALL 1$/.test(await batchText('button') ?? ''), await batchText('button'));
  t.ok('QUEUE ALL was pressed', await press('/QUEUE ALL 1/'));
  await until(`!!document.querySelector('[data-batch="ask"]')`, 5000);
  t.ok('the question has nothing to download', /^Add 1 episode to the queue\? There is nothing to download\./.test(await batchText('ask') ?? ''), await batchText('ask'));
  await press('/^ADD TO QUEUE$/');
  t.ok('the run ends', !!(await waitDone()));
  t.equal('the closing sentence calls it a stream', await batchText('done'), '✓ 1 episode added to the queue. It is a stream, with nothing to download.');
  t.equal('no request for it', requestTypes, []);
  t.equal('it is in the queue', await js(queueOnDisk), ['filler-head', 'X']);
}
streamLetters.delete('X');

// ---------------------------------------------------------------------------
section('13b. STOP while a row loads its FEED ends the run at once, and that row never runs inside the next press');
// ---------------------------------------------------------------------------
// P's feed answer is held. STOP ends the run; ✕ removes P; the next press works
// on Q, whose download is held, so that run is still going when P's feed
// answers. The next press resets STOP's flag, so P's row used to go on INSIDE
// Q's run: its title on Q's card, and P downloaded and queued though the
// listener stopped the run and removed the row (#812's approver).
// Section 8's Q went on by itself after its reload and is on the device: this
// case needs Q to download, so it starts with no downloads.
await open(['P', 'Q'], { freshDownloads: true });
{
  feedHoldNext.add('P');
  await startRun();
  const loading = await (async () => { const end = Date.now() + 10000; while (!feedHeld.has('P') && Date.now() < end) await wait(100); return feedHeld.has('P'); })();
  t.ok('the run is loading P\'s feed', loading);
  await press('/^STOP$/');
  const ended = await until(`!!document.querySelector('[data-batch="done"]')`, 3000);
  t.ok('STOP ends the run within 3 s, with P\'s feed still loading', !!ended && feedHeld.has('P'));
  if (!ended) { feedHeld.get('P')?.(); feedHeld.delete('P'); await waitDone(); }
  t.ok('✕ removes P', await press('/^Remove Episode P from new episodes$/'));
  await until(`!${visibleRows}.includes('P')`, 5000);
  holdNext.add('Q');
  await startRun();
  const qRunning = await (async () => { const end = Date.now() + 10000; while (!held.has('Q') && Date.now() < end) await wait(100); return held.has('Q'); })();
  t.ok('the next press is downloading Q', qRunning);
  // From here on, any moment the card names P is the fault.
  await js(`(() => {
    window.__sawP = false;
    window.__obsP = new MutationObserver(() => {
      if (/Episode P/.test(document.querySelector('[data-batch="running"]')?.textContent ?? '')) window.__sawP = true;
    });
    window.__obsP.observe(document.body, { subtree: true, childList: true, characterData: true });
    return true;
  })()`);
  feedHeld.get('P')?.();
  feedHeld.delete('P');
  await wait(1500);
  t.equal('P\'s late feed answer never reaches Q\'s card', await js('window.__sawP'), false);
  held.get('Q')?.();
  held.delete('Q');
  const summary = (await waitDone()) ? await batchText('done') : null;
  await wait(600);
  t.equal('P was never requested', requests.filter((L) => L === 'P'), []);
  t.equal('only Q is in the queue', await js(queueOnDisk), ['Q']);
  t.equal('the closing sentence counts Q alone', summary, '✓ 1 episode downloaded and added to the queue.');
}

// ---------------------------------------------------------------------------
section('13c. A saved album\'s new track is For you\'s: QUEUE ALL on Podcasts leaves it, and its run stays on Podcasts');
// ---------------------------------------------------------------------------
// PR 3b: one list on disk, two pages. The press takes the rows ITS page paints,
// and a run started on Podcasts never paints itself in For you's section. Last,
// because every letter is used above and X is off the device only after 13.
await open(['X', 'Y', 'Z'], { albums: ['Z'] });
{
  t.equal('Podcasts shows X and Y, not the album\'s track', await js(visibleRows), ['X', 'Y']);
  const label = await js(`document.querySelector('[data-batch="button"]').getAttribute('aria-label')`);
  t.ok('the button counts the 2 episodes only', /: 2 episodes/.test(label ?? ''), label);
  holdNext.add('X');
  await startRun();
  const reached = await (async () => { const end = Date.now() + 10000; while (!held.has('X') && Date.now() < end) await wait(100); return held.has('X'); })();
  t.ok('the run reached X', reached);
  // Client navigations, so the run's module state stays: the dock's Music tab,
  // then For you in the Music switch.
  await js(`document.querySelector('nav[aria-label="Main"] a[href="/music"]').click()`);
  await until(`location.pathname === '/music' && !!document.querySelector('nav[aria-label="Music"] a[href="/music/for-you"]')`, 15000);
  await js(`document.querySelector('nav[aria-label="Music"] a[href="/music/for-you"]').click()`);
  t.ok('For you lists the track under NEW TRACKS', !!(await until(`location.pathname === '/music/for-you' && !!document.querySelector('#fav-new-tracks li')`, 20000)));
  t.equal('...with no reload', await js('performance.getEntriesByType("navigation").length'), 1);
  await wait(500);
  t.equal('...and does not paint the Podcasts run as its own', await js(`!!document.querySelector('#fav-new-tracks [data-batch="running"]')`), false);
  const own = await js(`document.querySelector('#fav-new-tracks [data-batch="button"]')?.getAttribute('aria-label') ?? null`);
  t.ok('...its own button counts 1 track', /: 1 track(,|$)/.test(own ?? ''), own);
  held.get('X')?.();
  held.delete('X');
  t.ok('the run goes on and queues X and Y', !!(await until(`${queueOnDisk}.length === 2`, 20000)));
  t.equal('...and the track is still on the list on disk', await diskRows(), ['Z']);
  t.equal('...and still on For you', await js(`document.querySelectorAll('#fav-new-tracks li').length`), 1);
}

section('14. No page errors');
t.equal('no uncaught exception in the page', exceptions, []);

console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `All ${t.count} checks passed`}.`);
await exit(t.fails ? 1 : 0);
