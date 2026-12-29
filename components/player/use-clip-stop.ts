'use client';
import { useEffect, type RefObject } from 'react';
import { useApp, clipHolds } from '@/lib/store';

/**
 * Stops a listener clip at its end (docs/feeds.md, "Clips"). Listens to the media
 * elements' own `timeupdate` (about 4 a second), not the 1 Hz store copy, so the pause
 * lands within a quarter second of `endSec`.
 *
 * - At `endSec` it pauses once and marks the clip `ended`. The clip stays set, so the
 *   resume position keeps its pre-clip value through that pause.
 * - The next PLAY after the end clears the clip and the episode plays on (Podverse does
 *   the same): KEEP LISTENING is a plain play.
 * - A seek well outside the clip (the scrubber, a chapter) clears it: the listener left
 *   the clip, and a pause later at its old end would be a surprise.
 * - A clip that STARTS past the end of the file stops at once and is marked `past`: the seek
 *   would land near the end (`BEFORE_END_SEC`, ./start-seek) and play what is no part of it.
 */
export function useClipStop({
  audio, video, isVideoRef, pendingLocalSrc,
}: {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  isVideoRef: RefObject<boolean>;
  /** A download is being opened: the element still holds, and plays, the file BEFORE this one. */
  pendingLocalSrc: RefObject<boolean>;
}): void {
  useEffect(() => {
    const SLACK = 1.5;
    // THE CLIP IS ARMED ONLY ONCE THE PLAYHEAD IS INSIDE IT. `playClip` sets the clip
    // and asks for a seek, and the element keeps firing `timeupdate` at its OLD place
    // until the seek lands: read as "the listener left the clip", that cleared every
    // clip of the episode already playing before it started (measured, e2e:clips).
    // A seek that never lands lets go after WAIT_MS, so a stuck clip cannot hold
    // the resume place forever.
    const WAIT_MS = 10_000;
    // Armed for ONE element: Audio | Video in a clip starts the other one, whose first
    // `timeupdate` can read 0. That is no listener who left the clip, and it waits again.
    let armedKey = '';
    let armedEl: HTMLMediaElement | null = null;
    let waitingKey = '';
    let waitingSince = 0;
    const onTime = (e: Event) => {
      if (pendingLocalSrc.current) return;
      const el = e.target as HTMLMediaElement;
      if (el !== (isVideoRef.current ? video.current : audio.current)) return;
      const s = useApp.getState();
      const clip = s.clip;
      if (!clip || !clipHolds(clip, s.current?.episode)) return;
      const key = `${clip.id}:${clip.key}:${clip.startSec}:${clip.endSec}`;
      const t = el.currentTime;
      const inside = t >= clip.startSec - SLACK && t <= clip.endSec + SLACK;
      // An element that loads again after a lost signal reads 0 until it is back at its
      // place (`holdsPosition`, lib/signal-wait.ts): the listener did not leave the clip.
      if (!inside && s.signalWait) return;
      if (!inside) {
        if (armedKey === key && armedEl === el) { s.setClip(null); return; }
        if (waitingKey !== key) { waitingKey = key; waitingSince = Date.now(); }
        // Not at the first `timeupdate`: that one can still be the file played before.
        else if (Number.isFinite(el.duration) && clip.startSec >= el.duration && Date.now() - waitingSince > 200) {
          if (clip.ended) return;
          waitingKey = ''; // a second ▶ waits again
          el.pause();
          s.setClip({ ...clip, ended: true, past: true });
          s.setPlaying(false);
        }
        else if (Date.now() - waitingSince > WAIT_MS) s.setClip(null);
        return;
      }
      armedKey = key;
      armedEl = el;
      waitingKey = '';
      if (!clip.ended && t >= clip.endSec - 0.05) {
        el.pause();
        s.setClip({ ...clip, ended: true });
        s.setPlaying(false);
      }
    };
    // Media events do not bubble, but a CAPTURE listener on the document sees them, and
    // it also sees the <video>, which mounts later in a portal.
    document.addEventListener('timeupdate', onTime, true);
    // Another file in the armed element starts at 0 too, so the clip waits for it as well.
    const onEmptied = (e: Event) => { if (e.target === armedEl) armedEl = null; };
    document.addEventListener('emptied', onEmptied, true);
    // PLAY after the end: the clip is over and the episode plays on.
    const unsubscribe = useApp.subscribe((s, prev) => {
      if (s.isPlaying && !prev.isPlaying && s.clip?.ended) s.setClip(null);
    });
    return () => {
      document.removeEventListener('timeupdate', onTime, true);
      document.removeEventListener('emptied', onEmptied, true);
      unsubscribe();
    };
  }, [audio, video, isVideoRef, pendingLocalSrc]);
}
