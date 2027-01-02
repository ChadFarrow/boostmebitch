// Pins lib/picture-return.ts: after a return to the app the sound plays on, and the picture,
// which loads muted behind it, takes over only at the same second. `npm run check:picturereturn`
//
// Chad, 2026-12-24 (iPhone): "when I open the app back up, it takes a minute to pick back up".
// The <audio> was emptied at the return, and the <video> loaded from nothing: with a host that
// is 2 s late with each answer, 5 s of silence (`e2e:bgvideo`, section 5).
//
// The rule is driven here against a small model of a <video>, because the numbers only mean
// something together: each run must end in a change that nobody hears.
import { readFileSync } from 'node:fs';
import { DRY_MS, DRY_TRIES, NEAR_SEC, ROOM_MS, leadSec, retryAfterMs, returnStep } from '../lib/picture-return.ts';
import { CLOCK_MS, hiddenVerdict, neverAgain } from '../lib/hidden-play.ts';
import { checker } from './cdp.mjs';

const t = checker();
const look = (o) => ({ soundAt: 100, sounds: true, at: 100, duration: 3600, paused: false, seeking: false, timeline: true, ready: true, readyMs: 500, tookMs: 1000, buffered: false, ...o });
const S = (o) => returnStep(look(o));

console.log('\n1. One look');
t.equal('at the same second: it takes over', S({}), { do: 'swap' });
t.equal('no timeline yet: wait', S({ timeline: false, ready: false }), { do: 'wait' });
t.equal('…and never a seek on a paused element (an iPhone loses it): play first', [S({ timeline: false, paused: true }).do, S({ at: 0, paused: true }).do], ['play', 'play']);
t.equal('at 0:00 with a timeline: to the place, and as far ahead as the load takes', S({ at: 0, ready: false }), { do: 'seek', to: 101.5 });
t.equal('…a short way ahead when the place is in the buffer', S({ at: 0, buffered: true }), { do: 'seek', to: 100.3 });
t.equal('a move is under way: wait, never a second one', S({ at: 0, seeking: true, ready: false }), { do: 'wait' });
t.equal('ahead: it stands still', S({ at: 101 }), { do: 'hold' });
t.equal('…and starts as the sound arrives', [S({ at: 101, paused: true }).do, S({ at: 100.04, paused: true }).do], ['wait', 'play']);
t.equal('a little behind: faster; a little ahead: slower', [S({ at: 99.5 }), S({ at: 100.2 })], [{ do: 'rate', by: 1.5 }, { do: 'rate', by: 0.75 }]);
t.equal('0.2 s off: not at once, but after 3 s', [S({ at: 99.8 }).do, S({ at: 99.8, readyMs: 3000 }).do], ['rate', 'swap']);
t.equal('the sound waits for data and the picture is ready: the picture', S({ at: 99.4, sounds: false }), { do: 'swap' });
t.equal('…but never one that stands ahead (seconds lost, or a press on -15 undone)', [S({ at: 108, sounds: false }).do, S({ at: 108, sounds: false, paused: true }).do, S({ at: 100.2, sounds: false }).do], ['hold', 'wait', 'swap']);
t.equal('…but not from another place', S({ at: 40, sounds: false }), { do: 'seek', to: 100 });
t.equal('the listener went back: it goes there', S({ soundAt: 20, at: 100 }), { do: 'seek', to: 21.5 });
t.equal('the last seconds, or past the end of a shorter video: the sound plays the item out', [S({ duration: 104 }).do, S({ duration: 90 }).do, S({ at: 0, duration: 106, tookMs: 7000 }).do], ['end', 'end', 'end']);
t.equal('a stream with no end has no last seconds', S({ duration: Infinity }), { do: 'swap' });

console.log('\n2. Whole returns: the host answers after so many ms');
/** The hook's clock on a model of a <video>. Returns how far off the change was, and when. */
function run({ metaMs, seekMs, playMs = 0, rate = 1 }) {
  const v = { at: 0, paused: false, seekEnd: 0, timeline: false, by: 1, startAt: 0 };
  let soundAt = 100, readyAt = null, asked = 0, took = 0, moves = 0;
  for (let ms = 0; ms < 60_000; ms += 100) {
    if (!v.timeline && ms >= metaMs) { v.timeline = true; v.seekEnd = ms; }
    const seeking = v.seekEnd > ms;
    const ready = v.timeline && !seeking;
    if (!ready) readyAt = null;
    else if (readyAt === null) { readyAt = ms; took = ms - asked; }
    const step = returnStep({ soundAt, sounds: true, at: v.at, duration: 3600, paused: v.paused, seeking, timeline: v.timeline, ready, readyMs: readyAt === null ? 0 : ms - readyAt, tookMs: took || ms, buffered: false });
    v.by = step.do === 'rate' ? step.by : 1;
    if (step.do === 'swap') return { off: Math.abs(soundAt - v.at), ms, moves };
    if (step.do === 'seek') { v.at = step.to; v.seekEnd = ms + seekMs; asked = ms; moves++; readyAt = null; }
    if (step.do === 'hold') v.paused = true;
    if (step.do === 'play' && v.paused) { v.paused = false; v.startAt = ms + playMs; }
    if (ready && !v.paused && v.seekEnd <= ms && ms >= v.startAt && step.do !== 'seek') v.at += 0.1 * rate * v.by;
    soundAt += 0.1 * rate;
  }
  return null;
}
for (const [name, o, limitMs] of [
  ['a fast host', { metaMs: 100, seekMs: 100 }, 4000],
  ['2 s late with each answer', { metaMs: 2000, seekMs: 2000 }, 8000],
  ['a jump that takes much longer than the load', { metaMs: 500, seekMs: 5000 }, 16_000],
  ['a play() that takes 0.4 s', { metaMs: 1000, seekMs: 1000, playMs: 400 }, 8000],
  ['at 2x', { metaMs: 1000, seekMs: 1000, rate: 2 }, 12_000],
]) {
  const r = run(o);
  t.ok(`${name}: it takes over, nobody hears it, and after few jumps`, !!r && r.off <= 0.25 && r.ms <= limitMs && r.moves <= 3, JSON.stringify(r));
}

console.log('\n3. The numbers');
t.ok('nobody hears a step of that size', NEAR_SEC <= 0.1);
t.equal('a slow host does not send the picture minutes ahead', leadSec(60_000, false), 8);
t.equal('a video that fails is tried again, later each time, and then let go', [1, 2, 3, 4, 5, 6].map(retryAfterMs), [5000, 10_000, 20_000, 40_000, 60_000, null]);
t.ok('a sound that ran dry gets the connection for a while, and not without end', DRY_MS >= 1000 && ROOM_MS >= 5000 && DRY_TRIES <= 5);

console.log('\n3b. Leaving: does the same <video> play on, hidden?');
const H = (o) => hiddenVerdict({ ms: 100, moved: 0, paused: false, readyState: 4, ...o });
t.equal('its clock moved: it is heard', H({ moved: 0.05 }), 'runs');
t.equal('not yet: ask again', H({}), 'wait');
t.equal('it says "playing" and its clock stands: the <audio> takes over', H({ ms: CLOCK_MS }), 'still');
t.equal('the phone paused it again, also after it ran', [H({ paused: true }), H({ paused: true, moved: 1 })], ['paused', 'paused']);
t.ok('nobody waits long for that answer', CLOCK_MS <= 500);
const N = (o) => neverAgain({ ms: CLOCK_MS, moved: 0, paused: false, readyState: 4, ...o });
t.equal('a clock that stood with data in hand: not tried again. A dry buffer, or a pause: tried again', [N({}), N({ readyState: 2 }), N({ paused: true })], [true, false, false]);

console.log('\n4. By source: only the element that plays now says something');
const player = readFileSync(new URL('../components/player.tsx', import.meta.url), 'utf8');
const tag = player.slice(player.indexOf('<video\n'), player.indexOf('</InPortal>'));
t.ok('…and the <audio>\'s end too: it holds a file while the picture plays', player.includes('onEnded={() => { if (!isVideoRef.current) moveOnFromEnd(false); }}'));
for (const ev of ['onLoadedMetadata', 'onEnded', 'onPlaying', 'onError', 'onWaiting', 'onStalled', 'onSeeked', 'onProgress']) {
  const at = tag.indexOf(`${ev}={`);
  t.ok(`the <video>'s ${ev} asks isVideoRef first`, at > 0 && tag.slice(at, at + 160).includes('isVideoRef.current'));
}
t.ok('mute and unmute leave the loading picture muted', player.includes('applyMute(el);') && /const on = behind\.has\(el\) \|\|/.test(readFileSync(new URL('../components/player/mute.ts', import.meta.url), 'utf8')));
{
  const hook = readFileSync(new URL('../components/player/use-picture-return.ts', import.meta.url), 'utf8');
  const muted = hook.indexOf('setBehind(el, true);');
  t.ok('the picture that loads behind the sound is muted before it has a source', muted > 0 && muted < hook.indexOf('el.src = '));
}
t.ok('a jump is not silenced at the first look with data', readFileSync(new URL('../components/player/start-seek.ts', import.meta.url), 'utf8').includes('if (ms > 0) silence(el, true, true);'));
t.ok('only components/player/mute.ts sets `muted` in the player', !/\.muted = /.test(player + readFileSync(new URL('../components/player/start-seek.ts', import.meta.url), 'utf8') + readFileSync(new URL('../components/player/use-picture-return.ts', import.meta.url), 'utf8')));

console.log(t.fails ? `\n${t.fails} picture-return check(s) FAILED.` : '\nAll picture-return checks passed.');
process.exit(t.fails ? 1 : 0);
