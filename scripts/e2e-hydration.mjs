// `npm run e2e:hydration`: a page is not drawn a second time because a script file came late
// (React #418; docs/ui.md, "The page in the layout sits in a keyed Fragment").
//
//   npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run e2e:hydration
//
// The bug, in the React that Next 15.5 has inside (19.3 repairs it): a host element whose CHILD is
// still on its way is begun a second time, and React does not move its place in the HTML back.
// So the element looks for itself among its own children, and the whole page is drawn again.
// It needs the file to come between two steps of React, a few ms, so a normal load shows it
// one time in 30, on a cold browser only.
//
//   1. Every page's data, with no browser: no host element has a child that waits for a script file.
//   2. In the browser: step k of React waits until the file of app/error.tsx is there, for k = 1 to
//      14. Without the Fragment two of the three pages at least are drawn twice, each run, at step 5 to 14.
//   3. No other reason for a second draw: each page with a full storage (signed in and not), in
//      another time zone and language, on a phone and on a computer.
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const lines = [];
const t = checker((l) => lines.push(l));

// --- 1. the data of each page ----------------------------------------------------------------
const PAGES = ['/', '/?podcast=e2e-no-show', '/admin', '/clips', '/demu', '/demu/about', '/downloads', '/favorites', '/listen', '/live',
  `/live/npub1${'q'.repeat(58)}`, '/music', '/music/artist?name=e2e', '/music/artists', '/music/for-you', '/music/most-favorited', '/music/saved',
  '/music/view', '/new', `/npub/npub1${'q'.repeat(58)}`, '/playlists', '/playlists/make', '/podcasts', '/podcasts/clips', '/podcasts/most-favorited',
  '/podcasts/recommended', '/podcasts/saved', '/podcasts/view', '/privacy', '/queue', '/stream/e2e', '/e2e-no-such-page'];

/** The rows of the page data: id -> the parsed model, and the ids of the script modules. */
function rowsOf(html) {
  const text = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1])).join('');
  const rows = new Map(); const modules = new Set(); const order = [];
  for (const m of text.matchAll(/^([0-9a-f]+):(I?)(.*)$/gm)) {
    if (m[2]) { modules.add(m[1]); continue; }
    try { rows.set(m[1], JSON.parse(m[3])); order.push(m[1]); } catch { /* a text row or a hint: it holds no element */ }
  }
  return { rows, modules, order };
}
const isElement = (v) => Array.isArray(v) && v[0] === '$';
/** The script module that `v` names outside a nested element: React holds back the nearest element. */
function waitsFor(v, modules) {
  if (typeof v === 'string') { const id = /^\$([0-9a-f]+)(?::|$)/.exec(v)?.[1]; return id && modules.has(id) ? id : null; }
  if (!v || typeof v !== 'object') return null;
  for (const x of Object.values(v)) { const hit = isElement(x) ? null : waitsFor(x, modules); if (hit) return hit; }
  return null;
}
/** Each child of a host element that is not ready when React comes to it. */
function heldChildren({ rows, modules, order }) {
  const found = [];
  const root = order.findIndex((id) => rows.get(id)?.[1] === 'html');
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    if (isElement(v) && typeof v[1] === 'string' && !v[1].startsWith('$')) {
      const kids = isElement(v[3]?.children) || !Array.isArray(v[3]?.children) ? [v[3]?.children] : v[3].children;
      for (const kid of kids) {
        const file = isElement(kid) ? waitsFor(kid[3], modules) : null;
        if (file) found.push(`<${v[1]} class="${v[3].className ?? ''}"> has a child that waits for module ${file}`);
        const late = typeof kid === 'string' ? /^\$L?([0-9a-f]+)$/.exec(kid)?.[1] : null;
        if (late && order.indexOf(late) > root) found.push(`<${v[1]} class="${v[3].className ?? ''}"> has a child in a later row (${late})`);
      }
    }
    for (const x of Object.values(v)) walk(x);
  };
  for (const v of rows.values()) walk(v);
  return found;
}
lines.push('\n1. The data of each page');
const read = await Promise.all(PAGES.map(async (p) => rowsOf(await (await fetch(`${APP}${p}`)).text())));
t.equal('each page was read, down to its <html>', PAGES.filter((_, i) => ![...read[i].rows.values()].some((v) => v?.[1] === 'html')), []);
t.equal('no host element has a child that comes late', PAGES.flatMap((p, i) => heldChildren(read[i]).map((x) => `${p}: ${x}`)), []);

// --- 2. the browser ---------------------------------------------------------------------------
lines.push('\n2. The file of app/error.tsx comes between two steps of React');
const FILE = /src="([^"]*\/chunks\/app\/error-[^"]+\.js)/.exec(await (await fetch(`${APP}/privacy`)).text())?.[1];
t.ok('the page names the file of app/error.tsx (a production build)', !!FILE);
/** React's scheduler posts each step through a MessageChannel, and ends a step after 5 ms by
 *  `performance.now`. Step `k` waits for the file, and until then the clock stands still, so
 *  the steps end at the same places in each run. */
const gate = (k) => `(() => { const Real = window.MessageChannel; let n = 0;
  const now = performance.now.bind(performance); performance.now = () => 1;
  const there = new Promise((r) => document.addEventListener('load', (e) => { if (e.target.src?.includes('/chunks/app/error-')) setTimeout(() => { performance.now = now; r(); }, 30); }, true));
  window.MessageChannel = function () { const c = new Real(); const post = c.port2.postMessage.bind(c.port2);
    c.port2.postMessage = (m) => { if (++n !== ${k}) return post(m); window.__held = true; there.then(() => post(m)); }; return c; }; })();`;
const browser = await launchChrome({ name: 'hydration', args: ['--disable-gpu'] });
const LIVE = `Object.keys(document.querySelector('footer a') ?? {}).some((x) => x.startsWith('__reactFiber'))`;
/** One load in `space`. `k` 0 holds nothing: it fills the cache, so that later only FILE is late. */
async function load(space, path, k) {
  const tab = await space.openTab(); const errors = []; let release = null;
  tab.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 90));
    if (m.method === 'Fetch.requestPaused') release = () => tab.send('Fetch.continueRequest', { requestId: m.params.requestId });
  });
  await tab.send('Runtime.enable'); await tab.send('Page.enable'); await tab.send('Network.enable');
  await tab.send('Network.setBypassServiceWorker', { bypass: true });
  if (k) await tab.send('Fetch.enable', { patterns: [{ urlPattern: `*${FILE.split('?')[0]}*` }] });
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW + (k ? gate(k) : '') });
  await tab.send('Page.navigate', { url: `${APP}${path}` });
  const held = k > 0 && await tab.until('!!window.__held', 2000, 50);
  for (let i = 0; k && i < 100 && !release; i++) await wait(50);
  await release?.();
  const ready = await tab.until(LIVE, 15000, 100);
  await wait(300);
  await tab.close();
  // Held means both: React reached the step, and the file really waited for it.
  return { held: held && !!release, ready, errors };
}
const STEPS = 14;
await Promise.all(['/downloads', '/podcasts', '/?podcast=e2e-no-show'].map(async (path) => {
  const space = await browser.openSpace(); const bad = []; const dead = []; const free = [];
  await load(space, path, 0);
  for (let k = 1; k <= STEPS; k++) {
    const r = await load(space, path, k);
    if (!r.ready) dead.push(k);
    if (!r.held) free.push(k);
    if (r.errors.length) bad.push(`step ${k}: ${r.errors.join(' | ')}`);
  }
  await space.close().catch(() => {});
  t.equal(`${path}: each of ${STEPS} steps waited for the file`, free, []);
  t.equal(`${path}: the page became live each time`, dead, []);
  t.equal(`${path}: ...and was drawn once`, bad, []);
}));

// --- 3. what a first render could read from this browser ---------------------------------------
lines.push('\n3. Each page with a full storage, in Tokyo, in German');
const G = (n) => `e2e41800-0000-4000-8000-00000000000${n}`;
const DAY = 86400; const NOW = Math.floor(Date.now() / 1000);
const show = (n, medium) => ({ podcastGuid: G(n), id: 990410 + n, title: `Hydration show ${n}`, author: 'e2e', image: '', medium, url: `https://feeds.example.invalid/h${n}.xml`, addedAt: (NOW - n * DAY) * 1000 });
const SHOWS = [show(1, 'podcast'), show(2, 'music'), show(3, 'musicL'), show(4, 'video')];
const episode = (n) => ({ id: 990500 + n, guid: `hydration-item-${n}`, podcastGuid: SHOWS[n - 1].podcastGuid, feedId: SHOWS[n - 1].id, title: `Hydration item ${n}`, datePublished: NOW - n * DAY,
  duration: 1800, enclosureUrl: `https://media.example.invalid/${n}.mp3`, enclosureType: 'audio/mpeg' });
const pair = (n) => ({ episode: episode(n), podcast: SHOWS[n - 1] });
const pk = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const npub = 'npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d';
const storageOf = (who) => ({
  'bmb:theme': 'light', 'bmb:volume': '0.4', 'bmb:playback_rate': '1.5', 'bmb:stream_on': '1', 'bmb:stream_rate': '10', 'bmb:spam_fold': '1', 'bmb:gif_motion': '1',
  'bmb:rail_pref': 'nwc', 'bmb:webln_picked': 'balance', 'bmb:boost_default': '777', 'bmb:relays': ['ws://127.0.0.1:9'],
  [`bmb:favorites:${who}`]: Object.fromEntries(SHOWS.map((x) => [x.podcastGuid, x])),
  [`bmb:favepisodes:${who}`]: Object.fromEntries([1, 2].map((n) => [`hydration-item-${n}`, { ...episode(n), itemGuid: `hydration-item-${n}`, feedGuid: G(n), addedAt: (NOW - DAY) * 1000 }])),
  [`bmb:listen_queue:${who}`]: [pair(1), pair(2), pair(4)], 'bmb:now_playing': pair(1),
  'bmb:play_history': [{ ...pair(2), at: (NOW - 3600) * 1000 }, { ...pair(1), at: (NOW - DAY) * 1000 }],
  'bmb:resume': { 'hydration-item-1': { t: 600, d: 1800, at: NOW * 1000 } }, 'bmb:played': { 'hydration-item-2': NOW * 1000 },
  [`bmb:newmarks:${who}`]: { checkedAt: NOW * 1000, marks: { [G(1)]: NOW - 9 * DAY }, rows: [{ ...episode(1), podcast: SHOWS[0] }], uncovered: 0, failed: 0 },
  [`bmb:wallet_balance:${who}`]: { rail: 'nwc', balance: 1234567, ts: NOW * 1000, limited: false }, 'bmb:nwc_id': 'e'.repeat(64),
  'bmb:fav_view': { tab: 'shows', sort: 'title', split: 'feeds' }, 'bmb:fav_collapsed': ['show:podcast'], 'bmb:sect_collapsed': ['npub:sent'],
  ...(who === 'guest' ? {} : { 'bmb:npub': npub, 'bmb:signer': 'nip07', [`bmb:fav_privacy:${who}`]: 'off', [`bmb:profile4:${pk}`]: { name: 'e2e', picture: '' } }),
});
const jobs = [['guest', 390], ['guest', 1280], [npub, 390], [npub, 1280]].flatMap(([who, width]) => PAGES.filter((p) => p !== '/e2e-no-such-page').map((path) => ({ who, width, path })));
const drawnTwice = []; const notLive = []; let visits = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  const space = await browser.openSpace(); const tab = await space.openTab(); let seen = [];
  tab.on((m) => { if (m.method === 'Runtime.exceptionThrown') seen.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 110)); });
  await tab.send('Runtime.enable'); await tab.send('Page.enable'); await tab.send('Network.enable');
  await tab.send('Network.setBypassServiceWorker', { bypass: true });
  await tab.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
  await tab.send('Emulation.setLocaleOverride', { locale: 'de-DE' });
  let seed = null;
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    seen = []; visits++;
    if (seed) await tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed });
    seed = (await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.protocol !== 'about:') { localStorage.clear(); ${SEEN_WHATS_NEW}
      window.nostr = { getPublicKey: async () => '${pk}', signEvent: async () => { throw new Error('e2e: nothing is signed here'); } };
      for (const [k, v] of Object.entries(${JSON.stringify(storageOf(j.who))})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); }` })).result.identifier;
    await tab.send('Emulation.setDeviceMetricsOverride', { width: j.width, height: 844, deviceScaleFactor: 1, mobile: j.width < 700 });
    await tab.send('Page.navigate', { url: 'about:blank' }); await tab.send('Page.navigate', { url: `${APP}${j.path}` });
    const name = `${j.path} (${j.who === 'guest' ? 'signed out' : 'signed in'}, ${j.width})`;
    // The admin dashboard has no footer; there the wrapper of the player tells it.
    if (!await tab.until(`location.href !== 'about:blank' && Object.keys(document.querySelector('[data-listener-chrome]') ?? {}).some((x) => x.startsWith('__reactFiber'))`, 15000, 100)) notLive.push(name);
    // Not `data-theme`: a page that a build switches off answers 404, and Next's shell for it runs no theme script.
    if (await tab.js(`localStorage.getItem('bmb:theme')`) !== 'light') notLive.push(`${name}: the storage was not there`);
    await wait(250);
    for (const e of seen.filter((x) => /React error #4(18|23|25)/.test(x))) drawnTwice.push(`${name}: ${e}`);
  }
  await tab.close(); await space.close().catch(() => {});
}));
t.equal(`each of ${visits} visits became live, with the storage`, notLive, []);
t.equal('no page was drawn twice', drawnTwice, []);
await browser.close();
console.log(lines.join('\n'));
console.log(t.fails ? `\n${t.fails} hydration check(s) FAILED.` : '\nAll hydration checks passed.');
await exit(t.fails ? 1 : 0);
