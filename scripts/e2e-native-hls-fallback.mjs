// `npm run e2e:nativehls` — a live HLS stream that the browser's OWN player
// refuses must still PLAY, through hls.js, after one press.
//
// THE REPORT, 2026-12-05: Chad tapped a Stream Road broadcast on `/live`
// ("New Music Nudge Unit", a NIP-53 kind:30311 whose `streaming` tag is an fMP4
// HLS playlist) and "nothing happened". Measured the same morning in Chrome on
// the real stream, with the app's own playback log:
//
//   src el=a kind=hls            the <audio> gets the playlist (native HLS)
//   m.error el=a err=4           Chrome refuses it (a segment came back
//                                ERR_BLOCKED_BY_ORB on the no-cors media fetch)
//   play.err el=a name=NotSupportedError   ← twice, one per pending play()
//   src el=v kind=hls            `onMediaError` hands the url to hls.js
//   want playing=0               ← and the store is paused under it
//
// `onMediaError` did the right thing: it set `nativeHlsFailedUrl` and bumped the
// reload nonce, so the source effect moved the url to the <video> and hls.js.
// But the native element's pending `play()` promises are rejected AFTER its
// `error` event (the HTML spec's "dedicated media source failure steps": fire
// `error`, then reject pending play promises with NotSupportedError), and
// `pauseIfStillCurrent` read that rejection as "this item cannot play" and
// paused the store. hls.js then buffered the stream into a <video> nothing ever
// started: readyState 4, `paused: true`, ▶ on the bar.
//
// This replays it with no real broadcast: a local fMP4 HLS (ffmpeg), the
// <audio>'s own requests for it failed by CDP (the browser fetches media with
// resource type `Media`; hls.js uses XHR/fetch), and ONE real mouse press on
// PLAY — no `--autoplay-policy` flag, so a lost gesture would show here.
//
// Needs the app (`npm run dev`, `APP_URL` if not :3000), `ffmpeg`, and a Chrome
// that plays HLS natively on <audio> (Chrome 141+); on one that does not, the
// app never takes the native path, and the script says so and fails.
//
// RUNS AS ANDROID CHROME. Since 2026-12-05 desktop Chromium sends a live
// stream straight to hls.js (`liveHlsPrefersHlsJs`, lib/live-start.ts), so the
// native path this replays is Android's (the app on Zapstore) and Apple
// WebKit's. The user agent is the only thing that changes; the window stays
// desktop-sized.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { MINI_BAR, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const t = checker();
const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm run dev\` (or \`npm run build && npm start\`) in another terminal.`);

/** Homegrown Hits — any feed would do: one item is rewritten into a live one. */
const HGH = 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f';
const GUID = 'e2e-native-hls';

// A 30 s fMP4 HLS with a video and an audio track, the shape of the Stream
// Road broadcast (avc1 + mp4a in `.m4s` segments behind an EXT-X-MAP).
const dir = mkdtempSync(join(tmpdir(), 'bmb-nativehls-'));
execFileSync('ffmpeg', ['-loglevel', 'error',
  '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=30',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=30',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30',
  '-c:a', 'aac', '-b:a', '64k', '-shortest',
  '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
  '-hls_segment_filename', join(dir, 'seg-%03d.m4s'), join(dir, 'live.m3u8')]);

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.m4s': 'video/iso.segment', '.mp4': 'video/mp4' };
const server = http.createServer((req, res) => {
  const name = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
  const file = join(dir, name);
  if (name.includes('..') || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  const ext = name.slice(name.lastIndexOf('.'));
  res.writeHead(200, {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const STREAM = `${ORIGIN}/live.m3u8`;

const b = await launchChrome({ name: `nativehls-${process.env.CLAUDE_CODE_SESSION_ID ?? 'run'}`, args: ['--window-size=1280,900'] });
const { send, js, until, on } = b.page;
const finish = async () => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(t.fails ? `\n${t.fails} native-HLS fallback check(s) FAILED.` : '\nAll native-HLS fallback checks passed.');
  await exit(t.fails ? 1 : 0);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setUserAgentOverride', {
  userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36',
});

let nativeRefused = 0;
let hlsJsRequests = 0;
await send('Fetch.enable', { patterns: [
  { urlPattern: '*/api/feed?*', requestStage: 'Response' },
  { urlPattern: '*/api/live-status?*', requestStage: 'Request' },
  { urlPattern: `${ORIGIN}/*`, requestStage: 'Request' },
] });
on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId, request, resourceType, responseStatusCode, responseHeaders } = m.params;
  const fulfill = (body, code = 200, headers = [{ name: 'content-type', value: 'application/json' }]) =>
    send('Fetch.fulfillRequest', { requestId, responseCode: code, responseHeaders: headers, body: Buffer.from(body).toString('base64') });
  try {
    if (request.url.startsWith(ORIGIN)) {
      // The browser's own player: refused, the way Chrome refused the real one.
      if (resourceType === 'Media') {
        nativeRefused++;
        await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByResponse' });
        return;
      }
      hlsJsRequests++;
      await send('Fetch.continueRequest', { requestId });
      return;
    }
    if (request.url.includes('/api/live-status')) {
      await fulfill(JSON.stringify({ ok: true, items: [{ guid: GUID, status: 'live' }] }));
      return;
    }
    const r = await send('Fetch.getResponseBody', { requestId });
    const raw = r.result.base64Encoded ? Buffer.from(r.result.body, 'base64').toString('utf8') : r.result.body;
    const data = JSON.parse(raw);
    if (Array.isArray(data.episodes) && data.episodes.length) {
      const now = Math.floor(Date.now() / 1000);
      const base = data.episodes.find((e) => !e.liveStatus) ?? data.episodes[0];
      const live = { ...base, id: -990002, guid: GUID, title: 'E2E native HLS refusal', liveStatus: 'live',
        liveStartTime: now - 600, liveEndTime: now + 3600, enclosureUrl: STREAM, enclosureType: 'application/x-mpegURL' };
      delete live.liveValue;
      delete live.alternateEnclosures;
      data.episodes = [live, ...data.episodes.filter((e) => !e.liveStatus)];
    }
    await fulfill(JSON.stringify(data), responseStatusCode,
      (responseHeaders ?? []).filter((h) => !/^content-(length|encoding)$/i.test(h.name)));
  } catch (e) {
    console.log(`  (interception of ${request.url} failed: ${e.message})`);
    await send('Fetch.continueRequest', { requestId }).catch(() => {});
  }
});

t.ok('this Chrome plays HLS natively on <audio>, so the app takes the native path first',
  await js(`document.createElement('audio').canPlayType('application/vnd.apple.mpegurl') !== ''`) === true);

await send('Page.navigate', { url: `${APP}/?podcast=${HGH}&episode=${GUID}` });
const PLAY = `[...document.querySelectorAll('button[aria-label="Play"]')].find((b) => /PLAY/.test(b.textContent) && !b.closest('${MINI_BAR}'))`;
if (!await until(`!!${PLAY}`, 30000)) {
  t.fail('the live item shows a PLAY button', await js(`document.title`));
  await finish();
}
await wait(500);

// ONE real press: a mouse event at the button's centre, not `.click()`.
const box = await js(`(() => { const r = ${PLAY}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

const V = `document.querySelector('video')`;
const plays = await until(`(() => { const v = ${V}; return !!v && !v.paused && v.currentTime > 2; })()`, 25000);
const state = await js(`JSON.stringify({ video: (() => { const v = ${V}; return v && { src: v.currentSrc.slice(0, 40), paused: v.paused, rs: v.readyState, t: Math.round(v.currentTime) }; })(),
  audio: (() => { const a = document.querySelector('${MINI_BAR} audio') ?? document.querySelector('audio'); return a && { src: a.getAttribute('src'), paused: a.paused }; })(),
  log: (() => { const k = Object.keys(localStorage).find((k) => k.startsWith('bmb:plog')); return k ? JSON.parse(localStorage.getItem(k)).slice(-14) : []; })() })`);
const s = JSON.parse(state);

t.ok('the native <audio> tried the stream and was refused', nativeRefused >= 1, `native media requests failed: ${nativeRefused}`);
t.ok('hls.js fetched the stream itself', hlsJsRequests >= 2, `hls.js requests: ${hlsJsRequests}`);
t.ok('the <video> PLAYS through hls.js after one press (not buffered and paused)', plays, JSON.stringify(s.video));
t.ok('the store was never paused by the native refusal (no "want playing=0" after the press)',
  !s.log.slice(s.log.findIndex((l) => / want playing=1/.test(l))).some((l) => / want playing=0/.test(l)),
  s.log.join(' | '));
t.ok('the mini-bar offers PAUSE, not ▶', await js(`!!document.querySelector('${MINI_BAR} button[aria-label="Pause"]')`));
t.ok('no "can\'t be played" message', !await js(`/can.t be played|not found\\./i.test(document.querySelector('${MINI_BAR}')?.innerText ?? '')`));

await finish();
