// `npm run e2e:bgvideo` — a playing <video> keeps its sound when the app goes
// to the background, on the browsers that pause a hidden <video> (iOS).
//
// THE REPORT, 2026-12-05 (Chad, iPhone, installed app): "I had the video up on
// Boost Me Bitch, then went to another app on my phone, and the audio of the
// video stopped. But if I switched over to audio and changed apps, that kept
// playing." WebKit gives a media element with a video track the background
// playback restriction and an <audio> none. `<Player>` now moves a playing
// <video> to the audio route on `visibilitychange` to hidden (the same
// re-source the Audio button makes, at the same position) and puts the picture
// back on return, since 2026-12-25 with no silence on the way (section 5).
//
// WHAT THIS CAN AND CANNOT PROVE. Chrome does not pause a hidden <video>, and a
// headless page cannot be sent to the background, so the hide is SYNTHETIC: the
// page's `visibilityState` is overridden and the event dispatched, with an
// iPhone user agent so `backgroundPausesVideo()` says yes. It proves the
// wiring: the <audio>'s `play()` is called INSIDE the event's task (the one
// thing iOS may need), at the <video>'s position, the store and the lock-screen
// session stay on the item, the return loads the <video> exactly once, and
// a desktop user agent or a paused item hands nothing off. Whether iOS lets the
// <audio> start while the app leaves the screen is the phone's to show.
//
// Two items, both on local media made by ffmpeg, served with Range support:
// an episode with an mp3 enclosure and an mp4 video <podcast:alternateEnclosure>,
// and a live item whose enclosure is an fMP4 HLS playlist (this Chrome plays
// HLS natively, so its Audio | Video switch shows, as on an iPhone).
//
// The answers of /api/* are made in the browser: no Podcast Index key.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4010      # in another terminal
//   APP_URL=http://127.0.0.1:4010 npm run e2e:bgvideo
//   ONLY=5,6 runs those sections; SLOW=<ms> is how late the host answers in 5 to 10; PLOG=1
//   prints the playback log of section 5; SHOTS=<folder> ONLY=none saves pictures of a return.
//   Needs ffmpeg.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const t = checker();
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` (or \`npm run build && npm start\`) in another terminal.`);

const HGH = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
const VOD = 'e2e-bgvideo-vod';
const LIVE = 'e2e-bgvideo-live';
const NEXT = 'e2e-bgvideo-next';
const PAIR = 'e2e-bgvideo-pair';
const ONLY_FILE = 'e2e-bgvideo-only';
const TRAILER = 'e2e-bgvideo-trailer';
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const section = (n, name) => {
  const on = !ONLY.length || ONLY.includes(String(n));
  if (on) console.log(`\n${n}. ${name}`);
  return on;
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const dir = mkdtempSync(join(tmpdir(), 'bmb-bgvideo-'));
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
// Longer than the video: the two files of an episode can be cut differently.
ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=140', '-ac', '2', '-b:a', '320k', join(dir, 'audio.mp3'));
ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=120', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=120',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '64k', '-shortest',
  '-movflags', '+faststart', join(dir, 'video.mp4'));
ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=60', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=60',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '64k', '-shortest',
  '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
  '-hls_segment_filename', join(dir, 'seg-%03d.m4s'), join(dir, 'live.m3u8'));

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.m4s': 'video/iso.segment', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg' };
/** How long each answer waits before its first byte, and the file that never answers. */
let slowMs = 0;
/** The next answer for video.mp4 only: this late. */
let lateOnce = null;
let dead = null;
const server = http.createServer((req, res) => {
  const name = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
  const file = join(dir, name);
  if (name.includes('..') || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  const size = statSync(file).size;
  const headers = {
    'content-type': TYPES[name.slice(name.lastIndexOf('.'))] ?? 'application/octet-stream',
    'cache-control': 'no-store', 'access-control-allow-origin': '*', 'accept-ranges': 'bytes',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const body = readFileSync(file);
  if (dead === name) return;
  const late = name === 'video.mp4' && lateOnce !== null ? lateOnce : slowMs;
  if (name === 'video.mp4') lateOnce = null;
  setTimeout(() => {
    const start = m?.[1] ? Number(m[1]) : 0;
    const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (m) res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    else res.writeHead(200, { ...headers, 'content-length': size });
    if (!late) { res.end(body.subarray(start, end + 1)); return; }
    // At four times the speed it plays, so that another place in the file is another request.
    let at = start;
    const step = Math.max(8192, Math.ceil(size / 120 * 4 / 10));
    const more = setInterval(() => {
      if (res.destroyed) { clearInterval(more); return; }
      res.write(body.subarray(at, Math.min(at + step, end + 1)));
      at += step;
      if (at > end) { clearInterval(more); res.end(); }
    }, 100);
  }, late);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const b = await launchChrome({ name: `bgvideo-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}` });
const { send, js, until, on } = b.page;
await send('Runtime.enable');
const DESKTOP_UA = await js('navigator.userAgent');
const finish = async () => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(t.fails ? `\n${t.fails} background-video check(s) FAILED.` : '\nAll background-video checks passed.');
  await exit(t.fails ? 1 : 0);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
// Every play() call, with the element and the moment, so a hand-off can be
// shown to have called the <audio>'s play() inside the event's own task.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const orig = HTMLMediaElement.prototype.play;
    window.__plays = [];
    // WHAT THIS PHONE DOES WITH A <video> THAT IS STARTED ON THE HIDDEN PAGE (\`hide\`, below).
    window.__hiddenVideo = 'refuses';
    const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push({ tag: this.tagName, src: this.getAttribute('src') || '' });
      if (this.tagName === 'VIDEO' && document.visibilityState === 'hidden') {
        const how = window.__hiddenVideo;
        if (how === 'refuses') return Promise.reject(new DOMException('no press', 'NotAllowedError'));
        // It says that it plays, and its clock stands.
        if (how === 'stands') { const at = this.currentTime; Object.defineProperty(this, 'currentTime', { configurable: true, get: () => at, set() {} });
          this.addEventListener('emptied', () => { delete this.currentTime; }, { once: true }); }
        if (how === 'stops') setTimeout(() => { if (document.visibilityState === 'hidden') this.pause(); }, 900);
      }
      return orig.apply(this, arguments);
    };
    // EACH LOAD IS A REAL LOAD. Chrome keeps the bytes of a URL for a while, so the element
    // that takes over plays from them, and no slow host is seen (measured: 20 ms). A phone's
    // player does not. A number behind each URL, which the app never sees.
    const P = HTMLMediaElement.prototype;
    const src = Object.getOwnPropertyDescriptor(P, 'src');
    const get = Element.prototype.getAttribute;
    const bare = (u) => (u || '').replace(/[?]load=\\d+$/, '');
    let loads = 0;
    Object.defineProperty(P, 'src', { configurable: true, get() { return bare(src.get.call(this)); },
      set(u) { src.set.call(this, /^http/.test(u) ? u + '?load=' + ++loads : u); } });
    P.getAttribute = function (n) { const v = get.call(this, n); return n === 'src' && v ? bare(v) : v; };
    // The lock-screen actions, so a case can press ⏭ while the page is hidden.
    window.__ms = {};
    if (navigator.mediaSession) {
      const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
      navigator.mediaSession.setActionHandler = (a, h) => { window.__ms[a] = h; return set(a, h); };
    }
    window.__vis = (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    };
  })();` });

// The answers of /api/* are made here: no Podcast Index key, and no real feed.
const value = { type: 'lightning', method: 'keysend', recipients: [{ name: 'e2e', type: 'node', address: '02' + 'a1'.repeat(32), split: 100 }] };
const image = 'https://covers.example.invalid/a.svg';
const COVER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a7"/><circle cx="5" cy="5" r="3" fill="#fc0"/></svg>');
const SHOW = { id: 990010, podcastGuid: HGH, title: 'E2E Background Show', author: 'e2e', medium: 'podcast', url: 'https://feeds.example.invalid/bg.xml', image, value };
const item = (k, guid, title, file, type, extra = {}) => ({ id: 990010 + k, guid, podcastGuid: HGH, feedId: SHOW.id, title: `E2E background video ${title}`,
  duration: 120, image, enclosureUrl: `${ORIGIN}/${file}`, enclosureType: type, value, ...extra });
const now = Math.floor(Date.now() / 1000);
const EPISODES = [
  item(1, VOD, 'episode', 'audio.mp3', 'audio/mpeg', { alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${ORIGIN}/video.mp4`, height: 180 }] }),
  item(3, NEXT, 'next', 'audio.mp3', 'audio/mpeg'),
  item(2, LIVE, 'live', 'live.m3u8', 'application/x-mpegURL', { liveStatus: 'live', liveStartTime: now - 600, liveEndTime: now + 3600 }),
  // The MAIN file is a video: with an audio file beside it (Homegrown Hits 164), and with none.
  item(4, PAIR, 'pair', 'video.mp4', 'video/mp4', { alternateEnclosures: [{ type: 'audio/mpeg', title: 'Audio', source: `${ORIGIN}/audio.mp3` }] }),
  item(5, ONLY_FILE, 'alone', 'video.mp4', 'video/mp4'),
  // An extra video much shorter than its episode.
  item(6, TRAILER, 'trailer', 'audio.mp3', 'audio/mpeg', { duration: 400, alternateEnclosures: [{ type: 'video/mp4', title: 'Video', source: `${ORIGIN}/video.mp4`, height: 180 }] }),
];
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: `${image}*`, requestStage: 'Request' }] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = m.params;
  const u = new URL(request.url);
  if (u.pathname === '/api/art' || request.url.startsWith(image)) {
    await send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/svg+xml' }], body: COVER.toString('base64') }).catch(() => {});
    return;
  }
  const answers = {
    '/api/by-guid': { podcast: SHOW },
    '/api/feed': { podcast: SHOW, episodes: EPISODES },
    '/api/live-status': { ok: true, items: [{ guid: LIVE, status: 'live' }] },
    '/api/video-sound': { sounds: null },
    '/api/audio-probe': { status: 206 },
    '/api/value-splits': { splits: [] },
    '/api/item-value': { read: true, value },
  };
  await send('Fetch.fulfillRequest', { requestId, responseCode: /^\/api\/(nostr|lightning)\//.test(u.pathname) ? 503 : 200,
    responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(answers[u.pathname] ?? {})).toString('base64') }).catch(() => {});
});

const press = async (expr) => {
  await js(`(${expr}).scrollIntoView({ block: 'center' })`);
  await wait(300);
  const box = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
};
// The page's PLAY, or — when the Up Next queue's head is this item and the
// player has loaded it (case 1c) — the mini-bar's ▶.
const PLAY = `([...document.querySelectorAll('button[aria-label="Play"]')].find((b) => /PLAY/.test(b.textContent) && !b.closest('${MINI_BAR}')) ?? document.querySelector('${MINI_BAR} button[aria-label="Play"]'))`;
const VIDEO_BTN = `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => /video/i.test(b.textContent) && b.offsetParent)`;
// On a phone the Audio | Video switch is in the fullscreen player; the mini-bar's
// copy is `hidden sm:inline-flex`. The title button opens it.
const OPEN_FULL = `document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`;
const PAUSE_BTN = `document.querySelector('${MINI_BAR} button[aria-label="Pause"]')`;
// The Pause a finger can reach: the fullscreen player covers the mini-bar.
const PAUSE_ON_TOP = `[...document.querySelectorAll('button[aria-label="Pause"]')].find((b) => { const r = b.getBoundingClientRect(); if (!r.width) return false; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && b.contains(hit); })`;
const media = `JSON.stringify(Object.fromEntries(['audio', 'video'].map((k) => { const m = document.querySelector('${MINI_BAR} ' + k) ?? document.querySelector(k); return [k, m && { src: m.getAttribute('src') || '', paused: m.paused, t: +m.currentTime.toFixed(2), rs: m.readyState }]; })))`;
const state = async () => JSON.parse(await js(media));
/** The cover art where the picture belongs, in the bar or the full screen; and the last picture. */
const COVER_SHOWN = `(() => { const v = document.querySelector('video'); const box = v?.closest('.video-stage') ?? v?.closest('.w-12'); return !box || [...box.children].some((x) => x.className === 'absolute inset-0' && !x.contains(v)); })()`;
const STILL_SHOWN = `(() => { const c = document.querySelector('video')?.parentElement?.querySelector('canvas'); return !!c && c.offsetWidth > 0 && c.width > 0; })()`;
const plog = async () => JSON.parse(await js(`(() => { const k = Object.keys(localStorage).find((k) => k.startsWith('bmb:plog')); return JSON.stringify(k ? JSON.parse(localStorage.getItem(k)) : []); })()`));
const session = async () => JSON.parse(await js(`JSON.stringify({ state: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata?.title ?? null })`));

/**
 * Hide, as iOS does on an app switch: it pauses the <video>, then tells the page (issue #1047:
 * 27 ms later). `race`: the `pause` event finds `document.hidden` true already, and the page
 * has not heard of the hide (twice in that log). Then `video` says what the phone does with a
 * <video> that the page starts again: `refuses` (sections 1 to 8: the way over the <audio>),
 * `plays`, `stands` (its clock) or `stops` (after 0.9 s).
 */
const hide = async ({ video = 'refuses', race = false } = {}) => JSON.parse(await js(`(async () => {
  window.__hiddenVideo = '${video}';
  if (${race}) window.__vis('hidden');
  if (/iPhone|Android/.test(navigator.userAgent)) document.querySelector('video')?.pause();
  await new Promise((r) => setTimeout(r, 20));
  window.__vis('hidden');
  const n0 = window.__plays.length;
  document.dispatchEvent(new Event('visibilitychange'));
  return JSON.stringify(window.__plays.slice(n0).map((p) => p.tag));
})()`));
const show = async () => {
  await js(`(() => { window.__vis('visible'); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); return 1; })()`);
};

async function openAndPlay(guid, ua, prep) {
  await send('Emulation.setUserAgentOverride', { userAgent: ua ?? DESKTOP_UA });
  // Each case starts clean: the app restores the last item from storage, and
  // it writes the current one back on `pagehide`, so the origin is cleared
  // from a blank page, after the app has gone.
  await send('Page.navigate', { url: 'about:blank' });
  await wait(500);
  await send('Storage.clearDataForOrigin', { origin: new URL(APP).origin, storageTypes: 'local_storage,session_storage,indexeddb,cache_storage,service_workers' });
  if (prep && !await prep()) return false;
  await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${guid}` });
  if (!await until(`!!${PLAY}`, 40000)) {
    t.fail(`${guid}: the item shows a PLAY button`, await js(`JSON.stringify([...document.querySelectorAll('button')].filter((b) => /play/i.test(b.textContent + (b.getAttribute('aria-label') ?? ''))).map((b) => (b.getAttribute('aria-label') ?? '') + '|' + b.textContent.trim().slice(0, 24)))`));
    return false;
  }
  await js(`localStorage.removeItem(Object.keys(localStorage).find((k) => k.startsWith('bmb:plog')) ?? 'x'); 1`);
  await wait(400);
  await press(PLAY);
  if (!await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime > 0.5; })()`, 20000)) {
    t.fail(`${guid}: the item plays on the <audio> first`, JSON.stringify(await state())); return false;
  }
  if (!await js(`!!${VIDEO_BTN}`)) { await press(OPEN_FULL); }
  if (!await until(`!!${VIDEO_BTN}`, 8000)) { t.fail(`${guid}: the Audio | Video switch shows`); return false; }
  await press(VIDEO_BTN);
  if (!await until(`(() => { const v = document.querySelector('video'); return !!v && !!v.getAttribute('src') && !v.paused && v.currentTime > 1; })()`, 25000)) {
    t.fail(`${guid}: 📺 Video plays on the <video>`, JSON.stringify(await state())); return false;
  }
  await wait(2500);
  return true;
}

// ---- 1. Episode with a video alternate, iPhone: hand-off at the same position, and back.
if (section(1, 'An episode on 📺 Video, iPhone: the app leaves the screen, then comes back') && await openAndPlay(VOD, IPHONE)) {
  const before = await state();
  const sess0 = await session();
  const during = await hide();
  t.ok('the <audio>\'s play() was called INSIDE the visibilitychange task', during.includes('AUDIO'), JSON.stringify(during));
  await wait(2500);
  const s1 = await state();
  await wait(1500);
  const s2 = await state();
  t.ok('the <audio> plays the episode after the hand-off', !!s2.audio?.src && !s2.audio.paused && s2.audio.t > s1.audio.t, JSON.stringify([s1.audio, s2.audio]));
  t.ok('…from where the <video> was (within 2.5 s, plus the 2.5 s it then played)', Math.abs(s1.audio.t - before.video.t) < 2.5 + 2.6, `video ${before.video.t} -> audio ${s1.audio.t} 2.5 s later`);
  t.ok('the <video> holds no source while hidden', !s2.video?.src, JSON.stringify(s2.video));
  t.ok('the mini-bar still offers PAUSE (the store is playing)', await js(`!!${PAUSE_BTN}`));
  const sess1 = await session();
  t.ok('the lock-screen session stays on the item, playing', sess1.state === 'playing' && sess1.title === sess0.title, JSON.stringify([sess0, sess1]));
  t.ok('the playback log records the hand-off (bg.audio)', (await plog()).some((l) => / bg\.audio item=/.test(l)));

  const audioT = (await state()).audio.t;
  await show();
  await wait(4000);
  const s3 = await state();
  t.ok('back on screen: the <video> plays again', !!s3.video?.src && !s3.video.paused && s3.video.t > 0.5, JSON.stringify(s3.video));
  t.ok('…from where the <audio> got to (within 6.5 s)', s3.video.t >= audioT - 1 && s3.video.t <= audioT + 6.5, `audio ${audioT} -> video ${s3.video.t} 4 s later`);
  t.ok('the <audio> is silent again, and stands ready for the next hide', !!s3.audio?.src && s3.audio.paused, JSON.stringify(s3.audio));
  const log = await plog();
  const back = log.findIndex((l) => / bg\.video /.test(l));
  const resources = back < 0 ? -1 : log.slice(back).filter((l) => / src el=v /.test(l)).length;
  t.ok('the return re-sources the <video> exactly ONCE (visibilitychange + focus, past the 1.5 s nudge)', resources === 1, log.slice(Math.max(0, back)).join(' | '));
}

// ---- 1b. Quick turns: the second event arrives before the new element has
// loaded. Both events go in ONE evaluation with one macrotask between them:
// React commits the first event's update in a microtask, so by the second one
// the other element has its new `src` and has not reached `loadedmetadata`
// (its `currentTime` reads 0). No network delay can make that window: Chrome
// serves a file it just played from its media cache.
/** Fire `first`, let one macrotask (or `ms`) pass, report the other element, fire `second`. */
const turn = (first, second, other, ms = 0) => js(`(async () => {
  const fire = (st) => { if (st === 'hidden') document.querySelector('video')?.pause(); window.__vis(st); document.dispatchEvent(new Event('visibilitychange')); if (st === 'visible') window.dispatchEvent(new Event('focus')); };
  fire('${first}');
  await new Promise((r) => setTimeout(r, ${ms}));
  const el = document.querySelector('${other}');
  const at = { src: !!el?.getAttribute('src'), rs: el?.readyState, t: el?.currentTime };
  fire('${second}');
  return JSON.stringify(at);
})()`);
if (section('1b', 'Quick turns on the same episode: back, or away again, before the other element has loaded') && await openAndPlay(VOD, IPHONE)) {
  const t0 = (await state()).video.t;
  const at1 = JSON.parse(await turn('hidden', 'visible', 'audio'));
  t.ok('the <audio> holds its file at the return', at1.src, JSON.stringify(at1));
  await wait(3500);
  const s1 = await state();
  t.ok('back before the <audio> loaded: the <video> plays on from where it was, not from 0', !!s1.video?.src && !s1.video.paused && s1.video.t >= t0 - 1, `before ${t0}, after ${s1.video?.t}`);
  await hide();
  await wait(2500);
  const a0 = (await state()).audio.t;
  await turn('visible', 'hidden', 'video');
  await wait(400);
  const s0 = await state();
  t.ok('back and away in one moment: the <audio> plays on, and the <video> holds nothing', !s0.audio.paused && !s0.video?.src, JSON.stringify(s0));
  slowMs = 1000;
  const at2 = JSON.parse(await turn('visible', 'hidden', 'video', 60));
  slowMs = 0;
  t.ok('the hide came while the <video> was still loading (src set, readyState 0)', at2.src && at2.rs === 0, JSON.stringify(at2));
  await wait(3000);
  const s2 = await state();
  t.ok('away again before the <video> loaded: the <audio> plays on from where it was, not from 0', !!s2.audio?.src && !s2.audio.paused && s2.audio.t >= a0 - 1, `before ${a0}, after ${s2.audio?.t}`);
  await show();
  await wait(1500);
}

// ---- 1c. The item changes while hidden (a lock-screen ⏭): nothing to put back.
/** Put each item in the Up Next queue from its own page, so ⏭ has a next one. */
async function queueBoth() {
  for (const [guid, title] of [[VOD, 'E2E background video episode'], [NEXT, 'E2E background video next']]) {
    await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${guid}` });
    const btn = `document.querySelector('button[aria-label="Add ${title} to the queue"]')`;
    // The page's QUEUE is a button, or a tile in its "More actions" menu.
    const more = `document.querySelector('button[aria-label="More actions"]')`;
    await until(`!!${btn} || !!${more}`, 40000);
    if (!await js(`!!${btn}`) && await js(`!!${more}`)) await press(more);
    if (!await until(`!!${btn}`, 8000)) { t.fail(`${title}: the page offers "Add to the queue"`); return false; }
    await press(btn);
    if (!await until(`!!document.querySelector('button[aria-label="Remove ${title} from the queue"]')`, 5000)) { t.fail(`${title}: the press queues it`); return false; }
  }
  return true;
}
if (section('1c', 'The lock screen skips to the next item while hidden') && await openAndPlay(VOD, IPHONE, queueBoth)) {
  const title0 = (await session()).title;
  await hide();
  await wait(2000);
  const had = await js(`typeof window.__ms.nexttrack === 'function'`);
  t.ok('the lock screen offers ⏭', had);
  if (had) {
    await js(`window.__ms.nexttrack({ action: 'nexttrack' }); 1`);
    await until(`navigator.mediaSession.metadata?.title !== ${JSON.stringify(title0)}`, 15000);
    await wait(2500);
    await show();
    await wait(3500);
    const s = await state();
    const log = await plog();
    const back = log.findIndex((l) => / bg\.video same=0/.test(l));
    t.ok('the return records the changed item (bg.video same=0)', back >= 0, log.slice(-8).join(' | '));
    t.ok('the next item plays on the <audio>, and the <video> holds no source', !!s.audio?.src && !s.audio.paused && !s.video?.src, JSON.stringify(s));
    t.ok('…and its title is on the lock screen', (await session()).title !== title0);
  }
}

// ---- 2. A live HLS item on 📺 Video, iPhone: hand-off to the native <audio>, and back.
if (section(2, 'A live HLS item on 📺 Video, iPhone') && await openAndPlay(LIVE, IPHONE)) {
  const during = await hide();
  t.ok('the <audio>\'s play() was called inside the visibilitychange task', during.includes('AUDIO'), JSON.stringify(during));
  await wait(3000);
  const s1 = await state();
  await wait(1500);
  const s2 = await state();
  t.ok('the live item plays on the <audio> while hidden', !!s2.audio?.src && !s2.audio.paused && s2.audio.t > s1.audio.t, JSON.stringify([s1.audio, s2.audio]));
  t.ok('the mini-bar still offers PAUSE', await js(`!!${PAUSE_BTN}`));
  await show();
  await wait(4000);
  const s3 = await state();
  t.ok('back on screen: the live <video> plays again', !!s3.video?.src && !s3.video.paused, JSON.stringify(s3.video));
  const log = await plog();
  const back = log.findIndex((l) => / bg\.video /.test(l));
  t.ok('…re-sourced exactly once', back >= 0 && log.slice(back).filter((l) => / src el=v /.test(l)).length === 1, log.slice(Math.max(0, back)).join(' | '));
}

// ---- 3. Paused: nothing to keep playing, nothing handed off.
if (section(3, 'Paused on 📺 Video, iPhone: hiding hands nothing off') && await openAndPlay(VOD, IPHONE)) {
  await press(PAUSE_ON_TOP);
  t.ok('the press pauses the <video>', await until(`document.querySelector('video')?.paused === true`, 5000));
  const during = await hide();
  await wait(1500);
  const s = await state();
  t.ok('no play() during the event, the <video> keeps its source', during.length === 0 && !!s.video?.src, JSON.stringify({ during, s }));
  t.ok('no bg.audio line', !(await plog()).some((l) => / bg\.audio /.test(l)));
  await show();
}

// ---- 4. A desktop browser keeps a hidden <video> playing: no hand-off there.
if (section(4, 'Desktop user agent: hiding hands nothing off')
  && await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  && await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  && await openAndPlay(VOD, null)) {
  const during = await hide();
  await wait(1500);
  const s = await state();
  t.ok('no play() during the event', during.length === 0, JSON.stringify(during));
  t.ok('the <video> keeps its source, and the <audio> stays empty', !!s.video?.src && !s.audio?.src, JSON.stringify(s));
  t.ok('no bg.audio line', !(await plog()).some((l) => / bg\.audio /.test(l)));
  await show();
}

// ---- 5. THE GAPS, MEASURED. Chad, 2026-12-24 (iPhone): "it takes a moment to switch over, and
// then when I open the app back up, it takes a minute to pick back up as well."
// Every answer of the media host waits SLOW ms before its first byte. The page looks at both
// elements every 20 ms. An element SOUNDS when it plays, is not muted and its clock moves.
const SLOW = Number(process.env.SLOW ?? 2000);
const watchSound = () => js(`(() => {
  clearInterval(window.__watch); window.__s = [];
  window.__watch = setInterval(() => {
    const row = [performance.now()];
    for (const el of [document.querySelector('${MINI_BAR} audio'), document.querySelector('video')]) row.push(el && !el.paused && !el.muted && el.volume > 0 && el.hasAttribute('src') ? el.currentTime : -1);
    window.__s.push(row);
  }, 20);
  return 1; })()`);
/** Since `watchSound`: ms of silence, ms of two sounds, and the furthest that the sound jumped
 *  from where it should be, in seconds. */
async function sound(label) {
  const rows = JSON.parse(await js(`(clearInterval(window.__watch), JSON.stringify(window.__s))`));
  // Its clock moved within 60 ms.
  const on = (i, k) => i >= 3 && rows[i][k] >= 0 && rows[i - 3][k] >= 0 && rows[i][k] > rows[i - 3][k];
  let silent = 0, both = 0, longest = 0, run = 0, jump = 0, was = null;
  for (let i = 4; i < rows.length; i++) {
    const ms = rows[i][0] - rows[i - 1][0];
    const a = on(i, 1), v = on(i, 2);
    if (a && v) both += ms;
    if (!a && !v) { silent += ms; run += ms; longest = Math.max(longest, run); if (was) was.quiet += ms; continue; }
    run = 0;
    const at = rows[i][a ? 1 : 2];
    if (was) { const off = at - was.at - (rows[i][0] - was.ms - was.quiet) / 1000; if (Math.abs(off) > Math.abs(jump)) jump = off; }
    was = { at, ms: rows[i][0], quiet: 0 };
  }
  const r = { silent: Math.round(silent), longest: Math.round(longest), both: Math.round(both), jump: Math.round(jump * 100) / 100 };
  console.log(`  ..   ${label}: silent ${r.silent} ms (longest ${r.longest}), two sounds ${r.both} ms, largest jump ${r.jump} s`);
  return r;
}
/** Open an item whose main file is a video, and let it play on the <video> from 1:00: what an
 *  <audio> holds of the start of its file is no help there. */
const FROM = 60;
async function openPicture(guid, ua = IPHONE) {
  slowMs = SLOW; dead = null;
  await send('Emulation.setUserAgentOverride', { userAgent: ua });
  await send('Page.navigate', { url: 'about:blank' });
  await wait(300);
  await send('Storage.clearDataForOrigin', { origin: new URL(APP).origin, storageTypes: 'local_storage,session_storage,indexeddb,cache_storage,service_workers' });
  await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${guid}` });
  if (!await until(`!!${PLAY}`, 40000)) { t.fail(`${guid}: the item shows a PLAY button`); return false; }
  await wait(400);
  await press(PLAY);
  await until(`document.querySelector('video')?.currentTime > 0.5`, 25000);
  await toPlace(FROM);
  if (!await until(`(() => { const v = document.querySelector('video'); return !!v && !v.paused && v.currentTime > ${FROM + 14}; })()`, 45000)) {
    t.fail(`${guid}: it plays on the <video>`, JSON.stringify(await state())); return false;
  }
  return true;
}
const toPlace = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const onPicture = `(() => { const v = document.querySelector('video'); const a = document.querySelector('audio'); return !!v?.getAttribute('src') && !v.paused && !v.muted && v.readyState > 2 && a.paused; })()`;

if (section(5, `The gaps, with a media host that is ${SLOW} ms late with each answer`)) {
  for (const [guid, name] of [[PAIR, 'an audio file beside the video'], [ONLY_FILE, 'the video file only']]) {
    if (!await openPicture(guid)) continue;
    const from = (await state()).video.t;
    await watchSound();
    await hide();
    await wait(SLOW * 3 + 1000);
    const out = await sound(`${name}, leaving`);
    t.ok(`${name}: the <audio> plays on, near the place`, Math.abs((await state()).audio.t - from - (SLOW * 3 + 1000 - out.silent) / 1000) < 1.5, JSON.stringify([from, await state()]));
    await watchSound();
    await show();
    const back = await until(onPicture, 25000);
    await wait(1500);
    const home = await sound(`${name}, coming back`);
    t.ok('…the picture comes back', back, `${JSON.stringify(await state())} ${(await plog()).slice(-12).join(' | ')}`);
    t.ok('…leaving costs one wait on the host, not two', out.silent < SLOW + 900, `${out.silent} ms`);
    t.ok('…coming back costs no silence', home.silent < 150, `${home.silent} ms`);
    t.ok('…with no jump or repeat', Math.abs(home.jump) < 0.35 && Math.abs(out.jump) < 0.6, `${home.jump} s, ${out.jump} s`);
    t.ok('…and never two sounds', home.both < 120 && out.both < 120, `${home.both} ms, ${out.both} ms`);
    if (process.env.PLOG) console.log((await plog()).slice(-45).join('\n'));
  }
}

// ---- 6. Turns that come one after another, on the slow host: never two sounds, never none.
if (section(6, 'Away, back, away, back within a second or two, on the slow host') && await openPicture(PAIR)) {
  await watchSound();
  await hide(); await wait(700); await show(); await wait(900); await hide(); await wait(300); await show(); await wait(500); await hide();
  await wait(SLOW + 1500);
  const away = await sound('three turns, then away');
  const s1 = await state();
  t.ok('away: the <audio> plays, and the <video> holds nothing', !!s1.audio.src && !s1.audio.paused && !s1.video?.src, JSON.stringify(s1));
  // The bytes at the place load once, whatever the listener does meanwhile.
  t.ok('…after one wait on the host', away.longest < SLOW + 900, `${away.longest} ms`);
  await watchSound();
  await show();
  t.ok('back: the picture', await until(onPicture, 25000), JSON.stringify(await state()));
  await wait(1000);
  await hide(); await wait(400); await show();
  t.ok('…and once more', await until(onPicture, 25000), JSON.stringify(await state()));
  await wait(500);
  const end = await sound('back, away and back');
  t.ok('…never two sounds', away.both < 120 && end.both < 200, `${away.both} ms, ${end.both} ms`);
  t.ok('…no jump', Math.abs(end.jump) < 0.6 && Math.abs(away.jump) < 0.6, `${away.jump} s, ${end.jump} s`);
}

// ---- 7. While the picture loads behind the sound: what the listener does counts.
/** Away until the <audio> is heard, and back: the picture starts to load. */
const awayAndBack = async () => {
  await hide();
  const heard = await until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !a.paused && a.readyState > 2 && a.currentTime > ${FROM}; })()`, 15000);
  await wait(600);
  await show();
  return heard;
};
const loading = `(() => { const v = document.querySelector('video'), a = document.querySelector('${MINI_BAR} audio'); return !!v?.getAttribute('src') && v.muted && !a.muted; })()`;
if (section(7, 'The picture loads behind the sound: pause, another place, mute, Audio')) {
  if (await openPicture(PAIR) && await awayAndBack()) {
    t.ok('back: the <video> loads, muted, and the <audio> plays on', await until(loading, 3000) && !(await state()).audio.paused, JSON.stringify(await state()));
    const quiet = await js(`(() => { const box = document.querySelector('${MINI_BAR} video')?.closest('.w-12'); return { cover: ${COVER_SHOWN}, still: ${STILL_SHOWN}, says: /continue|loading|⚠/i.test(document.querySelector('${MINI_BAR}').innerText) }; })()`);
    t.ok('…the bar shows the last picture in its box, not the cover, and no new words', quiet.still && !quiet.cover && !quiet.says, JSON.stringify(quiet));
    const pip = () => js(`document.querySelector('${MINI_BAR} button[aria-label="Picture-in-Picture"]')?.disabled ?? null`);
    t.ok('…and a picture that is not back cannot go into a window of its own', await pip() === true, String(await pip()));
    await js(`(${PAUSE_BTN}.click(), 1)`);
    await wait(SLOW * 2 + 2500);
    const p = await state();
    t.ok('paused: both stand still, for longer than the load takes', p.audio.paused && (p.video?.paused ?? true), JSON.stringify(p));
    await js(`(document.querySelector('${MINI_BAR} button[aria-label="Play"]').click(), 1)`);
    t.ok('…when it is back, it can', await until(onPicture, 25000) && await until(`document.querySelector('${MINI_BAR} button[aria-label="Picture-in-Picture"]')?.disabled === false`, 2000));
    t.ok('Play: the sound at its place, then the picture', await until(onPicture, 25000) && Math.abs((await state()).video.t - p.audio.t) < SLOW * 3 / 1000 + 6, JSON.stringify([p, await state()]));
  }
  if (await openPicture(PAIR) && await awayAndBack()) {
    await until(loading, 3000);
    await toPlace(20);
    await js(`(document.querySelector('button[aria-label="Mute"]')?.click(), 1)`);
    const there = await until(`(() => { const v = document.querySelector('video'), a = document.querySelector('${MINI_BAR} audio'); return a.paused && !v.paused && v.readyState > 2; })()`, 30000);
    const s = await state();
    t.ok('another place while it loads: the picture comes back there', there && s.video.t >= 19 && s.video.t < 45, JSON.stringify(s));
  }
}
if (section('7b', 'The picture waits ahead of the sound: a press on "back", 0:00, the end, Audio')) {
  // The picture stands ahead and waits for the sound: a press on "back" must not be undone.
  // A host that answers late once and then fast makes it stand ahead each time: the move aims
  // as far ahead as the last answer took. With equal answers it was a coin toss.
  if (await openPicture(PAIR) && (slowMs = 300) && (lateOnce = 3000) && await awayAndBack()) {
    const ahead = await until(`(() => { const v = document.querySelector('video'), a = document.querySelector('${MINI_BAR} audio'); return v.paused && v.readyState > 2 && v.currentTime > a.currentTime + 0.4; })()`, 20000);
    const from = (await state()).audio.t;
    await js(`(window.__ms.seekbackward({ action: 'seekbackward', seekOffset: 5 }), 1)`);
    const began = Date.now();
    const back = await until(onPicture, 40000);
    const s = await state();
    t.ok('back 5 s while the picture waits ahead: it takes over from the new place', ahead && back && s.video.t < from - 5 + (Date.now() - began) / 1000 + 1.5, JSON.stringify({ ahead, from, s, sec: (Date.now() - began) / 1000 }));
    // To the start, and away at once: the ready <audio> still stands at its last place.
    await toPlace(0);
    await hide();
    t.ok('to 0:00 and away: the sound starts at 0:00, not at its last place', await until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !a.paused && a.readyState > 2 && a.currentTime > 0; })()`, 15000) && (await state()).audio.t < 8, JSON.stringify(await state()));
    await show();
  }
  // The last seconds of the video: the sound plays the item out, and no network was slow.
  if (await openPicture(PAIR)) {
    await toPlace(108);
    await until(`document.querySelector('video').currentTime > 109 && document.querySelector('video').readyState > 2`, 20000);
    await hide();
    await until(`document.querySelector('${MINI_BAR} audio').currentTime > 116`, 20000);
    await show();
    await wait(11000);
    const s = await state();
    const lines = await plog();
    const log = lines.slice(lines.findLastIndex((l) => /bg\.video .*behind=1/.test(l)));
    t.ok('back in the last seconds: the sound plays on, and the video is not called slow', !s.audio.paused && s.audio.t > 124 && !log.some((l) => /video\.s(low|ound)/.test(l)) && log.some((l) => /bg\.picture why=end/.test(l)), JSON.stringify([s, log]));
  }
  if (await openPicture(PAIR) && await awayAndBack()) {
    await until(loading, 3000);
    await press(OPEN_FULL);
    await until(`!!${VIDEO_BTN}`, 5000);
    await js(`([...document.querySelectorAll('[data-video-toggle] button')].find((b) => /audio/i.test(b.textContent) && b.offsetParent).click(), 1)`);
    await wait(SLOW * 3);
    const s = await state();
    t.ok('Audio pressed while it loads: the sound goes on, and the <video> is let go', !s.audio.paused && !s.video?.src, JSON.stringify(s));
    await js(`(${VIDEO_BTN}.click(), 1)`);
    t.ok('…and Video still works after that', await until(onPicture, 25000), JSON.stringify(await state()));
  }
}

// ---- 8. A video that does not get ready: the sound simply goes on.
if (section(8, 'The video does not come: the sound goes on')) {
  for (const [guid, name] of [[PAIR, 'an audio file beside it'], [VOD, 'an extra video, asked for by the listener']]) {
    if (!(guid === VOD ? await openAndPlay(VOD, IPHONE) && (slowMs = SLOW, true) : await openPicture(guid))) continue;
    await hide();
    await until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !a.paused && a.readyState > 2; })()`, 15000);
    await wait(600);
    dead = 'video.mp4';
    await watchSound();
    await show();
    await wait(12000);
    const r = await sound(`${name}, 12 s with no video`);
    const s = await state();
    t.ok(`${name}: no silence, and the <audio> plays`, r.silent < 150 && !s.audio.paused, JSON.stringify([r, s]));
    const slow = (await plog()).some((l) => /video\.sound why=slow/.test(l));
    t.ok(guid === PAIR ? '…the slow-video rule ends it, and the <video> is let go' : '…the listener asked for that picture: it is still on its way', guid === PAIR ? slow && !s.video?.src : !slow && !!s.video?.src, `${slow} ${JSON.stringify(s)}`);
    dead = null;
  }
  // A connection that cannot carry both: the sound's clock stands whenever the video loads.
  if (await openPicture(PAIR) && await awayAndBack()) {
    await js(`(() => { const a = document.querySelector('${MINI_BAR} audio'), v = document.querySelector('video');
      const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      let since = 0, stood = 0;
      Object.defineProperty(a, 'currentTime', { configurable: true, set(t) { clock.set.call(this, t); },
        get() { const t = clock.get.call(this); if (!v.getAttribute('src')) { since = 0; return t; }
          since ||= Date.now(); if (Date.now() - since < 500) return (stood = t); return stood; } }); return 1; })()`);
    const over = await until(`!document.querySelector('video')?.getAttribute('src') && [...document.querySelectorAll('${MINI_BAR} *')].some((x) => /video too slow/.test(x.textContent))`, 45000);
    const log = (await plog()).slice(-60);
    const s = await state();
    t.ok('the sound runs dry beside the video three times: the video is let go for good, and the note says so', over && !s.audio.paused && log.filter((l) => /bg\.picture why=dry/.test(l)).length === 3 && log.some((l) => /video\.sound why=dry/.test(l)), JSON.stringify([over, s, log.filter((l) => / (bg|video)\./.test(l))]));
  }
}

// ---- 9. THE SAME <video> PLAYS ON. Chad, 2026-12-25 (iPhone 11): "when I minimize the app
// there's still the gap there", and on the return "the art for the song flashes real quick".
// Issue #1047 has the times: 0.54 s and 0.48 s, nearly all of it the seek of the <audio>.
/** From now on: every 20 ms, what stands where the picture belongs. */
const watchPicture = () => js(`(() => { clearInterval(window.__pw); window.__p = { looks: 0, cover: 0, empty: 0 };
  window.__pw = setInterval(() => { const v = document.querySelector('video'), p = window.__p; p.looks++;
    if (${COVER_SHOWN}) p.cover++; else if (!${STILL_SHOWN} && !(v.getAttribute('src') && v.readyState > 1)) p.empty++; }, 20); return 1; })()`);
const pictureSeen = async (label) => {
  const p = JSON.parse(await js('(clearInterval(window.__pw), JSON.stringify(window.__p))'));
  console.log(`  ..   ${label}: ${p.looks} looks, the cover in ${p.cover}, nothing in ${p.empty}`);
  return p;
};
for (const [n, video, name, limit] of [
  [9, 'plays', 'the phone lets the same <video> play on', 150],
  ['9b', 'stands', 'it says that it plays, and its clock stands', SLOW + 1300],
  ['9c', 'stops', 'it stops it again after 0.9 s', SLOW + 1300],
  ['9d', 'refuses', 'it refuses at once: the way over the <audio>', SLOW + 900],
]) {
  if (!section(n, `Leaving and coming back: ${name}`)) continue;
  for (const [guid, race, full] of video === 'plays' ? [[PAIR, false, false], [ONLY_FILE, true, true]] : [[PAIR, false, false]]) {
    if (!await openPicture(guid)) continue;
    if (full) { await js(`(${OPEN_FULL}.click(), 1)`); await wait(1500); }
    const what = `${guid === PAIR ? 'an audio file beside it' : 'the video file only'}${race ? ', the pause comes first' : ''}${full ? ', full screen' : ''}`;
    await watchSound();
    await watchPicture();
    await hide({ video, race });
    await wait(SLOW * 3 + 1000);
    const away = await state();
    const out = await sound(`${what}, leaving`);
    await watchSound();
    await show();
    const back = await until(onPicture, 25000);
    await wait(1500);
    const home = await sound(`${what}, coming back`);
    const p = await pictureSeen(what);
    const log = (await plog()).slice(-60);
    t.ok(`${what}: the sound goes on after ${limit} ms or less`, out.silent < limit && !(video === 'plays' ? away.video : away.audio).paused, JSON.stringify([out, away]));
    t.ok('…never two sounds, no jump, and none lost on the return', out.both < 120 && home.both < 120 && home.silent < 150 && Math.abs(out.jump) < 0.6 && Math.abs(home.jump) < 0.35, JSON.stringify([out, home]));
    t.ok('…the picture is back', back, JSON.stringify(await state()));
    t.ok('…and from the hide until then the cover never showed, and the box was never empty', p.looks > 100 && p.cover === 0 && p.empty === 0, JSON.stringify(p));
    t.ok('…the log has the time, and no pause from outside', log.some((l) => (video === 'plays' ? / bg\.play ran=1 ms=/ : / bg\.play ran=0 why=/).test(l)) && !log.some((l) => /pause\.outside/.test(l)), log.filter((l) => / (bg|pause|want|vis)/.test(l)).join(' | '));
    if (video === 'plays') t.ok('…nothing loaded again: one <video> all the time', !log.some((l) => / (bg\.audio|bg\.video|bg\.picture)/.test(l)), log.filter((l) => / bg/.test(l)).join(' | '));
    if (process.env.PLOG) console.log(log.join('\n'));
  }
}

// ---- 10. The hidden <video>: the lock screen, a phone call, the next item, quick turns.
if (section(10, 'The <video> plays on, hidden: what comes then')) {
  if (await openPicture(PAIR)) {
    await hide({ video: 'plays' });
    await wait(2600);
    await js(`(document.querySelector('video').pause(), 1)`);
    await wait(2200);
    const c = await state();
    t.ok('the phone pauses it later (a call): paused, and nothing starts by itself', c.video.paused && c.audio.paused && await js(`!${PAUSE_BTN}`), JSON.stringify(c));
    await js(`(HTMLMediaElement.prototype.play.call(document.querySelector('video')), 1)`);
    await wait(1200);
    const r = await state();
    t.ok('…the phone starts it again after the call: the same <video>', !r.video.paused && r.audio.paused && await js(`!!${PAUSE_BTN}`), JSON.stringify(r));
    await js(`(window.__ms.pause({ action: 'pause' }), 1)`);
    await wait(400);
    const p = await state();
    t.ok('pause on the lock screen: paused', p.video.paused && p.audio.paused, JSON.stringify(p));
    await js(`(window.__ms.play({ action: 'play' }), 1)`);
    await until(`(() => { const a = document.querySelector('${MINI_BAR} audio'); return !a.paused && a.readyState > 2; })()`, 15000);
    await wait(600);
    const s = await state();
    t.ok('…and play: the <audio>, from the same place', !s.audio.paused && Math.abs(s.audio.t - p.video.t) < 3, JSON.stringify([p, s]));
    await js(`(window.__ms.pause({ action: 'pause' }), 1)`);
    await wait(400);
    await watchPicture();
    await show();
    await wait(3000);
    const w = await pictureSeen('back, paused');
    const b = await state();
    t.ok('back with the item paused: it stays paused, with the last picture and no cover', b.video.paused && b.audio.paused && w.cover === 0 && await js(STILL_SHOWN), JSON.stringify([b, w]));
    await js(`(document.querySelector('${MINI_BAR} button[aria-label="Play"]').click(), 1)`);
    t.ok('…▶ plays the picture', await until(onPicture, 25000) && await until(`!${STILL_SHOWN}`, 3000), JSON.stringify(await state()));
  }
  if (await openPicture(PAIR)) {
    await hide({ video: 'plays' });
    await wait(100);
    await js(`(window.__ms.pause({ action: 'pause' }), 1)`);
    await wait(2500);
    const s = await state();
    t.ok('a pause right after the hide stays a pause', s.video.paused && s.audio.paused && await js(`!${PAUSE_BTN}`), JSON.stringify(s));
    await show();
  }
  if (await openPicture(PAIR)) {
    await watchSound();
    for (const ms of [30, 400, 900]) { await hide({ video: 'plays' }); await wait(ms); await show(); await wait(ms); }
    await hide({ video: 'plays' });
    await wait(1500);
    const r = await sound('three quick turns, then away');
    const s = await state();
    t.ok('quick turns: one sound, the whole time', r.longest < 200 && r.both < 60 && !s.video.paused && s.audio.paused, JSON.stringify([r, s]));
    await show();
  }
  slowMs = 0;
  if (await openAndPlay(VOD, IPHONE, queueBoth)) {
    const title0 = (await session()).title;
    await toPlace(117);
    await wait(700);
    await hide({ video: 'plays' });
    await until(`navigator.mediaSession.metadata?.title !== ${JSON.stringify(title0)}`, 15000);
    await wait(2000);
    const s = await state();
    t.ok('an extra video that ends, hidden: the list goes on, on the <audio>', (await session()).title !== title0 && !s.audio.paused && s.audio.t > 0.5, JSON.stringify([s, await session()]));
    await show();
  }
  if (await openAndPlay(TRAILER, IPHONE)) {
    const during = await hide({ video: 'plays' });
    t.ok('an extra video much shorter than its episode: the <audio>, which plays the rest too', during.includes('AUDIO') && !during.includes('VIDEO'), JSON.stringify(during));
    await show();
  }
  if (await openAndPlay(VOD, 'Mozilla/5.0 (Linux; Android 16; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36')) {
    const during = await hide({ video: 'plays' });
    t.ok('Android keeps the way over the <audio>', during.includes('AUDIO') && !during.includes('VIDEO'), JSON.stringify(during));
    await show();
  }
}

// ---- 11. The picture-in-picture button: where a press opens it, and nowhere else. Chad,
// 2026-12-25, to "it shows where it works and stays hidden where Apple blocks it": "Yes fix it".
if (section(11, 'The picture-in-picture button')) {
  const DESKTOP = DESKTOP_UA;
  const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
  const BIG = `[...document.querySelectorAll('.video-stage button[aria-label="Picture-in-Picture"]')].find((b) => b.offsetWidth)`;
  const SMALL = `document.querySelector('${MINI_BAR} button[aria-label="Picture-in-Picture"]')`;
  for (const [name, ua, webkit, touch, small, big, call] of [
    // `document.pictureInPictureEnabled` says true in each of them, as WebKit does on the Home Screen.
    ['an iPhone Home Screen app', IPHONE, 'never', true, false, false, null],
    ['iPhone Safari', IPHONE, 'picture', true, true, true, 'webkit'],
    ['Android', ANDROID, null, true, true, true, 'standard'],
    ['desktop Chrome, which paints its own over a big picture', DESKTOP, null, false, true, false, 'standard'],
  ]) {
    const fake = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      window.__pip = [];
      // CDP cannot emulate \`hover\`, and a headless Chrome has no mouse.
      const media = window.matchMedia.bind(window);
      window.matchMedia = (q) => (q === '(hover: hover)' ? { matches: ${!touch} } : media(q));
      Object.defineProperty(document, 'pictureInPictureEnabled', { configurable: true, get: () => true });
      HTMLVideoElement.prototype.requestPictureInPicture = async function () { window.__pip.push('standard'); if (${webkit === 'never'}) throw new DOMException('no', 'NotSupportedError'); };
      if (${webkit !== null}) {
        // False until the file's picture is known, as in WebKit's source.
        HTMLVideoElement.prototype.webkitSupportsPresentationMode = function (m) { return m === 'picture-in-picture' && ${webkit === 'picture'} && this.videoWidth > 0; };
        HTMLVideoElement.prototype.webkitSetPresentationMode = function (m) { window.__pip.push('webkit'); this.__mode = m; };
        Object.defineProperty(HTMLVideoElement.prototype, 'webkitPresentationMode', { configurable: true, get() { return this.__mode ?? 'inline'; } });
      }
    })()` });
    if (await openPicture(PAIR, ua)) {
      await until(`!!${SMALL} === ${small}`, 3000);
      t.ok(`${name}: ${small ? 'the button' : 'no button'} in the small player`, await js(`!!${SMALL} === ${small}`));
      await js(`(${OPEN_FULL}.click(), 1)`);
      await wait(1200);
      t.ok(`…${big ? 'the button' : 'none of ours'} in the big player`, await js(`!!${BIG} === ${big}`));
      if (big) {
        await press(BIG);
        await wait(300);
        t.ok('…a press asks the call that works', await js(`JSON.stringify(window.__pip) === '["${call}"]'`), await js('JSON.stringify(window.__pip)'));
      }
      if (call === 'webkit') {
        await hide({ video: 'refuses' });
        await js(`(document.querySelector('video').play(), 1)`);
        await wait(800);
        const away = await state();
        await show();
        await wait(800);
        const s = await state();
        t.ok('…in its window the hide and the return change nothing', !!away.video.src && away.audio.paused && !!s.video.src && s.audio.paused && !(await plog()).some((l) => / bg\\.(audio|play|picture|video) /.test(l)), JSON.stringify([away, s]));
        await press(BIG);
        await wait(300);
        t.ok('…a second press brings it back', await js(`document.querySelector('video').webkitPresentationMode === 'inline'`));
      }
    }
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fake.result.identifier });
  }
}

// ---- Pictures for the review gate: the bar and the full screen before, during and after a return.
if (process.env.SHOTS) {
  console.log('\nPictures');
  const shot = async (name) => {
    const { result } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(result.data, 'base64'));
  };
  const wide = () => js('JSON.stringify([document.documentElement.scrollWidth, document.documentElement.clientWidth])');
  for (const [size, metrics] of [['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }]]) {
    await send('Emulation.setDeviceMetricsOverride', metrics);
    for (const full of [false, true]) {
      if (!await openPicture(PAIR)) continue;
      if (full) { await js(`(${OPEN_FULL}.click(), 1)`); await wait(1500); }
      const name = (state) => `${full ? 'fullscreen' : 'bar'}-${state}-${size}`;
      await shot(name('1-video-plays'));
      await hide(); await wait(SLOW + 1500);
      await show(); await wait(1200);
      t.ok(`${name('2-behind')}: the picture loads behind the sound`, await until(loading, 2000), JSON.stringify(await state()));
      await shot(name('2-picture-loads-behind-the-sound'));
      t.ok(`${name('3-after')}: it is back`, await until(onPicture, 20000));
      await wait(600);
      await shot(name('3-picture-is-back'));
      console.log(`  ..   ${size}, ${full ? 'full screen' : 'bar'}: scrollWidth and clientWidth ${await wide()}`);
    }
  }
}

await finish();
