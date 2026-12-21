'use client';

// The Nostr-only playlists on /playlists (kind 32333), read straight from the
// relays: there is no database (spec docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md,
// "How /playlists and search find them"). Four rows, each address shown once, in
// this order: Featured, Yours, People you follow, Everyone.
//
// - Featured and Everyone show only after the moderation list is read
//   (`readModeration`); a list that cannot be read says so, with RETRY ("a guard
//   that silently withholds must say so"), and a build with no moderator says
//   Everyone waits for one. Yours and People you follow never wait for it.
// - A scan that not every relay answered never says "none".
// - The Nostr copy of an RSS playlist is not here: its RSS row is
//   (`scanNostrPlaylists`).
// - The find box filters the titles and maker names these rows returned (no
//   relay search, few relays support NIP-50); a pasted naddr link opens it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { PodcastResults } from '@/components/lists';
import type { Podcast } from '@/lib/types';
import { isNostrPlaylistRef } from '@/lib/util';
import { looksLikeSecretKey } from '@/lib/nostr/npub-input';
import type { ModerationRead, NostrPlaylistRow } from '@/lib/nostr/playlists';
import { moderationHides } from '@/lib/nostr/playlist-event';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

type Part = { state: 'loading' } | { state: 'done'; rows: NostrPlaylistRow[]; complete: boolean } | { state: 'failed' };

const KEYS = ['featured', 'yours', 'follows', 'everyone'] as const;
type Key = (typeof KEYS)[number];
const HEADINGS: Record<Key, string> = {
  featured: 'Featured',
  yours: 'Yours',
  follows: 'People you follow',
  everyone: 'Everyone',
};

/** An naddr inside what was pasted (a bare naddr, or a BMB link holding one), or null. */
function naddrIn(text: string): string | null {
  const m = /naddr1[02-9ac-hj-np-z]{20,}/.exec(text.trim());
  return m && isNostrPlaylistRef(m[0]) ? m[0] : null;
}

export function NostrPlaylistRows({ onOpen }: { onOpen: (p: Podcast) => void }) {
  const router = useRouter();
  const identity = useApp((s) => s.identity);
  const blocked = useApp((s) => s.mutedPubkeys);
  const [mod, setMod] = useState<ModerationRead | 'loading'>('loading');
  const [parts, setParts] = useState<Record<Key, Part | null>>({ featured: null, yours: null, follows: null, everyone: null });
  const [find, setFind] = useState('');
  const findRef = useRef<HTMLInputElement>(null);
  const [reload, setReload] = useState(0);

  const set = useCallback((k: Key, p: Part | null) => setParts((cur) => ({ ...cur, [k]: p })), []);

  useEffect(() => {
    let live = true;
    const put = (k: Key, p: Part | null) => { if (live) set(k, p); };
    void (async () => {
      const m = await import('@/lib/nostr/playlists');
      // Yours and People you follow do not wait for the moderation list.
      if (identity) {
        put('yours', { state: 'loading' });
        void m.scanNostrPlaylists({ authors: [identity.pubkey] })
          .then((r) => put('yours', { state: 'done', ...r }), () => put('yours', { state: 'failed' }));
        put('follows', { state: 'loading' });
        void (async () => {
          const { fetchFollowList } = await import('@/lib/nostr/follows');
          const f = await fetchFollowList(identity);
          if (!f.ok) { put('follows', { state: 'failed' }); return; }
          const authors = [...f.following].filter((pk) => pk !== identity.pubkey);
          const r = await m.scanNostrPlaylists({ authors });
          put('follows', { state: 'done', ...r });
        })().catch(() => put('follows', { state: 'failed' }));
      } else { put('yours', null); put('follows', null); }

      if (live) setMod('loading');
      put('featured', { state: 'loading' });
      put('everyone', { state: 'loading' });
      const read = await m.readModeration({ fresh: reload > 0 });
      if (!live) return;
      setMod(read);
      if (read.state !== 'ok') { put('featured', null); put('everyone', null); return; }
      void m.readNostrPlaylists(read.mod.featured)
        .then((r) => put('featured', { state: 'done', ...r }), () => put('featured', { state: 'failed' }));
      void m.scanNostrPlaylists({ limit: 200 })
        .then((r) => put('everyone', {
          state: 'done',
          rows: r.rows.filter((x) => !m.moderationHidesRow(read.mod, x)),
          complete: r.complete,
        }), () => put('everyone', { state: 'failed' }));
    })();
    return () => { live = false; };
  }, [identity, reload, set]);

  // Each address once, in the first row that has it; then the find box.
  const shown = useMemo(() => {
    const seen = new Set<string>();
    const q = find.trim().toLowerCase();
    const out: Record<Key, NostrPlaylistRow[]> = { featured: [], yours: [], follows: [], everyone: [] };
    for (const k of KEYS) {
      const p = parts[k];
      if (!p || p.state !== 'done') continue;
      for (const r of p.rows) {
        if (seen.has(r.playlist.address) || blocked.has(r.playlist.pubkey)) continue;
        // People you follow loads before the moderation list; once that list is read,
        // a hidden playlist or a banned maker leaves it as it leaves Everyone. Yours keeps
        // the maker's own (its link still says "hidden on this site").
        if (k === 'follows' && mod !== 'loading' && mod.state === 'ok'
          && moderationHides(mod.mod, r.playlist.address, r.playlist.pubkey)) continue;
        seen.add(r.playlist.address);
        if (q && !`${r.podcast.title} ${r.podcast.author ?? ''}`.toLowerCase().includes(q)) continue;
        out[k].push(r);
      }
    }
    return out;
  }, [parts, find, mod, blocked]);

  const pasted = naddrIn(find);
  const secret = looksLikeSecretKey(find.trim());

  function rowsOf(k: Key) {
    const p = parts[k];
    if (!p) return null;
    const rows = shown[k];
    return (
      <div className="mt-4" data-nostr-row={k} key={k}>
        <h3 className="text-[11px] uppercase tracking-widest text-muted px-1">{HEADINGS[k]}</h3>
        {p.state === 'loading' && <p className="text-xs text-muted mt-2 px-1">loading…</p>}
        {p.state === 'failed' && (
          <p className="text-xs text-muted mt-2 px-1 flex flex-wrap items-center gap-3">
            <span>The relays did not answer.</span>
            <button type="button" onClick={() => setReload((n) => n + 1)} className="btn-ghost btn-compact">↻ RETRY</button>
          </p>
        )}
        {p.state === 'done' && !p.complete && (
          <p className="text-xs text-muted mt-2 px-1 flex flex-wrap items-center gap-3" data-nostr-short>
            <span>Some relays did not answer, so this list can be short.</span>
            <button type="button" onClick={() => setReload((n) => n + 1)} className="btn-ghost btn-compact">↻ RETRY</button>
          </p>
        )}
        {p.state === 'done' && rows.length > 0 && (
          <div className="mt-2">
            <PodcastResults
              feeds={rows.map((r) => r.podcast)}
              selected={null}
              onSelect={onOpen}
              piUnasked
              action={(pod) => {
                const r = rows.find((x) => x.podcast === pod);
                if (!r || !identity || r.playlist.pubkey !== identity.pubkey) return null;
                return (
                  <Link href={`/playlists/make?naddr=${r.naddr}`} className="btn-mini" data-edit-playlist aria-label={`Edit ${pod.title}`}>
                    EDIT
                  </Link>
                );
              }}
              meta={(pod) => {
                const n = rows.find((x) => x.podcast === pod)?.playlist.songs.length;
                return n === undefined ? null : n === 1 ? '1 track' : `${n.toLocaleString()} tracks`;
              }}
            />
          </div>
        )}
        {p.state === 'done' && !rows.length && p.complete && (
          <p className="text-xs text-muted mt-2 px-1">{find.trim() ? 'None match.' : 'None yet.'}</p>
        )}
      </div>
    );
  }

  return (
    <section className="mt-8" data-nostr-playlists data-featured={parts.featured?.state ?? 'none'}>
      <h2 className="font-display text-lg">Music playlists on Nostr</h2>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
        Playlists that live only on Nostr relays. They have no RSS feed.
      </p>
      {/* Not a <label> round the box, and not type="search": `<SearchClear>` is
          the one ×, and a label may hold only the control it names. */}
      <div className="relative mt-3 max-w-xl">
        <input
          ref={findRef}
          className={`input w-full ${SEARCH_CLEAR_PAD}`}
          type="text"
          enterKeyHint="search"
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Find, or paste a link"
          aria-label="Find a Nostr playlist, or paste its link"
          autoComplete="off"
          data-nostr-find
        />
        <SearchClear value={find} onClear={() => setFind('')} inputRef={findRef} />
      </div>
      {secret && (
        <p role="alert" className="mt-2 max-w-xl text-xs text-bone/80">
          That is a secret key. Do not paste it anywhere. Nothing was sent.
        </p>
      )}
      {pasted && !secret && (
        <p className="mt-2 text-xs px-1">
          <button type="button" className="btn-mini" onClick={() => router.push(`/?playlist=${pasted}`)} data-nostr-open-pasted>
            OPEN THIS PLAYLIST
          </button>
        </p>
      )}

      {parts.featured?.state === 'done' && parts.featured.rows.length > 0 && rowsOf('featured')}
      {rowsOf('yours')}
      {rowsOf('follows')}
      {mod === 'loading' || mod.state === 'ok' ? rowsOf('everyone') : (
        <div className="mt-4" data-nostr-row="everyone">
          <h3 className="text-[11px] uppercase tracking-widest text-muted px-1">{HEADINGS.everyone}</h3>
          {mod.state === 'none' ? (
            <p className="text-xs text-muted mt-2 px-1" data-nostr-everyone="no-moderator">Everyone shows once this site has a moderator.</p>
          ) : (
            <p className="text-xs text-muted mt-2 px-1 flex flex-wrap items-center gap-3" data-nostr-everyone="degraded">
              <span>We could not read the hide list.</span>
              <button type="button" onClick={() => setReload((n) => n + 1)} className="btn-ghost btn-compact">↻ RETRY</button>
            </p>
          )}
        </div>
      )}
    </section>
  );
}
