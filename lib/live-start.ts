/**
 * How far behind the live edge a live HLS stream STARTS, and how much it
 * buffers before it plays on after a stall (Chad, 2026-12-05: "build A and B
 * for the live streams").
 *
 * **WHAT WAS MEASURED.** A 20-minute monitor of a Nostr broadcast (Stream Road,
 * 720p at 3.2 Mbit/s, 8.3 s segments, a 2 h sliding window) on 2026-12-05:
 * during live music the playlist stopped moving for 12-33 s, nine times in
 * eleven minutes, and single connections read slower than the stream. hls.js
 * at `liveSyncDurationCount: 4` sat 40 s behind there and rode every one of
 * those pauses. But four SEGMENTS is a different distance on every stream:
 * zap.stream cuts 2 s segments, so the same setting started 8 s behind, with
 * 8 s to ride out a pause before the listener hears it. So the start is set in
 * SECONDS, with four segments as the floor so a long-segment stream never
 * starts closer than it did.
 *
 * **THE CAP IS FOR THE TAIL, NOT FOR CORRECTNESS.** hls.js already clamps its
 * start inside the playlist, but a start two segments from the OLDEST one is
 * a start the next playlist reload deletes: a slow first fetch and the play
 * head is out of the window. zap.stream lists only 34 s, so its start keeps
 * `LIVE_TAIL_MARGIN_SEC` (or three segments) of window behind it.
 *
 * **…BUT THE CAP ONLY LIMITS HOW MUCH DEEPER THAN BEFORE.** A first version
 * let it pull a small window's start CLOSER than the four segments it had:
 * firewisp's 12 s window went from 8 s to 6 s, mirabusiness's 36 s window
 * (6 s segments) from 24 s to 18 s. Those starts had run for months, so the
 * old one (`LIVE_START_SEGMENTS` target durations, inside the window less a
 * segment) is the floor, and four segments is already more than the HLS
 * spec's minimum of three (RFC 8216 §6.3.3).
 *
 * Import-free on purpose: `npm run check:livestart` loads it under
 * `--experimental-strip-types` and checks the same functions `<Player>` runs.
 * The rest of the reasoning: docs/ui.md, "Start depth and the rebuffer hold".
 */

/** The start the measurement asked for, in seconds behind the live edge. */
export const LIVE_START_SEC = 30;
/** …but never fewer segments than hls.js was given before this (`liveSyncDurationCount: 4`). */
export const LIVE_START_SEGMENTS = 4;
/** Window kept BEHIND the start, so the oldest segments can drop off safely. */
export const LIVE_TAIL_MARGIN_SEC = 10;
/** …or this many segments, if that is more. */
export const LIVE_TAIL_MARGIN_SEGMENTS = 3;

/**
 * Seconds behind the live edge to start.
 *
 * `windowSec` is what the playlist lists (hls.js `totalduration`, or the
 * `seekable` range of a native element). `targetDurationSec` is the playlist's
 * `EXT-X-TARGETDURATION`; pass 0 where it is unknown (a native element does
 * not expose it), which drops both segment terms.
 *
 * A window that is not a positive number answers the plain want: the caller
 * has no window to stay inside, and hls.js clamps to the playlist anyway.
 */
export function liveStartDepth(windowSec: number, targetDurationSec: number): number {
  const td = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? targetDurationSec : 0;
  const want = Math.max(LIVE_START_SEC, LIVE_START_SEGMENTS * td);
  if (!Number.isFinite(windowSec) || windowSec <= 0) return want;
  const cap = windowSec - Math.max(LIVE_TAIL_MARGIN_SEC, LIVE_TAIL_MARGIN_SEGMENTS * td);
  const before = Math.min(LIVE_START_SEGMENTS * td, Math.max(0, windowSec - td));
  return Math.max(before, Math.min(want, cap), 0);
}

/**
 * The depth the player keeps for one source, as the playlist is read again
 * and again: the first answer, then only a DEEPER one, and only by more than
 * a segment. A window that wobbles by a segment on every reload would otherwise
 * move the target with it; a broadcast that just started, whose window is
 * still growing, is what may deepen it. `prev` 0 means nothing kept yet.
 */
export function latchLiveDepth(prev: number, windowSec: number, targetDurationSec: number): number {
  const depth = liveStartDepth(windowSec, targetDurationSec);
  const td = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? targetDurationSec : 0;
  return prev > 0 && depth <= prev + Math.max(1, td) ? prev : depth;
}

/** B: the buffer a stalled live stream waits for before it plays on. */
export const LIVE_REBUFFER_SEC = 10;
/** …and the longest it waits for it. Then it plays whatever it has. */
export const LIVE_HOLD_MAX_MS = 15_000;
/** Below this a hold buys nothing an ordinary rebuffer does not. */
export const LIVE_HOLD_MIN_SEC = 2;

/**
 * Seconds of audio to have in hand before a stalled live stream plays on —
 * 0 means do not hold.
 *
 * WHY HOLD AT ALL. The browser plays on as soon as it has the next frame, so a
 * connection slower than the stream plays one segment, runs dry, plays one
 * more: many short dropouts. Holding until ~10 s is buffered turns those into
 * one longer pause, which is what Chad asked for ("pause it ... and then just
 * maybe have some kind of thing letting people know that it's behind").
 *
 * WHY IT IS CAPPED BY THE DEPTH. Nothing can be buffered past the live edge,
 * so the most a stall can ever have ahead of it is about the depth the stream
 * plays behind, less a segment or two the playlist has not listed yet. A goal
 * above that is a hold that runs to `LIVE_HOLD_MAX_MS` every time.
 */
export function liveRebufferGoal(depthSec: number, targetDurationSec: number): number {
  const td = Number.isFinite(targetDurationSec) && targetDurationSec > 0 ? targetDurationSec : 0;
  if (!Number.isFinite(depthSec) || depthSec <= 0) return 0;
  const goal = Math.min(LIVE_REBUFFER_SEC, depthSec - 2 * td);
  return goal >= LIVE_HOLD_MIN_SEC ? goal : 0;
}

/**
 * A `waiting` with less than this ahead starts a hold. More than this ahead is
 * not the network: the element waits on a decode or a seek, and a hold would
 * only add a pause.
 */
export const LIVE_HOLD_START_SEC = 1;
/**
 * After a hold that ran to its ceiling, the play head must move this far before
 * another hold may start: a stream that sends nothing would cycle every 15 s.
 */
export const LIVE_HOLD_REARM_SEC = 1;
/** Holes this small between buffered ranges count as no hole (hls.js steps them). */
export const LIVE_HOLE_SEC = 0.5;

/** The `TimeRanges` shape, so this file stays import-free. */
export interface Ranges {
  readonly length: number;
  start(i: number): number;
  end(i: number): number;
}

/**
 * Seconds buffered ahead of `pos`, across holes of `LIVE_HOLE_SEC` or less —
 * or `null` when `pos` is not in (or just before) a buffered range.
 *
 * WHY NOT `playableAhead`. That one stops at the end of the range holding the
 * play head, which is right for the art gate. hls.js appends live segments
 * with hairline holes between them (AAC priming, rounded timestamps), so the
 * range under the play head can end a tenth of a second ahead while ten
 * seconds sit behind the hole. A hold measuring the one range would never see
 * its goal and would run to `LIVE_HOLD_MAX_MS` on every stall.
 */
export function liveBufferAhead(b: Ranges, pos: number): number | null {
  let end: number | null = null;
  for (let i = 0; i < b.length; i++) {
    const s = b.start(i);
    const e = b.end(i);
    if (end === null) {
      if (pos >= s - LIVE_HOLE_SEC && pos <= e) end = e;
    } else if (s - end <= LIVE_HOLE_SEC) {
      end = Math.max(end, e);
    } else {
      break;
    }
  }
  return end === null ? null : Math.max(0, end - pos);
}

/**
 * Whether the play head sits in a GAP: nothing buffered under it, and
 * something buffered after it. hls.js's gap controller steps a gap only on an
 * element that plays, so a hold must not sit on one. Nothing buffered after it
 * either is the other case — hls.js moved the play head back into a window
 * that slid past it, and is loading there — and that one is worth holding for.
 */
export function liveInGap(b: Ranges, pos: number): boolean {
  if (liveBufferAhead(b, pos) !== null) return false;
  for (let i = 0; i < b.length; i++) if (b.start(i) > pos) return true;
  return false;
}

/** Whether a hold is over: the goal is in hand, or it has waited long enough. */
export function liveHoldDone(aheadSec: number | null, goalSec: number, heldMs: number): boolean {
  return (aheadSec ?? 0) >= goalSec || heldMs >= LIVE_HOLD_MAX_MS;
}

/**
 * Whether a live HLS stream goes to hls.js even where the browser has its own
 * HLS player: desktop Chromium only — Chrome, Edge, Brave, Opera (Chad,
 * 2026-12-05: "yes, move Chrome to the Firefox player too").
 *
 * WHY. Chrome's own HLS player gives a live stream an EMPTY `seekable`, so
 * neither the start depth nor the rebuffer hold above can reach it: on
 * zap.stream it started about 6 s behind the edge (measured 2026-12-05).
 * hls.js is the player Firefox already runs, on the <video>.
 *
 * NOT ON ANDROID. hls.js plays on the <video>, and Chromium suspends a hidden
 * <video> with sound on Android (a locked screen, another app) unless the
 * listener resumes it from the notification; the native <audio> keeps
 * playing. Neither was measured in the app, and a live show that stops when
 * the phone locks is worse than one that starts close to the edge.
 * NOT ON APPLE WEBKIT (every iPhone and iPad browser, desktop Safari): the
 * native player stays, with the start depth's seek back.
 *
 * By user agent, because the question is WHOSE native player this is, and no
 * feature test tells Chrome's from Safari's before a stream has played.
 * `appleMobile` is `backgroundPausesVideo()` (iPadOS says "Macintosh").
 * "HeadlessChrome" matches on purpose: the e2e scripts drive the route a
 * desktop Chrome takes.
 */
export function liveHlsPrefersHlsJs(userAgent: string, appleMobile: boolean, hasMediaSource: boolean): boolean {
  if (appleMobile || !hasMediaSource) return false;
  if (/\bAndroid\b/i.test(userAgent)) return false;
  return /Chrome\/\d/.test(userAgent);
}
