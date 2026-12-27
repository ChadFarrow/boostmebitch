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
//   7b. The app's pass is running when the reader TAPS New (a client-side
//      navigation, so the module state survives): New shows that pass as
//      checking, starts no second one, and paints what it finds.
//   8. 390px phone: the menu row is at least 24 px tall, no overflow.
//   9. SIGNED IN, against a local relay and a CDP signer: no pass while the
//      relay read is held, none while Podcast Index is still resolving a
//      favorite this device had not cached (the batch is held past the 3 s
//      settle), then ONE pass that asks about every show — WHILE the saved
//      tracks are still resolving (their requests are held: no pass reads a
//      track, and on a library of 232 tracks that half held the check until a
//      tap on New ran it, Chad 2026-12-05); the account menu carries the switch
//      at 390px.
//  10. SIGN-IN AFTER THE APP OPENED, through the menu, at 1280 and at 390: no
//      pass before it (nothing to ask), then the pass runs and the tab shows
//      the number with no tap on New.
//  11. Signed in with an EMPTY list: no pass, no number, no error.
//  12. A signed-in reload inside the throttle asks nothing, and the number stays.
//
// Sections 1-8 are signed out: favorites live in `bmb:favorites:guest`.
// `/api/new-episodes`, `/api/publisher`, `/api/by-guid*` and
// `/api/episode-by-guid*` are answered here. Chrome resolves no host but this
// machine, so no relay socket the page opens can leave it; section 9's relay
// is `scripts/local-relay.mjs` on 127.0.0.1, behind a front that can hold its
// answers, and its key is generated per run.
//
// NOT DRIVEN: a real phone resumed from the background (the event is
// dispatched); Amber or a bunker (the CDP signer is NIP-07); a real library's
// Podcast Index timing (every answer here is a fixture).

import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { REST_MS } from './page-clock.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { WebSocket, WebSocketServer } from 'ws';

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
// What the episodes pass finds: one new episode on each of these feeds — the
// first two signed-out shows, and the first and third signed-in ones.
const NEW_ON = [7101, 7102, 7201, 7203];
const newEpisodesFor = (ids) => NEW_ON.filter((id) => ids.includes(id)).map((id, n) => ({
  id: id * 100 + 1, guid: `open-ep-${id}`, feedId: id, title: `New episode on ${id}`,
  datePublished: nowSec() - 3600 * (n + 1), duration: 1800,
  enclosureUrl: `https://media.example.invalid/open-${id}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: 1000,
}));
const FAVS = JSON.stringify(Object.fromEntries([...SHOWS, PUB].map((f) => [f.podcastGuid, f])));
// Every show already looked at two days ago, so a pass asks `since` and does
// not take a first look.
const marks = () => Object.fromEntries([...SHOWS, PUB].map((f) => [f.podcastGuid, nowSec() - 2 * DAY]));
const EPISODES_RECORD = (checkedAt) => JSON.stringify({ checkedAt, marks: marks(), seeded: marks(), rows: [] });

// ---- the browser ----------------------------------------------------------
const { page } = await launchChrome({
  name: 'newopen',
  // Only the waits in which NOTHING may be asked skip. When a pass starts is measured on the real clock.
  clock: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
/** `ms` of the page's time, then REST_MS of real time for what a skip does not wait for. */
const pause = async (ms) => { await page.skip(ms, { rate: 10 }); await wait(REST_MS); };
const { send, js, until } = page;
const t = checker();
const pageErrors = [];
const asked = { since: [], publisher: [], latest: [], latestAt: [], batch: [], tracks: [] };
let holdSince = false;
const held = [];
// Section 9: the Podcast Index batch that resolves the show this device has not
// cached, held past the app's 3 s settle.
let holdBatch = false;
const heldBatch = [];
// Section 9: the saved TRACKS' resolution, held. Neither pass reads a track.
let holdTracks = false;
const heldTracks = [];
// Sections 10-12: shows on a FRESH device (no marks), which get a first look
// (`?latest=1`) — one new episode on each.
const FRESH_ON = [7301, 7302, 7303, 7401, 7402, 7403];
const KNOWN = {}; // podcastGuid -> the Podcast record `/api/by-guid*` answers with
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
      asked.latestAt.push(Date.now());
      const episodes = ids.includes(ALBUM.id)
        ? [{ id: 91010, feedId: ALBUM.id, title: 'newest of 9101', enclosureUrl: '', datePublished: nowSec() - 10 * DAY }]
        : FRESH_ON.filter((id) => ids.includes(id)).map((id, n) => ({
          id: id * 100 + 1, guid: `fresh-ep-${id}`, feedId: id, title: `Latest on ${id}`,
          datePublished: nowSec() - 3600 * (n + 1), duration: 1800,
          enclosureUrl: `https://media.example.invalid/fresh-${id}.mp3`, enclosureType: 'audio/mpeg', enclosureLength: 1000,
        }));
      await fulfillJson(requestId, { episodes, covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/new-episodes') {
      const ids = (q.get('feeds') ?? '').split(',').map(Number).filter(Boolean);
      asked.since.push({ at: Date.now(), ids });
      if (holdSince) await new Promise((resolve) => held.push(resolve));
      await fulfillJson(requestId, { episodes: newEpisodesFor(ids), covered: ids, truncated: false });
      return;
    }
    if (u.pathname === '/api/by-guid/batch') {
      const fromBody = request.postData ? (JSON.parse(request.postData).guids ?? []) : [];
      const guids = [...(q.get('guids') ?? '').split(',').filter(Boolean), ...fromBody];
      asked.batch.push(...guids);
      if (holdBatch && guids.some((g) => KNOWN[g])) await new Promise((resolve) => heldBatch.push(resolve));
      await fulfillJson(requestId, { podcasts: Object.fromEntries(guids.map((g) => [g, KNOWN[g] ?? null])) });
      return;
    }
    if (u.pathname === '/api/by-guid') {
      const p = KNOWN[q.get('guid') ?? ''];
      await fulfillJson(requestId, p ?? { error: 'not found' }, p ? 200 : 404);
      return;
    }
    if (u.pathname.startsWith('/api/episode-by-guid')) {
      asked.tracks.push(u.pathname);
      if (holdTracks) await new Promise((resolve) => heldTracks.push(resolve));
      await fulfillJson(requestId, { error: 'not found' }, 404);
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
  await send('Page.navigate', { url: `${APP}/robots.txt` }); // no app code: nothing writes after the seed
  await until('document.readyState === "complete"');
  await js(`(() => { ${clear ? 'localStorage.clear();' : ''} const s = ${JSON.stringify(entries)};
    for (const k in s) { if (s[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, s[k]); } return true; })()`);
}
let openedAt = 0;
async function openRoute(path) {
  openedAt = Date.now();
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
  await until(`!!document.querySelector('nav[aria-label="Main"] a[href="/podcasts"]')`, 30000);
}
// Layout B (2026-12-08) split the New tab: Podcasts counts the episodes, Music
// the albums. NEW_TAB is Podcasts (the tab a tap opens the episode list from);
// `badge()` is the two numbers added up, or null when neither tab has one, so
// "2 episodes and 1 album" still reads '3'; `tabName()` names both tabs.
const NEW_TAB = `document.querySelector('nav[aria-label="Main"] a[href="/podcasts"]')`;
const BOTH = `(() => { const n = ['/music', '/podcasts'].map((h) => document.querySelector('nav[aria-label="Main"] a[href="' + h + '"] span[aria-hidden].bg-bolt')?.textContent).filter(Boolean).map(Number); return n.length ? String(n.reduce((a, b) => a + b, 0)) : null; })()`;
const badge = () => js(BOTH);
// The tab's accessible name: its text without the aria-hidden badge.
const tabName = () => js(`['/music', '/podcasts'].map((h) => { const a = document.querySelector('nav[aria-label="Main"] a[href="' + h + '"]').cloneNode(true);
  a.querySelectorAll('[aria-hidden]').forEach((n) => n.remove());
  return a.textContent.replace(/\\s+/g, ' ').trim(); }).join(' | ')`);
const MARKS = `JSON.parse(localStorage.getItem('bmb:newmarks:guest') ?? '{}')`;
/** Make the next pass due. A pass that has only ASKED writes its `checkedAt` when its answer lands, and
 *  then nothing is due again: wait for that write first. */
const staleEpisodes = async () => {
  await until(`${MARKS}.checkedAt > 0`, 5000);
  return js(`(() => { const r = ${MARKS}; r.checkedAt = 0; localStorage.setItem('bmb:newmarks:guest', JSON.stringify(r)); return true; })()`);
};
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
await until(`${BOTH} === '3'`, 10000);
t.equal('the music pass read the artist', asked.publisher, [PUB.url]);
t.equal('the two tabs count 2 episodes and 1 album', await badge(), '3');
t.equal('each tab\'s name carries its count', await tabName(), 'Music, 1 new | Podcasts, 2 new');
t.equal('the page is still /downloads', await js('location.pathname'), '/downloads');

// ---------------------------------------------------------------------------
console.log('\n2. A reload inside the throttle asks nothing');
// ---------------------------------------------------------------------------
{
  const before = { since: sinceCount(), publisher: asked.publisher.length };
  await openRoute('/downloads');
  await pause(6000);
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
  // Layout B has no New tab: the line names the two pages that still check.
  t.ok('its line names the pages that still check, not a New tab',
    /no check until you open a Following page/.test(await js(`${SWITCH}.textContent`)), await js(`${SWITCH}.textContent`));
  t.equal('the number goes at once', await badge(), null);
  t.equal('the tabs are named plainly', await tabName(), 'Music | Podcasts');
  t.equal('bmb:new_badge_off is "1"', await badgeKey(), '1');
  const before = sinceCount();
  await staleEpisodes();
  await openRoute('/downloads');
  await pause(6000);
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
  await pause(6000);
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
  await openRoute('/podcasts');
  // New's own check asks after 1.2 s and the app's after 3 s; the first answer
  // is held past both, so a second pass would have asked by now.
  t.ok('a pass asked', await waitForSince(before + 1, 8000));
  await pause(5000);
  t.equal('exactly one request while it was held', sinceCount() - before, 1);
  holdSince = false;
  for (const r of held.splice(0)) r();
  await until(`document.querySelectorAll('#fav-new-list li').length === 2`, 8000);
  t.equal('New lists what the one pass found', await js(`document.querySelectorAll('#fav-new-list li').length`), 2);
}

// ---------------------------------------------------------------------------
console.log('\n7b. The app\'s pass is running when the reader taps New');
// ---------------------------------------------------------------------------
{
  await staleEpisodes();
  holdSince = true;
  const before = sinceCount();
  await openRoute('/downloads');
  t.ok('the app\'s pass asked, on /downloads', await waitForSince(before + 1, 8000));
  // A TAP, not Page.navigate: a reload is a new page with new module state,
  // and the case under test is a section mounting while the pass runs.
  await js(`${NEW_TAB}.click(), true`);
  t.ok('the tap opened Podcasts without a reload', await until(`location.pathname === '/podcasts'`, 8000));
  const NEW_TEXT = `(document.querySelector('main') ?? document.body).innerText`;
  t.ok('New shows the running pass as checking', await until(`/checking/i.test(${NEW_TEXT})`, 5000));
  await pause(5000);
  t.equal('New started no second pass', sinceCount() - before, 1);
  holdSince = false;
  for (const r of held.splice(0)) r();
  t.ok('when the answer lands, the checking line goes', await until(`!/checking/i.test(${NEW_TEXT})`, 8000));
  t.equal('New lists what the pass found', await js(`document.querySelectorAll('#fav-new-list li').length`), 2);
  // Rows a pass lands while New is open are rows the reader is looking at:
  // the number stays off (Chad, 2026-12-07: "When I click the new tab can the
  // notification clear?"), and the half label still counts them.
  // Only Podcasts: the album the earlier sections found is still unseen on
  // Music, and opening Podcasts must leave that number (layout B).
  t.equal('the Podcasts tab shows no number over rows the page is showing',
    await js(`${NEW_TAB}?.querySelector('span[aria-hidden].bg-bolt')?.textContent ?? null`), null);
  t.equal('the page lists them both', await js(`document.querySelectorAll('#fav-new-list li').length`), 2);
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

// ---------------------------------------------------------------------------
// The signed-in harness (sections 9-12): a local relay behind a front that can
// hold its answers, and a NIP-07 signer over a CDP binding, as e2e:favorites
// does. Each section signs with a throwaway account of its own (`signer`).
// ---------------------------------------------------------------------------
const relay = createRelay({ port: 0, log: null });
const relayUrl = `ws://127.0.0.1:${await relay.ready}`;
let holdRelay = false;
const relayHeld = [];
const front = new WebSocketServer({ host: '127.0.0.1', port: 0 });
front.on('connection', (client) => {
  const up = new WebSocket(relayUrl);
  const queue = [];
  up.on('open', () => { for (const m of queue.splice(0)) up.send(m); });
  client.on('message', (m) => { const s = m.toString(); if (up.readyState === 1) up.send(s); else queue.push(s); });
  up.on('message', (m) => {
    const s = m.toString();
    const deliver = () => { if (client.readyState === 1) client.send(s); };
    if (holdRelay) relayHeld.push(deliver); else deliver();
  });
  client.on('close', () => up.close());
  up.on('close', () => client.close());
  client.on('error', () => {});
  up.on('error', () => {});
});
await new Promise((resolve, reject) => { front.once('listening', resolve); front.once('error', reject); });
const frontUrl = `ws://127.0.0.1:${front.address().port}`;

const account = () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk) };
};
/** `who`'s kind:10333 on the local relay, holding these `i` tags. */
const publishList = (who, iTags) => new Promise((resolve, reject) => {
  const ws = new WebSocket(relayUrl);
  const kinds = [...new Set(iTags.map((t) => (t[t.length - 1].startsWith('podcast:item:guid:') ? 'podcast:item:guid' : 'podcast:guid')))];
  const list = finalizeEvent({
    kind: 10333, created_at: nowSec() - 600, content: '',
    tags: [['alt', 'PC 2.0 Favorites'], ['visibility', 'public'], ['medium', 'podcast'],
      ...iTags, ...kinds.map((k) => ['k', k])],
  }, who.sk);
  ws.on('open', () => ws.send(JSON.stringify(['EVENT', list])));
  ws.on('message', (m) => { const d = JSON.parse(m.toString()); if (d[0] !== 'OK') return; ws.close(); if (d[2]) resolve(); else reject(new Error(d[3])); });
  ws.on('error', reject);
});

let signer = null;
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  let out = null, err = null;
  if (!signer) err = 'no account in this test';
  else if (fn === 'getPublicKey') out = signer.pk;
  else if (fn === 'signEvent') out = finalizeEvent(args[0], signer.sk);
  else err = `no ${fn} in this test`;
  await js(`window.__bmbResolve(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`);
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => {
    const rid = 'r' + (++n); waiting.set(rid, { resolve, reject });
    window.bmbSigner(JSON.stringify({ rid, fn, args }));
  });
  window.nostr = { getPublicKey: () => call('getPublicKey'), signEvent: (e) => call('signEvent', e) };
})();` });

const SIGNED_IN_BADGE = (n) => `${BOTH} === '${n}'`;
const openAccount = () => js(`(async () => {
  if (${SWITCH}) return true;
  const b = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account/.test(b.getAttribute('aria-label') || ''));
  if (!b) return false;
  b.click();
  await new Promise((r) => setTimeout(r, 400));
  return !!${SWITCH};
})()`);

// ---------------------------------------------------------------------------
console.log('\n9. Signed in: no pass until the shows are read AND resolved, then one — with the tracks still resolving');
// ---------------------------------------------------------------------------
{
  const me = account();
  signer = me;
  // Real-looking feed guids: the list parser wants a UUID after `podcast:guid:`.
  const S = [1, 2, 3].map((n) => `5e0e0000-0000-4000-8000-00000000000${n}`);
  const show = (n) => ({
    id: 7200 + n, podcastGuid: S[n - 1], title: `Signed-in Show ${n}`, author: 'e2e',
    url: `https://feeds.example.invalid/si-${n}.xml`, medium: 'podcast', image: '',
  });
  KNOWN[S[2]] = show(3);
  // Three saved TRACKS of show 1. No pass reads a track, so the check must not
  // wait for them: their resolution is held through the whole pass.
  const TRACKS = [1, 2, 3].map((n) => `7a0e0000-0000-4000-8000-00000000000${n}`);
  await publishList(me, [
    ...S.map((g) => ['i', `podcast:guid:${g}`]),
    ...TRACKS.map((x) => ['i', `podcast:guid:${S[0]}`, `podcast:item:guid:${x}`]),
  ]);

  // This device has cached shows 1 and 2 (with their Podcast Index ids), not 3.
  const cachedShows = Object.fromEntries([1, 2].map((n) => [S[n - 1], { ...show(n), addedAt: 1700000000000 + n }]));
  const siMarks = Object.fromEntries(S.map((g) => [g, nowSec() - 2 * DAY]));
  await seed({
    'bmb:relays': JSON.stringify([frontUrl]),
    'bmb:npub': me.npub,
    'bmb:signer': 'nip07',
    [`bmb:favorites:${me.npub}`]: JSON.stringify(cachedShows),
    [`bmb:newmarks:${me.npub}`]: JSON.stringify({ checkedAt: 0, marks: siMarks, seeded: siMarks, rows: [] }),
  });
  holdRelay = true;
  holdBatch = true;
  holdTracks = true;
  const before = sinceCount();
  const tracksBefore = asked.tracks.length;
  await openRoute('/downloads');
  await pause(3200);
  t.equal('no pass while the relay read is held', sinceCount(), before);
  holdRelay = false;
  for (const deliver of relayHeld.splice(0)) deliver();
  const batchAsked = async () => {
    const end = Date.now() + 10000;
    while (!asked.batch.includes(S[2]) && Date.now() < end) await wait(100);
    return asked.batch.includes(S[2]);
  };
  t.ok('the read landed, and Podcast Index was asked about the uncached show', await batchAsked());
  await pause(6000);
  t.equal('no pass on the two shows resolved so far (6 s past the read)', sinceCount(), before);
  holdBatch = false;
  const releasedAt = Date.now();
  for (const r of heldBatch.splice(0)) r();
  t.ok('once the shows resolve, the pass runs', await waitForSince(before + 1, 10000));
  // The app opened 9 s ago: the shows landing does not start a new 3 s wait.
  t.ok('at once — not 3 s later', asked.since[before] && asked.since[before].at - releasedAt < 1500,
    asked.since[before] ? `${asked.since[before].at - releasedAt} ms after the shows resolved` : 'no request');
  t.ok('while the saved tracks are still resolving (their request is held)',
    heldTracks.length > 0 && asked.tracks.length > tracksBefore,
    `${heldTracks.length} held, ${asked.tracks.length - tracksBefore} asked`);
  t.equal('it asks about all three shows', asked.since[before]?.ids.slice().sort(), [7201, 7202, 7203]);
  holdTracks = false;
  for (const r of heldTracks.splice(0)) r();
  await pause(4000);
  t.equal('exactly one pass, also after the tracks resolve', sinceCount() - before, 1);
  t.ok('the tab counts the 2 new episodes', await until(SIGNED_IN_BADGE(2), 8000));

  t.ok('the account menu carries the switch at 390px', await openAccount());
  const box = await js(`(() => { const r = ${SWITCH}.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
  t.ok('its row is at least 24 x 24', box.w >= 24 && box.h >= 24, JSON.stringify(box));
  t.equal('one tap turns it OFF', await flip(), 'false');
  t.equal('the number goes', await badge(), null);
  t.equal('one tap turns it ON', await flip(), 'true');
  t.equal('the number is back', await badge(), '2');
}

// ---------------------------------------------------------------------------
console.log('\n10. Sign-in after the app opened: the pass runs, and the tab shows the number with no tap on New');
// ---------------------------------------------------------------------------
const signInMenu = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent.trim().startsWith('Sign in'))`;
const nostrRow = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Sign in with Nostr'))`;
const extensionRow = `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Browser Extension'))`;
const press = async (expr) => {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await js(`(() => { const b = ${expr}; if (!b) return false; b.click(); return true; })()`)) return true;
    await wait(100);
  }
  return false;
};
let afterSignIn = null; // the 390px account, reloaded in section 11
for (const [w, h, mobile, base] of [[1280, 900, false, 7300], [390, 844, true, 7400]]) {
  console.log(`  at ${w}px`);
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 3 : 1, mobile });
  const me = account();
  signer = me;
  const ids = [1, 2, 3].map((n) => base + n);
  // A device that never saw this account: no cache, no marks, so the pass is
  // the first look (`?latest=1`), one request.
  const G = ids.map((id) => `5e0e${id}-0000-4000-8000-000000000001`);
  ids.forEach((id, i) => {
    KNOWN[G[i]] = {
      id, podcastGuid: G[i], title: `Fresh Show ${id}`, author: 'e2e',
      url: `https://feeds.example.invalid/fresh-${id}.xml`, medium: 'podcast', image: '',
    };
  });
  await publishList(me, G.map((g) => ['i', `podcast:guid:${g}`]));
  await seed({ 'bmb:relays': JSON.stringify([frontUrl]) });
  const latestBefore = asked.latest.length;
  const sinceBefore = sinceCount();
  await openRoute('/downloads');
  await pause(4000);
  t.equal('signed out with nothing saved: no pass', [asked.latest.length, sinceCount()], [latestBefore, sinceBefore]);
  t.ok('the menu signs in with the extension',
    (await press(signInMenu)) && (await press(nostrRow)) && (await press(extensionRow)));
  const pressedAt = Date.now();
  const latestAtBefore = asked.latestAt.length;
  t.ok('signed in', await until(`localStorage.getItem('bmb:npub') === ${JSON.stringify(me.npub)}`, 15000));
  const asksAll = async () => {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const got = asked.latest.slice(latestBefore);
      if (ids.every((id) => got.includes(id))) return true;
      await wait(100);
    }
    return false;
  };
  t.ok('the pass asks about the account\'s three shows, with no visit to New', await asksAll());
  // The 3 s count from the SIGN-IN, not from when the app opened 4 s before
  // it: a new account is a new start, and its first requests go first.
  const firstAt = asked.latestAt[latestAtBefore];
  t.ok('not in the first 2.5 s after the sign-in', firstAt && firstAt - pressedAt >= 2500,
    firstAt ? `${firstAt - pressedAt} ms` : 'no request');
  t.ok('and within 6 s of it', firstAt && firstAt - pressedAt < 6000, firstAt ? `${firstAt - pressedAt} ms` : 'no request');
  t.ok('the tab shows the 3 new episodes with no tap', await until(SIGNED_IN_BADGE(3), 8000));
  t.equal('the page is still /downloads', await js('location.pathname'), '/downloads');
  t.equal('the tab\'s name carries the count', await tabName(), 'Music | Podcasts, 3 new');
  const overflow = await js('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  t.equal('no horizontal overflow', overflow, 0);
  afterSignIn = me;
}

// ---------------------------------------------------------------------------
console.log('\n11. A signed-in reload inside the throttle asks nothing, and the number stays');
// ---------------------------------------------------------------------------
{
  signer = afterSignIn;
  const before = [asked.latest.length, sinceCount()];
  await openRoute('/downloads');
  t.ok('the number is back after the reload', await until(SIGNED_IN_BADGE(3), 10000));
  await pause(7000);
  t.equal('no request', [asked.latest.length, sinceCount()], before);
  t.equal('the number stays', await badge(), '3');
}

// ---------------------------------------------------------------------------
console.log('\n12. Signed in with an empty list: no pass, no number, no error');
// ---------------------------------------------------------------------------
{
  const me = account();
  signer = me;
  await publishList(me, []);
  await seed({ 'bmb:relays': JSON.stringify([frontUrl]), 'bmb:npub': me.npub, 'bmb:signer': 'nip07' });
  const before = [asked.latest.length, sinceCount(), asked.publisher.length];
  await openRoute('/downloads');
  await pause(7000);
  t.equal('no pass', [asked.latest.length, sinceCount(), asked.publisher.length], before);
  t.equal('no number on the tab', await badge(), null);
  t.equal('the tabs are named plainly', await tabName(), 'Music | Podcasts');
}

front.close();
relay.close();

t.equal('no uncaught page errors', pageErrors, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
