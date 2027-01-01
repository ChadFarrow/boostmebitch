'use client';
import { useEffect, useMemo, useState } from 'react';
import type { NostrIdentity } from '@/lib/nostr';
import { keptPayee, readOnePayee } from '@/lib/nostr/live-streams';
import { lookupReplyTarget, replyFieldsFor, type ReplyFields } from '@/lib/v4v/boost';

/** One spelling: stray whitespace or mixed case is no other address. `lud06` is not one (below). */
const clean = (address: string | undefined) => (address?.includes('@') ? address.trim().toLowerCase() : '');

/**
 * The boostagram fields naming where this user can be sent a reply boost, or
 * `{}` when there is nowhere to send one.
 *
 * Helipad only offers a Reply button when the boostagram it received carries a
 * node it can keysend to, so this resolves the signed-in user's own lightning
 * address — `lud16` on their kind:0 — to that node. There is deliberately no
 * input for it: the address is already published on the profile every other
 * client reads, and a second copy in `localStorage` would be one more place to
 * go stale.
 *
 * **The address comes from the relays** (`readOnePayee`, once for each boost window), because
 * `identity.profile` can be a copy that this device or the read index had. Before they answer,
 * the one that a relay gave this device counts when that profile names the same; else the boost
 * carries none yet. When no relay answers, the kept one counts.
 *
 * **It must never gate the send button.** `useActiveSplit`'s `'loading'` state
 * is a money gate, because a boost sent before it resolves pays the wrong
 * person. This one is not: the worst an unresolved lookup costs is a boost
 * that carries no reply address, which is exactly what every boost carried
 * before this existed. So there is no loading state to read, nothing here is
 * awaited inside `go()`, and a slow provider delays nothing.
 *
 * The lookup is an OPTIMISATION, not a requirement. `replyFieldsFor` falls back
 * to the raw lightning address, which a receiver resolves for itself, so a
 * provider with no keysend document still gets a reply address. Resolving it
 * here is worth doing anyway: a pubkey is the only form an older receiver
 * understands.
 *
 * `lud06` is deliberately not a fallback. It is a bech32-encoded LNURL with no
 * `name@domain` to hand over or to build a `.well-known/keysend` path from.
 */
export function useReplyAddress(identity: NostrIdentity | null | undefined): ReplyFields {
  const pubkey = identity?.pubkey;
  const [read, setRead] = useState<{ pubkey: string; address: string } | null>(null);
  useEffect(() => {
    if (!pubkey) return;
    let cancelled = false;
    void readOnePayee(pubkey).then(({ known }) => {
      if (!cancelled) setRead({ pubkey, address: clean(known?.address) });
    });
    return () => {
      cancelled = true;
    };
  }, [pubkey]);

  const kept = useMemo(() => clean(pubkey && keptPayee(pubkey)?.address), [pubkey]);
  const early = kept === clean(identity?.profile?.lud16) ? kept : '';
  const address = pubkey && read?.pubkey === pubkey ? read.address : early;
  // Keyed by the address, so the fields of one never go out for another.
  const [found, setFound] = useState<{ address: string; fields: ReplyFields } | null>(null);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const setFields = (fields: ReplyFields) => setFound({ address, fields });
    lookupReplyTarget(address)
      .then((target) => {
        if (!cancelled) setFields(replyFieldsFor(target, address));
      })
      // lookupReplyTarget never throws, but a caller that assumes so and is
      // wrong loses the fields silently — say what the empty result means.
      .catch(() => {
        // Still offer the address itself — the lookup failing says nothing
        // about whether the recipient can resolve it.
        if (!cancelled) setFields(replyFieldsFor(null, address));
      });
    return () => {
      cancelled = true;
    };
  }, [address]);

  return address && found?.address === address ? found.fields : {};
}
