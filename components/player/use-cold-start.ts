'use client';

import { useEffect, useRef } from 'react';
import { isMusicItem, useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { savedEntry } from '@/lib/resume-position';
import { loadEpisodeFromFeed } from '@/lib/podcast-meta';
import { isMomentLink } from '@/lib/util';
import { logPlayback } from '@/lib/playback-log';
import { STREAM_MIN_SETTLE_SATS, accruedSats, isStaleLedger } from '@/lib/v4v/stream-ledger';

/** How long a cold start asks the feed about the live show before it shows the item from
 *  before the show. The bar is empty meanwhile, so not long; the show comes back at the
 *  next open. */
const LIVE_ASK_MS = 8_000;

/**
 * What the player holds when the page has loaded, and the two log lines of a cold start
 * (docs/ui.md, "A cold start: the first press").
 *
 * **A queue that survived a reload has to be reachable.** `current` is
 * in-memory and the queue is not, so every page load lands with items on disk
 * and nothing playing — and `<Player>` then renders nothing at all,
 * taking Up Next with it. Effects still run for a component that returns
 * null, which is what lets this work there; doing it in the store
 * initializer instead would paint a mini-bar on the client that the server
 * did not, which is a hydration mismatch.
 *
 * The episode that was in the player comes FIRST: the queue's head is only
 * the fallback, because it is not what somebody was listening to when they
 * played a feed row or a later queue row. Each no-ops once `current` is set.
 *
 * A LIVE ITEM comes before both. It is read from its feed again, because a copy from disk
 * names no payee, and only the feed says whether it is still live. Nothing is revealed
 * while the feed is asked, so no other item flashes in the mini-bar and only one stream
 * plays. Two records name it:
 * - `bmb:live_refresh`, a REFRESH of this tab (docs/ui.md, "A refresh picks a live stream
 *   back up"): it comes back playing if it played, with the full-screen player as it was.
 * - `bmb:live_last`, a COLD START: the phone ended the app. It comes back PAUSED, and only
 *   the listener's press starts it. An unanswered feed keeps the record.
 *   **Not while streamed sats wait on the disk** (`streamedSatsWait`): the streaming engine
 *   takes them over for whatever `current` names, paused or not, and a new song on air
 *   would send them before any press.
 * Ended, unreadable, or the listener already started something: the ordinary reveal.
 *
 * A MOMENT LINK beats it (`isMomentLink`): `?episode=…&t=90` opened in the
 * same tab inside the window is the listener starting something else, not a
 * refresh. <HomePage> plays the link only while nothing is current, so the
 * live item, whose feed often answered first, used to win.
 */
export function useColdStart(loadSearch: string, media: () => HTMLMediaElement | null): void {
  const mediaNow = useRef(media);
  mediaNow.current = media;
  // Before the reveal below, so that the first press is seen in every case.
  useEffect(() => logFirstSound(() => mediaNow.current()), []);

  useEffect(() => {
    let logged = false;
    const log = (held = false) => { if (!logged) logColdStart(held); logged = true; };
    const reveal = (held = false) => {
      useApp.getState().revealNowPlaying();
      useApp.getState().revealQueue();
      log(held);
    };
    const link = isMomentLink(loadSearch);
    const refresh = link ? null : storage.liveRefresh.get();
    const last = refresh || link ? null : storage.liveLast.get();
    const held = !!last && streamedSatsWait(last.guid);
    const live = refresh ?? (held ? null : last);
    if (!live) { reveal(held); return; }
    let cancelled = false;
    const timer = refresh ? undefined : setTimeout(() => reveal(), LIVE_ASK_MS);
    void loadEpisodeFromFeed(live.feedId, live.guid).then((r) => {
      if (cancelled) return;
      clearTimeout(timer);
      const app = useApp.getState();
      const onAir = r?.episode?.liveStatus === 'live' && !!r.episode.enclosureUrl;
      if (r && !onAir) storage.liveLast.clear();
      if (app.current) return;
      // Asked again: another tab can have streamed the show while the feed was read.
      if (!refresh && streamedSatsWait(live.guid)) { reveal(true); return; }
      if (r?.episode && onAir) {
        app.restoreLive(r.episode, r.podcast, { playing: live.playing, expanded: live.expanded });
        log();
      } else {
        reveal();
      }
    });
    return () => { cancelled = true; clearTimeout(timer); };
  }, [loadSearch]);
}

/** Whether the streaming engine could send its unsent balance for this item with no press:
 *  the balance is the item's own and under a day old (else `openContext` drops it), and one
 *  bucket holds the least that `settlePlan` sends. A paused item earns nothing more. */
function streamedSatsWait(guid: string): boolean {
  const l = storage.streamPending.get();
  return !!l && l.key.endsWith(`::${guid}`) && !isStaleLedger(l, Date.now())
    && Object.keys(l.buckets).some((b) => accruedSats(l, b) >= STREAM_MIN_SETTLE_SATS);
}

/** `cold`: what came back. `at` is the place in seconds, `age` the seconds since that place
 *  was written: a large one after a long listen says that the page slept. `held=1`: a live show
 *  stayed out, because streamed sats wait for it. */
function logColdStart(held: boolean): void {
  const s = useApp.getState();
  if (!s.current) { logPlayback('cold', { kind: 'none', held: held ? 1 : undefined }); return; }
  const { episode, podcast } = s.current;
  const saved = savedEntry(episode, podcast);
  logPlayback('cold', {
    kind: episode.liveStatus === 'live' ? 'live' : isMusicItem(s.current) ? 'song' : 'episode',
    at: Math.floor(s.positionSec),
    age: saved ? Math.round((Date.now() - saved.at) / 1000) : undefined,
    list: s.shuffle ? 'shuffle' : s.episodeQueue.length || s.keptQueue ? 'tracks' : s.listenQueue.length ? 'queue' : 'none',
    held: held ? 1 : undefined,
  });
}

/**
 * `cold.sound`, once: the first sound after the load. `load` and `press` are the seconds
 * since the load began and since the first press on play, `n` the presses it took, and
 * `same=0` another item than the one that came back. The element's clock must MOVE:
 * `play()` and `playing` have both been seen over silence.
 */
function logFirstSound(media: () => HTMLMediaElement | null): () => void {
  let first: string | number | null = null;
  let pressedAt: number | null = null;
  let presses = 0;
  let el: EventTarget | null = null;
  let clock = 0;
  const sec = (ms: number) => (ms / 1000).toFixed(1);
  const stop = () => { unsub(); document.removeEventListener('timeupdate', onTime, true); };
  const unsub = useApp.subscribe((s, prev) => {
    if (s.current && first === null) first = s.current.episode.id;
    if (s.isPlaying && !prev.isPlaying && !s.autoResumeKey) { presses++; pressedAt ??= performance.now(); }
  });
  function onTime(e: Event) {
    const m = e.target as HTMLMediaElement;
    const s = useApp.getState();
    if (m !== media() || m.paused || !s.current || !s.isPlaying) return;
    const moved = el === m && m.currentTime > clock && m.currentTime - clock < 2;
    el = m;
    clock = m.currentTime;
    if (!moved) return;
    stop();
    logPlayback('cold.sound', {
      load: sec(performance.now()),
      press: pressedAt === null ? undefined : sec(performance.now() - pressedAt),
      n: presses, at: Math.floor(clock), same: s.current.episode.id === first,
    });
  }
  document.addEventListener('timeupdate', onTime, true);
  return stop;
}
