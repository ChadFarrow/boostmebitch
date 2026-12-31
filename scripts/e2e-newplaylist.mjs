// End-to-end for a favorited PODCAST PLAYLIST on Podcasts › Following (docs/feeds.md, "New episodes of a
// favorited podcast playlist"), signed out.
//
// Usage:
//   npm run e2e -- only newplaylist
//   SHOTS=/some/folder …                                     # pictures too
//
// THE REPORT. New episodes of a favorited podcast playlist never came: Podcast Index holds no episode for a feed
// that only refers to other feeds, and the page said "Nothing new".
//
// The playlist and its shows are invented (scripts/fixed-feeds.mjs), and the app's own routes read them: sections
// 1 and 2 have no stand-in. From section 3 the page's request for the list itself is answered here, because the
// list must change between two checks. Nothing is published and nothing is paid. NOT DRIVEN: a real feed host.
import { mkdirSync, writeFileSync } from 'node:fs';
import { ALBUM, BLANK_AND_GONE, FILED_LIST, FRESH_SHOW, PLAYLIST, SHOW_LIST, TALK_B, fixedMedia } from './fixed-feeds.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const t = checker();

console.log('\n1. the route says one of three things');
const ask = async (url) => { const r = await fetch(`${APP}/api/new-episodes/playlist${url === null ? '' : `?url=${encodeURIComponent(url)}`}`); return { status: r.status, cache: r.headers.get('cache-control') ?? '', ...(await r.json()) }; };
const real = await ask(FILED_LIST.url);
t.equal('a podcast playlist: its references, in feed order', [real.status, real.playlist, real.refs], [200, true, FILED_LIST.list.map((r) => [r.feedGuid, r.itemGuid])]);
t.ok('...kept by the CDN for everybody', /public/.test(real.cache), real.cache);
t.equal('one that Podcast Index does not hold', (await ask(SHOW_LIST.url)).refs?.length, SHOW_LIST.list.length);
t.equal('a music playlist, an album, a show: read, and no podcast playlist', await Promise.all([PLAYLIST, ALBUM, TALK_B].map(async (s) => { const r = await ask(s.url); return [r.status, r.playlist]; })), [[200, false], [200, false], [200, false]]);
const gone = await ask(BLANK_AND_GONE.url);
t.equal('a feed that does not answer is an error, and nobody keeps it', [gone.status, gone.cache, gone.playlist], [502, 'no-store', undefined]);
t.equal('an address on this machine is one that does not answer (`check:ssrf` pins the guard)', (await ask('http://127.0.0.1:1/feed.xml')).status, 502);
t.equal('no address, no read', [(await ask(null)).status, (await ask('file:///etc/hosts')).status], [400, 400]);

const media = await fixedMedia();
const { page } = await launchChrome({ name: 'newplaylist', args: ['--autoplay-policy=no-user-gesture-required', ...media.args] });
const { send, js, until } = page;
/** What the page is told the list holds now; null: the route itself answers. */
let stand = null;
/** Episodes for references that no fixed show has. */
let extra = null;
let lookDown = false;
/** Podcast Index holds no episode for any favorite. */
let noShows = false;
const asked = { list: 0, look: [] };
const errors = [];
page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { errors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const json = (body, responseCode = 200) => send('Fetch.fulfillRequest', { requestId, responseCode, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
  try {
    if (request.url.includes('/api/new-episodes?')) {
      if (!noShows) return await send('Fetch.continueRequest', { requestId });
      return await json({ episodes: [], covered: new URL(request.url).searchParams.get('feeds').split(',').map(Number), truncated: false });
    }
    if (request.url.includes('/api/new-episodes/playlist')) {
      asked.list += 1;
      if (stand === 'down') return await json({ error: 'the feed did not answer' }, 502);
      if (stand) return await json({ playlist: true, refs: stand });
    } else {
      const { refs } = JSON.parse(request.postData ?? '{"refs":[]}');
      asked.look.push(refs.length);
      if (lookDown) return await json({ error: 'down' }, 500);
      if (extra) return await json({ episodes: Object.fromEntries(refs.map((r) => [`${r.feedGuid}:${r.itemGuid}`, extra[r.itemGuid] ?? null])) });
    }
    await send('Fetch.continueRequest', { requestId });
  } catch { /* the page navigated away */ }
});
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Runtime.enable');
await send('Fetch.enable', { patterns: ['*/api/new-episodes\\?*', '*/api/new-episodes/playlist*', '*/api/episode-by-guid/batch*'].map((urlPattern) => ({ urlPattern })) });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

/** As an old device has it: the medium that Podcast Index gave. */
const favorite = (S, medium = 'podcast') => ({ id: S.id, podcastGuid: S.guid, title: S.title, author: S.author, url: S.url, image: S.image, medium, addedAt: 1700000000000 + S.id });
const KEY = 'bmb:newmarks:guest';
const disk = (k) => js(`JSON.parse(localStorage.getItem(${JSON.stringify(k)}) || 'null')`);
async function open({ favs, clear = false, later = true } = {}) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  // `checkedAt: 0` is "15 minutes later".
  await js(`(() => {
    if (${clear}) localStorage.clear();
    const favs = ${JSON.stringify(favs ? Object.fromEntries(favs.map((f) => [f.podcastGuid, f])) : null)};
    if (favs) localStorage.setItem('bmb:favorites:guest', JSON.stringify(favs));
    const r = JSON.parse(localStorage.getItem('${KEY}') || 'null');
    if (r && ${later}) localStorage.setItem('${KEY}', JSON.stringify({ ...r, checkedAt: 0 }));
    return true; })()`);
  asked.list = 0; asked.look = [];
  await send('Page.navigate', { url: `${APP}/podcasts` });
  await until('document.readyState === "complete"');
  await until(`(JSON.parse(localStorage.getItem('${KEY}') || '{}').checkedAt ?? 0) > 0`, 20000);
  await until(`!/Checking/i.test(document.querySelector('main')?.innerText ?? 'Checking')`, 5000);
}
const LIST = '#fav-new-list li';
const TITLE = '.font-display.line-clamp-2';
const fresh = () => js(`[...document.querySelectorAll('${LIST}')].map((li) => li.querySelector('${TITLE}').textContent)`);
const early = () => js(`[...document.querySelectorAll('[data-earlier] li')].map((li) => li.querySelector('${TITLE}').textContent)`);
const rowText = (title, scope = LIST) => js(`[...document.querySelectorAll('${scope}')].find((li) => li.textContent.includes(${JSON.stringify(title)}))?.innerText ?? ''`);
const main = () => js(`document.querySelector('main').innerText`);
const press = (label) => js(`(() => { const b = [...document.querySelectorAll('main button')].find((x) => (x.getAttribute('aria-label') || x.textContent.trim()).startsWith(${JSON.stringify(label)})); b?.click(); return !!b; })()`);
async function shot(name) {
  if (!SHOTS) return;
  const { result: { data } } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
}
const LINE = `${FRESH_SHOW.title} · from ${FILED_LIST.title}`;

console.log('\n2. the first check, all of it through the app\'s own routes');
await open({ favs: [favorite(FILED_LIST)], clear: true });
t.equal('saved as `podcast`: its latest episode is there, and only that one', await fresh(), ['Fresh Hour 3']);
t.ok('the row names its show and the playlist', (await rowText('Fresh Hour 3')).includes(LINE), await rowText('Fresh Hour 3'));
t.equal('one read of the list, one look', [asked.list, asked.look], [1, [4]]);
await shot('newplaylist-first-390');
await open();
t.equal('a second check adds nothing and looks up nothing', [await fresh(), asked.list, asked.look], [['Fresh Hour 3'], 1, []]);

console.log('\n2b. the same first check, while something does not answer');
const could = async () => { const s = await main(); return [/Could not check 1 of your show/.test(s), /Nothing new/.test(s), (await fresh()).length]; };
lookDown = true;
await open({ favs: [favorite(FILED_LIST)], clear: true });
t.equal('Podcast Index is down for the lookup: "Could not check"', await could(), [true, false, 0]);
await open();
t.equal('...a second time too', [await could(), asked.list], [[true, false, 0], 1]);
lookDown = false;
await open();
t.equal('it is up again: the next check asks at once, and the row comes', [await fresh(), asked.list], [['Fresh Hour 3'], 1]);
stand = 'down';
await open({ favs: [favorite(FILED_LIST)], clear: true });
await open();
await open();
t.equal('the host is down for a third time: it is not asked, and still "Could not check"', [await could(), asked.list], [[true, false, 0], 0]);
stand = null;
await press('Try again');
t.ok('Try again asks it', await until(`document.querySelectorAll('${LIST}').length === 1`, 15000), (await main()).slice(0, 400));

console.log('\n3. an episode is added at the END of the list');
const listed = FILED_LIST.list.map((r) => [r.feedGuid, r.itemGuid]);
const added = [TALK_B.guid, TALK_B.items[0].guid];
stand = 'down';
await open();
t.ok('the feed does not answer: "Could not check", never "Nothing new"', /Could not check 1 of your show/.test(await main()) && !/Nothing new/.test(await main()), (await main()).slice(0, 500));
t.equal('...and its row stays', await fresh(), ['Fresh Hour 3']);
stand = [...listed, added];
await open();
t.equal('the feed answers again: the added one comes, also when it is an old episode', [await fresh(), asked.look], [['Fresh Hour 3', TALK_B.items[0].title], [1]]);
stand = [...listed, added, [TALK_B.guid, 'not-crawled-yet']];
await open();
t.equal('one that Podcast Index does not hold yet: no row, and it is asked again', [(await fresh()).length, asked.look, (await open(), asked.look)], [2, [1], [1]]);

console.log('\n4. queue, play, open, CLEAR');
await press('Add Fresh Hour 3 to the queue');
t.ok('it is queued', await until(`(JSON.parse(localStorage.getItem('bmb:listen_queue:guest') || '[]')).length === 1`, 10000));
const q = JSON.stringify(await disk('bmb:listen_queue:guest'));
t.ok('...with the payee of its OWN show, and nothing of the playlist', q.includes(FRESH_SHOW.node) && !q.includes(FILED_LIST.node), q.slice(0, 600));
await press('Clear new episodes');
await until(`document.querySelectorAll('${LIST}').length === 0`, 5000);
const earlierRow = await rowText('Fresh Hour 3', '[data-earlier] li');
t.ok('CLEAR moves the row to EARLIER, with both names', (await early()).includes('Fresh Hour 3') && [FRESH_SHOW.title, `from ${FILED_LIST.title}`].every((x) => earlierRow.split('\n').includes(x)), await rowText('Fresh Hour 3', '[data-earlier] li'));
await shot('newplaylist-earlier-390');
await js(`[...document.querySelectorAll('[data-earlier] li')].find((li) => li.textContent.includes('Fresh Hour 3')).querySelector('[data-cover-play]').click()`);
t.ok('the cover plays the show\'s own file', await until(`[...document.querySelectorAll('audio')].some((a) => !a.paused && a.src.includes(${JSON.stringify(new URL(FRESH_SHOW.items[0].enclosure).pathname)}))`, 10000), await js(`[...document.querySelectorAll('audio')].map((a) => [a.paused, a.src])`));
await open();
t.equal('a cleared one does not come back', [await fresh(), (await early()).includes('Fresh Hour 3')], [[], true]);
await js(`[...document.querySelectorAll('[data-earlier] li button')].find((b) => !b.dataset.coverPlay && b.textContent.includes('Fresh Hour 3')).click()`);
t.ok('the row opens the episode on its show', await until(`location.pathname === '/podcasts/view' && document.body.innerText.includes('Fresh Hour 3') && document.body.innerText.includes(${JSON.stringify(FRESH_SHOW.title)})`, 15000), await js('location.href'));

console.log('\n5. the show is followed too, and a rebuilt list');
stand = null;
await open({ favs: [favorite(FILED_LIST), favorite(FRESH_SHOW)], clear: true });
t.equal('one row for the episode', await fresh(), ['Fresh Hour 3']);
t.ok('...the show\'s own', !(await rowText('Fresh Hour 3')).includes('from '), await rowText('Fresh Hour 3'));
const many = Array.from({ length: 200 }, (_, i) => `rebuilt-${i}`);
extra = Object.fromEntries(many.map((guid, i) => [guid, { id: 5_000_000 + i, guid, feedId: TALK_B.id, feedTitle: TALK_B.title, podcastGuid: TALK_B.guid, title: `Rebuilt ${i}`, datePublished: Math.floor(Date.now() / 1000) - i * 3600 - 60, enclosureUrl: 'https://media.fixed.e2e.example/x.wav' }]));
stand = [...listed, ...many.map((g) => [TALK_B.guid, g])];
await open();
t.equal('200 references at once: 20 rows of them at most, one look', [(await fresh()).filter((x) => x.startsWith('Rebuilt')).length, asked.look], [20, [100]]);
await open();
t.equal('...and no second wave', [(await fresh()).filter((x) => x.startsWith('Rebuilt')).length, asked.look], [20, []]);
t.ok('no sideways scroll at 390', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
await open({ favs: [favorite(FRESH_SHOW)] });
t.equal('the playlist is no favorite any more: its rows are gone', [await fresh(), Object.keys((await disk(KEY)).playlists ?? {}), asked.list], [['Fresh Hour 3'], [], 0]);

console.log('\n6. more playlists than one check reads');
noShows = true;
stand = [];
await open({ favs: Array.from({ length: 15 }, (_, i) => ({ ...favorite(FILED_LIST, 'podcastL'), id: 1_000_000 + i, podcastGuid: `many-${i}`, title: `List ${i}`, url: `https://many-${i}.fixed.e2e.example/feed.xml` })), clear: true });
const left = async () => /3 more shows have not been checked yet/.test(await main());
t.equal('12 are read, and the page says that 3 are not', [asked.list, await left()], [12, true]);
await open({ later: false });
await until(`/not been checked yet|Nothing new/.test(document.querySelector('main')?.innerText ?? '')`, 15000);
t.equal('a reload within 15 minutes reads nothing, and still says it', [asked.list, await left(), /Nothing new since/.test(await main())], [0, true, false]);
await press('Check the rest');
t.ok('Check the rest reads them, and the sentence goes', await until(`/Nothing new since/.test(document.querySelector('main').innerText) && !/not been checked yet/.test(document.querySelector('main').innerText)`, 15000), (await main()).slice(0, 400));

t.equal('no script error', errors, []);
media.close();
await exit(t.fails ? 1 : 0);
