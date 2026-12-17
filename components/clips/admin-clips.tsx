'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { nip19 } from 'nostr-tools';
import { useApp } from '@/lib/store';
import { ModalShell } from '@/components/modal-shell';
import { RowThumb } from '@/components/chapter-ui';
import { artCandidates } from '@/lib/util';
import { timeAgo } from '@/lib/format';
import { fetchProfilesFor } from '@/lib/nostr';
import { shortNpub } from '@/lib/nostr/profile-metadata';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import { announceClipsChanged } from './episode-clips';

const ADMIN_PATH = '/api/clips/admin';

type AdminClip = StoredClip & { ownerBanned: boolean };
type Load =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'off' }
  | { s: 'error' }
  | { s: 'ok'; clips: AdminClip[] };
type Confirm =
  | { kind: 'delete'; clip: AdminClip }
  | { kind: 'ban'; pubkey: string; who: string };

const npubOf = (pubkey: string) => { try { return nip19.npubEncode(pubkey); } catch { return pubkey; } };

/**
 * /admin › Clips (alpha only): every live clip, a banned maker's too,
 * newest first, with DELETE, BAN MAKER and UNBAN. The same rules as `<AdminPlaylists>`: no
 * text input anywhere (every target is a button on a row the server listed, so nothing
 * pasted can be an `nsec1…`), one signed GET per account, and the loaded list belongs to ONE
 * account. The ban list is the community one: a ban here also stops that person's NEW
 * playlists (published ones stay up: a ban hides clips, not playlists); UNBAN of someone
 * banned elsewhere is on /admin › Banned.
 */
export function AdminClips() {
  const identity = useApp((s) => s.identity);
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const pubkey = identity?.pubkey ?? null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };
  const setLoad = useCallback((l: Load) => { if (pubkey) setLoaded({ pubkey, load: l }); }, [pubkey]);

  const read = useCallback(async (): Promise<Load> => {
    try {
      const r = await signedFetch(ADMIN_PATH, 'GET');
      if (r.status === 403) return { s: 'forbidden' };
      if (r.status === 503) return { s: 'off' };
      if (!r.ok) return { s: 'error' };
      const j = (await r.json()) as { clips?: AdminClip[] };
      return Array.isArray(j.clips) ? { s: 'ok', clips: j.clips } : { s: 'error' };
    } catch {
      return { s: 'error' };
    }
  }, []);

  useEffect(() => {
    if (!pubkey) return;
    let live = true;
    setLoaded(null); setNote(null); setConfirm(null); setNames(new Map());
    void read().then((l) => { if (live) setLoaded({ pubkey, load: l }); });
    return () => { live = false; };
  }, [pubkey, read]);

  // One batched kind:0 read for every maker on the page: the clip's own `ownerName` is what
  // the maker typed, so the row shows the profile name beside the npub, never that alone.
  const pubkeysKey = load.s === 'ok' ? [...new Set(load.clips.map((c) => c.ownerPubkey))].sort().join(',') : '';
  useEffect(() => {
    if (!pubkeysKey) return;
    let live = true;
    void fetchProfilesFor(pubkeysKey.split(',')).then((m) => {
      if (!live) return;
      const out = new Map<string, string>();
      for (const [pk, p] of m) {
        const n = p.display_name?.trim() || p.name?.trim();
        if (n) out.set(pk, n);
      }
      setNames(out);
    }).catch(() => {});
    return () => { live = false; };
  }, [pubkeysKey]);

  async function act(body: Record<string, unknown>, done: (j: { deleted?: number }) => string) {
    setBusy(true); setNote(null);
    try {
      const r = await signedFetch(ADMIN_PATH, 'POST', body);
      const j = r.ok ? ((await r.json().catch(() => ({}))) as { deleted?: number }) : null;
      // An admin delete or ban changes the public lists too: this tab reads them fresh.
      if (j) announceClipsChanged();
      // The server may have acted before it failed: show what is there now.
      const fresh = await read();
      if (fresh.s === 'ok') setLoad(fresh);
      if (!j) setNote('It may not have worked.');
      else setNote(fresh.s === 'ok' ? done(j) : `${done(j)} The list could not be reloaded.`);
    } catch (e) {
      if (e instanceof SignTimeoutError) { setNote('The signer did not answer. Nothing was sent.'); return; }
      if (e instanceof NoSignerError) { setNote('No signer is connected.'); return; }
      const fresh = await read();
      if (fresh.s === 'ok') setLoad(fresh);
      setNote('It may not have worked.');
    } finally {
      setBusy(false); setConfirm(null);
    }
  }

  if (!identity) return null;
  if (load.s === 'loading') return <section><p className="text-sm text-muted" role="status">Loading…</p></section>;
  if (load.s === 'forbidden') return <section><p className="text-sm text-bone/80" role="status">This account is not an admin.</p></section>;
  if (load.s === 'off') {
    return <section><p className="text-sm text-bone/80" role="status">Saving clips is off on this site for now, so there are no clips to manage.</p></section>;
  }
  if (load.s === 'error') {
    return (
      <section>
        <p className="text-sm text-bone/80" role="alert">Could not load the clips.</p>
        <button type="button" className="btn-ghost btn-compact mt-4"
          onClick={() => { setLoad({ s: 'loading' }); void read().then(setLoad); }}>TRY AGAIN</button>
      </section>
    );
  }

  const makerName = (pk: string) => names.get(pk) ?? shortNpub(npubOf(pk));

  return (
    <section>
      {note && <p className="mb-3 text-sm text-bone/80" role="status" data-testid="admin-clips-note">{note}</p>}
      <h2 className="sr-only">Clips</h2>
      {load.clips.length === 0 ? (
        <p className="text-sm text-muted">There are no clips yet.</p>
      ) : (
        <ul className="divide-y divide-bone/15 border-y border-bone/15" data-testid="admin-clips">
          {load.clips.map((c) => {
            const art = c.snapshot.episodeArt || c.snapshot.showArt;
            return (
              <li key={c.id} className="flex flex-col gap-3 py-3" data-admin-clip={c.id}>
                <div className="flex gap-3 items-start">
                  <div className="h-16 w-16 shrink-0 border border-bone/30">
                    <RowThumb src={art ? artCandidates(art, null, 160)[0] : undefined} fallback={art} className="h-full w-full object-cover" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-display text-lg break-words">{clipDisplayTitle(c)}</p>
                    <p className="text-sm text-bone/70 break-words line-clamp-2">
                      {c.snapshot.episodeTitle}{c.snapshot.showTitle ? ` · ${c.snapshot.showTitle}` : ''}
                    </p>
                    <p className="mt-1 text-xs font-mono text-muted break-all">
                      {/* <bdi>: both names are a stranger's text, and a right-to-left
                          override in one would run on over the rest of the line. */}
                      {shortNpub(npubOf(c.ownerPubkey))}{names.get(c.ownerPubkey) ? <> · <bdi>{names.get(c.ownerPubkey)}</bdi></> : null}
                      {c.ownerName ? <> · says “<bdi>{c.ownerName}</bdi>”</> : null}
                    </p>
                    <p className="text-xs font-mono text-muted">
                      {clipTimeLabel(c.endSec - c.startSec)} · {timeAgo(Math.floor(Date.parse(c.createdAt) / 1000))}
                      {c.ownerBanned ? ' · MAKER BANNED' : ''}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link href={`/clip/${c.id}`} className="btn-ghost btn-compact inline-flex" data-admin-clip-open>OPEN</Link>
                  <button type="button" className="btn-ghost btn-compact" disabled={busy}
                    onClick={() => setConfirm({ kind: 'delete', clip: c })}>DELETE</button>
                  {c.ownerBanned ? (
                    <button type="button" className="btn-ghost btn-compact" disabled={busy}
                      onClick={() => void act({ action: 'unban', pubkey: c.ownerPubkey }, () => 'Unbanned.')}>UNBAN MAKER</button>
                  ) : (
                    <button type="button" className="btn-ghost btn-compact" disabled={busy}
                      onClick={() => setConfirm({ kind: 'ban', pubkey: c.ownerPubkey, who: makerName(c.ownerPubkey) })}>BAN MAKER</button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {confirm?.kind === 'delete' && (
        <ModalShell onClose={() => setConfirm(null)} label="Delete this clip" className="w-full max-w-sm" closeButton>
          <div className="p-5">
            <h2 className="font-display text-xl">Delete this clip?</h2>
            <p className="mt-2 text-sm text-bone/80 break-words">{clipDisplayTitle(confirm.clip)}. Its link stops working for everyone. This cannot be undone.</p>
            <div className="mt-4 flex gap-2">
              <button type="button" className="btn-ghost btn-compact" onClick={() => setConfirm(null)}>CANCEL</button>
              <button type="button" className="btn-bolt btn-compact" disabled={busy}
                onClick={() => void act({ action: 'delete', id: confirm.clip.id }, (j) => (j.deleted ? 'Clip deleted.' : 'That clip was already gone.'))}>DELETE</button>
            </div>
          </div>
        </ModalShell>
      )}
      {confirm?.kind === 'ban' && (
        <ModalShell onClose={() => setConfirm(null)} label="Ban this maker" className="w-full max-w-sm" closeButton>
          <div className="p-5">
            <h2 className="font-display text-xl break-words pr-8">Ban {confirm.who}?</h2>
            <p className="mt-1 text-xs font-mono text-muted break-all">{shortNpub(npubOf(confirm.pubkey))}</p>
            <p className="mt-2 text-sm text-bone/80">Their clips stop showing, and they cannot save new clips or playlists. Playlists they already published stay up (delete those on the Playlists tab). Also delete all their clips?</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn-bolt btn-compact" disabled={busy}
                onClick={() => void act({ action: 'ban', pubkey: confirm.pubkey, deleteAll: true },
                  (j) => `Banned. ${j.deleted ?? 0} ${j.deleted === 1 ? 'clip' : 'clips'} deleted.`)}>BAN AND DELETE ALL</button>
              <button type="button" className="btn-ghost btn-compact" disabled={busy}
                onClick={() => void act({ action: 'ban', pubkey: confirm.pubkey }, () => 'Banned.')}>BAN ONLY</button>
              <button type="button" className="btn-ghost btn-compact" onClick={() => setConfirm(null)}>CANCEL</button>
            </div>
          </div>
        </ModalShell>
      )}
    </section>
  );
}
