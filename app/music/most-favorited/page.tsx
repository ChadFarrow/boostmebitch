import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MostFavoritedPage } from '@/components/most-favorited-page';
import { MusicNav } from '@/components/music-nav';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Most favorited music — ${BRAND.displayName}`,
  description: 'The albums and singles the most people favorited on Nostr.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="top" />
        <MostFavoritedPage side="music" />
      </main>
    </>
  );
}
