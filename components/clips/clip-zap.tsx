'use client';

// ⚡ ZAP on the clip page (`/clip/<id>`): a NIP-57 zap to the clip's MAKER, paid
// to the Lightning address on the maker's own Nostr profile (Chad, 2026-12-12:
// "if they have a Nostr account on the main site, when someone is playing the
// clip back, let's go ahead and add a zap button"; and, asked whether the page
// should also BOOST the episode: "1" — the maker only).
//
// A zap to a PERSON, like ⚡ zap on a Nostr note and ⚡ ZAP on a community
// playlist, never a boost: no boostagram, no value block, no keysend (boost
// invariant 12). It pays through the one `<ZapDialog>`. docs/money-boosts.md,
// "A clip maker's ZAP", holds the reasoning for each rule below.

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { nip19 } from 'nostr-tools';
import { useApp } from '@/lib/store';
import { siteLandingUrl } from '@/lib/nostr';
import { BRAND } from '@/lib/brand';
import { useGuestKey } from '@/lib/community/use-guest-key';
import type { ProfileMetadata } from '@/lib/nostr/profile-metadata';
import { clipDisplayTitle, clipZapShown, type StoredClip } from '@/lib/community/clip-rules';
import { BoltIcon } from '../icons';
import { hintOf, readMaker, type MakerRead } from '../lists/maker-read';

// DEFERRED, as in `maker-zap.tsx`: most readers never open it, and it pulls in
// the payment rails.
const ZapDialog = dynamic(() => import('../zap-dialog').then((m) => m.ZapDialog), { ssr: false });

type ZapClip = Pick<StoredClip, 'ownerPubkey' | 'ownerName' | 'feedGuid' | 'itemGuid' | 'title' | 'snapshot'>;

export function ClipZap({ clip, profiles }: {
  clip: ZapClip;
  /** `useClipMakers`' answer: `null` while it asks. A hint, never a payee. */
  profiles: Map<string, ProfileMetadata> | null;
}) {
  const identity = useApp((s) => s.identity);
  const setSignInOpen = useApp((s) => s.setSignInOpen);
  const guest = useGuestKey();
  const [open, setOpen] = useState(false);
  // The SETTLED read of the newest press. Only it names the payee: the profile
  // in `profiles` can be the device's cache, up to seven days old.
  const [read, setRead] = useState<{ n: number; r: MakerRead } | null>(null);
  const press = useRef(0);
  useEffect(() => () => { press.current = -1; }, []);

  const owner = clip.ownerPubkey;
  const profile = profiles?.get(owner) ?? null;
  const shown = !!profiles && clipZapShown({
    ownerPubkey: owner,
    ownerName: clip.ownerName,
    profile,
    viewerPubkey: identity?.pubkey,
    guestPubkey: guest?.pubkey,
    guestKnown: guest !== undefined,
  });
  if (!shown && !open) return null;

  function onPress() {
    // A zap request is signed by the viewer's key. Signed out there is none, so
    // the press opens the sign-in sheet (no anonymous zap).
    if (!identity) { setSignInOpen(true); return; }
    // The payee is read from the relays at EVERY press, never kept from page
    // load and never taken from our database (`owner_name` is typed text, and
    // the row holds no address). Until it lands the dialog says "Reading…" and
    // offers no Send.
    const n = ++press.current;
    setRead({ n, r: { state: 'reading' } });
    setOpen(true);
    void readMaker(owner).then((r) => { if (press.current === n) setRead({ n, r }); });
  }

  const cur: MakerRead = read?.n === press.current ? read.r : { state: 'reading' };
  const lud16 = cur.state === 'found' ? cur.lud16 : undefined;
  const lud06 = cur.state === 'found' ? cur.lud06 : undefined;
  // The kind:0's own name, never `owner_name`: a payment dialog's title is not
  // the guest's typed text. With none, `<ZapDialog>` shows the short npub.
  const name = (cur.state === 'found' || cur.state === 'none' ? cur.name : undefined) || hintOf(profile)?.name;
  const noAddressText = cur.state === 'none'
    ? "This clip's maker has no Lightning address on their Nostr profile, so they can't receive zaps."
    : "Could not read the maker's Nostr profile: the relays did not answer. Close this and try again.";

  return (
    <>
      {shown && (
        <button
          type="button"
          onClick={onPress}
          className="btn-ghost min-h-11"
          title={identity ? 'Zap the maker of this clip (NIP-57)' : 'Sign in to zap the maker of this clip'}
          aria-label="Zap the maker of this clip"
          data-clip-zap
        >
          <BoltIcon className="w-4 h-4 text-bolt" />
          ZAP
        </button>
      )}
      {open && identity && (
        <ZapDialog
          recipient={{ pubkey: owner, npub: nip19.npubEncode(owner), name, lud16, lud06 }}
          identity={identity}
          onClose={() => { press.current++; setOpen(false); }}
          // The receipt names the clip's EPISODE: the recipient's server mirrors
          // the NIP-73 pairs onto it, and that is the only place it says what
          // for (the maker's /npub page shows "→ show · episode"). Both guids are
          // the ones the server took from Podcast Index (`asIndexed`). The hints
          // are signed into a receipt for good, so they are this brand's PUBLIC
          // episode links (`siteLandingUrl` on `BRAND.origin`): never
          // `window.location` (alpha, a dev server), and never `/clip/<id>`,
          // which answers 404 wherever the clips switch is off.
          refs={{
            podcastGuid: clip.feedGuid,
            episodeGuid: clip.itemGuid,
            podcastUrl: siteLandingUrl(clip.feedGuid, undefined, BRAND.origin),
            episodeUrl: siteLandingUrl(clip.feedGuid, clip.itemGuid, BRAND.origin),
          }}
          // <bdi>: the title is the maker's own text, and a right-to-left
          // override in it would run on over the address that is paid.
          subtitle={<>For the clip “<bdi>{clipDisplayTitle(clip)}</bdi>”{lud16 ? <>, to <bdi>{lud16}</bdi></> : null}.</>}
          noAddressText={noAddressText}
          payeePending={cur.state === 'reading'}
          commentPlaceholder="great clip"
        />
      )}
    </>
  );
}
