'use client';

import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { replaceHash } from '@/lib/view-history';
import { UnderlineTabs, tabPanelProps, type UnderlineTab } from '@/components/underline-tabs';
import { AdminPlaylists, type AdminPlaylistsView } from '@/components/community/admin-playlists';
import { AdminDemuGenerators } from '@/components/admin-demu-generators';

export type AdminTab = AdminPlaylistsView | 'demu';

const ALL_TABS: UnderlineTab<AdminTab>[] = [
  { id: 'playlists', label: 'Playlists' },
  { id: 'demu', label: 'DeMu' },
  { id: 'banned', label: 'Banned' },
  { id: 'not-in-pi', label: 'Not in PI' },
];
const DEMU_ONLY = ALL_TABS.filter((t) => t.id === 'demu');

/** The two reads behind the tabs: Playlists, Banned and Not in PI share ONE signed GET. */
type Source = 'playlists' | 'demu';
const sourceOf = (t: AdminTab): Source => (t === 'demu' ? 'demu' : 'playlists');

/** The tab a URL hash names, if this page has it; else the first tab. */
function tabOf(hash: string, tabs: UnderlineTab<AdminTab>[]): AdminTab {
  const id = hash.replace(/^#/, '');
  return tabs.find((t) => t.id === id)?.id ?? tabs[0]!.id;
}

/**
 * /admin: one section at a time under a tab strip (Chad, 2026-12-01: "Can I just
 * have tabs across the top for playlist, DeMu, and ban ... Just so I'm not
 * scrolling as much").
 *
 * - **Which tabs.** `playlistsOn` (the playlists switch, read by the server page)
 *   gives all four; with it off (production) the DeMu tab is the only one, and a
 *   hash naming another tab opens DeMu.
 * - **The tab is in the URL hash** (`#demu`), written with `replaceState`: a reload
 *   opens the same tab, the back button leaves the page in one step, and switching
 *   tabs adds no history entries.
 * - **Each read waits for its tab.** Nothing mounts until the hash is read, so
 *   `/admin#demu` never signs for the playlists list. A tab's first opening signs
 *   once (Playlists, Banned and Not in PI share one read; DeMu has its own) and
 *   its section then stays mounted, hidden, so a return to it signs nothing.
 * - **Signing in is here**, above every section: on production the DeMu tab is
 *   the whole page, so it cannot leave SIGN IN to the playlists section.
 */
export function AdminPage({ playlistsOn }: { playlistsOn: boolean }) {
  const tabs = playlistsOn ? ALL_TABS : DEMU_ONLY;
  const idBase = useId();
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const [mounted, setMounted] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  // `null` until the hash is read on the client: no section mounts before that.
  const [active, setActive] = useState<AdminTab | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<Source>>(new Set());

  const select = useCallback((t: AdminTab) => {
    setActive(t);
    setOpened((prev) => (prev.has(sourceOf(t)) ? prev : new Set(prev).add(sourceOf(t))));
  }, []);

  useEffect(() => {
    setMounted(true);
    select(tabOf(window.location.hash, tabs));
    // A hash typed into the address bar, or a link to another tab of this page.
    const onHash = () => select(tabOf(window.location.hash, tabs));
    window.addEventListener('hashchange', onHash);
    const timer = setTimeout(() => setGaveUp(true), 8000);
    return () => { window.removeEventListener('hashchange', onHash); clearTimeout(timer); };
  }, [select, tabs]);

  // A deep link to the last tab can open with it past the edge of a phone.
  useEffect(() => {
    if (!active) return;
    document.getElementById(`${idBase}-tab-${active}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, idBase]);

  const restoring = mounted && !identity && !gaveUp && !!storage.npub.get();
  const shown = active ?? tabs[0]!.id;

  let body: ReactNode;
  if (!active || (!identity && (restoring || !mounted))) {
    body = <p className="text-sm text-muted" role="status">Signing in…</p>;
  } else if (!identity) {
    body = (
      <>
        <p className="max-w-xl text-sm leading-relaxed text-bone/80">Sign in to use the admin page.</p>
        <button type="button" className="btn-bolt btn-compact mt-4" onClick={() => setSignInOpen(true)}>SIGN IN</button>
      </>
    );
  } else {
    body = (
      <>
        {opened.has('playlists') && playlistsOn && (
          <div hidden={sourceOf(active) !== 'playlists'}>
            <AdminPlaylists view={active === 'demu' ? 'playlists' : active} />
          </div>
        )}
        {opened.has('demu') && (
          <div hidden={active !== 'demu'}>
            <AdminDemuGenerators />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <h1 className="headline text-3xl sm:text-4xl">admin</h1>
      <UnderlineTabs
        className="mt-4"
        tabs={tabs}
        active={shown}
        idBase={idBase}
        onChange={(t) => { select(t); replaceHash(t); }}
      />
      <div {...tabPanelProps(idBase, shown)} className="pt-5">
        {body}
      </div>
    </>
  );
}
