import type { Metadata } from 'next';
import { AppHeader } from '@/components/app-header';
import { MusicNav } from '@/components/music-nav';
import { PlaylistsPage } from '@/components/playlists-page';
import { BRAND } from '@/lib/brand';
import { adminCollecting } from '@/lib/admin-gate';
import { COMMUNITY_FEED_ORIGIN, COMMUNITY_FEEDS_ON } from '@/lib/curated-playlists';
import { PUBLIC_OPML_LISTS } from '@/lib/opml';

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

// The OPML files that hold these playlists, for other apps and AI agents (Chad,
// 2026-12-18: "make sure other peoples agents can find that info easily"). This page
// draws its rows in the browser, so a plain GET carries none of them: the `<link>`s
// and the one line at the foot are what such a reader can follow. None while the
// community feeds are off, when the files answer 404.
const OPML_LISTS = COMMUNITY_FEEDS_ON
  ? PUBLIC_OPML_LISTS.map((l) => ({ url: `${COMMUNITY_FEED_ORIGIN}${l.path}`, title: l.title }))
  : [];

export const metadata: Metadata = {
  title: `Music playlists — ${BRAND.displayName}`,
  description: 'Podcasting 2.0 music playlists — tracks from hundreds of independent feeds.',
};

export default function Page() {
  return (
    <>
      {/* Elements, not `metadata.alternates`: Next streams a page's metadata into the
          BODY for a reader it does not know as a bot, and React puts these in <head>. */}
      {OPML_LISTS.map((l) => (
        <link key={l.url} rel="alternate" type="text/x-opml" title={l.title} href={l.url} />
      ))}
      <AppHeader />
      {/* `max-w-7xl px-safe` — the same measure `/favorites` and every <HomePage>
          section uses. The three routes share a header pinned to that measure,
          so anything narrower starts the content at a different left edge than
          the header above it. */}
      {/* The least height: with the lists still loading, the page is long enough to put
          `#my-playlists` (the account menu's row) at the top. */}
      <main className="max-w-7xl mx-auto px-safe pt-8 min-h-[calc(100dvh+16rem)]">
        <MusicNav active="playlists" />
        <PlaylistsPage collected={adminCollecting()} />
        {OPML_LISTS.length > 0 && (
          <p className="mt-10 px-1 text-xs text-muted">
            For other apps:{' '}
            <a
              href={OPML_LISTS[0].url}
              className="inline-flex min-h-[24px] items-center underline decoration-muted underline-offset-2 hover:text-bone"
            >
              {OPML_LISTS[0].title}
            </a>
          </p>
        )}
      </main>
    </>
  );
}
