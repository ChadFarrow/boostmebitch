import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { AdminPlaylists } from '@/components/community/admin-playlists';
import { AdminDemuGenerators } from '@/components/admin-demu-generators';
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { BRAND } from '@/lib/brand';

// Two sections: community playlists, then the DeMu generator list (Chad, 2026-12-01).
// Both sit behind the playlists switch, as do their routes, so with it off the page is a 404.
export const metadata: Metadata = {
  title: `Admin — ${BRAND.displayName}`,
  robots: { index: false },
};

export default function Page() {
  if (!COMMUNITY_PLAYLISTS_ON) notFound();
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-4 pt-8">
        <AdminPlaylists />
        <AdminDemuGenerators />
      </main>
    </>
  );
}
