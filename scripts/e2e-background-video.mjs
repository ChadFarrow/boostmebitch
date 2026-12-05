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
// back on return.
//
// WHAT THIS CAN AND CANNOT PROVE. Chrome does not pause a hidden <video>, and a
// headless page cannot be sent to the background, so the hide is SYNTHETIC: the
// page's `visibilityState` is overridden and the event dispatched, with an
// iPhone user agent so `backgroundPausesVideo()` says yes. It proves the
// wiring: the <audio>'s `play()` is called INSIDE the event's task (the one
// thing iOS may need), at the <video>'s position, the store and the lock-screen
// session stay on the item, the return re-sources the <video> exactly once, and
// a desktop user agent or a paused item hands nothing off. Whether iOS lets the
// <audio> start while the app leaves the screen is the phone's to show.
//
// Two items, both on local media made by ffmpeg, served with Range support:
// an episode with an mp3 enclosure and an mp4 video <podcast:alternateEnclosure>,
// and a live item whose enclosure is an fMP4 HLS playlist (this Chrome plays
// HLS natively, so its Audio | Video switch shows, as on an iPhone).
//
// Needs the app (`npm run dev`, `APP_URL` if not :3000) and `ffmpeg`.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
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
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const dir = mkdtempSync(join(tmpdir(), 'bmb-bgvideo-'));
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=120', '-ac', '1', '-b:a', '64k', join(dir, 'audio.mp3'));
ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=120', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=120',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '64k', '-shortest',
  '-movflags', '+faststart', join(dir, 'video.mp4'));
ff('-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=60', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=60',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '64k', '-shortest',
  '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
  '-hls_segment_filename', join(dir, 'seg-%03d.m4s'), join(dir, 'live.m3u8'));

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.m4s': 'video/iso.segment', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg' };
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
  if (m) {
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    res.end(body.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': size });
  res.end(body);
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
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push({ tag: this.tagName, src: this.getAttribute('src') || '' });
      return orig.apply(this, arguments);
    };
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

await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed?*', requestStage: 'Response' },
  { urlPattern: '*/api/live-status?*', requestStage: 'Request' },
] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, responseStatusCode, responseHeaders } = m.params;
  const fulfill = (body, code = 200, headers = [{ name: 'content-type', value: 'application/json' }]) =>
    send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: headers, body: Buffer.from(body).toString('base64') });
  try {
    if (request.url.includes('/api/live-status')) {
      await fulfill(JSON.stringify({ ok: true, items: [{ guid: LIVE, status: 'live' }] }));
      return;
    }
    const r = await send('Fetch.getResponseBody', { requestId });
    const raw = r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString('utf8') : r.result.body;
    const data = JSON.parse(raw);
    if (Array.isArray(data.episodes) && data.episodes.length) {
      const now = Math.floor(Date.now() / 1000);
      const base = data.episodes.find((e) => !e.liveStatus) ?? data.episodes[0];
      const strip = (e) => { delete e.liveValue; delete e.alternateEnclosures; delete e.chaptersUrl; delete e.transcriptUrl; delete e.transcripts; return e; };
      const vod = strip({ ...base, id: -990011, guid: VOD, title: 'E2E background video episode', duration: 120,
        enclosureUrl: `${ORIGIN}/audio.mp3`, enclosureType: 'audio/mpeg' });
      vod.alternateEnclosures = [{ type: 'video/mp4', title: 'Video', source: `${ORIGIN}/video.mp4`, height: 180 }];
      const live = strip({ ...base, id: -990012, guid: LIVE, title: 'E2E background video live', liveStatus: 'live',
        liveStartTime: now - 600, liveEndTime: now + 3600, enclosureUrl: `${ORIGIN}/live.m3u8`, enclosureType: 'application/x-mpegURL' });
      // An audio-only episode, the next item in the Up Next queue for case 1c.
      const next = strip({ ...base, id: -990013, guid: NEXT, title: 'E2E background video next', duration: 120,
        enclosureUrl: `${ORIGIN}/audio.mp3`, enclosureType: 'audio/mpeg' });
      data.episodes = [vod, next, live, ...data.episodes.filter((e) => !e.liveStatus)];
    }
    await fulfill(JSON.stringify(data), responseStatusCode,
      (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)));
  } catch (e) {
    console.log(`  (interception of ${request.url} failed: ${e.message})`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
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
// copy is \`hidden sm:inline-flex\`. The title button opens it.
const OPEN_FULL = `document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`;
const PAUSE_BTN = `document.querySelector('${MINI_BAR} button[aria-label="Pause"]')`;
// The Pause a finger can reach: the fullscreen player covers the mini-bar.
const PAUSE_ON_TOP = `[...document.querySelectorAll('button[aria-label="Pause"]')].find((b) => { const r = b.getBoundingClientRect(); if (!r.width) return false; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && b.contains(hit); })`;
const media = `JSON.stringify(Object.fromEntries(['audio', 'video'].map((k) => { const m = document.querySelector('${MINI_BAR} ' + k) ?? document.querySelector(k); return [k, m && { src: m.getAttribute('src') || '', paused: m.paused, t: +m.currentTime.toFixed(2), rs: m.readyState }]; })))`;
const state = async () => JSON.parse(await js(media));
const plog = async () => JSON.parse(await js(`(() => { const k = Object.keys(localStorage).find((k) => k.startsWith('bmb:plog')); return JSON.stringify(k ? JSON.parse(localStorage.getItem(k)) : []); })()`));
const session = async () => JSON.parse(await js(`JSON.stringify({ state: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata?.title ?? null })`));

/** Hide, as iOS does on an app switch: the event, then (as WebKit would) the <video> paused. */
const hide = async () => JSON.parse(await js(`(() => {
  window.__vis('hidden');
  const n0 = window.__plays.length;
  document.dispatchEvent(new Event('visibilitychange'));
  const during = window.__plays.slice(n0).map((p) => p.tag);
  document.querySelector('video')?.pause();
  return JSON.stringify(during);
})()`));
const show = async () => {
  await js(`(() => { window.__vis('visible'); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); return 1; })()`);
};

async function openAndPlay(guid, ua, prep) {
  await send('Emulation.setUserAgentOverride', { userAgent: ua ?? DESKTOP_UA });
  // Each case starts clean: the app restores the last item from storage, and
  // it writes the current one back on \`pagehide\`, so the origin is cleared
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
console.log('\n1. An episode on 📺 Video, iPhone: the app leaves the screen, then comes back');
if (await openAndPlay(VOD, IPHONE)) {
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
  t.ok('the <audio> is emptied again', !s3.audio?.src, JSON.stringify(s3.audio));
  const log = await plog();
  const back = log.findIndex((l) => / bg\.video /.test(l));
  const resources = back < 0 ? -1 : log.slice(back).filter((l) => / src el=v /.test(l)).length;
  t.ok('the return re-sources the <video> exactly ONCE (visibilitychange + focus, past the 1.5 s nudge)', resources === 1, log.slice(Math.max(0, back)).join(' | '));
}

// ---- 1b. Quick turns: the second event arrives before the new element has
// loaded. Both events go in ONE evaluation with one macrotask between them:
// React commits the first event's update in a microtask, so by the second one
// the other element has its new \`src\` and has not reached \`loadedmetadata\`
// (its \`currentTime\` reads 0). No network delay can make that window: Chrome
// serves a file it just played from its media cache.
console.log('\n1b. Quick turns on the same episode: back, or away again, before the other element has loaded');
/** Fire \`first\`, let one macrotask pass, report the other element, fire \`second\`. */
const turn = (first, second, other) => js(`(async () => {
  const fire = (st) => { window.__vis(st); document.dispatchEvent(new Event('visibilitychange')); if (st === 'visible') window.dispatchEvent(new Event('focus')); };
  fire('${first}');
  await new Promise((r) => setTimeout(r, 0));
  const el = document.querySelector('${other}');
  const at = { src: !!el?.getAttribute('src'), rs: el?.readyState, t: el?.currentTime };
  fire('${second}');
  if ('${second}' === 'hidden') document.querySelector('video')?.pause();
  return JSON.stringify(at);
})()`);
if (await openAndPlay(VOD, IPHONE)) {
  const t0 = (await state()).video.t;
  const at1 = JSON.parse(await turn('hidden', 'visible', 'audio'));
  t.ok('the return came while the <audio> was still loading (src set, readyState 0)', at1.src && at1.rs === 0, JSON.stringify(at1));
  await wait(3500);
  const s1 = await state();
  t.ok('back before the <audio> loaded: the <video> plays on from where it was, not from 0', !!s1.video?.src && !s1.video.paused && s1.video.t >= t0 - 1, `before ${t0}, after ${s1.video?.t}`);
  await hide();
  await wait(2500);
  const a0 = (await state()).audio.t;
  const at2 = JSON.parse(await turn('visible', 'hidden', 'video'));
  t.ok('the hide came while the <video> was still loading (src set, readyState 0)', at2.src && at2.rs === 0, JSON.stringify(at2));
  await wait(3000);
  const s2 = await state();
  t.ok('away again before the <video> loaded: the <audio> plays on from where it was, not from 0', !!s2.audio?.src && !s2.audio.paused && s2.audio.t >= a0 - 1, `before ${a0}, after ${s2.audio?.t}`);
  await show();
  await wait(1500);
}

// ---- 1c. The item changes while hidden (a lock-screen ⏭): nothing to put back.
console.log('\n1c. The lock screen skips to the next item while hidden');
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
if (await openAndPlay(VOD, IPHONE, queueBoth)) {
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
console.log('\n2. A live HLS item on 📺 Video, iPhone');
if (await openAndPlay(LIVE, IPHONE)) {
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
console.log('\n3. Paused on 📺 Video, iPhone: hiding hands nothing off');
if (await openAndPlay(VOD, IPHONE)) {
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
console.log('\n4. Desktop user agent: hiding hands nothing off');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
if (await openAndPlay(VOD, null)) {
  const during = await hide();
  await wait(1500);
  const s = await state();
  t.ok('no play() during the event', during.length === 0, JSON.stringify(during));
  t.ok('the <video> keeps its source, and the <audio> stays empty', !!s.video?.src && !s.audio?.src, JSON.stringify(s));
  t.ok('no bg.audio line', !(await plog()).some((l) => / bg\.audio /.test(l)));
  await show();
}

await finish();
