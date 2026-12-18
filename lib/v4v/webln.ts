// WebLN payments — uses window.webln from Alby/Mutiny browser extensions.

import { createObservable } from '../pubsub';
import { storage } from '../storage';

type Webln = NonNullable<Window['webln']>;

export function hasWebln(): boolean {
  return typeof window !== 'undefined' && !!window.webln;
}

// WebLN has a per-site permission gate (`wl.enable()`). `weblnEnabled` says
// that `enable()` answered in THIS page load, so the extension can pay. It is
// module memory because the real permission lives in the extension and can be
// revoked there; a reload forgets it, and the page calls `enable()` again only
// at the next payment or pick press, never on load.
//
// `enable()` ANSWERING DOES NOT MAKE THE OTHER METHODS SILENT. The Alby
// extension asks per method: `getBalance` has a permission of its own ("Allow
// this website to execute: getBalance"), asked again on every call unless the
// person ticks "remember". So `weblnEnabled` says the extension can PAY, never
// that the page may read its balance; that is the stored pick, below.
let weblnEnabled = false;

// THE PERSON PICKS THE WALLET (Chad, 2026-12-17: "when the user connects the
// wallet or sends a boost, they should just pick what wallet they want. And
// then we honor that. We shouldn't be trying to auto connect. WebLN." And: "If
// the user picked WebLN, and they refresh the page, then that's still what
// they picked, and we stick with it until they pick something else.")
//
// The pick is `storage.weblnPick` (`bmb:webln_picked`), written only by a
// press: the wallet modal's WebLN row or "Enable for this site"
// (`weblnEnable`), its "Switch wallet" row, or WebLN in a boost modal's
// "Pay via" (`weblnPicked`). It survives a reload. `weblnDisable` clears it:
// Disconnect, or another wallet connected (`clearOtherWallets`). Without it a
// present extension is NO wallet (`isWeblnChosen`), so nothing pays through it
// and nothing asks it anything. Until 2026-12-17 a present extension paid on
// presence alone (`railWhenUnnamed`'s old last line), and with it came the
// boxes of an extension the person never chose: reported live 2026-12-17 on
// boostmebuddy.com, signed out, "the boost buddy keeps prompting for my wallet
// balance when i'm not logged in". `bmb:rail_pref` is no pick: every payment
// writes it, and the settings backup brings it from other devices.
//
// The stored value also carries the balance rule of #958: 'balance' lets the
// page read the balance once WebLN is enabled in this page load; 'quiet' means
// the extension refused a read, so nothing asks again (focus, a payment, a
// timer, a reload) until the next pick press.
//
// Bumped by every pick and every disable, so a refusal that lands after a
// NEWER pick, or after a Disconnect, writes nothing.
let pickGen = 0;
// The one balance read in flight. Every surface that shows the balance (the
// header chip, a boost modal, the fullscreen player's box) asks at the same
// moments, and each ask was a box of its own.
let balanceRead: Promise<number | null> | null = null;
const { subscribe: subscribeWebln, notify } = createObservable();
export { subscribeWebln };

/** `enable()` answered in this page load. Not "the person's wallet": that is `isWeblnChosen`. */
export function isWeblnEnabled(): boolean {
  return weblnEnabled;
}

/**
 * WebLN is the person's wallet: they picked it on this device and the
 * extension is here. Every "is WebLN connected" question asks this: the rail
 * that pays (`pickRail`), the header chip, the wallet modal, the balance. It
 * asks the extension nothing.
 */
export function isWeblnChosen(): boolean {
  return storage.weblnPick.get() !== null && hasWebln();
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
 * WebLN, so this stores the pick and enables it. Call it only from a press. A
 * payment enables through `ensureWebln` and never through this.
 *
 * The pick is stored first, so the balance may be read the moment `enable()`
 * answers, but announced only then: announced earlier, the chip and the wallet
 * modal said "connected" while the extension's box still asked. When the
 * extension refuses, the connect failed, and the pick goes back to what it was
 * before the press.
 */
export async function weblnEnable(): Promise<void> {
  const before = storage.weblnPick.get();
  const gen = storePick();
  const wasEnabled = weblnEnabled;
  try {
    await ensureWebln();
  } catch (e) {
    if (gen === pickGen) {
      if (before) storage.weblnPick.set(before);
      else storage.weblnPick.clear();
      notify();
    }
    throw e;
  }
  // `ensureWebln` announces only the change to enabled.
  if (wasEnabled) notify();
}

function storePick(): number {
  storage.weblnPick.set('balance');
  return ++pickGen;
}

/**
 * A press that picks WebLN: a boost modal's "Pay via" (`components/rail-picker.tsx`)
 * and its row under the wallet modal's "Switch wallet". Stores the pick (it
 * outlives a reload) and lets the page read the balance once WebLN is enabled;
 * also clears an earlier refusal, because this press is the person acting
 * again. Asks the extension nothing itself. Notifies, so the chip, the wallet
 * modal and a waiting streaming settle see the new wallet, and a surface
 * showing an ENABLED WebLN reads its balance now. Returns the pick's number
 * (`pickGen`).
 */
export function weblnPicked(): number {
  const gen = storePick();
  notify();
  return gen;
}

/**
 * Forget the pick and the enabled flag: Disconnect on the WebLN card, or another
 * wallet connected (`clearOtherWallets`). The extension is no wallet after it.
 */
export function weblnDisable(): void {
  const had = storage.weblnPick.get() !== null;
  storage.weblnPick.clear();
  ++pickGen;
  if (weblnEnabled || had) {
    weblnEnabled = false;
    notify();
  }
}

/**
 * Fetch balance in sats. Returns null, and asks the extension NOTHING, when:
 *   - WebLN is not enabled in this page load (no `enable()` has answered; a
 *     reload waits for the first payment or pick press),
 *   - the person has not picked WebLN on this device, or the extension
 *     refused a read since their last pick (`storage.weblnPick` is 'quiet').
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
/**
 * The page may read the WebLN balance now: enabled in this page load and
 * picked with reads allowed. Also what decides whether a CACHED WebLN number
 * may show: after a reload none shows until the first payment or pick press.
 */
export function weblnMayReadBalance(): boolean {
  return weblnEnabled && storage.weblnPick.get() === 'balance';
}

export function weblnGetBalance(): Promise<number | null> {
  if (!weblnMayReadBalance()) return Promise.resolve(null);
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
    // and asking again unprompted is the box coming back: stop until a pick,
    // also across a reload. Only over a pick that is still the same one.
    if (gen === pickGen && storage.weblnPick.get() === 'balance') storage.weblnPick.set('quiet');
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
