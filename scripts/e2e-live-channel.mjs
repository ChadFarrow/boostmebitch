// THE CHANNEL OF A LIVE SHOW, AFTER THE APP WAS AWAY (`connectLiveValue`, lib/v4v/live-block.ts; `wake`).
//
//   npm run e2e -- only livechannel,livechannelwebkit      # Chrome, and Playwright's WebKit
//
// A phone can take the connection of a page that is away, for example while other audio plays, without a
// word to it. The app noticed after up to 45 s, and a new connection that hung cost 20 s each. In that time
// the seconds of a live show counted for nobody, or for the song before. What a real phone does is not
// proved here: the channel's lines in the playback log are for the next bug report.
//
// WHAT IT PINS, on a phone page, with a stand-in for the show's socket.io server on this machine. Other
// audio takes the sound, the page is away and no script of it runs, another song begins, and then the
// listener is back and presses PLAY:
//   1. A dead connection that nobody spoke of: one new one at once, and it names the song that is on.
//   2. New connections that hang: a new try after 5 s each time, and the song as soon as one answers.
//   3. The app comes and goes, and PLAY is pressed twice: one new connection, and never two at a time.
//   4. A good connection, and PLAY on a page that did not go away: no new one.
//   5. A live show with no channel, and an episode that is not live: no connection at all.
//   6. The channel's lines in the playback log: what it did and when, and no address, title or name.
//
// Not here: a real phone. How iOS ends the connection of a page that sleeps is not the same in a test.
import net from 'node:net';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const WEBKIT = process.argv.includes('--webkit');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only livechannel\`.`);
const t = checker();
const errors = [];

// --- the sound: 8 kHz silence ----------------------------------------------------------------
const SECONDS = 300;
const WAV = Buffer.alloc(44 + 8000 * SECONDS, 128);
WAV.write('RIFF', 0); WAV.writeUInt32LE(WAV.length - 8, 4); WAV.write('WAVE', 8); WAV.write('fmt ', 12);
WAV.writeUInt32LE(16, 16); WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22); WAV.writeUInt32LE(8000, 24);
WAV.writeUInt32LE(8000, 28); WAV.writeUInt16LE(1, 32); WAV.writeUInt16LE(8, 34); WAV.write('data', 36); WAV.writeUInt32LE(8000 * SECONDS, 40);
const sound = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m && m[2] ? Math.min(Number(m[2]), WAV.length - 1) : WAV.length - 1;
  res.writeHead(m ? 206 : 200, { ...cors, 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${WAV.length}` } : {}) });
  res.end(WAV.subarray(from, to + 1));
});
await new Promise((r) => sound.listen(0, '127.0.0.1', r));

// --- the channel, and the way to it -----------------------------------------------------------
const node = (n) => `02${String(n).padStart(64, '0')}`;
const pays = (who, n) => ({ type: 'lightning', method: 'keysend', recipients: [{ name: who, type: 'node', address: node(n), split: 100 }] });
const song = (title, n) => ({
  title, type: 'music', blockGuid: `block-${n}`, eventGuid: 'e2e', feedGuid: 'e2e-feed', itemGuid: `e2e-item-${n}`, settings: {},
  value: { type: 'lightning', method: 'keysend', destinations: pays(title, n).recipients },
});
const A = song('Song A', 31);
const B = song('Song B', 32);
let onAir = A;
const channel = new WebSocketServer({ host: '127.0.0.1', port: 0 });
channel.on('connection', (ws) => {
  ws.on('error', () => {});
  ws.send(`0${JSON.stringify({ sid: 'e2e', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000 })}`);
  ws.on('message', (m) => {
    const text = String(m);
    if (!text.startsWith('40')) return;
    ws.ns = text.slice(2).split(',')[0];
    ws.send(`40${ws.ns},{"sid":"e2e"}`);
    ws.send(`42${ws.ns},${JSON.stringify(['remoteValue', onAir])}`);
  });
});
await new Promise((r) => channel.on('listening', r));
function play(block) {
  onAir = block;
  for (const ws of channel.clients) if (ws.ns) ws.send(`42${ws.ns},${JSON.stringify(['remoteValue', block])}`);
}
// As The Split Kit does: the block again, every 5 s.
setInterval(() => play(onAir), 5000).unref();
/** Between the page and the channel. `hangs`: a new connection is taken, and nothing ever answers it. `refuses`: it is ended at once. */
const way = { hangs: false, refuses: false, asked: [], pairs: new Set(), most: 0 };
const gate = net.createServer((page) => {
  way.asked.push(Date.now());
  page.on('error', () => {});
  const pair = { page, dead: false };
  way.pairs.add(pair);
  way.most = Math.max(way.most, [...way.pairs].filter((p) => !p.dead).length);
  page.on('close', () => way.pairs.delete(pair));
  if (way.refuses) { page.destroy(); return; }
  if (way.hangs) { page.resume(); return; }
  const server = net.connect(channel.address().port, '127.0.0.1');
  server.on('error', () => {});
  page.on('data', (d) => { if (!pair.dead) server.write(d); });
  server.on('data', (d) => { if (!pair.dead) page.write(d); });
  page.on('close', () => server.destroy());
  server.on('close', () => { if (!pair.dead) page.destroy(); });
});
await new Promise((r) => gate.listen(0, '127.0.0.1', r));
/** What is open is dead from now on, and nobody says so. */
const dies = () => { for (const p of way.pairs) p.dead = true; };

// --- the show -----------------------------------------------------------------------------------
const guid = (k) => `bada5500-0000-4000-8000-00000000080${k}`;
const SHOW = { id: 900980, podcastGuid: guid(0), title: 'E2E Channel Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/c1.xml', value: pays('Show', 90) };
const item = (k, title, extra) => ({
  id: 99800 + k, guid: guid(k), podcastGuid: SHOW.podcastGuid, feedId: SHOW.id, title, episode: k, duration: 0,
  enclosureUrl: `http://127.0.0.1:${sound.address().port}/sound.wav?k=${k}`, enclosureType: 'audio/wav', value: SHOW.value, ...extra,
});
const live = { liveStatus: 'live', liveStartTime: Math.floor(Date.now() / 1000) - 600 };
const liveValue = { uri: `http://127.0.0.1:${gate.address().port}/event?event_id=e2e-secret-place`, protocol: 'socket.io' };
const ITEMS = [item(1, 'Live with a channel', { ...live, liveValue }), item(2, 'Live with no channel', live), item(3, 'Not live', { duration: SECONDS })];
const ANSWERS = {
  '/api/by-guid': { podcast: SHOW }, '/api/feed': { podcast: SHOW, episodes: ITEMS }, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] },
  '/api/item-value': { read: true, value: SHOW.value }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
  '/api/live-status': { ok: true, items: ITEMS.slice(0, 2).map((e) => ({ guid: e.guid, status: 'live' })) },
  '/api/live-value': { split: null, signal: 'none', value: SHOW.value, liveStatus: 'live' }, '/api/btc-usd': { usd: 90_000 },
};
const answer = (url) => JSON.stringify(ANSWERS[new URL(url).pathname] ?? {});
/** The page is away when the test says so, as far as the page can see it. */
const INIT = `(() => {
  ${SEEN_WHATS_NEW}
  ${PICK_WEBLN}
  let away = false;
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return away ? 'hidden' : 'visible'; } });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return away; } });
  window.__away = (v) => { away = v; document.dispatchEvent(new Event('visibilitychange')); if (!v) window.dispatchEvent(new Event('focus')); };
})();`;

async function chrome() {
  const { page } = await launchChrome({ name: 'livechannel', autoplay: true, args: ['--disable-gpu'] });
  const { send, js } = page;
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (m.method !== 'Fetch.requestPaused') return;
    send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(answer(m.params.request.url)).toString('base64') }).catch(() => {});
  });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  return { js, go: (url) => send('Page.navigate', { url }), fresh: async () => {}, close: async () => {} };
}
async function webkit() {
  const { launchWebKit, webkitHere } = await import('./webkit.mjs');
  if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
  let browser;
  let page;
  // A new browser for each part: on a second load in the same one, the app's page does not come up in this WebKit.
  const fresh = async () => {
    await browser?.close();
    ({ browser, page } = await launchWebKit());
    // Not the app's: a page that is left ends its own reads, and the fence sends every relay socket to the closed port 9.
    page.on('pageerror', (e) => { if (!/due to access control checks|WebSocket port 9 blocked/.test(String(e))) errors.push(String(e).slice(0, 300)); });
    await page.addInitScript(INIT);
    await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: answer(r.request().url()) }));
  };
  return { js: (expr) => page.evaluate(expr).catch(() => null), go: (url) => page.goto(url), fresh, close: () => browser?.close() };
}
const { js, go, fresh, close } = await (WEBKIT ? webkit() : chrome());
const until = async (expr, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await wait(50); } return false; };
const AU = `document.querySelector('${MINI_BAR} audio')`;
const button = (re) => `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`;
const PAYS = '(window.bmbLive?.().target?.payingTitle ?? null)';
const goes = () => until(`(() => { const a = ${AU}; return !!a && !a.paused && a.currentTime > 0; })()`);
const pressPlay = `(${button('/^Play$/')})?.click()`;

/** A fresh page that plays `title`. */
async function listen(title) {
  way.hangs = way.refuses = false; onAir = A;
  await fresh();
  await go(`${APP}/llms.txt`);
  await until('document.readyState === "complete"');
  await js('(localStorage.clear(), sessionStorage.clear(), 1)');
  await go(`${APP}/?podcast=${SHOW.podcastGuid}`);
  await until(`document.body?.textContent.includes(${JSON.stringify(title)})`, 30000);
  await wait(400);
  way.asked.length = 0; way.most = 0;
  await js(`(() => { const li = [...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === ${JSON.stringify(title)}));
    (li?.querySelector('button[data-row-play], button[aria-label^="Play "]') ?? li)?.click(); return 1; })()`);
  return goes();
}
/** Other audio takes the sound, and the app is not on the screen. Then no script of the page runs, as on a phone. */
async function otherAudio(seconds, meanwhile = () => {}) {
  await js(`(${AU}.pause(), window.__away(true), 1)`);
  meanwhile();
  await js(`(() => { for (const end = Date.now() + ${seconds * 1000}; Date.now() < end;); return 1; })()`);
}
const LOG = `(JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').filter((l) => / chan\\./.test(l)).map((l) => l.replace(/^\\S+ /, '')))`;
const open = () => [...way.pairs].filter((p) => !p.dead).length;

console.log('\n1. A connection that died while other audio played, and nobody said so');
{
  t.ok('the show plays, and the channel names its song', await listen('Live with a channel') && await until(`${PAYS} === 'Song A'`));
  t.equal('...over one connection', way.asked.length, 1);
  await otherAudio(6, () => { dies(); play(B); });
  const back = Date.now();
  await js(`(window.__away(false), ${pressPlay}, 1)`);
  const named = await until(`${PAYS} === 'Song B'`, 12000);
  console.log(`         ${named ? `the new song ${Date.now() - back} ms after he is back` : 'no new song in 12 s'}`);
  t.ok('back and PLAY: the song that is on now, within 3 s', named && Date.now() - back < 3000);
  t.ok('...and the sound goes on', await goes());
  await wait(1500);
  t.equal('...over one new connection', way.asked.length, 2);
  // Away right after it connected: too early for another one, and it comes later.
  await otherAudio(1, () => { dies(); play(A); });
  const again = Date.now();
  await js(`(window.__away(false), ${pressPlay}, 1)`);
  t.ok('away for a second, right after it connected: the song not more than 6 s after he is back', await until(`${PAYS} === 'Song A'`, 12000) && Date.now() - again < 6000, `${Date.now() - again} ms`);
  const log = (await js(LOG)).slice(0, 4);
  t.ok('the log: opened, its first block, opened again because he came back, its first block',
    /^chan\.open why=start tries=1 ms=\d+\|chan\.block ms=\d+ named=1\|chan\.open why=back tries=1 ms=\d+\|chan\.block ms=\d+ named=1$/.test(log.join('|')), log.join(' | '));
}

console.log('\n2. New connections hang for 12 s');
{
  await listen('Live with a channel'); await until(`${PAYS} === 'Song A'`);
  await otherAudio(6, () => { dies(); play(B); way.hangs = true; });
  way.asked.length = 0;
  const back = Date.now();
  await js(`(window.__away(false), ${pressPlay}, 1)`);
  await wait(12000);
  way.hangs = false;
  const named = await until(`${PAYS} === 'Song B'`, 15000);
  const tries = way.asked.map((at) => Math.round((at - back) / 100) / 10);
  console.log(`         tries at ${tries.join(', ')} s; ${named ? `the new song at ${((Date.now() - back) / 1000).toFixed(1)} s` : 'no new song'}`);
  t.ok('a new try not more than 11 s after the one before', named && tries.every((at, i) => at - (tries[i - 1] ?? 0) <= 11));
  t.ok('...and the new song not more than 11 s after the way is good', named && Date.now() - back < 23500);
  t.ok('...and at least two tries in the first 12 s', tries.filter((at) => at < 12).length >= 2, tries.join(', '));
  const log = (await js(LOG)).slice(2);
  t.ok('the log says that a connection timed out, once, and how many tries it took',
    /^chan\.fail why=timeout\|chan\.open why=back tries=[2-9] ms=\d{5}\|chan\.block ms=\d+ named=1$/.test(log.join('|')), log.join(' | '));
}

console.log('\n3. The app comes and goes, and PLAY is pressed twice');
{
  await listen('Live with a channel'); await until(`${PAYS} === 'Song A'`);
  await otherAudio(6, () => { dies(); play(B); });
  way.asked.length = 0; way.most = 0;
  for (let i = 0; i < 6; i++) { await js('(window.__away(false), 1)'); await wait(120); await js('(window.__away(true), 1)'); await wait(120); }
  await js(`(window.__away(false), ${pressPlay}, 1)`);
  await wait(200);
  await js(`((${button('/^Pause$/')})?.click(), 1)`); await wait(200);
  await js(`(${pressPlay}, 1)`);
  t.ok('the song that is on now', await until(`${PAYS} === 'Song B'`, 5000));
  await wait(1500);
  t.equal('one new connection, and never two at a time', { asked: way.asked.length, most: way.most, open: open() }, { asked: 1, most: 1, open: 1 });

  await otherAudio(6, () => { dies(); play(A); way.refuses = true; });
  way.asked.length = 0; way.most = 0;
  const from = Date.now();
  for (let i = 0; i < 16; i++) { await js('(window.__away(false), 1)'); await wait(100); await js('(window.__away(true), 1)'); await wait(100); }
  await js('(window.__away(false), 1)');
  const secs = (Date.now() - from) / 1000;
  way.refuses = false;
  // WebKit itself asks three times at once for one connection that is refused. That is one try.
  const tries = way.asked.filter((at, i) => i === 0 || at - way.asked[i - 1] > 100).map((at) => ((at - from) / 1000).toFixed(1));
  t.ok('the server refuses: about one try in a second, not one for each return', tries.length >= 2 && tries.length <= Math.ceil(secs) + 1, `tries at ${tries.join(', ')} s in ${secs.toFixed(1)} s, for 17 returns`);
  t.ok('...and the song, when it is there again', await until(`${PAYS} === 'Song A'`, 8000));
}

console.log('\n4. A good connection, and a page that stays on the screen');
{
  await listen('Live with a channel'); await until(`${PAYS} === 'Song A'`);
  for (let i = 0; i < 3; i++) {
    await js(`((${button('/^Pause$/')})?.click(), 1)`); await wait(600);
    await js(`(${pressPlay}, 1)`); await wait(600);
  }
  play(B);
  t.ok('a new song comes over it', await until(`${PAYS} === 'Song B'`, 3000));
  await wait(13000); // it looks one more time, 12 s after PLAY
  t.equal('no new connection for three pauses', way.asked.length, 1);
}

console.log('\n5. No channel');
for (const title of ['Live with no channel', 'Not live']) {
  t.ok(`${title}: it plays`, await listen(title));
  await otherAudio(1);
  await js(`(window.__away(false), ${pressPlay}, 1)`);
  t.ok('...and again after other audio', await goes());
  await wait(1000);
  t.equal('...with no connection and no line in the log', [way.asked.length, await js(LOG)], [0, []]);
}

console.log('\n6. What the log holds');
{
  await listen('Live with a channel'); await until(`${PAYS} === 'Song A'`);
  const lines = await js(LOG);
  t.ok('only what happened, why, how often and how long', lines.length > 0 && lines.every((l) => /^chan\.(open|lost|fail|block)( (why|tries|ms|named)=[a-z0-9]+)*$/.test(l)), lines.join(' | '));
}
t.equal('no error in the page', errors, []);

await close();
console.log(t.fails ? `\n${t.fails} of ${t.count} FAILED` : `\nall ${t.count} passed`);
await exit(t.fails ? 1 : 0);
