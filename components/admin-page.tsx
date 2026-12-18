'use client';

import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { replaceHash } from '@/lib/view-history';
import { UnderlineTabs, tabPanelProps, type UnderlineTab } from '@/components/underline-tabs';
import { AdminPlaylists, type AdminPlaylistsView } from '@/components/community/admin-playlists';
import { AdminHidesList } from '@/components/admin-demu-generators';
import { AdminTopHides } from '@/components/admin-top-hides';
import { AdminClips } from '@/components/clips/admin-clips';
import { CLIPS_ON } from '@/lib/clips-flag';
import { AdminNostrPlaylists } from '@/components/community/admin-nostr-playlists';
import { NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { AdminCollect } from '@/components/community/admin-collect';

export type AdminTab = AdminPlaylistsView | 'demu' | 'new-music' | 'top' | 'clips' | 'nostr' | 'found';

const ALL_TABS: UnderlineTab<AdminTab>[] = [
  { id: 'playlists', label: 'Playlists' },
  { id: 'demu', label: 'DeMu' },
  { id: 'new-music', label: 'New music' },
  { id: 'top', label: 'Top' },
  { id: 'banned', label: 'Banned' },
  { id: 'not-in-pi', label: 'Not in PI' },
];
/** The red X lists: one set of X's (`demu_hides`), each picked from its own list. */
const X_TABS: readonly AdminTab[] = ['demu', 'new-music', 'top'];
const isXTab = (t: AdminTab): t is 'demu' | 'new-music' | 'top' => X_TABS.includes(t);
/** Where the playlists switch is off (production): the red X lists only. */
const DEMU_ONLY = ALL_TABS.filter((t) => isXTab(t.id));
/** Listener clips (alpha only, `NEXT_PUBLIC_CLIPS=on`): a Clips tab right after Playlists. */
const CLIPS_TAB: UnderlineTab<AdminTab> = { id: 'clips', label: 'Clips' };
const withClips = (tabs: UnderlineTab<AdminTab>[]) => (CLIPS_ON ? [tabs[0]!, CLIPS_TAB, ...tabs.slice(1)] : tabs);
/** Nostr-only playlists (`NEXT_PUBLIC_NOSTR_PLAYLISTS=on`): their moderation list, last. */
const NOSTR_TAB: UnderlineTab<AdminTab> = { id: 'nostr', label: 'Nostr playlists' };
const PLAYLISTS_TABS = NOSTR_PLAYLISTS_ON ? [...withClips(ALL_TABS), NOSTR_TAB] : withClips(ALL_TABS);
const X_ONLY_TABS = withClips(DEMU_ONLY);
/** The collector's finds (lib/community/collect.ts): only while a collect switch is on, or on beta (`foundTabOn`), last. */
const FOUND_TAB: UnderlineTab<AdminTab> = { id: 'found', label: 'Found' };

/** The reads behind the tabs: Playlists, Banned and Not in PI share ONE signed GET; each red X list has its own. */
type Source = 'playlists' | 'demu' | 'new-music' | 'top' | 'clips' | 'nostr' | 'found';
const sourceOf = (t: AdminTab): Source => (isXTab(t) || t === 'clips' || t === 'nostr' || t === 'found' ? t : 'playlists');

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
 *   gives all five; with it off (production) DeMu and New music are the only
 *   tabs (the two red X lists, one set of X's), and a hash naming another tab
 *   opens DeMu. With the clips switch on (alpha), a Clips tab follows the first.
 *   `collectOn` (a COMMUNITY_COLLECT_* switch, or beta) adds Found, the collector's finds, last.
 * - **The tab is in the URL hash** (`#demu`), written with `replaceState`: a reload
 *   opens the same tab, the back button leaves the page in one step, and switching
 *   tabs adds no history entries.
 * - **Each read waits for its tab.** Nothing mounts until the hash is read, so
 *   `/admin#demu` never signs for the playlists list. A tab's first opening signs
 *   once (Playlists, Banned and Not in PI share one read; DeMu and New music
 *   each have their own) and
 *   its section then stays mounted, hidden, so a return to it signs nothing.
 * - **Signing in is here**, above every section: on production the two red X
 *   tabs are the whole page, so it cannot leave SIGN IN to the playlists section.
 */
export function AdminPage({ playlistsOn, collectOn = false }: { playlistsOn: boolean; collectOn?: boolean }) {
  const tabs = useMemo(() => [...(playlistsOn ? PLAYLISTS_TABS : X_ONLY_TABS), ...(collectOn ? [FOUND_TAB] : [])], [playlistsOn, collectOn]);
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
            <AdminPlaylists view={isXTab(active) || active === 'clips' || active === 'nostr' || active === 'found' ? 'playlists' : active} />
          </div>
        )}
        {opened.has('clips') && CLIPS_ON && (
          <div hidden={active !== 'clips'}>
            <AdminClips />
          </div>
        )}
        {opened.has('nostr') && NOSTR_PLAYLISTS_ON && playlistsOn && (
          <div hidden={active !== 'nostr'}>
            <AdminNostrPlaylists />
          </div>
        )}
        {opened.has('demu') && (
          <div hidden={active !== 'demu'}>
            <AdminHidesList list="demu" />
          </div>
        )}
        {opened.has('new-music') && (
          <div hidden={active !== 'new-music'}>
            <AdminHidesList list="new-music" />
          </div>
        )}
        {opened.has('top') && (
          <div hidden={active !== 'top'}>
            <AdminTopHides />
          </div>
        )}
        {opened.has('found') && collectOn && (
          <div hidden={active !== 'found'}>
            <AdminCollect />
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
