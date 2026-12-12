import { NextResponse } from 'next/server';
import { rateLimit, spendLimit } from '@/lib/rate-limit';
import { AUDIO_FULL_FILES_PER_MIN, AUDIO_REQUESTS_PER_MIN, audioCharge } from '@/lib/downloads/audio-limit';
import { safeFetch } from '@/lib/safe-fetch';
import { BRAND } from '@/lib/brand';
import { getErrorMessage, httpUrl } from '@/lib/util';
import {
  MAX_DOWNLOAD_BYTES,
  PROXY_PIECE_MS,
  audioProxyHeaders,
  endPieceAt,
  parseResumeFrom,
  pieceVerdict,
  proxyBodyLength,
} from '@/lib/downloads/download-rules';

/**
 * The enclosure proxy, and it exists ONLY because some hosts refuse the browser.
 *
 * **`docs/downloads.md` used to say this app has no audio proxy and must not
 * grow one, and that was right on the evidence it had.** The evidence changed:
 * `<audio src>` needs no `Access-Control-Allow-Origin` and `fetch()` does, and
 * an iPhone found on 2026-09-20 that `mmmusic.show` sends none — so Mutton,
 * Mead & Music streamed perfectly and could not be saved. Re-measured that day:
 * op3.dev, libsyn, megaphone, transistor and buzzsprout send the header;
 * `mmmusic.show`, `anchor.fm` and `mp3s.nashownotes.com` do not, and that last
 * one is the same audio the op3.dev prefix serves successfully. Self-hosted
 * shows are the gap, and V4V podcasts are disproportionately self-hosted.
 *
 * **THE SHAPE IS `lnurlFetch`'s, NOT A NEW ONE.** `lib/v4v/lnurl-fetch.ts` tries
 * the provider directly and falls back to `/api/lnurl` only when the browser
 * THROWS — on the money path, with CLAUDE.md's blessing. `downloadBytes` now
 * does the same: the direct `mode: 'cors'` fetch is unchanged and still the
 * path every working host takes, so op3.dev, libsyn and the rest never touch
 * this route. **There is no host allowlist**, which was the third objection in
 * that doc: the browser's own refusal is the trigger, so nothing can drift out
 * of date.
 *
 * WHY NOT THE SERVICE-WORKER ROUTE. The alternative was `mode: 'no-cors'` plus
 * a worker serving the opaque response. It needs no server bandwidth and it is
 * very likely broken on the one platform this is for: iOS Safari plays media
 * with byte-range requests and expects `206 Partial Content`, and an opaque
 * response can never produce one — its body is unreadable by definition, which
 * is also why `URL.createObjectURL(await res.blob())` cannot consume it. This
 * route keeps the bytes READABLE, so the blob-URL playback path, the progress
 * bar, the room check and `MAX_DOWNLOAD_BYTES` all keep working unchanged.
 *
 * WHAT IT COSTS, stated plainly: audio bytes through our host for these shows
 * only, ONCE per download — playback afterwards is from the blob and never
 * touches the network. Bounded three ways: the direct path takes every host
 * that allows it, `MAX_DOWNLOAD_BYTES` caps one file, and `rateLimit` caps a
 * client. `safeFetch` answers the SSRF objection the same way it already does
 * for `/api/transcript`, `/api/chapters` and `/api/art`, which proxy
 * feed-supplied URLs today.
 */

// The longest Vercel lets one answer run. A slow host's file does not fit in it
// (222 MB at 94 KB/s is 40 minutes; Chad hit it on 2026-12-05), so the answer
// ends itself at PROXY_PIECE_MS and the client asks for the rest with `from`
// ("A slow proxied download, in pieces" in download-rules.ts). Next reads this
// as a literal: `check:downloads` compares it with PROXY_TIME_LIMIT_MS.
export const maxDuration = 300;
// Audio is never rendered, so nothing here may be cached by a shared cache: the
// URL carries a third party's address and the body is someone's episode.
export const dynamic = 'force-dynamic';

/**
 * Two limits per client, and `lib/downloads/audio-limit.ts` gives the reason for
 * each number: this request count, asked before the host is, and a byte budget
 * below, asked once the host states a length. The count alone was 6 a minute,
 * and it refused the last four tracks of a ten-track album (2026-12-08).
 */
const AUDIO_LIMIT_PER_MIN = AUDIO_REQUESTS_PER_MIN;

export async function GET(req: Request) {
  // The piece's clock starts at arrival: the header wait is part of it.
  const arrivedAt = Date.now();
  const limited = rateLimit(req, 'audio', AUDIO_LIMIT_PER_MIN);
  if (limited) return limited;

  const raw = new URL(req.url).searchParams.get('url');
  // `httpUrl` at the PARSE boundary, the same guard a feed-supplied href gets:
  // it rejects every scheme but http/https before the string reaches safeFetch.
  // Length-capped like /api/chapters, with more slack: enclosure URLs carry
  // tracking-prefix chains.
  const url = raw && raw.length <= 4096 ? httpUrl(raw) : null;
  if (!url) return NextResponse.json({ error: 'bad url' }, { status: 400 });
  // The byte to start at, for the rest of a file a piece did not finish. The
  // host's `Range` header is built from this NUMBER, never from the text.
  const from = parseResumeFrom(new URL(req.url).searchParams.get('from'));
  if (from === null) return NextResponse.json({ error: 'bad from' }, { status: 400 });

  try {
    // `safeFetch` re-validates every redirect hop and resolves each hostname —
    // an IP-literal test alone is beaten by a public DNS record. An enclosure
    // URL comes from a feed, so it is exactly the hostile input it exists for.
    // No `redirect` option: safeFetch sets `manual` itself and walks each hop,
    // re-validating the URL and re-resolving the hostname every time. Passing
    // `follow` here would be overridden and would read as if it were not.
    //
    // The 30 s bound is on the HEADERS only. An abort signal that fires after
    // they arrive also kills the body stream, so `AbortSignal.timeout(30_000)`
    // cut every download longer than 30 s off mid-file — the exact failure
    // `maxDuration = 300` above exists to prevent. The body is bounded by
    // `maxDuration` and `capBytes`.
    const headersDeadline = new AbortController();
    const timer = setTimeout(() => headersDeadline.abort(), 30_000);
    const upstream = await safeFetch(url, {
      // Never forward credentials or the caller's headers: this request is ours,
      // not theirs, and an enclosure needs neither. The User-Agent is OURS:
      // Buzzsprout's audio host answers 403 to Node's default `node`
      // (measured 2026-11-27), so this route passed on a 403 for every
      // Buzzsprout enclosure until this was set.
      //
      // `identity`: a range counts encoded bytes and `fetch` decodes, so an
      // encoded body could neither state a length nor be resumed.
      headers: {
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        'User-Agent': BRAND.userAgent,
        ...(from > 0 ? { Range: `bytes=${from}-` } : {}),
      },
      signal: headersDeadline.signal,
    }).finally(() => clearTimeout(timer));

    // The rest of a file: only a 206 that starts where the client stopped.
    // Anything else is answered 416, which the client reads as "this host
    // cannot continue a download" — never a 502 it would blame on the network.
    const piece = from > 0 ? pieceVerdict(upstream.status, upstream.headers, from) : null;
    if (piece && !piece.ok) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json({ error: 'host cannot resume' }, { status: upstream.status === 404 ? 404 : upstream.ok || upstream.status === 416 ? 416 : 502 });
    }

    if (!upstream.ok) {
      // Release the socket: an unread body holds the connection open.
      await upstream.body?.cancel().catch(() => {});
      // The host's own answer, not a 500: a 404 enclosure is a fact about the
      // feed and the client renders it. 502 keeps our own failures distinct.
      return NextResponse.json(
        { error: `host answered ${upstream.status}` },
        { status: upstream.status === 404 ? 404 : 502 },
      );
    }

    const ct = (upstream.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (ct && !ct.startsWith('audio/') && !ct.startsWith('video/') && ct !== 'application/octet-stream') {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json({ error: 'not an audio file' }, { status: 415 });
    }

    // REFUSE BEFORE STREAMING when the host declares a size over the cap. The
    // client enforces the same ceiling on what actually arrives, because
    // `Content-Length` is a claim and an endless source sends none at all —
    // this is the cheap half, not the guard.
    // For a piece, the WHOLE file's length: the cap is on the file, not the piece.
    const declared = piece?.ok ? piece.total : Number(upstream.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json({ error: 'episode too large' }, { status: 413 });
    }
    if (!upstream.body) {
      return NextResponse.json({ error: 'audio fetch failed' }, { status: 502 });
    }
    // THE BANDWIDTH BOUND: the bytes the host states, or a whole file when it
    // states none or encodes the body (`audioCharge`), against
    // AUDIO_FULL_FILES_PER_MIN whole files a minute per client. Asked only now,
    // because only now is the length known.
    const overBudget = spendLimit(
      req,
      'audio-bytes',
      audioCharge(upstream.headers, MAX_DOWNLOAD_BYTES),
      AUDIO_FULL_FILES_PER_MIN * MAX_DOWNLOAD_BYTES,
    );
    if (overBudget) {
      await upstream.body.cancel().catch(() => {});
      return overBudget;
    }

    // The type, `nosniff`, `no-store` and the length all come from ONE builder
    // in the import-free leaf, so `check:audiowire` sends these exact headers
    // through Next's real `sendResponse`. The length goes on
    // `X-Expected-Length`: Next 15.5.29+ drops a route's `Content-Length`, and
    // it is the progress bar's denominator and the client's truncation count.
    const headers = audioProxyHeaders(upstream.headers, piece);

    // The answer ends ITSELF before Vercel's limit. With a stated length that
    // is a clean short end, which the client counts and continues with `from`;
    // with none it errors, so a cut file can never read as a whole one.
    const statedLength = piece?.ok === true || proxyBodyLength(upstream.headers) !== null;
    const body = endPieceAt(upstream.body, PROXY_PIECE_MS - (Date.now() - arrivedAt), statedLength);
    return new NextResponse(body.pipeThrough(capBytes(MAX_DOWNLOAD_BYTES - from)), {
      status: 200,
      headers,
    });
  } catch (e) {
    // THE MESSAGE IS LOGGED, NEVER RETURNED — the same split `withErrorHandling`
    // makes, and for the reason CLAUDE.md states: `assertSafeFetchUrl` names the
    // host it rejected, so reflecting it here would turn the SSRF guard into an
    // oracle that answers "is this address internal?" for any URL a caller
    // wants tested. The client only needs to know the read failed.
    console.error('[api] audio fetch failed:', getErrorMessage(e, 'unknown error'));
    return NextResponse.json({ error: 'audio fetch failed' }, { status: 502 });
  }
}

/**
 * THE CAP ON WHAT ACTUALLY ARRIVES. `Content-Length` is a claim, and a source
 * that sends none would otherwise stream for the whole of `maxDuration` — the
 * client stops at `MAX_DOWNLOAD_BYTES`, but a caller that is not our client
 * need not. Past the cap the stream ERRORS rather than ending, so no reader can
 * mistake a cut-off body for a whole file.
 */
function capBytes(max: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > max) {
        controller.error(new Error('episode too large'));
        return;
      }
      controller.enqueue(chunk);
    },
  });
}
