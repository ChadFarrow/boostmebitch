/**
 * Which payment a kind:1 may show as its own: the sats stamp on a card.
 *
 * Two sources, and nothing else:
 *  1. the note's own boost data (an `amount` tag, a boost `t` tag). A kind:9735 that opens
 *     an episode thread is a payment itself, so it shows its own figure;
 *  2. a kind:9735 receipt that the note QUOTES: a `q` tag, or its address in the text.
 *
 * **An `e` tag is never a quote here, with any marker.** Until 2026-12-24 each one was, so
 * a note that only ANSWERED a receipt, or named one in a thread tag, showed the sats of a
 * payment that was not its own. No real boost needs the `e` tag: of 5,831 notes in the live
 * index, none names a receipt in one (`scripts/paid-note-forms.mjs` has the measurement and
 * every form this reads).
 *
 * Imports npm packages only (`scripts/import-free.mjs`), so `check:paidstamp` loads this
 * exact module under plain Node.
 */
import { decode } from 'nostr-tools/nip19';
import type { Event } from 'nostr-tools';

/**
 * Every event id this note quotes, plus relay hints: `q` tags (NIP-18) and any
 * `nostr:nevent…` / `nostr:note…` address in the text (NIP-27). Fountain writes the second
 * form only, so a tag scan alone misses its boosts.
 */
export function parseQuoteRefs(e: Event): { ids: string[]; relayHints: string[] } {
  const ids = new Set<string>();
  const relays = new Set<string>();
  for (const t of e.tags) {
    if (t[0] === 'q' && typeof t[1] === 'string' && t[1].length === 64) {
      ids.add(t[1]);
      if (typeof t[2] === 'string' && t[2].startsWith('wss://')) relays.add(t[2]);
    }
  }
  const NOSTR_RE = /nostr:(n(?:event|ote)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = NOSTR_RE.exec(e.content)) !== null) {
    try {
      const decoded = decode(m[1]);
      if (decoded.type === 'nevent') {
        ids.add(decoded.data.id);
        for (const r of decoded.data.relays ?? []) relays.add(r);
      } else if (decoded.type === 'note') {
        ids.add(decoded.data);
      }
    } catch {
      // skip malformed refs
    }
  }
  return { ids: [...ids], relayHints: [...relays] };
}

/**
 * The payment of one note. `quoted` holds the events in hand, by id: it may hold more than
 * this note quotes, and only what it quotes counts. `receiptMsat` is `zapReceiptAmountMsat`
 * (./zap-receipt.ts), handed in because that module imports others of this app.
 */
export function notePayment(
  e: Event,
  quoted: ReadonlyMap<string, Event>,
  receiptMsat: (receipt: Event) => number | null,
): { amountMsat: number | null; isBoost: boolean; quotesResolved: boolean } {
  const amountTag = e.tags.find((t) => t[0] === 'amount')?.[1];
  let amountMsat: number | null = amountTag ? Number(amountTag) : null;
  if (!Number.isFinite(amountMsat) || (amountMsat ?? 0) <= 0) amountMsat = null;
  // Most Lightning servers write the figure of a receipt in the invoice only.
  const isReceipt = e.kind === 9735;
  if (isReceipt) amountMsat ??= receiptMsat(e);

  // Fountain et al. publish the payment as a kind:9735 zap receipt and post
  // a separate kind:1 narrative note that quote-references the receipt. The
  // wrapper note carries the NIP-73 podcast tags but no amount of its own,
  // so we resolve the first quoted zap receipt and adopt its amount.
  //
  // A quoted receipt is a payment even when none of its three amount sources
  // can be read: the note is still a boost (the card's amountless `⚡ boost`
  // stamp), and `isPodcastComment` would otherwise call it a COMMENT — over a
  // receipt that is in hand. The loop goes on looking for one that does state
  // an amount.
  const { ids: quotedIds } = parseQuoteRefs(e);
  let viaZapReceipt = false;
  if (amountMsat === null) {
    for (const id of quotedIds) {
      const q = quoted.get(id);
      if (q?.kind !== 9735) continue;
      viaZapReceipt = true;
      const m = receiptMsat(q);
      if (m !== null) {
        amountMsat = m;
        break;
      }
    }
  }

  // Different apps tag boosts differently: BoostMeBitch and Helipad-style
  // aggregators emit `t:boostagram`; some clients (Fountain, Wavlake
  // variants) may omit it but still emit a positive `amount` tag, or wrap
  // a kind:9735 zap receipt as above. Treat any of those as a boost so the
  // ⚡ stamp shows up consistently.
  const isBoost =
    e.tags.some((t) => t[0] === 't' && (t[1] === 'boostagram' || t[1] === 'value4value')) ||
    (amountMsat !== null && amountMsat > 0) ||
    isReceipt || viaZapReceipt;

  return { amountMsat, isBoost, quotesResolved: quotedIds.every((id) => quoted.has(id)) };
}

/**
 * False for a saved copy of a note whose boost stamp is not its own: no boost data, and it
 * quotes nothing. The reader before 2026-12-24 saved such stamps, and the feed cache keeps
 * what it has (`richer`, ./use-feed.ts). So that copy is not painted, and the next read
 * brings the note back as it is.
 */
export function savedStampHolds(note: { isBoost: boolean; rawEvent?: Event }): boolean {
  if (!note.isBoost || !note.rawEvent) return true;
  return parseQuoteRefs(note.rawEvent).ids.length > 0 || notePayment(note.rawEvent, new Map(), () => null).isBoost;
}
