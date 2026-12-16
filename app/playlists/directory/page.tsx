import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { PlaylistDirectory } from '@/components/playlist-directory';
import { BRAND } from '@/lib/brand';

// The playlist directory (Chad, 2026-12-16): every source `/playlists` shows, with its
// count, and how another app lists its playlists here (the spec, the two OPML files,
// the Nostr filter). The same shell and measure as `/playlists` (its page.tsx).
export const metadata: Metadata = {
  title: `Playlist directory — ${BRAND.displayName}`,
  description: 'Every music playlist this site lists, by where it was made, and how an app lists its own.',
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <MusicNav active="playlists" />
        <PlaylistDirectory />
      </main>
    </>
  );
}
