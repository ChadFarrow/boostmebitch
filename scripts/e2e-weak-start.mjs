// Opens the app on a weak signal, in a real browser, on a production build: how long
// until the player bar can be used, and that a page the phone saved is never broken by a
// new deploy (app/sw.js/route.ts, `openPage`; docs/downloads.md, "A slow network").
//
//   npm run build && npm run e2e:server -- start -p 4310 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4310 npm run e2e:weakstart            # add --headed to watch
//   npm run e2e:weakstart -- --only=slow,deploy
//   SW_FILE=<an older /sw.js> npm run e2e:weakstart -- --only=slow  # that worker's times
//
// WHY. Chad, 2026-12-22, on his iPhone: "I can't easily pick items back up, the app just
// closes." A weak signal does not fail a request, it lets it hang, and the worker's saved
// page opened only on a failure. `e2e:layout` section 8 and `e2e:downloads` section 11 cut
// the network; nothing slowed it.
//
// THE HARD CASE IS THE DEPLOY, and a check of the start alone does not see it: a saved
// page starts well and then asks for a part (an episode's page, BOOST) that the server
// dropped with the old deploy. So the deploy cases ask for every part under the saved page.
//
// `scripts/weak-net.mjs` is the signal and the deploys. Each case has its own proxy, so its
// own origin, worker, caches and storage; cases run four at a time in one browser.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { availableParallelism, loadavg } from 'node:os';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { weakNet } from './weak-net.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run \`npm run build\`, then \`npm run e2e:server -- start\`.`);
if (!existsSync(new URL('../.next/BUILD_ID', import.meta.url))) {
  console.error('No production build in .next: the worker is not registered in dev.');
  process.exit(1);
}
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
// The worker's own list: a number written here stopped this whole script when two pages joined it.
const SAVED_PAGES = [.../const SAVED_PATHS = \[([^\]]+)\]/.exec(readFileSync(new URL('../app/sw.js/route.ts', import.meta.url), 'utf8'))[1].matchAll(/'[^']+'/g)].length;
const sw = process.env.SW_FILE ? readFileSync(process.env.SW_FILE, 'utf8') : null;

/** The worker's own limit, and the most a start may take: the limit and a page load. */
const LIMIT = 3000;
const USABLE = 5000;

// ---- what the listener left behind ---------------------------------------------------
const PODCAST = { id: 990002, podcastGuid: 'e2e-weak-show', title: 'Weak show', url: 'https://feeds.e2e.invalid/weak.xml' };
const item = (k) => ({
  episode: {
    id: 990010 + k, feedId: PODCAST.id, guid: `weak-${k}`, title: `Weak episode ${k}`, duration: 20,
    enclosureUrl: `https://media.e2e.invalid/weak-${k}.wav`, enclosureType: 'audio/wav', datePublished: 1700000000,
  },
  podcast: PODCAST,
});
const AUDIO = item(0).episode.enclosureUrl;
const PLAY = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^(play|resume)/i.test(b.getAttribute('aria-label') ?? ''))`;
/** Runs before the page's own code: the last item, Up Next, and the time the player bar can be used. */
const SEED = `${SEEN_WHATS_NEW}
try {
  localStorage.setItem('bmb:now_playing', ${JSON.stringify(JSON.stringify(item(0)))});
  localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify([item(1), item(2)]))});
} catch {}
window.__bar = null;
new MutationObserver((_, o) => {
  if (!${PLAY}) return;
  window.__bar = Math.round(performance.now());
  o.disconnect();
}).observe(document, { childList: true, subtree: true, attributes: true });`;
/** Puts the last item on the device, as a finished download: 20 s of silence. */
const PLANT_DOWNLOAD = `(async () => {
  const n = 8000 * 2 * 20;
  const b = new DataView(new ArrayBuffer(44 + n));
  const s = (o, text) => [...text].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 16000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, n, true);
  await (await caches.open('bmb-downloads-v1')).put(${JSON.stringify(AUDIO)},
    new Response(new Blob([b], { type: 'audio/wav' }), { headers: { 'content-type': 'audio/wav' } }));
  return new Promise((done) => {
    const q = indexedDB.open('BmbDownloadsDB');
    q.onerror = () => done('open failed');
    q.onsuccess = () => {
      const tx = q.result.transaction('downloads', 'readwrite');
      tx.objectStore('downloads').put({ key: ${JSON.stringify(AUDIO)}, enclosureUrl: ${JSON.stringify(AUDIO)},
        enclosureType: 'audio/wav', sizeBytes: 44 + n, createdAt: Date.now(), itemGuid: 'weak-0',
        title: 'Weak episode 0', feedTitle: 'Weak show', feedMedium: 'podcast' });
      tx.oncomplete = () => { q.result.close(); done('ok'); };
    };
  });
})()`;

// ---- the build, as its worker names it --------------------------------------------------
const source = await (await fetch(`${APP}/sw.js`)).text();
const VERSION = /const VERSION = "([^"]+)"/.exec(source)[1];
const PARTS = JSON.parse(/const PARTS = (\[.*\]);/.exec(source)?.[1] ?? '[]');
/** The addresses of the parts in deploy `n` (scripts/weak-net.mjs). */
const partsOf = (n) => (n ? PARTS.map((p) => p.replace('/chunks/', `/chunk${n}/`).replace('/css/', `/cs${n}/`)) : PARTS);
const versionOf = (n) => (n ? `${VERSION}-d${n}` : VERSION);

/** The worker's caches: per build, its files, its saved pages (they have a stamp; an icon has none), and when '/' was saved. */
const HELD = `(async () => {
  const out = {};
  for (const n of await caches.keys()) {
    const m = /^bmb-sw-(static|pages)-(.*)$/.exec(n);
    if (!m) continue;
    const c = await caches.open(n);
    const o = (out[m[2]] ??= { files: 0, pages: 0, at: 0 });
    const keys = await c.keys();
    if (m[1] === 'static') { o.files = keys.length; continue; }
    for (const k of keys) {
      const at = Number((await c.match(k)).headers.get('x-bmb-saved-at') ?? 0);
      if (at) o.pages++;
      if (new URL(k.url).pathname === '/') o.at = at;
    }
  }
  return out;
})()`;
/** No worker is on its way in: the newest one answers, and the page has it. */
const TAKEN_OVER = `navigator.serviceWorker.getRegistration().then((r) => r?.active?.state === 'activated' && !r.installing && !r.waiting)`;
/** How many of these files does the page NOT get? */
const gone = (files) => `Promise.all(${JSON.stringify(files)}.map((p) => fetch(p).then((r) => (r.ok ? 0 : 1), () => 1)))
  .then((a) => a.reduce((x, y) => x + y, 0))`;

// ---- one phone ---------------------------------------------------------------------------
const t = checker();
const chrome = await launchChrome({ name: 'weakstart', autoplay: true, args: ['--window-size=390,844', '--disable-gpu'] });

/** One phone at a time has the front: `fn` runs with `tab` in front, and no other tab comes there
 *  before it ends. A new tab comes to the front too, so it waits for its turn. Chrome loads no
 *  sound in a tab that nobody has looked at: with four phones that each took the front, a play hung
 *  in 8 of 55 tries, and each of the 8 was behind another tab (2026-12-25). */
let front = Promise.resolve();
const turn = (fn) => {
  const run = front.then(fn);
  front = run.catch(() => {});
  return run;
};
const inFront = (tab, fn) => turn(async () => { await tab.send('Page.bringToFront'); return fn(); });

async function phone() {
  const net = await weakNet(APP, { sw });
  const errors = [];
  let at = 'no page yet'; // what an error names: the address, its signal and the place in the case
  let opens = 0;
  const newTab = async () => {
    const tab = await turn(() => chrome.openTab());
    tab.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(`${at}: ${(m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 200)}`);
    });
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: SEED });
    return tab;
  };
  const tab = await newTab();
  /** Opens `path` as a launch does, and answers what the listener met, or null after `ms`. */
  const open = async (path = '/', { ms = 45000, on = tab } = {}) => {
    // A navigation that hangs keeps the old document, whose bar is up: mark it.
    await on.js('window.__old = true; 1');
    const t0 = Date.now();
    at = `${path} (open ${++opens}, signal ${net.signal})`;
    on.send('Page.navigate', { url: net.url + path }).catch(() => {});
    while (Date.now() - t0 < ms) {
      const got = await Promise.race([wait(1000), on.js(`window.__old || window.__bar === null ? null : {
        bar: window.__bar,
        first: Math.round(performance.getEntriesByType('navigation')[0].responseStart),
        deploy: /static\\/chunk([s\\d])\\//.exec(document.documentElement.outerHTML)?.[1].replace('s', '0'),
        log: JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => / load /.test(l)).at(-1) ?? '',
      }`)]);
      // From the log and not from the mark on <html>: React drops the mark when it draws a page again.
      if (got) return { ...got, saved: / from=saved /.test(got.log) };
      await wait(100);
    }
    return null;
  };
  const held = (on = tab) => on.js(HELD);
  /** Waits until the worker of deploy `n` holds every page of its list, '/' saved after `after`, AND
   *  is the one that answers. The pages are saved during its install; until that ends the worker
   *  before it opens its own. Chrome asks for a new worker about 2 s after a load, but 14 s with
   *  ten origins' workers in one browser (measured). */
  const ready = async (n = 0, { on = tab, after = 0 } = {}) => {
    for (let i = 0; i < 240; i++) {
      const h = (await held(on))?.[versionOf(n)];
      if (h?.pages === SAVED_PAGES && h.at > after && await on.js(TAKEN_OVER)) return true;
      await wait(250);
    }
    return false;
  };
  /** A first visit, until the worker is in control and holds its pages. */
  const install = async () => {
    await open();
    const ok = await tab.until('navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)', 20000) && await ready();
    if (!ok) throw new Error(`the worker did not install: ${JSON.stringify(await held())}`);
  };
  /** What a navigation showed, without a bar's time: [from the saved page, deploy]. */
  const shown = async (path, opts) => { const r = await open(path, opts); return [r?.saved, r?.deploy]; };
  return { net, tab, newTab, open, shown, held, ready, install, errors };
}

const times = [];
const row = (label, r) => times.push(`${label.padEnd(36)}${r
  ? `${String(r.bar).padStart(6)} ms, first byte ${String(r.first).padStart(6)} ms, ${r.saved ? 'the saved page' : 'the network'}`
  : ' never (45 s)'}`);

const cases = [];
const add = (group, label, run) => { if (!only || only.includes(group)) cases.push({ label, run }); };

// ---- the start, on each signal, with and without a new deploy ------------------------------
const SIGNALS = [['good network', 'good'], ['3 s', 3000], ['10 s', 10000], ['30 s', 30000], ['no answer', 'never'], ['no network', 'cut']];
for (const n of [0, 1]) for (const [name, signal] of SIGNALS) {
  add(n ? 'deploy' : 'slow', `${name}${n ? ', new deploy' : ''}`, async (label, p) => {
    await p.install();
    if (!n) t.equal(`${label}: a download is on the device`, await p.tab.js(PLANT_DOWNLOAD), 'ok');
    const before = (await p.held())[VERSION].at;
    let from = 0;
    let start = 0;
    const saved = signal !== 'good';
    // A start is in front, as on a phone, and in front Chrome gives the page its full speed.
    await inFront(p.tab, async () => {
      from = p.net.log.length;
      p.net.deploy(n);
      p.net.signal = signal;
      start = Date.now();
      const r = await p.open();
      row(label, r);
      if (sw) return; // an older worker: its times only
      t.ok(`${label}: the player bar can be used in ${USABLE / 1000} s`, r && r.bar < USABLE, JSON.stringify(r));
      t.equal(`${label}: ${saved ? 'the saved page opens' : 'the newest page opens, from the network'}`, [r?.saved, r?.deploy], [saved, saved ? '0' : String(n)]);
      if (saved && signal !== 'cut') t.ok(`${label}: not before the limit`, r?.first >= LIMIT - 50, String(r?.first));
      const ms = Number(new RegExp(`^\\S+ load .* from=${saved ? 'saved' : 'network'} ms=(\\d+)$`).exec(r?.log ?? '')?.[1] ?? NaN);
      t.ok(`${label}: the log says where the page came from, and when`, Math.abs(ms - r?.first) < 3, r?.log);
      t.ok(`${label}: the bar has the last item`, await p.tab.until(`document.querySelector('${MINI_BAR}')?.textContent.includes('Weak episode 0')`, 3000));
      if (n) return;
      // Play from the device, with the signal still as weak as it was.
      await p.tab.tap(PLAY);
      t.ok(`${label}: the downloaded item plays`, await p.tab.until(`(() => { const a = document.querySelector('audio');
        return !!a && a.src.startsWith('blob:') && !a.paused && a.currentTime > 0.2; })()`, 8000),
      await p.tab.js(`(() => { const a = document.querySelector('audio'); return JSON.stringify({ src: a?.src, paused: a?.paused, at: a?.currentTime, tab: document.visibilityState }); })()`));
      await p.tab.js(`document.querySelector('audio').pause(); 1`);
    });
    if (sw) return;
    if (!n) {
      if (typeof signal === 'number') {
        t.ok(`${label}: the late answer refreshed the saved page`,
          await p.tab.until(`${HELD}.then((h) => h[${JSON.stringify(VERSION)}].at > ${before})`, signal + 8000));
        // By its own request, at the limit: WebKit never settles the preload of a page that opened
        // from the cache. Chrome's cache held that request back until the first one had its answer.
        const asked = p.net.log.slice(from).find((l) => l.path === '/' && l.dest === 'empty')?.at - start;
        t.ok(`${label}: the worker asks for the late page itself, at the limit`, asked < LIMIT + 2000, `after ${asked} ms`);
        // The first request's answer counts too: the second one comes LIMIT later.
        const kept = (await p.held())[VERSION].at - start;
        if (signal > LIMIT) t.ok(`${label}: ...and the first answer to come is the one that is saved`, kept < signal + LIMIT - 200, `after ${kept} ms`);
      }
      return;
    }
    if (!saved) return;
    // THE CASE THIS FILE IS FOR: the server has dropped the old deploy's files.
    p.net.signal = 'good';
    t.equal(`${label}: the server has no file of the old deploy`, (await fetch(p.net.url + PARTS[0])).status, 404);
    t.equal(`${label}: every part of the saved page is still here`, await p.tab.js(gone(partsOf(0))), 0);
    t.equal(`${label}: the next good start opens the new deploy`, await p.shown(), [false, '1']);
    t.ok(`${label}: ...and its worker saves the new pages`, await p.ready(1));
    p.net.signal = 'never';
    t.equal(`${label}: ...which open on the next slow start`, await p.shown(), [true, '1']);
    p.net.signal = 'good';
    t.equal(`${label}: ...with every part`, await p.tab.js(gone(partsOf(1))), 0);
  });
}

// ---- the orders that could break it ---------------------------------------------------------
add('orders', 'a page in time, its new files not', async (label, p) => {
  await p.install();
  p.net.deploy(1);
  p.net.signal = 2000; // the page at 2 s, its files at 4 s or later
  const r = await inFront(p.tab, () => p.open());
  row(label, r);
  t.equal(`${label}: the saved page opens at the limit`, [r?.saved, r?.deploy, r?.bar < USABLE], [true, '0', true]);
  p.net.deploy(2); // files that nothing has loaded yet
  t.equal(`${label}: ...and for an address with a query`, await p.shown('/?podcast=e2e-weak-none'), [true, '0']);
});
add('orders', 'a deploy that keeps its file names', async (label, p) => {
  await p.install();
  p.net.deploy(1, { dpl: true });
  const from = p.net.log.length;
  await p.open();
  t.ok(`${label}: its worker saves its pages`, await p.ready(1));
  t.equal(`${label}: no file is downloaded again`, p.net.log.slice(from).filter((l) => /_next\/static\/(chunks|css)/.test(l.path)).length, 0);
});
add('orders', 'the new worker loses the signal', async (label, p) => {
  await p.install();
  p.net.deploy(1);
  p.net.block = new RegExp(partsOf(1)[0]); // one part never comes, so no page of it is whole
  await p.open();
  const active = await p.tab.until(`navigator.serviceWorker.getRegistration().then((r) => !!r.active && !r.installing && !r.waiting)
    .then(async (ok) => { const h = await ${HELD}; return ok && ${JSON.stringify(versionOf(1))} in h; })`, 40000);
  t.ok(`${label}: the new worker is active and has no page`, active && !(await p.held())[versionOf(1)].pages, JSON.stringify(await p.held()));
  p.net.deploy(2);
  p.net.block = new RegExp(`${partsOf(1)[0]}|${partsOf(2)[0]}`);
  await p.open();
  t.ok(`${label}: the one after it has none either`, await p.tab.until(`navigator.serviceWorker.getRegistration().then((r) => !!r.active && !r.installing && !r.waiting)
    .then(async (ok) => { const h = await ${HELD}; return ok && h[${JSON.stringify(versionOf(2))}]?.pages === 0; })`, 40000), JSON.stringify(await p.held()));
  p.net.signal = 'never';
  t.equal(`${label}: the last page that was saved whole opens`, await p.shown(), [true, '0']);
  p.net.block = null;
  p.net.signal = 'good';
  t.equal(`${label}: ...with every part`, await p.tab.js(gone(partsOf(0))), 0);
  await p.open();
  t.ok(`${label}: a good start saves the new page`, await p.tab.until(`${HELD}.then((h) => h[${JSON.stringify(versionOf(2))}].at > 0)`, 10000));
  p.net.signal = 'never';
  t.equal(`${label}: ...which opens on the next slow start`, await p.shown(), [true, '2']);
});
add('orders', 'two deploys, then a rollback', async (label, p) => {
  await p.install();
  for (const n of [1, 2]) {
    p.net.deploy(n);
    await p.open();
    t.ok(`${label}: deploy ${n} is saved`, await p.ready(n));
  }
  await p.tab.until(`${HELD}.then((h) => Object.keys(h).length === 2)`, 30000); // the sweep is the activation's
  t.equal(`${label}: this build and the one before are kept, no more`, Object.keys(await p.held()).sort(), [versionOf(1), versionOf(2)]);
  p.net.signal = 'cut';
  t.equal(`${label}: with no network the newest opens`, await p.shown(), [true, '2']);
  p.net.signal = 'good';
  p.net.deploy(1);
  const at = Date.now();
  await p.open();
  t.ok(`${label}: back to deploy 1, its page is saved again`, await p.tab.until(`${HELD}.then((h) => h[${JSON.stringify(versionOf(1))}]?.at > ${at})`, 40000));
  // The signal goes at once, most often while deploy 1's worker still saves its other pages. Deploy
  // 2's worker answers until that install ends, so either page is right, and it must be whole.
  p.net.signal = 'never';
  const [saved, n] = await p.shown();
  t.ok(`${label}: with the signal lost during that install, a saved page opens`, saved && /^[12]$/.test(n), `${saved} ${n}`);
  p.net.signal = 'cut';
  t.equal(`${label}: ...with every part`, await p.tab.js(gone(partsOf(Number(n)))), 0);
  p.net.signal = 'good';
  await p.open();
  t.ok(`${label}: with the signal back, deploy 1's worker takes over`, await p.ready(1, { after: at }));
  p.net.signal = 'never';
  t.equal(`${label}: ...and its page opens on a slow start`, await p.shown(), [true, '1']);
});
add('orders', 'two tabs', async (label, p) => {
  await p.install();
  await p.open();
  const two = await p.newTab();
  await two.send('Page.navigate', { url: `${p.net.url}/privacy` });
  p.net.deploy(1);
  p.net.signal = 3500;
  t.equal(`${label}: the second one opens the saved page`, await p.shown('/', { on: two }), [true, '0']);
  p.net.signal = 'good';
  t.equal(`${label}: ...then the new deploy`, await p.shown('/', { on: two }), [false, '1']);
  t.ok(`${label}: the new worker takes both`, await p.ready(1, { on: two }));
  t.equal(`${label}: the first one, still on the old deploy, has every part`, await p.tab.js(gone(partsOf(0))), 0);
});
add('orders', 'no saved page', async (label, p) => {
  p.net.signal = 1000;
  t.equal(`${label}: a first visit waits for the network`, (await p.open())?.saved, false);
  p.net.signal = 'good';
  await p.install();
  await p.tab.js(`(async () => { for (const n of await caches.keys()) if (n.startsWith('bmb-sw-')) await caches.delete(n); return 1; })()`);
  p.net.signal = 4000;
  const r = await p.open();
  t.equal(`${label}: with the caches gone, a start waits for the network, as before`, [r?.saved, r?.first >= 4000], [false, true]);
});
add('orders', 'a page saved 8 days ago', async (label, p) => {
  await p.install();
  await p.tab.js(`(async () => {
    for (const n of await caches.keys()) {
      if (!n.startsWith('bmb-sw-pages-')) continue;
      const c = await caches.open(n);
      for (const k of await c.keys()) {
        const r = await c.match(k);
        const h = new Headers(r.headers);
        h.set('x-bmb-saved-at', String(Date.now() - 8 * 864e5));
        await c.put(k, new Response(await r.text(), { headers: h }));
      }
    }
    return 1; })()`);
  p.net.signal = 4500;
  // With a query, so that the answer does not save the page again.
  const r = await p.open('/?podcast=e2e-weak-none');
  t.equal(`${label}: too old for a slow network`, [r?.saved, r?.first >= 4500], [false, true]);
  p.net.signal = 'cut';
  t.equal(`${label}: ...but it opens with no network`, (await p.open())?.saved, true);
});
add('links', 'a deep link', async (label, p) => {
  await p.install();
  p.net.signal = 'never';
  // More than once: React draws this page again (below), and the log lost the race one time in three.
  const seen = [];
  for (let i = 0; i < 4; i++) seen.push((await p.open('/music/saved?list=music&split=feeds', { ms: 9000 }))?.saved);
  t.equal(`${label}: the log says "saved" each time`, seen, [true, true, true, true]);
  const list = await p.open('/music/saved?list=music&split=feeds', { ms: 9000 });
  await p.tab.until(`!!document.querySelector('[data-saved-list]')`, 5000);
  await wait(500);
  t.equal(`${label}: the saved page of its own path opens, on the list it names`,
    [list?.saved, ...await p.tab.js(`[location.pathname + location.search, !!document.querySelector('[data-saved-list]')]`)],
    [true, '/music/saved?list=music&split=feeds', true]);
  // The saved copy is of the bare path, so React finds another list than the server drew
  // (#418) and draws the page again. As with no network before this file existed.
  t.ok(`${label}: ...drawn again by React, once each time, and no other error`, p.errors.length <= 5 && p.errors.every((e) => e.includes('#418')), JSON.stringify(p.errors));
  p.errors.length = 0;
  // Read from the navigation: the app itself may move the address after the start.
  const show = await p.open('/?podcast=e2e-weak-show', { ms: 9000 });
  t.equal(`${label}: a show link opens the saved page, and keeps the show`,
    [show?.saved, await p.tab.js(`performance.getEntriesByType('navigation')[0].name.endsWith('?podcast=e2e-weak-show')`)], [true, true]);
});
add('links', 'a link that names a script', async (label, p) => {
  // The server writes a page's query into its inline scripts, so a link can put any text
  // there. The worker once read file names out of that text, fetched one from another
  // origin and kept it as the app's own chunk: that origin's code beside the wallet (#1021).
  let asked = 0;
  const other = http.createServer((_, res) => {
    asked++;
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' });
    res.end('window.__poison = 1;');
  });
  await new Promise((r) => { other.listen(0, '127.0.0.1', r); });
  try {
    await p.install();
    const at = `http://127.0.0.1:${other.address().port}/_next/static/chunks/named-by-a-link.js`;
    for (const [q, words] of [["'", 'single quotes'], ['"', 'double quotes'], [`<script src="`, 'a whole tag']]) {
      const text = q.length > 1 ? `${q}${at}"></script>` : `src=${q}${at}${q}`;
      t.equal(`${label}: ${words}, another origin: the network's page opens`, await p.shown(`/?x=${encodeURIComponent(text)}`), [false, '0']);
    }
    t.equal(`${label}: an invented file of this origin does not hold the page back`,
      await p.shown(`/?x=${encodeURIComponent(`src='/_next/static/chunks/invented.js'`)}`), [false, '0']);
    await wait(500);
    t.equal(`${label}: the other origin was not asked`, asked, 0);
    t.equal(`${label}: ...and no cache holds the name`, await p.tab.js(`(async () => {
      for (const n of await caches.keys()) for (const k of await (await caches.open(n)).keys()) if (new URL(k.url).pathname.endsWith('/named-by-a-link.js')) return n + ' ' + k.url;
      return 'none'; })()`), 'none');
  } finally {
    other.closeAllConnections();
    other.close();
  }
});
add('links', 'a sign-in return and other pages', async (label, p) => {
  await p.install();
  p.net.signal = 4500;
  for (const path of ['/amber-callback#r=0123456789abcdef0123456789abcdef;event=%7B%7D', '/privacy', '/listen']) {
    const name = path.split('#')[0];
    await p.tab.js('window.__old = true; 1');
    p.tab.send('Page.navigate', { url: p.net.url + path }).catch(() => {});
    await wait(3700);
    const waits = await Promise.race([p.tab.js('window.__old === true'), wait(400).then(() => true)]);
    const came = await p.tab.until(`!window.__old && location.pathname === ${JSON.stringify(name)} && !document.documentElement.hasAttribute('data-from-cache')`, 8000);
    t.equal(`${label}: ${name} waits for its own page, never the home page`, [waits, came], [true, true]);
  }
  t.equal(`${label}: none of them is saved`, await p.tab.js(`(async () => {
    for (const n of await caches.keys()) {
      if (!n.startsWith('bmb-sw-pages-')) continue;
      for (const k of await (await caches.open(n)).keys()) if (/amber|privacy|listen/.test(k.url)) return k.url;
    }
    return 'none'; })()`), 'none');
});

// ---- run ----------------------------------------------------------------------------------------
if (!sw && !only) {
  const files = spawnSync(process.execPath, ['scripts/function-files.mjs'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  t.ok('no server function carries the build cache, or Vercel refuses the deploy', files.status === 0, files.stderr);
  t.ok('the worker names its build and the parts that load later', PARTS.length > 20 && /const NEXT_BUILD = "[^"]+"/.test(source), `${PARTS.length} parts`);
  const sizes = await Promise.all(PARTS.map(async (u) => (await (await fetch(APP + u)).arrayBuffer()).byteLength));
  const total = sizes.reduce((a, b) => a + b, 0);
  t.ok('...and they are small: 700 kB before compression', total < 700_000, `${total} bytes. Add what grew to TOO_BIG in app/sw.js/route.ts.`);
}
const loadBefore = loadavg()[0].toFixed(1);
const queue = cases[Symbol.iterator]();
await Promise.all(Array.from({ length: 4 }, async () => {
  for (const c of queue) {
    const p = await phone();
    await c.run(c.label, p).catch((e) => t.fail(`${c.label}: the case ran to its end`, String(e?.stack ?? e).slice(0, 400)));
    if (!sw) t.equal(`${c.label}: no error in the page`, p.errors, []);
    p.net.close();
  }
}));
if (times.length) console.log(`\nFrom open to a usable player bar:\n  ${times.join('\n  ')}`);
console.log(t.fails ? `\n${t.fails} of ${t.count} weak-start check(s) FAILED.` : `\nAll ${t.count} weak-start checks passed.`);
// The times here are real ones: with a load of 37 on 6 processors a good network lost to the 3 s
// limit (2026-12-25). The run itself makes a load of about 11.
if (t.fails) console.log(`Load of this machine: ${loadBefore} before, ${loadavg()[0].toFixed(1)} after, on ${availableParallelism()} processors. If it was busy, run this again when it is not.`);
await exit(t.fails ? 1 : 0);
