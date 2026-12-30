// HOW MUCH A CLIP'S VIDEO READS, IN WEBKIT: the browser of every iPhone (docs/ui.md, "Clips").
//
//   npm run e2e -- only clipread
//
// REPORTED (Chad, 2026-12-29, iPhone on 5G): "Not going past 50%", with "Reading the episode, 730 MB so
// far" for a clip that needs 71 MB. The show's files are behind op3.dev, which answers with a redirect
// to another host. WebKit drops the Range header there when the page has a SERVICE WORKER, so the host
// sends the whole episode; and it goes on with a download that nobody reads. Chrome does neither, and
// WebKit without the service worker keeps the range, so only this test sees it.
//
// NOTHING LEAVES THIS MACHINE. The app is the real one with its real service worker. The page's `fetch`
// of the invented podcast host is turned to a door here, which redirects to a file on another origin.
// The file is one hour long and the clip is at minute 50, and what counts is what the HOST SENT.
//
// WHAT IT PINS:
//   1. The page has a service worker, and WebKit loses the range there. If this line is ever red, WebKit
//      is repaired and the rest of the file proves less.
//   2. The clip at minute 50 is made, from its right seconds, and the host sent little more than it
//      needs. The door is asked once, so op3.dev counts one download.
//   3. An end address that runs out half-way: a new one from the door, and the video is made.
//   4. A host that sends no parts: refused in plain words, with next to nothing sent.
//   5. A host that shows no Content-Range to a page (most of them): made too.
//   6. The sound alone, of the same file.
//   7. The show's cover is in the picture, also when the first address of it says nothing (Chad's first
//      posted video had none). With no cover at all the video is made, and the panel says what each address did.
// Playwright's WebKit has no AudioDecoder, which an iPhone has. The file's sound is plain PCM, which the
// video library reads without it, and the page is told that there is one.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { checker, exit, requireApp, wait } from './cdp.mjs';
import { SAVE_SHOW, itemOf } from './fixed-feeds.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { launchWebKit, webkitHere } from './webkit.mjs';

const APP = localAppUrl('http://localhost:3123');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clipread\`.`);
if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); await exit(2); }
const t = checker();

// ---- the file: one hour, about 250 MB --------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'bmb-clipread-'));
const FILE = join(dir, 'episode.mov');
const minute = join(dir, 'minute.mov');
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=60', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=60:sample_rate=16000',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'pcm_s16le', minute]);
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-stream_loop', '59', '-i', minute, '-c', 'copy', '-movflags', '+faststart', FILE]);
const SIZE = statSync(FILE).size;
const png = (color) => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=600x600`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-']);
const COVER = png('0xff00ff');
const OTHER = png('0x00ff00');
const START = 3000;
const LENGTH = 20;
/** The clip's own part, the index, and the parts of 4 MB that are asked at its edges and for its colours. */
const NEEDS = (SIZE / 3600) * LENGTH;
const ENOUGH = NEEDS + 30e6;

// ---- the podcast host ------------------------------------------------------------------------------
let sent = 0;
let asks = []; // [who, range]
/** `whole`: no parts. `hidden`: no Content-Range for the page. `ends`: an address is good for so many asks. */
let mode = {};
const uses = new Map();
const cors = () => ({ 'access-control-allow-origin': '*', ...(mode.hidden ? {} : { 'access-control-expose-headers': '*' }) });
const file = createServer((q, r) => {
  if (q.url === '/silent.png') return; // the line stands open and nothing comes
  if (q.url === '/slow.png') { setTimeout(() => { r.writeHead(200, { ...cors(), 'content-type': 'image/png' }); r.end(COVER); }, 3500); return; }
  if (q.url === '/other.png') { r.writeHead(200, { ...cors(), 'content-type': 'image/png' }); r.end(OTHER); return; }
  if (/^\/(cover|large)\.png$/.test(q.url)) { r.writeHead(200, { ...cors(), 'content-type': 'image/png' }); r.end(COVER); return; }
  if (q.method === 'OPTIONS') { asks.push(['preflight', '']); r.writeHead(204, { ...cors(), 'access-control-allow-headers': '*' }); r.end(); return; }
  const m = mode.whole ? null : /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? '');
  if (q.method === 'GET') {
    asks.push(['file', q.headers.range ?? 'NO RANGE']);
    uses.set(q.url, (uses.get(q.url) ?? 0) + 1);
    if (mode.ends && uses.get(q.url) > mode.ends) { asks.push(['ran out', q.url]); r.writeHead(403, cors()); r.end(); return; }
  }
  const from = m ? Number(m[1]) : 0;
  const to = Math.min(m?.[2] ? Number(m[2]) : SIZE - 1, SIZE - 1);
  if (from >= SIZE) { r.writeHead(416, cors()); r.end(); return; }
  r.writeHead(m ? 206 : 200, { ...cors(), 'content-type': 'video/quicktime', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${SIZE}` } : {}) });
  if (q.method === 'HEAD') { r.end(); return; }
  const body = createReadStream(FILE, { start: from, end: to, highWaterMark: 65536 });
  body.on('data', (d) => { sent += d.length; if (!r.write(d)) { body.pause(); r.once('drain', () => body.resume()); } });
  body.on('end', () => r.end());
  r.on('close', () => body.destroy());
});
let turn = 0;
const door = createServer((q, r) => {
  if (q.method === 'GET') asks.push(['door', q.headers.range ?? 'NO RANGE']);
  turn += q.method === 'GET' ? 1 : 0;
  r.writeHead(302, { 'access-control-allow-origin': '*', location: `http://127.0.0.1:${file.address().port}/f${turn}` });
  r.end();
});
await Promise.all([file, door].map((s) => new Promise((ok) => { s.listen(0, '127.0.0.1', ok); })));
const DOOR = `http://localhost:${door.address().port}/e/episode.mov`;
const count = (who) => asks.filter(([w]) => w === who).length;
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

// ---- the clip ----------------------------------------------------------------------------------------
const ID = 'e2eread001';
/** Clips whose cover is on the host here: `/api/art` refuses such an address, so the page asks it itself. */
const SILENT = 'e2eread002';
const NONE = 'e2eread003';
const SLOW = 'e2eread004';
/** Its copy of 1024 says nothing, and the one of 640 comes (the page's `fetch`, below). Its show has letters
 *  that stand in a file of the font that the page loads only when it needs them. */
const LARGE = 'e2eread005';
const IDS = [ID, SILENT, NONE, SLOW, LARGE];
const it = itemOf(SAVE_SHOW, 'On Camera');
const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
await db.query('delete from community_clips where id = any($1)', [IDS]);
const art = (name) => `http://127.0.0.1:${file.address().port}/${name}.png`;
for (const [id, episodeArt, showArt] of [[ID, undefined, art('cover')], [SILENT, art('silent'), art('cover')], [NONE, art('silent'), art('silent')], [SLOW, art('slow'), art('other')], [LARGE, undefined, art('large')]]) await db.query(`insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot) values ($1,$2,'e2e',$3,$4,$5,3600,$6,$7,'Far into it',$8)`,
  [id, randomBytes(32).toString('hex'), SAVE_SHOW.guid, it.guid, it.enclosure, START, START + LENGTH, { episodeTitle: it.title, showTitle: id === LARGE ? 'Łódź przędzę' : SAVE_SHOW.title, showArt, ...(episodeArt && { episodeArt }), video: { file: 'main', url: it.enclosure, type: 'video/mp4' } }]);

const { browser, page } = await launchWebKit();
const thrown = [];
// Two that are not the app's: a page that is left ends its own reads ahead, and the fence sends every relay socket to the closed port 9.
page.on('pageerror', (e) => { if (!/_rsc=.* due to access control checks|WebSocket port 9 blocked/.test(String(e))) thrown.push(String(e).slice(0, 200)); });
await page.addInitScript(({ from, to, cover }) => {
  localStorage.setItem('bmb:whats_new', 'x');
  if (typeof AudioDecoder === 'undefined') window.AudioDecoder = class { static isConfigSupported(config) { return Promise.resolve({ supported: false, config }); } };
  // How wide each word is when it is drawn into the picture. In WebKit `fonts.check` says yes to a file that
  // is not there, and `ctx.font` reads back without the weight: the text that was set is kept.
  window.__drawn = [];
  const { get, set } = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'font');
  Object.defineProperty(CanvasRenderingContext2D.prototype, 'font', { configurable: true, get, set(v) { this.asked = v; set.call(this, v); } });
  const draw = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (words, ...at) { window.__drawn.push([words, this.asked, this.measureText(words).width]); return draw.call(this, words, ...at); };
  const f = window.fetch;
  window.fetch = (u, init) => /api\/art.*large\.png/.test(u) ? (/w=1024/.test(u) ? new Promise(() => {}) : f.call(window, /w=640/.test(u) ? cover : u, init)) : f.call(window, String(u?.url ?? u).split('?')[0].replace(/^https:/, 'http:') === from ? to : u, init);
}, { from: it.enclosure.replace(/^https:/, 'http:'), to: DOOR, cover: art('cover') });

/** Not Playwright's own `waitForFunction`: it needs `eval`, which the app's rules for scripts refuse. */
const until = async (fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await page.evaluate(fn).catch(() => false)) return true; await wait(100); } return false; };
const text = (sel) => page.evaluate((s) => document.querySelector(s)?.innerText ?? '', sel);
const press = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e || e.disabled) return false; e.click(); return true; }, sel);
const shot = async (name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };
/** One press on MAKE, with the host as `how`. What came of it, and what the host saw. */
async function make(how, look = 'square', id = ID) {
  mode = how;
  await page.goto(`${APP}/clip/${id}`);
  if (!(await until(() => !!document.querySelector('[data-clip-save-video]')))) return { made: false, message: 'no button', said: [], sent: 0, asks: [] };
  await press('[data-clip-save-video]');
  await until(() => !!document.querySelector('[data-save-make]'));
  await press(`input[name=look][value=${look}]`);
  await wait(1200); // the HEAD that asks for the size
  sent = 0; asks = []; uses.clear();
  await page.evaluate(() => { window.__said = []; new MutationObserver(() => { const s = document.querySelector('[data-save-reading]')?.parentElement.innerText; if (s && window.__said.at(-1) !== s) window.__said.push(s); }).observe(document, { subtree: true, childList: true, characterData: true }); });
  await press('[data-save-make]');
  const end = Date.now() + 60_000;
  // A reader that has gone wild is stopped here: the test needs no 200 MB to be red.
  while (Date.now() < end && !(await page.evaluate(() => !!document.querySelector('[data-save-result]') || !!document.querySelector('[data-save-message]')?.innerText)) && sent < ENOUGH + 40e6) await wait(100);
  const out = { made: await page.evaluate(() => !!document.querySelector('[data-save-result]')), message: await text('[data-save-message]'), report: await text('[data-save-report]'), said: await page.evaluate(() => window.__said) };
  await press('[data-save-stop]');
  await wait(300);
  const all = { ...out, sent, asks: [...asks] };
  console.log(`  (the host sent ${mb(sent)} of ${mb(SIZE)} in ${count('file')} requests, ${count('door')} at the door; the clip is ${mb(NEEDS)}; ${all.report.replace(/\s+/g, ' ') || all.message || 'nothing said'})`);
  return all;
}
const seconds = () => page.evaluate(async () => { const v = document.querySelector('[data-save-result] video'); for (let i = 0; i < 50 && !(v.duration > 0); i += 1) await new Promise((r) => { setTimeout(r, 100); }); return [Math.round(v.duration), v.videoWidth]; });

/** The numbers of the key pictures in the made file. */
const keys = async () => {
  const b64 = await page.evaluate(async () => { const b = new Uint8Array(await (await fetch(document.querySelector('[data-save-result] video').src)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); });
  const made = join(dir, 'made.mp4');
  writeFileSync(made, Buffer.from(b64, 'base64'));
  return execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=flags', '-of', 'csv=p=0', made]).toString().trim().split('\n').flatMap((f, i) => (f.includes('K') ? [i] : []));
};

/** The middle of the cover's place in the square look, in the made video. */
const coverIsIn = () => page.evaluate(async () => {
  const v = document.querySelector('[data-save-result] video');
  v.currentTime = 1;
  await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
  const c = Object.assign(document.createElement('canvas'), { width: 1080, height: 1080 });
  const x = c.getContext('2d');
  x.drawImage(v, 0, 0, 1080, 1080);
  const [r, g, b] = x.getImageData(110, 118, 1, 1).data;
  return r > 200 && g < 60 && b > 200;
});

try {
  console.log('\n1. The fault of the browser');
  await page.goto(`${APP}/privacy`);
  await until(() => !!navigator.serviceWorker?.controller, 15000);
  await page.reload();
  t.ok('the page has the service worker of the app', await until(() => !!navigator.serviceWorker?.controller));
  const raw = await page.evaluate(async (u) => { const c = new AbortController(); const r = await fetch(u, { headers: { Range: 'bytes=1000-1999' }, signal: c.signal }); c.abort(); return [r.status, r.redirected]; }, DOOR);
  t.equal('WebKit loses the range on a redirect to another origin: the whole file comes', raw, [200, true]);

  console.log('\n2. A clip at minute 50 of an hour, behind a redirect');
  let out = await make({});
  t.ok('the video is made', out.made, out.message);
  t.ok('the host sent little more than the clip needs', out.sent < ENOUGH, `${mb(out.sent)} of ${mb(SIZE)}`);
  t.equal('the door was asked once', out.asks.filter(([w]) => w === 'door').length, 1);
  t.ok('...and every other request is a closed part', out.asks.filter(([w, r]) => w === 'file' && !/^bytes=\d+-\d+$/.test(r)).length <= 1, JSON.stringify(out.asks.slice(0, 5)));
  t.equal('no preflight', out.asks.filter(([w]) => w === 'preflight').length, 0);
  if (out.made) t.equal('it has the clip\'s length and a picture', await seconds(), [LENGTH, 720]);
  t.ok('the words of the read are whole sentences', out.said.length > 0 && out.said.every((s) => /[.…] Keep this page open\.$/.test(s)), JSON.stringify(out.said.at(-1)));
  await shot('webkit-made');

  console.log('\n3. The end address runs out half-way');
  out = await make({ ends: 3 });
  t.ok('the video is made', out.made, out.message);
  t.ok('...with new addresses from the door', out.asks.some(([w]) => w === 'ran out') && out.asks.filter(([w]) => w === 'door').length > 1);
  t.ok('...and little is sent', out.sent < ENOUGH + 20e6, mb(out.sent));

  console.log('\n4. A host that sends no parts');
  out = await make({ whole: true });
  t.ok('refused in plain words', !out.made && /sends the whole episode and not only the clip, which would use a lot of your data\. So no video was made, and another try will not help\./.test(out.message), out.message);
  t.ok('...and next to nothing was sent', out.sent < 12e6, mb(out.sent));
  t.ok('...and the words stand above the dock', await page.evaluate(() => { const m = document.querySelector('[data-save-message]').getBoundingClientRect(); const at = document.elementFromPoint(m.left + 4, m.bottom - 4); return m.top > 0 && !!at?.closest('[data-save-message]'); }));
  await shot('webkit-no-parts');

  console.log('\n5. A host that shows no Content-Range to a page');
  out = await make({ hidden: true });
  t.ok('the video is made', out.made, out.message);
  t.ok('...and little is sent', out.sent < ENOUGH, mb(out.sent));

  console.log('\n6. The sound alone');
  out = await make({}, 'sound');
  t.ok('the video is made', out.made, out.message);
  if (out.made) t.equal('...as large as the drawing, with the cover up to its edges', [await seconds(), await coverIsIn()], [[LENGTH, 1080], true]);
  // A second one can start a fault of WebKit: a cover of blocks at three times the bytes (`coverAsk`, make.ts).
  if (out.made) t.equal('...and one key picture, the first', await keys(), [0]);
  t.ok('...and little is sent', out.sent < ENOUGH, mb(out.sent));

  console.log('\n7. The cover');
  out = await make({});
  t.ok('the cover stands in the band over the picture', out.made && await coverIsIn(), out.report);
  t.ok('...and no word about it', !/No cover/.test(out.report), out.report);
  out = await make({}, 'square', SILENT);
  t.ok('its first address says nothing: the next one gives it', out.made && await coverIsIn(), out.report);
  await shot('webkit-cover');
  out = await make({}, 'square', SLOW);
  t.ok('...and slow but good: it is taken, not the one after it', out.made && await coverIsIn(), out.report);
  out = await make({}, 'sound', LARGE);
  t.ok('a sound look, and its large copy says nothing: the copy of 640 is in it', out.made && await coverIsIn() && !/No cover/.test(out.report), out.report);
  const wrong = await page.evaluate(async () => {
    const x = document.createElement('canvas').getContext('2d');
    const bad = [];
    for (const [words, font, wide] of window.__drawn) { await document.fonts.load(font, words); x.font = font; if (Math.abs(x.measureText(words).width - wide) > 0.1) bad.push([words, wide, x.measureText(words).width]); }
    return [window.__drawn.some(([words]) => words.includes('Łódź')), bad];
  });
  t.equal('...and every letter of its names is drawn in the font of the app', wrong, [true, []]);
  await shot('webkit-large-cover');
  out = await make({}, 'square', NONE);
  t.ok('no address gives it: the video is made', out.made && !(await coverIsIn()), out.message);
  t.ok('...and the panel says what each did', /No cover: 1 HTTP 502, 2 no answer\.$/.test(out.report), out.report);
  await shot('webkit-no-cover');
  t.equal('nothing threw', thrown, []);
} finally {
  await db.query('delete from community_clips where id = any($1)', [IDS]).catch(() => {});
  await db.end();
  await browser.close();
  for (const s of [file, door]) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
