'use client';

// ⚡ zap on a note card, open. The payee is read from the relays at EVERY press (this mounts with the
// dialog): the profile on the note is for the name, and can be a copy that this device or the read
// index had. Until the read lands the dialog says "Reading…" and offers no Send.
// docs/money-boosts.md, "⚡ zap on a note".

import { useEffect, useState } from 'react';
import type { NostrIdentity, ProfileMetadata } from '@/lib/nostr';
import { readAuthor, type MakerRead } from './lists/maker-read';
import { ZapDialog } from './zap-dialog';

export function NoteZap({ person, eventId, identity, covered, onClose }: {
  /** Whom the card names (`notePerson`). */
  person: { pubkey: string; npub: string; profile: ProfileMetadata | null };
  eventId: string;
  identity: NostrIdentity;
  /** Another pay window is on top of this one. */
  covered?: boolean;
  onClose: () => void;
}) {
  // Keyed by pubkey, so a read for one person never pays another.
  const [read, setRead] = useState<{ pubkey: string; r: MakerRead } | null>(null);
  const { pubkey, npub, profile } = person;
  useEffect(() => {
    let live = true;
    void readAuthor(pubkey).then((r) => { if (live) setRead({ pubkey, r }); });
    return () => { live = false; };
  }, [pubkey]);

  const cur: MakerRead = read?.pubkey === pubkey ? read.r : { state: 'reading' };
  const { lud16, lud06 } = cur.state === 'found' ? cur : {};
  return (
    <ZapDialog
      recipient={{ pubkey, npub, name: profile?.display_name || profile?.name, lud16, lud06 }}
      eventId={eventId}
      identity={identity}
      covered={covered}
      onClose={onClose}
      payeePending={cur.state === 'reading'}
      noAddressText={cur.state === 'unread'
        ? "Could not read this author's Nostr profile: the relays did not answer. Close this and try again."
        : undefined}
    />
  );
}
