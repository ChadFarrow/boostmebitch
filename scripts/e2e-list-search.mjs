// The search box over ONE long list: a show's episodes, an album, a playlist that still loads, and
// EARLIER on Podcasts › Following (`<ListSearch>`, components/filter-box.tsx). Chad, 2026-12-30.
//
// WHAT IT PINS:
//   1. A show: an episode beyond the first 50 is found, with no request. Nothing found says the words and
//      the true number, and one press clears it. The order switch works on the found rows.
//   2. PLAY ON A FOUND ROW PLAYS IT, and ⏭ goes to the next one of the WHOLE list, never of the found rows.
//   3. The words wait for the way back from the episode, and another show starts empty.
//   4. A playlist: while pages load, "Still loading, 50 of 450 searched" and never "nothing". Found by
//      title, album and artist. ⤮ and DOWNLOAD go away while words are in the box, and come back.
//   5. A cut feed shown oldest first keeps its notice. An album has the box, a list of 8 has none.
//   6. EARLIER: over all rows, by episode and by show; NEW EPISODES above it does not change. Never "nothing"
//      while a followed show has not answered. After a clear the list is as long as it was.
//   7. Phone (375×667, touch): no sideways overflow, 24×24 targets, 16px text, the box in sight under the
//      pinned back row, the first result above the keyboard. Typing in 800 rows stays quick.
//
// Signed out; every `/api/*` and media answer is made here. SHOTS=<dir> saves the review pictures.
//   APP_URL=http://127.0.0.1:3000 npm run e2e:listsearch

import { writeFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait, SEEN_WHATS_NEW } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOTS = process.env.SHOTS;
await requireApp(APP, `Nothing is serving ${APP}.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({
  name: 'list-search',
  autoplay: true,
  args: ['--disable-gpu', `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ${new URL(APP).hostname}`],
});
const { send, js, until } = page;

// --- the feeds ----------------------------------------------------------------------
const NOW = Math.floor(Date.now() / 1000);
const feed = (id, medium, title) => ({ id, podcastGuid: `e2e-ls-${id}`, title, author: 'E2E Maker', description: '', medium, url: `https://feeds.example.invalid/${id}.xml`, image: '' });
const item = (p, n, title, more = {}) => ({
  id: p.id * 1000 + n, guid: `${p.id}-${n}`, podcastGuid: p.podcastGuid, feedId: p.id, title,
  enclosureUrl: `https://media.example.invalid/${p.id}-${n}.wav`, enclosureType: 'audio/wav', enclosureLength: 4096,
  datePublished: NOW - n * 3 * 86_400, duration: 1800, ...more,
});
const SHOW = feed(7701, 'podcast', 'The Long Show');
const OTHER = feed(7702, 'podcast', 'The Other Show');
const ALBUM = feed(7703, 'music', 'Twelve Songs');
const SHORT = feed(7704, 'podcast', 'The Short Show');
const LIST = feed(7705, 'musicl', 'The Big Playlist');
const HUGE = feed(7706, 'musicl', 'The Huge Playlist');
const many = (p, n, name) => Array.from({ length: n }, (_, i) => item(p, i, name(i)));
const track = (p, n, title, more) => ({ ...item(p, n, title, more), feedId: 0, podcastGuid: `album-${n}` });
const LISTS = {
  7705: Array.from({ length: 450 }, (_, i) => track(LIST, i, i === 420 ? 'Copenhagen Night' : `Track ${i}`,
    i === 60 ? { searchText: 'Tinderbox Ainsley Example' } : i === 300 ? { feedTitle: 'Wild Honey' } : {})),
  7706: Array.from({ length: 800 }, (_, i) => track(HUGE, i, `Song number ${i}`, { searchText: `Album ${i % 40} Artist ${i % 90}` })),
};
const FEEDS = {
  7701: [SHOW, many(SHOW, 120, (i) => (i === 100 ? 'The Needle Interview' : `Episode ${120 - i}`))],
  7702: [OTHER, many(OTHER, 20, (i) => `Other ${20 - i}`)],
  7703: [ALBUM, many(ALBUM, 12, (i) => (i === 9 ? 'Better Things' : `Song ${i + 1}`))],
  7704: [SHORT, many(SHORT, 8, (i) => `Short ${8 - i}`)],
  7705: [LIST, []], 7706: [HUGE, []],
};
const DAILY = [1, 2, 3].map((n) => ({ ...feed(8000 + n, 'podcast', ['Morning Coffee', 'Night Radio', 'Garden Talk'][n - 1]), addedAt: 1700000000000 + n }));
const EPS = Object.fromEntries(DAILY.map((p) => [p.id, Array.from({ length: 20 }, (_, i) => item(p, i + 1, p.id === 8003 && i === 18 ? 'Tomatoes in March' : `Day ${i + 1}`))]));
const WAV = (() => {
  const n = 30 * 8000; const b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b;
})();

/** Holds the playlist pages after the first one, or fails them. */
let truncated = false; let silent = 0;
let held = null; let release = () => {}; let pagesDown = false;
const hold = () => { held = new Promise((r) => { release = () => { held = null; r(); }; }); };
const asked = [];
const idOf = (s) => Object.keys(FEEDS).find((id) => s.includes(id));
const ids = (q) => (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
async function answer(path, q) {
  if (path === '/api/by-guid') { const id = idOf(q.toString()); return [200, { podcast: id ? FEEDS[id][0] : null }]; }
  if (path === '/api/feed') {
    const id = idOf(q.toString());
    if (id) return [200, { podcast: FEEDS[id][0], episodes: FEEDS[id][1], truncated }];
    const d = DAILY.find((p) => q.toString().includes(String(p.id)));
    return [200, { podcast: d ?? null, episodes: d ? EPS[d.id] : [] }];
  }
  if (path === '/api/playlist') {
    const id = idOf(q.get('url') ?? ''); const all = LISTS[id] ?? [];
    const offset = Number(q.get('offset') ?? 0); const limit = Number(q.get('limit') ?? 100);
    if (offset && held) await held;
    if (offset && pagesDown) return [500, { error: 'down' }];
    const rows = all.slice(offset, offset + limit);
    return [200, { podcast: FEEDS[id][0], episodes: rows, total: all.length, offset, nextOffset: offset + rows.length < all.length ? offset + rows.length : null, notFound: 0, couldNotAsk: 0, sourceShow: null }];
  }
  if (path === '/api/new-episodes/earlier') { const has = ids(q).filter((id) => id !== silent); return [200, { episodes: has.flatMap((id) => EPS[id] ?? []), covered: has }]; }
  if (path === '/api/new-episodes') return [200, { episodes: q.get('latest') === '1' ? ids(q).flatMap((id) => (EPS[id] ?? []).slice(0, 1)) : [], covered: ids(q), truncated: false }];
  if (path === '/api/live-shows') return [200, { items: [], unverifiedFeeds: 0, truncated: false }];
  if (path === '/api/item-value') return [200, { read: true, value: null }];
  return [200, {}];
}
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params; const u = new URL(request.url);
  try {
    if (u.hostname === 'media.example.invalid') {
      await send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: WAV.toString('base64'), responseHeaders: [{ name: 'Content-Type', value: 'audio/wav' }, { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Length', value: String(WAV.length) }] });
      return;
    }
    asked.push(u.pathname + u.search);
    const [status, body] = await answer(u.pathname, u.searchParams);
    await send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
  } catch { /* the page navigated away */ }
});
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://media.example.invalid/*' }] });

// --- helpers --------------------------------------------------------------------------
const BOX = `document.querySelector('[data-library-search] input')`;
const ROWS = `[...document.querySelectorAll('ul.divide-y > li')].filter((li) => li.querySelector('[data-row-play]'))`;
const titles = () => js(`${ROWS}.map((li) => li.querySelector('.line-clamp-2').textContent)`);
const count = () => js(`${ROWS}.length`);
const nothing = () => js(`document.querySelector('[data-search-nothing]')?.innerText ?? null`);
const loading = () => js(`document.querySelector('[data-search-loading]')?.innerText ?? null`);
const said = () => js(`document.querySelector('[data-search-said]')?.textContent ?? null`);
const boxText = () => js(`${BOX}?.value ?? null`);
const player = () => js(`document.querySelector('[data-mini-player]')?.textContent ?? ''`);
const overflow = () => js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
const seen = (label) => js(`[...document.querySelectorAll('button')].some((b) => b.offsetParent && b.textContent.includes(${JSON.stringify(label)}))`);
const press = (label) => js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && x.textContent.includes(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
const clear = async () => { await js(`document.querySelector('[data-library-search] button')?.click()`); await wait(300); };
const boxInSight = () => js(`(() => { const b = ${BOX}; const r = b.getBoundingClientRect(); return [r.top + 4, r.bottom - 4].every((y) => document.elementFromPoint(r.left + r.width / 2, y) === b); })()`);
const view = (width, height, mobile) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
async function type(words) {
  await until(`!!${BOX}`, 10000);
  await js(`(() => { const b = ${BOX}; b.focus(); b.select(); return true; })()`);
  await send('Input.insertText', { text: words });
  await wait(350);
}
async function open(p, rows = 1) {
  await send('Page.navigate', { url: `${APP}/?podcast=${p.podcastGuid}` });
  await until(`document.readyState === 'complete' && document.querySelector('h2')?.textContent.includes(${JSON.stringify(p.title)}) && ${ROWS}.length >= ${rows}`, 30000);
}
async function shot(name) {
  if (!SHOTS) return;
  await wait(400);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from((r.result ?? r).data, 'base64'));
}
const NEXT = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '⏭' && b.offsetParent && !b.disabled)`;
/** Play the only found row, then ⏭. */
async function playThenNext(title, next) {
  await js(`${ROWS}[0].querySelector('[data-row-play]').click()`);
  t.ok(`the press plays ${title}`, await until(`document.querySelector('[data-mini-player]')?.textContent?.includes(${JSON.stringify(title)})`, 10000), await player());
  await until(`!!${NEXT}`, 5000);
  await js(`${NEXT}?.click()`);
  t.ok(`⏭ goes to ${next}, the next one of the whole list`, await until(`document.querySelector('[data-mini-player]')?.textContent?.includes(${JSON.stringify(next)})`, 10000), await player());
}

// ------------------------------------------------------------------------------------
section('1. A show of 120 episodes');
await view(1280, 800, false);
await open(SHOW);
t.equal('the box has its name', await js(`${BOX}?.getAttribute('aria-label')`), 'Search this show');
t.equal('10 rows are drawn, as before', await count(), 10);
await wait(500);
asked.length = 0;
await type('needle');
t.equal('an episode beyond the first 50 is found', await titles(), ['The Needle Interview']);
t.ok('one row has no order: no switch over it', !(await seen('newest first')));
await wait(900);
t.equal('"1 found." is said once the typing rests', await said(), '1 found.');
await shot('show-found-desktop');
await type('zebra');
t.ok('nothing found: the words and the true number', /Nothing matches “zebra”/.test(await nothing()) && /all 120 episodes/.test(await nothing()), await nothing());
t.equal('...and no row', await count(), 0);
await js(`document.querySelector('[data-search-nothing] button').click()`); await wait(300);
t.equal('one press clears it, and the list is back', [await boxText(), await count()], ['', 10]);
await type('episode 1');
const newest = await titles();
t.equal('newest first', newest.slice(0, 2), ['Episode 120', 'Episode 119']);
await press('newest first'); await wait(300);
t.equal('the order switch turns the found rows', (await titles()).slice(0, 2), ['Episode 1', 'Episode 10']);
await press('oldest first'); await wait(300);
await type('episode');
t.equal('many found: 50 rows, then a press', await count(), 50);
await press('Load more episodes (69)'); await wait(300);
t.equal('...draws 50 more', await count(), 100);
t.equal('no request left for the search', asked.filter((a) => !/nostr|live/.test(a)), []);

section('2. Play a found episode, and what comes next');
await type('needle');
await playThenNext('The Needle Interview', 'Episode 19');

section('3. The way back from an episode, and another show');
await type('needle');
await js(`${ROWS}[0].querySelector('button.flex-1').click()`);
await until(`!${BOX}`, 5000);
await js('history.back()');
t.ok('Back from the episode: the words and the row are there', await until(`${BOX}?.value === 'needle' && ${ROWS}.length === 1`, 10000), [await boxText(), await count()]);
await open(OTHER);
t.equal('another show starts empty', [await boxText(), await count()], ['', 10]);

// ------------------------------------------------------------------------------------
section('4. A playlist of 450 that still loads');
hold();
await open(LIST, 50);
t.equal('its name', await js(`${BOX}?.getAttribute('aria-label')`), 'Search this playlist');
t.ok('⤮ and DOWNLOAD are there with no words', await seen('DOWNLOAD PLAYLIST'));
await type('copenhagen');
t.equal('it says how far it has looked', await loading(), 'Still loading, 50 of 450 searched.');
t.equal('...and never "nothing"', await nothing(), null);
await wait(900);
t.equal('...a screen reader hears the same', await said(), 'Nothing found yet.');
t.ok('⤮ and DOWNLOAD went away', !(await seen('DOWNLOAD PLAYLIST')));
await shot('playlist-loading-desktop');
pagesDown = true; release();
t.ok('a page that fails: said, and still not "nothing"', await until(`/The rest did not load yet, 50 of 450 searched/.test(document.querySelector('[data-search-loading]')?.innerText ?? '')`, 8000), await loading());
pagesDown = false;
await press('RETRY');
t.ok('the track is found when its page is in', await until(`${ROWS}.length === 1 && ${ROWS}[0].innerText.includes('Copenhagen Night')`, 30000), await titles());
t.equal('...and the loading line is gone', await loading(), null);
await type('ainsley');
t.equal('found by the artist', await titles(), ['Track 60']);
await type('wild honey');
t.equal('found by the album', await titles(), ['Track 300']);
await type('zebra');
t.ok('all pages in and nothing: now it says so', /all 450 tracks/.test(await nothing() ?? ''), await nothing());
await type('copenhagen');
await playThenNext('Copenhagen Night', 'Track 421');
await clear();
t.equal('clear: every row again', await count(), 450);
t.ok('...and ⤮ and DOWNLOAD', await seen('DOWNLOAD PLAYLIST'));

section('5. A cut feed, an album, and a short list');
truncated = true;
await open(SHOW);
await press('newest first'); await wait(300);
await type('zebra');
t.ok('oldest first, nothing found: the notice of the cut feed stays', /Nothing matches/.test(await nothing() ?? '') && await js(`[...document.querySelectorAll('p')].some((p) => p.offsetParent && p.textContent.includes("This isn't the start of the show"))`));
t.ok('...and the switch is away', !(await seen('oldest first')));
truncated = false;
await clear(); await press('oldest first');
await open(ALBUM);
t.equal('its name', await js(`${BOX}?.getAttribute('aria-label')`), 'Search this album');
await type('better');
t.equal('found', await titles(), ['Better Things']);
t.ok('DOWNLOAD ALBUM is away', !(await seen('DOWNLOAD ALBUM')));
await playThenNext('Better Things', 'Song 11');
await open(SHORT, 8);
t.ok('8 episodes: no box', !(await js(`!!${BOX}`)));

// ------------------------------------------------------------------------------------
section('6. EARLIER on Podcasts › Following');
await send('Page.navigate', { url: `${APP}/privacy` });
await until('document.readyState === "complete"');
await js(`(localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(Object.fromEntries(DAILY.map((f) => [f.podcastGuid, f]))))}), true)`);
const early = () => js(`[...document.querySelectorAll('[data-earlier] li')].map((li) => li.innerText.replace(/\\s+/g, ' '))`);
const fresh = () => js(`document.querySelectorAll('#fav-new-list li').length`);
await send('Page.navigate', { url: `${APP}/podcasts` });
await until(`document.querySelectorAll('[data-earlier] li').length === 12 && !/Getting the/.test(document.querySelector('[data-earlier-state]')?.textContent ?? '')`, 20000);
const newRows = await fresh();
asked.length = 0;
await type('tomato');
const tomato = await early();
t.ok('an episode beyond the first rows', tomato.length === 1 && /Tomatoes in March/.test(tomato[0]) && /Garden Talk/.test(tomato[0]), tomato);
t.equal('NEW EPISODES did not change', await fresh(), newRows);
await type('night radio');
const night = await early();
t.ok('a show finds its episodes', night.length === 12 && night.every((x) => /Night Radio/.test(x)), night);
await clear();
await press('more episodes'); await wait(300);
const longer = (await early()).length;
await type('tomato'); await clear();
t.equal('after a clear the list is as long as it was', [longer, (await early()).length], [24, 24]);
await type('zebra');
t.ok('nothing found, with the true number', /Nothing matches “zebra”/.test(await nothing()) && /all 57 episodes/.test(await nothing()), await nothing());
await js(`document.querySelector('[data-search-nothing]').scrollIntoView({ block: 'center' })`); await shot('earlier-nothing-desktop');
t.equal('no request left for the search', asked, []);
await type('tomato');
await js(`[...document.querySelectorAll('[data-earlier] li button')].find((b) => b.textContent.includes('Tomatoes')).click()`);
await until(`location.pathname === '/podcasts/view' && document.body.innerText.includes('Tomatoes in March')`, 8000);
await wait(800);
// The episode, then its show, then the list: one or two steps.
for (let i = 0; i < 3 && (await js('location.pathname')) !== '/podcasts'; i += 1) { await js('history.back()'); await until(`location.pathname === '/podcasts'`, 2000); }
t.ok('Back: the words and the row are there', await until(`location.pathname === '/podcasts' && ${BOX}?.value === 'tomato' && document.querySelectorAll('[data-earlier] li').length === 1`, 10000), [await boxText(), await early()]);

silent = 8002;
await send('Page.navigate', { url: `${APP}/privacy` });
await until('document.readyState === "complete"');
await js(`(() => { const f = localStorage.getItem('bmb:favorites:guest'); localStorage.clear(); localStorage.setItem('bmb:favorites:guest', f); return true; })()`);
await send('Page.navigate', { url: `${APP}/podcasts` });
await until(`/Could not get/.test(document.querySelector('[data-earlier-state]')?.textContent ?? '')`, 20000);
await type('zebra');
t.ok('one show did not answer: said, and not "nothing"', /Some of your shows did not answer yet, 38 episodes searched/.test(await loading() ?? '') && await nothing() === null, [await loading(), await nothing()]);
silent = 0;
await press('Try again');
t.ok('...after it answers: "nothing" is true', await until(`/all 57 episodes/.test(document.querySelector('[data-search-nothing]')?.innerText ?? '')`, 10000), [await loading(), await nothing()]);

// ------------------------------------------------------------------------------------
section('7. A phone, 375×667');
await view(375, 667, true);
await send('Emulation.setTouchEmulationEnabled', { enabled: true });
const KEYBOARD_TOP = 667 - 291; // an iPhone's keyboard on this screen
async function phone(name, firstRow) {
  t.ok(`${name}: the box is in sight, nothing pinned over it`, await boxInSight());
  const top = await js(`${firstRow}?.getBoundingClientRect().top ?? 9999`);
  t.ok(`${name}: the first result stands above the keyboard`, top < KEYBOARD_TOP - 24, top);
  t.equal(`${name}: no sideways overflow`, await overflow(), 0);
  t.ok(`${name}: 16px text`, await js(`parseFloat(getComputedStyle(${BOX}).fontSize) >= 16`));
  const small = await js(`[...document.querySelectorAll('[data-library-search] button, [data-library-search] input, [data-search-nothing] button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width && (r.width < 24 || r.height < 24)).length`);
  t.equal(`${name}: targets of 24×24`, small, 0);
}
await open(SHOW); await type('needle');
await phone('show', `${ROWS}[0]`); await shot('show-found-phone');
await type('zebra'); await shot('show-nothing-phone');
await open(ALBUM, 12); await shot('album-phone');
await type('song 1'); await phone('album', `${ROWS}[0]`); await shot('album-found-phone');
hold(); await open(LIST, 50); await shot('playlist-phone');
await type('track 4'); await phone('playlist', `${ROWS}[0]`); await shot('playlist-loading-phone');
release();
await send('Page.navigate', { url: `${APP}/podcasts` });
await until(`document.querySelectorAll('[data-earlier] li').length === 12`, 20000);
await type('garden'); await phone('EARLIER', `document.querySelector('[data-earlier] li')`); await shot('earlier-found-phone');
await js(`document.documentElement.setAttribute('data-theme', 'light')`); await shot('earlier-found-phone-light');
await js(`document.documentElement.style.fontSize = '150%'`); await wait(300);
await clear(); await type('garden');
t.ok('150% text: the box is in sight under the strip', await boxInSight());
t.equal('150% text: no sideways overflow', await overflow(), 0);
await shot('earlier-found-phone-150');

section('8. Typing in 800 rows, at a quarter of the speed');
await open(HUGE, 800);
await wait(1000);
await send('Emulation.setCPUThrottlingRate', { rate: 4 });
await js(`(() => { ${BOX}.focus(); window.__late = []; ${BOX}.addEventListener('input', () => { const a = performance.now(); requestAnimationFrame(() => setTimeout(() => window.__late.push(Math.round(performance.now() - a)), 0)); }); return true; })()`);
for (const c of 'song number 7') { await send('Input.insertText', { text: c }); await wait(120); }
await wait(2500);
const late = await js('window.__late');
await send('Emulation.setCPUThrottlingRate', { rate: 1 });
console.log(`     ms from a letter to its frame: ${JSON.stringify(late)}`);
t.ok('half of the letters show within 200 ms', [...late].sort((a, b) => a - b)[Math.floor(late.length / 2)] < 200, late);
t.equal('...and the words found their rows', await count(), 111);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
