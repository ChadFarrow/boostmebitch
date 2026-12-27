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
// SURVIVING THE PAGE (PR 4 of #821). Sections 7-10 hold the route's SECOND
// answer and close the page under it, as a closed app: the next open must go on
// from the byte the parts reach — never from 0 — and join the host's exact file;
// a file that changed meanwhile must be refused with nothing kept; a browser
// with no Web Locks must wait for a press, then go on from the same byte; and
// CANCEL must keep nothing. `e2e:dlrestart` checks the direct half.
//
// OUR OWN LIMIT. `/api/audio` takes 6 requests a minute from one address, and this script makes
// about 17. So each case has an address of its own (`caller`), as another listener has, in the
// header that the route reads (`clientIp` in lib/rate-limit.ts). The limit stays on.
//
// SHOTS=<dir> saves the two refusals' rows at 390 and 1280 for a review-gate
// UI reviewer, and "Not finished" with its saved bytes; SHOTS_LIGHT=1 runs in
// the light theme and names them `-light`.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BRAND } from '../lib/brand.ts';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { RESET_DOWNLOADS, STORED_FILES, storedFiles } from './dl-storage.mjs';

const STORED_FILES_NO_HASH = storedFiles({ hash: false });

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

/** The address that `/api/audio` counts for this case; `open` takes the next one. */
let caller = 0;
/** How the route's answers are handled, per case. */
let mode = 'cut-first';
/** Every `/api/audio` answer CDP saw: its `from`, its status, its headers. */
const answers = [];
/** The answers 'hold-rest' never let through. */
const held = [];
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
      // 'hold-rest': the rest is never answered; the test closes the page under it.
      if (!first && mode === 'hold-rest') { held.push(requestId); return; }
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
    if (u.pathname === '/api/audio') {
      const headers = Object.entries({ ...request.headers, 'x-real-ip': `10.83.0.${caller}` }).map(([name, value]) => ({ name, value }));
      await send('Fetch.continueRequest', { requestId, headers });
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
  { urlPattern: '*/api/audio?*', requestStage: 'Request' },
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
  caller += 1;
  answers.length = 0;
  held.length = 0;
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
  await send('Page.navigate', { url: `${APP}/podcasts` });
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
/** The `partials` rows: a download not finished (PR 4 of #821). */
const partials = async () => (await storage())?.partials ?? null;
/** The row's download control, by its label — never its queue button, which names the episode too. */
const rowLabel = () => js(`[...document.querySelectorAll('#fav-new-list button[aria-label]')].map((b) => b.getAttribute('aria-label')).find((a) => /download/i.test(a) && /Episode A/.test(a)) ?? null`);
/** /podcasts again, as a reopened app: the library stays. */
async function reload() {
  answers.length = 0;
  await send('Page.navigate', { url: `${APP}/podcasts` });
  if (!(await until(`!!document.querySelector('#fav-new-list button[aria-label*="Episode A"]')`, 45000))) {
    t.fail('the row rendered its download button within 45 s', JSON.stringify(await js(`document.body.innerText.slice(0, 300)`)));
    await finish();
  }
}
/** Until the first answer's half is saved as one part and the rest is held. */
const halfSaved = async () => {
  const half = await until(`(async () => {
    const r = await ${STORED_FILES_NO_HASH};
    const p = r.partials[0];
    return p && p.heldBytes === ${HALF} && p.partsHeld === 1 && p.state === 'running' ? p : null;
  })()`, 60_000);
  // The page asks for the rest AFTER it saved the half. Left earlier, that answer counted for the next page.
  for (const end = Date.now() + 15_000; !held.length && Date.now() < end;) await wait(50);
  return held.length ? half : null;
};
const LIGHT = process.env.SHOTS_LIGHT === '1';
/** The row and its message (or `at`, a page expression), at 390 (as the run) and at 1280. */
async function shot(name, at = `document.querySelector('#fav-new-list [role="alert"]')`) {
  if (!process.env.SHOTS) return;
  mkdirSync(process.env.SHOTS, { recursive: true });
  for (const [size, m] of [['phone', null], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    if (m) await send('Emulation.setDeviceMetricsOverride', m);
    await js(`(() => { (${at})?.scrollIntoView({ block: 'center' }); return true; })()`);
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
  t.equal('...and no row is kept: nothing starts at the next open', await partials(), []);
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
  t.equal('...and no row is kept: nothing starts at the next open', await partials(), []);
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
  t.equal('...and no row is kept: nothing starts at the next open', await partials(), []);
}

// ---------------------------------------------------------------------------
section('5. A piece runs past the stated end: refused as a changed file, nothing stored');
// ---------------------------------------------------------------------------
mode = 'too-long';
await open();
{
  await pressDownload();
  const end = await outcome(120_000);
  t.equal('the row says the episode changed', end, { error: 'The episode changed on its host while it downloaded. Retry it.' });
  t.equal('the rest was asked for once', answers.map((a) => a.from), [null, String(HALF)]);
  t.equal('nothing is stored — before, the longer file was stored as whole', await stored(), []);
  t.equal('...and the part written before the refusal is deleted', await orphans(), []);
  t.equal('...and no row is kept: nothing starts at the next open', await partials(), []);
}

// ---------------------------------------------------------------------------
section('7. The page closes mid-file: the next open goes on from the saved half, and the file is the host\'s');
// ---------------------------------------------------------------------------
mode = 'hold-rest';
await open();
{
  await pressDownload();
  const row = await halfSaved();
  t.ok('the first half is saved as one part, and the row says how far', !!row, JSON.stringify(await partials()));
  t.equal('...with the total and the run it continues', row && [row.total, !!row.run], [SIZE, true]);
  mode = 'pass';
  await reload();
  const end = await outcome(120_000);
  t.equal('the next open finishes it, with no press', end, { done: true });
  t.equal('it asked ONLY for the rest: from the byte the part reaches', answers.map((a) => a.from), [String(HALF)]);
  t.equal('one file is stored, byte for byte the host\'s', await stored(), [{ size: SIZE, sha: REF_SHA }]);
  t.equal('no row is left', await partials(), []);
  t.equal('...and no part', await orphans(), []);
}

// ---------------------------------------------------------------------------
section('8. The file changed on the host while the page was closed: refused, nothing kept');
// ---------------------------------------------------------------------------
mode = 'hold-rest';
await open();
{
  await pressDownload();
  t.ok('the first half is saved', !!(await halfSaved()));
  mode = 'changed';
  await reload();
  const end = await outcome(120_000);
  t.equal('the row says the episode changed', end, { error: 'The episode changed on its host while it downloaded. Retry it.' });
  t.equal('nothing is stored', await stored(), []);
  t.equal('the saved half is deleted', await orphans(), []);
  t.equal('...and the row: RETRY starts from 0, and nothing starts by itself', await partials(), []);
}

// ---------------------------------------------------------------------------
section('9. No Web Locks: the next open waits, paused, and CONTINUE goes on from the saved half');
// ---------------------------------------------------------------------------
const noLocks = await send('Page.addScriptToEvaluateOnNewDocument', {
  source: "Object.defineProperty(Navigator.prototype, 'locks', { configurable: true, get() { return undefined; } });",
});
mode = 'hold-rest';
await open();
{
  t.equal('this page has no Web Locks', await js('typeof navigator.locks'), 'undefined');
  await pressDownload();
  t.ok('the first half is saved', !!(await halfSaved()));
  mode = 'pass';
  await reload();
  await wait(4000);
  t.equal('the next open asks for nothing', answers.length, 0);
  t.equal('the row reads paused, with its saved bytes', await rowLabel(), 'Continue the download of Episode A, 4.5 MB of 8.9 MB saved');
  // The 'icon' button has no size slot: the still fill is its one mark.
  const fill = await js(`(() => { const b = [...document.querySelectorAll('#fav-new-list button[aria-label]')].find((x) => /^Continue the download of Episode A/.test(x.getAttribute('aria-label'))); const f = b?.querySelector('span[aria-hidden][style]'); return f ? { width: f.style.width, moving: !!b.querySelector('.animate-bolt') } : null; })()`);
  t.equal('...and its fill stands still at the saved half', fill, { width: '50%', moving: false });
  await shot('new-row-paused-saved', `document.querySelector('#fav-new-list li')`);

  const pushed = await js(`(() => { if (!window.next?.router?.push) return false; window.next.router.push('/downloads'); return true; })()`);
  t.ok('/downloads opens in the same page', pushed);
  await until(`document.querySelectorAll('[data-unfinished]').length === 1 || null`, 15000);
  const u = await js(`(() => { const li = document.querySelector('[data-unfinished]'); return li && { text: li.textContent.replace(/\\s+/g, ' '), buttons: [...li.querySelectorAll('button')].map((b) => b.textContent.trim()) }; })()`);
  t.ok('"Not finished" names its saved bytes', /4\.5 MB of 8\.9 MB saved/.test(u?.text ?? ''), u?.text);
  t.equal('...and offers CONTINUE and DELETE', u?.buttons, ['CONTINUE', 'DELETE']);
  if (process.env.SHOTS) {
    for (const [size, m] of [['phone', null], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
      if (m) await send('Emulation.setDeviceMetricsOverride', m);
      await js(`(() => { document.querySelector('#dl-unfinished')?.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); return true; })()`);
      await wait(700);
      const r = await send('Page.captureScreenshot', { format: 'png' });
      mkdirSync(process.env.SHOTS, { recursive: true });
      writeFileSync(`${process.env.SHOTS}/downloads-unfinished-paused-saved-${size}${LIGHT ? '-light' : ''}.png`, Buffer.from(r.result.data, 'base64'));
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  }
  await js(`(() => { [...document.querySelectorAll('[data-unfinished] button')].find((b) => b.textContent.trim() === 'CONTINUE')?.click(); return true; })()`);
  const done = await until(`(async () => (await ${STORED_FILES_NO_HASH}).files.length === 1 || null)()`, 120_000);
  t.ok('CONTINUE finishes it', !!done);
  t.equal('...asking only for the rest', answers.map((a) => a.from), [String(HALF)]);
  t.equal('...and the file is the host\'s', await stored(), [{ size: SIZE, sha: REF_SHA }]);
  t.equal('no row is left', await partials(), []);
}
await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: noLocks.result.identifier });

// ---------------------------------------------------------------------------
section('10. CANCEL with half saved keeps nothing, and nothing starts at the next open');
// ---------------------------------------------------------------------------
mode = 'hold-rest';
await open();
{
  await pressDownload();
  t.ok('the first half is saved', !!(await halfSaved()));
  t.ok('the control reads downloading, and is pressed: CANCEL', await js(`(() => { const b = document.querySelector('#fav-new-list button[aria-label^="Downloading Episode A"]'); b?.click(); return !!b; })()`), await rowLabel());
  await until(`(() => [...document.querySelectorAll('#fav-new-list button[aria-label]')].some((b) => /^Download Episode A to play/.test(b.getAttribute('aria-label'))) || null)()`, 10000);
  await wait(500);
  t.equal('the saved half is deleted', await orphans(), []);
  t.equal('...and the row', await partials(), []);
  mode = 'pass';
  await reload();
  await wait(4000);
  t.equal('the next open asks for nothing', answers.length, 0);
}

section('11. No page errors');
t.equal('no uncaught exception in the page', exceptions, []);
await finish();
