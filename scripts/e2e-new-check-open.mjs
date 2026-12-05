// End-to-end for the New checks WHEN THE APP OPENS (components/new-check-on-open.tsx)
// and the menu's "New count on the tab" switch (components/new-badge-toggle.tsx).
//
// Usage:
//   npm run dev                                    # in another terminal
//   npm run e2e:newopen                            # headless
//   APP_URL=http://127.0.0.1:3019 npm run e2e:newopen -- --headed --keep
//
// WHAT IT PINS (Chad, 2026-12-05: "whenever someone opens the app, can we just
// check to see what's new and then put a notification there? ... that
// notification bell number also needs a way of turning it off"):
//
//   1. On a route that is not New (/downloads), both passes run once the app
//      has settled — never in its first 2.5 s — and the New tab's number shows
//      what they found, with "N new" in the tab's name.
//   2. A reload inside the throttle asks nothing (each pass keeps its own).
//   3. The app back at the front (`visibilitychange`) runs a pass that is due.
//   4. The switch OFF: no number, the tab is named "New", the key is written,
//      and a due pass does not run on open.
//   5. The switch ON again: the number is back, and the due pass runs.
//   6. Offline (the browser says so), no pass; back online, it runs.
//   7. On New, the page and the app share ONE pass: a held answer is asked
//      for once, not twice.
//   8. 390px phone: the menu row is at least 24 px tall, no overflow.
//
// Signed out: favorites live in `bmb:favorites:guest` and nothing reaches a
// relay. `/api/new-episodes` and `/api/publisher` are answered here.
//
// NOT DRIVEN: signed in (the passes wait for the relay read, as the sections
// do); a real phone resumed from the background (the event is dispatched).

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);

// ---- the fixture ----------------------------------------------------------
const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);
const guid = (p, i) => `${p}-${String(i).padStart(4, '0')}-4000-8000-000000000000`;
const SHOWS = [1, 2, 3].map((n) => ({
  id: 7100 + n, podcastGuid: guid('show', n), title: `Open Show ${n}`, author: 'e2e',
  url: `https://feeds.example.invalid/show-${n}.xml`, medium: 'podcast', addedAt: 1700000000000 + n,
}));
const PUB = {
  id: 8001, podcastGuid: guid('pub', 1), title: 'Open Artist', author: 'Open Artist',
  url: 'https://feeds.example.invalid/pub-1.xml', medium: 'publisher', addedAt: 1700000000100,
};
const ALBUM = {
  id: 9101, podcastGuid: guid('alb', 101), url: 'https://feeds.example.invalid/album-101.xml',
  title: 'Album 101', author: 'Open Artist', medium: 'music',
};
// What the episodes pass finds: one new episode on each of the first two shows.
const NEW_EPISODES = () => [1, 2].map((n) => ({
  id: 710000 + n, guid: `open-ep-${n}`, feedId: 7100 + n, title: `New episode ${n}`,
  datePublished: nowSec() - 3600 * n, duration: 1800,
  enclosureUrl: `https://media.example.invalid/open-${n}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: 1000,
}));
const FAVS = JSON.stringify(Object.fromEntries([...SHOWS, PUB].map((f) => [f.podcastGuid, f])));
// Every show already looked at two days ago, so a pass asks `since` and does
// not take a first look.
const marks = () => Object.fromEntries([...SHOWS, PUB].map((f) => [f.podcastGuid, nowSec() - 2 * DAY]));
const EPISODES_RECORD = (checkedAt) => JSON.stringify({ checkedAt, marks: marks(), seeded: marks(), rows: [] });

// ---- the browser ----------------------------------------------------------
const { page } = await launchChrome({ name: 'newopen' });
const { send, js, until } = page;
const t = checker();
const pageErrors = [];
const asked = { since: [], publisher: [], latest: [] };
let holdSince = false;
const held = [];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fulfillJson = (requestId, body, responseCode = 200) => send('Fetch.fulfillRequest', {
  requestId, responseCode,
  responseHeaders: [{ name: 'content-type', value: 'application/json' }],
  body: b64(body),
});

page.on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300));
    return;
  }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const q = u.searchParams;
  try {
    if (u.pathname === '/api/new-episodes' && q.get('latest') === '1') {
      const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      asked.latest.push(...ids);
      const episodes = ids.includes(ALBUM.id)
        ? [{ id: 91010, feedId: ALBUM.id, title: 'newest of 9101', enclosureUrl: '', datePublished: nowSec() - 10 * DAY }]
        : [];
      await fulfillJson(requestId, { episodes, covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      asked.since.push({ at: Date.now(), ids });
      if (holdSince) await new Promise((resolve) => held.push(resolve));
      await fulfillJson(requestId, { episodes: NEW_EPISODES().filter((e) => ids.includes(e.feedId)), covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/publisher') {
      asked.publisher.push(q.get('feedUrl'));
      await fulfillJson(requestId, { feeds: [ALBUM], listed: 1, couldNotAskPi: false });
      return;
    }
    await send('Fetch.continueRequest', { requestId });
  } catch {
    // The page navigated away under a paused request. Nothing to answer.
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

// ---- helpers --------------------------------------------------------------
async function seed(entries, { clear = true } = {}) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`(() => { ${clear ? 'localStorage.clear();' : ''} const s = ${JSON.stringify(entries)};
    for (const k in s) { if (s[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, s[k]); } return true; })()`);
}
let openedAt = 0;
async function openRoute(path) {
  openedAt = Date.now();
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
  await until(`!!document.querySelector('nav[aria-label="Main"] a[href="/new"]')`, 30000);
}
const NEW_TAB = `document.querySelector('nav[aria-label="Main"] a[href="/new"]')`;
const badge = () => js(`${NEW_TAB}?.querySelector('span[aria-hidden].bg-bolt')?.textContent ?? null`);
// The tab's accessible name: its text without the aria-hidden badge.
const tabName = () => js(`(() => { const a = ${NEW_TAB}.cloneNode(true);
  a.querySelectorAll('[aria-hidden]').forEach((n) => n.remove());
  return a.textContent.replace(/\\s+/g, ' ').trim(); })()`);
const staleEpisodes = () => js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:newmarks:guest'));
  r.checkedAt = 0; localStorage.setItem('bmb:newmarks:guest', JSON.stringify(r)); return true; })()`);
const sinceCount = () => asked.since.length;
const waitForSince = async (n, ms) => {
  const end = Date.now() + ms;
  while (asked.since.length < n && Date.now() < end) await wait(100);
  return asked.since.length >= n;
};
const SWITCH = `document.querySelector('[role="menuitemcheckbox"][data-new-badge-setting]')`;
const openMenu = () => js(`(async () => {
  if (${SWITCH}) return true;
  const b = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /Sign in/i.test(b.textContent));
  if (!b) return false;
  b.click();
  await new Promise((r) => setTimeout(r, 400));
  return !!${SWITCH};
})()`);
const flip = () => js(`(async () => {
  ${SWITCH}.click();
  await new Promise((r) => setTimeout(r, 500));
  return ${SWITCH}.getAttribute('aria-checked');
})()`);
const badgeKey = () => js(`localStorage.getItem('bmb:new_badge_off')`);

// ---------------------------------------------------------------------------
console.log('\n1. Not on New: both passes run once the app has settled, and the tab shows the number');
// ---------------------------------------------------------------------------
await seed({ 'bmb:favorites:guest': FAVS, 'bmb:newmarks:guest': EPISODES_RECORD(0) });
await openRoute('/downloads');
t.ok('the episodes pass asked within 10 s, with no visit to New', await waitForSince(1, 10000));
t.ok('not in the first 2.5 s after the app opened', asked.since[0] && asked.since[0].at - openedAt >= 2500,
  asked.since[0] ? `${asked.since[0].at - openedAt} ms` : 'no request');
t.equal('it asked about every show and the artist, in one request', asked.since[0]?.ids.slice().sort(), [7101, 7102, 7103, 8001]);
await until(`${NEW_TAB}?.querySelector('span[aria-hidden].bg-bolt')?.textContent === '3'`, 10000);
t.equal('the music pass read the artist', asked.publisher, [PUB.url]);
t.equal('the New tab counts 2 episodes and 1 album', await badge(), '3');
t.equal('the tab\'s name carries the count', await tabName(), 'New, 3 new');
t.equal('the page is still /downloads', await js('location.pathname'), '/downloads');

// ---------------------------------------------------------------------------
console.log('\n2. A reload inside the throttle asks nothing');
// ---------------------------------------------------------------------------
{
  const before = { since: sinceCount(), publisher: asked.publisher.length };
  await openRoute('/downloads');
  await wait(6000);
  t.equal('no episodes request', sinceCount(), before.since);
  t.equal('no artist request', asked.publisher.length, before.publisher);
  t.equal('the number stays', await badge(), '3');
}

// ---------------------------------------------------------------------------
console.log('\n3. Back at the front, a due pass runs');
// ---------------------------------------------------------------------------
{
  const before = { since: sinceCount(), publisher: asked.publisher.length };
  await staleEpisodes();
  await js(`document.dispatchEvent(new Event('visibilitychange')), true`);
  t.ok('the episodes pass asked again', await waitForSince(before.since + 1, 8000));
  t.equal('the music pass, inside its hour, did not', asked.publisher.length, before.publisher);
}

// ---------------------------------------------------------------------------
console.log('\n4. The switch OFF: no number, no check on open');
// ---------------------------------------------------------------------------
{
  t.ok('the signed-out menu carries the switch', await openMenu());
  t.equal('it reads ON by default', await js(`${SWITCH}.getAttribute('aria-checked')`), 'true');
  t.ok('it is named "New count on the tab"', /New count on the tab/.test(await js(`${SWITCH}.textContent`)));
  t.equal('no bmb:new_badge_off key by default', await badgeKey(), null);
  t.equal('one tap turns it OFF', await flip(), 'false');
  t.ok('the menu stays open', await js(`!!${SWITCH}`));
  t.equal('the number goes at once', await badge(), null);
  t.equal('the tab is named "New"', await tabName(), 'New');
  t.equal('bmb:new_badge_off is "1"', await badgeKey(), '1');
  const before = sinceCount();
  await staleEpisodes();
  await openRoute('/downloads');
  await wait(6000);
  t.equal('a due pass does not run on open', sinceCount(), before);
  t.equal('after a reload, still no number', await badge(), null);
}

// ---------------------------------------------------------------------------
console.log('\n5. The switch ON again: the number and the check come back');
// ---------------------------------------------------------------------------
{
  const before = sinceCount();
  t.ok('the menu opens', await openMenu());
  t.equal('one tap turns it ON', await flip(), 'true');
  t.equal('the key is gone', await badgeKey(), null);
  t.equal('the number is back at once', await badge(), '3');
  t.ok('the due pass runs', await waitForSince(before + 1, 8000));
}

// ---------------------------------------------------------------------------
console.log('\n6. Offline: no pass until the browser is online');
// ---------------------------------------------------------------------------
{
  await staleEpisodes();
  await openRoute('/downloads');
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const before = sinceCount();
  await wait(6000);
  t.equal('no pass while offline', sinceCount(), before);
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  t.ok('back online, the due pass runs', await waitForSince(before + 1, 8000));
}

// ---------------------------------------------------------------------------
console.log('\n7. On New, the page and the app share ONE pass');
// ---------------------------------------------------------------------------
{
  await staleEpisodes();
  holdSince = true;
  const before = sinceCount();
  await openRoute('/new');
  // New's own check asks after 1.2 s and the app's after 3 s; the first answer
  // is held past both, so a second pass would have asked by now.
  t.ok('a pass asked', await waitForSince(before + 1, 8000));
  await wait(5000);
  t.equal('exactly one request while it was held', sinceCount() - before, 1);
  holdSince = false;
  for (const r of held.splice(0)) r();
  await until(`document.querySelectorAll('#fav-new-list li').length === 2`, 8000);
  t.equal('New lists what the one pass found', await js(`document.querySelectorAll('#fav-new-list li').length`), 2);
}

// ---------------------------------------------------------------------------
console.log('\n8. Phone: the menu row and the page fit');
// ---------------------------------------------------------------------------
{
  await openRoute('/downloads');
  t.ok('the menu opens', await openMenu());
  const box = await js(`(() => { const r = ${SWITCH}.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  t.ok('the row is at least 24 x 24', box.w >= 24 && box.h >= 24, JSON.stringify(box));
  t.equal('no horizontal overflow at 390px', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
}

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
