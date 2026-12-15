import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { PodcastsNav } from '@/components/podcasts-nav';
import { ClipsPage } from '@/components/clips/clips-page';
import { BRAND } from '@/lib/brand';
import { CLIPS_ON } from '@/lib/clips-flag';

// The Podcasts tab's Clips page (Chad, 2026-12-12: "saved in the Podcast tab so you can
// see yours and others that people have made", as the playlists are): new public clips
// by everyone, then the listener's own. Alpha only: 404 unless NEXT_PUBLIC_CLIPS=on.
export const metadata: Metadata = {
  title: `Clips — ${BRAND.displayName}`,
  description: 'Moments from podcast episodes, clipped by listeners.',
};

export default function Page() {
  if (!CLIPS_ON) notFound();
  return (
    <>
      <AppHeader />
      {/* The same `max-w-7xl px-safe` measure every route under this header uses. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <PodcastsNav active="clips" />
        <ClipsPage />
      </main>
    </>
  );
}
