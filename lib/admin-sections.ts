// The sections of the admin dashboard (/admin): their names, groups and addresses.
//
// An IMPORT-FREE LEAF: `check:admin` loads it under `node --experimental-strip-types`,
// and the layout, the page, the shell and the player's chrome all read this one list.
//
// Each section has its own address, `/admin/<id>`. The ids are the tab hashes of the
// old one-page admin (`/admin#demu`), so an old link still finds its section
// (`sectionOfHash`).

export type AdminSectionId =
  | 'playlists' | 'found' | 'not-in-pi' | 'nostr' | 'banned'
  | 'demu' | 'new-music' | 'top'
  | 'clips'
  | 'stations';

export interface AdminSection {
  id: AdminSectionId;
  label: string;
  group: 'Playlists' | 'Hide lists' | 'Clips' | 'Live';
}

/** What this deploy has (read on the server: `adminSectionsHere`, lib/admin-gate.ts). */
export interface AdminFlags {
  /** The playlists switch. Off with an admin named: the hide lists alone. */
  playlists: boolean;
  nostr: boolean;
  /** The collector's finds (`foundTabOn`, lib/community/collect-rules.ts). */
  found: boolean;
  clips: boolean;
}

const SECTIONS: readonly (AdminSection & { on: (f: AdminFlags) => boolean })[] = [
  { id: 'playlists', label: 'Playlists', group: 'Playlists', on: (f) => f.playlists },
  { id: 'found', label: 'Found playlists', group: 'Playlists', on: (f) => f.found },
  { id: 'not-in-pi', label: 'Not in Podcast Index', group: 'Playlists', on: (f) => f.playlists },
  { id: 'nostr', label: 'Nostr playlists', group: 'Playlists', on: (f) => f.playlists && f.nostr },
  { id: 'banned', label: 'Banned', group: 'Playlists', on: (f) => f.playlists },
  { id: 'demu', label: 'DeMu', group: 'Hide lists', on: () => true },
  { id: 'new-music', label: 'New music', group: 'Hide lists', on: () => true },
  { id: 'top', label: 'Top', group: 'Hide lists', on: () => true },
  { id: 'clips', label: 'Clips', group: 'Clips', on: (f) => f.clips },
  { id: 'stations', label: 'Stations', group: 'Live', on: () => true },
];

/** The sections a deploy has, in menu order. */
export function adminSections(f: AdminFlags): AdminSection[] {
  return SECTIONS.filter((s) => s.on(f)).map(({ id, label, group }) => ({ id, label, group }));
}

export const adminHref = (id: AdminSectionId) => `/admin/${id}`;

/** True on the dashboard's own routes: no tab bar, no player, no footer there. */
export function isAdminPath(pathname: string | null | undefined): boolean {
  return pathname === '/admin' || !!pathname?.startsWith('/admin/');
}

/** The section an address names, or null (the overview, or a section this deploy lacks). */
export function sectionOfPath(pathname: string | null | undefined, sections: readonly AdminSection[]): AdminSection | null {
  const m = /^\/admin\/([a-z-]+)\/?$/.exec(pathname ?? '');
  return sections.find((s) => s.id === m?.[1]) ?? null;
}

/** The section an OLD `/admin#<tab>` link names, or null. */
export function sectionOfHash(hash: string, sections: readonly AdminSection[]): AdminSection | null {
  const id = hash.replace(/^#/, '');
  return sections.find((s) => s.id === id) ?? null;
}
