'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isAdminPath } from '@/lib/admin-sections';

/**
 * What belongs to the listener site and not to the admin dashboard: the hero, the
 * footer, the player and the tab bar (app/layout.tsx). On /admin it is not shown.
 *
 * `keep`: HIDDEN, NOT UNMOUNTED. <Player> owns the audio element, so taking it out of
 * the tree would stop the music and lose its place, and <TabBar> owns the keyboard
 * inset and the list places. Both stay mounted under `display: none`, so going to
 * /admin and back changes nothing. `contents` on every other route: the wrapper has no
 * box, so the fixed children lay out as they did without it.
 *
 * One root layout, on purpose. A second one (a route group) would make each step
 * between the site and /admin a full page load, which stops the music too.
 */
export function ListenerChrome({ children, keep = false }: { children: ReactNode; keep?: boolean }) {
  const admin = isAdminPath(usePathname());
  if (keep) return <div className={admin ? 'hidden' : 'contents'} data-listener-chrome={admin ? 'hidden' : 'shown'}>{children}</div>;
  return admin ? null : <>{children}</>;
}
