/**
 * The app leaves the screen while a video plays: does the SAME <video> play on? (docs/ui.md,
 * "The video itself plays on"; Chad, 2026-12-25, iPhone: "there's still the gap there".) The
 * rule only: import-free, no timer, no element. The clock is
 * `components/player/play-hidden.ts`; pinned by `check:picturereturn`.
 */

/** A <video> that was started again on the hidden page has this long to move its clock. */
export const CLOCK_MS = 400;
/** Its clock moved when it is this much further, in seconds. */
const MOVED_SEC = 0.03;

export interface HiddenLook {
  /** Since the start on the hidden page. */
  ms: number;
  /** How far it is from its place at the hide, in seconds. */
  moved: number;
  paused: boolean;
  /** `HTMLMediaElement.readyState`. */
  readyState: number;
}

/**
 * - `runs`: it is heard.
 * - `paused`: the phone stopped it again. `still`: it says it plays, and its clock stands.
 *   Either way the <audio> takes over.
 * - `wait`: ask again.
 *
 * The clock decides, not `playing` and not the promise of `play()`: WebKit queues that event
 * before it asks its own session, and settles the promise there, before a sound is made.
 */
export function hiddenVerdict(l: HiddenLook): 'runs' | 'paused' | 'still' | 'wait' {
  if (l.paused) return 'paused';
  if (l.moved > MOVED_SEC) return 'runs';
  return l.ms >= CLOCK_MS ? 'still' : 'wait';
}

/** A clock that stood with sound in the buffer: this phone does not do it, so do not lose the
 *  time again. A dry buffer says nothing about the phone. */
export function neverAgain(l: HiddenLook): boolean {
  return hiddenVerdict(l) === 'still' && l.readyState >= 3;
}
