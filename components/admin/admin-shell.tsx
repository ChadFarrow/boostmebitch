'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { BRAND } from '@/lib/brand';
import { SITE_STAGE } from '@/lib/beta';
import { adminHref, sectionOfHash, sectionOfPath, type AdminSection, type AdminSectionId } from '@/lib/admin-sections';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import { shortNpub } from '@/lib/nostr/profile-metadata';
import { NostrAuth } from '@/components/nostr-auth';
import { useSignOut } from '@/components/nostr-auth/use-sign-out';
import { AdminPlaylists, type AdminPlaylistsView } from '@/components/community/admin-playlists';
import { AdminCollect } from '@/components/community/admin-collect';
import { AdminNostrPlaylists } from '@/components/community/admin-nostr-playlists';
import { AdminHidesList } from '@/components/admin-demu-generators';
import { AdminTopHides } from '@/components/admin-top-hides';
import { StreamPulse } from '@/components/streaming-settings';
import { AdminClips } from '@/components/clips/admin-clips';
import { AdminStations } from '@/components/admin/admin-stations';
import type { AdminOverview } from '@/lib/admin-overview';
import { AdminCollection } from './admin-collection';
import { AdminOverviewPage, type OverviewLoad } from './admin-overview-page';
import { useCollectAdmin } from './use-collect-admin';

/** The reads behind the sections: Playlists, Banned and Not in Podcast Index share ONE signed GET. */
type Source = 'overview' | 'playlists' | Exclude<AdminSectionId, AdminPlaylistsView>;
const PLAYLIST_VIEWS: readonly AdminSectionId[] = ['playlists', 'banned', 'not-in-pi'];
const isPlaylistView = (id: AdminSectionId): id is AdminPlaylistsView => PLAYLIST_VIEWS.includes(id);
const sourceOf = (s: AdminSection | null): Source => (!s ? 'overview' : isPlaylistView(s.id) ? 'playlists' : s.id as Source);

const GROUPS: readonly AdminSection['group'][] = ['Playlists', 'Hide lists', 'Live', 'Clips'];

/**
 * The admin dashboard (app/admin/layout.tsx): a top bar with the one way back to the
 * site and the account, a menu (a column on a desktop, a MENU button on a phone), and
 * the section the address names. Plain and dense, made for work.
 *
 * - **It lives in the LAYOUT and draws every section itself**, from the address, so it
 *   stays mounted while the address changes. A section's first opening signs its read
 *   once; the section then stays mounted, hidden, and a return to it signs nothing.
 *   One page component per section would unmount it at each step, and a signer app
 *   would ask again every time.
 * - **An old `/admin#demu` link** goes to `/admin/demu` before anything is read. A hash
 *   this deploy has no section for opens the overview.
 * - **The gate is the server's.** The menu is names only; every list, count and switch
 *   comes from a route that checks the signature and ADMIN_NPUBS.
 * - **<NostrAuth> is mounted hidden**: it restores the sign-in and owns the sign-in
 *   window. Its account menu belongs to the listener site, so this bar has its own
 *   name and SIGN OUT.
 */
export function AdminShell({ sections, collecting }: { sections: AdminSection[]; collecting: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const [signOut, signOutEl] = useSignOut();
  const collect = useCollectAdmin();

  const section = sectionOfPath(pathname, sections);
  const source = sourceOf(section);
  const title = section?.label ?? 'Overview';

  // `ready`: the hash is read (the server cannot see it). No section mounts before that.
  const [ready, setReady] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<Source>>(new Set());
  /** The rest of the collection has reads of its own: not for Banned or Not in Podcast Index, which share the Playlists read. */
  const [collectionOpened, setCollectionOpened] = useState(false);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const onHash = () => {
      const s = window.location.pathname.replace(/\/$/, '') === '/admin' ? sectionOfHash(window.location.hash, sections) : null;
      if (s) router.replace(adminHref(s.id));
      else setReady(true);
    };
    onHash();
    window.addEventListener('hashchange', onHash);
    const timer = setTimeout(() => setGaveUp(true), 8000);
    return () => { window.removeEventListener('hashchange', onHash); clearTimeout(timer); };
  }, [router, sections]);

  useEffect(() => {
    setMenu(false);
    if (section) setReady(true);
    window.scrollTo(0, 0);
  }, [section]);

  useEffect(() => {
    if (!ready || !identity) return;
    setOpened((prev) => (prev.has(source) ? prev : new Set(prev).add(source)));
    if (section?.id === 'playlists') setCollectionOpened(true);
  }, [ready, identity, source, section]);

  // ---- the overview's one read ---------------------------------------------------
  const [overview, setOverview] = useState<{ pubkey: string; load: OverviewLoad } | null>(null);
  const started = useRef<string | null>(null);
  const readOverview = useCallback(async (pk: string) => {
    setOverview({ pubkey: pk, load: { s: 'loading' } });
    let load: OverviewLoad;
    try {
      const r = await signedFetch('/api/admin/overview', 'GET');
      const j = r.ok ? ((await r.json()) as AdminOverview) : null;
      load = r.status === 403 ? { s: 'forbidden' }
        : j && Array.isArray(j.counts) && Array.isArray(j.switches) ? { s: 'ok', data: j }
        : { s: 'error', why: 'Could not load the overview.' };
    } catch (e) {
      load = {
        s: 'error',
        why: e instanceof SignTimeoutError ? 'The signer did not answer.'
          : e instanceof NoSignerError ? 'No signer is connected.'
          : 'Could not load the overview.',
      };
    }
    setOverview({ pubkey: pk, load });
  }, []);
  useEffect(() => {
    if (!pubkey || !opened.has('overview') || started.current === pubkey) return;
    started.current = pubkey;
    void readOverview(pubkey);
  }, [pubkey, opened, readOverview]);
  const overviewLoad: OverviewLoad = overview && overview.pubkey === pubkey ? overview.load : { s: 'loading' };

  /** The number beside a section that waits for Chad, once the overview has answered. */
  const waiting = (id: AdminSectionId): number =>
    overviewLoad.s === 'ok'
      ? overviewLoad.data.counts.filter((c) => c.section === id && c.needsYou).reduce((n, c) => n + (c.n ?? 0), 0)
      : 0;

  const restoring = ready && !identity && !gaveUp && !!storage.npub.get();

  let body: ReactNode;
  if (!ready || (!identity && restoring)) {
    body = <p className="text-sm text-muted" role="status">Signing in…</p>;
  } else if (!identity) {
    body = (
      <>
        <p className="max-w-xl text-sm leading-relaxed text-bone/80">Sign in to use the admin page.</p>
        <button type="button" className="btn-bolt btn-compact mt-4" onClick={() => setSignInOpen(true)}>SIGN IN</button>
      </>
    );
  } else {
    const draw = (s: Source, el: ReactNode) => (opened.has(s) ? <div hidden={source !== s}>{el}</div> : null);
    const has = (id: AdminSectionId) => sections.some((x) => x.id === id);
    body = (
      <>
        {draw('overview', (
          <AdminOverviewPage load={overviewLoad} sections={sections} onReload={() => pubkey && void readOverview(pubkey)} />
        ))}
        {has('playlists') && draw('playlists', (
          <>
            <AdminPlaylists view={section && isPlaylistView(section.id) ? section.id : 'playlists'} />
            {collectionOpened && (
              <div hidden={section?.id !== 'playlists'}>
                <AdminCollection collect={collect} hasFound={has('found')} collecting={collecting} />
              </div>
            )}
          </>
        ))}
        {has('found') && draw('found', <AdminCollect collect={collect} />)}
        {has('nostr') && draw('nostr', <AdminNostrPlaylists />)}
        {draw('demu', <AdminHidesList list="demu" />)}
        {draw('new-music', <AdminHidesList list="new-music" />)}
        {draw('top', <AdminTopHides />)}
        {draw('stations', <AdminStations />)}
        {has('clips') && draw('clips', <AdminClips />)}
      </>
    );
  }

  const item = (href: string, label: string, current: boolean, n = 0) => (
    <li key={href}>
      <Link
        href={href}
        prefetch={false}
        onClick={() => setMenu(false)}
        aria-current={current ? 'page' : undefined}
        className={`flex min-h-11 items-center justify-between gap-2 border-l-2 px-3 text-sm transition md:min-h-9 ${
          current ? 'border-bolt bg-bone/5 text-bone' : 'border-transparent text-bone/75 hover:bg-bone/5 hover:text-bone'
        }`}
      >
        <span>{label}</span>
        {n > 0 && <span className="font-mono text-xs text-bolt" aria-label={`${n} waiting for you`}>{n}</span>}
      </Link>
    </li>
  );

  const who = identity ? identity.profile?.display_name?.trim() || identity.profile?.name?.trim() || shortNpub(identity.npub) : null;

  return (
    <div data-admin-shell className="min-h-[100dvh] px-safe pt-[env(safe-area-inset-top)]">
      <div className="hidden"><NostrAuth /></div>
      {signOutEl}
      <header className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-2">
        <p className="font-display text-lg leading-none">
          Admin
          <span className="ml-2 font-mono text-xs text-muted">{BRAND.displayName}{SITE_STAGE ? ` · ${SITE_STAGE}` : ''}</span>
        </p>
        <div className="ml-auto flex min-w-0 items-center gap-3 text-sm">
          {/* The player is hidden here, and it holds the only sign that streaming sats run
              (or failed, also with the sound paused). Money never moves unannounced. */}
          <span data-admin-stream className="contents"><StreamPulse /></span>
          <NowPlayingNote />
          {who && (
            <>
              <span className="hidden max-w-40 truncate text-muted sm:inline">{who}</span>
              <button type="button" className="min-h-8 text-muted hover:text-bone" onClick={() => void signOut()}>Sign out</button>
            </>
          )}
          <Link href="/" prefetch={false} data-admin-back className="btn-ghost btn-compact" aria-label="Back to the site">
            <span aria-hidden>← <span className="hidden sm:inline">Back to the </span>site</span>
          </Link>
        </div>
      </header>

      <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8">
        <div className="md:sticky md:top-0 md:self-start md:py-6">
          <button
            type="button"
            className="btn-ghost mt-3 flex w-full items-center justify-between md:hidden"
            aria-expanded={menu}
            aria-controls="admin-menu"
            data-admin-menu-button
            onClick={() => setMenu((m) => !m)}
          >
            <span>{title}</span>
            <span className="font-mono text-xs text-muted">{menu ? 'CLOSE' : 'MENU'}</span>
          </button>
          <nav id="admin-menu" aria-label="Admin" className={`${menu ? 'block' : 'hidden'} border-b border-line py-2 md:block md:border-0 md:py-0`}>
            <ul>{item('/admin', 'Overview', !section)}</ul>
            {GROUPS.map((g) => {
              const of = sections.filter((s) => s.group === g);
              return of.length > 0 && (
                <div key={g} className="mt-3">
                  <p className="px-3 pb-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{g}</p>
                  <ul>{of.map((s) => item(adminHref(s.id), s.label, section?.id === s.id, waiting(s.id)))}</ul>
                </div>
              );
            })}
          </nav>
        </div>
        <main className="min-w-0 max-w-5xl pb-16 pt-5 md:pt-6">
          <h1 className="mb-4 font-display text-2xl leading-tight">{title}</h1>
          {body}
        </main>
      </div>
    </div>
  );
}

/** Music that plays on goes on here with no player to stop it, so the bar has PAUSE while it plays. */
function NowPlayingNote() {
  const playing = useApp((s) => s.isPlaying && !!s.current);
  const toggle = useApp((s) => s.togglePlay);
  if (!playing) return null;
  return <button type="button" data-admin-pause className="min-h-8 text-muted hover:text-bone" onClick={toggle}>Pause audio</button>;
}
