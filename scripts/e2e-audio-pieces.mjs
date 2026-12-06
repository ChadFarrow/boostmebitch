// Drives a proxied download that comes in PIECES, in a real browser, against the
// real `/api/audio` route and a real host that answers byte ranges.
//
//   npm run dev                                          # in another terminal
//   npm run e2e:audiopieces                              # add --headed to watch
//   APP_URL=http://127.0.0.1:3809 npm run e2e:audiopieces
//
// WHY. Chad, 2026-12-05, Firefox: a 222 MB episode from a host with no CORS went
// red at 28 MB, because Vercel ended `/api/audio` at 300 s. The route now ends its
// own answer at PROXY_PIECE_MS and the client asks for the rest with `?from=N`
// ("A slow proxied download, in pieces" in lib/downloads/download-rules.ts).
// `check:downloads` pins the rules and the route's own end (`endPieceAt`) with a
// fake host; `check:audiowire` pins the piece headers on Next's real wire. This
// checks the WIRING: that the client asks for the right byte, that the route
// sends the host a range and passes its 206 on, and that the pieces join into a
// file byte-for-byte equal to the host's — and that a piece from a changed file,
// a file with no validator, and a host that cannot continue are refused, with
// nothing stored.
//
// THE HOST is SoundHelix's 8.9 MB example mp3 (`check:audiowire` records its
// headers): it answers `Range` with a 206 and a strong ETag, and it sends no
// `Access-Control-Allow-Origin`, so the browser's own read is refused as the real
// host's was, and the download goes through the route. A run fetches it about
// four times (once from Node, for the reference hash). Podcast Index is never
// asked: the list is seeded on disk and `/api/feed` is answered by CDP.
//
// THE CUT. Waiting 270 s for the route's own end is `check:downloads`' job. Here
// CDP takes the route's FIRST answer at the Response stage and hands the browser
// half its body, with every header as it arrived but the length: what the
// route's clean end at PROXY_PIECE_MS looks like to the client.
//
// SHOTS=<dir> saves the two refusals' rows at 390 and 1280 for a review-gate
// UI reviewer; SHOTS_LIGHT=1 runs in the light theme and names them `-light`.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BRAND } from '../lib/brand.ts';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, STORED_FILES } from './dl-storage.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

const SONG = 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3';
const SIZE = 8_945_229;
const HALF = Math.floor(SIZE / 2);

// The reference: the host's own bytes, read once from Node.
const ref = Buffer.from(await (await fetch(SONG, { headers: { 'User-Agent': BRAND.userAgent } })).arrayBuffer());
const REF_SHA = createHash('sha256').update(ref).digest('hex');

const t = checker();
const section = (s) => console.log(`\n${s}`);
const chrome = await launchChrome({ name: 'audiopieces' });
const { page } = chrome;
const { send, js, on } = page;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const exceptions = [];

// ---- the fixture: one row in NEW EPISODES, its enclosure the real host ------
const nowSec = () => Math.floor(Date.now() / 1000);
const show = { id: 8301, podcastGuid: 'e2e-pieces-show', title: 'Pieces Show', author: 'e2e', url: 'https://feeds.e2e.invalid/pieces.xml', medium: 'podcast', addedAt: 1700000000000 };
const row = {
  id: 893001, guid: 'e2e-pieces-ep', feedId: show.id, title: 'Episode A', datePublished: nowSec() - 3600, duration: 372,
  enclosureUrl: SONG, enclosureType: 'audio/mpeg', enclosureLength: SIZE,
};

/** How the route's answers are handled, per case. */
let mode = 'cut-first';
/** Every `/api/audio` answer CDP saw: its `from`, its status, its headers. */
const answers = [];
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, responseStatusCode, responseHeaders } = m.params;
  const u = new URL(request.url);
  try {
    if (u.pathname === '/api/feed') {
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64({ podcast: { ...show, addedAt: undefined }, episodes: [{ ...row, id: 1893001 }] }),
      });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      const asked = (u.searchParams.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: b64({ episodes: [], covered: asked, truncated: false }),
      });
      return;
    }
    if (u.pathname === '/api/audio' && responseStatusCode !== undefined) {
      const from = u.searchParams.get('from');
      const h = Object.fromEntries(responseHeaders.map((x) => [x.name.toLowerCase(), x.value]));
      answers.push({ from, status: responseStatusCode, headers: h });
      const first = from === null;
      if (!first && mode === 'refused') {
        // The route's answer for a host that cannot continue.
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 416, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
          body: b64({ error: 'host cannot resume' }),
        });
        return;
      }
      if (!first && mode !== 'changed' && mode !== 'too-long') { await send('Fetch.continueRequest', { requestId }); return; }
      const got = await send('Fetch.getResponseBody', { requestId });
      const whole = Buffer.from(got.result.body, got.result.base64Encoded ? 'base64' : 'utf8');
      let headers = responseHeaders.filter((x) => !/^(content-length|transfer-encoding)$/i.test(x.name));
      if (first && mode === 'no-validator') headers = headers.filter((x) => !/^x-source-validator$/i.test(x.name));
      if (!first && mode === 'changed') {
        headers = headers.map((x) => (/^x-source-validator$/i.test(x.name) ? { name: x.name, value: '"edited-since"' } : x));
      }
      await send('Fetch.fulfillRequest', {
        requestId, responseCode: responseStatusCode, responseHeaders: headers,
        // 'too-long': the real rest of the file, then 1,000 bytes more.
        body: (first ? whole.subarray(0, HALF) : mode === 'too-long' ? Buffer.concat([whole, Buffer.alloc(1000)]) : whole).toString('base64'),
      });
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed*', requestStage: 'Request' },
  { urlPattern: '*/api/new-episodes*', requestStage: 'Request' },
  { urlPattern: '*/api/audio?*', requestStage: 'Response' },
] });

const until = async (expr, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await js(expr).catch(() => null);
    if (v || Date.now() > end) return v;
    await wait(250);
  }
};
async function open() {
  answers.length = 0;
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const favs = { [show.podcastGuid]: show };
  const marks = { [show.podcastGuid]: nowSec() };
  const rec = { checkedAt: Date.now(), marks, seeded: marks, rows: [row] };
  await js(`(async () => { localStorage.clear();
    ${RESET_DOWNLOADS}
    ${LIGHT ? "localStorage.setItem('bmb:theme', 'light');" : ''}
    localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))});
    localStorage.setItem('bmb:newmarks:guest', ${JSON.stringify(JSON.stringify(rec))});
    return true; })()`);
  await send('Page.navigate', { url: `${APP}/new` });
  const btn = await until(`!!document.querySelector('button[aria-label^="Download Episode A to play"]')`, 45000);
  if (!btn) {
    t.fail('the row rendered its download button within 45 s', JSON.stringify(await js(`document.body.innerText.slice(0, 300)`)));
    await finish();
  }
  await wait(800);
}
const pressDownload = () => js(`(() => { const b = document.querySelector('button[aria-label^="Download Episode A to play"]'); b?.click(); return !!b; })()`);
/** The row's end state: stored, or its red message. */
const outcome = (ms) => until(`(() => {
  const err = document.querySelector('#fav-new-list [role="alert"]');
  if (err) return { error: err.textContent };
  if (document.querySelector('button[aria-label="Remove the download of Episode A"]')) return { done: true };
  return null;
})()`, ms);
/** Every stored audio file, wherever its bytes are (scripts/dl-storage.mjs): its size and SHA-256. */
const storage = () => js(STORED_FILES);
const stored = async () => ((await storage())?.files ?? []).filter((f) => f.size >= 100_000).map((f) => ({ size: f.size, sha: f.sha }));
/** Parts that no record names: what a refused download left behind. */
const orphans = async () => (await storage())?.orphans ?? null;
const LIGHT = process.env.SHOTS_LIGHT === '1';
/** The row and its message, at 390 (as the run) and at 1280. */
async function shot(name) {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const [size, m] of [['phone', null], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    if (m) await send('Emulation.setDeviceMetricsOverride', m);
    await js(`(() => { document.querySelector('#fav-new-list [role="alert"]')?.scrollIntoView({ block: 'center' }); return true; })()`);
    await wait(700);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${process.env.SHOTS}/${name}-${size}${LIGHT ? '-light' : ''}.png`, Buffer.from(r.result.data, 'base64'));
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await wait(400);
}
async function finish() {
  console.log(`\n${t.fails ? `${t.fails} of ${t.count} checks FAILED` : `All ${t.count} checks passed`}.`);
  await exit(t.fails ? 1 : 0);
}

// ---------------------------------------------------------------------------
section('1. The first answer stops halfway: the client asks for the rest, and the pieces join into the host\'s exact file');
// ---------------------------------------------------------------------------
mode = 'cut-first';
await open();
{
  t.ok('the row\'s ↓ is pressed', await pressDownload());
  const end = await outcome(120_000);
  console.log(`  (answers: ${JSON.stringify(answers.map((a) => ({ from: a.from, status: a.status, start: a.headers['x-range-start'], total: a.headers['x-total-length'], len: a.headers['x-expected-length'], v: a.headers['x-source-validator'] })))})`);
  t.equal('the row ends downloaded', end, { done: true });
  t.equal('two answers: the whole file from 0, then the rest from the byte the client held', answers.map((a) => a.from), [null, String(HALF)]);
  t.equal('the first answer states where it starts, the total and the host\'s ETag',
    [answers[0]?.headers['x-range-start'], answers[0]?.headers['x-total-length'], answers[0]?.headers['x-source-validator']], ['0', String(SIZE), '"887e4d-49dc0818373c0"']);
  t.equal('the second is the host\'s 206, passed on: it starts at the byte asked for, with the same total and ETag',
    [answers[1]?.headers['x-range-start'], answers[1]?.headers['x-total-length'], answers[1]?.headers['x-expected-length'], answers[1]?.headers['x-source-validator']],
    [String(HALF), String(SIZE), String(SIZE - HALF), '"887e4d-49dc0818373c0"']);
  t.equal('one file is stored, byte for byte the host\'s', await stored(), [{ size: SIZE, sha: REF_SHA }]);
  // A piece ends on a part's edge (downloads-cache.ts, `flush`), so each of the
  // two answers is one part, and the type is the feed's (the route answers
  // octet-stream on purpose).
  const f = (await storage())?.files?.find((x) => x.size === SIZE);
  t.equal('...as PARTS in IndexedDB, one per answer, with the feed\'s media type', f && { store: f.store, parts: f.parts, type: f.type }, { store: 'parts', parts: 2, type: 'audio/mpeg' });
}

// ---------------------------------------------------------------------------
section('2. The file changed on the host between pieces: refused, nothing stored');
// ---------------------------------------------------------------------------
mode = 'changed';
await open();
{
  await pressDownload();
  const end = await outcome(120_000);
  t.equal('the row says the episode changed', end, { error: 'The episode changed on its host while it downloaded. Retry it.' });
  t.equal('nothing is stored', await stored(), []);
  t.equal('...and the part written before the refusal is deleted', await orphans(), []);
  t.equal('no horizontal overflow at 390px', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  await shot('new-row-changed');
}

// ---------------------------------------------------------------------------
section('3. No validator on the first answer: no piece is ever asked for, nothing stored');
// ---------------------------------------------------------------------------
mode = 'no-validator';
await open();
{
  await pressDownload();
  const end = await outcome(120_000);
  t.equal('the row says how far it got', end, { error: 'The download stopped after 4.5 MB of 8.9 MB. Retry it.' });
  t.equal('one answer only: the rest was never asked for', answers.map((a) => a.from), [null]);
  t.equal('nothing is stored', await stored(), []);
  t.equal('...and the part written before the refusal is deleted', await orphans(), []);
  await shot('new-row-stopped');
}

// ---------------------------------------------------------------------------
section('4. The route says the host cannot continue (416): refused, nothing stored');
// ---------------------------------------------------------------------------
mode = 'refused';
await open();
{
  await pressDownload();
  const end = await outcome(120_000);
  t.equal('the row says how far it got', end, { error: 'The download stopped after 4.5 MB of 8.9 MB. Retry it.' });
  t.equal('the rest was asked for once', answers.map((a) => a.from), [null, String(HALF)]);
  t.equal('nothing is stored', await stored(), []);
  t.equal('...and the part written before the refusal is deleted', await orphans(), []);
}

// ---------------------------------------------------------------------------
section('5. A piece runs past the stated end: refused as a changed file, nothing stored');
// ---------------------------------------------------------------------------
// The route allows 6 requests a minute per IP and sections 1-4 made 7: wait
// for the window, or this case reads our own 429.
await wait(61_000);
mode = 'too-long';
await open();
{
  await pressDownload();
  const end = await outcome(120_000);
  t.equal('the row says the episode changed', end, { error: 'The episode changed on its host while it downloaded. Retry it.' });
  t.equal('the rest was asked for once', answers.map((a) => a.from), [null, String(HALF)]);
  t.equal('nothing is stored — before, the longer file was stored as whole', await stored(), []);
  t.equal('...and the part written before the refusal is deleted', await orphans(), []);
}

section('6. No page errors');
t.equal('no uncaught exception in the page', exceptions, []);
await finish();
