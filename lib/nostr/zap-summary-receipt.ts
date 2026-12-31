// Mint the summary receipt for a boost: the ONE kind:9735 the note quotes.
//
// The sender signs a kind:9734 for the sats the boost actually paid, addressed
// to the site's key; the site derives and signs the 9735 (app/api/nostr/
// zap-receipt-sign); this publishes it and hands back the quote. Why a receipt
// for the total exists at all, and what it does and does not claim, is in
// lib/nostr/zap-request.ts.
//
// NEVER THROWS AND NEVER HOLDS UP THE BOOST. Every failure — no signer, a signer
// that declined, the oracle unconfigured, no relay accepting — is `null`, and
// the note then quotes nothing. The sats have already moved by the time this
// runs; a missing quote costs Fountain's ⚡ figure and nothing else.
//
// FOR EVERY BOOST THAT POSTS TO NOSTR — "Don't post" is the only thing that
// skips it. `as: 'self'` when the user's key publishes the note: the user signs
// the 9734 and the receipt's `P` names them. `as: 'site'` when the note is
// site-published (signed out, or Anonymous): the site authors the 9734 from a
// bounded spec, so the receipt's sender is the site, as the note's author is,
// and nothing names the user. A caller decides `as` by the same rule it picks
// the note's signer with; this checks the signer again because it is not
// reactive.

import { nip19, type Event } from 'nostr-tools';
import { BRAND, type Brand } from '@/lib/brand';
import { activeNostr } from './signer';
import { publishSignedEvent, unlessStopped } from './publish';
import { DEFAULT_RELAYS } from './relays';
import { ownSend } from './own-relay';
import { zapRequestTags, type Nip73Refs, type SummarySpec } from './zap-request';

/** The summary receipt, ready to be quoted by the boost note. */
export interface QuotedZapReceipt {
  id: string;
  /** The site's key. Goes in the `q` tag and the `nevent` author hint. */
  pubkey: string;
  /**
   * Hints, so a reader can find it: relays that ACCEPTED the receipt, never
   * more than three. A hint naming a relay that never took it sends every
   * reader to an empty answer.
   */
  relays: string[];
  /**
   * The signed receipt itself. A site-signed note sends it to site-stamp, which
   * refuses a receipt that claims more than the note (lib/site-stamp.ts,
   * `quotedReceiptFits`).
   */
  event: Event;
}

/** The site's pubkey in hex, from the per-brand pinned npub. */
export function siteHexPubkey(brand: Brand = BRAND): string | null {
  try {
    const d = nip19.decode(brand.siteNpub);
    return d.type === 'npub' ? d.data : null;
  } catch {
    return null;
  }
}

export async function mintSummaryReceipt(args: {
  /** Sats the legs actually settled — never the typed amount. */
  paidSats: number;
  /** The show and item the boost was for; mirrored onto the receipt. */
  refs: Nip73Refs;
  /**
   * Where the receipt is published, and what its request names, for `as: 'self'`.
   * A site-authored receipt goes to DEFAULT_RELAYS, like the note that quotes it.
   * Both go to the app's own relay beside them; the request does not name it.
   */
  relays: string[];
  /** Who authors the request — the same answer as who signs the note. */
  as: 'self' | 'site';
  /**
   * The NOTE's brand (`PublishArgs.brand`), from `noteBrandFor` at the call site.
   * Its deploy mints the receipt and its site key is the one the request names,
   * so the note and the receipt it quotes come from ONE deploy: a site-signed
   * note may only quote a receipt its own key signed (site-sign's `q` rule).
   * REQUIRED: a default here (it was `BRAND`) is a second brand decision that can
   * disagree with the note's.
   */
  brand: Brand;
  /**
   * Stops the wait for the user's signature (`as: 'self'` only). Fired first,
   * nothing is minted, and a signature that arrives afterwards is dropped — so
   * the caller must test `signal.aborted` itself: this answers null either way.
   */
  signal?: AbortSignal;
  /** The user's signer answered (`as: 'self'` only). */
  onSigned?: () => void;
}): Promise<QuotedZapReceipt | null> {
  try {
    if (!Number.isFinite(args.paidSats) || args.paidSats <= 0) return null;
    const { brand } = args;
    const site = siteHexPubkey(brand);
    if (!site) return null;
    // Decided HERE, not by the callers: both modals pass the sender's own list.
    const wanted = args.as === 'site' ? DEFAULT_RELAYS : args.relays;
    const relays = [...new Set(wanted.filter((r) => r.startsWith('wss://')))].slice(0, 8);
    if (relays.length === 0) return null;
    const amountMsat = Math.floor(args.paidSats) * 1000;

    let payload: { request: Event } | { spec: SummarySpec };
    if (args.as === 'self') {
      const nostr = activeNostr();
      if (!nostr) return null;
      if (args.signal?.aborted) return null;
      const request = await unlessStopped(nostr.signEvent({
        kind: 9734,
        created_at: Math.floor(Date.now() / 1000),
        content: '',
        tags: zapRequestTags({ relays, amountMsat, recipientPubkey: site, refs: args.refs }),
      }), args.signal);
      args.onSigned?.();
      payload = { request };
    } else {
      payload = { spec: { amountMsat, relays, refs: args.refs } };
    }

    // Another brand's deploy is asked across origins (it answers this one with
    // CORS); when it cannot be reached this is `null` like any other failure,
    // never this deploy's route — its key is not the one the request names.
    const route = brand.id === BRAND.id
      ? '/api/nostr/zap-receipt-sign'
      : `${brand.origin}/api/nostr/zap-receipt-sign`;
    const res = await fetch(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const { event } = (await res.json()) as { event?: Event };
    if (!event || event.kind !== 9735) return null;
    // ANOTHER brand's deploy answered across origins: quote its receipt only when
    // the key the request named — that brand's own site key — signed it. A note
    // citing a receipt from any other key would claim an attestation that brand
    // never made. This deploy's own route signs with the key its site notes use,
    // and site-stamp refuses a quoted receipt that key did not sign, so it needs
    // no pinned-npub test: that test would refuse every receipt on a deploy whose
    // key is a test key (e2e:sitestamp).
    if (brand.id !== BRAND.id && event.pubkey !== site) return null;

    const published = await publishSignedEvent(event, relays, 'all', undefined, ownSend());
    // A receipt nobody holds is not worth quoting: the quote would point every
    // reader at an empty answer. Same rule as `assertPublished`, without the
    // throw, because nothing here may fail the boost.
    if (published.acceptedRelays.length === 0) return null;
    return {
      id: event.id,
      pubkey: event.pubkey,
      relays: published.acceptedRelays.slice(0, 3),
      event,
    };
  } catch {
    return null;
  }
}
