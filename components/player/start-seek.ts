'use client';

import { logPlayback } from '@/lib/playback-log';
import { useApp } from '@/lib/store';
import { isWebKit } from '@/lib/util';
import { silence } from './mute';

/** The chances a new source gets to land on its start position. `seeked` is the proof. */
const SEEK_EVENTS = ['loadedmetadata', 'canplay', 'play', 'playing', 'seeked', 'pause'] as const;
/** Close enough to count as there: a seek lands on a packet, not the second. */
const LANDED_SEC = 2;
/** …for `now`: the element stood at its last place, and two seconds would be heard again. */
const NOW_SEC = 0.1;
/** `HTMLMediaElement.HAVE_METADATA`: below it a seek has no timeline to land on. */
const HAVE_METADATA = 1;
/** `HAVE_FUTURE_DATA`: there is sound to play, so a seek that is still not done may be lost. */
const HAVE_FUTURE_DATA = 3;
/** A seek with sound at hand and no `seeked` for this long is lost (a good one took 0.4 s at most
 *  in our iPhone logs). Only that time counts: a slow network has nothing to play yet. */
const LOST_MS = 3000;
const LOOK_MS = 125;
/** What one look counts at most: a hidden page looks once a second, and has its own data then. */
const COUNT_MS = 250;
/** An element that says honestly that it stands somewhere else (a host without ranges) is asked
 *  this often, and then plays from there, with a bar that says so. */
const MAX_SHORT = 3;
/** ▶ on `el` with a jump to make: does its source have to load again first? See `armStartSeek`. */
export const loadsAgainForSeek = (el: HTMLMediaElement, seek: StartSeek | null): boolean =>
  !!seek?.waits() && isWebKit() && el.readyState >= HAVE_METADATA && el.played.length === 0;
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
 * Returns false when the element can take the seek itself (it plays), or once disarmed:
 * then the caller assigns `currentTime`. **Paused, after this source played:** the element
 * seeks at once, as a picture must follow the bar, but the jump counts as done only with its
 * `seeked`; a ▶ before that makes it again. `starts` = a ▶ follows in the same press (PICK UP):
 * then nothing is seeked before it, because that is the jump an iPhone loses.
 * `target()` is the place a pending seek will go to, else null: `skipBy` counts
 * from it, because `currentTime` has not moved yet. `waits()` is true until the jump is done:
 * the element's clock is then not the listener's place, whatever it says.
 *
 * `now` makes the start seek in the caller's own task, for an element that just got its `play()`
 * and had its timeline before that (./use-sound-ready): the `play` event comes a task later, and
 * a moment of the old place would be heard. `hold`: the source loads again at once, so this one
 * makes no seek any more, and stays silent and not at its place until then.
 */
export type StartSeek = (() => void) & {
  retarget: (t: number, starts?: boolean) => boolean; target: () => number | null; waits: () => boolean; now: () => void;
  hold: () => void;
};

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
 * the first `seeking` of a <video> that it did not cause: a scrub, a chapter tap or the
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
 * **A JUMP IS DONE WHEN THE ELEMENT SAYS `seeked`, AND NOTHING IS HEARD BEFORE THAT**
 * (Chad, iPhone, 2027-01-01: PICK UP put the bar on 27:25, and the episode played from the
 * beginning). WebKit answers `currentTime` with the target for as long as it seeks, so a seek
 * that it never finishes reads as landed at once, and every check above it was fooled. In each
 * good start of our iPhone logs `seeked` comes, in the lost one it never did. So the element is
 * silent from ▶ to `seeked` (on WebKit only once its sound runs, see ./mute: there a source that
 * takes its jump at `loadedmetadata` gives no sound before it); a seek that stays open while there is sound to play is lost, and
 * `onLost` is told (the source loads again, or ▶ goes back to pause).
 *
 * **A LOST SEEK IS NEVER MADE AGAIN ON THE SAME SOURCE** (#1171, #1172). WebKit issues no seek while
 * one is open, and it drops a second one to the same place: it says `seeking` and `seeked` with the
 * real clock, 0. We made one after 2 s, took that `seeking` for the listener's, and stopped: the bar
 * said 0:00 under ❚❚, with no sound. Only a source that loads again gets there. And on a source
 * that loaded while the element was PAUSED each first seek was lost, also one made in `play` (3 of
 * 3 on that iPhone), while each of 17 made at the `loadedmetadata` of a playing element was good.
 * So there ▶ loads the source again first (`loadsAgainForSeek`).
 *
 * **`onShorter`: this source is another FILE of the item, and can be shorter** (a video and
 * its MP3, 12 s apart on Homegrown Hits 164). A switch in the last seconds of the longer
 * one would seek past the end, and the item would end under the listener's press. It plays
 * the last `BEFORE_END_SEC` instead, and the caller is told the new place. A caller that
 * answers `false` has left this source: nothing is seeked.
 */
export function armStartSeek(el: HTMLMediaElement, startAt: number, tag: 'a' | 'v', onShorter?: (t: number) => void | false, onLost?: (t: number) => void): StartSeek {
  let landed = !(startAt > 0);
  // `sent`: the element was told to go there. `soft`: it was told while paused, and its clock is
  // believed until ▶ (a bar that is moved on a paused item).
  let sent = false;
  let soft = false;
  let short = 0;
  // Whether this source has played, and whether the caller disarmed the helper.
  let played = false;
  // Since its `play` event. A `play()` made in this same task has not had one yet.
  let running = false;
  let disposed = false;
  let held = false;
  // `onLost` was told. `seeked`, `canplay` and `playing` come together, and it is one lost jump.
  let told = false;
  let watch: ReturnType<typeof setInterval> | undefined;
  const onPlay = () => { played = true; running = true; };
  const onPause = () => { running = false; };
  const onHide = () => { if (document.visibilityState === 'hidden') silence(el, false); };
  const arm = () => {
    for (const ev of SEEK_EVENTS) el.addEventListener(ev, seekToStart);
    el.addEventListener('seeking', onSeeking);
    document.addEventListener('visibilitychange', onHide);
  };
  const jumping = (on: boolean) => useApp.getState().setJumping(on);
  const done = () => {
    if (!landed) jumping(false);
    landed = true;
    sent = false;
    soft = false;
    short = 0;
    clearInterval(watch);
    watch = undefined;
    for (const ev of SEEK_EVENTS) el.removeEventListener(ev, seekToStart);
    el.removeEventListener('seeking', onSeeking);
    document.removeEventListener('visibilitychange', onHide);
    silence(el, false); // also in `dispose`: no source inherits it, or it plays silent and sats count
  };
  const there = (by = LANDED_SEC) => Math.abs(el.currentTime - startAt) < by;
  /** Looks at a seek that was sent, for as long as the element means to play. */
  const look = () => {
    let ms = 0;
    let last = performance.now();
    clearInterval(watch);
    watch = setInterval(() => {
      const now = performance.now();
      const gone = Math.min(now - last, COUNT_MS);
      last = now;
      if (!sent || el.paused || el.readyState < HAVE_FUTURE_DATA) return;
      // Sound at hand and no `seeked`: an iPhone may play the beginning now, with no `playing`.
      // Not at the first look, which can come right after the data: in Chad's logs `seeked` comes
      // 0 to 5 ms after it in each good start, and a sound that has not begun may not be muted.
      // A jump on a slow network is not here: it has no data while it is open.
      if (ms > 0) silence(el, true, true);
      ms += gone;
      if (ms >= LOST_MS) lost('open');
    }, LOOK_MS);
  };
  const lost = (why: 'open' | 'else') => {
    logPlayback('seek.lost', { el: tag, why, sk: el.seeking ? 1 : 0, at: Math.floor(el.currentTime || 0), to: Math.floor(startAt) });
    // The silence stays: whoever is told stops the element, or gives it its file again.
    clearInterval(watch);
    if (onLost) { told = true; onLost(startAt); } else done();
  };
  const send = (ev: string) => {
    sent = true;
    soft = false;
    logPlayback('seek.start', { el: tag, ev, rs: el.readyState, heard: el.played.length ? 1 : 0, len: Math.floor(el.duration || 0), from: Math.floor(el.currentTime || 0), to: Math.floor(startAt) });
    el.currentTime = startAt;
  };
  function seekToStart(e: { type: string }) {
    if (landed || held) return;
    if (e.type === 'pause') {
      // ▶ makes a seek that did not end again: a lost one is still open then.
      if (sent) { sent = false; clearInterval(watch); }
      told = false;
      jumping(false);
      return;
    }
    if (told) return;
    if (soft) {
      if (e.type === 'seeked' && there()) return done();
      if (e.type !== 'play') return;
    }
    // Paused, or no timeline yet: wait for the next event, which `play` brings.
    if (el.paused) return;
    jumping(true);
    silence(el, true);
    if (el.readyState < HAVE_METADATA) return;
    if (onShorter && Number.isFinite(el.duration) && startAt > el.duration - END_SEC) {
      const last = Math.max(0, el.duration - BEFORE_END_SEC);
      if (onShorter(last) === false) return done();
      startAt = last;
    }
    // Its clock is the target while it seeks, so only an element that does not seek can be there.
    if (!el.seeking && there(e.type === 'now' ? NOW_SEC : LANDED_SEC)) return done();
    if (sent && el.seeking) return;
    // A file on the device always has its place, so `seeked` somewhere else is a lost seek.
    if (sent && el.src.startsWith('blob:')) return lost('else');
    if (sent && ++short >= MAX_SHORT) {
      logPlayback('seek.short', { el: tag, from: Math.floor(el.currentTime || 0), to: Math.floor(startAt) });
      return done();
    }
    send(e.type);
    look();
  }
  function onSeeking() {
    if (held || told) return; // the source loads again
    if ((sent || soft) && there()) return;
    // Every control of this page goes through `retarget`. Only a <video> can have buttons that are
    // not ours, so on the <audio> this `seeking` is the element's own, and the place stands.
    if (tag === 'a') return;
    done();
  }
  if (!landed) arm();
  el.addEventListener('play', onPlay);
  el.addEventListener('pause', onPause);
  const dispose = () => {
    disposed = true;
    el.removeEventListener('play', onPlay);
    el.removeEventListener('pause', onPause);
    done();
  };
  const retarget = (t: number, starts = false) => {
    // 0 is a target too (a clip page's PLAY FULL EPISODE): refusing it sent the caller to
    // the bare assignment, and the old start won at `play` (2026-12-12, e2e:clips 7).
    if (disposed || !(t >= 0)) return false;
    // It plays at its place: the element seeks the plain way.
    if (landed && !el.paused && running) return false;
    // Only an element that stood at its place: one whose jump never ended is not moved while
    // paused, for a phone can lose that (e2e:signalwait 14). ▶ takes it there.
    const atOnce = el.paused && played && (landed || soft) && !starts;
    if (landed) { landed = false; arm(); }
    startAt = t;
    told = false;
    // The seek that is open goes there already: a second one would end it at 0 (WebKit).
    if (sent && !el.paused && el.seeking && there(NOW_SEC)) return true;
    sent = false;
    short = 0;
    soft = atOnce;
    if (atOnce) el.currentTime = t;
    // ▶ comes in this same press, and its `play` event a task later.
    else if (starts && el.paused) silence(el, true);
    // Already playing with a timeline: no `play` is coming to apply it, so apply it now.
    else if (!el.paused) {
      jumping(true);
      silence(el, true);
      if (el.readyState >= HAVE_METADATA) { send('retarget'); look(); }
    }
    return true;
  };
  // Null while the element plays with a timeline: `currentTime` is then the truth (a
  // seek made while playing reads its target at once), and a pending start that lands
  // inside the buffer may fire no `canplay`/`playing` to mark it landed (review of #931).
  const target = () => (disposed || landed || soft || (!el.paused && el.readyState >= HAVE_METADATA) ? null : startAt);
  const waits = () => !disposed && !landed && !soft;
  const hold = () => { held = true; clearInterval(watch); jumping(true); silence(el, true); };
  return Object.assign(dispose, { hold, retarget, target, waits, now: () => seekToStart({ type: 'now' }) });
}
