// Pins the sealed wallet secrets: lib/nostr/local-key-store.ts (the `bmb-keys`
// IndexedDB store that seals the nsec, the NWC connection string and the NIP-46
// client keys under one non-extractable AES-GCM key) and lib/sealed-slot.ts (the
// synchronous cache in front of each record, and the migration out of the old
// plaintext localStorage keys). Security review 2026-12-15, M1 + M2.
//
// Usage:
//   npm run check:sealedstore
//
// WHAT BREAKS SILENTLY HERE. None of these faults throws, and each one costs a
// user a wallet, a signer session, or the secret itself:
//   - a READ that failed read as "nothing stored": the page-load restore then
//     signs a bunker user out, or drops a wallet, because a disk was slow;
//   - two tabs (or three migrations and a sign-in) each minting a wrap key: the
//     last put orphans every ciphertext the others wrote, for good;
//   - a sign-out deleting the wrap key while a wallet string is still sealed
//     under it (a connection made while signed out);
//   - writes landing out of order (clear, then save, in one tick);
//   - a page-load read landing AFTER a newer write and putting the old value back;
//   - the migration deleting the plaintext copy before the sealed copy is
//     proven, so a failed write loses the wallet;
//   - the secret, or the plaintext, written anywhere on disk in the clear.
//
// The modules are loaded for real under Node (`--experimental-strip-types`),
// with a fake IndexedDB that structured-clones every value (Node clones a
// CryptoKey) and answers every request asynchronously, in order. Two module
// instances on one fake database are two tabs. The browser run, with the real
// IndexedDB and the real migration of `bmb:nwc_uri` and `bmb:bunker`, is
// scripts/e2e-sealed-secrets.mjs.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let failed = 0;
const fail = (m) => { console.error('  ✗ ' + m); failed++; };
const ok = (m) => console.log('  ok   ' + m);
const check = (name, cond) => (cond ? ok(name) : fail(name));

// ── the fake IndexedDB ──────────────────────────────────────────────────────
function fakeIdb() {
  // `master`: the key WebKit wraps every stored CryptoKey under. On iOS it is in the
  // Keychain, which a locked phone does not open. `locked: true` is that phone; `locked: n`
  // is one that is locked for the next n reads of a key. `master: 2` is a phone whose
  // master key is a new one (a restored phone), so the old records never open again.
  const db = { records: new Map(), wrappedBy: new Map(), chain: Promise.resolve(), opts: { failOpen: false, failGet: false, failPut: false, slowGet: 0, locked: false, master: 1, emptyGets: 0, wrapShut: 0 } };
  const later = (fn, ms = 0) => setTimeout(fn, ms);
  const clone = (v) => structuredClone(v);
  const api = {
    open() {
      const req = {};
      later(() => {
        if (db.opts.failOpen) { req.error = new Error('open'); req.onerror?.(); return; }
        const handle = {
          objectStoreNames: { contains: () => true },
          createObjectStore() {},
          close() {},
          transaction(_name, mode) {
            // As real IndexedDB does: transactions on one store run one after
            // another in the order they were created, and the requests of one
            // transaction run in the order they were made. Without this the
            // fake races where a browser cannot, and the two-tab test below
            // would blame the code for the fake.
            const tx = {};
            const prev = db.chain;
            let finished;
            db.chain = new Promise((r) => { finished = r; });
            let seq = prev;
            let pending = 0;
            let aborted = false;
            const settle = () => { if (--pending === 0 && !aborted) later(() => { if (!pending && !aborted) { finished(); tx.oncomplete?.(); } }); };
            // A transaction with no request completes by itself, as a real one does (a `put`
            // that throws at once leaves one). Without this the next one waits for ever.
            later(() => { if (!seqStarted) finished(); });
            let seqStarted = false;
            tx.abort = () => { if (aborted) return; aborted = true; finished(); later(() => tx.onabort?.()); };
            const request = (fn, ms = 0) => {
              const r = {};
              pending++; seqStarted = true;
              seq = seq.then(() => new Promise((done) => later(() => {
                if (aborted) { done(); return; }
                try { r.result = fn(); } catch (e) {
                  aborted = true; finished(); r.error = e; r.onerror?.(); tx.error = e; tx.onerror?.(); tx.onabort?.(); done(); return;
                }
                // As real IndexedDB does: an exception in the handler aborts the transaction.
                try { r.onsuccess?.(); } catch (e) {
                  aborted = true; finished(); tx.error = e; tx.onabort?.(); done(); return;
                }
                settle();
                done();
              }, ms)));
              return r;
            };
            tx.objectStore = () => ({
              get: (key) => request(() => {
                if (db.opts.failGet) throw new Error('get');
                if (db.opts.emptyGets > 0) { db.opts.emptyGets--; return undefined; }
                if (!db.records.has(key)) return undefined;
                const v = db.records.get(key);
                if (key === 'wrap' && db.opts.wrapShut > 0) { db.opts.wrapShut--; return null; }
                if (v instanceof CryptoKey) {
                  // WebKit: a record it cannot deserialize reads as `null`, with no error.
                  if (typeof db.opts.locked === 'number' && db.opts.locked > 0) { db.opts.locked--; return null; }
                  if (db.opts.locked === true || db.wrappedBy.get(key) !== db.opts.master) return null;
                }
                return clone(v);
              }, db.opts.slowGet),
              put: (value, key) => {
                if (mode !== 'readwrite') throw new Error('read-only transaction');
                // WebKit: with no master key the clone of a CryptoKey fails, at once.
                if (value instanceof CryptoKey && db.opts.locked === true) throw new DOMException('locked', 'DataCloneError');
                return request(() => {
                  if (db.opts.failPut) throw new Error('put');
                  db.records.set(key, clone(value));
                  if (value instanceof CryptoKey) db.wrappedBy.set(key, db.opts.master);
                });
              },
              delete: (key) => {
                if (mode !== 'readwrite') throw new Error('read-only transaction');
                return request(() => { db.records.delete(key); });
              },
              getAllKeys: () => request(() => [...db.records.keys()]),
            });
            return tx;
          },
        };
        req.result = handle;
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { state: db, indexedDB: api };
}

const root = process.cwd();
const storeUrl = pathToFileURL(join(root, 'lib/nostr/local-key-store.ts')).href;
const slotUrl = pathToFileURL(join(root, 'lib/sealed-slot.ts')).href;
let n = 0;
/** A fresh module instance: a reload, or a second tab on the same database. */
const loadStore = () => import(`${storeUrl}?v=${++n}`);
const slotMod = await import(slotUrl);

const enc = new TextEncoder();
const bytesOf = (v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof Uint8Array ? v : null);
/** Is `secret` anywhere in the database, in plain text or as UTF-8 bytes? */
function diskHas(dbState, secret) {
  const needle = Buffer.from(enc.encode(secret));
  for (const v of dbState.records.values()) {
    if (v && typeof v === 'object') {
      for (const f of Object.values(v)) {
        const b = bytesOf(f);
        if (b && Buffer.from(b).includes(needle)) return true;
        if (typeof f === 'string' && f.includes(secret)) return true;
      }
    }
    if (typeof v === 'string' && v.includes(secret)) return true;
  }
  return false;
}

const NWC = 'nostr+walletconnect://' + 'ab'.repeat(32) + '?relay=wss%3A%2F%2Frelay.example&secret=' + 'cd'.repeat(32);
const SK = 'ef'.repeat(32);

// ── 1. no IndexedDB: nothing persists, and a read is an ERROR, not "absent" ──
console.log('\nno IndexedDB');
{
  delete globalThis.indexedDB;
  const k = await loadStore();
  check('sealedStoreAvailable() is false', k.sealedStoreAvailable() === false);
  check('sealPut resolves false (the caller holds it in memory and says so)', (await k.sealPut('nwc-uri', NWC)) === false);
  check('sealRead answers error, never absent', (await k.sealRead('nwc-uri')).kind === 'error');
}

// ── 2. round trip, and nothing on disk in the clear ─────────────────────────
console.log('\nround trip');
{
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  check('a missing record reads as absent', (await k.sealRead('nwc-uri')).kind === 'absent');
  check('sealPut resolves true', (await k.sealPut('nwc-uri', NWC)) === true);
  const r = await k.sealRead('nwc-uri');
  check('sealRead returns the string', r.kind === 'value' && r.value === NWC);
  check('the string is not on disk in the clear (any field, any record)', !diskHas(f.state, NWC) && !diskHas(f.state, 'cd'.repeat(32)));
  check('the wrap key on disk is a non-extractable CryptoKey', f.state.records.get('wrap') instanceof CryptoKey && f.state.records.get('wrap').extractable === false);
  // A reload: a new module instance on the same database.
  const k2 = await loadStore();
  const r2 = await k2.sealRead('nwc-uri');
  check('a reload reads the same string', r2.kind === 'value' && r2.value === NWC);
  // Each record is bound to its id: a ciphertext moved to another record does not decrypt.
  f.state.records.set('bunker-sk', structuredClone(f.state.records.get('nwc-uri')));
  check('a ciphertext copied to another record id is unreadable, not that record', (await k2.sealRead('bunker-sk')).kind === 'unreadable');
  f.state.records.delete('bunker-sk');
  check('an id outside the three is refused', (await k2.sealPut('wrap', 'x')) === false && (await k2.sealPut('nsec', 'x')) === false);
}

// ── 3. a failed read is an error, never absent ──────────────────────────────
console.log('\na read that fails');
{
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  await k.sealPut('bunker-sk', SK);
  f.state.opts.failGet = true;
  check('a get that throws reads as error (the key may be there)', (await k.sealRead('bunker-sk')).kind === 'error');
  f.state.opts.failGet = false;
  f.state.opts.failOpen = true;
  check('an open that fails reads as error', (await k.sealRead('bunker-sk')).kind === 'error');
  f.state.opts.failOpen = false;
  const r = await k.sealRead('bunker-sk');
  check('…and the key is still there once the disk answers', r.kind === 'value' && r.value === SK);
  // A wrap key that is gone makes the record unusable for good.
  f.state.records.delete('wrap');
  check('a record whose wrap key is gone is unreadable (final), not error', (await k.sealRead('bunker-sk')).kind === 'unreadable');
}

// ── 4. two tabs on an empty store each need a wrap key ──────────────────────
console.log('\ntwo tabs mint a wrap key at once');
{
  // Two module instances have two queues. Node 24 has Web Locks, which would
  // serialise them as a browser does — but a tab still on an older build takes
  // no lock, and `navigator.locks` is secure-context only. So the lock is taken
  // away here, and this is the race the single-transaction get-or-put closes:
  // the old get-then-put let both tabs find no key, both mint one, and the
  // second put orphaned the first tab's ciphertext.
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  f.state.opts.slowGet = 5; // both tabs read "no key" before either writes
  const [a, b] = [await loadStore(), await loadStore()];
  const [pa, pb] = await Promise.all([a.sealPut('nwc-uri', NWC), b.sealPut('bunker-sk', SK)]);
  f.state.opts.slowGet = 0;
  if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
  else delete globalThis.navigator;
  check('both writes landed', pa && pb);
  const c = await loadStore();
  const [ra, rb] = [await c.sealRead('nwc-uri'), await c.sealRead('bunker-sk')];
  check('tab A\'s string reads back', ra.kind === 'value' && ra.value === NWC);
  check('tab B\'s key reads back (one wrap key won, and both used it)', rb.kind === 'value' && rb.value === SK);
}

// ── 5. the nsec's sign-out keeps the key while a wallet string needs it ─────
console.log('\nsign-out with a wallet string sealed');
{
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  await k.putKey(SK);
  await k.sealPut('nwc-uri', NWC);
  await k.clearKey();
  check('the nsec is gone', (await k.getKey()) === null && !f.state.records.has('nsec'));
  const r = await k.sealRead('nwc-uri');
  check('the wallet string is still readable (its wrap key was kept)', r.kind === 'value' && r.value === NWC);
  await k.sealDelete('nwc-uri');
  check('deleting the last record deletes the wrap key too', f.state.records.size === 0);

  const f2 = fakeIdb();
  globalThis.indexedDB = f2.indexedDB;
  const k2 = await loadStore();
  await k2.putKey(SK);
  check('the nsec round-trips', (await k2.getKey()) === SK);
  await k2.clearKey();
  check('a sign-out with nothing else sealed deletes the wrap key, as it always did', f2.state.records.size === 0);
}

// ── 6. writes land in call order ────────────────────────────────────────────
console.log('\nwrites issued in one tick land in order');
{
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  const other = NWC.replace('ab', 'ba');
  // A sign-out clears the old wallet and a same-tab sign-in saves the next,
  // synchronously. A late delete must not erase the new one.
  const ops = [k.sealPut('nwc-uri', NWC), k.sealDelete('nwc-uri'), k.sealPut('nwc-uri', other)];
  await Promise.all(ops);
  const r = await k.sealRead('nwc-uri');
  check('put, delete, put → the second value is on disk', r.kind === 'value' && r.value === other);
}

// ── 7. the slot: a write beats a load that started before it ───────────────
console.log('\nthe synchronous slot');
{
  const { createSealedSlot } = slotMod;
  let release;
  const gate = new Promise((r) => { release = r; });
  const api = {
    disk: 'old',
    put: async (v) => { api.disk = v; return true; },
    read: async () => { await gate; return { kind: 'value', value: 'old' }; },
    remove: async () => { api.disk = null; return true; },
  };
  const slot = createSealedSlot(api);
  const loading = slot.load();
  await slot.set('new'); // a sign-in saves while the page-load read is in flight
  release();
  await loading;
  check('the page-load read landing late does not put the old value back', slot.peek() === 'new');

  const errSlot = createSealedSlot({ put: async () => true, read: async () => ({ kind: 'error' }), remove: async () => true });
  check('a load that fails leaves state error, not absent', (await errSlot.load()) === 'error' && errSlot.peek() === null);
  await errSlot.set('held');
  check('a failed RE-read keeps the value this tab holds', (await errSlot.load(true)) === 'value' && errSlot.peek() === 'held');

  const goneSlot = createSealedSlot({ put: async () => true, read: async () => ({ kind: 'unreadable' }), remove: async () => true });
  check('unreadable reads back as absent (final)', (await goneSlot.load()) === 'absent');

  const noDisk = createSealedSlot({ put: async () => false, read: async () => ({ kind: 'error' }), remove: async () => true });
  await noDisk.set('v');
  check('a write that did not land is ephemeral, and still readable this session', noDisk.isEphemeral() && noDisk.peek() === 'v');
}

// ── 8. the migration out of plaintext localStorage ──────────────────────────
console.log('\nmigration from the plaintext keys');
{
  const { createSealedSlot, migrateLegacySecret } = slotMod;
  const run = async (name, { canSeal = true, put = true, readBack = 'same', legacyChangesTo } = {}) => {
    const ls = { v: NWC };
    let disk = null;
    const slot = createSealedSlot({
      put: async (v) => { if (!put) return false; disk = v; return true; },
      read: async () => {
        if (legacyChangesTo) ls.v = legacyChangesTo; // an older build's tab writes meanwhile
        if (readBack === 'error') return { kind: 'error' };
        return disk === null ? { kind: 'absent' } : { kind: 'value', value: readBack === 'same' ? disk : 'garbled' };
      },
      remove: async () => { disk = null; return true; },
    });
    const outcome = await migrateLegacySecret({ slot, legacy: () => ls.v, dropLegacy: () => { ls.v = null; }, canSeal });
    return { outcome, plain: ls.v, held: slot.peek(), disk };
  };
  let r = await run('happy');
  check('moved: sealed, read back, and only then the plain copy dropped', r.outcome === 'moved' && r.plain === null && r.disk === NWC && r.held === NWC);
  r = await run('put fails', { put: false });
  check('a seal that did not land keeps the plain copy (no reconnect)', r.outcome === 'kept' && r.plain === NWC && r.held === NWC);
  r = await run('read back fails', { readBack: 'error' });
  check('a read-back that failed keeps the plain copy', r.outcome === 'kept' && r.plain === NWC);
  r = await run('read back differs', { readBack: 'garbled' });
  check('a read-back that differs keeps the plain copy', r.outcome === 'kept' && r.plain === NWC);
  r = await run('no sealing here', { canSeal: false });
  check('a browser that cannot seal keeps the plain copy and uses it', r.outcome === 'held' && r.plain === NWC && r.held === NWC && r.disk === null);
  r = await run('old tab writes', { legacyChangesTo: 'nostr+walletconnect://other' });
  check('a plain value an older tab wrote meanwhile is not dropped', r.outcome === 'kept' && r.plain === 'nostr+walletconnect://other');
  r = await (async () => {
    const slot = createSealedSlot({ put: async () => true, read: async () => ({ kind: 'absent' }), remove: async () => true });
    return migrateLegacySecret({ slot, legacy: () => null, dropLegacy: () => {}, canSeal: true });
  })();
  check('nothing to migrate is none', r === 'none');

  // And end to end through the real store and a real slot.
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  const ls = { v: NWC };
  const slot = createSealedSlot({ put: (v) => k.sealPut('nwc-uri', v), read: () => k.sealRead('nwc-uri'), remove: () => k.sealDelete('nwc-uri') });
  const out = await migrateLegacySecret({ slot, legacy: () => ls.v, dropLegacy: () => { ls.v = null; }, canSeal: k.sealedStoreAvailable() });
  check('real store: moved, plain dropped, sealed on disk, not in the clear', out === 'moved' && ls.v === null && f.state.records.has('nwc-uri') && !diskHas(f.state, NWC));
}

// ── 9. what a page load does with the synchronous id ────────────────────────
console.log('\nthe id beside a sealed string');
{
  const { sealedIdVerdict } = slotMod;
  check('a string that matches the id keeps the connection', sealedIdVerdict('value', true) === 'keep');
  check('a read that FAILED keeps the connection (never disconnect on a slow disk)', sealedIdVerdict('error', null) === 'keep');
  check('a string proven absent drops the connection', sealedIdVerdict('absent', null) === 'drop');
  check('another wallet\'s string drops the connection and the stale string', sealedIdVerdict('value', false) === 'drop-stale');
  check('a browser that cannot seal drops an id with no string in memory (it points at nothing)', sealedIdVerdict('error', null, false) === 'drop');
  check('…but keeps one whose string this tab holds', sealedIdVerdict('value', true, false) === 'keep');
}

// ── 10. a phone that is locked: the key cannot be opened NOW, and is not gone ─
// Issue #1077 (2026-12-26): iOS loaded the installed app in the background, the
// sealed signer key read as gone, and the app signed the person out for good.
console.log('\na locked phone (WebKit gives null for the wrap key)');
{
  const see = (visibilityState) => { globalThis.document = { visibilityState, addEventListener() {}, removeEventListener() {} }; };
  const IDS = ['nwc-uri', 'bunker-sk', 'nc-sk'];
  const f = fakeIdb();
  globalThis.indexedDB = f.indexedDB;
  const k = await loadStore();
  await k.putKey(SK);
  for (const id of IDS) await k.sealPut(id, `${id}-secret`);
  const wrapBefore = f.state.records.get('wrap');

  see('hidden');
  f.state.opts.locked = true;
  for (const id of IDS) check(`${id}: a locked read is an error, never "gone"`, (await k.sealRead(id)).kind === 'error');
  check('the nsec: a locked read is an error, never "no key"', (await k.readKey?.())?.kind === 'error');
  check('a save on a locked phone says it did not land', (await k.sealPut('bunker-sk', 'new')) === false);
  see('visible');
  check('...an error on a page that is seen too: the key did not open, so nothing is proven', (await k.sealRead('bunker-sk')).kind === 'error');
  f.state.opts.locked = false;
  for (const id of IDS) check(`${id}: unlocked, the same secret is back`, (await k.sealRead(id)).value === `${id}-secret`);
  check('the nsec: unlocked, the same key is back', (await k.getKey()) === SK);
  check('the wrap key on disk is the one from before', f.state.records.get('wrap') === wrapBefore);

  // Locked for the reads, unlocked by the time of the write: the old code saw no
  // key, wrote a new one over it, and every sealed secret was lost for good.
  f.state.opts.locked = 2;
  await k.sealPut('nc-sk', 'second');
  f.state.opts.locked = false;
  check('an unlock between the read and the save does not replace the wrap key', f.state.records.get('wrap') === wrapBefore);
  check('...so the wallet string still opens', (await k.sealRead('nwc-uri')).value === 'nwc-uri-secret');
  f.state.records.set('wrap', wrapBefore); // each check begins with the good key, also where the one before failed
  // One look that says "dead" (this browser opens a new key and not ours), on a page
  // that is seen. The put cannot be taken back, so it needs the second look too.
  f.state.opts.wrapShut = 3;
  await k.sealPut('nc-sk', 'third');
  f.state.opts.wrapShut = 0;
  check('one look that finds the wrap key dead does not replace it', f.state.records.get('wrap') === wrapBefore);
  f.state.records.set('wrap', wrapBefore); // the checks below are about reads

  console.log('\nwhat counts as proof that a secret is gone');
  f.state.records.delete('bunker-sk');
  see('hidden');
  check('a missing record on a page nobody sees is an error', (await k.sealRead('bunker-sk')).kind === 'error');
  see('visible');
  check('a missing record on a page that is seen, read twice, is absent', (await k.sealRead('bunker-sk')).kind === 'absent');
  f.state.opts.emptyGets = 2; // one read (the wrap key and the record) that finds nothing
  check('ONE read that finds nothing is not a proof: the second one answers', (await k.sealRead('nwc-uri')).value === 'nwc-uri-secret');
  f.state.opts.emptyGets = 0;
  let asked = 0;
  globalThis.document = { get visibilityState() { return ++asked === 1 ? 'visible' : 'hidden'; }, addEventListener() {}, removeEventListener() {} };
  check('a page that hides between the two reads proves nothing', (await k.sealRead('bunker-sk')).kind === 'error');

  // A master key that is really another one (a phone restored from a backup).
  f.state.opts.master = 2;
  see('hidden');
  check('a wrap key under a lost master key: an error while hidden', (await k.sealRead('nwc-uri')).kind === 'error');
  see('visible');
  check('...and unreadable (final) when seen: this browser opens a new key and not ours', (await k.sealRead('nwc-uri')).kind === 'unreadable');
  check('...the nsec too', (await k.readKey?.())?.kind === 'unreadable');
  check('no test key is left in the store', [...f.state.records.keys()].every((x) => ['wrap', 'nsec', ...IDS].includes(x)));
  check('a new secret can be saved again', (await k.sealPut('bunker-sk', 'fresh')) === true && (await k.sealRead('bunker-sk')).value === 'fresh');
  delete globalThis.document;
}

// ── 11. WHO MAY END A SESSION (lib/nostr/session-end.ts) ────────────────────
// A restore can still read while the person signs out and in again, the SAME account
// too. What it finds is about the old session, and must not end the new one.
console.log('\nan old read never ends a newer session');
{
  const S = await import(pathToFileURL(join(process.cwd(), 'lib/nostr/session-end.ts')).href);
  const end = { via: 'local', way: 'nokey' };
  const heard = [];
  const started = S.sessionNow();
  check('nobody listens (a route without the sign-in): nothing ends', S.tellSessionEnd(end, started) === false);
  const off = S.onSessionEnd((e) => { heard.push(e); return true; });
  S.newSession();
  check('a read that began before the sign-in ends nothing', S.tellSessionEnd(end, started) === false && heard.length === 0);
  check('...and one that began in this session does', S.tellSessionEnd(end, S.sessionNow()) === true && heard.length === 1);
  off();
  S.onSessionEnd(() => false);
  check('a listener that refuses (another tab changed the account): nothing ended, so no log line', S.tellSessionEnd(end, S.sessionNow()) === false);
  for (const via of ['bunker', 'local', 'ext']) {
    const text = S.sessionEndText(via, 'Maple');
    check(`${via}: names the account and says what to do`, text.includes('signed out as Maple') && text.includes('Sign in again'));
  }
}

console.log(failed ? `\n${failed} FAILED` : '\nall sealed-store checks passed');
process.exit(failed ? 1 : 0);
