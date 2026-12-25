/**
 * A song or an episode that lost the signal WAITS a little, then plays on from the
 * same place by itself (docs/ui.md, "A lost signal waits, then goes on"; Chad,
 * 2026-12-22: "Wait a little but don't let it stop the app from working").
 *
 * This file is the decisions only: import-free, no timer, no element. The clock and
 * the element are `components/player/use-signal-wait.ts`. Pinned by
 * `npm run check:signalwait`; the wiring by `npm run e2e:signalwait`.
 */

/** How long a player waits for the signal. ONE number, the same in StableKraft. */
export const SIGNAL_WAIT_MS = 45_000;

/** No sound, no data and no new bytes for this long is more than ordinary buffering. */
export const SIGNAL_QUIET_MS = 4_000;

/** Two tries are never closer than this, whatever asks for one. */
export const SIGNAL_TRY_GAP_MS = 2_000;

/** A load gets this long to bring bytes before the element is loaded again, and twice
 *  this after the first: a slow host must not be cut off at the same second each time. */
export const SIGNAL_RELOAD_GAP_MS = 8_000;

/**
 * Whether ▶ goes on with the load that runs already, instead of starting it over. The app
 * opens with its last item in the bar and the browser asks the host for it at once; on a
 * weak signal the answer takes seconds, the element says `stalled`, and a press then threw
 * that request away (measured: 13 s to the sound in place of 9). Only the first load of a
 * source, and only as long as any load gets (`SIGNAL_RELOAD_GAP_MS`): an older one may
 * hang on a connection that is gone.
 */
export function keepsFirstLoad(s: { played: boolean; failed: boolean; sinceLoadMs: number }): boolean {
  return !s.played && !s.failed && s.sinceLoadMs >= 0 && s.sinceLoadMs < SIGNAL_RELOAD_GAP_MS;
}

/** The pauses between tries. A weak connection is the reason for the wait, so
 *  asking it for more, faster, is the one thing that must not happen. */
const TRY_DELAYS_MS = [2_000, 3_000, 5_000, 7_000, 9_000];

/** The pause before try number `n` (from 0). */
export function nextTryDelayMs(n: number): number {
  return TRY_DELAYS_MS[Math.min(n, TRY_DELAYS_MS.length - 1)];
}

/** By the wall clock: a phone can freeze the page in the middle of a wait, and a
 *  wait that ended while the page slept does not go on when it wakes. */
export function waitIsOver(startedMs: number, nowMs: number): boolean {
  return nowMs - startedMs >= SIGNAL_WAIT_MS;
}

/**
 * Whether a media error may be the signal's. 2 is the network. 4 is "refused", which a
 * browser also says about a file it could not reach, so our server is asked before
 * anything is called dead. 3 is a file that does not decode. HLS keeps its own retries,
 * and a downloaded file needs no signal.
 */
export function errorMayBeSignal(code: number | undefined, src: { hls: boolean; local: boolean }): boolean {
  return (code === 2 || code === 4) && !src.hls && !src.local;
}

/** A new wait this soon after the last one ended, with this little played between them,
 *  is the last one going on. */
const SAME_WAIT_MS = 10_000;
const SAME_WAIT_SEC = 5;

/**
 * Whether a wait that starts now goes on from the last one, on ITS clock. A file that
 * breaks at the same second each time gives half a second of sound per load, which ends
 * a wait: with a fresh 45 s each time it would never stop. Not when a question of the
 * last wait got no answer (`lost`): that signal comes and goes, and a second loss gets
 * its own 45 s.
 */
export function continuesWait(s: { sinceEndMs: number; playedSec: number; lost: boolean }): boolean {
  return !s.lost && s.sinceEndMs < SAME_WAIT_MS && Math.abs(s.playedSec) < SAME_WAIT_SEC;
}

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: below it the element cannot play on. */
const HAVE_FUTURE_DATA = 3;

/** An element that wants to play, holds nothing to play, and got nothing for
 *  `quietMs`. Measured, never read off `waiting`/`stalled`: a wedged element may
 *  send neither, and a healthy one sends both. */
export function wentQuiet(el: { readyState: number; paused: boolean; quietMs: number }): boolean {
  return !el.paused && el.readyState < HAVE_FUTURE_DATA && el.quietMs >= SIGNAL_QUIET_MS;
}

/**
 * What our server answered about the file: nothing (no signal, or a captive portal),
 * 404/410, a good status, or anything else (a 403, a 5xx, a host it cannot reach).
 * `navigator.onLine` is not asked: it stays true on a cell connection that carries
 * nothing.
 */
export type ProbeAnswer = 'none' | 'gone' | 'alive' | 'other';

/**
 * What to do with an answer.
 *
 * - `wait`: leave the element alone and ask again later.
 * - `reload`: the network is there and the element will not go on by itself.
 * - `dead`: the FILE is the fault, so it is handled at once, as it was before the wait.
 *
 * A refusal (4) is a verdict on the file only for an item that never played here, and
 * when the host says the file is there, only after a second refusal: a request that
 * failed in the second before the signal came back looks the same as a dead file.
 */
export function afterProbe(s: {
  answer: ProbeAnswer;
  /** The element's error since the last load, or null when it only went quiet. */
  code: number | null;
  /** This item already gave sound since it became the current one. */
  played: boolean;
  /** This wait already loaded the element again after an answer. */
  reloaded: boolean;
  /** A question of this wait got no answer: the signal WAS gone. */
  lost: boolean;
  /** Bytes arrived within `SIGNAL_QUIET_MS`. */
  bytesRecently: boolean;
  sinceReloadMs: number;
}): 'wait' | 'reload' | 'dead' {
  if (s.answer === 'none') return 'wait';
  if (s.code === null) {
    // A file whose head is still coming in shows no sign of life (Chrome reports bytes
    // per 32 KB). With the signal there all the time, a new load only starts it over.
    if (!s.played && !s.lost && s.answer !== 'gone') return 'wait';
    const gapMs = SIGNAL_RELOAD_GAP_MS * (s.reloaded ? 2 : 1);
    return s.bytesRecently || s.sinceReloadMs < gapMs ? 'wait' : 'reload';
  }
  if (s.answer === 'gone') return 'dead';
  if (s.code === 4 && !s.played && (s.answer === 'other' || s.reloaded)) return 'dead';
  return 'reload';
}

/** `online` and a return to the screen are only hints to ask now, and only once. */
export function hintMayTry(s: { inFlight: boolean; sinceTryMs: number }): boolean {
  return !s.inFlight && s.sinceTryMs >= SIGNAL_TRY_GAP_MS;
}

/** A seek lands on a packet, not on the second (`LANDED_SEC` of start-seek.ts). */
const LANDED_SEC = 2;

/**
 * Whether the element's clock must NOT be written over the listener's place. An element
 * that loads again reads 0 until its start seek lands. Written, that 0 is the place the
 * NEXT load starts from, moves a money window (`valueTimeSplit`) and leaves a clip.
 */
export function holdsPosition(elementSec: number, placeSec: number, live: boolean): boolean {
  return !live && elementSec < placeSec - LANDED_SEC;
}

/** Seconds of sound that end a wait, at the place and away from it. */
const PLAYED_ON_SEC = 0.4;
const PLAYED_ELSEWHERE_SEC = 3;

/**
 * Whether the item plays again: sound at its place, or longer sound anywhere (a host
 * that refuses ranges starts at 0:00, and stopping that at 45 s would stop audio the
 * listener hears).
 */
export function playedOn(soundSec: number, elementSec: number, placeSec: number, live: boolean): boolean {
  return soundSec >= (holdsPosition(elementSec, placeSec, live) ? PLAYED_ELSEWHERE_SEC : PLAYED_ON_SEC);
}
