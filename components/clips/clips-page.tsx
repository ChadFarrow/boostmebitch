'use client';
import { MyClipsPage } from './my-clips-page';
import { RecentClips } from './recent-clips';

/**
 * The Podcasts tab's Clips page: NEW CLIPS, every public clip newest first, then MY
 * CLIPS. `/clips` is the same public list alone, the address for other people.
 */
export function ClipsPage() {
  return (
    <div className="max-w-2xl flex flex-col gap-10 pt-6">
      <section data-recent-clips>
        <h2 className="font-display text-2xl mb-1">New clips</h2>
        <p className="text-sm text-muted mb-4">Moments listeners clipped. Make one with ✂ CLIP in the player’s ⋯ menu.</p>
        <RecentClips />
      </section>
      <MyClipsPage />
    </div>
  );
}
