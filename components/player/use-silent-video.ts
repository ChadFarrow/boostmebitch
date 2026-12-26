'use client';

import { useEffect, useRef } from 'react';
import { useApp } from '@/lib/store';
import { logPlayback } from '@/lib/playback-log';
import { probeFile } from './use-next-probe';
import { shownElsewhere } from './use-outside-pause';

interface Args {
  /** The <video>. */
  media: () => HTMLVideoElement | null;
  /** The video FILE that plays now. Null for a live item and an HLS stream, whose tracks come
   *  and go, and for a file that is known already and has nowhere to go. */
  url: string | null;
  /** The item's audio file, when it has one beside this video. */
  soundUrl: string | undefined;
  /** `toSound`: that audio file answers, and the page may go to it. */
  onSilent: (toSound: boolean) => void;
}

const TICK_MS = 500;
/** This much of the picture played, and still no sound track. */
const PLAYED_SEC = 1;
/** No answer about the audio file, or the picture is in its own window: asked again after
 *  this much more of the picture. */
const AGAIN_SEC = 10;
/** A clock that moves further than this between two looks was moved, it did not play. */
const STEP_SEC = 4;

/**
 * A video whose sound this browser cannot play. Homegrown Hits 164 (Chad, 2026-12-25: "video on
 * ios has no sound"): its host changed the file to one with MP3 sound in the MP4. Apple's
 * AVFoundation then lists NO audio track (measured on a Mac; the same seconds with AAC have
 * one), and the iPhone shows the picture in silence, with no error.
 *
 * **The element says it, not the name of the phone:** `audioTracks` is empty while the picture
 * plays. Only WebKit has that list by default; a browser without it is left alone. A sound
 * track that is silent, or that starts late, is in the list from the start. This is the SECOND
 * way: `askVideoSound` (./video-sound) mostly knows it before play.
 */
export function useSilentVideo(args: Args) {
  const a = useRef(args);
  a.current = args;
  const isPlaying = useApp((s) => s.isPlaying);
  const { url } = args;

  useEffect(() => {
    if (!isPlaying || !url) return;
    let clock = -1;
    let played = 0;
    let live = true;
    let asking = false;
    let said = '';
    const timer = setInterval(async () => {
      const el = a.current.media() as (HTMLVideoElement & { audioTracks?: { length: number } }) | null;
      if (!el || asking || el.readyState < 2 || el.seeking) return;
      const tracks = el.audioTracks?.length;
      if (tracks !== 0) { clearInterval(timer); return; }
      const step = clock < 0 ? 0 : el.currentTime - clock;
      clock = el.currentTime;
      if (step > 0 && step < STEP_SEC) played += step;
      if (played < PLAYED_SEC) return;
      asking = true;
      const file = a.current.soundUrl;
      // As for a slow video: a file that does not load either is no way out.
      const answer = file && !shownElsewhere(el) ? await probeFile(file) : 'none';
      asking = false;
      if (!live) return;
      const toSound = answer !== 'none' && answer !== 'gone' && !shownElsewhere(el);
      // Once per answer: the log keeps 150 lines, and this comes again every AGAIN_SEC.
      if (said !== `${answer} ${toSound}`) logPlayback('video.mute', { ans: answer, to: toSound ? 1 : 0 });
      said = `${answer} ${toSound}`;
      if (toSound || !file) clearInterval(timer);
      played = PLAYED_SEC - AGAIN_SEC;
      a.current.onSilent(toSound);
    }, TICK_MS);
    return () => { live = false; clearInterval(timer); };
  }, [isPlaying, url]);
}
