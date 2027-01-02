'use client';
import { storage } from './storage';
import { formatPlaybackLogLine, PLAYBACK_LOG_CAP, type PlaybackLogFields } from './playback-log-line';
import { epKey, fnvHash } from './util';
import type { Episode } from './types';

// The playback diagnostic log: the last PLAYBACK_LOG_CAP things the player and
// the page did, kept on the device, and attached to "Report a bug" under the
// same "Include app info" consent as the snapshot.
//
// WHY IT EXISTS. "The next item in the queue doesn't play with the screen
// locked" was reported from the Android app (2026-10-30) and did not
// reproduce in nine emulator runs: Chrome and Brave, TWA and tab, streamed and
// downloaded, locked for 12 s and for 7 minutes, under forced deep Doze. Every
// run advanced. A fault that only the listener's own phone produces leaves no
// evidence anywhere — the console is gone by the time anybody looks, and the
// listener cannot say whether the episode ended or stopped, or what the screen
// showed. This is that evidence, written where it happens.
//
// WHAT IT HOLDS: event codes, readyState, whole seconds of currentTime and of a length,
// the parts and the megabytes of a download that is opened (`dl.read`), paused,
// visibility, play() outcomes and their DOMException names, the KIND of
// source (stream / local / hls), and `item`, a hash of the episode key that
// tells one item from the next without naming it. WHAT IT NEVER HOLDS: a URL,
// a title, a guid, an npub, an amount — the line format refuses the
// characters most of them need (`lib/playback-log-line.ts`), and the route
// re-checks every line.
//
// COLD START LINES: `cold` and `cold.sound` (`components/player/use-cold-start.ts`): the kind
// of item and of list, whole seconds (its place, the age of that place), seconds from the
// load and from the press, the number of presses, and `held` (a live show stayed out).
//
// `sync.again`: the look for a newer place of another device tries again, and why, in one word.
//
// PAYMENT LINES share the ring (Chad, 2026-11-20: two reports of failed boosts
// that carried no payment trace, when the cause was a node that had stopped
// answering). `pay.run` per `sendBoost` run, `pay.leg` per leg that did NOT
// pay, `pay.check` and `pay.resend` for a `?` leg asked about later — written
// in `lib/v4v/boost.ts`. A rail, a result, a place in the pay order, a time in
// ms and a fixed reason word (`legLogFields`); never an amount, a recipient, a
// payment hash or an error's own text.
//
// SPARK LINES too (#304): `spark.connect` and `spark.balance`, written by
// `lib/v4v/spark.ts` when the SDK failed, with a fixed reason word
// (`sparkErrorCode`: network, timeout, auth, other) — never the error's text.
// A repeat of the same failure is not written again.
//
// SIGNER LINES too (Chad, 2026-11-29, after a Clave report that carried no
// signer trace): `signer.pair` (since #1042), `signer.connect`,
// `signer.reconnect`, `signer.timeout`,
// `signer.notyet`, `signer.reply_held`, `signer.reply_late`, written through
// `logSigner` (`lib/nostr/bunker.ts`) from the builders in
// `lib/nostr/signer-log.ts` only. The line format FORCES any value into its
// character set, so it is not their safety: every value is a closed word or a
// bounded number. They are rate-bounded so the ring keeps its playback lines.
//
// CHANNEL LINES too (`logChannel`, `lib/v4v/live-value.ts`): `chan.open`, `chan.lost`, `chan.fail` and
// `chan.block` say when a live show's push channel connected, went and named its first block: a fixed
// word, a number of tries, a time in ms. Never its address or what it sent. At most 30 in 10 minutes.
//
// Browser-only. Every write goes to disk at once, because the case this is for
// is a page the OS froze or discarded with the screen off, and the lines
// before that are the point.
//
// **Read, append, write — no copy in memory.** A module-level copy outlives
// the disk it was read from: a second tab appends to its own stale copy and
// writes it back over the first tab's lines. One parse of a few kilobytes per
// line is nothing next to that, and the events logged here are sparse.

export function logPlayback(code: string, fields?: PlaybackLogFields): void {
  if (typeof window === 'undefined') return;
  const line = formatPlaybackLogLine(new Date(), code, fields);
  if (!line) return;
  const l = storage.playbackLog.get();
  l.push(line);
  storage.playbackLog.set(l.slice(-PLAYBACK_LOG_CAP));
}

/** Oldest first — what the bug report shows and sends. */
export function playbackLogLines(): string[] {
  return storage.playbackLog.get();
}

/** Tells one item from the next without naming it. */
export function playbackItemId(episode: Pick<Episode, 'guid' | 'feedId' | 'id'>): string {
  return fnvHash(epKey(episode)).toString(36);
}

// Not `timeupdate`, `progress` or `suspend`: they fire several times a second
// and would push the transition this exists for out of the ring in a minute.
const MEDIA_EVENTS = [
  'loadstart', 'loadedmetadata', 'canplay', 'play', 'playing', 'pause', 'ended',
  'waiting', 'stalled', 'seeked', 'emptied', 'abort', 'error',
] as const;

/**
 * Logs one media element's events and EVERY `play()` called on it.
 *
 * **The events are heard in the CAPTURE phase**, and that is the whole
 * difference between a true line and a false one. React listens on the media
 * element itself, in the bubble phase, and was there first; its `onEnded`
 * schedules a sync re-render whose effect re-sources the element in the
 * microtask checkpoint after its listener returns. A bubble listener added
 * after it therefore ran on the NEXT source and wrote `m.ended rs=0 ct=0`,
 * after the advance it caused. At the target, capture listeners run before
 * bubble ones (DOM spec; Chromium 89+), so this one reads the element as it
 * ended. Not a capture listener on `document`: the <video> lives in a reverse
 * portal node that is detached whenever it is not shown, and a detached
 * element's events never reach the document.
 *
 * `play()` is wrapped on the INSTANCE rather than at each call site: the
 * player calls it from three (the audio source effect's `attach`, the
 * play/pause effect, and `playOrPark`, which several paths share), and a
 * refusal is a promise, not an event, so the media events alone cannot show
 * it. The wrapper returns the
 * same promise, so the caller's own `.catch` still runs; the cleanup removes
 * the own property, which puts the prototype's back.
 */
export function watchMediaElement(el: HTMLMediaElement, tag: 'a' | 'v'): () => void {
  const onEvent = (e: Event) => {
    logPlayback(`m.${e.type}`, {
      el: tag,
      rs: el.readyState,
      ct: Math.floor(el.currentTime || 0),
      paused: el.paused,
      err: e.type === 'error' ? el.error?.code : undefined,
    });
  };
  for (const ev of MEDIA_EVENTS) el.addEventListener(ev, onEvent, { capture: true });

  const play = HTMLMediaElement.prototype.play;
  el.play = function loggedPlay(this: HTMLMediaElement) {
    logPlayback('play.call', { el: tag, rs: this.readyState, vis: document.visibilityState });
    const p = play.call(this);
    p.then(
      () => logPlayback('play.ok', { el: tag }),
      (e: unknown) => logPlayback('play.err', { el: tag, name: e instanceof DOMException ? e.name : 'error' }),
    );
    return p;
  };

  return () => {
    for (const ev of MEDIA_EVENTS) el.removeEventListener(ev, onEvent, { capture: true });
    delete (el as { play?: unknown }).play;
  };
}

let loadLogged = false;

/**
 * The service worker marks a page that it opened from its cache
 * (app/sw.js/route.ts). Read as this module loads, before React draws: when
 * React draws a page again it drops the mark, and the log then said `network`.
 */
const OPENED_FROM = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-from-cache')
  ? 'saved' : 'network';

/**
 * Logs the page's own lifecycle: the load (whether the browser DISCARDED the
 * page before it — Chromium's `document.wasDiscarded` — and whether this one is
 * the network's or the saved one, and after how many ms), visibility,
 * `pagehide`, `freeze`/`resume`, and the network. Returns the cleanup.
 *
 * The `load` line is written once per document, so a Fast Refresh re-running
 * the effect does not record a load that never happened.
 */
export function startPlaybackLog(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (!loadLogged) {
    loadLogged = true;
    const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    logPlayback('load', {
      date: new Date().toISOString().slice(0, 10),
      nav: nav?.type,
      discarded: (document as Document & { wasDiscarded?: boolean }).wasDiscarded,
      vis: document.visibilityState,
      // Where the page came from, and the ms from the start to its first byte.
      from: OPENED_FROM,
      // WebKit gives 0 for the first byte of a page from the worker.
      ms: nav && Math.round(nav.responseStart || nav.responseEnd),
    });
  }
  const onVis = () => logPlayback('vis', { state: document.visibilityState });
  const onHide = (e: PageTransitionEvent) => logPlayback('pagehide', { persisted: e.persisted });
  const onFreeze = () => logPlayback('freeze');
  const onResume = () => logPlayback('resume');
  const onOnline = () => logPlayback('net', { online: true });
  const onOffline = () => logPlayback('net', { online: false });
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pagehide', onHide);
  document.addEventListener('freeze', onFreeze);
  document.addEventListener('resume', onResume);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  return () => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pagehide', onHide);
    document.removeEventListener('freeze', onFreeze);
    document.removeEventListener('resume', onResume);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  };
}
