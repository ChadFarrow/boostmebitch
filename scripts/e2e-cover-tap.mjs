// A PRESS ON THE BIG COVER IS ▶ / ❚❚ (`<CoverTap>`, components/player/cover-tap.tsx).
//
//   npm run e2e -- only covertap,covertapwebkit      # Chrome, and Playwright's WebKit
//
// ASKED FOR (Chad, 2027-01-01, the full-screen player at desktop width, an audio episode, paused): "When I have this
// full screen player up, could I click on the chapter art on the left to start playing the episode again?"
//
// WHAT IT PINS, at 390 x 844 with a finger and at 1280 x 800 with a mouse:
//   1. A press plays, the next one pauses, and the ▶ / ❚❚ button says the same. Nothing moves.
//   2. No sign at rest. A mouse gets it on hover; a tap shows it for a moment. With reduced motion: no fade.
//   3. What is no press does nothing: a swipe to each side, a scroll, a long hold, a drag of the mouse, and a press
//      that closes an open menu.
//   4. One "Play" for a screen reader and the Tab key, the button's own, and the keys of the player still work after
//      a press. A Nostr live stream as sound has no such button: there the picture is one, with its name and its ring.
// The flick between the phone pager's pages starts on this picture too: `e2e:irc`.
//
// Chrome only: the fingers that move (Playwright's WebKit has a tap and no more), the hover and the reduced motion.
// `--shots <folder>` saves the four pictures of section 2 (Chrome).
// Every `/api/*` is answered in the page; the sound and the cover come from this process.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const WEBKIT = process.argv.includes('--webkit');
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only covertap\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}${WEBKIT ? ', in WebKit' : ''}`);

// ── The sound and the cover ──────────────────────────────────────────────────
const RATE = 8000;
const SOUND = Buffer.alloc(44 + RATE * 600, 128);
SOUND.write('RIFF', 0); SOUND.writeUInt32LE(SOUND.length - 8, 4); SOUND.write('WAVEfmt ', 8); SOUND.writeUInt32LE(16, 16);
SOUND.writeUInt16LE(1, 20); SOUND.writeUInt16LE(1, 22); SOUND.writeUInt32LE(RATE, 24); SOUND.writeUInt32LE(RATE, 28);
SOUND.writeUInt16LE(1, 32); SOUND.writeUInt16LE(8, 34); SOUND.write('data', 36); SOUND.writeUInt32LE(SOUND.length - 44, 40);
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><rect width="600" height="600" fill="#1d6b8f"/><circle cx="300" cy="300" r="180" fill="#e8b04a"/></svg>';
const host = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/cover.svg') { res.writeHead(200, { ...cors, 'content-type': 'image/svg+xml' }); res.end(COVER); return; }
  if (pathname !== '/sound.wav') return; // the live stream: it never answers, so it neither plays nor fails
  const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = r ? Number(r[1]) : 0;
  const to = Math.min(r?.[2] ? Number(r[2]) : SOUND.length - 1, SOUND.length - 1);
  res.writeHead(r ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(r ? { 'content-range': `bytes ${from}-${to}/${SOUND.length}` } : {}) });
  res.end(SOUND.subarray(from, to + 1));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// Three shows: one with a cover, one with none (its letter tile cannot be dragged away as a picture can), a live stream.
const show = (k, o, item) => {
  const podcastGuid = `c0de7a90-0000-4000-8000-00000000000${k}`;
  const podcast = { id: 910000 + k, podcastGuid, title: `Tap Show ${k}`, author: 'e2e', medium: 'music', url: `https://feeds.example.invalid/tap-${k}.xml`, ...o };
  return { podcast, episodes: [{ id: 920000 + k, guid: `tap-${k}`, podcastGuid, feedId: podcast.id, title: `Tap song ${k}`, enclosureUrl: `${HOST}/sound.wav?k=${k}`, duration: 600, episode: 1, ...o, ...item }] };
};
const PICTURE = show(1, { image: `${HOST}/cover.svg`, artwork: `${HOST}/cover.svg` });
const LETTER = show(2, {});
const STREAM = show(3, {}, { guid: `${'ab'.repeat(32)}:e2e-tap`, enclosureUrl: `${HOST}/live.m3u8`, duration: 0 });
const STUB = `(() => {
  const shows = ${JSON.stringify([PICTURE, LETTER, STREAM])};
  const real = window.fetch;
  window.fetch = (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
    if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return real(input, init);
    const s = shows.find((x) => u.searchParams.get('guid') === x.podcast.podcastGuid || u.searchParams.get('id') === String(x.podcast.id));
    const body = u.pathname === '/api/by-guid' && s ? { podcast: s.podcast }
      : u.pathname === '/api/feed' && s ? s
      : u.pathname === '/api/live-shows' ? { items: [], unverifiedFeeds: 0, truncated: false } : {};
    return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }));
  };
  // As on an iPhone: the browser plays a live stream on the <audio>.
  const can = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (type) { return /mpegurl/i.test(type) ? 'maybe' : can.call(this, type); };
})()`;

// ── The two browsers ─────────────────────────────────────────────────────────
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 800 };
async function chrome() {
  const { page } = await launchChrome({ name: 'covertap', autoplay: true, args: ['--disable-gpu'] });
  const { send, js } = page;
  await send('Page.enable'); await send('Runtime.enable');
  const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...more });
  const touch = (type, at) => send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: Math.round(at[0]), y: Math.round(at[1]) }] : [] });
  return {
    js, go: (url) => send('Page.navigate', { url }), close: async () => {},
    before: (source) => send('Page.addScriptToEvaluateOnNewDocument', { source }),
    size: async (s, phone) => {
      await send('Emulation.setDeviceMetricsOverride', { ...s, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
      await send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    },
    tap: (x, y) => page.finger(x, y),
    click: async (x, y) => { await mouse('mouseMoved', x, y, { button: 'none' }); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); },
    drag: async (x, y, dx) => { await mouse('mousePressed', x, y); for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', x + (dx * i) / 6, y, { buttons: 1 }); await wait(16); } await mouse('mouseReleased', x + dx, y); },
    move: (x, y) => mouse('mouseMoved', x, y, { button: 'none' }),
    swipe: async (x, y, dx, dy) => {
      await touch('touchStart', [x, y]);
      for (let i = 1; i <= 10; i++) { await touch('touchMove', [x + (dx * i) / 10, y + (dy * i) / 10]); await wait(16); }
      await touch('touchEnd');
    },
    hold: async (x, y, ms) => { await touch('touchStart', [x, y]); await wait(ms); await touch('touchEnd'); },
    key: async (key, code, n, text) => { await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: n, ...(text ? { text } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: n }); },
    calm: (on) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : '' }] }),
    shot: async (name) => { if (SHOTS) writeFileSync(`${SHOTS}/${name}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); },
    iphone: () => send('Network.setUserAgentOverride', { userAgent: IPHONE, platform: 'iPhone' }),
  };
}
async function webkit() {
  const { launchWebKit, webkitHere } = await import('./webkit.mjs');
  if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
  const { browser, page } = await launchWebKit();
  return {
    js: (expr) => page.evaluate(expr).catch(() => null), go: (url) => page.goto(url, { waitUntil: 'commit' }), close: () => browser.close(),
    before: (source) => page.addInitScript(source), size: (s) => page.setViewportSize(s),
    tap: (x, y) => page.touchscreen.tap(x, y), click: (x, y) => page.mouse.click(x, y),
    drag: async (x, y, dx) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 6 }); await page.mouse.up(); },
    key: (key) => page.keyboard.press(key === ' ' ? 'Space' : key), iphone: async () => {},
  };
}
const b = await (WEBKIT ? webkit() : chrome());
const { js, go } = b;
const until = async (expr, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await wait(50); } return false; };
await b.before(SEEN_WHATS_NEW);
await b.before(STUB);

// ── What the page shows ──────────────────────────────────────────────────────
const FULL = '[data-fullscreen-player]';
// The cover by its place and not by the new mark, so that the old code is red at the press.
const COVER_BOX = `[...document.querySelectorAll('${FULL} .aspect-square')].find((e) => e.getBoundingClientRect().width > 140)`;
const SIGN = `document.querySelector('${FULL} [data-cover-sign]')`;
const signAt = () => js(`${SIGN} ? Number(getComputedStyle(${SIGN}).opacity) : null`);
const BUTTON = (name) => `[...document.querySelectorAll('${FULL} button[aria-label="${name}"]')].find((x) => x.offsetParent && !x.closest('[data-cover-tap]'))`;
const PLAYS = `(() => { const a = [...document.querySelectorAll('audio')].find((x) => x.currentSrc.includes('/sound.wav')); return !!a && !a.paused && !!${BUTTON('Pause')}; })()`;
const PAUSED = `(() => { const a = [...document.querySelectorAll('audio')].find((x) => x.currentSrc.includes('/sound.wav')); return !!a && a.paused && !!${BUTTON('Play')}; })()`;
const coverAt = () => js(`(() => { const r = ${COVER_BOX}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width]; })()`);
const places = () => js(`JSON.stringify([${COVER_BOX}, document.querySelector('${FULL} h1'), ${BUTTON('Play')} ?? ${BUTTON('Pause')}].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }))`);
/** How often play or pause was asked of the sound: a press that plays and pauses at once is two. */
const COUNT = `(() => { window.__turns = 0; for (const n of ['play', 'pause']) document.addEventListener(n, () => { window.__turns++; }, true); })()`;
await b.before(COUNT);
const turns = () => js('window.__turns');
/** The thing does nothing: still the same state, and no play or pause in between. */
async function nothing(name, act, state = PLAYS) {
  const n = await turns();
  await act();
  await wait(700);
  t.ok(name, await js(state) && await turns() === n, `turns: ${await turns() - n}`);
}
async function open(s) {
  await go(`${APP}/?podcast=${s.podcast.podcastGuid}`);
  const row = `[...document.querySelectorAll('ul > li')].find((li) => li.textContent.includes(${JSON.stringify(s.episodes[0].title)}))`;
  if (!await until(`!!${row}`, 30000)) return false;
  await js(`${row}.click(), 1`);
  if (!await until(`!!document.querySelector('[aria-label^="Open fullscreen player"]')`)) return false;
  await js(`document.querySelector('[aria-label^="Open fullscreen player"]').click(), 1`);
  const there = await until(`!!document.querySelector('${FULL}') && !!${COVER_BOX}`);
  await wait(700); // the slide
  return there;
}

// ── A press ──────────────────────────────────────────────────────────────────
for (const [name, size, phone] of [['390 x 844, a finger', PHONE, true], ['1280 x 800, a mouse', DESK, false]]) {
  section(name);
  await b.size(size, phone);
  const press = phone ? b.tap : b.click;
  t.ok('the player is open and plays', await open(PICTURE) && await until(PLAYS));
  const before = await places();
  const [x, y] = await coverAt();
  console.log(`  cover, title, button: ${before}`);
  await press(x, y);
  t.ok('a press on the picture pauses', await until(PAUSED, 4000));
  await wait(300);
  const n = await turns();
  await press(x, y);
  t.ok('...and the next press plays', await until(PLAYS, 4000));
  await wait(300);
  t.equal('...once', await turns() - n, 1);
  t.equal('nothing moved', await places(), before);
  t.equal('no sideways overflow', await js('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
  // The keys of the player: a button that holds the focus would take them.
  await b.key(' ', 'Space', 32, ' ');
  t.ok('after a press, Space still pauses (once)', await until(PAUSED, 4000));
  const at = await js(`document.querySelector('audio').currentTime`);
  await b.key('ArrowRight', 'ArrowRight', 39);
  t.ok('...and → still skips', await until(`document.querySelector('audio').currentTime > ${at} + 20`, 4000));
  t.equal('one "Play" for the Tab key and a screen reader', await js(`[...document.querySelectorAll('${FULL} button, ${FULL} [role=button]')].filter((e) => /^(Play|Pause)$/.test(e.getAttribute('aria-label') ?? '') && e.tabIndex >= 0 && !e.closest('[aria-hidden=true]') && e.offsetParent).length`), 1);

  if (!WEBKIT && phone) {
    await wait(1200);
    t.equal('a phone: no sign at rest', await signAt(), 0);
    await b.shot('rest-phone');
    await b.tap(x, y);
    t.ok('...a tap shows it', await until(`Number(getComputedStyle(${SIGN}).opacity) > 0.9`, 1500));
    await b.shot('tapped-phone');
    t.equal('...the sign of the button', await js(`${SIGN}.textContent === ${BUTTON('Pause')}.textContent`), true);
    t.ok('...and it goes by itself', await until(`getComputedStyle(${SIGN}).opacity === '0'`, 3000));
  }
  if (!WEBKIT && !phone) {
    await b.move(5, 5); await wait(1200);
    t.equal('a mouse: no sign at rest', await signAt(), 0);
    await b.shot('rest-desktop');
    await b.move(x, y);
    t.ok('...the sign on hover', await until(`Number(getComputedStyle(${SIGN}).opacity) > 0.9`, 1500));
    await b.shot('hover-desktop');
    t.equal('...▶ while it is paused', await js(`${SIGN}.textContent`), '▶');
    await b.click(x, y); await until(PLAYS, 4000);
    t.equal('...❚❚ while it plays', await js(`${SIGN}.textContent`), '❚❚');
    await b.move(5, 5);
    t.ok('...and none when the mouse leaves', await until(`getComputedStyle(${SIGN}).opacity === '0'`, 3000));
  }
}

// ── No press ─────────────────────────────────────────────────────────────────
section('What is no press');
await b.size(DESK, false);
t.ok('the show with no cover plays', await open(LETTER) && await until(PLAYS));
{
  const [x, y] = await coverAt();
  await nothing('a drag of the mouse over the picture', () => b.drag(x - 60, y, 120));
  // The click that an iPhone makes of a long hold, which no test browser does.
  const finger = (ms) => js(`(() => { const e = document.elementFromPoint(${x}, ${y}), at = { bubbles: true, clientX: ${x}, clientY: ${y}, detail: 1 };
    e.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'touch' }));
    setTimeout(() => e.dispatchEvent(new MouseEvent('click', at)), ${ms}); return 1; })()`);
  await nothing('a click that comes 800 ms after the finger', async () => { await finger(800); await wait(900); });
  await finger(100);
  t.ok('...one after 100 ms is a press', await until(PAUSED, 4000));
  await b.click(x, y); await until(PLAYS, 4000);
  await b.click(x, y);
  t.ok('...and a press there still pauses', await until(PAUSED, 4000));
  await b.click(x, y); await until(PLAYS, 4000);
}
if (!WEBKIT) {
  await b.size({ width: 390, height: 560 }, true); // short, so that the page under the finger scrolls
  for (const [what, s] of [['the cover', PICTURE], ['a letter tile', LETTER]]) {
    t.ok(`${what}: it plays`, await open(s) && await until(PLAYS));
    const [x, y] = await coverAt();
    await nothing('a swipe to the left', () => b.swipe(x + 50, y, -110, 0));
    await nothing('a swipe to the right', () => b.swipe(x - 50, y, 110, 0));
    await nothing('a long hold', () => b.hold(x, y, 900));
    await nothing('a swipe down', () => b.swipe(x, y - 30, 0, 90));
    await nothing('a scroll', () => b.swipe(x, y + 30, 0, -90));
    t.ok('...which moved the page', await js(`[...document.querySelectorAll('${FULL} *')].some((e) => e.scrollTop > 20)`));
  }
}
await b.size(DESK, false);
await open(PICTURE); await until(PLAYS);
{
  const [x, y] = await coverAt();
  const MENU = `document.querySelector('[role="menu"]')`;
  await js(`[...document.querySelectorAll('${FULL} button[aria-haspopup="menu"]')].find((e) => e.offsetParent).click(), 1`);
  if (t.ok('a menu is open', await until(`!!${MENU}`, 4000))) {
    await nothing('a press beside the menu, on the picture, closes it and no more', () => b.click(x, y));
    t.ok('...the menu is closed', await js(`!${MENU}`));
  }
}
if (!WEBKIT) {
  await b.size(PHONE, true); await b.calm(true);
  await open(PICTURE); await until(PLAYS);
  const [x, y] = await coverAt();
  await js(`(() => { window.__seen = new Set(); const end = performance.now() + 2000; (function look() { window.__seen.add(getComputedStyle(${SIGN}).opacity); if (performance.now() < end) requestAnimationFrame(look); })(); return 1; })()`);
  await b.tap(x, y); await wait(2200);
  t.equal('reduced motion: the sign is there or it is not, no frame between', await js('[...window.__seen].sort()'), ['0', '1']);
  await b.calm(false);
}

// ── A live stream as sound ───────────────────────────────────────────────────
section('A Nostr live stream as sound: no other ▶ on the screen');
await b.iphone();
await b.size(PHONE, true);
t.ok('it is open, with its cover', await open(STREAM));
{
  const named = `[...document.querySelectorAll('${FULL} button')].filter((e) => /^(Play|Pause)$/.test(e.getAttribute('aria-label') ?? '') && e.offsetParent)`;
  t.equal('the picture is the one button with the name', await js(`${named}.map((e) => [e.tagName, e.hasAttribute('data-cover-tap'), e.tabIndex])`), [['BUTTON', true, 0]]);
  const first = await js(`${named}[0]?.getAttribute('aria-label') ?? 'no button'`);
  await js(`${named}[0]?.focus(), 1`);
  for (const [name, ...k] of [['Enter', 'Enter', 'Enter', 13, '\r'], ['Space', ' ', 'Space', 32, ' ']]) {
    const was = await js(`${named}[0]?.getAttribute('aria-label') ?? null`);
    await b.key(...k);
    const next = was === 'Play' ? 'Pause' : 'Play';
    await until(`${named}[0]?.getAttribute('aria-label') === '${next}'`, 3000);
    await wait(300);
    t.equal(`${name} presses it, once`, [was === null, await js(`${named}[0]?.getAttribute('aria-label')`)], [false, next]);
  }
  t.equal('...and twice is the first state', await js(`${named}[0]?.getAttribute('aria-label')`), first);
  for (const [state, want] of [['Play', 1], ['Pause', 0]]) {
    if (await js(`${named}[0]?.getAttribute('aria-label')`) !== state) { await js(`${named}[0]?.click(), 1`); await wait(300); }
    await wait(1200);
    t.equal(`at rest, ${state === 'Play' ? 'paused: ▶ stays on it' : 'playing: no sign'}`, [await js(`${named}[0]?.getAttribute('aria-label')`), await signAt()], [state, want]);
  }
  t.ok('...with a ring around it', await js(`(() => { const s = getComputedStyle(${named}[0]); return s.outlineStyle === 'solid' && parseFloat(s.outlineWidth) >= 2; })()`));
}

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await b.close();
host.close(); host.closeAllConnections();
await exit(t.fails ? 1 : 0);
