import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { ArtistsPage } from '@/components/artists-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Artists you follow — ${BRAND.displayName}`,
  description: 'Every artist you follow, kept on this device.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe">
        <ArtistsPage />
      </main>
    </>
  );
}
