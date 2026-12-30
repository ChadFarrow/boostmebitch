// THE SOUND LOOKS OF A VIDEO CLIP READ THE SOUND, AND NOT THE PICTURE (docs/ui.md, "Clips").
//
//   npm run e2e -- only clipsound
//
// WHY (Chad, 2026-12-29, "yes, use the smaller audio file when the timing matches"): the cover and the waveform
// of a clip of two minutes took 83 MB from the podcast host. The MP3 of that episode has other times than
// its video, so the sound comes out of the video file, piece by piece.
//
// NOTHING LEAVES THIS MACHINE. The page's `fetch` of the invented podcast host is turned to a door here, as
// op3.dev stands before many shows, and the door redirects to a file on another origin. What counts is what
// the HOST SENT. The file is five minutes with a picture of 3 Mbit a second, and its sound is another tone every
// ten seconds, so the made video says which seconds of the episode it holds.
//
// WHAT IT PINS, in Chrome and in Playwright's WebKit with the app's service worker (which loses the range on
// the redirect, `e2e:clipread` 1):
//   1. The video has the clip's own seconds, and the host sent little more than the sound and its table. The panel
//      said about that much before the press. The door is asked once, not once for each piece.
//   2. A line that breaks half-way: made all the same, still without the picture, and one new address.
//   3. A host that gives no small parts: read with the picture, as before.
//   4. STOP while the pieces come: it ends, and nothing more is asked.
// Chrome gets an MP4 with AAC and its index at the start. WebKit gets a MOV with plain PCM, which it reads
// without the decoder that Playwright's build does not have, and with its index at the end.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, MovOutputFormat, Mp4OutputFormat, Output, QTFF, WAVE } from 'mediabunny';
import pg from 'pg';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { SAVE_SHOW, itemOf } from './fixed-feeds.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { launchWebKit, webkitHere } from './webkit.mjs';

const APP = localAppUrl('http://localhost:3123');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clipsound\`.`);
if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); await exit(2); }
const t = checker();

// ---- the files --------------------------------------------------------------------------------------
const LONG = 300;
const START = 155;
const LENGTH = 30;
/** The tone at a second of the episode. */
const toneAt = (sec) => 400 + 40 * Math.floor(sec / 10);
const dir = mkdtempSync(join(tmpdir(), 'bmb-clipsound-'));
const ff = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
const at = (name) => join(dir, name);
ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=20,noise=alls=30:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-b:v', '3M', '-minrate', '3M', '-maxrate', '3M', '-bufsize', '3M', at('short.mp4'));
ff('-stream_loop', String(LONG / 20 - 1), '-i', at('short.mp4'), '-c', 'copy', at('picture.mp4'));
ff('-f', 'lavfi', '-i', `aevalsrc='0.4*sin(2*PI*(400+40*floor(t/10))*t)':s=16000:d=${LONG}`, at('sound.wav'));
ff('-i', at('sound.wav'), '-ar', '48000', '-c:a', 'aac', '-b:a', '96k', at('sound.m4a'));
/** The picture and a sound in one file, with half a second of sound in each piece, as a podcast's video has it. ffmpeg would put a crumb after each picture. */
async function joined(sound, format) {
  const target = new BufferTarget();
  const output = new Output({ format, target });
  const tracks = [];
  for (const [name, kind] of [['picture.mp4', 'video'], [sound, 'audio']]) {
    const input = new Input({ formats: [MP4, QTFF, WAVE], source: new BlobSource(new Blob([readFileSync(at(name))])) });
    const track = kind === 'video' ? await input.getPrimaryVideoTrack() : await input.getPrimaryAudioTrack();
    const source = new (kind === 'video' ? EncodedVideoPacketSource : EncodedAudioPacketSource)(await track.getCodec());
    if (kind === 'video') output.addVideoTrack(source); else output.addAudioTrack(source);
    tracks.push({ source, packets: new EncodedPacketSink(track).packets(), meta: { decoderConfig: await track.getDecoderConfig() } });
  }
  await output.start();
  await Promise.all(tracks.map(async ({ source, packets, meta }) => { for await (const p of packets) await source.add(p, meta); source.close(); }));
  await output.finalize();
  return Buffer.from(target.buffer);
}
const FILES = { chrome: await joined('sound.m4a', new Mp4OutputFormat({ fastStart: 'in-memory' })), webkit: await joined('sound.wav', new MovOutputFormat({ fastStart: false })) };
const COVER = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0xff00ff:size=600x600', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-']);
let FILE = FILES.chrome;

// ---- the podcast host ---------------------------------------------------------------------------------
let sent = 0; // of answers to a range. WebKit's first question loses it, and what runs out of that line on this machine says nothing of a phone
let asks = []; // [who, range]
/** `breaks`: after so many parts the line is away for a second and the address is gone. `crumbs: false`: no small parts of the sound. `slow`: ms before an answer. */
let mode = {};
let now = 0; // requests that the file is answering
let most = 0;
let gone = '';
let awayUntil = 0;
const cors = { 'access-control-allow-origin': '*' };
const SMALL = 100_000;
const file = createServer(async (q, r) => {
  if (q.url === '/cover.png') { r.writeHead(200, { ...cors, 'content-type': 'image/png' }); r.end(COVER); return; }
  const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = Math.min(m?.[2] ? Number(m[2]) : FILE.length - 1, FILE.length - 1);
  if (q.method === 'GET') {
    asks.push(['file', q.headers.range ?? 'NO RANGE']);
    if (mode.breaks && asks.filter(([w]) => w === 'file').length === mode.breaks) { gone = q.url; awayUntil = Date.now() + 1000; }
    if (Date.now() < awayUntil) { q.socket.destroy(); return; }
    if (q.url === gone) { r.writeHead(403, cors); r.end(); return; }
    // Far into the file, so the tables come and the pieces do not.
    if (mode.crumbs === false && m && from > FILE.length / 4 && from < FILE.length * 0.9 && to - from < SMALL) { r.writeHead(404, cors); r.end(); return; }
    now += 1; most = Math.max(most, now);
    await wait(mode.slow ?? 15);
    now -= 1;
  }
  if (from >= FILE.length) { r.writeHead(416, cors); r.end(); return; }
  r.writeHead(m ? 206 : 200, { ...cors, 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${FILE.length}` } : {}) });
  if (q.method === 'HEAD') { r.end(); return; }
  // Block by block, so that a whole file that nobody wants stops with its line.
  for (let i = from; i <= to && !r.destroyed; i += 65536) {
    const b = FILE.subarray(i, Math.min(i + 65536, to + 1));
    if (m) sent += b.length;
    if (!r.write(b)) await new Promise((ok) => { const go = () => { r.off('drain', go); r.off('close', go); ok(); }; r.on('drain', go); r.on('close', go); });
  }
  r.end();
});
let turn = 0;
const door = createServer((q, r) => {
  if (q.method === 'GET') { asks.push(['door', q.headers.range ?? 'NO RANGE']); turn += 1; }
  if (Date.now() < awayUntil) { q.socket.destroy(); return; }
  r.writeHead(302, { ...cors, location: `http://127.0.0.1:${file.address().port}/f${turn}` });
  r.end();
});
await Promise.all([file, door].map((s) => new Promise((ok) => { s.listen(0, '127.0.0.1', ok); })));
const DOOR = `http://localhost:${door.address().port}/e/episode.mp4`;
const count = (who) => asks.filter(([w]) => w === who).length;
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

// ---- the clip ------------------------------------------------------------------------------------------
const ID = 'e2esound01';
const it = itemOf(SAVE_SHOW, 'On Camera');
const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
await db.query('delete from community_clips where id = $1', [ID]);
await db.query(`insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot) values ($1,$2,'e2e',$3,$4,$5,$6,$7,$8,'Only the sound',$9)`,
  [ID, randomBytes(32).toString('hex'), SAVE_SHOW.guid, it.guid, it.enclosure, LONG, START, START + LENGTH, { episodeTitle: it.title, showTitle: SAVE_SHOW.title, showArt: `http://127.0.0.1:${file.address().port}/cover.png`, video: { file: 'main', url: it.enclosure, type: 'video/mp4' } }]);

/** In the page before the app: the invented host is the door here, and WebKit is told that it can decode. */
const INIT = `localStorage.setItem('bmb:whats_new', 'x');
if (typeof AudioDecoder === 'undefined') window.AudioDecoder = class { static isConfigSupported(config) { return Promise.resolve({ supported: false, config }); } };
{ const f = window.fetch; window.fetch = (u, init) => f.call(window, String(u?.url ?? u).split('?')[0].replace(/^https:/, 'http:') === ${JSON.stringify(it.enclosure.replace(/^https:/, 'http:'))} ? ${JSON.stringify(DOOR)} : u, init); }`;

async function inBrowser(name, { js, open, shot }) {
  FILE = FILES[name];
  /** The sound of the clip, and the table of it. */
  const alone = LENGTH * (name === 'chrome' ? 12_000 : 32_000);
  const picture = (FILE.length / LONG) * LENGTH;
  // Each side of a new tone. The library gives plain PCM only in whole pieces of half a second, and the video starts
  // where one does (on the old way too, 3), so WebKit's file is asked a little further from it.
  const AT = name === 'chrome' ? [0.2, 4.7, 5.2, 14.7, 15.2, 25.2, 29.2] : [0.2, 4.4, 5.7, 14.4, 15.7, 25.7, 29.2];
  const until = async (expr, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr).catch(() => false)) return true; await wait(50); } return false; };
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const text = (sel) => js(`${q(sel)}?.innerText ?? ''`);
  const press = (sel) => js(`(() => { const e = ${q(sel)}; if (!e || e.disabled) return false; e.click(); return true; })()`);
  const DONE = `!!${q('[data-save-result]')} || !!${q('[data-save-message]')}?.innerText`;
  async function make(how, stop) {
    mode = {}; gone = ''; awayUntil = 0;
    await open(`${APP}/clip/${ID}`);
    if (!(await until(`!!${q('[data-clip-save-video]')}`))) return { made: false, message: 'no button', asks: [] };
    await press('[data-clip-save-video]');
    await until(`!!${q('[data-save-make]')}`);
    asks = []; sent = 0;
    await press('input[name=look][value=sound]');
    await until(`/^Uses about/.test(${q('[data-save-data]')}?.innerText ?? '')`, 8000);
    const said = await text('[data-save-data]');
    const before = { sent, doors: count('door'), files: count('file') };
    sent = 0; asks = []; most = 0; mode = how;
    await press('[data-save-make]');
    if (stop) {
      await until(`!!${q('[data-save-stop]')}`);
      for (const end = Date.now() + 20_000; Date.now() < end && count('file') < 20;) await wait(10);
      await press('[data-save-stop]');
      const ended = await until(`!${q('[data-save-stop]')}`, 2000);
      await wait(300);
      const n = asks.length;
      await wait(1500);
      return { ended, more: asks.length - n, made: await js(`!!${q('[data-save-result]')}`), message: await text('[data-save-message]') };
    }
    await until(DONE, 90_000);
    const out = { said, before, sent, most, asks: [...asks], made: await js(`!!${q('[data-save-result]')}`), message: await text('[data-save-message]'), report: (await text('[data-save-report]')).replace(/\s+/g, ' ') };
    console.log(`  (${name}: "${said}" The host sent ${mb(sent)} in ${count('file')} requests, ${count('door')} at the door; with the picture the clip is ${mb(picture)}. ${out.report || out.message})`);
    return out;
  }
  /** The tones of the made video, at some of its seconds. */
  async function tones() {
    const b64 = await js(`(async () => { const b = new Uint8Array(await (await fetch(${q('[data-save-result] video')}.src)).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); })()`);
    writeFileSync(at('made.mp4'), Buffer.from(b64, 'base64'));
    if (SHOTS) writeFileSync(`${SHOTS}/${name}-${Date.now()}.mp4`, Buffer.from(b64, 'base64'));
    const pcm = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', at('made.mp4'), '-vn', '-f', 's16le', '-ac', '1', '-ar', '16000', '-'], { maxBuffer: 1e8 });
    const hz = (from, sec) => { let n = 0; for (let i = Math.round(from * 16000); i < Math.round((from + sec) * 16000); i += 1) if (pcm.readInt16LE(i * 2) < 0 && pcm.readInt16LE(i * 2 + 2) >= 0) n += 1; return Math.round(n / sec / 40) * 40; };
    const seconds = pcm.length / 32000;
    return { seconds: Math.abs(seconds - LENGTH) < (name === 'chrome' ? 0.2 : 1.1) ? LENGTH : seconds, hz: AT.map((s) => hz(s, 0.25)) };
  }
  const RIGHT = { seconds: LENGTH, hz: AT.map((s) => toneAt(START + s)) };

  console.log(`\n${name}: 1. The sound and not the picture, behind a redirect`);
  let out = await make({});
  t.ok('the video is made', out.made, out.message);
  if (out.made) t.equal('...with the right seconds of the episode', await tones(), RIGHT);
  t.ok('the host sent the sound, its table and little more', out.sent < alone + 0.5e6 && out.sent < picture / 4, `${mb(out.sent)}, and the sound is ${mb(alone)}`);
  t.ok('the panel said about that before the press', /^Uses about [\d.]+ (KB|MB) of data\.$/.test(out.said) && !/\b[3-9](\.\d)? MB|\d\d MB/.test(out.said), out.said);
  t.ok('...and asked little for it, and nothing at the door', out.before.sent < 0.3e6 && out.before.files < 14 && out.before.doors === 0, JSON.stringify(out.before));
  t.equal('the door was asked once, and not for each piece', out.asks.filter(([w]) => w === 'door').length, 1);
  t.ok('every other request is a closed part', out.asks.filter(([w, r]) => w === 'file' && !/^bytes=\d+-\d+$/.test(r)).length <= (name === 'webkit' ? 1 : 0), JSON.stringify(out.asks.slice(0, 5)));
  t.ok('...four of them at a time, and no more', out.most === 4, String(out.most));
  t.ok('...and they are not many', out.asks.length < 90, String(out.asks.length));
  await shot(`${name}-sound`);

  console.log(`\n${name}: 2. The line breaks half-way, and the address is gone`);
  out = await make({ breaks: 40 });
  t.ok('the video is made', out.made, out.message);
  if (out.made) t.equal('...with the right seconds', await tones(), RIGHT);
  t.ok('...still without the picture', out.sent < alone + 0.8e6 && out.sent < picture / 4, mb(out.sent));
  t.ok('...and the door is asked for a new address, not by every piece', out.asks.filter(([w]) => w === 'door').length <= 7, String(out.asks.filter(([w]) => w === 'door').length));

  console.log(`\n${name}: 3. A host that does not give the pieces`);
  out = await make({ crumbs: false });
  t.ok('the video is made from the file as it is, as before', out.made, out.message);
  if (out.made) t.equal('...with the right seconds', await tones(), RIGHT);
  t.ok('...with the picture in what was read', out.sent > picture * 0.8, mb(out.sent));

  console.log(`\n${name}: 4. STOP`);
  t.equal('it ends at once, asks nothing more and makes nothing', await make({ slow: 150 }, true), { ended: true, more: 0, made: false, message: 'Stopped.' });
}

if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const closers = [];
try {
  const thrown = [];
  const save = (name, png) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); writeFileSync(`${SHOTS}/${name}.png`, png); } };
  {
    const chrome = await launchChrome({ name: 'clipsound', args: ['--disable-gpu'] });
    closers.push(() => chrome.close());
    const { send, js } = chrome.page;
    chrome.page.on((m) => { if (m.method === 'Runtime.exceptionThrown') thrown.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)); });
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await inBrowser('chrome', { js, open: async (url) => { await send('Page.navigate', { url }); await wait(500); }, shot: async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); save(n, Buffer.from(r.result?.data ?? r.data, 'base64')); } });
    await closers.pop()();
  }
  {
    const { browser, page } = await launchWebKit();
    closers.push(() => browser.close());
    page.on('pageerror', (e) => { if (!/_rsc=.* due to access control checks|WebSocket port 9 blocked/.test(String(e))) thrown.push(String(e).slice(0, 200)); });
    await page.addInitScript(INIT);
    await page.goto(`${APP}/privacy`);
    for (let i = 0; i < 150 && !(await page.evaluate(() => !!navigator.serviceWorker?.controller)); i += 1) await wait(100);
    t.ok('WebKit: the page has the service worker of the app', await page.evaluate(() => !!navigator.serviceWorker?.controller));
    await inBrowser('webkit', { js: (s) => page.evaluate(s), open: (url) => page.goto(url), shot: async (n) => save(n, await page.screenshot()) });
  }
  t.equal('nothing threw', thrown, []);
} finally {
  await db.query('delete from community_clips where id = $1', [ID]).catch(() => {});
  await db.end();
  for (const close of closers) await close();
  for (const s of [file, door]) { s.closeAllConnections(); s.close(); }
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);
