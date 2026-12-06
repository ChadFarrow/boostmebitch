// The downloads' storage, reset and read BY NAME from inside a page, for every
// e2e script that downloads through the app.
//
// WHY ONE HELPER. Since PR 3 of the plan in #821 a download keeps its bytes in
// one of TWO places: parts in IndexedDB `BmbDownloadPartsDB` (the usual case),
// or one entry in the Cache API bucket `bmb-downloads-v1` (a download from
// before, or from a browser that cannot keep a Blob in IndexedDB). A script that
// reads only the bucket sees no file at all, and a reset that deletes only
// `BmbDownloadsDB` and the caches leaves parts behind to fill the next case's
// quota. Each export is page-side JavaScript, for `page.js(...)`.
//
// The names are spelled out here rather than imported from the app, as in
// `e2e-downloads.mjs`: a rename in the shipping code must fail a test, not
// rename both sides at once.

/**
 * Statements (inside an async function) that delete every download: both
 * databases and every cache. The app's own connections close on `versionchange`,
 * so a delete is not blocked by the page that holds them.
 *
 * `keepServiceWorker: true` deletes only the download caches (`bmb-downloads*`)
 * and leaves the service worker's (`bmb-sw-*`). A test that sets a quota from
 * `estimate().usage` needs it: Chrome keeps counting a deleted cache's bytes for
 * 10 s or more (measured 2026-12-06, about 8 MB on a production build), so the
 * room it gives changes in the middle of a case.
 */
export const resetDownloads = ({ keepServiceWorker = false } = {}) => `
  for (const name of ['BmbDownloadsDB', 'BmbDownloadPartsDB']) {
    await new Promise((r) => { const d = indexedDB.deleteDatabase(name); d.onsuccess = d.onerror = d.onblocked = () => r(); });
  }
  for (const k of await caches.keys()) if (${keepServiceWorker ? "k.startsWith('bmb-downloads')" : 'true'}) await caches.delete(k);
`;

/** `resetDownloads()`: every download and every cache. */
export const RESET_DOWNLOADS = resetDownloads();

/**
 * An expression: a promise that settles when IndexedDB holds next to nothing in
 * `estimate().usageDetails` (or after `ms`), with the last figure. Chrome
 * releases a deleted database's or deleted Blob's space SECONDS late (measured
 * 2026-12-06: 3 MB of a deleted database still counted while the next case set
 * its quota), so a test that sets a quota, or asks for room it just freed,
 * waits for this first.
 */
export const idbDrained = (ms = 30000) => `(async () => {
  const end = Date.now() + ${ms};
  for (;;) {
    const e = await navigator.storage.estimate();
    const idb = (e.usageDetails && e.usageDetails.indexedDB) || 0;
    if (idb < 200000 || Date.now() > end) return idb;
    await new Promise((r) => setTimeout(r, 250));
  }
})()`;

/**
 * An expression: a promise of every stored audio file, wherever its bytes are —
 * `[{ key, store: 'parts' | 'cache', size, sha, type, parts }]`, sorted by key,
 * where `sha` is the SHA-256 of the whole file (hex) and `parts` the number of
 * parts (0 for the cache). A record whose parts do not join to its size is
 * listed with `size` as joined, so a test sees the difference.
 *
 * Also lists, as `orphans`, every run in the parts store that no record and no
 * `partials` row names, and as `partials` every row of a download not finished
 * (PR 4 of #821), with the parts its run holds:
 * `{ files, orphans: [{ key, run, parts, bytes }], partials: [{ key, state, run,
 * heldBytes, total, end, restarts, partsHeld, bytesHeld }] }`.
 *
 * `hash: false` leaves `sha` null and never reads a byte: a hash reads the whole
 * file into the page, which `e2e:dlmemory` must not count as the download's.
 */
export const storedFiles = ({ hash = true } = {}) => `(async () => {
  const sha = ${hash
    ? "async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('')"
    : 'async () => null'};
  const open = (name) => new Promise((res) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
  const all = (db, store) => new Promise((res) => {
    if (!db || ![...db.objectStoreNames].includes(store)) { res([]); return; }
    const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]);
  });
  const recDb = await open('BmbDownloadsDB');
  const partsDb = await open('BmbDownloadPartsDB');
  const records = await all(recDb, 'downloads');
  const parts = await all(partsDb, 'parts');
  const rows = await all(partsDb, 'partials');
  recDb?.close(); partsDb?.close();
  const files = [];
  const named = new Set();
  for (const r of records) {
    if (r.store !== 'parts') continue;
    named.add(r.key + '\\u0000' + r.partsRun);
    const mine = parts.filter((p) => p.key === r.key && p.run === r.partsRun).sort((a, b) => a.index - b.index);
    const blob = new Blob(mine.map((p) => p.blob), { type: r.storedType || '' });
    files.push({ key: r.key, store: 'parts', size: blob.size, sha: await sha(blob), type: r.storedType ?? null, parts: mine.length });
  }
  const cache = (await caches.keys()).includes('bmb-downloads-v1') ? await caches.open('bmb-downloads-v1') : null;
  for (const req of cache ? await cache.keys() : []) {
    const blob = await (await cache.match(req)).blob();
    files.push({ key: req.url, store: 'cache', size: blob.size, sha: await sha(blob), type: blob.type || null, parts: 0 });
  }
  files.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const partials = rows.map((r) => {
    const mine = r.run ? parts.filter((p) => p.key === r.key && p.run === r.run) : [];
    return { key: r.key, state: r.state, run: r.run ?? null, heldBytes: r.heldBytes, total: r.total ?? null,
      end: r.end ?? null, restarts: r.restarts ?? 0, partsHeld: mine.length, bytesHeld: mine.reduce((n, p) => n + p.bytes, 0) };
  });
  for (const r of rows) if (r.run) named.add(r.key + '\u0000' + r.run);
  const runs = new Map();
  for (const p of parts) {
    const id = p.key + '\\u0000' + p.run;
    if (named.has(id)) continue;
    const o = runs.get(id) ?? { key: p.key, run: p.run, parts: 0, bytes: 0 };
    o.parts += 1; o.bytes += p.bytes; runs.set(id, o);
  }
  return { files, orphans: [...runs.values()], partials };
})()`;

/** `storedFiles()`, with hashes. */
export const STORED_FILES = storedFiles();
