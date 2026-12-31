// The SDK-free half of the NWC rail: what a component may read during render,
// and what any module may import WITHOUT pulling `@getalby/sdk` into its chunk.
//
// `lib/v4v/nwc.ts` imports the SDK at module top level, and it was reachable
// statically from the root layout by four paths (`<Player>` → streaming.ts →
// boost.ts → nwc.ts; `<Player>` → <BoostModal> → boost.ts; <WalletModalHost> →
// wallet-modal.tsx → nwc-wallet.tsx; wallet-modal.tsx → wallets.ts). So the
// NIP-47 client — 110 KB raw, ~36 KB gzip — shipped in the first load of every
// route, including for a visitor with no wallet at all. Everything the initial
// graph actually needs from the rail is here: "is a wallet connected", the
// stored URI, the cached method list, the connect/disconnect writers and the
// observable that tells the header chip and the rail picker to re-read. The
// SDK-bearing half stays in nwc.ts and is `import()`ed where a payment or a
// balance read happens.
//
// `saveNwcUri` / `clearNwcUri` live HERE, not in nwc.ts, because their callers
// are synchronous and in the first load (sign-in restores a URI, sign-out
// clears it). The two things they need from the SDK half — dispose the shared
// client, prefetch the wallet's capabilities — are hooks nwc.ts registers when
// it loads. When it has not loaded there is no client to dispose and the
// capability prefetch simply waits for the first boost, which fetches it
// anyway (`railCanKeysend`). The order inside each writer is unchanged:
// write → dispose → notify → prefetch.
//
// WHERE THE STRING LIVES (security review 2026-12-15, after Fountain's NWC
// leak; Chad: "Fix"). The connection string is a spending credential, and it
// sat in plaintext localStorage — twice, the second copy inside
// `bmb:nwc_methods`. It is now sealed in the `bmb-keys` IndexedDB store under
// the same non-extractable AES-GCM key as the nsec (`nwc-uri`,
// lib/nostr/local-key-store.ts), and localStorage keeps only its SHA-256,
// `bmb:nwc_id`. The split is what keeps the synchronous callers right:
//   - `hasNwc()` reads the id, so it answers on the first render after a
//     reload, before IndexedDB has. A cache alone would read "no wallet" for
//     that window, and `doLoadProfile` would restore the Nostr backup over the
//     connection this device holds, `pickRail()` would pay from another rail,
//     and `useWalletFirst` would stack the connect form.
//   - `loadNwcUri()` returns the string only once it is read AND its hash is
//     the id, so another tab's Disconnect (which clears the id) stops this tab
//     paying at once, with no IndexedDB round trip.
//   - `readNwcUri()` is the async form: everything that dials awaits it.
// A string held in an earlier build's plaintext key is migrated on load
// (`migrateLegacyNwc`), and the plain copy goes only once the sealed copy has
// been read back. Same limit as the nsec: a script written against this app can
// still decrypt it (local-key-store.ts says how far the seal goes).
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { storage } from '../storage';
import { createObservable } from '../pubsub';
import { answerIsForConnectedWallet } from '../util';
import { createSealedSlot, migrateLegacySecret, sealedIdVerdict } from '../sealed-slot';
import { onPageSeen, pageSeen, sealDelete, sealedStoreAvailable, sealPut, sealRead } from '../nostr/local-key-store';

// Components reading hasNwc() during render need to refresh when an outside
// actor flips the connect state — most commonly the wallet modal showing the
// connect form alongside another component reading the same flag. The Spark
// rail uses the same pattern (lib/v4v/spark.ts:subscribeSpark).
const { subscribe: subscribeNwc, notify: notifyNwc } = createObservable();
export { subscribeNwc, notifyNwc };

/** The id localStorage keeps for a connection string: its SHA-256, hex. */
let lastIdOf: { uri: string; id: string } | null = null;
export function nwcIdOf(uri: string): string {
  if (lastIdOf?.uri === uri) return lastIdOf.id;
  const id = bytesToHex(sha256(utf8ToBytes(uri)));
  lastIdOf = { uri, id };
  return id;
}

const nwcSlot = createSealedSlot({
  put: (v) => sealPut('nwc-uri', v),
  read: () => sealRead('nwc-uri'),
  remove: () => sealDelete('nwc-uri'),
});

/** The connected wallet's id (`bmb:nwc_id`), or null when none is connected. */
export const nwcConnectionId = (): string | null => storage.nwcId.get();
export const hasNwc = () => nwcConnectionId() !== null;
/**
 * The connected string, or null when none is connected OR it is not read yet
 * (the first moments of a page load, or a read that failed). Synchronous, for
 * render and for code that cannot wait; anything that dials uses `readNwcUri`.
 */
export const loadNwcUri = (): string | null => {
  const id = nwcConnectionId();
  const v = nwcSlot.peek();
  return id && v && nwcIdOf(v) === id ? v : null;
};

/**
 * The connected string, read from the sealed store when this tab does not hold
 * it yet (a page load still reading, or another tab connected a new wallet).
 * Null when no wallet is connected or the string cannot be read.
 */
export async function readNwcUri(): Promise<string | null> {
  const held = loadNwcUri();
  if (held) return held;
  if (!nwcConnectionId()) return null;
  await nwcSlot.load(true);
  return loadNwcUri();
}

/** True when a wallet is connected but its string cannot be read on this
 *  device (the sealed record failed to read). The card says so, and a payment
 *  fails with words instead of "No NWC URI configured". */
export const nwcUnreadable = (): boolean =>
  hasNwc() && loadNwcUri() === null && nwcSlot.state() === 'error';

/** True when the connection will not survive a reload: the sealed write did
 *  not land (no IndexedDB, or `http://<LAN-IP>`, which has no WebCrypto), or
 *  the id is held in memory only. Shown as a soft hint on the card. */
export const nwcIsEphemeral = (): boolean => nwcSlot.isEphemeral() || storage.nwcId.isEphemeral();

// Cached methods list from the last successful get_info call. Populated by
// nwcValidate (at connect time) and nwcFetchCapabilities (lazy on card mount).
// Null means "we don't know" — and so does an EMPTY list, deliberately: see
// nwcGetMethods.
let cachedNwcMethods: string[] | null = null;

/**
 * Record the method list both in memory and in localStorage, tagged with the
 * URI it belongs to. Connect-time validation is the main writer: capturing it
 * there means the boost path never has to ask the wallet what it can do.
 *
 * `uri` is passed explicitly during validation because the connection hasn't
 * been saved yet at that point.
 *
 * An empty list is deliberately NOT persisted. It carries no information (the
 * wallet answered but told us nothing), and writing it created a permanent
 * latch: the persisted `[]` read back as a settled answer, so the connection
 * could never be re-probed for the life of that URI.
 */
export function setNwcMethods(methods: string[], uri?: string): string[] {
  // Tagged with the connection's id, never the string: this record was the
  // second plaintext copy of the credential until 2026-12-15.
  const target = uri ? nwcIdOf(uri) : nwcConnectionId();
  // The in-memory list belongs to the CONNECTED wallet only. `nwcValidate`
  // passes a candidate that is not saved yet, and a candidate that is then
  // cancelled left its methods here for the wallet still connected, so
  // `railCanKeysend` answered for the wrong wallet until a reload. The
  // persisted record below is tagged with its id, which is what lets a
  // candidate that IS saved find its list.
  if (answerIsForConnectedWallet(target, nwcConnectionId())) cachedNwcMethods = methods;
  if (target && methods.length) storage.nwcMethods.set({ id: target, methods });
  return methods;
}

/**
 * Supported NIP-47 methods for the current connection, or null when we don't
 * know. Falls back to the persisted record so the answer survives a page
 * reload — but only when it was captured for the URI that's connected now, so
 * switching wallets can't inherit the old one's capabilities.
 *
 * **An empty list counts as "don't know," not "fetched, empty."** Some wallets
 * omit `methods` from their `get_info` response entirely, and `[]` is truthy
 * in JS — so returning it here handed callers a confident "this wallet can do
 * nothing," permanently disabling the keysend upgrade for a wallet that may
 * well support it. Callers that need certainty must treat null as unknown and
 * decide for themselves (see railCanKeysend's tri-state).
 */
export const nwcGetMethods = (): string[] | null => {
  if (cachedNwcMethods?.length) return cachedNwcMethods;
  const rec = storage.nwcMethods.get();
  const id = nwcConnectionId();
  if (!rec || !id || rec.id !== id || !rec.methods.length) return null;
  cachedNwcMethods = rec.methods;
  return cachedNwcMethods;
};

/**
 * Does the connected wallet push its payments? True once a `payment_sent` arrived (`noteNwcPush`), or when
 * its `get_info` said so (`methodsOf` in nwc.ts). False means "not known": ask the wallet, do not wait for it.
 */
let pushSeenFrom: string | null = null;
export function noteNwcPush(from: string | null): void {
  // `from` is the wallet that pushed. Its list must never be kept as another wallet's.
  if (!from || !answerIsForConnectedWallet(from, nwcConnectionId())) return;
  pushSeenFrom = from;
  // Kept with the methods, so a connection from before this rule is known after a reload too.
  const methods = nwcGetMethods();
  if (methods && !methods.includes('notifications')) setNwcMethods([...methods, 'notifications']);
}
export const nwcPushes = (): boolean => {
  const id = nwcConnectionId();
  return id !== null && (pushSeenFrom === id || !!nwcGetMethods()?.includes('notifications'));
};

/** What the SDK half does on a URI change, once it has loaded. */
interface NwcClientHooks {
  /** Drop the shared client and any per-wallet cache. */
  reset(): void;
  /** Fire-and-forget `get_info`, so the first boost never has to ask. */
  prefetchCapabilities(): void;
}
let clientHooks: NwcClientHooks | null = null;
export function registerNwcClientHooks(hooks: NwcClientHooks): void {
  clientHooks = hooks;
}

// Every connect path funnels through here — paste, the Nostr-backup auto
// restore, the manual restore button, and the login-time restore in
// loadProfile — so this is where we make sure the wallet's capabilities are
// settled at connect rather than during a boost. The prefetch is
// fire-and-forget: a failure just defers the question to the first boost. The
// guard makes it a no-op on the paste path, where nwcValidate already
// recorded the methods for this URI.
//
// Returns whether the string reached the sealed store. Everything this tab
// reads is in place when it returns, so a caller that does not care (a
// restore) need not wait; `connect()` waits, to tell the user when a reload
// will lose it.
export const saveNwcUri = (uri: string): Promise<boolean> => {
  const persisted = nwcSlot.set(uri);
  storage.nwcId.set(nwcIdOf(uri));
  storage.nwcLegacyUri.clear();
  cachedNwcMethods = null;
  // Drop any socket held against the previous wallet. `acquire` also catches a
  // URI change, but only on the next call — this makes it immediate, and a
  // shared client outliving the wallet it authenticates to is worth no window
  // at all.
  clientHooks?.reset();
  notifyNwc();
  if (!nwcGetMethods()) clientHooks?.prefetchCapabilities();
  return persisted;
};

export const clearNwcUri = () => {
  storage.nwcId.clear();
  storage.nwcLegacyUri.clear();
  void nwcSlot.clear();
  storage.nwcMethods.clear();
  cachedNwcMethods = null;
  // MUST be explicit here, not left to `acquire`: with no URI stored, `acquire`
  // throws before it can compare, so a disconnect would otherwise strand the
  // socket until the idle timer happened to fire.
  clientHooks?.reset();
  notifyNwc();
};

// Set whenever a connection is restored from the Nostr backup (login-time,
// form auto-check, or the manual button). The connected card shows a one-time
// "✓ Restored" confirmation and clears the flag when it unmounts, so the
// notice appears on the first wallet-modal view after a restore and not on
// every open thereafter. Lives here, not in nwc-wallet.tsx, because sign-in
// sets it — and a sign-in that imported the wallet card imported the SDK.
let restoredFromBackupNpub: string | null = null;
export function markNwcRestored(npub: string): void {
  restoredFromBackupNpub = npub;
}
export function wasNwcRestored(npub: string | undefined): boolean {
  return !!npub && restoredFromBackupNpub === npub;
}
export function clearNwcRestored(): void {
  restoredFromBackupNpub = null;
}

/**
 * Move what an earlier build left in plaintext into the sealed store, and
 * delete the plaintext only once the sealed copy is proven.
 *
 * - `bmb:nwc_methods` in the old `{ uri, methods }` shape is rewritten keyed by
 *   the id. Synchronous; needs no IndexedDB.
 * - `bmb:nwc_uri` (the string itself): the id and this tab's copy are set at
 *   once, so every reader is right from the first tick, then the string is
 *   sealed, read back and compared, and only then deleted. A legacy string
 *   always wins over a sealed one: only an older build writes it, so it is the
 *   newer of the two. When this browser cannot seal (no IndexedDB, or no
 *   WebCrypto over `http://<LAN-IP>`) the plain copy stays where it is and is
 *   used as before: the user must not have to reconnect.
 */
export function migrateLegacyNwc(): Promise<void> {
  const oldMethods = storage.nwcMethods.legacy();
  if (oldMethods) {
    if (oldMethods.methods.length) storage.nwcMethods.set({ id: nwcIdOf(oldMethods.uri), methods: oldMethods.methods });
    else storage.nwcMethods.clear();
  }
  const legacy = storage.nwcLegacyUri.get();
  if (!legacy) return Promise.resolve();
  const id = nwcIdOf(legacy);
  const changed = nwcConnectionId() !== id || nwcSlot.peek() !== legacy;
  // The id first, so `hasNwc()` names this wallet from the first tick.
  storage.nwcId.set(id);
  const done = migrateLegacySecret({
    slot: nwcSlot,
    legacy: storage.nwcLegacyUri.get,
    dropLegacy: storage.nwcLegacyUri.clear,
    canSeal: sealedStoreAvailable(),
  }).then(() => {});
  // `set`/`hold` inside it put the string in this tab synchronously.
  if (changed) { cachedNwcMethods = null; clientHooks?.reset(); notifyNwc(); }
  return done;
}

/**
 * The page-load read. A wallet whose id is here but whose sealed record is
 * PROVEN absent (a reload after a write that never reached disk, or a record
 * an old build's sign-out orphaned) is disconnected: there is nothing left to
 * pay with. A read that FAILED keeps the id — the string may be there — and
 * `nwcUnreadable()` says so. A locked phone gives such a read (`readWrapKey`,
 * lib/nostr/local-key-store.ts), so it runs again when the person opens the app.
 */
function hydrateNwc(): Promise<void> {
  const id = nwcConnectionId();
  if (!id) return Promise.resolve();
  // A plain copy still on disk is one the migration could not prove sealed (a
  // full or refused store): it is the truth, and a sealed read that answers
  // `absent` must not disconnect a wallet the next load migrates again.
  const legacy = storage.nwcLegacyUri.get();
  if (legacy && nwcIdOf(legacy) === id) {
    if (nwcSlot.peek() !== legacy) nwcSlot.hold(legacy);
    notifyNwc();
    return Promise.resolve();
  }
  return nwcSlot.load(true).then((state) => {
    if (nwcConnectionId() !== id) return; // changed while we read
    const v = nwcSlot.peek();
    // A sealed string for ANOTHER wallet than the id names is a write that did
    // not land after a wallet swap: the string the id names is gone, and the
    // one on disk belongs to a wallet the user replaced. Both cases leave
    // nothing to pay with, so the wallet is disconnected and says so.
    const verdict = sealedIdVerdict(state, v === null ? null : nwcIdOf(v) === id, sealedStoreAvailable() || !pageSeen());
    if (verdict !== 'keep') {
      storage.nwcId.clear();
      storage.nwcMethods.clear();
      cachedNwcMethods = null;
      if (verdict === 'drop-stale') void nwcSlot.clear();
    }
    notifyNwc();
  });
}

let nwcReady: Promise<void> | null = null;
/** Resolves once this page load's migration and first read have settled. */
export function nwcStateReady(): Promise<void> {
  if (nwcReady) return nwcReady;
  if (typeof window === 'undefined') return Promise.resolve();
  nwcReady = migrateLegacyNwc().then(hydrateNwc).catch(() => {});
  return nwcReady;
}

if (typeof window !== 'undefined') {
  void nwcStateReady();
  onPageSeen(() => { if (nwcSlot.state() === 'error' && nwcConnectionId()) void hydrateNwc(); });
  // ANOTHER TAB CONNECTED, SWITCHED OR DISCONNECTED. `hasNwc()` and
  // `loadNwcUri()` read the id live, so a disconnect is seen at once; a new
  // wallet's string is read here. A `storage` event fires only in the OTHER
  // tabs of this origin.
  window.addEventListener('storage', (e) => {
    if (e.key === storage.nwcId.legacyKey && e.newValue) {
      // A tab still on an older build wrote the string in plaintext.
      void migrateLegacyNwc();
      return;
    }
    if (e.key !== storage.nwcId.key && e.key !== null) return;
    cachedNwcMethods = null;
    clientHooks?.reset();
    if (nwcConnectionId()) {
      void nwcSlot.load(true).then(() => notifyNwc());
    }
    notifyNwc();
  });
}
