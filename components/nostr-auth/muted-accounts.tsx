'use client';
import { useEffect, useMemo, useState } from 'react';
import { nip19 } from 'nostr-tools';
import { shortNpub, fetchProfilesFor, type ProfileMetadata } from '@/lib/nostr';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { Avatar } from '../avatar';

// Muted accounts (the NIP-51 kind:10000 mute list, plus the people muted on
// this device with no account): on Settings › General, and
// the footer's window for a visitor who is not signed in (`<BlockHost>`). The
// menu shows the row only when at least one pubkey is muted, so it stays
// compact for users who haven't used the feature; this screen says so when the
// last one is unmuted under it. Profile names are best-effort
// from the kind:0 cache; an unresolved pubkey falls back to its short-npub.
//
// It was a fold in the menu (`Muted accounts (N) ▸`) until the menu cleanup
// gave it its own screen: the screen IS the open state, so names resolve as
// soon as it mounts.
export function MutedAccountsSection() {
  const mutedPubkeys = useApp((s) => s.mutedPubkeys);
  const unmutePubkey = useApp((s) => s.unmutePubkey);
  const pubkeys = useMemo(() => Array.from(mutedPubkeys), [mutedPubkeys]);
  const [profiles, setProfiles] = useState<Record<string, ProfileMetadata | null>>({});

  // Fill from cache synchronously, then resolve any uncached pubkeys in the
  // background. It runs on the screen's mount — the menu's first screen
  // renders no names, so nothing is fetched until this screen opens. Names
  // cache to localStorage so opening it again is instant.
  useEffect(() => {
    if (pubkeys.length === 0) return;
    const next: Record<string, ProfileMetadata | null> = {};
    const unresolved: string[] = [];
    for (const pk of pubkeys) {
      const cached = storage.profile.get(pk);
      if (cached !== undefined) next[pk] = cached;
      else unresolved.push(pk);
    }
    setProfiles((prev) => ({ ...prev, ...next }));
    if (unresolved.length === 0) return;
    let cancelled = false;
    (async () => {
      // ONE query for the whole mute list. It was a `fetchProfile` per pubkey,
      // which opens a subscription per relay — and a long mute list is exactly
      // the case that produces, so the names that lost the race against the
      // relays' own subscription caps never resolved.
      //
      // It also drops an ungated `setMiss`. `fetchProfile` returns the same
      // `null` for "nobody has this profile" and "nothing answered", and this
      // recorded BOTH as a miss — an absence it had not reliably observed,
      // pinning a bare npub for the full miss TTL after any relay wobble. The
      // batch records a miss only when the query that failed to find it was
      // demonstrably healthy, and it writes through to `storage.profile`
      // itself, so neither cache write belongs here any more.
      // `index: false`: a mute can be private, so its key goes to no server of ours.
      const found = await fetchProfilesFor(unresolved, undefined, { index: false }).catch(
        () => new Map<string, ProfileMetadata>(),
      );
      if (cancelled) return;
      setProfiles((prev) => {
        const merged = { ...prev };
        for (const pk of unresolved) merged[pk] = found.get(pk) ?? null;
        return merged;
      });
    })();
    return () => { cancelled = true; };
  }, [pubkeys]);

  if (pubkeys.length === 0) {
    return <p data-muted-list="empty" className="text-[11px] text-muted">No muted accounts.</p>;
  }

  return (
    <div>
      <ul data-muted-list className="space-y-1.5 max-h-[50dvh] overflow-y-auto overscroll-contain">
        {pubkeys.map((pk) => {
          const profile = profiles[pk];
          const npub = (() => {
            try { return nip19.npubEncode(pk); } catch { return pk.slice(0, 12); }
          })();
          const name =
            profile?.display_name?.trim() ||
            profile?.name?.trim() ||
            shortNpub(npub, 6);
          return (
            <li key={pk} className="flex items-center gap-2 text-xs">
              <Avatar
                pubkey={pk}
                picture={profile?.picture}
                name={profile?.display_name || profile?.name}
                className="w-6 h-6 rounded-full border border-bone/20 flex-shrink-0 text-[11px]"
              />
              <span className="truncate flex-1" title={npub}>{name}</span>
              <button
                onClick={() => unmutePubkey(pk)}
                className="btn-mini"
                title="Unmute this account"
              >
                unmute
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
