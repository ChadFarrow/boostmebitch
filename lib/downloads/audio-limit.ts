// What one client may take through `/api/audio` in a minute: two limits,
// because the route has two costs.
//
// THE OLD LIMIT WAS ONE NUMBER, 6 REQUESTS A MINUTE, AND IT STOPPED AN ALBUM.
// It was written as "a download is a rare, deliberate act — six in a minute is
// already someone hammering the button". DOWNLOAD ALBUM made it a list: it
// queues every track, one after another, and every track from a host that sends
// no CORS header goes through the route. Chad, 2026-12-08, on alpha: a 10-track
// album from feed.falsefinish.club (about 10 MB a track) took six tracks in under
// a minute and refused the last four with "Too many downloads through this app
// in one minute". CLAUDE.md already said it: a per-IP limit that fans out per
// LIST ITEM must be sized against a real list. `check:audiolimit` now replays
// that album, so the rule is a test and not only a sentence.
//
// WHAT THE OLD NUMBER BOUNDED, AND STILL DOES. Each request could be a whole
// `MAX_DOWNLOAD_BYTES` file of our bandwidth, so 6 a minute meant at most
// 6 x MAX_DOWNLOAD_BYTES a minute per client. That bound is unchanged: the
// route charges each answer the bytes the host states (`audioCharge`) against
// `AUDIO_FULL_FILES_PER_MIN` x MAX_DOWNLOAD_BYTES, and an answer that states
// no length is charged a whole file. Ten 10 MB tracks cost about a sixth of one
// 600 MB file, so an album fits, and seven 600 MB files in a minute are refused
// as before.
//
// THE REQUEST COUNT STAYS TOO, HIGHER. It bounds what the bytes cannot: how many
// third-party fetches one client starts through our server, whatever their size.
// 60 is one file a second, which a one-at-a-time queue does not reach in
// practice (each proxied file is a function call, the host's first byte, the
// transfer, and the parts written to disk).
//
// IMPORT-FREE ON PURPOSE: `check:audiolimit` loads it under plain Node.

/** The most `/api/audio` requests one client may make in a minute: a file's
 *  first request, and each piece of a slow one, alike. */
export const AUDIO_REQUESTS_PER_MIN = 60;

/** The bandwidth bound, in whole files: one client may take this many
 *  `MAX_DOWNLOAD_BYTES` files' worth of stated bytes through the route in a
 *  minute. 6, the number the old request limit stood for. */
export const AUDIO_FULL_FILES_PER_MIN = 6;

/**
 * What one `/api/audio` answer costs against the byte budget: the host's stated
 * `Content-Length`, or `maxBytes` (a whole file) when it states none, or none we
 * can read. A stated length over `maxBytes` is refused (413) before it is
 * charged; it costs `maxBytes` here all the same.
 *
 * The stated length is a claim, and it is still the right thing to charge: the
 * route reads the host with `fetch`, which ends a plain body at its
 * Content-Length (measured on Node 24, 2026-12-08: a host that stated 10 bytes
 * and sent 1,000 gave 10). A gzip-encoded body can decode to more than it
 * states; the route's own cap still ends every answer at `maxBytes`.
 */
export function audioCharge(contentLength: string | null | undefined, maxBytes: number): number {
  const text = (contentLength ?? '').trim();
  if (!/^\d{1,16}$/.test(text)) return maxBytes;
  const n = Number(text);
  return Number.isSafeInteger(n) && n <= maxBytes ? n : maxBytes;
}
