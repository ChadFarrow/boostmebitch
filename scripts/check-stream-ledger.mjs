// Pins the streaming-sats accrual math.
//
// Usage:
//   npm run check:stream
//
// Run it after ANY edit to lib/v4v/stream-ledger.ts.
//
// Why this one earns a check script, alongside the key derivations and the two
// sanitizers: every OTHER payment in this app is a button someone pressed with
// an amount they typed. Streaming spends money on a timer, unattended, with no
// confirmation step and — until the wallet balance visibly drifts — no feedback
// at all. An off-by-60 here doesn't throw and doesn't fail typecheck. It either
// quietly drains a wallet at 60× the rate the user chose, or quietly pays
// nothing while the UI insists it's streaming. Both read as "working".
//
// `--experimental-strip-types` lets this .mjs import the real .ts module, so the
// pin executes production code rather than a copy of it. That's the whole
// point: a copy stays green while the shipping numbers drift, which is the
// exact failure being guarded.
//
// Two stderr warnings are expected and harmless: ExperimentalWarning (type
// stripping) and the "Reparsing as ES module" notice. Do NOT silence the second
// by adding "type": "module" to package.json — that reinterprets
// postcss.config.js / tailwind.config.js and can break the build.
//
// ---------------------------------------------------------------------------
// A vector that passes the moment it is written has proved nothing, so every
// vector added for the playback-clock / track-round-up change was replayed
// against the implementation it replaced and against the obvious wrong version
// of the new one. Reproduce either by checking out the previous
// lib/v4v/stream-ledger.ts, or by deleting FLOOR_EPSILON_MSAT from payableSats,
// and re-running.
//
// Thirteen fail against the PRE-CHANGE ledger (wall-clock gate, floor-only
// rounding): the two interval-gate vectors, "wall clock alone does not settle",
// "a track bucket rounds up to its artist", "…and the track bucket is drained,
// not carried", "…but the payout clock still advances", "before the interval
// nothing settles", "…and the ledger is returned untouched", "the batch
// consumes exactly one interval of the payout clock", "a stalled window does
// not settle short", and all four countdown vectors.
//
// One fails against a bare `Math.ceil` with no epsilon, and ONLY that one:
// "float dust above a whole sat does not round a track up". It is the single
// thing standing between an exact 100-sat window and a 101.
//
// The rest are the must-still-work half and legitimately pass against both —
// "the host bucket floors", the clean (unstalled) 100-sat window, "round-up
// does not lift a sub-floor track bucket over the gate", the two conservation
// bounds, "a batch that pays nothing consumes no clock". An input the older
// implementation also handled is a property of that input, not a hole; those
// guard the new code against the next edit, not against the last one.
// ---------------------------------------------------------------------------

import {
  addMissed,
  missedParts,
  MISSED_CAP,
  MISSED_MAX_AGE_MS,
  readMissed,
  accrue,
  accruedSats,
  balanceWaits,
  markHeard,
  mergeBalances,
  parseStreamBalance,
  readStreamName,
  saysLess,
  STREAM_OWNER_SILENT_MS,
  allocationTrackBucket,
  creditFixed,
  endSong,
  leaveSong,
  resumeAt,
  STREAM_END_HEARD_MS,
  STREAM_TOP_SPEED,
  tickSteps,
  STREAM_TRACK_CREDIT_DEBOUNCE_MS,
  STREAM_TRACK_MIN_PLAY_MS,
  STREAM_ENDED_OBSERVATIONS,
  endedVerdict,
  failedRunIsRefundable,
  splitRetryDelayMs,
  splitRetryDue,
  SPLIT_RETRY_DELAYS_MS,
  SPLIT_RETRY_STEADY_MS,
  trackBucket,
  createLedger,
  ITEM_SONG,
  isShowPart,
  partStart,
  readStreamMode,
  songGone,
  songCosts,
  streamTick,
  DEFAULT_STREAM_AMOUNT_PER_TRACK,
  DEFAULT_STREAM_RATE_PER_MIN,
  fundedBuckets,
  HOST_BUCKET,
  isStaleLedger,
  msUntilSettle,
  settleBatch,
  windowKnown,
  worthSaving,
  settlePlan,
  STREAM_AMOUNT_MAX_SATS,
  STREAM_AMOUNT_MIN_SATS,
  STREAM_MAX_TICK_MS,
  STREAM_MIN_SETTLE_SATS,
  STREAM_PENDING_MAX_AGE_MS,
  STREAM_POS_CARRY_MAX_MS,
  STREAM_RATE_MAX_PER_MIN,
  STREAM_SETTLE_INTERVAL_MS,
} from '../lib/v4v/stream-ledger.ts';
import { PLAYBACK_RATES } from '../lib/util.ts';

let failures = 0;

function check(label, actual, expected) {
  if (actual === expected) {
    console.log(`  ok   ${label}`);
    return true;
  }
  console.error(`  FAIL ${label}\n       expected: ${expected}\n       actual:   ${actual}`);
  failures++;
  return false;
}

// The ledger carries UNROUNDED msat on purpose (see accrue), so sub-sat
// expectations are compared with a tolerance far tighter than a millisat.
// Anything that fails this is a real arithmetic change, not float noise.
function checkClose(label, actual, expected) {
  if (Math.abs(actual - expected) < 1e-6) {
    console.log(`  ok   ${label}`);
    return true;
  }
  console.error(`  FAIL ${label}\n       expected: ~${expected}\n       actual:   ${actual}`);
  failures++;
  return false;
}

const T0 = 1_700_000_000_000; // fixed epoch — nothing here may read the clock

/** Play `seconds` of audio in `stepSec` ticks, wall clock and position in step.
 *  `allocate(position)` mimics the engine's allocationAt() when given. */
function listen(ledger, { seconds, ratePerMin, stepSec = 1, startMs = T0, startPos = 0, allocate }) {
  let l = ledger;
  for (let s = stepSec; s <= seconds; s += stepSec) {
    const positionSec = startPos + s;
    l = accrue(l, {
      nowMs: startMs + s * 1000,
      positionSec,
      playing: true,
      ratePerMin,
      allocation: allocate ? allocate(positionSec) : undefined,
    });
  }
  return l;
}

/**
 * Play `steps.length` one-second wall-clock ticks where the POSITION advances
 * by a caller-chosen amount each tick.
 *
 * This is the real-world shape `listen()` can't produce: position reaches the
 * store as a floored whole second pushed from `timeupdate`, while the engine
 * ticks on its own 1 Hz timer, so the two drift and a tick sometimes sees two
 * position steps and sometimes none. `steps` is that sequence in seconds.
 */
function driftListen(ledger, { steps, ratePerMin, startMs = T0, startPos = 0 }) {
  let l = ledger;
  let pos = startPos;
  let ms = startMs;
  for (const step of steps) {
    pos += step;
    ms += 1000;
    l = accrue(l, { nowMs: ms, positionSec: pos, playing: true, ratePerMin });
  }
  return l;
}

/**
 * A ledger with the payout clock parked at `billedMs`.
 *
 * The clock counts PLAYBACK, so a vector can no longer fake an un-elapsed
 * interval by rewinding `lastSettleMs` or by choosing a small `nowMs` — those
 * gate nothing now. This is the knob that does.
 */
function withBilled(ledger, billedMs) {
  return { ...ledger, billedMs };
}

/** Stand-in for the engine's allocationAt over a fixed track list. */
function tracksAllocator(tracks) {
  return (positionSec) => {
    const t = tracks.find((x) => positionSec >= x.start && positionSec < x.start + x.duration);
    if (!t) return [{ bucket: HOST_BUCKET, fraction: 1 }];
    const pct = t.remotePct ?? 100;
    return [
      { bucket: t.bucket, fraction: pct / 100 },
      { bucket: HOST_BUCKET, fraction: 1 - pct / 100 },
    ];
  };
}

// --- Constants are part of the contract ------------------------------------
// A settle interval or floor that silently changed is a behaviour change users
// feel in their wallet, so they're pinned like any other vector.

console.log('constants');
check('settle interval is 10 min', STREAM_SETTLE_INTERVAL_MS, 600_000);
check('minimum settle is 10 sats', STREAM_MIN_SETTLE_SATS, 10);
check('max single tick is 5 min', STREAM_MAX_TICK_MS, 300_000);
check('pending accrual expires after 24 h', STREAM_PENDING_MAX_AGE_MS, 86_400_000);
// The rate a user gets by flipping a switch, having typed nothing. It is the
// only number in this file that spends money without the user ever having seen
// it, so it is pinned twice — once as itself, once as what it costs per hour.
check('default rate is 10 sats/min', DEFAULT_STREAM_RATE_PER_MIN, 10);
check('…which is 600 sats/hour', DEFAULT_STREAM_RATE_PER_MIN * 60, 600);
check('rate ceiling is 10,000 sats/min', STREAM_RATE_MAX_PER_MIN, 10_000);
// The per-track pair is the same promise in the other unit, and it is the one
// that shipped unpinned: the amount a user gets by switching the unit to
// "track" having typed nothing. Its hourly cost depends on how fast the show
// changes target, which is exactly why the number itself has to be deliberate —
// on a Split Kit broadcast every promo and shared photo is a target of its own.
check('default is 100 sats/track', DEFAULT_STREAM_AMOUNT_PER_TRACK, 100);
check('…so a 12-track hour costs 1,200 sats', DEFAULT_STREAM_AMOUNT_PER_TRACK * 12, 1_200);
check('per-track ceiling is 100,000 sats', STREAM_AMOUNT_MAX_SATS, 100_000);
check('per-track floor is 100 sats', STREAM_AMOUNT_MIN_SATS, 100);
check('…and the default is not under it', DEFAULT_STREAM_AMOUNT_PER_TRACK >= STREAM_AMOUNT_MIN_SATS, true);
check('position carry is capped at 2 s', STREAM_POS_CARRY_MAX_MS, 2_000);

// --- Accrual ---------------------------------------------------------------

console.log('\naccrue — the headline case');
{
  // Ten minutes at 10 sats/min is exactly 100 sats. If this line ever fails,
  // read the number before touching anything: 6000 means per-second is being
  // treated as per-minute, 1.67 means the reverse.
  const l = listen(createLedger('k', T0), { seconds: 600, ratePerMin: 10 });
  check('10 min @ 10 sats/min = 100 sats', accruedSats(l), 100);
  checkClose('…and no msat dust left over', accruedSats(l) * 1000, 100_000);
}
{
  const l = listen(createLedger('k', T0), { seconds: 60, ratePerMin: 1 });
  check('1 min @ 1 sat/min = 1 sat', accruedSats(l), 1);
}
{
  // Sub-sat-per-tick rates are why the ledger is denominated in msat. Rounding
  // each tick to whole sats would floor 3,600 times an hour and pay nothing.
  const l = listen(createLedger('k', T0), { seconds: 3600, ratePerMin: 1 });
  check('1 hour @ 1 sat/min = 60 sats (no per-tick rounding loss)', accruedSats(l), 60);
}

console.log('\naccrue — a backgrounded tab is real listening');
{
  // iOS suspends timers while the audio keeps playing, so one tick can cover
  // minutes. Wall clock AND position both advanced, so it must be paid in full.
  // Counting ticks instead of measuring them under-pays this by 60×.
  const l = accrue(createLedger('k', T0), {
    nowMs: T0 + 60_000,
    positionSec: 60,
    playing: true,
    ratePerMin: 10,
  });
  check('one 60 s tick accrues a full minute', accruedSats(l), 10);
}

console.log('\naccrue — what must NOT be billed');
{
  // A suspended laptop: hours of wall clock, but the audio never advanced.
  const l = accrue(createLedger('k', T0), {
    nowMs: T0 + 6 * 3600_000,
    positionSec: 0,
    playing: true,
    ratePerMin: 10,
  });
  check('6 h asleep (position frozen) accrues nothing', accruedSats(l), 0);
}
{
  // Dragging the scrubber forward 10 minutes in one second of real time.
  const l = accrue(createLedger('k', T0), {
    nowMs: T0 + 1000,
    positionSec: 600,
    playing: true,
    ratePerMin: 10,
  });
  checkClose('seeking forward bills only elapsed wall time', (l.buckets[HOST_BUCKET] ?? 0), 10 * 1000 / 60);
}
{
  const seeked = accrue(
    { ...createLedger('k', T0), lastPositionSec: 600 },
    { nowMs: T0 + 1000, positionSec: 0, playing: true, ratePerMin: 10 },
  );
  check('seeking backward never accrues negative', (seeked.buckets[HOST_BUCKET] ?? 0), 0);
}
{
  const paused = accrue(createLedger('k', T0), {
    nowMs: T0 + 60_000,
    positionSec: 60,
    playing: false,
    ratePerMin: 10,
  });
  check('paused accrues nothing', (paused.buckets[HOST_BUCKET] ?? 0), 0);
  check('…but still stamps the clock', paused.lastTickMs, T0 + 60_000);
  // If a pause didn't re-stamp, resuming would bill the entire pause as one
  // giant delta.
  const resumed = accrue(paused, {
    nowMs: T0 + 61_000,
    positionSec: 61,
    playing: true,
    ratePerMin: 10,
  });
  checkClose('…so resuming bills one second, not the whole pause', (resumed.buckets[HOST_BUCKET] ?? 0), 10 * 1000 / 60);
}
{
  const off = listen(createLedger('k', T0), { seconds: 600, ratePerMin: 0 });
  check('rate 0 accrues nothing', (off.buckets[HOST_BUCKET] ?? 0), 0);
}
{
  // A clock jump (NTP correction, DST write) with position agreeing is the one
  // case the cap exists for.
  const jumped = accrue(createLedger('k', T0), {
    nowMs: T0 + 24 * 3600_000,
    positionSec: 24 * 3600,
    playing: true,
    ratePerMin: 10,
  });
  checkClose('a 24 h delta is capped at 5 min', (jumped.buckets[HOST_BUCKET] ?? 0), 10 * STREAM_MAX_TICK_MS / 60);
}
{
  // Media that hasn't loaded reports NaN — it must not poison the ledger.
  const nan = accrue(createLedger('k', T0), {
    nowMs: T0 + 1000,
    positionSec: NaN,
    playing: true,
    ratePerMin: 10,
  });
  check('NaN position accrues nothing', (nan.buckets[HOST_BUCKET] ?? 0), 0);
  check('…and leaves the last position intact', nan.lastPositionSec, 0);
}

// --- The position carry ----------------------------------------------------
// Position reaches the ledger as a floored whole second pushed from
// `timeupdate`; the engine ticks on its own 1 Hz timer. They drift, so a tick
// sometimes spans two position steps and the next spans none. min(wall, pos)
// clips the double and bills nothing for the empty one, and because min() only
// ever clips upward the error never cancels — it is a permanent, always-under
// payment. These pin the carry that fixes it, and the bound that keeps it from
// becoming the "wall clock alone bills sleep" failure it sits next to.

console.log('\naccrue — the position carry');
{
  // The pathological sequence: a tick spanning two position steps, then one
  // spanning none, over four wall seconds. Without a carry this bills 2 s
  // instead of 4 — a 50% loss in the worst case.
  const drift = driftListen(createLedger('k', T0), { steps: [2, 0, 2, 0], ratePerMin: 60 });
  const steady = driftListen(createLedger('k', T0), { steps: [1, 1, 1, 1], ratePerMin: 60 });
  checkClose(
    'a tick that sees two position steps banks one for the tick that sees none',
    (drift.buckets[HOST_BUCKET] ?? 0),
    4 * 1000,   // 4 s at 60 sats/min = 4 sats = 4000 msat
  );
  checkClose(
    '…billing exactly what the same four seconds bill with no drift at all',
    (drift.buckets[HOST_BUCKET] ?? 0),
    (steady.buckets[HOST_BUCKET] ?? 0),
  );
}
{
  // The carry only reaches FORWARD, so an empty tick with nothing yet banked is
  // lost — there is no backward carry and adding one would mean billing time
  // before observing it. That costs ONE step per session, at the head, and is
  // pinned here so it stays a bounded head loss and never becomes per-tick
  // again: 60 s of the worst-case alternation bills 59, not 30.
  const steps = [];
  for (let i = 0; i < 30; i++) steps.push(0, 2);
  const l = driftListen(createLedger('k', T0), { steps, ratePerMin: 60 });
  checkClose('a session-long drift loses one step at the head and nothing after',
    (l.buckets[HOST_BUCKET] ?? 0), 59 * 1000);
}
{
  // THE bound, and the reason every "must NOT be billed" pin above survives:
  // the carry is added BEFORE the wall clip, so no run of ticks can ever bill
  // more time than actually passed. Here five seconds of position arrive in one
  // wall second — which the tolerance reads as a seek — and four wall seconds
  // buy at most four seconds of listening no matter what.
  const l = driftListen(createLedger('k', T0), { steps: [0, 0, 0, 5], ratePerMin: 60 });
  check('the carry never lets a run of ticks bill more than its wall clock',
    (l.buckets[HOST_BUCKET] ?? 0) <= 4 * 1000, true);
  checkClose('…and a 5 s jump in one wall second bills that one second', (l.buckets[HOST_BUCKET] ?? 0), 1000);
}
{
  const carried = driftListen(createLedger('k', T0), { steps: [0, 2], ratePerMin: 60 });
  check('a carry is left behind for the next tick', carried.posCarryMs > 0, true);
  // A jump is not drift. Letting a forward seek fund later idle ticks would
  // reintroduce exactly what min(wall, position) exists to prevent.
  const seeked = accrue(carried, {
    nowMs: T0 + 3000, positionSec: 600, playing: true, ratePerMin: 60,
  });
  check('a forward seek clears the carry', seeked.posCarryMs, 0);
  const paused = accrue(carried, {
    nowMs: T0 + 3000, positionSec: 2, playing: false, ratePerMin: 60,
  });
  check('a pause clears the carry', paused.posCarryMs, 0);
  const nan = accrue(carried, {
    nowMs: T0 + 3000, positionSec: NaN, playing: true, ratePerMin: 60,
  });
  check('a non-finite position clears the carry', nan.posCarryMs, 0);
}
{
  // Ten seconds of position arriving in one tick is a seek by the tolerance
  // rule, so nothing banks — the cap is belt-and-braces on top of that.
  const l = driftListen(createLedger('k', T0), { steps: [0, 0, 0, 0, 0, 10], ratePerMin: 60 });
  check('the carry never exceeds its cap', l.posCarryMs <= STREAM_POS_CARRY_MAX_MS, true);
}
{
  // The ONE semantic the carry genuinely changes, pinned so changing it back is
  // deliberate: a ledger already holding a carry, that then sleeps, spends the
  // carry. That is correct — it is time genuinely played and not yet billed —
  // and it is bounded at 2 s, i.e. a third of a sat at 10 sats/min. Compare
  // with the "6 h asleep accrues nothing" pin above, which is a FRESH ledger
  // and still bills exactly zero.
  const carried = driftListen(createLedger('k', T0), { steps: [0, 2], ratePerMin: 60 });
  const slept = accrue(carried, {
    nowMs: T0 + 2000 + 6 * 3600_000,
    positionSec: 2,
    playing: true,
    ratePerMin: 60,
  });
  const billed = (slept.buckets[HOST_BUCKET] ?? 0) - (carried.buckets[HOST_BUCKET] ?? 0);
  check(
    '6 h asleep holding a carry bills the carry and not one ms more',
    billed <= 60 * STREAM_POS_CARRY_MAX_MS / 60 && billed >= 0,
    true,
  );
}

// --- Live shows: metering against a live clock -----------------------------
//
// A live item is metered by the SAME accrue() as an on-demand episode — there
// is no live mode, deliberately. What makes that safe is that a live source's
// currentTime is a monotonically growing clock, so `min(wall, position)` reads
// the same as wall time. These pin the two shapes a live stream actually
// produces, because the failure they'd hide is silent in both directions: a
// live path that bills nothing looks identical to one that's working, and one
// that bills wall-clock unchecked would charge a sleeping laptop.
console.log('\naccrue — a live stream\'s clock');
{
  // 1. The ordinary case: an icecast/HLS clock ticking in step with the wall.
  const l = listen(createLedger('live', T0), { seconds: 600, ratePerMin: 10 });
  check('a live clock in step with the wall bills the wall', accruedSats(l), 100);
}
{
  // 2. hls.js catching up to the live edge after a background: position jumps
  //    far past the wall. This must bill the WALL, never the jump — the same
  //    protection a forward scrub gets, arriving by a different route.
  let l = createLedger('live', T0);
  l = accrue(l, { nowMs: T0 + 1_000, positionSec: 1, playing: true, ratePerMin: 60 });
  const before = l.buckets[HOST_BUCKET] ?? 0;
  l = accrue(l, { nowMs: T0 + 2_000, positionSec: 61, playing: true, ratePerMin: 60 });
  const billed = (l.buckets[HOST_BUCKET] ?? 0) - before;
  check('a 60 s jump to the live edge bills one tick, not sixty', billed, 1000);
  check('…and clears the carry, so the jump cannot fund later idle ticks', l.posCarryMs, 0);
}
{
  // 3. A source that re-sources and resets its clock to 0. Bills nothing for
  //    that tick rather than going negative or wrapping.
  let l = createLedger('live', T0);
  l = accrue(l, { nowMs: T0 + 1_000, positionSec: 30, playing: true, ratePerMin: 60 });
  const before = l.buckets[HOST_BUCKET] ?? 0;
  l = accrue(l, { nowMs: T0 + 2_000, positionSec: 0, playing: true, ratePerMin: 60 });
  check('a live re-source resetting to 0 bills nothing', (l.buckets[HOST_BUCKET] ?? 0), before);
  check('…and stamps the new position, so the next tick is not a giant delta',
    l.lastPositionSec, 0);
}
{
  // 4. The one that would be silent: a source whose clock never advances at
  //    all. This bills NOTHING, and that is the documented behaviour — pinned
  //    so it's a known limitation rather than a surprise. <StreamMeter> showing
  //    a stuck 0 is the tell.
  let l = createLedger('live', T0);
  for (let s = 1; s <= 60; s += 1) {
    l = accrue(l, { nowMs: T0 + s * 1000, positionSec: 0, playing: true, ratePerMin: 60 });
  }
  check('a live clock pinned at 0 bills nothing (known limitation)', accruedSats(l), 0);
}

// --- Settlement ------------------------------------------------------------

console.log('\nsettlePlan — thresholds');
{
  const l = listen(createLedger('k', T0), { seconds: 600, ratePerMin: 10 });
  const now = T0 + 600_000;
  check(
    'below the interval, no settle',
    settlePlan(withBilled(l, STREAM_SETTLE_INTERVAL_MS - 1000), {
      bucket: HOST_BUCKET, nowMs: now, recipientCount: 3,
    }),
    null,
  );
  // The gate is PLAYBACK time, so ten minutes of wall clock with the clock
  // unmoved settles nothing. This is the whole 97-instead-of-100 fix: a window
  // that stalled has not earned its payout yet, and waiting is the honest
  // answer. Rewinding lastSettleMs, which is how this vector used to fake an
  // un-elapsed interval, now gates nothing at all.
  check(
    'wall clock alone does not settle — only playback does',
    settlePlan(withBilled(l, 0), { bucket: HOST_BUCKET, nowMs: now + 3_600_000, recipientCount: 3 }),
    null,
  );
  const plan = settlePlan(l, { bucket: HOST_BUCKET, nowMs: now, recipientCount: 3 });
  check('interval elapsed → settles', plan?.sats, 100);
  // Spent to zero, so the key is dropped rather than left as a 0 entry — a
  // fifty-track show would otherwise persist fifty dead buckets.
  check('…and the emptied bucket is dropped', plan?.nextLedger.buckets[HOST_BUCKET], undefined);
  check('…leaving nothing owed', plan && accruedSats(plan.nextLedger), 0);
  check('…and the settle clock resets', plan?.nextLedger.lastSettleMs, now);
}
{
  // 5 sats is under STREAM_MIN_SETTLE_SATS — carry, don't send dust.
  const l = listen(createLedger('k', T0), { seconds: 30, ratePerMin: 10 });
  check('under the minimum carries even when forced', settlePlan(l, {
    bucket: HOST_BUCKET, nowMs: T0 + 30_000, recipientCount: 2, force: true,
  }), null);
  check('…and the accrual is untouched', accruedSats(l), 5);
}
{
  // More recipients than STREAM_MIN_SETTLE_SATS: splitSats guarantees 1 sat
  // each by pulling from the largest allocation, so a 12-sat batch across 20
  // recipients starves legs. The floor has to rise with the recipient count.
  const l = listen(createLedger('k', T0), { seconds: 72, ratePerMin: 10 });
  check('12 sats across 20 recipients carries', settlePlan(l, {
    bucket: HOST_BUCKET, nowMs: T0 + 72_000, recipientCount: 20, force: true,
  }), null);
  check('12 sats across 5 recipients settles', settlePlan(l, {
    bucket: HOST_BUCKET, nowMs: T0 + 72_000, recipientCount: 5, force: true,
  })?.sats, 12);
}
{
  const l = listen(createLedger('k', T0), { seconds: 100, ratePerMin: 10 });
  const plan = settlePlan(l, { bucket: HOST_BUCKET, nowMs: T0 + 100_000, recipientCount: 1, force: true });
  check('forced settle skips the interval wait', plan?.sats, 16);
  // 16.666 sats accrued, 16 sent — the HOST bucket carries the remainder,
  // because it accumulates all episode and is paid again and again.
  checkClose('…and the host carries the sub-sat remainder', plan?.nextLedger.buckets[HOST_BUCKET], l.buckets[HOST_BUCKET] - 16_000);
}

// The two bucket kinds get OPPOSITE rounding, because they have opposite
// lifetimes. Getting this backwards is worth real money in both directions: a
// flooring track bucket drops its remainder at the next item change (six tracks
// sharing a clean 100 sent 96), and a rounding host bucket turns an exact
// 100-sat window into 101 for every listener on an ordinary podcast.
console.log('\nsettlePlan — a track rounds up, the host floors');
{
  // The identical balance, 16.666 sats, in each kind of bucket.
  const track = 't:feed-a:item-1';
  const l = {
    ...createLedger('k', T0),
    buckets: { [HOST_BUCKET]: 16_666.6667, [track]: 16_666.6667 },
    billedMs: STREAM_SETTLE_INTERVAL_MS,
  };
  const host = settlePlan(l, { bucket: HOST_BUCKET, nowMs: T0, recipientCount: 1, force: true });
  const trk = settlePlan(l, { bucket: track, nowMs: T0, recipientCount: 1, force: true });
  check('the host bucket floors', host?.sats, 16);
  check('a track bucket rounds up to its artist', trk?.sats, 17);
  // A track plays once. "Carry the remainder" means "drop it when the item
  // changes", so the bucket is drained to nothing and its key goes.
  check('…and the track bucket is drained, not carried', trk?.nextLedger.buckets[track], undefined);
  // storage.streamPending rejects the WHOLE ledger over one negative balance,
  // which would discard every other bucket's real sats along with it.
  check(
    'a rounded-up bucket never leaves a negative balance',
    !!trk && Object.values(trk.nextLedger.buckets).every((v) => v >= 0),
    true,
  );
  // The epsilon, on the round-up side. A clean window holds a few parts in 10¹³
  // ABOVE its whole sat, so a bare Math.ceil returns 101 for an exact 100 and
  // destroys the property the payout clock exists to give.
  const clean = listen(createLedger('k', T0), { seconds: 600, ratePerMin: 10 });
  const exact = {
    ...clean,
    buckets: { [track]: clean.buckets[HOST_BUCKET] },
    billedMs: STREAM_SETTLE_INTERVAL_MS,
  };
  check(
    'float dust above a whole sat does not round a track up',
    settlePlan(exact, { bucket: track, nowMs: T0, recipientCount: 1, force: true })?.sats,
    100,
  );
}
{
  // The round-up must not be applied to the ELIGIBILITY test. 9.5 sats ceils to
  // 10, and testing the payable figure instead of the honest one would lift it
  // over a floor that exists because a 3-sat payment costs the same routing fee
  // as a 300-sat one.
  const l = {
    ...createLedger('k', T0),
    buckets: { 't:short:1': 9_500 },
    billedMs: STREAM_SETTLE_INTERVAL_MS,
  };
  check('round-up does not lift a sub-floor track bucket over the gate', settlePlan(l, {
    bucket: 't:short:1', nowMs: T0, recipientCount: 2, force: true,
  }), null);
}

// --- valueTimeSplits: a music show that changes artist mid-batch ------------
// The case this whole bucketing scheme exists for. Settlement is batched every
// ten minutes; a V4V music show hands payment to a different artist every three
// or four. One balance would have to pay whoever happened to be playing when
// the timer fired — wrong for every other artist in the window, and wrong the
// same way every time.

console.log('\nvalueTimeSplits — a batch spanning three tracks');
{
  const tracks = [
    { bucket: 't:feed-a:item-1', start: 0, duration: 200 },
    { bucket: 't:feed-b:item-2', start: 200, duration: 200 },
    { bucket: 't:feed-c:item-3', start: 400, duration: 200 },
  ];
  const l = listen(createLedger('k', T0), {
    seconds: 600,
    ratePerMin: 10,
    allocate: tracksAllocator(tracks),
  });
  check('each track is credited its own window', accruedSats(l, 't:feed-a:item-1'), 33);
  check('…the second too', accruedSats(l, 't:feed-b:item-2'), 33);
  check('…and the third', accruedSats(l, 't:feed-c:item-3'), 33);
  check('nothing leaks to the host at 100%', accruedSats(l, HOST_BUCKET), 0);
  check('the total still adds up to the rate charged', accruedSats(l), 100);
}

console.log('\nvalueTimeSplits — remotePercentage and the host share');
{
  // 90/10: the publisher keeps a tenth of each track's window.
  const tracks = [
    { bucket: 't:a:1', start: 0, duration: 300, remotePct: 90 },
    { bucket: 't:b:2', start: 300, duration: 300, remotePct: 90 },
  ];
  const l = listen(createLedger('k', T0), {
    seconds: 600,
    ratePerMin: 10,
    allocate: tracksAllocator(tracks),
  });
  // 44 and not 45 is the boundary rule below, not a rounding bug: the tick that
  // straddles 300 s is classified by where playback IS, so it lands on B.
  check('track A gets 90% of its window', accruedSats(l, 't:a:1'), 44);
  check('track B gets 90% of its window', accruedSats(l, 't:b:2'), 45);
  // The host's 10% accrues into ONE bucket across both tracks — that's what
  // makes it a single payment instead of one per track.
  check('the host share pools across tracks', accruedSats(l, HOST_BUCKET), 10);
  check('and the total is unchanged', accruedSats(l), 100);
}

console.log('\nvalueTimeSplits — gaps, floors and conservation');
{
  // Talk breaks between tracks belong to the show, not to whichever artist
  // played last.
  const tracks = [{ bucket: 't:a:1', start: 0, duration: 300 }];
  const l = listen(createLedger('k', T0), {
    seconds: 600,
    ratePerMin: 10,
    allocate: tracksAllocator(tracks),
  });
  check('an uncovered stretch pays the show', accruedSats(l, HOST_BUCKET), 50);
  check('…and the covered stretch pays the artist', accruedSats(l, 't:a:1'), 49);
}
{
  // A track that hasn't yet earned its floor must CARRY, not vanish — and must
  // still be there to top up as the same track keeps playing. This is what
  // stops a per-track scheme from rounding short tracks away every batch.
  const tracks = [{ bucket: 't:short:1', start: 0, duration: 200 }];
  const first = listen(createLedger('k', T0), {
    seconds: 30, ratePerMin: 10, allocate: tracksAllocator(tracks),
  });
  check('30 s of a track accrues 5 sats', accruedSats(first, 't:short:1'), 5);
  check('…which is under the floor, so it carries', settlePlan(first, {
    bucket: 't:short:1', nowMs: T0 + 30_000, recipientCount: 1, force: true,
  }), null);
  const more = listen(first, {
    seconds: 60, ratePerMin: 10, startMs: T0 + 30_000, startPos: 30,
    allocate: tracksAllocator(tracks),
  });
  check('playing on tops the same bucket up', accruedSats(more, 't:short:1'), 15);
  check('…and now it settles', settlePlan(more, {
    bucket: 't:short:1', nowMs: T0 + 90_000, recipientCount: 1, force: true,
  })?.sats, 15);
}
{
  // ── The boundary rule, pinned deliberately ──────────────────────────────
  // A tick is credited to whichever split covers the position playback has
  // REACHED, so the one tick straddling a track change goes entirely to the
  // incoming track. At 1 Hz that misattributes at most one second per change
  // — under 0.2 sats at a 10 sats/min rate — and it is not biased: every
  // track loses a tick at its end and gains one at its start.
  //
  // Sub-dividing the straddling tick would be exact, and is not worth the
  // complexity. But it IS a choice, so it's pinned here: if these numbers
  // move, someone changed how boundaries are attributed, and that should be
  // on purpose.
  const tracks = [
    { bucket: 't:a:1', start: 0, duration: 10 },
    { bucket: 't:b:2', start: 10, duration: 10 },
  ];
  const l = listen(createLedger('k', T0), {
    seconds: 20, ratePerMin: 60, allocate: tracksAllocator(tracks),
  });
  check('the outgoing track keeps its whole seconds', accruedSats(l, 't:a:1'), 9);
  check('the straddling tick goes to the incoming track', accruedSats(l, 't:b:2'), 10);
  check('and the tick past the last window pays the show', accruedSats(l, HOST_BUCKET), 1);
  check('nothing is created or destroyed at a boundary', accruedSats(l), 20);
}
{
  // Conservation: an allocation that doesn't add up must not quietly bill the
  // listener for sats nobody receives. The shortfall is the show's.
  const short = accrue(createLedger('k', T0), {
    nowMs: T0 + 60_000, positionSec: 60, playing: true, ratePerMin: 10,
    allocation: [{ bucket: 't:a:1', fraction: 0.5 }],
  });
  check('an under-allocated tick sends the rest to the host', accruedSats(short, HOST_BUCKET), 5);
  check('…and still totals the full minute', accruedSats(short), 10);

  const over = accrue(createLedger('k', T0), {
    nowMs: T0 + 60_000, positionSec: 60, playing: true, ratePerMin: 10,
    allocation: [{ bucket: 't:a:1', fraction: 1 }, { bucket: 't:b:2', fraction: 1 }],
  });
  check('an over-allocated tick is scaled, never inflated', accruedSats(over), 10);

  const empty = accrue(createLedger('k', T0), {
    nowMs: T0 + 60_000, positionSec: 60, playing: true, ratePerMin: 10,
    allocation: [],
  });
  check('an empty allocation falls back to the host', accruedSats(empty, HOST_BUCKET), 10);
}
{
  const l = listen(createLedger('k', T0), {
    seconds: 600,
    ratePerMin: 10,
    allocate: tracksAllocator([
      { bucket: 't:a:1', start: 0, duration: 300, remotePct: 90 },
      { bucket: 't:b:2', start: 300, duration: 300, remotePct: 90 },
    ]),
  });
  // Host first: it's the bucket that accumulates across every track, so on a
  // force-settle it's both likeliest to clear the floor and the one the
  // listener would most expect to have gone out.
  check('funded buckets list the host first', fundedBuckets(l)[0], HOST_BUCKET);
  check('…and include every credited track', fundedBuckets(l).length, 3);
}

// --- allocationTrackBucket: the track-boundary settle edge ------------------
// The engine settles when this value CHANGES, so what counts as a change is a
// money decision, not a labelling one. A track ending into a gap has to read as
// a boundary (the track is over and its bucket should go out), and a zero-weight
// entry must not read as a track — a valueTimeSplit at remotePercentage 0 sends
// everything to the host, and treating it as a track would fire a settle on
// every such window while naming an artist owed nothing.
{
  check(
    'a covered position names its track',
    allocationTrackBucket([{ bucket: 't:a:1', fraction: 0.99 }, { bucket: HOST_BUCKET, fraction: 0.01 }]),
    't:a:1',
  );
  check(
    'a gap between tracks is host-only, so no track',
    allocationTrackBucket([{ bucket: HOST_BUCKET, fraction: 1 }]),
    null,
  );
  check(
    'an ordinary podcast never names a track',
    allocationTrackBucket([]),
    null,
  );
  check(
    'a zero-weight track is not a track',
    allocationTrackBucket([{ bucket: 't:a:1', fraction: 0 }, { bucket: HOST_BUCKET, fraction: 1 }]),
    null,
  );
  // Consecutive tracks must differ, or the boundary between them is invisible
  // and the first one's bucket rides on into the second one's window.
  const a = allocationTrackBucket([{ bucket: 't:a:1', fraction: 1 }]);
  const b = allocationTrackBucket([{ bucket: 't:b:2', fraction: 1 }]);
  check('consecutive tracks are distinguishable', a !== b, true);
}

// --- creditFixed: the per-track payment mode --------------------------------
// The rate path pays `rate × time`, so a six-minute song earns three times what
// a two-minute one does. Per-track pays both the same. It shares `distribute`
// with accrue() on purpose, so the conservation guarantee and the host remainder
// have to behave identically — a divergence here would pay a different set of
// people than the rate path does for the same block.
console.log('\ncreditFixed — a fixed sum per track');
{
  const l0 = createLedger('ep', T0);
  const l = creditFixed(l0, { msat: 500_000, allocation: [{ bucket: 't:a:1', fraction: 1 }] });
  check('the whole amount lands in the track bucket', l.buckets['t:a:1'], 500_000);
  check('…and nothing leaks to the host', l.buckets[HOST_BUCKET] ?? 0, 0);
  check('500 sats credited reads as 500 sats owed', accruedSats(l), 500);
}
{
  // remotePercentage 90: the block redirects 90% and the show keeps the rest.
  // Same rule the rate path applies, because it is the same `distribute`.
  const l = creditFixed(createLedger('ep', T0), {
    msat: 500_000,
    allocation: [{ bucket: 't:a:1', fraction: 0.9 }, { bucket: HOST_BUCKET, fraction: 0.1 }],
  });
  check('a partial redirect splits the fixed sum', l.buckets['t:a:1'], 450_000);
  check('…and the host keeps the remainder', l.buckets[HOST_BUCKET], 50_000);
  check('the split conserves the whole amount',
    l.buckets['t:a:1'] + l.buckets[HOST_BUCKET], 500_000);
}
{
  // An allocation that doesn't add to 1 sends the shortfall to the host rather
  // than dropping it — dropping would make the meter overstate what was charged.
  const l = creditFixed(createLedger('ep', T0), {
    msat: 100_000,
    allocation: [{ bucket: 't:a:1', fraction: 0.25 }],
  });
  check('an under-allocation gives the shortfall to the host',
    l.buckets[HOST_BUCKET], 75_000);
  check('…conserving the total', l.buckets['t:a:1'] + l.buckets[HOST_BUCKET], 100_000);
}
{
  const l0 = createLedger('ep', T0);
  check('no allocation credits the host', creditFixed(l0, { msat: 1000 }).buckets[HOST_BUCKET], 1000);
  // A NaN or negative amount must leave the ledger ALONE. A poisoned bucket can
  // never be settled and never cleared — it would sit in bmb:stream_pending
  // forever, blocking every later settle for that item.
  check('NaN is refused outright', creditFixed(l0, { msat: NaN }), l0);
  check('Infinity is refused outright', creditFixed(l0, { msat: Infinity }), l0);
  check('a negative amount is refused', creditFixed(l0, { msat: -5000 }), l0);
  check('zero is refused', creditFixed(l0, { msat: 0 }), l0);
}
{
  // Time bookkeeping is accrue()'s job, not this one's. The engine still runs
  // accrue with ratePerMin 0 every tick in this mode precisely because these
  // fields have to keep advancing — otherwise switching the unit back to
  // per-minute mid-show bills one enormous catch-up tick.
  const l0 = createLedger('ep', T0);
  const l = creditFixed(l0, { msat: 1000 });
  check('the tick clock is untouched', l.lastTickMs, l0.lastTickMs);
  check('the position stamp is untouched', l.lastPositionSec, l0.lastPositionSec);
  check('the settle clock is untouched', l.lastSettleMs, l0.lastSettleMs);
}
{
  // Two tracks in one batch accumulate independently, exactly as the rate path's
  // buckets do — this is what lets settleBatch pay each artist their own sum.
  let l = createLedger('ep', T0);
  l = creditFixed(l, { msat: 100_000, allocation: [{ bucket: 't:a:1', fraction: 1 }] });
  l = creditFixed(l, { msat: 100_000, allocation: [{ bucket: 't:b:2', fraction: 1 }] });
  l = creditFixed(l, { msat: 100_000, allocation: [{ bucket: 't:a:1', fraction: 1 }] });
  check('a repeated track tops up its own bucket', l.buckets['t:a:1'], 200_000);
  check('…without touching the other one', l.buckets['t:b:2'], 100_000);
}

// --- per-track guards -------------------------------------------------------
// From a real 71-minute Homegrown Hits broadcast: 17 payment-target changes, and
// two of them were shared photos that landed 16 SECONDS apart, firing two full
// payments. EVERY kind of block earns — songs and the host's own segments alike,
// because the listener chose an amount for the show and a promo is the show.
// What must not earn is a target nobody spent any time on, and that is entirely
// what these two numbers do.
console.log('\nper-track guard constants');
{
  check('minimum play before a track that is no proven song earns is 30 s', STREAM_TRACK_MIN_PLAY_MS, 30_000);
  check('after a jump, a song counts as heard to its end from 10 s on', STREAM_END_HEARD_MS, 10_000);
  check('the fastest speed that reads as playing is the player\'s fastest', STREAM_TOP_SPEED, Math.max(...PLAYBACK_RATES));
  check('a bucket is immune from a second credit for 60 s',
    STREAM_TRACK_CREDIT_DEBOUNCE_MS, 60_000);
  // The ordering is the contract: the debounce must outlast the minimum, or a
  // socket flap could restart a run AND clear the debounce, paying one song
  // twice. Assert the relationship rather than just the two numbers.
  // For talk it is the seconds of a flap: a second talk is one of its own, and the watcher holds a drop (`dropHolds`).
  check('for a song the debounce outlasts the minimum, so a flap cannot double-pay',
    STREAM_TRACK_CREDIT_DEBOUNCE_MS > STREAM_TRACK_MIN_PLAY_MS, true);
}

// --- the double-pay guard lives on the LEDGER --------------------------------
// THIS SECTION EXISTS BECAUSE ITS ABSENCE LET A BUG SHIP. The guards started on
// the StreamContext, which is rebuilt on every reload, Fast Refresh and item
// change — while the balance is restored from bmb:stream_pending. So refreshing
// mid-song wiped "already paid" and charged the same track again.
console.log('\ncreditFixed — the marker that survives a reload');
{
  const l = creditFixed(createLedger('ep', T0), {
    msat: 200_000,
    allocation: [{ bucket: 't:a:1', fraction: 1 }],
    bucket: 't:a:1',
    nowMs: T0,
  });
  check('the paid bucket is stamped with when it paid', l.creditedAt['t:a:1'], T0);
  const settled = settlePlan(l, { bucket: 't:a:1', nowMs: T0 + 1000, recipientCount: 3, force: true });
  check('a settle empties the bucket', (settled.nextLedger.buckets['t:a:1'] ?? 0), 0);
  check('…but the stamp survives it', settled.nextLedger.creditedAt['t:a:1'], T0);
  check('a credit with no bucket sets no stamp', creditFixed(createLedger('ep', T0), { msat: 1000 }).creditedAt, undefined);
}

// --- accrue in track mode: rate 0 must stamp but not charge ------------------
// The engine calls accrue with ratePerMin 0 on every tick in per-track mode.
// If that ever started accruing, a track-mode listener would be paying BOTH the
// fixed amount and a per-minute rate.
console.log('\naccrue — rate 0 is the per-track mode\'s clock');
{
  let l = createLedger('ep', T0);
  l = accrue(l, { nowMs: T0 + 60_000, positionSec: 60, playing: true, ratePerMin: 0 });
  check('a rate of 0 charges nothing', accruedSats(l), 0);
  // …but the payout CLOCK still runs. Per-track mode ticks accrue() with a rate
  // of 0, so a clock gated on the rate never reaches an interval settle at all:
  // a show sitting on one long track would wait for a boundary that never
  // comes, and everything would bunch into the force settle at the end.
  checkClose('…but the payout clock still advances, which is track mode\'s timer', l.billedMs, 60_000);
  check('…and no bucket was created', Object.keys(l.buckets).length, 0);
  check('…but still stamps the wall clock', l.lastTickMs, T0 + 60_000);
  check('…and still stamps the position', l.lastPositionSec, 60);
}
{
  // Per track, the time played decides if a song was heard (`endSong`), so a rate of 0 counts it as
  // well as any other: the surplus of a double step is for the empty tick after it.
  const steps = [0, 2, 0, 2, 1, 0, 2, 0, 2, 1];
  const [track, minute] = [0, 60].map((ratePerMin) => driftListen(createLedger('k', T0), { steps, ratePerMin }).billedMs);
  checkClose('a rate of 0 counts the time that a rate per minute counts', track, minute);
  checkClose('…all but the first empty tick, which nothing can give back', track, 9_000);
  const carried = driftListen(createLedger('k', T0), { steps: [0, 2], ratePerMin: 0 });
  const next = (more) => accrue(carried, { nowMs: T0 + 3000, positionSec: 2, playing: true, ratePerMin: 0, ...more });
  check('a rate of 0 keeps the carry', carried.posCarryMs > 0, true);
  checkClose('…and the empty tick after it spends it, once', next({}).billedMs - carried.billedMs, 1_000);
  check('…a jump, a pause and an unknown place clear it', [{ positionSec: 600 }, { playing: false }, { positionSec: NaN }].map((m) => next(m).posCarryMs).join(), '0,0,0');
  const paid = next({ ratePerMin: 60 });
  check('…a rate per minute that begins gets no free start', [accruedSats(paid), paid.billedMs - carried.billedMs, paid.posCarryMs].join(), '0,0,0');
  // Never more than the clock, whatever the steps are.
  const wild = driftListen(createLedger('k', T0), { steps: [3, 0, 3, 0, 3, 3, 0, 0, 3, 0], ratePerMin: 0 });
  check('…and it never counts more than the clock', wild.billedMs <= 10_000, true);
}

// --- trackBucket: which bucket a track's sats land in -----------------------
// One definition, two callers — the streaming engine and the live-value watcher
// (which is imported BY the engine, so it can't reach back into it). If those
// two ever disagree about a key, sats accrue into one bucket and settle out of
// another.
//
// `fallbackId` exists for a live target that names no remote item: a Split Kit
// block for a track that is in no feed. It must NOT be smuggled in as a fake
// remoteItem.feedGuid — both boostagram builders copy that field onto the wire
// as `remote_feed_guid`, which is specified as an RSS <podcast:guid>.
console.log('\ntrackBucket — a track\'s identity');
{
  check(
    'a real remote item keys on feed + item guid',
    trackBucket({ remoteItem: { feedGuid: 'feed-1', itemGuid: 'item-9' } }),
    't:feed-1:item-9',
  );
  check(
    'the historical format is unchanged when only a feed guid is named',
    trackBucket({ remoteItem: { feedGuid: 'feed-1' } }),
    't:feed-1:',
  );
  check(
    'a real remote item IGNORES the fallback, so existing keys never move',
    trackBucket({ remoteItem: { feedGuid: 'feed-1', itemGuid: 'item-9' } }, 'sk:block-a'),
    't:feed-1:item-9',
  );
  check(
    'with no remote item the fallback carries the identity',
    trackBucket({}, 'sk:block-a'),
    't:sk:block-a',
  );
  // THE ONE THAT MATTERS ON A LIVE SHOW. An artist playing two tracks back to
  // back pushes two blocks with IDENTICAL payees. Keyed on the payees alone the
  // second reads as "no change": no settle edge fires, both tracks accrue into
  // one bucket, and the payment credits the first track's guid. The blockGuid is
  // what tells them apart.
  check(
    'two blocks with the same payees but different ids are different buckets',
    trackBucket({}, 'sk:block-a') !== trackBucket({}, 'sk:block-b'),
    true,
  );
  check(
    'a live bucket is never the host bucket',
    trackBucket({}, 'sk:block-a') === HOST_BUCKET,
    false,
  );
  // No remote item AND no fallback is the degenerate case: it must still be a
  // stable string rather than throwing mid-broadcast.
  check('no remote item and no fallback is still a key', trackBucket({}), 't::');
}

// --- settleBatch: the whole batch settles, or none of it does ---------------
// THIS SECTION EXISTS BECAUSE ITS ABSENCE LET A BUG SHIP. The engine used to
// loop settlePlan() itself, feeding each result in as the next call's input.
// settlePlan stamps lastSettleMs on the ledger it returns, so bucket 2 was
// checked against a stamp bucket 1 had written microseconds earlier and failed
// the interval gate — as did every bucket after it. A music show with a host
// bucket plus fifteen tracks drained ONE bucket per ten minutes; in practice
// nothing settled during the episode and it all bunched into the force-settle
// at the end. Invisible on an ordinary podcast, which has one bucket.
//
// The interval now belongs to the BATCH and the floor belongs to the BUCKET.
// Keep it that way.

console.log('\nsettleBatch — every funded bucket settles together');

/** Four buckets, each well clear of any floor. */
function batchLedger() {
  return listen(createLedger('k', T0), {
    seconds: 600,
    ratePerMin: 60,
    allocate: tracksAllocator([
      { bucket: 't:a:1', start: 0, duration: 200, remotePct: 90 },
      { bucket: 't:b:2', start: 200, duration: 200, remotePct: 90 },
      { bucket: 't:c:3', start: 400, duration: 200, remotePct: 90 },
    ]),
  });
}
const anyRecipients = () => 2;

{
  // One minute of playback into a ten-minute window. `nowMs` is deliberately
  // far in the future: the gate is the payout clock, not the wall clock.
  const l = withBilled(batchLedger(), 60_000);
  const early = settleBatch(l, { nowMs: T0 + 3_600_000, recipientCountFor: anyRecipients });
  check('before the interval nothing settles', early.runs.length, 0);
  // Reference identity: an untouched batch must not churn the ledger, or the
  // engine would persist a new object every tick.
  check('…and the ledger is returned untouched', early.nextLedger, l);
}
{
  const l = batchLedger();
  const due = settleBatch(l, {
    nowMs: T0 + STREAM_SETTLE_INTERVAL_MS,
    recipientCountFor: anyRecipients,
  });
  // The pin the bug walked straight past.
  check('past the interval EVERY funded bucket settles in one batch', due.runs.length, 4);
  check('…the host is settled first', due.runs[0]?.bucket, HOST_BUCKET);
  check(
    '…and the second bucket is NOT blocked by the first bucket\'s settle stamp',
    due.runs[1] !== undefined && due.runs[1].sats > 0,
    true,
  );
  check('…the settle clock is stamped once, for the whole batch',
    due.nextLedger.lastSettleMs, T0 + STREAM_SETTLE_INTERVAL_MS);
  // Conservation across the batch, in the one direction that can still hold.
  // Nothing is paid twice and nothing vanishes, but a track bucket rounds UP,
  // so the batch may pay a little more than accrued — bounded at one sat per
  // track bucket, and never more.
  const before = Object.values(l.buckets).reduce((s, v) => s + v, 0);
  const after = Object.values(due.nextLedger.buckets).reduce((s, v) => s + v, 0);
  const paid = due.runs.reduce((s, r) => s + r.sats, 0) * 1000;
  const trackRuns = due.runs.filter((r) => r.bucket !== HOST_BUCKET).length;
  check('the batch never pays LESS than it accrued', paid + after >= before - 1e-6, true);
  check(
    '…and never more than one sat per track bucket over it',
    paid + after < before + trackRuns * 1000,
    true,
  );
  // The clock is consumed by the batch, exactly one interval of it, so the
  // overshoot from the tick that crossed the mark carries into the next window
  // instead of being discarded. Discarding it makes every window bill a little
  // over ten minutes, which surfaces as an occasional 101 among the 100s.
  checkClose(
    'the batch consumes exactly one interval of the payout clock',
    due.nextLedger.billedMs,
    l.billedMs - STREAM_SETTLE_INTERVAL_MS,
  );
}
{
  // A short track under its floor must be LEFT BEHIND while its siblings pay,
  // not drag the batch down and not be rounded away. It tops up next time.
  const l = {
    ...createLedger('k', T0),
    buckets: { [HOST_BUCKET]: 90_000, 't:short:1': 4_000 },
    billedMs: STREAM_SETTLE_INTERVAL_MS,
  };
  const due = settleBatch(l, {
    nowMs: T0 + STREAM_SETTLE_INTERVAL_MS,
    recipientCountFor: anyRecipients,
  });
  check('a bucket under its floor is left behind while its siblings settle', due.runs.length, 1);
  check('…and it is the funded one that paid', due.runs[0]?.bucket, HOST_BUCKET);
  check('…with the short bucket still carrying its balance',
    due.nextLedger.buckets['t:short:1'], 4_000);
}
{
  const l = batchLedger();
  const forced = settleBatch(l, { nowMs: T0 + 1000, force: true, recipientCountFor: anyRecipients });
  check('force settles every funded bucket regardless of the interval', forced.runs.length, 4);
}
{
  // Force does NOT override the floor: a 2-sat run across five recipients is
  // strictly worse than carrying it, which bmb:stream_pending exists to allow.
  const l = { ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 2_000 } };
  const forced = settleBatch(l, { nowMs: T0 + 1000, force: true, recipientCountFor: () => 5 });
  check('force still respects the per-bucket floor', forced.runs.length, 0);
}
{
  // A due batch where every bucket sits under its floor is a genuine no-op, so
  // it must NOT consume the payout clock. Spending the clock on a batch that
  // paid nobody pushes the real payout ten more minutes of listening away,
  // every time, and the accrual just keeps climbing.
  const l = {
    ...createLedger('k', T0),
    buckets: { [HOST_BUCKET]: 2_000 },
    billedMs: STREAM_SETTLE_INTERVAL_MS + 900,
  };
  const dry = settleBatch(l, { nowMs: T0 + 1000, recipientCountFor: () => 5 });
  check('a batch that pays nothing consumes no clock', dry.runs.length, 0);
  check('…and returns the ledger untouched', dry.nextLedger, l);
}
{
  // Two windows back to back each pay exactly the rate x the interval. This is
  // the headline property of the whole change, and the reason the clock is
  // SUBTRACTED rather than zeroed — a zeroing version alternates 100/101.
  let l = createLedger('k', T0);
  const sent = [];
  for (let w = 0; w < 2; w++) {
    l = listen(l, {
      seconds: 600,
      ratePerMin: DEFAULT_STREAM_RATE_PER_MIN,
      startMs: T0 + w * 600_000,
      startPos: w * 600,
    });
    const batch = settleBatch(l, { nowMs: T0 + (w + 1) * 600_000, recipientCountFor: () => 2 });
    sent.push(batch.runs.reduce((sum, r) => sum + r.sats, 0));
    l = batch.nextLedger;
  }
  check('ten minutes of playback at the default rate settles exactly 100', sent[0], 100);
  check('…and so does the next ten minutes, with no 99/101 drift', sent[1], 100);
  check('…leaving the host bucket drained', l.buckets[HOST_BUCKET], undefined);
}
{
  // A stalled window is the case that used to pay 97. The wall clock runs the
  // whole ten minutes while the position sticks, so the ledger holds less than
  // a full window — and the payout now WAITS rather than paying short.
  const stalled = driftListen(createLedger('k', T0), {
    // 582 seconds of real playback, then 18 seconds where the position does not
    // move: a buffer stall, an HLS re-source, a hidden-tab gap.
    steps: [...Array(582).fill(1), ...Array(18).fill(0)],
    ratePerMin: DEFAULT_STREAM_RATE_PER_MIN,
  });
  const batch = settleBatch(stalled, { nowMs: T0 + 600_000, recipientCountFor: () => 2 });
  check('a stalled window does not settle short', batch.runs.length, 0);
  // Play the missing 18 seconds and it pays the full 100, not 97.
  const finished = listen(stalled, {
    seconds: 18,
    ratePerMin: DEFAULT_STREAM_RATE_PER_MIN,
    startMs: T0 + 600_000,
    startPos: 582,
  });
  const paid = settleBatch(finished, { nowMs: T0 + 618_000, recipientCountFor: () => 2 });
  check('…it settles 100 once the listening is actually done', paid.runs[0]?.sats, 100);
}

console.log('\nreadouts');
{
  const l = createLedger('k', T0);
  check('countdown starts at the full interval', msUntilSettle(l), STREAM_SETTLE_INTERVAL_MS);
  check('countdown floors at 0 when overdue',
    msUntilSettle(withBilled(l, STREAM_SETTLE_INTERVAL_MS + 300_000)), 0);
  // It counts LISTENING, so wall clock does not move it. On screen this means
  // the countdown freezes while playback is paused, which is the honest answer:
  // a paused window accrues nothing and its payout is not approaching.
  check('wall clock alone does not move the countdown',
    msUntilSettle(withBilled(l, 0)), STREAM_SETTLE_INTERVAL_MS);
  check('half a window listened leaves half the countdown',
    msUntilSettle(withBilled(l, 300_000)), 300_000);
  check('fresh ledger is not stale', isStaleLedger(l, T0 + 3600_000), false);
  check('a day-old ledger is stale', isStaleLedger(l, T0 + 86_400_001), true);
}

// ---------------------------------------------------------------------------
// endedVerdict — when a live broadcast is believed to be OVER.
//
// It gates a SETTLE, and both directions cost something real. Concluding too
// early stops paying an artist somebody is still listening to; never
// concluding leaves the remainder unsettled until the listener happens to
// pause. It lived inline inside an async fetch handler, where no check script
// could reach it, which is why it is a pure function now.
//
// Recorded as CALLS so the naive replay below is total.
// ---------------------------------------------------------------------------

console.log('\nendedVerdict — believing a broadcast is over');

const ENDED_VECTORS = [
  // The ordinary life of a healthy broadcast.
  { args: [0, 'live'], expect: { seen: 0, ended: false }, alsoNaive: true, why: 'still on air' },
  // Exempt: the naive version resets on 'live' too. Kept because the RESET is
  // the whole reason a one-regeneration dropout heals, and a future rewrite
  // that dropped it would be caught by expectation even though not by replay.
  { args: [1, 'live'], expect: { seen: 0, ended: false }, alsoNaive: true, why: 'one dropout, then back — RESETS, so a feed that skips its liveItem for one regeneration heals' },

  // Two strikes, not one.
  { args: [0, 'ended'], expect: { seen: 1, ended: false }, why: 'FIRST ended answer must not conclude' },
  { args: [1, 'ended'], expect: { seen: 2, ended: true }, alsoNaive: true, why: 'second consecutive ended concludes' },
  { args: [2, 'ended'], expect: { seen: 3, ended: true }, alsoNaive: true, why: 'stays concluded once past the threshold' },

  // 'pending' is not broadcasting either, and streaming.ts already refuses to
  // meter a pending item — so it must count, or the two disagree.
  { args: [0, 'pending'], expect: { seen: 1, ended: false }, why: 'pending counts toward ended' },
  // Exempt: both versions land on seen 2 / ended here, by coincidence — the
  // naive one concluded a poll earlier. The vector above ({args:[0,'pending']})
  // is the one that proves the difference.
  { args: [1, 'pending'], expect: { seen: 2, ended: true }, alsoNaive: true, why: 'pending can conclude it' },

  // ABSENCE IS NOT EVIDENCE. A response that omits the field says nothing:
  // it must not advance the count and must not reset one already earned.
  { args: [0, null], expect: { seen: 0, ended: false }, alsoNaive: true, why: 'null is silence, not an ending' },
  { args: [1, null], expect: { seen: 1, ended: false }, why: 'null must NOT advance a count' },
  { args: [1, undefined], expect: { seen: 1, ended: false }, why: 'undefined behaves as null' },
  { args: [2, null], expect: { seen: 2, ended: true }, why: 'null must NOT erase a verdict already reached' },
];

for (const v of ENDED_VECTORS) {
  const got = endedVerdict(...v.args);
  const want = v.expect;
  check(
    `endedVerdict(${v.args[0]}, ${JSON.stringify(v.args[1])}) — ${v.why}`,
    `${got.seen}/${got.ended}`,
    `${want.seen}/${want.ended}`,
  );
}

check('STREAM_ENDED_OBSERVATIONS is 2', STREAM_ENDED_OBSERVATIONS, 2);

// The obvious wrong version: treat any non-'live' answer as an immediate end,
// and let a missing field reset. It passes every healthy-broadcast vector and
// ends a live show on one dropped regeneration.
function naiveEnded(seen, status) {
  if (status === 'live' || status == null) return { seen: 0, ended: false };
  return { seen: seen + 1, ended: true };
}

console.log('\n  naive replay (each vector must fail against the obvious version)');
{
  let proved = 0;
  let exempt = 0;
  for (const v of ENDED_VECTORS) {
    const real = endedVerdict(...v.args);
    const naive = naiveEnded(...v.args);
    const same = real.seen === naive.seen && real.ended === naive.ended;
    if (v.alsoNaive) { exempt++; continue; }
    if (same) {
      console.error(`  FAIL vector proves nothing — naive agrees: endedVerdict(${v.args[0]}, ${JSON.stringify(v.args[1])})`);
      failures++;
    } else proved++;
  }
  console.log(`        ${proved} vector(s) proved, ${exempt} exempted as must-still-work`);
}

// The other half of the verdict is what FEEDS it. `/api/live-value` answered a
// feed it could not read with `liveStatus: 'ended'` (its items came back []),
// so two polls during a host's outage ended a broadcast that was still on air.
// The route cannot load here (next/server), so this reads its source: the
// detailed read, and a non-200 answer on `!ok` BEFORE the `'ended'` answer.
{
  const { readFileSync } = await import('node:fs');
  const route = readFileSync(new URL('../app/api/live-value/route.ts', import.meta.url), 'utf8');
  const unread = route.search(/if \(!ok\)\s*\{\s*return NextResponse\.json\([^;]*status: 5\d\d/);
  const ended = route.search(/NextResponse\.json\(\{[^}]*liveStatus: 'ended'/);
  if (!/getLiveItemsFromRssDetailed\(/.test(route) || unread < 0 || ended < 0 || unread > ended) {
    console.error("  FAIL app/api/live-value/route.ts must answer an UNREADABLE feed with a 5xx, never liveStatus 'ended'");
    failures++;
  } else {
    console.log("  ok    /api/live-value answers an unreadable feed with a 5xx, not 'ended'");
  }
}

// ---------------------------------------------------------------------------
// failedRunIsRefundable — may a settle that paid nobody put its sats back?
// A wallet that never ANSWERED may have paid; refunding it pays the same
// recipients again on the next window. naive() is the old behaviour: always
// refund.
// ---------------------------------------------------------------------------
console.log('\nfailedRunIsRefundable — a refund after an unanswered wallet is a double pay');
{
  const naiveRefund = () => true;
  const VECTORS = [
    { why: 'a wallet that never answered may have paid: keep the sats debited', args: [true], want: false },
    { why: 'a run that definitely failed (refused, no route, no wallet) goes back', args: [false], want: true, alsoNaive: true },
  ];
  for (const v of VECTORS) {
    const got = failedRunIsRefundable(...v.args);
    if (got !== v.want) {
      console.error(`  FAIL failedRunIsRefundable(${v.args}) = ${got}, want ${v.want} — ${v.why}`);
      failures++;
    } else console.log(`  ok   ${v.why}`);
    const naiveGot = naiveRefund(...v.args);
    if (v.alsoNaive) { if (naiveGot !== v.want) { console.error(`  FAIL ${v.why}: marked alsoNaive but naive() disagrees`); failures++; } }
    else if (naiveGot === v.want) { console.error(`  FAIL vector proves nothing — naive agrees: ${v.why}`); failures++; }
  }
}

// ---------------------------------------------------------------------------
// The balance that waits on the disk while the player is paused (Chad, 2026-12-22:
// nothing is sent while something is paused; it goes out once at the press).
//
// `naive()` is the read before that change: any record under a day old is this page's.
// With it a second tab, or another account's wallet, pays the same sats.
// ---------------------------------------------------------------------------

console.log('\nbalanceWaits — which saved balance a page may take');
{
  const NOW = T0 + 48 * 3_600_000;
  const DAY = STREAM_PENDING_MAX_AGE_MS;
  const me = { tab: 'me', npub: 'npub1a', nowMs: NOW, playerKey: 'show::ep' };
  const rec = (o) => ({ ...createLedger('show::ep', NOW - 1000), buckets: { [HOST_BUCKET]: 25_000 }, tab: 'other', savedMs: NOW - 1000, ...o });
  const naive = (b, who) => !isStaleLedger(b, who.nowMs);
  const VECTORS = [
    { why: 'a page paused, or closed: its balance waits for whoever presses play', b: rec({}), want: true, alsoNaive: true },
    { why: 'another tab PLAYS it now and still adds to it: not ours', b: rec({ open: true }), want: false },
    { why: '…also when that tab\'s timer runs once a minute, in the background', b: rec({ open: true, savedMs: NOW - 65_000 }), want: false },
    { why: 'the page that played it said nothing for 90 s: it is gone, so the sats wait', b: rec({ open: true, savedMs: NOW - STREAM_OWNER_SILENT_MS - 1 }), want: true, alsoNaive: true },
    { why: 'another account heard it: not paid from this wallet', b: rec({ npub: 'npub1b' }), want: false },
    { why: 'this account heard it', b: rec({ npub: 'npub1a' }), want: true, alsoNaive: true },
    { why: 'heard signed out, and the listener signed in since', b: rec({}), want: true, alsoNaive: true },
    { why: 'heard by an account, and nobody is signed in now', b: rec({ npub: 'npub1a' }), who: { ...me, npub: null }, want: false },
    { why: 'more than a day old: dropped, as before', b: rec({ lastTickMs: NOW - DAY - 1, savedMs: NOW - DAY - 1 }), want: false, alsoNaive: true },
    { why: 'exactly a day old: still paid', b: rec({ lastTickMs: NOW - DAY, savedMs: NOW - DAY }), want: true, alsoNaive: true },
    { why: 'paused in THIS page more than a day ago, never closed, and still in its player: still ours, as before', b: rec({ tab: 'me', lastTickMs: NOW - DAY - 1, savedMs: NOW - DAY - 1 }), want: true },
    { why: '…but ANOTHER item is in the player: a day old is a day old', b: rec({ tab: 'me', lastTickMs: NOW - DAY - 1, savedMs: NOW - DAY - 1 }), who: { ...me, playerKey: 'show::other' }, want: false, alsoNaive: true },
  ];
  for (const v of VECTORS) {
    const who = v.who ?? me;
    check(v.why, balanceWaits(v.b, who), v.want);
    if ((naive(v.b, who) === v.want) !== !!v.alsoNaive) { console.error(`  FAIL the naive read and this vector disagree about what it proves: ${v.why}`); failures++; }
  }
  check('a page that plays writes at least once a minute, so 90 s of silence is a page that is gone', STREAM_OWNER_SILENT_MS, 90_000);
}

console.log('\nmergeBalances — one item, two records (two tabs, or a refused payment)');
{
  const pay = (address) => ({ value: { type: 'lightning', method: 'keysend', recipients: [{ type: 'node', address, split: 1 }] } });
  const a = { ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 7_400, 't:1': 9_000 }, billedMs: 40_000, tab: 'a', savedMs: T0 + 1, creditedAt: { 't:1': 5, 't:2': 9 }, payees: { [HOST_BUCKET]: pay('old'), 't:1': pay('one') } };
  const b = { ...createLedger('k', T0 + 50), buckets: { [HOST_BUCKET]: 4_600, 't:2': 12_000 }, billedMs: 20_000, tab: 'b', savedMs: T0 + 60, creditedAt: { 't:2': 7 }, payees: { [HOST_BUCKET]: pay('new'), 't:2': pay('two') } };
  for (const [name, m] of [['older first', mergeBalances([a, b])], ['newer first', mergeBalances([b, a])]]) {
    check(`${name}: every bucket is the sum, to the millisat`, JSON.stringify([m.buckets[''], m.buckets['t:1'], m.buckets['t:2']]), '[12000,9000,12000]');
    check(`${name}: each bucket keeps its receivers, and the newest record names the show's`, JSON.stringify([m.payees[''], m.payees['t:1'], m.payees['t:2']].map((p) => p.value.recipients[0].address)), '["new","one","two"]');
    check(`${name}: no paid song is forgotten`, JSON.stringify([m.creditedAt['t:1'], m.creditedAt['t:2']]), '[5,9]');
    check(`${name}: the payout clock is the longer one, not the sum`, m.billedMs, 40_000);
    check(`${name}: two balances under the floor make one that can be paid`, settleBatch(m, { nowMs: T0, force: true, recipientCountFor: () => 2 }).runs.map((r) => `${r.bucket}=${r.sats}`).join(), '=12,t:2=12');
  }
  check('one record is itself', JSON.stringify(mergeBalances([a])), JSON.stringify(a));
  check('neither record is changed', JSON.stringify([a.buckets[''], b.buckets['']]), '[7400,4600]');
}

console.log('\nparseStreamBalance — a record from the disk becomes a payment, so half a record is none');
{
  const good = {
    ...createLedger('show::ep', T0), buckets: { [HOST_BUCKET]: 25_000, 't:1': 11_000 }, creditedAt: { 't:1': 5 }, tab: 'x',
    run: { target: 't:2', playedMs: 4000, sinceJumpMs: 3000, dueMsat: 100_000, song: true, jumped: true, again: true, anonymous: true, none: true, payee: 'x' }, savedMs: T0 + 5, npub: 'npub1a',
    item: { episode: { id: 5, guid: 'g', feedId: 9, podcastGuid: 'pg', title: 'Ep' }, podcast: { id: 9, podcastGuid: 'pg', title: 'Show', url: 'https://x.example/f.xml', medium: 'podcast' } },
    payees: {
      [HOST_BUCKET]: { value: { type: 'lightning', method: 'keysend', recipients: [{ name: 'H', type: 'node', address: '02ab', split: 90, customKey: '1', customValue: 'v' }] } },
      't:1': { value: { type: 'lightning', method: 'lnaddress', recipients: [{ type: 'lnaddress', address: 'a@b.example', split: 1, fee: true }] }, title: 'Song', feedTitle: 'Album', parentFeedGuid: null, remoteItem: { feedGuid: 'f', itemGuid: 'i', medium: 'music' }, event: { eventGuid: 'e', blockGuid: 'b', eventAPI: 'u' }, blockType: 'music' },
    },
  };
  const read = (o) => parseStreamBalance(JSON.stringify(o));
  const sorted = (o) => JSON.stringify(o, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v));
  check('a whole record reads back as it was written', sorted(read(good)), sorted(good));
  check('"known to have no album" stays apart from "not known"', read(good)?.payees['t:1'].parentFeedGuid, null);
  const bare = { ...good, posCarryMs: undefined, billedMs: undefined };
  check('no clock fields: the sats are kept and the clock starts at 0', JSON.stringify([read(bare)?.buckets[''], read(bare)?.billedMs, read(bare)?.posCarryMs]), '[25000,0,0]');
  check('"only the item itself" and "a page plays it" survive the disk, and only as true', JSON.stringify([read({ ...good, itemOnly: true, open: true }), read({ ...good, itemOnly: 1, open: 'x' })].map((b) => [b?.itemOnly, b?.open])), '[[true,true],[null,null]]');
  const legacy = { ...createLedger('show::ep', T0), buckets: { [HOST_BUCKET]: 25_000 } };
  check('an older version\'s record (no item, no receivers) keeps its sats', JSON.stringify([read(legacy)?.buckets[''], read(legacy)?.item ?? null, read(legacy)?.savedMs]), JSON.stringify([25_000, null, T0]));
  const host = good.payees[HOST_BUCKET];
  const withHost = (value) => ({ ...good, payees: { ...good.payees, [HOST_BUCKET]: { ...host, value } } });
  const withRecipient = (r) => withHost({ ...host.value, recipients: [{ ...host.value.recipients[0], ...r }] });
  for (const [why, o] of [
    ['nothing', null], ['a text', 'x'], ['no key', { ...good, key: '' }], ['a negative balance', { ...good, buckets: { [HOST_BUCKET]: -1 } }],
    ['a balance that is text', { ...good, buckets: { [HOST_BUCKET]: '25000' } }], ['no time', { ...good, lastTickMs: undefined }],
    ['an item with no episode', { ...good, item: { podcast: good.item.podcast } }], ['an episode id that is text', { ...good, item: { ...good.item, episode: { ...good.item.episode, id: '5' } } }],
    ['receivers that are no list', withHost({ ...host.value, recipients: 'x' })], ['no receiver at all', withHost({ ...host.value, recipients: [] })],
    ['a receiver with no address', withRecipient({ address: '' })], ['a share that is text', withRecipient({ split: '90' })],
    ['a receiver name that is no text', withRecipient({ name: { a: 1 } })], ['an item, but no receivers for its own bucket', { ...good, payees: { 't:1': good.payees['t:1'] } }],
  ]) check(`${why}: no balance`, read(o), null);
  check('text that is not JSON: no balance', parseStreamBalance('{'), null);
  check('no record: no balance', parseStreamBalance(null), null);

  // The list for "Try all again once" (Chad, 2027-01-01). Each entry becomes a payment too.
  console.log('\nreadMissed, addMissed — the shares that did not arrive');
  const share = (id, sats, { ageMs = 0, ...o } = {}) => ({
    id, balance: { ...createLedger('show::ep', T0 - ageMs), buckets: { [HOST_BUCKET]: sats * 1000 }, savedMs: T0 - ageMs, item: good.item, payees: { [HOST_BUCKET]: good.payees[HOST_BUCKET] } }, why: 'no_route', times: 1, ...o,
  });
  const back = (list, now = T0) => readMissed(JSON.stringify(list), now);
  const says = (list) => JSON.stringify(list.map((m) => [m.id, missedParts(m)?.sats, m.times, m.why]));
  check('an entry reads back with its receiver, its sats and its item', JSON.stringify(back([share('a', 97, { alone: true })]).map((m) => [missedParts(m)?.to.address, missedParts(m)?.sats, m.balance.item?.episode.guid, m.alone, m.why])), '[["02ab",97,"g",true,"no_route"]]');
  const two = addMissed([share('a', 3, { ageMs: 5000 })], [share('b', 4, { ageMs: 1000 }), share('a', 2, { why: 'lnurl_silent', alone: true })], T0);
  check('the same receiver for the same item adds up, and the newest miss says why', says(two), '[["a",5,2,"lnurl_silent"],["b",4,1,"no_route"]]');
  check('…with the time of the newest', two[0].balance.savedMs, T0);
  const marked = (o) => { const m = share('a', 3); return { ...m, balance: { ...m.balance, ...o } }; };
  check('sats of time without a name stay so when they add up', JSON.stringify(addMissed([marked({ anonMsat: { [HOST_BUCKET]: 3000 }, noneMsat: { [HOST_BUCKET]: 3000 } })], [share('a', 2)], T0).map((m) => [m.balance.anonMsat, m.balance.noneMsat])), '[[{"":3000},{"":3000}]]');
  check('14 days, and then it is gone', JSON.stringify([0, 1].map((ms) => back([share('a', 3, { ageMs: MISSED_MAX_AGE_MS + ms })]).length)), '[1,0]');
  const many = Array.from({ length: 60 }, (_, i) => share(`m${i}`, 1, { ageMs: i }));
  check('50 entries at most, and the oldest go', JSON.stringify([addMissed([], many, T0).length, addMissed([], many, T0).at(-1).id, MISSED_CAP]), '[50,"m49",50]');
  const a = share('a', 3);
  const payee = good.payees[HOST_BUCKET];
  for (const [why, m] of [
    ['nothing', null], ['an id that is no text', { ...a, id: 5 }], ['no reason', { ...a, why: undefined }], ['a count that is text', { ...a, times: '2' }], ['no balance', { ...a, balance: undefined }],
    ['two amounts', marked({ buckets: { [HOST_BUCKET]: 3000, 't:1': 3000 } })], ['no amount', marked({ buckets: {} })], ['half a sat', marked({ buckets: { [HOST_BUCKET]: 1500 } })], ['0 sats', marked({ buckets: { [HOST_BUCKET]: 0 } })],
    ['no item', marked({ item: undefined, payees: undefined })], ['two receivers', marked({ payees: { [HOST_BUCKET]: { value: { ...payee.value, recipients: [payee.value.recipients[0], { type: 'node', address: '02cd', split: 1 }] } } } })],
    ['an amount with no receiver of its own', marked({ buckets: { 't:9': 3000 } })],
  ]) check(`${why}: not on the list`, JSON.stringify(back([m, share('b', 4)]).map((x) => x.id)), '["b"]');
  check('no list, half a list, a thing that is no list', JSON.stringify([null, '[{', '{}', '"x"', 'null'].map((t) => readMissed(t, T0).length)), '[0,0,0,0,0]');
}

// ---------------------------------------------------------------------------
// The name on a streamed payment (`bmb:stream_name`, Chad, 2026-12-23): the streaming
// section's own choice, and never a name for time that was heard as Anonymous.
//
// `before()` is the code before it: the boost choice of NOW decides, for all the sats.
// ---------------------------------------------------------------------------

console.log('\nreadStreamName — each device keeps what its payments did; after that the boost choice does nothing');
{
  /** The old `streamingIsAnonymous()`, on the raw keys. */
  const before = (share, as) => share !== '0' && as === 'site';
  const VECTORS = [
    { why: 'nothing stored = My feed: the name', raw: [null, null], want: 'name' },
    { why: 'My feed: the name', raw: ['1', 'self'], want: 'name' },
    { why: 'Anonymous: Anonymous', raw: ['1', 'site'], want: 'anonymous' },
    { why: 'Anonymous, and the share key was never written', raw: [null, 'site'], want: 'anonymous' },
    { why: "Don't post sent the name, and keeps it", raw: ['0', null], want: 'name' },
    { why: '…also over an earlier Anonymous: the name is what went out', raw: ['0', 'site'], want: 'name' },
    { why: 'a text that no build wrote is not clear: Anonymous', raw: ['1', 'x'], want: 'anonymous', unclear: true },
  ];
  for (const v of VECTORS) {
    check(v.why, readStreamName(null, ...v.raw), v.want);
    if ((before(...v.raw) === (v.want === 'anonymous')) !== !v.unclear) { console.error(`  FAIL the old rule and this vector disagree about what it proves: ${v.why}`); failures++; }
  }
  for (const { raw } of VECTORS) {
    check(`stored, the boost choice (${raw.join()}) changes none`, [readStreamName('name', ...raw), readStreamName('anonymous', ...raw), readStreamName('none', ...raw)].join(), 'name,anonymous,none');
  }
  check('a stored text that no build wrote: Anonymous', ['', 'self', 'NAME'].map((s) => readStreamName(s, '1', 'self')).join(), 'anonymous,anonymous,anonymous');
  // The function of a build from before "None", which can meet a stored one (another tab, an older site).
  const old = (stored) => (stored === 'name' ? 'name' : 'anonymous');
  check('an older build reads a stored "none" as Anonymous, never as the name', old('none'), 'anonymous');
  const ALL = ['name', 'anonymous', 'none'];
  check('of two choices the one that says less counts, in any order', ALL.map((a) => ALL.map((b) => saysLess(a, b)).join()).join(' '),
    'name,anonymous,none anonymous,anonymous,none none,none,none');
}

console.log('\nanonMsat — time heard as Anonymous never carries a name');
{
  const hear = (l, { from, seconds, anonymous, ratePerMin = 60, allocation }) => {
    for (let s = from + 1; s <= from + seconds; s++) l = accrue(l, { nowMs: T0 + s * 1000, positionSec: s, playing: true, ratePerMin, allocation, anonymous });
    return l;
  };
  const force = (l, n = 1) => settleBatch(l, { nowMs: T0, force: true, recipientCountFor: () => n });
  const hidden = ({ runs }) => runs.map((r) => `${r.bucket}=${r.sats}:${r.anonMsat > 0}`).join();

  // 60 sats a minute = 1 sat a second.
  const named = hear(createLedger('k', T0), { from: 0, seconds: 30, anonymous: false });
  check('heard with the name: nothing is marked', hidden(force(named)), '=30:false');
  const mixed = hear(hear(createLedger('k', T0), { from: 0, seconds: 20, anonymous: true }), { from: 20, seconds: 30, anonymous: false });
  check('20 s as Anonymous, then 30 s with the name: one payment, marked', hidden(force(mixed)), '=50:true');
  checkClose('…and it knows how much of it', force(mixed).runs[0].anonMsat, 20_000);
  const after = hear(force(mixed).nextLedger, { from: 50, seconds: 20, anonymous: false });
  check('the payment after that one is not marked', hidden(force(after)), '=20:false');
  const other = hear(hear(createLedger('k', T0), { from: 0, seconds: 30, anonymous: false }), { from: 30, seconds: 5, anonymous: true });
  check('the name first, then Anonymous: marked too', hidden(force(other)), '=35:true');

  // The host bucket keeps what is under one sat. Heard as Anonymous, it stays marked.
  const dust = { ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 20_400 }, anonMsat: { [HOST_BUCKET]: 20_400 } };
  checkClose('0.4 sat stays behind, and it stays marked', force(dust).nextLedger.anonMsat[HOST_BUCKET], 400);
  const mostlyNamed = { ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 20_400 }, anonMsat: { [HOST_BUCKET]: 5_000 } };
  check('…but the marked part leaves FIRST, so what stays of a mixed bucket is the named part', force(mostlyNamed).nextLedger.anonMsat[HOST_BUCKET], undefined);
  const small = { ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 5_000 }, anonMsat: { [HOST_BUCKET]: 5_000 } };
  check('under the floor nothing goes out, and nothing loses its mark', JSON.stringify([force(small).runs, force(small).nextLedger.anonMsat]), '[[],{"":5000}]');

  // A song and the show each keep their own mark.
  const split = [{ bucket: 't:1', fraction: 0.5 }, { bucket: HOST_BUCKET, fraction: 0.5 }];
  const show = hear(hear(createLedger('k', T0), { from: 0, seconds: 40, anonymous: true, allocation: split }), { from: 40, seconds: 40, anonymous: false, allocation: [{ bucket: 't:2', fraction: 1 }] });
  check('a song heard with the name is not marked by the song before it', hidden(force(show)), '=20:true,t:1=20:true,t:2=40:false');

  // Per-track: one fixed sum for 30 s, so one second of them as Anonymous marks it.
  const credit = (anonymous) => creditFixed(createLedger('k', T0), { msat: 100_000, allocation: [{ bucket: 't:1', fraction: 0.9 }, { bucket: HOST_BUCKET, fraction: 0.1 }], bucket: 't:1', nowMs: T0, anonymous });
  check('per track, Anonymous: the song and the show\'s part are marked', hidden(force(credit(true))), '=10:true,t:1=90:true');
  check('per track, with the name: neither is', hidden(force(credit(false))), '=10:false,t:1=90:false');
  const rec = (o, savedMs) => ({ ...createLedger('k', T0), savedMs, ...o });
  const both = mergeBalances([rec({ buckets: { [HOST_BUCKET]: 9_000 }, anonMsat: { [HOST_BUCKET]: 9_000 } }, 1), rec({ buckets: { [HOST_BUCKET]: 8_000 } }, 2)]);
  check('two records as one: the mark comes along, whichever is newer', hidden(force(both)), '=17:true');

  const read = (o) => parseStreamBalance(JSON.stringify({ ...createLedger('k', T0), buckets: { [HOST_BUCKET]: 25_000, 't:1': 11_000 }, ...o }))?.anonMsat;
  check('the disk keeps it', JSON.stringify(read({ anonMsat: { 't:1': 4_000 } })), '{"t:1":4000}');
  check('…also that none of it was', JSON.stringify(read({ anonMsat: {} })), '{}');
  for (const [why, anonMsat] of [['a record of an older build, which did not keep it', undefined], ['a text', 'x'], ['a negative part', { '': -1 }], ['a part that is text', { '': '5' }], ['null', null]]) {
    check(`${why}: not clear, so all of it is Anonymous, and no sat is lost`, JSON.stringify(read({ anonMsat })), '{"":25000,"t:1":11000}');
  }
}

// Chad, 2026-12-29, about a "none" option: "Yes, lightning only like boosts". Such a payment has
// no name, no key and `nostr: false`, also when the choice changed before it went out.
console.log('\nnoneMsat — time heard under None goes out as None, whatever the choice is then');
{
  const HOST = [{ bucket: HOST_BUCKET, fraction: 1 }];
  const hear = (l, from, seconds, as, allocation = HOST) => {
    for (let s = from + 1; s <= from + seconds; s++) l = accrue(l, { nowMs: T0 + s * 1000, positionSec: s, playing: true, ratePerMin: 60, allocation, anonymous: as !== 'name', none: as === 'none' });
    return l;
  };
  const force = (l) => settleBatch(l, { nowMs: T0, force: true, recipientCountFor: () => 1 });
  /** What the engine says for each payment, with "My name" chosen when it goes out (`runSettle`). */
  const as = (l) => force(l).runs.map((r) => `${r.bucket || 'show'}=${r.sats}:${r.noneMsat > 0 ? 'none' : r.anonMsat > 0 ? 'anonymous' : 'name'}`).join(' ');
  /** The same record in a build that has no `noneMsat`. */
  const older = (l) => as({ ...l, noneMsat: {} });
  const fresh = () => createLedger('k', T0);

  check('heard under None', as(hear(fresh(), 0, 30, 'none')), 'show=30:none');
  check('…an older build sends it as Anonymous, never with the name', older(hear(fresh(), 0, 30, 'none')), 'show=30:anonymous');
  check('Anonymous is not None', as(hear(fresh(), 0, 30, 'anonymous')), 'show=30:anonymous');
  for (const order of [['none', 'anonymous', 'name'], ['name', 'none', 'anonymous'], ['anonymous', 'name', 'none']]) {
    let l = fresh(); order.forEach((a, i) => { l = hear(l, i * 20, 20, a); });
    check(`${order.join(', then ')}: one payment, and it goes out as None`, as(l), 'show=60:none');
    checkClose('…it knows how much of it that was', force(l).runs[0].noneMsat, 20_000);
    check('…and the next payment has the name', as(hear(force(l).nextLedger, 60, 20, 'name')), 'show=20:name');
  }
  const dust = (none, anon) => force({ ...fresh(), buckets: { [HOST_BUCKET]: 20_400 }, anonMsat: { [HOST_BUCKET]: anon }, noneMsat: { [HOST_BUCKET]: none } }).nextLedger;
  checkClose('0.4 sat stays behind, and it stays None', dust(20_400, 20_400).noneMsat[HOST_BUCKET], 400);
  check('…but what was heard under None leaves first', [dust(5_000, 20_400).noneMsat[HOST_BUCKET], Math.round(dust(5_000, 20_400).anonMsat[HOST_BUCKET])].join(), ',400');

  // Per track: one fixed sum, so one second under None is enough, before and after it is earned.
  const SPLIT = [{ bucket: 't:1', fraction: 0.9 }, { bucket: HOST_BUCKET, fraction: 0.1 }];
  const song = (parts) => {
    let [l, s] = [fresh(), 0];
    for (const [seconds, a] of parts) for (let i = 0; i < seconds; i++) {
      s += 1;
      ({ ledger: l } = streamTick(l, { nowMs: T0 + s * 1000, positionSec: s, playing: true, mode: 'track', ratePerMin: 0, amountPerTrack: 100, allocation: SPLIT, anonymous: a !== 'name', none: a === 'none', song: true, own: false, known: true, startSec: 0, music: true }));
    }
    return as(endSong(l, T0 + s * 1000));
  };
  check('per track, one second under None in the song', song([[10, 'name'], [1, 'none'], [30, 'name']]), 'show=10:none t:1=90:none');
  check('…also after a second as Anonymous', song([[40, 'name'], [1, 'anonymous'], [1, 'none'], [10, 'name']]), 'show=10:none t:1=90:none');
  check('…and a second as Anonymous after None takes nothing back', song([[40, 'name'], [1, 'none'], [1, 'anonymous']]), 'show=10:none t:1=90:none');
  check('Anonymous alone stays Anonymous', song([[10, 'anonymous'], [30, 'name']]), 'show=10:anonymous t:1=90:anonymous');

  // Every other way that sats move takes the mark along.
  const rec = (l, savedMs) => ({ ...l, savedMs });
  check('two records as one', as(mergeBalances([rec(hear(fresh(), 0, 12, 'name'), 2), rec(hear(fresh(), 0, 11, 'none'), 1)])), 'show=23:none');
  check('a song that is taken out: its minutes go to the show, and stay None', as(songGone(hear(fresh(), 0, 20, 'none', [{ bucket: 't:1', fraction: 1 }]), 't:1', 0, 'rate')), 'show=20:none');
  const read = (o) => parseStreamBalance(JSON.stringify({ ...fresh(), buckets: { [HOST_BUCKET]: 25_000 }, anonMsat: { [HOST_BUCKET]: 9_000 }, ...o }));
  check('the disk keeps it', JSON.stringify(read({ noneMsat: { [HOST_BUCKET]: 4_000 } }).noneMsat), '{"":4000}');
  check('a record from before None: none of it', JSON.stringify(read({ noneMsat: undefined }).noneMsat), '{}');
  for (const [why, noneMsat] of [['a text', 'x'], ['a negative part', { '': -1 }], ['a part that is text', { '': '5' }], ['null', null]]) {
    check(`${why}: not clear, so all that is Anonymous counts as None, and no sat is lost`, JSON.stringify([read({ noneMsat }).noneMsat, read({ noneMsat }).buckets]), '[{"":9000},{"":25000}]');
  }
}

// ---------------------------------------------------------------------------
// streamTick — an amount per minute OR one per track, never the two at once.
//
// Chad, 2026-12-30: "You shouldn't have both one at once" (on at once), "Per track should do per
// valueblock change", "And per minute is per minute", "Talking too", and "If I set per track to
// 100 every track and talking part get 100 sats when it's over." This replaces his "both" of
// 2026-12-29. What stays from that day: "always pay the per-track amount once, when a track
// ends", and a track that is skipped pays nothing.
//
// Every vector also runs on the two builds that it must tell from the right one: `songsOnly`,
// the rule until that day, where the show's own part earns nothing, and `at30`, the rule before
// it, which paid after 30 seconds. A vector that says `same` for one of them is a property of
// its input, and is there for the next edit.
// ---------------------------------------------------------------------------
console.log('\nstreamTick — each value block pays once, when it was heard to its end');
{
  // The ticks of a real page, 30 December 2026 (`e2e:valuetotal`, section 9): a jump to 14 s before the
  // end of a song at 353 s. The place in the store moves in steps that beat with the engine's second.
  // Three ticks saw no step, so 9.99 s were counted of the 14 s that played, and the song paid nothing.
  const REAL = [[0, 339], [1000, 340], [1999, 340], [2999, 341.06], [3999, 342.13], [4995, 343.19], [5989, 345.04], [6996, 345.04], [7991, 346.1], [8991, 347.17], [9991, 349.03], [10990, 349.03], [11991, 350.09], [12993, 351.15], [13993, 353.01], [14999, 353.01], [15994, 354.08]];
  const hear = (skip) => {
    let l = { ...createLedger('k', T0 - 1000), lastPositionSec: 400 };
    for (const [ms, pos] of REAL.slice(0, 1).concat(REAL.slice(1 + skip).map(([m, p]) => [m - skip * 1000, p]))) {
      const song = pos < 353;
      l = streamTick(l, { nowMs: T0 + ms, positionSec: pos, playing: true, mode: 'track', ratePerMin: 60, amountPerTrack: 100, allocation: [{ bucket: song ? 't:a' : 't:b', fraction: 1 }], anonymous: false, known: true, song: true, own: false, startSec: song ? 33 : 353, music: true }).ledger;
    }
    return Math.round(l.buckets['t:a'] ?? 0) / 1000;
  };
  check('a song heard for its last 14, 13 and 12 seconds pays once', [0, 1, 2].map(hear).join(), '100,100,100');
  check('…and one heard for less than 10 is a skip', [5, 7, 9].map(hear).join(), '0,0,0');
  // The same for each way that the two clocks can beat: the store takes the first `timeupdate` of a
  // new second, and the engine looks once a second. Per track, 1 of 8 such ends paid nothing.
  const beats = (heard) => {
    const paid = new Set();
    for (let i = 0; i < 40; i += 1) for (const every of [0.25, 0.266, 0.3]) {
      const at = (t) => {
        let last = 353 - heard;
        for (let k = 1; k * every - (i % 7) / 7 * every <= t; k += 1) {
          const p = 353 - heard + k * every - (i % 7) / 7 * every;
          if (Math.floor(p) !== Math.floor(last)) last = p;
        }
        return last;
      };
      let l = { ...createLedger('k', T0 - 1000), lastPositionSec: 400 };
      for (let t = i / 40; t < heard + 4; t += 1) {
        const song = at(t) < 353;
        l = streamTick(l, { nowMs: Math.round(T0 + t * 1000), positionSec: at(t), playing: true, mode: 'track', ratePerMin: 60, amountPerTrack: 100, allocation: [{ bucket: song ? 't:a' : 't:b', fraction: 1 }], anonymous: false, known: true, song: true, own: false, startSec: song ? 33 : 353, music: true }).ledger;
      }
      paid.add(Math.round(l.buckets['t:a'] ?? 0) / 1000);
    }
    return [...paid].join();
  };
  check('…its last 13 and 16 seconds pay once at each beat of the clocks', [13, 16].map(beats).join(' '), '100 100');
  check('…and 9 seconds never do', beats(9), '0');
  // The carry belongs to one choice. Two seconds of place in one of the clock leave one behind.
  const talking = { playing: true, allocation: [{ bucket: HOST_BUCKET, fraction: 1 }], anonymous: false, known: true, song: false, own: true, startSec: 0, music: true };
  const carried = (o) => [[1000, 1], [2000, 3]].reduce((l, [ms, pos]) => streamTick(l, { ...o, ...talking, nowMs: T0 + ms, positionSec: pos }).ledger, createLedger('k', T0));
  const then = (from, to) => {
    const l = carried(from);
    return Math.round(streamTick(l, { ...to, ...talking, nowMs: T0 + 3000, positionSec: 3 }).ledger.billedMs - l.billedMs);
  };
  const [per, track] = ['rate', 'track'].map((mode) => ({ mode, ratePerMin: 60, amountPerTrack: 100 }));
  check('the empty tick after a double step counts, for each mode', [per, track].map((m) => then(m, m)).join(), '1000,1000');
  check('…a change of the mode clears the carry', [[track, per], [per, track]].map(([a, b]) => then(a, b)).join(), '0,0');
  check('…and a change of the rate', then(per, { ...per, ratePerMin: 600 }), 0);
}
{
  const HOST = [{ bucket: HOST_BUCKET, fraction: 1 }];
  const at = (bucket, share = 1) => [{ bucket, fraction: share }, { bucket: HOST_BUCKET, fraction: 1 - share }];
  // 1 sat a second and 200 a block, so a wrong second shows as a whole sat.
  const TRACK = { mode: 'track', ratePerMin: 60, amountPerTrack: 200 };
  const RATE = { ...TRACK, mode: 'rate' };
  /** The show's own part: what the host says between the songs, or a whole episode without one. */
  const talk = (seconds, o) => ({ seconds, allocation: HOST, song: false, own: true, ...o });
  const song = (seconds, bucket, o) => ({ seconds, allocation: at(bucket), song: true, own: false, ...o });
  const album = (seconds, o) => talk(seconds, { song: true, own: false, ...o });

  /**
   * Play a script, one tick a second. A part begins where the last one stopped, or `jump`
   * seconds from there, and its target begins there too, or `into` seconds before. `other` = it
   * is another part of the show than the one before it. `end` = the file ends after the part,
   * `skip` = another item after it, `reload` = the page is loaded again before it. `frozen` = so
   * many seconds before it with no tick at all.
   *
   * `music: false` = nothing says that the item plays music. All else here is of a show that does.
   */
  const play = (parts, base = TRACK, tick = streamTick, start = createLedger('k', T0)) => {
    let [l, now, pos, was, startSec] = [start, start.lastTickMs, start.lastPositionSec, undefined, 0];
    for (const { seconds, reload, settle, end, skip, live, other, speed = 1, jump = 0, into = 0, playing = true, known = true, frozen = 0, ...part } of parts) {
      pos += jump; now += frozen * 1000;
      const target = part.allocation[0].bucket || (part.song ? 'item' : part.own ? 'show' : 'nobody');
      if (target !== was || into || other) startSec = target === 'item' ? 0 : pos - into;
      was = target;
      if (reload) l = resumeAt(parseStreamBalance(JSON.stringify({ ...l, savedMs: now })), pos, !!live);
      if (settle) l = settle(l);
      for (let i = 0; i < seconds; i += 1) {
        now += 1000; if (playing) pos += speed;
        l = tick(l, { nowMs: now, positionSec: pos, playing, anonymous: false, known: typeof known === 'function' ? known(l.run) : known, startSec: live ? null : startSec, music: true, ...base, ...part }).ledger;
      }
      if (end) { l = endSong(l, now); pos = 0; was = undefined; l = { ...l, lastPositionSec: 0 }; }
      if (skip) l = leaveSong(l);
    }
    return l;
  };
  /** Whole sats per bucket, to a thousandth. */
  const sats = (l) => Object.keys(l.buckets).sort().map((b) => `${b || 'show'}=${Math.round(l.buckets[b]) / 1000}`).join(' ');
  /** The rule until 2026-12-30: the show's own part earns nothing per track. */
  const songsOnly = (l, a) => streamTick(l, { ...a, own: false });
  /** The amount comes 30 seconds in, and nothing comes at the end. */
  const at30 = (l, a) => {
    const target = allocationTrackBucket(a.allocation) ?? (a.song ? ITEM_SONG : null);
    const next = accrue(l, { ...a, ratePerMin: 0 });
    const same = l.old?.target === target;
    const ms = same ? l.old.ms + next.billedMs - l.billedMs : 0;
    const due = target && ms >= 30_000 && !(same && l.old.done);
    return { ledger: { ...(due ? creditFixed(next, { msat: a.amountPerTrack * 1000, allocation: a.allocation }) : next), old: { target, ms, done: due || (same && l.old.done) } } };
  };
  /** The rule until the evening of 2026-12-30: an episode with no songs paid once, at its end. */
  const anyShow = (l, a) => streamTick(l, { ...a, music: true });
  const vector = (why, parts, want, ...same) => {
    check(why, sats(play(parts)), want);
    for (const [name, build] of Object.entries({ songsOnly, at30 })) {
      const equal = sats(play(parts, TRACK, build)) === want;
      if (equal !== same.includes(name)) { console.error(`  FAIL the build "${name}" ${equal ? 'says the same' : 'does not say that'}: ${why}`); failures++; }
    }
  };

  console.log('  the table of the pull request and of docs/streaming.md, before and after');
  // Per track 200. `before` is the amount per track alone until 2026-12-30; "both" is gone.
  const live = (part) => ({ ...part, live: true });
  const segment = (seconds, b, payee) => live({ ...song(seconds, b), song: false, ...(payee ? { payee } : {}) });
  const next = song(100, 't:n');
  const TABLE = [
    ['talk to its end', [talk(300), next], '', 'show=200'],
    ['a song to its end', [song(180, 't:a'), next], 't:a=200', 't:a=200'],
    ['a song that is skipped', [song(100, 't:a'), song(100, 't:n', { jump: 80 })], '', ''],
    ['talk that is skipped', [talk(100), song(100, 't:n', { jump: 200 })], '', ''],
    ['a gap of 4 seconds between two songs', [song(180, 't:a'), talk(4), next], 't:a=200', 't:a=200'],
    ['a podcast without music, to its end', [talk(4000, { music: false, end: true })], '', ''],
    ['a podcast without music that is left before its end', [talk(3900, { music: false, skip: true })], '', ''],
    ['a track of an album or a playlist to its end', [album(240, { end: true })], 'show=200', 'show=200'],
    ['…and one that is skipped', [album(240, { skip: true })], '', ''],
    ['live with Split Kit: a song, the host for a minute, a song', [live(song(200, 't:a')), segment(60, 't:promo', 'H'), live(song(200, 't:b')), live(talk(1))], 't:a=200 t:b=200 t:promo=200', 't:a=200 t:b=200 t:promo=200'],
    ['live with Split Kit: the show\'s own block for a minute', [live(song(200, 't:a')), live(talk(60, { payee: 'H' })), live(song(200, 't:b')), live(talk(1))], 't:a=200 t:b=200', 'show=200 t:a=200 t:b=200'],
    ['live without any song, heard until the broadcast ends', [live(talk(3000, { music: false, end: true }))], '', ''],
  ];
  for (const [why, parts, before, after] of TABLE) check(why, [sats(play(parts, TRACK, songsOnly)), sats(play(parts))].join(' → '), `${before} → ${after}`);
  // Per minute alone: talk and songs by the clock, whatever the blocks are.
  check('per minute, all of it is by the clock', sats(play([talk(300), song(180, 't:a'), talk(4), song(100, 't:b', { jump: 50 }), talk(60, { jump: 80, other: true, end: true })], RATE)), 'show=364 t:a=180 t:b=100');

  console.log('  a recorded show');
  vector('talk and two songs: 200 for each part that ends, whatever its length',
    [talk(120), song(180, 't:a'), talk(60), song(400, 't:b'), talk(30, { end: true })], 'show=600 t:a=200 t:b=200');
  vector('a song of 25 seconds that ends is a song', [song(25, 't:a'), talk(10)], 't:a=200', 'songsOnly');
  vector('talk of 29 seconds is a gap', [song(180, 't:a'), talk(29), song(180, 't:b'), talk(1)], 't:a=200 t:b=200', 'songsOnly', 'at30');
  vector('…and of 30 it is a part', [song(180, 't:a'), talk(30), song(180, 't:b'), talk(1)], 'show=200 t:a=200 t:b=200');
  vector('while a part plays nothing is owed yet', [talk(100), song(180, 't:a')], 'show=200');
  vector('a song at 95 %: the show gets its 5 % of the amount beside its own', [talk(100), { ...song(180, 't:a'), allocation: at('t:a', 0.95) }, talk(1)], 'show=210 t:a=190');
  vector('a song is skipped after 3 minutes: nothing for it', [song(180, 't:a'), talk(60, { jump: 160, end: true })], 'show=200');
  vector('skipped to another song: the first nothing, the second its amount', [song(90, 't:a'), song(200, 't:b', { jump: 100 }), talk(1)], 't:b=200', 'songsOnly');
  vector('a jump from one talk to another: nothing for the first', [talk(100), talk(60, { jump: 400, other: true }), song(60, 't:a'), talk(1)], 'show=200 t:a=200');
  vector('…and nothing for the two when the second is skipped too', [talk(100), talk(60, { jump: 400, other: true }), song(60, 't:a', { jump: 50 }), talk(1)], 't:a=200', 'songsOnly', 'at30');
  vector('another item in the middle of talk', [talk(90, { skip: true })], '', 'songsOnly', 'at30');
  vector('a pause in it changes nothing', [talk(20), talk(300, { playing: false }), talk(20), song(60, 't:a'), talk(1)], 'show=200 t:a=200');
  vector('…and a pause is no time played', [talk(20), talk(300, { playing: false }), talk(9), song(60, 't:a'), talk(1)], 't:a=200', 'songsOnly', 'at30');
  for (const [what, part, b] of [['the talk', talk, 'show'], ['the song', (n, o) => song(n, 't:a', o), 't:a']]) {
    const same = b === 'show' ? [] : ['songsOnly'];
    const once = `${b}=200 t:n=200`; const only = 't:n=200';
    vector(`back 50 seconds in ${what}, and on to its end: once`, [part(100), part(130, { jump: -50 }), next, talk(1)], once.split(' ').sort().join(' '), ...same, ...(b === 'show' ? [] : ['at30']));
    vector(`30 seconds ahead in ${what}, and on to its end: it ended`, [part(60), part(60, { jump: 30 }), next, talk(1)], once.split(' ').sort().join(' '), ...same, ...(b === 'show' ? [] : ['at30']));
    vector(`${what} dragged to its last 5 seconds: a skip`, [part(60), part(5, { jump: 115 }), next, talk(1)], only, 'songsOnly', ...(b === 'show' ? ['at30'] : []));
    vector('…also when the drag was made in a pause', [part(60), part(5, { playing: false }), part(5, { jump: 115, playing: false }), part(5), next, talk(1)], only, 'songsOnly', ...(b === 'show' ? ['at30'] : []));
    vector(`the listener comes in 5 seconds before the end of ${what}`, [part(5, { into: 175 }), next, talk(1)], only, 'songsOnly', 'at30');
    vector(`back into the end of ${what} that was paid: not again`, [part(180), song(5, 't:n'), part(40, { jump: -45, into: 140 }), next, talk(1)], once.split(' ').sort().join(' '), ...same);
    vector(`${what} from its start again: a second play, paid again`, [part(180), song(5, 't:n'), part(180, { jump: -185, other: true }), next, talk(1)], (b === 'show' ? ['show=400', 't:n=200'] : ['t:a=400', 't:n=200']).join(' '), ...same, ...(b === 'show' ? [] : ['at30']));
  }

  console.log('  the last part of a show, an album, a playlist');
  vector('a last part that the listener goes on with near its end', [talk(600, { into: 3000, end: true })], 'show=200');
  vector('…of 25 seconds: nothing', [talk(25, { end: true })], '', 'songsOnly', 'at30');
  vector('…its end again: not twice', [talk(4000, { end: true }), talk(60, { jump: 3940, into: 3940, end: true })], 'show=200');
  vector('…from its start again: a second play', [talk(4000, { end: true }), talk(4000, { end: true })], 'show=400');
  vector('an album on repeat: once for each end, and nothing extra for the show', [album(240, { end: true }), album(240, { end: true })], 'show=400', 'songsOnly');
  vector('a redirect in the middle of an album\'s song: once each', [album(100), song(100, 't:a'), album(200, { end: true })], 'show=200 t:a=200', 'songsOnly');
  vector('the slider dragged to the end of the file: a skip', [album(60), album(1, { jump: 179, end: true })], '', 'songsOnly');

  console.log('  a live show');
  vector('each block at its end, the show\'s own too', [live(song(200, 't:a')), live(talk(50)), live(song(200, 't:b')), live(talk(1))], 'show=200 t:a=200 t:b=200');
  vector('a segment of the host too, but not a photo of 16 seconds', [segment(16, 't:p1'), segment(16, 't:p2'), segment(90, 't:promo'), live(song(200, 't:a')), live(talk(1))], 't:a=200 t:promo=200', 'songsOnly', 'at30');
  // 8cc35daf (#994): a pause is no play time.
  vector('…nor one that is shown for 10 seconds, a pause of a minute, and 5 seconds', [segment(10, 't:p'), { ...segment(60, 't:p'), playing: false }, segment(5, 't:p'), live(talk(1))], '', 'songsOnly', 'at30');
  vector('…also when the phone froze the page in that pause, so one tick spans it', [segment(10, 't:p'), { ...segment(15, 't:p'), frozen: 600 }, live(talk(1))], '', 'songsOnly', 'at30');
  // "Per track should do per valueblock change" (Chad): a photo that pays the show is no change of it.
  vector('the host talks, shows a photo and a promo, and talks on: one block, for the payee is the same',
    [live(talk(60, { payee: 'H' })), segment(40, 't:photo', 'H'), segment(90, 't:promo', 'H'), live(talk(60, { payee: 'H' })), live(song(200, 't:a')), live(talk(1))], 'show=200 t:a=200');
  vector('…of which the last one is short', [live(talk(60, { payee: 'H' })), segment(5, 't:photo', 'H'), live(song(200, 't:a')), live(talk(1))], 't:a=200 t:photo=200');
  vector('…and three short ones are one of 45 seconds', [segment(15, 't:1', 'H'), segment(15, 't:2', 'H'), segment(16, 't:3', 'H'), live(song(200, 't:a')), live(talk(1))], 't:3=200 t:a=200', 'songsOnly');
  vector('a guest who is paid in between is a change', [live(talk(60, { payee: 'H' })), segment(60, 't:guest', 'G'), live(talk(60, { payee: 'H' })), live(song(200, 't:a')), live(talk(1))], 'show=400 t:a=200 t:guest=200');
  // All the talk of a live show has one name, so the 60 seconds of the anti-flap rule for a track took the amount
  // of a second talk: the review of #1142 found it.
  vector('…also a guest of 45 seconds', [live(talk(60, { payee: 'H' })), segment(45, 't:guest', 'G'), live(talk(60, { payee: 'H' })), live(song(200, 't:a')), live(talk(1))], 'show=400 t:a=200 t:guest=200');
  vector('…a short song, with photos of the hosts in the talk after it', [live(talk(600, { payee: 'H' })), live(song(35, 't:a')), live(talk(20, { payee: 'H' })), segment(90, 't:photo', 'H'), live(talk(600, { payee: 'H' })), live(song(200, 't:b')), live(talk(1))], 'show=400 t:a=200 t:b=200');
  vector('…and a photo of the hosts on both sides of that guest', [live(talk(60, { payee: 'H' })), segment(16, 't:photo', 'H'), segment(45, 't:guest', 'G'), segment(16, 't:photo', 'H'), live(talk(60, { payee: 'H' })), live(song(200, 't:a')), live(talk(1))], 'show=200 t:a=200 t:guest=200 t:photo=200');
  vector('…and a block of 12 seconds that names nobody', [live(talk(60)), live(talk(12, { own: false })), live(talk(60)), live(song(200, 't:a')), live(talk(1))], 'show=400 t:a=200');
  vector('two songs of one artist are two songs', [live(song(200, 't:a')), live(song(200, 't:b')), live(talk(1))], 't:a=200 t:b=200', 'songsOnly', 'at30');
  // Nobody says what plays: the push channel is out, or the feed did not answer.
  const silent = (seconds, o) => live(talk(seconds, { own: false, known: false, ...o }));
  vector('a channel that is out for a minute in the talk: it goes on', [live(talk(60)), silent(60), live(talk(60)), live(song(200, 't:a')), live(talk(1))], 'show=200 t:a=200');
  vector('…and for a minute between two songs: no talk was heard', [live(song(200, 't:a')), silent(60), live(song(200, 't:b')), live(talk(1))], 't:a=200 t:b=200', 'songsOnly', 'at30');
  // The channel drops in the middle of a song and is back after 90 seconds, past the 60 of the anti-flap
  // rule. Silence is no end, so it is one play and one amount; the engine before paid it twice.
  vector('…and for 90 seconds in the middle of a song: it is one song, and pays once', [live(song(100, 't:a')), silent(90), live(song(100, 't:a')), live(talk(1))], 't:a=200', 'songsOnly');
  vector('…so a song that is left in the silence was not heard to its end', [live(song(100, 't:a')), silent(90, { skip: true })], '', 'songsOnly');
  // The song waits in the silence, and the listener can change the settings in it. What was set last counts:
  // the review of #1142 found that the amount of a unit that was off went out beside the minutes.
  const PER_MIN = { mode: 'rate' };
  check('…per minute from the silence on: the minutes, and no amount', sats(play([live(song(100, 't:a')), silent(60, PER_MIN), live(song(100, 't:b', PER_MIN))])), 'show=60 t:b=100');
  check('…also when the broadcast ends in it', sats(play([live(song(100, 't:a')), silent(60, { ...PER_MIN, end: true })])), 'show=60');
  check('…and in a pause, before the next block', [
    sats(play([live(song(100, 't:a')), silent(5, { ...PER_MIN, playing: false }), live(song(100, 't:b', PER_MIN))])),
    sats(play([song(100, 't:a'), song(5, 't:a', { ...PER_MIN, playing: false }), talk(50, PER_MIN)])),
  ].join(' | '), 't:b=100 | show=50');
  check('…a lower amount is the one that is paid', sats(play([live(song(100, 't:a')), silent(60, { amountPerTrack: 50 }), live(song(100, 't:b', { amountPerTrack: 50 })), live(talk(1))])), 't:a=50 t:b=50');
  check('…and so is the amount per track that was off for a moment', sats(play([live(song(100, 't:a')), silent(10, PER_MIN), silent(10), live(song(100, 't:b')), live(talk(1))])), 'show=10 t:a=200 t:b=200');
  // One second without the name hides all of the block, also a second in the silence.
  const hidden = (part) => { const l = play([live(song(100, 't:a')), silent(5, part), live(song(100, 't:a')), live(talk(1))]); return [l.buckets, l.anonMsat, l.noneMsat].map((x) => (x['t:a'] ?? 0) / 1000).join(); };
  check('…a second as Anonymous in it hides the whole song', hidden({ anonymous: true }), '200,200,0');
  check('…a second under None too', hidden({ none: true }), '200,200,200');
  check('…but not one in which nothing played', hidden({ anonymous: true, playing: false }), '200,0,0');
  // A block that names nobody to pay is an answer: what played before it is over.
  const nobody = (seconds, o) => live(talk(seconds, { own: false, ...o }));
  vector('a block that names nobody to pay ends the song before it, and earns nothing', [live(song(200, 't:a')), nobody(90, { skip: true })], 't:a=200', 'songsOnly', 'at30');
  vector('…and the talk', [live(talk(60)), nobody(90, { skip: true })], 'show=200');
  vector('a block that flaps for 3 seconds: the talk is paid once', [live(talk(100)), segment(3, 't:p'), live(talk(100)), live(song(100, 't:a')), live(talk(1))], 'show=200 t:a=200');
  vector('…the song too', [live(song(100, 't:a')), segment(3, 't:p'), live(song(100, 't:a')), live(talk(1))], 't:a=200', 'songsOnly');
  vector('…and later the same song is a new play', [live(song(100, 't:a')), live(talk(100)), live(song(100, 't:a')), live(talk(1))], 'show=200 t:a=400');
  vector('on for the last 5 seconds of a song: nothing', [live(song(5, 't:a')), live(talk(1))], '', 'songsOnly', 'at30');
  vector('the stream starts again, at another position: the song goes on', [live(song(100, 't:a')), live({ ...song(100, 't:a'), jump: -90 }), live(talk(1))], 't:a=200', 'songsOnly', 'at30');
  vector('the listener comes back from a pause and another block plays: the first was left', [live(song(100, 't:a')), live({ ...talk(60), playing: false }), live(talk(1))], '', 'songsOnly');

  // Chad, 2026-12-30: "This per track setting should only apply to Podcast that play music. And then
  // anything that doesn't... play music should just be a per minute if the user wants."
  console.log('  what plays no music');
  {
    const none = (part) => ({ ...part, music: false });
    /** Each one pays with the rule of a day before, so it is the music that decides. */
    const nothing = (why, parts, want = '') => check(why, [sats(play(parts)), sats(play(parts, TRACK, anyShow)) !== want].join(' '), `${want} true`);
    nothing('a podcast of an hour, to its end', [none(talk(3600, { end: true }))]);
    nothing('…its talk before and after another podcast that it sends a share to', [none(talk(300)), none(segment(300, 't:other')), none(talk(300, { end: true }))].map(({ live: _, ...x }) => x));
    nothing('a live talk show, until the broadcast ends', [none(live(talk(3000, { end: true })))]);
    nothing('…with photos and promos of others in it', [none(live(talk(300, { payee: 'H' }))), none(segment(60, 't:promo', 'P')), none(live(talk(300, { payee: 'H', end: true })))]);
    check('per minute it streams as ever', sats(play([none(talk(300, { end: true }))], RATE)), 'show=300');
    nothing('minutes that were heard before the change to per track stay owed, and nothing comes on top', [none(talk(50, { mode: 'rate' })), none(talk(300, { end: true }))], 'show=50');
    check('…and after the change back the minutes begin there', sats(play([none(talk(300)), none(talk(50, { mode: 'rate', end: true }))])), 'show=50');
    check('the screen names no amount for it', songCosts(play([none(talk(50))])), 0);
    // On a live show only what has played can tell. The first song says that it is a music show.
    const first = (o) => [none(live(talk(300))), live(song(200, 't:a')), none(live(talk(300, o)))];
    check('a live show: the talk before its first song pays when that song begins', sats(play(first().slice(0, 2))), 'show=200');
    check('…and the talk after its last one at the end of the show', sats(play(first({ end: true }))), 'show=400 t:a=200');
    check('…also when the page was loaded again in that talk', sats(play([...first(), none(live(talk(60, { reload: true, end: true })))])), 'show=400 t:a=200');
    check('…and in a second tab', mergeBalances([{ ...play(first()), savedMs: 1 }, { ...play([none(live(talk(5)))]), savedMs: 2 }]).music, true);
    check('a promo before the first song is not paid later', sats(play([none(segment(60, 't:promo', 'P')), none(live(talk(60))), live(song(200, 't:a')), live(talk(1))])), 'show=200 t:a=200');
    // A correction can take the only song out of a recorded show, so there the feed of now decides.
    check('a recorded show whose windows are corrected to none is no music show any more', sats(play([talk(60), none(talk(60, { end: true }))])), '');
    check('a record of a build before today says nothing about music', 'music' in parseStreamBalance(JSON.stringify({ ...createLedger('k', T0), billedMs: 5, savedMs: T0 })), false);
  }

  console.log('  how often a feed can take the fixed amount');
  {
    const total = (l) => Math.round(Object.values(l.buckets).reduce((n, msat) => n + msat, 0)) / 1000;
    const many = (n, seconds, part = {}) => Array.from({ length: n }, (_, i) => song(seconds, `t:${i}`, part));
    // Three at once, and one more for each 30 seconds played.
    check('60 songs of a second in one show: 4 of them pay, not 60', total(play([...many(60, 1), talk(1)])), 800);
    const items = (n, seconds) => {
      let [sum, playBankMs] = [0, undefined];
      for (let i = 0; i < n; i += 1) {
        // Each item of an album has a ledger of its own; the engine hands the bank on.
        const l = play([album(seconds, { end: true })], TRACK, streamTick, { ...createLedger(`k${i}`, T0), playBankMs });
        sum += total(l); playBankMs = l.playBankMs;
      }
      return sum;
    };
    check('60 songs of a second in an album: the same 4', items(60, 1), 800);
    check('60 music blocks of a live show, 11 seconds apart: 24 in 11 minutes, as one in 30 seconds and the three', total(play([...many(60, 11, { live: true }), live(talk(1))])), 4800);
    check('a real song of 25 seconds between longer ones always pays', total(play([song(180, 't:a'), song(25, 't:b'), song(200, 't:c'), song(12, 't:d'), song(150, 't:e'), talk(1)])), 1000);
    check('three short ones in a row too', total(play([...many(3, 8), talk(1)])), 600);
    check('60 songs of 31 seconds: each pays, whatever came before', total(play([...many(6, 1), ...many(60, 31).map((s, i) => ({ ...s, allocation: at(`t:x${i}`) })), talk(1)])), 200 * 63);
    check('talk of 31 seconds between songs of a second takes no more from it than it brings', total(play([...many(4, 1), ...many(20, 1).flatMap((s, i) => [talk(31), { ...s, allocation: at(`t:x${i}`) }]), talk(1)])), 200 * 24);
    check('a pause fills nothing', total(play([...many(3, 1), song(1, 't:x'), { ...song(600, 't:x'), playing: false }, talk(1)])), 600);
    check('the disk says nothing about it', 'playBankMs' in parseStreamBalance(JSON.stringify({ ...createLedger('k', T0), playBankMs: 5, billedMs: 5, savedMs: T0 })), false);
  }

  console.log('  a song that names nobody to pay');
  {
    // Its window is asked for again for as long as the item plays, so there is never an answer. The
    // window is open all the same, so what plays in it is no talk.
    const nobody = (seconds, o) => talk(seconds, { own: false, known: (run) => windowKnown(run, 't:b', false), ...o });
    vector('the song before it is paid at its own end', [song(180, 't:a'), nobody(5)], 't:a=200', 'songsOnly', 'at30');
    vector('…also when the one with nobody is skipped then', [song(180, 't:a'), nobody(5), talk(1, { jump: 100 })], 't:a=200', 'songsOnly', 'at30');
    vector('the talk before it too, and nothing for the song itself', [talk(60), nobody(180), song(100, 't:c'), talk(1)], 'show=200 t:c=200');
    vector('its payee is known in the middle of it: one amount, to the song', [song(60, 't:a'), nobody(90), song(90, 't:b', { into: 90 }), talk(1)], 't:a=200 t:b=200', 'songsOnly', 'at30');
    vector('a drag into it is a skip of the song before it', [song(40, 't:a'), nobody(50, { jump: 300 }), talk(1)], '', 'songsOnly');
    vector('a reload in the song itself, its payee not read yet: it goes on', [song(100, 't:b'), nobody(5, { reload: true }), song(80, 't:b', { into: 105 }), talk(1)], 't:b=200', 'songsOnly');
  }

  console.log('  what the screen says that a block costs');
  {
    const costs = (...parts) => songCosts(play(parts));
    check('a song: 200 at its end', costs(song(50, 't:a')), 200);
    check('talk too, before its 30 seconds as well', [costs(talk(50)), costs(talk(5))].join(), '200,200');
    check('of an album too', costs(album(50)), 200);
    check('per minute alone: nothing', [songCosts(play([talk(50)], RATE)), songCosts(play([song(50, 't:a')], RATE))].join(), '0,0');
    check('one that paid already costs nothing more', costs(song(180, 't:a'), talk(5), song(20, 't:a', { jump: -25, into: 160 })), 0);
    check('after a drag to its last seconds it still names the most that it can cost', costs(song(60, 't:a'), song(3, 't:a', { jump: 115 })), 200);
    check('minutes that it paid before the switch are off it', songCosts(play([song(50, 't:a', { mode: 'rate' }), song(1, 't:a')])), 150);
  }

  console.log('  any speed, and a phone that holds the timer back');
  for (const speed of PLAYBACK_RATES) check(`at ${speed}x a song and the talk before it still end`, sats(play([talk(60, { speed }), song(60, 't:a', { speed }), talk(1, { speed })])), 'show=200 t:a=200');
  {
    // Two songs and some talk in one tick of four minutes, with the windows of the show.
    const windows = [{ startTime: 100, duration: 120, b: 't:a' }, { startTime: 220, duration: 60, b: 't:b' }];
    const long = (l, seconds, base, edges = windows.flatMap((w) => [w.startTime, w.startTime + w.duration])) => {
      for (const step of tickSteps(l, l.lastTickMs + seconds * 1000, l.lastPositionSec + seconds, edges)) {
        const w = windows.find((x) => step.positionSec >= x.startTime && step.positionSec < x.startTime + x.duration);
        l = streamTick(l, { ...step, playing: true, anonymous: false, known: true, allocation: w ? at(w.b) : HOST, song: !!w, own: !w, music: true, startSec: w ? w.startTime : partStart(windows, step.positionSec), ...base }).ledger;
      }
      return l;
    };
    const from60 = { ...createLedger('k', T0), lastPositionSec: 60 };
    const near = (l) => Object.keys(l.buckets).sort().map((b) => `${b || 'show'}=${Math.round(l.buckets[b] / 1000)}`).join(' ');
    check('two songs in one tick, and the talk before them: all three are paid', near(long(from60, 240, TRACK)), 'show=200 t:a=200 t:b=200');
    check('…which one step does not see', near(long(from60, 240, TRACK, [])), '');
    check('…per minute, each second goes to who played', near(long(from60, 240, RATE)), 'show=60 t:a=120 t:b=60');
    check('no time is lost or made in the steps, but the hair before an edge', 240_000 - long(from60, 240, TRACK).billedMs <= 3 && long(from60, 240, TRACK).billedMs <= 240_000, true);
    const from90 = { ...from60, lastPositionSec: 90 };
    // A real tick of some minutes holds a few edges. A feed that names thousands must not hold the page.
    check('4000 windows of a hostile feed in one tick: one step', tickSteps(from90, T0 + 240_000, 330, Array.from({ length: 4000 }, (_, i) => 100 + i / 20)).length, 1);
    check('an ordinary tick is one step, also over an edge', tickSteps({ ...from90, lastPositionSec: 99.5 }, T0 + 1000, 100.5, [100]).length, 1);
    check('a jump is one step', tickSteps(from90, T0 + 3000, 290, [100, 220]).length, 1);
    check('a sleep of the laptop is one step: the place did not move', tickSteps(from90, T0 + 3_600_000, 91, [100]).length, 1);
  }

  console.log('  where the show\'s own part begins');
  {
    const w = (startTime, duration) => ({ startTime, duration });
    const show = [w(818, 128), w(315, 219), w(536, 280)];
    check('at the start, between two songs, after the last one', [10, 534, 535.9, 946, 5000].map((p) => partStart(show, p)).join(), '0,534,534,946,946');
    check('in a song window there is none', [315, 533.9, 600].map((p) => partStart(show, p)).join(), ',,');
    check('no windows at all: the whole item is one part', [partStart(undefined, 900), partStart([], 900)].join(), '0,0');
    check('a window that says no time is none', partStart([w(100, 0), w(NaN, 5), w(200, -5), w(300, undefined)], 900), 0);
    check('a place that nobody knows is no part', partStart(show, NaN), null);
    check('the shows\'s parts have keys of their own, and none is a bucket', [isShowPart('show'), isShowPart('show:534'), isShowPart('t:show'), isShowPart(ITEM_SONG), isShowPart(undefined)].join(), 'true,true,false,false,false');
  }

  console.log('  a real show: The OnlyBoosts Social Hour, episode 6, heard from its start to its end');
  {
    // Its 32 windows on 2026-12-30 (item 02545bc0-5d8d-4c29-a4f6-29af09a1a739), 99 % to each song, and
    // the length of the file. Between them: 11 parts of talk, and gaps of 1 to 4 seconds.
    const WINDOWS = [[315, 219], [536, 280], [818, 128], [1424, 190], [1615, 211], [1827, 225], [2420, 184], [2606, 209], [2818, 254], [3553, 218], [3772, 252], [4025, 208], [4798, 231], [5033, 213], [5248, 309], [5996, 231], [6229, 269], [6499, 197], [7078, 138], [7220, 220], [8099, 177], [8278, 198], [8478, 222], [9074, 72], [9148, 221], [9370, 307], [10075, 146], [10224, 224], [10449, 223], [11162, 225], [11389, 249], [11639, 281]]
      .map(([startTime, duration], i) => ({ startTime, duration, b: `t:${i}` }));
    const END = 11_921;
    /** `skips`: at this place the listener jumps to that one. `modes`: from this place on, that amount. */
    const listen = ({ speed = 1, skips = {}, modes = {}, from = 0, tick = streamTick } = {}) => {
      let [l, now, pos, mode] = [{ ...createLedger('k', T0), lastPositionSec: from }, T0, from, modes[from] ?? 'track'];
      while (pos + speed < END) {
        now += 1000; pos += speed;
        for (const [at, to] of Object.entries(skips)) if (pos >= Number(at) && pos < Number(at) + speed) pos = to;
        for (const [at, to] of Object.entries(modes)) if (pos >= Number(at) && pos < Number(at) + speed) mode = to;
        const w = WINDOWS.find((x) => pos >= x.startTime && pos < x.startTime + x.duration);
        l = tick(l, { nowMs: now, positionSec: pos, playing: true, mode, ratePerMin: 60, amountPerTrack: 100, allocation: w ? at(w.b, 0.99) : HOST, anonymous: false, known: true, music: true, song: !!w, own: !w, startSec: w ? w.startTime : partStart(WINDOWS, pos) }).ledger;
      }
      return endSong(l, now);
    };
    const says = (l) => {
      const songs = Object.entries(l.buckets).filter(([b]) => b);
      const each = [...new Set(songs.map(([, msat]) => Math.round(msat) / 1000))].join('/');
      return `${songs.length} songs of ${each}, show ${Math.round(l.buckets[HOST_BUCKET] ?? 0) / 1000}`;
    };
    // 32 songs of 100 at 99 %, and 11 parts of talk of 100 beside the 1 % of each song: 4,300 sats.
    for (const speed of [1, 1.5, 2]) check(`at ${speed}x: each song once, each of the 11 parts of talk once, no gap`, says(listen({ speed })), '32 songs of 99, show 1132');
    check('…until 2026-12-30 the talk paid nothing', says(listen({ tick: songsOnly })), '32 songs of 99, show 32');
    check('one song skipped, and one part of talk', says(listen({ skips: { 600: 816, 3200: 3553 } })), '31 songs of 99, show 1031');
    check('…and a jump over three songs, from talk into talk', says(listen({ skips: { 1100: 2100 } })), '29 songs of 99, show 1029');
    check('per minute alone: 99 % of its seconds for each song, and all the rest for the show', Math.round(Object.values(listen({ modes: { 0: 'rate' } }).buckets).reduce((n, v) => n + v, 0) / 1000), END - 1);

    // Chad's own payments of 2026-12-30 (records d03e0379f716 and 48f571dd87e7): he came by song 2 for two
    // seconds with an amount per minute on, went back into song 1, and heard both to their ends with
    // 100 per track. Song 1 paid 99, and song 2 101: its own 99, and the two seconds before.
    const chad = (first) => {
      let [l, now] = [{ ...createLedger('k', T0), lastPositionSec: 540 }, T0];
      const go = (from, to, mode) => {
        for (let pos = from; pos <= to; pos += 1) {
          now += 1000;
          const w = WINDOWS.find((x) => pos >= x.startTime && pos < x.startTime + x.duration);
          l = streamTick(l, { nowMs: now, positionSec: pos, playing: true, mode, ratePerMin: 50, amountPerTrack: 100, allocation: w ? at(w.b, 0.99) : HOST, anonymous: false, known: true, music: true, song: !!w, own: !w, startSec: w ? w.startTime : partStart(WINDOWS, pos) }).ledger;
        }
      };
      go(540, 542, first); go(487, 817, 'track');
      return settleBatch(l, { nowMs: now, force: true, recipientCountFor: () => 1 }).runs.filter((r) => r.bucket).map((r) => r.sats).join();
    };
    check('two seconds per minute, then the whole song per track: both were heard, so 101', chad('rate'), '99,101');
    check('…with per track on from the first second: 99 and no more', chad('track'), '99,99');
  }

  console.log('  the disk');
  vector('a reload in the middle of a song', [song(100, 't:a'), song(80, 't:a', { reload: true }), talk(1)], 't:a=200', 'songsOnly');
  vector('…and in the middle of talk', [talk(100), talk(80, { reload: true }), next, talk(1)], 'show=200 t:n=200');
  const unread = (n, o) => talk(n, { own: false, known: false, ...o });
  check('…when the windows are read three seconds later', [song(100, 't:a'), talk(100)].map((p) => sats(play([p, unread(3, { reload: true }), { ...p, seconds: 80, into: 103 }, next]))).join(' | '), 't:a=200 | show=200');
  vector('a reload after a song was paid, back in its last minute: not paid again', [song(180, 't:a'), talk(5), song(60, 't:a', { reload: true, jump: -65, into: 120 }), talk(1)], 't:a=200', 'songsOnly');
  vector('the app opens again at another place: the song was left', [song(100, 't:a'), talk(20, { reload: true, jump: 300 })], '', 'songsOnly');
  vector('…or further on in the song, 5 seconds before its end', [song(100, 't:a'), song(5, 't:a', { reload: true, jump: 75 }), talk(1)], '', 'songsOnly');
  check('a socket that is out for five seconds in a song: the song goes on', sats(play([song(40, 't:a'), unread(5), song(20, 't:a', { into: 45 }), talk(1)])), 't:a=200');

  // The rule until 2026-12-29 paid at 30 s, and its records are on the disk.
  const older = (o) => parseStreamBalance(JSON.stringify({ ...createLedger('k', T0), lastPositionSec: 100, billedMs: 100_000, savedMs: T0, ...o }));
  check('the disk does not say who shares the amount: this page has not heard the song yet, so what it says now is no end of it',
    [older({ run: play([song(100, 't:a')]).run }).run.shares, sats(play([talk(1)], TRACK, streamTick, older({ run: play([song(100, 't:a')]).run })))].join(), ',');
  const paid = older({ creditedRun: 't:a', creditedAt: { 't:a': T0 - 70_000 } });
  const rest = [song(80, 't:a', { into: 100 }), talk(1)];
  check('a song that a version of before 2026-12-29 paid: its end pays nothing', sats(play(rest, TRACK, streamTick, paid)), '');
  check('…and its next play does', sats(play([...rest, song(180, 't:a', { jump: -181 }), talk(1)], TRACK, streamTick, paid)), 't:a=200');
  check('a song that was counted 20 seconds of: 200 in all', sats(play(rest, TRACK, streamTick, older({ buckets: { 't:a': 20_000 }, timed: { 't:a': 20_000 } }))), 't:a=200');
  // "Both amounts" (some days from 2026-12-29) held the minutes of a song back in its run. They
  // were heard, so they are owed, once, and they are a part of the song's amount.
  const both = older({ buckets: { [HOST_BUCKET]: 5_000 }, run: { target: 't:a', playedMs: 100_000, sinceJumpMs: 100_000, dueMsat: 200_000, song: true, minutes: { buckets: { 't:a': 90_000, [HOST_BUCKET]: 10_000 }, anonMsat: { 't:a': 4_000 }, noneMsat: {} } } });
  check('a record of "both amounts": the minutes that waited are owed, and marked as before', [sats(both), JSON.stringify(both.anonMsat), JSON.stringify(both.timed), 'minutes' in both.run].join(), 'show=15 t:a=90,{"t:a":4000},{"t:a":100000},false');
  check('…per track they are a part of the song\'s 200', sats(play(rest, TRACK, streamTick, both)), 'show=15 t:a=190');
  check('…and per minute the clock goes on', sats(play(rest, RATE, streamTick, both)), 'show=16 t:a=170');

  const pay = (l) => settleBatch(l, { nowMs: T0, force: true, recipientCountFor: () => 1 });
  check('no payment goes out for a block that plays', JSON.stringify(pay(play([song(180, 't:a')])).runs), '[]');
  const left = play([song(100, 't:a', { mode: 'rate' }), talk(10, { jump: 200, mode: 'rate' })]);
  check('a song that was left and paid per minute, and then heard on to its end per track: 200 in all',
    sats(play([song(80, 't:a', { jump: -210, into: 100 }), talk(1)], TRACK, streamTick, pay(left).nextLedger)), 't:a=100');
  check('…and that ledger is worth a record with no sats in it, or those 100 are paid again',
    [accruedSats(pay(left).nextLedger), worthSaving(pay(left).nextLedger), worthSaving(createLedger('k', T0))].join(), '0,true,false');
  check('…heard from its start, it is a new play', sats(play([song(180, 't:a', { jump: -310, other: true }), talk(1)], TRACK, streamTick, pay(left).nextLedger)), 't:a=200');
  check('a song in which nothing is counted yet is worth a record too', worthSaving({ ...play([song(1, 't:a')]), billedMs: 0 }), true);

  const half = (seconds, savedMs, bucket = 't:a', base = RATE) => ({ ...play([song(seconds, bucket)], base), savedMs });
  const twoTabs = mergeBalances([half(10, 1), half(15, 2)]);
  check('two tabs heard 10 and 15 seconds of one song: 25', accruedSats(twoTabs), 25);
  check('…and 200 at its end', sats(play([song(100, 't:a', { into: 15 }), talk(1)], TRACK, streamTick, { ...twoTabs, lastTickMs: T0, lastPositionSec: 15 })), 't:a=200');
  check('two tabs in two songs: the older one left its song', [sats(mergeBalances([half(10, 1, 't:a', TRACK), half(15, 2, 't:b', TRACK)])), mergeBalances([half(10, 1), half(15, 2, 't:b')]).run.target].join(), ',t:b');

  const RUN = { target: 't:a', playedMs: 5, sinceJumpMs: 5, dueMsat: 5, song: true };
  for (const [why, run] of [['a text', 'x'], ['no target', { ...RUN, target: '' }], ['a negative amount', { ...RUN, dueMsat: -5 }], ['minutes with no sats', { ...RUN, minutes: {} }], ['minutes under zero', { ...RUN, minutes: { buckets: { 't:a': -5 } } }]]) {
    check(`the disk says ${why} for the song: dropped, and the sats stay`, JSON.stringify(older({ buckets: { 't:a': 5000 }, run }), ['buckets', 't:a', 'run']), '{"buckets":{"t:a":5000}}');
  }
  for (const [why, timed] of [['a text', 'x'], ['a negative number', { 't:a': -5 }], ['a number that is text', { 't:a': '5' }]]) {
    check(`…${why} for its minutes: the same`, JSON.stringify(older({ buckets: { 't:a': 5000 }, timed }), ['buckets', 't:a', 'timed']), '{"buckets":{"t:a":5000}}');
  }

  // `save`: the engine writes the disk at the tick that counted a fixed amount, not up to 10 s later.
  let [l, saves] = [createLedger('k', T0), []];
  for (let i = 1; i <= 160; i += 1) {
    const inSong = i > 60 && i <= 120;
    const r = streamTick(l, { ...TRACK, nowMs: T0 + i * 1000, positionSec: i, playing: true, anonymous: i >= 30, known: true, music: true, allocation: inSong ? at('t:a') : HOST, song: inSong, own: !inSong, startSec: inSong ? 60 : i > 120 ? 120 : 0 });
    l = r.ledger; if (r.save) saves.push(i);
  }
  check('the disk is written at once for the first second as Anonymous, and for the end of each block', saves.join(), '30,61,121');

  console.log('  the listener changes from one amount to the other');
  for (const [what, part, b] of [['talk', talk, 'show'], ['a song', (n, o) => song(n, 't:a', o), 't:a']]) {
    for (const [from, to, want] of [['rate', 'track', 200], ['track', 'rate', 120], ['rate', 'none', 60], ['track', 'none', 0]]) {
      check(`${what}: ${from} becomes ${to} after 60 of 180 seconds`, sats(play([part(60, { mode: from }), part(120, { mode: to }), song(1, 't:n', { mode: 'none' })])), want ? `${b}=${want}` : '');
    }
    check(`${what}: per minute, then per track, and skipped: the minutes that were heard`, sats(play([part(60, { mode: 'rate' }), part(60), song(1, 't:n', { jump: 60, mode: 'none' })])), `${b}=60`);
    check('…there and back again: never more than the two apart', sats(play([part(40, { mode: 'rate' }), part(50), part(40, { mode: 'rate' }), part(50), song(1, 't:n', { mode: 'none' })])), `${b}=200`);
    check('more minutes than the amount are counted already: nothing more is due, and none is asked back', sats(play([part(300, { mode: 'rate' }), part(100), song(1, 't:n', { mode: 'none' })])), `${b}=300`);
    check('…also when they were paid before the switch', sats(play([part(150, { mode: 'rate' }), part(100, { settle: (x) => pay(x).nextLedger }), song(1, 't:n', { mode: 'none' })])), `${b}=50`);
    check('per track pays it, and per minute counts when it is heard again', sats(play([part(100), song(5, 't:n'), part(20, { jump: -25, into: 80, mode: 'rate' })])), `${b}=219`);
  }
  check('both off: nothing, whatever plays', sats(play([talk(100), song(100, 't:a'), album(100, { end: true })], { ...TRACK, mode: 'none' })), '');

  // "And per minute is per minute": tick for tick what the clock alone says.
  let seed = 7;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const clock = (l0, a) => ({ ledger: accrue(l0, a) });
  const shows = { differs: 0, cost: 0, whole: 0, switched: 0, jumped: 0 };
  for (let show = 0; show < 300; show += 1) {
    const parts = Array.from({ length: 12 }, () => {
      const what = rnd(5);
      const isSong = what > 0 && rnd(2) === 0;
      return { seconds: 1 + rnd(90), allocation: what ? at(`t:${what}`, [1, 0.95, 0.33][rnd(3)]) : HOST, song: isSong, own: !what, other: true, playing: rnd(6) !== 0, anonymous: rnd(4) === 0, jump: rnd(4) ? 0 : rnd(200) - 60, live: rnd(9) === 0 };
    });
    const [is, was] = [streamTick, clock].map((tick) => play(parts, { mode: 'rate', ratePerMin: 37, amountPerTrack: 150 }, tick));
    shows.cost += accruedSats(was);
    if (sats(is) !== sats(was) || JSON.stringify(is.anonMsat) !== JSON.stringify(was.anonMsat) || is.billedMs !== was.billedMs) shows.differs += 1;

    // The table, worked out for each block by itself, against the engine. Talk, songs, segments that
    // nobody proves are one, and gaps. The amount changes at any second, also in a pause.
    const blocks = Array.from({ length: 14 }, (_, i) => {
      const kind = rnd(3);
      const seconds = kind === 0 && rnd(3) === 0 ? 1 + rnd(4) : 5 + rnd(120);
      const cut = [rnd(seconds + 1), rnd(seconds + 1)].sort((a, b) => a - b);
      const modes = rnd(3) ? ['track', 'track', 'track'] : [0, 1, 2].map(() => ['rate', 'track', 'none'][rnd(3)]);
      return { i, kind, seconds, bits: [cut[0], cut[1] - cut[0], seconds - cut[1]].map((n, k) => ({ n, mode: modes[k] })).filter((x) => x.n) };
    }).filter((x, i, all) => !(x.kind === 0 && all[i - 1]?.kind === 0));
    const part = (x, seconds, o) => (x.kind === 0 ? talk(seconds, o) : { ...song(seconds, `t:${x.i}`, o), song: x.kind === 1 });
    const due = (x, bits) => {
      const minutes = bits.filter((b) => b.mode === 'rate').reduce((n, b) => n + b.n, 0);
      const heard = bits.reduce((n, b) => n + b.n, 0);
      return bits.at(-1).mode === 'track' && (x.kind === 1 || heard >= 30) ? Math.max(200, minutes) : minutes;
    };
    const table = (list) => {
      const out = {};
      for (const [x, bits] of list) { const n = due(x, bits); const b = x.kind === 0 ? 'show' : `t:${x.i}`; if (n) out[b] = (out[b] ?? 0) + n; }
      return Object.keys(out).sort().map((b) => `${b}=${out[b]}`).join(' ');
    };
    const full = { ...createLedger('k', T0), playBankMs: undefined };
    const heardAll = play(blocks.flatMap((x) => x.bits.flatMap((b, k) => [...(k === 0 || rnd(3) ? [] : [part(x, 40, { mode: b.mode, playing: false })]), part(x, b.n, { mode: b.mode })])).concat({ ...song(0, 't:z') }), TRACK, streamTick, full);
    // Short songs in a row can empty the bank: those are the vectors above.
    const ended = endSong(heardAll, T0);
    const short = blocks.filter((x) => x.kind === 1 && x.seconds < 30).length;
    if (short < 3 && sats(ended) !== table(blocks.map((x) => [x, x.bits]))) shows.switched += 1;
    if (short < 3) shows.whole += 1;

    // Jumps out of a block, in the middle of it: it pays its minutes, and no amount.
    const cutShort = blocks.map((x) => ({ x, leave: x.seconds > 40 && rnd(3) === 0 }));
    const skipping = play(cutShort.flatMap(({ x, leave }, k) => {
      const gone = k > 0 && cutShort[k - 1].leave;
      return [part(x, leave ? x.seconds - 20 : x.seconds, { mode: 'track', other: true, jump: gone ? 20 : 0 })];
    }), TRACK, streamTick, full);
    const want = table(cutShort.filter(({ leave }) => !leave).map(({ x }) => [x, [{ n: x.seconds, mode: 'track' }]]));
    if (short < 3 && sats(cutShort.at(-1).leave ? leaveSong(skipping) : endSong(skipping, T0)) !== want) shows.jumped += 1;
  }
  check('300 random shows per minute alone cost what the clock says, by bucket and by name', shows.differs, 0);
  check('…and they did cost something', shows.cost > 0, true);
  check('random shows with a switch at any second: each block costs what the table says, once', [shows.switched, shows.whole > 200].join(), '0,true');
  check('…and with skips: only what was heard to its end', shows.jumped, 0);

  // Time heard as Anonymous.
  const marks = (l) => pay(l).runs.map((r) => `${r.bucket || 'show'}=${r.sats}:${r.anonMsat > 0}`).join(' ');
  check('one second of a song as Anonymous hides the whole song, and not the talk before it',
    marks(play([talk(60), song(10, 't:a'), song(1, 't:a', { anonymous: true }), song(100, 't:a'), talk(1)])), 'show=200:false t:a=200:true');
  check('…one second of the talk hides the talk, and not the song after it', marks(play([talk(60), talk(1, { anonymous: true }), talk(9), song(100, 't:a'), talk(1)])), 'show=200:true t:a=200:false');
  check('…also over a reload', marks(play([song(10, 't:a', { anonymous: true }), song(100, 't:a', { reload: true }), talk(1)])), 't:a=200:true');
  check('a paused second marks nothing', marks(play([song(10, 't:a'), song(5, 't:a', { anonymous: true, playing: false }), song(100, 't:a'), talk(1)])), 't:a=200:false');
  check('…and the next song starts clean', marks(play([song(60, 't:a', { anonymous: true }), song(60, 't:b'), talk(1)])), 't:a=200:true t:b=200:false');

  // A song that the podcaster took out: it never played.
  const gone = (parts, mode) => sats(songGone(leaveSong(play(parts, { ...TRACK, mode })), 't:a', 0, mode));
  check('a song that is taken out while it plays, or after its end', [gone([song(20, 't:a')], 'rate'), gone([song(20, 't:a'), talk(1)], 'track')].join(), 'show=20,');

  // Its window moved to a later place while it "played": no end, and it plays later (2026-12-29,
  // `e2e:latesplits`: the first engine that paid at the end took this for one, and paid it twice).
  vector('a song whose window moves away while it plays: paid once, at its real end', [song(15, 't:a'), talk(20, { settle: leaveSong }), song(180, 't:a'), talk(1)], 't:a=200', 'songsOnly', 'at30');
  // The windows around the talk moved, so its start has another place. It is the talk that played.
  vector('a correction moves the start of the talk that plays: no end of it', [talk(100), talk(100, { into: 110 }), next, talk(1)], 'show=200 t:n=200');
  check('…and per minute its minutes come along', sats(play([talk(100, { mode: 'rate' }), talk(100, { into: 110 }), next, talk(1)])), 'show=200 t:n=200');
  vector('…so that it is a gap of 3 seconds now: no amount', [talk(100), talk(1, { into: 2 }), next, talk(1)], 't:n=200', 'songsOnly', 'at30');

  // What is stored.
  check('each stored word, and what an older or a broken one means: "both" is per minute, as builds before it read it',
    ['rate', 'track', 'both', 'none', '', 'hour', null].map((v) => String(readStreamMode(v))).join(), 'rate,track,rate,none,rate,rate,null');
}

// ---------------------------------------------------------------------------
// splitRetryDelayMs / splitRetryDue — asking for the splits again.
//
// Full-code review 2026-11-19, finding 8 (Chad: option A, 2026-11-26). The
// engine loaded a context's splits ONCE; a failed or incomplete load kept an
// empty map for the context's whole life, so every song window streamed to the
// HOST until the listener changed item. naive() is that engine: never again.
// Recorded as calls so the replay is total.
// ---------------------------------------------------------------------------

// The public record of a payment (kind 3369) says from when to when its sats were heard. The first
// version took the time of the last payment of the whole item: a song's record then covered the
// songs before it, and time heard as Anonymous (docs/value-playback.md, found 2026-12-11).
console.log('\nmarkHeard — a record covers the time of its own sats, and never time heard as Anonymous');
{
  const HOST = [{ bucket: HOST_BUCKET, fraction: 1 }];
  const at = (bucket, share = 1) => [{ bucket, fraction: share }, { bucket: HOST_BUCKET, fraction: 1 - share }];
  /** One tick a second. A part: how long, where the sats go, and is a record allowed (`by`)? */
  const play = (parts, { mode = 'rate', start = createLedger('k', T0) } = {}) => {
    let l = start; let now = start.lastTickMs; let pos = start.lastPositionSec; let openMs = Infinity; let was = null; let startSec = 0; let last;
    for (const { seconds, allocation = HOST, by = 'me', paused = 0, reload, settle, leave } of parts) {
      now += paused * 1000;
      if (paused) l = { ...l, lastTickMs: now };
      if (leave) { l = leaveSong(l); startSec = pos; }
      if (reload) { l = parseStreamBalance(JSON.stringify({ ...l, savedMs: now })); openMs = Infinity; was = null; }
      if (allocation[0].bucket !== last) { last = allocation[0].bucket; startSec = pos; }
      for (let i = 0; i < seconds; i += 1) {
        now += 1000; pos += 1;
        // As the engine does it (`tick`): the first second under a choice is not sure yet.
        if (by !== was) { was = by; openMs = by ? now : Infinity; }
        const next = streamTick(l, { nowMs: now, positionSec: pos, playing: true, mode, ratePerMin: 60, amountPerTrack: 200, allocation, anonymous: !by, song: !!allocation[0].bucket, own: !allocation[0].bucket, known: true, music: true, startSec }).ledger;
        l = by ? markHeard(l, next, { allocation, fromMs: now - (next.billedMs - l.billedMs), toMs: now, openMs, by }) : next;
      }
      if (settle) l = settleBatch(l, { nowMs: now, force: true, recipientCountFor: () => 1 }).nextLedger;
    }
    return l;
  };
  const span = (s) => (s ? `${(s.from - T0) / 1000}-${(s.to - T0) / 1000} ${s.by}` : 'none');
  /** What each payment's record would say, by bucket. */
  const paid = (l) => settleBatch(l, { nowMs: T0, force: true, recipientCountFor: () => 1 }).runs.map((r) => `${r.bucket || 'show'} ${span(r.heard)}`).join(', ');

  check('the show, heard for 30 s', paid(play([{ seconds: 30 }])), 'show 1-30 me');
  const three = play([{ seconds: 20 }, { seconds: 30, allocation: at('t:1') }, { seconds: 40, allocation: at('t:2') }, { seconds: 5 }]);
  check('two songs in a show: each has its own time, and not that of the one before it', paid(three), 'show 1-95 me, t:1 20-50 me, t:2 50-90 me');
  check('per track, the fixed amount: the time that the song was heard', paid(play([{ seconds: 20 }, { seconds: 30, allocation: at('t:1') }, { seconds: 3 }], { mode: 'track' })), 't:1 20-50 me');
  check('…and a part of talk: the time that it was heard', span(play([{ seconds: 40 }, { seconds: 30, allocation: at('t:1') }], { mode: 'track' }).heard[HOST_BUCKET]), '1-40 me');
  check('…not the time of a gap before it, which paid nothing', paid(play([{ seconds: 30, allocation: at('t:1') }, { seconds: 4 }, { seconds: 30, allocation: at('t:2', 0.9) }, { seconds: 1 }], { mode: 'track' })), 'show 34-65 me, t:1 1-30 me, t:2 34-64 me');
  check('a song that shares 90/10: the show\'s part of the fixed amount has the song\'s time',
    paid(play([{ seconds: 20 }, { seconds: 30, allocation: at('t:1', 0.9) }, { seconds: 1 }], { mode: 'track' })), 'show 20-51 me, t:1 20-50 me');
  check('the payment after one begins where that one ended', paid(play([{ seconds: 30, settle: true }, { seconds: 20 }])), 'show 30-50 me');
  check('a pause in the middle is no new time', paid(play([{ seconds: 20 }, { seconds: 20, paused: 600 }])), 'show 1-640 me');

  // Such a payment has no record at all (`anonMsat`); what counts here is the one AFTER it.
  const hidden = play([{ seconds: 20 }, { seconds: 20, by: null }, { seconds: 20 }]);
  check('Anonymous in the middle: the time after it, and nothing of it', span(hidden.heard[HOST_BUCKET]), '41-60 me');
  check('…also when the sats of a song were heard on both sides of it', span(play([{ seconds: 20, allocation: at('t:1') }, { seconds: 20, by: null, allocation: at('t:2') }, { seconds: 20, allocation: at('t:1') }]).heard['t:1']), '41-60 me');
  check('a reload: no tick saw the time before it, so that is not in the same stretch', paid(play([{ seconds: 20 }, { seconds: 20, reload: true, paused: 600 }])), 'show 621-640 me');
  check('…but what waited, and goes out at the press, keeps its own', paid(parseStreamBalance(JSON.stringify({ ...play([{ seconds: 20 }]), savedMs: T0 }))), 'show 1-20 me');
  check('another account since: its time only', paid(play([{ seconds: 20 }, { seconds: 20, by: 'you' }])), 'show 21-40 you');
  {
    // The engine moves `openMs` with the account. Without that, the account alone must do it.
    const was = play([{ seconds: 20 }]);
    const next = streamTick(was, { nowMs: T0 + 21_000, positionSec: 21, playing: true, mode: 'rate', ratePerMin: 60, amountPerTrack: 0, allocation: HOST, anonymous: false, song: false, own: true, known: true, music: true, startSec: 0 }).ledger;
    check('…also when nothing says when it began', span(markHeard(was, next, { allocation: HOST, fromMs: T0 + 20_000, toMs: T0 + 21_000, openMs: 0, by: 'you' }).heard[HOST_BUCKET]), '20-21 you');
  }
  check('per track, a song that is left pays nothing: heard again to its end, its record has the second time only',
    span(play([{ seconds: 40, allocation: at('t:1') }, { seconds: 35, allocation: at('t:1'), leave: true }], { mode: 'track' }).heard['t:1']), '40-75 me');
  check('heard with the switch off: no record', paid(play([{ seconds: 30, by: null }])), 'show none');

  const base = play([{ seconds: 20 }, { seconds: 30, allocation: at('t:1') }]);
  check('the podcaster says that no such song played: its time comes to the show', span(songGone(base, 't:1', 0, T0).heard[HOST_BUCKET]), '1-50 me');
  const rec = (from, to, by = 'me') => ({ ...createLedger('k', T0), savedMs: from, buckets: { [HOST_BUCKET]: 9_000 }, heard: { [HOST_BUCKET]: { from: T0 + from * 1000, to: T0 + to * 1000, by } } });
  check('two records as one: together when they touch', span(mergeBalances([rec(0, 30), rec(31, 60)]).heard[HOST_BUCKET]), '0-60 me');
  check('…else the later one, for nobody knows what was heard in between', span(mergeBalances([rec(400, 460), rec(0, 30)]).heard[HOST_BUCKET]), '400-460 me');
  const read = (heard) => JSON.stringify(parseStreamBalance(JSON.stringify({ ...rec(0, 30), heard }))?.heard);
  for (const [why, heard] of [['an older build', undefined], ['a text', 'x'], ['no end', { '': { from: 1, by: 'me' } }], ['the end before the start', { '': { from: 9, to: 1, by: 'me' } }], ['nobody', { '': { from: 1, to: 2 } }]]) {
    check(`${why}: no time, so no record, and the sats stay`, read(heard), undefined);
  }
}

console.log('\nsplitRetryDelayMs / splitRetryDue — a failed split load is asked again while the item plays');
{
  check('the schedule is 30 s, 1 min, 2 min', JSON.stringify(SPLIT_RETRY_DELAYS_MS), '[30000,60000,120000]');
  check('...then every 5 min', SPLIT_RETRY_STEADY_MS, 300_000);
  const VECTORS = [
    { why: 'a failed first load asks again in 30 s', call: ['delay', 'failed', 0], want: 30_000 },
    { why: '...then in 1 min', call: ['delay', 'failed', 1], want: 60_000 },
    { why: '...then in 2 min', call: ['delay', 'failed', 2], want: 120_000 },
    { why: '...then every 5 min', call: ['delay', 'failed', 3], want: 300_000 },
    { why: '...for as long as it plays', call: ['delay', 'failed', 40], want: 300_000 },
    { why: 'an INCOMPLETE answer (an album feed did not answer) retries on the same schedule', call: ['delay', 'incomplete', 0], want: 30_000 },
    { why: 'a due retry runs while the item plays', call: ['due', 1_000, 1_000, true, false], want: true },
    // Must still work: what is not a reason to ask again.
    { why: 'a complete answer is final', call: ['delay', 'ok', 0], want: null, alsoNaive: true },
    { why: 'no splits (or a 404) is final', call: ['delay', 'none', 2], want: null, alsoNaive: true },
    { why: 'never while PAUSED: nothing accrues, so nothing to redirect', call: ['due', 1_000, 5_000, false, false], want: false, alsoNaive: true },
    { why: 'never while a load is IN FLIGHT', call: ['due', 1_000, 5_000, true, true], want: false, alsoNaive: true },
    { why: 'never before its time', call: ['due', 9_000, 5_000, true, false], want: false, alsoNaive: true },
  ];
  const real = ([kind, ...args]) => (kind === 'delay' ? splitRetryDelayMs(...args) : splitRetryDue(...args));
  const naive = ([kind]) => (kind === 'delay' ? null : false);
  for (const v of VECTORS) {
    const got = real(v.call);
    if (got !== v.want) {
      console.error(`  FAIL ${v.why}: got ${got}, want ${v.want}`);
      failures++;
    } else console.log(`  ok   ${v.why}`);
    const naiveGot = naive(v.call);
    if (v.alsoNaive) { if (naiveGot !== v.want) { console.error(`  FAIL ${v.why}: marked alsoNaive but naive() disagrees`); failures++; } }
    else if (naiveGot === v.want) { console.error(`  FAIL vector proves nothing — naive agrees: ${v.why}`); failures++; }
  }

  // The engine's half, by source: the retry merges into `ctx.splits` and never
  // replaces it (an adopted entry must not change under a bucket still carrying
  // its dust — the append-only rule `adoptLiveTarget` states), and the fetch has
  // a deadline (one hung fetch would otherwise block every retry behind the
  // in-flight guard).
  const { readFileSync } = await import('node:fs');
  const engine = readFileSync(new URL('../lib/v4v/streaming.ts', import.meta.url), 'utf8');
check('a correction asks who plays, at the place that it counted last, and a song with no payee yet is no talk',
    /const all = of\.episode\?\.valueTimeSplits \?\? windows;/.test(engine)
      && /const here = splitAtPosition\(all, ledger!\.lastPositionSec\);\s*if \(here \? trackBucket\(here\) !== run\.target : !isShowPart\(run\.target\)\) ledger = leaveSong\(ledger!\);/.test(engine)
      && /feedWindows: all,/.test(engine), true);
  // The behaviour is `e2e:streamboth` and `e2e:latesplits`. What the tick hands over is pinned here,
  // because a missing `own` pays no talk, and one that is always true pays the gaps of a song that
  // names nobody.
  check('the tick says where the talk is, from ALL windows of the feed',
    /const windows = windowsOf\(c\) \?\? \[\];/.test(engine) && /const part = live \? null : partStart\(windows, at\.positionSec\);/.test(engine)
      && /own: live \? !target\?\.noTalk : part !== null,/.test(engine) && /const music = playsMusicNow\(c\);/.test(engine) && /payee: live \? segmentPayees\(c, redirect\) : undefined,/.test(engine), true);
  check('a live channel that went silent ends nothing',
    /return !!live && live\.guid === c\.episode\.guid && live\.noTalk !== 'silent';/.test(engine), true);
  // …and the watcher says which of the two it is: a channel is asked for its last word, a feed that
  // did not answer is silence, and a show with no channel has said it with its feed.
  const watcher = readFileSync(new URL('../lib/v4v/live-value.ts', import.meta.url), 'utf8');
  check('the watcher tells silence from an answer',
    [/const noTalk = !w\.closeSocket \|\| w\.noPayee === 'default' \? undefined : w\.noPayee;/, /\(same \? \{\} : \{ noTalk: 'silent' \}\)/, /w\.noPayee = block \? 'silent' : why;/, /noPayee: 'silent',/].map((re) => re.test(watcher)).join(), 'true,true,true,true');
  check('…and a drop holds what plays, before each target that the feed names',
    [/if \(why === 'silent' && w\.socketOwns\) w\.droppedMs = Date\.now\(\);\s*w\.noPayee = block/.test(watcher),
      (watcher.match(/if \(dropHolds\(w\.droppedMs, Date\.now\(\), bucketKey, target\?\.bucketKey\)\) return;\s*setTarget\(/g) ?? []).length].join(), 'true,2');
  check('streaming.ts never REPLACES a context\'s splits map', /\b(?:ctx|c)\.splits\s*=[^=]/.test(engine), false);
  check('the /api/value-splits fetch carries a timeout signal',
    /fetch\(`\/api\/value-splits[^`]*`,\s*\{\s*signal: AbortSignal\.timeout\(/.test(engine), true);
  check('a settle that paid nobody asks settleMayHavePaid before a refund',
    /indeterminate = settleMayHavePaid\(results\);/.test(engine), true);
  // Spark's "nobody here can be paid" refusal reads the ADDRESS: with the
  // feed's `type`, a show whose Lightning addresses are all labelled `node`
  // was never streamed to from Spark, while a boost to it was paid.
  check('the Spark refusal asks needsKeysend, never the declared type',
    /rail === 'spark' && value\.recipients\.every\(needsKeysend\)/.test(engine) && !/\.type === 'node'/.test(engine), true);
  // One place counts, so no second is counted twice: the engine never adds to a bucket itself.
  check('the engine counts a second in one call only',
    [engine.match(/\bstreamTick\(/g)?.length, /\b(?:accrue|creditFixed)\(/.test(engine)].join(), '1,false');
  check('…and writes the disk at once when that call says so', /if \(save && ledger\) persist\(c, ledger\);/.test(engine), true);
  check('both amounts off is "off" for every reader of the plan', /ratePerMin: mode === 'none' \? 0 : resolveStreamRate\(podcast\),/.test(engine), true);
  check('tick() runs a due retry', /splitRetryDue\(ctx\.splitRetry\.nextAtMs, now, st\.isPlaying, !!ctx\.splitsLoading\)/.test(engine), true);
  // `isPlaying` stays true while the player waits for a lost signal, so an engine that
  // reads it alone bills silence. The behaviour is `e2e:signalwait` section 8.
  // Nor while a jump is not done (`jumping`, #1171): `e2e:soundplace`, coldnever.
  check('a wait for the signal is not playing, and a jump that is not done neither',
    /const playing = st\.isPlaying && !st\.signalWait && !st\.jumping;/.test(engine) && !/playing: st\.isPlaying/.test(engine), true);
  check('...and the move of the place by that jump is no sound',
    /!sounding && !st\.signalWait && !st\.jumping && moved\)/.test(engine), true);
  // Every path to a payment stands behind ONE gate: sound plays, there is a signal, there is
  // a wallet. A call without it is a payment while the player is paused. `sweep` is the call
  // that carries no gate of its own, so its one caller has it. Behaviour: `e2e:heldsats`.
  const gate = /function maySend\(now: number\): boolean \{\s*return ([^;]*);/.exec(engine)?.[1] ?? '';
  check('the gate asks for sound, for a signal and for a wallet',
    /^sounding && /.test(gate) && /!useApp\.getState\(\)\.signalWait/.test(gate) && /!walletIsLate\(now\)/.test(gate), true);
  const calls = engine.split('\n').filter((l) => /\bmaybeSettle\(/.test(l) && !/^function |^ \*|`maybeSettle/.test(l));
  check('the calls that queue a payment: the press, the tick, the end of an item, the last item, another item', calls.length, 5);
  check('…each behind the gate', calls.filter((l) => !/maySend\(/.test(l)).map((l) => l.trim()).sort().join('\n'),
    'ledger = maybeSettle(ctx, ledger, true);\nmaybeSettle(c, ledgerOf(b), true);');
  check('…the press one line above, and the other items where `sweep` is called',
    /if \(pressDue && maySend\(now\) && !ctx\.splitsLoading\) \{\s*pressDue = false;\s*ledger = maybeSettle\(ctx, ledger, true\);/.test(engine)
      && /if \(now >= sweepAtMs && maySend\(now\) && pickRail\(\)\) \{[^}]*sweep\(unread, now\);/.test(engine)
      && engine.match(/\bsweep\(/g).length === 2, true);
  // A page that slept while another page took its record drops those sats. `claim` writes the
  // record again, so the question must come first, or the same sats go out twice (review of
  // #1024). Behaviour: `e2e:heldsats` section 20.
  const tickBody = engine.slice(engine.indexOf('\nfunction tick('));
  const asked = tickBody.indexOf('ledger = stillOurs(ledger)');
  check('a tick asks "is the record still ours" before it takes or sends anything',
    asked > 0 && asked < tickBody.indexOf('claim(') && asked < tickBody.indexOf('sweep(') && asked < tickBody.indexOf('maybeSettle('), true);
  // `correct` writes the record again too, and a late correction can land before the tick
  // (review of #1067). Behaviour: `e2e:latesplits` section `slept`.
  const correctBody = /\nfunction correct\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? '';
  check('a late correction asks it too, before it writes the record',
    correctBody.indexOf('stillOurs(ledger)') > 0 && correctBody.indexOf('stillOurs(ledger)') < correctBody.indexOf('persist('), true);
  // A second look a millisecond later put the first second "before the opening", and the first record
  // of a listen lost its session: Chad's own of 2026-12-30. Behaviour: `e2e:streamrecord`.
  check('an item opens at the tick\'s own look at the clock',
    /else if \(next\) openContext\(next, now\);/.test(engine) && !/Date\.now/.test(/\nfunction openContext\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? 'Date.now'), true);
  // Whose name a payment carries. The ledger marks the sats (pinned above); these are the lines
  // that read the mark. Lose one and a name goes out in silence. Behaviour: `e2e:streamname`.
  // Rewritten 2026-12-29 for the third choice, "None": two states became three, and the one that
  // says less wins (`saysLess`, pinned above).
  check('a payment says no more than the choice, NOR than the way its sats were heard',
    /const as = saysLess\(streamingName\(\), run\.noneMsat > 0 \? 'none' : run\.anonMsat > 0 \? 'anonymous' : 'name'\);/.test(engine)
      && /const boostagram = buildBoostagram\(c, run, as\);/.test(engine), true);
  check('a second counts under the choice before it and the one after it',
    /const heard = saysLess\(name, wasHeard\);\s*wasHeard = name;/.test(engine)
      && /anonymous: heard !== 'name',\s*none: heard === 'none',/.test(engine), true);
  check('None: no name and no key, not even the site\'s name',
    /function senderFields\(as: StreamName\)[^{]*\{[^}]*\} \{\s*if \(as === 'none'\) return \{\};/.test(engine), true);
  check('…and a payment without a name gets no public record that its key would sign, and None gets none at all',
    [engine.match(/^(?!function).*\bnoteRecord\(c, run, results, boostagram, as\);/gm)?.length, engine.match(/^(?!function).*\bnoteRecord\(/gm)?.length,
      /\nfunction recordFor\([^\n]*\n {2}const by = recordBy\(\);\n {2}if \(!by \|\| !run\.heard \|\| as === 'none'\) return null;/.test(engine), /if \(self \? run\.heard\.by !== by \|\| as !== 'name' : /.test(engine),
      /\nfunction noteRecord\([\s\S]*?const record = recordFor\(c, run, as\);[\s\S]*?if \(!record \|\| !run\.heard \|\| msat <= 0\) return;[\s\S]*?keepQuietRecord\(/.test(engine)].join(), '1,1,true,true,true');
  // Which seconds a record may name: the choice before and after each, and the switch.
  check('…nor does time that was not heard under the name: the clock of `markHeard` starts again',
    /const by = recordBy\(\);\s*if \(by !== heardBy\) \{ heardBy = by; openAtMs = by \? now : Infinity; \}/.test(engine), true);
  // "Streamed so far", the meter and the public record count what arrived, and the list is paid by a press alone.
  // Behaviour: `e2e:heldsats` 21 to 24.
  const press = /\nexport function tryMissedAgain\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? '';
  check('three places count the sats that arrived', [/const paid = paidSats\(results\);\s*sessionSentSats \+= paid;\s*batchSentSats \+= paid;/.test(engine), /storage\.streamed\.add\(npub, \{\s*ts: Date\.now\(\),\s*sats: paid,/.test(engine), /const msat = paidSats\(results\) \* 1000;/.test(engine)].join(), 'true,true,true');
  check('the list leaves the disk before the first payment, and in one place', [press.indexOf('streamMissed.take(') > 0 && press.indexOf('streamMissed.take(') < press.indexOf('payMissed('), engine.match(/streamMissed\.take\(/g)?.length, engine.match(/payMissed\(/g)?.length, engine.match(/tryMissedAgain\(/g)?.length].join(), 'true,1,2,1');
  check('the choice is streaming\'s own, never the boost modal\'s',
    /const streamingName = \(\): StreamName => storage\.streamName\.get\(\);/.test(engine)
      && /function streamingIsAnonymous\(\): boolean \{\s*return streamingName\(\) !== 'name';\s*\}/.test(engine), true);
  // Three refusals, none of which repeats another: "Don't post", boost "Anonymous", and
  // streaming "Anonymous".
  check('a record asks both choices: all three terms stay',
    /function streamingMayPublish\(\): boolean \{\s*return storage\.shareNostr\.get\(\) && storage\.shareNostrAs\.get\(\) !== 'site' && !streamingIsAnonymous\(\);\s*\}/.test(engine), true);
  // A summary waits up to 30 s and its ids go out one by one, so the choice is asked again
  // before each, and once more right before the signature: "Don't post" pressed meanwhile stops
  // the rest.
  const summaries = readFileSync(new URL('../lib/nostr/value-playback.ts', import.meta.url), 'utf8');
  check('a queued summary asks the choice again before each id goes out', [
    /queueSummaryUpdate\(\{[^;]*mayPublish: streamingMayPublish,\s*\}\);/.test(engine),
    /for \(const \[id, meta\] of batch\.ids\) \{\s*if \(!batch\.mayPublish\(\)\) break;/.test(summaries),
    /if \(signal\?\.aborted \|\| !args\.mayPublish\(\)\) return;(\s*\/\/.*)*\s*const note = await signAndPublish\(/.test(summaries),
  ].join(), 'true,true,true');
  // The payment says `nostr: false` with "Don't post" for boosts and with "None" here, and leaves
  // the field out else. A public record (alpha) beside it changes nothing: a bot that posts
  // automatic boosts reads this word. Behaviour: `e2e:nostrchoice`, `e2e:streamname`, `e2e:streamrecord`.
  check('a streamed payment says "Don\'t post" or "None", and never that posting is wanted',
    /\n    nostr: as === 'none' \|\| !storage\.shareNostr\.get\(\) \? false : undefined,\n/.test(/\nfunction buildBoostagram\([\s\S]*?\n\}\n/.exec(engine)?.[0] ?? ''), true);
  // A start that a LINK made is no press: a press lets out the waiting sats of every item.
  check('a start by a link or by a refresh is not a press',
    /pressed = s\.isPlaying && !s\.autoResumeKey && s\.linkStarts === prev\.linkStarts;/.test(engine), true);
  // One less on each page than before: the payee of a live show came with a second start of it.
  // `settleStream` sets the payee alone now, and the check after these keeps that no start.
  for (const [page, starts] of [['app/stream/[naddr]/page.tsx', 2], ['app/live/[npub]/page.tsx', 1]]) {
    const src = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
    check(`${page}: each start is the link's`, [src.match(/\bplayFromLink\(/g)?.length ?? 0, /\bs\.play\b|[^\w.]play\(/.test(src)].join(), `${starts},false`);
  }
  const settle = readFileSync(new URL('../lib/nostr/settle-stream.ts', import.meta.url), 'utf8');
  const setPayee = /\n  settleCurrentStream: \(\{[\s\S]*?\n    \}\),\n/.exec(readFileSync(new URL('../lib/store.ts', import.meta.url), 'utf8'))?.[0] ?? '';
  check('the payee of a live show that plays is no start: it sets the item, and nothing of the player', [
    /return \{ current: \{ \.\.\.s\.current, episode: \{ \.\.\.s\.current\.episode, value, liveValueState \} \} \};/.test(setPayee),
    /isPlaying|linkStarts|autoResumeKey|started\(/.test(setPayee),
    /\.settleCurrentStream\(/.test(settle), /[pP]lay(FromLink)?\(|setState/.test(settle),
  ].join(), 'true,false,true,false');
  check('the ?t= link too', /else useApp\.getState\(\)\.playFromLink\(ep, pod, startSec\);/.test(readFileSync(new URL('../components/home-page.tsx', import.meta.url), 'utf8')), true);
}

if (failures > 0) {
  console.error(
    `\n${failures} check(s) FAILED — THE STREAMING MATH CHANGED.\n\n` +
      'This code spends money on a timer with no confirmation step. A wrong\n' +
      'number here either drains a wallet far faster than the user chose, or\n' +
      'pays nothing while the meter claims otherwise — neither throws, and\n' +
      'neither shows up in typecheck, lint or the build.\n\n' +
      'Do not update the vectors to match. Fix the code, or if the change is\n' +
      'genuinely intended, change it deliberately and rewrite the affected\n' +
      'expectation with a comment saying why.\n' +
      'See the header of lib/v4v/stream-ledger.ts.',
  );
  process.exitCode = 1;
} else {
  console.log('\nAll streaming-ledger checks passed.');
}
