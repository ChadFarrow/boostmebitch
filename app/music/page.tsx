import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { NewMusicPage } from '@/components/new-music-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `New music — ${BRAND.displayName}`,
  description: 'Every Podcasting 2.0 album and single with a value block, from every host, newest first.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      {/* The same `max-w-7xl px-safe` measure every route under this header uses. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="new" />
        <NewMusicPage />
      </main>
    </>
  );
}
