// THE WINDOW OF ONE SHOW: nothing in it is locked, and what it stores pays what it says (docs/streaming.md, "One show").
//
//   npm run e2e -- only streamfollow,streamfollowwebkit      # Chrome, and Playwright's WebKit
//   SHOTS=<folder> also writes pictures of the window; ONLY=1,3 runs those sections
//
// REPORTED (Chad, 2027-01-01, on his iPhone): "I was listening to Homegrown Hits last night and it's a music show so
// obviously I wanted to have my lightning payments set to per track and everything but now I'm listening to a normal
// podcast and I want to switch it over to per minute but I can't seem to get these toggles to change for this
// episode". While a show used the default, both rows were dead and no text said so. His design: "they use default
// doesn't lock the settings. It just is a button you can hit to just maybe pre-fill both of them with the amount."
//
// WHAT IT PINS, on a phone page (390 x 844):
//   1. His case, in the middle of an episode: one press on "Per minute", and the engine streams per minute, for that show only.
//   2. A number can be typed at once. "Use default amounts" fills both in, and touches no switch.
//   3. Streaming off: no pick and no number starts money, and the window says so. The switch of the show does.
//   4. A show with its own pick and number stops when streaming goes off in Settings; one that is off by itself stays off.
//   5. What a device has stored from before pays what it paid (`check:streamshow` has every mix).
//
// NO MONEY: the wallet is a WebLN stand-in that writes each keysend down and pays nothing. The page itself answers every
// `/api/*`, so both browsers run the same code, and the audio is silence from this machine.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { goSettings } from './settings-nav.mjs';

const APP = localAppUrl('http://127.0.0.1:4010');
const WEBKIT = process.argv.includes('--webkit');
const SHOTS = process.env.SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only streamfollow\`.`);
const t = checker();
const section = (s) => console.log(`\n${s}`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const runs = (n) => !ONLY.length || ONLY.includes(String(n));

// 10 sats a second by the minute: some seconds of the real clock are a payment.
const RATE = 600;
const TRACK = 300;

// ── The audio host: 8 kHz silence ────────────────────────────────────────────
const SECONDS = 700;
const WAV = Buffer.alloc(44 + 8000 * SECONDS, 128);
WAV.write('RIFF', 0); WAV.writeUInt32LE(WAV.length - 8, 4); WAV.write('WAVE', 8); WAV.write('fmt ', 12);
WAV.writeUInt32LE(16, 16); WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22); WAV.writeUInt32LE(8000, 24);
WAV.writeUInt32LE(8000, 28); WAV.writeUInt16LE(1, 32); WAV.writeUInt16LE(8, 34); WAV.write('data', 36); WAV.writeUInt32LE(8000 * SECONDS, 40);
const host = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), WAV.length - 1) : WAV.length - 1;
  res.writeHead(m ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${WAV.length}` } : {}) });
  res.end(WAV.subarray(from, to + 1));
});
await new Promise((r) => host.listen(Number(process.env.AUDIO_PORT ?? 0), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;

// ── Two shows that play songs. Only the first one is changed ─────────────────
const node = (n) => `02${String(n).padStart(64, '0')}`;
const pays = (name, n) => ({ type: 'lightning', method: 'keysend', recipients: [{ name, type: 'node', address: node(n), split: 100 }] });
const showOf = (n, title) => ({ id: 900980 + n, podcastGuid: `bada5500-0000-4000-8000-00000000040${n}`, title, author: 'e2e', medium: 'podcast', url: `https://feeds.example.invalid/f${n}.xml`, value: pays(title, 90 + n) });
const RADIO = showOf(1, 'Follow Radio');
const OTHER = showOf(2, 'Other Radio');
/** Ten minutes of talk, then one song: the test hears talk only. */
const SONG = { startTime: 600, duration: 90, remotePercentage: 90, title: 'A song', feedTitle: 'An album', feedMedium: 'music', remoteItem: { feedGuid: 'bada5500-0000-4000-8000-000000000409', itemGuid: 'bada5500-0000-4000-8000-000000000408' }, value: pays('Artist', 99) };
const itemOf = (show, k) => ({
  id: 99800 + k, guid: `bada5500-0000-4000-8000-00000000050${k}`, podcastGuid: show.podcastGuid, feedId: show.id, title: `${show.title} ${k}`, episode: k, duration: SECONDS,
  enclosureUrl: `${HOST}/f.wav?k=${k}`, enclosureType: 'audio/wav', value: show.value, valueTimeSplits: [(({ value: _, feedMedium: __, ...w }) => w)(SONG)],
});
const FEEDS = [RADIO, OTHER].map((podcast, i) => ({ podcast, episodes: [itemOf(podcast, i + 1)] }));

/** Runs in the page, before its own code. */
const PAGE = `(() => {
  ${SEEN_WHATS_NEW}
  ${PICK_WEBLN}
  const FEEDS = ${JSON.stringify(FEEDS)};
  const real = window.fetch;
  window.fetch = function (input, init) {
    const u = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href);
    if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return real.call(this, input, init);
    const json = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } }));
    if (/^\\/api\\/(nostr|lightning)\\//.test(u.pathname)) return json({ error: 'e2e' }, 503);
    const asked = [...u.searchParams.values()];
    const feed = FEEDS.find((f) => asked.some((a) => [f.podcast.podcastGuid, String(f.podcast.id), f.podcast.url, f.episodes[0].guid, String(f.episodes[0].id)].includes(a))) ?? FEEDS[0];
    const ep = feed.episodes[0];
    return json({
      '/api/by-guid': { podcast: feed.podcast }, '/api/episode-by-guid': { episode: ep }, '/api/feed': feed, '/api/audio-probe': { status: 206 },
      '/api/value-splits': { splits: [${JSON.stringify(SONG)}] }, '/api/item-value': { read: true, value: ep.value, valueTimeSplits: ep.valueTimeSplits },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false }, '/api/live-status': { ok: true, items: [] }, '/api/btc-usd': { usd: 90000 },
    }[u.pathname] ?? {});
  };
  window.__legs = [];
  window.webln = {
    enabled: true, enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e', pubkey: '${node(1)}' }, methods: ['keysend', 'getBalance'] }),
    getBalance: async () => ({ balance: 1000000, currency: 'sats' }),
    sendPayment: async () => { throw new Error('e2e: no invoice is paid here'); },
    keysend: async (a) => { window.__legs.push({ to: a.destination, sats: Number(a.amount) }); return { preimage: '00'.repeat(32) }; },
  };
})();`;

// ── The two browsers ─────────────────────────────────────────────────────────
async function chrome() {
  const { page } = await launchChrome({ name: 'streamfollow', autoplay: true, args: ['--disable-gpu'] });
  const { send, js } = page;
  await send('Page.enable'); await send('Runtime.enable');
  const size = (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: width < 640 });
  await size(390);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
  return {
    js, size, go: (url) => send('Page.navigate', { url }), close: async () => {},
    press: async ({ x, y }) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); },
    type: (text) => send('Input.insertText', { text }),
    picture: async () => { const r = await send('Page.captureScreenshot', { format: 'png' }); return Buffer.from((r.result ?? r).data, 'base64'); },
  };
}
async function webkit() {
  const { launchWebKit, webkitHere } = await import('./webkit.mjs');
  if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
  const { browser, page } = await launchWebKit();
  await page.addInitScript(PAGE);
  return {
    js: (expr) => page.evaluate(expr).catch(() => null), size: (width) => page.setViewportSize({ width, height: 844 }),
    go: (url) => page.goto(url, { waitUntil: 'commit' }), close: () => browser.close(),
    press: ({ x, y }) => page.touchscreen.tap(x, y), type: (text) => page.keyboard.insertText(text), picture: () => page.screenshot(),
  };
}
const { js, go, close, size, press, type, picture } = await (WEBKIT ? webkit() : chrome());
const until = async (expr, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await wait(50); } return false; };
/** A press of a finger in the middle of `expr`, on what really stands there. */
async function tap(expr) {
  if (!await until(`!!(${expr})`, 10000)) { t.fail(`nothing to press: ${expr}`); return; }
  await js(`((${expr}).scrollIntoView({ block: 'center' }), 1)`);
  await wait(400); // a window slides in, and the page scrolls
  const at = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await press(at);
  await wait(250);
}
const shot = async (name) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}-${WEBKIT ? 'webkit' : 'chrome'}.png`), await picture()); };

// ── What the page says and does ──────────────────────────────────────────────
const AU = `document.querySelector('${MINI_BAR} audio')`;
const button = (name) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${name}.test(b.getAttribute('aria-label') ?? ''))`;
const playing = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0.2; })()`, 20000);
/** What the mini-player says about streaming, or null. */
const says = () => js(`document.querySelector('${MINI_BAR} [title^="Streaming "]')?.title ?? null`);
const legs = () => js('window.__legs');
const stored = () => js(`Object.fromEntries(Object.keys(localStorage).filter((k) => /^bmb:stream_(on|mode|rate|amount)/.test(k)).sort().map((k) => [k.slice(11), localStorage.getItem(k)]))`);
const waiting = () => js(`Object.keys(localStorage).filter((k) => k.startsWith('bmb:stream_pending')).flatMap((k) => Object.values(JSON.parse(localStorage.getItem(k)).buckets)).reduce((a, b) => a + b, 0) / 1000`);
const WINDOW = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].at(-1)`;
const ROW = (unit) => `${WINDOW}?.querySelector('[data-stream-amount="${unit}"]')`;
const SWITCH = (unit) => `${ROW(unit)}?.querySelector('[role="switch"]')`;
const named = (re) => `[...(${WINDOW}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
const FILL = named('/^Use default amounts$/i');
const BACK = named('/^Use the switch in Settings again/i');
const MAIN = `${WINDOW}?.querySelector('[role="switch"][aria-label="Streaming payments"]')`;
const words = () => js(`${WINDOW}?.textContent.replace(/\\s+/g, ' ') ?? ''`);
const look = () => js(`(() => {
  const row = (r) => ({ box: r.querySelector('[data-row-onoff]').textContent, sats: r.querySelector('input').value });
  return { on: ${MAIN}.getAttribute('aria-checked') === 'true', minute: row(${ROW('rate')}), track: row(${ROW('track')}), dead: ${WINDOW}.querySelectorAll('button:disabled, input:disabled').length };
})()`);
/** A number typed into a row. The focus stays in the field. */
async function typeIn(unit, text) {
  await tap(`${ROW(unit)}.querySelector('input')`);
  await js(`(${ROW(unit)}.querySelector('input').select(), 1)`);
  await type(text);
  await wait(200);
}

async function open(show) {
  await go(`${APP}/?podcast=${show.podcastGuid}`);
  t.ok(`${show.title} opens`, await until(`document.contentType === 'text/html' && document.body?.textContent.includes('${show.title} ${show === RADIO ? 1 : 2}')`, 30000));
  await wait(600);
}
async function fresh(seed) {
  await go(`${APP}/llms.txt`);
  await until(`location.pathname === '/llms.txt' && document.readyState === 'complete'`);
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify({ 'bmb:rail_pref': 'webln', ...seed })})) localStorage.setItem(k, v); return 1; })()`);
  await open(RADIO);
}
const play = async (show) => {
  const title = `${show.title} ${show === RADIO ? 1 : 2}`;
  await tap(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === '${title}')); return li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; })()`);
  return playing();
};
async function openWindow() {
  await tap(`document.querySelector('button[aria-label="More for this show"]')`);
  await tap(`[...document.querySelectorAll('button[aria-haspopup="dialog"]')].find((b) => /STREAM/.test(b.textContent))`);
  await until(`!!${ROW('track')}`, 8000);
  await wait(400);
}
const closeWindow = async () => { await js(`(${WINDOW}.querySelector('button[aria-label="Close"]').click(), 1)`); await until(`!${WINDOW}`, 5000); await wait(300); };
/** Pause, and press play: what is owed goes out at that press. Then time for a second payment. */
async function settle() {
  await tap(button('/^Pause$/'));
  await until(`${AU}?.paused === true`, 5000);
  await wait(1200);
  await tap(button('/^Play$/'));
  await playing();
  await wait(2500);
}
const SEED = (o = {}) => ({ 'bmb:stream_on': '1', 'bmb:stream_mode': 'track', 'bmb:stream_rate': String(RATE), 'bmb:stream_amount': String(TRACK), ...o });
const THE_DEFAULT = { on: '1', mode: 'track', rate: String(RATE), amount: String(TRACK) };
/** What is stored: the default, and beside it `o` of the show. */
const withShow = (o, d = THE_DEFAULT) => ({ ...d, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [`${k}:${RADIO.podcastGuid}`, v])) });
const holds = async (label, want) => { const got = await stored(); t.equal(label, Object.entries(got).sort(), Object.entries(want).sort()); };
const mark = () => until(`!!document.querySelector('${MINI_BAR} [title^="Streaming "]')`, 8000);

const g = RADIO.podcastGuid;
// ─────────────────────────────────────────────────────────────────────────────
if (runs(1)) {
  section('1. In the middle of an episode, per track by default: one press on "Per minute"');
  await fresh(SEED());
  t.ok('the episode plays', await play(RADIO));
  await mark();
  t.ok('the player says the amount per track', /^Streaming 300 sats\/track/.test(await says() ?? ''), await says());
  await openWindow();
  await shot('1-default');
  let v = await look();
  t.equal('the window shows the default, and nothing in it is dead', v, { on: true, minute: { box: 'Off', sats: '600' }, track: { box: 'On', sats: '300' }, dead: 0 });
  t.equal('a screen reader hears why it is on', await js(`document.getElementById(${MAIN}.getAttribute('aria-describedby'))?.textContent`), 'On, as in Settings. Turn streaming off there and this show stops too.');
  t.ok('...it says why it is on, what goes out, and where the default is', /On, as in Settings\. Turn streaming off there and this show stops too\./.test(await words()) && /Sends 300 sats at the end of each song/.test(await words())
    && /Both numbers are your default amounts\. You set those in Settings, Wallet and payments\./.test(await words()), await words());
  t.equal('...and there is no "Use default amounts", because they are', await js(`!!(${FILL})`), false);
  await tap(SWITCH('rate'));
  await tap(SWITCH('track'));
  await holds('per minute, and back to per track as the default is: the show has no pick of its own', THE_DEFAULT);
  await tap(SWITCH('rate'));
  v = await look();
  t.equal('one press: per minute is on for this show, and per track is off', [v.on, v.minute.box, v.track.box], [true, 'On', 'Off']);
  t.ok('...the line says so', /Streams 600 sats\/min on this show\./.test(await words()), await words());
  await holds('...only the pick of this show is stored: no ON of its own, no number', withShow({ mode: 'rate' }));
  await shot('2-per-minute');
  await closeWindow();
  t.equal('the talk so far was no whole part, so nothing was paid', await legs(), []);
  await wait(6000);
  t.ok('the player says 600 sats a minute', /^Streaming 600 sats\/min/.test(await says() ?? ''), await says());
  await settle();
  const paid = await legs() ?? [];
  const sats = paid.reduce((n, l) => n + l.sats, 0);
  t.ok('the engine streams per minute: 10 sats for each second after the press, to the show', paid.length > 0 && paid.every((l) => l.to === node(91)) && sats >= 50 && sats <= 130, JSON.stringify(paid));

  await open(OTHER);
  await openWindow();
  v = await look();
  t.equal('another show still has the default: per track', [v.track.box, v.minute.box], ['On', 'Off']);
  await closeWindow();
  t.ok('...it plays', await play(OTHER));
  await until(`/sats.track/.test(document.querySelector('${MINI_BAR} [title^="Streaming "]')?.title ?? '')`, 8000);
  t.ok('...and streams per track', /^Streaming 300 sats\/track/.test(await says() ?? ''), await says());
}

// ─────────────────────────────────────────────────────────────────────────────
if (runs(2)) {
  section('2. The numbers, and "Use default amounts"');
  await fresh(SEED({ 'bmb:stream_mode': 'rate' }));
  t.ok('the episode plays', await play(RADIO));
  await openWindow();
  await typeIn('rate', '900');
  t.ok('a number can be typed at once, and the line says it', /Streams 900 sats\/min on this show\./.test(await words()), await words());
  t.ok('...the button comes, with the two defaults beside it', await js(`!!(${FILL})`) && /600 sats\/min, 300 sats\/track/.test(await words()), await words());
  await tap(`${WINDOW}.querySelector('h3')`);
  await js(`(document.activeElement?.blur(), 1)`);
  await wait(200);
  await holds('...it is the number of this show, with no ON of its own', withShow({ rate: '900', on: '-' }, { ...THE_DEFAULT, mode: 'rate' }));
  await wait(1200);
  t.ok('...and the player says it too', /^Streaming 900 sats\/min/.test(await says() ?? ''), await says());
  await typeIn('track', '500');
  await shot('3-own-numbers');
  await tap(FILL);
  let v = await look();
  t.equal('one press: both numbers are the defaults, also over one that is only typed; the switch and the pick are as they were', v, { on: true, minute: { box: 'On', sats: '600' }, track: { box: 'Off', sats: '300' }, dead: 0 });
  t.ok('...it says what it did, and the focus is there', /Done: both numbers are your default amounts now\./.test(await js('document.activeElement?.textContent ?? ""')), await words());
  await shot('4-filled');
  await closeWindow();
  await holds('...and nothing of this show is stored, also after the window closes', { ...THE_DEFAULT, mode: 'rate' });
  await wait(1200);
  t.ok('...the player says 600 again', /^Streaming 600 sats\/min/.test(await says() ?? ''), await says());
}

// ─────────────────────────────────────────────────────────────────────────────
if (runs(3)) {
  section('3. Streaming is off: no press starts money but the one on the switch');
  await fresh(SEED({ 'bmb:stream_on': '0' }));
  const OFF = { ...THE_DEFAULT, on: '0' };
  t.ok('the episode plays', await play(RADIO));
  await openWindow();
  t.ok('the window says that nothing goes out, and how to change that', /Off, as in Settings, so no sats go out\. To stream only this show, press this switch\./.test(await words()), await words());
  await shot('5-off');
  await tap(SWITCH('rate'));
  await typeIn('rate', '900');
  await tap(SWITCH('track'));
  await tap(SWITCH('rate'));
  let v = await look();
  t.equal('picks and a number: the switch stays off, and the row says "Picked"', v, { on: false, minute: { box: 'Picked', sats: '900' }, track: { box: 'Off', sats: '300' }, dead: 0 });
  t.ok('...the window still says that nothing goes out, here and at the row', /Off, as in Settings, so no sats go out\./.test(await words()) && /Streaming is off for this show, so this pays nothing\./.test(await words()), await words());
  await shot('6-off-per-minute');
  await closeWindow();
  await wait(5000);
  await settle();
  t.equal('...and nothing is paid, nothing waits, and the player has no mark', [await legs(), await waiting(), await says()], [[], 0, null]);
  await openWindow();
  await tap(MAIN);
  t.ok('the switch of the show starts it, and the window says so', (await look()).on && /On for this show, whatever the switch in Settings says\./.test(await words()) && /Streams 900 sats\/min on this show\./.test(await words()), await words());
  await shot('7-on-by-itself');
  await holds('...that is its own ON', withShow({ on: '1', mode: 'rate', rate: '900' }, OFF));
  await wait(1200);
  t.ok('...and the player says it', /^Streaming 900 sats\/min/.test(await says() ?? ''), await says());
  t.ok('the way back names what comes', /^Use the switch in Settings again \(off\)$/.test((await js(`${BACK}?.textContent.trim() ?? ''`))), await words());
  await tap(BACK);
  t.ok('...one press: off as in Settings, and the pick and the number stay', !(await look()).on && (await look()).minute.sats === '900' && /Off, as in Settings/.test(await words()), await words());
  await holds('...the show has no ON or OFF any more', withShow({ on: '-', mode: 'rate', rate: '900' }, OFF));
  await closeWindow();
}

// ─────────────────────────────────────────────────────────────────────────────
if (runs(4)) {
  section('4. Streaming goes off in Settings');
  const inSettings = async () => { t.ok('Settings, Wallet and payments', await goSettings(js, 'wallet')); await tap(`document.querySelector('[data-settings-group="wallet"] [data-menu-row="streaming"]')`); await wait(1200); };
  await fresh({ ...SEED(), [`bmb:stream_mode:${RADIO.podcastGuid}`]: 'rate', [`bmb:stream_rate:${RADIO.podcastGuid}`]: '900', [`bmb:stream_on:${RADIO.podcastGuid}`]: '-' });
  t.ok('a show with its own pick and number plays', await play(RADIO));
  await mark();
  t.ok('...and streams them', /^Streaming 900 sats\/min/.test(await says() ?? ''), await says());
  await inSettings();
  t.equal('streaming goes off there: this show stops too', [(await stored()).on, await says()], ['0', null]);
  await inSettings();
  await mark();
  await tap(`document.querySelector('[data-settings-group="wallet"] [data-stream-amount="track"] [role="switch"]')`);
  const line = await js(`document.querySelector('[data-settings-group="wallet"] [data-menu-row="streaming"]')?.textContent ?? ''`);
  t.ok('on again, and both amounts off there: Settings says that this show still streams, and it does',
    /nothing streams by default — but 1 show with a setting of its own still streams\./.test(line) && /^Streaming 900 sats\/min/.test(await says() ?? ''), `${line} | ${await says()}`);
  await tap(`document.querySelector('[data-settings-group="wallet"] [data-stream-amount="track"] [role="switch"]')`);
  t.ok('...and on again', /^Streaming 900 sats\/min/.test(await says() ?? ''), await says());
  await open(RADIO);
  await openWindow();
  await tap(MAIN);
  t.ok('the show goes off by its own switch, and the window says that it stays off', /Off for this show, whatever the switch in Settings says\. No sats go out\./.test(await words()), await words());
  await shot('8-off-by-itself');
  await tap(SWITCH('track'));
  await typeIn('track', '500');
  await tap(FILL);
  await closeWindow();
  t.ok('...it plays', await play(RADIO));
  await wait(2500);
  t.equal('...whatever else is pressed: no mark in the player', [await says(), (await stored())[`on:${RADIO.podcastGuid}`]], [null, '0']);
}

// ─────────────────────────────────────────────────────────────────────────────
if (runs(5)) {
  section('5. What a device has stored from before');
  for (const [what, seed, want] of [
    ['its own ON and number, streaming off', SEED({ 'bmb:stream_on': '0', [`bmb:stream_on:${g}`]: '1', [`bmb:stream_rate:${g}`]: '900', [`bmb:stream_mode:${g}`]: 'rate' }), /^Streaming 900 sats\/min/],
    ['its own ON, per track with its own amount', SEED({ 'bmb:stream_mode': 'rate', [`bmb:stream_on:${g}`]: '1', [`bmb:stream_rate:${g}`]: '600', [`bmb:stream_mode:${g}`]: 'track', [`bmb:stream_amount:${g}`]: '500' }), /^Streaming 500 sats\/track/],
    ['its own OFF, streaming on', SEED({ [`bmb:stream_on:${g}`]: '0', [`bmb:stream_rate:${g}`]: '900' }), null],
    ['a pick alone, streaming on', SEED({ [`bmb:stream_mode:${g}`]: 'rate' }), /^Streaming 600 sats\/min/],
    ['a number alone, which no build ever paid', SEED({ 'bmb:stream_mode': 'rate', [`bmb:stream_rate:${g}`]: '9000' }), /^Streaming 600 sats\/min/],
    ['...with streaming off', SEED({ 'bmb:stream_on': '0', 'bmb:stream_mode': 'rate', [`bmb:stream_rate:${g}`]: '9000' }), null],
  ]) {
    await fresh(seed);
    const was = await stored();
    await play(RADIO);
    if (want) await mark(); else await wait(2500);
    const line = await says();
    await openWindow();
    const window = await look();
    const shown = !window.on ? null : window.minute.box === 'On' ? `Streaming ${window.minute.sats} sats/min` : `Streaming ${window.track.sats} sats/track`;
    t.ok(`${what}: the player and the window say what it paid`, want ? want.test(line ?? '') && want.test(shown ?? '') : line === null && shown === null, JSON.stringify([line, shown]));
    await closeWindow();
    await holds('...and looking at it stored nothing', was);
  }
  // A build from before copied the default's number into a show that somebody turned on.
  await fresh(SEED({ 'bmb:stream_mode': 'rate', [`bmb:stream_on:${g}`]: '1', [`bmb:stream_rate:${g}`]: String(RATE) }));
  await openWindow();
  t.ok('its own number, the same as the default: the window does not call it the default, and offers the way back', await js(`!!(${FILL})`) && /The same numbers today, but this show keeps its own sats per minute\. A change of that number in Settings does not reach it\./.test(await words()), await words());
  await shot('11-same-number-as-default');
  await tap(FILL);
  t.ok('...after that press it is', !await js(`!!(${FILL})`) && /Done: both numbers are your default amounts now\./.test(await words()), await words());
  await holds('...and only its ON is left', withShow({ on: '1' }, { ...THE_DEFAULT, mode: 'rate' }));
  for (const [what, own, line] of [
    ['per track alone', { [`bmb:stream_amount:${g}`]: String(TRACK) }, /but this show keeps its own sats per track\. A change of that number in Settings does not reach it\./],
    ['both', { [`bmb:stream_rate:${g}`]: String(RATE), [`bmb:stream_amount:${g}`]: String(TRACK) }, /but a change in Settings does not reach this show\./],
  ]) {
    await fresh(SEED({ 'bmb:stream_mode': 'rate', [`bmb:stream_on:${g}`]: '1', ...own }));
    await openWindow();
    t.ok(`its own number ${what}: the line names it`, line.test(await words()), await words());
  }
}

// ─────────────────────────────────────────────────────────────────────────────
if (runs(6)) {
  section('6. The window on a phone, and at a desk');
  // A new page for each width: WebKit's phone goes wrong on ANY page that was wide and gets narrow again (390, 1280, 390:
  // 4016 px of sideways scroll and a zoom of 0.3, on a show page with no window), and no phone does that.
  for (const width of [390, 320, 1280]) {
    await size(width);
    await fresh(SEED({ [`bmb:stream_on:${g}`]: '1', [`bmb:stream_rate:${g}`]: '900' }));
    await openWindow();
    await shot(`9-on-by-itself-${width}`);
    t.equal(`${width} px: no sideways scroll, and each thing to press is ${width < 640 ? 44 : 24} px high`, await js(`[document.documentElement.scrollWidth - document.documentElement.clientWidth, ${WINDOW}.scrollWidth - ${WINDOW}.clientWidth,
      [${FILL}, ${BACK}, ${MAIN}, ${SWITCH('rate')}, ${SWITCH('track')}].filter((e) => { const r = e.getBoundingClientRect(); return r.height < ${width < 640 ? 43.5 : 24} || r.right > innerWidth; }).length]`), [0, 0, 0]);
  }
  if (SHOTS) {
    await size(390);
    await fresh(SEED({ 'bmb:theme': 'light', [`bmb:stream_on:${g}`]: '0' }));
    await openWindow();
    await shot('10-off-by-itself-light');
    await size(1280);
    await fresh(SEED({ 'bmb:stream_mode': 'rate', [`bmb:stream_on:${g}`]: '1', [`bmb:stream_rate:${g}`]: String(RATE) }));
    await openWindow();
    await shot('11-same-number-as-default-1280');
  }
}

console.log(t.fails ? `\n${t.fails} of ${t.count} stream-follow checks FAILED.` : `\nAll ${t.count} stream-follow checks passed.`);
await close();
host.closeAllConnections();
host.close();
await exit(t.fails ? 1 : 0);
