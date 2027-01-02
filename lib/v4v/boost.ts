// Boost orchestrator. Walks the value block, splits sats by weight,
// and pays each recipient via the best available rail.
//
// Drop-in replacement target: when v4v-toolkit ships its boost helper,
// import from there and delete the bodies of the helpers below.

import type { Boostagram, ValueBlock, ValueRecipient, BoostResult, NwcLegCheck } from '@/lib/types';
import { hasNwc, nwcConnectionId, nwcGetMethods } from './nwc-state';
import { isWeblnChosen, weblnKeysend, weblnPayInvoice, WeblnNotAttemptedError } from './webln';
import { hasSpark, sparkOwner, sparkPayInvoice, sparkTurn } from './spark';
import { fetchLnInvoice } from './lnaddr';
import {
  lookupKeysendTarget,
  isLnurlOnlyAddress,
  keysendRecentlyFailed,
  noteKeysendFailure,
} from './keysend-lookup';
import { storeBoostMetadata, boostboxIdFromUrl } from './boostbox';
import { storage } from '@/lib/storage';
import { payInOrder, recipientOrder, isLnAddressRecipient, splitSats, stoppedLeg, legLogFields, railWhenUnnamed, sparkFeeCap, WALLET_CHANGED_MSG } from '@/lib/util';
import { logPlayback } from '@/lib/playback-log';
import { bolt11AmountMsat, bolt11PaymentHash } from './bolt11';
import { STAMP_MAX_FEE_SATS } from '@/lib/site-stamp';
// TLV custom record number for podcast boostagrams (Podcasting 2.0 spec).
// The boostagram JSON already carries `sender_id`, so we don't add a separate
// sender TLV — that key (696969) is also reused by some shared nodes (e.g.
// getalby.com) for sub-account routing, and would collide with recipient
// customKey/customValue pairs.
const TLV_BOOSTAGRAM = 7629169;

export type Rail = 'nwc' | 'webln' | 'spark';

// Re-export so callers can import from one place
export type { BoostResult };
export type { LegVerdict } from './nwc-errors';

/**
 * How long a leg may go unanswered before the single BOOST panel starts the
 * next one (`sendBoost`'s `moveOnAfterMs`, NWC only). The SDK waits 60 s for a
 * payment's reply; AlbyHub answers only when the payment settles, so one slow
 * route held every later leg for that minute (Chad, 2026-11-18).
 */
export const SLOW_LEG_MS = 15_000;

/**
 * The payment hash, and the resend, of each NWC leg that went UNANSWERED —
 * keyed by the error object, so it rides the throw from the pay function up to
 * `payOne`'s catch without widening any error class. Set only on an
 * `NwcIndeterminateError`: every other failure is judged as before.
 */
const unansweredLegs = new WeakMap<object, NwcLegCheck>();
function noteUnanswered(e: unknown, check: NwcLegCheck): void {
  if (e instanceof nwcEngine().NwcIndeterminateError) unansweredLegs.set(e, check);
}

// The user's rail pref (last-used boost rail / wallet-modal switch choice)
// wins when that rail is still available; otherwise fall back to priority:
// NWC (explicit user setup) > Spark (auto-provisioned self-custodial) >
// WebLN (browser extension fallback). Users can override per-boost in the
// modal; this is just the default.
/**
 * The SDK-bearing half of the NWC rail, loaded on demand.
 *
 * `lib/v4v/nwc.ts` imports `@getalby/sdk` at module top level, and this file
 * is in the first load of every route (via the streaming engine and the boost
 * modal). A static import here put the NIP-47 client in front of a visitor
 * with no wallet. So it is `import()`ed ONCE, at the top of `sendBoost`, before
 * any leg is paid — for every rail, because the retry arms in `payOne` read
 * `NwcNotAttemptedError`, `NwcIndeterminateError`, `routingFailureProvesUnpaid`
 * and `shouldDemoteAddress` from it whichever rail paid. A chunk that fails to
 * load therefore fails the BOOST, before a sat has moved — never a leg after
 * one. `nwcEngine()` is the synchronous accessor the legs use once it is in.
 */
type NwcEngine = typeof import('./nwc');
let nwcEngineModule: NwcEngine | null = null;
let nwcEngineLoading: Promise<NwcEngine> | null = null;
export function loadNwcEngine(): Promise<NwcEngine> {
  if (nwcEngineModule) return Promise.resolve(nwcEngineModule);
  nwcEngineLoading ??= import('./nwc').then((m) => {
    nwcEngineModule = m;
    return m;
  }).catch((e) => {
    nwcEngineLoading = null;
    throw e;
  });
  return nwcEngineLoading;
}
function nwcEngine(): NwcEngine {
  if (!nwcEngineModule) throw new Error('payment engine not loaded — call loadNwcEngine() first');
  return nwcEngineModule;
}

/**
 * Pays a site-note STAMP on the rail the boost used: the invoice
 * `/api/nostr/site-stamp` minted so the site will sign the note, for 1% of the
 * boost (lib/site-stamp.ts, `stampDue`). Called by `publishBoostNoteViaSite` through the
 * `payStamp` the modal hands it, which keeps `lib/nostr/` free of wallets.
 *
 * The amount is checked BEFORE any wallet sees the invoice, as every LNURL
 * invoice is (boost invariant 9): `sats` is the price the PAGE read from its
 * own note, so whatever answers that route, the wallet is never asked for more. Spark's fee cap is the stamp's, not a
 * boost leg's 100. Never retried — a rejection is the caller's cue to post from
 * a one-time key, and a wallet that never answered may still have paid.
 *
 * `payer`: the wallet that paid the boost (`payerOf` at the press). The stamp stays with it.
 */
export async function payStampInvoice(rail: Rail, bolt11: string, sats: number, payer: string | null): Promise<void> {
  if (!Number.isSafeInteger(sats) || sats < 1 || bolt11AmountMsat(bolt11) !== sats * 1000) {
    throw new Error(`the stamp invoice is not for exactly ${sats} sats`);
  }
  const engine = rail === 'nwc' ? await loadNwcEngine() : null;
  assertPayer(rail, payer);
  if (engine) await engine.nwcPayInvoice(bolt11);
  else if (rail === 'spark') await sparkPayInvoice(bolt11, STAMP_MAX_FEE_SATS);
  else await weblnPayInvoice(bolt11);
}

/** The rail that pays when the caller names none — the rule is `railWhenUnnamed`'s. */
export function pickRail(): Rail | null {
  return railWhenUnnamed(storage.railPref.get(), {
    nwc: hasNwc(), spark: hasSpark(), weblnChosen: isWeblnChosen(),
  });
}

/**
 * The wallet that `rail` pays from at this moment. **A boost stays with the wallet that it started on**:
 * the press keeps this value, and it is compared again right before each wallet call, with no `await`
 * between the two (`nwc.ts` compares once more, after it read its string). That holds for each leg, for
 * BOOST ALL, for a show's share and for a note stamp. One account can have two Spark wallets in one page
 * (the key's, then the backup's), so Spark's answer names the turn too. WebLN is the browser's own
 * wallet and no account's, so its answer never changes.
 */
export function payerOf(rail: Rail): string | null {
  if (rail === 'webln') return 'webln';
  if (rail === 'nwc') return nwcConnectionId();
  const owner = sparkOwner();
  return owner && `${owner} ${sparkTurn()}`;
}

/** Nothing was sent, and the leg may be sent again (`explainPaymentError`). */
function assertPayer(rail: Rail, payer: string | null): void {
  if (payerOf(rail) !== payer) throw new Error(WALLET_CHANGED_MSG);
}

// splitSats now lives in lib/util.ts (with recipientOrder, for the same
// reason: <SplitsPreview> renders an allocation and must not import the
// payment engine to do it). Re-exported here so every existing call site and
// the v4v swap-out boundary are unchanged.
export { splitSats } from '@/lib/util';

// The reply-address lookup is part of this engine's surface, not a module a
// component reaches past it for: components import from `lib/v4v/boost.ts`
// (and the handful of files CLAUDE.md names), never `keysend-lookup.ts`.
export { lookupReplyTarget, replyFieldsFor } from './keysend-lookup';
export type { ReplyFields } from './keysend-lookup';

// NIP-47 pay_keysend expects { type, value } where value is hex-encoded.
function tlvHexFor(
  boostagram: Boostagram,
  recipient: ValueRecipient,
): { type: number; value: string }[] {
  const records: { type: number; value: string }[] = [
    {
      type: TLV_BOOSTAGRAM,
      value: Buffer.from(JSON.stringify(boostagram), 'utf8').toString('hex'),
    },
  ];
  if (recipient.customKey && recipient.customValue) {
    const ck = Number(recipient.customKey);
    if (Number.isFinite(ck)) {
      records.push({
        type: ck,
        value: Buffer.from(recipient.customValue, 'utf8').toString('hex'),
      });
    }
  }
  return records;
}

// WebLN providers (Alby, Mutiny) hex-encode customRecords values internally
// before putting them on the wire. Pass plain UTF-8 strings — pre-hexing
// here causes double-encoding and Helipad can't JSON.parse the boostagram.
function recordsForKeysend(
  boostagram: Boostagram,
  recipient: ValueRecipient,
): Record<string, string> {
  const records: Record<string, string> = {
    [String(TLV_BOOSTAGRAM)]: JSON.stringify(boostagram),
  };
  if (recipient.customKey && recipient.customValue) {
    records[recipient.customKey] = recipient.customValue;
  }
  return records;
}

/** The recipient's address gave no invoice: no wallet was asked (`BoostResult.noInvoice`). */
class NoInvoiceError extends Error {}

// LNURL recipients: park metadata in BoostBox (so the desc URL rides in the
// LUD-21 comment), fetch a BOLT11 from the LNURL-pay callback, then pay it
// on whichever rail the boost is using. Failure of BoostBox is non-fatal —
// the user's typed message becomes the comment instead.
async function payLnurl(
  recipient: ValueRecipient,
  sats: number,
  rail: Rail,
  payer: string | null,
  boostagram: Boostagram,
  feedGuid: string | undefined,
  boostLink: string | undefined,
): Promise<BoostResult> {
  const stored = await storeBoostMetadata({
    boostagram,
    recipient,
    splitWeight: recipient.split,
    legMsat: sats * 1000,
    feedGuid,
    boostLink,
  });
  // Handed over separately, NOT pre-joined: the two truncate differently and
  // fetchLnInvoice is the only place that knows the recipient's commentAllowed.
  // `desc` is the rss::payment descriptor — Fountain authored that spec and
  // parses it, so on an LNURL leg it is the metadata channel and is worth
  // nothing clipped; the message is prose and reads fine short. Joining here
  // and letting the far end slice would cut the URL, not the prose. See
  // buildLnurlComment.
  const invoice = await fetchLnInvoice({
    address: recipient.address,
    amount_msat: sats * 1000,
    desc: stored?.desc,
    message: boostagram.message,
  }).catch((e) => { throw new NoInvoiceError(e?.message ?? String(e)); });
  // Here, after the waits above, and not earlier.
  assertPayer(rail, payer);
  let preimage: string;
  if (rail === 'nwc') {
    try {
      preimage = await nwcEngine().nwcPayInvoice(invoice);
    } catch (e) {
      // Unanswered: remember the invoice's hash, to ask the wallet about it and
      // to pay that SAME invoice again if the wallet says it failed. No hash
      // (an invoice we cannot read) leaves the leg a plain `?`, as before.
      const paymentHash = bolt11PaymentHash(invoice);
      if (paymentHash) noteUnanswered(e, { paymentHash, resend: { kind: 'invoice', invoice } });
      throw e;
    }
  } else if (rail === 'spark') {
    // 'auto' and 'stream' are the two unattended actions (`streamAction`).
    preimage = await sparkPayInvoice(invoice, sparkFeeCap(sats, boostagram.action !== 'boost'));
  } else preimage = await weblnPayInvoice(invoice);
  return {
    recipient,
    sats,
    ok: true,
    preimage,
    boostboxUrl: stored?.url,
    boostboxId: boostboxIdFromUrl(stored?.url),
  };
}

// Keysend (type === 'node'): boostagram TLV rides inline on the payment.
// Spark has no keysend path, so node-pubkey legs surface a clear error
// rather than silently failing the boost — caught by payOne's wrapper.
async function payKeysend(
  recipient: ValueRecipient,
  sats: number,
  rail: Rail,
  boostagram: Boostagram,
): Promise<BoostResult> {
  if (rail === 'spark') {
    throw new Error('Spark rail does not support keysend (node-pubkey recipient)');
  }
  const recPerRecipient: Boostagram = {
    ...boostagram,
    value_msat: sats * 1000,
    name: recipient.name,
  };
  if (rail === 'nwc') {
    // The preimage is made HERE, so the leg's payment hash is known before the
    // wallet is asked to pay — see `noteUnanswered`.
    const { preimage: ours, paymentHash } = nwcEngine().keysendPreimage();
    const tlv = tlvHexFor(recPerRecipient, recipient);
    try {
      const preimage = await nwcEngine().nwcKeysend({
        pubkey: recipient.address,
        amount_msat: sats * 1000,
        tlv_records: tlv,
        preimage: ours,
      });
      return { recipient, sats, ok: true, preimage };
    } catch (e) {
      noteUnanswered(e, {
        paymentHash,
        resend: { kind: 'keysend', pubkey: recipient.address, amountMsat: sats * 1000, tlv, preimage: ours },
      });
      throw e;
    }
  }
  const preimage = await weblnKeysend({
    pubkey: recipient.address,
    amount_sat: sats,
    customRecords: recordsForKeysend(recPerRecipient, recipient),
  });
  return { recipient, sats, ok: true, preimage };
}

/**
 * Whether the wallet can keysend — the gate on the whole lnaddress upgrade.
 *
 * Tri-state on purpose, because the three answers want three behaviours:
 *
 * - `'no'`   — provably can't. Skip the address probe entirely; those users pay
 *              nothing for a feature they can't use.
 * - `'yes'`  — provably can. Upgrade, and if the keysend then errors, fail the
 *              leg (it may already have paid — no LNURL retry).
 * - `'unknown'` — the wallet never told us, or told us something that isn't an
 *              answer. **Attempt it anyway**, and fall back to LNURL only on a
 *              refusal that proves nothing was sent (see payOne).
 *
 * That last arm is why this isn't a boolean. Plenty of NWC wallets simply omit
 * `methods` from `get_info`, or grant `get_balance` but not `get_info` — and
 * folding those in with "no" meant the upgrade could never fire for them, no
 * matter what the recipient's address published. Silently, since both gates
 * fall back by design. A refusal costs one round trip; being wrong the other
 * way cost the feature entirely.
 *
 * The answer is normally settled long before a boost: NWC records its method
 * list at connect time (nwcValidate → storage.nwcMethods) and WebLN is a plain
 * property read, so this resolves without network in the common case.
 */
export type KeysendCapability = 'yes' | 'no' | 'unknown';

async function railCanKeysend(rail: Rail): Promise<KeysendCapability> {
  if (rail === 'nwc' && !nwcGetMethods()) await nwcEngine().nwcFetchCapabilities();
  return keysendCapability(rail);
}

/**
 * The same answer from what is known NOW: it asks no wallet, so a component may
 * call it in render. On NWC, `'unknown'` is also "not asked yet".
 */
export function keysendCapability(rail: Rail): KeysendCapability {
  if (rail === 'spark') return 'no'; // BOLT11-only by design
  if (rail === 'webln') {
    // Reading the method off the provider doesn't require wl.enable(), so this
    // costs no permission prompt.
    //
    // **Its absence is an answer; its presence is not.** The Alby extension
    // defines `keysend` on the provider object regardless of what the connected
    // account can do, so the method being there says only that the extension
    // implements WebLN — the account behind it may refuse the call. Reporting
    // `'yes'` claimed a capability nothing had checked; `'unknown'` is the
    // honest answer and behaves identically here (both attempt), which is what
    // makes the correction free. `WeblnNotAttemptedError` is what makes
    // attempting safe, exactly as NOT_IMPLEMENTED does on the NWC rail.
    const has =
      typeof window !== 'undefined' && typeof window.webln?.keysend === 'function';
    return has ? 'unknown' : 'no';
  }
  // nwcGetMethods() returns null for both "never asked" and "asked, got an
  // empty list" — an empty list is no evidence either way.
  const methods = nwcGetMethods();
  if (!methods) return 'unknown';
  return methods.includes('pay_keysend') ? 'yes' : 'no';
}

/**
 * Ask the connected NWC wallet for its method list (`get_info`, no payment) and
 * keep it, for the boost window's "it cannot pay …" line. Never throws: a wallet
 * that does not answer leaves what was known.
 */
export async function askNwcMethods(): Promise<void> {
  try {
    await (await loadNwcEngine()).nwcFetchCapabilities();
  } catch {
    // The payment code did not load. The send says so itself.
  }
}

/**
 * Turn a `type="lnaddress"` recipient into a keysend recipient when its
 * address publishes a `.well-known/keysend` endpoint. Returns null when it
 * doesn't — the caller then pays LNURL exactly as before.
 *
 * The endpoint's routing pair wins over the feed's: for an lnaddress recipient
 * the feed rarely carries customKey/customValue at all (the LNURL path ignores
 * them entirely), while the endpoint's pair is what routes to the right
 * sub-account on a shared node. The feed's pair is used only as a fallback.
 */
async function keysendRecipientFor(
  recipient: ValueRecipient,
): Promise<ValueRecipient | null> {
  const target = await lookupKeysendTarget(recipient.address);
  if (!target) return null;
  const pair =
    target.customKey && target.customValue
      ? { customKey: target.customKey, customValue: target.customValue }
      : { customKey: recipient.customKey, customValue: recipient.customValue };
  return { ...recipient, type: 'node', address: target.pubkey, ...pair };
}

async function payOne(
  recipient: ValueRecipient,
  sats: number,
  rail: Rail,
  payer: string | null,
  boostagram: Boostagram,
  canKeysend: KeysendCapability,
  feedGuid: string | undefined,
  boostLink: string | undefined,
): Promise<BoostResult> {
  const base: BoostResult = { recipient, sats, ok: false };
  if (sats <= 0) return { ...base, ok: true };
  try {
    // Not `type !== 'lnaddress'`: an address with an @ is a Lightning address
    // whatever the feed declared. See isLnAddressRecipient — a keysend at an
    // email-shaped string cannot route on any rail, so this only ever turns a
    // certain failure into a working LNURL leg.
    if (!isLnAddressRecipient(recipient)) {
      // A node-pubkey recipient logged NOTHING, which is the one leg you cannot
      // check anywhere else: it never touches BoostBox, never fetches an
      // invoice, and shows up in the console only if it throws. A feed listing
      // the SAME node twice — once as `type="node"` and once behind a
      // lightning address that resolves to it — was unreadable from a log,
      // because only the address half printed a line. This carries the full
      // boostagram in TLV 7629169; say so, so a missing Helipad row can be
      // traced to a leg that never went out rather than to metadata that did.
      console.info(
        `[keysend] ${recipient.address.slice(0, 12)}… → keysend ${sats} sat ` +
          `(node recipient, boostagram in TLV 7629169)`,
      );
      assertPayer(rail, payer);
      return await payKeysend(recipient, sats, rail, boostagram);
    }
    // NEVER a zap. A value-block leg is a Podcasting 2.0 payment and carries
    // PC 2.0 metadata: the boostagram in TLV 7629169 on a keysend, the BoostBox
    // `rss::payment` descriptor in the LUD-21 comment on LNURL. A NIP-57 zap is
    // a BOLT11 with neither, so a recipient's Helipad showed "Lightning Invoice"
    // and nothing else (#402 paid qualifying legs as zaps; reported 2026-09-25).
    // The boost note's ⚡ figure comes from the site-signed SUMMARY receipt,
    // which never needed a leg to be a zap. `check:zapreceipt` pins that no
    // `sendBoost` caller can hand one in.
    const upgraded =
      canKeysend === 'no' ? null : await keysendRecipientFor(recipient);
    if (!upgraded) {
      // Every gate here falls back silently by design, which makes a
      // mis-detected wallet capability, an address with no endpoint and a
      // provider we route to LNURL on purpose look identical from the outside —
      // say which one sent this leg to LNURL. The third arm is not decoration:
      // an @fountain.fm leg matches none of the other two, and a log naming the
      // wrong cause is worse than no log at all.
      console.info(
        `[keysend] ${recipient.address} → LNURL (${
          canKeysend === 'no'
            ? `${rail} wallet cannot keysend`
            : isLnurlOnlyAddress(recipient.address)
              ? 'LNURL-only provider'
              : keysendRecentlyFailed(recipient.address)
                ? 'a keysend to this address failed earlier'
                : 'no .well-known/keysend endpoint'
        })`,
      );
      return await payLnurl(recipient, sats, rail, payer, boostagram, feedGuid, boostLink);
    }
    console.info(
      `[keysend] ${recipient.address} → keysend ${upgraded.address.slice(0, 12)}…` +
        (canKeysend === 'unknown' ? ' (capability unknown — attempting)' : ''),
    );
    // Outside the `try`: a wallet that changed is no evidence about the recipient.
    assertPayer(rail, payer);
    try {
      const res = await payKeysend(upgraded, sats, rail, boostagram);
      // Report the recipient the feed listed, not the resolved node pubkey, so
      // the modal's per-leg rows and the stored boost log stay readable.
      return { ...res, recipient };
    } catch (e) {
      // Two separate decisions, in this order, and they must not be merged.
      //
      // FIRST: is this evidence about the RECIPIENT? If so, remember it, so the
      // next leg to this address — the next track of a boost-all, the next
      // boost — skips the upgrade and pays LNURL. This is the only thing that
      // helps an address whose `.well-known/keysend` is published and correct
      // while the node behind it cannot be paid: nothing in the document says
      // so, the probe keeps succeeding, and a fee recipient rides on every show
      // and every track, so the same leg fails on every boost forever. It costs
      // at most the inline boostagram if the attribution is wrong, and it never
      // re-pays anything, which is what lets it be this liberal. See
      // failureBlamesDestination for why a wallet-side or socket failure is
      // excluded — those say nothing about the recipient.
      //
      // A refusal is neither: nothing was sent, so it is evidence about the
      // WALLET and must not be filed against the recipient. `failureBlames-
      // Destination` already excludes the NIP-47 half; the WebLN half cannot
      // reach it, because `nwc-errors.ts` has to stay loadable under plain Node
      // and so cannot import a browser-only module. Hence the union here rather
      // than one predicate — and hence the ordering: read the refusal first.
      const { NwcNotAttemptedError, NwcIndeterminateError, routingFailureProvesUnpaid, shouldDemoteAddress } = nwcEngine();
      const refused = e instanceof NwcNotAttemptedError || e instanceof WeblnNotAttemptedError;
      // `shouldDemoteAddress` holds the rule — DEMOTE ONLY WHAT COULD NOT BE
      // RESCUED — because the two decisions read the same two facts and had
      // drifted apart once already. Do not re-inline it as boolean algebra
      // here: the arm that matters is the one that does NOT fire, and an
      // expression nobody can pin is where that goes quietly wrong.
      if (shouldDemoteAddress(e, refused)) {
        noteKeysendFailure(recipient.address);
        console.warn(
          `[keysend] ${recipient.address} keysend FAILED at ` +
            `${upgraded.address.slice(0, 12)}… — later legs to this address will use LNURL: ` +
            (e instanceof Error ? e.message : String(e)),
        );
      }
      // SECOND: may THIS leg be paid again, right now, over LNURL?
      //
      // Two arms, and they establish the SAME fact — that nothing left the
      // wallet — by different evidence. Everything else stays fatal to the leg:
      // a keysend that errors after the money moved (see the Zeus no-preimage
      // case in nwcKeysend) would otherwise pay twice, and a failed leg is the
      // cheaper wrong answer.
      //
      // ARM ONE, `refused`: the wallet answered a permission-or-capability
      // question *instead of* executing — NIP-47 NOT_IMPLEMENTED, UNAUTHORIZED
      // or RESTRICTED, or a WebLN provider that never reached its own
      // `keysend`. A wallet can only answer that before it pays.
      //
      // ARM TWO, `provablyUnpaid`: the wallet reported a route search that
      // FINISHED and found nothing. A Lightning payment is atomic — a settled
      // HTLC returns a preimage and is a success — so a terminal routing report
      // has already resolved every HTLC as failed. Without this arm the leg that
      // failed was never paid by anything: the demotion above only redirects the
      // NEXT leg, so the first recipient traversed simply lost their sats on
      // every boost. It reads a MESSAGE rather than a code because it has to —
      // the reported case is the Alby extension, and WebLN has no error codes.
      // See `routingFailureProvesUnpaid` for why that narrow exception is safe
      // and why the rest of the rule stands.
      //
      // `PAYMENT_FAILED` on its own is still in NEITHER arm, however final it
      // reads: with no routing reason it is only the wallet's verdict on a
      // payment it did attempt, and no such verdict proves an HTLC never
      // settled. The demotion above is what handles that case, one leg later
      // and with no second payment.
      //
      // Deliberately not gated on `canKeysend === 'unknown'`: a wallet that
      // advertised pay_keysend and then refuses it has simply mis-advertised,
      // and the refusal is equally proof-of-no-payment either way.
      const provablyUnpaid = !refused && routingFailureProvesUnpaid(e);
      if (!refused && !provablyUnpaid) throw e;
      console.info(
        `[keysend] ${recipient.address} → LNURL retry (${
          refused
            ? `wallet refused keysend: ${e instanceof NwcNotAttemptedError ? e.code : e.message}`
            : `keysend found no route, so nothing was sent: ${e instanceof Error ? e.message : String(e)}`
        })`,
      );
      try {
        return await payLnurl(recipient, sats, rail, payer, boostagram, feedGuid, boostLink);
      } catch (retryErr) {
        // Name BOTH attempts. The user watched this leg try a keysend, so
        // surfacing only the LNURL error reports a cause they never saw and
        // loses the one they did.
        //
        // The wrapper must PRESERVE indeterminacy. If the LNURL retry is the
        // leg that times out, the sats may be gone, and a plain Error here
        // would strip the flag the outer catch reads and render ✗ over a
        // payment that may have landed — the exact false-failure invariant 11
        // exists to prevent, reintroduced by an error message.
        const first = e instanceof Error ? e.message : String(e);
        const second = retryErr instanceof Error ? retryErr.message : String(retryErr);
        const combined = `keysend: ${first}; LNURL retry: ${second}`;
        if (retryErr instanceof NwcIndeterminateError) {
          const wrapped = new NwcIndeterminateError(combined);
          // The LNURL retry is the payment that may have gone out; its hash
          // travels with the wrapper. (The keysend was retried only because it
          // provably sent nothing.)
          const check = unansweredLegs.get(retryErr);
          if (check) unansweredLegs.set(wrapped, check);
          throw wrapped;
        }
        throw retryErr instanceof NoInvoiceError ? new NoInvoiceError(combined) : new Error(combined);
      }
    }
  } catch (e: any) {
    // A wallet that never answered is not a wallet that refused. `ok` stays
    // false (we hold no preimage), but the flag stops every consumer — the
    // modal's ✗, the stored log, the user's decision to boost again — from
    // asserting a failure that may have been a payment. See
    // NwcIndeterminateError. Neither arm of the LNURL retry above can ever fire
    // on one: arm one tests a refusal type it is not, and arm two excludes it
    // and both timeout leaves outright, ahead of reading any message. That
    // exclusion is the load-bearing half of `routingFailureProvesUnpaid` —
    // "the wallet never answered" outranks whatever its text happened to say.
    const indeterminate = e instanceof nwcEngine().NwcIndeterminateError;
    const nwcCheck = indeterminate ? unansweredLegs.get(e) : undefined;
    return { ...base, ok: false, indeterminate, error: e?.message ?? String(e), ...(nwcCheck ? { nwcCheck } : {}), ...(e instanceof NoInvoiceError ? { noInvoice: true } : {}) };
  }
}

/**
 * A boost "succeeded" only when at least one leg paid a POSITIVE amount. A
 * zero-sat leg returns `ok: true` on purpose (a recipient rounded out of a
 * multi-recipient split isn't a failure) — but if EVERY leg is a zero-sat
 * ok (e.g. a feed whose recipients all have `split: 0`), no Lightning traffic
 * left the wallet, so we must not celebrate, log, or post a "Boosted N sats"
 * note. Gate all of those on this, not on a bare `.some(r => r.ok)`.
 */
export function paidAny(results: BoostResult[]): boolean {
  return results.some((r) => r.ok && r.sats > 0);
}

export async function sendBoost(args: {
  value: ValueBlock;
  totalSats: number;
  boostagram: Boostagram;
  /**
   * The `<podcast:guid>` of the feed that holds the item the listener PLAYED:
   * `episode.podcastGuid ?? podcast.podcastGuid`. An LNURL leg's BoostBox
   * record carries it as `feed_guid`. NOT read off the boostagram — inside a
   * valueTimeSplit or a live redirect its `remote_feed_guid` names the TRACK,
   * and a field added to the boostagram is bytes in every keysend onion.
   * Required, with `undefined` allowed, so a new caller has to answer it: a
   * default would put the song's feed back under the show's name.
   */
  feedGuid: string | undefined;
  /**
   * This app's page of what was boosted: `boostPageUrl(BRAND.origin, podcast, episode, ts)`, the item
   * of `feedGuid`. An LNURL leg's BoostBox record carries it as `boost_link`. Required for the same
   * reason, and not on the boostagram for the same reason.
   */
  boostLink: string | undefined;
  rail?: Rail;
  /**
   * The wallet that pays: `payerOf(rail)` at the press. A caller that sends more than one boost for one
   * press names it in each (BOOST ALL, the show's share, "Retry N failed"). Left out: the wallet of now.
   */
  payer?: string | null;
  // `index` is the recipient's position in `value.recipients` — NOT the order
  // the legs settle in (see the traversal below). Callers tracking progress
  // must write `results[index]`, never push, or every ✓/✗ lands on the wrong
  // recipient mid-send.
  onProgress?: (r: BoostResult, index: number, total: number) => void;
  /**
   * NWC only, and opt-in: start the next leg once the current one has had this
   * long with no answer, and let it finish in the background (`payInOrder`).
   * Only the single BOOST panel passes it (`SLOW_LEG_MS`). WebLN shows a prompt
   * per payment and Spark never leaves a leg unanswered, so both stay strictly
   * one at a time, as do BOOST ALL and streaming.
   */
  moveOnAfterMs?: number;
  /** Called once every leg has STARTED — before a slow one settles. */
  onAllStarted?: () => void;
  /**
   * The panel's CANCEL. Asked before each leg STARTS; a leg it stops comes back
   * `stopped` (`stoppedLeg`), never ✗. A leg already handed to the wallet runs
   * on — nothing can call it back. See `payInOrder`.
   */
  shouldStop?: () => boolean;
}): Promise<BoostResult[]> {
  // Before ANY leg: the retry arms below read the NWC error classes whichever
  // rail pays, and a payment engine that cannot load must fail the boost while
  // nothing has moved, not a leg after something has.
  // The bug report's payment log (`lib/playback-log.ts`): what each run did and
  // why a leg did not pay, in fixed words — never an amount, a recipient or an
  // error's own text, because the log is filed into a public issue. Written
  // here, not in each caller, so the boost panel, BOOST ALL and streaming all
  // leave the same trace. Only legs that did NOT pay get a line of their own:
  // streaming settles every track, and a line per paid leg would push the
  // playback events out of the 150-line ring within the hour.
  const t0 = Date.now();
  const act = args.boostagram.action;
  // Before the first wait: the wallet of the press.
  const rail = args.rail ?? pickRail();
  const payer = args.payer === undefined && rail ? payerOf(rail) : args.payer ?? null;
  try {
    await loadNwcEngine();
  } catch (e) {
    logPlayback('pay.run', { act, err: 'engine' });
    throw new Error(`payment engine failed to load — nothing was sent (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!rail) {
    logPlayback('pay.run', { act, err: 'no_wallet' });
    throw new Error('No payment provider available (connect NWC, Spark, or WebLN)');
  }
  const logRun = (rs: BoostResult[]) => {
    const n = (res: string) => rs.filter((r) => legLogFields(r).res === res).length;
    logPlayback('pay.run', {
      rail, act, legs: rs.length, ok: n('ok'), unk: n('unk'), fail: n('fail'), stop: n('stop'), ms: Date.now() - t0,
    });
  };

  const recipients = args.value.recipients;
  const splits = splitSats(args.totalSats, recipients);
  // Pre-sized, not pushed: every slot is written by the index it belongs to, so
  // results[i], recipients[i] and splits[i] stay the same payee no matter what
  // order the loop visits them in — which is what lets it visit them out of
  // order below. Do NOT "simplify" this back to results.push(r); it type-checks,
  // lints and builds while pairing every leg with the wrong recipient.
  const results: BoostResult[] = new Array(recipients.length);
  // CANCEL, or another wallet in the place of this one: no further leg starts.
  const cancelled = () => !!args.shouldStop?.();
  const shouldStop = () => cancelled() || payerOf(rail) !== payer;
  // Every leg that one of the two kept from starting, at its own index. Called on both
  // exits below, so a stopped run never hands back a hole. Only CANCEL reads "cancelled".
  const markStopped = () => {
    for (let i = 0; i < recipients.length; i++) {
      results[i] ??= cancelled()
        ? stoppedLeg(recipients[i], splits[i])
        : { recipient: recipients[i], sats: splits[i], ok: false, error: WALLET_CHANGED_MSG };
    }
    return results;
  };
  // Stopped before the first leg: skip the capability probe too, which is a
  // round trip to the very wallet that is not answering.
  if (shouldStop()) {
    markStopped();
    logRun(results);
    return results;
  }

  // Resolved once per boost, not per leg, and only when there's actually an
  // UPGRADEABLE lnaddress recipient. All four halves matter: a node-only value
  // block (still the common case) must not pay for a capability check it can't
  // use; an LNURL-only provider is never upgraded whatever the wallet can do, so
  // a fountain-only block shouldn't probe either; an address demoted by an
  // earlier failed keysend is in the same position, which is what keeps the
  // rest of a boost-all cheap once one has failed; and on the NWC rail
  // `nwcFetchCapabilities` does NOT populate its cache when get_info fails — so
  // calling it per leg would re-fire a relay round trip for every recipient
  // against an unreachable wallet.
  const canKeysend: KeysendCapability = recipients.some(
    (r) =>
      isLnAddressRecipient(r) &&
      !isLnurlOnlyAddress(r.address) &&
      !keysendRecentlyFailed(r.address),
  )
    ? await railCanKeysend(rail)
    : 'no';

  // Biggest share first — the same order <SplitsPreview> and <ValueSplitRows>
  // list. Feed order is AUTHORING order: a real block buried a 94.1% artist
  // under four 1-sat housekeeping payees, so all four settled with a ✓ while
  // the artist was still pending. The modal said one thing and the wallet did
  // another. Legs are sequential and a rail can die mid-boost, so paying
  // descending by weight also means a partial failure drops the dust rather
  // than the leg that mattered.
  //
  // This reorders the TRAVERSAL, never the array — `recipientOrder` returns
  // indices for exactly this reason. Sorting `recipients` instead would perturb
  // splitSats' largest-remainder tie-breaking by a sat per payee and repoint
  // every positional read downstream.
  //
  // One START at a time, always: WebLN prompts per payment, and streaming.ts
  // settles serially by design. Never parallelize the starts. The one overlap
  // allowed is WAITING: on NWC, with `moveOnAfterMs`, a leg the wallet has not
  // answered keeps waiting while the next one starts — two requests in flight on
  // one relay connection, which NIP-47 tells apart by event id.
  let started = 0;
  await payInOrder(
    recipientOrder(recipients),
    async (i) => {
      const n = ++started;
      const legStart = Date.now();
      const r = await payOne(recipients[i], splits[i], rail, payer, args.boostagram, canKeysend, args.feedGuid, args.boostLink);
      results[i] = r;
      // `n` is the leg's place in the PAY order, so the line names no one.
      if (!r.ok) {
        logPlayback('pay.leg', {
          n,
          to: isLnAddressRecipient(recipients[i]) ? 'lnaddr' : 'node',
          ...legLogFields(r),
          ms: Date.now() - legStart,
        });
      }
      args.onProgress?.(r, i, recipients.length);
    },
    {
      moveOnAfterMs: rail === 'nwc' ? args.moveOnAfterMs : undefined,
      onAllStarted: args.onAllStarted,
      shouldStop,
    },
  );
  markStopped();
  logRun(results);
  return results;
}

/**
 * Ask the NWC wallet what happened to a leg it never answered, by the leg's
 * payment hash. Sends nothing. A leg with no `nwcCheck` (no hash known) and a
 * device with no NWC wallet now both answer `unknown`. See `LegVerdict`.
 */
export async function checkLeg(r: BoostResult): Promise<import('./nwc-errors').LegVerdict> {
  if (!r.nwcCheck) return { state: 'unknown', why: 'unclear' };
  const engine = await loadNwcEngine();
  const v = await engine.nwcLookupPayment(r.nwcCheck.paymentHash);
  // What the wallet said about a `?` leg, later — the line that tells "the node
  // paid late" from "the node never paid". No hash: it would tie the report to
  // a payment on the recipient's side.
  logPlayback('pay.check', { state: v.state, why: v.state === 'unknown' ? v.why : undefined });
  return v;
}

/**
 * Pay an unanswered leg AGAIN — under its FIRST payment hash: the same keysend
 * preimage and TLV, or the same invoice. Call it only after `checkLeg` said
 * `failed`. A node that already took a payment for that hash refuses a second
 * one, so a wallet that was wrong about `failed` still cannot pay this leg twice.
 *
 * NWC only, whatever rail is selected now: the hash was made for the NWC
 * wallet, and asking any other wallet about it would prove nothing. The leg
 * keeps its `nwcCheck`, so a resend that is not answered either — or that fails
 * without proof — stays `?` and is asked about again. It never enters
 * `retryableLegs`, which pays under a fresh hash.
 */
export async function resendLeg(r: BoostResult): Promise<BoostResult> {
  const check = r.nwcCheck;
  if (!check) return r;
  const engine = await loadNwcEngine();
  try {
    const preimage =
      check.resend.kind === 'keysend'
        ? await engine.nwcKeysend({
            pubkey: check.resend.pubkey,
            amount_msat: check.resend.amountMsat,
            tlv_records: check.resend.tlv,
            preimage: check.resend.preimage,
          })
        : await engine.nwcPayInvoice(check.resend.invoice);
    logPlayback('pay.resend', { res: 'ok' });
    return { recipient: r.recipient, sats: r.sats, ok: true, preimage, boostboxUrl: r.boostboxUrl, boostboxId: r.boostboxId };
  } catch (e) {
    const out: BoostResult = { ...r, ok: false, indeterminate: true, error: e instanceof Error ? e.message : String(e), nwcCheck: check };
    // The resend's own reason, not "unanswered": it is what RETRY repeats.
    logPlayback('pay.resend', { res: 'unk', why: legLogFields({ ...out, indeterminate: false }).why });
    return out;
  }
}
