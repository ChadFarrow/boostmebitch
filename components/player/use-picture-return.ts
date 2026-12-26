'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { useApp } from '@/lib/store';
import { playableAhead } from '@/lib/util';
import { logPlayback } from '@/lib/playback-log';
import { DRY_MS, DRY_TRIES, HOLD_SEC, ROOM_MS, leadSec, retryAfterMs, returnStep } from '@/lib/picture-return';
import { armStartSeek, type StartSeek } from './start-seek';

interface Args {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  /** The item and its video, while the picture is on its way back. Null: nothing to do. */
  key: string | null;
  /** What to load: that video, or the download that the sound plays from. */
  src: () => string;
  /** The item has an audio file beside the video. */
  hasSound: boolean;
  /** Where the sound is. */
  place: () => number;
  /** The place, when the video is shorter than the sound (`armStartSeek`). */
  onShorter?: (t: number) => void;
  /** The picture is at the sound's place and is heard: make it the element that plays. */
  onTake: (seek: StartSeek) => void;
  /** It will not come back by itself: the browser refused it, it does not load, or the sound
   *  ran dry each time beside it. */
  onStop: (why: 'refused' | 'error' | 'dry') => void;
}

const TICK_MS = 100;
/** The sound's clock may stand this long between two looks and still run. */
const STILL_MS = 350;
/** After the end of the video, the sound must go back at least to here for a new try. */
const PAST_SEC = 15;

/**
 * THE PICTURE LOADS BEHIND THE SOUND. On the return to the app the <audio> plays on, and the
 * <video> starts MUTED beside it, is brought to the same second (lib/picture-return.ts) and
 * takes over there. Until then the <audio> is the active element: it alone writes the place,
 * and so the streamed sats count each second once.
 *
 * - **Muted, because of iOS.** WebKit pauses every other element when one that can make sound
 *   starts (`ConcurrentPlaybackNotPermitted`, `MediaSessionManagerIOS.mm`); a muted <video>
 *   is of the type that may play beside it. Read in WebKit's source, not proven on a phone.
 * - **An unmute can be refused**: WebKit then pauses the element on the spot. The <audio> is
 *   still playing at that moment, so it simply goes on.
 * - The caller drops it on a hide, a press on Audio and another item, by `key`.
 */
export function usePictureReturn(args: Args) {
  const a = useRef(args);
  a.current = args;
  const { key } = args;

  useEffect(() => {
    const el = args.video.current;
    const sound = args.audio.current;
    if (!key || !el || !sound) return;
    const began = performance.now();
    let seek: StartSeek | null = null;
    let taken = false;
    let tries = 0;
    let dry = 0;
    let moves = 0;
    let quiet = 0;
    /** When it was asked to load or to move, and what the last one cost. */
    let askedAt: number | null = null;
    let tookMs = 0;
    let readyAt: number | null = null;
    let againAt: number | null = null;
    /** The sound went past the video's end: only a jump back brings the picture. */
    let past: number | null = null;
    let clock = -1;
    let movedAt = began;
    let ran = false;
    let last = began;

    const empty = () => {
      seek?.();
      seek = null;
      el.removeAttribute('src');
      el.load();
      el.muted = useApp.getState().muted;
    };
    const start = () => {
      againAt = null;
      readyAt = null;
      ran = false; // a sound that still stands must not send this try away too
      askedAt = performance.now();
      el.muted = true;
      el.src = a.current.src();
      // Before its first `play`, so that it knows the element has played (`retarget`).
      seek = armStartSeek(el, 0, 'v', a.current.onShorter);
      play();
    };
    const stop = (why: 'refused' | 'error' | 'dry') => {
      clearInterval(timer);
      logPlayback('bg.picture', { why, ms: Math.round(performance.now() - began) });
      a.current.onStop(why);
    };
    const play = () => {
      const src = el.src;
      el.play().catch((e: unknown) => {
        if (el.src === src && e instanceof DOMException && e.name === 'NotAllowedError') stop('refused');
      });
    };
    const later = (ms: number) => { empty(); againAt = performance.now() + ms; };
    const take = (off: number) => {
      const { muted } = useApp.getState();
      el.playbackRate = sound.playbackRate;
      el.muted = muted;
      if (el.paused) { el.muted = true; stop('refused'); return; }
      taken = true;
      clearInterval(timer);
      logPlayback('bg.picture', { ms: Math.round(performance.now() - began), quiet: Math.round(quiet), off: Math.round(off * 1000), n: moves });
      a.current.onTake(seek!);
    };

    const tick = () => {
      const now = performance.now();
      const ms = now - last;
      last = now;
      if (!useApp.getState().isPlaying) {
        if (!el.paused) el.pause();
        movedAt = now;
        return;
      }
      if (sound.currentTime !== clock && !sound.paused) { ran ||= clock >= 0; movedAt = now; }
      clock = sound.currentTime;
      const sounds = ran && !sound.paused && now - movedAt < STILL_MS;
      if (!sounds) quiet += ms;
      const soundAt = a.current.place();
      if (past !== null) { if (soundAt < past) { past = null; start(); } return; }
      if (againAt !== null) { if (now >= againAt) start(); return; }
      if (el.error) {
        const wait = retryAfterMs(++tries);
        logPlayback('bg.picture', { err: el.error.code, n: tries });
        if (wait === null) stop('error'); else later(wait);
        return;
      }
      const ready = el.readyState >= 3 && !el.seeking;
      if (!ready) readyAt = null;
      else if (readyAt === null) {
        readyAt = now;
        if (askedAt !== null) tookMs = now - askedAt;
        askedAt = null;
      }
      // One connection that cannot carry both: the sound comes first.
      if (ran && (!ready || el.currentTime - soundAt > HOLD_SEC) && !sound.seeking && now - movedAt > DRY_MS) {
        if (++dry >= DRY_TRIES) { stop('dry'); return; }
        logPlayback('bg.picture', { why: 'dry', n: dry });
        later(ROOM_MS);
        return;
      }
      const tracks = (el as HTMLVideoElement & { audioTracks?: { length: number } }).audioTracks?.length;
      const ahead = playableAhead(el.buffered, soundAt);
      const step = returnStep({
        soundAt, sounds, at: el.currentTime, duration: el.duration, paused: el.paused, seeking: el.seeking,
        timeline: el.readyState >= 1, ready, readyMs: readyAt === null ? 0 : now - readyAt,
        // The timeline just came: a move costs about what that cost.
        tookMs: tookMs || (askedAt === null ? 0 : now - askedAt),
        buffered: ahead !== null && ahead > 2 * leadSec(0, true),
      });
      const rate = sound.playbackRate * (step.do === 'rate' ? step.by : 1);
      if (el.playbackRate !== rate) { try { el.playbackRate = rate; } catch { /* at its own speed, then */ } }
      if (step.do === 'play') play();
      else if (step.do === 'hold') el.pause();
      else if (step.do === 'end') { past = el.duration - PAST_SEC; empty(); logPlayback('bg.picture', { why: 'end' }); }
      else if (step.do === 'seek') { moves++; askedAt = now; readyAt = null; el.currentTime = step.to; }
      // A picture with no sound track here is `useSilentVideo`'s to judge, not to be heard.
      else if (step.do === 'swap' && !(tracks === 0 && a.current.hasSound)) take(el.currentTime - soundAt);
    };
    const timer = setInterval(tick, TICK_MS);
    start();
    return () => { clearInterval(timer); if (!taken) empty(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
