/**
 * What a streaming rate costs in US dollars, and the parse of the rate field.
 *
 * IMPORT-FREE on purpose: `check:streamcost` loads it under plain Node, and the
 * server route `app/api/btc-usd` and the browser both read it. Keep it a leaf.
 *
 * Chad, 2026-12-16: "Could we show how much $ per hour this setting is?" — in
 * the style Castamatic uses after its rate, "25 sats/min = USD 0.6/h": short,
 * one decimal for small amounts. We write "≈", not "=": the price moves and
 * our copy of it can be minutes old.
 *
 * **A number we cannot stand behind is never shown.** No price, a stale price,
 * a price outside a sane range, a rate that is not a positive finite number:
 * every one of those returns `null`, and the caller renders nothing. A wrong
 * dollar figure next to a setting that spends money unattended is worse than
 * none.
 */

/** A BTC/USD price outside this range is a broken answer, not a market. */
export const BTC_USD_MIN = 1_000;
export const BTC_USD_MAX = 10_000_000;

/** How old a price may be and still be shown. */
export const BTC_USD_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** How old the browser's copy may get before it asks again. */
export const BTC_USD_REFRESH_MS = 10 * 60 * 1000;

/**
 * The upstream answer (mempool.space `/api/v1/prices`: `{ time, USD, EUR, … }`)
 * as a price, or `null`. Anything but a finite number in range is `null`:
 * a string, a negative, a zero, a missing field, an array.
 */
export function parseBtcUsd(body: unknown): number | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  return saneBtcUsd((body as Record<string, unknown>).USD);
}

/** One price value as a number we may show, or `null`. */
export function saneBtcUsd(usd: unknown): number | null {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return null;
  if (usd < BTC_USD_MIN || usd > BTC_USD_MAX) return null;
  return usd;
}

/** True when a price fetched at `at` may still be shown at `now`. */
export function btcUsdFresh(at: number, now: number): boolean {
  return Number.isFinite(at) && now - at >= 0 && now - at <= BTC_USD_MAX_AGE_MS;
}

/** Sats to US dollars. `null` when either side is unusable. */
export function satsToUsd(sats: number, usdPerBtc: number | null): number | null {
  if (usdPerBtc === null || !Number.isFinite(usdPerBtc) || usdPerBtc <= 0) return null;
  if (!Number.isFinite(sats) || sats <= 0) return null;
  return (sats / 100_000_000) * usdPerBtc;
}

/**
 * A dollar amount, short. One decimal from $0.10 up (Castamatic's "0.6"), two
 * below it — one decimal there turns the smallest rates into "0.0", a wrong
 * number. Whole dollars from $10, with thousands separators.
 */
export function fmtUsdShort(usd: number): string {
  if (usd < 0.01) return '<0.01';
  if (usd < 0.1) return usd.toFixed(2);
  if (usd < 10) return usd.toFixed(1);
  return Math.round(usd).toLocaleString('en-US');
}

/**
 * The short line after a rate: "≈ USD 0.6/h" for a per-minute rate.
 *
 * A per-TRACK amount has no hourly cost — what triggers a payment is the
 * payment target changing, and how often that happens is the show's business —
 * so that mode prints the cost of one payment, "≈ USD 0.04/track", and never
 * an hour.
 */
export function streamUsdLabel(
  mode: 'rate' | 'track',
  sats: number,
  usdPerBtc: number | null,
): string | null {
  const perUnit = mode === 'track' ? sats : sats * 60;
  const usd = satsToUsd(perUnit, usdPerBtc);
  if (usd === null) return null;
  return `≈ USD ${fmtUsdShort(usd)}/${mode === 'track' ? 'track' : 'h'}`;
}

/**
 * The rate field's text as the number a commit would store, or `null` when a
 * commit would revert it. The ONE parse for the commit and for every live
 * preview (the line under the field, the dollar figure), so what the screen
 * says while you type is exactly what the blur will write — including the
 * clamp: "5" in track mode previews and commits as the floor.
 */
export function parseRateDraft(draft: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(draft)) return null;
  const n = Number(draft);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
