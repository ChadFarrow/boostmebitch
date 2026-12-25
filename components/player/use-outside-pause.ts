'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { useApp } from '@/lib/store';
import { logPlayback } from '@/lib/playback-log';
import { hiddenVideoStops, epKey, inPictureInPicture } from '@/lib/util';
import { PAUSE_SETTLE_MS, leaving, pauseKind, returnStartedIt, settledKind, startKind, type PauseSeen } from '@/lib/outside-pause';

interface Args {
  audio: RefObject<HTMLAudioElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  isVideoRef: RefObject<boolean>;
  /** The live rebuffer hold (`maybeHoldLive`) paused this element itself. */
  isHeld: (el: HTMLMediaElement) => boolean;
}

/** A pause from outside stands: the listener has not returned to the app, pressed play or
 *  changed the item since. Only then may the phone end it. */
let stands = false;
let pausedAt: number | null = null;
/** When the phone ended one in a hidden page, and when the page was last shown. */
let resumedAt: number | null = null;
let shownAt: number | null = null;
const since = (at: number | null) => (at === null ? null : Math.round(performance.now() - at));

/** A pause from outside stands. **Do not call `pause()` on the element then**: WebKit reads
 *  that as the listener's and does not start it again after a call. */
export function interrupted(): boolean { return stands; }

/** The store says paused, because something outside the app paused `el`. */
export function pausedFromOutside(el: 'a' | 'v' | 'keeper', why: string): void {
  stands = true;
  pausedAt = performance.now();
  logPlayback('pause.outside', { el, why, hid: document.hidden ? 1 : 0 });
  useApp.getState().setPlaying(false);
}

/** `el` started while the store says paused. The log says what the page saw: who started
 *  it, hidden or not, the ms since the pause (`away`) and since the last return (`back`). */
export function startedFromOutside(el: 'a' | 'v' | 'keeper', kind: 'press' | 'resume' | 'system'): void {
  logPlayback('play.outside', { el, kind, hid: document.hidden ? 1 : 0, away: since(pausedAt), back: since(shownAt) });
  if (kind === 'system') return;
  if (kind === 'resume' && document.hidden) resumedAt = performance.now();
  useApp.getState().setPlaying(true);
}

/** Is the picture somewhere else than in the page: picture-in-picture, the phone's own full
 *  screen, or a TV? */
export function shownElsewhere(el: HTMLVideoElement): boolean {
  const w = el as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean; webkitCurrentPlaybackTargetIsWireless?: boolean };
  return inPictureInPicture(w) || !!w.webkitDisplayingFullscreen || !!w.webkitCurrentPlaybackTargetIsWireless;
}

/** Buttons on the element that are not this page's: they start, stop and seek it directly.
 *  Firefox on a computer puts its own on any <video>, and does not tell the page. */
export function hasOwnButtons(el: HTMLMediaElement): boolean {
  if (el instanceof HTMLVideoElement && /Firefox\/\d/.test(navigator.userAgent) && !/Android|Mobile/.test(navigator.userAgent)) return true;
  return shownElsewhere(el as HTMLVideoElement);
}

/**
 * Another app takes the audio, a call comes in, headphones come out: the browser pauses
 * the ELEMENT and tells the page only by a `pause` event. This puts it in the store, so
 * the button, the lock screen, the Android keeper and the streaming engine all say paused
 * (docs/ui.md, "Another app takes the audio"). The rule that tells such a pause from the
 * app's own, and who may start it again, is lib/outside-pause.ts.
 *
 * - **`el.pause()` on an element that is paused already is not a no-op.** During an
 *   interruption WebKit remembers "was playing" and starts it again at the end; a
 *   `pause()` from the page is what clears that (`PlatformMediaSession::m_stateToRestore`).
 *   So nobody calls it while the pause stands (a call ends, and the sound comes back), and
 *   the RETURN to the app calls it: from then on only the listener starts it.
 * - **Listeners on the document, in the capture phase**, as in `useClipStop`: they see the
 *   <video> too. One that is out of the document is not heard, which is right: the browser
 *   pauses an element that is taken out.
 */
export function useOutsidePause(args: Args): void {
  const a = useRef(args);
  a.current = args;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** The element whose pause is not clear yet (`timer`). */
    let asked: HTMLMediaElement | null = null;
    /** When the active element last fired `play` with no `playing` since, and `error`. */
    let startedAt: number | null = null;
    let failedAt: number | null = null;
    /** When the page heard that it is hidden; null while it is shown. */
    let hiddenAt: number | null = document.hidden ? -Infinity : null;

    const active = () => (a.current.isVideoRef.current ? a.current.video.current : a.current.audio.current);
    const clear = () => { if (timer) clearTimeout(timer); timer = null; asked = null; };
    const nameOf = (el: HTMLMediaElement) => (el === a.current.video.current ? 'v' : 'a');
    const itemKey = () => { const cur = useApp.getState().current; return cur ? epKey(cur.episode) : null; };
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
        mayHandOver: el === a.current.video.current && (!hidden || leaving(hidden, since(hiddenAt))) && hiddenVideoStops() && !hasOwnButtons(el),
      };
    };

    const onPause = (e: Event) => {
      const el = e.target as HTMLMediaElement;
      if (el !== active()) return;
      const kind = pauseKind(look(el));
      startedAt = null;
      if (kind === 'own') return;
      clear();
      if (kind === 'outside') { pausedFromOutside(nameOf(el), 'now'); return; }
      const src = el.src;
      const key = itemKey();
      if (kind === 'unclear') asked = el;
      timer = setTimeout(() => {
        clear();
        if (el.src === src && itemKey() === key && settledKind(look(el)) === 'outside') pausedFromOutside(nameOf(el), kind);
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
        interrupted: interrupted(),
      });
      if (kind === 'own') return;
      startedFromOutside(nameOf(el), kind);
      if (kind === 'system') el.pause();
    };
    const onShown = () => {
      if (document.visibilityState !== 'visible') { hiddenAt = performance.now(); return; }
      hiddenAt = null;
      shownAt = performance.now();
      const el = active();
      if (returnStartedIt(since(resumedAt)) && useApp.getState().isPlaying) {
        logPlayback('pause.outside', { el: el ? nameOf(el) : null, why: 'return' });
        el?.pause();
        useApp.getState().setPlaying(false);
      } else if (el?.paused && (interrupted() || asked === el)) el.pause();
      stands = false;
      resumedAt = null;
    };
    const onPlaying = (e: Event) => { if (e.target === active()) startedAt = null; };
    const onError = (e: Event) => { if (e.target === active()) failedAt = performance.now(); };
    const onEmptied = (e: Event) => { if (e.target === active()) { failedAt = null; startedAt = null; stands = false; } };

    const on: [string, (e: Event) => void][] = [
      ['pause', onPause], ['play', onPlay], ['playing', onPlaying], ['error', onError], ['emptied', onEmptied],
    ];
    for (const [type, fn] of on) document.addEventListener(type, fn, true);
    // Capture: before <Player>'s own, which may play a live stream on a return.
    document.addEventListener('visibilitychange', onShown, true);
    const unsub = useApp.subscribe((s, prev) => {
      if (s.isPlaying && !prev.isPlaying) stands = false;
      if (s.current !== prev.current && (!s.current || !prev.current || epKey(s.current.episode) !== epKey(prev.current.episode))) { stands = false; resumedAt = null; }
    });
    return () => {
      clear();
      unsub();
      document.removeEventListener('visibilitychange', onShown, true);
      for (const [type, fn] of on) document.removeEventListener(type, fn, true);
    };
  }, []);
}
