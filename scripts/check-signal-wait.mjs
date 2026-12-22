// Pins the decisions of lib/signal-wait.ts: what a player does when a song or an
// episode loses the signal (wait, load again, call the file dead, give up).
//
// WHERE THE CASES COME FROM. Chad, 2026-12-22, on the installed app with a poor
// cell connection: "Wait a little but don't let it stop the app from working".
// Before that a network error stopped the episode, and only a press on Play went on.
//
// Two obvious versions are kept here as functions, because each one looks right:
// - `byOnLine` trusts `navigator.onLine`. It stays true on a very weak cell
//   connection and behind a captive portal, so a lost signal reads as a dead file
//   there, and a queue ran to its end (review of #545).
// - `everyError4IsDead` is the code before: right for a deleted song, wrong for a
//   song that already played, or one whose request failed in the second before the
//   signal came back.
import {
  SIGNAL_WAIT_MS, SIGNAL_QUIET_MS, SIGNAL_TRY_GAP_MS, SIGNAL_RELOAD_GAP_MS,
  afterProbe, continuesWait, errorMayBeSignal, holdsPosition, hintMayTry, keepsFirstLoad, nextTryDelayMs, playedOn, waitIsOver, wentQuiet,
} from '../lib/signal-wait.ts';

let fails = 0;
let count = 0;
const eq = (label, actual, expected) => {
  count++;
  const ok = Object.is(actual, expected);
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n         expected ${expected}\n         actual   ${actual}`}`);
};

console.log('The wait is 45 s, the same as in StableKraft, and it ends');
eq('SIGNAL_WAIT_MS', SIGNAL_WAIT_MS, 45_000);
eq('not over at 44.9 s', waitIsOver(1000, 45_900), false);
eq('over at 45 s', waitIsOver(1000, 46_000), true);
eq('over after a phone froze the page for ten minutes', waitIsOver(1000, 601_000), true);

console.log('\nWhich load errors may be the signal');
eq('2, the network, on a stream', errorMayBeSignal(2, { hls: false, local: false }), true);
eq('4, refused, on a stream: ask before you call it dead', errorMayBeSignal(4, { hls: false, local: false }), true);
eq('3, a file that does not decode, is never the signal', errorMayBeSignal(3, { hls: false, local: false }), false);
eq('no code', errorMayBeSignal(undefined, { hls: false, local: false }), false);
eq('HLS has its own retries', errorMayBeSignal(2, { hls: true, local: false }), false);
eq('a downloaded file needs no signal', errorMayBeSignal(4, { hls: false, local: true }), false);

console.log('\nAn element that went quiet');
const quiet = (o) => wentQuiet({ readyState: 2, paused: false, quietMs: SIGNAL_QUIET_MS, ...o });
eq('no data, no bytes and no sound for the quiet time', quiet({}), true);
eq('one tick sooner is ordinary buffering', quiet({ quietMs: SIGNAL_QUIET_MS - 1 }), false);
eq('a paused element waits for nobody', quiet({ paused: true }), false);
eq('an element that holds data is not starved', quiet({ readyState: 3 }), false);

console.log('\nWhat the answer of our server means');
const P = (o) => afterProbe({ answer: 'alive', code: 4, played: false, reloaded: false, lost: false, bytesRecently: false, sinceReloadMs: Infinity, ...o });
const byOnLine = ({ onLine }) => (onLine ? 'dead' : 'wait');
const everyError4IsDead = ({ answer }) => (answer === 'none' ? 'wait' : 'dead');
eq('no answer: no signal, wait', P({ answer: 'none' }), 'wait');
eq('  (navigator.onLine true would call it dead)', byOnLine({ onLine: true }), 'dead');
eq('404/410: dead, at once', P({ answer: 'gone' }), 'dead');
eq('404/410 for a song that played and then failed: dead', P({ answer: 'gone', played: true }), 'dead');
eq('404/410 while the element has no error yet: load it, its error decides', P({ answer: 'gone', code: null }), 'reload');
eq('refused, host says 403/5xx, never played: dead, as before', P({ answer: 'other' }), 'dead');
eq('refused, host says the file is there: one more load', P({}), 'reload');
eq('  (the code before called it dead: a song lost to a two-second gap)', everyError4IsDead({ answer: 'alive' }), 'dead');
eq('refused a second time, host says the file is there: a format the browser cannot play, dead', P({ reloaded: true }), 'dead');
eq('refused, but this song already played: never dead on a refusal', P({ played: true, reloaded: true }), 'reload');
eq('…also when our server cannot reach the host', P({ played: true, answer: 'other' }), 'reload');
eq('a network error and the network is back: load it', P({ code: 2 }), 'reload');
eq('a network error on a song that never played: load it', P({ code: 2, answer: 'other' }), 'reload');
eq('starved after it played, no bytes: load it', P({ code: null, played: true }), 'reload');
eq('never played, and every question got an answer: a slow file, a new load starts it over', P({ code: null }), 'wait');
eq('never played, and a question got no answer: the signal was gone, load it', P({ code: null, lost: true }), 'reload');
eq('starved, and bytes arrive: leave the element alone', P({ code: null, played: true, bytesRecently: true }), 'wait');
eq('starved right after a load: give that load its time', P({ code: null, played: true, sinceReloadMs: SIGNAL_RELOAD_GAP_MS - 1 }), 'wait');
eq('…and then load it again', P({ code: null, played: true, sinceReloadMs: SIGNAL_RELOAD_GAP_MS }), 'reload');

eq('a second quiet load gets twice as long', P({ code: null, played: true, reloaded: true, sinceReloadMs: SIGNAL_RELOAD_GAP_MS * 2 - 1 }), 'wait');
eq('…and then loads again', P({ code: null, played: true, reloaded: true, sinceReloadMs: SIGNAL_RELOAD_GAP_MS * 2 }), 'reload');

console.log('\nA file that breaks at the same second does not get 45 s again and again');
eq('half a second of sound, then broken again: the same wait', continuesWait({ sinceEndMs: 700, playedSec: 0.5, lost: false }), true);
eq('a listener who heard 6 s: a new wait', continuesWait({ sinceEndMs: 6000, playedSec: 6, lost: false }), false);
eq('back at the same place a minute later: a new wait', continuesWait({ sinceEndMs: 60_000, playedSec: 0, lost: false }), false);
eq('the signal was gone in the last one, and goes again: a new wait', continuesWait({ sinceEndMs: 700, playedSec: 0.5, lost: true }), false);

console.log('\nNo tight loop');
const tries = [];
for (let at = 0, n = 0; at < SIGNAL_WAIT_MS; n++) { at += nextTryDelayMs(n); if (at < SIGNAL_WAIT_MS) tries.push(at); }
eq('at most 8 tries in one wait', tries.length <= 8, true);
eq('at least 4 tries in one wait', tries.length >= 4, true);
eq('no two tries closer than 2 s', tries.every((t, i) => t - (tries[i - 1] ?? 0) >= 2000), true);
eq('the last try is in the last 12 s', SIGNAL_WAIT_MS - tries.at(-1) <= 12_000, true);
eq('a hint (online, back on screen) tries now', hintMayTry({ inFlight: false, sinceTryMs: SIGNAL_TRY_GAP_MS }), true);
eq('a second hint in the same moment does not', hintMayTry({ inFlight: false, sinceTryMs: 10 }), false);
eq('a hint while a question is out does not', hintMayTry({ inFlight: true, sinceTryMs: 60_000 }), false);

console.log('\nThe place is kept while the element loads again');
eq('a fresh source reads 0: not a position', holdsPosition(0, 754, false), true);
eq('two seconds short is where a seek lands', holdsPosition(752, 754, false), false);
eq('a listener who moved forward', holdsPosition(900, 754, false), false);
eq('a live stream has no place to keep', holdsPosition(0, 754, true), false);

console.log('\nThe wait ends well only when the item plays from its place');
eq('at the place, half a second of sound', playedOn(0.5, 754.5, 754, false), true);
eq('at the place, no sound yet', playedOn(0, 754, 754, false), false);
eq('at 0:00 for a moment before the seek lands', playedOn(0.5, 0.5, 754, false), false);
eq('a host that refuses ranges plays from 0:00: that is sound too, do not stop it', playedOn(4, 4, 754, false), true);
eq('a live stream starts its clock again', playedOn(0.5, 0.5, 754, true), true);

console.log('\nA press on ▶ while the first load still runs goes on with it');
// The naive version is the code before: every `stalled` starts the load over.
const first = (o) => keepsFirstLoad({ played: false, failed: false, sinceLoadMs: 4000, ...o });
eq('4 s after the app opened, no answer yet: keep the load', first({}), true);
eq('it failed: load again', first({ failed: true }), false);
eq('it played before, and starved: load again, as before', first({ played: true }), false);
eq('just inside the time any load gets', first({ sinceLoadMs: SIGNAL_RELOAD_GAP_MS - 1 }), true);
eq('older than that, the connection may be gone: load again', first({ sinceLoadMs: SIGNAL_RELOAD_GAP_MS }), false);
eq('the clock was set back: load again', first({ sinceLoadMs: -1 }), false);

console.log(`\n${count - fails} of ${count} passed`);
process.exit(fails ? 1 : 0);
