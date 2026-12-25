/**
 * Coming back to the app while a video item plays as sound: when does the picture take over?
 * (docs/ui.md, "The picture loads behind the sound"; Chad, 2026-12-24, iPhone: "when I open
 * the app back up, it takes a minute to pick back up".) The rule and its numbers only:
 * import-free, no timer, no element. The clock is `components/player/use-picture-return.ts`;
 * pinned by `check:picturereturn`.
 *
 * The sound plays on. The video runs muted behind it, is brought to the same second, and
 * takes over only there, so the listener hears no gap, no jump and no repeat.
 */

/** This near to the sound, nobody hears the change. */
export const NEAR_SEC = 0.08;
/** A video that does not get that near: after this long it may take over from further off. */
const LOOSER: readonly (readonly [ms: number, sec: number])[] = [[8_000, 1], [3_000, 0.25]];
/** Further behind than this it is moved, not played faster. */
const JUMP_SEC = 1.2;
/** Further ahead than this it stands still until the sound is there. */
export const HOLD_SEC = 0.3;
/** Further ahead than this the listener went back in the item: move it. */
const FAR_AHEAD_SEC = 12;
/** How early a standing video starts: `play()` takes a moment. */
const START_SEC = 0.05;
const FASTER = 1.5;
const SLOWER = 0.75;
/** A move inside the buffer costs about this much. */
const LEAD_BUFFERED_SEC = 0.3;
const LEAD_MAX_SEC = 8;
/** With less than this left of the video, the sound plays the item out. */
const LEFT_SEC = 5;

export interface Look {
  /** Where the sound is, and whether it is heard now. */
  soundAt: number;
  sounds: boolean;
  /** The video: `currentTime`, `duration`, `paused`, and `seeking`. */
  at: number;
  duration: number;
  paused: boolean;
  seeking: boolean;
  /** It has its timeline (`HAVE_METADATA`), and it can play on (`HAVE_FUTURE_DATA`). */
  timeline: boolean;
  ready: boolean;
  /** How long it has been ready without a break. */
  readyMs: number;
  /** What its last load or move cost, in ms, and whether the place ahead is in its buffer. */
  tookMs: number;
  buffered: boolean;
}

export type Step =
  | { do: 'wait' | 'hold' | 'play' | 'swap' | 'end' }
  | { do: 'seek'; to: number }
  | { do: 'rate'; by: number };

/** How far ahead of the sound a move aims, so that the video arrives as the sound does. */
export function leadSec(tookMs: number, buffered: boolean): number {
  return buffered ? LEAD_BUFFERED_SEC : Math.min(LEAD_MAX_SEC, tookMs / 1000 + 0.5);
}

export function returnStep(l: Look): Step {
  // `play()` first: an iPhone loads nothing for a paused element, and loses a seek on it.
  if (!l.timeline) return { do: l.paused ? 'play' : 'wait' };
  if (Number.isFinite(l.duration) && l.soundAt > l.duration - LEFT_SEC) return { do: 'end' };
  if (l.seeking) return { do: l.paused ? 'play' : 'wait' };
  const behind = l.soundAt - l.at;
  if (behind > JUMP_SEC || behind < -FAR_AHEAD_SEC) {
    if (l.paused) return { do: 'play' };
    const to = l.soundAt + (l.sounds ? leadSec(l.tookMs, l.buffered) : 0);
    return Number.isFinite(l.duration) && to > l.duration - 1 ? { do: 'end' } : { do: 'seek', to };
  }
  if (!l.ready) return { do: l.paused ? 'play' : 'wait' };
  // The sound itself waits for data: the picture is the better one now. Not one that stands
  // ahead: the listener would lose seconds, or a press on -15 (review of #1046).
  if (!l.sounds && behind >= -HOLD_SEC) return { do: l.paused ? 'play' : 'swap' };
  if (l.paused) return { do: behind >= -START_SEC ? 'play' : 'wait' };
  const off = Math.abs(behind);
  if (off <= NEAR_SEC || off <= (LOOSER.find(([ms]) => l.readyMs >= ms)?.[1] ?? 0)) return { do: 'swap' };
  if (behind < -HOLD_SEC) return { do: 'hold' };
  return { do: 'rate', by: behind > 0 ? FASTER : SLOWER };
}

/** A video that did not load is tried again after this long; null: it is let go. */
export function retryAfterMs(tries: number): number | null {
  return [5_000, 10_000, 20_000, 40_000, 60_000][tries - 1] ?? null;
}
/** The sound ran dry for this long while the video loaded: the video makes room, for a while. */
export const DRY_MS = 1_500;
export const ROOM_MS = 10_000;
/** …and after so many times this connection cannot carry both: each try costs the listener data. */
export const DRY_TRIES = 3;
