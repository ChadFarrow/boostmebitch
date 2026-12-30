// The search box over the reader's OWN things: /downloads, Music › Library, its whole lists.
//
// Asked for by Chad, 2026-12-30, from his iPhone with 169 songs on it: "A search in download would
// be nice", then of Music › Library: "Maybe search here too".
//
// WHAT IT PINS:
//   1. /downloads: a song found inside an album opens the album with that song only. A name shows the
//      album closed and whole, an artist says whose it is, the unfinished list is searched too.
//   2. NO DELETE TAKES WHAT THE SEARCH HIDES: DELETE ALL and a section's DELETE are gone, an open
//      question goes away with the next letter, and "DELETE 1" beside a found song leaves the
//      other songs of the album on disk.
//   3. Nothing found: the line has the typed words and the true number, never "Nothing downloaded",
//      and one press clears it.
//   4. The number found is said once the typing rests, not on each letter.
//   5. Music › Library: an album beyond the first tiles is found, a section with none is not drawn,
//      nothing found, clear; a whole list has the box; Back from a show brings the words back.
//   6. No box over a handful of downloads. No request leaves for a search.
//   7. Phone (375×667, touch): no sideways overflow, 24×24 targets, 16px text, the first result
//      above the keyboard. Typing stays quick with 300 downloads at a quarter of the speed.
//
// Signed out. Records go in through IndexedDB and localStorage, as `e2e:dlsections` does. Chrome
// resolves no host but the app's. SHOTS=<dir> saves the review gate's screenshots.
//
//   APP_URL=http://127.0.0.1:3000 npm run e2e:libsearch

import { writeFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait, SEEN_WHATS_NEW } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS;
await requireApp(APP, `Nothing is serving ${APP}.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({
  name: 'library-search',
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;
const asked = [];
page.on((m) => { if (m.method === 'Network.requestWillBeSent') asked.push(m.params.request.url); });
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });

// --- what is on the device ---------------------------------------------------------
const song = (n, title) => ({ key: `s-tb-${n}`, title, feedTitle: 'Tinderbox', feedGuid: 'g-tb', feedMedium: 'music', sizeBytes: 5e6 });
const TINDER = ['Analysis', 'Time', 'Density', 'Creatives'].map((x, i) => song(i, x));
const RECORDS = [
  ...TINDER,
  // The artist on the record itself, as a download from now on has it.
  ...[1, 2].map((n) => ({ key: `s-q-${n}`, title: `Track ${n}`, feedTitle: 'Q', feedGuid: 'g-q', feedMedium: 'music', feedAuthor: 'Ainsley Example', sizeBytes: 4e6 })),
  { key: 's-pod-1', title: 'Year-End Show', feedTitle: 'The Example Hour', feedGuid: 'g-pod', feedMedium: 'podcast', sizeBytes: 3e7 },
  { key: 's-old', title: 'Better Things', feedTitle: 'Better Things', feedGuid: 'g-old', sizeBytes: 5e6 },
  { key: 's-lone', title: 'Copenhagen Time', feedTitle: 'Copenhagen Time', feedGuid: 'g-fav-3', feedMedium: 'music', sizeBytes: 5e6 },
];
const put = (records, { clear = false } = {}) => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onerror = () => resolve('open failed');
  req.onsuccess = () => {
    const tx = req.result.transaction('downloads', 'readwrite');
    const store = tx.objectStore('downloads');
    if (${clear}) store.clear();
    const now = Date.now();
    ${JSON.stringify(records)}.forEach((r, i) => store.put({ ...r, enclosureUrl: 'https://example.invalid/' + r.key + '.mp3', enclosureType: 'audio/mpeg', createdAt: now - i * 1000, itemGuid: r.key }));
    tx.oncomplete = () => { req.result.close(); resolve('ok'); };
    tx.onabort = () => resolve('aborted');
  };
})`);
const stored = () => js(`new Promise((resolve) => {
  const req = indexedDB.open('BmbDownloadsDB');
  req.onsuccess = () => { const q = req.result.transaction('downloads').objectStore('downloads').getAllKeys(); q.onsuccess = () => { req.result.close(); resolve(q.result.map(String).sort()); }; };
})`);
const T0 = 1700000000000;
const favs = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`g-fav-${i}`, {
  id: 9000 + i, podcastGuid: `g-fav-${i}`, title: i === 3 ? 'Copenhagen Time' : i === 0 ? 'The Oldest Album' : `Album Number ${i}`,
  author: i === 3 ? 'Matt Example' : 'Somebody', url: `https://feeds.example.invalid/${i}.xml`, medium: 'music', addedAt: T0 + i,
}]));
const singles = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`i-${i}`, {
  itemGuid: `i-${i}`, feedGuid: `g-single-${i}`, title: `Single Song ${i}`, podcastTitle: 'Some EP', enclosureUrl: `https://cdn.example.invalid/${i}.mp3`, medium: 'music', image: 'https://cdn.example.invalid/i.jpg', addedAt: T0 + i,
}]));

const go = async (path) => {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until(`document.readyState === 'complete' && location.pathname + location.search === ${JSON.stringify(path)}`, 60000);
  await until(`!/Reading your downloads|loading your favorites/.test(document.body.innerText)`, 30000);
};
const BOX = `document.querySelector('[data-library-search] input')`;
/** Type as a person does: real key input into the focused box. */
async function type(words, { replace = true } = {}) {
  await until(`!!${BOX}`, 10000);
  await js(`(() => { const b = ${BOX}; b.focus(); if (${replace}) b.select(); return true; })()`);
  await send('Input.insertText', { text: words });
  await wait(250);
}
const text = () => js('document.body.innerText');
const sec = (id) => js(`document.querySelector('[data-dl-section="${id}"], [data-saved-section="${id}"]')?.innerText ?? null`);
const press = (label, root = 'document') => js(`(() => { const b = [...${root}.querySelectorAll('button, a')].find((x) => (x.getAttribute('aria-label') ?? x.textContent).trim() === ${JSON.stringify(label)}); b?.click(); return !!b; })()`);
const pressText = () => js(`(() => { const b = document.querySelector('[data-search-nothing] button'); b?.click(); return !!b; })()`);
/** Nothing lies over the middle of the box: the pinned tab strip did, once. */
const boxInSight = () => js(`(() => { const b = ${BOX}; const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + 4) === b && document.elementFromPoint(r.left + r.width / 2, r.bottom - 4) === b; })()`);
const has = (label) => js(`[...document.querySelectorAll('button, a')].some((x) => (x.getAttribute('aria-label') ?? x.textContent).trim() === ${JSON.stringify(label)})`);
async function shot(name, { width, height, mobile = false, full = false }) {
  if (!SHOTS) return;
  await wait(400);
  const h = full ? await js('document.documentElement.scrollHeight') : height;
  const y = full ? 0 : await js('scrollY');
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip: { x: 0, y, width, height: h, scale: mobile ? 2 : 1 } });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from((r.result ?? r).data, 'base64'));
}

await go('/downloads');
await js(`(localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favs))}), localStorage.setItem('bmb:favepisodes:guest', ${JSON.stringify(JSON.stringify(singles))}), true)`);
t.equal('the downloads are on disk', await put(RECORDS), 'ok');

// ------------------------------------------------------------------------------------
section('1. /downloads: what is found');
await go('/downloads');
t.ok('the box is there, with its name', await until(`${BOX}?.getAttribute('aria-label') === 'Search your downloads'`, 10000), (await text()).slice(0, 300));
t.ok('with no words, every DELETE is there', await has('DELETE ALL') && await has('Delete all 8 music downloads') && await has('Delete all 1 podcast downloads'));
asked.length = 0;
await type('densi');
const music = await sec('music');
t.ok('a song inside an album: the album is open and shows it', /Tinderbox/.test(music) && /Density/.test(music), music);
t.ok('...and not its other songs', !/Analysis|Creatives/.test(music), music);
t.ok('...and says 1 of 4', /1 of 4 found/.test(music), music);
t.ok('...the heading says 1 of 8', /1 of 8 downloads/.test(music), music);
t.equal('Podcasts has none, so it is not drawn', await sec('podcasts'), null);
await press('Tinderbox', 'document');
await js(`document.querySelector('[data-dl-section="music"] [aria-expanded]').click(); true`);
t.ok('the reader can close it', await until(`document.querySelector('[data-dl-section="music"] [aria-expanded]')?.getAttribute('aria-expanded') === 'false'`, 3000));
await type('tinder');
t.equal('found by its name: closed, as without a search', await js(`document.querySelector('[data-dl-section="music"] [aria-expanded]')?.getAttribute('aria-expanded')`), 'false');
t.ok('...and whole', /\n?4 downloaded/.test(await sec('music')) && await has('Delete all 4 downloads of Tinderbox'), await sec('music'));
await type('ainsley');
t.ok('the artist on the record finds the album, and the entry says so', /Q[\s\S]*by Ainsley Example/.test(await sec('music')), await sec('music'));
await type('matt ex');
t.ok('the artist of a saved album finds an old download, which has none', /Copenhagen Time[\s\S]*by Matt Example/.test(await sec('music')), await sec('music'));
await type('EXAMPLE HOUR');
t.ok('an episode by its show, and Music is not drawn', /Year-End Show/.test(await sec('podcasts')) && await sec('music') === null);
t.ok('the switch of Podcasts makes room for the results', !/DELETE AFTER PLAYING/.test(await sec('podcasts')));
t.equal('no request left for a search', JSON.stringify(asked.filter((u) => /\/api\/(search|by-guid|episode|feed)/.test(u))), '[]');

// ------------------------------------------------------------------------------------
section('2. DELETE takes nothing that the search hides');
await type('densi');
t.ok('DELETE ALL is gone', !(await has('DELETE ALL')));
t.equal('no section has a DELETE', await js(`document.querySelectorAll('[data-dl-section-delete]').length`), 0);
t.ok('the album offers the found song only', await press('Delete the 1 found of 4 downloads of Tinderbox'));
t.ok('it asks with the true number', await until(`/Delete 1 of 4 downloads/.test(document.body.innerText)`, 3000), await sec('music'));
await type('den');
t.ok('another letter, and the question is gone', !/Delete 1 of 4/.test(await text()) && !(await has('DELETE 1')));
await press('Delete the 1 found of 4 downloads of Tinderbox');
await until(`/Delete 1 of 4 downloads/.test(document.body.innerText)`, 3000);
t.ok('DELETE 1 is pressed', await press('DELETE 1'));
await until(`!!document.querySelector('[data-search-nothing]')`, 5000);
const left = await stored();
t.equal('only that song left the disk', JSON.stringify(left), JSON.stringify(RECORDS.map((r) => r.key).filter((k) => k !== 's-tb-2').sort()));
await press('Clear the search');
t.ok('empty again: the page as before', await until(`document.querySelectorAll('[data-dl-section-delete]').length === 2`, 5000) && await has('DELETE ALL'));
t.ok('...and no question came back', !/REALLY DELETE|They stream again/.test(await text()));
t.equal('...and × left the focus in the box', await js(`document.activeElement === ${BOX}`), true);
// A question that was open BEFORE the search.
await press('Delete all 7 music downloads');
await until(`!!document.querySelector('[data-dl-section-confirm]')`, 3000);
await press('DELETE ALL');
await type('time');
t.ok('an open section question and REALLY DELETE ALL go with the first letter', !(await has('REALLY DELETE ALL?')) && await js(`!document.querySelector('[data-dl-section-confirm]')`));
await press('Clear the search');
await until(`document.querySelectorAll('[data-dl-section-delete]').length === 2`, 5000);
t.ok('...and do not come back when it is cleared', !(await has('REALLY DELETE ALL?')) && await js(`!document.querySelector('[data-dl-section-confirm]')`));

// ------------------------------------------------------------------------------------
section('3 and 4. Nothing found, and what is said');
await js(`(window.__said = [], new MutationObserver(() => window.__said.push(document.querySelector('[data-search-said]').textContent)).observe(document.querySelector('[data-search-said]'), { childList: true, characterData: true, subtree: true }), true)`);
for (const c of 'zebra') { await type(c, { replace: false }); }
t.ok('the line has the words and the true number', /Nothing matches “zebra”\. Clear the search to see all 8 downloads\./.test((await text()).replace(/\s+/g, ' ')), (await text()).slice(0, 500));
t.ok('it never says that there are no downloads', !/Nothing downloaded|No podcast episodes/.test(await text()));
t.ok('it is said', await until(`document.querySelector('[data-search-said]').textContent === 'Nothing found.'`, 3000));
t.ok('...once, not on each letter', (await js('window.__said')).length <= 2, JSON.stringify(await js('window.__said')));
t.ok('one press clears it', await pressText() && await until(`${BOX}.value === '' && document.querySelectorAll('[data-dl-section]').length === 2`, 3000));
await type('time');
t.ok('the number found is said', await until(`document.querySelector('[data-search-said]').textContent === '2 found.'`, 3000), await js(`document.querySelector('[data-search-said]').textContent`));

// ------------------------------------------------------------------------------------
section('5. Music › Library');
await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 667, deviceScaleFactor: 2, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true });
await go('/music/saved');
t.ok('the box says that it searches the library', await until(`${BOX}?.getAttribute('aria-label') === 'Search your library'`, 10000), (await text()).slice(0, 300));
t.ok('the oldest album is not among the tiles', !/The Oldest Album/.test(await text()));
await shot('library-phone', { width: 375, height: 667, mobile: true });
await type('oldest');
t.ok('...and the search finds it', await until(`/The Oldest Album/.test(document.querySelector('[data-saved-section="music|feeds"]')?.innerText ?? '')`, 3000));
t.ok('the box went up, and nothing covers it', await boxInSight());
t.ok('its heading has both numbers', /1 of 30/i.test(await sec('music|feeds')), await sec('music|feeds'));
t.equal('SINGLES has none, so it is not drawn', await sec('music|items'), null);
t.equal('nor DOWNLOADED', await sec('music-downloaded'), null);
await type('number');
t.equal('every match is drawn, not one row of tiles', await js(`[...document.querySelectorAll('[data-saved-section="music|feeds"] li')].filter((l) => l.offsetHeight > 0).length`), 28);
await type('density');
t.equal('no DELETE left over for a song that is gone', await sec('music-downloaded'), null);
await type('analys');
t.ok('DOWNLOADED shows the song in its album, with DELETE for it alone', /1 of 3 found/.test(await sec('music-downloaded')) && await has('Delete the 1 found of 3 downloads of Tinderbox'), await sec('music-downloaded'));
await type('copenhagen');
t.ok('one search, two sections', /1 of 30/i.test(await sec('music|feeds')) && /Copenhagen Time/.test(await sec('music-downloaded')));
await shot('library-found-phone', { width: 375, height: 667, mobile: true });
await type('zebra');
t.ok('nothing found says so, with the number of all', /Nothing matches “zebra”\. Clear the search to see all 49 things in your library/.test((await text()).replace(/\s+/g, ' ')), (await text()).slice(0, 400));
await shot('library-nothing-phone', { width: 375, height: 667, mobile: true });
await pressText();
t.ok('empty again: the sections as before', await until(`document.querySelectorAll('[data-saved-section]').length === 3 && !/Oldest/.test(document.body.innerText)`, 3000));
await type('oldest');
await js(`document.querySelector('[data-saved-section="music|feeds"] a[data-saved-all]').click(); true`);
t.ok('ALL opens the whole list with an empty box', await until(`location.search === '?list=music&split=feeds' && ${BOX}?.value === '' && document.querySelectorAll('[data-saved-list] li').length === 30`, 8000));
t.equal('...a box for that list', await js(`${BOX}.getAttribute('aria-label')`), 'Search your albums');
await type('Matt');
t.ok('it finds by the artist', await until(`document.querySelectorAll('[data-saved-list] li').length === 1`, 3000));
await shot('library-list-phone', { width: 375, height: 667, mobile: true });
await js(`document.querySelector('[data-saved-list] li button').click(); true`);
await until(`location.pathname === '/music/view'`, 8000);
await js('(history.back(), true)');
t.ok('Back from the show: the words as typed and the rows are there', await until(`location.pathname === '/music/saved' && ${BOX}?.value === 'Matt' && document.querySelectorAll('[data-saved-list] li').length === 1`, 8000), await js(`${BOX}?.value ?? 'no box'`));
await js(`document.querySelector('a[data-saved-back]').click(); true`);
t.ok('← library: the words of the Library too', await until(`!document.querySelector('[data-saved-list]') && ${BOX}?.value === 'oldest'`, 8000), await js(`${BOX}?.value ?? 'no box'`));
await js(`document.querySelector('[data-saved-section="music|feeds"] a[data-saved-all]').click(); true`);
await until(`location.search === '?list=music&split=feeds'`, 8000);
await js(`document.querySelector('a[href="/music/for-you"]').click(); true`);
await until(`location.pathname === '/music/for-you'`, 8000);
await js(`document.querySelector('a[href="/music/saved"]').click(); true`);
t.ok('there by the strip and not by Back: it starts empty', await until(`location.pathname === '/music/saved' && ${BOX}?.value === ''`, 8000), await js(`location.pathname + ' ' + (${BOX}?.value ?? 'no box')`));
await go('/music/saved');
t.equal('a reload starts empty', await until(`${BOX}?.value === ''`, 8000), true);

// ------------------------------------------------------------------------------------
section('7. The phone');
await put(RECORDS);
await go('/downloads');
await until(`!!${BOX}`, 10000);
await shot('downloads-phone', { width: 375, height: 667, mobile: true });
await type('t');
await wait(400);
const m = await js(`(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) }; };
  const first = document.querySelector('[data-dl-section] li');
  return { over: document.documentElement.scrollWidth - document.documentElement.clientWidth, box: r(${BOX}), clear: r(document.querySelector('[data-search-clear]')), first: r(first), font: getComputedStyle(${BOX}).fontSize };
})()`);
t.ok('no sideways overflow', m.over <= 0, JSON.stringify(m));
t.ok('nothing covers the box', await boxInSight());
t.ok('the box and its × are 24×24 or more', m.box.h >= 24 && m.clear.w >= 24 && m.clear.h >= 24, JSON.stringify(m));
t.equal('its text is 16px, so iOS does not zoom', m.font, '16px');
// An iPhone SE's keyboard with its bar leaves about 360 of the 667px.
t.ok('the first result is above the keyboard', m.box.top >= 60 && m.first.top + 40 < 360, JSON.stringify(m));
await type('analys');
t.ok('"1 of 4 found" ends before SHOW', await js(`(() => { const c = document.querySelector('[data-group-count]'); const show = [...c.closest('li').querySelectorAll('button')].find((b) => b.textContent === 'SHOW'); return c.textContent === '1 of 4 found' && c.getBoundingClientRect().right <= show.getBoundingClientRect().left; })()`));
await shot('downloads-found-phone', { width: 375, height: 667, mobile: true });
// Large text: the root size that iOS and Android give the page at about 150%.
const big = await js(`(async () => {
  document.documentElement.style.fontSize = '24px';
  await new Promise((r) => setTimeout(r, 300));
  const right = document.documentElement.clientWidth;
  const out = [...document.querySelectorAll('[data-library-search] *, [data-dl-section] *')].filter((e) => e.getBoundingClientRect().right > right + 1 && !e.closest('.truncate'));
  return { over: document.documentElement.scrollWidth - right, out: out.map((e) => (e.textContent || e.tagName).slice(0, 30)).slice(0, 5) };
})()`);
t.ok('text at 150%: nothing of the search leaves the screen', big.over <= 0 && big.out.length === 0, JSON.stringify(big));
// SHOW and DELETE take a line of their own there; at the normal size they stay beside the name.
const head = () => js(`(() => {
  const h = document.querySelector('[data-group-head]'); const [name, count] = [h.querySelector('.truncate'), h.querySelector('[data-group-count]')].map((e) => e.getBoundingClientRect());
  const show = [...h.querySelectorAll('button')].find((b) => b.textContent === 'SHOW').getBoundingClientRect();
  const over = (r) => r.right > show.left && r.left < show.right && r.bottom > show.top && r.top < show.bottom;
  return { name: Math.round(name.width), over: over(name) || over(count), below: show.top >= count.bottom };
})()`);
const large = await head();
t.ok('...the name can be read, and nothing lies under SHOW', large.name >= 60 && !large.over && large.below, JSON.stringify(large));
await js(`(document.documentElement.style.fontSize = '', true)`);
await wait(300);
const normal = await head();
t.ok('at the normal size it is one line, as before', !normal.over && !normal.below, JSON.stringify(normal));
await js(`(document.documentElement.style.fontSize = '24px', true)`);
await wait(300);
await js(`(document.querySelector('[data-library-search]').scrollIntoView(), true)`);
await shot('downloads-found-large-text-phone', { width: 375, height: 667, mobile: true });
// One song that is no album: its row has no head, and its name was gone in the same way (#1141's review).
await type('copenhagen');
const single = () => js(`(() => {
  const name = document.querySelector('[data-dl-section="music"] li button').getBoundingClientRect(); const del = [...document.querySelectorAll('[data-dl-section="music"] li button')].find((b) => /^DELETE/.test(b.textContent)).getBoundingClientRect();
  return { name: Math.round(name.width), below: del.top >= name.bottom, over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
})()`);
const one = await single();
t.ok('a single download at 150%: the name has room, the buttons are under it', one.name >= 200 && one.below && one.over <= 0, JSON.stringify(one));
await shot('downloads-single-large-text-phone', { width: 375, height: 667, mobile: true });
await js(`(document.documentElement.style.fontSize = '', true)`);
await wait(300);
t.ok('...and at the normal size they stay beside it', !(await single()).below, JSON.stringify(await single()));
await shot('downloads-single-phone', { width: 375, height: 667, mobile: true });
// A ninth song: with eight the list has no box.
await put([{ key: 'ninth', title: 'Ninth Song', feedTitle: 'Ninth Record', feedGuid: 'g-ninth', feedMedium: 'music', sizeBytes: 5e6 }]);
await go('/music/saved?list=downloaded');
await type('analys');
t.ok('the whole DOWNLOADED list has the box and no section DELETE', /1 of 4 found/.test(await sec('music')) && await js(`!document.querySelector('[data-dl-section-delete]')`), await sec('music'));
await shot('downloaded-list-phone', { width: 375, height: 667, mobile: true });
await js(`(localStorage.setItem('bmb:theme', 'light'), true)`);
await go('/downloads');
await type('analys');
await shot('downloads-found-phone-light', { width: 375, height: 667, mobile: true });
await type('a name that nobody ever gave to any song');
await shot('downloads-nothing-phone-light', { width: 375, height: 667, mobile: true });
await js(`(localStorage.removeItem('bmb:theme'), true)`);
await send('Emulation.clearDeviceMetricsOverride');
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
if (SHOTS) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await go('/downloads');
  await type('ti');
  await shot('downloads-desktop', { width: 1280, height: 800 });
  await go('/music/saved');
  await shot('library-empty-desktop', { width: 1280, height: 800 });
  await type('copenhagen');
  await shot('library-desktop', { width: 1280, height: 800 });
  await go('/music/saved?list=music&split=feeds');
  await type('album number 1');
  await shot('library-list-desktop', { width: 1280, height: 800 });
  await go('/music/saved?list=downloaded');
  await type('ti');
  await shot('downloaded-list-desktop', { width: 1280, height: 800 });
  await go('/podcasts/saved');
  await shot('podcasts-library-desktop', { width: 1280, height: 800 });
  await go('/favorites');
  await shot('favorites-desktop', { width: 1280, height: 800 });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await go('/favorites');
  await shot('favorites-phone', { width: 390, height: 844, mobile: true });
  await go('/podcasts/saved');
  await shot('podcasts-library-phone', { width: 390, height: 844, mobile: true });
  await send('Emulation.clearDeviceMetricsOverride');
}

section('...and 300 downloads at a quarter of the speed');
await put(Array.from({ length: 300 }, (_, i) => ({ key: `many-${i}`, title: `Song Title ${i}`, feedTitle: i % 3 ? `Album ${i % 60}` : `Lone Song ${i}`, feedGuid: i % 3 ? `many-${i % 60}` : `lone-${i}`, feedMedium: 'music', sizeBytes: 5e6 })), { clear: true });
await go('/downloads');
await until(`!!${BOX}`, 10000);
await send('Emulation.setCPUThrottlingRate', { rate: 4 });
await js(`${BOX}.focus()`);
// From the letter to the next frame that shows it.
const ms = [];
for (const c of 'song 1') {
  await js(`(window.__t = new Promise((res) => ${BOX}.addEventListener('input', () => { const a = performance.now(); requestAnimationFrame(() => setTimeout(() => res(performance.now() - a))); }, { once: true })), true)`);
  await send('Input.insertText', { text: c });
  ms.push(Math.round(await js('window.__t')));
}
await send('Emulation.setCPUThrottlingRate', { rate: 1 });
console.log(`  letters, ms: ${ms.join(' ')}`);
t.ok('a letter shows in 200 ms or less', Math.max(...ms) <= 200, ms.join(' '));

// ------------------------------------------------------------------------------------
section('6. A handful of downloads has no box');
await put(RECORDS.slice(0, 8), { clear: true });
await go('/downloads');
await until(`document.querySelectorAll('[data-dl-section]').length === 2`, 10000);
t.equal('8 downloads: no box', await js(`!!${BOX}`), false);

console.log(`\n${t.count} checks, ${t.fails} failed`);
await exit(t.fails ? 1 : 0);
