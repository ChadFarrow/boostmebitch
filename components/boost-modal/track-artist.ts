'use client';
import { useEffect, useState } from 'react';
import type { ValueTimeSplit } from '@/lib/types';
import type { LiveTarget } from '@/lib/v4v/live-value';
import { fetchRemoteItemParent, livePlayedKey, livePlayedSnapshot } from '@/lib/live-played';

/**
 * Who made the track, for the note's `🎵` line and the sheet's header — display
 * only. Podcast Index carries `author` on the FEED record, so neither a resolved
 * window nor a live block has it; the played list may already have asked, and
 * otherwise this asks `/api/remote-item`. The note starts it when the boost is
 * sent, so it runs while the wallet pays; undefined on any miss.
 *
 * Moved here from `./index.tsx` unchanged, so the header and the note name the
 * artist by one rule.
 */
export async function noteTrackArtist(split: ValueTimeSplit, t: LiveTarget | null): Promise<string | undefined> {
  if (split.artist) return split.artist;
  if (t?.split === split) {
    const key = livePlayedKey(t);
    const row = livePlayedSnapshot(t.guid).find((p) => p.key === key);
    if (row?.split.artist) return row.split.artist;
  }
  const feedGuid = split.remoteItem?.feedGuid;
  const itemGuid = split.remoteItem?.itemGuid;
  if (!feedGuid || !itemGuid) return undefined;
  return (await fetchRemoteItemParent(feedGuid, itemGuid))?.artist;
}

/**
 * The artist of the track the sheet names, for its header. DISPLAY ONLY: it
 * never gates Send and never reaches a leg — a feed's word about itself, as
 * `ValueTimeSplit.artist` says.
 *
 * Keyed on the track's identity, so a live show moving to the next song drops
 * the old artist at once instead of printing it under the new title while the
 * new lookup is out. `/api/remote-item` answers with `max-age=600`, so the
 * note's own lookup at Send reads the browser's copy.
 */
export function useTrackArtist(split: ValueTimeSplit | null, t: LiveTarget | null): string | undefined {
  const key = split
    ? `${split.remoteItem?.feedGuid ?? ''}|${split.remoteItem?.itemGuid ?? ''}|${split.title ?? ''}`
    : '';
  const [found, setFound] = useState<{ key: string; artist?: string }>({ key: '' });
  useEffect(() => {
    if (!split) return;
    let cancelled = false;
    noteTrackArtist(split, t)
      .then((artist) => { if (!cancelled) setFound({ key, artist }); })
      .catch(() => { /* a miss is ordinary: the header names the track alone */ });
    return () => { cancelled = true; };
    // `key` is the track's identity; `split` and `t` are read for it only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!split) return undefined;
  return split.artist ?? (found.key === key ? found.artist : undefined);
}
