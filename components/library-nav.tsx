import { SectionNav } from './section-nav';

/**
 * The Library switch — one row over /favorites and /downloads. They were the
 * Library tab's pages in layout B (Chad, 2026-12-08); the tab went the same day
 * (mockup B, the Saved pages), and each page is now reached from Music › Saved
 * and Podcasts › Saved (`components/saved-page.tsx`). The switch stays so one
 * is a tap from the other until /favorites keeps only the list. /playlists was
 * the third page in layout E and moved to the Music tab (`<MusicNav>`). The
 * drawing and its rules are `<SectionNav>`.
 */
// Every page here is prefetched IN FULL (`<SectionNav>`), its server render
// included, so each must stay a shell whose data loads in the browser.
const PAGES = [
  { id: 'favorites', href: '/favorites', label: 'Favorites' },
  { id: 'downloads', href: '/downloads', label: 'Downloaded' },
] as const;

export type LibraryPage = (typeof PAGES)[number]['id'];

/**
 * NOT PINNED, unlike the Music and Podcasts switches: `/favorites` pins its own
 * "Go to section" row under the app header, and a second pinned row there
 * would cover it (`e2e:layout` section 12).
 */
export function LibraryNav({ active }: { active: LibraryPage }) {
  return <SectionNav label="Library" pages={PAGES} active={active} pin={false} />;
}
