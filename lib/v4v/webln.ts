// WebLN payments — uses window.webln from Alby/Mutiny browser extensions.

import { createObservable } from '../pubsub';

type Webln = NonNullable<Window['webln']>;

export function hasWebln(): boolean {
  return typeof window !== 'undefined' && !!window.webln;
}

// WebLN has a per-site permission gate (`wl.enable()`). Until the user grants
// it, we can't call any other method without showing a prompt — so we don't
// fetch the balance speculatively. Track the granted state in module memory
// so subsequent re-mounts (e.g. opening the wallet modal again) don't lose it
// within a session. localStorage isn't useful here: the actual permission
// lives in the extension and can be revoked there independently.
//
// `enable()` ANSWERING DOES NOT MAKE THE OTHER METHODS SILENT. The Alby
// extension asks per method: `getBalance` has a permission of its own ("Allow
// this website to execute: getBalance"), asked again on every call unless the
// person ticks "remember". So `weblnEnabled` says the extension can PAY, never
// that the page may read its balance; that is `balanceWanted`, below.
let weblnEnabled = false;

// The person PICKED WebLN by a press in this page load: its row or "Enable for
// this site" in the wallet modal (`weblnEnable`), or WebLN in a boost modal's
// "Pay via" (`weblnPicked`). Only then may the page ask for the balance. A
// payment does NOT set it: with ONLY the extension in the browser, a boost, a
// note zap or a streaming settle pays through it on presence alone
// (`railWhenUnnamed`'s last line), and that turned the balance reads on for a
// visitor who never chose it. Reported live 2026-12-17 on boostmebuddy.com,
// signed out: "the boost buddy keeps prompting for my wallet balance when i'm
// not logged in". A refused read clears it (`readBalance`), and only the next
// pick sets it again, so a "no" is never asked again by focus, a payment or a
// timer. Module memory, like `weblnEnabled`: a reload forgets both.
let balanceWanted = false;
// Bumped by every pick, so a refusal that lands after a NEWER pick does not
// undo that pick.
let pickGen = 0;
// The one balance read in flight. Every surface that shows the balance (the
// header chip, a boost modal, the fullscreen player's box) asks at the same
// moments, and each ask was a box of its own.
let balanceRead: Promise<number | null> | null = null;
const { subscribe: subscribeWebln, notify } = createObservable();
export { subscribeWebln };

export function isWeblnEnabled(): boolean {
  return weblnEnabled;
}

// Returns the resolved provider so callers don't need to assert again. Marks
// WebLN as enabled (and notifies subscribers) on first successful enable.
async function ensureWebln(): Promise<Webln> {
  const wl = typeof window !== 'undefined' ? window.webln : undefined;
  if (!wl) throw new Error('WebLN provider not found');
  await wl.enable();
  if (!weblnEnabled) {
    weblnEnabled = true;
    notify();
  }
  return wl;
}

/**
 * Thrown when the WebLN provider refused a request INSTEAD of executing it —
 * the rail's counterpart to NIP-47's `NwcNotAttemptedError`, and load-bearing
 * for the same reason: nothing left the wallet, so `payOne` may retry the leg
 * over LNURL and must NOT record the failure against the recipient.
 *
 * WebLN has no error codes, so this is raised only from the two paths **this
 * module controls**, both of which run before any payment is attempted: the
 * provider being absent or refusing `enable()`, and a provider that exposes no
 * `keysend` method. Anything `wl.keysend()` itself rejects with stays a plain
 * Error — the extension may already have paid, and a message heuristic is not
 * proof that it didn't.
 *
 * One narrow exception now reads such a message: `routingFailureProvesUnpaid`
 * (`nwc-errors.ts`) matches a terminal routing reason, which the Alby extension
 * reports as `400: FAILURE_REASON_NO_ROUTE`. That is not a heuristic about
 * whether the wallet is telling the truth — it is the payment protocol: a
 * Lightning payment is atomic, so a settled HTLC returns a preimage and is a
 * success, and a finished route search that found nothing has already resolved
 * every HTLC as failed. It has to read a message because this rail has no error
 * codes at all. Every OTHER rejection stays fatal to the leg.
 *
 * `railCanKeysend('webln')` cannot answer this in advance: the Alby extension
 * defines `keysend` on the provider object whatever the connected account
 * supports, so the method's presence is not a capability. That is why that arm
 * reports `'unknown'` rather than `'yes'`, and this class is what makes
 * attempting anyway safe.
 */
export class WeblnNotAttemptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeblnNotAttemptedError';
  }
}

/**
 * The wallet modal's WebLN row and its "Enable for this site": the person PICKED
 * WebLN, so this enables it AND lets the page read its balance. Call it only
 * from a press. A payment enables through `ensureWebln` and never through this.
 */
export async function weblnEnable(): Promise<void> {
  const gen = weblnPicked();
  try {
    await ensureWebln();
  } catch (e) {
    if (gen === pickGen) balanceWanted = false;
    throw e;
  }
}

/**
 * WebLN pressed in a boost modal's "Pay via" (`components/rail-picker.tsx`), or
 * its row under the wallet modal's "Switch wallet" when it is already enabled:
 * the person chose it, so its balance may be read once a payment has enabled
 * it. Asks the extension nothing itself. Also clears an earlier refusal: this
 * press is the person acting again. When WebLN is ALREADY enabled it notifies,
 * so a surface showing WebLN reads the balance now rather than at the next
 * payment: nothing else would move it. Returns the pick's number (`pickGen`).
 */
export function weblnPicked(): number {
  balanceWanted = true;
  const gen = ++pickGen;
  if (weblnEnabled) notify();
  return gen;
}

/** Clear the per-session enabled flag and notify subscribers. Called when switching away from WebLN. */
export function weblnDisable(): void {
  balanceWanted = false;
  if (weblnEnabled) {
    weblnEnabled = false;
    notify();
  }
}

/**
 * Fetch balance in sats. Returns null, and asks the extension NOTHING, when:
 *   - WebLN is not enabled in this page load (no `enable()` has answered),
 *   - the person has not picked WebLN in this page load (`balanceWanted`), or
 *     the extension refused a read since their last pick.
 * Also null when the wallet doesn't implement getBalance (Alby does; some
 * don't) or the call throws — and a throw is taken as a refusal.
 *
 * Every call made while a read is in flight gets that read, so the chip, a
 * boost modal and the player's box asking together make ONE ask. It never
 * calls `enable()` again: enabled means it answered in this page load, and a
 * second call is one more box if the person revoked the site in the extension.
 *
 * WebLN spec: `{ balance, currency? }`. Default currency is 'sats'; we also
 * handle 'msat' / 'btc' defensively because the spec leaves the unit free
 * and not every provider sets it consistently.
 */
export function weblnGetBalance(): Promise<number | null> {
  if (!weblnEnabled || !balanceWanted) return Promise.resolve(null);
  if (!balanceRead) {
    balanceRead = readBalance(pickGen).finally(() => { balanceRead = null; });
  }
  return balanceRead;
}

async function readBalance(gen: number): Promise<number | null> {
  const wl = typeof window !== 'undefined' ? window.webln : undefined;
  const fn = (wl as { getBalance?: () => Promise<{ balance: number; currency?: string }> } | undefined)?.getBalance;
  if (!wl || typeof fn !== 'function') return null;
  let res: { balance: number; currency?: string };
  try {
    res = await fn.call(wl);
  } catch {
    // WebLN has no error codes, so "the person said no", "closed the box" and
    // "the wallet is locked" all land here. Each is the extension refusing,
    // and asking again unprompted is the box coming back: stop until a pick.
    if (gen === pickGen) balanceWanted = false;
    return null;
  }
  if (!res || typeof res.balance !== 'number' || !Number.isFinite(res.balance)) return null;
  const cur = (res.currency ?? 'sats').toLowerCase();
  if (cur === 'msat' || cur === 'msats') return Math.floor(res.balance / 1000);
  if (cur === 'btc') return Math.floor(res.balance * 100_000_000);
  return Math.floor(res.balance);
}

export async function weblnPayInvoice(invoice: string): Promise<string> {
  const wl = await ensureWebln();
  const r = await wl.sendPayment(invoice);
  // Notify so the balance chip refreshes after the payment without waiting
  // for the next visibility-change.
  notify();
  return r.preimage;
}

export async function weblnKeysend(args: {
  pubkey: string;
  amount_sat: number;
  customRecords?: Record<string, string>;
}): Promise<string> {
  // Both of these are refusals, not failures: neither reaches `wl.keysend`, so
  // no payment can have been attempted. Typing them is what stops `payOne`
  // blaming the recipient's node for a locked extension or an account with no
  // keysend support — and what lets the leg fall back to LNURL, which is the
  // rail every WebLN wallet does implement.
  let wl: Webln;
  try {
    wl = await ensureWebln();
  } catch (e) {
    throw new WeblnNotAttemptedError(e instanceof Error ? e.message : String(e));
  }
  if (!wl.keysend) throw new WeblnNotAttemptedError('This WebLN wallet does not support keysend');
  const r = await wl.keysend({
    destination: args.pubkey,
    amount: args.amount_sat,
    customRecords: args.customRecords,
  });
  notify();
  return r.preimage;
}
