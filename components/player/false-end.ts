'use client';

import { useEffect } from 'react';

/** An `ended` this far before the length is not the end. Also the play that makes an end count
 *  when a second source stops at the same place. */
export const EARLY_SEC = 30;
const HEARD_SEC = 60;

/** The length that each element said for its source BEFORE it ended. */
const lengths = new WeakMap<HTMLMediaElement, number>();

/** Call once: reads the length of every element while it has not ended. */
export function useLengths(): void {
  useEffect(() => {
    const note = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLMediaElement)) return;
      if (e.type === 'emptied') lengths.delete(el);
      // A length that is the place itself is what a false end leaves behind.
      else if (!el.ended && Number.isFinite(el.duration) && el.duration > el.currentTime + 1) lengths.set(el, el.duration);
    };
    const on = ['emptied', 'loadedmetadata', 'durationchange', 'timeupdate'];
    for (const t of on) document.addEventListener(t, note, true);
    return () => { for (const t of on) document.removeEventListener(t, note, true); };
  }, []);
}

/** The length of its file: the element's own, or what it said before a false end. */
export const lengthOf = (el: HTMLMediaElement): number => (el.ended ? lengths.get(el) ?? el.duration : el.duration);

/**
 * `ended` IS A CLAIM, AND AN IPHONE MAKES IT IN THE MIDDLE OF A FILE (#1172, 2027-01-01): a whole
 * download of 1:28:53 ended at 58:19, 170 ms after it started there. The app then wiped the saved
 * place, moved the queue on and deleted the download, and the next ▶ began at 0:00. WebKit sets
 * the element's `duration` to the place where its player stopped, so `el.duration` cannot be asked
 * then: only the length from before counts. The feed's length says otherwise for a file whose
 * own length is a guess that is too long (VBR without a header). That end was made by us: the
 * sound started muted (./mute). The guard stays, whatever the next cause is.
 */
export function endsEarly(el: HTMLMediaElement | null, feedSec: number | undefined): boolean {
  if (!el?.ended) return false;
  const short = (lengths.get(el) ?? 0) - el.currentTime;
  return short > EARLY_SEC && !(feedSec && feedSec - el.currentTime <= EARLY_SEC);
}

export interface EarlyEnd { key: string; at: number; heard: number }

/**
 * What a false end does. `again`: the source loads again at that place. The second time there,
 * however much later (a host without ranges plays it all from 0:00 again): `real` when the first one had played for a while (the file does stop here, and
 * its stated length is wrong), else `stop`, with a line that says so.
 */
export function earlyEndStep(was: EarlyEnd | null, now: EarlyEnd): 'again' | 'real' | 'stop' {
  if (!was || was.key !== now.key || Math.abs(now.at - was.at) > EARLY_SEC) return 'again';
  return was.heard >= HEARD_SEC ? 'real' : 'stop';
}

/** How long the element has played up to its place without a jump. */
export function heardBefore(el: HTMLMediaElement): number {
  const p = el.played;
  for (let i = p.length - 1; i >= 0; i--) if (p.start(i) <= el.currentTime && el.currentTime <= p.end(i) + 1) return el.currentTime - p.start(i);
  return 0;
}

/** The end is real after all: nothing asks about it again. */
export const acceptEnd = (el: HTMLMediaElement): void => { lengths.set(el, el.currentTime); };
