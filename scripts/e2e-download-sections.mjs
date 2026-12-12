// `/downloads` lists PODCASTS and MUSIC in two sections, driven in a real browser.
//
// Asked for by Chad, 2026-12-06: music is downloaded to keep, a podcast episode
// to hear once. So the page shows two sections, each with its own DELETE, and
// the "Delete after playing" switch sits in Podcasts only. The section is the
// switch's own boundary (`downloadSection`, lib/util.ts): a record with no
// `feedMedium` — an old one, or a playlist's track — is listed under Music.
//
// WHAT IT PINS:
//   1. Five records (2 podcast episodes of one show, 2 tracks of one album, 1
//      with no medium): a Podcasts section, then a Music section, with 2 and 3.
//      The no-medium record is under Music. The switch is in Podcasts, and only
//      there. DELETE ALL is still offered.
//   2. Music's DELETE, then CANCEL: nothing is deleted.
//   3. Podcasts' DELETE asks with the count; DELETE 2 removes the two podcast
//      records, and ONLY them — the three music records are still on disk and
//      listed. Podcasts then says it has none, and the switch is still there.
//   4. Phone emulation (390×844): no sideways overflow, each section DELETE at
//      least 24×24. SHOTS=<dir> saves the review gate's screenshots.
//   5. Music's DELETE 3: the library is empty, the page says so, and the switch
//      is still offered (it is set before anything is downloaded).
//
// Records are written through the browser's own IndexedDB API under the app's
// database and store names, as `e2e-downloads-read-error` does. Chrome resolves
// no host but the app's and loopback; nothing is downloaded, played or published.
//
//   npm run dev  (or build + start; any server on APP_URL)
//   APP_URL=http://127.0.0.1:3000 npm run e2e:dlsections

import { writeFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? process.env.BMB_APP ?? 'http://127.0.0.1:3000';
const NOTHING = 'Nothing downloaded yet';
const NO_PODCASTS = 'No podcast episodes downloaded';

await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` or \`npm run build && npm run start\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);

const { page } = await launchChrome({
  name: 'download-sections',
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;
await send('Page.enable');
await send('Runtime.enable');

const text = () => js('document.body.innerText');
async function openDownloads() {
  await send('Page.navigate', { url: `${APP}/downloads` });
  await until(`document.readyState === 'complete'`, 60000);
  await until(`!document.body.innerText.includes('Reading your downloads')`, 30000);
}

const RECORDS = [
  { key: 'e2e-sec-pod-1', title: 'E2E Pod Episode 1', feedTitle: 'E2E Podcast Show', feedGuid: 'e2e-sec-pod', feedMedium: 'podcast', sizeBytes: 30_000_000 },
  { key: 'e2e-sec-pod-2', title: 'E2E Pod Episode 2', feedTitle: 'E2E Podcast Show', feedGuid: 'e2e-sec-pod', feedMedium: 'podcast', sizeBytes: 31_000_000 },
  { key: 'e2e-sec-trk-1', title: 'E2E Track 1', feedTitle: 'E2E Album', feedGuid: 'e2e-sec-album', feedMedium: 'music', sizeBytes: 5_000_000 },
  { key: 'e2e-sec-trk-2', title: 'E2E Track 2', feedTitle: 'E2E Album', feedGuid: 'e2e-sec-album', feedMedium: 'music', sizeBytes: 5_100_000 },
  // No `feedMedium`: a record from before the field, or a playlist's track.
  { key: 'e2e-sec-old-1', title: 'E2E Old Download', feedTitle: 'E2E Other Show', feedGuid: 'e2e-sec-other', sizeBytes: 4_000_000 },
];
const MUSIC_KEYS = ['e2e-sec-old-1', 'e2e-sec-trk-1', 'e2e-sec-trk-2'];

const storedKeys = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve('open failed');
  req.onsuccess = () => {
    const q = req.result.transaction('downloads').objectStore('downloads').getAllKeys();
    q.onsuccess = () => { req.result.close(); resolve(q.result.map(String).sort()); };
    q.onerror = () => resolve('getAllKeys failed');
  };
})`);

const sectionIds = () => js(`[...document.querySelectorAll('[data-dl-section]')].map((s) => s.dataset.dlSection)`);
const sectionCount = (id) => js(`document.querySelector('[data-dl-section="${id}"]')?.dataset.dlCount ?? null`);
const inSection = (id, needle) => js(`(document.querySelector('[data-dl-section="${id}"]')?.innerText ?? '').includes(${JSON.stringify(needle)})`);
const press = (sel) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); b?.click(); return !!b; })()`);
const switchesIn = (id) => js(`document.querySelectorAll('[data-dl-section="${id}"] [role=switch]').length`);
const switchesOnPage = () => js(`[...document.querySelectorAll('[role=switch]')].filter((b) => /DELETE AFTER PLAYING/.test(b.textContent ?? '')).length`);

// --- Five downloads really on disk ---------------------------------------------
await openDownloads();
t.ok('the library starts empty', (await text()).includes(NOTHING), (await text()).slice(0, 300));
t.equal('five download records are on disk', await js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve('open failed');
  req.onsuccess = () => {
    const tx = req.result.transaction('downloads', 'readwrite');
    const store = tx.objectStore('downloads');
    const now = Date.now();
    ${JSON.stringify(RECORDS)}.forEach((r, i) => store.put({
      ...r, enclosureUrl: 'https://example.invalid/' + r.key + '.mp3', enclosureType: 'audio/mpeg',
      createdAt: now - (10 - i) * 1000, itemGuid: r.key,
    }));
    tx.oncomplete = () => { req.result.close(); resolve('ok'); };
    tx.onerror = () => resolve('put failed');
  };
})`), 'ok');

// ------------------------------------------------------------------------------------
section('1. Two sections: Podcasts, then Music');
await openDownloads();
t.ok('the sections render', await until(`document.querySelectorAll('[data-dl-section]').length === 2`, 10000), (await text()).slice(0, 400));
t.equal('in the order podcasts, music', JSON.stringify(await sectionIds()), JSON.stringify(['podcasts', 'music']));
t.equal('Podcasts holds 2', await sectionCount('podcasts'), '2');
t.equal('Music holds 3', await sectionCount('music'), '3');
t.ok('the show of the podcast episodes is under Podcasts', await inSection('podcasts', 'E2E Podcast Show'));
t.ok('the album is under Music', await inSection('music', 'E2E Album'));
t.ok('the download with no medium is under Music', await inSection('music', 'E2E Old Download'));
t.ok('...and not under Podcasts', !(await inSection('podcasts', 'E2E Old Download')));
t.equal('the delete-after-playing switch is in Podcasts', await switchesIn('podcasts'), 1);
t.equal('...and nowhere else on the page', await switchesOnPage(), 1);
t.ok('its sentence says music is never removed', await inSection('podcasts', 'Music is never removed'));
t.ok('DELETE ALL is still offered', /DELETE ALL/.test(await text()));
t.ok('each section has its own DELETE', await js(`document.querySelectorAll('[data-dl-section] [data-dl-section-delete]').length === 2`));

// ------------------------------------------------------------------------------------
section('2. Music: DELETE, then CANCEL');
t.ok('Music DELETE is pressed', await press('[data-dl-section="music"] [data-dl-section-delete]'));
t.ok('it asks, with the count', await until(`(document.querySelector('[data-dl-section="music"]')?.innerText ?? '').includes('Delete 3 music downloads')`, 5000),
  await js(`document.querySelector('[data-dl-section="music"]')?.innerText.slice(0, 300)`));
t.ok('CANCEL is pressed', await press('[data-dl-section="music"] [data-dl-section-cancel]'));
await wait(500);
t.equal('nothing was deleted', JSON.stringify(await storedKeys()), JSON.stringify(RECORDS.map((r) => r.key).sort()));
t.equal('Music still holds 3', await sectionCount('music'), '3');

// ------------------------------------------------------------------------------------
section('3. Podcasts: DELETE 2 removes the podcast episodes only');
t.ok('Podcasts DELETE is pressed', await press('[data-dl-section="podcasts"] [data-dl-section-delete]'));
t.ok('it asks, with the count', await until(`(document.querySelector('[data-dl-section="podcasts"]')?.innerText ?? '').includes('Delete 2 podcast downloads')`, 5000));
t.ok('the answer reads DELETE 2', await js(`document.querySelector('[data-dl-section="podcasts"] [data-dl-section-confirm]')?.textContent.trim() === 'DELETE 2'`));
t.ok('DELETE 2 is pressed', await press('[data-dl-section="podcasts"] [data-dl-section-confirm]'));
t.ok('Podcasts says it has none', await until(`(document.querySelector('[data-dl-section="podcasts"]')?.innerText ?? '').includes(${JSON.stringify(NO_PODCASTS)})`, 10000),
  await js(`document.querySelector('[data-dl-section="podcasts"]')?.innerText.slice(0, 300)`));
t.equal('only the music records are left on disk', JSON.stringify(await storedKeys()), JSON.stringify(MUSIC_KEYS));
t.equal('Music still holds 3', await sectionCount('music'), '3');
t.equal('the switch is still offered', await switchesIn('podcasts'), 1);
t.ok('Podcasts offers no DELETE with nothing in it', await js(`!document.querySelector('[data-dl-section="podcasts"] [data-dl-section-delete]')`));

// ------------------------------------------------------------------------------------
section('4. Phone emulation (390×844)');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
// Put the podcasts back, so both headings are measured with a DELETE.
await js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onsuccess = () => {
    const tx = req.result.transaction('downloads', 'readwrite');
    const store = tx.objectStore('downloads');
    ${JSON.stringify(RECORDS.slice(0, 2))}.forEach((r) => store.put({ ...r, enclosureUrl: 'https://example.invalid/' + r.key + '.mp3', createdAt: Date.now(), itemGuid: r.key }));
    tx.oncomplete = () => { req.result.close(); resolve(true); };
  };
})`);
await openDownloads();
await until(`document.querySelectorAll('[data-dl-section-delete]').length === 2`, 10000);
await wait(400);
const m = await js(`(() => ({
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  deletes: [...document.querySelectorAll('[data-dl-section-delete]')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
}))()`);
t.ok('the page does not overflow sideways', m.overflow <= 0, JSON.stringify(m));
t.ok('each section DELETE is at least 24×24', m.deletes.length === 2 && m.deletes.every(([w, h]) => w >= 24 && h >= 24), JSON.stringify(m));
// SHOTS=<dir>: the review gate's screenshots (the reviewers open no browser).
// `review-screens.mjs` seeds localStorage only, and this page is empty without
// IndexedDB records, so the shots are taken here, from the seeded library.
async function shot(name, width) {
  await wait(400);
  const height = await js('document.documentElement.scrollHeight');
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
  writeFileSync(`${process.env.SHOTS}/${name}.png`, Buffer.from((r.result ?? r).data, 'base64'));
}
if (process.env.SHOTS) {
  await shot('downloads-phone', 390);
  await press('[data-dl-section="podcasts"] [data-dl-section-delete]');
  await shot('downloads-phone-asking', 390);
  await press('[data-dl-section="podcasts"] [data-dl-section-cancel]');
  await js(`(localStorage.setItem('bmb:theme', 'light'), true)`);
  await openDownloads();
  await shot('downloads-phone-light', 390);
  await js(`(localStorage.removeItem('bmb:theme'), true)`);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await openDownloads();
  await shot('downloads-desktop', 1280);
}
await send('Emulation.clearDeviceMetricsOverride');

// ------------------------------------------------------------------------------------
section('5. Everything deleted, section by section');
await openDownloads();
await until(`document.querySelectorAll('[data-dl-section-delete]').length === 2`, 10000);
await press('[data-dl-section="podcasts"] [data-dl-section-delete]');
await until(`!!document.querySelector('[data-dl-section="podcasts"] [data-dl-section-confirm]')`, 5000);
await press('[data-dl-section="podcasts"] [data-dl-section-confirm]');
await until(`!document.querySelector('[data-dl-section="podcasts"] [data-dl-section-delete]')`, 10000);
await press('[data-dl-section="music"] [data-dl-section-delete]');
await until(`!!document.querySelector('[data-dl-section="music"] [data-dl-section-confirm]')`, 5000);
await press('[data-dl-section="music"] [data-dl-section-confirm]');
t.ok('the library says it is empty', await until(`document.body.innerText.includes(${JSON.stringify(NOTHING)})`, 10000), (await text()).slice(0, 400));
t.equal('nothing is left on disk', JSON.stringify(await storedKeys()), '[]');
t.ok('Music is not shown with nothing in it', await js(`!document.querySelector('[data-dl-section="music"]')`));
t.equal('the switch is still offered', await switchesIn('podcasts'), 1);
t.ok('...with no second "none" claim under it', !(await inSection('podcasts', NO_PODCASTS)));

console.log(`\n${t.count} checks, ${t.fails} failed`);
if (t.fails === 0) console.log('all end-to-end checks passed — nothing left this machine');
await exit(t.fails ? 1 : 0);
