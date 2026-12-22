/**
 * Whether a `pause` that a media element reports came from OUTSIDE the app: another app
 * took the phone's audio, a call, headphones pulled out, ❚❚ on a picture-in-picture
 * window (docs/ui.md, "Another app takes the audio"; Chad, 2026-12-22). Such a pause goes
 * to the store. The app's own pauses, and the ones a browser makes at the end of a song
 * or around a failed load, never do: a list must go on with the screen locked.
 *
 * This file is the decision only: import-free, no timer, no element. The clock and the
 * elements are `components/player/use-outside-pause.ts`. Pinned by
 * `npm run check:outsidepause`; the wiring by `npm run e2e:outsidepause`.
 */

/** How long an unclear pause waits for the event that explains it. */
export const PAUSE_SETTLE_MS = 1_500;

/** This close to its end, an element that stops may only be ending: WebKit's engine stops
 *  first, and `ended` follows. */
export const PAUSE_NEAR_END_SEC = 1;

/** A start that the browser refused is reported as `play`, then `pause`, within this. */
export const REFUSED_START_MS = 1_000;

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: under it the element has nothing more to play. */
const HAVE_FUTURE_DATA = 3;

export interface PauseSeen {
  /** The store's `isPlaying`: false = the app, or the listener, paused it already. */
  wantsPlay: boolean;
  /** The element is the one that plays now: a <video> handed over to the <audio> is not. */
  active: boolean;
  paused: boolean;
  ended: boolean;
  /** `el.error` is set: null = no, 0 = its `error` event is still to come, else the
   *  milliseconds since that event. */
  failedMs: number | null;
  /** The live rebuffer hold paused it, and plays it again by itself. */
  held: boolean;
  /** The item waits for the signal (`signalWait`). */
  signalWait: boolean;
  hidden: boolean;
  /** Milliseconds since its last `play` event, when no `playing` came after it; else null. */
  startingMs: number | null;
  readyState: number;
  /** Seconds to its end; Infinity or NaN when it has none. */
  leftSec: number;
  /** A <video> that the phone pauses when the app leaves the screen, still on screen: the
   *  hand-over to the <audio> may be on its way (`onHide` in <Player>). */
  mayHandOver: boolean;
}

/**
 * - `own`: not from outside, or no longer paused. Nothing to do.
 * - `ending`, `unclear`: the next event decides. Ask again after `PAUSE_SETTLE_MS`.
 * - `outside`: the store must say paused.
 */
export type PauseKind = 'own' | 'ending' | 'unclear' | 'outside';

export function pauseKind(p: PauseSeen): PauseKind {
  if (!p.wantsPlay || !p.active || !p.paused || p.ended || p.held) return 'own';
  if (p.failedMs !== null) {
    // The engine of a failed load stops around its `error`, and the wait for the signal
    // has it. A failed element that is paused later was still "playing" to the phone, so
    // that pause is the phone's: another app plays while this one waits.
    return p.failedMs < PAUSE_SETTLE_MS ? 'own' : 'outside';
  }
  // The wait loads the item again and starts it; a hidden page may be refused that start,
  // and the wait then tries again on screen.
  if (p.signalWait && p.hidden && p.startingMs !== null && p.startingMs < REFUSED_START_MS) return 'own';
  if (p.leftSec < PAUSE_NEAR_END_SEC) return 'ending';
  if (p.mayHandOver || p.readyState < HAVE_FUTURE_DATA) return 'unclear';
  return 'outside';
}

/** The same question `PAUSE_SETTLE_MS` later: what still stands paused, with nothing to
 *  explain it, was paused from outside. */
export function settledKind(p: PauseSeen): 'own' | 'outside' {
  return pauseKind(p) === 'own' ? 'own' : 'outside';
}

/**
 * An element that starts while the store says paused was started by the browser: iOS after
 * an interruption, Android when the audio focus comes back. It is paused again, for only
 * the listener starts it. Except from buttons that are not the page's (`ownButtons`):
 * picture-in-picture, native fullscreen, AirPlay. WebKit's and Firefox's act on the
 * element, so that start IS the listener.
 * Chromium sends those buttons to the page's Media Session handlers, so its own start is
 * the system's there too.
 */
export function startKind(s: { wantsPlay: boolean; active: boolean; paused: boolean; ownButtons: boolean; chromium: boolean }): 'own' | 'press' | 'system' {
  if (s.wantsPlay || !s.active || s.paused) return 'own';
  return s.ownButtons && !s.chromium ? 'press' : 'system';
}
