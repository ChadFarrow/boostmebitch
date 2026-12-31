// NIP-57 zap flow.
//
//   1. Fetch recipient profile, read lud16 (or decode lud06 → LNURL).
//   2. GET the LNURL-pay metadata, confirm allowsNostr / nostrPubkey.
//   3. Build + sign a kind:9734 zap request via the user's NIP-07 signer.
//   4. GET <callback>?amount=<msat>&nostr=<encoded>&lnurl=<lnurl> → BOLT11.
//   5. Pay the invoice via NWC, Spark, or WebLN (same rails as boost).
//
// We deliberately reuse the boost rails for step 5; the only Lightning bit
// here that the boost orchestrator doesn't already do is the LNURL ↔ zap
// request handshake.

import { decodeLnurl, encodeLnurl } from './lnurl-bech32';
import type { EventTemplate } from 'nostr-tools';
import { WALLET_CHANGED_MSG, buildLnurlComment, getErrorMessage, lnurlCallbackRefused, lnurlCommentRetry, lnurlErrorReason } from '../util';
import { sparkPayInvoice } from './spark';
import { weblnPayInvoice } from './webln';
import { payerOf, pickRail, type Rail } from './boost';
import { bolt11AmountMsat } from './bolt11';
import { lnurlFetch } from './lnurl-fetch';
import { zapRequestTags, type Nip73Refs } from '@/lib/nostr/zap-request';
import { NwcIndeterminateError } from './nwc-errors';
// Re-exported so a component can tell "the wallet never answered" from a plain failure
// without reaching past the v4v surface (docs/money-boosts.md, rule 11).
export { NwcIndeterminateError };
import { activeNostr } from '@/lib/nostr/signer';
import { lateSigner, unlessStopped, SignStoppedError } from '@/lib/nostr/publish';

/** A provider's LUD-06 payRequest document, plus the two NIP-57 fields. */
interface LnurlPayMetadata {
  callback: string;
  minSendable: number;
  maxSendable: number;
  commentAllowed?: number;
  metadata?: string;
  allowsNostr?: boolean;
  nostrPubkey?: string;
}

/**
 * Nothing was paid, so the caller may still pay this another way.
 *
 * The distinction is the same one `NwcNotAttemptedError` draws on the boost
 * rails. No caller falls back today — the note card's zap reports any failure —
 * but the class is what would license one, and widening it to cover a wallet
 * failure would re-pay a zap that already went out.
 */
export class ZapNotAttemptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZapNotAttemptedError';
  }
}
const STOPPED = 'the zap was stopped before it was paid';

/**
 * The user's signer did not sign the zap request — it refused, or it did not
 * answer — so nothing was paid. A `ZapNotAttemptedError` like every failure
 * before the invoice, told apart so the dialog can say it calmly: a NIP-57 zap
 * is signed BEFORE it is paid, so a deny here is the user choosing not to zap,
 * not a fault. `reason` is the signer's own words, quoted, never paraphrased.
 */
export class ZapNotSignedError extends ZapNotAttemptedError {
  readonly reason: string;
  constructor(reason: string) {
    super(`your signer did not sign the zap request (“${reason}”), so nothing was paid`);
    this.name = 'ZapNotSignedError';
    this.reason = reason;
  }
}

/** What `sendZap` hands back: the payment's preimage. */
export interface SendZapResult {
  preimage: string;
}

interface PreparedZap {
  invoice: string;
  rail: Rail;
  /** The wallet of the press (`payerOf`). */
  payer: string | null;
}

// Both directions have NO length limit: see `encodeLnurl` (a Lightning address
// on getalby.com or Wallet of Satoshi encodes past bech32's 90-character default).
function lud06ToUrl(lud06: string): string {
  return decodeLnurl(lud06);
}

function lnAddressToUrl(addr: string): string {
  const [name, domain] = addr.split('@');
  if (!name || !domain) throw new Error(`Invalid lightning address: ${addr}`);
  return `https://${domain}/.well-known/lnurlp/${name}`;
}

async function fetchPayMetadata(url: string): Promise<LnurlPayMetadata> {
  // Through `lnurlFetch`, never a bare fetch — the same reason `lnaddr.ts` does.
  // A provider that sends no CORS header on this document is unreadable from
  // the page, and a zap needs this document before it can ask for an invoice.
  const r = await lnurlFetch(url);
  if (!r.ok) throw new Error(`LNURL lookup failed (${r.status})`);
  let data: LnurlPayMetadata & { tag?: string };
  try {
    data = JSON.parse(r.text);
  } catch {
    throw new Error('LNURL lookup did not return JSON');
  }
  if (data.tag !== 'payRequest') throw new Error('Not a payRequest endpoint');
  return data;
}

function lnurlBech32(rawUrl: string): string {
  return encodeLnurl(rawUrl);
}

export async function sendZap(args: {
  recipientPubkey: string;
  recipientLud16?: string;
  recipientLud06?: string;
  amountSats: number;
  comment?: string;
  /** Optional event id being zapped (omit for pubkey-only "profile zap"). */
  eventId?: string;
  /**
   * The show (and item) this zap is FOR, as NIP-73 `k`/`i` pairs. The
   * recipient's server mirrors them onto the receipt, which is the only place a
   * receipt says what it paid for. A playlist maker's ZAP names the playlist
   * (`components/lists/playlist-zap.tsx`); a zap on a note names nothing.
   * This is not a boost: no boostagram, no value block (boost invariant 12).
   */
  refs?: Nip73Refs;
  /** Relays where the zap receipt should be published; the recipient's LN
   *  service publishes the receipt, so include relays the recipient is likely
   *  to read from. */
  relays: string[];
  /** Rail the user picked in the modal. Falls back to pickRail() priority when
   *  omitted — without threading it, a WebLN-override user got zapped over NWC. */
  rail?: Rail;
  /**
   * Stops the zap at any point BEFORE the invoice reaches the wallet: while the
   * zap request waits for the user's signer, and during the invoice fetch. A
   * signature that arrives after it fired is dropped, and nothing is paid. It
   * cannot stop a payment the wallet already has — `onPaying` marks that line.
   */
  signal?: AbortSignal;
  /**
   * Called synchronously right before the invoice goes to the wallet, after the
   * last `signal` check. From here on the zap cannot be stopped, so a dialog
   * that let the user close it while the signer was asked must stop letting it.
   */
  onPaying?: () => void;
  /** The user's signer signed the zap request (the dialog's label moves on). */
  onSigned?: () => void;
}): Promise<SendZapResult> {
  let prepared: PreparedZap;
  try {
    prepared = await prepareZap(args);
  } catch (e) {
    // TOTAL by construction, and that is the point. Everything prepareZap does
    // happens before any invoice is paid, so every failure it can raise proves
    // nothing moved — which is what would license a caller to pay another way.
    // Classifying throw sites one at a time is how the opposite mistake gets
    // made: one unwrapped `throw` reads as a payment failure. Same discipline
    // as NwcNotAttemptedError; see boost invariant 11 in CLAUDE.md.
    throw e instanceof ZapNotAttemptedError
      ? e
      : new ZapNotAttemptedError(e instanceof Error ? e.message : String(e));
  }

  // The last moment the zap can be stopped: nothing has reached a wallet yet.
  if (args.signal?.aborted) throw new ZapNotAttemptedError(STOPPED);
  // The signer can take minutes. A zap stays with the wallet of its press.
  if (payerOf(prepared.rail) !== prepared.payer) throw new ZapNotAttemptedError(WALLET_CHANGED_MSG);
  args.onPaying?.();

  let preimage: string;
  try {
    // Loaded here, not at module top: `sendZap` is reached from the boost modal,
    // which is in every route's first load. See lib/v4v/nwc-state.ts.
    if (prepared.rail === 'nwc') preimage = await (await import('./nwc')).nwcPayInvoice(prepared.invoice);
    else if (prepared.rail === 'spark') preimage = await sparkPayInvoice(prepared.invoice);
    else preimage = await weblnPayInvoice(prepared.invoice);
  } catch (e) {
    // NOT a ZapNotAttemptedError. The invoice was handed to a wallet, so this
    // leg is finished either way and must never be re-paid over LNURL.
    //
    // The wrapper must PRESERVE indeterminacy. `nwcPayInvoice` already mapped
    // a reply timeout to `NwcIndeterminateError` — the request was published
    // and the wallet may have paid — and `payOne`'s outer catch reads that
    // class to render `?` instead of ✗. A plain Error here stripped it, so a
    // zap leg on a wallet that never answered showed ✗, and a ✗ is what talks
    // the user into boosting again and paying twice. Same rule, same shape, as
    // the keysend→LNURL wrapper in boost.ts.
    //
    // The wording claims nothing about WHY. It said "wallet rejected the zap
    // invoice", which is false for the commonest cause: the wallet's relay
    // could not be reached at all ("Failed to connect to wss://…"), so no
    // wallet saw the invoice. `msg` carries the actual reason.
    const msg = e instanceof Error ? e.message : String(e);
    const wrapped = `zap via ${prepared.rail} wallet did not complete: ${msg}`;
    throw e instanceof NwcIndeterminateError
      ? new NwcIndeterminateError(wrapped)
      : new Error(wrapped);
  }
  return { preimage };
}

/**
 * Everything up to and including the invoice, none of which spends anything.
 *
 * Split out of `sendZap` so the boundary between "nothing moved" and "the wallet
 * has the invoice" is a scope rather than a convention.
 */
async function prepareZap(args: Parameters<typeof sendZap>[0]): Promise<PreparedZap> {
  // The wallet of the PRESS: read before the wait for the signer, or a wallet that changed
  // meanwhile would pass for it (`payer` below, compared again in `sendZap`).
  const rail = args.rail ?? pickRail();
  const payer = rail && payerOf(rail);
  const nostr = activeNostr() ?? (await lateSigner(args.signal).catch((e) => {
    throw e instanceof SignStoppedError ? new ZapNotAttemptedError(STOPPED) : e;
  }));
  if (!nostr) {
    throw new Error('No Nostr signer available');
  }
  if (!rail) {
    throw new Error('No payment provider available (connect NWC, Spark, or WebLN)');
  }
  // Loaded here, so that `sendZap` waits for nothing between its last look at the wallet and the payment.
  if (rail === 'nwc') await import('./nwc');

  const lnurlSourceUrl = args.recipientLud16
    ? lnAddressToUrl(args.recipientLud16)
    : args.recipientLud06
      ? lud06ToUrl(args.recipientLud06)
      : null;
  if (!lnurlSourceUrl) {
    throw new Error('Recipient has no Lightning address (lud16/lud06) on their Nostr profile');
  }

  const meta = await fetchPayMetadata(lnurlSourceUrl);
  if (!meta.allowsNostr || !meta.nostrPubkey) {
    throw new Error("Recipient's Lightning provider does not support Nostr zaps");
  }
  const amountMsat = args.amountSats * 1000;
  if (amountMsat < meta.minSendable || amountMsat > meta.maxSendable) {
    throw new Error(
      `Amount out of range (${meta.minSendable}-${meta.maxSendable} msat)`,
    );
  }

  const lnurl = lnurlBech32(lnurlSourceUrl);
  const receiptRelays = args.relays.slice(0, 8);

  // The tag list is a pinned pure function — see lib/nostr/zap-request.ts for
  // the two real Fountain requests it is checked against. `p` is the zapped
  // author's pubkey and `e` the zapped note.
  //
  // No `client` tag. The recipient's LNURL server reads this event before any
  // relay does, so an app-identity claim here is a money-path change.
  const tags = zapRequestTags({
    relays: receiptRelays,
    amountMsat,
    lnurl,
    recipientPubkey: args.recipientPubkey,
    eventId: args.eventId,
    refs: args.refs,
  });

  // The zap request's content is what Nostr clients RENDER as the zap message,
  // so it is the human's prose.
  const template: EventTemplate = {
    kind: 9734,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: args.comment ?? '',
  };
  // Signed BEFORE anything is paid (NIP-57), so a refusal or a signer that
  // never answers ends the zap here, with nothing spent. `signal` is the
  // dialog's close: before it, a close left this running, so a signature that
  // came after it (an approval tapped a minute later) paid a zap whose dialog
  // was gone.
  // Stopped already, during the address lookup above: the signer is not asked,
  // or its prompt would come up for a zap that nobody waits for.
  if (args.signal?.aborted) throw new ZapNotAttemptedError(STOPPED);
  let signed: Awaited<ReturnType<typeof nostr.signEvent>>;
  try {
    signed = await unlessStopped(nostr.signEvent(template), args.signal);
  } catch (e) {
    if (e instanceof SignStoppedError) throw new ZapNotAttemptedError(STOPPED);
    throw new ZapNotSignedError(getErrorMessage(e, 'no answer'));
  }
  args.onSigned?.();

  // The LUD-21 comment is the typed message, fitted to `commentAllowed`. No
  // BoostBox descriptor: a zap is never a boost payment (boost invariant 12),
  // so there is no `rss::payment` record to point at.
  const commentArgs = { message: args.comment };
  const comment = buildLnurlComment(commentArgs, meta.commentAllowed);

  // LUD-06 error shape is { status: 'ERROR', reason }; some non-compliant
  // services use `message`, `error`, or just return a plain-text body, and a
  // refusal arrives as a 200 as often as a 4xx. `lnurlErrorReason` tries them
  // all so the user sees the actual reason instead of "no invoice".
  const ask = async (c: string | undefined) => {
    const u = new URL(meta.callback);
    u.searchParams.set('amount', String(amountMsat));
    u.searchParams.set('nostr', JSON.stringify(signed));
    u.searchParams.set('lnurl', lnurl);
    if (c) u.searchParams.set('comment', c);
    const res = await lnurlFetch(u.toString());
    let data: Record<string, unknown> | null = null;
    try { data = JSON.parse(res.text); } catch { /* non-JSON body */ }
    const why = lnurlErrorReason(res.text);
    return { res, data, why, failed: lnurlCallbackRefused(res.status, res.text) };
  };

  let out = await ask(comment);
  // Same refusal and same answer as `fetchLnInvoice` — see the long note
  // there. A service that under-enforces its advertised `commentAllowed`
  // otherwise kills the zap with the sats still in the wallet, and nothing
  // moved before the refusal, so asking again for an invoice is safe. The
  // retry costs the reader nothing: the typed message also rides in the
  // kind:9734 `content`, which is the copy every Nostr client renders.
  if (out.failed && comment) {
    const retry = lnurlCommentRetry(commentArgs, out.why, comment);
    if (retry) {
      console.info(
        retry.comment === undefined
          ? `[zap] comment of ${comment.length} refused for length; retrying with no comment ` +
              `(${out.why ?? 'no reason given'}) — the message still rides in the kind:9734 content`
          : `[zap] comment of ${comment.length} refused; retrying at ${retry.comment.length}`,
      );
      out = await ask(retry.comment);
    }
  }
  if (out.failed) {
    throw new Error(
      out.why ? `LNURL service: ${out.why}` : `LNURL callback failed (${out.res.status})`,
    );
  }
  const invoice = out.data?.pr;
  if (typeof invoice !== 'string' || !invoice) {
    throw new Error('LNURL callback returned no invoice');
  }
  // We always request a concrete amount; an amountless invoice (null) would
  // let the server pick — reject it along with any mismatch.
  const invoiceMsat = bolt11AmountMsat(invoice);
  if (invoiceMsat === null || invoiceMsat !== amountMsat) {
    throw new Error(
      `Zap invoice amount mismatch: requested ${amountMsat} msat, invoice is for ${invoiceMsat ?? 'no amount'}`,
    );
  }

  return { invoice, rail, payer };
}
