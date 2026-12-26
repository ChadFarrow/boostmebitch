'use client';

import { useEffect, type RefObject } from 'react';
import { useApp } from '@/lib/store';
import { playableAhead } from '@/lib/util';

/** The file that the idle <audio> holds for the next hide, and since when. */
export interface SoundReady { url: string; at: number }

interface Args {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  /** The sound that takes over when the app leaves the screen. Null: nothing to get ready. */
  url: string | null;
  held: RefObject<SoundReady | null>;
}

const TICK_MS = 1000;
/** The picture has played well for this many looks, with this much in its buffer. */
const GOOD_TICKS = 3;
const AHEAD_SEC = 10;
/** A host may move its files, or sign their addresses for a while: asked again after this. */
const FRESH_MS = 10 * 60_000;

/**
 * THE SOUND STANDS READY WHILE THE PICTURE PLAYS, so that leaving the app does not start with
 * the address, the redirects and the file's index. The idle <audio> gets the file with
 * `preload="metadata"`: its head, not the episode, because the listener pays for that data and
 * the picture needs the connection. The bytes at the place itself still load after the hide.
 *
 * Only while the picture has plenty in hand: it never competes with one that struggles.
 */
export function useSoundReady({ audio, video, url, held }: Args) {
  const isPlaying = useApp((s) => s.isPlaying);
  useEffect(() => {
    if (!isPlaying || !url) return;
    let good = 0;
    const timer = setInterval(() => {
      const a = audio.current;
      const v = video.current;
      if (!a || !v || document.visibilityState !== 'visible') return;
      const ahead = playableAhead(v.buffered, v.currentTime) ?? 0;
      good = !v.paused && !v.seeking && ahead >= Math.min(AHEAD_SEC, v.duration - v.currentTime - 1) ? good + 1 : 0;
      if (good < GOOD_TICKS) return;
      if (held.current?.url === url && Date.now() - held.current.at < FRESH_MS) return;
      held.current = { url, at: Date.now() };
      a.preload = 'metadata';
      a.src = url;
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [isPlaying, url, audio, video, held]);
}
