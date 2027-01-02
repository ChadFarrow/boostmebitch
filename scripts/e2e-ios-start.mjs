// DOES SOUND START ON AN iPHONE? The real app in the WebKit of iOS, on the simulated iPhone of
// Xcode (scripts/ios-sim.mjs). Chad, iPhone, 2027-01-01: each start at a saved place said
// "Playback stopped at 1:00:07, before the end", because we muted the sound at its start
// (components/player/mute.ts). Every browser test on a computer was green.
//
// Usage, on a Mac with Xcode and an iOS runtime (docs/testing.md, "Sound on the simulated iPhone"):
//   NEXT_PUBLIC_ALPHA=1 npm run build && npm run e2e:server -- start -p 4010 -H 127.0.0.1
//   APP_URL=http://127.0.0.1:4010 npm run ios:start          (ONLY=stream,mute for a part)
//
// NOT HERE: the jump that a real iPhone never finishes on a source that loaded while paused
// (#1171). The simulator finishes it. `e2e:soundplace` has a model of that one.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelay } from './local-relay.mjs';
import { MINI_BAR, checker, wait } from './cdp.mjs';
import { launchPhone } from './ios-sim.mjs';
import { AU, BAR, ONLY, SEC, closeHost, item, now, openDevice, own, person, show, till } from './two-devices.mjs';
import { finalizeEvent, nip44 } from 'nostr-tools';

// --- 30 minutes of silence as an MP3 (64 kbps, one channel): the fault is of this kind of file ---
const FRAME = 208; const FRAMES = Math.floor((SEC * 44100) / 1152); const mp3 = Buffer.alloc(FRAME * FRAMES);
for (let i = 0; i < FRAMES; i++) mp3.writeUInt32BE(0xfffb50c4, i * FRAME);
// A video as live streams are sent (HLS), 40 s, with silence. Without ffmpeg its section is left out.
const films = mkdtempSync(join(tmpdir(), 'bmb-hls-')); let film = true;
try { execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=10', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', join(films, 'v%03d.ts'), join(films, 'v.m3u8')]); } catch { film = false; }
let slow = 0; let held = ''; // 'pace': data at twice the speed of the sound; 'stop': none; '': all at once
const host = createServer(async (req, res) => {
  if (slow) await wait(slow);
  if (/^\/v[\d]*\.(ts|m3u8)$/.test(req.url)) { res.writeHead(200, { 'content-type': req.url.endsWith('ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' }); return res.end(readFileSync(join(films, req.url.slice(1)))); }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? ''); const from = m ? Number(m[1]) : 0; const to = m?.[2] ? Math.min(Number(m[2]), mp3.length - 1) : mp3.length - 1;
  res.writeHead(m ? 206 : 200, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${mp3.length}` } : {}) });
  if (!held) return res.end(mp3.subarray(from, to + 1));
  let at = Math.min(from + 24_000, to + 1); res.write(mp3.subarray(from, at));
  while (held && at <= to && !res.destroyed) { await wait(100); if (held === 'pace') { const end = Math.min(at + 1600, to + 1); res.write(mp3.subarray(at, end)); at = end; } }
  res.end(mp3.subarray(at, to + 1));
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const url = (k) => `http://127.0.0.1:${host.address().port}/s${k}.mp3`;

const SHOW = show(1, 'podcast', 'E2E Sync Show'); const ALBUM = show(2, 'music', 'E2E Album');
const rows = (s) => [0, 1, 2].map((k) => ({ ...item(s, k), enclosureUrl: url(k), enclosureType: 'audio/mpeg' }));
const FILM = { ...item(SHOW, 3), alternateEnclosures: [{ type: 'application/x-mpegURL', title: 'Video', source: url(0).replace('s0.mp3', 'v.m3u8'), height: 180 }] };
const CARD = `[...document.querySelectorAll('[data-other-device]')].find((c) => c.checkVisibility({ visibilityProperty: true }))`;
/** What the phone did: each start, each end, and every place where sound was on. `played` is what
 *  the element says that it played; its clock reads the target of a jump that is still open. */
const WATCH = `
  window.__ends = []; window.__sound = []; window.__ms = {};
  try { const set = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession); navigator.mediaSession.setActionHandler = (a, f) => { window.__ms[a] = f; return set(a, f); }; } catch {}
  addEventListener('ended', (e) => window.__ends.push(e.target.currentTime), true);
  addEventListener('playing', (e) => { const el = e.target; const note = () => { if (!el.paused && !el.muted && !el.seeking && el.readyState > 2) window.__sound.push(el.currentTime); }; note(); if (!el.__on) { el.__on = 1; setInterval(note, 50); } }, true);`;

const phone = await launchPhone();
console.log(`\n${phone.runtime}, simulated`);
const t = checker();
let mute = false; // the relay gives no answer but to the signer
const relay = createRelay({ port: 0, log: null, reqDelay: (fs) => (mute && !fs.some((f) => f.kinds?.includes(24133)) ? Infinity : 0) }); const RELAY = `ws://127.0.0.1:${await relay.ready}`;
const d = await openDevice(phone, { name: 'phone', width: 390, signerRelay: RELAY, source: WATCH, answer: (path, q) => {
  const s = q.some((x) => x.includes(ALBUM.podcastGuid) || x === String(ALBUM.id) || x === ALBUM.url) ? ALBUM : SHOW;
  return { '/api/by-guid': { podcast: s }, '/api/feed': { podcast: s, episodes: s === SHOW ? [...rows(s), FILM] : rows(s) }, '/api/audio-probe': { status: 206 }, '/api/value-splits': { splits: [] }, '/api/item-value': { read: true, value: null }, '/api/live-shows': { items: [], unverifiedFeeds: 0, truncated: false } }[path];
} });
const { js, until, tap } = d;
const me = person();
const ROW = (k) => `[...document.querySelectorAll('ul > li')].find((x) => [...x.querySelectorAll('*')].some((n) => n.textContent.trim() === 'Sync item ${k}'))`;
const press = (re) => tap(`[...document.querySelectorAll('${MINI_BAR} button')].find((b) => ${re}.test(b.getAttribute('aria-label') ?? ''))`);
const clear = () => js('(window.__ends.length = 0, window.__sound.length = 0, 1)');
const scrub = (sec) => js(`(() => { const i = document.querySelector('${MINI_BAR} input[type="range"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${sec}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
const seen = () => js(`({ at: ${AU}.currentTime, paused: ${AU}.paused, muted: ${AU}.muted, blob: ${AU}.src.startsWith('blob:'), ends: window.__ends, first: window.__sound[0] ?? null, low: window.__sound.length ? Math.min(...window.__sound) : null, n: window.__sound.length, played: [...Array(${AU}.played.length)].map((_, i) => ${AU}.played.start(i)), bar: ${BAR}.split('\\n').slice(0, 5).join(' | '), log: JSON.parse(localStorage.getItem('bmb:plog:device') ?? '[]').slice(-40) })`);
const bars = (b) => (b.match(/\b\d+(?::\d\d){1,2}\b/)?.[0] ?? '-1').split(':').reduce((a, n) => a * 60 + Number(n), 0);

/** It plays at `sec` two seconds after it started, it ended nowhere, and nothing else was heard.
 *  `since`: where this source played before. A hidden page looks once a second only. */
async function sounds(what, sec, { muted = false, blob, since = sec, looks = 10 } = {}) {
  await till(async () => js(`!${AU}.paused && !${AU}.seeking && ${AU}.currentTime > ${sec + 0.2}`), 15000); await wait(2000);
  const r = await seen(); const { log, ...said } = r; const line = JSON.stringify(said);
  t.ok(`${what}: it plays on at the place`, !r.paused && r.at > sec + 1 && r.at < sec + 20, line);
  t.equal(`${what}: the phone ended nothing`, r.ends, []);
  t.ok(`${what}: no sound of another place`, r.played.every((x) => x >= since - 3) && (r.low === null || r.low >= sec - 3), line);
  t.ok(`${what}: ${muted ? 'it is muted' : 'with sound'}`, r.muted === muted && (muted || r.n > looks), line);
  t.ok(`${what}: the bar says where`, Math.abs(bars(r.bar) - r.at) < 2.5, line);
  if (blob !== undefined) t.equal(`${what}: the file on the phone`, r.blob, blob);
  if (process.env.LOG) console.log(log.join('\n'));
}
async function download(k) {
  await js(`${ROW(k)}.querySelector('button[aria-label^="More actions for "]').click()`); await until(`!!document.querySelector('[role="menu"]')`, 5000);
  await js(`[...document.querySelectorAll('[role="menu"] button[aria-label^="Download "]')][0]?.click()`);
  t.ok('it is downloaded', await until(`/✓ downloaded/.test(${ROW(k)}?.textContent ?? '')`, 40000));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
}
const feed = async (s) => { await d.open(`/?podcast=${s.podcastGuid}`); await until(`!!${ROW(1)}`, 20000); await wait(500); };
const playRow = (k) => tap(`${ROW(k)}.querySelector('button[data-row-play], button[aria-label^="Play "], button[aria-label^="Resume "]')`);
/** Item 1 was played here to `sec`, and the app was closed. Then it is opened again. */
async function cold(sec, { dl = false, extra = {} } = {}) {
  slow = 0;
  await d.setup(me, { extra: { [`bmb:now_sync:${me.npub}`]: 'bunker', ...extra } });
  // One storage for all sections: no download of an earlier one may play here.
  await js(`new Promise((r) => { const q = indexedDB.deleteDatabase('BmbDownloadsDB'); q.onsuccess = q.onerror = q.onblocked = () => r(1); })`);
  await feed(SHOW); if (dl) await download(1);
  await playRow(1); await until(`!!${AU} && !${AU}.paused && ${AU}.currentTime > 0.3`, 15000);
  await scrub(sec); await until(`${AU}.currentTime > ${sec} && !${AU}.seeking`, 8000); await wait(1500);
  await press('/^Pause$/'); await wait(1500);
  await phone.reopen(); await d.open('/'); await until(`!!${AU} && /Sync item/.test(${BAR})`, 15000); await wait(1200); await clear();
}
const plant = (sec) => relay.events.set('n', { ...finalizeEvent({ kind: 30078, created_at: now() + 5, tags: [['d', 'boostmebitch:now-playing']], content: nip44.v2.encrypt(JSON.stringify({ v: 1, feed: SHOW.podcastGuid, item: 'sync-item-1', t: sec, d: SEC, at: now() + 5, app: 'e2e' }), own(me)) }, me.sk) });
const MUTE = `document.querySelector('${MINI_BAR} [data-mute]')`;

const sections = {
  async stream() { await cold(1200); await press('/^Play$/'); await sounds('▶ after the app opened, from the network', 1200, { blob: false }); },
  async saved() { await cold(1200, { dl: true }); await press('/^Play$/'); await sounds('▶ after the app opened, the saved file', 1200, { blob: true }); },
  async slownet() { await cold(1200); slow = 1500; await press('/^Play$/'); await sounds('▶ on a slow network', 1200, { blob: false }); slow = 0; },
  async pickup() {
    for (const dl of [false, true]) {
      await cold(283, { dl }); plant(900); await d.open('/');
      t.ok('it asks', await until(`/Sync item 1/.test(${CARD}?.textContent ?? '')`, 20000)); await until(`!${CARD}.closest('[data-armed="false"]') && !${CARD}.matches('[data-armed="false"]')`, 5000); await clear();
      await tap(`${CARD}.querySelector('[data-pick-up]')`); await sounds(`PICK BACK UP, ${dl ? 'the saved file' : 'from the network'}`, 900, { blob: dl });
      relay.events.clear();
    }
  },
  async resume() {
    await cold(1200, { dl: true }); await scrub(0); await wait(500);
    await tap(`document.querySelector('${MINI_BAR} [aria-label="Open fullscreen player"], ${MINI_BAR} button[aria-label*="ullscreen"]')`);
    const RES = `[...document.querySelectorAll('button')].find((b) => /resume 20:0/i.test(b.textContent))`;
    t.ok('the button is there', await until(`!!${RES}`, 8000)); await tap(RES); await wait(300); await clear();
    await tap(`[...document.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label') === 'Play' && b.offsetParent && !b.closest('${MINI_BAR}'))[0]`);
    await sounds('RESUME, then ▶', 1200, { blob: true });
  },
  async mute() {
    await cold(1200); await tap(MUTE); await press('/^Play$/'); await sounds('muted by the listener, ▶', 1200, { muted: true });
    await press('/^Pause$/'); await wait(800); const at = await js(`${AU}.currentTime`); await clear(); await press('/^Play$/'); await sounds('...pause and ▶', at, { muted: true });
    await tap(MUTE); await wait(500); t.equal('...and its sound comes back', await js(`[${AU}.muted, ${AU}.paused]`), [false, false]);
  },
  async dry() {
    await cold(1200); await tap(MUTE); held = 'pace'; await press('/^Play$/');
    await until(`${AU}.muted && ${AU}.currentTime > 1203`, 25000); held = 'stop'; let at = -1;
    await till(async () => { const was = at; at = await js(`${AU}.currentTime`); await wait(900); return at === was; }, 30000);
    t.ok('muted, and no more data: it stands, so this measured something', at > 1203 && await js(`${AU}.currentTime`) === at, `${at}`); held = '';
    t.ok('the data comes: it goes on', await until(`${AU}.currentTime > ${at + 3} && !${AU}.paused && !window.__ends.length`, 15000), JSON.stringify(await js(`[${AU}.currentTime, ${AU}.readyState, ${AU}.muted]`)));
    t.equal('...muted', await js(`${AU}.muted`), true);
  },
  async next() {
    for (const muted of [false, true]) {
      await d.setup(me); await feed(ALBUM); await playRow(0); await until(`!!${AU} && !${AU}.paused && ${AU}.currentTime > 0.3`, 15000);
      if (muted) await tap(MUTE);
      await scrub(SEC - 4); await until(`/Sync item 1/.test(${BAR})`, 15000); await js('(window.__ends.length = 0, 1)');
      await sounds(`the next song of the album${muted ? ', muted' : ''}`, 0, { muted });
    }
  },
  async other() {
    await cold(1200, { dl: true }); await feed(SHOW); await playRow(0); await until(`!${AU}.paused && ${AU}.currentTime > 0.5`, 15000); await press('/^Pause$/'); await wait(1000); await clear();
    await playRow(1); await sounds('▶ on a downloaded item while another one stands paused', 1200, { blob: true });
  },
  /** The size of an HLS picture is not known at `loadedmetadata`: a mute that waits for it is late. */
  async video() {
    if (!film) { console.log('  LEFT OUT: no ffmpeg on this machine'); return; }
    await d.setup(me); await feed(SHOW); await playRow(0); await until(`!${AU}.paused && ${AU}.currentTime > 0.5`, 15000); await tap(MUTE); await wait(300); await clear();
    await playRow(3); const V = `document.querySelector('video')`;
    const PICTURE = `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => /video/i.test(b.textContent) && b.offsetParent)`;
    await until(`!${AU}.paused && ${AU}.currentTime > 0.5`, 15000);
    if (!await js(`!!${PICTURE}`)) await tap(`document.querySelector('${MINI_BAR} button[aria-label^="Open fullscreen player"]')`);
    await until(`!!${PICTURE}`, 8000); await clear(); await tap(PICTURE);
    t.ok('muted by the listener, then an HLS video: it plays', await until(`${V} && !${V}.paused && ${V}.videoWidth > 0 && ${V}.currentTime > 2`, 20000), JSON.stringify(await js(`[${V}?.src, ${V}?.currentTime, ${V}?.paused, ${V}?.videoWidth, ${BAR}]`)));
    t.equal('...and it is muted', await js(`${V}.muted`), true); const n = await js('window.__sound.length');
    t.ok('...from its start', n < 6, `${n} looks of 50 ms with sound`);
  },
  /** A page that is hidden for a while runs its timers once a second (the simulator does not do
   *  it at once, so the page is told to): at 3x the clock moves 3 s in each. */
  async lockmuted() {
    await cold(1200); await tap(MUTE); await press('/^Play$/'); await sounds('muted, ▶', 1200, { muted: true });
    await phone.hide(); t.ok('the app is hidden', await until(`document.visibilityState === 'hidden'`, 8000)); await js(`(() => { ${AU}.playbackRate = 3; const every = window.setInterval; window.setInterval = (f, ms, ...a) => every(f, Math.max(ms ?? 0, 1000), ...a); return 1; })()`);
    for (const n of [1, 2, 3, 4, 5]) {
      await js('window.__ms.pause()'); await wait(1200); const at = await js(`${AU}.currentTime`);
      await js('window.__ms.play()'); await until(`${AU}.currentTime > ${at + 3}`, 8000);
      const r = await js(`[${AU}.playbackRate, ${AU}.muted, ${AU}.paused, window.__ends.length]`); t.equal(`▶ on the lock screen at 3x, ${n}: muted within a second`, r, [3, true, false, 0]);
    }
    await phone.front();
  },
  /** Chad, 2027-01-02: the app is open, the phone is locked, another device plays, the phone is
   *  unlocked, and no pop-up came. iOS stops a page that is behind and silent. */
  async unlock() {
    const asks = (at, ms) => until(`[...document.querySelectorAll('[data-other-device]')].some((c) => c.checkVisibility({ visibilityProperty: true }) && c.innerText.includes('${at}'))`, ms);
    const away = async (sec) => { await phone.hide(); await wait(20000); plant(sec); await phone.front(); };
    await cold(1200); d.s.wake = () => wait(650);
    await away(300); t.ok('behind for 20 s, and back: it asks', await asks('5:00', 20000), await js(BAR));
    await tap(`document.querySelector('[data-keep-mine]')`); await wait(800); await tap(`document.querySelector('[data-keep-mine]')`);
    d.s.mode = 'deaf'; await away(360); t.ok('the link to the signer is dead until it is built again, in 0.65 s: it asks', await asks('6:00', 30000), await js(BAR));
    await wait(800); await tap(`document.querySelector('[data-keep-mine]')`);
    mute = true; await away(420); await wait(9000); mute = false;
    t.ok('the first answer of the relay is dead: it asks after the next one', await asks('7:00', 30000), await js(BAR));
    t.equal('...and nothing started by itself', await js(`${AU}.paused`), true); d.s.wake = null;
  },
  async lock() {
    await cold(1200, { dl: true }); await press('/^Play$/'); await sounds('▶', 1200);
    await phone.hide(); t.ok('the app is hidden', await until(`document.visibilityState === 'hidden'`, 8000));
    await js('window.__ms.pause()'); await wait(1500); const at = await js(`${AU}.currentTime`); await clear();
    await js('window.__ms.play()'); await sounds('▶ on the lock screen', at, { since: 1200, looks: 1 });
    await phone.front(); await until(`document.visibilityState === 'visible'`, 8000); await sounds('...and back in the app', at, { since: 1200 });
  },
};
for (const name of ONLY.length ? ONLY : Object.keys(sections)) {
  console.log(`\n${name}`);
  try { await sections[name](); } catch (e) { t.ok(`${name} ran to its end`, false, e.stack?.slice(0, 500)); }
}
await phone.close(); relay.kill(); closeHost(); host.closeAllConnections(); host.close(); rmSync(films, { recursive: true, force: true });
console.log(t.fails ? `\n${t.fails} check(s) FAILED on the simulated iPhone.` : '\nSound starts on the simulated iPhone.');
process.exit(t.fails ? 1 : 0);
