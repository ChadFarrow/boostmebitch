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
//     The new list, not the old copy, says which tab a reader who has not moved lands on.
//  5. WHO IS PAID: a row of an old copy cannot be played, so its payee reaches neither the
//     player nor BOOST. The new list opens it, and BOOST pays the payee of that list.
//  6. A favorite that only the old copy named stays, from its own feed; a slow answer of the
//     visitor's own feeds does not keep an ended show on screen.
//  7. No new list ever comes: the page says so, the old LIVE row is gone, RETRY says that it
//     works. A route that answers what no cache may keep is reached past the CDN's copy.
//  8. A poll whose second request fails, or names a show that it could not ask about (`notAsked`),
//     keeps the rows and says so; the next one with an answer
//     lets the ended show go. A poll that meets an old copy waits for the new list.
//  9. Rows that got old ON SCREEN: after a time in the background, or while no answer comes,
//     a show on air leaves and PLAY closes, for a row of the visitor's own feeds too.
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

/** What the made-up route says now. `hold`: the second answer waits for this promise,
 *  `holdShared`: the first one does. */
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
  let status = 200, body = {}, age = 0, cache = 'public, max-age=0';
  if (u.pathname === '/api/live-shows') {
    const feeds = u.searchParams.get('feeds');
    asked.push(u.search);
    if (feeds !== null) {
      await world.hold;
      if (world.mineFails) status = 429;
      const ids = feeds.split(',').map(Number);
      const notAsked = world.notAsked?.filter((id) => ids.includes(id));
      body = { items: (world.mine ?? []).filter((s) => ids.includes(s.feedId) && !notAsked?.includes(s.feedId)), unverifiedFeeds: 0, truncated: false, notAsked };
    } else {
      await world.holdShared;
      const a = u.search === '?direct=1' && world.direct ? world.direct
        : world.shared.length > 1 ? world.shared.shift() : world.shared[0];
      age = a.age ?? 0;
      // One copy, older at each poll: `made` is the page's time.
      if (world.frozen) age = Math.round((await js('Date.now()') - world.frozen.made) / 1000);
      if (a.noStore) cache = 'no-store';
      if (a.fails) status = 500;
      body = { items: (world.frozen ?? a).items, unverifiedFeeds: 0, truncated: false, rosterFeeds: 9, podping: 'ok' };
    }
  }
  await send('Fetch.fulfillRequest', {
    requestId, responseCode: status, body: Buffer.from(JSON.stringify(body)).toString('base64'),
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'cache-control', value: cache }, { name: 'age', value: String(age) }],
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
  const ended = row(3, 'Ended Long Ago', 'live', -9000), gone = row(4, 'Called Off', 'pending', 7200);
  const pays = (who, node) => ({ model: { type: 'lightning', method: 'keysend' }, recipients: [{ name: who, type: 'node', address: node.repeat(66), split: 100 }] });
  // An entry of Chad's own list: no guid, so nothing reads its payee again once it plays.
  const station = (value) => { const r = row(5, 'Old Station', 'live', -9e6, { alwaysOn: true, ownRank: 0, value }); delete r.guid; return r; };
  const OLD = pays('Old Payee', '2'), NEW = pays('New Payee', '3');
  const looks = `document.querySelector('main [role=status]')?.textContent`;
  await open({ shared: [{ age: 7200, items: [ended, gone, station(OLD), ...SOON] }, { items: [ALPHA, station(NEW), ...SOON] }] });
  t.ok('two hours old: the schedule is up at once', await until(has('Called Off'), 30000));
  t.equal('...the show that was on air then is not called LIVE', [await count('Live'), await js(has('Ended Long Ago'))], [[0, false], false]);
  t.equal('...a station is there', await count('24/7'), [1, false]);
  t.equal('...and the page says that it still looks', await js(looks), 'Checking for new shows…');
  const strip = `document.querySelector('main button[aria-pressed]').getBoundingClientRect().top`;
  const top = await js(strip);
  await skip(5_100);
  t.ok('5 s later the new list is there, and a reader who did nothing lands on Live', await until(has('Alpha Live'), 10000));
  t.equal('...and the line is empty, with the section at the same height', [await js(looks), await js(strip)], ['', top]);
  await press('Upcoming');
  t.ok('...without the show that was called off', await until(`${has('Soon 1')} && !${has('Called Off')}`, 5000));
  await open({ shared: [{ age: 7200, items: [ended, ...SOON] }, { items: [ALPHA, ...SOON] }] });
  await until(has('Soon 1'), 30000);
  await press('Live');
  t.ok('a press on Live meanwhile: cards on their way, not that nothing is on', await until(`${skeletons} > 0`, 2000) && await js(`!/Nothing is broadcasting/.test(document.body.innerText)`));
  await open({ shared: [{ age: 600, items: [ended, ALPHA] }, { age: 603, items: [ended, ALPHA] }, { items: [ALPHA] }] });
  t.ok('ten minutes old: its shows are up at once', await until(has('Ended Long Ago'), 30000));
  await skip(5_100);
  t.equal('the CDN has no new list yet: they stay', await names(), ['Alpha Live', 'Ended Long Ago']);
  await skip(5_100);
  t.ok('the new list is there: the ended show leaves', await until(`${has('Alpha Live')} && !${has('Ended Long Ago')}`, 10000));
  t.equal('...after three requests, the last one past the CDN\'s copy', asked, ['', '', '?direct=1']);

  console.log('\n5. Who is paid');
  const GUIDED = (value) => ({ ...ALPHA, value });
  const card = (name) => `${cards}.find((a) => a.textContent.includes(${JSON.stringify(name)}))`;
  const play = (name) => `[...(${card(name)}?.querySelectorAll('button') ?? [])].find((b) => /PLAY/.test(b.textContent))`;
  const openBoost = async () => {
    const boost = `[...document.querySelectorAll('button')].find((b) => b.title === 'Send a boost' && !b.disabled)`;
    await until(boost, 10000);
    await js(`${boost}?.click(); 1`);
    // The payees are listed once there is an amount to split.
    const amount = `document.querySelector('[role=dialog] input[inputmode=numeric], [role=dialog] input[type=number]')`;
    await until(`!!${amount}`, 10000);
    await js(`(() => { const i = ${amount}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '100'); i.dispatchEvent(new Event('input', { bubbles: true })); })(); 1`);
  };
  for (const [name, tab, items] of [
    ['Old Station', '24/7', (v) => [station(v), ...SOON]],
    ['Alpha Live', 'Live', (v) => [GUIDED(v), ...SOON]],
  ]) {
    await open({ shared: [{ age: 1200, items: items(OLD) }, { items: items(NEW) }] });
    await until(has('Soon 1') + ' || ' + has(name), 30000);
    await press(tab);
    await until(has(name), 5000);
    t.equal(`${name}, twenty minutes old: PLAY and the art are closed`, await js(`[${play(name)}.disabled, !!${card(name)}.querySelector('button[aria-label^="Play "]')]`), [true, false]);
    await js(`${play(name)}.click(); 1`);
    await wait(200);
    t.equal('...so a press gives the player nothing', await js(`[location.pathname, /Old Payee/.test(document.body.textContent)]`), ['/live', false]);
    await skip(5_100);
    t.ok('...and the new list opens it', await until(`${play(name)} && !${play(name)}.disabled`, 10000));
    await js(`${play(name)}.click(); 1`);
    await openBoost();
    t.ok('...BOOST pays the payee of the new list', await until(`/New Payee/.test(document.body.textContent)`, 10000));
    t.equal('...and not the old one', await js(`/Old Payee/.test(document.body.textContent)`), false);
  }

  console.log('\n6. An old copy, and favorites');
  [hold, go] = gate();
  await open({ shared: [{ age: 600, items: [FAV_LIVE, ended, ...SOON] }, { items: SOON }], mine: [FAV_LIVE], hold }, [FAV_LIVE]);
  await until(has('Ended Long Ago'), 30000);
  await skip(5_100);
  t.ok('the ended show leaves while the own feeds still have no answer', await until(`!${has('Ended Long Ago')}`, 10000));
  t.equal('...which were asked about the favorite that the old copy named', asked[1], '?feeds=51&only=feeds');
  go();
  t.ok('...and it is on air by its own feed, though the new list does not name it', await until(`/Live\\s*\\(1\\)/.test(document.querySelector('main').textContent)`, 10000));
  await open({ shared: [{ age: 200, items: [FAV_LIVE, ...SOON] }, { items: SOON }], mine: [], notAsked: [51] }, [FAV_LIVE]);
  await until(`/Live\\s*\\(1\\)/.test(document.querySelector('main').textContent)`, 30000);
  await until(banner, 10000);
  await skip(5_100);
  await until(`!/Checking/i.test(document.querySelector('main').textContent)`, 5000);
  await wait(500);
  t.equal('a favorite that nobody could ask about keeps the row of the old copy, and the page says so', await js(`[/Live\\s*\\(1\\)/.test(document.querySelector('main').textContent), ${banner}]`), [true, true]);
  world.notAsked = undefined;

  console.log('\n7. No new list comes');
  await open({ shared: [{ age: 600, items: [ended, ...SOON] }], direct: { fails: true } });
  await until(has('Ended Long Ago'), 30000);
  await skip(11_000);
  t.ok('the page says that it could not check', await until(banner, 10000));
  t.equal('...and the old LIVE row is gone, the schedule is not', [await js(has('Ended Long Ago')), await js(has('Soon 1'))], [false, true]);
  t.equal('...after three requests', asked.length, 3);
  t.equal('...and it does not speak of PLAY, which is open', await js(`/PLAY is off/.test(document.body.innerText)`), false);
  const retry = `[...document.querySelectorAll('main button')].find((b) => /RETRY|CHECKING/.test(b.textContent))`;
  world.direct = { age: 600, items: [ended, ...SOON] };
  await js(`${retry}.click(); 1`);
  t.ok('RETRY says that it works, and takes no second press', await until(`/CHECKING/.test(${retry}?.textContent) && ${retry}.getAttribute('aria-disabled') === 'true'`, 3000));
  world.direct = { noStore: true, items: [BRAVO, ...SOON] };
  await skip(11_000);
  t.ok('the route answers what no cache may keep: the page has it', await until(has('Bravo Live') + ` && !${banner}`, 10000), JSON.stringify([await names(), asked]));
  asked.length = 0;
  await skip(61_000);
  t.equal('...and the next poll goes there at once, one request', asked, ['?direct=1']);
  world.direct = { items: [BRAVO] };
  await skip(61_000);
  asked.length = 0;
  world.shared = [{ items: [ALPHA] }];
  await skip(61_000);
  t.equal('...until the CDN may keep an answer again', asked, ['']);

  console.log('\n8. A poll');
  await open({ shared: [{ items: [ALPHA] }], mine: [FAV_LIVE] }, [FAV_LIVE]);
  await until(has('My Live Show'), 30000);
  world.mineFails = true;
  await skip(61_000);
  t.ok('a failed second request says so', await until(banner, 10000));
  t.equal('...and keeps the rows', await names(), ['My Live Show', 'Alpha Live']);
  Object.assign(world, { mineFails: false, notAsked: [51] });
  await skip(61_000);
  t.equal('an answer that could not ask about a show keeps its row, and still says so', [await until(banner, 5000), await names()], [true, ['My Live Show', 'Alpha Live']]);
  world.notAsked = undefined;
  Object.assign(world, { mineFails: false, mine: [], shared: [{ age: 55, items: [ALPHA, ended] }, { items: [BRAVO] }] });
  asked.length = 0;
  await skip(61_000);
  t.equal('a poll that meets an old copy draws nothing from it', await js(has('Ended Long Ago')), false);
  await skip(5_100);
  t.ok('...and shows the new list, with both ended shows gone', await until(`${has('Bravo Live')} && ${cards}.length === 1`, 10000), JSON.stringify(await names()));
  t.equal('...asked in that order', asked, ['', '', '?feeds=51&only=feeds']);
  t.ok('...and the line about the failure is gone', await until(`!${banner}`, 5000));
  world.shared = [{ age: 1000, items: [ended] }];
  await skip(72_000);
  t.equal('a poll that gets only a copy older than the rows on screen keeps those rows', await names(), ['Bravo Live']);

  console.log('\n9. Old on screen');
  const FAV = (value) => ({ ...FAV_LIVE, value });
  const all = (v) => ({ items: [station(v), GUIDED(v)] });
  const hidden = (on) => js(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${on} }); document.dispatchEvent(new Event('visibilitychange')); 1`);
  // The page's time at once, as after a sleep: a timer that is due runs once. A skip of 20
  // minutes runs each second of them, and takes minutes.
  const jump = async (minutes, then = '') => {
    const lead = await js('Date.now()') - Date.now();
    await js(`window.__bmbClock.base(${lead + minutes * 60_000}); ${then}; 1`);
    await wait(300);
  };
  // PLAY of each row that is there: [name, closed].
  const closed = async () => {
    const out = [];
    for (const tab of ['24/7', 'Live']) {
      await press(tab);
      await wait(100);
      out.push(...await js(`${cards}.map((a) => [a.querySelector('button[title^="Open "]').textContent.trim(), [...a.querySelectorAll('button')].find((b) => /PLAY/.test(b.textContent)).disabled])`));
    }
    return out;
  };
  const OPEN = [['Old Station', false], ['My Live Show', false], ['Alpha Live', false]];
  await open({ shared: [all(OLD)], mine: [FAV(OLD)] }, [FAV_LIVE]);
  await until(has('My Live Show'), 30000);
  t.equal('new rows can be played', await closed(), OPEN);
  await hidden(true);
  await jump(20);
  [hold, go] = gate();
  Object.assign(world, { holdShared: hold, shared: [{ age: 300, ...all(OLD) }, all(NEW)], mine: [FAV(NEW)] });
  await hidden(false);
  t.equal('back after 20 minutes, no answer yet: PLAY is closed on every row', await closed(), OPEN.map(([n]) => [n, true]));
  go();
  t.ok('the CDN\'s copy is newer than the screen: it is drawn at once', await until(`${play('Alpha Live')} && !${play('Alpha Live')}.disabled`, 5000) );
  await skip(5_100);
  await until(`!${skeletons} && ${has('My Live Show')}`, 5000);
  t.equal('...and with the new list every row can be played', await closed(), OPEN);
  await press('24/7');
  await until(has('Old Station'), 5000);
  await js(`${play('Old Station')}.click(); 1`);
  await openBoost();
  t.ok('...and BOOST pays the payee of the new list', await until(`/New Payee/.test(document.body.textContent)`, 10000));

  await open({ shared: [all(OLD)], mine: [FAV(OLD)] }, [FAV_LIVE]);
  await until(has('My Live Show'), 30000);
  Object.assign(world, { shared: [{ fails: true }], direct: { fails: true }, mineFails: true });
  await jump(3);
  t.ok('no answer for 3 minutes: the page says so', await until(banner, 15000), JSON.stringify(asked));
  t.equal('...and the rows stay', await closed(), OPEN);
  await jump(17);
  await until(`!${has('Alpha Live')} && ${has('Old Station')}`, 15000);
  t.equal('...for 20: nobody is called on air, and the station cannot be played', await closed(), [['Old Station', true]]);
  t.ok('...and the page says why', await js(`/PLAY is off until a check works/.test(document.body.innerText)`));
  Object.assign(world, { shared: [all(NEW)], mineFails: false, mine: [FAV(NEW)] });
  await js(`${retry}.click(); 1`);
  await until(`!${banner}`, 15000);
  t.equal('...until RETRY gets one', await closed(), OPEN);

  // The route fails and the CDN goes on giving the same copy: a show that left may not come back.
  await open({ shared: [all(OLD)] });
  await until(has('Alpha Live'), 30000);
  await press('Live'); // its list stays in view when it is empty
  const made = await js('Date.now()');
  world.frozen = { made, items: all(OLD).items };
  const back = [];
  for (const minutes of [6, 6, 6, 6]) {
    await jump(minutes);
    // The first draw of this poll, before it gives up on a new list, and the state after it.
    for (const wait_ of [0, 11_000]) {
      if (wait_) await skip(wait_);
      for (let i = 0; i < 10; i++) { back.push(await js(has('Alpha Live'))); await wait(50); }
    }
  }
  t.equal('24 minutes of polls that get the same old copy: the show leaves, and never comes back', back.slice(back.indexOf(false)).filter(Boolean).length, 0);
  t.ok('...it did leave', back.includes(false));

  await open({ shared: [all(NEW)], mine: [FAV(NEW)] }, [FAV_LIVE]);
  await until(has('My Live Show'), 30000);
  // The computer slept with the page in view: no event, and no timer has run yet.
  await press('24/7');
  await until(has('Old Station'), 5000);
  asked.length = 0;
  world.holdShared = gate()[0];
  await jump(30, `${play('Old Station')}.click()`);
  for (let i = 0; i < 100 && !asked.length; i++) await wait(100);
  t.equal('PLAY on a row that got old a moment ago plays nothing and asks', [await js(`[location.pathname, ${play('Old Station')}.disabled]`), asked.length > 0], [['/live', true], true]);

  console.log('\n10. The second address has an older copy');
  await open({ shared: [{ age: 60, items: [ALPHA, ...SOON] }], direct: { age: 7200, items: SOON } });
  await until(has('Alpha Live'), 30000);
  await skip(11_000);
  await until(`!(${looks})`, 5000);
  t.equal('the newer list stays on screen', [asked, await js(has('Alpha Live')), await js(banner)], [['', '', '?direct=1'], true, false]);
} finally {
  await send('Browser.close').catch(() => {});
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
