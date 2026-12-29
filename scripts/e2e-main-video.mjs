// An item whose MAIN file is a video: it starts with its picture, has the Audio | Video
// switch, and never stops the music.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:mainvideo
//   SHOTS=<folder> saves pictures; ONLY=1,3 runs those sections; SIZE=desktop is 1280x800;
//   MEDIA_PORT=<port> lets two runs go side by side. Needs ffmpeg.
//
// Chad, 2026-12-24, about HeyCitizen's "It's Christmastime Again! (video)" (the one
// enclosure is `video/mp4`, no <podcast:alternateEnclosure>): "does this have a video with
// it?" The app played the sound and offered no picture. And: "If that's video first should
// we show video first?" Yes.
//
// Sections 12 to 15: a video with an audio <podcast:alternateEnclosure>, made like Homegrown
// Hits 164 (Chad, the same day: "I'm not getting any audio playback on this"): the sound of
// the video starts with silence, the MP3 has sound from 0:00 and is 10 s shorter.
//
// Sections 16 to 18: the video is too slow for the connection (Chad: "it should switch to
// audio automatically"), with Chrome's own network slowed, and the data saver.
//
// Sections 22 to 27: the version he picked (Audio or Video) is remembered for the episode.
//
// Section 28: a scrub before the first second has played (Chad, 2026-12-29, iPhone: "Seeing this
// when scrubbing ahead on video"): never the cover and a frame together.
//
// WHAT IS EMULATED. No page here can go to the background, and this Chrome starts every
// element. So `see(false)` reports a hidden page, an iPhone or Android user agent turns the
// phone rules on, and `refuse` makes one element's `play()` fail as WebKit does before a
// press (`NotAllowedError`). An iPhone, its Low Power Mode and an Android phone are not
// tested here. The answers of /api/* are made in the browser: no Podcast Index key.
//
// NO MONEY: the wallet is a WebLN stand-in that records each keysend and pays nothing.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MINI_BAR, PICK_WEBLN, SEEN_WHATS_NEW, STREAM_PENDING, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { madeOnce } from './made-once.mjs';
import { readVideoSounds } from '../lib/mp4-sound.ts';
import { readBytesUpTo } from '../lib/capped-body.ts';

const sharp = createRequire(import.meta.url)('sharp');
const APP = localAppUrl('http://127.0.0.1:4010');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const DESKTOP = process.env.SIZE === 'desktop';
const c = checker();
const t = Object.create(c, { equal: { value: (label, actual, expected, detail = '') => c.ok(label, JSON.stringify(actual) === JSON.stringify(expected),
  `expected ${JSON.stringify(expected)}\n         actual   ${JSON.stringify(actual)}\n         ${detail}`) } });
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

// --- the media: made here, never a real feed's file ----------------------------------------
const SHORT_SEC = 6;
const MP3_SEC = 230;
// The parts of one `npm run e2e` share them (scripts/made-once.mjs): 23 s of ffmpeg on the laptop.
const FILES = await madeOnce('mainvideo', (dir) => {
  const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
  const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart'];
  const video = (name, size, sec) => ff('-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=${sec}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${sec}`, ...X264, join(dir, name));
  video('long.mp4', '320x180', 240);
  video('short.mp4', '320x180', SHORT_SEC);
  video('square.mp4', '240x240', 60);
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=60', '-c:a', 'aac', '-b:a', '48k', join(dir, 'sound.mp4'));
  ff('-f', 'lavfi', '-i', `sine=frequency=330:duration=${SHORT_SEC}`, '-b:a', '48k', join(dir, 'short.mp3'));
  ff('-f', 'lavfi', '-i', 'sine=frequency=330:duration=240', '-b:a', '48k', join(dir, 'long.mp3'));
  ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=240', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=240', '-af', "volume='if(lt(t,20),0,0.2)':eval=frame", ...X264, join(dir, 'silent.mp4'));
  ff('-f', 'lavfi', '-i', `sine=frequency=330:duration=${MP3_SEC}`, '-b:a', '48k', join(dir, 'full.mp3'));
  // 2 Mbit/s: noise does not pack.
  ff('-f', 'lavfi', '-i', "testsrc=size=320x180:rate=10:duration=120,noise=alls=40:allf=t", '-f', 'lavfi', '-i', 'sine=frequency=440:duration=120', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-minrate', '2M', '-maxrate', '2M', '-bufsize', '1M',
    '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart', join(dir, 'heavy.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=40', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40', ...X264.filter((x) => !/movflags|faststart/.test(x)),
    '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file', '-hls_segment_filename', join(dir, 'extra.m4s'), join(dir, 'extra.m3u8'));
  // MP3 sound in an MP4, as Homegrown Hits 164 has it: the index at the front, and at the end.
  const MP3_IN = ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=240', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=240', ...X264.slice(0, 8), '-c:a', 'libmp3lame', '-b:a', '48k', '-shortest'];
  ff(...MP3_IN, '-movflags', '+faststart', join(dir, 'mp3front.mp4'));
  ff(...MP3_IN, join(dir, 'mp3end.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=240', ...X264.slice(0, 8), '-movflags', '+faststart', join(dir, 'nosound.mp4'));
  // One flat blue, so a pixel says "video"; the cover has none. Noise, so that a second of it has a size.
  ff('-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=10:duration=120,noise=alls=30:allf=t', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=120', ...X264, '-b:v', '1M', '-maxrate', '1M', '-bufsize', '1M', join(dir, 'blue.mp4'));
});
FILES['broken.mp4'] = Buffer.from('this is not a video '.repeat(4000));
const COVER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a7"/><circle cx="5" cy="5" r="3" fill="#fc0"/></svg>');

let up = true;
/** Our server says nothing about a file. */
let probeDown = false;
/** Answers for item `lateK` wait here until `letGo()`: a file whose first byte is late. */
let late = null;
let lateK = '6';
const letGo = () => { const go = late ?? []; late = null; for (const fn of go) fn(); };
/** Item 90: an answer for a later place stops after so many bytes until `flow()`: a frame is there, and it cannot play. */
let dam = null;
let dammed = [];
const flow = () => { dam = null; const go = dammed; dammed = []; for (const fn of go) fn(); };
const sockets = new Set();
/** The media files that were asked for, by name and item. */
let asked = [];
const host = createServer((req, res) => {
  if (!up) { req.socket.destroy(); return; }
  sockets.add(req.socket);
  res.on('close', () => sockets.delete(req.socket));
  const u = new URL(req.url, 'http://x');
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'range', 'access-control-expose-headers': 'content-range, content-length, accept-ranges', 'cache-control': 'no-store' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  if (!req.headers['x-reader']) asked.push(`${u.pathname.slice(1)}?${u.searchParams.get('k')}`);
  const answer = () => {
    const body = FILES[u.pathname.slice(1)];
    if (!body) { res.writeHead(404, cors); res.end(); return; }
    // For our reader, item 66 is on a host with no Range support.
    const m = req.headers['x-reader'] && u.searchParams.get('k') === '66' ? null : /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const from = m ? Number(m[1]) : 0;
    const to = m && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    res.writeHead(m ? 206 : 200, { ...cors, 'content-type': u.pathname.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : u.pathname.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1,
      ...(m ? { 'content-range': `bytes ${from}-${to}/${body.length}` } : {}) });
    if (dam && from && u.searchParams.get('k') === '90' && to - from > dam) {
      const cut = from + dam;
      res.write(body.subarray(from, cut));
      dammed.push(() => res.end(body.subarray(cut, to + 1)));
      return;
    }
    res.end(body.subarray(from, to + 1));
  };
  // A host that is down: the connection ends with no answer.
  if (u.pathname === '/cut.mp3') { req.socket.destroy(); return; }
  if (late && u.searchParams.get('k') === lateK) { late.push(answer); return; }
  if (u.searchParams.get('k') === '42') { setTimeout(answer, 3000); return; }
  answer();
});
await new Promise((r) => host.listen(Number(process.env.MEDIA_PORT ?? 4012), '127.0.0.1', r));
const HOST = `http://127.0.0.1:${host.address().port}`;
const lose = () => { up = false; for (const s of sockets) s.destroy(); sockets.clear(); };
const back = () => { up = true; };

// --- the shows ----------------------------------------------------------------------------
const value = { type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e artist', type: 'node', address: '02' + 'a1'.repeat(32), split: 100 }] };
const image = 'https://covers.example.invalid/a.svg';
const SHOW = { id: 900921, podcastGuid: 'bada5300-0000-4000-8000-000000000001', title: 'E2E Video Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/vshow.xml', image, value };
const ALBUM = { id: 900922, podcastGuid: 'bada5300-0000-4000-8000-000000000002', title: 'E2E Video Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/valbum.xml', image, value };
const item = (show, k, file, duration, extra = {}) => ({
  id: 99300 + k, guid: `bada5300-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`, podcastGuid: show.podcastGuid, feedId: show.id,
  title: `Video item ${k}`, episode: k + 1, duration, image, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: file.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4', value, ...extra,
});
const EPISODES = [
  item(SHOW, 0, 'long.mp4', 240), item(SHOW, 1, 'long.mp3', 240),
  item(SHOW, 2, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/long.mp4?k=2&video`, height: 180 }] }),
  item(SHOW, 3, 'square.mp4', 60), item(SHOW, 4, 'sound.mp4', 60), item(SHOW, 5, 'broken.mp4', 60), item(SHOW, 6, 'long.mp4', 240),
  item(SHOW, 7, 'long.mp4', 240, { alternateEnclosures: [{ type: 'application/x-mpegURL', title: 'HLS', source: `${HOST}/gone.m3u8`, height: 720 }] }),
  item(SHOW, 8, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/sound.mp4?k=8&video`, height: 180 }] }),
  item(SHOW, 9, 'long.mp3', 240, { alternateEnclosures: [{ type: 'application/x-mpegURL', title: 'HLS', source: `${HOST}/extra.m3u8?k=9`, height: 180 }] }),
];
const TRACKS = [item(ALBUM, 10, 'short.mp3', SHORT_SEC), item(ALBUM, 11, 'short.mp4', SHORT_SEC), item(ALBUM, 12, 'short.mp3', SHORT_SEC), item(ALBUM, 13, 'long.mp4', 240)];

/** A video (the main file) with an audio file beside it. */
const pair = (show, k, main, sound, duration, extra = {}) => item(show, k, main, duration, {
  enclosureLength: 7_500_000_000, alternateEnclosures: [{ type: 'audio/mpeg', title: 'Audio', source: `${HOST}/${sound}?k=${k}`, length: 235_000_000 }], ...extra });
const PAIRS = { id: 900923, podcastGuid: 'bada5300-0000-4000-8000-000000000003', title: 'E2E Pair Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/pairs.xml', image, value };
const PAIR_ALBUM = { id: 900924, podcastGuid: 'bada5300-0000-4000-8000-000000000004', title: 'E2E Pair Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/palbum.xml', image, value };
// Podcast Index built these: the feed's alternates come at play time, or at a press on DOWNLOAD.
const LATE = [pair(PAIRS, 24, 'silent.mp4', 'full.mp3', 240), pair(PAIRS, 26, 'silent.mp4', 'gone.mp3', 240)];
const PAIR_ITEMS = [pair(PAIRS, 20, 'silent.mp4', 'full.mp3', 240), pair(PAIRS, 21, 'broken.mp4', 'full.mp3', 240), pair(PAIRS, 22, 'silent.mp4', 'gone.mp3', 240), pair(PAIRS, 23, 'gone.mp4', 'full.mp3', 240),
  pair(PAIRS, 25, 'gone.mp4', 'gone.mp3', 240), item(PAIRS, 27, 'cut.mp3', 240), pair(PAIRS, 33, 'silent.mp4', 'full.mp3', 240), pair(PAIRS, 34, 'silent.mp4', 'full.mp3', 240), ...LATE.map((e) => ({ ...e, alternateEnclosures: undefined, value: undefined }))];
const PAIR_TRACKS = [item(PAIR_ALBUM, 35, 'cut.mp3', 240), item(PAIR_ALBUM, 30, 'short.mp3', SHORT_SEC), pair(PAIR_ALBUM, 31, 'gone.mp4', 'short.mp3', SHORT_SEC), item(PAIR_ALBUM, 32, 'long.mp3', 240)];

const YOUTUBE = 'https://www.youtube.com/watch?v=e2e';
const HEAVY = { id: 900925, podcastGuid: 'bada5300-0000-4000-8000-000000000005', title: 'E2E Heavy Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/heavy.xml', image, value };
const LATE29 = pair(HEAVY, 29, 'silent.mp4', 'full.mp3', 240);
// Its main file is a page of YouTube, and Podcast Index built it: the MP3 comes with the feed.
const LATE47 = item(HEAVY, 47, 'x.mp4', 240, { enclosureUrl: YOUTUBE, alternateEnclosures: [{ type: 'audio/mpeg', source: `${HOST}/full.mp3?k=47` }] });
const HEAVY_ITEMS = [{ ...LATE47, alternateEnclosures: undefined, value: undefined }, pair(HEAVY, 28, 'silent.mp4', 'full.mp3', 240), { ...LATE29, alternateEnclosures: undefined, value: undefined }, pair(HEAVY, 40, 'heavy.mp4', 'full.mp3', 120), item(HEAVY, 41, 'heavy.mp4', 120), pair(HEAVY, 42, 'silent.mp4', 'full.mp3', 240), pair(HEAVY, 46, 'heavy.mp4', 'full.mp3', 120), pair(HEAVY, 43, 'heavy.mp4', 'full.mp3', 120),
  item(HEAVY, 44, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', source: YOUTUBE, default: true }] }),
  item(HEAVY, 45, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', source: YOUTUBE, default: true, height: 1080 }, { type: 'video/mp4', source: `${HOST}/long.mp4?k=45`, height: 360 }] })];

const APPLE = { id: 900926, podcastGuid: 'bada5300-0000-4000-8000-000000000006', title: 'E2E Apple Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/apple.xml', image, value };
const APPLE_ITEMS = [pair(APPLE, 60, 'mp3front.mp4', 'full.mp3', 240), pair(APPLE, 61, 'mp3end.mp4', 'full.mp3', 240), pair(APPLE, 62, 'silent.mp4', 'full.mp3', 240), pair(APPLE, 63, 'nosound.mp4', 'full.mp3', 240),
  pair(APPLE, 64, 'broken.mp4', 'full.mp3', 240), item(APPLE, 65, 'mp3front.mp4', 240), pair(APPLE, 66, 'mp3end.mp4', 'full.mp3', 240), pair(APPLE, 67, 'mp3front.mp4', 'full.mp3', 240),
  item(APPLE, 68, 'long.mp3', 240, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/mp3front.mp4?k=68`, height: 180 }] }), pair(APPLE, 69, 'mp3front.mp4', 'gone.mp3', 240)];
// Sections 22 to 27: the version the listener picked is remembered for each episode.
const CHOICE = { id: 900927, podcastGuid: 'bada5300-0000-4000-8000-000000000007', title: 'E2E Choice Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/choice.xml', image, value };
const CHOICE_ALBUM = { id: 900928, podcastGuid: 'bada5300-0000-4000-8000-000000000008', title: 'E2E Choice Album', author: 'e2e', medium: 'music', url: 'https://feeds.example.invalid/calbum.xml', image, value };
const withVideo = (show, k, main, file, duration, extra = {}) => item(show, k, main, duration, { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${HOST}/${file}?k=${k}`, height: 180 }], ...extra });
// Podcast Index built it: its extra video comes at play time.
const LATE74 = withVideo(CHOICE, 74, 'long.mp3', 'long.mp4', 240);
const CHOICE_ITEMS = [withVideo(CHOICE, 70, 'long.mp3', 'long.mp4', 240), withVideo(CHOICE, 73, 'long.mp3', 'short.mp4', 240), { ...LATE74, alternateEnclosures: undefined, value: undefined },
  withVideo(CHOICE, 75, 'long.mp3', 'long.mp4', 240, { liveStatus: 'live' }), pair(CHOICE, 76, 'silent.mp4', 'full.mp3', 240), item(CHOICE, 77, 'long.mp3', 240),
  withVideo(CHOICE, 78, 'long.mp3', 'gone.m3u8', 240), withVideo(CHOICE, 79, 'long.mp3', 'long.mp4', 240)];
const CHOICE_TRACKS = [withVideo(CHOICE_ALBUM, 80, 'short.mp3', 'short.mp4', SHORT_SEC), withVideo(CHOICE_ALBUM, 81, 'long.mp3', 'gone.mp4', 240), item(CHOICE_ALBUM, 82, 'short.mp3', SHORT_SEC), item(CHOICE_ALBUM, 83, 'long.mp4', 240)];
const SCRUB = { id: 900929, podcastGuid: 'bada5300-0000-4000-8000-000000000009', title: 'E2E Scrub Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/scrub.xml', image, value };
const SCRUB_ITEMS = [item(SCRUB, 90, 'blue.mp4', 120)];
/** What `/api/video-sound` answers, by the server's own reader. Item 67's host is too slow. */
async function soundsOf(url) {
  soundAsks.push(new URL(url).searchParams.get('k'));
  if (/[?&]k=67\b/.test(url)) { await wait(2500); return null; }
  if (soundWait) await wait(soundWait);
  return readVideoSounds((from, to) => fetch(url, { headers: { range: `bytes=${from}-${to}`, 'x-reader': '1' } }), readBytesUpTo);
}
let soundAsks = [], soundWait = 0;

const { page } = await launchChrome({ name: 'mainvideo', autoplay: true, args: ['--disable-gpu'] });
const { send, js, until, on } = page;
const pageErrors = [];
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: 'https://covers.example.invalid/*', requestStage: 'Request' }] });
on(async (m) => {
  if (m.method === 'Runtime.exceptionThrown') { pageErrors.push((m.params.exceptionDetails?.exception?.description ?? '').slice(0, 300)); return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  const send200 = (type, body, code = 200) => send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: [{ name: 'content-type', value: type }], body: Buffer.from(body).toString('base64') });
  const json = (o, code) => send200('application/json', JSON.stringify(o), code);
  try {
    if (!up) { await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }); return; }
    if (u.pathname === '/api/art' || u.host === 'covers.example.invalid') { await send200('image/svg+xml', COVER); return; }
    if (/^\/api\/(nostr|lightning)\//.test(u.pathname)) { await json({ error: 'e2e' }, 503); return; }
    // The way around a host that does not answer, busy: that download may be tried again.
    if (u.pathname === '/api/audio') { await json({ error: 'e2e' }, 429); return; }
    const q = [...u.searchParams.values()];
    const [podcast, episodes] = [[ALBUM, TRACKS], [PAIRS, PAIR_ITEMS], [PAIR_ALBUM, PAIR_TRACKS], [HEAVY, HEAVY_ITEMS], [APPLE, APPLE_ITEMS], [CHOICE, CHOICE_ITEMS], [CHOICE_ALBUM, CHOICE_TRACKS], [SCRUB, SCRUB_ITEMS]].find(([s]) => q.includes(s.podcastGuid) || q.includes(String(s.id))) ?? [SHOW, EPISODES];
    if (u.pathname === '/api/video-sound') { await json({ sounds: await soundsOf(u.searchParams.get('url')) }); return; }
    const answers = {
      '/api/by-guid': { podcast },
      '/api/feed': { podcast, episodes },
      '/api/audio-probe': { status: probeDown ? null : /\/gone\./.test(u.searchParams.get('url') ?? '') ? 404 : 206 },
      '/api/value-splits': { splits: [] },
      '/api/item-value': { read: true, value, alternateEnclosures: [...LATE, LATE29, LATE47, LATE74].find((e) => q.includes(e.guid))?.alternateEnclosures },
      '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false },
    };
    await json(answers[u.pathname] ?? {});
  } catch { /* the page went away under a paused request */ }
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  ${PICK_WEBLN}
  ${SEEN_WHATS_NEW}
  window.__paid = [];
  window.webln = {
    enable: async () => {}, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: 100000 }),
    keysend: async (a) => { window.__paid.push(a); return { preimage: '00'.repeat(32) }; },
    sendPayment: async () => { throw new Error('e2e: keysend only'); }, makeInvoice: async () => { throw new Error('e2e'); },
  };
  window.__msh = {};
  const ms = navigator.mediaSession;
  if (ms) { const orig = ms.setActionHandler.bind(ms); ms.setActionHandler = (a, h) => { window.__msh[a] = h; try { orig(a, h); } catch {} }; }
  window.__hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__hidden });
  // AN IPHONE THAT KEEPS THE HIDDEN <video> QUIET: it pauses it, and refuses its start. That is
  // the way over the <audio>; one that lets it play on is \`e2e:bgvideo\`, sections 9 and 10.
  const start = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    return this.tagName === 'VIDEO' && window.__hidden && !window.__letHidden && /iPhone/.test(navigator.userAgent)
      ? Promise.reject(new DOMException('no press', 'NotAllowedError')) : start.call(this);
  };
  window.__see = (v) => { if (!v && /iPhone/.test(navigator.userAgent)) document.querySelector('video')?.pause(); window.__hidden = !v; document.dispatchEvent(new Event('visibilitychange')); if (v) window.dispatchEvent(new Event('focus')); };
  // An iPhone starts an element by itself only after a press started that element once.
  // 'video' or 'both': that element refuses. Read from storage, so it holds at a load too.
  const P = HTMLMediaElement.prototype;
  const { play } = P;
  window.__plays = [];
  P.play = function () {
    const tag = this.tagName.toLowerCase();
    const no = window.__refuse === 'both' || window.__refuse === tag;
    window.__plays.push(tag + (no ? ' refused' : '') + (this.hasAttribute('src') ? '' : ' empty'));
    if (no) return Promise.reject(new DOMException('e2e: a press must start it', 'NotAllowedError'));
    return play.call(this);
  };
})();` });
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', DESKTOP
  ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
  : { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const chromeUA = (await send('Browser.getVersion')).result.userAgent;

// --- what the page says -------------------------------------------------------------------
const AU = `document.querySelector('${MINI_BAR} audio')`;
const VI = `document.querySelector('video')`;
const BAR = `(document.querySelector('${MINI_BAR}')?.innerText ?? '')`;
const TOGGLE = `[...document.querySelectorAll('${MINI_BAR} button')].find((b) => /^(Play|Pause)$/.test(b.getAttribute('aria-label') ?? ''))`;
const STAGE = `document.querySelector('.video-stage')`;
const SWITCH = (word) => `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => /${word}/i.test(b.textContent) && b.offsetParent)`;
/** Which element plays, and what the small player shows. */
const tile = `(() => { const v = ${VI}; const box = v?.closest('${MINI_BAR}') ? v.parentElement.closest('.w-12') : null;
  const img = box?.querySelector('img') ?? null; if (box) return img ? 'cover over video' : 'video'; return document.querySelector('${MINI_BAR} img') ? 'cover' : 'empty'; })()`;
const which = () => js(`(() => { const a = ${AU}, v = ${VI}; return (v && !v.paused ? 'video' : '') + (a && !a.paused ? 'audio' : '') || 'none'; })()`);
const at = (el) => js(`${el}?.currentTime ?? -1`);
const place = () => js(`Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1)`);
const nowK = () => js(`Number((/Video item (\\d+)/.exec(${BAR}) ?? [])[1] ?? -1)`);
const sounds = async (el, ms = 900) => { const a = await at(el); await wait(ms); return !(await js(`${el}?.paused ?? true`)) && (await at(el)) > a + ms / 4000; };
const untilSounds = async (el, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) if (await sounds(el, 500)) return true; return false; };
const seconds = async (fn, max) => { const t0 = Date.now(); while (Date.now() - t0 < max) { if (await fn()) return (Date.now() - t0) / 1000; await wait(100); } return null; };
const log = () => js(`JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-30).join('\\n         ')`);
const see = (v) => js(`(window.__see(${v}), 1)`);
const press = () => js(`(${TOGGLE}.click(), true)`);
/** The picture is really drawn: the frame the element holds has more than one colour. */
const pictureShows = () => js(`(() => { const v = ${VI}; if (!v || !v.videoWidth || v.readyState < 2) return false;
  const c = document.createElement('canvas'); c.width = 16; c.height = 9; const x = c.getContext('2d');
  try { x.drawImage(v, 0, 0, 16, 9); return new Set(x.getImageData(0, 0, 16, 9).data).size > 8; } catch { return true; } })()`);
async function shot(name) {
  if (!process.env.SHOTS) return;
  const { result } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${process.env.SHOTS}/${name}-${DESKTOP ? 'desktop' : 'phone'}.png`, Buffer.from(result.data, 'base64'));
}
async function openShow(show, { ua = chromeUA, seed = {} } = {}) {
  back();
  await send('Emulation.setUserAgentOverride', { userAgent: ua });
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  const seedIt = `(() => { const keep = localStorage.getItem('bmb:whats_new'); localStorage.clear(); sessionStorage.clear(); if (keep) localStorage.setItem('bmb:whats_new', keep);
    localStorage.setItem('bmb:webln_picked', 'balance');
    const s = ${JSON.stringify(seed)}; for (const k in s) localStorage.setItem(k, s[k]); return 1; })()`;
  await js(seedIt); await wait(500); await js(seedIt);
  await send('Page.navigate', { url: `${APP}/?podcast=${show.podcastGuid}` });
  await until(`[...document.querySelectorAll('ul > li')].some((li) => li.textContent.includes('Video item'))`, 20000);
  await wait(600);
}
/** Whether `li` is the row of item k, by its title element: a row with no date has its length right behind the title. */
const titled = (k) => `[...li.querySelectorAll('*')].some((n) => !n.childElementCount && n.textContent.trim() === 'Video item ${k}')`;
const tapRow = (k, press = false) => (press ? pressed : js)(`(() => { const li = [...document.querySelectorAll('ul > li')].find((li) => ${titled(k)});
  const b = li?.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]') ?? li; b?.click(); return !!b; })()`);
/** A row of /downloads, whose show may be folded. */
const tapDownload = async (k) => {
  const b = `document.querySelector('main button[aria-label="Play Video item ${k}"]')`;
  if (!await js(`!!${b}`)) await js(`[...document.querySelectorAll('main button[aria-expanded="false"]')].forEach((x) => x.click())`);
  await until(`!!${b}`, 5000);
  return js(`(${b}?.click(), !!${b})`);
};
const pressed = (expression) => send('Runtime.evaluate', { expression, userGesture: true, returnByValue: true });
const seek = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec});
  i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const closeFull = async () => { await js(`document.querySelector('[data-fullscreen-player] button[aria-label="Close fullscreen player"]')?.click()`); await wait(500); };
async function openFull() {
  await js(`(document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]').click(), 1)`);
  await wait(900);
}
async function choose(word) {
  if (!await js(`!!${SWITCH(word)}`)) await openFull();
  await until(`!!${SWITCH(word)}`, 5000);
  return js(`(${SWITCH(word)}?.click(), !!${SWITCH(word)})`);
}
/** The stage in the full-screen player: its box, and whether the cover stands over it. */
const stage = () => js(`(() => { const s = ${STAGE}; if (!s) return null; const r = s.getBoundingClientRect();
  return { cover: !!s.querySelector('img'), video: !!s.querySelector('video'), ratio: Math.round((r.width / r.height) * 100) / 100, black: getComputedStyle(s).backgroundColor === 'rgb(0, 0, 0)', inView: r.left >= 0 && r.right <= innerWidth + 1 }; })()`);

// ---------------------------------------------------------------------------
if (section(1, 'The main file is a video: it starts with the picture, and the switch is there')) {
  await openShow(SHOW);
  await tapRow(0);
  const plays = (await seconds(async () => (await which()) !== 'none', 15000)) !== null && (await untilSounds(VI, 5000) || await untilSounds(AU, 3000));
  t.ok('a tap on the row plays it', plays, await log());
  t.equal('…on the <video>, and the <audio> is silent', await which(), 'video', await log());
  t.ok('…with a picture', await pictureShows());
  t.equal('the small player shows the picture', await js(tile), 'video');
  t.equal('the full-screen player did not open by itself', await js(`(() => { const s = document.querySelector('[data-video-toggle]'); return [...document.querySelectorAll('.video-stage')].some((x) => { const r = x.getBoundingClientRect(); return r.top < innerHeight - 10 && r.bottom > 0; }); })()`), false);
  await shot('mini');
  await openFull();
  t.ok('full screen: the switch', await js(`!!${SWITCH('Video')}`));
  t.equal('…says Video', await js(`${SWITCH('Video')}?.getAttribute('aria-pressed')`), 'true');
  t.ok('…both halves are 24 px or more', await js(`[${SWITCH('Audio')}, ${SWITCH('Video')}].every((b) => { const r = b?.getBoundingClientRect(); return r && r.width >= 24 && r.height >= 24; })`));
  t.equal('…the stage is the picture, 16:9, no cover', await stage(), { cover: false, video: true, ratio: 1.78, black: false, inView: true });
  t.ok('…and it plays on in there', await untilSounds(VI), await log());
  t.ok('…with the browser\'s full-screen button on it', await js(`!!${STAGE}?.querySelector('button[aria-label="Full screen"]')`));
  t.ok('no sideways scroll', await js('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  await shot('full');

  await openShow(SHOW);
  await tapRow(7);
  t.ok('with a (dead) HLS extra beside it, the main file still plays, as a picture', await untilSounds(VI) && await js(`${VI}.currentSrc.includes('long.mp4?k=7')`), await log());

  console.log('   an ordinary episode, and one with an extra video, as before');
  await openShow(SHOW);
  await tapRow(1);
  t.ok('an audio episode plays on the <audio>', await untilSounds(AU), await log());
  await openFull();
  t.equal('…with no switch and no stage', [await js(`!!${SWITCH('Video')}`), await stage()], [false, null]);
  await openShow(SHOW);
  await tapRow(2);
  t.ok('an audio episode with an extra video starts with the sound', await untilSounds(AU) && (await which()) === 'audio', await log());
  await choose('Video');
  t.ok('…and Video shows it', await untilSounds(VI), await log());
  t.equal('…from the extra file', await js(`${VI}.currentSrc.includes('&video')`), true);
}

// ---------------------------------------------------------------------------
if (section(2, 'Video, Audio, Video: the place stays, and nothing is paid twice')) {
  await openShow(SHOW, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  await tapRow(0);
  await untilSounds(VI);
  const t0 = Date.now();
  await seek(100);
  t.ok('the seek bar moves the picture', (await seconds(async () => (await at(VI)) >= 100, 6000)) !== null && await untilSounds(VI), await log());
  let from = await at(VI);
  await choose('Audio');
  t.ok('Audio: the sound goes on, on the <audio>', await untilSounds(AU) && (await which()) === 'audio', await log());
  t.ok('…at the same place', Math.abs((await at(AU)) - from) < 6, `${from} -> ${await at(AU)}`);
  t.equal('…with the cover back, and no stage', await stage(), null);
  await js(`window.__msh.pause?.()`);
  await wait(600);
  t.equal('the lock screen pauses it', await which(), 'none');
  await js(`window.__msh.play?.()`);
  t.ok('…and plays it, still as sound: the choice holds', await untilSounds(AU) && (await which()) === 'audio', await log());
  from = await at(AU);
  await choose('Video');
  t.ok('Video: the picture again', await untilSounds(VI) && (await which()) === 'video', await log());
  t.ok('…at the same place', Math.abs((await at(VI)) - from) < 6, `${from} -> ${await at(VI)}`);
  from = await at(VI);
  await js(`window.__msh.seekforward?.({})`);
  t.ok('the lock screen skips ahead in the picture', (await seconds(async () => (await at(VI)) > from + 8, 5000)) !== null, `${from} -> ${await at(VI)}`);
  await js(`window.__msh.pause?.()`);
  await wait(600);
  t.equal('…and pauses it', [await which(), await js(`navigator.mediaSession.playbackState`)], ['none', 'paused']);
  await js(`window.__msh.play?.()`);
  await untilSounds(VI);
  await wait(Math.max(0, 23000 - (Date.now() - t0)));
  const sats = await js(`(() => { const l = ${STREAM_PENDING}; return window.__paid.reduce((a, b) => a + Number(b.amount), 0) + (l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0); })()`);
  const wall = (Date.now() - t0) / 1000;
  t.ok('streamed sats: some, and never more than the seconds on the clock (10 a second)', sats > 50 && sats <= (wall + 4) * 10, `${sats} sats in ${wall} s`);
  console.log('   another item, then this one again');
  await choose('Audio');
  await untilSounds(AU);
  await openShow(SHOW);
  await tapRow(1); await untilSounds(AU);
  await tapRow(0);
  t.ok('the next play starts with the picture again', await untilSounds(VI) && (await which()) === 'video', await log());
}

// ---------------------------------------------------------------------------
if (section(3, 'The first second: the cover, not a black box')) {
  await openShow(SHOW);
  late = [];
  await tapRow(6);
  await seconds(async () => late?.length > 0, 8000);
  await wait(800);
  t.equal('the small player shows the cover over the video', await js(tile), 'cover over video');
  await openFull();
  t.equal('the full-screen stage shows the cover too', await stage(), { cover: true, video: true, ratio: 1.78, black: false, inView: true });
  await shot('first-second');
  const box = await js(`(() => { const r = ${STAGE}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })()`);
  letGo();
  t.ok('the file arrives: it plays', await untilSounds(VI), await log());
  t.equal('…and the picture takes the place of the cover', await stage(), { cover: false, video: true, ratio: 1.78, black: false, inView: true });
  t.equal('…in the same box', await js(`(() => { const r = ${STAGE}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; })()`), box);
}

// ---------------------------------------------------------------------------
if (section(4, 'A square picture, a "video" with only sound, a broken file')) {
  await openShow(SHOW);
  await tapRow(3);
  t.ok('a square video plays with its picture', await untilSounds(VI) && await pictureShows(), await log());
  await openFull();
  t.equal('…its bars are not black, and it is not stretched', [await stage(), await js(`getComputedStyle(${VI}).objectFit`), await js(`getComputedStyle(${VI}).backgroundColor`)],
    [{ cover: false, video: true, ratio: 1.78, black: false, inView: true }, 'contain', 'rgba(0, 0, 0, 0)']);
  await shot('square');

  await openShow(SHOW);
  await tapRow(4);
  await openFull();
  t.ok('a video/mp4 with only sound plays', (await seconds(async () => (await which()) !== 'none', 12000)) !== null, await log());
  t.ok('…and the ordinary cover comes back, with no switch', (await seconds(async () => (await stage()) === null && !(await js(`!!${SWITCH('Video')}`)), 6000)) !== null, JSON.stringify(await stage()));
  t.equal('…in the small player too', await js(tile), 'cover');
  const s0 = await place();
  await wait(2500);
  t.ok('…while the sound goes on', (await place()) > s0 && (await which()) !== 'none', `${s0} -> ${await place()}; ${await log()}`);
  await shot('sound-only');
  await js(`window.__msh.pause?.()`); await wait(400);
  await js(`window.__msh.play?.()`);
  t.ok('…pause and play work', (await seconds(async () => (await which()) !== 'none', 5000)) !== null);

  console.log('   an EXTRA video with only sound');
  await openShow(SHOW);
  await tapRow(8);
  await untilSounds(AU);
  await choose('Video');
  await seconds(async () => (await which()) === 'video', 6000);
  await wait(2500);
  t.equal('it plays on where it is, and the way back to Audio stays', [await which(), await js(`!!${SWITCH('Audio')}`)], ['video', true]);
  await choose('Audio');
  t.ok('…Audio plays the episode', await untilSounds(AU) && (await which()) === 'audio', await log());

  await openShow(SHOW);
  await tapRow(5);
  t.ok('a file that is no video at all: an error in words, and paused', (await seconds(() => js(`/⚠/.test(${BAR}) || /couldn.t|could not|can.t|failed|unavailable|error/i.test(${BAR})`), 20000)) !== null, `${await js(BAR)}\n${await log()}`);
  t.equal('…nothing plays', await which(), 'none');
  t.equal('…and there is no switch to a picture that cannot play', await js(`!!${SWITCH('Video')}`), false);
}

// ---------------------------------------------------------------------------
if (section(5, 'An album with one video: it goes on, on screen and with the phone locked')) {
  await openShow(ALBUM);
  await tapRow(10);
  t.ok('song 10 is sound', await untilSounds(AU), await log());
  t.ok('song 11 follows, with its picture', (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(VI, 5000), await log());
  t.ok('song 12 follows it, as sound', (await seconds(async () => (await nowK()) === 12, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  t.ok('song 13, the last, with its picture', (await seconds(async () => (await nowK()) === 13, 12000)) !== null && await untilSounds(VI, 5000), await log());
  await seek(236);
  t.ok('its end stops the player', (await seconds(async () => (await which()) === 'none' && (await js(`${TOGGLE}?.getAttribute('aria-label')`)) === 'Play', 12000)) !== null, await log());

  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(ALBUM, { ua });
    await tapRow(10);
    await untilSounds(AU);
    await see(false);
    t.ok(`${name}, locked: song 11 plays, as sound`, (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
    await see(true);
    t.ok(`${name}: back on screen, its picture shows`, await untilSounds(VI, 5000) && (await which()) === 'video', await log());
    await see(false);
    t.ok(`${name}, locked again: song 12, then 13, as sound`, (await seconds(async () => (await nowK()) === 12, 14000)) !== null && await untilSounds(AU, 5000)
      && (await seconds(async () => (await nowK()) === 13, 14000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  }
}

// ---------------------------------------------------------------------------
if (section(6, 'A phone that will not start a <video> by itself')) {
  await openShow(ALBUM, { ua: IPHONE });
  await tapRow(10);
  await untilSounds(AU);
  await js(`(window.__refuse = 'video', 1)`);
  t.ok('song 11 plays, as sound', (await seconds(async () => (await nowK()) === 11, 12000)) !== null && await untilSounds(AU, 5000) && (await which()) === 'audio', await log());
  await js(`(window.__refuse = '', 1)`);
  await openFull();
  t.equal('…the switch says Audio', await js(`${SWITCH('Audio')}?.getAttribute('aria-pressed')`), 'true');
  await choose('Video');
  t.ok('…and one press shows the picture', await untilSounds(VI, 5000), await log());
  t.ok('…and song 12 follows', (await seconds(async () => (await nowK()) === 12, 14000)) !== null && await untilSounds(AU, 5000), await log());

  console.log('   a press starts the picture: the <audio> is unlocked in the same press');
  await openShow(SHOW, { ua: IPHONE });
  await js(`(window.__plays.length = 0, 1)`);
  await tapRow(0, true); // the unlock asks the browser whether a press is on
  t.ok('it plays', await untilSounds(VI), await log());
  t.ok('…and the empty <audio> got its play() too', (await js('window.__plays')).includes('audio empty'), JSON.stringify(await js('window.__plays')));
  t.equal('…and makes no sound', await which(), 'video');

  console.log('   nothing may start: it waits for ▶');
  await openShow(SHOW, { ua: IPHONE });
  await js(`(window.__refuse = 'both', 1)`);
  await tapRow(0);
  t.ok('paused, no error', (await seconds(async () => (await js(`${TOGGLE}?.getAttribute('aria-label')`)) === 'Play', 6000)) !== null, await log());
  t.equal('…with the cover, not a black box', await js(tile), 'cover over video');
  await js(`(window.__refuse = '', 1)`);
  await press();
  t.ok('▶ plays it', (await seconds(async () => (await which()) !== 'none', 6000)) !== null, await log());
}

// ---------------------------------------------------------------------------
if (section(7, 'The app goes to the background and comes back')) {
  for (const [name, ua, el] of [['iPhone', IPHONE, 'audio'], ['Android', ANDROID, 'audio'], ['desktop', chromeUA, 'video']]) {
    await openShow(SHOW, { ua });
    await tapRow(0);
    await untilSounds(VI);
    await seek(120);
    await seconds(async () => (await at(VI)) >= 120, 6000);
    const p0 = await at(VI);
    await see(false);
    t.ok(`${name}, hidden: it plays on the <${el}>`, await untilSounds(el === 'audio' ? AU : VI, 6000) && (await which()) === el, await log());
    t.ok('…at its place', Math.abs((await place()) - p0) < 6, `${p0} -> ${await place()}`);
    await wait(1000);
    await see(true);
    t.ok('…back: the picture plays at its place', await untilSounds(VI, 6000) && (await which()) === 'video' && Math.abs((await at(VI)) - p0) < 12, `${p0} -> ${await at(VI)}; ${await log()}`);
  }
}

// ---------------------------------------------------------------------------
if (section(11, 'Paused, locked, and Play on the lock screen; the place never falls to 0')) {
  /** Every place the store says, as the seek bar shows it: also one that stands for a moment. */
  const watchPlace = () => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); window.__places = [];
    window.__mo?.disconnect(); window.__mo = new MutationObserver(() => window.__places.push(Number(i.value))); window.__mo.observe(i, { attributes: true }); return 1; })()`);
  const lowest = () => js(`Math.min(...window.__places)`);
  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(SHOW, { ua });
    await tapRow(0);
    await untilSounds(VI);
    await seek(150);
    await seconds(async () => (await at(VI)) >= 151, 6000);
    await wait(1500);
    await watchPlace();
    for (const v of [false, true, false, true]) { await see(v); await untilSounds(v ? VI : AU, 6000); }
    t.ok(`${name}: locked and back twice, and the place never falls back`, (await lowest()) >= 149, `lowest ${await lowest()}; ${JSON.stringify(await js('window.__places'))}`);
    await js(`window.__msh.pause?.()`);
    await wait(700);
    const held = await place();
    await see(false);
    await wait(500);
    t.equal(`${name}: paused, then locked: silent`, await which(), 'none');
    await js(`window.__msh.play?.()`);
    t.ok('…Play on the lock screen plays the sound, on the <audio>', await untilSounds(AU, 6000) && (await which()) === 'audio', await log());
    t.ok('…from its place', Math.abs((await at(AU)) - held) < 6, `${held} -> ${await at(AU)}`);
    await see(true);
    t.ok('…and the picture is back with the app', await untilSounds(VI, 6000) && (await which()) === 'video', await log());
  }
  console.log('   the phone drops the buffer of a paused video');
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  // The element, not the seek bar: 15 s after a control a jump still counts as the listener's.
  await js(`(${VI}.currentTime = 180, 1)`);
  await seconds(async () => (await place()) >= 181, 6000);
  await js(`(${VI}.currentTime = 0, 1)`);
  t.ok('a jump to 0 that nobody asked for is put back', (await seconds(async () => (await at(VI)) >= 180, 6000)) !== null, `${await at(VI)}`);
  console.log('   the iPhone\'s own full screen: its seek bar moves the element, and says nothing to the page');
  await js(`(Object.defineProperty(${VI}, 'webkitDisplayingFullscreen', { value: true, configurable: true }), ${VI}.currentTime = 0, 1)`);
  await wait(3000);
  const back = await at(VI);
  t.ok('a drag back to the start stays', back > 0 && back < 10 && (await place()) < 10, `${back}, bar ${await place()}`);
}

// ---------------------------------------------------------------------------
if (section(8, 'A download: the picture comes from the phone, also with no signal')) {
  await openShow(SHOW);
  const ROW = `[...document.querySelectorAll('li')].find((li) => ${titled(0)} && li.querySelector('button[aria-label^="More actions for "]'))`;
  await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok('it is downloaded', await until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000), await js(`${ROW}?.textContent`));
  lose();
  await tapRow(0);
  t.ok('no signal: it plays, with its picture', await untilSounds(VI) && await pictureShows(), await log());
  t.equal('…from the download', await js(`${VI}.currentSrc.startsWith('blob:')`), true);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 100, 5000);
  await choose('Audio');
  t.ok('Audio: the same file, as sound, at its place', await untilSounds(AU) && (await at(AU)) >= 99 && await js(`${AU}.currentSrc.startsWith('blob:')`), await log());
  await choose('Video');
  t.ok('Video: the picture again, at its place', await untilSounds(VI) && (await at(VI)) >= 99 && await js(`${VI}.currentSrc.startsWith('blob:')`), await log());
  await shot('offline');
  back();
}

// ---------------------------------------------------------------------------
if (section(9, 'A reload, and a clip of the time')) {
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  await seek(90);
  await seconds(async () => (await at(VI)) >= 91, 6000);
  await js(`window.__msh.pause?.()`);
  await wait(800);
  const held = await place();
  await send('Page.reload');
  t.ok('after a reload the item is there, paused, at its place', await until(`!!document.querySelector('${MINI_BAR}') && Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1) > 80`, 20000), `${held}; ${await js(BAR)}`);
  t.equal('…with no sound', await which(), 'none');
  t.ok('…and never a black box', ['video', 'cover over video'].includes(await js(tile)), await js(tile));
  await press();
  t.ok('▶ plays the picture from the place', await untilSounds(VI) && Math.abs((await at(VI)) - held) < 8, `${held} -> ${await at(VI)}; ${await log()}`);
  await tapRow(1); await untilSounds(AU);
  await tapRow(0);
  t.ok('another item and back: the resume place', await untilSounds(VI) && (await at(VI)) > 85, `${await at(VI)}`);
}

// ---------------------------------------------------------------------------
if (section(10, 'A boost and a clip on the picture')) {
  await openShow(SHOW, { seed: { 'bmb:rail_pref': 'webln' } });
  await tapRow(0);
  await untilSounds(VI);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 101, 6000);
  await js(`([...document.querySelectorAll('${MINI_BAR} button')].find((b) => /boost/i.test(b.getAttribute('aria-label') ?? b.title ?? b.textContent))?.click(), 1)`);
  const SEND = `[...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') ?? [])].find((b) => /^send [\\d,]+ sats?$/i.test(b.textContent.trim()))`;
  t.ok('BOOST opens over the picture', await until(`!!document.querySelector('[role="dialog"] input')`, 8000));
  await js(`(document.querySelector('[role="dialog"] input[type="number"], [role="dialog"] input[inputmode="numeric"]')?.focus(), document.activeElement?.select?.(), 1)`);
  await send('Input.insertText', { text: '100' });
  await until(`!!(${SEND}) && !(${SEND}).disabled`, 8000);
  await wait(900); // SEND's tap guard
  const p1 = await at(VI);
  await js(`(${SEND}.click(), 1)`);
  await seconds(async () => (await js('window.__paid.length')) > 0, 10000);
  const sent = await js(`window.__paid.map((x) => { const v = x.customRecords?.['7629169']; try { return { sats: Number(x.amount), ...JSON.parse(v.trim().startsWith('{') ? v : new TextDecoder().decode(Uint8Array.from(v.match(/../g), (h) => parseInt(h, 16)))) }; } catch { return { raw: String(v).slice(0, 80) }; } })`);
  t.equal('one boost of 100 sats goes to the stand-in wallet', sent.map((x) => [x.sats, x.action]), [[100, 'boost']], JSON.stringify(sent));
  t.ok('…at the second the picture is at', Math.abs(Number(sent[0]?.ts) - p1) < 25, `ts ${sent[0]?.ts}, picture ${p1}`);
  t.equal('…and the picture plays on', await which(), 'video', await log());

  // Clips are behind a switch: build with NEXT_PUBLIC_CLIPS=on for this half.
  await openShow(SHOW);
  await tapRow(0);
  await untilSounds(VI);
  await seek(100);
  await seconds(async () => (await at(VI)) >= 101, 6000);
  await openFull();
  await js(`(document.querySelector('button[aria-label="More actions for this episode"]').click(), 1)`);
  if (!await until(`!!document.querySelector('[data-clip-tile]')`, 3000)) console.log('  --   not tested: a clip (this build has no NEXT_PUBLIC_CLIPS=on)');
  else {
    await js(`(document.querySelector('[data-clip-tile]').click(), 1)`);
    await until(`!!document.querySelector('[data-clip-preview="end"]')`, 5000);
    await js(`(document.querySelector('[data-clip-preview="end"]').click(), 1)`);
    const played = await seconds(async () => (await which()) === 'video', 6000);
    const stopped = await seconds(async () => (await which()) === 'none', 12000);
    t.ok('a clip plays on the picture and stops at its end', played !== null && stopped !== null, await log());
  }
}

// ---------------------------------------------------------------------------
/** The file an element plays: its name, or `blob` for a download. */
const plays = (el) => js(`(() => { const s = ${el}?.getAttribute('src') ?? ''; return s.startsWith('blob:') ? 'blob' : (/\\/([\\w.]+)\\?/.exec(s) ?? [])[1] ?? ''; })()`);
const switchSays = async () => ((await js(`!!${SWITCH('Audio')}`)) || await openFull(), await until(`!!${SWITCH('Audio')}`, 4000), js(`${SWITCH('Audio')}?.getAttribute('aria-pressed') === 'true' ? 'Audio' : ${SWITCH('Video')} ? 'Video' : 'none'`));
const untilPlays = async (el, file, ms = 12000) => (await seconds(async () => (await plays(el)) === file, ms)) !== null && untilSounds(el, 6000);
const paidSats = () => js(`(() => { const l = ${STREAM_PENDING}; return window.__paid.reduce((a, b) => a + Number(b.amount), 0) + (l ? Object.values(l.buckets).reduce((a, b) => a + b, 0) / 1000 : 0); })()`);

if (section(12, 'A video with an MP3 beside it: Audio plays the MP3, at the same place')) {
  await openShow(PAIRS, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  asked = [];
  await tapRow(20);
  t.ok('it starts with the picture', await untilPlays(VI, 'silent.mp4') && (await which()) === 'video', await log());
  const t0 = Date.now();
  t.ok('…and the MP3 is not fetched for that', !asked.some((a) => a.startsWith('full.mp3')), asked.join());
  let from = await at(VI);
  await choose('Audio');
  t.ok('Audio plays the MP3', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio', await log());
  t.ok('…at the same place', Math.abs((await at(AU)) - from) < 6, `${from} -> ${await at(AU)}`);
  t.equal('…and the video is let go', await plays(VI), '');
  const loud = await js(`(async () => { const c = new OfflineAudioContext(1, 48000, 48000); const out = [];
    for (const f of ['silent.mp4', 'full.mp3']) { const b = await c.decodeAudioData(await (await fetch('${HOST}/' + f + '?k=20')).arrayBuffer()); const d = b.getChannelData(0); let m = 0;
      for (let i = 0; i < b.sampleRate * 15; i++) m = Math.max(m, Math.abs(d[i])); out.push(m > 0.01); } return out; })()`);
  t.equal('…the first 15 s of the video are silent, those of the MP3 are not', loud, [false, true]);
  await seek(100);
  await seconds(async () => (await at(AU)) >= 101, 6000);
  from = await at(AU);
  await choose('Video');
  t.ok('Video: the picture, at the same place', await untilPlays(VI, 'silent.mp4') && Math.abs((await at(VI)) - from) < 6, `${from} -> ${await at(VI)}`);
  t.equal('…and the MP3 is let go', await plays(AU), '');
  await choose('Audio');
  await untilPlays(AU, 'full.mp3');
  await wait(Math.max(0, 21000 - (Date.now() - t0)));
  const sats = await paidSats();
  const wall = (Date.now() - t0) / 1000;
  t.ok('streamed sats over three switches: some, and never more than the clock (10 a second)', sats > 50 && sats <= (wall + 4) * 10, `${sats} sats in ${wall} s`);

  console.log('   the last seconds: the MP3 is 10 s shorter');
  await choose('Video');
  await untilPlays(VI, 'silent.mp4');
  await seek(234);
  await seconds(async () => (await at(VI)) >= 234.5, 6000);
  await choose('Audio');
  const heard = await untilPlays(AU, 'full.mp3', 5000);
  const place1 = await at(AU);
  t.ok('a switch after the end of the MP3 plays its last seconds, and ends nothing', heard && place1 > MP3_SEC - 7 && place1 < MP3_SEC, `${place1}; ${await log()}`);
  t.ok('…then it ends by itself, once', (await seconds(async () => (await which()) === 'none' && (await js(`${TOGGLE}?.getAttribute('aria-label')`)) === 'Play', 12000)) !== null, await log());
}

// ---------------------------------------------------------------------------
if (section(13, 'The MP3 in every place that must be sound')) {
  for (const [name, ua] of [['iPhone', IPHONE], ['Android', ANDROID]]) {
    await openShow(PAIRS, { ua });
    await tapRow(20);
    await untilSounds(VI);
    await seek(120);
    await seconds(async () => (await at(VI)) >= 121, 6000);
    const p0 = await at(VI);
    await see(false);
    t.ok(`${name}, hidden: the MP3 plays, at the place`, await untilPlays(AU, 'full.mp3') && Math.abs((await at(AU)) - p0) < 6, `${p0} -> ${await at(AU)}; ${await log()}`);
    await see(true);
    t.ok('…back: the picture, at the place', await untilPlays(VI, 'silent.mp4') && Math.abs((await at(VI)) - p0) < 12, `${p0} -> ${await at(VI)}`);
    await js(`window.__msh.pause?.()`); await wait(500);
    await see(false); await wait(300);
    await js(`window.__msh.play?.()`);
    t.ok('…paused, locked, Play on the lock screen: the MP3', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio', await log());
    await see(true);
  }
  await openShow(PAIRS, { ua: IPHONE });
  await tapRow(20); await untilSounds(VI);
  await choose('Audio'); await untilSounds(AU);
  await js(`(window.__refuse = 'video', 1)`);
  await choose('Video');
  t.ok('a <video> that may not start: the MP3', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio', await log());

  await openShow(PAIRS);
  await tapRow(21);
  t.ok('a video that cannot be read: the MP3', await untilPlays(AU, 'full.mp3', 20000), await log());
  await openFull();
  t.equal('…and no switch to the picture', await js(`!!${SWITCH('Video')}`), false);
  await openShow(PAIRS);
  await tapRow(23);
  t.ok('a video that is gone (404): the MP3', await untilPlays(AU, 'full.mp3', 20000), await log());
  await openShow(PAIRS);
  await tapRow(22); await untilSounds(VI);
  await seek(60); await seconds(async () => (await at(VI)) >= 61, 6000);
  await choose('Audio');
  t.ok('an MP3 that is gone: the sound of the video, at the place', await untilPlays(AU, 'silent.mp4', 20000) && Math.abs((await at(AU)) - 63) < 8, `${await at(AU)}; ${await log()}`);
  await openShow(PAIRS);
  await tapRow(25);
  t.ok('both gone: an error in words, and paused', (await seconds(() => js(`/not found/i.test(${BAR})`), 20000)) !== null && (await which()) === 'none', `${await js(BAR)}\n${await log()}`);

  // A phone that lets the hidden <video> play on: only that one, not each video of the list.
  await openShow(ALBUM, { ua: IPHONE });
  await tapRow(13); await untilSounds(VI);
  await js(`(window.__letHidden = true)`);
  await see(false);
  t.ok('an album with the phone locked: the video that plays goes on', await untilSounds(VI, 5000) && (await which()) === 'video', await log());
  for (let n = 0; n < 2 && await nowK() !== 12; n++) { await js(`window.__msh.previoustrack?.()`); await wait(900); }
  t.ok('…⏮ goes to the song before it', (await nowK()) === 12 && await untilSounds(AU, 5000), await log());
  await js(`window.__msh.nexttrack?.()`);
  t.ok('…⏭ and the video is back, still hidden: on the <audio>', (await seconds(async () => (await nowK()) === 13, 5000)) !== null && await untilSounds(AU, 8000) && (await which()) === 'audio', await log());
  await see(true);
  await openShow(PAIR_ALBUM, { ua: IPHONE });
  await tapRow(30); await untilSounds(AU);
  await see(false);
  t.ok('an album with the phone locked: a dead video with a live MP3 is played, not passed over', (await seconds(async () => (await nowK()) === 31, 12000)) !== null && await untilPlays(AU, 'short.mp3', 4000), await log());
  t.ok('…and the next song follows', (await seconds(async () => (await nowK()) === 32, 12000)) !== null && await untilSounds(AU, 5000), await log());
  await see(true);
}

// ---------------------------------------------------------------------------
if (section(14, 'An episode that Podcast Index built: its MP3 is known only after the start')) {
  await openShow(PAIRS);
  await tapRow(24);
  t.ok('it starts with the picture', await untilPlays(VI, 'silent.mp4'), await log());
  await choose('Audio');
  t.ok('Audio plays the MP3', await untilPlays(AU, 'full.mp3'), await log());
  await openShow(PAIRS, { ua: IPHONE });
  await see(false);
  await tapRow(24);
  t.ok('started with the page hidden: it ends up on the MP3, and plays', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio', await log());
  await see(true);
}

// ---------------------------------------------------------------------------
if (section(15, 'A download takes the MP3, and plays it with no signal')) {
  const ROW = (k) => `[...document.querySelectorAll('li')].find((li) => ${titled(k)} && li.querySelector('button[aria-label^="More actions for "]'))`;
  const BUTTON = `[...document.querySelectorAll('[role="menu"] button')].find((b) => /DOWNLOAD/.test(b.textContent))`;
  const says = () => js(`${BUTTON}?.getAttribute('aria-label') ?? ''`);
  // A press closes the menu.
  const untilSays = async (k, re) => { await openMenu(k); return seconds(async () => re.test(await says()), 8000); };
  const openMenu = async (k) => {
    if (await js(`!!document.querySelector('[role="menu"]')`)) return;
    await js(`${ROW(k)}.querySelector('button[aria-label^="More actions for "]').click()`);
    await until(`!!document.querySelector('[role="menu"]')`, 5000);
  };
  const load = async (k) => {
    await openMenu(k);
    const label = await says();
    await js(`${BUTTON}?.click()`);
    return [label, await until(`/✓ downloaded/.test(${ROW(k)}?.textContent ?? '')`, 30000)];
  };
  await openShow(PAIRS);
  asked = [];
  const [label, done] = await load(20);
  t.ok('it is downloaded', done, await js(`${ROW(20)}?.textContent`));
  t.ok('…the button named the size of the MP3, not of the video', /235 MB|224 MB/.test(label) && !/GB/.test(label), label);
  t.ok('…and that it is the audio', /the audio of Video item 20/.test(label), label);
  t.equal('…and only the MP3 was fetched', [...new Set(asked)], ['full.mp3?20']);
  console.log('   the button of an episode that Podcast Index built follows its download');
  lateK = '24'; late = [];
  await openMenu(24);
  await js(`${BUTTON}?.click()`);
  t.ok('it waits, or loads', (await untilSays(24, /^(Cancel the queued|Downloading)/)) !== null, await says());
  await seconds(async () => late?.length > 0, 8000);
  t.ok('…also when the MP3 is asked for', /^(Cancel the queued|Downloading)/.test(await says()), await says());
  await js(`${BUTTON}?.click()`);
  t.ok('…a second press cancels it', (await untilSays(24, /^Download /)) !== null, await says());
  letGo(); lateK = '6';
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' }); await wait(400);
  await openMenu(26);
  await js(`${BUTTON}?.click()`);
  t.ok('an MP3 that is gone: the button says that it failed', (await untilSays(26, /failed/)) !== null, await says());
  await js(`${BUTTON}?.click()`);
  await wait(1500);
  t.ok('…and a new try asks for the MP3 again, never for the video', (await untilSays(26, /failed/)) !== null && !asked.some((a) => a.startsWith('silent.mp4')), asked.join());
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' }); await wait(400);
  const [, done2] = await load(24);
  t.ok('an episode that Podcast Index built: also the MP3', done2 && asked.includes('full.mp3?24') && !asked.some((a) => a.startsWith('silent.mp4')), asked.join());
  await openMenu(27);
  await js(`${BUTTON}?.click()`);
  t.ok('a file whose host is down: the button says that it failed', (await untilSays(27, /failed/)) !== null, await says());
  const move = (k) => { const e = [...PAIR_ITEMS, ...PAIR_TRACKS].find((x) => x.title === `Video item ${k}`); e.enclosureUrl = e.enclosureUrl.replace('cut.mp3', 'full.mp3'); };
  move(27);
  await openShow(PAIRS);
  // The app itself tries the stopped row once more when it opens: a press during that try is STOP.
  await untilSays(27, /^(?!Downloading)./);
  const [label3, done3] = await load(27);
  t.ok('…its button, and so STOP and the cost, follows the file named now', /^Download /.test(label3) && !/failed/.test(label3), label3);
  t.ok('…its feed then names another address: a press takes that one', done3 && asked.includes('full.mp3?27'), asked.filter((a) => a.endsWith('?27')).join());
  lose();
  await tapRow(20);
  t.ok('no signal: the sound plays, from the download', await untilPlays(AU, 'blob') && (await which()) === 'audio', await log());
  t.equal('…and the switch says Audio', await switchSays(), 'Audio');
  await seek(100); await seconds(async () => (await at(AU)) >= 101, 6000);
  await choose('Video');
  t.ok('…Video with no signal: the sound goes on by itself, at the place', (await seconds(async () => (await plays(AU)) === 'blob' && (await which()) === 'audio', 15000)) !== null && (await at(AU)) > 98, `${await at(AU)}; ${await log()}`);
  const DIDNT = "Video didn't load: playing the downloaded audio";
  // On desktop the switch is in the small player, and nothing opened the other one.
  const note = () => js(DESKTOP ? `/video didn't load/.test(${BAR})` : `[...document.querySelectorAll('[data-fullscreen-player] p')].some((p) => p.offsetParent && p.textContent === ${JSON.stringify(DIDNT)})`);
  t.ok('…and one line says why', await note());
  await shot('video-didnt-load');
  if (DESKTOP) await wait(12500); // the small player takes its line away by itself
  await tapRow(24); await untilPlays(AU, 'blob');
  await tapRow(20); await seconds(async () => (await nowK()) === 20 && (await plays(AU)) === 'blob', 8000);
  t.equal('…and it does not come back with the item, when nobody pressed Video', await note(), false);
  await choose('Video');
  t.ok('…a new press that fails says it again, also after the first line went away', (await seconds(async () => (await plays(AU)) === 'blob' && (await which()) === 'audio', 15000)) !== null && await note(), await js(BAR));
  await seek(100); await seconds(async () => (await at(AU)) >= 101, 6000);
  back();
  await choose('Video');
  t.ok('with a signal: Video streams the picture', await untilPlays(VI, 'silent.mp4') && (await at(VI)) > 98, await log());
  t.equal('…and the line is gone', await note(), false);
  await js(`window.__msh.pause?.()`); await wait(800);
  lose();
  await send('Page.navigate', { url: `${APP}/downloads` });
  await until(`Number(document.querySelector('${MINI_BAR} input[type="range"]')?.value ?? -1) > 80`, 20000);
  await wait(800);
  await press();
  t.ok('after a reload with no signal: ▶ plays the download, at its place', await untilPlays(AU, 'blob') && (await at(AU)) > 95, `${await at(AU)}; ${await log()}`);
  await js(`[...document.querySelectorAll('main button[aria-expanded="false"]')].forEach((x) => x.click())`); await wait(500);
  t.equal('/downloads says "audio only", and cuts no length and no age', await js(`(() => { const s = [...document.querySelectorAll('main li button[aria-label^="Play "] span.font-mono')];
    return [s.some((x) => x.textContent === 'audio only'), s.filter((x) => x.scrollWidth > x.clientWidth && getComputedStyle(x).display === 'block').map((x) => x.textContent)]; })()`), [true, []]);
  t.equal('…and keeps no row of the address that the press replaced', await js(`/not finished/i.test(document.querySelector('main').textContent)`), false);
  await shot('downloads-page-no-signal');
  back();
  await tapDownload(24);
  t.ok('from /downloads: the sound', await untilPlays(AU, 'blob') && (await nowK()) === 24, await log());
  await choose('Video');
  t.ok('…and Video still shows the picture', await untilPlays(VI, 'silent.mp4'), await log());
  await shot('downloads');
  console.log('   a copy from before parts downloads that the element refuses');
  await js(`(async () => {
    const cache = await caches.open('bmb-downloads-v1');
    const db = await new Promise((ok, no) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    const store = db.transaction('downloads', 'readwrite').objectStore('downloads');
    const rows = ${JSON.stringify([[33, 'full.mp3', 'audio/mpeg'], [34, 'silent.mp4', 'video/mp4']].map(([k, file, type]) => ({
      key: `${HOST}/${file}?k=${k}`, enclosureUrl: `${HOST}/${file}?k=${k}`, enclosureType: type, sizeBytes: 4096, createdAt: k, itemGuid: item(PAIRS, k, file, 240).guid,
      feedGuid: PAIRS.podcastGuid, feedId: PAIRS.id, episodeId: 99300 + k, title: `Video item ${k}`, feedTitle: PAIRS.title, duration: 240, feedMedium: 'podcast',
      ...(file === 'full.mp3' ? { mainFile: { url: `${HOST}/silent.mp4?k=${k}`, type: 'video/mp4' } } : {}) })))};
    const saved = new Promise((ok) => { store.transaction.oncomplete = ok; });
    for (const r of rows) store.put(r);
    await saved; db.close();
    for (const r of rows) await cache.put(r.key, new Response(new Uint8Array(4096).fill(7), { headers: { 'content-type': r.enclosureType } }));
  })()`);
  await openShow(PAIRS);
  await tapRow(33);
  t.ok('its MP3: the one of the host plays', await untilPlays(AU, 'full.mp3'), await log());
  await tapRow(34);
  t.ok('its video: the picture of the host plays', await untilPlays(VI, 'silent.mp4'), await log());
  await choose('Audio');
  t.ok('…and Audio plays the MP3', await untilPlays(AU, 'full.mp3'), await log());
  console.log('   another tab finished the file that this tab saw fail');
  await openShow(PAIR_ALBUM);
  await openMenu(35);
  await js(`${BUTTON}?.click()`);
  t.ok('its first try fails', (await untilSays(35, /failed/)) !== null, await says());
  move(35);
  // At the restart limit, so the next open does not start it: a row that runs is never dropped.
  await js(`(async () => {
    const db = await new Promise((ok, no) => { const q = indexedDB.open('BmbDownloadPartsDB'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    const tx = db.transaction('partials', 'readwrite'), store = tx.objectStore('partials');
    const all = store.getAll();
    all.onsuccess = () => { for (const row of all.result) store.put({ ...row, restarts: 3 }); };
    await new Promise((ok) => { tx.oncomplete = ok; });
    db.close();
  })()`);
  await openShow(PAIR_ALBUM);
  const OLD = `${HOST}/cut.mp3?k=35`.replace('http:', 'https:'); // the key of its row
  const inDb = (body) => js(`(async () => {
    const db = await new Promise((ok, no) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    const tx = db.transaction('downloads', 'readwrite'), store = tx.objectStore('downloads');
    const q = ${body};
    await new Promise((ok) => { tx.oncomplete = ok; });
    db.close();
    return !!q.result;
  })()`);
  await inDb(`store.put(${JSON.stringify({ key: OLD, enclosureUrl: OLD, enclosureType: 'audio/mpeg', sizeBytes: 4096, createdAt: 35, itemGuid: item(PAIR_ALBUM, 35, 'cut.mp3', 240).guid,
    feedGuid: PAIR_ALBUM.podcastGuid, feedId: PAIR_ALBUM.id, episodeId: 99335, title: 'Video item 35', feedTitle: PAIR_ALBUM.title, duration: 240, feedMedium: 'music' })})`);
  const [, done35] = await load(35);
  await wait(1000);
  t.ok('a press takes the new address', done35 && asked.includes('full.mp3?35'), asked.filter((a) => a.endsWith('?35')).join());
  t.equal('…and the finished file of the other tab stays', await inDb(`store.get(${JSON.stringify(OLD)})`), true);
}

// ---------------------------------------------------------------------------
await send('Network.enable');
/** Chrome's own network, slowed. 0 = as fast as it goes. */
const net = (kbit) => send('Network.emulateNetworkConditions', { offline: false, latency: kbit ? 60 : 0, downloadThroughput: kbit ? kbit * 125 : -1, uploadThroughput: -1 });
const NOTE = (words) => DESKTOP ? `new RegExp(${JSON.stringify(words.split(':')[0].replace(/ (is on|was)/, ''))}, 'i').test(${BAR})` : `[...document.querySelectorAll('[data-fullscreen-player] p')].some((p) => p.offsetParent && p.textContent === ${JSON.stringify(words)})`;
const SLOW = 'Video was too slow: playing the audio';
const SAVER = 'Data saver is on: playing the audio';
const pics = async () => ((await plays(VI)) ? 'video' : 'sound');

if (section(16, 'The video is too slow: the MP3 takes over by itself')) {
  await openShow(HEAVY);
  await net(90);
  await tapRow(40);
  const t0 = Date.now();
  t.ok('a start that does not come: Audio by itself', (await seconds(async () => (await plays(AU)) === 'full.mp3', 25000)) !== null, await log());
  const took = (Date.now() - t0) / 1000;
  t.ok('…after 8 s, not before', took > 7 && took < 15, `${took} s`);
  t.equal('…and the video is not loaded any more', await plays(VI), '');
  t.ok('…the small player says why', (await seconds(() => js(`/video too slow: audio/.test(${BAR})`), 9000)) !== null, await js(BAR));
  await shot('slow-mini');
  t.ok('…and it sounds', await untilSounds(AU, 20000), await log());
  t.equal('…the switch says Audio', await switchSays(), 'Audio');
  t.ok('…with one line that says why', await js(NOTE(SLOW)));
  await shot('slow-full');
  await wait(9000);
  t.equal('…the small player shows the show again after a while', await js(`/video too slow/.test(${BAR})`), false);
  await net(0);
  await wait(3000);
  t.equal('a fast connection does not bring the picture back', await pics(), 'sound');
  await tapRow(42); await untilPlays(VI, 'silent.mp4');
  await tapRow(40);
  t.ok('…nor does a new start of the item', await untilPlays(AU, 'full.mp3'), await log());
  await closeFull();
  t.ok('…and the small player says why again', (await seconds(() => js(`/video too slow: audio/.test(${BAR})`), 5000)) !== null, await js(BAR));

  console.log('   the listener asks for the picture');
  await seek(30); await seconds(async () => (await at(AU)) >= 31, 6000);
  await net(1300);
  const from = await at(AU);
  await choose('Video');
  t.ok('Video: the picture, at the same place', (await seconds(async () => (await at(VI)) > from - 3, 25000)) !== null, await log());
  t.equal('…with no line', await js(NOTE(SLOW)), false);
  await wait(25000);
  t.ok('…and on a slow connection it stays: the press wins', (await pics()) === 'video' && !/video\.sound/.test((await log()).split('video.slow').pop().split('el=v').pop()), await log());
  await net(0);
}

// ---------------------------------------------------------------------------
if (section(17, 'Stops again and again; and what is not slowness')) {
  await openShow(HEAVY, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  await net(1300);
  await tapRow(43);
  const t0 = Date.now();
  t.ok('it starts with the picture', await seconds(async () => (await at(VI)) > 0.5, 20000) !== null, await log());
  t.ok('…stops, and stops: Audio by itself', (await seconds(async () => (await plays(AU)) === 'full.mp3', 70000)) !== null, await log());
  const from = await place();
  t.ok('…at the same place', from > 0 && (await untilSounds(AU, 15000)) && Math.abs((await at(AU)) - from) < 8, `${from} -> ${await at(AU)}; ${await log()}`);
  await wait(Math.max(0, 21000 - (Date.now() - t0)));
  const sats = await paidSats(), wall = (Date.now() - t0) / 1000;
  t.ok('…streamed sats over the change: some, and never more than the clock (10 a second)', sats > 30 && sats <= (wall + 4) * 10, `${sats} sats in ${wall} s`);
  await openShow(HEAVY);
  await net(90);
  await tapRow(41);
  await wait(16000);
  t.equal('a video with no audio file: it stays the picture', await pics(), 'video');
  t.equal('…and nothing says otherwise', await js(`/video too slow/.test(${BAR})`), false);
  await net(0);
  console.log('   the picture is in its own window');
  await openShow(HEAVY);
  await net(90);
  // Chrome opens no real picture-in-picture window headless: the page is told that there is one.
  await js(`Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, get: () => ${VI} })`);
  await tapRow(40);
  await wait(16000);
  t.equal('picture-in-picture: the picture stays there, however slow', await pics(), 'video');
  await js(`delete document.pictureInPictureElement`);
  t.ok('…and back in the page the rule holds again', (await seconds(async () => (await plays(AU)) === 'full.mp3', 25000)) !== null, await log());
  await net(0);
  await tapRow(42);
  t.ok('a first byte that comes after 3 s: the picture', (await seconds(async () => (await at(VI)) > 9, 25000)) !== null && (await pics()) === 'video', await log());
  lose();
  await tapRow(46);
  t.ok('no signal at all: the wait for the signal', (await seconds(() => js(`/waiting for signal/.test(${BAR})`), 60000)) !== null, `${await js(BAR)}\n${await log()}`);
  await wait(14000);
  t.equal('…and no change to Audio, which could not load either', await pics(), 'video');
  back();
  t.ok('…the signal is back: the picture goes on', (await seconds(async () => (await at(VI)) > 1, 40000)) !== null && (await pics()) === 'video', await log());
}

/** Item 28's VIDEO is on the device, as from before its MP3 was taken. */
const keepVideo28 = () => js(`(async () => {
    const url = '${HOST}/silent.mp4?k=28', bytes = await (await fetch(url)).arrayBuffer();
    const db = await new Promise((ok, no) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
    const tx = db.transaction('downloads', 'readwrite');
    tx.objectStore('downloads').put({ key: url, enclosureUrl: url, enclosureType: 'video/mp4', sizeBytes: bytes.byteLength, createdAt: 28, itemGuid: ${JSON.stringify(HEAVY_ITEMS.find((e) => e.title === 'Video item 28').guid)},
      feedGuid: '${HEAVY.podcastGuid}', feedId: ${HEAVY.id}, episodeId: 99328, title: 'Video item 28', feedTitle: '${HEAVY.title}', duration: 240, feedMedium: 'podcast' });
    await new Promise((ok) => { tx.oncomplete = ok; }); db.close();
    await (await caches.open('bmb-downloads-v1')).put(url, new Response(bytes, { headers: { 'content-type': 'video/mp4' } }));
  })()`);
const dropVideo28 = () => js(`(async () => {
  const url = '${HOST}/silent.mp4?k=28';
  const db = await new Promise((ok, no) => { const q = indexedDB.open('BmbDownloadsDB'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  const tx = db.transaction('downloads', 'readwrite'); tx.objectStore('downloads').delete(url);
  await new Promise((ok) => { tx.oncomplete = ok; }); db.close();
  await (await caches.open('bmb-downloads-v1')).delete(url);
})()`);

// ---------------------------------------------------------------------------
if (section(18, 'The data saver of the browser')) {
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true, addEventListener() {}, removeEventListener() {} } })` })).result;
  await openShow(HEAVY);
  asked = [];
  await tapRow(28);
  t.ok('it starts with the MP3', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio', await log());
  t.ok('…and nothing of the video is loaded', !asked.some((a) => a.startsWith('silent.mp4')), asked.join());
  t.equal('…the switch says Audio', await switchSays(), 'Audio');
  t.ok('…and one line says why', await js(NOTE(SAVER)));
  await choose('Video');
  t.ok('Video is one press away', await untilPlays(VI, 'silent.mp4'), await log());
  t.equal('…and the line is gone', await js(NOTE(SAVER)), false);
  await choose('Audio'); await untilPlays(AU, 'full.mp3');
  t.equal('Audio by a press: no line either', await js(NOTE(SAVER)), false);
  await openShow(HEAVY);
  await tapRow(29);
  t.ok('an episode that Podcast Index built: the MP3 as soon as it is known', await untilPlays(AU, 'full.mp3'), await log());
  await openShow(SHOW);
  await tapRow(0);
  t.ok('a video with no audio file: the picture', await untilPlays(VI, 'long.mp4'), await log());
  console.log('   the video itself is on the device, from before its MP3 was taken');
  await keepVideo28();
  await openShow(HEAVY);
  await tapRow(28);
  t.ok('it starts with its picture, from the device', await untilPlays(VI, 'blob') && (await which()) === 'video', await log());
  t.equal('…with no line', await js(NOTE(SAVER)), false);
  await tapRow(40);
  t.ok('…and an item with no copy starts with the MP3', await untilPlays(AU, 'full.mp3') && (await nowK()) === 40, await log());
  await dropVideo28();
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// ---------------------------------------------------------------------------
if (section(19, 'A YouTube page as the "video" of an audio episode')) {
  const video = () => js(`!!${SWITCH('Video')}`);
  await openShow(HEAVY);
  await tapRow(45);
  t.ok('it starts with its sound', await untilPlays(AU, 'long.mp3'), await log());
  await openFull();
  t.ok('beside a real file: there is a Video button', await video());
  await choose('Video');
  t.ok('…and it plays the real file, not the page marked default', await untilPlays(VI, 'long.mp4'), await log());
  await tapRow(44);
  t.ok('only a YouTube page: the sound plays', await untilPlays(AU, 'long.mp3') && (await nowK()) === 44, await log());
  await openFull();
  t.equal('…and there is no Video button', await video(), false);
  await shot('youtube-only');
  await closeFull();
  const ROW = (k) => `[...document.querySelectorAll('li')].find((li) => ${titled(k)} && li.querySelector('button[aria-label^="More actions for "]'))`;
  asked = [];
  await js(`${ROW(47)}.querySelector('button[aria-label^="More actions for "]').click()`);
  await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button')].find((b) => /DOWNLOAD/.test(b.textContent)).click()`);
  t.ok('a YouTube page as the main file: a download takes the MP3 that the feed names', await until(`/✓ downloaded/.test(${ROW(47)}?.textContent ?? '')`, 20000) && asked.includes('full.mp3?47'), asked.join());
  await tapRow(47);
  t.ok('…and ▶ plays it', await untilPlays(AU, 'blob') && (await nowK()) === 47, await log());
}

// ---------------------------------------------------------------------------
if (section(20, 'A video whose sound the browser cannot play')) {
  // What an iPhone says of an MP4 with MP3 sound: no audio track. Chrome has no such list.
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, get() {
    return { length: /blob:|m3u8|silent\\.mp4|long\\.mp4\\?k=0/.test(this.currentSrc) ? 0 : 1 }; } })` })).result;
  // The server's answer is AAC for these files, so this is the SECOND way: it is heard.
  const MUTE = "This browser can't play this video's sound";
  const line = (words) => js(DESKTOP ? `/no video sound here/.test(${BAR})` : `[...document.querySelectorAll('[data-fullscreen-player] p')].some((p) => p.offsetParent && p.textContent === ${JSON.stringify(words)})`);
  await openShow(HEAVY, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  const t0 = Date.now();
  await tapRow(28);
  t.ok('it starts with the picture', await untilPlays(VI, 'silent.mp4'), await log());
  await seek(100);
  t.ok('…the MP3 takes over by itself', (await seconds(async () => (await plays(AU)) === 'full.mp3', 8000)) !== null && (await untilSounds(AU, 6000)), await log());
  t.ok('…at the same place', Math.abs((await at(AU)) - 102) < 6, `${await at(AU)}`);
  t.ok('…the small player says why', await js(`/no video sound here/.test(${BAR})`), await js(BAR));
  const cut = (words) => js(`(() => { const all = [...document.querySelectorAll('${MINI_BAR} *')].filter((x) => x.textContent.includes('${words}'));
    return all.length ? all.filter((x) => getComputedStyle(x).textOverflow === 'ellipsis' && x.scrollWidth > x.clientWidth).length : 'not there'; })()`);
  t.equal('…and nothing of it is cut', await cut('no video sound here'), 0);
  await shot('silent-mini');
  t.equal('…the switch says Audio', await switchSays(), 'Audio');
  t.ok('…with one line that says why', await line(`${MUTE}. Playing the audio version.`));
  await shot('silent-full');
  await wait(Math.max(0, 21000 - (Date.now() - t0)));
  const sats = await paidSats(), wall = (Date.now() - t0) / 1000;
  t.ok('…streamed sats: some, and never more than the clock (10 a second)', sats > 30 && sats <= (wall + 4) * 10, `${sats} sats in ${wall} s`);
  await choose('Video');
  await wait(3000);
  t.equal('a press on Video: the audio goes on', [await plays(AU), await untilSounds(AU, 3000), await switchSays()], ['full.mp3', true, 'Audio'], await log());
  t.ok('…and the line answers the press', await line(`${MUTE}, so the audio version stays on.`));
  await shot('silent-asked');
  await tapRow(46);
  t.ok('a video with a sound track: the picture stays', (await seconds(async () => (await at(VI)) > 4, 15000)) !== null && (await pics()) === 'video', await log());
  t.equal('…and nothing says otherwise', await js(`/no (video )?sound/.test(${BAR})`), false);
  await tapRow(42);
  t.ok('another item with no sound track', (await seconds(async () => (await nowK()) === 42 && (await plays(AU)) === 'full.mp3', 15000)) !== null, await log());
  await tapRow(46); await untilPlays(VI, 'heavy.mp4');
  asked = [];
  await tapRow(42);
  t.ok('…starts with the MP3 when it comes back', await untilPlays(AU, 'full.mp3') && !asked.some((a) => a.startsWith('silent.mp4')), asked.join());
  await openShow(PAIRS);
  await tapRow(22);
  t.ok('its MP3 is gone from the host: the picture stays, and the line says it', await untilPlays(VI, 'silent.mp4') && (await seconds(() => js(`/no video sound here/.test(${BAR})`), 6000)) !== null && (await pics()) === 'video', await log());
  await openShow(SHOW);
  await tapRow(0);
  t.ok('no audio file at all: the picture stays, and the line says it', await untilPlays(VI, 'long.mp4') && (await seconds(() => js(`/no video sound here/.test(${BAR})`), 6000)) !== null && (await pics()) === 'video', await log());
  await tapRow(9); await untilPlays(AU, 'long.mp3');
  await choose('Video');
  t.ok('an HLS stream, whose track list says nothing: it plays on', (await seconds(async () => (await nowK()) === 9 && (await at(VI)) > 5, 15000)) !== null, await log());
  t.equal('…with no line', await js(`/no (video )?sound/.test(${BAR})`), false);
  console.log('   our server does not answer at first');
  await openShow(HEAVY, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '600', 'bmb:rail_pref': 'webln' } });
  probeDown = true;
  await tapRow(28);
  t.ok('the picture stays, and the line says that it has no sound', await untilPlays(VI, 'silent.mp4') && (await seconds(() => js(`/no video sound here/.test(${BAR})`), 6000)) !== null, await js(BAR));
  t.equal('…and nothing of it is cut', await cut('no video sound here'), 0);
  if (!DESKTOP) await openFull();
  t.ok('…the full player says where the sound is', await line(`${MUTE}. Tap Audio to listen.`));
  if (!DESKTOP) await closeFull();
  await shot('silent-mute-mini');
  probeDown = false;
  t.ok('…the server answers: the MP3', (await seconds(async () => (await plays(AU)) === 'full.mp3', 16000)) !== null, await log());
  console.log('   the video itself is on the device');
  await keepVideo28();
  await openShow(HEAVY);
  await tapRow(28);
  t.ok('its copy has no sound here either: the MP3, from the network', await untilPlays(VI, 'blob') && (await seconds(async () => (await plays(AU)) === 'full.mp3', 8000)) !== null && (await untilSounds(AU, 6000)), await log());
  await tapRow(40); await untilPlays(AU, 'full.mp3');
  probeDown = true;
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await tapRow(28);
  t.ok('with no network: the picture of the copy, and the line', await untilPlays(VI, 'blob') && (await seconds(() => js(`/no video sound here/.test(${BAR})`), 6000)) !== null, `${await js(BAR)} ${await log()}`);
  probeDown = false;
  await net(0);
  t.ok('…the network is back: the MP3', (await seconds(async () => (await plays(AU)) === 'full.mp3', 16000)) !== null, await log());
  await dropVideo28();
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// ---------------------------------------------------------------------------
if (section(21, 'The same, known before play: the server reads the file, the browser says if it can play it')) {
  // An iPhone, as measured: no to MP3 in an MP4, yes to AAC, and an empty track list for it.
  const fake = ({ apple, firefox }) => `(() => {
    const can = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (type) { return /mp4a\\.6B${apple || firefox ? '' : '|mp3'}/i.test(type) ? '' : can.call(this, type); };
    ${apple ? `Object.defineProperty(navigator, 'vendor', { configurable: true, get: () => 'Apple Computer, Inc.' });
    Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, get() { return { length: /(mp3front|mp3end|nosound)\\.mp4/.test(this.currentSrc) ? 0 : 1 }; } });` : ''}
  })()`;
  // How far any picture came, and how loud nothing was: a silent second would show here.
  const seenPicture = `(() => { window.__pic = 0; setInterval(() => { const v = document.querySelector('video'); if (v && !v.paused) window.__pic = Math.max(window.__pic, v.currentTime); }, 40); })()`;
  const ids = [];
  const arm = async (source) => ids.push((await send('Page.addScriptToEvaluateOnNewDocument', { source })).result.identifier);
  const disarm = async () => { while (ids.length) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: ids.pop() }); };
  const full = (words) => js(`[...document.querySelectorAll('[data-fullscreen-player] p')].some((p) => p.offsetParent && p.textContent === ${JSON.stringify(words)})`);
  const cut = (words) => js(`(() => { const all = [...document.querySelectorAll('${MINI_BAR} *')].filter((x) => x.textContent.includes(${JSON.stringify(words)}) && x.offsetParent);
    return all.length ? all.filter((x) => getComputedStyle(x).textOverflow === 'ellipsis' && x.scrollWidth > x.clientWidth).length : 'not there'; })()`);
  const SOUND = "Apple can't play this video's sound", MINI = 'no video sound on Apple', MINI_MUTE = 'no sound on Apple';
  const openEpisode = async (k) => {
    await openShow(APPLE);
    soundAsks = []; asked = [];
    await send('Page.navigate', { url: `${APP}/?podcast=${APPLE.podcastGuid}&episode=${APPLE_ITEMS.find((e) => e.title === `Video item ${k}`).guid}` });
    await until(`!!document.querySelector('main button[aria-label="Play"], button.btn[aria-label="Play"]')`, 15000);
    await seconds(() => soundAsks.length > 0, 5000); await wait(500);
  };
  const pressPlay = () => js(`(document.querySelector('main button[aria-label="Play"], button.btn[aria-label="Play"]').click(), 1)`);
  /** The Video button on screen: its look, its box, and what a screen reader gets. */
  const button = () => js(`(() => { const b = ${SWITCH('Video')}; if (!b) return null; const r = b.getBoundingClientRect(), p = b.parentElement.getBoundingClientRect();
    return { off: b.getAttribute('aria-disabled'), disabled: b.disabled, why: document.getElementById(b.getAttribute('aria-describedby'))?.textContent ?? '', color: getComputedStyle(b).color, box: [r.width, r.height, p.width].map(Math.round).join('x') }; })()`);
  /** A press on Video keeps the audio, at its place, and the line answers. */
  const refusedPress = async (name, words) => {
    const before = await at(AU);
    if (!await js(`!!${SWITCH('Video')}`)) await openFull();
    const b = await button();
    t.ok(`${name}: the Video button is grey, can be pressed, and says why`, b?.off === 'true' && b.disabled === false && b.why === `${words}.`, JSON.stringify(b));
    await js(`(window.__pauses = 0, window.__counts || (window.__counts = document.addEventListener('pause', () => window.__pauses++, true) ?? 1), 1)`);
    await choose('Video'); await wait(1500);
    t.equal('…no element paused at the press', await js('window.__pauses'), 0);
    const now = await at(AU);
    t.ok(`${name}: a press on Video keeps the audio going`, (await switchSays()) === 'Audio' && (await which()) === 'audio' && now > before && now < before + 6, `${before} -> ${now} ${await which()} ${await log()}`);
    // On a desktop the switch is in the small player too: its line comes back.
    if (DESKTOP) t.ok('…the small player says it again', await js(`${BAR}.includes(${JSON.stringify(words === SOUND ? MINI : 'video has no sound')})`) || await full(`${words}, so the audio version stays on.`), await js(BAR));
    if (!await js(`!!document.querySelector('[data-fullscreen-player] p')?.getClientRects().length`)) await openFull();
    t.ok('…and the line answers the press', await full(`${words}, so the audio version stays on.`));
    await shot(`apple-refused-${name.split(' ')[0]}`);
    if (name.startsWith('60')) {
      await js(`(document.documentElement.dataset.theme = 'light', 1)`); await wait(400);
      await shot('apple-refused-light');
      await js(`(delete document.documentElement.dataset.theme, 1)`);
    }
    await closeFull();
  };

  await arm(fake({ apple: true })); await arm(seenPicture);
  await openShow(APPLE);
  soundAsks = [];
  await wait(1500);
  t.equal('a list of episodes asks nothing', soundAsks, []);
  await openEpisode(60);
  t.equal('an opened episode asks once, before play', soundAsks, ['60']);
  asked = [];
  await pressPlay();
  t.ok('PLAY starts the MP3', await untilPlays(AU, 'full.mp3'), await log());
  t.equal('…with no picture at all, and nothing of the video loaded', [await js('window.__pic'), asked.filter((a) => a.startsWith('mp3'))], [0, []]);
  t.ok('…the small player says why', await js(`${BAR}.includes(${JSON.stringify(MINI)})`), await js(BAR));
  await shot('apple-mini');
  await openFull();
  t.ok('…the full player says it too', await full(`${SOUND}. Playing the audio version.`));
  t.equal('…the switch is there and says Audio', await switchSays(), 'Audio');
  await shot('apple-full');
  await refusedPress('60 again', SOUND);
  for (const [k, what] of [[61, 'the index at the end']]) {
    await openEpisode(k); await pressPlay();
    t.ok(`${what}: the MP3 at once`, await untilPlays(AU, 'full.mp3') && (await js('window.__pic')) === 0, await log());
    await refusedPress(`${k} index-end`, SOUND);
  }
  await openEpisode(63); await pressPlay();
  t.ok('no sound track: the MP3 at once', await untilPlays(AU, 'full.mp3') && (await js('window.__pic')) === 0, await log());
  await refusedPress('63 no-track', 'This video has no sound');

  console.log('   a tap on Video never changes play or pause');
  await openEpisode(60); await pressPlay(); await untilPlays(AU, 'full.mp3'); await wait(3000);
  await openFull();
  const wants = () => js(`document.querySelector('[data-fullscreen-player] button[aria-label="Pause"]') ? 'plays' : 'paused'`);
  await js(`(document.querySelector('[data-fullscreen-player] button[aria-label="Pause"]').click(), 1)`); await wait(500);
  const held = await at(AU);
  for (let i = 0; i < 3; i++) { await choose('Video'); await wait(400); }
  t.ok('paused: three taps, and it stays paused at its place', (await wants()) === 'paused' && (await js(`${AU}.paused`)) && Math.abs((await at(AU)) - held) < 0.5, `${held} -> ${await at(AU)} ${await wants()}`);
  t.ok('…with the line', await full(`${SOUND}, so the audio version stays on.`));
  await js(`(document.querySelector('[data-fullscreen-player] button[aria-label="Play"]').click(), 1)`);
  t.ok('…Play goes on from there', await untilSounds(AU, 6000) && (await at(AU)) >= held - 1, `${held} -> ${await at(AU)}`);
  await wait(6000); // the place is saved
  const place = await at(AU);
  soundAsks = [];
  await send('Page.reload', {});
  await until(`!!document.querySelector('${MINI_BAR}')`, 15000);
  await seconds(() => soundAsks.length > 0, 5000); await wait(500);
  await openFull();
  t.ok('opened again, the episode waits paused, and Video is grey', (await wants()) === 'paused' && (await button())?.off === 'true', JSON.stringify(await button()));
  await choose('Video'); await wait(800);
  t.ok('…a tap on Video: it stays paused, with the line', (await wants()) === 'paused' && await full(`${SOUND}, so the audio version stays on.`));
  await js(`(document.querySelector('[data-fullscreen-player] button[aria-label="Play"]').click(), 1)`);
  t.ok('…Play starts the MP3 at the saved place', await untilPlays(AU, 'full.mp3') && Math.abs((await at(AU)) - place) < 12, `${place} -> ${await at(AU)}`);
  await closeFull();

  console.log('   a tap on the row, with no page opened before');
  await openShow(APPLE, { seed: { 'bmb:stream_on': '1', 'bmb:stream_rate': '10000', 'bmb:rail_pref': 'webln' } });
  const t0 = Date.now();
  await tapRow(60);
  t.ok('the MP3 plays', await untilPlays(AU, 'full.mp3'), await log());
  t.ok('…after less than a second of picture', (await js('window.__pic')) < 1, `${await js('window.__pic')} s`);
  await wait(Math.max(0, 9000 - (Date.now() - t0)));
  const meter = () => js(`Number((/≋ (\\d+)/.exec(document.querySelector('${MINI_BAR}')?.textContent ?? '') ?? [])[1] ?? -1)`);
  t.ok('…with more than 1,000 sats streamed', (await meter()) > 1000, `${await meter()}`);
  t.equal('…nothing of the line is cut in the small player', await cut(MINI), 0);
  await shot('apple-mini-1000');
  await wait(Math.max(0, 21000 - (Date.now() - t0)));
  t.ok('…then the count comes back', await js(`/≋ \\d{4}/.test(${BAR})`), await js(BAR));
  const sats = await paidSats(), wall = (Date.now() - t0) / 1000;
  t.ok('…streamed sats: some, and never more than the clock', sats > 500 && sats <= (wall + 4) * 167, `${sats} sats in ${wall} s`);

  console.log('   AAC is as it was');
  await openEpisode(62); await pressPlay();
  t.ok('it starts with the picture', await untilPlays(VI, 'silent.mp4') && (await seconds(async () => (await at(VI)) > 4, 9000)) !== null, await log());
  t.equal('…with no line', await js(`/no (video )?sound/.test(${BAR})`), false);
  await choose('Audio'); await untilPlays(AU, 'full.mp3');
  const live = await button();
  t.ok('…its Video button is not grey', live.off === null && live.why === '', JSON.stringify(live));
  await choose('Video');
  t.ok('…Audio, then Video: the picture', await untilPlays(VI, 'silent.mp4') && (await switchSays()) === 'Video', await log());
  await openFull();
  await js(`(document.querySelector('[data-fullscreen-player] button[aria-label="Pause"]').click(), 1)`); await wait(400);
  await choose('Audio'); await wait(1200); await choose('Video'); await wait(1200);
  t.equal('…paused: Audio, then Video, and it stays paused', [await wants(), await which(), await switchSays()], ['paused', 'none', 'Video'], await log());
  await closeFull();

  console.log('   a tap before the answer');
  await openShow(APPLE);
  soundWait = 6000;
  await tapRow(61); await untilPlays(VI, 'mp3end.mp4');
  await choose('Audio'); await untilPlays(AU, 'full.mp3');
  await choose('Video');
  t.ok('the picture', (await seconds(async () => (await plays(VI)) === 'mp3end.mp4', 5000)) !== null, await log());
  soundWait = 0;
  t.ok('…the answer comes: the MP3 plays on, and Video is grey', await untilPlays(AU, 'full.mp3') && await until(`${SWITCH('Video')}?.getAttribute('aria-disabled') === 'true'`, 3000), await log());
  if (!await js(`!!document.querySelector('[data-fullscreen-player] p')?.getClientRects().length`)) await openFull();
  t.ok('…with the line that answers the tap', await full(`${SOUND}, so the audio version stays on.`));
  t.equal('…and the app says that it plays', await wants(), 'plays');
  await closeFull();

  console.log('   not known before play');
  await openShow(APPLE); await tapRow(64);
  t.ok('no MP4 at all: the MP3 plays, as for every broken video', await untilPlays(AU, 'full.mp3'), await log());
  t.equal('…with no word about its sound', await js(`/no (video )?sound/.test(${BAR})`), false);
  for (const [k, what] of [[66, 'a host with no Range support'], [67, 'a slow host']]) {
    await openShow(APPLE); await tapRow(k);
    t.ok(`${what}: the picture starts, and the MP3 takes over when it is heard`, (await seconds(async () => (await plays(AU)) === 'full.mp3', 15000)) !== null && (await untilSounds(AU, 6000)) && (await js('window.__pic')) >= 0.9, `${await js('window.__pic')} ${await log()}`);
    await refusedPress(`${k} heard`, SOUND);
  }

  console.log('   no way out');
  await openEpisode(65);
  t.equal('no audio file: the episode page says it before play', await js(`document.querySelector('[data-video-no-sound]')?.textContent ?? ''`), `${SOUND}.`);
  await shot('apple-page');
  await pressPlay();
  t.ok('…and the video plays, with the line', await untilPlays(VI, 'mp3front.mp4') && await js(`${BAR}.includes(${JSON.stringify(MINI_MUTE)})`), await js(BAR));
  if (!DESKTOP) t.equal('…which fits beside the picture-in-picture button', await cut(MINI_MUTE), 0);
  await shot('apple-mini-video');
  await openFull();
  t.ok('…in the full player', await full(`${SOUND}.`));
  await choose('Audio'); await wait(800); await choose('Video');
  t.ok('…and a press on Video shows the picture', await untilPlays(VI, 'mp3front.mp4') && (await switchSays()) === 'Video', await log());
  await closeFull();
  await openEpisode(69); await pressPlay();
  t.ok('a dead audio file: the picture, with the line', (await seconds(async () => (await plays(VI)) === 'mp3front.mp4', 12000)) !== null && await untilSounds(VI, 6000) && await js(`${BAR}.includes(${JSON.stringify(MINI_MUTE)})`), `${await js(BAR)} ${await log()}`);

  console.log('   an audio episode with an extra video');
  await openShow(APPLE);
  soundWait = 3000; // the answer comes late: the button turns grey under the eye
  await tapRow(68); await untilPlays(AU, 'long.mp3');
  if (!DESKTOP) await openFull();
  const first = await button();
  await until(`${SWITCH('Video')}?.getAttribute('aria-disabled') === 'true'`, 6000);
  const then = await button();
  soundWait = 0;
  t.ok('before the answer the button is as it was, after it grey', first.off === null && then.off === 'true' && first.color !== then.color, `${JSON.stringify(first)} ${JSON.stringify(then)}`);
  t.equal('…with no jump of the switch', then.box, first.box);
  if (!DESKTOP) await closeFull();
  t.equal('it plays its audio, with no line', await js(`/no (video )?sound/.test(${BAR})`), false);
  await refusedPress('68 extra', SOUND);
  await disarm();

  console.log('   another browser that cannot play it, and one that can');
  await arm(fake({ apple: false }));
  await openShow(APPLE); await tapRow(60);
  t.ok('the MP3', await untilPlays(AU, 'full.mp3'), await log());
  await openFull();
  t.ok("…and the words are not Apple's", await full("This browser can't play this video's sound. Playing the audio version."));
  await closeFull();
  await openShow(APPLE); await tapRow(63);
  t.ok('a video with no sound track, in a browser with no track list: its picture', await untilPlays(VI, 'nosound.mp4'), await log());
  await disarm();
  // Measured in Firefox 157: no to `mp4a.6B`, yes to `mp3`, and it plays the file.
  await arm(fake({ firefox: true }));
  await openShow(APPLE); await tapRow(60);
  t.ok('Firefox, which has another name for it: the picture stays', await untilPlays(VI, 'mp3front.mp4') && (await seconds(async () => (await at(VI)) > 4, 9000)) !== null && (await which()) === 'video', await log());
  await disarm();
  await openShow(APPLE); await tapRow(60);
  t.ok('Chrome as it is: the picture, with its sound', await untilPlays(VI, 'mp3front.mp4') && (await seconds(async () => (await at(VI)) > 3, 8000)) !== null && (await which()) === 'video', await log());
  t.equal('…with no line', await js(`/no (video )?sound/.test(${BAR})`), false);
}

// ---------------------------------------------------------------------------
// Chad, 2026-12-26, iPhone 11, Homegrown Hits 164: "I was listening to the audio version of this
// and pause it and when I went back to the app, it started playing the video version".
const PICKS = `(() => { try { return Object.values(JSON.parse(localStorage.getItem('bmb:play_as') ?? '{}').picks ?? {}).map((p) => p.v); } catch { return 'unreadable'; } })()`;
/** The phone threw the page away: the app loads again. What it holds, and what it does by itself. */
async function reopen() {
  asked = [];
  await send('Page.reload');
  await until(`document.readyState === 'complete' && !!document.querySelector('${MINI_BAR}')`, 20000);
  let sound = 'none';
  for (let i = 0; i < 12; i++) { await wait(200); if ((await which()) !== 'none') sound = await which(); }
  return { sound, place: await place(), loaded: asked.map((a) => a.split('?')[0]) };
}
const pauseAt = async (el, sec) => {
  await seek(sec); await seconds(async () => (await at(el)) >= sec + 1, 8000);
  await press(); await wait(600);
  return at(el);
};

if (section(22, 'The version he picked comes back with the episode')) {
  await openShow(PAIRS);
  await tapRow(20); await untilPlays(VI, 'silent.mp4');
  await choose('Audio'); await untilPlays(AU, 'full.mp3'); await closeFull();
  let held = await pauseAt(AU, 100);
  let r = await reopen();
  t.equal('main file a video, Audio picked, a reload: no sound by itself', r.sound, 'none', await log());
  t.ok('…at its place', Math.abs(r.place - held) < 3, `${held} -> ${r.place}`);
  t.ok('…nothing of the video is loaded', !r.loaded.includes('silent.mp4') && !/mp4/.test(await plays(VI)), r.loaded.join());
  t.equal('…the switch says Audio', await switchSays(), 'Audio');
  await closeFull();
  await press();
  t.ok('…▶ plays the MP3 from the place', await untilPlays(AU, 'full.mp3') && (await which()) === 'audio' && Math.abs((await at(AU)) - held) < 8, `${held} -> ${await at(AU)}; ${await log()}`);
  await tapRow(33); 
  t.ok('another episode of the show starts as always, with its picture', await untilPlays(VI, 'silent.mp4') && (await nowK()) === 33, await log());
  await tapRow(20);
  t.ok('…and the first one again: the MP3, at its place', await untilPlays(AU, 'full.mp3') && (await nowK()) === 20 && (await at(AU)) > 98, await log());

  console.log('   the page stays alive');
  for (const ua of [IPHONE, chromeUA]) {
    await openShow(PAIRS, { ua });
    await tapRow(20); await untilPlays(VI, 'silent.mp4');
    await choose('Audio'); await untilPlays(AU, 'full.mp3'); await closeFull();
    held = await pauseAt(AU, 100);
    await see(false); await wait(1500); await see(true); await wait(2500);
    t.equal(`${ua === IPHONE ? 'iPhone' : 'desktop'}: paused, away and back: no sound, and Audio`, [await which(), await switchSays()], ['none', 'Audio'], await log());
    await closeFull(); await press();
    t.ok('…▶ plays the MP3 from the place', await untilPlays(AU, 'full.mp3') && Math.abs((await at(AU)) - held) < 8, `${held} -> ${await at(AU)}`);
  }

  console.log('   the other way round: the video is the extra file');
  await openShow(CHOICE);
  await tapRow(70); await untilPlays(AU, 'long.mp3');
  await choose('Video'); await untilPlays(VI, 'long.mp4'); await closeFull();
  held = await pauseAt(VI, 100);
  r = await reopen();
  t.equal('Video picked, a reload: no sound by itself', r.sound, 'none', await log());
  t.equal('…the switch says Video', await switchSays(), 'Video');
  await closeFull(); await press();
  t.ok('…▶ plays the picture from the place', await untilPlays(VI, 'long.mp4') && (await which()) === 'video' && Math.abs((await at(VI)) - held) < 8, `${held} -> ${await at(VI)}; ${await log()}`);
  await choose('Audio'); await untilPlays(AU, 'long.mp3'); await closeFull();
  await pauseAt(AU, 120);
  await reopen();
  t.equal('…then Audio picked, a reload: Audio', await switchSays(), 'Audio');
  await closeFull();

  console.log('   an episode that Podcast Index built: its extra video comes at play time');
  await openShow(CHOICE);
  await tapRow(74); await untilPlays(AU, 'long.mp3');
  await choose('Video'); await untilPlays(VI, 'long.mp4'); await closeFull();
  held = await pauseAt(VI, 100);
  await reopen();
  await until(`!!${SWITCH('Video')} || !!document.querySelector('${MINI_BAR}')`, 5000); await wait(1000);
  await press();
  t.ok('Video picked, a reload, ▶: the picture from the place', await untilPlays(VI, 'long.mp4') && Math.abs((await at(VI)) - held) < 8, `${held} -> ${await at(VI)}; ${await log()}`);
}

// ---------------------------------------------------------------------------
if (section(23, 'In a list: Up Next goes on, and nothing stops')) {
  await openShow(CHOICE_ALBUM);
  await tapRow(83); await untilPlays(VI, 'long.mp4');
  await choose('Audio'); await untilPlays(AU, 'long.mp4'); await closeFull();
  await tapRow(82); await untilPlays(AU, 'short.mp3');
  t.ok('a list reaches a video that he put on Audio: its sound', (await seconds(async () => (await nowK()) === 83, 12000)) !== null && await untilPlays(AU, 'long.mp4') && (await which()) === 'audio', await log());
  await tapRow(81); await untilPlays(AU, 'long.mp3');
  await choose('Video');
  t.ok('a press on a dead extra video says so, as before', (await seconds(() => js(`/video/i.test(${BAR}) && /not found|can't be played|load/i.test(${BAR})`), 15000)) !== null, `${await js(BAR)} ${await log()}`);
  await closeFull();
  await tapRow(80); await untilSounds(AU, 3000);
  await choose('Video'); await untilSounds(VI, 3000); await closeFull();
  await tapRow(83); await untilSounds(AU);
  await tapRow(80);
  t.ok('a song he put on Video starts with its picture', (await seconds(async () => (await plays(VI)) === 'short.mp4', 5000)) !== null, await log());
  t.ok('a video he picked before that is dead now: a line says so', (await seconds(async () => (await nowK()) === 81 && (await js(`[...document.querySelectorAll('[role="status"]')].some((e) => e.textContent === "Video didn't load")`)), 14000)) !== null, await log());
  t.ok('…and at its end the list goes on, past a video that is dead', (await seconds(async () => (await nowK()) === 81, 12000)) !== null && await untilPlays(AU, 'long.mp3', 15000), `${await js(BAR)} ${await log()}`);
}

if (section(27, 'A video he picked before starts with nobody at the screen')) {
  const said = (text) => js(`[...document.querySelectorAll('[role="status"]')].some((e) => e.textContent === ${JSON.stringify(text)})`);
  console.log('   a trailer that he picked before');
  await openShow(CHOICE);
  await tapRow(73); await untilPlays(AU, 'long.mp3');
  await choose('Video'); await untilPlays(VI, 'short.mp4'); await closeFull();
  await tapRow(77); await untilPlays(AU, 'long.mp3');
  await tapRow(73);
  t.ok('it starts with the trailer', (await seconds(async () => (await plays(VI)) === 'short.mp4', 5000)) !== null, await log());
  t.ok('…and at its end the sound goes on', (await seconds(async () => (await plays(AU)) === 'long.mp3' && (await which()) === 'audio', 15000)) !== null && (await nowK()) === 73, await log());
  await wait(1500);
  t.ok('…the episode is not marked as played', !(await js(`Object.keys(JSON.parse(localStorage.getItem('bmb:played') ?? '{}')).some((k) => /73$/.test(k))`)), await js(`localStorage.getItem('bmb:played')`));

  console.log('   a stream that is dead');
  await openShow(CHOICE);
  await tapRow(78); await untilPlays(AU, 'long.mp3');
  await choose('Video'); await wait(1500); await closeFull();
  await tapRow(77); await untilPlays(AU, 'long.mp3');
  await tapRow(78);
  t.ok('the sound goes on by itself, and a line says so', await untilPlays(AU, 'long.mp3', 15000) && (await nowK()) === 78 && (await which()) === 'audio' && await said("Video didn't load"), `${await js(BAR)} ${await log()}`);
}

// ---------------------------------------------------------------------------
if (section(24, 'What is no choice, and what has none')) {
  console.log('   the phone in a pocket');
  await openShow(PAIRS, { ua: IPHONE });
  await tapRow(20); await untilPlays(VI, 'silent.mp4');
  await see(false);
  t.ok('hidden: the MP3', await untilPlays(AU, 'full.mp3'), await log());
  await wait(11000); await js(`window.__msh.pause?.()`); await wait(600);
  await reopen();
  t.equal('…a reload: Video, as before', [await switchSays(), await js(PICKS)], ['Video', []]);
  await closeFull();

  console.log('   an old saved episode, and one with no video');
  await openShow(PAIRS);
  await tapRow(20); await untilPlays(VI, 'silent.mp4'); await pauseAt(VI, 60);
  t.equal('nobody pressed the switch: nothing is saved', await js(`localStorage.getItem('bmb:play_as')`), null);
  await reopen();
  t.equal('…a reload: the picture, as before', await switchSays(), 'Video');
  await closeFull();
  await tapRow(27); await wait(500);
  await openShow(CHOICE);
  await tapRow(77); await untilPlays(AU, 'long.mp3'); await pauseAt(AU, 60);
  const r = await reopen();
  t.equal('an episode with no video: no switch, no sound by itself', [await js(`!!${SWITCH('Video')}`), r.sound], [false, 'none']);
  await press();
  t.ok('…▶ plays it from its place', await untilPlays(AU, 'long.mp3') && (await at(AU)) > 58, await log());

  console.log('   a live item');
  await openShow(CHOICE);
  await tapRow(75); await untilPlays(AU, 'long.mp3');
  if ((await switchSays()) === 'none') console.log('  --   not tested: a live item with a switch');
  else {
    await choose('Video'); await untilPlays(VI, 'long.mp4'); await closeFull();
    t.equal('its version is not saved', await js(PICKS), []);
    await tapRow(77); await untilPlays(AU, 'long.mp3');
    await tapRow(75);
    t.ok('…and it starts with the sound', await untilPlays(AU, 'long.mp3') && (await nowK()) === 75, await log());
  }

  console.log('   storage that is broken, or takes nothing');
  for (const bad of ['{', 'null', '[]', '{"picks":5,"fails":[1]}', '{"picks":{"a":{"v":"x","at":1},"b":null},"fails":{"c":{"why":1}}}']) {
    await openShow(PAIRS, { seed: { 'bmb:play_as': bad } });
    await tapRow(20);
    t.ok(`${bad}: the picture, as with none`, await untilPlays(VI, 'silent.mp4'), await log());
  }
  const now = Date.now();
  await openShow(PAIRS, { seed: { 'bmb:play_as': JSON.stringify({ picks: Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`feed::old${i}`, { v: 'audio', at: now - 1e6 + i }])) }) } });
  await tapRow(20); await untilPlays(VI, 'silent.mp4');
  await choose('Audio'); await untilPlays(AU, 'full.mp3'); await closeFull();
  t.equal('230 choices and a new one: the newest 200 stay', await js(`(() => { const k = Object.keys(JSON.parse(localStorage.getItem('bmb:play_as')).picks); return [k.length, k.includes('feed::old229'), k.includes('feed::old30'), k.some((x) => !x.startsWith('feed::old'))]; })()`), [200, true, false, true]);
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'bmb:play_as') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; })()` })).result;
  await openShow(PAIRS);
  await tapRow(20); await untilPlays(VI, 'silent.mp4');
  await choose('Audio');
  t.ok('storage is full: the press works', await untilPlays(AU, 'full.mp3'), await log());
  await closeFull();
  await tapRow(33); await untilPlays(VI, 'silent.mp4');
  await tapRow(20);
  t.ok('…and holds for as long as the page lives', await untilPlays(AU, 'full.mp3') && (await nowK()) === 20, await log());
  await pauseAt(AU, 60);
  await reopen();
  t.equal('…after a reload it is as with no choice', await switchSays(), 'Video');
  await closeFull();
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  console.log('   the extra video is shorter than the place');
  await openShow(CHOICE);
  await tapRow(73); await untilPlays(AU, 'long.mp3');
  await seek(100); await seconds(async () => (await at(AU)) >= 101, 6000);
  await choose('Video');
  t.ok('Video: the sound goes on at its place', await untilPlays(AU, 'long.mp3', 8000) && (await at(AU)) > 98 && (await at(AU)) < 125, `${await at(AU)}; ${await log()}`);
  await closeFull();
  const held = await pauseAt(AU, 110);
  const back2 = await reopen();
  t.ok('…a reload keeps the place, with no sound by itself', Math.abs(back2.place - held) < 3 && back2.sound === 'none', `${held} -> ${back2.place}, ${back2.sound}`);
  await press();
  t.ok('…and ▶ goes on from there', await untilPlays(AU, 'long.mp3', 8000) && Math.abs((await at(AU)) - held) < 10, `${held} -> ${await at(AU)}; ${await log()}`);
}

// ---------------------------------------------------------------------------
if (section(25, 'A picture that failed does not come back with a reload')) {
  await openShow(HEAVY);
  await net(90);
  await tapRow(40);
  t.ok('too slow: the MP3 by itself', (await seconds(async () => (await plays(AU)) === 'full.mp3', 25000)) !== null, await log());
  await net(0);
  await untilSounds(AU, 20000); await pauseAt(AU, 40);
  t.equal('…that is no choice of his', await js(PICKS), []);
  await reopen();
  t.equal('a reload: the switch says Audio', await switchSays(), 'Audio');
  t.ok('…and the line says why', await js(NOTE(SLOW)));
  await closeFull(); await press();
  t.ok('…▶ plays the MP3', await untilPlays(AU, 'full.mp3'), await log());
  await press(); await wait(500);
  await js(`(() => { const r = JSON.parse(localStorage.getItem('bmb:play_as')); for (const f of Object.values(r.fails)) f.at -= 25 * 3600e3; localStorage.setItem('bmb:play_as', JSON.stringify(r)); })()`);
  await reopen();
  t.equal('a day later: the picture gets a new try', await switchSays(), 'Video');
  await closeFull();

  console.log('   a video whose sound this browser cannot play, found by hearing it');
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', { configurable: true, get() { return { length: /(mp3front|mp3end)\\.mp4/.test(this.currentSrc) ? 0 : 1 }; } })` })).result;
  await openShow(APPLE);
  await tapRow(66);
  t.ok('the MP3 takes over', (await seconds(async () => (await plays(AU)) === 'full.mp3', 15000)) !== null && await untilSounds(AU), await log());
  await pauseAt(AU, 60);
  t.equal('…that is no choice of his', await js(PICKS), []);
  const r = await reopen();
  t.equal('a reload: Audio, and Video is grey', [await switchSays(), await js(`${SWITCH('Video')}?.getAttribute('aria-disabled')`)], ['Audio', 'true']);
  await closeFull(); await press();
  t.ok('…▶ plays the MP3, and nothing of the video was loaded', await untilPlays(AU, 'full.mp3') && !asked.some((a) => a.startsWith('mp3end')) && r.sound === 'none', asked.join());
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// ---------------------------------------------------------------------------
if (section(26, 'The version he picked, with a copy on the device')) {
  const load = async (k) => {
    const ROW = `[...document.querySelectorAll('li')].find((li) => ${titled(k)} && li.querySelector('button[aria-label^="More actions for "]'))`;
    await js(`${ROW}.querySelector('button[aria-label^="More actions for "]').click()`);
    await until(`!!document.querySelector('[role="menu"]')`, 5000);
    await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
    return until(`/✓ downloaded/.test(${ROW}?.textContent ?? '')`, 30000);
  };
  await openShow(SHOW);
  t.ok('the video is on the device', await load(6));
  await tapRow(6); await untilPlays(VI, 'blob');
  await choose('Audio'); await untilPlays(AU, 'blob'); await closeFull();
  let held = await pauseAt(AU, 100);
  await reopen();
  t.equal('Audio picked, a reload: Audio', await switchSays(), 'Audio');
  await closeFull(); await press();
  t.ok('…▶ plays the copy as sound, from the place', await untilPlays(AU, 'blob') && Math.abs((await at(AU)) - held) < 8, `${held} -> ${await at(AU)}; ${await log()}`);

  await openShow(PAIRS);
  t.ok('the MP3 is on the device', await load(34));
  await tapRow(34); await untilPlays(AU, 'blob');
  await choose('Video'); await untilPlays(VI, 'silent.mp4'); await closeFull();
  held = await pauseAt(VI, 100);
  await reopen();
  t.equal('Video picked, a reload: Video', await switchSays(), 'Video');
  await closeFull(); await press();
  t.ok('…▶ streams the picture, from the place', await untilPlays(VI, 'silent.mp4') && Math.abs((await at(VI)) - held) < 8, `${held} -> ${await at(VI)}; ${await log()}`);
  await press(); await wait(500);
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })` })).result;
  await reopen();
  await press();
  t.ok('…and with no network the copy plays, as sound', await untilPlays(AU, 'blob') && (await at(AU)) > 95 && (await switchSays()) === 'Audio', await log());
  t.ok('…and the player says why', await js(`/video didn't load/i.test(${BAR}) || [...document.querySelectorAll('[role="status"]')].some((e) => /Video didn't load: playing the downloaded audio/.test(e.textContent))`), await js(BAR));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  console.log('   an extra video, the MP3 on the device, and a signal that carries nothing');
  await openShow(CHOICE);
  t.ok('the MP3 is on the device', await load(79));
  await tapRow(79); await untilPlays(AU, 'blob');
  await choose('Video'); await untilPlays(VI, 'long.mp4'); await closeFull();
  held = await pauseAt(VI, 100);
  lose();
  await reopen(); await press();
  t.ok('▶ plays the copy, from the place', await untilPlays(AU, 'blob', 30000) && Math.abs((await at(AU)) - held) < 10, `${held} -> ${await at(AU)}; ${await log()}`);
  const line = () => js(`[...document.querySelectorAll('[role="status"]')].some((e) => /Video didn't load/.test(e.textContent))`);
  t.ok('…and a line says so', await line());
  back();
  await choose('Video');
  t.ok('the signal is back, and Video shows the picture', await untilPlays(VI, 'long.mp4') && !(await line()), await log());
  await choose('Audio');
  t.ok('…then Audio is his choice: no line', await untilPlays(AU, 'blob') && !(await line()), await log());
  await closeFull();
}

// ---------------------------------------------------------------------------
if (section(28, 'A scrub before the first second has played: the cover or the picture, never both')) {
  /** What a person sees in a box: the cover (green or yellow) in the middle, the video (blue) at its side. */
  const seen = async (box, [middle, side]) => {
    const r = await js(`(() => { const r = ${box}?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    if (!r) return 'no box';
    const { result } = await send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
    const { data, info } = await sharp(Buffer.from(result.data, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const kind = ([fx, fy]) => { const i = (Math.floor(info.height * fy) * info.width + Math.floor(info.width * fx)) * 3; const [, green, blue] = data.subarray(i, i + 3);
      return blue > 120 && green < 110 ? 'video' : green > 120 && blue < 140 ? 'cover' : '-'; };
    return `${kind(middle)} ${kind(side)}`;
  };
  // Beside the pause glyph and the buttons on the stage.
  const onStage = () => seen(STAGE, [[0.35, 0.8], [0.06, 0.8]]);
  const watch = async (ms) => { const all = new Set(); for (const end = Date.now() + ms; Date.now() < end;) all.add(await onStage()); return [...all]; };
  // In WebKit `played` stays empty until the clock moves, for as long as the new place loads
  // (measured 2026-12-29: 3 s on a slow host, with a frame on the screen). Chrome fills it at once.
  const PLAYED = `Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'played')`;
  const start = async () => {
    flow();
    await openShow(SCRUB);
    await js(`(() => { const d = window.__played ??= ${PLAYED}; Object.defineProperty(HTMLMediaElement.prototype, 'played', { configurable: true,
      get() { return window.__still ? { length: 0, start: () => 0, end: () => 0 } : d.get.call(this); } }); window.__still = true; })()`);
    late = []; lateK = '90';
    await tapRow(90);
    await openFull();
    t.equal('no file yet: the cover', await onStage(), 'cover -');
    dam = 250_000; // about two seconds of picture at each new place
  };
  /** The file comes, and `then` runs as soon as its length is known: no frame has played. */
  const comes = async (then) => {
    await js(`(${VI}.addEventListener('loadedmetadata', () => { ${then} }, { once: true }), 1)`);
    letGo();
    await until(`${VI}.readyState >= 1`, 8000);
  };

  await start();
  const PLUS = `[...document.querySelectorAll('[data-fullscreen-player] button')].find((b) => b.getAttribute('aria-label') === 'Skip forward 30 seconds')?.click();`;
  await comes(PLUS + PLUS);
  t.ok('+30 twice: the place is 1:00', Math.abs((await place()) - 60) < 2, `${await place()}`);
  const early = await watch(3000);
  t.ok('…while it loads: never the cover and a frame together', early.every((x) => x === 'cover -' || x === 'video video'), JSON.stringify(early));
  flow();
  await until(`${VI}.readyState >= 3`, 8000);
  await wait(300);
  t.equal('…the frame of the new place is there: the picture, before anything counts as played', await onStage(), 'video video', await log());
  await shot('scrub');
  await js(`(window.__still = false, 1)`);
  t.ok('…and it plays on from there', await untilSounds(VI) && (await at(VI)) > 59, await log());

  console.log('   while it plays: far ahead, where no data is yet, and back');
  for (const to of [110, 5]) {
    dam = 20_000;
    await seek(to);
    const waits = await watch(1500);
    t.equal(`to ${to} s: the last frame stays while it waits, no cover`, waits, ['video video']);
    flow();
    t.ok('…and it plays there', await untilSounds(VI) && Math.abs((await at(VI)) - to) < 15, `${await at(VI)}; ${await log()}`);
  }

  console.log('   the seek bar, and the small player');
  await start();
  await closeFull();
  await comes(`const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 80);
    i.dispatchEvent(new Event('input', { bubbles: true }));`);
  const TILE = `${VI}.closest('.w-12')`;
  const small = new Set();
  for (const end = Date.now() + 2500; Date.now() < end;) small.add(await seen(TILE, [[0.5, 0.15], [0.1, 0.5]]));
  t.ok('the tile shows one or the other', [...small].every((x) => !/video/.test(x) || !/cover/.test(x)), JSON.stringify([...small]));
  flow();
  await until(`${VI}.readyState >= 3`, 8000);
  await wait(300);
  t.equal('…and then the picture', await js(tile), 'video', await log());
  await js(`(window.__still = false, 1)`);

  console.log('   paused before it ever played');
  await untilSounds(VI);
  await pauseAt(VI, 50);
  await reopen();
  await openFull();
  await until(`${VI}?.readyState >= 1`, 8000);
  t.equal('a reload: the cover, not the frame of 0:00 beside it', await watch(1000), ['cover -']);
  await closeFull(); await press(); await openFull();
  t.ok('…▶: the picture, from the place', await untilSounds(VI) && (await at(VI)) > 48 && (await onStage()) === 'video video', `${await at(VI)}; ${await log()}`);
}

t.equal('no exception in the page', pageErrors.filter((e) => !/AbortError|NotAllowedError/.test(e)), []);
host.close();
console.log(t.fails ? `\n${t.fails} main-video browser check(s) FAILED.` : `\nAll ${t.count} main-video browser checks passed.`);
await exit(t.fails ? 1 : 0);
