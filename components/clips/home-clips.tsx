'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ScissorsIcon } from '@/components/icons';
import { CLIPS_ON } from '@/lib/clips-flag';
import { fetchClips } from '@/lib/community/clip-client';
import type { StoredClip } from '@/lib/community/clip-rules';
import { useClipMakers } from './clip-maker';
import { ClipRow } from './clip-row';
import { resolveClipEpisode } from './use-clip-play';
import { useUnblockedClips } from '@/lib/use-blocked';

/**
 * Home's "New clips" row (Chad, 2026-12-17: "the clips need to have their own section ...
 * kind of how we do shows or boost"; his pick: a short row on Home, above the boosts). The
 * five newest public clips, ▶ in place, and a link to Podcasts › Clips for the rest.
 *
 * It reads a CDN-cached list (`?recent=1&home=1`, lib/community/clip-cdn.ts): Home is opened
 * by everyone, and an uncached read here would wake the community database on every visit.
 * Every write drops the copy. Nothing at all while there is no clip, while it asks, or when it could not ask:
 * Home has no room for a "could not load" line about an extra.
 */
export function HomeClips() {
  const [read, setClips] = useState<StoredClip[] | null>(null);
  const clips = useUnblockedClips(read);
  useEffect(() => {
    if (!CLIPS_ON) return;
    let live = true;
    void fetchClips({ home: true }).then((c) => { if (live) setClips(c); });
    return () => { live = false; };
  }, []);
  const makers = useClipMakers(useMemo(() => (clips ?? []).map((c) => c.ownerPubkey), [clips]));
  if (!clips?.length) return null;
  return (
    <section aria-labelledby="home-clips-h" className="pb-6" data-home-clips>
      <div className="flex items-center justify-between gap-3">
        <h2 id="home-clips-h" className="font-display text-2xl flex items-center gap-2">
          <ScissorsIcon className="w-6 h-6 text-bolt" />
          New clips
        </h2>
        <Link href="/podcasts/clips" className="btn-ghost btn-compact min-h-11 inline-flex items-center" data-home-clips-all>
          ALL CLIPS
        </Link>
      </div>
      <ul className="flex flex-col divide-y divide-bone/10 mt-2">
        {clips.map((c) => (
          <ClipRow key={c.id} clip={c} makers={makers} where="all" resolve={() => resolveClipEpisode(c)} />
        ))}
      </ul>
    </section>
  );
}
