// THE ACCOUNT PICTURE IN THE HEADER STAYS WHILE THE READER CHANGES TABS (`own` in components/avatar.tsx).
//
//   npm run e2e -- only headerpicture,headerpicturewebkit      # Chrome, and Playwright's WebKit
//
// REPORTED (Chad, 2026-12-31, on his phone): "When I click different tabs at the bottom of BMB my Nostr profile picture
// refreshes." Each page brings its own <AppHeader>, so each tab change makes a new <img>. It was `loading="lazy"`, and
// Safari of iOS 27 does not take a lazy picture from the one that stands on the page: it loads it again.
//
// THE FAULT ITSELF DOES NOT SHOW IN THESE TWO BROWSERS. Chrome and the WebKit of Playwright 1.49 kept the picture on
// the old code too. It was measured in a WKWebView of the iOS 27.2 simulator (docs/ui.md, "The picture in the account
// button"). So this test also looks for the cause: in no frame may the button hold a picture that is lazy.
//
// WHAT IT PINS, on a phone page (390 x 844):
//   1. A round through all tabs of the dock: in each frame the button has its loaded picture, not a lazy one, and the
//      host of the picture is asked once. With a normal cache header, and with `no-cache`. In Chrome also on the screen.
//   2. A picture that does not load shows the drawn avatar, on each tab. A new picture of the same account then shows.
//   3. The same picture in the Account row of Settings: a circle of 28 x 28, not lazy, and a new one after one that failed.
//   4. Sign out leaves no picture in the header.
//
// The page is signed in from its own caches with a throwaway key; the picture comes from this process.
import sharp from 'sharp';
import { createServer } from 'node:http';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from 'nostr-tools';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const WEBKIT = process.argv.includes('--webkit');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only headerpicture\`.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);

// ── The host of the pictures ─────────────────────────────────────────────────
// Large and noisy, as a photo is: a small flat one is decoded at once.
const photo = (background) => sharp({ create: { width: 1600, height: 1600, channels: 3, background, noise: { type: 'gaussian', mean: 128, sigma: 12 } } })
  .composite([{ input: { create: { width: 1600, height: 1600, channels: 4, background: { ...background, alpha: 0.85 } } } }]).jpeg({ quality: 90 }).toBuffer();
const GREEN = await photo({ r: 0, g: 230, b: 60 });
const asked = [];
const host = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  asked.push(path);
  setTimeout(() => {
    if (path.startsWith('/gone')) { res.writeHead(404); res.end(); return; }
    const cache = path.startsWith('/no-cache') ? 'no-cache' : 'public, max-age=86400';
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': cache, etag: `"${path}"` });
    res.end(GREEN);
  }, 300);
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const HOST = `http://127.0.0.1:${host.address().port}`;

// ── The two browsers ─────────────────────────────────────────────────────────
const TOUCH = { width: 390, height: 844 };
async function chrome() {
  const { page } = await launchChrome({ name: 'headerpicture', outsideRelay: RELAY, args: ['--disable-gpu'] });
  const { send, js } = page;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { ...TOUCH, deviceScaleFactor: 2, mobile: true });
  const shots = [];
  page.on((m) => {
    if (m.method !== 'Page.screencastFrame') return;
    shots.push(m.params.data);
    void send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  });
  return {
    js, go: (url) => send('Page.navigate', { url }), close: async () => {},
    before: (source) => send('Page.addScriptToEvaluateOnNewDocument', { source }),
    /** Every picture of the screen that Chrome draws until `stop`. */
    film: async () => { shots.length = 0; await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 }); },
    stop: async () => { await send('Page.stopScreencast'); return [...shots]; },
  };
}
async function webkit() {
  const { launchWebKit, webkitHere } = await import('./webkit.mjs');
  if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
  const { browser, page } = await launchWebKit();
  return {
    js: (expr) => page.evaluate(expr).catch(() => null), go: (url) => page.goto(url, { waitUntil: 'commit' }), close: () => browser.close(),
    before: (source) => page.addInitScript(source), film: null, stop: null,
  };
}
const { js, go, close, before, film, stop } = await (WEBKIT ? webkit() : chrome());
const until = async (expr, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await wait(50); } return false; };

const sk = generateSecretKey();
const pk = getPublicKey(sk);
const BUTTON = `document.querySelector('header button[aria-label^="Account:"]')`;
/** What stands in the account button, looked at before each frame is drawn. */
const LOOK = `(() => {
  const b = ${BUTTON};
  if (!b) return 'no button';
  const i = b.querySelector('img');
  if (!i) return b.querySelector('[aria-hidden="true"].rounded-full') ? 'drawn' : 'nothing';
  return !(i.complete && i.naturalWidth) ? 'empty' : i.loading === 'lazy' ? 'lazy picture' : 'picture';
})()`;
await before(SEEN_WHATS_NEW);
await before(`window.__frames = []; (function look() { window.__frames.push(${LOOK}); requestAnimationFrame(look); })();`);

/** A load of the app, signed in from its caches with `picture`. */
async function signedIn(picture, path = '/') {
  await go(`${APP}/privacy`);
  await js(`(() => {
    localStorage.setItem('bmb:npub', ${JSON.stringify(nip19.npubEncode(pk))});
    localStorage.setItem('bmb:profile4:${pk}', JSON.stringify({ t: Date.now(), v: { name: 'Header Tester', picture: ${JSON.stringify(picture)} } }));
    return true;
  })()`);
  // As in an installed app: the service worker holds the page from its start. On the very first visit it takes over
  // later, and WebKit then asks for the picture once more, one time (measured 2026-12-31).
  await until(`!!navigator.serviceWorker?.controller`, 15000);
  await go(`${APP}${path}`);
  return until(`location.pathname === '${path}' && !!${BUTTON}`, 30000);
}
const TABS = ['/music', '/podcasts', '/live', '/listen', '/'];
/** A round through the dock. What the button showed in each frame, and what the screen did. */
async function rounds() {
  await js('window.__frames.length = 0; true');
  if (film) await film();
  for (const tab of TABS) {
    await js(`(() => { window.__header = document.querySelector('header'); document.querySelector('nav[aria-label="Main"] a[href="${tab}"]').click(); return true; })()`);
    if (!await until(`location.pathname === '${tab}' && document.querySelector('header') && document.querySelector('header') !== window.__header`, 15000)) t.fail(`${tab} did not open`);
    await wait(500); // longer than the host takes
  }
  const shots = film ? await stop() : [];
  const frames = await js('window.__frames');
  const seen = {};
  for (const f of frames) seen[f] = (seen[f] ?? 0) + 1;
  return { seen, shots };
}
/** How many of these pictures of the screen have no green in the account button. */
async function without(shots) {
  const box = await js(`(() => { const r = (${BUTTON}.querySelector('img')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  let n = 0;
  for (const s of shots) {
    const img = sharp(Buffer.from(s, 'base64'));
    const { width } = await img.metadata();
    const k = width / TOUCH.width;
    const { data } = await img.removeAlpha().extract({ left: Math.round(box[0] * k) - 1, top: Math.round(box[1] * k) - 1, width: 2, height: 2 }).raw().toBuffer({ resolveWithObject: true });
    if (!(data[1] > 150 && data[0] < 110)) n++;
  }
  return n;
}

// ── The checks ───────────────────────────────────────────────────────────────
for (const kind of ['normal', 'no-cache']) {
  section(`A picture with ${kind === 'normal' ? 'a normal cache header' : `\`${kind}\``}${WEBKIT ? ', in WebKit' : ''}`);
  const path = `/${kind}/me.jpg`;
  t.ok('the header shows it after the load', await signedIn(`${HOST}${path}`) && await until(`/picture/.test(${LOOK})`));
  await wait(1000);
  const first = asked.filter((p) => p === path).length;
  const { seen, shots } = await rounds();
  t.ok('a round through the tabs: every frame has the picture, and not a lazy one', seen.picture > 30 && Object.keys(seen).length === 1, `frames: ${JSON.stringify(seen)}`);
  t.equal('...and its host was asked no more', asked.filter((p) => p === path).length - first, 0);
  if (film) {
    const n = await without(shots);
    t.ok('...and it is on every picture of the screen', shots.length > 10 && n === 0, `${n} of ${shots.length} without it`);
  }
}

section('A picture that does not load, and then a new one');
t.ok('the button has the drawn avatar', await signedIn(`${HOST}/gone/me.jpg`) && await until(`${LOOK} === 'drawn'`));
await rounds();
t.ok('...and on each other tab too', await until(`${LOOK} === 'drawn'`, 3000), await js(LOOK));
if (!WEBKIT) { // the fence gives WebKit's page no relay
  const ws = new WebSocket(RELAY);
  await new Promise((r) => { ws.onopen = r; });
  ws.send(JSON.stringify(['EVENT', finalizeEvent({ kind: 0, created_at: Math.floor(Date.now() / 1000), tags: [], content: JSON.stringify({ name: 'Header Tester', picture: `${HOST}/normal/new.jpg` }) }, sk)]));
  await wait(200); ws.close();
  // The load that finds the new profile paints the old one first, in the same button.
  t.ok('a new picture of the account shows, with the old one tried first', await signedIn(`${HOST}/gone/me.jpg`) && await until(`${LOOK} === 'picture' && ${BUTTON}.querySelector('img').src.endsWith('/normal/new.jpg')`), await js(LOOK));
}

section('The Account row of Settings');
const ROW = `document.querySelector('[data-menu-row="group-account"] img')`;
await signedIn(`${HOST}/normal/me.jpg`, '/settings');
t.ok('its picture is there', await until(`!!${ROW}?.naturalWidth`));
t.equal('...a circle, and not lazy', await js(`(() => { const i = ${ROW}, r = i.getBoundingClientRect(); return [r.width, r.height, i.loading]; })()`), [28, 28, 'eager']);
if (!WEBKIT) {
  await signedIn(`${HOST}/gone/me.jpg`, '/settings');
  t.ok('a new picture shows there too, with the old one tried first', await until(`${ROW}?.naturalWidth && ${ROW}.src.endsWith('/normal/new.jpg')`), await js(`${ROW}?.src`));
}

section('Sign out');
await js(`${BUTTON}.click(); true`);
await until(`[...document.querySelectorAll('[role=menu] button')].some((b) => /sign out/i.test(b.textContent))`, 5000);
await js(`[...document.querySelectorAll('[role=menu] button')].find((b) => /sign out/i.test(b.textContent)).click(); true`);
t.ok('no account button and no picture of the old account are left', await until(`!${BUTTON} && ![...document.querySelectorAll('header img')].some((i) => i.src.startsWith('${HOST}'))`, 8000));

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await close();
host.close();
await exit(t.fails ? 1 : 0);
