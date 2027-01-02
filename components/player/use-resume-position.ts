'use client';

import { useEffect, type RefObject } from 'react';
import { useApp, clipHolds, makerHolds, type ClipPlay } from '@/lib/store';
import { forgetPosition, recordPosition } from '@/lib/resume-position';
import type { Episode, Podcast } from '@/lib/types';
import { epKey, mainFileIsVideo } from '@/lib/util';
import { endsEarly, lengthOf } from './false-end';

/** While playing, write again once the position has moved this far. */
const WRITE_EVERY_SEC = 10;

interface Args {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  /** Whether the video element is the active one. */
  isVideoRef: RefObject<boolean>;
  /** The item whose source the element holds. While the next one's is on its way (a
   *  download being read, a list that just moved on) its clock is not `current`'s place. */
  sourced: RefObject<{ key: string } | null>;
  /** The element is paused and its place waits for ▶: its clock is still another place. Never changes. */
  placeWaits: () => boolean;
  /** Told of each write, after it. */
  onPlace: (p: Place) => void;
}

type Item = { episode: Episode; podcast: Podcast };

/** One write, as `useResumePosition` saw it. */
export interface Place {
  item: Item;
  t: number;
  /** The media element's own, NaN when it has none. */
  duration: number;
  ended: boolean;
  /** It was playing: not a scrub while paused, and not a page that hides beside silence. */
  listening: boolean;
  /** A pause, or the page hides: the page may not run again. */
  stopped: boolean;
}

/** An extra video more than a minute shorter than its item: its end says nothing about the
 *  item's end, so it moves no list on and makes no episode played. */
export const isTrailer = (ep: Episode, el: HTMLVideoElement | null) =>
  !mainFileIsVideo(ep) && (ep.duration ?? 0) - (el?.duration ?? 0) > 60;

/**
 * Writes where the listener is in the current episode, so the next `play()` of
 * it resumes there. The rules — what saves, what counts as finished, why a
 * position under 15 s is never written — are in lib/resume-position.ts.
 *
 * **A raw store subscription, not a selector.** `positionSec` changes every
 * second; selecting it here would re-render all of `<Player>` on each tick,
 * which is what its per-field selectors exist to prevent. The streaming engine
 * stays off the render path for the same reason.
 *
 * **The outgoing episode is flushed from `prev`.** `play()` replaces `current`
 * and `positionSec` in ONE update, so by the time anything re-renders, the old
 * episode's position is gone from the store. The listener runs synchronously
 * inside that `set()`, before `<Player>`'s source effect repoints the element,
 * so `prev.positionSec` is the old episode's last second and the element's
 * `duration` is still the old file's.
 *
 * Writes happen on: an episode change, a pause (which includes `ended` — the
 * element's `ended` flag then deletes the entry), every
 * WRITE_EVERY_SEC of movement (a scrub included), the element's own `pause`, and the page
 * going hidden.
 * `visibilitychange` as well as `pagehide`, because iOS kills a backgrounded
 * home-screen app without firing `pagehide`.
 *
 * **The place at a pause is the ELEMENT's clock, when it is ahead of the store's**
 * (`newest`). Sound can go on while the page's JavaScript sleeps, and then the first thing
 * the page does is that pause, with a store that stopped minutes ago. Only ahead: an
 * element that loads again, or lost its buffer, reads less than the place.
 */
export function useResumePosition({ audio, video, isVideoRef, sourced, placeWaits, onPlace }: Args): void {
  useEffect(() => {
    const media = () => (isVideoRef.current ? video.current : audio.current);
    let lastWritten = NaN;

    // An element that reached its end means the episode was finished, even
    // when no duration was ever known to put `t` in the finished tail.
    // A clip in play holds the place: playing a clip never moves where the listener
    // was in the episode (docs/feeds.md, "Clips").
    const write = (item: Item, t: number, { listening, stopped = false }: Partial<Place>, clip: ClipPlay | null = useApp.getState().clip) => {
      if (clipHolds(clip, item.episode) || makerHolds(useApp.getState(), item.episode)) return;
      const el = media();
      const trailer = isVideoRef.current && isTrailer(item.episode, video.current);
      const duration = trailer ? item.episode.duration : el ? lengthOf(el) : undefined;
      const ended = !!el?.ended && !trailer && !endsEarly(el, item.episode.duration);
      if (ended) forgetPosition(item.episode, item.podcast);
      else recordPosition(item.episode, item.podcast, t, duration);
      lastWritten = t;
      onPlace({ item, t, duration: duration ?? NaN, ended, listening: !!listening, stopped });
    };

    /** The element's clock when it plays THIS item and stands at its place, else NaN. */
    const clockOf = (item: Item) => (sourced.current?.key === epKey(item.episode) && !placeWaits() ? media()?.currentTime ?? NaN : NaN);
    const newest = (item: Item, t: number) => { const c = clockOf(item); return c > t ? c : t; };

    const unsubscribe = useApp.subscribe((s, prev) => {
      if (s.current?.episode.id !== prev.current?.episode.id) {
        if (prev.current) write(prev.current, newest(prev.current, prev.positionSec), { listening: prev.isPlaying }, prev.clip);
        // The new episode's start IS its saved point; nothing to write yet.
        lastWritten = s.positionSec;
        return;
      }
      if (!s.current) return;
      if (prev.isPlaying && !s.isPlaying) {
        write(s.current, newest(s.current, s.positionSec), { listening: true, stopped: true });
        return;
      }
      if (s.positionSec !== prev.positionSec
        && !(Math.abs(s.positionSec - lastWritten) < WRITE_EVERY_SEC)) {
        write(s.current, s.positionSec, { listening: s.isPlaying });
      }
    });

    // The element's own clock is fresher than the 1 Hz store copy. It reads 0
    // while a new source loads, which the 15 s floor ignores; fall back to the
    // store's value then.
    const flushNow = () => {
      const s = useApp.getState();
      if (!s.current || sourced.current?.key !== epKey(s.current.episode)) return;
      const t = clockOf(s.current);
      write(s.current, t > 0 ? t : s.positionSec, { listening: s.isPlaying, stopped: true });
    };
    // The element's own pause, because the store may hear of it 1.5 s later
    // (`useOutsidePause`) and a phone puts the page to sleep once the sound stops. An end
    // is not a pause: the store's path above records it.
    const onPause = (e: Event) => {
      const el = e.target as HTMLMediaElement;
      const s = useApp.getState();
      if (el !== media() || el.ended || !s.current || !(clockOf(s.current) > 0)) return;
      write(s.current, newest(s.current, s.positionSec), { listening: s.isPlaying, stopped: true });
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushNow(); };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('pause', onPause, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('pause', onPause, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [audio, video, isVideoRef, sourced, placeWaits, onPlace]);
}
