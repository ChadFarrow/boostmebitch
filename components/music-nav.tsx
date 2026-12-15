'use client';

import { useApp } from '@/lib/store';
import { newBadgeText } from '@/lib/tabs';
import { useNewCounts } from '@/lib/use-new-counts';
import { SectionNav } from './section-nav';

/**
 * The Music switch — one row over the five pages the Music tab owns (layout B,
 * Chad, 2026-12-08: "there is a music section with this new music addition,
 * DeMu and playlist"): For you (new albums from the artists you follow), New
 * (every value-block album, newest first — the tab lands here), DeMu,
 * Playlists, and Saved (what the reader favorited or downloaded; mockup B "no
 * Library tab", the same day). The order is the mockups Chad picked. The
 * drawing and its rules are `<SectionNav>`.
 */
// Every page here is prefetched IN FULL (`<SectionNav>`), its server render
// included, so each must stay a shell whose data loads in the browser.
const PAGES = [
  { id: 'foryou', href: '/music/for-you', label: 'For you' },
  { id: 'new', href: '/music', label: 'New' },
  { id: 'top', href: '/music/most-favorited', label: 'Top' },
  { id: 'demu', href: '/demu', label: 'DeMu' },
  { id: 'playlists', href: '/playlists', label: 'Playlists' },
  { id: 'saved', href: '/music/saved', label: 'Saved' },
] as const;

export type MusicPage = (typeof PAGES)[number]['id'];

/**
 * For you carries the Music tab's number as a dot (`marks`, `<SectionNav>`): the
 * tab opens New music, and the number belongs to For you. Read-only here — For
 * you itself marks its rows seen — and off when the menu's switch turns the
 * number off. Never on For you while it is open: the number goes as it opens.
 */
export function MusicNav({ active }: { active: MusicPage }) {
  const { unseenMusic } = useNewCounts();
  const showBadge = useApp((s) => s.newBadge);
  const mark = showBadge && active !== 'foryou' ? newBadgeText(unseenMusic) : null;
  return <SectionNav label="Music" pages={PAGES} active={active} marks={{ foryou: mark }} />;
}
