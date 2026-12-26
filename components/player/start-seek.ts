'use client';

import { logPlayback } from '@/lib/playback-log';

/** The chances a new source gets to land on its start position. */
const SEEK_EVENTS = ['loadedmetadata', 'canplay', 'play', 'playing'] as const;
/** Close enough to count as there: a seek lands on a packet, not the second. */
const LANDED_SEC = 2;
/** …for `now`: the element stood at its last place, and two seconds would be heard again. */
const NOW_SEC = 0.1;
/** `HTMLMediaElement.HAVE_METADATA`: below it a seek has no timeline to land on. */
const HAVE_METADATA = 1;
/** A place this close to the end of the file is not a place in it: the seek would only fire
 *  `ended`. The item then goes on this long before the end instead. */
export const END_SEC = 1;
const BEFORE_END_SEC = 5;

/**
 * The disarm function, plus `retarget`: a seek ASKED FOR while this source cannot
 * take one (a chapter ⏮/⏭, the seek bar, ±15/30, the lock screen, `requestSeek`)
 * moves the target instead of assigning `currentTime` on a paused element.
 *
 * Two cases, one rule: the place lands the iPhone-safe way, at `play`.
 * - The start is still pending. Chrome takes an assignment on an element with no
 *   metadata yet as a default start and fires no `seeking`, so this helper never
 *   learned of it and put the element back at the OLD start once it played: a clip
 *   played after a reload started at the saved place, 31 s from its start (measured
 *   2026-12-12, e2e:clips).
 * - The start has landed, or there never was one (`startAt` 0), but the element is
 *   PAUSED and this source has not played yet (iOS loads no media until play, so
 *   there is nothing to seek in). An iPhone loses that assignment (the header below): after a reopen, ⏭ chapter on the paused episode
 *   moved the bar to 34:26 and ▶ started the sound at 0:00 (Chad, iPhone, beta,
 *   2026-12-15). `retarget` arms the helper again with the new target.
 *
 * Returns false when the element can take the seek itself (it plays, or this source
 * played before), or once disarmed: then the caller assigns `currentTime`.
 * `target()` is the place a pending seek will go to, else null: `skipBy` counts
 * from it, because `currentTime` has not moved yet.
 *
 * `now` makes the start seek in the caller's own task, for an element that just got its `play()`
 * and had its timeline before that (./use-sound-ready): the `play` event comes a task later, and
 * a moment of the old place would be heard.
 */
export type StartSeek = (() => void) & { retarget: (t: number) => boolean; target: () => number | null; now: () => void };

/**
 * Put a NEW source at its start position — once it PLAYS, never before — and
 * check again until it has. `<Player>`'s audio AND video branches both call
 * this, once per source; the return value disarms it, and each branch's
 * effect cleanup calls it.
 *
 * **NEVER SEEK A PAUSED ELEMENT HERE — the iPhone loses that seek, and then
 * LIES about it.** Measured on 2026-11-20 (iPhone 11, iOS 27.2.1, Safari):
 * after a reopen the episode came back paused at its saved 1:40, the player
 * seeked it at `loadedmetadata` (readyState 1, nothing buffered — iOS loads no
 * media data until play), and WebKit never finished that seek: no `seeked`,
 * `currentTime` read 100 at every event after it, ▶ played the SOUND from
 * 0:00, `playing` never fired, and the bar sat at 1:40. Its playback log:
 *   m.loadedmetadata el=a rs=1 ct=0 paused=1
 *   seek.start el=a ev=loadedmetadata from=0 to=100
 *   m.play el=a rs=1 ct=100 paused=0
 *   m.canplay el=a rs=3 ct=100 paused=0      (no m.seeked, no m.playing)
 * Because the element reports the target, no check that reads `currentTime`
 * can see the failure afterwards — a first version of this helper re-checked
 * at `canplay`, read 100, and called it landed. The fix is to not cause it: a
 * restart, a cue and a revealed queue head all attach their source PAUSED,
 * and the seek now waits for `play`. A seek made while the element plays is
 * what #485 verified on that iPhone (AUDIO → VIDEO mid-episode).
 *
 * **ONE SEEK IS NOT ENOUGH EITHER.** Safari can accept an assignment and still
 * start at 0:00 (#485), so while the element plays the start is re-checked at
 * `loadedmetadata`, `canplay`, `play` and `playing` — whichever come — and
 * re-applied while it is short. It stops for good once it has landed, after
 * `playing` (the last chance before the listener hears the wrong place), or at
 * the first `seeking` it did not cause: a scrub, a chapter tap or the
 * lost-buffer restore is somebody else's instruction, and wins — including one
 * made while the episode sits paused waiting for ▶. `startAt <= 0` (a fresh
 * play, a live item) arms nothing.
 *
 * The audio branch kept a single `{ once: true }` seek at `loadedmetadata`
 * until 2026-11-20 and the video branch had the re-checks; the two had
 * drifted, and this is the one copy. Each seek it makes writes a `seek.start`
 * line to the playback log — the event, where the element was (`from`) and
 * where it was sent (`to`), in whole seconds — the one witness a phone-only
 * fault leaves in a bug report.
 *
 * **`onShorter`: this source is another FILE of the item, and can be shorter** (a video and
 * its MP3, 12 s apart on Homegrown Hits 164). A switch in the last seconds of the longer
 * one would seek past the end, and the item would end under the listener's press. It plays
 * the last `BEFORE_END_SEC` instead, and the caller is told the new place. A caller that
 * answers `false` has left this source: nothing is seeked.
 */
export function armStartSeek(el: HTMLMediaElement, startAt: number, tag: 'a' | 'v', onShorter?: (t: number) => void | false): StartSeek {
  let landed = !(startAt > 0);
  let ours = false;
  // Whether this source has played, and whether the caller disarmed the helper.
  let played = false;
  let disposed = false;
  const onPlay = () => { played = true; };
  const arm = () => {
    for (const ev of SEEK_EVENTS) el.addEventListener(ev, seekToStart);
    el.addEventListener('seeking', onSeeking);
  };
  const done = () => {
    landed = true;
    for (const ev of SEEK_EVENTS) el.removeEventListener(ev, seekToStart);
    el.removeEventListener('seeking', onSeeking);
  };
  function seekToStart(e: { type: string }) {
    if (landed) return;
    // Paused, or no timeline yet: wait for the next event, which `play` brings.
    if (el.paused || el.readyState < HAVE_METADATA) return;
    if (onShorter && Number.isFinite(el.duration) && startAt > el.duration - END_SEC) {
      const last = Math.max(0, el.duration - BEFORE_END_SEC);
      if (onShorter(last) === false) return done();
      startAt = last;
    }
    if (Math.abs(el.currentTime - startAt) < (e.type === 'now' ? NOW_SEC : LANDED_SEC)) return done();
    ours = true;
    logPlayback('seek.start', { el: tag, ev: e.type, from: Math.floor(el.currentTime || 0), to: Math.floor(startAt) });
    el.currentTime = startAt;
    if (e.type === 'playing') done();
  }
  function onSeeking() {
    if (ours) { ours = false; return; }
    done();
  }
  if (!landed) arm();
  el.addEventListener('play', onPlay);
  const dispose = () => {
    disposed = true;
    el.removeEventListener('play', onPlay);
    done();
  };
  const retarget = (t: number) => {
    // 0 is a target too (a clip page's PLAY FULL EPISODE): refusing it sent the caller to
    // the bare assignment, and the old start won at `play` (2026-12-12, e2e:clips 7).
    if (disposed || !(t >= 0)) return false;
    if (landed) {
      // Playing, or paused after it played: the element seeks the plain way. Not a
      // `readyState` test: Chrome drops below HAVE_FUTURE_DATA after every paused
      // seek, and a second press then waited for ▶ (e2e:prevepisode 4, 2026-12-15).
      if (!el.paused || played) return false;
      landed = false;
      ours = false;
      arm();
    }
    startAt = t;
    // Already playing with a timeline: no `play` is coming to apply it, so apply it now.
    if (!el.paused && el.readyState >= HAVE_METADATA) {
      ours = true;
      el.currentTime = t;
    }
    return true;
  };
  // Null while the element plays with a timeline: `currentTime` is then the truth (a
  // seek made while playing reads its target at once), and a pending start that lands
  // inside the buffer may fire no `canplay`/`playing` to mark it landed (review of #931).
  const target = () => (disposed || landed || (!el.paused && el.readyState >= HAVE_METADATA) ? null : startAt);
  return Object.assign(dispose, { retarget, target, now: () => seekToStart({ type: 'now' }) });
}
