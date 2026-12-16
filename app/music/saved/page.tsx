import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { SavedPage } from '@/components/saved-page';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Music library — ${BRAND.displayName}`,
  description: 'The albums, singles, playlists and artists you favorited, and the music on this device.',
};

// Precached by the service worker (app/sw.js/route.ts): offline, the Music tab
// opens here (`tabHref`, lib/tabs.ts), and its DOWNLOADED section plays from
// the device.
export default function Page() {
  return (
    <>
      <AppHeader />
      {/* The same `max-w-7xl px-safe` measure every route under this header uses. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="saved" />
        <SavedPage side="music" />
      </main>
    </>
  );
}
