import { isQuotaError, partsVerdict, type PartRow } from './download-rules';

/**
 * The bytes of a download stored as PARTS: one Blob per part in IndexedDB,
 * written as the file arrives, instead of one Cache API entry written at the
 * end. The plan is PR #821; why, in numbers, is docs/downloads.md, "What a
 * download costs in memory" (today's path holds the whole file twice in memory
 * before its one `cache.put`).
 *
 * The reader shipped before the writer (#823 before PR 3 of the plan), so that
 * a revert of the writer leaves every parts download playable. **Never revert
 * the reader while the writer is live**: the old reader cannot see parts, so
 * every parts download would read as evicted and its parts would stay on disk,
 * unreachable. `downloadBytes` (downloads-cache.ts) is the one writer.
 *
 * WHY A DATABASE OF ITS OWN, and not a store in `BmbDownloadsDB`: a
 * `DB_VERSION` bump there is blocked while any tab still holds version 1 open,
 * and an iPhone keeps tabs for days — the new tab would fail its open and say
 * "Couldn't read your downloads". A new database has nothing to upgrade. Both
 * stores are created in version 1, `partials` too (the restart on open, PR 4
 * of the plan), so that one never needs an upgrade either.
 *
 * NO INDEX, on purpose: every read is a primary-key range on the store itself.
 * WebKit bug 292142 (iOS 18.4.x) ended the Networking process when a second tab
 * read an IndexedDB Blob through an index.
 *
 * PERSISTENCE INVARIANT: `DB_NAME`, `PARTS` and `PARTIALS` are on-disk names
 * (docs/downloads.md, "Five names that may never be renamed"). A rename points
 * the app at a database nothing wrote: every parts download reads as evicted,
 * and its bytes stay on disk where nothing can reach them.
 */
const DB_NAME = 'BmbDownloadPartsDB';
const DB_VERSION = 1;
const PARTS = 'parts';
const PARTIALS = 'partials';

/** One stored part. The key path is `[key, run, index]`. */
export interface PartRecord {
  /** `downloadKey(enclosureUrl)`, the same key as the download's record. */
  key: string;
  /** One download run (`randomId()`); the finished record names it (`partsRun`). */
  run: string;
  /** 0, 1, 2, … in file order. */
  index: number;
  /** The file offset of the part's first byte. */
  start: number;
  /** The part's length, which must equal `blob.size`. */
  bytes: number;
  blob: Blob;
  writtenAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PARTS)) db.createObjectStore(PARTS, { keyPath: ['key', 'run', 'index'] });
      if (!db.objectStoreNames.contains(PARTIALS)) db.createObjectStore(PARTIALS, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // A later version (another tab, a newer deploy) asks this one to close;
      // holding on would block its upgrade, as `downloads-db.ts` explains.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
    req.onblocked = () => reject(new Error('indexedDB upgrade blocked by another tab'));
  });
  // A failed open is not memoised: one transient failure must not disable
  // parts reads for the life of the tab.
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

/** A transaction over `stores`, settled when it COMMITS (or aborts) — `downloads-db.ts`'s `withStore` explains why. */
async function inTx<T>(
  stores: string[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let value: T | undefined;
    const req = fn(tx);
    if (req) req.onsuccess = () => { value = req.result; };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? new DOMException('indexedDB transaction aborted', 'AbortError'));
    tx.onerror = () => {}; // the abort that follows carries the error
  });
}

/** Every part of one run, in file order: one primary-key range on the store itself. */
function runRange(key: string, run: string): IDBKeyRange {
  // `[]` sorts after every number and string, so this upper bound is past the
  // last index of the run and before the next run.
  return IDBKeyRange.bound([key, run], [key, run, []]);
}

/**
 * A blob URL for a download stored as parts, or `null` when its parts are not
 * the whole file (`partsVerdict`) — which the caller treats as an eviction:
 * forget the record, delete the parts, stream. Throws when the database cannot
 * be read at all; the caller then streams and keeps the record.
 *
 * NO COPY. The joined Blob is a list of references to the parts' files, and the
 * media element reads byte ranges from them (Chrome: about nothing to play;
 * WPE on Linux reads more — docs/downloads.md has both numbers).
 *
 * **The caller owns revoking the URL.**
 */
export async function getPartsObjectUrl(key: string, run: string, sizeBytes: number, type: string): Promise<string | null> {
  const rows = (await inTx<PartRecord[]>([PARTS], 'readonly', (tx) => tx.objectStore(PARTS).getAll(runRange(key, run)))) ?? [];
  // A row whose Blob is not the length it states is a broken part (-1 is `bad`).
  const shape = rows.map((r) => ({
    index: r.index,
    start: r.start,
    bytes: r.blob instanceof Blob && r.blob.size === r.bytes ? r.bytes : -1,
  }));
  if (partsVerdict(shape, sizeBytes) !== 'whole') return null;
  return URL.createObjectURL(new Blob(rows.map((r) => r.blob), { type }));
}

/**
 * Store one part, settled when its transaction COMMITS: a full store aborts the
 * transaction after the request's success (`downloads-db.ts`'s `withStore`).
 * Throws the store's own error (a `QuotaExceededError`, or what a browser that
 * cannot store a Blob says); the writer names it.
 */
export async function putPart(part: PartRecord): Promise<void> {
  await inTx([PARTS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).put(part);
  });
}

/** Where this session's downloads keep their bytes (`partsStoreMode`). */
export type PartsStoreMode = 'parts' | 'memory';

let modePromise: Promise<PartsStoreMode> | null = null;

/**
 * Can this browser keep a Blob in `BmbDownloadPartsDB`? Asked once per page,
 * by storing and deleting one byte under a key no download has, before the
 * first download writes anything.
 *
 * `'memory'`: no — the session downloads the old way, the whole file in memory
 * and one `cache.put`. Measured 2026-12-06: a PRIVATE WebKit context refuses an
 * IndexedDB Blob ("Error preparing Blob/File data to be stored in object
 * store"), and a database may not open at all. No browser loses downloads
 * because of the parts store.
 *
 * A QUOTA error is not an answer about the browser: it is rethrown (the writer
 * says "No space" with the numbers) and not remembered, so the next download,
 * after a delete, asks again.
 */
export function partsStoreMode(): Promise<PartsStoreMode> {
  if (modePromise) return modePromise;
  const asking = (async (): Promise<PartsStoreMode> => {
    const key = '\u0000probe';
    const run = `${Date.now()}`;
    try {
      await putPart({ key, run, index: 0, start: 0, bytes: 1, blob: new Blob([new Uint8Array(1)]), writtenAt: Date.now() });
    } catch (e) {
      if (isQuotaError((e as { name?: unknown } | null)?.name)) throw e;
      return 'memory';
    }
    await deleteRun(key, run).catch(() => {});
    return 'parts';
  })();
  modePromise = asking;
  // Only an answer is remembered: a quota refusal asks again next time.
  asking.catch(() => { modePromise = null; });
  return asking;
}

/** Delete every part of every run of `key`, and its `partials` row. */
export async function deleteParts(key: string): Promise<void> {
  await inTx([PARTS, PARTIALS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).delete(IDBKeyRange.bound([key], [key, []]));
    tx.objectStore(PARTIALS).delete(key);
  });
}

/** Delete one run's parts. */
export async function deleteRun(key: string, run: string): Promise<void> {
  await inTx([PARTS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).delete(runRange(key, run));
  });
}

/** DELETE ALL: every part and every `partials` row. */
export async function clearAllParts(): Promise<void> {
  await inTx([PARTS, PARTIALS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).clear();
    tx.objectStore(PARTIALS).clear();
  });
}

/**
 * Whose run each stored part is, and when it was written — for the sweep
 * (`orphanRuns`). A cursor on the store itself (no index); it keeps three
 * fields of each row and lets the Blob handle go.
 */
export async function listPartRows(): Promise<PartRow[]> {
  const out: PartRow[] = [];
  await inTx([PARTS], 'readonly', (tx) => {
    const req = tx.objectStore(PARTS).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const v = c.value as Partial<PartRecord>;
      out.push({ key: String(v.key), run: String(v.run), writtenAt: Number(v.writtenAt) });
      c.continue();
    };
  });
  return out;
}
