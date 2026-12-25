'use client';

import { useEffect, useRef, type RefObject } from 'react';

const TICK_MS = 1000;
/** Enough for a phone's width. */
const MAX_WIDTH = 960;

/**
 * THE LAST PICTURE OF THE VIDEO, on a canvas over the <video>, for the time in which the
 * <video> is empty: from the hide until it plays again. Without it the cover art came up for
 * a moment (Chad, 2026-12-25, iPhone: "the art for the song flashes real quick").
 *
 * The canvas is shown and never read, so a host without CORS headers is no problem. It is
 * drawn while the page is still on screen, each second: a phone may refuse to draw for a page
 * that leaves. Returns the key of the item whose picture it holds.
 */
export function useLastPicture({ video, canvas, key, playing }: {
  video: RefObject<HTMLVideoElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  /** The item and its file while its picture is on the <video>; null: nothing to keep. */
  key: string | null;
  playing: boolean;
}): RefObject<string | null> {
  const holds = useRef<string | null>(null);
  useEffect(() => {
    if (!key) return;
    const draw = () => {
      const v = video.current;
      const c = canvas.current;
      if (!v || !c || document.visibilityState !== 'visible' || v.seeking || v.readyState < 2 || !(v.videoWidth > 0)) return;
      const width = Math.min(MAX_WIDTH, v.videoWidth);
      const height = Math.round((width * v.videoHeight) / v.videoWidth);
      if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
      try {
        c.getContext('2d')?.drawImage(v, 0, 0, width, height);
        holds.current = key;
      } catch { /* the cover, then */ }
    };
    draw();
    if (!playing) return;
    const timer = setInterval(draw, TICK_MS);
    return () => clearInterval(timer);
  }, [key, playing, video, canvas]);
  return holds;
}
