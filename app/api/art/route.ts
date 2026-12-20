import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { rateLimit } from '@/lib/rate-limit';
import { safeFetch } from '@/lib/safe-fetch';
import { BRAND } from '@/lib/brand';
import { readCappedBytes } from '@/lib/capped-body';
import { firstFrameEnd, firstGifFrame } from '@/lib/gif-first-frame';
import { artTypeVerdict, artWidth, MAX_ART_PIXELS } from '@/lib/util';

/**
 * Shrink a feed-supplied cover to the size the app actually draws it at.
 *
 * GET /api/art?url=<encoded>&w=160|320|640|1024  →  image/webp
 *
 * Podcast artwork is authored as a poster and rendered here as a tile.
 * Measured across 53 live feeds on 2026-08-25: 27.68 MB in total, 535 KB
 * average, 230 KB median, largest 8,090 KB — for squares the app paints at
 * 64 to 160 pixels. On a 213-show favorites list that is over 100 MB pulled
 * from nineteen unrelated hosts, none of which we can ask to do anything
 * differently. A 320px WebP of the same cover is 10–15 KB.
 *
 * **This is an accelerator and must never become a dependency.** Every failure
 * here — a refused width, an undecodable format, a host that is down, this
 * route not being deployed at all — is answered with a non-200 and nothing
 * else. `<PodcastCover>` lists the ORIGINAL third-party URLs behind the
 * proxied ones, so its `onError` ladder falls through to exactly the behaviour
 * the app had before this route existed. Do not add a redirect-to-origin
 * fallback here: a 302 is a 200 to the browser's `onError`, which would move
 * the failure from "one slow cover" to "the CDN caches a redirect", and it
 * would hide from us that the proxy is failing at all.
 *
 * `url` is feed data, so it goes through `safeFetch` — which re-validates
 * every redirect hop and resolves the hostname, because an IP-literal check
 * alone is beaten by a public DNS record needing no attacker infrastructure
 * (`http://127.0.0.1.nip.io/`). That is the repo-wide rule for any server-side
 * fetch of a feed URL and it is the reason this route can exist at all.
 */

// sharp is a native module. It cannot run on the edge runtime, and the failure
// if this line is removed is a build-time module resolution error rather than
// anything subtle — but it is removed by "tidying" often enough to say so.
export const runtime = 'nodejs';

/**
 * No libvips operation cache. It keeps finished decodes for a repeat of the
 * same bytes, which the CDN already answers, and its default 50 MB limit does
 * not count what a decoder holds: measured 2026-12-20, each request for a
 * 5000 x 5000 progressive JPEG left about 145 MB behind, up to 1.1 GB after
 * seven (and 1.2 GB at the old 24 MP ceiling). Off, the process stays at 94 MB
 * after sixteen. The setting is process-wide; `lib/community/checks.ts` says
 * it too, because a function can load that module without this route.
 */
sharp.cache(false);

/**
 * 12 MB, deliberately larger than `/api/og/boost.png`'s 2 MB cap.
 *
 * That route draws a thumbnail into a banner and can afford to skip a cover it
 * considers oversized. This one exists BECAUSE covers are oversized: the
 * largest measured on the live feed is 8,090 KB, and a 2 MB cap would refuse
 * precisely the images with the most to gain, leaving them to fall back to the
 * raw URL — the proxy would look installed and do nothing for the worst cases.
 */
const MAX_ART_BYTES = 12 * 1024 * 1024;

/**
 * FRAME ONE OF A GIF, read only as far as it needs — and a GIF OVER the
 * ceiling is not refused. `readCappedBytes` throws as soon as `Content-Length`
 * says more than MAX_ART_BYTES, so a 24 MB animated cover (Baia Silko on
 * mmmusic.show, 23,981,650 bytes) answered 502 before a byte was decoded. The
 * lock screen lists ONE artwork entry, the proxied one, so it showed no
 * picture (iPhone, beta, 2026-11-13, #553), and every in-app cover fell back
 * to the raw 24 MB file — the opposite of what this route is for.
 *
 * Frame one sits at the front of the file (byte 110,262 of that one), so the
 * read scans the prefix at doubling sizes — 64 KB, 128 KB, … — and stops the
 * moment `firstFrameEnd` finds the frame's end: a handful of scans, never one
 * per chunk, and never more than MAX_ART_BYTES read. The upstream fetch has a
 * 10 s budget that covers the BODY too, so reading 12 MB from a slow host
 * would fail where 110 KB does not. `/api/og/boost.png` cuts the same way
 * (`firstGifFrame`), from a prefix it reads whole.
 *
 * Returns the bytes to decode, or `null` (→ 502, the ladder's raw tail):
 * - frame one found → that frame plus a trailer, nothing re-encoded;
 * - the walk does not recognize the file (`null` scan) or the file ends
 *   mid-frame → the WHOLE file if it fit under the ceiling, because a parse
 *   failure means our walk did not know it, not that sharp cannot;
 * - over the ceiling with no frame found → `null`, as before.
 */
async function readGifFrameOne(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  let nextScan = 64 * 1024;
  let walkable = true;
  const joined = () => {
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.byteLength; }
    return out;
  };
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    const bytes = all.byteLength > maxBytes ? all.subarray(0, maxBytes) : all;
    return firstGifFrame(bytes) ?? (all.byteLength > maxBytes ? null : bytes);
  }
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (!done) {
        const room = maxBytes - total;
        const take = value.byteLength >= room ? value.subarray(0, room) : value;
        chunks.push(take);
        total += take.byteLength;
        if (value.byteLength >= room) truncated = true;
      }
      const atEnd = done || truncated;
      if (walkable && (atEnd || total >= nextScan)) {
        const bytes = joined();
        const scan = firstFrameEnd(bytes);
        if (scan !== null && scan !== 'more') return firstGifFrame(bytes);
        // Not a structure the walk knows: stop scanning, finish as a plain
        // capped read and let the decoder judge the whole file.
        if (scan === null) walkable = false;
        while (nextScan <= total) nextScan *= 2;
      }
      if (atEnd) return truncated ? null : joined();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** The 2048-char bound the guid routes carry on a URL parameter. (The chapters
 *  and transcript proxy allows 2000.) */
const MAX_URL_LEN = 2048;

export async function GET(req: Request) {
  // Generous, because the CDN absorbs the repeat traffic: a favorites page
  // issues one request per VISIBLE cover and every one of them is a cache hit
  // after the first viewer anywhere in the world.
  const limited = rateLimit(req, 'art', 300);
  if (limited) return limited;

  const { searchParams } = new URL(req.url);

  const width = artWidth(searchParams.get('w'));
  // Pinned by `npm run check:art`. An arbitrary integer here is an unbounded
  // family of cache keys, each miss costing a full decode-and-resize.
  if (width === null) return NextResponse.json({ error: 'bad width' }, { status: 400 });

  const url = searchParams.get('url')?.trim() ?? '';
  if (!url || url.length > MAX_URL_LEN) {
    return NextResponse.json({ error: 'bad url' }, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await safeFetch(url, {
      headers: { accept: 'image/*', 'User-Agent': BRAND.userAgent },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Never reflect the message. `assertSafeFetchUrl` names the host it
    // rejected, so echoing it turns this route into an SSRF oracle — the same
    // reason lib/api-handler.ts returns a fallback rather than `e.message`.
    return NextResponse.json({ error: 'fetch failed' }, { status: 502 });
  }

  if (!upstream.ok) return NextResponse.json({ error: 'upstream error' }, { status: 502 });

  // Documents are refused; anything image-shaped or unlabelled goes to the
  // decoder, which reads magic bytes and is the only honest judge of whether
  // these are pixels. See artTypeVerdict for why the header is not a boundary.
  if (artTypeVerdict(upstream.headers.get('content-type')) === 'refuse') {
    return NextResponse.json({ error: 'unsupported type' }, { status: 415 });
  }

  let out: Buffer;
  try {
    // `image/gif` is the label `/api/og/boost.png` cuts on too. A GIF served
    // under another label takes the capped path, exactly as before.
    const isGif = /^image\/gif\b/i.test(upstream.headers.get('content-type') ?? '');
    const bytes = isGif
      ? await readGifFrameOne(upstream, MAX_ART_BYTES)
      : await readCappedBytes(upstream, MAX_ART_BYTES);
    if (!bytes) throw new Error('no frame within the ceiling');
    out = await sharp(Buffer.from(bytes), {
      // An animated cover is a real thing on music feeds — 20-36 MB GIFs have
      // been measured on one. Take frame one: this is a static tile, and
      // decoding every frame to throw them away is the expensive way to get
      // the same pixel.
      animated: false,
      // A decompression bomb is a small file that decodes to an enormous
      // raster. sharp refuses those above this ceiling rather than allocating.
      //
      // The number, what it costs per format and why it is not higher:
      // `MAX_ART_PIXELS` in lib/util.ts. The 12 MB input cap does not bound
      // this: a flat 100 MP PNG is about 1.3 MB. Over the ceiling
      // this route answers 502 and `artCandidates` goes on to the raw URL of
      // the SAME picture, so it costs the proxy's speed and not the artwork.
      // The exception is a `smallFirst` surface, beside the playing audio.
      limitInputPixels: MAX_ART_PIXELS,
    })
      // A wall-clock budget on the decode+resize itself. The pixel ceiling
      // bounds the working set; it does not bound the TIME a pathological but
      // legal image costs libvips, and the bytes come from a feed-supplied URL
      // at 300 requests a minute. Three seconds is an order of magnitude above
      // a real cover. A timeout rejects into the catch below → 502 → the
      // `artCandidates` ladder falls through to the raw URL, like every other
      // refusal here. `sharp.concurrency(1)` at module scope was considered —
      // it would stop N concurrent decodes oversubscribing a small lambda —
      // and rejected: it serialises every cover behind the slowest one.
      .timeout({ seconds: 3 })
      // `inside`, NEVER `cover`: this route RESIZES, and the surface that
      // draws the picture decides whether to CROP it. A server-side square
      // crop is a decision no caller can undo — every tile here is a square
      // with `object-cover`, so the browser makes the identical crop from an
      // aspect-preserving copy, while a surface that wants the WHOLE picture
      // (<FullscreenPlayer>'s hero, where an episode's 16:9 art had its title
      // sliced off both edges) has no way back to the pixels this already
      // threw away. Both dimensions still bound at `width`, so a tall poster
      // cannot cost more bytes than the square did.
      .resize(width, width, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 4 })
      .toBuffer();
  } catch {
    return NextResponse.json({ error: 'decode failed' }, { status: 502 });
  }

  // `Cache-Control` on the 200 only, as every route here does. A week, not
  // `immutable`: the cache key is the source URL, and a publisher who replaces
  // their cover keeps the same URL, so a permanent cache would pin the old art
  // forever with no way to clear it short of a query-string change.
  //
  // `max-age` as well as `s-maxage`, and this route is where that rule pays
  // most. `s-maxage` binds SHARED caches only; a browser reading a response
  // with no `max-age`, no `ETag` and no `Last-Modified` has no freshness
  // lifetime to work from and no way to revalidate cheaply, so it re-downloads
  // in full on every view. Artwork is the most-repeated subresource this app
  // has — a cover per list row, across twelve surfaces, re-requested on each
  // navigation — so the proxy was winning the 27.68 MB → 0.62 MB it was built
  // for and then paying that 0.62 MB again on every single page view, on a
  // phone, on cellular. The disk cache is the only cache an <img> gets; there
  // is no client-side store behind this one.
  //
  // A day for the private cache, a week for the shared one. Deliberately
  // SHORTER than `s-maxage`, which is the same argument /api/feed's header
  // makes: a private lifetime under the shared one introduces no staleness
  // class the CDN was not already permitted, so a replaced cover still reaches
  // everyone within the window the week-long shared cache already allowed.
  return new NextResponse(new Uint8Array(out), {
    headers: {
      'content-type': 'image/webp',
      'cache-control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
    },
  });
}
