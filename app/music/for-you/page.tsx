import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { MusicForYou } from '@/components/new-lists';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Music for you — ${BRAND.displayName}`,
  description: 'New albums from the artists you follow.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="foryou" />
        <MusicForYou />
      </main>
    </>
  );
}
