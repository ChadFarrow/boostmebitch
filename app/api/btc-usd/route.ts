import { NextResponse } from 'next/server';
import { BRAND } from '@/lib/brand';
import { readCappedJson } from '@/lib/capped-body';
import { NO_STORE, withErrorHandling } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { parseBtcUsd } from '@/lib/stream-cost';

/**
 * The BTC/USD price, for the "≈ USD 0.6/h" line after a streaming rate.
 *
 * GET /api/btc-usd → { usd, at }   (at = ms since epoch, when WE read it)
 *
 * One fixed upstream, mempool.space's price endpoint (no key, no account).
 * Asked from the server rather than the browser so a listener's IP never
 * reaches a third party for a number that is the same for everybody, and so
 * the CDN copy below answers almost every request.
 *
 * Display only: no payment, no split and no amount the app sends reads this.
 * A failure answers 503 with no-store, and the client shows no dollar figure
 * at all — never a guess.
 */

const UPSTREAM = 'https://mempool.space/api/v1/prices';
/** The real answer is ~120 bytes; anything near this is not that answer. */
const MAX_BYTES = 4096;
/** This instance's copy; the CDN copy (`s-maxage`) is the one most visits hit. */
const REUSE_MS = 5 * 60 * 1000;

let last: { usd: number; at: number } | null = null;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'btc-usd', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const now = Date.now();
    if (!last || now - last.at > REUSE_MS) {
      const res = await fetch(UPSTREAM, {
        headers: { accept: 'application/json', 'User-Agent': BRAND.userAgent },
        signal: AbortSignal.timeout(5000),
        cache: 'no-store',
      });
      const usd = res.ok ? parseBtcUsd(await readCappedJson(res, MAX_BYTES)) : null;
      if (usd === null) {
        if (!res.ok) await res.body?.cancel().catch(() => {});
        return NextResponse.json({ error: 'price unavailable' }, { status: 503, headers: NO_STORE });
      }
      last = { usd, at: now };
    }
    return NextResponse.json(last, {
      headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
    });
  }, 'price unavailable');
}
