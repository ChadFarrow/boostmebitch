import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { PodcastsPage } from '@/components/new-lists';
import { PodcastsNav } from '@/components/podcasts-nav';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Podcasts you follow — ${BRAND.displayName}`,
  description: 'New episodes from the shows you favorited.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      {/* The same `max-w-7xl px-safe` measure every route under this header uses. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <PodcastsNav active="foryou" />
        <PodcastsPage />
      </main>
    </>
  );
}
