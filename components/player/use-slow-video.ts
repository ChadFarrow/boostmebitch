'use client';

import { useEffect, useRef } from 'react';
import { useApp } from '@/lib/store';
import { SlowPicture, type Tick } from '@/lib/slow-video';
import { logPlayback } from '@/lib/playback-log';
import { probeFile } from './use-next-probe';
import { shownElsewhere } from './use-outside-pause';

interface Args {
  /** The <video>. */
  media: () => HTMLVideoElement | null;
  /** The item whose picture plays now and that has an audio file to go to, and whose
   *  picture the listener did not ask for. Null: nothing to watch. */
  itemKey: string | null;
  /** That audio file. */
  soundUrl: string | undefined;
  /** No signal just now (`useSignalWait`). */
  lost: () => boolean;
  onSlow: (why: string) => void;
}

/** How often the element is read. Not `waiting`/`stalled`: a wedged element may send
 *  neither, and a healthy one sends both (lib/signal-wait.ts). */
const TICK_MS = 500;

/**
 * A picture that the connection cannot carry goes to the item's audio file by itself
 * (docs/ui.md, "A video that is too slow"). The numbers and the rule are in
 * lib/slow-video.ts; this is their clock.
 *
 * **No signal is not slowness.** While `useSignalWait` gets no answer (`lost`) nothing
 * counts, and our server is asked once more before the change: another file would not load
 * either. The count then starts again, so a signal that comes back gives the picture its
 * full time (without `lost` it got 1.5 s: `e2e:mainvideo` section 17).
 *
 * Nor does anything count while the picture is in its own window or on a TV: the listener
 * put it there, and the change would leave that window empty.
 */
export function useSlowVideo(args: Args) {
  const a = useRef(args);
  a.current = args;
  const isPlaying = useApp((s) => s.isPlaying);
  const { itemKey } = args;

  useEffect(() => {
    if (!isPlaying || !itemKey) return;
    let picture = new SlowPicture();
    let asking = false;
    let last = Date.now();
    let live = true;
    const timer = setInterval(async () => {
      const el = a.current.media();
      const now = Date.now();
      // A page that slept is not a slow network.
      const ms = Math.min(now - last, 2 * TICK_MS);
      last = now;
      if (!el || asking || navigator.onLine === false) return;
      // With no file there is nothing slow: `usePictureReturn` let it go for a while.
      if (a.current.lost() || shownElsewhere(el) || !el.hasAttribute('src')) { picture = new SlowPicture(); return; }
      const tick: Tick = { ms, nowMs: now, clock: el.currentTime, ready: el.readyState, seeking: el.seeking };
      const why = picture.tick(tick);
      const url = a.current.soundUrl;
      if (!why || !url) return;
      asking = true;
      const answer = await probeFile(url);
      asking = false;
      last = Date.now();
      // Paused, or another item or file, while the question was out.
      if (!live) return;
      logPlayback('video.slow', { why, ans: answer });
      if (answer === 'none' || answer === 'gone' || shownElsewhere(el)) { picture = new SlowPicture(); return; }
      a.current.onSlow(why);
    }, TICK_MS);
    return () => { live = false; clearInterval(timer); };
  }, [isPlaying, itemKey]);
}
