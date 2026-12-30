import { tabForPath } from './tabs';
import type { ShowOrigin } from './use-list-handoff';

/**
 * The settings page: `/settings` is the list of groups, `/settings/<group>` is one group
 * (Chad, 2026-12-27, layout A). One list, so the routes, the page and every link agree.
 */
export const SETTINGS_PATH = '/settings';
export const SETTINGS_ORIGIN: ShowOrigin = { path: SETTINGS_PATH, label: 'settings' };

export const SETTINGS_GROUPS = {
  general: 'General',
  wallet: 'Wallet and payments',
  nostr: 'Nostr',
  favorites: 'Favorites',
  account: 'Account and key',
  help: 'Help',
} as const;
export type SettingsGroup = keyof typeof SETTINGS_GROUPS;

export const settingsHref = (group: SettingsGroup) => `${SETTINGS_PATH}/${group}`;
export const isSettingsGroup = (v: string): v is SettingsGroup => Object.hasOwn(SETTINGS_GROUPS, v);
/** The group that an address names, or null. */
export function groupOfPath(pathname: string | null): SettingsGroup | null {
  const v = pathname?.startsWith(`${SETTINGS_PATH}/`) ? pathname.slice(SETTINGS_PATH.length + 1) : '';
  return isSettingsGroup(v) ? v : null;
}

const TAB_WORDS = { home: 'home', music: 'music', podcasts: 'podcasts', live: 'live', upnext: 'up next' } as const;

/** The page a person leaves for the settings, and the words of its "← back to …". */
export function originOf(pathname: string, search = ''): ShowOrigin {
  const path = `${pathname}${search}`;
  if (pathname === '/favorites') return { path, label: 'favorites' };
  if (pathname === '/downloads') return { path, label: 'downloads' };
  // A show or an episode is on `/`, `/music/view` and `/podcasts/view`, named by its query.
  if (/[?&](podcast|album|feed|playlist|publisher)=/.test(search)) return { path, label: 'the show' };
  const tab = tabForPath(pathname);
  return { path, label: tab ? TAB_WORDS[tab] : 'the last page' };
}
