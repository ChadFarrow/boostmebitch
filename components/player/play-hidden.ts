'use client';

import { logPlayback } from '@/lib/playback-log';
import { LEAVE_MS } from '@/lib/outside-pause';
import { CLOCK_MS, hiddenVerdict, neverAgain, type HiddenLook } from '@/lib/hidden-play';

/** This phone let a hidden <video> stand still once. For the life of the page. */
let refused = false;

/**
 * THE SAME <video> PLAYS ON, HIDDEN. iOS pauses a playing <video> when the app leaves the
 * screen, but nothing in WebKit stops the page from starting it again
 * (`MediaSessionManagerInterface::startSessionAdmission` has no test for the background; read
 * in its source). It stands at the place with its data in hand, so there is no other file, no
 * seek, and nothing to load on the return.
 *
 * Call it in the task of `visibilitychange`. Null: refused on the spot (Low Power Mode wants a
 * press for a <video>), and the caller's <audio> can still start in that same task. Else
 * `onFail` runs when the phone stops it after all, and the returned function ends the watch
 * at the return to the app.
 */
export function playHidden(el: HTMLVideoElement, wantsPlay: () => boolean, on: { runs: () => void; fail: () => void }): (() => void) | null {
  if (refused) return null;
  const began = performance.now();
  const from = el.currentTime;
  const started = el.play();
  if (el.paused) {
    started.catch(() => {});
    logPlayback('bg.play', { ran: 0, why: 'refused' });
    return null;
  }
  let ran = false;
  let ended = false;
  const look = (): HiddenLook => ({ ms: performance.now() - began, moved: Math.abs(el.currentTime - from), paused: el.paused, readyState: el.readyState });
  const end = () => {
    ended = true;
    clearTimeout(clock);
    clearTimeout(over);
    el.removeEventListener('timeupdate', ask);
    el.removeEventListener('pause', ask);
  };
  const ask = () => {
    // At its end WebKit pauses it first, and `ended` follows.
    if (el.duration - el.currentTime < 1) return;
    const l = look();
    const verdict = hiddenVerdict(l);
    if (verdict === 'wait' || (verdict === 'runs' && ran)) return;
    if (verdict === 'runs') {
      ran = true;
      // What it played since the hide is not silence.
      logPlayback('bg.play', { ran: 1, ms: Math.max(0, Math.round(l.ms - (l.moved * 1000) / el.playbackRate)) });
      on.runs();
      return;
    }
    // The clock ran and stands now: the signal rules have that. A pause is the phone's.
    if (ran && verdict === 'still') return;
    end();
    refused ||= neverAgain(l);
    if (!wantsPlay()) return; // the listener paused it, on the lock screen
    logPlayback('bg.play', { ran: 0, why: verdict, ms: Math.round(l.ms) });
    on.fail();
  };
  const clock = setTimeout(ask, CLOCK_MS + 10);
  const over = setTimeout(() => end(), LEAVE_MS);
  el.addEventListener('timeupdate', ask);
  el.addEventListener('pause', ask);
  // Not after the watch: a late refusal would move an item that is on screen again.
  started.catch(() => { if (!ended && el.paused) ask(); });
  return () => {
    // A hidden page's timer may not come: what the clock says now counts too.
    if (!ran) refused ||= neverAgain(look());
    end();
    if (el.paused && wantsPlay()) el.play().catch(() => {});
  };
}
