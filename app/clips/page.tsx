import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AppHeader } from '@/components/app-header';
import { RecentClips } from '@/components/clips/recent-clips';
import { BRAND } from '@/lib/brand';
import { CLIPS_FEED_PATH, CLIPS_FEED_URL } from '@/lib/clip-links';
import { CLIPS_ON } from '@/lib/clips-flag';

// `/clips`: the one page to point people to, "all the clips that are made on this site live
// here" (Chad, 2026-12-19). A PERMANENT PUBLIC ADDRESS, as `/clip/<id>` is. Everyone's clips
// only: Podcasts › Clips also shows the listener's own, and reading those asks their signer
// for a signature, which a visitor who followed a link must never meet.

export const metadata: Metadata = {
  title: `Clips — ${BRAND.displayName}`,
  description: 'Every moment that listeners clipped from a podcast, newest first.',
};

// The feed's one address is on Buddy. A test deploy links its own copy, because Buddy has no
// clips while the switch is on alpha only (app/feeds/clips.xml/route.ts).
const FEED_HREF = process.env.VERCEL_ENV === 'production' ? CLIPS_FEED_URL : CLIPS_FEED_PATH;

export default function Page() {
  if (!CLIPS_ON) notFound();
  return (
    <>
      {/* An element, not `metadata.alternates`: app/playlists/page.tsx says why. */}
      <link rel="alternate" type="application/rss+xml" title="Clips" href={FEED_HREF} />
      <AppHeader />
      <main className="max-w-7xl mx-auto px-safe pt-8">
        <div className="max-w-2xl" data-clips-page>
          <h1 className="headline text-3xl sm:text-4xl mb-1">clips<span className="text-bolt">.</span></h1>
          <p className="text-sm text-muted mb-4">
            Every moment that listeners clipped from a podcast, newest first. Press ▶ to play one.
          </p>
          <RecentClips showEpisode />
          <p className="mt-10 text-xs text-muted">
            For other apps:{' '}
            <a
              href={FEED_HREF}
              className="inline-flex min-h-[24px] items-center underline decoration-muted underline-offset-2 hover:text-bone"
              data-clips-feed-link
            >
              the RSS feed of all clips
            </a>
          </p>
          <p className="text-xs text-muted">
            Did you make a clip?{' '}
            <Link
              href="/podcasts/clips"
              className="inline-flex min-h-[24px] items-center underline decoration-muted underline-offset-2 hover:text-bone"
              data-clips-mine-link
            >
              See your own clips
            </Link>
          </p>
        </div>
      </main>
    </>
  );
}
