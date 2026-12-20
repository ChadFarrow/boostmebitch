// What the Nostr layer COSTS a page load and a few minutes of use, measured in
// the test Chrome against one local relay. It asserts nothing: it prints numbers.
//
//   npm run e2e:server -- start -p 4031          # after `npm run build`, in another terminal
//   APP_URL=http://127.0.0.1:4031 node scripts/e2e-nostr-perf.mjs --as=new
//   APP_URL=http://127.0.0.1:4031 node scripts/e2e-nostr-perf.mjs --as=heavy --minutes=3
//
// `--as=new`   nobody signed in.
// `--as=heavy` a throwaway account with a profile, a NIP-65 list, 200 favorite shows and
//              200 favorite items (kind:10333), 150 muted people and 20 muted words
//              (kind:10000), 300 follows (kind:3), 6 playlists (kind:30333) and a
//              settings backup (kind:30078), signed in through a NIP-07 stand-in that
//              counts every call.
// `--json=<file>` also writes the raw numbers.
//
// THE RELAY. The app is NOT pointed at a relay with `bmb:relays`: it reads and writes its
// real DEFAULT_RELAYS and PROFILE_RELAYS, and the page fence (`launchChrome`'s
// `outsideRelay`) sends each of those sockets to the one relay here. So a filter the app
// fans out to five relays reaches this relay five times, which is the cost on the wire.
// The relay answers every REQ at once and caps it at `limit`, as a real one does; a
// public relay is slower, so a time here is a floor, never the phone's number.
//
// WHAT IS COUNTED, IN THE PAGE. A WebSocket wrapper installed after the fence sees the
// URL the app asked for and every frame: sockets opened, REQ (its filters), CLOSE,
// EVENT and EOSE back. A subscription is open from its REQ to its CLOSE or its socket's
// close. "Duplicate" means the same filters sent again to the same relay URL.

import { createRelay } from './local-relay.mjs';
import { exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { writeFileSync } from 'node:fs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';

const arg = (name, dflt) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? dflt;
const AS = arg('as', 'new');
const MINUTES = Number(arg('minutes', '3'));
const JSON_OUT = arg('json', null);
// `--pages=/favorites,/playlists`: instead of the tour, one cold load of each page, counted
// for `--each` seconds. `@me` in a path is the account's npub.
const PAGES = arg('pages', null);
const EACH = Number(arg('each', '15'));
if (!['new', 'heavy'].includes(AS)) { console.error('--as=new or --as=heavy'); process.exit(2); }

const APP = localAppUrl('http://127.0.0.1:4031');
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run e2e:server -- start -p 4031\`.`);

// ---- seed ---------------------------------------------------------------------
const relay = createRelay({ port: 0, log: null, capAt: 500 });
const PORT = await relay.ready;
const RELAY_URL = `ws://127.0.0.1:${PORT}/`;
const now = Math.floor(Date.now() / 1000);
const put = (e) => relay.events.set(e.id, e);
const hex = (n) => [...Array(n)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
const key = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };

// The global feed: 120 podcast notes from 40 authors, each with a profile.
const authors = [...Array(40)].map(key);
const shows = [...Array(30)].map(uuid);
for (const [i, a] of authors.entries()) {
  put(finalizeEvent({ kind: 0, created_at: now - 86400, tags: [], content: JSON.stringify({ name: `author${i}` }) }, a.sk));
}
for (let i = 0; i < 120; i++) {
  const a = authors[i % authors.length];
  const show = shows[i % shows.length];
  put(finalizeEvent({
    kind: 1, created_at: now - i * 600,
    tags: [['i', `podcast:guid:${show}`], ['k', 'podcast:guid'], ['i', `podcast:item:guid:${uuid()}`], ['k', 'podcast:item:guid']],
    content: `A note about an episode, number ${i}.`,
  }, a.sk));
}

// One live stream with a chat, for `/stream/@stream`.
const host = key();
const streamEv = finalizeEvent({
  kind: 30311, created_at: now - 600, content: '',
  tags: [['d', 'perf-live'], ['title', 'A live show'], ['status', 'live'], ['streaming', 'https://stream.example.test/live.m3u8'], ['starts', String(now - 1800)]],
}, host.sk);
put(streamEv);
put(finalizeEvent({ kind: 0, created_at: now - 86400, tags: [], content: JSON.stringify({ name: 'live-host' }) }, host.sk));
for (let i = 0; i < 60; i++) {
  put(finalizeEvent({ kind: 1311, created_at: now - 600 + i * 10, tags: [['a', `30311:${host.pk}:perf-live`]], content: `chat line ${i}` }, authors[i % authors.length].sk));
}
const streamNaddr = nip19.naddrEncode({ kind: 30311, pubkey: host.pk, identifier: 'perf-live' });

const me = key();
const npub = nip19.npubEncode(me.pk);
const convo = nip44.v2.utils.getConversationKey(me.sk, me.pk);
if (AS === 'heavy') {
  put(finalizeEvent({ kind: 0, created_at: now - 3600, tags: [], content: JSON.stringify({ name: 'heavy-test-user' }) }, me.sk));
  put(finalizeEvent({
    kind: 10002, created_at: now - 3600, content: '',
    tags: ['wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.fountain.fm', 'wss://relay.example-outbox.test'].map((r) => ['r', r]),
  }, me.sk));
  const favTags = [];
  for (let i = 0; i < 200; i++) favTags.push(['i', `podcast:guid:${uuid()}`]);
  for (let i = 0; i < 200; i++) favTags.push(['i', `podcast:guid:${uuid()}`, `podcast:item:guid:${uuid()}`]);
  favTags.push(['k', 'podcast:guid'], ['k', 'podcast:item:guid']);
  put(finalizeEvent({ kind: 10333, created_at: now - 3600, tags: favTags, content: '' }, me.sk));
  const muteTags = [...Array(150)].map(() => ['p', hex(64)]);
  for (let i = 0; i < 20; i++) muteTags.push(['word', `mutedword${i}`]);
  put(finalizeEvent({ kind: 10000, created_at: now - 3600, tags: muteTags, content: '' }, me.sk));
  put(finalizeEvent({ kind: 3, created_at: now - 3600, tags: [...Array(300)].map(() => ['p', hex(64)]), content: '' }, me.sk));
  for (let p = 0; p < 6; p++) {
    const songs = [...Array(25)].map(() => ['i', `podcast:guid:${uuid()}`, `podcast:item:guid:${uuid()}`]);
    put(finalizeEvent({ kind: 30333, created_at: now - 3600 - p, tags: [['d', `perf-${p}`], ['title', `Playlist ${p}`], ...songs], content: '' }, me.sk));
  }
  put(finalizeEvent({
    kind: 30078, created_at: now - 3600, tags: [['d', 'boostmebitch:settings']],
    content: nip44.v2.encrypt(JSON.stringify({}), convo),
  }, me.sk));
}
const seeded = relay.events.size;

// ---- browser ----------------------------------------------------------------------
const browser = await launchChrome({
  name: `nostr-perf-${AS}`,
  outsideRelay: RELAY_URL,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');
await send('Performance.enable');

const signer = {};
await send('Runtime.addBinding', { name: 'bmbSigner' });
page.on(async (m) => {
  if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
  const { rid, fn, args } = JSON.parse(m.params.payload);
  const label = fn === 'signEvent' ? `signEvent kind:${args[0]?.kind}` : fn;
  signer[label] = (signer[label] ?? 0) + 1;
  let out = null; let err = null;
  try {
    if (fn === 'getPublicKey') out = me.pk;
    else if (fn === 'signEvent') out = finalizeEvent(args[0], me.sk);
    else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(me.sk, args[0]));
    else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(me.sk, args[0]));
    else err = `no such method ${fn}`;
  } catch (e) { err = String(e?.message ?? e); }
  await js(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
});

// The signer stand-in, and the counters. Installed AFTER the fence, so it wraps it and
// sees the URL the app asked for.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${AS === 'heavy' ? `
  const waiting = new Map(); let n = 0;
  window.__bmbResolve = (rid, r) => { const p = waiting.get(rid); if (!p) return; waiting.delete(rid); r.err ? p.reject(new Error(r.err)) : p.resolve(r.out); };
  const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
  window.nostr = {
    getPublicKey: () => call('getPublicKey'),
    signEvent: (e) => call('signEvent', e),
    nip44: { encrypt: (p, x) => call('nip44.encrypt', p, x), decrypt: (p, x) => call('nip44.decrypt', p, x) },
  };` : ''}
  const P = window.__perf = { t0: performance.timeOrigin, sockets: [], subs: [], published: [], longtasks: [], lcp: 0 };
  const Fenced = window.WebSocket;
  function Counted(url, protocols) {
    const ws = protocols === undefined ? new Fenced(url) : new Fenced(url, protocols);
    const s = { url: String(url), opened: performance.now(), closed: null, framesIn: 0, bytesIn: 0 };
    P.sockets.push(s);
    const bySub = new Map();
    const realSend = ws.send.bind(ws);
    ws.send = (data) => {
      try {
        const m = JSON.parse(data);
        if (m[0] === 'REQ') { const sub = { url: s.url, id: m[1], filters: JSON.stringify(m.slice(2)), at: performance.now(), eose: null, closed: null, events: 0 }; P.subs.push(sub); bySub.set(m[1], sub); }
        else if (m[0] === 'CLOSE') { const sub = bySub.get(m[1]); if (sub && sub.closed == null) sub.closed = performance.now(); }
        else if (m[0] === 'EVENT') P.published.push({ url: s.url, kind: m[1]?.kind, at: performance.now() });
      } catch {}
      return realSend(data);
    };
    ws.addEventListener('message', (ev) => {
      s.framesIn++; s.bytesIn += typeof ev.data === 'string' ? ev.data.length : 0;
      try {
        const m = JSON.parse(ev.data);
        const sub = bySub.get(m[1]);
        if (!sub) return;
        if (m[0] === 'EVENT') sub.events++;
        else if (m[0] === 'EOSE' && sub.eose == null) sub.eose = performance.now();
        else if (m[0] === 'CLOSED' && sub.closed == null) sub.closed = performance.now();
      } catch {}
    });
    ws.addEventListener('close', () => {
      s.closed = performance.now();
      for (const sub of bySub.values()) if (sub.closed == null) sub.closed = s.closed;
    });
    return ws;
  }
  Counted.prototype = Fenced.prototype;
  Object.assign(Counted, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, __bmbFence: true });
  window.WebSocket = Counted;
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longtasks.push({ at: e.startTime, ms: e.duration }); }).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}
})();` });

const metrics = async () => Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map((m) => [m.name, m.value]));

// ---- run --------------------------------------------------------------------------
await send('Page.navigate', { url: `${APP}/manifest.json` });
await until('document.readyState === "complete"');
await js(`(() => { localStorage.clear(); sessionStorage.clear();
  ${AS === 'heavy' ? `localStorage.setItem('bmb:npub', ${JSON.stringify(npub)}); localStorage.setItem('bmb:signer', 'nip07');` : ''}
  return 1; })()`);

const pages = [];
/** Dump the page's counters (they reset on each full load). */
async function snapshot(label, sinceLoadMs) {
  const p = JSON.parse(await js(`JSON.stringify({ ...window.__perf, now: performance.now(),
    nav: (() => { const n = performance.getEntriesByType('navigation')[0]; return n ? { domInteractive: n.domInteractive, load: n.loadEventEnd } : null; })(),
    seen: window.__seen ?? null })`));
  const m = await metrics();
  pages.push({ label, sinceLoadMs, p, m });
  return { p, m };
}

/** One full load of `path`, counted for `ms`, with a client-side tour if `tour` is given. */
async function load(path, ms, label = path) {
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"', 30000);
  const t = Date.now();
  if (AS === 'heavy') await until(`!!document.querySelector('button[aria-haspopup="menu"][aria-label^="Account:"]')`, 30000);
  const signedInAt = Date.now() - t;
  await wait(ms);
  const s = await snapshot(label, ms);
  s.signedInAt = signedInAt;
  return s;
}

/** A client-side move: click the first link to `path`, as a person does. */
async function go(path, ms) {
  const clicked = await js(`(() => { const a = [...document.querySelectorAll('a[href]')].find((x) => new URL(x.href).pathname === ${JSON.stringify(path)}); if (!a) return false; a.click(); return true; })()`);
  if (!clicked) await js(`(() => { window.history.pushState({}, '', ${JSON.stringify(path)}); window.dispatchEvent(new PopStateEvent('popstate')); return 1; })()`);
  await wait(ms);
  return clicked;
}

console.log(`\n  nostr-perf  as=${AS}  minutes=${MINUTES}  relay ${RELAY_URL}  seeded ${seeded} events  ${AS === 'heavy' ? `npub ${npub.slice(0, 16)}…` : ''}\n`);

if (PAGES) {
  const per = {};
  for (const path of PAGES.split(',')) {
    const r = await load(path.replace('@me', npub).replace('@stream', streamNaddr), EACH * 1000, path);
    const sum = summarize(r.p);
    per[path] = { signer: { ...signer }, heapMB: +(r.m.JSHeapUsedSize / 1e6).toFixed(1), ...sum };
    for (const k of Object.keys(signer)) delete signer[k];
  }
  console.log(JSON.stringify(per, null, 2));
  if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ per, raw: pages.map((x) => ({ label: x.label, p: x.p })) }, null, 1));
  await browser.close();
  await exit(0);
}

// 1. Cold load of the home page.
const home = await load('/', 20000, 'home cold load (20 s)');
// 2. A tour of the pages a listener opens, client-side, then idle on the home page.
const tour = ['/live', '/favorites', '/playlists', '/music', '/'];
const tourStart = await metrics();
const tourClicks = {};
for (const path of tour) tourClicks[path] = await go(path, 12000);
const idleStart = await metrics();
const idleT0 = Date.now();
const samples = [];
while (Date.now() - idleT0 < MINUTES * 60_000) {
  await wait(15000);
  const m = await metrics();
  samples.push({ s: Math.round((Date.now() - idleT0) / 1000), heapMB: +(m.JSHeapUsedSize / 1e6).toFixed(1), taskS: +(m.TaskDuration - idleStart.TaskDuration).toFixed(2) });
}
const end = await snapshot(`after the tour and ${MINUTES} min idle`, null);

// ---- report ------------------------------------------------------------------------
function summarize(p) {
  const subs = p.subs;
  const reqKey = (s) => `${s.url} ${s.filters}`;
  const counts = new Map();
  for (const s of subs) counts.set(reqKey(s), (counts.get(reqKey(s)) ?? 0) + 1);
  const dupes = [...counts.values()].reduce((a, n) => a + (n - 1), 0);
  const byFilter = new Map();
  for (const s of subs) {
    const f = byFilter.get(s.filters) ?? { n: 0, urls: new Set(), events: 0, openMs: [] };
    f.n++; f.urls.add(s.url); f.events += s.events; f.openMs.push((s.closed ?? p.now) - s.at);
    byFilter.set(s.filters, f);
  }
  const open = subs.filter((s) => s.closed == null);
  const urls = new Set(p.sockets.map((s) => s.url));
  let maxConc = 0;
  const edges = p.sockets.flatMap((s) => [[s.opened, 1], [s.closed ?? Infinity, -1]]).sort((a, b) => a[0] - b[0]);
  let c = 0; for (const [, d] of edges) { c += d; maxConc = Math.max(maxConc, c); }
  const lt = p.longtasks;
  return {
    socketsOpened: p.sockets.length, distinctRelayUrls: urls.size, maxConcurrentSockets: maxConc,
    socketsOpenAtEnd: p.sockets.filter((s) => s.closed == null).length,
    reqs: subs.length, distinctFilters: byFilter.size, duplicateReqsSameRelay: dupes,
    subsOpenAtEnd: open.length,
    eventsReceived: subs.reduce((a, s) => a + s.events, 0),
    bytesIn: p.sockets.reduce((a, s) => a + s.bytesIn, 0),
    published: p.published.length,
    longTasks: lt.length, longTaskMs: Math.round(lt.reduce((a, t) => a + t.ms, 0)),
    blockingMs: Math.round(lt.reduce((a, t) => a + Math.max(0, t.ms - 50), 0)),
    lcpMs: Math.round(p.lcp), domInteractiveMs: Math.round(p.nav?.domInteractive ?? 0), loadMs: Math.round(p.nav?.load ?? 0),
    topFilters: [...byFilter.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14).map(([f, v]) => ({
      sent: v.n, relays: v.urls.size, events: v.events, maxOpenS: +(Math.max(...v.openMs) / 1000).toFixed(1), filter: f.length > 160 ? f.slice(0, 160) + '…' : f,
    })),
    openSubs: open.slice(0, 12).map((s) => ({ url: s.url, ageS: +((p.now - s.at) / 1000).toFixed(0), events: s.events, filter: s.filters.slice(0, 140) })),
  };
}

const homeSum = summarize(home.p);
const endSum = summarize(end.p);
const out = {
  as: AS, minutes: MINUTES, signer, tourClicks,
  home: { signedInAfterLoadMs: home.signedInAt, heapMB: +(home.m.JSHeapUsedSize / 1e6).toFixed(1), taskS: +home.m.TaskDuration.toFixed(2), scriptS: +home.m.ScriptDuration.toFixed(2), ...homeSum },
  tour: { taskS: +(idleStart.TaskDuration - tourStart.TaskDuration).toFixed(2), scriptS: +(idleStart.ScriptDuration - tourStart.ScriptDuration).toFixed(2) },
  idle: { samples, heapStartMB: +(idleStart.JSHeapUsedSize / 1e6).toFixed(1), heapEndMB: +(end.m.JSHeapUsedSize / 1e6).toFixed(1), taskS: +(end.m.TaskDuration - idleStart.TaskDuration).toFixed(2) },
  wholeSession: endSum,
  relayStoredEvents: relay.events.size, seeded,
};
console.log(JSON.stringify(out, null, 2));
if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify({ ...out, raw: { home: home.p, end: end.p } }, null, 1));
await browser.close();
await relay.close?.();
await exit(0);
