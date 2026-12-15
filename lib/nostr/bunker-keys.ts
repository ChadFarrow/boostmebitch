'use client';

// THE NIP-46 CLIENT KEYS, SEALED (security review 2026-12-15, M2; Chad: "Fix").
//
// Two client secret keys are kept across reloads, and both sat in plaintext
// localStorage beside the URI they belong to:
//   - `bmb:bunker`'s `clientSk`, the key of the live bunker session. With it a
//     thief talks to the user's bunker (Clave, nsec.app, Amber-as-bunker) AS
//     THIS APP and asks for signatures and decrypts within what the user
//     granted — the Spark seed backup among them, which has no budget.
//   - `bmb:nc_pending`'s `clientSk`, the key of a nostrconnect pairing being
//     waited on (10-minute TTL; kept so a reload can resume it).
// Both keys now live in the `bmb-keys` IndexedDB store under the nsec's wrap
// key (`bunker-sk`, `nc-sk`; lib/nostr/local-key-store.ts). The URIs stay in
// localStorage, because the restore and the pairing code key on them
// synchronously. A bunker URI can carry a `secret=` connection token; it stays
// there too (it is the signer's one-time pairing secret, not a signing key).
//
// Same limit as the nsec: a script written against this app can still open
// the store and decrypt them. What this stops is a generic localStorage scrape.
//
// A KEY THAT CANNOT BE READ IS NOT A MISSING KEY. `readBunkerClientSk` answers
// `error` for a failed read, and the restore turns that into `unreachable`,
// which keeps the session and offers RECONNECT. Read as "no session", it would
// sign the user out and throw the pointer away (`BunkerRestoreResult`).
import { storage } from '../storage';
import { createSealedSlot } from '../sealed-slot';
import { sealDelete, sealedStoreAvailable, sealPut, sealRead } from './local-key-store';

const bunkerSkSlot = createSealedSlot({
  put: (v) => sealPut('bunker-sk', v),
  read: () => sealRead('bunker-sk'),
  remove: () => sealDelete('bunker-sk'),
});

const ncSkSlot = createSealedSlot({
  put: (v) => sealPut('nc-sk', v),
  read: () => sealRead('nc-sk'),
  remove: () => sealDelete('nc-sk'),
});

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * Move a plaintext `clientSk` an earlier build left in `bmb:bunker` or
 * `bmb:nc_pending` into the sealed store, then rewrite the record without it —
 * only once the sealed copy has been read back. A browser that cannot seal (no
 * IndexedDB; no WebCrypto over `http://<LAN-IP>`) keeps the plaintext record as
 * it is and uses it from memory: the user must not have to pair again.
 */
async function migrateOne(
  slot: ReturnType<typeof createSealedSlot>,
  legacySk: () => string | null,
  rewrite: () => void,
): Promise<void> {
  const sk = legacySk();
  if (!sk) return;
  if (!sealedStoreAvailable()) { slot.hold(sk); return; }
  const proven = await slot.adopt(sk);
  // Only the record we sealed: a newer write may have replaced it meanwhile.
  if (proven && legacySk() === sk) rewrite();
}

function migrateBunker(): Promise<void> {
  return migrateOne(bunkerSkSlot, storage.bunker.legacyClientSk, () => {
    const cur = storage.bunker.get();
    if (cur) storage.bunker.set(cur);
  });
}

function migrateNcPending(): Promise<void> {
  return migrateOne(ncSkSlot, storage.ncPending.legacyClientSk, () => {
    const cur = storage.ncPending.get();
    if (cur) storage.ncPending.set(cur);
  });
}

let ready: Promise<void> | null = null;
/** Resolves once this page load's migration and first reads have settled. */
export function bunkerKeysReady(): Promise<void> {
  if (ready) return ready;
  if (typeof window === 'undefined') return Promise.resolve();
  ready = Promise.all([
    migrateBunker().then(() => (storage.bunker.get() && bunkerSkSlot.peek() === null ? bunkerSkSlot.load() : null)),
    // PRELOADED, not read on demand: `nostrConnectUri()` is synchronous because
    // the header's Clave row needs the URI inside the click. A pairing a reload
    // interrupted must find its key in memory by then, or it mints a new one
    // and Clave lists a second connection for one device.
    migrateNcPending().then(() => (storage.ncPending.get() && ncSkSlot.peek() === null ? ncSkSlot.load() : null)),
  ]).then(() => {}, () => {});
  return ready;
}

if (typeof window !== 'undefined') void bunkerKeysReady();

/** The live session's client key: `value`, `absent` (nothing stored — the
 *  pairing is unusable), or `error` (a read that failed; keep the session). */
export async function readBunkerClientSk(): Promise<{ kind: 'value'; sk: string } | { kind: 'absent' } | { kind: 'error' }> {
  await bunkerKeysReady();
  let v = bunkerSkSlot.peek();
  if (v === null) {
    const st = await bunkerSkSlot.load(true);
    v = bunkerSkSlot.peek();
    if (v === null) return st === 'error' ? { kind: 'error' } : { kind: 'absent' };
  }
  return HEX64.test(v) ? { kind: 'value', sk: v } : { kind: 'absent' };
}

/** Persist a bunker session: the URI in localStorage, the client key sealed. */
export function saveBunkerSession(uri: string, clientSkHex: string): void {
  storage.bunker.set({ uri });
  void bunkerSkSlot.set(clientSkHex);
}

export function clearBunkerSession(): void {
  storage.bunker.clear();
  void bunkerSkSlot.clear();
}

/** The pending pairing's client key, when this tab holds it (preloaded at
 *  module load). Null when none is stored or it is not read yet. */
export function pendingClientSk(): string | null {
  const v = ncSkSlot.peek();
  return v && HEX64.test(v) ? v : null;
}

/** Persist the pending pairing. `clientSkHex` only when the key is new. */
export function savePendingPairing(v: { uri: string; ts: number; parked?: true }, clientSkHex?: string): void {
  storage.ncPending.set(v);
  if (clientSkHex !== undefined) void ncSkSlot.set(clientSkHex);
}

export function clearPendingPairing(): void {
  storage.ncPending.clear();
  void ncSkSlot.clear();
}
