'use client';

import { useApp } from '@/lib/store';
import { newBadgeText } from '@/lib/tabs';
import { useNewCounts } from '@/lib/use-new-counts';
import { SectionNav } from './section-nav';

/**
 * The Music switch — one row over the six pages the Music tab owns (layout B,
 * Chad, 2026-12-08: "there is a music section with this new music addition,
 * DeMu and playlist"). What each page shows, in the order Chad gave
 * (2026-12-14: "we need to kind of figure out what each of those tabs should
 * show people"):
 *
 * - New (`/music`, the tab lands here): EVERY new Podcasting 2.0 album and
 *   single with a value block, from every host, newest first — the master list.
 * - DeMu: the new DeMu albums.
 * - Playlists: the music playlists.
 * - Top: what the most people favorited.
 * - Following (`/music/for-you`): what is new from the reader's OWN music —
 *   new albums from the artists they follow, new tracks on the albums they
 *   saved. Not the master list.
 * - Library (`/music/saved`): what the reader favorited or downloaded.
 *
 * THE ORDER (Chad, 2026-12-15: "library should be the very far right item in
 * both"; "can we try to have the tabs that are similar in kind of the same
 * order?"): Music's own pages first, then the three pages Music and Podcasts
 * share in ONE order on both bars, Top · Following · Library, so Library is
 * always the last link. `<PodcastsNav>` keeps the same tail; change both.
 *
 * The words (2026-12-14): "For you" and "New" both read as "new for me", and
 * Chad could not tell the two apart ("new is new music and not necessarily
 * new for you"). For you became Following: one word, as Top and DeMu are, and
 * it says whose list it is. New keeps its word: beside Following it is the
 * list of everything, and a longer word ("Latest") does not fit the strip at
 * 320px (`<SectionNav>`, LONGER MUSIC WORDS). "Saved" became "Library" (his
 * word). The ids and the addresses did not change. The drawing and its rules
 * are `<SectionNav>`.
 */
// Every page here is prefetched IN FULL (`<SectionNav>`), its server render
// included, so each must stay a shell whose data loads in the browser.
const PAGES = [
  { id: 'new', href: '/music', label: 'New' },
  { id: 'demu', href: '/demu', label: 'DeMu' },
  { id: 'playlists', href: '/playlists', label: 'Playlists' },
  { id: 'top', href: '/music/most-favorited', label: 'Top' },
  { id: 'foryou', href: '/music/for-you', label: 'Following' },
  { id: 'saved', href: '/music/saved', label: 'Library' },
] as const;

export type MusicPage = (typeof PAGES)[number]['id'];

/**
 * Following carries the Music tab's number as a dot (`marks`, `<SectionNav>`):
 * the tab opens New, and the number belongs to Following. Read-only here —
 * Following itself marks its rows seen — and off when the menu's switch turns
 * the number off. Never on Following while it is open: the number goes as it
 * opens.
 */
export function MusicNav({ active }: { active: MusicPage }) {
  const { unseenMusic } = useNewCounts();
  const showBadge = useApp((s) => s.newBadge);
  const mark = showBadge && active !== 'foryou' ? newBadgeText(unseenMusic) : null;
  return <SectionNav label="Music" pages={PAGES} active={active} marks={{ foryou: mark }} />;
}
