'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { useApp } from '@/lib/store';
import { logPlayback } from '@/lib/playback-log';
import { backgroundPausesVideo, inPictureInPicture } from '@/lib/util';
import { PAUSE_SETTLE_MS, pauseKind, settledKind, startKind, type PauseSeen } from '@/lib/outside-pause';

interface Args {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  isVideoRef: RefObject<boolean>;
  /** The live rebuffer hold (`maybeHoldLive`) paused this element itself. */
  isHeld: (el: HTMLMediaElement) => boolean;
}

/** Buttons on the element that are not this page's: they start and stop it directly. */
function hasOwnButtons(el: HTMLMediaElement): boolean {
  const w = el as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean; webkitCurrentPlaybackTargetIsWireless?: boolean };
  return inPictureInPicture(w) || !!w.webkitDisplayingFullscreen || !!w.webkitCurrentPlaybackTargetIsWireless;
}

/**
 * Another app takes the audio, a call comes in, headphones come out: the browser pauses
 * the ELEMENT and tells the page only by a `pause` event. This puts it in the store, so
 * the button, the lock screen, the Android keeper and the streaming engine all say paused,
 * and only the listener starts it again (docs/ui.md, "Another app takes the audio"). The
 * rule that tells such a pause from the app's own is lib/outside-pause.ts.
 *
 * - **`el.pause()` on an element that is paused already is not a no-op.** During an
 *   interruption WebKit remembers "was playing" and starts it again at the end; a
 *   `pause()` from the page is what clears that (`PlatformMediaSession::m_stateToRestore`).
 *   So it comes first, inside the event.
 * - **Listeners on the document, in the capture phase**, as in `useClipStop`: they see the
 *   <video> too. One that is out of the document is not heard, which is right: the browser
 *   pauses an element that is taken out.
 */
export function useOutsidePause(args: Args): void {
  const a = useRef(args);
  a.current = args;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** When the active element last fired `play` with no `playing` since, and `error`. */
    let startedAt: number | null = null;
    let failedAt: number | null = null;

    const active = () => (a.current.isVideoRef.current ? a.current.video.current : a.current.audio.current);
    const clear = () => { if (timer) clearTimeout(timer); timer = null; };
    const look = (el: HTMLMediaElement): PauseSeen => {
      const s = useApp.getState();
      const hidden = document.visibilityState === 'hidden';
      const now = performance.now();
      return {
        wantsPlay: s.isPlaying,
        active: el === active(),
        paused: el.paused,
        ended: el.ended,
        failedMs: !el.error ? null : failedAt === null ? 0 : now - failedAt,
        held: a.current.isHeld(el),
        signalWait: s.signalWait,
        hidden,
        startingMs: startedAt === null ? null : now - startedAt,
        readyState: el.readyState,
        leftSec: el.duration - el.currentTime,
        mayHandOver: el === a.current.video.current && !hidden && backgroundPausesVideo() && !hasOwnButtons(el),
      };
    };
    const toStore = (el: HTMLMediaElement, why: string) => {
      logPlayback('pause.outside', { el: el === a.current.video.current ? 'v' : 'a', why });
      el.pause();
      useApp.getState().setPlaying(false);
    };

    const onPause = (e: Event) => {
      const el = e.target as HTMLMediaElement;
      if (el !== active()) return;
      const kind = pauseKind(look(el));
      startedAt = null;
      if (kind === 'own') return;
      clear();
      if (kind === 'outside') { toStore(el, 'now'); return; }
      // Not at an end: `ended` follows by itself there, and must find the element as it is.
      if (kind === 'unclear') el.pause();
      const src = el.src;
      timer = setTimeout(() => {
        timer = null;
        if (el.src === src && settledKind(look(el)) === 'outside') toStore(el, kind);
      }, PAUSE_SETTLE_MS);
    };
    const onPlay = (e: Event) => {
      const el = e.target as HTMLMediaElement;
      if (el !== active()) return;
      clear();
      startedAt = performance.now();
      const kind = startKind({
        wantsPlay: useApp.getState().isPlaying, active: true, paused: el.paused,
        ownButtons: hasOwnButtons(el), chromium: /Chrome\/\d/.test(navigator.userAgent),
      });
      if (kind === 'own') return;
      logPlayback('play.outside', { kind });
      if (kind === 'press') useApp.getState().setPlaying(true);
      else el.pause();
    };
    const onPlaying = (e: Event) => { if (e.target === active()) startedAt = null; };
    const onError = (e: Event) => { if (e.target === active()) failedAt = performance.now(); };
    const onEmptied = (e: Event) => { if (e.target === active()) { failedAt = null; startedAt = null; } };

    const on: [string, (e: Event) => void][] = [
      ['pause', onPause], ['play', onPlay], ['playing', onPlaying], ['error', onError], ['emptied', onEmptied],
    ];
    for (const [type, fn] of on) document.addEventListener(type, fn, true);
    return () => {
      clear();
      for (const [type, fn] of on) document.removeEventListener(type, fn, true);
    };
  }, []);
}
