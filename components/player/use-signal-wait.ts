'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useApp } from '@/lib/store';
import { epKey } from '@/lib/util';
import { logPlayback } from '@/lib/playback-log';
import { probeFile } from './use-next-probe';
import {
  SIGNAL_QUIET_MS, afterProbe, errorMayBeSignal, hintMayTry, holdsPosition, nextTryDelayMs, playedOn, waitIsOver, wentQuiet,
} from '@/lib/signal-wait';

interface Args {
  /** The element that plays now, or null. */
  media: () => HTMLMediaElement | null;
  /** The URL that element was given. */
  url: string | undefined;
  isHlsRef: RefObject<boolean>;
  isLiveRef: RefObject<boolean>;
  /** True while the element still holds the PREVIOUS item (a download being read). */
  pendingLocalSrc: RefObject<boolean>;
  /** Run the source effect again: the same item, from the store's position. */
  reload: () => void;
  /** The FILE is the fault: skip it, or say so. */
  onDead: (code: number) => void;
  /** The wait ended with no signal. The wait is already over when this runs. */
  onGiveUp: () => void;
}

type Why = 'error' | 'quiet' | 'press';

/** How long a wait stays unsaid. A dead file is told apart in well under a second, and
 *  a reload that works at once needs no words. */
const SAY_AFTER_MS: Record<Why, number> = { error: 1500, quiet: 0, press: SIGNAL_QUIET_MS };

interface Wait {
  startedMs: number;
  /** The element's error since its last load; null = none, it only went quiet. */
  code: number | null;
  reloaded: boolean;
  reloadedAtMs: number;
  tries: number;
  lastTryMs: number;
  nextTryMs: number;
  inFlight: boolean;
  /** Seconds of sound since the element's clock last jumped, and that clock. */
  sound: number;
  clock: number;
}

/**
 * A song or an episode that lost the signal waits up to `SIGNAL_WAIT_MS`, then goes on
 * from the same place (docs/ui.md, "A lost signal waits, then goes on"). The decisions
 * are in lib/signal-wait.ts; this is their clock and their element.
 *
 * - **It never takes control away.** `isPlaying` stays true (the listener still means to
 *   play), nothing is disabled, and a pause or another item ends the wait inside the
 *   same store write.
 * - **The element is left alone while it may recover by itself** (Chrome retries its own
 *   request for some seconds), and a failed one is loaded again only after our server
 *   answered. Each load that fails ends the page's audio session on an iPhone, so a
 *   blind retry would spend the one thing a hidden page cannot get back.
 * - **`signalWait` in the store is what the streaming engine reads**: no sat is counted
 *   and none is sent while it is true.
 */
export function useSignalWait(args: Args) {
  const a = useRef(args);
  a.current = args;
  const wait = useRef<Wait | null>(null);
  const [shown, setShown] = useState(false);
  const why = useRef<Why>('error');
  /** The item that gave sound since it became the current one. */
  const playedKey = useRef<string | null>(null);
  /** The item whose wait ended without sound: its next play loads it again. */
  const loadOnPlay = useRef<string | null>(null);
  /** When the element last moved or got bytes, by the wall clock. */
  const quietSince = useRef(0);
  const lastSeen = useRef({ t: -1, end: -1 });

  const keyNow = () => { const c = useApp.getState().current; return c ? epKey(c.episode) : null; };

  const end = useCallback((how: string) => {
    const w = wait.current;
    if (!w) return;
    wait.current = null;
    setShown(false);
    quietSince.current = Date.now();
    logPlayback('signal.end', { how, ms: Date.now() - w.startedMs, tries: w.tries });
    useApp.getState().setSignalWait(false);
  }, []);

  /** An answer from our server decides, and an error may have come in meanwhile. */
  const ask = useCallback(async () => {
    const w = wait.current;
    const url = a.current.url;
    if (!w || w.inFlight || !url) return;
    w.inFlight = true;
    w.lastTryMs = Date.now();
    w.tries++;
    const answer = await probeFile(url);
    if (wait.current !== w) return; // paused, moved on or gave up while it was out
    w.inFlight = false;
    const now = Date.now();
    w.nextTryMs = now + nextTryDelayMs(w.tries - 1);
    const next = afterProbe({
      answer,
      code: w.code,
      played: playedKey.current !== null && playedKey.current === keyNow(),
      reloaded: w.reloaded,
      bytesRecently: now - quietSince.current < SIGNAL_QUIET_MS,
      sinceReloadMs: now - w.reloadedAtMs,
    });
    logPlayback('signal.try', { n: w.tries, ans: answer, err: w.code ?? undefined, next });
    if (next === 'dead') {
      const code = w.code ?? 4;
      end('dead');
      a.current.onDead(code);
    } else if (next === 'reload') {
      w.reloaded = true;
      w.reloadedAtMs = now;
      w.code = null;
      w.sound = 0;
      w.clock = -1;
      a.current.reload();
    }
  }, [end]);

  const begin = useCallback((reason: Why, code: number | null) => {
    if (wait.current) return;
    const now = Date.now();
    why.current = reason;
    // A press loads the element itself, so the first question waits its turn.
    const pressed = reason === 'press';
    // A quiet element may be a slow host's FIRST load: it gets `SIGNAL_RELOAD_GAP_MS`
    // from its last sign of life, as every later load does.
    const loadedAtMs = pressed ? now : reason === 'quiet' ? quietSince.current : 0;
    wait.current = {
      startedMs: now, code, reloaded: false, reloadedAtMs: loadedAtMs, tries: 0, lastTryMs: 0,
      nextTryMs: pressed ? now + SIGNAL_QUIET_MS : now, inFlight: false, sound: 0, clock: -1,
    };
    loadOnPlay.current = null;
    setShown(SAY_AFTER_MS[reason] === 0);
    logPlayback('signal.wait', { why: reason, err: code ?? undefined });
    useApp.getState().setSignalWait(true);
    if (!pressed) void ask();
  }, [ask]);

  /** The element failed. True: the wait has it, and nothing more is to be done now. */
  const onError = useCallback((code: number | undefined): boolean => {
    const el = a.current.media();
    const local = !!el?.src.startsWith('blob:');
    if (!useApp.getState().isPlaying || !errorMayBeSignal(code, { hls: a.current.isHlsRef.current, local })) {
      end('error');
      return false;
    }
    const w = wait.current;
    if (!w) { begin('error', code!); return true; }
    w.code = code!;
    // The load that an answer allowed failed: ask once more now, because a file the
    // browser refuses twice on a working network is dead. Later ones wait their turn.
    if (w.tries <= 1) void ask();
    return true;
  }, [ask, begin, end]);

  /** The element's clock moved. True: do not write it, it is not the listener's place. */
  const onTime = useCallback((el: HTMLMediaElement): boolean => {
    const place = useApp.getState().positionSec;
    const live = a.current.isLiveRef.current;
    const t = el.currentTime;
    const w = wait.current;
    if (!w) {
      if (!el.paused && t > 0.2) playedKey.current = keyNow();
      return loadOnPlay.current !== null && holdsPosition(t, place, live);
    }
    const step = t - w.clock;
    if (w.clock >= 0 && !el.paused && step > 0 && step < 1.5) w.sound += step;
    else if (step !== 0) w.sound = 0;
    w.clock = t;
    if (playedOn(w.sound, t, place, live)) {
      end('sound');
      playedKey.current = keyNow();
      return false;
    }
    return holdsPosition(t, place, live);
  }, [end]);

  // A pause, or another item, ends the wait inside the store write that made it.
  useEffect(() => useApp.subscribe((s, prev) => {
    const key = s.current ? epKey(s.current.episode) : null;
    if (key !== (prev.current ? epKey(prev.current.episode) : null)) {
      playedKey.current = null;
      loadOnPlay.current = null;
      quietSince.current = Date.now();
      end('item');
    } else if (!s.isPlaying && wait.current) {
      loadOnPlay.current = key;
      end('pause');
    }
  }), [end]);

  /**
   * The browser refused to start the element that a try loaded (a hidden phone page), so
   * it holds its source and stands paused: start THAT one, with no new load. Called from
   * a lock-screen press it runs inside the gesture, which is what the refusal asked for.
   */
  const startRefused = useCallback((): boolean => {
    const w = wait.current;
    const el = a.current.media();
    if (!w?.reloaded || !el || !el.paused || el.error || !el.currentSrc) return false;
    el.play().catch((e: unknown) => {
      if (wait.current === w && e instanceof DOMException && e.name === 'NotAllowedError'
        && document.visibilityState === 'visible') useApp.getState().setPlaying(false);
    });
    return true;
  }, []);

  /** Play pressed while it waits (the lock screen shows ▶ then): try now. */
  const tryNow = useCallback(() => {
    const w = wait.current;
    if (!w || startRefused()) return;
    if (hintMayTry({ inFlight: w.inFlight, sinceTryMs: Date.now() - w.lastTryMs })) void ask();
  }, [ask, startRefused]);

  const isPlaying = useApp((s) => s.isPlaying);
  useEffect(() => {
    if (!isPlaying) return;
    quietSince.current = Date.now();
    const tick = () => {
      const { media, isHlsRef, pendingLocalSrc } = a.current;
      const el = media();
      const now = Date.now();
      if (!el || isHlsRef.current || pendingLocalSrc.current || el.src.startsWith('blob:')) {
        quietSince.current = now;
        end('source');
        return;
      }
      // Measured on the element: its clock, and the end of what it holds.
      const b = el.buffered;
      const seen = { t: el.currentTime, end: b.length ? b.end(b.length - 1) : -1 };
      if (seen.t !== lastSeen.current.t || seen.end > lastSeen.current.end) quietSince.current = now;
      lastSeen.current = seen;
      const w = wait.current;
      if (!w) {
        if (!el.error && wentQuiet({ readyState: el.readyState, paused: el.paused, quietMs: now - quietSince.current })) begin('quiet', null);
        return;
      }
      if (waitIsOver(w.startedMs, now)) {
        loadOnPlay.current = keyNow();
        end('over');
        a.current.onGiveUp();
        return;
      }
      if (now - w.startedMs >= SAY_AFTER_MS[why.current]) {
        setShown((s) => { if (!s) logPlayback('signal.shown'); return true; });
      }
      if (!w.inFlight && now >= w.nextTryMs) void ask();
    };
    const timer = setInterval(tick, 1000);
    // Only hints: the network says it is back, or the listener is looking again.
    const hint = () => {
      if (document.visibilityState !== 'visible') return;
      tick(); // first: a wait that ended while the page slept is over
      tryNow();
    };
    window.addEventListener('online', hint);
    document.addEventListener('visibilitychange', hint);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', hint);
      document.removeEventListener('visibilitychange', hint);
    };
  }, [isPlaying, ask, begin, end, tryNow]);

  /** Play pressed on an item that must be loaded again: guard its place meanwhile. */
  const onPress = useCallback((): boolean => {
    const el = a.current.media();
    if (a.current.isHlsRef.current || !el || el.src.startsWith('blob:')) return false;
    if (!el.error && loadOnPlay.current === null) return false;
    begin('press', null);
    return true;
  }, [begin]);

  return { shown, onError, onTime, onPress, tryNow };
}
