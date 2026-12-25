/**
 * When a video is too slow for the connection, an item that also has an audio file goes to
 * that file by itself (docs/ui.md, "A video that is too slow"; Chad, 2026-12-24: "it should
 * switch to audio automatically"). The rule and its numbers only: import-free, no timer, no
 * element. The clock is `components/player/use-slow-video.ts`; pinned by `check:mainvideo`.
 *
 * MEASURED 2026-12-24, in Chrome with a slowed network, on a file with the shape of
 * Homegrown Hits 164: 6.2 Mbit/s, its index (5.8 MB here, 4.6 MB there) at the END, so no
 * frame can come before the whole index did.
 *
 *   network    first frame   stops
 *   25 Mbit/s     2.4 s      none
 *   15 Mbit/s     3.6 s      none
 *   10 Mbit/s     5.2 s      none
 *    7 Mbit/s     7.2 s      none        the slowest that can carry it
 *    6 Mbit/s     8.3 s      2 in 37 s
 *    4 Mbit/s    12.4 s      4 in 12 s
 *    2 Mbit/s    24.5 s      at once
 */

/** Waiting, in one minute, that a picture may cost. Every connection that can carry the
 *  file starts within it, and none that needs longer plays it without stops. */
export const SLOW_WAIT_MS = 8_000;
/** Or this many stops in one minute, however short: again and again, not once. */
export const SLOW_STOPS = 3;
const WINDOW_MS = 60_000;

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: below it the element cannot play on. */
const HAVE_FUTURE_DATA = 3;
/** A clock that moves further than this between two looks was moved, it did not play. */
const STEP_SEC = 4;

export interface Tick {
  /** Since the last look. */
  ms: number;
  nowMs: number;
  /** `currentTime`, `readyState` and `seeking` of the element. */
  clock: number;
  ready: number;
  seeking: boolean;
}

/**
 * One picture, looked at while the listener wants it to play. **Only a wait for DATA
 * counts**: a file whose first minutes are silent plays, and its clock says so. A jump by
 * the listener starts the count again, because each one costs a wait of its own; the jump
 * to the saved place, before anything played, does not.
 */
export class SlowPicture {
  private waits: { at: number; ms: number }[] = [];
  private stops: number[] = [];
  private clock = -1;
  private seeking = false;
  private played = false;
  private going = false;

  tick(t: Tick): 'wait' | 'stops' | null {
    if (this.played && t.seeking && (!this.seeking || t.clock !== this.clock)) {
      this.waits = [];
      this.stops = [];
      this.going = false;
    }
    const step = this.clock < 0 ? 0 : t.clock - this.clock;
    this.clock = t.clock;
    this.seeking = t.seeking;
    if (!t.seeking && step > 0 && step < STEP_SEC) {
      this.played = true;
      this.going = true;
    } else if (t.ready < HAVE_FUTURE_DATA) {
      if (this.going) this.stops.push(t.nowMs);
      this.going = false;
      this.waits.push({ at: t.nowMs, ms: t.ms });
    }
    const since = t.nowMs - WINDOW_MS;
    this.waits = this.waits.filter((w) => w.at > since);
    this.stops = this.stops.filter((at) => at > since);
    if (this.stops.length >= SLOW_STOPS) return 'stops';
    return this.waits.reduce((sum, w) => sum + w.ms, 0) >= SLOW_WAIT_MS ? 'wait' : null;
  }
}

/** The browser's data saver (Chrome on Android; no WebKit has the property). */
export function dataSaverOn(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}
