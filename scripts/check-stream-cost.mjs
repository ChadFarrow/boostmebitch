// Pins the dollar figure after a streaming rate ("≈ USD 0.6/h") and the one
// parse of the rate field (lib/stream-cost.ts).
//
// Usage:
//   npm run check:streamcost
//
// Two ways this goes wrong, both quietly:
//
// - A WRONG NUMBER beside a setting that spends money unattended. Castamatic's
//   style is one decimal ("USD 0.6/h"), and one decimal everywhere prints the
//   smallest rates as "0.0" — 1 sat/min at ~$43k is $0.026 an hour. `naive()`
//   below is that version: it must FAIL the 1 sat/min vector, or the vectors
//   stopped testing it. A broken price (a string, a zero, a 1000x unit slip)
//   must give NO figure, never a figure.
// - The line under the field and the field disagreeing (Chad's beta screenshot,
//   2026-12-16: the field said 25, the line "Streams 10 sats/min"). The preview
//   and the commit both read `parseRateDraft`, so it must agree with what the
//   old commit stored for every input, clamp included.
//
// It imports lib/stream-cost.ts directly via --experimental-strip-types, so this
// runs the shipping functions rather than a copy, and the module must stay
// import-free (asserted at the bottom).
import {
  btcUsdFresh,
  BTC_USD_MAX_AGE_MS,
  fmtUsdShort,
  parseBtcUsd,
  parseRateDraft,
  saneBtcUsd,
  streamUsdLabel,
} from '../lib/stream-cost.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) { console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  failures++;
};

// mempool.space /api/v1/prices, as it answered on 2026-12-16.
const WIRE = { time: 1797434709, USD: 43008, EUR: 40320, GBP: 33769, CAD: 62189, CHF: 37500, AUD: 67240, JPY: 6977488 };
const P = 43008;

console.log('parseBtcUsd — the upstream answer');
const PARSE = [
  [WIRE, 43008],
  [{ USD: 98765.4 }, 98765.4],
  [{ USD: '43008' }, null],        // a string is not a price
  [{ USD: 0 }, null],
  [{ USD: -43008 }, null],
  [{ USD: 43.008 }, null],          // a unit slip (thousands) is out of range
  [{ USD: 43008000000 }, null],
  [{ USD: Number.NaN }, null],
  [{ USD: Infinity }, null],
  [{ EUR: 40320 }, null],           // no USD field
  [[43008], null],
  [null, null],
  ['43008', null],
];
for (const [body, want] of PARSE) {
  const got = parseBtcUsd(body);
  check(`${JSON.stringify(body)} -> ${want}`, got === want, `got ${got}`);
}
check('saneBtcUsd(43008) -> 43008', saneBtcUsd(43008) === 43008);
check('saneBtcUsd(undefined) -> null', saneBtcUsd(undefined) === null);

console.log('btcUsdFresh — how old a price may be shown');
const NOW = 1_800_000_000_000;
check('just read', btcUsdFresh(NOW, NOW));
check('at the limit', btcUsdFresh(NOW - BTC_USD_MAX_AGE_MS, NOW));
check('past the limit', !btcUsdFresh(NOW - BTC_USD_MAX_AGE_MS - 1, NOW));
check('from the future', !btcUsdFresh(NOW + 1000, NOW));
check('NaN', !btcUsdFresh(Number.NaN, NOW));

console.log('streamUsdLabel — the line after the rate');
// [mode, sats, price, want]
const LABELS = [
  ['rate', 25, P, '≈ USD 0.6/h'],      // Chad's screenshot rate; Castamatic printed "USD 0.6/h"
  ['rate', 10, P, '≈ USD 0.3/h'],      // the default rate: 600 sats/h = $0.258
  ['rate', 1, P, '≈ USD 0.03/h'],      // the floor: one decimal would print 0.0
  ['rate', 100, P, '≈ USD 2.6/h'],
  ['rate', 1000, P, '≈ USD 26/h'],
  ['rate', 10000, P, '≈ USD 258/h'],
  ['rate', 10000, 98_000, '≈ USD 588/h'],
  ['rate', 1, 1500, '≈ USD <0.01/h'],  // a tiny price: never 0.00
  ['track', 100, P, '≈ USD 0.04/track'], // per track: never an hour
  ['track', 100000, P, '≈ USD 43/track'],
  ['rate', 25, null, null],            // no price, no figure
  ['rate', 0, P, null],
  ['rate', Number.NaN, P, null],
  ['rate', 25, 0, null],
];
for (const [mode, sats, price, want] of LABELS) {
  const got = streamUsdLabel(mode, sats, price);
  check(`${mode} ${sats} @ ${price} -> ${want}`, got === want, `got ${got}`);
}

console.log('fmtUsdShort');
for (const [usd, want] of [[0.004, '<0.01'], [0.026, '0.03'], [0.099, '0.10'], [0.1, '0.1'], [0.645, '0.6'], [9.94, '9.9'], [10, '10'], [1234.5, '1,235']]) {
  check(`${usd} -> ${want}`, fmtUsdShort(usd) === want, `got ${fmtUsdShort(usd)}`);
}

console.log('naive one-decimal formatter must fail the floor vector');
const naive = (usd) => usd.toFixed(1);
check('naive prints 1 sat/min as 0.0 (the bug this pins)', naive((60 / 1e8) * P) === '0.0');

console.log('parseRateDraft — what the preview shows is what the commit stores');
// The commit before this change: `!draft || !Number.isFinite(n) || n < 1` reverts,
// else clamp(floor(n)). Recorded from that code; the field strips non-digits.
const OLD = (draft, min, max) => {
  const n = Number(draft);
  if (!draft || !Number.isFinite(n) || n < 1) return null;
  return Math.min(max, Math.max(min, Math.floor(n)));
};
const DRAFTS = ['', '0', '00', '1', '25', '025', '250', '9999', '10000', '10001', '999999999', '5', '100'];
for (const [min, max] of [[1, 10_000], [100, 100_000]]) {
  for (const d of DRAFTS) {
    const got = parseRateDraft(d, min, max);
    const want = OLD(d, min, max);
    check(`"${d}" in [${min}, ${max}] -> ${want}`, got === want, `got ${got}`);
  }
}
check('"25" per minute previews 25', parseRateDraft('25', 1, 10_000) === 25);
check('"5" per track previews the 100 floor', parseRateDraft('5', 100, 100_000) === 100);
check('"12a" is not a number', parseRateDraft('12a', 1, 10_000) === null);

console.log('lib/stream-cost.ts stays import-free');
const problems = importFreeProblems('lib/stream-cost.ts');
check('no imports plain Node cannot load', problems.length === 0, problems.join('; '));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall stream-cost checks pass');
