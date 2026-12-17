'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PodcastCover } from '@/components/podcast-cover';
import { fetchClips } from '@/lib/community/clip-client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import { CLIPS_CHANGED } from './episode-clips';
import { MyClipsPage } from './my-clips-page';
import { ClipMaker, useClipMakers } from './clip-maker';

/**
 * The Podcasts tab's Clips page: NEW CLIPS, every public clip newest first, then MY
 * CLIPS. A row opens the clip's page, where PLAY CLIP plays it (the row would have to
 * resolve the episode to play in place, one Podcast Index read per row).
 */
export function ClipsPage() {
  const [recent, setRecent] = useState<StoredClip[] | null | 'failed'>(null);
  useEffect(() => {
    let live = true;
    const read = () => { void fetchClips({ recent: true }).then((c) => { if (live) setRecent(c ?? 'failed'); }); };
    read();
    window.addEventListener(CLIPS_CHANGED, read);
    return () => { live = false; window.removeEventListener(CLIPS_CHANGED, read); };
  }, []);
  const makers = useClipMakers(useMemo(() => (Array.isArray(recent) ? recent.map((c) => c.ownerPubkey) : []), [recent]));
  return (
    <div className="max-w-2xl flex flex-col gap-10 pt-6">
      <section data-recent-clips>
        <h2 className="font-display text-2xl mb-1">New clips</h2>
        <p className="text-sm text-muted mb-4">Moments listeners clipped. Make one with ✂ CLIP in the player’s ⋯ menu.</p>
        {recent === null && <p className="text-sm text-muted" role="status">Loading clips…</p>}
        {recent === 'failed' && <p className="text-sm" role="alert">The clips could not be loaded. Check the connection and open this page again.</p>}
        {Array.isArray(recent) && recent.length === 0 && <p className="text-sm text-muted">No clips yet.</p>}
        {Array.isArray(recent) && recent.length > 0 && (
          <ul className="flex flex-col divide-y divide-bone/10">
            {recent.map((c) => (
              <li key={c.id}>
                <Link href={`/clip/${c.id}`} className="flex items-center gap-3 py-2 min-h-11" data-recent-clip={c.id}>
                  <PodcastCover
                    image={c.snapshot.episodeArt}
                    artwork={c.snapshot.showArt}
                    title={c.snapshot.showTitle || c.snapshot.episodeTitle}
                    seed={c.feedGuid}
                    lowPriority
                    className="w-12 h-12 shrink-0 rounded"
                  />
                  <span className="min-w-0 flex-1 flex flex-col">
                    <span className="text-sm text-bone break-words">{clipDisplayTitle(c)}</span>
                    <span className="text-xs text-muted truncate">
                      {c.snapshot.showTitle || c.snapshot.episodeTitle}
                      {' · '}<span className="font-mono">{clipTimeLabel(c.endSec - c.startSec)}</span>
                    </span>
                    {/* Its own line, never in the truncated one above: a cut line would drop
                        "(not verified)" and leave a typed name looking real. */}
                    <span className="text-xs text-muted break-words">
                      <ClipMaker clip={c} profiles={makers} />
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <MyClipsPage />
    </div>
  );
}
