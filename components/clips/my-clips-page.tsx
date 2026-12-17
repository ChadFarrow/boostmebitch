'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { useConfirm } from '@/components/confirm-dialog';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { guestSigner } from '@/lib/community/guest-key';
import { clipErrorLine, deleteOwnClip, fetchMyClips, markClipsChanged, setClipNameHidden } from '@/lib/community/clip-client';
import { clipDisplayTitle, clipTimeLabel, type StoredClip } from '@/lib/community/clip-rules';
import type { SignOptions } from '@/lib/community/client';
import { announceClipsChanged } from './episode-clips';

/**
 * "My clips". Signed in, the account's clips; signed out, the clips of this browser's
 * guest key, when it has one. Reading the list is a signed request, so a remote signer
 * (Amber, a bunker) is asked once per open: the list never loads on its own in the
 * background, only when this page is opened.
 */
export function MyClipsPage() {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const guest = useGuestKey();
  const [clips, setClips] = useState<StoredClip[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, confirmElement] = useConfirm();

  const who: 'account' | 'guest' | 'none' | 'wait' = identity ? 'account' : guest === undefined ? 'wait' : guest ? 'guest' : 'none';
  const opts: SignOptions | undefined = who === 'guest' ? { signer: guestSigner } : undefined;

  // Counts loads: an answer for an account (or guest) the page no longer shows is dropped,
  // so a slow remote signer cannot paint the last account's clips after a switch.
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setError(null);
    try {
      const got = await fetchMyClips(who === 'guest' ? { signer: guestSigner } : undefined);
      if (n === seq.current) setClips(got);
    } catch (e) {
      if (n === seq.current) setError(clipErrorLine(e));
    }
  }, [who]);

  useEffect(() => {
    if (who === 'account' || who === 'guest') void load();
    else { seq.current++; setClips(null); }
  }, [who, identity?.pubkey, load]);

  const remove = async (c: StoredClip) => {
    if (!(await confirm({
      title: 'Delete this clip?',
      body: 'Its link stops working for everyone. This cannot be undone.',
      confirmLabel: 'Delete clip',
      danger: true,
    }))) return;
    setBusy(c.id);
    setError(null);
    try {
      await deleteOwnClip(c.id, opts);
      setClips((l) => l?.filter((x) => x.id !== c.id) ?? null);
      announceClipsChanged();
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setBusy(null);
    }
  };

  // "Hide my name" (Chad, 2026-12-17): the owner turns it on or off later, here. Only for a
  // Nostr account: a guest's clip shows no name unless one was typed.
  const toggleName = async (c: StoredClip) => {
    setBusy(c.id);
    setError(null);
    try {
      const out = await setClipNameHidden(c.id, !c.hideName, opts);
      setClips((l) => l?.map((x) => (x.id === c.id ? out : x)) ?? null);
      markClipsChanged();
      announceClipsChanged();
    } catch (e) {
      setError(clipErrorLine(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section data-my-clips>
      <h2 className="font-display text-2xl mb-1">My clips</h2>
      <p className="text-sm text-muted mb-4">
        {who === 'guest'
          ? 'The clips saved in this browser without Nostr.'
          : 'The clips you saved.'}
      </p>
      {who === 'none' && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm">Sign in to see the clips you saved.</p>
          <button type="button" className="btn-bolt min-h-11" onClick={() => setSignInOpen(true)}>SIGN IN</button>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-3 mb-3" role="alert">
          <p className="text-sm">{error}</p>
          <button type="button" className="btn-ghost min-h-11" onClick={() => void load()}>RETRY</button>
        </div>
      )}
      {(who === 'account' || who === 'guest') && clips === null && !error && (
        <p className="text-sm text-muted" role="status">Loading your clips…</p>
      )}
      {clips && clips.length === 0 && <p className="text-sm text-muted">No clips yet.</p>}
      {clips && clips.length > 0 && (
        <ul className="flex flex-col divide-y divide-bone/10">
          {clips.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2" data-my-clip={c.id}>
              <Link href={`/clip/${c.id}`} className="min-w-0 flex-1 min-h-11 flex flex-col justify-center">
                <span className="text-sm text-bone break-words">{clipDisplayTitle(c)}</span>
                <span className="text-xs text-muted">
                  <span className="font-mono">{clipTimeLabel(c.startSec)}–{clipTimeLabel(c.endSec)}</span>
                  {' · '}{c.snapshot.showTitle || c.snapshot.episodeTitle}
                  {c.hideName ? <> · <span data-my-clip-hidden>name hidden</span></> : null}
                </span>
              </Link>
              {who === 'account' && (
                <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer min-h-11 shrink-0">
                  <input
                    type="checkbox"
                    className="accent-bolt"
                    checked={!!c.hideName}
                    disabled={busy === c.id}
                    onChange={() => void toggleName(c)}
                    aria-label={`Hide my name on ${clipDisplayTitle(c)}`}
                    data-my-clip-hide-name
                  />
                  <span aria-hidden="true">Hide name</span>
                </label>
              )}
              <button
                type="button"
                className="btn-ghost min-h-11 shrink-0"
                disabled={busy === c.id}
                aria-label={`Delete ${clipDisplayTitle(c)}`}
                onClick={() => void remove(c)}
                data-my-clip-delete
              >
                {busy === c.id ? '…' : 'DELETE'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirmElement}
    </section>
  );
}
