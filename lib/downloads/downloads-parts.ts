import { isQuotaError, partsVerdict, type PartRow, type PartialEnd, type StoredPart } from './download-rules';
import type { DownloadRecord } from './downloads-db';
import { logPlayback } from '../playback-log';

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

/**
 * What a download's record will say, decided at the PRESS: everything but what
 * the download itself measures. A restart on open writes exactly this, never a
 * record rebuilt from a feed or a container — `parentFeed` (download-manager.ts)
 * already decided the feed fields, and `episodeId` is a money key
 * (`downloadEpisodeId`).
 */
export type RecordBase = Omit<DownloadRecord, 'sizeBytes' | 'createdAt' | 'docKeys' | 'store' | 'partsRun' | 'storedType'>;

/**
 * One row of `partials`, keyed by the download's key: a download that was
 * QUEUED and has not ended. Written when it is queued, before its first byte, so
 * one still waiting in the queue comes back too; updated with every part, in
 * the part's own transaction; deleted when its record is written, or by an end
 * that keeps nothing (`partialEndVerdict`).
 *
 * PERSISTENCE INVARIANT: this shape is on disk in every browser that ran PR 4
 * of #821. Add fields; never rename or repurpose one (docs/downloads.md).
 */
export interface PartialRow {
  key: string;
  record: RecordBase;
  /** `'running'` once a part is written; `'failed'` after an end that kept the row. */
  state: 'queued' | 'running' | 'failed';
  /** When it was queued (pressed): the order the queue comes back in. */
  queuedAt: number;
  /** The last write; a row that does not start again expires after `PARTIAL_KEEP_MS`. */
  updatedAt: number;
  /** The run whose committed parts are `heldBytes`; absent when nothing is saved. */
  run?: string;
  proxied?: boolean;
  /** The total the host stated, when it stated one. */
  total?: number | null;
  validator?: string | null;
  /** The contiguous prefix of committed parts (`heldPrefix`). */
  heldBytes: number;
  /** How it ended, for a `'failed'` row. */
  end?: PartialEnd;
  /** Its failure, in words for a person. */
  error?: string;
  reason?: 'no-space';
  /** Times it started again by itself since the last press (`MAX_RESTARTS`):
   *  `reopen` counts one before each restart, `queuePartial` sets 0 on a press. */
  restarts?: number;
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
 * **One byte of each part is read first**: a Blob states its size also when its file is gone, and
 * a part that cannot be read would stop the sound in the middle. Then it throws too. A read that
 * does not answer in a second says nothing. The log line is there for #1172, where an iPhone ended
 * a whole download in its middle and nobody could say if its bytes were readable.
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
  const began = performance.now();
  const reads = Promise.allSettled(rows.map((r) => r.blob.slice(0, 1).arrayBuffer()));
  const got = await Promise.race([reads, new Promise<null>((r) => { setTimeout(() => r(null), 1000); })]);
  const bad = got ? got.filter((r) => r.status === 'rejected' || r.value.byteLength !== 1).length : undefined;
  logPlayback('dl.read', { parts: rows.length, bad: bad ?? 'late', mb: Math.round(sizeBytes / 1e6), ms: Math.round(performance.now() - began) });
  if (bad) throw new Error('a part of the download cannot be read');
  return URL.createObjectURL(new Blob(rows.map((r) => r.blob), { type }));
}

/**
 * Store one part, settled when its transaction COMMITS: a full store aborts the
 * transaction after the request's success (`downloads-db.ts`'s `withStore`).
 * Throws the store's own error (a `QuotaExceededError`, or what a browser that
 * cannot store a Blob says); the writer names it.
 *
 * `row`, when given, is written IN THE SAME TRANSACTION: the row then never
 * names a part that did not commit, and a part never commits without the row
 * that lets the next open continue from it.
 */
export async function putPart(part: PartRecord, row?: PartialRow | null): Promise<void> {
  await inTx(row ? [PARTS, PARTIALS] : [PARTS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).put(part);
    if (row) tx.objectStore(PARTIALS).put(row);
  });
}

/**
 * The parts of one run, in file order, as the writer continues from them: each
 * part's place and length, with -1 for a part whose Blob is not the length its
 * row states (`heldPrefix` stops there). One primary-key range, no index.
 */
export async function runParts(key: string, run: string): Promise<StoredPart[]> {
  const rows = (await inTx<PartRecord[]>([PARTS], 'readonly', (tx) => tx.objectStore(PARTS).getAll(runRange(key, run)))) ?? [];
  return rows.map((r) => ({
    index: r.index,
    start: r.start,
    bytes: r.blob instanceof Blob && r.blob.size === r.bytes ? r.bytes : -1,
  }));
}

/** Delete the parts of one run from `index` on: what lies past the saved prefix. */
export async function deletePartsFrom(key: string, run: string, index: number): Promise<void> {
  await inTx([PARTS], 'readwrite', (tx) => {
    tx.objectStore(PARTS).delete(IDBKeyRange.bound([key, run, index], [key, run, []]));
  });
}

/**
 * Write the `'queued'` row of a download that was just pressed (or restarted),
 * and return the row as it now stands. ONE transaction reads and writes it, so
 * two tabs that queue one file do not undo each other: an existing row keeps
 * its run, its saved bytes and the record its first press decided. A failed row
 * pressed again is queued again, as of now. A PRESS (`fresh.restarts === 0`)
 * starts the restart count again; a restart keeps the count `reopen` wrote.
 */
export async function queuePartial(fresh: PartialRow): Promise<PartialRow> {
  let out: PartialRow = fresh;
  const pressed = fresh.restarts === 0;
  await inTx([PARTIALS], 'readwrite', (tx) => {
    const store = tx.objectStore(PARTIALS);
    const req = store.get(fresh.key);
    req.onsuccess = () => {
      const old = req.result as PartialRow | undefined;
      if (!old) { store.put(fresh); return; }
      if (old.state !== 'failed') {
        out = pressed && old.restarts ? { ...old, restarts: 0 } : old;
        if (out !== old) store.put(out);
        return;
      }
      out = {
        ...old, state: 'queued', queuedAt: fresh.queuedAt, updatedAt: fresh.updatedAt, end: undefined, error: undefined, reason: undefined,
        ...(pressed ? { restarts: 0 } : {}),
      };
      store.put(out);
    };
  });
  return out;
}

/** Write a row as it stands (an end that keeps it). */
export async function putPartial(row: PartialRow): Promise<void> {
  await inTx([PARTIALS], 'readwrite', (tx) => {
    tx.objectStore(PARTIALS).put(row);
  });
}

/** One row, or `null` when the download has none. */
export async function getPartial(key: string): Promise<PartialRow | null> {
  return (await inTx<PartialRow | undefined>([PARTIALS], 'readonly', (tx) => tx.objectStore(PARTIALS).get(key))) ?? null;
}

/** Every row: what the app starts again, or lists, on open. */
export async function listPartials(): Promise<PartialRow[]> {
  return (await inTx<PartialRow[]>([PARTIALS], 'readonly', (tx) => tx.objectStore(PARTIALS).getAll())) ?? [];
}

/** Delete a row and leave its parts: the record that names them was written. */
export async function deletePartial(key: string): Promise<void> {
  await inTx([PARTIALS], 'readwrite', (tx) => {
    tx.objectStore(PARTIALS).delete(key);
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
