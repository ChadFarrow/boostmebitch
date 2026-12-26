// Pins lib/outside-pause.ts: which `pause` of a media element came from outside the app
// (another app took the audio, a call, headphones out) and which is the app's own. And
// after which start of the phone the sound may come back: a call (Chad, 2026-12-22: "sound
// should come back"), not another app.
//
// WHERE THE CASES COME FROM. Chad, 2026-12-22: another app takes the audio, and the app
// "shows as still playing" and "starts playing again when I switch back". The iPhone log
// of #647 has it four times: `m.pause` while hidden, with no `want` before it.
//
// `everyPause` is the obvious version, kept here because it looks right: it stops a list
// at the end of every song, since a browser fires `pause` before `ended`.
import { LEAVE_MS, PAUSE_SETTLE_MS, REFUSED_START_MS, RETURN_RACE_MS, leaving, pauseKind, returnStartedIt, settledKind, startKind } from '../lib/outside-pause.ts';

let fails = 0;
let count = 0;
const eq = (label, actual, expected) => {
  count++;
  const ok = Object.is(actual, expected);
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `\n         expected ${expected}\n         actual   ${actual}`}`);
};
const seen = (o) => ({
  wantsPlay: true, active: true, paused: true, ended: false, failedMs: null, held: false, signalWait: false,
  hidden: true, startingMs: null, readyState: 4, leftSec: 100, mayHandOver: false, ...o,
});
const P = (o) => pauseKind(seen(o));
const everyPause = ({ wantsPlay }) => (wantsPlay ? 'outside' : 'own');

console.log('A pause from outside');
eq('a song in the background (the log of #647)', P({}), 'outside');
eq('on screen: headphones out, a call', P({ hidden: false }), 'outside');
eq('a live stream has no end', P({ leftSec: Infinity }), 'outside');
eq('…or none yet', P({ leftSec: NaN }), 'outside');
eq('during a wait for the signal, with sound in the buffer', P({ signalWait: true }), 'outside');
eq('during a wait, on an item that failed some time ago', P({ signalWait: true, failedMs: PAUSE_SETTLE_MS, readyState: 0 }), 'outside');

console.log('\nThe app\'s own pauses, and the browser\'s');
eq('the listener, or the clip stop: the store says paused already', P({ wantsPlay: false }), 'own');
eq('the element that does not play now (a <video> handed over)', P({ active: false }), 'own');
eq('it plays again already (pause and play pressed quickly)', P({ paused: false }), 'own');
eq('the end of a song', P({ ended: true, leftSec: 0 }), 'own');
eq('  (every pause would stop the list there)', everyPause(seen({ ended: true })), 'outside');
eq('a load that failed: its `error` is still to come', P({ failedMs: 0, readyState: 0 }), 'own');
eq('…or came just now', P({ failedMs: PAUSE_SETTLE_MS - 1, readyState: 0 }), 'own');
eq('the live rebuffer hold', P({ held: true, hidden: false, readyState: 2 }), 'own');
eq('a hidden page that may not start the item it waited for', P({ signalWait: true, startingMs: 5, readyState: 1 }), 'own');
eq('…but a call a second later is a pause', P({ signalWait: true, startingMs: REFUSED_START_MS }), 'outside');
eq('…and on screen no start is refused that way', P({ signalWait: true, hidden: false, startingMs: 5 }), 'outside');

console.log('\nNot clear yet: the next event decides');
eq('the last second of a song: `ended` may follow', P({ leftSec: 0.4 }), 'ending');
eq('no data left: `error` may follow', P({ readyState: 2 }), 'unclear');
eq('an iPhone <video> on screen: the hand-over may follow', P({ hidden: false, mayHandOver: true }), 'unclear');
eq('later, still paused: from outside', settledKind(seen({ leftSec: 0.4 })), 'outside');
eq('later, no data: from outside', settledKind(seen({ readyState: 2 })), 'outside');
eq('later, it ended', settledKind(seen({ leftSec: 0, ended: true })), 'own');
eq('later, it failed', settledKind(seen({ readyState: 0, failedMs: 900 })), 'own');
eq('later, the <audio> has it', settledKind(seen({ mayHandOver: true, active: false })), 'own');

// Issue #1047 (Chad's iPhone, 2026-12-25), 12:05:32.567 and 12:05:38.955: `pause.outside el=v
// why=now hid=1`, and in the same millisecond `vis state=hidden`. The sound stopped.
console.log('\nThe pause that iOS makes for a hide');
eq('on screen: nobody leaves', leaving(false, null), false);
eq('hidden, and the page did not hear of it yet: it leaves', leaving(true, null), true);
eq('…or heard it just now (the pause came second)', leaving(true, 30), true);
eq('hidden for a while: another app or a call', leaving(true, LEAVE_MS), false);
eq('a <video> that pauses while the app leaves waits for the hand-over', P({ hidden: true, mayHandOver: leaving(true, null) }), 'unclear');
eq('…and later it is a pause from outside', P({ hidden: true, mayHandOver: leaving(true, LEAVE_MS) }), 'outside');

console.log('\nA start that the app did not ask for');
const S = (o) => startKind({ wantsPlay: false, active: true, paused: false, ownButtons: false, chromium: false, interrupted: false, ...o });
eq('the phone gives the audio back after a return to the app: not the listener', S({}), 'system');
eq('…with no return since the pause, as after a call: the sound comes back', S({ interrupted: true }), 'resume');
eq('…in Chrome too', S({ interrupted: true, chromium: true }), 'resume');
eq('the store says play: the app\'s own start', S({ wantsPlay: true }), 'own');
eq('it is paused again already', S({ paused: true }), 'own');
eq('▶ on Safari\'s picture-in-picture is the listener', S({ ownButtons: true }), 'press');
eq('Chrome sends that button to the page, so its own start is the system\'s', S({ ownButtons: true, chromium: true }), 'system');

eq('▶ on that window during a call is the listener', S({ ownButtons: true, interrupted: true }), 'press');

console.log('\nThe start and the return come together: the return started it, as after another app');
eq('no start by the phone', returnStartedIt(null), false);
eq('just before the page hears of the return', returnStartedIt(5), true);
eq('a call that ended before that', returnStartedIt(RETURN_RACE_MS), false);

console.log(fails ? `\n${fails} of ${count} FAILED.` : `\nAll ${count} checks passed.`);
process.exit(fails ? 1 : 0);
