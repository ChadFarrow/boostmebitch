'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BRAND } from '@/lib/brand';
import { COMMUNITY_PLAYLISTS_ON, COMMUNITY_PLAYLIST_APPS } from '@/lib/curated-playlists';
import { MUSICL_PUBLISHER_URL, loadCollection } from '@/lib/playlist-collection';
import { fetchCommunityPlaylistsState } from '@/lib/community/client';
import { NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { feedUrlKey } from '@/lib/util';
import {
  DIRECTORY_OPML_URL, PLAYLISTS_NOSTR_FILTER, PLAYLISTS_OPML_URL, PLAYLISTS_SPEC_URL,
} from '@/lib/playlist-directory-links';

// `/playlists/directory` (Chad, 2026-12-16): every source `/playlists` shows, each
// with its count, then "List your app's playlists here" for the builders of other
// apps: the spec, the two OPML files and the Nostr filter.
//
// EVERY COUNT IS A CLAIM ABOUT ONE SOURCE, and the sources load and fail apart, so
// each row has its own state: loading, a number, "couldn't count" with RETRY, or the
// reason it has no number (the store is off here). A number is never printed over a
// failure, and "0" never stands for "could not read" (the `/playlists` rule).
// The counts come from the reads `/playlists` makes, never a third copy of a list.

/** One source's count, or why there is none. `atLeast`: the read stops at a cap. */
type Count =
  | { state: 'loading' }
  | { state: 'done'; n: number; atLeast?: boolean }
  | { state: 'failed' }
  | { state: 'off'; why: string };

/** `listPlaylists` answers at most this many rows, so a full answer means "this many or more". */
const STORE_LIST_CAP = 200;
/** How many Nostr playlists one scan reads (`scanNostrPlaylists`). */
const NOSTR_SCAN_LIMIT = 200;

async function countStore(): Promise<Count> {
  const s = await fetchCommunityPlaylistsState();
  if (!s) return { state: 'failed' };
  if (!s.configured) return { state: 'off', why: 'saving playlists is off on this site' };
  return { state: 'done', n: s.playlists.length, atLeast: s.playlists.length >= STORE_LIST_CAP };
}

async function countCurated(): Promise<Count> {
  const c = await loadCollection(MUSICL_PUBLISHER_URL);
  return c ? { state: 'done', n: c.listed } : { state: 'failed' };
}

/** The Nostr-only playlists `/playlists` lists under Everyone: the scan, less what moderation hides. */
async function countNostr(): Promise<Count> {
  const m = await import('@/lib/nostr/playlists');
  const mod = await m.readModeration();
  if (mod.state === 'none') return { state: 'off', why: 'listed once this site has a moderator' };
  if (mod.state !== 'ok') return { state: 'failed' };
  const r = await m.scanNostrPlaylists({ limit: NOSTR_SCAN_LIMIT });
  const rows = r.rows.filter((x) => !m.moderationHidesRow(mod.mod, x));
  return { state: 'done', n: rows.length, atLeast: !r.complete || r.rows.length >= NOSTR_SCAN_LIMIT };
}

type Key = 'store' | 'curated' | 'nostr';
const LOADERS: Record<Key, () => Promise<Count>> = { store: countStore, curated: countCurated, nostr: countNostr };

const plural = (n: number) => (n === 1 ? '1 playlist' : `${n.toLocaleString()} playlists`);

/** A link inside the page's text: 24 px tall, so it is a touch target of its own. */
const LINK = 'inline-flex items-center min-h-[24px] underline decoration-muted/50 underline-offset-2 hover:text-bone';

export function PlaylistDirectory() {
  const [counts, setCounts] = useState<Record<Key, Count>>({
    store: { state: 'loading' }, curated: { state: 'loading' }, nostr: { state: 'loading' },
  });

  const load = useCallback((k: Key) => {
    setCounts((c) => ({ ...c, [k]: { state: 'loading' } }));
    void LOADERS[k]()
      .catch((): Count => ({ state: 'failed' }))
      .then((v) => setCounts((c) => ({ ...c, [k]: v })));
  }, []);

  useEffect(() => {
    if (COMMUNITY_PLAYLISTS_ON) load('store');
    load('curated');
    if (NOSTR_PLAYLISTS_ON) load('nostr');
  }, [load]);

  /** One source row: its name, what it is, and its count (or its state). */
  const row = (key: string, name: string, about: string, count: Count, retry?: () => void) => (
    <li key={key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 border-b border-line" data-directory-source={key}>
      <div className="min-w-0">
        <div className="font-display text-base">{name}</div>
        <div className="text-xs text-muted">{about}</div>
      </div>
      <div className="text-[11px] uppercase tracking-widest text-muted flex items-center gap-3" data-directory-count={count.state}>
        {count.state === 'loading' && 'counting…'}
        {count.state === 'done' && (count.atLeast ? `${count.n.toLocaleString()} or more` : plural(count.n))}
        {count.state === 'off' && <span className="normal-case tracking-normal">{count.why}</span>}
        {count.state === 'failed' && (
          <>
            <span className="normal-case tracking-normal">couldn&apos;t count these</span>
            {retry && (
              <button type="button" onClick={retry} className="btn-ghost btn-compact">
                ↻ RETRY
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );

  return (
    <>
      <h1 className="headline text-3xl sm:text-4xl">directory<span className="text-bolt">.</span></h1>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-bone/80">
        Every music playlist this site lists, by where it was made. Apps read the same list as OPML, below.{' '}
        <Link href="/playlists" className={LINK}>Back to the playlists</Link>
      </p>

      <section className="mt-8 max-w-2xl" aria-labelledby="directory-sources">
        <h2 id="directory-sources" className="font-display text-lg">Sources</h2>
        <ul className="mt-2 border-t border-line">
          {COMMUNITY_PLAYLISTS_ON && row('here', `Made on ${BRAND.displayName}`, 'Made by listeners on this site.', counts.store, () => load('store'))}
          {COMMUNITY_PLAYLIST_APPS.map((app) => {
            // The list this site keeps of the app's playlists: a fixed list, so no read.
            const n = new Set(app.urls.map(feedUrlKey).filter(Boolean)).size;
            return row(app.id, `Made on ${app.name}`, 'Made by listeners on another app.', { state: 'done', n });
          })}
          {row('curated', 'Curated music playlists', 'Songs played on Podcasting 2.0 music shows, picked by ChadF.', counts.curated, () => load('curated'))}
          {NOSTR_PLAYLISTS_ON && row('nostr', 'Nostr playlists', 'Made on Nostr, with no RSS feed: on relays only, so not in the OPML files.', counts.nostr, () => load('nostr'))}
        </ul>
      </section>

      <section className="mt-10 max-w-2xl" aria-labelledby="directory-list-yours">
        <h2 id="directory-list-yours" className="font-display text-lg">List your app&apos;s playlists here</h2>
        <p className="mt-1 text-sm leading-relaxed text-bone/80">
          A playlist here is a Podcasting 2.0 feed with <code className="font-mono text-xs">podcast:medium</code>{' '}
          <code className="font-mono text-xs">musicL</code>. To announce one on Nostr, publish a kind 30333 event as{' '}
          <a href={PLAYLISTS_SPEC_URL} target="_blank" rel="noopener noreferrer" className={LINK} data-directory-link="spec">
            the playlist spec ↗
          </a>{' '}
          says.
        </p>
        <dl className="mt-4 space-y-4 text-sm">
          <div>
            <dt className="text-xs text-muted">Every playlist made on {BRAND.displayName}, as OPML</dt>
            <dd className="font-mono text-xs break-all">
              <a href={PLAYLISTS_OPML_URL} className={LINK} data-directory-link="playlists-opml">{PLAYLISTS_OPML_URL}</a>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Every playlist on this page, one group per source, as OPML</dt>
            <dd className="font-mono text-xs break-all">
              <a href={DIRECTORY_OPML_URL} className={LINK} data-directory-link="directory-opml">{DIRECTORY_OPML_URL}</a>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Every playlist event on Nostr relays, as a filter</dt>
            <dd className="font-mono text-xs break-all" data-directory-filter>{PLAYLISTS_NOSTR_FILTER}</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
