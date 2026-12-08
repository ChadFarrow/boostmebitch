#!/usr/bin/env node
/**
 * e2e: what is new stands on top of /demu (Chad, 2026-12-03: "if an album adds a track it
 * should be at the top. anything new needs to be at the top").
 *
 * The rules are pure and pinned by `check:demu` (order, headings, label) and
 * `check:demunew` (when something is new). This drives the page on a made-up list, in
 * New York time, at 320, 390 and 1280 px:
 * - a new track, and a new album with an old or a missing song date, stand first, under
 *   "This week", with the date they came and `1 new track` / `new`;
 * - an album with no event stands by its song date, with no label;
 * - no heading comes twice, the whole date line is inside its row, nothing scrolls sideways;
 * - the search keeps the order, and an answer from before `seenAt` works as it did.
 *
 * Signed out; the list is answered here, so it needs no Podcast Index.
 *
 *   BMB_APP=http://localhost:3000 npm run e2e:demunew
 *   SHOT_DIR=/some/dir   also writes screenshots there
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.BMB_APP ?? 'http://localhost:3000';
const SHOT_DIR = process.env.SHOT_DIR;
await requireApp(APP, `No app at ${APP}. Start one (npm run dev) or set BMB_APP.`);
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });

// Thursday 3 December 2026, 18:00 in New York.
const NOW = Date.UTC(2026, 11, 3, 23, 0, 0);
const sec = NOW / 1000;
const H = 3600;
const D = 24 * H;
const album = (id, title, song, seenAt, newTracks) => ({
  id, podcastGuid: `demu-new-${id}`, title, author: 'E2E Artist With A Long Name', medium: 'music', episodeCount: 7, app: 'self',
  ...(song ? { newestItemPubdate: song } : {}), ...(seenAt ? { seenAt } : {}), ...(newTracks ? { newTracks } : {}),
});
const ALBUMS = [
  album(1, 'No Event', sec - 3 * D, sec - 200 * D),
  album(2, 'No Date At All', undefined, sec - 250 * D),
  album(3, 'New Track', sec - 196 * D, sec - 7 * H, 1),
  album(4, 'New Album Old Song', sec - 237 * D, sec - 30 * H),
  album(5, 'New Album No Song Date', undefined, sec - 25 * H),
  album(6, 'Edited Today', sec - 127 * D, sec - 21 * D, 1),
  album(7, 'Three Tracks', sec - 300 * D, sec - 9 * D, 3),
  album(8, 'Song Dated Next Year', sec + 150 * D, sec - 12 * D),
];
const ORDER = ['New Track', 'New Album No Song Date', 'New Album Old Song', 'No Event', 'Three Tracks', 'Song Dated Next Year', 'Edited Today', 'No Date At All'];
let answer = ALBUMS;

const t = checker();
const { page } = await launchChrome({
  name: 'demunew',
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const errors = [];
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' });
// The page's clock: every `new Date()` and `Date.now()` reads the moment above, and runs on.
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => { const R = Date; const off = ${NOW} - R.now();
    const F = function (...a) { return new.target ? (a.length ? new R(...a) : new R(R.now() + off)) : new R(R.now() + off).toString(); };
    F.prototype = R.prototype; F.now = () => R.now() + off; F.parse = R.parse; F.UTC = R.UTC; window.Date = F; })();`,
});
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/demu*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 200));
  if (m.method !== 'Fetch.requestPaused') return;
  await send('Fetch.fulfillRequest', {
    requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
    body: Buffer.from(JSON.stringify({ albums: answer, answered: true, fetchedAt: NOW })).toString('base64'),
  });
});

const READ = `(() => [...document.querySelectorAll('section')].filter((s) => s.querySelector('[data-demu-age], h2')).map((s) => ({
  head: s.querySelector('h2')?.innerText ?? '',
  rows: [...s.querySelectorAll('button')].map((b) => b.innerText.split('\\n').map((x) => x.trim()).filter(Boolean)).filter((x) => x.length > 2),
})))()`;
const shot = async (name) => {
  if (!SHOT_DIR) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOT_DIR, `${name}.png`), Buffer.from(result.data, 'base64'));
};
const open = async () => {
  await send('Page.navigate', { url: `${APP}/demu?holiday=none` });
  return until(`document.querySelectorAll('section h2').length > 0`, 20000);
};

for (const [name, w, h, mobile] of [['320', 320, 640, true], ['390', 390, 844, true], ['1280', 1280, 800, false]]) {
  console.log(`${name} px`);
  answer = ALBUMS;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 3 : 1, mobile });
  t.ok('the list loads', await open());
  await wait(300);
  const groups = await js(READ);
  const rows = groups.flatMap((g) => g.rows);
  const titleOf = (r) => ORDER.find((x) => r.some((l) => l === x || l.startsWith(x)));
  t.equal('the order', rows.map(titleOf), ORDER);
  t.equal('"This week" holds what came this week', groups[0]?.rows.map(titleOf), ORDER.slice(0, 4));
  t.equal('the headings', groups.map((g) => g.head.toUpperCase()), ['THIS WEEK · NOV 30–DEC 6', 'LAST WEEK · NOV 23–29', 'WEEK OF NOV 16', 'WEEK OF NOV 9', 'NO DATE']);
  t.equal('no heading comes twice', new Set(groups.map((g) => g.head)).size, groups.length);
  // At 320 px the label stands on a line of its own.
  const line = (title) => { const r = rows.find((x) => titleOf(x) === title) ?? []; const i = r.findIndex((l) => /^[A-Z][a-z]{2} \d/.test(l)); return r.slice(i).join(' ').replace(/\s+/g, ' '); };
  t.equal('a new track says so, with the day it came', line('New Track'), 'Dec 3 · today 1 new track');
  t.equal('a new album with an old song date', line('New Album Old Song'), 'Dec 2 · 1 day new');
  t.equal('a new album with no song date', line('New Album No Song Date'), 'Dec 2 · 1 day new');
  t.equal('three tracks', line('Three Tracks'), 'Nov 24 · 9 days 3 new tracks');
  t.equal('a song dated next year is not "upcoming"', line('Song Dated Next Year'), 'Nov 21 · 12 days new');
  t.equal('no event: the song date and no label', line('No Event'), 'Nov 30 · 3 days');
  t.equal('three weeks on, no label', line('Edited Today'), 'Nov 12 · 3 weeks');
  t.ok('every label is whole, inside its row', await js(`[...document.querySelectorAll('[data-demu-new]')].length === 5 && [...document.querySelectorAll('[data-demu-new]')].every((x) => { const a = x.getBoundingClientRect(); const b = x.closest('button').getBoundingClientRect(); return a.width > 0 && a.right <= b.right + 0.5 && a.left >= b.left; })`),
    JSON.stringify(await js(`[...document.querySelectorAll('[data-demu-new]')].map((x) => [x.innerText, Math.round(x.getBoundingClientRect().right), Math.round(x.closest('button').getBoundingClientRect().right)])`)));
  t.ok('nothing scrolls sideways', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));
  await shot(`demu-${name}`);
  await js(`(() => { const i = document.querySelector('input.input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'new'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await wait(400);
  t.equal('a search keeps the order', (await js(READ)).flatMap((g) => g.rows).map(titleOf), ORDER.filter((x) => /new/i.test(x)));

  console.log(`${name} px, an answer from before the dates existed`);
  answer = ALBUMS.map(({ seenAt: _s, newTracks: _n, ...a }) => a);
  t.ok('the list loads', await open());
  await wait(300);
  const old = (await js(READ)).flatMap((g) => g.rows);
  t.equal('by song date, as it was', old.map(titleOf).slice(0, 3), ['Song Dated Next Year', 'No Event', 'Edited Today']);
  t.equal('no label', await js(`document.querySelectorAll('[data-demu-new]').length`), 0);
}
t.equal('no error on the page', errors, []);
await exit(t.failed ? 1 : 0);
