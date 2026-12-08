import { SectionNav } from './section-nav';

/**
 * The Library switch — one row over the two pages the Library tab owns since
 * layout B (Chad, 2026-12-08): /favorites and /downloads. /playlists was the
 * third page in layout E and moved to the Music tab (`<MusicNav>`). The drawing
 * and its rules are `<SectionNav>`.
 */
const PAGES = [
  { id: 'favorites', href: '/favorites', label: 'Favorites' },
  { id: 'downloads', href: '/downloads', label: 'Downloaded' },
] as const;

export type LibraryPage = (typeof PAGES)[number]['id'];

export function LibraryNav({ active }: { active: LibraryPage }) {
  return <SectionNav label="Library" pages={PAGES} active={active} />;
}
