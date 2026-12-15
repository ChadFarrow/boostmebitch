import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MostFavoritedPage } from '@/components/most-favorited-page';
import { PodcastsNav } from '@/components/podcasts-nav';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Most favorited podcasts — ${BRAND.displayName}`,
  description: 'The shows the most people favorited on Nostr.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <PodcastsNav active="top" />
        <MostFavoritedPage side="podcasts" />
      </main>
    </>
  );
}
