import {
  MAX_DOWNLOAD_BYTES,
  PART_BYTES,
  PART_MAX_AGE_MS,
  PIECE_ATTEMPTS,
  PIECE_RETRY_MS,
  PROXY_PIECE_MS,
  PROXY_VALIDATOR_HEADER,
  brokeOffMessage,
  brokenReadMessage,
  downloadFailureMessage,
  isQuotaError,
  noSpaceMessage,
  storeFailedMessage,
  endedShort,
  endedLong,
  pieceMatches,
  proxiedAudioUrl,
  resumeVerdict,
  roomVerdict,
  statedDownloadBytes,
  stoppedShortMessage,
  blobMediaType,
  canContinue,
  heldPrefix,
  partialEndVerdict,
  partsVerdict,
  restBytes,
  type PartialEnd,
  type StoredPart,
} from './download-rules';
import { deletePartsFrom, deleteRun, partsStoreMode, putPart, runParts, type PartialRow, type PartsStoreMode } from './downloads-parts';
import { randomId } from '../util';

/**
 * Did the host answer AT ALL — any status, including one it refuses to let us
 * read?
 *
 * `mode: 'no-cors'` asks the browser for an opaque response, which it hands
 * back for ANY reply the server made: 200, 405, 500. It rejects only when the
 * request never completed — no DNS, no route, no server. That is exactly the
 * line between "this host will not let other apps save its audio" and "this
 * device is offline", and it is the one signal `navigator.onLine` cannot give:
 * that reports whether an interface exists, so it is `true` on a captive
 * portal and on wifi with no route out.
 *
 * **It WORDS a failure and never GATES a retry.** It runs only after the
 * direct fetch failed AND `/api/audio` threw or answered 502. It rejects on
 * some hosts that are up — one that refuses HEAD, a redirect to `http:`, a
 * chain slower than the timeout below — so as a gate in front of the proxy it
 * reported "No connection" over a playing episode (dts.podtrac.com, 2026-09-28).
 *
 * HEAD, not GET: `no-cors` permits it, and a GET here would start pulling the
 * whole enclosure again to answer a yes/no question.
 *
 * FAILS TOWARDS "OFFLINE" on its own timeout. Saying "no connection" when the
 * host was merely slow sends the user somewhere harmless; saying "this host
 * blocks downloads" about a working host is a claim about somebody else's
 * server that they cannot check.
 *
 * **Both signal helpers are feature-detected, and that is not defensive
 * programming for its own sake.** `AbortSignal.timeout` landed in Safari 16 and
 * `AbortSignal.any` only in 17.4, while this app is used on older iPhones — and
 * a `TypeError` thrown HERE would replace a wrong-but-readable message with a
 * blank failure, which is strictly worse than the bug being fixed.
 */
const REACHABILITY_PROBE_MS = 6000;

function probeSignalFor(signal?: AbortSignal): AbortSignal | undefined {
  const timeout = typeof AbortSignal?.timeout === 'function'
    ? AbortSignal.timeout(REACHABILITY_PROBE_MS)
    : undefined;
  if (!signal) return timeout;
  if (!timeout) return signal;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal;
}

async function hostAnswers(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await fetch(url, {
      method: 'HEAD',
      mode: 'no-cors',
      credentials: 'omit',
      signal: probeSignalFor(signal),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The bytes half of a download.
 *
 * CACHE API, NOT INDEXEDDB, and the reason is atomicity: `Cache.put` either
 * stores the whole response or nothing. A cancelled or failed download
 * therefore leaves nothing behind, so there is no half-written entry to detect
 * and clean up — which is the class of bug that would otherwise produce a green
 * tick over a truncated file.
 *
 * NOT THE ONLY BYTES ANY MORE, AND NOT THE USUAL ONES. `downloadBytes` writes
 * each 8 MiB part to IndexedDB as it arrives (`downloads-parts.ts`, the plan in
 * #821), because this one `put` needs the whole file in memory first
 * (docs/downloads.md, "What a download costs in memory"). The atomicity above
 * is then a RULE instead of a property: the record is written after the last
 * part, `partsVerdict` must say the parts are the file before it is, and every
 * end that is not success deletes the run. This bucket still holds every
 * download from before, and every download of a browser that cannot keep a
 * Blob in IndexedDB (`partsStoreMode`).
 *
 * PERSISTENCE INVARIANT: all three bucket names are on-disk identifiers. Renaming
 * one does not migrate anything; it orphans every listener's library silently,
 * leaving the bytes on disk with nothing able to find, play or delete them.
 */
const AUDIO_CACHE = 'bmb-downloads-v1';
const ART_CACHE = 'bmb-downloads-art-v1';
/**
 * Chapters and transcripts, keyed by THIS APP'S OWN request URL
 * (`/api/chapters?url=…`), not by the third-party document URL.
 *
 * That choice is what keeps `useChapters` and `useTranscript` ignorant of
 * downloads. Both take a URL and no episode, so keying by the request they were
 * about to make lets them ask "is this already here?" without being handed an
 * episode they have no other use for. It also means the cached bytes are
 * same-origin and therefore readable — a cross-origin fetch of the raw document
 * would be opaque.
 */
const DOC_CACHE = 'bmb-downloads-doc-v1';

export interface DownloadProgress {
  receivedBytes: number;
  /** `null` when the host sent no `Content-Length`. */
  totalBytes: number | null;
  /** 0..1, or `null` when the total is unknown. */
  fraction: number | null;
}

/**
 * Raised when the download was refused before a single byte was fetched.
 *
 * Distinct from a failure on purpose: nothing was attempted, nothing was spent,
 * and the message is written to be shown to a person rather than logged.
 */
export class DownloadRefused extends Error {
  /** `'no-space'`: the device would not store it, or would not have room for
   *  it. The manager acts on this (it refuses the downloads waiting behind it,
   *  and DOWNLOAD + QUEUE ALL stops), never on the words. */
  readonly reason: 'no-space' | null;
  /** How it ended, for the saved parts and the `partials` row (`endOf`). */
  readonly end: PartialEnd;
  constructor(message: string, reason: 'no-space' | null = null, end: PartialEnd = 'other') {
    super(message);
    this.name = 'DownloadRefused';
    this.reason = reason;
    this.end = reason === 'no-space' ? 'no-space' : end;
  }
}

/**
 * A download that stopped part of the way, with how it ended (`PartialEnd`):
 * the words are for a person, the end is what the saved parts and the
 * `partials` row are decided by (`partialEndVerdict`), never the words.
 */
export class DownloadStopped extends Error {
  readonly end: PartialEnd;
  constructor(message: string, end: PartialEnd) {
    super(message);
    this.name = 'DownloadStopped';
    this.end = end;
  }
}

function cachesAvailable(): boolean {
  return typeof caches !== 'undefined';
}

export async function estimateUsage(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (typeof quota !== 'number') return null;
    return { usage: usage ?? 0, quota };
  } catch {
    return null;
  }
}

/**
 * Ask the browser to keep this origin's storage rather than evicting it under
 * pressure. Best effort — Safari does not grant it, which is why the eviction
 * self-heal path in the player exists rather than being a fallback nobody hits.
 */
export async function requestPersistence(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** The room check, split so `roomVerdict`'s arithmetic stays pinnable. */
export async function hasRoomFor(bytes: number | null | undefined): Promise<'yes' | 'no' | 'unknown'> {
  return roomVerdict(await estimateUsage(), bytes);
}

/**
 * Fetch an enclosure and store it under `key`.
 *
 * NO PROXY, AND THAT IS A MEASUREMENT — but the first measurement was a
 * SAMPLE, and it was not representative. `<audio src>` needs no CORS header
 * and `fetch()` does. Five real enclosures were tested on 2026-09-09 — a
 * self-hosted mp3, Megaphone and Simplecast each behind a Podtrac redirect,
 * archive.org, and a Fountain music track — and every one sent
 * `Access-Control-Allow-Origin`, which was read as "hosts send it".
 *
 * **That was wrong, and an iPhone found it on 2026-09-20**: `mmmusic.show`
 * serves a 90 MB `audio/mpeg` off Apache with no such header, so Mutton, Mead
 * & Music streams perfectly and cannot be saved. Re-measured that day —
 * op3.dev, libsyn, megaphone, transistor and buzzsprout send it; `anchor.fm`,
 * `mp3s.nashownotes.com` and `mmmusic.show` do not. The five that passed were
 * all commercial hosts or a CORS-enabled prefix; **self-hosted shows are the
 * gap, and V4V podcasts are disproportionately self-hosted.**
 *
 * The "no proxy" property did NOT survive that, and the replacement is
 * `lnurlFetch`'s shape rather than a new one: direct first, `/api/audio` only
 * when the browser THROWS. So every host that allows a direct read still takes
 * it and costs us nothing, and there is **no allowlist to drift** — the
 * browser's own refusal is the trigger. The route's own header carries the
 * three objections and what answers each.
 *
 * A download from the host itself is one shot, whole file, no resume. One
 * through `/api/audio` comes in PIECES when the host is too slow for one
 * function run ("A slow proxied download, in pieces" in download-rules.ts): the
 * route ends its answer before Vercel's limit and this asks for the rest with
 * `from`.
 *
 * THE BYTES GO TO DISK AS THEY ARRIVE: one part of at most `PART_BYTES` at a
 * time, each in its own committed transaction, while the read waits (the
 * network buffers meanwhile). A part is written when the buffer is full, at the
 * end of every piece, at the end of the file, and when it has held bytes for
 * `PART_MAX_AGE_MS`. A quota refusal of a part stops the download THERE, with
 * the numbers — no longer after the whole file came in. A browser that cannot
 * keep a Blob in IndexedDB (`partsStoreMode` says `'memory'`) downloads the old
 * way: the whole file in memory, one atomic `cache.put`.
 *
 * **A DOWNLOAD WITH A `partials` ROW CONTINUES FROM ITS SAVED PARTS** (PR 4 of
 * #821): when the row's saved prefix can be continued (`canContinue`: proxied,
 * a validator, a stated total), the first request is `/api/audio?from=<saved>`
 * and `pieceMatches` checks it against the row's total and validator. Every
 * part rewrites the row in its own transaction. **Every end deletes this run's
 * parts unless `partialEndVerdict` keeps them** — only a broken connection, no
 * space and a host that sent nothing keep them, and only when they can be
 * continued — so a record (written by the caller, after this returns) still
 * means "the whole file is here", and no part is kept that nothing can use.
 * Every failure names its end (`endOf`): the caller decides the row from it.
 *
 * @returns what was stored, for the record.
 */
export async function downloadBytes(
  key: string,
  opts: {
    sourceUrl: string;
    /** The feed's `<enclosure type>`, used only for a download that came
     *  through `/api/audio` — see `type` below. */
    enclosureType?: string;
    expectedBytes?: number | null;
    onProgress?: (p: DownloadProgress) => void;
    /**
     * The bytes this call has received, on EVERY chunk — from 0, also when it
     * continues saved parts. For the engine's slow-download meter
     * (`DownloadSlots`), which `onProgress` cannot be: that fires on 5% buckets
     * — about two minutes apart on a 222 MB file at 94 KB/s — and never at all
     * when the host states no length. It must stay cheap: no render, no state,
     * just a number.
     */
    onBytes?: (receivedBytes: number) => void;
    signal?: AbortSignal;
    /** The download's `partials` row, as queued: continued from, and kept up
     *  to date with every part. Absent: no row (the old way, all or nothing). */
    partial?: PartialRow | null;
    /** The row as this call wrote it, after each write and when its saved
     *  parts are deleted: the engine's copy for "Not finished". */
    onPartial?: (row: PartialRow) => void;
  },
): Promise<StoredFile> {
  if (!cachesAvailable()) throw new DownloadRefused('This browser cannot store downloads.');

  const { sourceUrl, enclosureType, expectedBytes, onProgress, onBytes, signal, partial, onPartial } = opts;
  let proxied = false;
  /** When the proxied request was sent: `stoppedShortMessage` tells the route's
   *  own end of a piece from any other short end by it. */
  let proxiedAt = 0;

  // The saved parts a row names, cut to their contiguous prefix. Read before the
  // room check, which then asks for the REST only (`restBytes`): the saved bytes
  // are already in the browser's usage.
  const saved = partial?.run ? await savedRun(key, partial.run) : null;
  const resume = partial?.run && saved && canContinue({
    proxied: partial.proxied, validator: partial.validator, total: partial.total, heldBytes: saved.bytes,
  })
    ? { run: partial.run, total: partial.total as number, validator: partial.validator as string, saved }
    : null;

  // The bytes on their way to disk. In 'parts' mode at most one part is held
  // (`buffer`), plus the Blob of the part being written; in 'memory' mode every
  // chunk is (`chunks`), until the one `cache.put`.
  let mode: PartsStoreMode | null = null;
  const chunks: Uint8Array[] = [];
  let run = randomId();
  let written: StoredPart[] = [];
  let writtenBytes = 0;
  let buffer: Uint8Array[] = [];
  let bufferBytes = 0;
  let bufferSince = 0;
  let receivedBytes = 0;
  /** Where this call's own bytes start: the saved bytes it continues from. */
  let startBytes = 0;
  let totalBytes: number | null = null;
  let validator: string | null = null;
  // Progress fires on ~5% buckets. Notifying per chunk re-renders the whole
  // subtree hundreds of times a second for a bar that moves one pixel.
  let lastBucket = -1;
  let stored = false;
  let failure: unknown = null;

  /** Write the buffer as the next part, if it holds anything — and the row with it. */
  const flush = async (): Promise<void> => {
    if (mode !== 'parts' || bufferBytes === 0) return;
    const part: StoredPart = { index: written.length, start: writtenBytes, bytes: bufferBytes };
    const blob = new Blob(buffer as BlobPart[]);
    buffer = [];
    bufferBytes = 0;
    const row: PartialRow | null = partial
      ? {
        ...partial, state: 'running', run, proxied, total: totalBytes, validator,
        heldBytes: writtenBytes + part.bytes, updatedAt: Date.now(),
        end: undefined, error: undefined, reason: undefined,
      }
      : null;
    try {
      await putPart({ key, run, ...part, blob, writtenAt: Date.now() }, row);
    } catch (e) {
      // The space decision arriving in the middle of the file: stop here, with
      // the numbers, rather than read the rest to be refused at the end. What
      // happens to the parts already written is the `finally`'s decision.
      const name = (e as { name?: unknown } | null)?.name;
      if (isQuotaError(name)) {
        throw new DownloadRefused(noSpaceMessage(await estimateUsage(), restBytes(totalBytes ?? receivedBytes, writtenBytes)), 'no-space');
      }
      throw new DownloadRefused(storeFailedMessage(name));
    }
    written.push(part);
    writtenBytes += part.bytes;
    if (row) onPartial?.(row);
  };

  /** One chunk from the network: held, and written out a part at a time. */
  const keep = async (value: Uint8Array): Promise<void> => {
    if (mode === 'memory') {
      chunks.push(value);
      return;
    }
    // Exact parts, whatever the network's chunk size: WebKit's chunks were
    // about 16.7 MB, Chrome's 64 KB (docs/downloads.md).
    for (let at = 0; at < value.byteLength;) {
      const take = Math.min(PART_BYTES - bufferBytes, value.byteLength - at);
      if (bufferBytes === 0) bufferSince = Date.now();
      buffer.push(value.subarray(at, at + take));
      bufferBytes += take;
      at += take;
      if (bufferBytes === PART_BYTES) await flush();
    }
    if (bufferBytes > 0 && Date.now() - bufferSince >= PART_MAX_AGE_MS) await flush();
  };

  /**
   * Reads one answer's body (`keep`). Resolves `null` when it ended
   * cleanly and the error when the read broke; a cancel and our own refusals
   * throw, and keep their meaning.
   */
  const readBody = async (body: ReadableStream<Uint8Array>): Promise<unknown> => {
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return null;
        if (!value) continue;
        receivedBytes += value.byteLength;
        onBytes?.(receivedBytes - startBytes);
        // THE CAP IS ENFORCED ON WHAT ARRIVED, NOT ON WHAT WAS DECLARED. An
        // endless source sends no `Content-Length` at all, so every check above
        // this line passes it; unbounded, it would fill the disk a part at a
        // time (or, in 'memory' mode, take the tab down). Same rule as
        // lib/capped-body.ts, pointed at audio.
        if (receivedBytes > MAX_DOWNLOAD_BYTES) {
          throw new DownloadRefused('This file is too large to download — it may be a live stream rather than an episode.', null, 'too-large');
        }
        // Into memory or onto disk. A write throws only `DownloadRefused`, so
        // the catch below never reads a full disk as a broken connection.
        await keep(value);
        const fraction = totalBytes ? Math.min(1, receivedBytes / totalBytes) : null;
        const bucket = fraction === null ? -1 : Math.floor(fraction * 20);
        if (onProgress && bucket !== lastBucket) {
          lastBucket = bucket;
          onProgress({ receivedBytes, totalBytes, fraction });
        }
      }
    } catch (e) {
      // Release the connection before rethrowing, or an aborted download leaves
      // the socket open until the tab is closed.
      reader.cancel().catch(() => {});
      // The signal, not the error's class: `abort(reason)` makes the read reject
      // with the REASON, which is no AbortError, and a cancel must never read as
      // a broken connection.
      if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError') || e instanceof DownloadRefused) throw e;
      return e;
    }
  };

  try {
    // Ask BEFORE fetching. Refusing after the bytes are on the wire has already
    // spent the bandwidth this feature exists to save. A resume asks for the rest.
    const asked = resume ? restBytes(resume.total, resume.saved.bytes) : expectedBytes;
    if (asked) {
      const estimate = await estimateUsage();
      if (roomVerdict(estimate, asked) === 'no') {
        throw new DownloadRefused(noSpaceMessage(estimate, asked), 'no-space');
      }
    }

    // Where the bytes will go, asked before the request for the same reason. A
    // store so full that it refuses one byte is "No space" now, not after the file.
    try {
      mode = await partsStoreMode();
    } catch {
      throw new DownloadRefused(noSpaceMessage(await estimateUsage(), asked), 'no-space');
    }

    let body: ReadableStream<Uint8Array>;
    /** The host's own type, for a direct answer only (`blobMediaType`). */
    let hostType: string | null = null;
    if (resume && mode === 'parts') {
      // CONTINUE: the saved prefix is this download's first bytes. Parts past
      // it (after a gap) can never join, so they go now.
      run = resume.run;
      written = resume.saved.parts;
      writtenBytes = receivedBytes = startBytes = resume.saved.bytes;
      totalBytes = resume.total;
      validator = resume.validator;
      proxied = true;
      if (resume.saved.stored > written.length) await deletePartsFrom(key, run, written.length).catch(() => {});
      proxiedAt = Date.now();
      const next = await fetchPiece(sourceUrl, receivedBytes, resume.total, signal);
      if (next === 'cannot-resume') {
        throw new DownloadStopped(stoppedShortMessage('cannot-resume', receivedBytes, resume.total, 0), 'cannot-resume');
      }
      const match = pieceMatches(next.headers, { from: receivedBytes, total: resume.total, validator: resume.validator });
      if (match !== 'ok') {
        next.body?.cancel().catch(() => {});
        throw match === 'changed'
          ? new DownloadStopped(stoppedShortMessage('changed', receivedBytes, resume.total, 0), 'changed')
          : new DownloadStopped(stoppedShortMessage('cannot-resume', receivedBytes, resume.total, 0), 'cannot-resume');
      }
      body = next.body as ReadableStream<Uint8Array>;
    } else {
      // FROM THE START. A saved run that cannot be continued (a direct
      // download: the page sees no validator and no range) goes first.
      if (partial?.run) {
        await deleteRun(key, partial.run).catch(() => {});
        onPartial?.({ ...partial, run: undefined, heldBytes: 0 });
      }
      const res = await openDownload(sourceUrl, signal, (at) => { proxiedAt = at; proxied = true; });
      if (!res.ok) throw new DownloadStopped(`${hostOf(sourceUrl)} answered ${res.status}.`, 'other');
      if (!res.body) throw new DownloadStopped('This host sent no audio.', 'other');
      // Through `/api/audio` the length is on `X-Expected-Length`, because Next
      // 15.5.29+ drops a route's `Content-Length` — read only `content-length` here
      // and every proxied download loses its progress bar and its room check.
      totalBytes = statedDownloadBytes(res.headers, proxied);
      // The size is often only knowable now. Check again rather than trusting the
      // feed's `enclosureLength`, which is routinely wrong or absent.
      if (totalBytes && totalBytes !== expectedBytes) {
        const estimate = await estimateUsage();
        if (roomVerdict(estimate, totalBytes) === 'no') {
          throw new DownloadRefused(noSpaceMessage(estimate, totalBytes), 'no-space');
        }
      }
      // The first proxied answer's validator: every later piece must carry it.
      validator = proxied ? res.headers.get(PROXY_VALIDATOR_HEADER) : null;
      hostType = proxied ? null : res.headers.get('content-type');
      body = res.body;
    }

    let pieceAt = proxiedAt;
    let pieces = 1;
    let emptyRun = 0;
    for (;;) {
      const before = receivedBytes;
      const broke = await readBody(body);
      // A piece ends on a part's edge, so each part is one answer's bytes.
      await flush();
      // Whole, or not ours to continue: a host's own answer, or one that stated
      // no length. A broken read there says how far it got — the browser's words
      // for it ("network error") say nothing a listener can use.
      if (!endedShort(proxied, receivedBytes, totalBytes)) {
        if (broke !== null) {
          const ms = Date.now() - pieceAt;
          throw new DownloadStopped(brokenReadMessage(proxied, receivedBytes, totalBytes, ms), brokenReadEnd(proxied, ms));
        }
        // More than the file it said it was: not that file.
        if (endedLong(proxied, receivedBytes, totalBytes)) {
          throw new DownloadStopped(stoppedShortMessage('changed', receivedBytes, totalBytes, Date.now() - pieceAt), 'changed');
        }
        break;
      }
      // A proxied answer stopped short of the file: the route's own end of a
      // piece, or a connection that broke. Both continue the same way.
      // (`endedShort` is true only under a stated total.)
      const total = totalBytes as number;
      const pieceMs = Date.now() - pieceAt;
      emptyRun = receivedBytes === before ? emptyRun + 1 : 0;
      const verdict = resumeVerdict({ validator, pieces, emptyRun });
      if (verdict === 'no-validator') {
        throw new DownloadStopped(broke !== null
          ? brokenReadMessage(proxied, receivedBytes, total, pieceMs)
          : stoppedShortMessage('cannot-resume', receivedBytes, total, pieceMs), 'cannot-resume');
      }
      if (verdict !== 'resume') throw new DownloadStopped(stoppedShortMessage(verdict, receivedBytes, total, pieceMs), verdict);

      pieceAt = Date.now();
      const next = await fetchPiece(sourceUrl, receivedBytes, total, signal);
      if (next === 'cannot-resume') {
        throw new DownloadStopped(stoppedShortMessage('cannot-resume', receivedBytes, total, pieceMs), 'cannot-resume');
      }
      const match = pieceMatches(next.headers, { from: receivedBytes, total: total, validator: validator as string });
      if (match !== 'ok') {
        next.body?.cancel().catch(() => {});
        throw new DownloadStopped(stoppedShortMessage(match === 'changed' ? 'changed' : 'cannot-resume', receivedBytes, total, pieceMs), match === 'changed' ? 'changed' : 'cannot-resume');
      }
      body = next.body as ReadableStream<Uint8Array>;
      pieces += 1;
    }

    // A host that sent nothing, with no length to say so: there is no file to
    // keep. (The Cache path once stored the empty Blob, which played nothing.)
    if (receivedBytes === 0) throw new DownloadRefused('The host sent an empty file. Retry it.');

    // `/api/audio` answers `application/octet-stream` ON PURPOSE, so a hostile
    // host cannot pick a type in our origin. Stored as that, the blob is a type
    // no media element is promised to play (WebKit is the one to doubt), so a
    // proxied download takes the FEED's declared type — and only a media type,
    // for the same reason the route refuses the host's. Never the host's or the
    // feed's word unless it is a media type: the Blob's URL is this origin's
    // (`blobMediaType`). The reader filters a parts file's type again at play time.
    const type = blobMediaType(hostType, enclosureType);

    if (mode === 'parts') {
      // The guard that replaces the atomic `put`: the record the caller writes
      // next says "the whole file is here", so the parts must be exactly it.
      const verdict = partsVerdict(written, receivedBytes);
      if (verdict !== 'whole') throw new DownloadRefused(storeFailedMessage('PartsNotWhole'));
      stored = true;
      return {
        sizeBytes: receivedBytes,
        store: 'parts',
        partsRun: run,
        storedType: type,
      };
    }

    const blob = new Blob(chunks as BlobPart[], { type });
    const cache = await caches.open(AUDIO_CACHE);
    try {
      await cache.put(key, new Response(blob, { headers: { 'content-type': type } }));
    } catch (e) {
      // Past the room checks with a refusal anyway: a quota we could not estimate
      // (older iOS, where `roomVerdict` says 'unknown'), or a browser limit
      // bigger than the free disk (Chad's Mac: 123 GB of limit). That is the
      // space decision arriving LATE, and it says so with the numbers. Any other
      // failure is NOT called "no space" (`isQuotaError`): it names itself.
      const name = (e as { name?: unknown } | null)?.name;
      if (isQuotaError(name)) throw new DownloadRefused(noSpaceMessage(await estimateUsage(), blob.size), 'no-space');
      throw new DownloadRefused(storeFailedMessage(name));
    }
    stored = true;
    return { sizeBytes: blob.size };
  } catch (e) {
    failure = e;
    throw e;
  } finally {
    // Every end that is not success: a refusal, a cancel, a broken read, a
    // changed file. The saved parts stay only when a retry can continue from
    // them and the end is one that keeps them (`partialEndVerdict`); otherwise
    // they go now rather than waiting an hour for the sweep, and before the
    // caller hears of the failure. A delete that fails leaves an orphan, which
    // the sweep takes.
    if (!stored && mode === 'parts' && written.length) {
      const can = canContinue({ proxied, validator, total: totalBytes, heldBytes: writtenBytes });
      const keepParts = !!partial && partialEndVerdict(endOf(failure, signal), can).keepParts;
      if (!keepParts) {
        await deleteRun(key, run).catch(() => {});
        if (partial) onPartial?.({ ...partial, run: undefined, heldBytes: 0 });
      }
    }
  }
}

/**
 * The first answer of a download from the start: the host itself, and through
 * `/api/audio` when the browser throws. `onProxied` hears when (and that) the
 * answer is the route's. Every failure names its end (`DownloadStopped`).
 */
async function openDownload(sourceUrl: string, signal: AbortSignal | undefined, onProxied: (at: number) => void): Promise<Response> {
  try {
    return await fetch(sourceUrl, { signal, credentials: 'omit', mode: 'cors' });
  } catch (e) {
    // An abort is the user cancelling and must stay distinguishable.
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
  }
  // A CORS refusal and an offline device are the same TypeError here. Retry
  // through us EITHER WAY, and ask which it was only if that throws too.
  //
  // THE PROBE IS NOT A GATE. It used to be — "only a host that answered may be
  // retried through us" — and it failed on hosts that were up: reported
  // 2026-09-28 as "No connection — this device could not reach
  // dts.podtrac.com." above a transport playing that very episode. A
  // `no-cors` HEAD rejects for more than a dead network: a host that refuses
  // HEAD (op3.dev does), a redirect hop to `http:` (blocked as mixed content,
  // while `<audio>` is auto-upgraded), a redirect chain slower than the
  // probe's own timeout. Every one of those denied the proxy to a download it
  // would have saved. And the gate protected nothing: an offline device cannot
  // reach our server either, so its retry fails locally, costing us nothing.
  let res: Response;
  try {
    const at = Date.now();
    res = await fetch(proxiedAudioUrl(sourceUrl), { signal, credentials: 'omit' });
    onProxied(at);
  } catch (e2) {
    if (e2 instanceof DOMException && e2.name === 'AbortError') throw e2;
    // Neither the host nor our route could be fetched. NOW ask: a `no-cors`
    // HEAD resolves whenever the host answered at all, so it tells an offline
    // device from an outage of ours. It fails towards "No connection", the
    // harmless wrong answer.
    if (!(await hostAnswers(sourceUrl, signal))) {
      throw new DownloadStopped(downloadFailureMessage(hostOf(sourceUrl), false), 'connection');
    }
    // Our own route is unreachable while the host is not. Say what is true
    // rather than blaming the host, whose only sin is a missing header.
    throw new DownloadStopped('Could not reach this app’s server to fetch the episode.', 'connection');
  }
  if (res.ok) return res;
  // The route answers the host's 404 verbatim and 502 for anything else, so
  // a miss stays a fact about the feed rather than an outage of ours.
  if (res.status === 404) throw new DownloadStopped(`${hostOf(sourceUrl)} no longer has this episode.`, 'other');
  if (res.status === 413) throw new DownloadRefused('This episode is too large to download.');
  // Our own per-client limit, not the host's policy. DOWNLOAD ALBUM queues
  // one track after another, so a short album from a host that sends no
  // CORS header passes the route's 6/min, and blaming the host for that is
  // a claim about a server that did nothing wrong.
  if (res.status === 429) {
    throw new DownloadStopped('Too many downloads through this app in one minute — wait a minute, then retry.', 'connection');
  }
  // We reached our own server and IT could not read the host — so the host
  // is still the subject. But a 502 is also what the route answers for a
  // host that is DOWN (DNS failure, refused, timed out), and "does not let
  // other apps save its audio" is then a claim about a policy the host
  // never stated. The direct fetch no longer asks first, so ask now: a host
  // that answers us refused a datacentre IP; one that does not is down, or
  // this device is off the network — "No connection" either way.
  const reachable = res.status === 502 ? await hostAnswers(sourceUrl, signal) : true;
  throw new DownloadStopped(downloadFailureMessage(hostOf(sourceUrl), reachable), reachable ? 'other' : 'connection');
}

/** The saved prefix of one run (`heldPrefix`), and how many parts the run has
 *  in all. `null` when it has none, or the store cannot be read. */
async function savedRun(key: string, run: string): Promise<{ parts: StoredPart[]; bytes: number; stored: number } | null> {
  try {
    const all = await runParts(key, run);
    const held = heldPrefix(all);
    if (!held.parts) return null;
    return { parts: all.slice(0, held.parts), bytes: held.bytes, stored: all.length };
  } catch {
    return null;
  }
}

/** A broken read's end: the route's own end of a piece with no total cannot go
 *  on (`brokenReadMessage` says so); any other is the connection. */
function brokenReadEnd(proxied: boolean, pieceMs: number): PartialEnd {
  return proxied && pieceMs >= PROXY_PIECE_MS ? 'cannot-resume' : 'connection';
}

/**
 * How a download ended, from what it threw: a cancel (the signal) first, then
 * the end the error names, else `'other'`. The engine decides the `partials`
 * row from this, and `downloadBytes` its saved parts, with one rule
 * (`partialEndVerdict`).
 */
export function endOf(e: unknown, signal?: AbortSignal | null): PartialEnd {
  if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) return 'cancel';
  if (e instanceof DownloadStopped || e instanceof DownloadRefused) return e.end;
  return 'other';
}

/** What `downloadBytes` stored, for the record the caller writes. */
export interface StoredFile {
  /** The bytes of the file, measured. */
  sizeBytes: number;
  /** Set for a file stored as parts; absent for one Cache API entry. */
  store?: 'parts';
  partsRun?: string;
  storedType?: string;
}

/**
 * The blob URL for a stored download, or `null` if the bytes are gone.
 *
 * **`null` is not an error.** iOS evicts an origin's storage under pressure
 * without telling anyone, so a record whose bytes have vanished is an ordinary
 * state. The caller forgets the record and streams instead — which is what the
 * listener had before they pressed download.
 *
 * **The caller owns revoking the URL.** A leaked one pins the whole file in
 * memory for the life of the document.
 *
 * **The Blob's type is filtered here, not trusted** (`blobMediaType`): an entry
 * stored before #824 carries a direct download's raw host `content-type`, and
 * this URL is the app's origin, which holds the NWC string and the nsec — a
 * `text/html` file opened from the player in a new tab would run there. Only
 * an `audio/…` or `video/…` type passes; else the feed's `enclosureType`, else
 * `audio/mpeg`. Re-typing wraps the Blob (`new Blob([blob])`), which copies no
 * bytes.
 */
export async function getObjectUrl(key: string, enclosureType?: string | null): Promise<string | null> {
  if (!cachesAvailable()) return null;
  const cache = await caches.open(AUDIO_CACHE);
  const res = await cache.match(key);
  if (!res) return null;
  const blob = await res.blob();
  const type = blobMediaType(blob.type, enclosureType);
  return URL.createObjectURL(blob.type === type ? blob : new Blob([blob], { type }));
}

export async function deleteBytes(key: string): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    await cache.delete(key);
  } catch {
    // A delete that fails leaves bytes we can no longer reach. Nothing useful
    // to tell the user, and the record is removed either way.
  }
}

export async function clearAllBytes(): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    await caches.delete(AUDIO_CACHE);
    await caches.delete(ART_CACHE);
    await caches.delete(DOC_CACHE);
  } catch {
    // As above.
  }
}

/**
 * Fetch one of this app's own API routes and keep the response.
 *
 * Returns the request URL when it stored something, `null` otherwise. Failure is
 * swallowed: chapters and a transcript are extras, and a download without them
 * still plays. A non-ok response is deliberately NOT cached — a 404 or a 502
 * outlives the outage that produced it, and the loader would then show an empty
 * transcript as though the feed had none.
 */
export async function cacheDoc(requestUrl: string): Promise<string | null> {
  if (!cachesAvailable()) return null;
  try {
    const res = await fetch(requestUrl);
    if (!res.ok) return null;
    const cache = await caches.open(DOC_CACHE);
    await cache.put(requestUrl, res);
    return requestUrl;
  } catch {
    return null;
  }
}

/**
 * Read one of this app's own document URLs, NETWORK FIRST.
 *
 * The same rule the service worker applies to documents, and for the same
 * reason. Cache-first is the tempting shape — the bytes are already here — but
 * a cached chapters or transcript document has no version key, no expiry, and
 * is dropped only when the download is removed. So it is served forever: a
 * publisher who corrects a chapter never reaches anyone who downloaded the
 * episode, and since the chapter `url` became a live `href` that is a dead or
 * wrong link with no way back.
 *
 * **The cache answers only when the fetch REJECTS**, which is the network being
 * gone. A non-ok status is an ANSWER — our own route saying 404 or 502 — and
 * the caller handles it exactly as it does for an episode nobody downloaded.
 * Cheap and never throws: a browser with no Cache API, or nothing stored,
 * re-raises the original network failure so the caller's own `.catch` runs.
 */
export async function fetchDoc(requestUrl: string): Promise<Response> {
  try {
    return await fetch(requestUrl);
  } catch (networkError) {
    const hit = await matchDoc(requestUrl);
    if (hit) return hit;
    throw networkError;
  }
}

/**
 * The stored response for one of this app's own request URLs, or `null`.
 *
 * Cheap and never throws — a browser with no Cache API answers `null`. Prefer
 * `fetchDoc` at a read site; this is the raw lookup it is built on.
 */
export async function matchDoc(requestUrl: string): Promise<Response | null> {
  if (!cachesAvailable()) return null;
  try {
    const cache = await caches.open(DOC_CACHE);
    return (await cache.match(requestUrl)) ?? null;
  } catch {
    return null;
  }
}

export async function deleteDocs(requestUrls: string[]): Promise<void> {
  if (!cachesAvailable() || !requestUrls.length) return;
  try {
    const cache = await caches.open(DOC_CACHE);
    await Promise.all(requestUrls.map((u) => cache.delete(u)));
  } catch {
    // As above.
  }
}

/**
 * Store an episode's cover art, trying each candidate in order.
 *
 * **Every candidate must be an `/api/art` URL, which is same-origin.** A bare
 * cross-origin image fetch yields an opaque response, and an opaque response can
 * never become a blob URL — it would store bytes that read back empty.
 *
 * A LADDER, NOT ONE URL, for the reason `<PodcastCover>` already has a four-deep
 * `onError` chain: Podcast Index's `image` and `artwork` routinely disagree and
 * either can be broken. Measured 2026-09-09 on Homegrown Hits, the episode's own
 * cover is a 19 MB GIF that `/api/art` answers 502 for — so taking only the
 * first candidate meant no art at all, when the feed-level PNG was sitting right
 * behind it.
 *
 * Failure is swallowed at every rung: art is an extra, and a download without it
 * still plays. That is the same rule the artwork proxy is under everywhere else —
 * a failing route costs appearance and nothing more.
 */
export async function downloadImage(key: string, proxiedUrls: string[]): Promise<boolean> {
  if (!cachesAvailable()) return false;
  for (const url of proxiedUrls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const cache = await caches.open(ART_CACHE);
      await cache.put(key, res);
      return true;
    } catch {
      // Try the next rung.
    }
  }
  return false;
}

export async function getImageObjectUrl(key: string): Promise<string | null> {
  if (!cachesAvailable()) return null;
  try {
    const cache = await caches.open(ART_CACHE);
    const res = await cache.match(key);
    if (!res) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    return null;
  }
}

export async function deleteImage(key: string): Promise<void> {
  if (!cachesAvailable()) return;
  try {
    const cache = await caches.open(ART_CACHE);
    await cache.delete(key);
  } catch {
    // See above.
  }
}

/**
 * The next piece of a proxied download: `/api/audio?from=<from>`. A 429 (our
 * own per-client limit, shared with every other proxied download) or a fetch
 * that failed waits {@link PIECE_RETRY_MS} and asks again, {@link
 * PIECE_ATTEMPTS} times in all, so what is already held is not thrown away on
 * the first refusal. A 416 is the route saying the host cannot continue.
 */
async function fetchPiece(
  sourceUrl: string,
  from: number,
  total: number,
  signal?: AbortSignal,
): Promise<Response | 'cannot-resume'> {
  for (let attempt = 1; ; attempt += 1) {
    let res: Response | null = null;
    try {
      res = await fetch(proxiedAudioUrl(sourceUrl, from), { signal, credentials: 'omit' });
    } catch (e) {
      if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw e;
    }
    if (res?.ok && res.body) return res;
    if (res?.status === 416) return 'cannot-resume';
    res?.body?.cancel().catch(() => {});
    if (res?.status === 404) throw new DownloadStopped(`${hostOf(sourceUrl)} no longer has this episode.`, 'other');
    const again = res === null || res.status === 429 || res.status >= 500;
    if (!again || attempt >= PIECE_ATTEMPTS) {
      // A refusal that is not a range (a 4xx): the route cannot continue it.
      // Our own limit, a 5xx or no answer: the connection, which a retry (and
      // the next open) can continue from the saved bytes.
      throw new DownloadStopped(res?.status === 429
        ? 'Too many downloads through this app in one minute — wait a minute, then retry.'
        : brokeOffMessage(from, total), again ? 'connection' : 'cannot-resume');
    }
    await waitFor(PIECE_RETRY_MS, signal);
  }
}

/** `ms`, or less if `signal` aborts first (it then rejects as a cancel). */
function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancelled = () => new DOMException('cancelled', 'AbortError');
    if (signal?.aborted) { reject(cancelled()); return; }
    const onAbort = () => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'this host';
  }
}
