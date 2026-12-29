// `npm run e2e:livestart` — where a live HLS stream STARTS, and how a stalled
// one plays on (lib/live-start.ts; Chad, 2026-12-05: "build A and B for the
// live streams").
//
// WHAT THIS REPLAYS. Measured on 2026-12-05: a Nostr broadcast's playlist
// stopped moving for 12-33 s, nine times in eleven minutes, and hls.js started
// every stream `liveSyncDurationCount: 4` segments behind — 40 s on 10 s
// segments, 8 s on zap.stream's 2 s ones. So:
//
//   A — the start is in SECONDS (`liveStartDepth`): 30 s, never fewer than 4
//       segments, never deeper than the window's tail allows.
//   B — after a stall the element waits for `liveRebufferGoal` seconds of
//       buffer (10 s, capped by the depth) before it plays on, so a slow
//       connection gives one longer pause instead of a dropout per segment.
//
// Everything runs against a LOCAL live HLS server this script paces itself: a
// sliding window over a tone cut into segments by ffmpeg, published at real
// time, with controls to hold segment answers (a stall) or send them slower
// than real time (a connection slower than the stream). No real broadcast is
// needed, and `/api/*` is answered with a fixture show, so Podcast Index is
// never asked.
//
// Chrome has an HLS player of its own, and it reports an EMPTY `seekable` on a
// live stream, so A cannot move it. Since 2026-12-05 desktop Chromium skips it
// for a live stream (`liveHlsPrefersHlsJs`); the runs before the last hide
// `application/vnd.apple.mpegurl` from `canPlayType` anyway — what Firefox
// gets. The last run checks both Chrome routes with no stub: the desktop one
// (hls.js, A in place) and Android's (the native <audio>, unchanged).
// iPhone Safari's native seek-back is NOT driven here: it needs WebKit.
//
// Every second here is real: the stream is made at real time and the sound plays at rate 1.
// So the cases run in two lanes side by side, each case in a storage of its own in ONE
// Chrome (`openSpace`), and with a broadcast of its own. ONLY=chain or ONLY=rest runs one
// lane alone.
//
// Needs the app (`npm run dev`, `APP_URL` if not :3000) and `ffmpeg`.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveStartDepth, liveRebufferGoal } from '../lib/live-start.ts';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` (or \`npm run build && npm start\`) in another terminal.`);

// ---- the segments ----------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'bmb-livestart-'));
/** A tone cut into `segSec` segments; returns each segment's bytes and duration. */
function cut(name, segSec, totalSec) {
  const out = join(dir, name);
  execFileSync('mkdir', ['-p', out]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${totalSec}`,
    '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '48k', '-f', 'hls', '-hls_time', String(segSec),
    '-hls_list_size', '0', '-hls_segment_filename', join(out, 's%04d.ts'), join(out, 'all.m3u8')]);
  const lines = readFileSync(join(out, 'all.m3u8'), 'utf8').split('\n');
  const segs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#EXTINF:([\d.]+)/);
    if (m) segs.push({ dur: Number(m[1]), bytes: readFileSync(join(out, lines[i + 1].trim())) });
  }
  return segs;
}
const SHORT = cut('short', 2, 600);
const LONG = cut('long', 10, 900);
rmSync(dir, { recursive: true, force: true });

// ---- the server ------------------------------------------------------------
/**
 * One broadcast: a window of `window` segments over `segs`, full when it is
 * made, one more segment published each time a segment's duration passes.
 * `hold(ms)` keeps every segment answer waiting until then (a stall);
 * `rate` < 1 sends each segment over `dur / rate` seconds.
 */
const streams = new Map();
let nextId = 1;
function broadcast(segs, window) {
  const id = `b${nextId++}`;
  const ends = [];
  segs.reduce((acc, s, i) => (ends[i] = acc + s.dur), 0);
  const starts = segs.map((s, i) => ends[i] - s.dur);
  const td = Math.max(...segs.map((s) => Math.round(s.dur)));
  const b = { id, segs, window, td, t0: Date.now(), holdUntil: 0, rate: 1, segReqs: [], playlistReqs: 0 };
  b.edge = () => {
    const el = (Date.now() - b.t0) / 1000;
    let e = window - 1;
    while (e + 1 < segs.length && ends[e + 1] - ends[window - 1] <= el) e++;
    return e;
  };
  /** Seconds the playlist lists, and how far a segment's start is behind its edge. */
  b.windowSec = () => { const e = b.edge(); return ends[e] - starts[e - window + 1]; };
  b.depthOf = (idx) => ends[b.edge()] - starts[idx];
  b.url = `/${id}/live.m3u8`;
  streams.set(id, b);
  return b;
}
const server = http.createServer(async (req, res) => {
  const [, id, file] = req.url.split('?')[0].split('/');
  const b = streams.get(id);
  // `noCors`: a host that sends no CORS header, which Chrome's own player
  // plays and hls.js cannot fetch (the hand-back, `hlsJsFailedUrl`).
  const head = b?.noCors ? { 'cache-control': 'no-store' } : { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  if (!b) { res.writeHead(404, head); res.end(); return; }
  if (file === 'live.m3u8') {
    b.playlistReqs++;
    const e = b.edge();
    const first = e - b.window + 1;
    let body = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${b.td}\n#EXT-X-MEDIA-SEQUENCE:${first}\n`;
    for (let i = first; i <= e; i++) body += `#EXTINF:${b.segs[i].dur.toFixed(5)},\ns${String(i).padStart(4, '0')}.ts\n`;
    res.writeHead(200, { ...head, 'content-type': 'application/vnd.apple.mpegurl' });
    res.end(body);
    return;
  }
  const m = file?.match(/^s(\d{4})\.ts$/);
  if (!m || !b.segs[Number(m[1])]) { res.writeHead(404, head); res.end(); return; }
  const idx = Number(m[1]);
  b.segReqs.push({ idx, at: Date.now(), depth: b.depthOf(idx) });
  const holdFor = b.holdUntil - Date.now();
  if (holdFor > 0) await wait(holdFor);
  const seg = b.segs[idx];
  res.writeHead(200, { ...head, 'content-type': 'video/mp2t', 'content-length': seg.bytes.length });
  if (b.rate >= 1) { res.end(seg.bytes); return; }
  const parts = 10;
  const step = Math.ceil(seg.bytes.length / parts);
  for (let i = 0; i < parts; i++) {
    if (res.destroyed) return;
    res.write(seg.bytes.subarray(i * step, (i + 1) * step));
    await wait((seg.dur / b.rate / parts) * 1000);
  }
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ---- the app ---------------------------------------------------------------
const GUID = 'c0de5000-0000-4000-8000-00000000f0a1';
const LIVE_GUID = 'e2e-live-start';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const SHOW = { id: 990501, podcastGuid: GUID, title: 'Live Start Fixture', author: 'Fixture', medium: 'podcast',
  description: 'A fixture show for e2e:livestart.', image: 'https://img.example.invalid/show.png',
  artwork: 'https://img.example.invalid/show.png', url: 'https://feeds.example.invalid/livestart.xml', episodeCount: 1 };

const chrome = await launchChrome({ name: `livestart-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}`, autoplay: true, args: ['--disable-gpu'] });

/** Opens the app with the fixture show live on `streamUrl`, and plays it. `browser` is a private window. */
async function open({ streamUrl, forceHlsJs, metrics, userAgent }) {
  const browser = await chrome.openSpace();
  const p = await browser.openTab();
  const now = Math.floor(Date.now() / 1000);
  const live = { id: 990502, guid: LIVE_GUID, podcastGuid: GUID, feedId: SHOW.id, title: 'E2E live start broadcast',
    description: 'Live.', image: SHOW.image, enclosureUrl: streamUrl, enclosureType: 'application/x-mpegURL',
    liveStatus: 'live', liveStartTime: now - 600, liveEndTime: now + 3600, datePublished: now - 600 };
  const answer = (path) => {
    if (path === '/api/by-guid') return { podcast: SHOW };
    if (path === '/api/feed') return { podcast: SHOW, episodes: [live] };
    if (path === '/api/episode-by-guid') return { episode: live };
    if (path === '/api/live-status') return { ok: true, items: [{ guid: LIVE_GUID, status: 'live' }] };
    if (path === '/api/live-shows') return { items: [], unverifiedFeeds: 0, truncated: false };
    return {};
  };
  await p.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }, { urlPattern: '*img.example.invalid*', requestStage: 'Request' }] });
  p.on(async (m) => {
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    try {
      if (u.hostname === 'img.example.invalid' || u.pathname === '/api/art') {
        await p.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }], body: PNG.toString('base64') });
        return;
      }
      await p.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(answer(u.pathname))).toString('base64') });
    } catch { /* the page went away */ }
  });
  await p.send('Page.enable');
  await p.send('Runtime.enable');
  // Every `waiting` on any media element, counted from the page, for B.
  let boot = 'window.__waits = []; document.addEventListener("waiting", (e) => window.__waits.push({ tag: e.target.tagName, t: performance.now() }), true);';
  if (forceHlsJs) {
    boot += ' { const o = HTMLMediaElement.prototype.canPlayType; HTMLMediaElement.prototype.canPlayType = function (type) { return /mpegurl/i.test(type) ? "" : o.call(this, type); }; }';
  }
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: boot });
  await p.send('Emulation.setDeviceMetricsOverride', metrics);
  if (userAgent) await p.send('Emulation.setUserAgentOverride', { userAgent });
  if (metrics.mobile) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await p.send('Page.navigate', { url: `${APP}/?podcast=${GUID}&episode=${LIVE_GUID}&t=0` });
  return { browser, p };
}

/** The element that plays the stream: hls.js attaches a blob: to the <video>. */
const EL = `([...document.querySelectorAll('video')].find((v) => v.src.startsWith('blob:')) ?? document.querySelector('${MINI_BAR} audio'))`;
const STATE = `(() => { const e = ${EL}; if (!e) return null; const s = e.seekable; const end = s.length ? s.end(s.length - 1) : null;
  let ahead = null; for (let i = 0; i < e.buffered.length; i++) if (e.currentTime >= e.buffered.start(i) - 0.2 && e.currentTime <= e.buffered.end(i)) ahead = e.buffered.end(i) - e.currentTime;
  return { tag: e.tagName, blob: e.src.startsWith('blob:'), src: e.src, t: e.currentTime, paused: e.paused, rs: e.readyState, dur: e.duration,
    latency: end === null ? null : end - e.currentTime, ahead, waits: window.__waits.length,
    pauseBtn: !!document.querySelector('${MINI_BAR} button[aria-label="Pause"]') }; })()`;
const plog = (p) => p.js(`JSON.parse(localStorage.getItem('bmb:plog:device') || '[]')`);
const field = (line, k) => Number(line.match(new RegExp(` ${k}=([\\d.]+)`))?.[1] ?? NaN);
const playingIn = (p, ms = 25000) => p.until(`(() => { const e = ${EL}; return !!e && !e.paused && e.readyState >= 3 && e.currentTime > 0; })()`, ms);

const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };

/** A on hls.js: the first segment asked for, and the latency once it plays. */
async function startDepth({ t, console }, { name, segs, window, metrics, keep = false }) {
  const b = broadcast(segs, window);
  const want = liveStartDepth(b.windowSec(), b.td);
  console.log(`\n${name}: window ${b.windowSec().toFixed(1)} s, target duration ${b.td} s; expected start ${want.toFixed(1)} s behind`);
  const run = await open({ streamUrl: ORIGIN + b.url, forceHlsJs: true, metrics });
  const { p } = run;
  if (!await playingIn(p)) {
    t.fail(`${name}: it plays`, JSON.stringify(await p.js(STATE)));
    await run.browser.close();
    return null;
  }
  const s0 = await p.js(STATE);
  t.ok(`${name}: hls.js plays it (a blob: on the <video>)`, s0.tag === 'VIDEO' && s0.blob, JSON.stringify(s0));
  const first = b.segReqs[0];
  t.ok(`${name}: the first segment asked for starts ${want.toFixed(1)}..${(want + b.td + 1).toFixed(1)} s behind the edge`,
    first && first.depth >= want - 0.5 && first.depth <= want + b.td + 1, JSON.stringify(first));
  await wait(8000);
  const s1 = await p.js(STATE);
  // Against the edge the PAGE knows, which moves only when the playlist is
  // read again (each target duration): so a segment either side.
  t.ok(`${name}: after 8 s it plays ${(want - b.td - 1).toFixed(1)}..${(want + b.td + 2).toFixed(1)} s behind`,
    s1.latency !== null && s1.latency >= want - b.td - 1 && s1.latency <= want + b.td + 2, JSON.stringify(s1));
  const lines = (await plog(p)).filter((l) => / live\.depth /.test(l));
  t.ok(`${name}: the playback log names the depth`, lines.length >= 1 && Math.abs(field(lines[0], 'depth') - Math.round(want)) <= 1, JSON.stringify(lines));
  t.ok(`${name}: no hold at the start`, !(await plog(p)).some((l) => / live\.hold /.test(l)));
  const page = await p.js('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })');
  t.ok(`${name}: no sideways scroll`, page.sw <= page.cw, JSON.stringify(page));
  console.log(`  first segment ${first?.depth.toFixed(1)} s behind; playing ${s1.latency?.toFixed(1)} s behind`);
  if (keep) return { run, b, want };
  await run.browser.close();
  return null;
}

/** 1 to 3b: one stream, one listener, one step after the other. */
async function chain(out) {
  const { t, console } = out;
  // 1. A, zap.stream's shape: 2 s segments, 34 s listed. Before: 8 s behind.
  const zap = await startDepth(out, { name: 'zap-shaped', segs: SHORT, window: 17, metrics: DESKTOP, keep: true });

  // 2. B on the same stream: hold the segment answers until the buffer runs out.
  if (zap) {
    const { run: { p, browser }, b, want } = zap;
    const goal = liveRebufferGoal(want, b.td);
    console.log(`\nzap-shaped, B: a stall, then a ${goal} s rebuffer before it plays on`);
    const before = await p.js(STATE);
    const playlistsBefore = b.playlistReqs;
    b.holdUntil = Date.now() + (want + 10) * 1000;
    t.ok('B: the element runs dry while the segments are held',
      await p.until(`(() => { const s = ${STATE}; return s.waits > ${before.waits}; })()`, (want + 12) * 1000));
    const onHold = await p.until(`(() => { const s = ${STATE}; return s.paused; })()`, 3000);
    const held = await p.js(STATE);
    t.ok('B: it holds (the element pauses itself)', onHold, JSON.stringify(held));
    t.ok('B: the store still plays — ❚❚ stays', held.pauseBtn, JSON.stringify(held));
    const holdLine = await p.js(`document.querySelector('${MINI_BAR}')?.innerText ?? ''`);
    t.ok('B: the mini-bar asks the listener to wait, not to "press play to retry"',
      /buffering — wait/.test(holdLine) && !/press play/.test(holdLine), holdLine.replace(/\s+/g, ' ').slice(0, 160));
    const logged = (await plog(p)).filter((l) => / live\.hold /.test(l));
    t.ok(`B: the log names the hold and its goal (${goal} s)`, logged.length === 1 && field(logged[0], 'goal') === goal, JSON.stringify(logged));
    t.ok('B: plays on by itself', await playingIn(p, 30000));
    const resumed = (await plog(p)).filter((l) => / live\.play /.test(l));
    const ahead = field(resumed.at(-1) ?? '', 'ahead');
    const heldMs = field(resumed.at(-1) ?? '', 'ms');
    t.ok(`B: it played on with ${goal} s buffered, or after 15 s`, ahead >= goal - 0.3 || heldMs >= 15000, JSON.stringify(resumed));
    const after = await p.js(STATE);
    t.ok('B: the same source — no reconnect', after.src === before.src, `${before.src} → ${after.src}`);
    console.log(`  held ${heldMs} ms, played on with ${ahead} s buffered; playlist reloads ${b.playlistReqs - playlistsBefore}`);
    const waits = after.waits;
    await wait(8000);
    t.ok('B: no stall in the 8 s after it plays on', (await p.js(STATE)).waits === waits);
    t.ok('B: the row says how far behind it is now', /\d+ s behind/.test(await p.js(`document.querySelector('[data-live-edge="mini"]')?.textContent ?? ''`)),
      await p.js(`document.querySelector('[data-live-edge="mini"]')?.textContent ?? null`));

    // 3. ❚❚ during a hold ends it; ▶ then reconnects, as any live pause does.
    console.log('\nzap-shaped, B: ❚❚ during a hold');
    const w2 = (await p.js(STATE)).waits;
    b.holdUntil = Date.now() + 60_000;
    await p.until(`(() => { const s = ${STATE}; return s.waits > ${w2} && s.paused; })()`, 60_000);
    await wait(1000);
    await p.js(`document.querySelector('${MINI_BAR} button[aria-label="Pause"]')?.click()`);
    await wait(800);
    b.holdUntil = 0;
    await wait(4000);
    const paused = await p.js(STATE);
    t.ok('❚❚ in a hold: it stays paused when the buffer comes back', paused.paused && !paused.pauseBtn, JSON.stringify(paused));
    const pl = b.playlistReqs;
    await p.js(`document.querySelector('${MINI_BAR} button[aria-label="Play"], ${MINI_BAR} button[aria-label^="Resume"]')?.click()`);
    t.ok('▶ after it: it plays again', await playingIn(p, 20000));
    t.ok('▶ after it: a new connection (the live reconnect)', (await p.js(STATE)).src !== paused.src || b.playlistReqs > pl, JSON.stringify(await p.js(STATE)));

    // 3b. A stream that sends NOTHING for 45 s past the drain: one hold, which
    //     runs to its 15 s ceiling, and no second one until the play head moves.
    //     Without that rule the ceiling played, `waiting` fired at once, and a
    //     new hold started every 15 s.
    console.log('\nzap-shaped, B: a dead stream');
    await wait(5000);
    const holdsBefore = (await plog(p)).filter((l) => / live\.hold /.test(l)).length;
    const w3 = (await p.js(STATE)).waits;
    b.holdUntil = Date.now() + (want + 45) * 1000;
    await p.until(`(() => { const s = ${STATE}; return s.waits > ${w3}; })()`, (want + 15) * 1000);
    await wait(42_000);
    const dead = (await plog(p)).filter((l) => / live\.(hold|play) /.test(l));
    const holdsDead = dead.filter((l) => / live\.hold /.test(l)).length - holdsBefore;
    t.ok('dead stream: one hold, not one every 15 s', holdsDead === 1, dead.slice(-6).join('\n         '));
    t.ok('dead stream: that hold ran to its ceiling', / ms=1[5-9]\d{3}/.test(dead.at(-1) ?? ''), dead.at(-1));
    t.ok('dead stream: ❚❚ stays the whole time', (await p.js(STATE)).pauseBtn);
    t.ok('dead stream: it plays again when segments come back', await playingIn(p, 40_000));
    await browser.close();
  }
}

/** 4 to 7: each on its own. */
async function rest(out) {
  const { t, console } = out;
  // 4. A, a long-segment stream (Stream Road's 10 s segments): 4 segments, 40 s.
  await startDepth(out, { name: 'long-segments', segs: LONG, window: 20, metrics: DESKTOP });
  // 5. A, a 12 s window (firewisp): no room to go deeper, so the 4 segments it
  //    had. At phone width.
  await startDepth(out, { name: 'short-window-phone', segs: SHORT, window: 6, metrics: PHONE });

  // 6. B against a connection slower than the stream: every segment arrives at
  //    half real time. Without B that is a dropout per segment once the start's
  //    cushion is spent (measured before B: 30 stalls in 75 s at 0.7×).
  {
    const name = 'slow-link';
    const b = broadcast(SHORT, 17);
    const want = liveStartDepth(b.windowSec(), b.td);
    const goal = liveRebufferGoal(want, b.td);
    console.log(`\n${name}: segments at 0.5× real time for 100 s`);
    const run = await open({ streamUrl: ORIGIN + b.url, forceHlsJs: true, metrics: DESKTOP });
    if (await playingIn(run.p)) {
      b.rate = 0.5;
      const w0 = (await run.p.js(STATE)).waits;
      await wait(100_000);
      const lines = await plog(run.p);
      const holds = lines.filter((l) => / live\.hold /.test(l)).length;
      const plays = lines.filter((l) => / live\.play /.test(l));
      const waits = (await run.p.js(STATE)).waits - w0;
      t.ok(`${name}: it held at least once`, holds >= 1, lines.slice(-12).join('\n         '));
      t.ok(`${name}: every hold played on with ${goal} s buffered, after 15 s, or at a gap`,
        plays.every((l) => field(l, 'ahead') >= goal - 0.3 || field(l, 'ms') >= 15000 || / why=gap/.test(l)), plays.join('\n         '));
      t.ok(`${name}: few stalls — one per hold, not one per segment`, waits <= holds + 1, `${waits} stalls, ${holds} holds`);
      console.log(`  ${waits} stalls, ${holds} holds in 100 s: ${plays.map((l) => `${field(l, 'ahead')} s after ${field(l, 'ms')} ms`).join('; ')}`);
    } else {
      t.fail(`${name}: it plays`, JSON.stringify(await run.p.js(STATE)));
    }
    await run.browser.close();
  }

  // 7. No canPlayType stub: what each Chrome does with a live stream on its own.
  //    a. Desktop Chrome ("HeadlessChrome" counts) takes hls.js, so A applies.
  //    b. Android Chrome keeps its own HLS player on the <audio>: no `seekable`
  //       window, so A has nothing to move, and nothing may change there.
  const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36';
  {
    const name = 'chrome-desktop';
    const b = broadcast(SHORT, 17);
    const want = liveStartDepth(b.windowSec(), b.td);
    console.log(`\n${name}: desktop Chrome, no stub; expected start ${want.toFixed(1)} s behind`);
    const run = await open({ streamUrl: ORIGIN + b.url, forceHlsJs: false, metrics: DESKTOP });
    if (await playingIn(run.p)) {
      await wait(8000);
      const s = await run.p.js(STATE);
      const lines = await plog(run.p);
      t.ok(`${name}: hls.js plays it (a blob: on the <video>), not Chrome's own player`, s.tag === 'VIDEO' && s.blob && !s.paused, JSON.stringify(s));
      t.ok(`${name}: it plays ${(want - b.td - 1).toFixed(1)}..${(want + b.td + 2).toFixed(1)} s behind`,
        s.latency >= want - b.td - 1 && s.latency <= want + b.td + 2, `latency ${s.latency?.toFixed(1)}`);
      t.ok(`${name}: the playback log names the depth`, lines.some((l) => new RegExp(` live\\.depth el=v depth=${Math.round(want)} `).test(l)), lines.slice(-8).join('\n         '));
      t.ok(`${name}: the <audio> never got the playlist`, !lines.some((l) => / src el=a kind=hls/.test(l)));
      t.ok(`${name}: no AUDIO | VIDEO switch (both would play the same <video>)`, await run.p.js('!document.querySelector("[data-video-toggle]")'));
    } else {
      t.fail(`${name}: it plays`, JSON.stringify(await run.p.js(STATE)));
    }
    await run.browser.close();
  }
  {
    const name = 'chrome-nocors';
    const b = broadcast(SHORT, 17);
    b.noCors = true;
    console.log(`\n${name}: desktop Chrome, a stream host with no CORS header`);
    const run = await open({ streamUrl: ORIGIN + b.url, forceHlsJs: false, metrics: DESKTOP });
    if (await playingIn(run.p, 30000)) {
      await wait(4000);
      const s = await run.p.js(STATE);
      const lines = await plog(run.p);
      t.ok(`${name}: hls.js could not load it, and Chrome's own player plays it on the <audio>`, s.tag === 'AUDIO' && !s.blob && !s.paused, JSON.stringify(s));
      t.ok(`${name}: the log names the hand-back once`, lines.filter((l) => / live\.native /.test(l)).length === 1, lines.slice(-8).join('\n         '));
      t.ok(`${name}: no error line on the mini-bar`, !(await run.p.js(`document.querySelector('${MINI_BAR}')?.innerText ?? ''`)).match(/unavailable|unreachable/));
    } else {
      t.fail(`${name}: it plays`, JSON.stringify(await run.p.js(STATE)) + '\n         ' + (await plog(run.p)).slice(-8).join('\n         '));
    }
    await run.browser.close();
  }
  {
    const name = 'chrome-android';
    const b = broadcast(SHORT, 17);
    console.log(`\n${name}: Chrome on Android, its own HLS player`);
    const run = await open({ streamUrl: ORIGIN + b.url, forceHlsJs: false, metrics: PHONE, userAgent: ANDROID_UA });
    if (await playingIn(run.p)) {
      await wait(5000);
      const s = await run.p.js(STATE);
      const lines = await plog(run.p);
      t.ok(`${name}: it plays on the <audio>`, s.tag === 'AUDIO' && !s.paused, JSON.stringify(s));
      t.ok(`${name}: no depth seek (no window to seek in)`, !lines.some((l) => / live\.depth /.test(l)), lines.slice(-8).join('\n         '));
      t.ok(`${name}: no hold (B is hls.js only)`, !lines.some((l) => / live\.hold /.test(l)));
      t.ok(`${name}: the AUDIO | VIDEO switch is still there`, await run.p.js('!!document.querySelector("[data-video-toggle]")'));
    } else {
      t.fail(`${name}: it plays`, JSON.stringify(await run.p.js(STATE)));
    }
    await run.browser.close();
  }
}

// A lane prints its lines when it is done, so that the two do not mix.
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);
const lanes = await Promise.all([chain, rest].filter((run) => !ONLY.length || ONLY.includes(run.name)).map(async (run) => {
  const lines = [];
  const t = checker((l) => lines.push(l));
  try { await run({ t, console: { log: (l) => lines.push(l) } }); } catch (e) { t.fail(`the lane "${run.name}" runs to its end`, e.stack); }
  console.log(lines.join('\n'));
  return t;
}));
const sum = (k) => lanes.reduce((n, t) => n + t[k], 0);

server.close();
console.log(sum('fails') ? `\n${sum('fails')} live start check(s) FAILED.` : `\nAll ${sum('count')} live start checks passed.`);
await exit(sum('fails') || !lanes.length ? 1 : 0);
