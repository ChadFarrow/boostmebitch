'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { nip19 } from 'nostr-tools';
import { fetchProfilesFor } from '@/lib/nostr';
import type { ProfileMetadata } from '@/lib/nostr/profile-metadata';
import { makerCredit, type StoredClip } from '@/lib/community/clip-rules';

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The kind:0 profiles of the makers of a list of clips, in ONE batched read
 * (`fetchProfilesFor`, never a `fetchProfile` per row: relays drop the overflow of many
 * subscriptions in silence). `null` while it asks: a credit is not drawn until the answer is
 * in, so a typed name never shows first as if it were the real one.
 */
export function useClipMakers(pubkeys: string[]): Map<string, ProfileMetadata> | null {
  const key = useMemo(() => Array.from(new Set(pubkeys.filter((p) => HEX64.test(p)))).sort().join(','), [pubkeys]);
  const [state, setState] = useState<{ key: string; profiles: Map<string, ProfileMetadata> } | null>(null);
  useEffect(() => {
    let live = true;
    const list = key ? key.split(',') : [];
    fetchProfilesFor(list)
      .catch(() => new Map<string, ProfileMetadata>())
      .then((profiles) => { if (live) setState({ key, profiles }); });
    return () => { live = false; };
  }, [key]);
  return state?.key === key ? state.profiles : null;
}

/**
 * "Clipped by …". A name from the maker key's own profile is the real one: with `link`, it
 * opens that person's page (/npub). A name the maker only typed has no link and no ⚡ ZAP, and
 * no words that say so (Chad, 2026-12-19: "remove that not verified verbiage from the site").
 * `makerCredit` (lib/community/clip-rules.ts) decides which one it is. Nothing while the
 * profiles load.
 */
export function ClipMaker({ clip, profiles, link = false }: {
  clip: Pick<StoredClip, 'ownerPubkey' | 'ownerName'>;
  profiles: Map<string, ProfileMetadata> | null;
  link?: boolean;
}) {
  if (!profiles) return null;
  const credit = makerCredit(profiles.get(clip.ownerPubkey), clip.ownerName);
  if (!credit) return null;
  if (!credit.verified) {
    // <bdi>: a typed name is the guest's own text, and a right-to-left override in it
    // (U+202E) would otherwise run on and turn the text after it backwards.
    return <span data-clip-maker="typed">Clipped by <bdi>{credit.name}</bdi></span>;
  }
  if (!link || !HEX64.test(clip.ownerPubkey)) return <span data-clip-maker="nostr">Clipped by <bdi>{credit.name}</bdi></span>;
  return (
    <span data-clip-maker="nostr">
      Clipped by{' '}
      <Link href={`/npub/${nip19.npubEncode(clip.ownerPubkey)}`} className="inline-block py-1 underline underline-offset-2 text-bone" data-clip-maker-link>
        <bdi>{credit.name}</bdi>
      </Link>
    </span>
  );
}

/** The credit as the end of a list row's line (" · Clipped by …"); never a link, because the
 *  whole row is already one. */
export function ClipMakerSuffix({ clip, profiles }: {
  clip: Pick<StoredClip, 'ownerPubkey' | 'ownerName'>;
  profiles: Map<string, ProfileMetadata> | null;
}) {
  if (!profiles || !makerCredit(profiles.get(clip.ownerPubkey), clip.ownerName)) return null;
  return <> · <ClipMaker clip={clip} profiles={profiles} /></>;
}
