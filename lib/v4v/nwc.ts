// NWC / NIP-47 payments using @getalby/sdk.
// When v4v-toolkit ships its own NWC client, swap this file's imports.
//
// **This module is loaded with `import()`, never statically, from anything in
// the first-load graph** — see lib/v4v/nwc-state.ts, which holds the SDK-free
// half (connect state, the URI, the method cache, the observable) and is what
// components and the streaming engine import. `boost.ts` loads this module
// once at the top of `sendBoost`; the balance chip loads it inside its effect;
// `<NwcWallet>` is a `next/dynamic` import. Re-adding a static import of this
// file from a component puts the SDK back into every route's first load.

import { nwc } from '@getalby/sdk';
// `@noble/hashes`, not `crypto.subtle`: a phone testing over http://<LAN-IP> is
// an insecure context, where `crypto.subtle` does not exist.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
// The budget arithmetic lives in `lib/util.ts` so `npm run check:nwcbudget`
// can load the shipping functions under plain Node — this module imports the
// SDK (and, through nwc-state, `../storage`) and cannot be loaded that way.
import { answerIsForConnectedWallet, parseNwcBudget, spendableSats, unreachableWalletRelay, withoutNwcSecret, WALLET_CHANGED_MSG, type NwcBudget } from '../util';
import type { LegVerdict } from './nwc-errors';
import { createLeasePool, type Lease } from './lease';
import {
  hasNwc,
  loadNwcUri,
  nwcConnectionId,
  nwcGetMethods,
  readNwcUri,
  registerNwcClientHooks,
  setNwcMethods,
} from './nwc-state';

// Re-exported so the sites that load this module still find the state half
// under one import.
export { subscribeNwc, hasNwc, loadNwcUri, readNwcUri, saveNwcUri, clearNwcUri, nwcGetMethods } from './nwc-state';

// The NIP-47 error classification lives in `nwc-errors.ts` so it can load under
// plain Node and be pinned by `npm run check:nwcerror` — this module imports
// `../storage` and cannot. Every name is RE-EXPORTED here so import sites keep
// one path: `boost.ts` keys the two arms of its keysend→LNURL retry off
// `instanceof NwcNotAttemptedError` and `routingFailureProvesUnpaid`, and its
// address demotion off `failureBlamesDestination`. `isSocketSuspect` is used
// below and not re-exported — nothing outside this module has a lease to
// discard.
import {
  failureBlamesDestination,
  isSocketSuspect,
  lookupErrorVerdict,
  lookupVerdict,
  mapNwcError,
  NwcIndeterminateError,
  NwcMethodUnsupportedError,
  NwcNotAttemptedError,
  routingFailureProvesUnpaid,
  shouldDemoteAddress,
} from './nwc-errors';

export type { NwcBudget };
export type { LegVerdict } from './nwc-errors';

export {
  failureBlamesDestination,
  NwcIndeterminateError,
  NwcMethodUnsupportedError,
  NwcNotAttemptedError,
  routingFailureProvesUnpaid,
  shouldDemoteAddress,
};

/**
 * The methods of a `get_info` answer. NIP-47 names the pushes in a list of their own (`notifications`), so a wallet
 * that has them gets the word `notifications` here too, which is how `nwcPushes` knows it. An empty list stays empty:
 * it means "not known" (see `nwcGetMethods`).
 */
function methodsOf(info: { methods?: string[]; notifications?: string[] }): string[] {
  const methods = info.methods ?? [];
  const pushes = info.notifications?.includes('payment_sent') && info.notifications.includes('payment_received');
  return methods.length && pushes && !methods.includes('notifications') ? [...methods, 'notifications'] : methods;
}

/** Fetch and cache the wallet's supported methods. No-op if not connected. */
export async function nwcFetchCapabilities(): Promise<string[]> {
  if (!hasNwc()) return [];
  // The wallet this question is ASKED of. The answer can arrive after the user
  // connected another one; it is then the old wallet's list and is dropped
  // (`answerIsForConnectedWallet`).
  const askedOf = nwcConnectionId();
  try {
    // A read, so a retry is safe — see `withNwcClient`.
    const info = await withNwcClient((c) => c.getInfo(), { retry: true });
    if (!askedOf || !answerIsForConnectedWallet(askedOf, nwcConnectionId())) return nwcGetMethods() ?? [];
    return setNwcMethods(methodsOf(info));
  } catch {
    return nwcGetMethods() ?? [];
  }
}

/**
 * ONE shared NIP-47 client, leased by every caller and closed when idle.
 *
 * **The relay limits how many connections you OPEN, not how many you hold.**
 * That is the correction to the previous design, which gave every call its own
 * socket and closed it in a `finally`. Closing promptly is right and is kept —
 * it just doesn't help, because the cap being hit is a dial rate.
 *
 * Measured from a HAR of three boosts: 28 connections to `relay.getalby.com` in
 * 83 seconds, of which 19 upgraded and the rest came back
 * **`429 Too Many Requests` with `Retry-After: 600`** — Cloudflare, in front of
 * the relay, refusing the WebSocket upgrade. From that point publish cannot
 * happen at all, so every leg fails with nothing sent, and the block outlives
 * a page reload by ten minutes. (Which also retires the old "a reload fixes it"
 * note below: the reload never fixed anything, the window expired.)
 *
 * Where 28 came from: on the NWC rail each mounted `useWalletBalance` opens one
 * socket for its immediate `nwcGetBalance()` and another for
 * `subscribeNwcNotifications`, and the hook is mounted TWICE during a boost
 * (header chip + boost modal). Add one dial per leg and one per mount per
 * debounced refresh and a three-leg boost cost ~8. Sharing one client makes
 * that ~1: the notification lease holds the socket open, and every balance read
 * and every payment rides it.
 *
 * `NWCClient`'s constructor does `this.relay = new Relay(url)` and nostr-tools
 * does NOT dedupe by URL — deduping lives in `SimplePool`, which the Alby SDK
 * doesn't use — so without this there is no sharing anywhere in the stack.
 *
 * Three rules keep the sharing safe:
 *
 *   - **Refcounted, with an idle close.** The socket goes away once nothing
 *     holds it, so a signed-in idle tab isn't pinning a connection forever, and
 *     `enableReconnect` being false can't strand us on a dead one indefinitely.
 *   - **A URI change disposes it immediately.** Otherwise a reconnect to a
 *     different wallet would keep paying from the old one.
 *   - **A suspect socket is discarded, never reused — but a PAYMENT is never
 *     retried on one.** See `withNwcClient`.
 */
const IDLE_CLOSE_MS = 10_000;

/**
 * The refcount lives in `lease.ts`, which has NO imports so
 * `npm run check:lease` can pin it against the real thing — this module can't
 * be loaded that way, because it imports `../storage`. The URI is the pool key,
 * so a wallet switch disposes the old client rather than paying from it.
 */
const pool = createLeasePool<nwc.NWCClient>({
  create: (uri) => (newestClient = new nwc.NWCClient({ nostrWalletConnectUrl: uri })),
  close: (c) => c.close(),
  idleMs: IDLE_CLOSE_MS,
});

/** The client the pool built last, so a stale lease can tell it was already replaced. */
let newestClient: nwc.NWCClient | null = null;

/**
 * The shortest gap between two replacements of a client whose dial failed.
 *
 * Replacing the client means a new dial, and those are what the relay's limit
 * counts. Without this, a boost during a `429` block would dial once per leg. It
 * sits just above the 4.4 s the SDK's relay waits for a socket to open.
 */
const FAILED_DIAL_SWAP_MS = 5_000;
let lastFailedDialSwap = 0;

/** Drop the shared client now — a URI change, a disconnect, or a bad socket. */
export function disposeNwcClient() {
  pool.dispose();
}

/**
 * A lease on the client for the connected wallet. Synchronous, so the callers
 * keep their ordering; each one first awaits `readNwcUri()`, because the string
 * is sealed in IndexedDB (nwc-state.ts): on a page load it may not be read yet,
 * and another tab may have just connected a wallet this tab has not read.
 */
function acquire(): Lease<nwc.NWCClient> {
  const uri = loadNwcUri();
  if (!uri) {
    throw new Error(hasNwc()
      ? 'The wallet connection saved on this device could not be read. Reload the page; if it stays, connect the wallet again.'
      : 'No NWC URI configured');
  }
  return pool.acquire(uri);
}

/**
 * Drop a client with a bad socket, and take the notification subscriptions to its
 * replacement. Returns false when a failed dial came too soon after the last swap,
 * so the bad client stays and this caller fails without dialing.
 *
 * **One failed dial kills an `NWCClient` for good, so this is the only way back.**
 * The SDK's copy of nostr-tools (2.15.0) clears `connectionPromise` only for a
 * socket that had opened. A socket that never opened leaves the rejected promise
 * in place, and every later `connect()` returns it with no dial: every read and
 * every payment then fails with "Failed to connect to wss://…" while the relay is
 * fine. A `429`, or a phone waking before its radio is back, is all it takes, and
 * the notification lease then holds that client for as long as the app lives.
 * Reported from the Zapstore app, where a TWA can stay alive for days: "Cannot
 * reach your wallet's relay" until the user pasted the same connection in again,
 * which helped only because `saveNwcUri` happens to dispose the client.
 *
 * **Do not cure this inside the client.** That same dead client is what stops the
 * SDK's notification loop, which redials every second with no backoff, from
 * holding a `429` block open forever. So a dial is spent only when a read or a
 * payment asks for one, and a subscription never asks.
 */
function replaceSuspectClient(lease: Lease<nwc.NWCClient>, e: unknown): boolean {
  // Another caller got here first. The newer client is the one to use.
  if (lease.value !== newestClient) return true;
  if (e instanceof nwc.Nip47NetworkError) {
    const now = Date.now();
    if (now - lastFailedDialSwap < FAILED_DIAL_SWAP_MS) return false;
    lastFailedDialSwap = now;
  }
  lease.discard();
  for (const sub of notificationSubs) void attachNotifications(sub);
  return true;
}

/**
 * Run one NIP-47 request on the shared client.
 *
 * `retry` is **opt-in and only ever safe for reads.** Retrying a payment is a
 * double-spend: a publish that landed and then failed to answer has already
 * moved the sats, and nothing on this side can tell that apart from one that
 * never left. So `nwcPayInvoice` and `nwcKeysend` pass nothing here — they
 * discard a suspect socket so the NEXT leg dials fresh, and let the current leg
 * fail honestly. Losing a leg is recoverable; paying twice is not.
 *
 * `pays`: the connection of the call must still be the connected one when its string is
 * read. The first read of a page load takes a moment, and another one can come in it.
 */
async function withNwcClient<T>(
  fn: (c: nwc.NWCClient) => Promise<T>,
  opts: { retry?: boolean; pays?: boolean } = {},
): Promise<T> {
  const asked = nwcConnectionId();
  await readNwcUri();
  if (opts.pays && nwcConnectionId() !== asked) throw new NwcNotAttemptedError(WALLET_CHANGED_MSG, 'WALLET_CHANGED');
  const lease = acquire();
  try {
    return await fn(lease.value);
  } catch (e) {
    if (!isSocketSuspect(e)) throw e;
    const replaced = replaceSuspectClient(lease, e);
    if (!opts.retry || !replaced) throw e;
    const fresh = acquire();
    try {
      return await fn(fresh.value);
    } finally {
      fresh.release();
    }
  } finally {
    lease.release();
  }
}

/**
 * Validate an NWC URI by opening a client against it and round-tripping
 * a read-only request to the wallet's relay. Catches malformed URIs, dead
 * relays, and wrong secrets at connect time instead of silently failing
 * on the first boost.
 *
 * Tries `get_info` first, then `get_balance` — some per-app NWC connections
 * only grant one or the other. Either is enough to confirm the relay +
 * secret combo works. Returns null on success, an error message on
 * failure. Does not save the URI.
 */
export async function nwcValidate(uri: string): Promise<string | null> {
  // The answer goes on screen and into the console, so it never carries the
  // string itself (security review 2026-12-15, L7).
  const said = (e: unknown, fallback: string) =>
    withoutNwcSecret(e instanceof Error ? e.message : fallback, uri);
  let c: nwc.NWCClient;
  try {
    c = new nwc.NWCClient({ nostrWalletConnectUrl: uri });
  } catch {
    // FIXED WORDS: the SDK parses with `new URL(...)`, and an engine may quote
    // its input — the whole connection string — in that error.
    return 'That connection string is not valid.';
  }
  // 20s cap per attempt — NIP-47 relays can take a few seconds for the
  // first round-trip, especially over flaky LTE; shorter would false-
  // negative slow wallets. Two attempts (get_info → get_balance) so the
  // worst-case wait is 40s.
  const withTimeout = <T>(p: Promise<T>) =>
    Promise.race([
      p,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout — wallet did not respond in 20s')), 20000),
      ),
    ]);
  try {
    try {
      const info = await withTimeout(c.getInfo());
      // Captured here, at connect, so the boost path already knows whether
      // this wallet can keysend and never pays for the check mid-payment.
      setNwcMethods(methodsOf(info), uri);
      return null;
    } catch (infoErr) {
      // get_info may not be granted on this connection. Try get_balance —
      // permission models differ wallet to wallet. If that also fails, we
      // surface the get_balance error since it's the broader-scope check.
      try {
        await withTimeout(c.getBalance());
        return null;
      } catch (balErr) {
        return balErr instanceof Error
          ? said(balErr, 'wallet did not respond')
          : said(infoErr, 'wallet did not respond');
      }
    }
  } finally {
    try { c.close(); } catch { /* ignore */ }
  }
}

export async function nwcPayInvoice(invoice: string): Promise<string> {
  try {
    // NO `retry`. A publish that landed and then failed to answer has already
    // moved the sats, and nothing here can tell that from one that never left.
    const res = await withNwcClient((c) => c.payInvoice({ invoice }), { pays: true });
    return res.preimage;
  } catch (e) {
    throw mapNwcError(e);
  }
}

/**
 * What this connection can actually send, and why.
 *
 * `sats` is the number every surface displays. It is the MINIMUM of the
 * wallet's balance and the connection's remaining budget, because either one
 * running out fails the payment — a boost cannot spend a budget the wallet
 * can't fund, and it cannot spend a balance the budget won't release.
 */
export interface NwcSpendable {
  sats: number;
  /** True when the BUDGET is the binding limit, not the wallet's balance. */
  budgetLimited: boolean;
  /** The wallet's own balance in sats. */
  balanceSats: number;
  /** Absent when this connection carries no budget (an unlimited grant). */
  budget: NwcBudget | null;
}

/**
 * Whether this URI's wallet answers `get_budget`, remembered in memory so a
 * refusal costs one request per session rather than one per refresh (the
 * balance hook refreshes on every `payment_sent` push). Keyed by URI so a
 * wallet switch re-asks. Deliberately NOT persisted: `get_budget` post-dates
 * most wallets, so a `false` written today would outlive the wallet's next
 * update and permanently hide a budget that had started being reported.
 */
let budgetUnsupportedFor: string | null = null;

/**
 * Fetch this connection's spending budget, or null when it has none.
 *
 * **A null here means "no budget applies," so callers fall back to the raw
 * balance — which makes every failure direction have to resolve to null
 * safely.** It does: an unsupported method, an ungranted permission, a dead
 * relay and a malformed answer all mean we cannot show a smaller number than
 * the balance, which is the same thing this app displayed before budgets were
 * read at all. The opposite default would be worse than wrong: a budget
 * misread as 0 renders the wallet as empty and paints the boost modal's
 * insufficient-funds warning over a wallet that can pay.
 *
 * `parseNwcBudget` (lib/util.ts) holds the reading of the wire, including
 * which inputs collapse to null, and is pinned by `npm run check:nwcbudget`.
 */
export async function nwcGetBudget(): Promise<NwcBudget | null> {
  // The verdict is kept per CONNECTION, by its id, never by the string.
  const uri = nwcConnectionId();
  if (!uri) return null;
  if (budgetUnsupportedFor === uri) return null;
  // When the method list is known and lacks `get_budget`, skip the round trip
  // entirely. A null list means "we don't know" (see nwcGetMethods) — ask, and
  // let the answer settle it.
  //
  // Trusting the list matters for more than tidiness: `nwcGetSpendable` awaits
  // both reads, so a wallet that neither implements this NOR answers it would
  // hold the balance behind the SDK's 10 s read cap on every refresh. NIP-47
  // has wallets advertise their methods in `get_info`, so a wallet that
  // supports budgets and omits it from that list is out of spec — and the cost
  // of believing it is one stale-looking chip, against a blank one for
  // everybody whose wallet ignores the method.
  const methods = nwcGetMethods();
  if (methods !== null && !methods.includes('get_budget')) {
    budgetUnsupportedFor = uri;
    return null;
  }
  try {
    // A read, so a retry is safe — see `withNwcClient`.
    const res = await withNwcClient((c) => c.getBudget(), { retry: true });
    return parseNwcBudget(res);
  } catch (e) {
    // NOT_IMPLEMENTED / UNAUTHORIZED / RESTRICTED are the wallet saying it
    // will never answer this on this connection — stop asking for the session.
    // Anything else (a timeout, a dead relay) may well answer next time.
    const mapped = mapNwcError(e);
    if (mapped instanceof NwcNotAttemptedError) budgetUnsupportedFor = uri;
    return null;
  }
}

/**
 * What this connection can send, in whole sats — the number every balance
 * surface shows. Returns null when the wallet's balance is unreadable, so
 * callers hide the chip rather than paint a stale or zero value.
 *
 * **`get_balance` alone is the wrong number on a node-backed wallet.** A
 * connection to your own node (Alby Hub, an LND bridge) answers it with the
 * NODE's whole balance, while the grant this app holds may be a few thousand
 * sats a month — so the chip advertised nine million spendable sats over a
 * budget that would refuse the next boost. The two reads ride the one shared
 * socket the lease already holds, so asking for both costs no extra dial.
 */
export async function nwcGetSpendable(): Promise<NwcSpendable | null> {
  return (await nwcReadSpendable()).spendable;
}

/**
 * `nwcGetSpendable`, plus WHY a null came back when the answer is "the wallet's
 * relay never connected".
 *
 * This is the pre-boost connectivity check, and it is deliberately not a probe
 * of its own: the boost modal already reads the balance on open, over the one
 * shared lease, and that read is the check. A separate dial per modal open
 * would count against the same Cloudflare upgrade limit that produces the
 * `429` + `Retry-After: 600` block this is meant to warn about (see the pool
 * comment above), so probing would help cause the fault it reports.
 *
 * `unreachableRelay` is set ONLY for a socket that never opened
 * (`unreachableWalletRelay`). A wallet refusing `get_balance` on this
 * connection, or answering late, leaves it null: those wallets can still pay,
 * and calling them offline would talk someone out of a boost that works.
 */
export async function nwcReadSpendable(): Promise<{
  spendable: NwcSpendable | null;
  unreachableRelay: string | null;
}> {
  let unreachableRelay: string | null = null;
  const [balanceSats, budget] = await Promise.all([
    readBalanceSats().catch((e: unknown) => {
      unreachableRelay = unreachableWalletRelay(e instanceof Error ? e.message : String(e));
      return null;
    }),
    nwcGetBudget().catch(() => null),
  ]);
  if (balanceSats === null) return { spendable: null, unreachableRelay };
  const { sats, budgetLimited } = spendableSats(balanceSats, budget);
  return { spendable: { sats, budgetLimited, balanceSats, budget }, unreachableRelay: null };
}

/**
 * Fetch the wallet's current balance in sats. NIP-47 returns msats; we floor
 * to whole sats. Returns null on any error (network failure, capability not
 * granted on this connection, wallet down) — callers should hide the chip
 * rather than show a stale or zero value.
 *
 * **This is the WALLET's balance, not what this connection may spend.** A
 * display surface wants `nwcGetSpendable()`; this stays exported for the
 * places that genuinely mean the wallet total.
 */
export async function nwcGetBalance(): Promise<number | null> {
  try {
    return await readBalanceSats();
  } catch {
    return null;
  }
}

/** `nwcGetBalance` without the catch, so `nwcReadSpendable` can see the cause. */
async function readBalanceSats(): Promise<number | null> {
  // The most frequently called of the lot — `useWalletBalance` refreshes on
  // every `payment_sent` push and the hook is mounted twice during a boost —
  // and so the one that used to dial the most sockets. It now rides whichever
  // client the notification subscription is already holding open. A read, so
  // a retry is safe.
  const res = await withNwcClient((c) => c.getBalance(), { retry: true });
  const msat = Number(res?.balance ?? 0);
  if (!Number.isFinite(msat) || msat < 0) return null;
  return Math.floor(msat / 1000);
}

/** One caller of `subscribeNwcNotifications`. It outlives any one client. */
interface NotificationSub {
  onNotification: (e: nwc.Nip47Notification) => void;
  /** Stop the SDK loop on the current client and give its lease back. */
  detach: () => void;
}
const notificationSubs = new Set<NotificationSub>();

/** Put `sub` on the current client, leaving whichever one it was on. */
async function attachNotifications(sub: NotificationSub): Promise<void> {
  // Read the sealed string BEFORE the detach, so everything from the detach to
  // the new `sub.detach` stays synchronous, as it was: two attaches of one sub
  // (a client swap during a page load) then still hand off in order instead of
  // both subscribing. A sub unsubscribed during the read is not attached.
  await readNwcUri().catch(() => null);
  if (!notificationSubs.has(sub)) return;
  sub.detach();
  try {
    const held = acquire();
    let unsub: (() => void) | null = null;
    let detached = false;
    // The LONG-LIVED lease, and the one that makes the sharing pay off: it is
    // held for the life of the subscription, so the socket stays open and every
    // balance read and every payment leg rides it instead of dialing. Two
    // mounted hooks now take two leases on ONE connection rather than opening
    // two of their own.
    //
    // The SDK's unsub stops its reconnect loop and closes the NIP-47
    // subscription but NOT the relay, so releasing the lease is what eventually
    // frees the socket — after the idle window, and only if nothing else holds
    // it.
    sub.detach = () => {
      if (detached) return;
      detached = true;
      try { unsub?.(); } catch { /* ignore */ }
      held.release();
    };
    const stop = await held.value.subscribeNotifications(sub.onNotification, [
      'payment_received',
      'payment_sent',
    ]);
    unsub = stop;
    // Replaced or unsubscribed during the await, so `detach` had no unsub to call.
    if (detached) stop();
  } catch {
    // `subscribeNotifications` can reject after the socket is already open.
    sub.detach();
  }
}

/**
 * Subscribe to NIP-47 push notifications for `payment_received` /
 * `payment_sent`. Many wallets support this; some don't. Returns an unsub
 * fn, so callers can rely on it without branching: a failed subscription
 * just never delivers. The subscription follows the shared client when
 * `replaceSuspectClient` replaces it.
 */
export async function subscribeNwcNotifications(
  onNotification: (e: nwc.Nip47Notification) => void,
): Promise<() => void> {
  const sub: NotificationSub = { onNotification, detach: () => {} };
  notificationSubs.add(sub);
  await attachNotifications(sub);
  return () => {
    notificationSubs.delete(sub);
    sub.detach();
  };
}

/**
 * A fresh keysend preimage and its payment hash, both hex.
 *
 * Made HERE, before the request, because the hash is how a leg the wallet never
 * answered is asked about afterwards (`nwcLookupPayment`), and a resend with the
 * same preimage pays the same hash — which a node that already took it refuses.
 */
export function keysendPreimage(): { preimage: string; paymentHash: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return { preimage: bytesToHex(bytes), paymentHash: bytesToHex(sha256(bytes)) };
}

export async function nwcKeysend(args: {
  pubkey: string;
  amount_msat: number;
  tlv_records?: { type: number; value: string }[];
  /** From `keysendPreimage()`. A resend passes the FIRST attempt's. */
  preimage?: string;
}): Promise<string> {
  // Pass the preimage explicitly. Some NWC wallets (Zeus embedded node) require
  // the client to supply it rather than auto-generating it; wallets that make
  // their own ignore this and return theirs in res.preimage — and then a lookup
  // by OUR hash answers NOT_FOUND, which retries nothing.
  const preimage = args.preimage ?? keysendPreimage().preimage;
  try {
    // NO `retry`, for the same reason as `nwcPayInvoice`: this may already have
    // paid. A suspect socket is still discarded, so the next leg dials fresh.
    const res = await withNwcClient((c) => c.payKeysend({
      pubkey: args.pubkey,
      amount: args.amount_msat,
      preimage,
      tlv_records: args.tlv_records ?? [],
    }), { pays: true });
    return res.preimage ?? preimage;
  } catch (e) {
    // Zeus embedded node sometimes succeeds in sending the keysend but returns
    // the NIP-47 result without a preimage field. The SDK's payKeysend validates
    // e => !!e.preimage and throws Nip47ResponseValidationError when the field
    // is absent — even though the payment went through. Since we generated the
    // preimage and passed it, Zeus used it for TLV 5482373484, so our preimage
    // IS the valid proof of payment. Re-throw anything else (routing failures,
    // method-not-supported, timeout) so the caller sees the real error.
    if (e instanceof nwc.Nip47ResponseValidationError) return preimage;
    // The permission refusals become a typed NwcNotAttemptedError: the wallet
    // returned them *instead of* paying, which is the only class of keysend
    // failure boost.ts is allowed to retry over LNURL. Everything else stays
    // opaque precisely because it may have paid already — PAYMENT_FAILED
    // included, however final it reads.
    throw mapNwcError(e);
  }
}

/**
 * Ask the wallet what happened to one payment we sent, by its payment hash
 * (NIP-47 `lookup_invoice`). Never sends anything, and never throws: every way
 * the question can fail is an `unknown` verdict, which retries nothing. See
 * `lookupVerdict` and `lookupErrorVerdict` (`nwc-errors.ts`) for what each
 * answer proves.
 *
 * The wallet's method list is read FIRST (`get_info`, when this session has not
 * read it yet — a boost to node payees never does): a wallet that lacks
 * `lookup_invoice` may not answer one at all, which would read as "no answer"
 * after 15 s instead of "this wallet cannot look payments up". If the list
 * cannot be read, ask anyway. A read, so a suspect socket is retried once on a
 * fresh one — the case a page woken from the background is in, since its socket
 * was closed while it slept.
 */
export async function nwcLookupPayment(paymentHash: string): Promise<LegVerdict> {
  if (!hasNwc()) return { state: 'unknown', why: 'no-wallet' };
  let methods = nwcGetMethods();
  if (!methods) {
    await nwcFetchCapabilities().catch(() => null);
    methods = nwcGetMethods();
  }
  if (methods && !methods.includes('lookup_invoice')) return { state: 'unknown', why: 'cannot-ask' };
  try {
    const tx = await withNwcClient((c) => lookupByHash(c, paymentHash), { retry: true });
    return lookupVerdict(tx, paymentHash);
  } catch (e) {
    return lookupErrorVerdict(e);
  }
}

type RawNip47Request = (
  method: string,
  params: Record<string, unknown>,
  validate: (result: unknown) => boolean,
  opts?: { replyTimeout?: number },
) => Promise<unknown>;

/**
 * `lookup_invoice` WITHOUT the SDK's answer check. `NWCClient.lookupInvoice`
 * (5.1.2) rejects any answer whose `invoice` is empty — and a KEYSEND has no
 * invoice, so every keysend we ask about would come back as a validation error,
 * "your wallet cannot tell", for exactly the legs this exists for (Spencer's, on
 * 2026-11-18). So the request goes through the client's own request function,
 * which the SDK keeps private, with a check that only wants an object; what the
 * object proves is `lookupVerdict`'s job. If a later SDK renames the function,
 * this falls back to `lookupInvoice`, which still works for invoice legs.
 * `e2e:unconfirmed` answers a keysend lookup with `invoice: ''` to pin it.
 */
async function lookupByHash(c: nwc.NWCClient, paymentHash: string): Promise<unknown> {
  const raw = (c as unknown as { executeNip47Request?: RawNip47Request }).executeNip47Request;
  if (typeof raw !== 'function') return c.lookupInvoice({ payment_hash: paymentHash });
  return raw.call(c, 'lookup_invoice', { payment_hash: paymentHash }, (r) => !!r && typeof r === 'object', {
    replyTimeout: 15_000,
  });
}

/** A BOLT11 this connection's wallet will receive, plus its payment hash. */
export interface NwcInvoice {
  invoice: string;
  paymentHash: string;
}

/**
 * Ask the wallet for a BOLT11 to be paid INTO it — the "top up" direction.
 *
 * Two things here are deliberately unlike every other request in this file.
 *
 * **The amount is required, in sats, and multiplied here.** NIP-47 types
 * `make_invoice`'s `amount` as a required msat field, so there is no
 * zero-amount invoice to offer: a blank amount is wallet-dependent and fails
 * on most. `<NwcWallet>`'s receive panel therefore requires one, where the
 * Spark card's panel leaves it optional — Spark's SDK genuinely supports both.
 *
 * **The errors are NOT mapped through `mapNwcError`, and that is the point.**
 * Every message that function returns describes a payment going OUT: its
 * NOT_IMPLEMENTED text reads "may not support this payment type", and its
 * timeout text reads "this payment may still have been sent". On this path
 * nothing was ever sent, so reusing them would tell a user who asked for an
 * invoice that their sats might have left — the one claim about someone's
 * money that is worse than saying nothing. A reply timeout is also not
 * indeterminate here: an invoice we never received is an invoice nobody can
 * pay, so it is an ordinary failure and `NwcIndeterminateError` must not be
 * raised for it.
 *
 * No `retry`. A second invoice would be harmless — an unpaid BOLT11 simply
 * expires — but it is also useless: the user is holding the first one, and a
 * suspect socket is discarded either way so their next attempt dials fresh.
 */
export async function nwcMakeInvoice(args: {
  amountSats: number;
  description?: string;
}): Promise<NwcInvoice> {
  const sats = Math.floor(args.amountSats);
  if (!Number.isFinite(sats) || sats < 1) {
    throw new Error('Enter an amount of at least 1 sat.');
  }
  try {
    const res = await withNwcClient((c) => c.makeInvoice({
      amount: sats * 1000,
      description: args.description,
    }));
    if (!res.invoice) throw new Error('Wallet returned no invoice.');
    return { invoice: res.invoice, paymentHash: res.payment_hash };
  } catch (e) {
    throw makeInvoiceError(e);
  }
}

/**
 * The receive-side wording for the same wallet answers `mapNwcError` handles
 * for the send side. Kept next to its one caller rather than in
 * `nwc-errors.ts`, because that module is pinned by `npm run check:nwcerror`
 * for what a failure licenses a PAYMENT to do — a question this path never
 * asks, since it moves nothing.
 */
function makeInvoiceError(e: unknown): unknown {
  if (e instanceof nwc.Nip47WalletError) {
    if (e.code === 'NOT_IMPLEMENTED') {
      return new NwcMethodUnsupportedError(
        'This wallet cannot create invoices over NWC. Top up from the wallet’s own app instead.',
      );
    }
    if (e.code === 'UNAUTHORIZED' || e.code === 'RESTRICTED') {
      return new NwcNotAttemptedError(
        `Wallet returned ${e.code} — this NWC connection is not permitted to create invoices.`,
        e.code,
      );
    }
  }
  if (e instanceof nwc.Nip47ReplyTimeoutError) {
    // An ordinary failure, NOT NwcIndeterminateError: no sats were at stake,
    // and an invoice that never arrived is one nobody can pay.
    return new Error('Wallet did not answer in time — no invoice was created.');
  }
  return e;
}

// The two things a URI change needs from THIS half, handed to the state half
// now that it is loaded: drop the shared client (and the per-wallet budget
// verdict), and prefetch the wallet's capabilities. See nwc-state.ts.
registerNwcClientHooks({
  reset() {
    budgetUnsupportedFor = null;
    // Another wallet can be on another relay, so its first dial owes nothing.
    lastFailedDialSwap = 0;
    disposeNwcClient();
  },
  prefetchCapabilities() {
    void nwcFetchCapabilities().catch(() => {});
  },
});
