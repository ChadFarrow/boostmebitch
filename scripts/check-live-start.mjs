// Pins `liveStartDepth`, `liveRebufferGoal`, `liveHoldDone` and `liveHlsPrefersHlsJs` (lib/live-start.ts)
// — how far behind the live edge a live HLS stream starts, and how much a
// stalled one buffers before it plays on.
//
// FIXTURE PROVENANCE. Every window/target-duration pair below is a real
// playlist read on 2026-12-05 (`EXT-X-TARGETDURATION` and the sum of the
// listed `EXTINF`s): Stream Road (the Nostr broadcast Chad reported, 2 h
// window, 8.3 s segments), three zap.stream broadcasts (34 s window, 2 s
// segments), a second Stream Road host (4 s segments), firewisp radio,
// noderunnersradio, mirabusiness and grunq. The numbers they must give are
// the point of the module: seconds, not segments, but never fewer segments
// than before, and never inside the oldest part of the window.
//
// `segmentsOnly()` is what shipped before (`liveSyncDurationCount: 4`): it is
// right on Stream Road and starts zap.stream 8 s behind, which is the case
// this exists for. `flat30()` is the obvious fix, and it is a REGRESSION on
// Stream Road, where 40 s rode a 33 s listing gap that 30 s would not.
// `tailFirst()` is the first version of this module: its tail cap pulled a
// small window's start CLOSER than the 4 segments it had run on for months
// (firewisp 8 -> 6 s, mirabusiness 24 -> 18 s).
import {
  liveStartDepth, latchLiveDepth, liveRebufferGoal, liveHoldDone, liveBufferAhead, liveInGap,
  liveHlsPrefersHlsJs, LIVE_START_SEC, LIVE_HOLD_MAX_MS,
} from '../lib/live-start.ts';

let fails = 0;
let count = 0;
const eq = (label, actual, expected) => {
  count++;
  const ok = Object.is(actual, expected);
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n         expected ${expected}\n         actual   ${actual}`}`);
};

const segmentsOnly = (_w, td) => 4 * td;
const flat30 = () => 30;
const tailFirst = (w, td) => Math.max(Math.min(3 * td, w - td), Math.min(Math.max(30, 4 * td), w - Math.max(10, 3 * td)), 0);

console.log('liveStartDepth — real playlists, 2026-12-05');
const STREAMS = [
  // [name, window s, target duration s, depth]
  ['Stream Road (Chad\'s report): 4 segments is more than 30 s, so 4 segments', 7200, 10, 40],
  ['zap.stream: 30 s, capped to leave 10 s of a 34 s window behind it', 34, 2, 24],
  ['Stream Road, 4 s segments: 30 s', 6477, 4, 30],
  ['firewisp: a 12 s window keeps the 4 segments it had (no room to go deeper)', 12, 2, 8],
  ['noderunnersradio: 30 s window, 10 s kept behind', 30, 3, 20],
  ['mirabusiness: 36 s window, 6 s segments: the 4 segments it had, never 3', 36, 6, 24],
  ['grunq: 1 s segments, 12 s window: the 4 segments it had', 12, 1, 4],
];
for (const [name, w, td, want] of STREAMS) eq(name, liveStartDepth(w, td), want);

console.log('liveStartDepth — the two wrong versions lose on these streams');
eq('segmentsOnly() starts zap.stream at 8 s (the bug)', segmentsOnly(34, 2) !== liveStartDepth(34, 2), true);
eq('flat30() starts Stream Road CLOSER than before (the regression)', flat30() < liveStartDepth(7200, 10), true);
eq('tailFirst() starts firewisp CLOSER than before (the second regression)', tailFirst(12, 2) < liveStartDepth(12, 2), true);
eq('tailFirst() starts mirabusiness CLOSER than before', tailFirst(36, 6) < liveStartDepth(36, 6), true);
for (const [, w, td] of [['', 7200, 10], ['', 34, 2], ['', 12, 2], ['', 30, 3], ['', 36, 6], ['', 12, 1], ['', 6477, 4]]) {
  eq(`window ${w}/${td}: never closer than the old start`, liveStartDepth(w, td) >= Math.min(segmentsOnly(w, td), w - td), true);
}

console.log('liveStartDepth — inputs a native element or a broken playlist gives');
eq('native element (target duration unknown), zap-sized window: 24 s', liveStartDepth(34, 0), 24);
eq('native element, long window: 30 s', liveStartDepth(7200, 0), LIVE_START_SEC);
eq('native element, 8 s window: never negative', liveStartDepth(8, 0), 0);
eq('no window known: the plain want', liveStartDepth(0, 2), LIVE_START_SEC);
eq('no window known, long segments: 4 segments', liveStartDepth(NaN, 10), 40);
eq('NaN target duration reads as unknown', liveStartDepth(34, NaN), 24);
for (const [, w, td] of STREAMS) {
  const d = liveStartDepth(w, td);
  eq(`window ${w}/${td}: the start is inside the window`, d <= w, true);
  eq(`window ${w}/${td}: at least 3 segments from the end (RFC 8216)`, d >= Math.min(3 * td, w - td), true);
}

console.log('latchLiveDepth — steady across reloads, deeper only by a segment');
eq('first answer is kept', latchLiveDepth(0, 34, 2), 24);
eq('zap.stream window wobbles 34 -> 36: stays 24', latchLiveDepth(24, 36, 2), 24);
eq('zap.stream window wobbles 34 -> 32: stays 24 (never shallower)', latchLiveDepth(24, 32, 2), 24);
eq('a new broadcast whose window grew 12 -> 34: deepens to 24', latchLiveDepth(6, 34, 2), 24);
eq('native element, no target duration: more than a second moves it', latchLiveDepth(20, 32, 0), 22);
eq('native element, no target duration: one second does not', latchLiveDepth(20, 31, 0), 20);

console.log('liveBufferAhead — across hairline holes, null outside the buffer');
const ranges = (...pairs) => ({ length: pairs.length, start: (i) => pairs[i][0], end: (i) => pairs[i][1] });
eq('one range', liveBufferAhead(ranges([10, 30]), 12), 18);
eq('a 0.1 s hole between segments is no hole (measured with hls.js)', liveBufferAhead(ranges([10, 12.02], [12.1, 30]), 12), 18);
eq('a real gap ends the count', liveBufferAhead(ranges([10, 12.02], [20, 30]), 12), 0.019999999999999574);
eq('play head in a hairline hole just before a range', liveBufferAhead(ranges([10, 20]), 9.8), 10.2);
eq('play head outside the buffer: null', liveBufferAhead(ranges([10, 20]), 25), null);
eq('nothing buffered: null', liveBufferAhead(ranges(), 5), null);
// The one-range measure (lib/util.ts playableAhead) would read 0.02 here, and a
// hold measuring it would never see its goal.
const oneRange = (b, pos) => { for (let i = 0; i < b.length; i++) if (pos >= b.start(i) && pos <= b.end(i)) return b.end(i) - pos; return null; };
eq('the one-range measure reads the sliver, not the buffer (why this exists)', oneRange(ranges([10, 12.02], [12.1, 30]), 12) < 1, true);

console.log('liveInGap — a gap ends a hold, a jump hls.js is loading for does not');
eq('data under the play head: no gap', liveInGap(ranges([10, 20]), 12), false);
eq('nothing under it, data after it: a gap', liveInGap(ranges([10, 12], [15, 30]), 13), true);
eq('nothing under it, nothing after it: hls.js jumped and is loading', liveInGap(ranges([10, 12]), 40), false);
eq('nothing buffered at all: not a gap', liveInGap(ranges(), 5), false);

console.log('liveRebufferGoal — 10 s, but never more than the depth can hold');
eq('Stream Road (depth 40, 10 s segments): 10 s', liveRebufferGoal(40, 10), 10);
eq('zap.stream (depth 24, 2 s segments): 10 s', liveRebufferGoal(24, 2), 10);
eq('firewisp (depth 8, 2 s segments): 4 s', liveRebufferGoal(8, 2), 4);
eq('grunq (depth 4, 1 s segments): 2 s', liveRebufferGoal(4, 1), 2);
eq('a depth too small to hold for (3 s, 1 s segments): no hold', liveRebufferGoal(3, 1), 0);
eq('depth unknown: no hold', liveRebufferGoal(0, 2), 0);
eq('depth NaN: no hold', liveRebufferGoal(NaN, 2), 0);

console.log('liveHoldDone');
eq('goal in hand ends the hold', liveHoldDone(10.2, 10, 3000), true);
eq('short of the goal keeps holding', liveHoldDone(6, 10, 3000), false);
eq('no buffer (null) keeps holding', liveHoldDone(null, 10, 3000), false);
eq('the ceiling ends it whatever is buffered', liveHoldDone(1, 10, LIVE_HOLD_MAX_MS), true);

console.log('liveHlsPrefersHlsJs — desktop Chromium only');
const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
  chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  headless: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.8127.37 Safari/537.36',
  androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0',
};
eq('desktop Chrome, Mac: hls.js', liveHlsPrefersHlsJs(UA.chromeMac, false, true), true);
eq('desktop Chrome, Windows: hls.js', liveHlsPrefersHlsJs(UA.chromeWin, false, true), true);
eq('Edge: hls.js (Chromium)', liveHlsPrefersHlsJs(UA.edge, false, true), true);
eq('desktop Chrome, Linux: hls.js', liveHlsPrefersHlsJs(UA.chromeLinux, false, true), true);
eq('HeadlessChrome: hls.js (the e2e scripts drive the desktop route)', liveHlsPrefersHlsJs(UA.headless, false, true), true);
eq('Android Chrome (the TWA): native (a hidden <video> is suspended there)', liveHlsPrefersHlsJs(UA.androidChrome, false, true), false);
eq('Samsung Internet on Android: native', liveHlsPrefersHlsJs(UA.samsung, false, true), false);
eq('iPhone Safari: native', liveHlsPrefersHlsJs(UA.iphoneSafari, true, false), false);
eq('Chrome on iPhone (WebKit): native', liveHlsPrefersHlsJs(UA.iphoneChrome, true, false), false);
eq('iPad asking for the desktop site (a Mac user agent with touch): native', liveHlsPrefersHlsJs(UA.safariMac, true, true), false);
eq('desktop Safari: native', liveHlsPrefersHlsJs(UA.safariMac, false, true), false);
eq('Firefox: not this rule (it has no native HLS, so it is on hls.js anyway)', liveHlsPrefersHlsJs(UA.firefoxMac, false, true), false);
eq('desktop Chrome with no MediaSource: native', liveHlsPrefersHlsJs(UA.chromeMac, false, false), false);

console.log(`\n${count - fails}/${count} passed`);
process.exit(fails ? 1 : 0);
