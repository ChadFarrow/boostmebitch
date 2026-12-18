import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { PlaylistsPage } from '@/components/playlists-page';
import { BRAND } from '@/lib/brand';
import { adminCollecting } from '@/lib/admin-gate';

// A real route rather than another branch of `<HomePage>`'s store-driven view
// switch, for the same reason `/favorites` is one: the collection had no URL to
// give anyone. It opened as an aside on `/` behind a `?publisher=` param that
// `history.replaceState` wrote, so it was neither a page you could bookmark nor
// one the back button could leave.
//
// `/` keeps that aside — a third-party publisher feed found by searching still
// opens in place, and every `?publisher=` link already shared keeps working.
// This route is the curated collection only.
//
// The app-global <Player> is mounted in app/layout.tsx, so navigating here from
// a playing episode does not interrupt it. No bottom padding: the layout
// footer is the one clearance for the mini-player and the dock (docs/ui.md).
export const metadata: Metadata = {
  title: `Music playlists — ${BRAND.displayName}`,
  description: 'Podcasting 2.0 music playlists — tracks from hundreds of independent feeds.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      {/* `max-w-7xl px-safe` — the same measure `/favorites` and every <HomePage>
          section uses. The three routes share a header pinned to that measure,
          so anything narrower starts the content at a different left edge than
          the header above it. */}
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="playlists" />
        <PlaylistsPage collected={adminCollecting()} />
      </main>
    </>
  );
}
