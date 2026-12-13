import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { PodcastsNav } from '@/components/podcasts-nav';
import { PodcastsRecommendedPage } from '@/components/podcasts-recommended-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Recommended podcasts — ${BRAND.displayName}`,
  description: 'Shows to try, recommended by the podcasts you saved.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <PodcastsNav active="recommended" />
        <PodcastsRecommendedPage />
      </main>
    </>
  );
}
