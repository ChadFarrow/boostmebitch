import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { AdminPage } from '@/components/admin-page';
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { adminPageOn } from '@/lib/admin-gate';
import { collectSwitches, foundTabOn } from '@/lib/community/collect-rules';
import { IS_BETA } from '@/lib/beta';
import { BRAND } from '@/lib/brand';

// Tabs: Playlists, DeMu, Banned, Not in PI (Chad, 2026-12-01: "Can I just have tabs
// across the top ... Just so I'm not scrolling as much"). The playlists tabs exist
// only where the playlists switch is on; the DeMu tab wherever an admin is named
// (lib/admin-gate.ts). With neither, the page is a 404.
export const metadata: Metadata = {
  title: `Admin — ${BRAND.displayName}`,
  robots: { index: false },
};

export default function Page() {
  if (!adminPageOn()) notFound();
  return (
    <>
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <AdminPage playlistsOn={COMMUNITY_PLAYLISTS_ON} collectOn={foundTabOn(collectSwitches(process.env), IS_BETA)} />
      </main>
    </>
  );
}
