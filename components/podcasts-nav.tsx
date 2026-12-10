'use client';

import { useApp } from '@/lib/store';
import { newBadgeText } from '@/lib/tabs';
import { useNewCounts } from '@/lib/use-new-counts';
import { SectionNav } from './section-nav';

/**
 * The Podcasts switch — one row over the pages the Podcasts tab owns (mockup B
 * "no Library tab", Chad, 2026-12-08): For you (new episodes of the shows you
 * favorited — the tab lands here), Top (the shows the most people favorited),
 * Recommended (the shows that the podrolls of your saved shows list) and Saved
 * (the shows, episodes and podcast downloads you keep). The drawing and its
 * rules are `<SectionNav>`.
 */
const PAGES = [
  { id: 'foryou', href: '/podcasts', label: 'For you' },
  { id: 'top', href: '/podcasts/most-favorited', label: 'Top' },
  { id: 'recommended', href: '/podcasts/recommended', label: 'Recommended' },
  { id: 'saved', href: '/podcasts/saved', label: 'Saved' },
] as const;

export type PodcastsPage = (typeof PAGES)[number]['id'];

/**
 * For you carries the Podcasts tab's number as a dot (`marks`), as `<MusicNav>`
 * does for its For you: on Saved the number points back at the page it belongs
 * to. Never on For you while it is open — that page clears it as it opens.
 */
export function PodcastsNav({ active }: { active: PodcastsPage }) {
  const { unseenEpisodes } = useNewCounts();
  const showBadge = useApp((s) => s.newBadge);
  const mark = showBadge && active !== 'foryou' ? newBadgeText(unseenEpisodes) : null;
  return <SectionNav label="Podcasts" pages={PAGES} active={active} marks={{ foryou: mark }} />;
}
