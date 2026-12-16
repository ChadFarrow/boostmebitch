'use client';
import { useEffect, useState } from 'react';
import { BTC_USD_REFRESH_MS, btcUsdFresh, saneBtcUsd } from '@/lib/stream-cost';
import { readCappedJson } from '@/lib/capped-body';

/**
 * The browser's copy of the BTC/USD price, for the "≈ USD 0.6/h" lines.
 *
 * One module-level copy and one request in flight, so the settings panel, the
 * full player's meter and the mini-bar's title share a single `/api/btc-usd`
 * call. Memory only, on purpose: it is a display hint, the route's CDN copy
 * answers fast, and a price kept across visits would only be an older one.
 *
 * `useBtcUsd(false)` asks for nothing, so a listener with streaming off makes
 * no request at all.
 */

let copy: { usd: number; at: number } | null = null;
let inFlight: Promise<void> | null = null;
let lastTry = 0;
const listeners = new Set<() => void>();

/** A failed ask waits this long before the next, so a down upstream is not hammered. */
const RETRY_MS = 60 * 1000;

function current(): number | null {
  return copy && btcUsdFresh(copy.at, Date.now()) ? copy.usd : null;
}

function refresh(): void {
  const now = Date.now();
  if (inFlight) return;
  if (copy && now - copy.at < BTC_USD_REFRESH_MS) return;
  if (now - lastTry < RETRY_MS) return;
  lastTry = now;
  inFlight = (async () => {
    try {
      const res = await fetch('/api/btc-usd', { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const body = (await readCappedJson(res, 4096)) as { usd?: unknown } | null;
      const usd = saneBtcUsd(body?.usd);
      if (usd === null) return;
      // Aged by THIS device's clock from the moment it arrived: the server's
      // `at` is another clock, and a phone a few minutes behind it would read
      // every answer as from the future. The route's cache headers bound how
      // old an answer can be when it arrives (about 20 minutes).
      copy = { usd, at: Date.now() };
      listeners.forEach((l) => l());
    } catch {
      // No price: every line that needs one shows nothing.
    } finally {
      inFlight = null;
    }
  })();
}

/** The price, or `null` while unknown, stale or switched off by `enabled`. */
export function useBtcUsd(enabled: boolean): number | null {
  const [usd, setUsd] = useState<number | null>(() => (enabled ? current() : null));
  useEffect(() => {
    if (!enabled) {
      setUsd(null);
      return;
    }
    const update = () => setUsd(current());
    listeners.add(update);
    update();
    refresh();
    // A tab left open: ask again on the refresh period, and drop a copy that
    // got too old to show.
    const t = setInterval(() => {
      refresh();
      update();
    }, BTC_USD_REFRESH_MS);
    return () => {
      listeners.delete(update);
      clearInterval(t);
    };
  }, [enabled]);
  return usd;
}
