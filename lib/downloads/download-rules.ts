/**
 * The pure decisions the downloads feature rests on: what may be downloaded,
 * whether it fits, what a failure says, and when a second download may start.
 *
 * **This module must have NO IMPORTS AT ALL — not even a type-only relative
 * one.** `scripts/check-downloads.mjs` loads the SHIPPING module under
 * `node --experimental-strip-types`, and that only works while nothing here
 * needs resolving. A type-only import is erased by type-stripping, so it would
 * pass every other check while leaving this file one `type` deletion away from
 * breaking the script that pins it. `scripts/import-free.mjs` enforces it.
 *
 * That constraint costs one thing, and it is deliberate: {@link isDownloadable}
 * carries its own copy of the HLS test rather than calling `isHlsUrl`
 * (`lib/util.ts`), which is the app's one answer everywhere else. A second copy
 * drifts, so `check:downloads` has a section asserting the two agree about a
 * list of URLs including the near-misses. If that section ever fails, `isHlsUrl`
 * moved and this file follows it — never the other way round.
 */

/**
 * Reserve this much of the origin's quota, whichever is larger.
 *
 * Not politeness. This origin's `localStorage` holds the NWC spending
 * credential, the Spark mnemonic and the favorites baseline, and they share one
 * quota with these downloads. A full store on iOS Safari makes every subsequent
 * write fail — down to a one-byte `bmb:stream_on` — while reads keep working,
 * so nothing else looks wrong and a fresh profile never reproduces it. See the
 * `safeSet` reasoning in `docs/storage.md`.
 *
 * Both bounds are needed. The flat floor alone would refuse every download on a
 * small quota; the fraction alone leaves a few hundred kilobytes on one, which
 * is not a reserve.
 */
const HEADROOM_BYTES = 64 * 1024 * 1024;
const HEADROOM_FRACTION = 0.05;

/**
 * A hard ceiling on one download, enforced while the bytes stream in.
 *
 * `Content-Length` is a claim, and an endless source does not send one at all —
 * so a cap derived from it is no cap. `downloadBytes` accumulates chunks in an
 * in-memory array before it can write them, which means an unbounded source
 * takes the tab down rather than merely filling the disk. Same reasoning as
 * `lib/capped-body.ts`: a timeout bounds how LONG a fetch runs, never how many
 * bytes it returns.
 *
 * 600 MB is comfortably above a real episode — the largest measured on
 * 2026-09-09 was 193 MB — and far below anything that could be called a file.
 */
export const MAX_DOWNLOAD_BYTES = 600 * 1024 * 1024;

/** What `navigator.storage.estimate()` returns, as much of it as we read. */
export interface StorageEstimateLike {
  usage?: number;
  quota?: number;
}

/**
 * The request URL for an episode's chapters document.
 *
 * A BUILDER RATHER THAN TWO STRING LITERALS, and that is the whole reason it is
 * here. `useChapters` builds this URL to fetch, and the download builds it to
 * cache; the cache is keyed by the URL, so the two agreeing character for
 * character IS the feature. StableKraft's equivalent pair — the proxy-first and
 * direct-first domain lists — was hand-mirrored and drifted to 16 entries
 * against 14, and the symptom was "streams fine, won't download".
 *
 * Returns `null` when there is no document to ask for.
 */
export function chaptersRequestUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  return `/api/chapters?url=${encodeURIComponent(url)}`;
}

/** The same, for a transcript. `type` is part of the key because it is part of the request. */
export function transcriptRequestUrl(
  url: string | undefined | null,
  type?: string | null,
): string | null {
  if (!url) return null;
  return `/api/transcript?url=${encodeURIComponent(url)}${type ? `&type=${encodeURIComponent(type)}` : ''}`;
}

/**
 * The canonical key for an enclosure: the Cache API key the bytes are stored
 * under, and the key playback re-derives when it goes looking for them.
 *
 * **It must be idempotent.** `downloadKey(downloadKey(u))` is `downloadKey(u)`
 * for every input, because the play-side call is sometimes handed a URL that has
 * already been through here. A key that changes on re-derivation produces a
 * download that exists on disk and can never be found — with no error anywhere,
 * because both halves believe they are correct.
 *
 * Every normalization below changes NO BYTES ON THE WIRE: the URL this returns
 * fetches exactly what the input would have. That is the whole admission test.
 * In particular an analytics redirect (`podtrac.com/pts/redirect.mp3/…`,
 * `op3.dev/e/…`) is **not** unwrapped — it is part of the URL the host will
 * serve, and a signed CDN URL underneath one is not ours to rewrite.
 *
 * Returns `null` for anything that is not an absolute http(s) URL, which
 * includes `undefined`, junk, a relative path, and the `data:` / `blob:` /
 * `javascript:` schemes.
 */
export function downloadKey(rawUrl: string | undefined | null): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    // Not absolute, or not parseable at all. A relative path lands here, and it
    // has no host to fetch from.
    return null;
  }

  // An allowlist, never a denylist of bad schemes — the same rule `safeUrlAttr`
  // is under, for the same reason. `blob:` is already local and `data:` carries
  // its own bytes; neither is an enclosure to download.
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;

  // The app is https-only, so an http URL would fail the fetch anyway. Upgrading
  // also means a feed that switched to https mid-life does not orphan the
  // download it already wrote.
  if (u.protocol === 'http:') u.protocol = 'https:';

  // A fragment is never sent to the server, so two URLs differing only by one
  // name the same resource — and would otherwise download twice and store twice.
  u.hash = '';

  // `URL` already percent-encodes a literal space in the path, which is what
  // `fetch()` does too. Reading `.href` back is what makes this idempotent: the
  // second pass parses an already-encoded URL and re-serializes it unchanged.
  return u.href;
}

/**
 * Whether this enclosure can be downloaded as a file at all.
 *
 * Two refusals, and neither is about the network:
 *
 * - **HLS.** A `.m3u8` is a manifest listing segments, not audio. Downloading
 *   one stores a few hundred bytes of playlist and reports success — a green
 *   tick over nothing. (See the class comment on why this test is duplicated
 *   here rather than calling `isHlsUrl`.)
 * - **A live item — ANY `<podcast:liveItem>`, whatever its status.** Its
 *   enclosure is a stream URL, not a file: measured 2026-09-09, Homegrown Hits
 *   episode 150 sat at `status="pending"` pointing at
 *   `stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3`, an endless
 *   icecast stream. Refusing only `'live'` let the button offer it, and an
 *   endless source has no `Content-Length`, so nothing downstream could size it
 *   either — `downloadBytes` accumulates chunks in memory, so it would have
 *   grown until the tab died. `MAX_DOWNLOAD_BYTES` is the backstop for that;
 *   this is the fix.
 *
 *   `'ended'` is refused too, and that is the deliberate direction to be wrong
 *   in. A publisher who keeps the recording republishes it as an ordinary
 *   `<item>`; an ended `liveItem` usually still names the dead stream. The cost
 *   of refusing one is that a single episode cannot be downloaded. The cost of
 *   allowing one is a download that never finishes, on the connection this
 *   feature exists to spare.
 */
export function isDownloadable(
  rawUrl: string | undefined | null,
  liveStatus?: string | null,
): boolean {
  return enclosureKind(rawUrl, liveStatus) === 'file';
}

/**
 * What an enclosure IS, for a control that must treat each kind differently:
 * `'file'` (`isDownloadable`), `'stream'` (an HLS manifest — it PLAYS, so it
 * can be queued, but there is no file to keep), `'live'` (any
 * `<podcast:liveItem>`, for the reasons above) and `'none'` (no URL a key can
 * be made of). DOWNLOAD + QUEUE ALL queues a stream and fetches only a file
 * (Chad, 2026-12-05, on an HLS `<item>`: "you can queue it, but you can't
 * download").
 */
export type EnclosureKind = 'file' | 'stream' | 'live' | 'none';

export function enclosureKind(
  rawUrl: string | undefined | null,
  liveStatus?: string | null,
): EnclosureKind {
  const key = downloadKey(rawUrl);
  if (!key) return 'none';
  if (liveStatus) return 'live';
  // Must agree with `isHlsUrl` in lib/util.ts — pinned by check:downloads.
  if (/\.m3u8(\?|#|$)/i.test(key)) return 'stream';
  return 'file';
}

/**
 * Is there room for a download of `bytes`?
 *
 * Three answers, and **`'unknown'` allows the download**. That is the load-
 * bearing one: `navigator.storage.estimate()` is absent on older iOS, which is
 * the platform this app is mostly listened on, so answering `'no'` there is a
 * button that does nothing with no explanation — indistinguishable from a
 * broken one. Let a real `QuotaExceededError` be the answer instead.
 *
 * `'no'` means refuse and say so. It is never an instruction to evict: a
 * download is something the listener chose to keep, and deleting one to make
 * room for another is a decision they did not ask for.
 */
export function roomVerdict(
  estimate: StorageEstimateLike | null | undefined,
  bytes: number | null | undefined,
): 'yes' | 'no' | 'unknown' {
  if (!estimate) return 'unknown';
  const { usage, quota } = estimate;
  if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) return 'unknown';
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return 'unknown';
  const used = typeof usage === 'number' && Number.isFinite(usage) ? usage : 0;
  const headroom = Math.max(HEADROOM_BYTES, quota * HEADROOM_FRACTION);
  return used + bytes + headroom <= quota ? 'yes' : 'no';
}

/**
 * The app's own URL for an enclosure a host would not hand to the browser.
 *
 * `encodeURIComponent`, never a bare append. An enclosure routinely carries its
 * own query string — the Simplecast vector in `check:downloads` has
 * `?aid=rss_feed&awEpisodeId=…&feed=…` — so appending it raw would let the
 * FEED author add parameters to OUR route, and `searchParams.get('url')` would
 * then read a truncated address. `chaptersRequestUrl` and
 * `transcriptRequestUrl` above encode for the same reason.
 *
 * Relative, not absolute: the route is same-origin by construction, so there is
 * no origin to get wrong and no CORS question to answer on the way back.
 */
export function proxiedAudioUrl(sourceUrl: string, from = 0): string {
  const base = `/api/audio?url=${encodeURIComponent(sourceUrl)}`;
  // `from` is a byte count this client counted itself, never feed text; the
  // route parses it again (`parseResumeFrom`) all the same.
  return Number.isSafeInteger(from) && from > 0 ? `${base}&from=${from}` : base;
}

/**
 * The header `/api/audio` states its body's length on — and it is NOT
 * `Content-Length`, because the route can no longer send that one.
 *
 * **Next 15.5.29 drops `content-length`, `content-encoding` and
 * `transfer-encoding` from EVERY route handler's response** (`FORBIDDEN_HEADERS`
 * in `next/dist/server/send-response.js`, its fix for GHSA-pc58-hwjq-p385), and
 * 16.4.5, 16.4.6 and the 16.5 canary drop them too, so this is where Next is
 * going, not a regression to wait out. Production answered `/api/audio` with no
 * length from #662 (2026-11-22): the progress bar lost its denominator, the
 * second room check stopped running, and nothing on the wire said how many
 * bytes a whole file is. A header Next does not know passes untouched, and the
 * route is same-origin, so the client reads it with no
 * `Access-Control-Expose-Headers`. `check:audiowire` drives Next's REAL
 * `sendResponse` and fails the day this length stops reaching the client.
 */
export const PROXY_LENGTH_HEADER = 'X-Expected-Length';

/** A header value that is a whole, positive byte count — anything else is no claim. */
function byteCount(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The length `/api/audio` may promise for the body it is about to stream, read
 * from the HOST's headers: `null` when it can promise none.
 *
 * Only when the bytes arrive as the host sent them. `fetch` DECODES a
 * `Content-Encoding`, so the declared length is then the COMPRESSED size: a
 * browser enforcing it would stop short and keep a truncated file as complete,
 * and {@link endedShort} would call a whole file truncated. Any encoding at all,
 * `identity` included, promises nothing — the safe direction to be wrong in,
 * since the cost is a progress bar without a denominator.
 */
export function proxyBodyLength(upstream: { get(name: string): string | null }): number | null {
  if (upstream.get('content-encoding')?.trim()) return null;
  return byteCount(upstream.get('content-length'));
}

/**
 * Every header `/api/audio` answers a streamed body with. One builder, so
 * `check:audiowire` sends exactly the headers the route sends.
 *
 * - **`application/octet-stream`, never the host's `Content-Type`**: `audio/*`
 *   verbatim would let a hostile host pick our type. The client only ever makes
 *   a Blob of it, and `nosniff` stops the browser inferring anything else.
 * - **The length on {@link PROXY_LENGTH_HEADER}**, and on `Content-Length` as
 *   well. Next 15.5.29+ drops the second on the way out; it is kept for a server
 *   that passes it, because there the browser itself refuses a short body.
 * - **`no-store`**: the URL carries a third party's address and the body is
 *   someone's episode.
 */
export function audioProxyHeaders(
  upstream: { get(name: string): string | null },
  piece: PieceVerdict | null = null,
): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('X-Content-Type-Options', 'nosniff');
  // A piece's length is the host's `Content-Range`, checked by `pieceVerdict`.
  const length = piece?.ok ? piece.length : proxyBodyLength(upstream);
  if (length !== null) {
    headers.set(PROXY_LENGTH_HEADER, String(length));
    headers.set('Content-Length', String(length));
  }
  // The whole file's length and where this body starts, so the client can ask
  // for the rest (`resumeVerdict`). The first answer starts at 0 and its total
  // is its own length.
  const total = piece?.ok ? piece.total : length;
  if (total !== null) headers.set(PROXY_TOTAL_HEADER, String(total));
  headers.set(PROXY_START_HEADER, String(piece?.ok ? piece.start : 0));
  const validator = sourceValidator(upstream);
  if (validator !== null) headers.set(PROXY_VALIDATOR_HEADER, validator);
  headers.set('Cache-Control', 'no-store');
  return headers;
}

/**
 * How many bytes a download response says it will deliver, or `null` when it
 * says nothing usable. It is the progress bar's denominator and the second room
 * check's number.
 *
 * Through `/api/audio` it is {@link PROXY_LENGTH_HEADER} first, then
 * `Content-Length` for a server that still sends one. Straight from a host it
 * is `Content-Length` ONLY: our header means "the route promised this", and a
 * host that happened to send one promised nothing.
 */
export function statedDownloadBytes(
  headers: { get(name: string): string | null },
  proxied: boolean,
): number | null {
  return (proxied ? byteCount(headers.get(PROXY_LENGTH_HEADER)) : null) ?? byteCount(headers.get('content-length'));
}

/**
 * Whether a download through `/api/audio` ENDED SHORT of the length it stated.
 *
 * While `Content-Length` was on the wire, the browser refused a short body by
 * itself. Nothing on the wire states a length now, so the client counts. Next on
 * Node still destroys the socket when the body errors mid-stream (measured
 * 2026-11-22: the read rejects with `UND_ERR_SOCKET` on 15.5.28 and 15.5.29), but
 * a stream that ends CLEANLY with bytes missing — anything between the function
 * and the browser closing it early — would otherwise read as a whole file and
 * get a green tick.
 *
 * **Proxied responses only.** The route states a length only for bytes passed
 * through as sent ({@link proxyBodyLength}). A host's own `Content-Length` may
 * be the compressed size of a body `fetch` decoded, and gzip makes an mp3
 * LARGER, so the decoded file can be shorter than the header and still whole.
 */
export function endedShort(proxied: boolean, receivedBytes: number, statedBytes: number | null): boolean {
  return proxied && statedBytes !== null && receivedBytes < statedBytes;
}

/**
 * The other way a proxied file can disagree with its stated total: MORE bytes
 * than it said. Each piece's `Content-Range` states the whole file's size, but
 * nothing counts a host's body against it — Next strips `Content-Length`, so
 * the browser cannot either. A longer file is not the episode: refused, never
 * stored as whole (#813's security review). A host's own answer is not judged:
 * a gzipped body decodes to a different length than its header.
 */
export function endedLong(proxied: boolean, receivedBytes: number, statedBytes: number | null): boolean {
  return proxied && statedBytes !== null && receivedBytes > statedBytes;
}

/**
 * What to say when the enclosure fetch threw.
 *
 * **A blocked host and a dead network are the SAME `TypeError`**, and saying
 * "Could not reach mmmusic.show" for both was wrong in the case that actually
 * happens. Reported from an iPhone on 2026-09-20: the show streamed perfectly
 * while its DOWNLOAD chip read "Could not reach", which names the one cause
 * that was not true — the host was up and serving the same 90 MB file to the
 * `<audio>` element two inches below the message.
 *
 * `<audio src>` needs no CORS header and `fetch()` does, so a host that omits
 * `Access-Control-Allow-Origin` plays and cannot be saved. Measured that day:
 * op3.dev, libsyn, megaphone, transistor and buzzsprout all send it;
 * `mmmusic.show`, `anchor.fm` and `mp3s.nashownotes.com` do not. **The note in
 * `downloads-cache.ts` claiming five-of-five hosts send it was a sample that
 * happened to miss self-hosted shows**, which V4V podcasts often are.
 *
 * `reachable: false` is said only when `/api/audio` ALSO threw or answered
 * 502 — the HEAD probe words a failure and never gates the retry through us,
 * because it rejects on some hosts that are up (docs/downloads.md, 2026-09-28).
 *
 * `reachable` comes from a `no-cors` HEAD to the same URL, which is the exact
 * discriminator and costs one round trip: an opaque response RESOLVES whenever
 * the server answered at all — any status, 405 included — and rejects only when
 * the device could not get there. `navigator.onLine` cannot do this job: it
 * reports whether an interface exists, so it is `true` on a captive portal and
 * on wifi with no route out.
 *
 * Neither message says "try again". A CORS policy will not change on a retry,
 * and telling someone to repeat a thing that cannot work is how a one-off
 * refusal becomes a habit of distrusting the button.
 */
export function downloadFailureMessage(host: string, reachable: boolean): string {
  const where = host || 'this host';
  return reachable
    ? `${where} does not let other apps save its audio. You can still play and boost this episode.`
    : `No connection — this device could not reach ${where}.`;
}

/**
 * Where one track of an album stands, as far as downloading it is concerned.
 *
 * `'active'` is queued or downloading. `'none'` includes a FAILED track, because
 * pressing the album control again is how a failure is retried.
 */
export type AlbumTrackState = 'none' | 'active' | 'done';

export interface AlbumTrack {
  /** The enclosure URL as the feed wrote it. */
  url: string | null | undefined;
  liveStatus?: string | null;
  /** The feed's `<enclosure length>` — a HINT, routinely absent or `0`. The
   *  engine passes the host's stated total instead when a saved part exists. */
  bytes?: number | null;
  /** Bytes of this file already saved as parts that a press CONTINUES from
   *  (`heldPrefix`): a press fetches only the rest, so only the rest is charged. */
  held?: number | null;
  state: AlbumTrackState;
}

export interface AlbumPlan {
  /** Indexes into the input, in the order given, of the tracks a press fetches. */
  fetch: number[];
  /** The summed size of `fetch`, counting only the tracks that state one. */
  knownBytes: number;
  /** How many of `fetch` state no usable size. */
  unknownSize: number;
  /** Tracks already on the device. */
  done: number;
  /** Tracks queued or downloading right now. */
  active: number;
  /** Distinct downloadable tracks: `fetch.length + done + active`. */
  total: number;
}

/**
 * What pressing DOWNLOAD ALBUM would fetch, and what it would cost.
 *
 * **One plan feeds both the number on the control and the press**, which is the
 * boost modal's rule pointed at data instead of sats: a total computed by the
 * surface and a list computed by the engine can disagree, and then the listener
 * agreed to one spend and got another. `DownloadManager.planAlbum` is the one
 * caller; the control renders its answer and `downloadAlbum` re-asks it at the
 * moment of the press.
 *
 * The obvious version — "sum every `<enclosure length>` and fetch every track" —
 * is wrong four ways, and each is a vector in `check:downloads`:
 *
 * - **A track already on the device costs nothing.** Counting it states a spend
 *   the press will not make, which on the second press of a half-downloaded
 *   album is most of the number.
 * - **A duplicate URL is ONE file.** `download()` already refuses a second copy
 *   by key, so a feed that lists the same enclosure twice would be charged twice
 *   and fetched once.
 * - **A track that can never be downloaded is not part of the album here** —
 *   a live item or an HLS manifest. `isDownloadable` is the one answer, so the
 *   album and the single-track button can never disagree about a row.
 * - **An absent or `0` size is UNKNOWN, never zero.** The same rule as the
 *   single-track button: "0 MB" beside a real file is worse than silence, and a
 *   sum that quietly treats a missing size as nothing understates the spend by
 *   exactly the tracks nobody measured. `unknownSize` lets the surface say so.
 * - **A track that kept saved parts costs only the REST** (`held`, PR 4 of
 *   #821): the press continues from them, so charging the whole file states a
 *   spend it will not make, and its room check asks for room the bytes on disk
 *   already take.
 *
 * No album is too large to offer. What makes this safe is not a cap but the
 * number shown before the press — the reason bulk download was left out at
 * first was that it spends "without a screen in front of" the listener, and a
 * stated total plus a confirmation is that screen.
 */
export function albumPlan(tracks: AlbumTrack[]): AlbumPlan {
  const plan: AlbumPlan = { fetch: [], knownBytes: 0, unknownSize: 0, done: 0, active: 0, total: 0 };
  const seen = new Set<string>();
  tracks.forEach((t, i) => {
    if (!isDownloadable(t.url, t.liveStatus)) return;
    // Non-null: `isDownloadable` already required a key.
    const key = downloadKey(t.url) as string;
    if (seen.has(key)) return;
    seen.add(key);
    plan.total += 1;
    if (t.state === 'done') { plan.done += 1; return; }
    if (t.state === 'active') { plan.active += 1; return; }
    plan.fetch.push(i);
    if (typeof t.bytes === 'number' && Number.isFinite(t.bytes) && t.bytes > 0) plan.knownBytes += restBytes(t.bytes, t.held);
    else plan.unknownSize += 1;
  });
  return plan;
}

/** One row of NEW EPISODES, as DOWNLOAD + QUEUE ALL reads it. */
export interface BatchRow extends AlbumTrack {
  /** The item guid. The press loads the feed's own episode BY guid, so a row
   *  without one can never be queued or downloaded — the row's own QUEUE and
   *  DOWNLOAD refuse it for the same reason. */
  guid?: string | null;
  /** It is in the listen queue already: the press takes no new place for it
   *  (`batchStep` skips 'enqueue'). */
  queued?: boolean;
}

export interface BatchPlan extends AlbumPlan {
  /** Indexes into the input, IN LIST ORDER, of every row a press works on:
   *  `fetch` plus the rows already on the device or downloading. */
  rows: number[];
  /** Rows the press could work on but the listen queue has no room for: the
   *  first one the queue cannot take, and every workable row after it. Not in
   *  `rows`, not charged. */
  overRoom: number;
  /** Of `rows`, the streams (an HLS manifest): queued, never fetched, never
   *  charged. Each takes a place in the queue like any row. */
  streams: number[];
  /** Rows the press leaves on the list, and why, IN LIST ORDER: a live item,
   *  a row with nothing to load or play (no guid, no URL), the same file as an
   *  earlier row. Not in `rows`, not in `overRoom`. The line under the button
   *  names them, so the count never disagrees with the list unexplained. */
  left: { index: number; why: BatchLeftWhy }[];
}

/** Why DOWNLOAD + QUEUE ALL leaves a row on the list. */
export type BatchLeftWhy = 'live' | 'unplayable' | 'same-file';

/**
 * What DOWNLOAD + QUEUE ALL on Favorites › NEW EPISODES would work on, and what
 * it would cost (#793).
 *
 * **The cost is `albumPlan`'s, not a second sum.** The rows go through the same
 * function the album control uses, so the four ways the obvious total is wrong
 * (a stored episode charged, a duplicate URL charged twice, a live item or an
 * HLS manifest counted, a missing size read as zero) are closed here by the
 * same code. A row with no guid is handed over as having no URL, which is how
 * `albumPlan` already leaves out a row it cannot download.
 *
 * `rows` is what the press walks, in the order the list shows them (newest
 * first, Chad's choice on 2026-12-05). A row already on the device is IN it —
 * it costs nothing, but it still goes to the queue and leaves the list.
 *
 * **`room` is the listen queue's room left, and the plan stops where the run
 * stops** (#800). The run stops BEFORE the first row the queue cannot take
 * (`batchStep` 'stop-queue-full'), so a row from there on is never fetched. A
 * plan over the whole list charged those rows anyway: the size in the question
 * and the room check before the press counted downloads that cannot happen, so
 * a long list could be refused for space the run would never use. Capped at 12
 * rows the list never outgrew the queue; since every row shows, it can.
 */
export function newEpisodesBatchPlan(rows: BatchRow[], room: number = Infinity): BatchPlan {
  const tracks = rows.map((r) => (r.guid ? r : { ...r, url: null }));
  const order: number[] = [];
  const streams: number[] = [];
  const left: BatchPlan['left'] = [];
  const seen = new Set<string>();
  let places = room;
  let overRoom = 0;
  tracks.forEach((t, i) => {
    const kind = enclosureKind(t.url, t.liveStatus);
    if (kind === 'none') { left.push({ index: i, why: 'unplayable' }); return; }
    if (kind === 'live') { left.push({ index: i, why: 'live' }); return; }
    const key = downloadKey(t.url) as string;
    if (seen.has(key)) { left.push({ index: i, why: 'same-file' }); return; }
    seen.add(key);
    if (overRoom > 0 || (!t.queued && places <= 0)) { overRoom += 1; return; }
    if (!t.queued) places -= 1;
    order.push(i);
    if (kind === 'stream') streams.push(i);
  });
  // The cost is `albumPlan`'s, over the rows the press takes and no other. A
  // stream is not downloadable, so `albumPlan` neither fetches nor charges it.
  const taken = new Set(order);
  const plan = albumPlan(tracks.map((t, i) => (taken.has(i) ? t : { ...t, url: null })));
  return { ...plan, rows: order, overRoom, streams, left };
}

/**
 * Is this enclosure a video file? The type Podcast Index states decides when it
 * says `audio/…` or `video/…`; with no type (or another one), the file name
 * does. An HLS manifest is not answered here: `isDownloadable` already refuses
 * it.
 */
export function isVideoEnclosure(url: string | null | undefined, type?: string | null): boolean {
  const t = (type ?? '').trim().toLowerCase();
  if (t.startsWith('audio/')) return false;
  if (t.startsWith('video/')) return true;
  const key = downloadKey(url);
  if (!key) return false;
  try {
    return /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(new URL(key).pathname);
  } catch {
    return false;
  }
}

/** One row of a `musicL` playlist, as DOWNLOAD PLAYLIST reads it. */
export interface PlaylistRow extends AlbumTrack {
  /** The enclosure's MIME type, when the record states one. */
  type?: string | null;
  /** `Episode.unresolved`: the playlist page could not resolve this row. */
  unresolved?: string | null;
}

/** Why a playlist row is left out of DOWNLOAD PLAYLIST, counted per reason. */
export interface PlaylistSkipped {
  /** Podcast Index has no record of the track (or the row has no file). */
  missing: number;
  /** Podcast Index could not be asked when the page was read. */
  unasked: number;
  /** The track is a video file. This feature stores audio. */
  video: number;
  /** A live item or an HLS stream: `isDownloadable` refuses it. */
  other: number;
}

export interface PlaylistPlan extends AlbumPlan {
  skipped: PlaylistSkipped;
}

/**
 * What DOWNLOAD PLAYLIST would fetch, what it would cost, and what it leaves
 * out (Chad, 2026-12-10: "I should be able to download playlist also").
 *
 * **The cost is `albumPlan`'s, not a second sum**, so the album's four rules
 * hold by the same code (a stored track costs nothing, one URL listed twice is
 * one file, a live item or HLS manifest is out, a missing size is unknown and
 * never zero). A playlist adds two kinds of row an album does not have, and the
 * naive "every row with a file" is wrong about both:
 *
 * - **An unresolved row** (`Episode.unresolved`, an empty enclosure): Podcast
 *   Index has no record of it, or could not be asked. It is left out and
 *   COUNTED, so the question can say how many tracks the press will not get.
 * - **A video track.** A playlist lists items from many feeds, and some are
 *   video. A video file is many times the size of the song, and this feature
 *   stores audio for listening, so it is left out and counted too.
 */
export function playlistPlan(rows: PlaylistRow[]): PlaylistPlan {
  const skipped: PlaylistSkipped = { missing: 0, unasked: 0, video: 0, other: 0 };
  const tracks = rows.map((r) => {
    if (r.unresolved === 'could-not-ask') { skipped.unasked += 1; return { ...r, url: null }; }
    if (r.unresolved || !r.url) { skipped.missing += 1; return { ...r, url: null }; }
    if (isVideoEnclosure(r.url, r.type)) { skipped.video += 1; return { ...r, url: null }; }
    if (!isDownloadable(r.url, r.liveStatus)) skipped.other += 1;
    return r;
  });
  return { ...albumPlan(tracks), skipped };
}

/** What the press knows about ONE row at a step. */
export interface BatchRowFacts {
  /** The feed answered with this episode (`loadEpisodeFromFeed`). */
  loaded: boolean;
  /** Its bytes are on this device: a download record exists. */
  stored: boolean;
  /** It is in the listen queue. */
  queued: boolean;
  /** The listen queue is at its cap. */
  queueFull: boolean;
  /** `roomVerdict` for this episode's stated size; `'unknown'` allows. */
  room: 'yes' | 'no' | 'unknown';
  /** A download of it ran in this press and did not end stored. */
  downloadTried: boolean;
  /** Adding it to the queue ran in this press and it is not queued. */
  enqueueTried: boolean;
  /** Its enclosure is a stream (`enclosureKind` 'stream', an HLS manifest):
   *  it goes to the queue and leaves the list with no download step. */
  streamOnly?: boolean;
  /** The download that ran failed because the device would not STORE it
   *  (`DownloadState.reason === 'no-space'`): every later row would fail the
   *  same way, after spending its whole file. */
  noSpace?: boolean;
}

export type BatchStep =
  | 'download'
  | 'enqueue'
  | 'remove'
  /** Stop the whole press: the queue cannot take this episode. */
  | 'stop-queue-full'
  /** Stop the whole press: this episode does not fit, so the next ones will
   *  not either. */
  | 'stop-no-room'
  /** Leave this row on the list and go on with the next. */
  | 'leave-not-loaded'
  | 'leave-download-failed'
  | 'leave-not-queued';

/**
 * The next thing DOWNLOAD + QUEUE ALL does for one row.
 *
 * The press does three things the listener did by hand — download, add to the
 * queue, remove the row — and the whole safety of it is in WHEN the third one
 * may happen. **A row leaves the list only when its episode is on the device
 * AND in the queue.** The list is the listener's own to-do list: a row removed
 * any earlier is an episode that is neither downloaded nor queued, and its mark
 * has already moved past it, so nothing ever shows it again.
 *
 * The obvious version runs the three steps in order and removes the row at the
 * end. `check:downloads` replays every vector against it, and it is wrong three
 * ways:
 *
 * - **A failed download removed the row.** The listener reads that as done.
 * - **A full queue still downloaded.** That spends a hundred-odd megabytes on an
 *   episode the queue then refuses — the one spend this press may never make, so
 *   a full queue stops it BEFORE the download.
 * - **No room meant one failure per remaining row.** Every later download would
 *   be refused the same way, so it stops once, with one sentence. That holds
 *   for a refusal that comes LATE too: the estimate said yes (a browser limit
 *   bigger than the free disk, or no estimate at all) and the store refused
 *   the bytes (`noSpace`). A network failure is not that: the next row may
 *   well download, so the run goes on.
 *
 * An episode already in the queue (added by hand before the press) still has to
 * be DOWNLOADED before its row goes: "in the queue" is half of what was asked.
 */
export function batchStep(f: BatchRowFacts): BatchStep {
  if (!f.loaded) return 'leave-not-loaded';
  // A stream: queued, never downloaded, and device space is not its concern.
  if (f.streamOnly) {
    if (f.queued) return 'remove';
    if (f.queueFull) return 'stop-queue-full';
    if (f.enqueueTried) return 'leave-not-queued';
    return 'enqueue';
  }
  if (f.stored && f.queued) return 'remove';
  if (!f.stored) {
    if (f.downloadTried) return f.noSpace ? 'stop-no-room' : 'leave-download-failed';
    if (!f.queued && f.queueFull) return 'stop-queue-full';
    if (f.room === 'no') return 'stop-no-room';
    return 'download';
  }
  // The cap first: an add the queue refused because it filled meanwhile is a
  // reason to stop, not a fault in this one episode.
  if (f.queueFull) return 'stop-queue-full';
  if (f.enqueueTried) return 'leave-not-queued';
  return 'enqueue';
}

/** As much of a `DownloadRecord` as grouping reads. Structural, because this
 *  module may import nothing — not even that type. */
export interface GroupableDownload {
  key: string;
  feedGuid?: string;
  feedId?: number;
  createdAt: number;
}

/** One entry on `/downloads`: a download on its own, or a show's downloads. */
export type DownloadListItem<T extends GroupableDownload> =
  | { kind: 'one'; record: T }
  | { kind: 'show'; id: string; records: T[] };

/**
 * `/downloads` as the listener reads it: a show with two or more downloads is
 * ONE entry that opens, and everything else is a row.
 *
 * Asked for from an iPhone after the first DOWNLOAD ALBUM: fourteen Tinderbox
 * rows, each saying "Tinderbox", pushed every other download off the screen.
 *
 * **The show is the item's OWN parent feed** — `feedGuid`, else `feedId` — for
 * the reason `DownloadRecord.feedGuid` documents: a `musicL` playlist lists
 * tracks from other feeds, so its tracks group under their real albums rather
 * than under the playlist that happened to list them.
 *
 * **A record that names no show is never grouped.** The obvious version —
 * group by `r.feedGuid` — puts every record without one into a single bucket
 * keyed `undefined`, so unrelated downloads from different shows arrive as one
 * nameless entry. `feedId` must be a positive integer to count, because `0` is
 * what a missing number becomes on the way through a form.
 *
 * **Orders.** Entries are newest first by their NEWEST download, so the page
 * still opens on what was just saved. Inside a show, downloads are in the order
 * they were TAKEN — DOWNLOAD ALBUM queues in the album page's order, so an album
 * downloaded whole reads in album order, and it needs no field the records
 * already on a phone do not have. An album taken one track at a time out of
 * order reads in that order; the record holds no track number to do better.
 * Every tie falls to the key, so the page never reorders between two renders.
 */
export function groupDownloads<T extends GroupableDownload>(records: T[]): DownloadListItem<T>[] {
  const showOf = (r: T): string | null => {
    if (r.feedGuid) return `guid:${r.feedGuid}`;
    if (typeof r.feedId === 'number' && Number.isInteger(r.feedId) && r.feedId > 0) return `id:${r.feedId}`;
    return null;
  };
  const byKey = (a: T, b: T) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

  const shows = new Map<string, T[]>();
  for (const r of records) {
    const id = showOf(r);
    if (id) shows.set(id, [...(shows.get(id) ?? []), r]);
  }

  const items: Array<{ item: DownloadListItem<T>; newest: number; tie: string }> = [];
  for (const r of records) {
    const id = showOf(r);
    const members = id ? shows.get(id)! : null;
    if (!id || !members || members.length < 2) {
      items.push({ item: { kind: 'one', record: r }, newest: r.createdAt, tie: r.key });
      continue;
    }
    // Once per show: the first member met emits it.
    if (members[0] !== r) continue;
    const inOrder = [...members].sort((a, b) => a.createdAt - b.createdAt || byKey(a, b));
    items.push({
      item: { kind: 'show', id, records: inOrder },
      newest: Math.max(...members.map((m) => m.createdAt)),
      tie: id,
    });
  }
  return items
    .sort((a, b) => b.newest - a.newest || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0))
    .map((x) => x.item);
}

/** As much of a record as the search box of `/downloads` reads. */
export interface NamedDownload extends GroupableDownload {
  title: string;
  feedTitle?: string;
}

/** The name a show's entry carries. */
export function downloadGroupName(records: readonly NamedDownload[]): string {
  return records.find((r) => r.feedTitle)?.feedTitle ?? records[0]?.title ?? '';
}

/** One entry that the words found, and why. */
export interface FoundDownload<T extends NamedDownload> {
  /** The entry as it is drawn: a show found by a song holds the found songs ONLY. */
  item: DownloadListItem<T>;
  /** Every download of the show, also those the words hide. */
  all: T[];
  /** `'song'`: only downloads inside the show matched, so it opens by itself. `'artist'`: the
   *  name on the entry does not hold the words, so the entry says the artist. */
  by: 'name' | 'song' | 'artist';
}

/**
 * `/downloads` narrowed by the words in its search box; with no words, every entry.
 *
 * Grouped FIRST, then narrowed. The other way round, one found song of a fourteen-track album is a
 * group of one, so it became a plain row and lost its album, and an album found by its name
 * and by one song could not be told from one found by the song alone.
 *
 * **`item.records` is what the entry's DELETE takes, so a hidden song is never in it.** An album
 * found by its name or artist hides nothing: it holds all its downloads.
 *
 * `finds` is `filterFinds` (lib/text-filter.ts) with the words in it: this module imports nothing.
 */
export function findDownloads<T extends NamedDownload>(
  records: T[],
  finds: (...texts: (string | undefined)[]) => boolean,
  artistOf: (r: T) => string | undefined,
): FoundDownload<T>[] {
  const out: FoundDownload<T>[] = [];
  for (const item of groupDownloads(records)) {
    if (item.kind === 'one') {
      const r = item.record;
      if (finds(r.title, r.feedTitle)) out.push({ item, all: [r], by: 'name' });
      else if (finds(r.title, r.feedTitle, artistOf(r))) out.push({ item, all: [r], by: 'artist' });
      continue;
    }
    const all = item.records;
    const name = downloadGroupName(all);
    if (finds(name)) { out.push({ item, all, by: 'name' }); continue; }
    const artist = all.map(artistOf).find(Boolean);
    if (finds(name, artist)) { out.push({ item, all, by: 'artist' }); continue; }
    const songs = all.filter((r) => finds(r.title, name, artist));
    if (songs.length) out.push({ item: { ...item, records: songs }, all, by: 'song' });
  }
  return out;
}

/** How many downloads those entries show. */
export function foundCount(found: readonly FoundDownload<NamedDownload>[]): number {
  return found.reduce((n, f) => n + (f.item.kind === 'one' ? 1 : f.item.records.length), 0);
}

// --- what a broken connection says --------------------------------------------

/** "28 MB", 1000-based, one decimal below 10 — `fmtBytes` (lib/format.tsx), which
 *  this import-free module may not import. */
function sizeWords(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u += 1; }
  return `${n < 10 && u > 0 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}

/**
 * What to say when the connection broke WHILE the audio arrived (the read
 * rejected).
 *
 * The browser's own words were shown before: `TypeError: network error`, or
 * Firefox's "NetworkError when attempting to fetch resource." True, and nothing
 * a listener can act on. How far it got is: 28 MB of 222 MB after many minutes
 * says "slow host", 0 bytes says "no connection". "Retry it." is true either
 * way: a proxied download with a validator keeps its saved parts and a retry
 * CONTINUES from them (`partialEndVerdict`, PR 4 of #821), and it also starts
 * again by itself on the next open; any other starts from the beginning.
 */
export function brokeOffMessage(receivedBytes: number, totalBytes: number | null): string {
  if (!(receivedBytes > 0)) return 'The connection broke before any audio arrived. Retry it.';
  const of = totalBytes && totalBytes > receivedBytes ? ` of ${sizeWords(totalBytes)}` : '';
  return `The connection broke after ${sizeWords(receivedBytes)}${of}. Retry it.`;
}

/**
 * `maxDuration` of `app/api/audio/route.ts`, in milliseconds: Vercel ends a
 * proxied download at this age, whatever it is still receiving. Next reads that
 * export as a literal, so the route cannot import this; `check:downloads` reads
 * the route's source and fails when the two differ.
 */
export const PROXY_TIME_LIMIT_MS = 300_000;

// --- a slow proxied download, in pieces ---------------------------------------
//
// Chad, 2026-12-05, Firefox: a 222 MB episode from a host with no CORS, at about
// 94 KB/s, went red at 10-15% — *"it just said it stopped, basically"*. Vercel
// had ended `/api/audio` at 300 s (four "Task timed out after 300 seconds" lines
// in the runtime log): 300 s at 94 KB/s is 28 MB, 12.7% of the file, and a
// retry met the same limit at the same place. Chad's answer on the cost: "do the
// Vercel pieces for slow episodes".
//
// So the route ENDS ITS OWN BODY before the limit (`endPieceAt`), and the client
// asks for the rest from the byte it holds (`?from=N`). The route asks the host
// for `Range: bytes=N-` and passes on only a `206` whose `Content-Range` starts
// at N (`pieceVerdict`). The pieces stay in the client's memory until the file
// is whole, and the ONE atomic `cache.put` stays: nothing partial is ever
// written, so a reload loses the pieces and starts again, as before.
//
// Each piece is one function run of up to 270 s and the bytes of that piece, so
// a 222 MB file at 94 KB/s is about 9 runs; a fast host still takes one.

/**
 * How long one `/api/audio` answer runs, from the request's arrival, before the
 * route ends it itself: 30 s under {@link PROXY_TIME_LIMIT_MS}, for the header
 * wait's share and a clean close. `check:downloads` pins the order.
 */
export const PROXY_PIECE_MS = 270_000;

/** The byte the body of an `/api/audio` answer starts at (0 for the first). */
export const PROXY_START_HEADER = 'X-Range-Start';
/** The whole file's length, as the host stated it. Read from the FIRST answer only. */
export const PROXY_TOTAL_HEADER = 'X-Total-Length';
/**
 * The host's validator for the file (`sourceValidator`). Every piece must carry
 * the first one's, or the bytes are from a different file. No validator, no
 * resume: a length alone cannot tell an edited episode from the same one.
 */
export const PROXY_VALIDATOR_HEADER = 'X-Source-Validator';

/** At most this many pieces for one file: 64 × 270 s is 4.8 hours. */
export const MAX_PIECES = 64;
/** Pieces in a row that brought no byte before the download gives up. */
export const MAX_EMPTY_PIECES = 2;
/** A piece request that met our rate limit (429) or a failed fetch waits this long, then asks again. */
export const PIECE_RETRY_MS = 15_000;
/** How many times one piece is asked for before the download gives up. */
export const PIECE_ATTEMPTS = 3;

/**
 * `?from=` of an `/api/audio` request: the byte to start at. `0` when it is
 * absent (the whole file), `null` for anything else than a whole number of
 * bytes inside {@link MAX_DOWNLOAD_BYTES}, which the route answers 400. The
 * route builds the host's `Range` header from THIS number, never from the text.
 */
export function parseResumeFrom(raw: string | null): number | null {
  if (raw === null) return 0;
  if (!/^[1-9]\d{0,14}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n < MAX_DOWNLOAD_BYTES ? n : null;
}

/**
 * The host's validator for the file, or `null`: a STRONG `ETag`, else a
 * `Last-Modified` in the HTTP date form. A weak `ETag` (`W/"…"`) does not
 * promise the same bytes, so it is no validator for joining pieces. The host
 * writes this text and the client compares it, so anything outside a short,
 * printable form is refused rather than passed on.
 */
export function sourceValidator(upstream: { get(name: string): string | null }): string | null {
  const etag = upstream.get('etag')?.trim() ?? '';
  if (/^"[\x21\x23-\x7e]{1,128}"$/.test(etag)) return etag;
  const lastModified = upstream.get('last-modified')?.trim() ?? '';
  if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(lastModified)) return lastModified;
  return null;
}

export type PieceVerdict =
  | { ok: true; start: number; total: number; length: number }
  | { ok: false; why: 'no-range' | 'encoded' | 'wrong-range' };

/**
 * Whether the host's answer to `Range: bytes=<from>-` is the rest of the file.
 *
 * - **Only a `206`.** A `200` is the whole file again: the host does not do
 *   ranges, and its bytes from 0 joined after ours would be a corrupt file.
 * - **No `Content-Encoding`.** A range counts the ENCODED bytes, and `fetch`
 *   hands over decoded ones, so the offsets would not meet. The route asks for
 *   `identity`; this refuses a host that sends an encoding anyway.
 * - **`Content-Range: bytes <from>-<end>/<total>`**, starting at exactly
 *   `from`, with a known total (`*` is refused) and an end inside it.
 */
export function pieceVerdict(status: number, upstream: { get(name: string): string | null }, from: number): PieceVerdict {
  if (status !== 206) return { ok: false, why: 'no-range' };
  if (upstream.get('content-encoding')?.trim()) return { ok: false, why: 'encoded' };
  const m = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15})$/.exec(upstream.get('content-range')?.trim() ?? '');
  if (!m) return { ok: false, why: 'wrong-range' };
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (start !== from || end < start || end >= total) return { ok: false, why: 'wrong-range' };
  return { ok: true, start, total, length: end - start + 1 };
}

/**
 * The route's end for a body: `body`, ended by the route itself `msLeft` from
 * now if the host has not finished by then.
 *
 * **A TIMER, not a check per chunk**: a stalled host sends no chunk, and a check
 * that runs only when one arrives would never run — the function would hit
 * Vercel's limit after all.
 *
 * **It ends CLEANLY only when the answer stated a length.** The client then
 * counts a short body and asks for the rest. With no stated length a clean end
 * would read as a whole file and be stored cut, so the stream ERRORS instead,
 * as `capBytes` does past its cap: the client sees a broken connection.
 */
export function endPieceAt(
  body: ReadableStream<Uint8Array>,
  msLeft: number,
  statedLength: boolean,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        reader.cancel().catch(() => {});
        if (statedLength) controller.close();
        else controller.error(new Error('piece time limit'));
      }, Math.max(0, msLeft));
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finished = true;
          clearTimeout(timer);
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (e) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        controller.error(e);
      }
    },
    cancel(reason) {
      finished = true;
      clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
}

/**
 * Whether the route's answer for the next piece continues THIS file: it starts
 * at the byte the client holds, and it carries the first answer's total and
 * validator. `changed` is the host's file changing between pieces (a new edit
 * of the episode); joining those bytes would store a corrupt file.
 */
export function pieceMatches(
  headers: { get(name: string): string | null },
  expected: { from: number; total: number; validator: string },
): 'ok' | 'changed' | 'wrong-start' {
  if (headers.get(PROXY_TOTAL_HEADER) !== String(expected.total)) return 'changed';
  if (headers.get(PROXY_VALIDATOR_HEADER) !== expected.validator) return 'changed';
  if (headers.get(PROXY_START_HEADER) !== String(expected.from)) return 'wrong-start';
  return 'ok';
}

export type ResumeVerdict = 'resume' | 'no-validator' | 'too-many' | 'no-progress';

/**
 * Whether a PROXIED download that ended short of its total (cleanly, or with a
 * broken read) asks for the next piece. `pieces` is how many were asked for so
 * far; `emptyRun` how many in a row brought no byte.
 */
export function resumeVerdict(r: { validator: string | null; pieces: number; emptyRun: number }): ResumeVerdict {
  if (r.validator === null) return 'no-validator';
  if (r.emptyRun >= MAX_EMPTY_PIECES) return 'no-progress';
  if (r.pieces >= MAX_PIECES) return 'too-many';
  return 'resume';
}

/**
 * What a proxied download that stopped short says, by why it could not go on.
 *
 * `cannot-resume`: no validator, or the host refused a range (`pieceVerdict`).
 * When the piece ran to the route's own end ({@link PROXY_PIECE_MS}), the host
 * was simply too slow for one answer, and a retry meets the same end at the
 * same place: say so, and send the listener to the one thing that works,
 * playing it online (the `<audio>` element needs no CORS). The client's clock
 * starts before the server's, so a younger piece did NOT reach that end, and
 * keeps "Retry it."
 */
export function stoppedShortMessage(
  why: 'cannot-resume' | 'changed' | 'too-many' | 'no-progress',
  receivedBytes: number,
  totalBytes: number | null,
  pieceMs: number,
): string {
  const of = totalBytes && totalBytes > receivedBytes ? ` of ${sizeWords(totalBytes)}` : '';
  const how = `after ${sizeWords(receivedBytes)}${of}`;
  switch (why) {
    case 'changed':
      return 'The episode changed on its host while it downloaded. Retry it.';
    case 'no-progress':
      return `The download stopped ${how}: the host sent nothing more. Retry it.`;
    case 'too-many':
      return `Stopped ${how}: this host is too slow to download. Play it online.`;
    case 'cannot-resume':
      if (pieceMs >= PROXY_PIECE_MS) {
        return `Stopped ${how}: this host is too slow to download through our server, and it cannot continue a download. Play it online.`;
      }
      return `The download stopped ${how}. Retry it.`;
  }
}

/**
 * What a read that BROKE says. A proxied answer the route ended at
 * PROXY_PIECE_MS with no stated length arrives as a broken read (`endPieceAt`
 * errors it, so a cut file never reads as whole): with no total there is no
 * next piece, and a retry meets the same end, so "Retry it." would send the
 * listener round the same loop. Any other broken read is the connection.
 */
export function brokenReadMessage(
  proxied: boolean,
  receivedBytes: number,
  totalBytes: number | null,
  pieceMs: number,
): string {
  return proxied && pieceMs >= PROXY_PIECE_MS
    ? stoppedShortMessage('cannot-resume', receivedBytes, totalBytes, pieceMs)
    : brokeOffMessage(receivedBytes, totalBytes);
}

// --- storage full -------------------------------------------------------------
//
// Chad, 2026-12-05: "699 MB of 123 GB used" read as if 122 GB were free. The
// 123 GB is the BROWSER'S limit for this site (`navigator.storage.estimate()`
// quota), not free space: Chrome offers a share of the whole disk and Firefox
// a share of the free space, and the disk can fill long before either. No web
// API reports free disk space. So the estimate can say yes and the store still
// refuse, and that late refusal is the one that really happens on a big limit.

/**
 * Is this the browser saying the site's storage is full? By the error's NAME:
 * Chrome, Firefox and WebKit throw a `DOMException` named `QuotaExceededError`
 * from `cache.put` and from an IndexedDB transaction; old Firefox named it
 * `NS_ERROR_DOM_QUOTA_REACHED`. Anything else that fails a store is NOT called
 * "no space": that would be a diagnosis nobody made.
 */
export function isQuotaError(name: unknown): boolean {
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

/**
 * What a download refused for space says, with the numbers the browser gave.
 *
 * Two different causes, and the words must not confuse them: the site's LIMIT
 * is full (`roomVerdict` says no, headroom included — the same arithmetic as
 * the check before a download), or the limit has room and the store refused
 * anyway, which leaves the DEVICE. With no estimate (older iOS) it names both.
 */
/** What a refused room check is FOR: one download, a DOWNLOAD + QUEUE ALL
 *  press, or a DOWNLOAD ALBUM press. */
export type NoSpaceSubject = 'episode' | 'episodes' | 'tracks';
const NEEDS: Record<NoSpaceSubject, string> = {
  episode: 'this episode needs',
  episodes: 'these episodes need',
  tracks: 'these tracks need',
};

export function noSpaceMessage(
  estimate: StorageEstimateLike | null | undefined,
  bytes: number | null | undefined,
  subject: NoSpaceSubject = 'episode',
): string {
  const quota = estimate && typeof estimate.quota === 'number' && Number.isFinite(estimate.quota) && estimate.quota > 0
    ? estimate.quota : null;
  if (quota === null) return 'No space: this device refused to save it. Remove a download or free some space, then retry.';
  const usage = typeof estimate?.usage === 'number' && Number.isFinite(estimate.usage) ? estimate.usage : 0;
  if (roomVerdict({ usage, quota }, bytes) === 'no') {
    return `No space: this browser lets this site keep up to ${sizeWords(quota)}, ${sizeWords(usage)} is in use, and ${NEEDS[subject] ?? NEEDS.episode} ${sizeWords(bytes as number)}. Remove a download, then retry.`;
  }
  return `No space: this device refused to save it. This site uses ${sizeWords(usage)} of the ${sizeWords(quota)} this browser allows it, so the device itself may be full. Free some space, then retry.`;
}

/** What a download WAITING behind one refused for space says. It is never
 *  started: it would spend its whole file to be refused the same way. */
export const NOT_STARTED_NO_SPACE = 'Not started: no space for downloads. Remove a download, then retry.';

/** What a store failure that is NOT the space says: the browser's own name for
 *  it, so the next report says which. */
export function storeFailedMessage(name: unknown): string {
  const what = typeof name === 'string' && /^[A-Za-z_]{1,40}$/.test(name) ? ` (${name})` : '';
  return `This device could not save it${what}. Retry it.`;
}

// --- the download gate: one at a time, unless the one running is slow --------

/**
 * "200 KB/s", in BYTES per second, 1000-based. A download whose trailing
 * {@link SLOW_DOWNLOAD_WINDOW_MS} brought in fewer bytes than this rate allows
 * is SLOW, and a slow download lets the next queued one start beside it.
 *
 * Chosen against the case that asked for it (Chad, 2026-12-05): one host,
 * Accidentally Interesting, served its 222 MB episode at about 94 KB/s and held
 * the whole queue behind it, while every other host of that list came in at
 * several hundred KB/s or more. 200 KB/s sits between the two, and it is 1.6
 * Mbit/s — about twelve times a 128 kbit/s episode playing at the same time.
 */
export const SLOW_DOWNLOAD_BYTES_PER_SEC = 200_000;

/**
 * How long a download must stay slow before the next one starts, and how far
 * back "slow" looks. A TRAILING window, never the average since the start: a
 * download that ran fast for ten minutes and then stalled has a high average
 * and is blocking the queue now. The window opens when the download gets its
 * slot, so time spent waiting in the queue counts for nothing, and the 4.4 s
 * that host took to its first byte counts as slow time, which it is.
 */
export const SLOW_DOWNLOAD_WINDOW_MS = 30_000;

/** Never more than this many at once, whatever is slow. */
export const MAX_DOWNLOADS_AT_ONCE = 2;

/** How often the engine asks the gate again while a download runs. A stalled
 *  download delivers no chunk, so a chunk can never be what asks. */
export const DOWNLOAD_GATE_TICK_MS = 2_000;

/** A byte sample is kept at most this often, so a meter stays a few dozen
 *  entries long however many chunks arrive. */
const SAMPLE_EVERY_MS = 1_000;

interface DownloadMeter {
  startedAt: number;
  bytes: number;
  /** Cumulative `bytes` at time `t`, oldest first, pruned to the window. */
  samples: Array<{ t: number; bytes: number }>;
}

function meterIsSlow(m: DownloadMeter, now: number): boolean {
  // Not judged before a whole window has passed: a download that has run for
  // three seconds has said nothing yet about its host.
  if (now - m.startedAt < SLOW_DOWNLOAD_WINDOW_MS) return false;
  const from = now - SLOW_DOWNLOAD_WINDOW_MS;
  // The newest sample AT OR BEFORE the window's start: the bytes the download
  // had then, or a little fewer — which can only make it look faster, the side
  // to be wrong on.
  let base = m.samples[0];
  for (const s of m.samples) {
    if (s.t > from) break;
    base = s;
  }
  return (m.bytes - base.bytes) * 1000 < SLOW_DOWNLOAD_BYTES_PER_SEC * SLOW_DOWNLOAD_WINDOW_MS;
}

/**
 * WHO MAY DOWNLOAD NOW. The engine's queue, as a pure state machine: every
 * method takes the time, so `check:downloads` drives this exact class with a
 * fake clock and a fake slow host and a fake fast one.
 *
 * The rule (Chad, 2026-12-05, on a host at 94 KB/s that held the queue: *"let's
 * apply that fix where we just start moving on to the next one also"*):
 *
 * - **One at a time**, as before — a thin connection must not starve the
 *   episode that plays.
 * - **Unless every download running is SLOW** ({@link SLOW_DOWNLOAD_BYTES_PER_SEC}
 *   over a whole {@link SLOW_DOWNLOAD_WINDOW_MS}): then the next waiter starts
 *   beside it. The slow one keeps going. Nothing is ever stopped or restarted
 *   here; the only thing this class can do is let one more begin.
 * - **Never more than {@link MAX_DOWNLOADS_AT_ONCE}.** Two slow ones hold the
 *   queue until one of them ends.
 * - A download that starts beside a slow one is judged on its OWN window, so
 *   when the slow one ends, the queue is back to one at a time until the new
 *   one has been slow for a whole window too. When the slow one speeds up, it
 *   is no longer slow, and nothing new starts.
 *
 * A key is a download the engine already de-duplicates (`inflight`), so it is
 * in this machine at most once.
 */
export class DownloadSlots {
  private running = new Map<string, DownloadMeter>();
  private waiting: string[] = [];

  /** A download asks for a slot. Returns every key that may start NOW, this one
   *  included when it may — in queue order. */
  ask(key: string, now: number): string[] {
    if (!this.running.has(key) && !this.waiting.includes(key)) this.waiting.push(key);
    return this.fill(now);
  }

  /** A waiter that left the line, or a running download that ended for any
   *  reason. Returns the keys that may start now. */
  leave(key: string, now: number): string[] {
    this.running.delete(key);
    const i = this.waiting.indexOf(key);
    if (i >= 0) this.waiting.splice(i, 1);
    return this.fill(now);
  }

  /** The bytes a running download has received so far (a running total). */
  bytes(key: string, received: number, now: number): void {
    const m = this.running.get(key);
    if (!m) return;
    m.bytes = received;
    const last = m.samples[m.samples.length - 1];
    if (now - last.t >= SAMPLE_EVERY_MS) m.samples.push({ t: now, bytes: received });
    // Keep ONE sample at or before the window's start; drop the older ones.
    const from = now - SLOW_DOWNLOAD_WINDOW_MS;
    while (m.samples.length > 1 && m.samples[1].t <= from) m.samples.shift();
  }

  /** Asked again on a timer. Returns the keys that may start now. */
  tick(now: number): string[] {
    return this.fill(now);
  }

  /**
   * The page was frozen (Chrome on Android, about a minute after it is hidden)
   * and runs again. No byte arrived while it slept, and that says nothing
   * about any host, so every window starts again. The engine calls this on the
   * page's `resume` event only — NOT on a long gap between ticks, because a
   * hidden tab's timers are slowed to one a minute and every gap would look
   * like a freeze.
   */
  restartWindows(now: number): void {
    for (const m of this.running.values()) {
      m.startedAt = now;
      m.samples = [{ t: now, bytes: m.bytes }];
    }
  }

  /** True when one more download would start at once BESIDE what runs: the
   *  moment DOWNLOAD + QUEUE ALL may go on to its next row. */
  roomBeside(now: number): boolean {
    return this.running.size > 0 && this.admits(now);
  }

  isSlow(key: string, now: number): boolean {
    const m = this.running.get(key);
    return !!m && meterIsSlow(m, now);
  }

  /** How many run now. */
  get active(): number {
    return this.running.size;
  }

  private admits(now: number): boolean {
    if (this.running.size === 0) return true;
    if (this.running.size >= MAX_DOWNLOADS_AT_ONCE) return false;
    for (const m of this.running.values()) if (!meterIsSlow(m, now)) return false;
    return true;
  }

  private fill(now: number): string[] {
    const started: string[] = [];
    // At most one starts per call once something runs: the one just started
    // has an empty window, so it is not slow, so `admits` says no.
    while (this.waiting.length && this.admits(now)) {
      const key = this.waiting.shift()!;
      this.running.set(key, { startedAt: now, bytes: 0, samples: [{ t: now, bytes: 0 }] });
      started.push(key);
    }
    return started;
  }
}

/**
 * A download stored as PARTS: one Blob per part in IndexedDB
 * (`downloads-parts.ts`), instead of one Cache API entry. The plan is PR #821;
 * the numbers it moves are docs/downloads.md, "What a download costs in memory".
 *
 * This is the size the writer cuts a file into (exact parts, whatever size the
 * network's chunks are: WebKit's were about 16.7 MB, Chrome's 64 KB). The reader
 * does not depend on it — `partsVerdict` checks that the parts JOIN, not their
 * size — so a part size that changes later leaves every stored file readable.
 */
export const PART_BYTES = 8 * 1024 * 1024;

/**
 * The longest the writer holds bytes before it writes them as a part, even a
 * part shorter than {@link PART_BYTES}. A live run then always has a part
 * younger than this, so the sweep (`orphanRuns`, which waits
 * {@link ORPHAN_RUN_MS}) can never take a run that is still downloading — on a
 * link so slow that 8 MiB takes over an hour too. `check:downloads` holds it
 * well under `ORPHAN_RUN_MS`.
 */
export const PART_MAX_AGE_MS = 10 * 60 * 1000;

/** A media type (`audio/…` or `video/…`, no parameters), lower-cased, or `null`. */
export function mediaType(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').split(';')[0].trim().toLowerCase();
  return /^(audio|video)\/[a-z0-9][\w.+-]*$/.test(t) ? t : null;
}

/**
 * The type a stored file's Blob carries: the first of the two that is a media
 * type, else `audio/mpeg`. **Never a type that is not audio or video**: the
 * Blob's URL is this origin's, and the type comes from a host or a feed — a
 * `text/html` there would be a page of ours with a stranger's content. The
 * writer asks it for EITHER store (parts, or the one Cache API entry of a
 * browser that cannot keep a Blob in IndexedDB) with the host's `content-type` first (`null` for a download
 * through `/api/audio`, which answers `application/octet-stream` on purpose)
 * and the feed's `<enclosure type>` second; the reader asks it again with the
 * record's `storedType` and `enclosureType`, so a record written by anything
 * else is filtered at play time too.
 */
export function blobMediaType(first: string | null | undefined, second: string | null | undefined): string {
  return mediaType(first) ?? mediaType(second) ?? 'audio/mpeg';
}

/** What the reader knows of one stored part: its place in the run and its length. */
export interface StoredPart {
  index: number;
  start: number;
  bytes: number;
}

/**
 * Why a run's parts are not the file its record names, or `'whole'`.
 * - `none`: no part at all.
 * - `order`: the indices are not exactly 0, 1, 2, … (a part missing from the
 *   middle, a duplicate, one out of place).
 * - `gap` / `overlap`: a part does not start where the one before it ended.
 * - `short` / `long`: the parts join, but not to the record's `sizeBytes`.
 * - `bad`: a length or a start that is not a whole number of bytes (the reader
 *   passes -1 for a part whose Blob is not the length its row says).
 */
export type PartsVerdict = 'whole' | 'none' | 'order' | 'gap' | 'overlap' | 'short' | 'long' | 'bad';

/**
 * Are these parts exactly the file? The reader plays a parts download only on
 * `'whole'`; anything else is an eviction (forget the record, delete the parts,
 * stream). It is the guard that replaces the Cache API's atomic `put`: a record
 * still means "the whole file is here", and a half-written file never plays.
 *
 * The parts are taken in the order given, which is the store's key order
 * (`[key, run, index]`), so `order` catches a missing index as well as a
 * duplicate. **The sum of the lengths is not the check**: a gap and an overlap
 * of the same length add up to the right size over the wrong bytes.
 */
export function partsVerdict(parts: StoredPart[], sizeBytes: number): PartsVerdict {
  if (!Array.isArray(parts) || parts.length === 0) return 'none';
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return 'bad';
  let end = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.index !== i) return 'order';
    if (!Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.bytes) || p.bytes <= 0 || p.start < 0) return 'bad';
    if (p.start > end) return 'gap';
    if (p.start < end) return 'overlap';
    end = p.start + p.bytes;
  }
  if (end < sizeBytes) return 'short';
  if (end > sizeBytes) return 'long';
  return 'whole';
}

/** One stored part, as the sweep sees it: whose run it is, and when it was written. */
export interface PartRow {
  key: string;
  run: string;
  writtenAt: number;
}

/**
 * How long a run that no record names is left alone. A run is written over the
 * whole length of a download, and its record is written only after the last
 * part, so a run that is still being written (in this tab or another) has a
 * part younger than this. An hour is far longer than the gap between two parts
 * of any download that is still moving.
 */
export const ORPHAN_RUN_MS = 60 * 60 * 1000;

/**
 * The runs the sweep deletes: every run that no live record names (`liveRuns`,
 * the `partsRun` of each record read FRESH from disk) AND whose newest part was
 * written more than `ORPHAN_RUN_MS` ago. In the order first met.
 *
 * Both halves are needed. "Not named by a record" alone deletes a download
 * another tab is writing right now — its record does not exist until its last
 * part does. "Old" alone deletes a finished download. A part with no usable
 * `writtenAt` counts as old.
 */
export function orphanRuns(rows: PartRow[], liveRuns: string[], now: number): Array<{ key: string; run: string }> {
  const live = new Set(liveRuns);
  const newest = new Map<string, { key: string; run: string; at: number }>();
  for (const r of rows) {
    if (!r || typeof r.key !== 'string' || typeof r.run !== 'string') continue;
    const id = `${r.key}\u0000${r.run}`;
    const at = Number.isFinite(r.writtenAt) ? r.writtenAt : 0;
    const seen = newest.get(id);
    if (!seen) newest.set(id, { key: r.key, run: r.run, at });
    else if (at > seen.at) seen.at = at;
  }
  const out: Array<{ key: string; run: string }> = [];
  for (const r of newest.values()) {
    if (live.has(r.run)) continue;
    if (now - r.at < ORPHAN_RUN_MS) continue;
    out.push({ key: r.key, run: r.run });
  }
  return out;
}

// --- a download the page lost starts again when the app opens (PR 4 of #821) --
//
// Chad, 2026-12-06: "A reload, a reloaded app. When open backup should pick
// back up these downloads." So every download that was waiting or running when
// the page went away (a reload, a closed app, a page the phone discarded, a
// crash) starts again by itself on the next open, from a `partials` row written
// when it was QUEUED. These rules decide what each end keeps, and what starts.

/**
 * How a download ended, as its saved parts and its `partials` row see it.
 *
 * - `cancel`: CANCEL, STOP, ✕ or DELETE — the listener said no.
 * - `gone`: no end was seen: the page went away while it waited or ran.
 * - `connection`: no connection, a read that broke, a piece that failed
 *   {@link PIECE_ATTEMPTS} times, our own route unreachable or busy (429).
 * - `no-space`: the device refused to store it.
 * - `no-progress`: the host sent nothing more ({@link MAX_EMPTY_PIECES}).
 * - `changed`: the file changed on its host.
 * - `cannot-resume`: the host cannot continue, or there is no validator.
 * - `too-many`: {@link MAX_PIECES} — "Play it online".
 * - `too-large`: past {@link MAX_DOWNLOAD_BYTES}.
 * - `other`: anything else (a 404, a store that failed, an empty file).
 */
export type PartialEnd =
  | 'cancel' | 'gone' | 'connection' | 'no-space' | 'no-progress'
  | 'changed' | 'cannot-resume' | 'too-many' | 'too-large' | 'other';

export interface PartialEndVerdict {
  /** The saved parts stay, and a retry continues from them. */
  keepParts: boolean;
  /** The `partials` row stays: listed under "Not finished", RETRY offered. */
  keepRow: boolean;
  /** It starts again by itself on the next open (`openVerdict`). */
  restart: boolean;
}

/**
 * What each end keeps, and whether it starts again on the next open — the table
 * of the plan (PR #821, 3.4), one row per end.
 *
 * `canContinue` (below) is whether the saved bytes can be continued at all: a
 * direct download cannot (the page sees no `ETag` and no `Content-Range`), so
 * its parts never stay. Only the CONNECTION and a lost page start again by
 * themselves: a phone that opens with no signal fails the restart locally, for
 * free, and tries again on the next open. A failure a restart cannot fix (no
 * space, a host that sends nothing) waits for RETRY — the listener has read its
 * sentence, and a silent repeat would spend data for the same refusal. The
 * obvious "keep every row and restart it" restarts a no-space refusal on every
 * open; it is a vector in `check:downloads`.
 */
export function partialEndVerdict(end: PartialEnd, canContinue: boolean): PartialEndVerdict {
  switch (end) {
    case 'gone':
    case 'connection':
      return { keepParts: canContinue, keepRow: true, restart: true };
    case 'no-space':
    case 'no-progress':
      return { keepParts: canContinue, keepRow: canContinue, restart: false };
    default:
      return { keepParts: false, keepRow: false, restart: false };
  }
}

/** What a `partials` row knows about where its download got to. */
export interface PartialFacts {
  /** The bytes came through `/api/audio` (a direct read cannot continue). */
  proxied?: boolean;
  /** The first proxied answer's `X-Source-Validator`. */
  validator?: string | null;
  /** The total the host stated. */
  total?: number | null;
  /** The contiguous prefix of committed parts (`heldPrefix`), never their sum. */
  heldBytes?: number;
}

/**
 * Can a retry or a restart continue from the saved bytes? Only a proxied
 * download with a validator and a stated total, holding some of the file and
 * not all of it: `pieceMatches` checks the next answer against exactly these.
 */
export function canContinue(f: PartialFacts | null | undefined): boolean {
  if (!f || f.proxied !== true) return false;
  if (typeof f.validator !== 'string' || f.validator.length === 0) return false;
  const total = f.total;
  const held = f.heldBytes;
  return Number.isSafeInteger(total) && (total as number) > 0
    && Number.isSafeInteger(held) && (held as number) > 0 && (held as number) < (total as number);
}

/**
 * The saved parts a download continues from: the CONTIGUOUS PREFIX — parts 0,
 * 1, 2, … each starting where the one before ended — and never the sum of the
 * parts. A sum counts a part after a gap, and the next piece would then be asked
 * from a byte the file on disk does not reach. Parts in the store's key order.
 */
export function heldPrefix(parts: StoredPart[]): { parts: number; bytes: number } {
  let end = 0;
  let n = 0;
  if (!Array.isArray(parts)) return { parts: 0, bytes: 0 };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.index !== i || p.start !== end) break;
    if (!Number.isSafeInteger(p.bytes) || p.bytes <= 0) break;
    end += p.bytes;
    n += 1;
  }
  return { parts: n, bytes: end };
}

/**
 * The bytes a download still has to fetch: the whole file less what is saved.
 * The room check before a resume asks for THIS (3.5 of the plan): the saved
 * bytes are already in the browser's `usage`, so asking for the whole file
 * counts them twice. A held figure that is not a part of the file is ignored.
 */
export function restBytes(total: number, held: number | null | undefined): number {
  if (typeof held !== 'number' || !Number.isSafeInteger(held) || held <= 0 || held >= total) return total;
  return total - held;
}

/** The fields of a `partials` row that decide what happens to it on open. */
export interface PartialOpenFacts extends PartialFacts {
  key: string;
  state: 'queued' | 'running' | 'failed';
  end?: PartialEnd;
  queuedAt: number;
  updatedAt: number;
  /** Times it started again by itself since the last press (`MAX_RESTARTS`). */
  restarts?: number;
}

/**
 * How long a row that does not start again by itself is kept: a failure that
 * waits for RETRY, or a download that waits for a tap. A row that starts again
 * does not age; `MAX_RESTARTS` is what ends it.
 */
export const PARTIAL_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many opens in a row may start one download again BY ITSELF, with no press
 * between them. Then it waits for a tap: CONTINUE, or RETRY with its failure.
 * Without it a host that always breaks late cost the file's size on every open,
 * for ever — and a direct download starts from byte 0 each time (both review
 * lenses of #825). A press (↓, RETRY, CONTINUE) starts the count again
 * (`queuePartial`).
 */
export const MAX_RESTARTS = 3;

/**
 * What one `partials` row becomes when the app opens:
 * - `restart`: it starts again now, through the queue (`dueOnOpen` orders them),
 *   at most `MAX_RESTARTS` opens in a row; then it is `failed` or `paused`.
 * - `failed`: it shows its failure and its saved bytes, and waits for RETRY.
 * - `paused`: a browser with no Web Locks — two tabs would both start it, so
 *   nothing starts by itself there, and it waits for a tap.
 * - `expired`: not touched for {@link PARTIAL_KEEP_MS}: deleted with its parts.
 */
export function openVerdict(row: PartialOpenFacts, now: number, hasLocks: boolean): 'restart' | 'failed' | 'paused' | 'expired' {
  const waiting = row.state === 'queued' || row.state === 'running';
  const may = waiting || (row.state === 'failed' && partialEndVerdict(row.end ?? 'other', canContinue(row)).restart);
  const count = Number.isFinite(row.restarts) ? Number(row.restarts) : 0;
  if (may && hasLocks && count < MAX_RESTARTS) return 'restart';
  const at = Number.isFinite(row.updatedAt) ? row.updatedAt : 0;
  if (now - at >= PARTIAL_KEEP_MS) return 'expired';
  return row.state === 'failed' ? 'failed' : 'paused';
}

/**
 * The keys that start again by themselves on this open, in the order the
 * listener pressed them (`queuedAt`; ties keep the order given). With no Web
 * Locks, none: see `openVerdict`.
 */
export function dueOnOpen(rows: PartialOpenFacts[], now: number, hasLocks: boolean): string[] {
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => openVerdict(r, now, hasLocks) === 'restart')
    .sort((a, b) => (a.r.queuedAt - b.r.queuedAt) || (a.i - b.i))
    .map(({ r }) => r.key);
}

/** "104 MB of 222 MB saved": the words for a download's saved parts. */
export function savedWords(held: number, total: number | null | undefined): string {
  const of = typeof total === 'number' && total > held ? ` of ${sizeWords(total)}` : '';
  return `${sizeWords(held)}${of} saved`;
}
