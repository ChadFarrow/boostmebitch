'use client';

import { useApp } from '@/lib/store';
import { newBadgeText } from '@/lib/tabs';
import { useNewCounts } from '@/lib/use-new-counts';
import { SectionNav } from './section-nav';
import { CLIPS_ON } from '@/lib/clips-flag';

/**
 * The Podcasts switch — one row over the pages the Podcasts tab owns (mockup B
 * "no Library tab", Chad, 2026-12-08). What each page shows:
 *
 * - Recommended: the shows that the podrolls of the reader's saved shows list.
 * - Clips (alpha only): the listener clips.
 * - Top: the shows the most people favorited.
 * - Following (`/podcasts`, the tab lands here): new episodes of the shows the
 *   reader favorited.
 * - Library (`/podcasts/saved`): the shows, episodes and podcast downloads the
 *   reader keeps.
 *
 * The order is Chad's (2026-12-15), and Music's (`<MusicNav>`, THE ORDER):
 * this tab's own pages first, then the three pages both bars share in one
 * order, Top · Following · Library, so Library is the last link on both. The
 * tab still opens Following, though it is not the first link.
 *
 * The words (2026-12-14) are the Music switch's (`<MusicNav>` says why): "For
 * you" read like "Recommended" (both "picked for me"), so it became Following,
 * the same word as Music's list of what is new from what you follow. "Saved"
 * is Library, as on Music. The ids and the addresses did not change. The
 * drawing and its rules are `<SectionNav>`.
 */
// Every page here is prefetched IN FULL (`<SectionNav>`), its server render
// included, so each must stay a shell whose data loads in the browser.
const ALL_PAGES = [
  { id: 'recommended', href: '/podcasts/recommended', label: 'Recommended' },
  { id: 'clips', href: '/podcasts/clips', label: 'Clips' },
  { id: 'top', href: '/podcasts/most-favorited', label: 'Top' },
  { id: 'foryou', href: '/podcasts', label: 'Following' },
  { id: 'saved', href: '/podcasts/saved', label: 'Library' },
] as const;

export type PodcastsPage = (typeof ALL_PAGES)[number]['id'];
// Clips is alpha only (NEXT_PUBLIC_CLIPS): off, the switch is the four pages it was.
const PAGES = CLIPS_ON ? ALL_PAGES : ALL_PAGES.filter((p) => p.id !== 'clips');

/**
 * Following carries the Podcasts tab's number as a dot (`marks`), as
 * `<MusicNav>` does for its Following: on the other pages the number points
 * back at the page it belongs to. Never on Following while it is open — that page
 * clears it as it opens.
 */
export function PodcastsNav({ active }: { active: PodcastsPage }) {
  const { unseenEpisodes } = useNewCounts();
  const showBadge = useApp((s) => s.newBadge);
  const mark = showBadge && active !== 'foryou' ? newBadgeText(unseenEpisodes) : null;
  return <SectionNav label="Podcasts" pages={PAGES} active={active} marks={{ foryou: mark }} />;
}
