'use client';
import { useEffect, useMemo, useState } from 'react';
import { fetchClips } from '@/lib/community/clip-client';
import type { StoredClip } from '@/lib/community/clip-rules';
import { CLIPS_CHANGED } from './episode-clips';
import { MyClipsPage } from './my-clips-page';
import { useClipMakers } from './clip-maker';
import { ClipRow, resolveClipEpisode } from './clip-row';

/**
 * The Podcasts tab's Clips page: NEW CLIPS, every public clip newest first, then MY
 * CLIPS. ▶ plays a clip in place: the press looks its episode up (one read, at the press,
 * never one per row on load); the rest of the row opens the clip's page.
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
              <ClipRow key={c.id} clip={c} makers={makers} where="all" resolve={() => resolveClipEpisode(c)} />
            ))}
          </ul>
        )}
      </section>
      <MyClipsPage />
    </div>
  );
}
