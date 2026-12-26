'use client';

// Key at rest for the local signer.
//
// Wisp (the Android client this flow is ported from) leans on Android Keystore
// via EncryptedSharedPreferences. The browser has no Keystore, and plaintext
// localStorage is the weakest option available — anything that can read storage
// walks away with the identity forever.
//
// The strongest primitive the web offers without prompting the user on every
// load is a non-extractable CryptoKey: `crypto.subtle.generateKey` with
// `extractable: false` returns a handle whose raw bytes are never exposed to
// JS. IndexedDB persists that handle via structured clone (localStorage can't —
// it's strings only, which is the other reason the key can't live there). The
// nsec is AES-GCM encrypted under it; ciphertext and IV sit in the same store.
//
// Be precise about what this buys, because the obvious reading is too
// generous. `extractable: false` is enforced by the browser's WebCrypto layer,
// NOT by the bytes on disk: structured-cloning a CryptoKey into IndexedDB
// serializes the raw AES key material into the record, with extractability as
// a sibling flag. So an attacker holding the profile directory can parse the
// store, read the key bytes and the IV/ciphertext next to them, and decrypt
// offline. A dumped profile or a stolen device backup is NOT covered.
//
// What IS covered: there is no plaintext key sitting in localStorage for a
// scrape to pick up, and same-origin script cannot call exportKey or wrapKey
// on the handle. That is ALL `extractable: false` buys — MDN: the property
// "indicates whether or not the key may be extracted using
// SubtleCrypto.exportKey() or SubtleCrypto.wrapKey()", and it says nothing
// about USING the key.
//
// What is NOT covered: script executing on this origin. It can open
// `bmb-keys` itself, read the handle and `{ iv, ct }`, call
// crypto.subtle.decrypt with that handle, and keep the nsec — and with it the
// Spark wallet derived from it (lib/v4v/spark-derive.ts) and every backup the
// key can decrypt. Walking off with the key forever is open to it, not only
// using it while the tab is open. No change to the wrap key's usages can close
// that: any key the app can decrypt with, injected script can decrypt with too.
// Only a secret the user types each session (NIP-49 style) would. So the
// defence is keeping script off the origin (a script-src CSP), and for anyone
// holding a real balance, a NIP-07 extension or a NIP-46 bunker, which keeps
// the key off this origin entirely. `e2e:keyatrest` measures this store;
// docs/feeds.md says the same of the guest playlist key, and
// `e2e:guestplaylist` measures it there.
//
// signer.ts still publishes a plain API object rather than the LocalSigner
// instance: an instance would expose the raw key as window.nostr.sk, handing
// it to any script that merely reads window.nostr (Google's GIS script among
// them) without that script knowing this store exists. That narrows who gets
// the key for free; it does not stop a script written against this app.

// THE SAME STORE AND THE SAME WRAP KEY ALSO HOLD THE WALLET SECRETS (security
// review 2026-12-15, after Fountain's NWC leak; Chad: "Fix"). The NWC
// connection string (`nwc-uri`), the NIP-46 bunker's client key (`bunker-sk`)
// and the client key of a nostrconnect pairing being waited on (`nc-sk`) sat in
// plaintext localStorage, where a generic scrape (the Primal worm's shape)
// takes them. They are sealed here as the nsec is, with the same limits: a
// script written against this app can still decrypt them. Each one is bound to
// its record id (AES-GCM additional data), so a ciphertext cannot be moved
// from one record to another. `lib/sealed-slot.ts` is the synchronous cache in
// front of them, and `npm run check:sealedstore` pins both files.

const DB_NAME = 'bmb-keys';
// NEVER BUMP THIS. A tab still running an older build opens the database at
// version 1, and a newer version on disk makes that open throw `VersionError`:
// its `getKey()` reads null and a local-key user is signed out. New records
// are new ids in the same store, which needs no upgrade.
const DB_VERSION = 1;
const STORE = 'keys';
const WRAP_KEY_ID = 'wrap';
const PAYLOAD_ID = 'nsec';
/** Only inside one transaction of `readWrapKey`, which deletes it again. */
const TEST_KEY_ID = 'test';
/** An open that never answers must not hold the queue (and the lock) forever. */
const OPEN_TIMEOUT_MS = 5_000;
/** One whole operation, the same reason. */
const OP_TIMEOUT_MS = 10_000;

/** The wallet secrets this store seals beside the nsec. */
export type SealedId = 'nwc-uri' | 'bunker-sk' | 'nc-sk';
const SEALED_IDS: readonly SealedId[] = ['nwc-uri', 'bunker-sk', 'nc-sk'];

/**
 * What a read found, and **the four answers are four because callers must act
 * differently on each.** `absent` is a PROOF that nothing is stored. `error`
 * is a read that failed (no IndexedDB, an open that timed out, a transaction
 * that threw, a key that a locked phone does not open): the value may well be
 * there, so a caller must never treat it as absent, or a sign-out or a dropped
 * wallet follows from a slow disk. `unreadable` is a record that is there and
 * can never be decrypted (its wrap key is gone, or the bytes do not
 * authenticate): as final as absent. `proven` below says what makes the two
 * final answers a proof.
 */
export type SealedRead =
  | { kind: 'value'; value: string }
  | { kind: 'absent' }
  | { kind: 'unreadable' }
  | { kind: 'error' };

// Fallback for private-mode / storage-partitioned browsers where IndexedDB
// throws or is absent. Session-only and deliberately so — silently downgrading
// to a persistent plaintext copy would defeat the entire point of this module.
let memoryOnlyKey: string | null = null;

/** True when the key is only held in memory — the user will have to sign in
 *  again after a reload. Surfaced as a soft warning, mirroring
 *  `nwcIsEphemeral()`. */
export function isKeyEphemeral(): boolean {
  return memoryOnlyKey !== null;
}

/** Can this browser keep a sealed value at all? `crypto.subtle` is missing in
 *  an insecure context (`http://<LAN-IP>`), IndexedDB in some private modes. */
export function sealedStoreAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && !!crypto.subtle;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new Error('IndexedDB open timed out'));
    }, OPEN_TIMEOUT_MS);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      // Answered after the timeout gave up on it: nobody will close it otherwise.
      if (settled) { try { req.result.close(); } catch { /* ignore */ } return; }
      settled = true;
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
  });
}

function idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('put'));
    tx.onabort = () => reject(tx.error ?? new Error('put'));
  });
}

/**
 * Delete `key`, then the wrap key too when nothing else is left under it — in
 * ONE transaction, so the check sees the delete and no other write can land
 * between them. The wrap key used to be deleted with the nsec on every
 * sign-out; now a wallet secret can outlive the nsec (a connection made while
 * signed out), and deleting its key would make it unreadable for good. When
 * the store is empty the key still goes, as before.
 */
function idbDeleteAndPrune(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.delete(key);
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      const left = (keys.result as IDBValidKey[]).filter((k) => k !== WRAP_KEY_ID);
      if (left.length === 0) store.delete(WRAP_KEY_ID);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('delete'));
    tx.onabort = () => reject(tx.error ?? new Error('delete'));
  });
}

/** `extractable: false` is the whole point — do not relax it for "debuggability". */
const newWrapKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/**
 * The stored wrap key, or `fresh` when there is none — decided inside ONE
 * read-write transaction. The old get-then-put spanned an await: on the first
 * load after this change three migrations and a sign-in can each find no key,
 * each mint one, and the last put orphans every ciphertext the others wrote.
 *
 * A `null` is a key that is there and did not open (`readWrapKey`). It is
 * replaced only when `replaceDead` says that it was proven dead: a new key over a
 * good one loses every sealed secret on this device.
 */
function wrapKeyOrPut(db: IDBDatabase, fresh: CryptoKey, replaceDead: boolean): Promise<CryptoKey> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let winner: CryptoKey | null = null;
    const get = store.get(WRAP_KEY_ID);
    get.onsuccess = () => {
      if (get.result) winner = get.result as CryptoKey;
      else if (get.result === undefined || replaceDead) store.put(fresh, WRAP_KEY_ID);
      else tx.abort();
    };
    tx.oncomplete = () => resolve(winner ?? fresh);
    tx.onerror = () => reject(tx.error ?? new Error('wrap key'));
    tx.onabort = () => reject(tx.error ?? new Error('wrap key'));
  });
}

/** Load the existing wrap key, or mint one. Throws when the key is there and does
 *  not open now: the caller then keeps the value in memory and says so. */
async function getOrCreateWrapKey(db: IDBDatabase): Promise<CryptoKey> {
  let existing = await readWrapKey(db);
  // Two looks on a page that a person sees, as `proven` does for a read: the put
  // below cannot be taken back, and it loses every value sealed under the old key.
  if (existing === 'dead' && pageSeen()) {
    await secondLook();
    existing = await readWrapKey(db);
  }
  if (typeof existing === 'object') return existing;
  if (existing === 'locked') throw new Error('The key store of this device is locked');
  return wrapKeyOrPut(db, await newWrapKey(), existing === 'dead' && pageSeen());
}

/**
 * The wrap key, for a read. `missing`: there is none. `dead`: it is there and will
 * never open again. `locked`: it does not open NOW, which says nothing about it.
 *
 * WHY `locked` EXISTS (issue #1077, 2026-12-26). WebKit stores a CryptoKey wrapped
 * under a master key that it keeps in the Keychain, and iOS opens a Keychain item
 * of that kind only while the phone is unlocked. iOS also loads an installed web
 * app in the background, on a locked phone. IndexedDB then answers `null` for the
 * wrap key, with no error (a record that does not exist answers `undefined`).
 * Read as "the key is gone", one such load signed the person out for good.
 *
 * A `null` can also be final: a phone restored from a backup can have a new master
 * key. The two are told apart by a test: store a new key, read it back, and look
 * at ours between two such reads. A browser that opens the new key and not ours
 * can open keys now, so ours is dead. One transaction: nothing of it stays.
 */
type WrapKey = CryptoKey | 'missing' | 'dead' | 'locked';
async function readWrapKey(db: IDBDatabase): Promise<WrapKey> {
  const got = await idbGet<CryptoKey | null>(db, WRAP_KEY_ID);
  if (got) return got;
  if (got === undefined) return 'missing';
  try {
    const fresh = await newWrapKey();
    return await new Promise<WrapKey>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.put(fresh, TEST_KEY_ID);
      const before = store.get(TEST_KEY_ID);
      const ours = store.get(WRAP_KEY_ID);
      const after = store.get(TEST_KEY_ID);
      store.delete(TEST_KEY_ID);
      tx.oncomplete = () => {
        if (ours.result) resolve(ours.result as CryptoKey);
        else if (ours.result === undefined) resolve('missing');
        else resolve(before.result && after.result ? 'dead' : 'locked');
      };
      tx.onerror = () => reject(tx.error ?? new Error('key test'));
      tx.onabort = () => reject(tx.error ?? new Error('key test'));
    });
  } catch {
    return 'locked'; // the browser could not store the test key either
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Every operation on this store runs one at a time, in call order: in this tab
 * by a promise chain, and across tabs by a Web Lock where the browser has one
 * (`navigator.locks` is secure-context only). The ORDER is the point. A
 * synchronous caller clears one wallet and saves the next in one tick (a
 * sign-out stash, then a same-tab sign-in); if those two writes could land out
 * of order, the late delete would erase the new wallet. A read queued after a
 * write sees it.
 */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = (): Promise<T> => {
    const locks = typeof navigator !== 'undefined'
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
    const timed = () => withTimeout(fn(), OP_TIMEOUT_MS);
    return locks?.request ? (locks.request(DB_NAME, timed) as Promise<T>) : timed();
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

const sealedAad = (id: SealedId) => new TextEncoder().encode(`bmb-keys:${id}:v1`);

type Payload = { iv: Uint8Array<ArrayBuffer>; ct: ArrayBuffer };
const isPayload = (v: unknown): v is Payload =>
  !!v && typeof v === 'object'
  && (v as Payload).iv instanceof Uint8Array
  && (v as Payload).ct instanceof ArrayBuffer;

/**
 * Seal `value` under the wrap key as record `id`. Resolves true once it is on
 * disk, false when this browser cannot keep it (the caller holds it in memory
 * and says so). Never throws.
 */
export function sealPut(id: SealedId, value: string): Promise<boolean> {
  if (!SEALED_IDS.includes(id) || !sealedStoreAvailable()) return Promise.resolve(false);
  return serial(async () => {
    const db = await openDb();
    try {
      const key = await getOrCreateWrapKey(db);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: sealedAad(id) },
        key,
        new TextEncoder().encode(value),
      );
      await idbPut(db, id, { iv, ct });
      return true;
    } finally {
      db.close();
    }
  }).catch(() => false);
}

/** One read of one record. `additionalData`: what binds it to its id (the nsec has none). */
function readOnce(id: SealedId | typeof PAYLOAD_ID, additionalData?: Uint8Array<ArrayBuffer>): Promise<SealedRead> {
  return serial(async (): Promise<SealedRead> => {
    const db = await openDb();
    let key: WrapKey;
    let payload: unknown;
    try {
      key = await readWrapKey(db);
      payload = await idbGet<unknown>(db, id);
    } finally {
      db.close();
    }
    if (payload === undefined) return { kind: 'absent' };
    // A record that did not deserialize (`null`), or a key that does not open now.
    if (payload === null || key === 'locked') return { kind: 'error' };
    if (typeof key === 'string' || !isPayload(payload)) return { kind: 'unreadable' };
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: payload.iv, ...(additionalData ? { additionalData } : {}) },
        key,
        payload.ct,
      );
      return { kind: 'value', value: new TextDecoder().decode(plain) };
    } catch {
      return { kind: 'unreadable' };
    }
  }).catch((): SealedRead => ({ kind: 'error' }));
}

/** Does a person see this page now? True where there is no document (the checks). */
export const pageSeen = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible';

/** Call `cb` each time the person comes back to this page. Returns its remover.
 *  Three events, because iOS does not send each of them on every return. */
export function onPageSeen(cb: () => void): () => void {
  // Both: the scripts that load this module in Node have a `window` of their own and no `document`.
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  const on = () => { if (pageSeen()) cb(); };
  document.addEventListener('visibilitychange', on);
  window.addEventListener('focus', on);
  window.addEventListener('pageshow', on);
  return () => {
    document.removeEventListener('visibilitychange', on);
    window.removeEventListener('focus', on);
    window.removeEventListener('pageshow', on);
  };
}

const SECOND_LOOK_MS = 500;
const secondLook = () => new Promise<void>((r) => setTimeout(r, SECOND_LOOK_MS));

/**
 * "GONE" COUNTS ONLY WHEN IT IS PROVEN: two reads with a pause between them, both
 * on a page that a person sees. A sign-in and a wallet connection end on this
 * answer, so one read that finds nothing is an `error` (the caller keeps
 * everything and reads again), and so is every such read on a hidden page: iOS
 * loads the app there with a locked phone, and nobody would see what it decided.
 */
async function proven(read: () => Promise<SealedRead>): Promise<SealedRead> {
  const final = (r: SealedRead) => r.kind === 'absent' || r.kind === 'unreadable';
  const first = await read();
  if (!final(first)) return first;
  if (!pageSeen()) return { kind: 'error' };
  await secondLook();
  const second = await read();
  return final(second) && !pageSeen() ? { kind: 'error' } : second;
}

/** Read and decrypt record `id`. See `SealedRead` for what each answer means. Never throws. */
export function sealRead(id: SealedId): Promise<SealedRead> {
  if (!SEALED_IDS.includes(id) || !sealedStoreAvailable()) return Promise.resolve({ kind: 'error' });
  return proven(() => readOnce(id, sealedAad(id)));
}

/** Delete record `id` (and the wrap key, when nothing else is left). Resolves
 *  false when the delete could not be made. Never throws. */
export function sealDelete(id: SealedId): Promise<boolean> {
  if (!SEALED_IDS.includes(id) || typeof indexedDB === 'undefined') return Promise.resolve(false);
  return serial(async () => {
    const db = await openDb();
    try {
      await idbDeleteAndPrune(db, id);
      return true;
    } finally {
      db.close();
    }
  }).catch(() => false);
}

/**
 * Persist the hex secret key, encrypted under the origin's non-extractable
 * wrap key. Falls back to memory-only when IndexedDB isn't usable; callers can
 * check `isKeyEphemeral()` to warn the user.
 */
export async function putKey(skHex: string): Promise<void> {
  memoryOnlyKey = skHex;
  try {
    await serial(async () => {
      const db = await openDb();
      try {
        const key = await getOrCreateWrapKey(db);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv },
          key,
          new TextEncoder().encode(skHex),
        );
        await idbPut(db, PAYLOAD_ID, { iv, ct });
      } finally {
        db.close();
      }
    });
    // Persisted successfully — drop the memory copy's "ephemeral" meaning so
    // the UI doesn't warn. The signer holds its own copy of the key.
    memoryOnlyKey = null;
  } catch {
    // Keep memoryOnlyKey set: this session still works, the next one won't.
  }
}

/** Decrypt the hex secret key, with the same four answers as `sealRead`. A caller
 *  that ends a session on "no key" reads this one, never `getKey`. */
export async function readKey(): Promise<SealedRead> {
  if (memoryOnlyKey) return { kind: 'value', value: memoryOnlyKey };
  // Where nothing can be sealed, a key that is not in memory was never on disk.
  if (!sealedStoreAvailable()) return { kind: pageSeen() ? 'absent' : 'error' };
  return proven(() => readOnce(PAYLOAD_ID));
}

/** The hex secret key, or null when there is none OR it cannot be read now. */
export async function getKey(): Promise<string | null> {
  const r = await readKey();
  return r.kind === 'value' ? r.value : null;
}

/** Drop the ciphertext on sign-out, and the wrap key with it when nothing else
 *  is sealed under it. A wallet connection made while signed out can outlive
 *  the key, and deleting its wrap key would make it unreadable for good — so
 *  the key goes only with the last record, as it used to go with the nsec. */
export async function clearKey(): Promise<void> {
  memoryOnlyKey = null;
  try {
    await serial(async () => {
      const db = await openDb();
      try {
        await idbDeleteAndPrune(db, PAYLOAD_ID);
      } finally {
        db.close();
      }
    });
  } catch {
    /* nothing persisted, or storage is gone — either way there's nothing to clear */
  }
}
