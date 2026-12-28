// e2e:livefirst — the RSS rows of `/live` come from the shared list at once, and what comes
// after it (the visitor's own feeds, a new list behind an old copy) changes them with care.
//
// Chad, 2026-12-28: "This page takes a while to load the RSS items on it." One request did all
// of it, 2 to 5 s, and nearly nobody met a copy at the CDN.
//
// What this drives, on the real page with a made-up `/api/live-shows` (its `Age` header is the
// CDN's word for how old a copy is):
//  1. No favorites: one request, rows, and no second question.
//  2. Favorites: the shared rows are up BEFORE the second answer, which asks only for the feeds
//     the shared list did not name; then the favorite is on top, and the card a reader has
//     scrolled to stands where it stood, with and without the browser's own scroll anchoring.
//  3. A favorite that only the second answer finds on air does not swap the tab under a finger.
//  4. An old copy: a show on air an hour ago is not drawn as LIVE, a schedule is; a ten-minute
//     copy is drawn, and the show that ended leaves with the new list, also from Upcoming.
//  5. No new list ever comes: the page says so, and the old LIVE row is gone.
//  6. A poll whose second request fails keeps the rows and says so; the next one with an answer
//     lets the ended show go. A poll that meets an old copy waits for the new list.
//
// Every `/api/*` answer is a fixture and no relay is reached: nothing leaves this machine.
//
// Usage: npm run build && npm run e2e:server -- start -p 3061 ; npm run e2e:livefirst -- [http://127.0.0.1:3061]
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.argv.slice(2).find((a) => /^https?:\/\//.test(a)) ?? 'http://127.0.0.1:3061';
await requireApp(APP, `Nothing is serving ${APP}. Run npm run build, then npm run e2e:server -- start -p 3061.`);
const t = checker();

const now = Math.floor(Date.now() / 1000);
const guid = (id) => `b1e2e2e0-0000-4000-8000-${String(id).padStart(12, '0')}`;
const row = (feedId, feedTitle, liveStatus, startsIn, extra = {}) => ({
  guid: `livefirst-${feedId}`, title: `${feedTitle} item`, enclosureUrl: `https://media.example.invalid/${feedId}`,
  liveStatus, liveStartTime: now + startsIn, value: null, feedId, feedTitle,
  feedUrl: `https://feeds.example.invalid/${feedId}.xml`, podcastGuid: guid(feedId), verified: true, ...extra,
});
const ALPHA = row(1, 'Alpha Live', 'live', -600);
const BRAVO = row(2, 'Bravo Live', 'live', -1200);
const SOON = Array.from({ length: 24 }, (_, i) => row(100 + i, `Soon ${i}`, 'pending', 3600 * (i + 1)));
const FAV_NEXT = row(50, 'My Next Show', 'pending', 86400 * 9);
const FAV_LIVE = row(51, 'My Live Show', 'live', -7200);

/** What the made-up route says now. `hold`: the second answer waits for this promise. */
let world;
const asked = [];
const { page } = await launchChrome({ name: 'livefirst', clock: true, args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
const { send, js, until, skip } = page;
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Network.setBypassServiceWorker', { bypass: true });
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  let status = 200, body = {}, age = 0;
  if (u.pathname === '/api/live-shows') {
    const feeds = u.searchParams.get('feeds');
    asked.push(u.search);
    if (feeds !== null) {
      await world.hold;
      if (world.mineFails) status = 429;
      const ids = feeds.split(',').map(Number);
      body = { items: (world.mine ?? []).filter((s) => ids.includes(s.feedId)), unverifiedFeeds: 0, truncated: false };
    } else {
      const a = world.shared.length > 1 ? world.shared.shift() : world.shared[0];
      age = a.age ?? 0;
      body = { items: a.items, unverifiedFeeds: 0, truncated: false, rosterFeeds: 9, podping: 'ok' };
    }
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status, body: Buffer.from(JSON.stringify(body)).toString('base64'),
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: 'no-store' }, { name: 'age', value: String(age) }],
  }).catch(() => {});
});

const cards = `[...document.querySelectorAll('main article')]`;
const names = () => js(`${cards}.map((a) => a.querySelector('button[title^="Open "]')?.textContent.trim())`);
const has = (name) => `${cards}.some((a) => a.textContent.includes(${JSON.stringify(name)}))`;
const count = (label) => js(`(() => { const b = [...document.querySelectorAll('main button[aria-pressed]')].find((x) => x.textContent.includes(${JSON.stringify(label)})); return b && [Number(/\\((\\d+)\\)/.exec(b.textContent)?.[1]), b.getAttribute('aria-pressed') === 'true']; })()`);
const banner = `/Couldn.t check what.s on air/.test(document.body.innerText)`;
const skeletons = `document.querySelectorAll('main .animate-pulse').length`;
const press = (label) => js(`[...document.querySelectorAll('main button[aria-pressed]')].find((x) => x.textContent.includes(${JSON.stringify(label)}))?.click(); 1`);
const favorites = (...rows) => Object.fromEntries(rows.map((r, i) => [r.podcastGuid, { id: r.feedId, podcastGuid: r.podcastGuid, title: r.feedTitle, addedAt: i + 1 }]));
async function open(w, favs = []) {
  world = { hold: null, ...w };
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until(`location.pathname === '/privacy' && document.readyState === 'complete'`, 30000);
  await js(`localStorage.setItem('bmb:relays', '["ws://127.0.0.1:9"]'); localStorage.setItem('bmb:favorites:guest', ${JSON.stringify(JSON.stringify(favorites(...favs)))}); 1`);
  asked.length = 0;
  await send('Page.navigate', { url: `${APP}/live` });
}
const gate = () => { let go; const p = new Promise((r) => { go = r; }); return [p, go]; };

try {
  console.log('\n1. No favorites');
  await open({ shared: [{ items: [ALPHA, BRAVO, ...SOON] }] });
  t.ok('the rows are up', await until(has('Alpha Live'), 30000));
  await wait(300);
  t.equal('one request, and no second question', asked, ['']);
  t.equal('newest start first', await names(), ['Alpha Live', 'Bravo Live']);

  console.log('\n2. Favorites');
  let [hold, go] = gate();
  await open({ shared: [{ items: [ALPHA, BRAVO, ...SOON] }], mine: [FAV_NEXT, FAV_LIVE], hold }, [FAV_NEXT, FAV_LIVE, BRAVO]);
  t.ok('the shared rows are up before the second answer', await until(has('Alpha Live'), 30000));
  t.equal('...a favorite among them on top', await names(), ['Bravo Live', 'Alpha Live']);
  for (let i = 0; i < 40 && asked.length < 2; i++) await wait(50);
  t.equal('the second request asks only for the feeds that the shared list did not name', asked, ['', '?feeds=51,50&only=feeds']);
  go();
  t.ok('the favorite on air comes in', await until(has('My Live Show'), 10000));
  t.equal('...with the other favorite, on top', await names(), ['Bravo Live', 'My Live Show', 'Alpha Live']);
  await press('Upcoming');
  t.ok('Upcoming: the favorite leads, whatever its date', await until(`${cards}[0]?.textContent.includes('My Next Show')`, 5000), JSON.stringify(await names()));

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const native of [true, false]) {
    [hold, go] = gate();
    await open({ shared: [{ items: SOON }], mine: [FAV_NEXT], hold }, [FAV_NEXT]);
    await until(has('Soon 20'), 30000);
    if (!native) await js(`document.head.insertAdjacentHTML('beforeend', '<style>* { overflow-anchor: none !important }</style>'); 1`);
    await js(`${cards}[8].scrollIntoView({ block: 'center', behavior: 'instant' }); 1`);
    await js(`window.__moved = 0; { const by = window.scrollBy; window.scrollBy = function (...a) { window.__moved += 1; return by.apply(window, a); }; } 1`);
    await wait(300);
    const where = () => js(`${cards}.find((a) => a.textContent.includes('Soon 8 item')).getBoundingClientRect().top`);
    const before = await where();
    go();
    t.ok('a favorite comes in above', await until(has('My Next Show'), 10000));
    await wait(300);
    const after = await where();
    t.ok(`...and the card a reader scrolled to stands still${native ? '' : ', also in a browser without scroll anchoring (Safari)'}`, Math.abs(after - before) <= 2, `${before} -> ${after}`);
    t.equal(`...${native ? 'by the browser alone, not twice' : 'because the page put it back'}`, await js('window.__moved'), native ? 0 : 1);
  }
  t.ok('no sideways scroll at 390px', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  await send('Emulation.clearDeviceMetricsOverride');

  console.log('\n3. The landing tab holds');
  [hold, go] = gate();
  await open({ shared: [{ items: SOON }], mine: [FAV_LIVE], hold }, [FAV_LIVE]);
  await until(has('Soon 1'), 30000);
  t.equal('nothing on air: it lands on Upcoming', await count('Upcoming'), [24, true]);
  go();
  await until(`/Live\\s*\\(1\\)/.test(document.querySelector('main').textContent)`, 10000);
  t.equal('the favorite on air is counted on Live', await count('Live'), [1, false]);
  t.equal('...and the list under the finger is the same', await count('Upcoming'), [24, true]);
  await skip(61_000);
  t.ok('the next poll lands on Live, as a new visit would', await until(has('My Live Show'), 10000));

  console.log('\n4. An old copy');
  const ended = row(3, 'Ended Long Ago', 'live', -9000), gone = row(4, 'Called Off', 'pending', 7200), station = row(5, 'Old Station', 'live', -9e6, { alwaysOn: true });
  await open({ shared: [{ age: 7200, items: [ended, gone, station, ...SOON] }, { items: [ALPHA, station, ...SOON] }] });
  t.ok('two hours old: the schedule is up at once', await until(has('Called Off'), 30000));
  t.equal('...the show that was on air then is not called LIVE', [await count('Live'), await js(has('Ended Long Ago'))], [[0, false], false]);
  t.equal('...a station is', await count('24/7'), [1, false]);
  await press('Live');
  t.ok('...and the Live tab says that it still looks, not that nothing is on', await until(`${skeletons} > 0`, 2000) && await js(`!/Nothing is broadcasting/.test(document.body.innerText)`));
  await skip(5_100);
  t.ok('5 s later the new list is there', await until(has('Alpha Live'), 10000));
  await press('Upcoming');
  t.ok('...without the show that was called off', await until(`${has('Soon 1')} && !${has('Called Off')}`, 5000));
  await open({ shared: [{ age: 600, items: [ended, ALPHA] }, { age: 603, items: [ended, ALPHA] }, { items: [ALPHA] }] });
  t.ok('ten minutes old: its shows are up at once', await until(has('Ended Long Ago'), 30000));
  await skip(5_100);
  t.equal('the CDN has no new list yet: they stay', await names(), ['Alpha Live', 'Ended Long Ago']);
  await skip(5_100);
  t.ok('the new list is there: the ended show leaves', await until(`${has('Alpha Live')} && !${has('Ended Long Ago')}`, 10000));
  t.equal('...after three requests, no more', asked.length, 3);

  console.log('\n5. No new list comes');
  await open({ shared: [{ age: 600, items: [ended, ...SOON] }] });
  await until(has('Ended Long Ago'), 30000);
  await skip(16_000);
  t.ok('the page says that it could not check', await until(banner, 10000));
  t.equal('...and the old LIVE row is gone, the schedule is not', [await js(has('Ended Long Ago')), await js(has('Soon 1'))], [false, true]);
  t.equal('...after four requests', asked.length, 4);

  console.log('\n6. A poll');
  await open({ shared: [{ items: [ALPHA] }], mine: [FAV_LIVE] }, [FAV_LIVE]);
  await until(has('My Live Show'), 30000);
  world.mineFails = true;
  await skip(61_000);
  t.ok('a failed second request says so', await until(banner, 10000));
  t.equal('...and keeps the rows', await names(), ['My Live Show', 'Alpha Live']);
  Object.assign(world, { mineFails: false, mine: [], shared: [{ age: 55, items: [ALPHA, ended] }, { items: [BRAVO] }] });
  asked.length = 0;
  await skip(61_000);
  t.equal('a poll that meets an old copy draws nothing from it', await js(has('Ended Long Ago')), false);
  await skip(5_100);
  t.ok('...and shows the new list, with both ended shows gone', await until(`${has('Bravo Live')} && ${cards}.length === 1`, 10000), JSON.stringify(await names()));
  t.equal('...asked in that order', asked, ['', '', '?feeds=51&only=feeds']);
  t.ok('...and the line about the failure is gone', await until(`!${banner}`, 5000));
} finally {
  await send('Browser.close').catch(() => {});
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
