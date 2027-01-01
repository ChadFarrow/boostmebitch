// The read of a kind:0 that a ⚡ ZAP pays from: the playlist maker's
// (`maker-zap.tsx`), the clip maker's (`components/clips/clip-zap.tsx`) and,
// by a rule of its own (`readAuthor`), a note author's (`components/note-zap.tsx`).
// One copy, so the surfaces cannot disagree about what "this person has no
// Lightning address" means. docs/money-boosts.md, "A playlist maker's ZAP" and
// "A clip maker's ZAP".
//
// Moved here word for word out of `maker-zap.tsx` on 2026-12-12, when the clip
// page grew the second ZAP.

import { fetchProfileDetailed } from '@/lib/nostr';
import { readOnePayee } from '@/lib/nostr/live-streams';
import type { ProfileMetadata } from '@/lib/nostr/profile-metadata';

export type MakerRead =
  | { state: 'reading' }
  /** The kind:0 names a Lightning address. */
  | { state: 'found'; name?: string; lud16?: string; lud06?: string }
  /** The relays answered, and the newest kind:0 (if any) names no address. */
  | { state: 'none'; name?: string }
  /** Nothing to believe: no profile in hand and the read was degraded. */
  | { state: 'unread' };

/**
 * A HINT that the maker can be zapped: the name and whether a Lightning address
 * is there. It LIGHTS the tile and nothing more — it never names the payee. The
 * device's cached kind:0 gives one at once; else the first kind:0 a relay sends.
 * Measured on beta 2026-11-25: purplepag.es answered at 1.0 s and 2.9 s, while
 * the settled read waited on relays that never connected (damus, nos.lol) or
 * never answered (primal) until 2.6 s and 4.5 s — on a desktop line; a phone
 * waits longer (Chad: "It just takes a minute to light up").
 */
export type MakerHint = { name?: string; zappable: boolean };

export function hintOf(p: ProfileMetadata | null | undefined): MakerHint | null {
  if (!p) return null;
  return {
    name: p.display_name?.trim() || p.name?.trim() || undefined,
    zappable: !!(p.lud16?.trim() || p.lud06?.trim()),
  };
}

/** The SETTLED read: the newest kind:0 the relays hold. Only this names a payee. */
export async function readMaker(pubkey: string, onHint?: (h: MakerHint) => void): Promise<MakerRead> {
  try {
    // `fetchProfileDetailed`, never `fetchProfile`: "this maker has no address"
    // is a claim on screen, and a bare null is also what a dead relay set gives.
    const { profile, trustworthy } = await fetchProfileDetailed(
      pubkey,
      undefined,
      onHint ? (p) => { const h = hintOf(p); if (h) onHint(h); } : undefined,
    );
    const name = profile?.display_name?.trim() || profile?.name?.trim() || undefined;
    const lud16 = profile?.lud16?.trim() || undefined;
    const lud06 = profile?.lud06?.trim() || undefined;
    if (lud16 || lud06) return { state: 'found', name, lud16, lud06 };
    return trustworthy ? { state: 'none', name } : { state: 'unread' };
  } catch {
    return { state: 'unread' };
  }
}

/**
 * The same for the AUTHOR of a note, with the read of a Nostr live show's payee (`readPayees`): the
 * newest kind:0 on the relays, on the author's own ones when the others have none, and when no relay
 * answers the address that one gave this device in the last 7 days. docs/money-boosts.md, "⚡ zap on
 * a note".
 */
export async function readAuthor(pubkey: string): Promise<MakerRead> {
  const { known, answered } = await readOnePayee(pubkey);
  const address = known?.address?.trim() || known?.lud06?.trim();
  if (address) return { state: 'found', ...(address.includes('@') ? { lud16: address } : { lud06: address }) };
  return { state: answered ? 'none' : 'unread' };
}
