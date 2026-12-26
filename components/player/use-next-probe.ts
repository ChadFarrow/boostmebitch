'use client';

import { useEffect, useRef } from 'react';
import { isKnownGoneFile, useApp } from '@/lib/store';
import { epKey, episodeSound, isHlsUrl } from '@/lib/util';
import { logPlayback, playbackItemId } from '@/lib/playback-log';
import { downloadManager } from '@/lib/downloads/download-manager';
import type { ProbeAnswer } from '@/lib/signal-wait';
import type { Episode } from '@/lib/types';

/** How long before the end of a track the next one's file is checked. */
const PROBE_LEAD_SEC = 30;

/**
 * The upstream answers that mean the file is GONE. Deliberately narrow: a 403
 * may be hotlink protection the browser itself would pass, and a 5xx or a
 * timeout is the host's bad minute, not a deletion — those still go to the
 * element, and the error path (`skipDeadTrack`) is the fallback.
 */
const GONE = new Set([404, 410]);

// A file found gone goes into the store's `goneFiles` (memory only: a deleted
// file stays deleted for a session, and a reload asks again). It lives there,
// not here, because a press of ⏮/⏭ walks past it too (`listenerPassesOver`).
const markGone = (url: string) => useApp.getState().markFileGone(url);

/**
 * Checks the file a track ENDING would move to, ~30 s before the end, so a
 * dead one is passed over BEFORE the audio element loads it (`<Player>`'s
 * `advanceOnItsOwn`).
 *
 * WHY THE ERROR PATH WAS NOT ENOUGH: on an iPhone in the background a dead
 * file's load error ENDS the page's audio. WebKit makes an element's media
 * session inactive on a fatal load error, and a hidden page cannot start
 * audio again. `skipDeadTrack` moved on and the next track reported `playing`,
 * but it sat at 0:00 (Chad, 2026-11-13, #555 — three ordinary track changes in
 * the background had worked just before it). The page cannot ask the host
 * itself — most enclosure hosts send no CORS headers, and an opaque 410 looks
 * like a 200 — so it asks `/api/audio-probe`.
 *
 * `peekNextOnEnd` answers for the listen queue, the shuffle and an album, and
 * null for anything that stops when it ends. Once per item; never for a live
 * item, an HLS stream, or offline — and **never for a DOWNLOADED song**: a
 * download keeps its `https:` `enclosureUrl` and the source effect picks the
 * local bytes later (`localKeyFor`), so a 410 from its host says nothing about
 * whether it plays. With RSS Blue gone, every downloaded RSS Blue track was
 * being passed over while online (review of #545). `localKeyFor` answering
 * `undefined` (not hydrated yet) is not "no", so that is skipped too. Each
 * answer writes `probe item=… status=…` to the playback log.
 *
 * The file asked about is the one a hidden page plays, the item's SOUND (`episodeSound`).
 * When that one is gone the next is asked too: a video and its MP3 are often on one host,
 * and both go with it.
 */
/**
 * Did OUR server answer about this file? A load error (error 4) may skip only
 * then. A captive portal, Wi-Fi with no internet or a DNS failure keep
 * `navigator.onLine` true while EVERY file fails fast and looks dead, and the
 * skip drained a whole Up Next queue, saved, with no undo (review of #545).
 * An answer — any status, or the route's own JSON error — proves the network
 * reaches our server, so the failure was the file's. A portal's HTML page, a
 * failed fetch or a timeout is no answer (`none`). A 404/410 also marks the file gone.
 * What each answer means for the player: `afterProbe`, lib/signal-wait.ts.
 */
export async function probeFile(url: string): Promise<ProbeAnswer> {
  try {
    // `no-store`: the route's answer is cacheable for a minute, and a copy from the
    // browser's own cache says nothing about the network now.
    const r = await fetch(`/api/audio-probe?url=${encodeURIComponent(url)}`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    // Our own rate limit: no answer about the file, and a signal that works.
    if (r.status === 429) return 'none';
    const j: unknown = await r.json();
    if (!j || typeof j !== 'object') return 'none';
    const status = (j as { status?: unknown }).status;
    if (typeof status !== 'number') return typeof (j as { error?: unknown }).error === 'string' ? 'other' : 'none';
    if (GONE.has(status)) { markGone(url); return 'gone'; }
    return status >= 200 && status < 300 ? 'alive' : 'other';
  } catch {
    return 'none';
  }
}

/** `onNext`: the next item is known, and has not started. */
export function useNextProbe(duration: number, live: boolean, onNext: (episode: Episode) => void): void {
  const current = useApp((s) => s.current);
  const isPlaying = useApp((s) => s.isPlaying);
  const positionSec = useApp((s) => s.positionSec);
  const doneFor = useRef<string | null>(null);

  const key = current ? epKey(current.episode) : null;
  const left = Number.isFinite(duration) && duration > 0 ? duration - positionSec : Infinity;
  const due = !!key && isPlaying && !live && left > 0 && left <= PROBE_LEAD_SEC;

  useEffect(() => {
    if (!due || !key || doneFor.current === key) return;
    doneFor.current = key;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const next = useApp.getState().peekNextOnEnd();
    if (!next || next.episode.liveStatus) return;
    onNext(next.episode);
    const soundOf = () => episodeSound(next.episode, useApp.getState().goneFiles).source;
    const askable = (url: string) => /^https?:\/\//i.test(url) && !isHlsUrl(url) && !isKnownGoneFile(url);
    if (!askable(soundOf())) return;
    if (downloadManager.localKeyFor(next.episode) !== null) return;
    const item = playbackItemId(next.episode);
    // The feed decides how many files an item has, so not all of them are asked about.
    let left = 3;
    const ask = (url: string): Promise<void> => fetch(`/api/audio-probe?url=${encodeURIComponent(url)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { status?: unknown } | null) => {
        const status = typeof j?.status === 'number' ? j.status : null;
        logPlayback('probe', { item, status: status ?? 'none' });
        if (status === null || !GONE.has(status)) return;
        markGone(url);
        if (--left > 0 && askable(soundOf())) return ask(soundOf());
      });
    ask(soundOf()).catch(() => logPlayback('probe', { item, status: 'err' }));
  }, [due, key, onNext]);
}
