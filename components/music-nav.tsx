import { SectionNav } from './section-nav';

/**
 * The Music switch — one row over the four pages the Music tab owns (layout B,
 * Chad, 2026-12-08: "there is a music section with this new music addition,
 * DeMu and playlist"): For you (new albums from the artists you follow), New
 * (every value-block album, newest first — the tab lands here), DeMu and
 * Playlists. The order is the mockup Chad picked. The drawing and its rules are
 * `<SectionNav>`.
 */
const PAGES = [
  { id: 'foryou', href: '/music/for-you', label: 'For you' },
  { id: 'new', href: '/music', label: 'New' },
  { id: 'demu', href: '/demu', label: 'DeMu' },
  { id: 'playlists', href: '/playlists', label: 'Playlists' },
] as const;

export type MusicPage = (typeof PAGES)[number]['id'];

export function MusicNav({ active }: { active: MusicPage }) {
  return <SectionNav label="Music" pages={PAGES} active={active} />;
}
