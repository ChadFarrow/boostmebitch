'use client';
import { useEffect, useReducer, useState } from 'react';
import { useApp } from '@/lib/store';
import { bunkerRequestTooLarge } from '@/lib/nostr';
import {
  subscribeFollows,
  followsSnapshot,
  ensureFollowsLoaded,
  resetFollows,
  setFollow,
  type FollowsSnapshot,
} from '@/lib/nostr/follows';

// Subscribes to the shared follow-state singleton and kicks off the one-time
// load for the signed-in user. Every FollowButton shares one kind:3 fetch.
export function useFollows(): FollowsSnapshot {
  const identity = useApp((s) => s.identity);
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    const unsub = subscribeFollows(force);
    if (identity) ensureFollowsLoaded(identity); // idempotent — one fetch total
    else resetFollows();
    return unsub;
  }, [identity]);
  return followsSnapshot();
}

// Inline Follow / Following toggle for a Nostr author. Hidden when signed out or
// on the viewer's own note (can't follow yourself). Disabled until the follow
// list loads (so a press never publishes from an unfetched list); a failed
// publish flips to a retry state.
export function FollowButton({ pubkey, className = '' }: { pubkey: string; className?: string }) {
  const identity = useApp((s) => s.identity);
  const { following, ok, loading } = useFollows();
  const [busy, setBusy] = useState(false);
  // NOT A BOOLEAN. `follow` is what the person pressed: a retry repeats THAT press, also
  // when the list on screen changed meanwhile. `tooLarge` is the one failure that an
  // immediate retry cannot clear: a follow list past NIP-46's request ceiling can never be
  // signed by a remote signer, so the button does not say `↻ retry` for it. It stays
  // pressable, because each press reads the list again and another app may have made it
  // shorter. The signer is not asked for one that does not fit. See lib/nostr/nip46-errors.ts.
  // `account` is who pressed: the next account to sign in gets no retry of that press.
  const [failed, setFailed] = useState<{ account: string; text: string; follow: boolean; tooLarge: boolean } | null>(null);

  if (!identity || identity.pubkey === pubkey) return null;

  const account = identity.pubkey;
  const failure = failed?.account === account ? failed : null;

  const on = following.has(pubkey);
  // The list fetch itself failed (degraded relays) — distinct from a failed
  // toggle. Offer retry rather than sitting disabled on a misleading "loading".
  const fetchFailed = !ok && !loading;
  const retry = (failure !== null && !failure.tooLarge) || fetchFailed;

  async function onClick(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (busy || loading) return;
    if (fetchFailed) {
      // Re-run the one-time load (loadedFor is null after a degraded fetch, so
      // this actually re-queries instead of no-oping).
      ensureFollowsLoaded(identity!);
      return;
    }
    if (!ok) return;
    const follow = failure && !failure.tooLarge ? failure.follow : !on;
    setBusy(true);
    setFailed(null);
    try {
      await setFollow(identity!, pubkey, follow);
    } catch (e2) {
      setFailed(
        bunkerRequestTooLarge(e2)
          ? {
            account,
            // THE COUNT IS IN IT because the limit is a count, and the number
            // the user can see elsewhere is the only way to tell this apart
            // from the vague failures that do deserve a retry. It is the count of
            // the list this press just read. The remedy named is the honest one:
            // nothing on this device can make a 65,535-byte NIP-46 request fit.
            text: `Your follow list (${followsSnapshot().following.size} accounts) is too large for a remote signer`
              + ' to sign — one NIP-46 request holds at most 64 KB. Change who you follow in an'
              + ' app that holds your key itself, then tap again.',
            follow,
            tooLarge: true,
          }
          : { account, text: `${follow ? 'Follow' : 'Unfollow'} failed — tap to retry.`, follow, tooLarge: false },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={onClick}
        disabled={busy || loading}
        aria-pressed={on}
        // `after:` is a 44px touch target round the 28px box: 12px up into the card's own padding
        // (or the header's row gap, when a long name wraps) and 4px down to the show's name.
        className={`npub-follow-btn relative after:absolute after:inset-x-0 after:-top-[13px] after:-bottom-[5px] after:content-['']${on ? ' is-following' : ''} ${className}`}
        title={
          failure
            ? failure.text
            : fetchFailed
              ? "Couldn't load your follows — tap to retry"
              : loading
                ? 'Loading your follows…'
                : on
                  ? 'Unfollow'
                  : 'Follow'
        }
      >
        {retry ? '↻ retry' : busy || loading ? '…' : on ? '✓ Following' : '+ Follow'}
      </button>
      {/* ITS OWN LINE, via `basis-full` in the wrapping flex row this button
          sits in. A `title` is the only thing that carried this before and a
          hover tooltip is not reachable on the phone the whole report came
          from — a disabled control with no visible reason is the shape
          CLAUDE.md calls indistinguishable from a broken one. */}
      {failure && (
        <span className="basis-full text-[11px] text-nostr/80 leading-snug">{failure.text}</span>
      )}
    </>
  );
}
