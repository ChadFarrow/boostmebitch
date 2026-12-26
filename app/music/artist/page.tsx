import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { ArtistPage } from '@/components/artist-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Artist — ${BRAND.displayName}`,
  description: 'An artist’s albums, newest first.',
};

// `?feed=<artist feed URL>`, read in the browser: the document is the same
// shell for every artist, so the service worker can keep it (app/sw.js/route.ts).
export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe">
        <ArtistPage />
      </main>
    </>
  );
}
