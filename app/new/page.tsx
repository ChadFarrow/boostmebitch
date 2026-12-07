import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { NewPage } from '@/components/new-page';
import { BRAND } from '@/lib/brand';

// The New tab (layout E, 2026-12-05): new episodes from favorited shows and new
// albums from followed artists, which used to open /favorites. It renders
// <AppHeader> like /listen and /favorites, so the wallet stays reachable here.
// No bottom padding: the layout footer is the one clearance for the
// mini-player and the dock (docs/ui.md).
export const metadata: Metadata = {
  title: `New — ${BRAND.displayName}`,
  description: 'New episodes from the shows you favorited, and new albums from the artists you follow.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      {/* The same `max-w-7xl px-4` measure every other route under this header uses. */}
      <main className="max-w-7xl mx-auto px-4 pt-8">
        <NewPage />
      </main>
    </>
  );
}
