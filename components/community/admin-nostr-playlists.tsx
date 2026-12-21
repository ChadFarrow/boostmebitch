'use client';

// /admin › Nostr playlists: the moderation list of Nostr-only playlists (kind
// 32333). There is no row to delete, so moderation is a read filter: one kind
// 30078 per moderator, signed by THAT moderator's own signer here (D4); the site
// key and the server sign nothing (spec, "Moderation without the database").
//
// - Only a moderator (`playlistModerators()`) sees the controls.
// - Every change is read-merge-publish on the moderator's OWN list; a list that
//   cannot be read whole changes nothing (`ModerationUnreadableError`).
// - A hide another moderator made stays until they remove it: each signs only
//   their own list, and a reader unions them.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { nip19 } from 'nostr-tools';
import { useApp } from '@/lib/store';
import type { ModerationRead, NostrPlaylistRow } from '@/lib/nostr/playlists';
import type { ModerationAction } from '@/lib/nostr/playlist-event';

type Load =
  | { state: 'loading' }
  | { state: 'ready'; mod: ModerationRead; rows: NostrPlaylistRow[]; complete: boolean }
  | { state: 'failed' };

const WAIT_MS = 120_000;

export function AdminNostrPlaylists() {
  const identity = useApp((s) => s.identity);
  const [isMod, setIsMod] = useState<boolean | null>(null);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoad({ state: 'loading' });
    try {
      const m = await import('@/lib/nostr/playlists');
      const [mod, scan] = await Promise.all([m.readModeration({ fresh: true }), m.scanNostrPlaylists({ limit: 200 })]);
      setLoad({ state: 'ready', mod, rows: scan.rows, complete: scan.complete });
    } catch {
      setLoad({ state: 'failed' });
    }
  }, []);

  useEffect(() => {
    if (!identity) return;
    let live = true;
    void import('@/lib/nostr/playlists').then((m) => {
      if (!live) return;
      const ok = m.playlistModerators().includes(identity.pubkey);
      setIsMod(ok);
      if (ok) void refresh();
    });
    return () => { live = false; };
  }, [identity, refresh]);

  async function act(action: ModerationAction, key: string) {
    if (!identity) return;
    setBusy(key); setNote(null);
    try {
      const m = await import('@/lib/nostr/playlists');
      await m.moderatePlaylist(action, identity, AbortSignal.timeout(WAIT_MS));
      await refresh();
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      setNote(name === 'ModerationUnreadableError' ? 'Could not read the current list. Nothing was changed.'
        : name === 'NoRelayAcceptedError' ? 'No relay took the change. Nothing was changed.'
        : name === 'SignStoppedError' || name === 'TimeoutError' ? 'Your signer did not answer. Nothing was changed.'
        : 'The change was not sent. Try again.');
    } finally {
      setBusy(null);
    }
  }

  if (!identity || isMod === null) return <p className="text-sm text-muted" role="status">Loading…</p>;
  if (!isMod) {
    return (
      <p className="max-w-xl text-sm leading-relaxed text-bone/80" data-testid="nostr-not-moderator">
        This account is not a moderator of Nostr playlists on this site.
      </p>
    );
  }

  const mod = load.state === 'ready' && load.mod.state === 'ok' ? load.mod.mod : null;
  const listed = new Set(load.state === 'ready' ? load.rows.map((r) => r.playlist.address) : []);

  return (
    <section data-admin-nostr>
      <p className="max-w-xl text-xs leading-relaxed text-muted">
        Playlists that live only on Nostr. HIDE and BAN hide them on this site only: the events stay on the
        relays. A hide another moderator made stays until they remove it.
      </p>
      {note && <p role="alert" className="mt-3 max-w-xl text-sm text-bone/80" data-testid="nostr-admin-note">{note}</p>}
      {load.state === 'loading' && <p className="mt-4 text-sm text-muted" role="status">Loading…</p>}
      {load.state === 'failed' && (
        <p className="mt-4 text-sm flex flex-wrap items-center gap-3">
          <span className="text-muted">The relays did not answer.</span>
          <button type="button" className="btn-ghost btn-compact" onClick={() => void refresh()}>↻ RETRY</button>
        </p>
      )}
      {load.state === 'ready' && !mod && (
        <p className="mt-4 text-sm flex flex-wrap items-center gap-3" data-testid="nostr-admin-degraded">
          <span className="text-muted">Could not read the current list. Nothing can be changed until it is read.</span>
          <button type="button" className="btn-ghost btn-compact" onClick={() => void refresh()}>↻ RETRY</button>
        </p>
      )}
      {load.state === 'ready' && mod && (
        <>
          {!load.complete && <p className="mt-4 text-xs text-muted">Some relays did not answer, so this list can be short.</p>}
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {load.rows.map((r) => {
              const pl = r.playlist;
              const hidden = mod.hidden.has(pl.address);
              const banned = mod.banned.has(pl.pubkey);
              const featured = mod.featured.includes(pl.address);
              const k = pl.address;
              return (
                <li key={k} className="py-3 flex flex-wrap items-center gap-2" data-admin-nostr-row={pl.d}>
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate text-sm">{r.podcast.title}</p>
                    <p className="truncate text-xs text-muted">
                      {r.podcast.author ? `${r.podcast.author} · ` : ''}{pl.songs.length} tracks · {nip19.npubEncode(pl.pubkey).slice(0, 16)}…
                    </p>
                    {/* On their own line: inside the truncated line a phone cut them off. */}
                    {(hidden || banned || featured) && (
                      <p className="mt-1 flex flex-wrap gap-2">
                        {hidden && <span className="stamp text-stop border-stop/40">HIDDEN</span>}
                        {banned && <span className="stamp text-stop border-stop/40">MAKER BANNED</span>}
                        {featured && <span className="stamp text-bolt border-bolt/40">FEATURED</span>}
                      </p>
                    )}
                  </div>
                  <Link href={`/?playlist=${r.naddr}`} className="btn-mini" aria-label={`Open ${r.podcast.title}`}>OPEN</Link>
                  <button type="button" className="btn-mini" disabled={!!busy} data-act={hidden ? 'unhide' : 'hide'}
                    aria-label={`${hidden ? 'Unhide' : 'Hide'} ${r.podcast.title}`}
                    onClick={() => void act({ op: hidden ? 'unhide' : 'hide', address: pl.address }, `${k}:h`)}>
                    {busy === `${k}:h` ? '…' : hidden ? 'UNHIDE' : 'HIDE'}
                  </button>
                  <button type="button" className="btn-mini" disabled={!!busy || hidden || banned} data-act={featured ? 'unfeature' : 'feature'}
                    aria-label={`${featured ? 'Unfeature' : 'Feature'} ${r.podcast.title}`}
                    onClick={() => void act({ op: featured ? 'unfeature' : 'feature', address: pl.address }, `${k}:f`)}>
                    {busy === `${k}:f` ? '…' : featured ? 'UNFEATURE' : 'FEATURE'}
                  </button>
                  <button type="button" className="btn-mini" disabled={!!busy} data-act={banned ? 'unban' : 'ban'}
                    aria-label={`${banned ? 'Unban' : 'Ban'} the maker of ${r.podcast.title}`}
                    onClick={() => void act({ op: banned ? 'unban' : 'ban', pubkey: pl.pubkey }, `${k}:b`)}>
                    {busy === `${k}:b` ? '…' : banned ? 'UNBAN MAKER' : 'BAN MAKER'}
                  </button>
                </li>
              );
            })}
          </ul>
          {load.rows.length === 0 && load.complete && <p className="mt-4 text-sm text-muted">No Nostr playlists on the relays.</p>}
          {/* A hide or ban whose playlist the scan did not return (older than the
              newest 200, or deleted): still listed, so it can be undone. */}
          {[...mod.hidden].filter((a) => !listed.has(a)).map((a) => (
            <p key={a} className="mt-2 text-xs flex flex-wrap items-center gap-2">
              <span className="text-muted break-all">Hidden: {a}</span>
              <button type="button" className="btn-mini" disabled={!!busy} onClick={() => void act({ op: 'unhide', address: a }, `${a}:h`)}>UNHIDE</button>
            </p>
          ))}
          {[...mod.banned].filter((pk) => !load.rows.some((r) => r.playlist.pubkey === pk)).map((pk) => (
            <p key={pk} className="mt-2 text-xs flex flex-wrap items-center gap-2">
              <span className="text-muted break-all">Banned maker: {nip19.npubEncode(pk)}</span>
              <button type="button" className="btn-mini" disabled={!!busy} onClick={() => void act({ op: 'unban', pubkey: pk }, `${pk}:b`)}>UNBAN MAKER</button>
            </p>
          ))}
        </>
      )}
    </section>
  );
}
