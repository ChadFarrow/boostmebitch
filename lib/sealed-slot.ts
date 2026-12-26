// A SYNCHRONOUS CACHE IN FRONT OF ONE SEALED RECORD of `bmb-keys`
// (`lib/nostr/local-key-store.ts`): the NWC connection string, a bunker's
// client key, or a pending nostrconnect pairing's client key.
//
// Why a cache at all. Those three values used to be plaintext localStorage,
// and localStorage is synchronous, so about sixty call sites read them inside
// a render, a click handler or a sync helper. IndexedDB and WebCrypto answer
// only asynchronously. So the value is read ONCE per page load (`load`), kept
// in memory, and every later read is `peek()`. A write updates memory at once
// and persists in the background, in call order (the store serialises them).
//
// THE FOUR STATES, and why `error` is not `absent`. `absent` proves nothing is
// stored; `error` is a read that failed, and the value may well be there. A
// caller that read `error` as "nothing stored" would sign a bunker user out or
// drop their wallet because a disk was slow. `unreadable` (a record whose wrap
// key is gone) reads back as `absent`: it can never be used again (`isDead` tells
// the two apart, for the log). The store gives either answer only when it is
// proven (`proven`, local-key-store.ts), so a caller may act on `absent`.
//
// A WRITE BEATS A LOAD THAT STARTED BEFORE IT. A sign-in that saves a new key
// while the page-load read is still in flight must not have that read land
// afterwards and put the old value back (`gen`).
//
// Import-free at runtime (one type-only import), so `check:sealedstore` loads
// it under plain Node with a fake store.
import type { SealedRead } from './nostr/local-key-store';

export interface SealApi {
  put(value: string): Promise<boolean>;
  read(): Promise<SealedRead>;
  remove(): Promise<boolean>;
}

export type SlotState = 'idle' | 'loading' | 'value' | 'absent' | 'error';

export interface SealedSlot {
  /** The value, when the last load or write left one in memory. */
  peek(): string | null;
  state(): SlotState;
  /** The last load found a record that can never be opened again. */
  isDead(): boolean;
  /** Read the record into memory. Joins a load in flight unless `force`. */
  load(force?: boolean): Promise<SlotState>;
  /** Hold `value` now and persist it. Resolves whether it reached disk. */
  set(value: string): Promise<boolean>;
  /** Forget the value now and delete the record. */
  clear(): Promise<boolean>;
  /** Hold `value` in memory WITHOUT writing it: a value that lives elsewhere
   *  on disk (a legacy plain copy in a browser that cannot seal). */
  hold(value: string): void;
  /** True when the last write did not reach disk: gone after a reload. */
  isEphemeral(): boolean;
  /**
   * Seal a value found in a legacy plaintext place, then read it back and
   * compare. Resolves true only when the sealed copy is proven (or a newer
   * write in this tab has replaced it), so the caller may delete the plain
   * copy. On false the plain copy must stay: the user must not lose a wallet
   * or a pairing to a migration that did not land.
   */
  adopt(value: string): Promise<boolean>;
  /** Called after a load or a write changes what `peek()` returns. */
  subscribe(cb: () => void): () => void;
}

export function createSealedSlot(api: SealApi): SealedSlot {
  let value: string | null = null;
  let st: SlotState = 'idle';
  let gen = 0;
  let ephemeral = false;
  let dead = false;
  let inflight: Promise<SlotState> | null = null;
  const listeners = new Set<() => void>();
  const emit = () => { for (const cb of [...listeners]) { try { cb(); } catch { /* a listener's fault is its own */ } } };

  function load(force = false): Promise<SlotState> {
    if (inflight && !force) return inflight;
    const startedAt = gen;
    const before = value;
    const beforeState = st;
    if (st === 'idle') st = 'loading';
    const p = api.read().then((r): SlotState => {
      // A write in this tab after the read started is newer than anything the
      // read can say.
      if (gen !== startedAt) return st;
      dead = r.kind === 'unreadable';
      if (r.kind === 'value') { value = r.value; st = 'value'; }
      else if (r.kind === 'error') {
        // Keep a value this tab already holds; a failed re-read says nothing new.
        st = value !== null ? 'value' : 'error';
      } else { value = null; st = 'absent'; }
      if (value !== before || st !== beforeState) emit();
      return st;
    }, (): SlotState => {
      if (gen === startedAt && value === null) st = 'error';
      return st;
    });
    inflight = p;
    void p.finally(() => { if (inflight === p) inflight = null; });
    return p;
  }

  async function set(v: string): Promise<boolean> {
    gen++;
    const changed = value !== v || st !== 'value';
    value = v;
    st = 'value';
    if (changed) emit();
    const mine = gen;
    const ok = await api.put(v);
    // Only the newest write may say whether "the value" persisted.
    if (gen === mine) ephemeral = !ok;
    return ok;
  }

  async function clear(): Promise<boolean> {
    gen++;
    const changed = value !== null || st !== 'absent';
    value = null;
    st = 'absent';
    ephemeral = false;
    if (changed) emit();
    return api.remove();
  }

  function hold(v: string): void {
    gen++;
    const changed = value !== v || st !== 'value';
    value = v;
    st = 'value';
    ephemeral = false;
    if (changed) emit();
  }

  async function adopt(v: string): Promise<boolean> {
    const ok = await set(v);
    const mine = gen;
    if (!ok) return false;
    const r = await api.read();
    // Superseded by a newer write or clear in this tab: that one owns the
    // record now, and the plain copy is older than both.
    if (gen !== mine) return true;
    return r.kind === 'value' && r.value === v;
  }

  return {
    peek: () => value,
    state: () => st,
    isDead: () => dead,
    load,
    set,
    clear,
    hold,
    isEphemeral: () => ephemeral,
    adopt,
    subscribe(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
  };
}

/**
 * Move one value an earlier build left in plaintext into its sealed slot.
 *
 * - `none`: nothing in the legacy place.
 * - `held`: this browser cannot seal (no IndexedDB; no WebCrypto over
 *   `http://<LAN-IP>`). The plain copy STAYS on disk and is used from memory,
 *   as before — the user must not have to reconnect or pair again.
 * - `moved`: sealed, read back, equal — and only then the plain copy dropped.
 * - `kept`: the seal did not land or did not read back, or an older build
 *   wrote a new plain value meanwhile. The plain copy stays for the next load.
 *
 * A legacy value always wins over a sealed one: only an older build writes
 * the plain place, so it is the newer of the two.
 */
export async function migrateLegacySecret(opts: {
  slot: SealedSlot;
  legacy: () => string | null;
  dropLegacy: () => void;
  canSeal: boolean;
}): Promise<'none' | 'held' | 'moved' | 'kept'> {
  const v = opts.legacy();
  if (!v) return 'none';
  if (!opts.canSeal) { opts.slot.hold(v); return 'held'; }
  const proven = await opts.slot.adopt(v);
  if (proven && opts.legacy() === v) { opts.dropLegacy(); return 'moved'; }
  return 'kept';
}

/**
 * What the page-load read means for a connection whose synchronous id says it
 * is connected (`bmb:nwc_id`). `keep`: the string is there, or the read FAILED
 * (it may be there — never disconnect on a slow disk). `drop`: proven absent,
 * or the sealed string is another wallet's (a write that never landed after a
 * swap): nothing left can pay, so the connection goes, and a `stale` string
 * with it.
 *
 * `canSeal` false (no IndexedDB; no WebCrypto over `http://<LAN-IP>`): there is
 * no sealed copy for a later read to find, so an id with no string in this
 * tab's memory points at nothing. Kept, it reads as a connected wallet that
 * cannot pay, and it blocks the restore from the Nostr backup for good.
 */
export function sealedIdVerdict(
  state: SlotState,
  valueMatchesId: boolean | null,
  canSeal = true,
): 'keep' | 'drop' | 'drop-stale' {
  if (state === 'absent') return 'drop';
  if (state === 'value' && valueMatchesId === false) return 'drop-stale';
  if (state === 'error' && !canSeal) return 'drop';
  return 'keep';
}
