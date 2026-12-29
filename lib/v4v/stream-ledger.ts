// Accrual math for streaming sats — the arithmetic half of the streaming
// payment loop, split out of streaming.ts so it can be imported from plain Node.
//
// Deliberately carries NO `'use client'` directive and NO imports at all — same
// reasoning as lib/v4v/spark-derive.ts. streaming.ts touches the zustand store,
// the wallet rails and `window`, so `node --experimental-strip-types` can't load
// it; keeping the arithmetic here means `npm run check:stream` pins the REAL
// production code rather than a copy of it. A copy passes green while the
// shipping numbers drift, which is the exact failure being guarded.
//
// Why this file gets a check script at all: every other payment in this app is
// a button the user pressed with an amount they typed. Streaming spends money on
// a timer, unattended, with no confirmation step. An off-by-60 here doesn't throw
// — it silently drains a wallet, or silently pays nothing, and both look like
// "working" from the outside.

/**
 * The bucket every sat lands in when no `<podcast:valueTimeSplit>` is
 * redirecting it — i.e. the show's own value block. Empty string so it can't
 * collide with a track key.
 */
export const HOST_BUCKET = '';

/**
 * Which amounts stream: per minute, per track, both, or neither. One value and not two flags,
 * so the pair is written in one step and a stored `'rate'` or `'track'` keeps its meaning.
 */
export type StreamMode = 'rate' | 'track' | 'both' | 'none';

export function modeParts(mode: StreamMode): { perMinute: boolean; perTrack: boolean } {
  return { perMinute: mode === 'rate' || mode === 'both', perTrack: mode === 'track' || mode === 'both' };
}

export function modeOf(perMinute: boolean, perTrack: boolean): StreamMode {
  return perMinute ? (perTrack ? 'both' : 'rate') : perTrack ? 'track' : 'none';
}

/** What is on the disk. Absent = no opinion (null). Any other text is per minute, the way it
 *  was before the key existed. */
export function readStreamMode(raw: string | null): StreamMode | null {
  if (raw === null) return null;
  return raw === 'track' || raw === 'both' || raw === 'none' ? raw : 'rate';
}

/**
 * The song that an album's or a playlist's item IS, in `creditedRun`, `creditedAt` and
 * `timed`. Its sats are in `HOST_BUCKET` like the show's own, and that key is empty text,
 * which reads as "nothing" in all three.
 */
export const ITEM_SONG = 'item';

/**
 * Where one tick's sats go, as fractions of the tick. Supplied by the caller
 * because *which* recipient is owed is a Podcasting 2.0 question (which
 * valueTimeSplit covers the current position, and its `remotePercentage`), not
 * an arithmetic one.
 */
export interface StreamAllocation {
  bucket: string;
  /** Share of the tick, 0–1. */
  fraction: number;
}

/** Unsent accrual for one item. Serialized into `bmb:stream_pending`. */
export interface StreamLedger {
  /** Item this accrual belongs to (see streamKey). */
  key: string;
  /**
   * Unsent balance per recipient target, in MILLIsats — see accrue().
   *
   * Keyed rather than a single number because a music show redirects payment
   * to a different artist every few minutes, while settlement is batched every
   * ten. A batch routinely spans three tracks, so one balance would have to be
   * paid to whichever artist happened to be playing when the timer fired —
   * wrong for the other two, and biased the same way every time.
   */
  buckets: Record<string, number>;
  /**
   * How much of each bucket was heard while the listener streamed as ANONYMOUS, in msat.
   * A part of `buckets`, never on top of it.
   *
   * The choice of the moment a payment goes out is not enough: the sats of the last ten
   * minutes, or of a pause since yesterday, were heard under the choice of THEN. A payment
   * that holds one such msat carries no name (`SettleRun.anonMsat`), and that part leaves
   * first, so the payment after it is free to.
   */
  anonMsat: Record<string, number>;
  /**
   * How much of `anonMsat` was heard under NONE, in msat (Chad, 2026-12-29: "lightning only
   * like boosts"). A payment with one such msat has no name at all and says `nostr: false`.
   *
   * A part of `anonMsat` and never beside it, so a build that does not know this field sends
   * these sats as Anonymous, and never with the name.
   */
  noneMsat: Record<string, number>;
  /** Wall-clock ms at the last accrue() call. */
  lastTickMs: number;
  /** Playback position (seconds) at the last accrue() call. */
  lastPositionSec: number;
  /** Wall-clock ms of the last settle, or of ledger creation. */
  lastSettleMs: number;
  /**
   * Per-track mode: the bucket already paid for the run currently in progress,
   * cleared by the engine as soon as a different target becomes current.
   *
   * **On the LEDGER, not the context, because the money is on the ledger.** The
   * context is rebuilt on every reload, Fast Refresh and item change while the
   * balance is restored from `bmb:stream_pending` — so a guard living there
   * meant a refresh mid-song wiped "already paid" and charged the same track
   * again thirty seconds later. Reported as an accrual that emptied on settle
   * and then climbed straight back.
   *
   * Exact rather than time-based: a reload two minutes into a five-minute song
   * is still the same run, and any time window short enough to allow a genuine
   * replay is short enough to let that through.
   */
  creditedRun?: string;
  /**
   * Per-track mode: when each bucket was last credited, across runs.
   *
   * Does the job `creditedRun` can't — a *slow* socket flap (A→B→A over more
   * than the minimum-play window) ends the run legitimately and would otherwise
   * pay the same song twice. Persisted for the same reason as `creditedRun`.
   */
  creditedAt?: Record<string, number>;
  /**
   * What the MINUTE amount has counted for each target since its last fixed amount, msat. A
   * part of `buckets` when it was counted, and still here when it was paid since.
   *
   * It is what keeps one moment from being paid two ways: the fixed amount for a song is
   * this much smaller (`creditFixed`), and with both amounts on a song never counts more
   * minutes than its fixed amount (`streamTick`). On the ledger for the reason that
   * `creditedRun` is: a reload in the first 30 seconds must not forget it.
   */
  timed?: Record<string, number>;
  /**
   * Playback time (ms) that advanced but hasn't been billed yet — see accrue().
   *
   * Position arrives as a floored whole second pushed from `timeupdate`, while
   * the engine ticks on its own 1 Hz timer. The two drift, so a tick sometimes
   * spans two position steps and sometimes none. Without this field the
   * `min(wall, position)` rule discards the surplus from the double step and
   * bills nothing for the empty one — a permanent, one-directional
   * under-payment that never self-corrects.
   */
  posCarryMs: number;
  /**
   * The payout clock: playback time (ms) accrued since the last paying settle.
   *
   * **Playback time, deliberately, because that is what the money is measured
   * in.** The settle used to fire on wall clock while `accrue` charged
   * `min(wall delta, position delta)`, so every second the audio did not advance
   * through — a stall, a re-source, a `timeupdate` gap wider than the carry —
   * was a second the timer counted and the ledger did not. The batch then paid
   * whatever fraction of ten minutes had genuinely played, which is why a
   * 10 sats/min rate settled 97 rather than 100.
   *
   * Advanced by `accrue` in BOTH units — including at `ratePerMin: 0`, which is
   * how per-track mode ticks — and consumed one interval at a time by
   * `settleBatch`, never by `settlePlan`. Subtracting rather than zeroing is
   * what keeps payouts on exact interval boundaries instead of drifting into a
   * 99/101 alternation.
   */
  billedMs: number;
}

/**
 * How much LISTENING accumulates between payouts — playback time, not wall time.
 *
 * The two are different clocks and running the payout on the wrong one is what
 * made a 10 sats/min rate pay 97. `accrue` charges `min(wall delta, position
 * delta)`, so a buffer stall, an HLS re-source or a hidden-tab gap accrues
 * nothing; a wall-clock timer counted those seconds anyway and settled whatever
 * fraction of ten minutes the audio had actually advanced through. Measured
 * against the shipping module: an 18-second stall in the window settled 97.
 *
 * Counting the same thing the money counts makes a full window exactly
 * `ratePerMin x 10`, and a stalling or paused session simply takes longer to
 * reach the mark instead of paying short. `StreamLedger.billedMs` is the clock;
 * `settleBatch` consumes one interval of it per paying batch.
 */
export const STREAM_SETTLE_INTERVAL_MS = 600_000; // 10 minutes of playback

/**
 * Floor for a payment run. Below this the batch is carried, not sent.
 *
 * Two reasons, and the second is the hard one. A 3-sat payment costs the same
 * routing fee as a 300-sat payment, so dust settlements burn most of what they
 * move. And `splitSats` guarantees every weighted recipient at least 1 sat by
 * pulling from the largest allocation — so a batch smaller than the recipient
 * count doesn't just round badly, it starves legs outright. The engine raises
 * this floor to the recipient count when a value block has more than this many
 * recipients.
 */
export const STREAM_MIN_SETTLE_SATS = 10;

/**
 * Upper bound on a single tick's elapsed time. Generous on purpose: it is a
 * sanity rail against a clock jump (NTP correction, timezone/DST write, a
 * suspended-then-resumed process reporting a wild delta), NOT the mechanism
 * that stops sleep from being billed — see accrue() for that.
 */
export const STREAM_MAX_TICK_MS = 300_000; // 5 minutes

/** A pending accrual older than this is dropped rather than paid. */
export const STREAM_PENDING_MAX_AGE_MS = 86_400_000; // 24 hours

/**
 * The rate a user gets when they flip streaming on without ever having typed a
 * number. It exists because the control is a switch, not a form: "on" has to
 * mean something immediately.
 *
 * Pinned here rather than left inline in the UI because it is a number the user
 * never chose and never saw before money started moving — 10 sats/min is
 * 600 sats an hour, which is roughly what people actually stream. Changing it
 * silently changes what "on" costs everyone who never touched the field.
 */
export const DEFAULT_STREAM_RATE_PER_MIN = 10;

/**
 * Upper bound on a streaming rate, in sats per minute. A guard rail, not a
 * product limit: the rate is multiplied by elapsed time and paid on a timer
 * with no confirmation, so an implausible stored value has to be treated as
 * corruption rather than as an instruction. Anyone who wants to send more than
 * this in a minute wants the boost button, which asks first.
 *
 * Lives here beside the other money bounds so `check:stream` freezes it —
 * it used to sit in lib/storage.ts, outside anything that pins it.
 */
export const STREAM_RATE_MAX_PER_MIN = 10_000;

/**
 * The per-track amount a user gets when they switch the unit to "track" without
 * ever having typed a number — the `DEFAULT_STREAM_RATE_PER_MIN` of that mode,
 * and pinned for the same reason: money moves on a number the user never chose.
 *
 * 100 sats is roughly what one track earned under the default rate, so flipping
 * the unit doesn't silently change the order of magnitude of a session. It is a
 * starting point, not a recommendation — the whole point of per-track is that
 * the listener picks what a song is worth to them.
 */
export const DEFAULT_STREAM_AMOUNT_PER_TRACK = 100;

/**
 * Upper bound on a per-track amount, in sats. Same argument as
 * `STREAM_RATE_MAX_PER_MIN`: corruption protection, not a product limit, because
 * this number is paid on a track change with no confirmation step.
 *
 * Deliberately generous relative to the rate ceiling rather than tighter — at
 * 10,000 sats/min a four-minute track already clears 40,000, so a per-track
 * ceiling below that would reject amounts the rate path permits for the same
 * song. Anyone wanting to send more than this to one artist wants the boost
 * button, which asks first.
 */
export const STREAM_AMOUNT_MAX_SATS = 100_000;

/**
 * Lower bound on a per-track amount, in sats — a PRODUCT limit, unlike the
 * ceiling above. A per-track credit is split across the block's recipients and
 * each leg pays a routing fee, so a few sats per track mostly funds the network
 * rather than the artist. 100 matches the default, so nobody lands under it
 * without typing a smaller number first. A stored amount below it (written
 * before this floor existed) is raised to it, never dropped: dropping would
 * fall through to the GLOBAL amount, a number the user never set for that show.
 */
export const STREAM_AMOUNT_MIN_SATS = 100;

/**
 * How long a target must be the current one before it earns a per-track credit.
 *
 * A live show's payment target changes for things that are not songs — the host
 * shares a photo, puts a phone number on screen, flips to a promo — and each is
 * its own block. Those SHOULD earn: they are the show, and the host is who the
 * listener chose. What must not earn is a target nobody actually spent any time
 * on. Two photos landed 16 seconds apart on a real broadcast and fired two full
 * payments; this is the line between "the host moved on" and "the host flicked
 * past".
 *
 * Thirty seconds is short enough that nothing real misses out and long enough
 * that paging through images costs nothing. It is a floor on ATTENTION, not a
 * spending cap: a block that clears it earns the full amount however long it
 * then runs, which is the whole point of the mode.
 *
 * **Deliberately NOT a filter on Split Kit's block `type`.** Refusing
 * `chapter`/`podcast` blocks was built and then removed: it would have cut a
 * show's own segments out of a mode whose amount the listener chose for the
 * show. The kind is still carried for diagnostics (`bmbLive().target.blockType`)
 * — it just doesn't gate payment.
 */
export const STREAM_TRACK_MIN_PLAY_MS = 30_000;

/**
 * One uninterrupted run of a payment target, per-track mode. `playedMs` is time
 * PLAYED on it: a pause stops the count and does not reset it.
 */
export interface TrackRun {
  bucket: string;
  playedMs: number;
  credited: boolean;
  /** Some of `playedMs` was heard as Anonymous. The run earns ONE fixed sum, so all of it is. */
  anonymous?: boolean;
  /** The same for None, which is Anonymous too. */
  none?: boolean;
}

/**
 * Add one tick to the current run, or start a new run at 0 when the target
 * changed (the tick that saw the change belongs to neither run).
 *
 * `elapsedMs` is what `accrue` counted for the same tick: the rise of
 * `billedMs`, so `min(wall clock, position)` and 0 while paused. The run used to
 * be a wall-clock start time, and a pause then counted as listening: three
 * seconds of a song, a minute of pause, and the first tick after ▶ owed the full
 * per-track amount.
 */
export function advanceTrackRun(run: TrackRun | undefined, bucket: string, elapsedMs: number, anonymous: boolean, none = false): TrackRun {
  if (run?.bucket !== bucket) return { bucket, playedMs: 0, credited: false };
  if (elapsedMs <= 0) return run;
  return { ...run, playedMs: run.playedMs + elapsedMs, ...(anonymous || none ? { anonymous: true } : {}), ...(none ? { none } : {}) };
}

/**
 * How long a bucket is immune from a SECOND per-track credit.
 *
 * Distinct from the minimum above, and both are needed. The minimum stops a
 * target that never really settled; this stops one that settled twice. The live
 * target can oscillate without the music changing — a dropped socket hands
 * ownership back to the RSS poller and the reconnect hands it back again — and
 * a flap slower than the minimum would otherwise re-credit the same song.
 */
export const STREAM_TRACK_CREDIT_DEBOUNCE_MS = 60_000;


/**
 * Ceiling on the unbilled position surplus a ledger may carry.
 *
 * Two seconds is comfortably more than the sub-second phase drift this is meant
 * to absorb, and small enough that the one case where the carry changes an
 * outcome — a ledger holding a carry that then sleeps — is bounded at a third
 * of a sat. Bigger would start to look like the "wall clock alone bills sleep"
 * failure that `min(wall, position)` exists to prevent.
 */
export const STREAM_POS_CARRY_MAX_MS = 2_000;

/**
 * How far a position delta may exceed its wall-clock delta before it's read as
 * a seek rather than drift. Anything at or beyond this discards the carry: a
 * jump is not drift, and letting a forward seek fund later idle ticks would
 * reintroduce exactly what the min() rule prevents.
 */
export const STREAM_SEEK_TOLERANCE_MS = 2_000;

export function createLedger(key: string, nowMs: number): StreamLedger {
  return {
    key,
    buckets: {},
    anonMsat: {},
    noneMsat: {},
    lastTickMs: nowMs,
    lastPositionSec: 0,
    lastSettleMs: nowMs,
    posCarryMs: 0,
    billedMs: 0,
  };
}

/**
 * Spread one tick's millisats over the allocation.
 *
 * **Conservation is the rule: every accrued msat lands in exactly one bucket.**
 * An allocation that doesn't add up is a bug in the caller's split handling,
 * and the tempting response — drop the shortfall — makes the meter lie about
 * what the listener is being charged. The remainder goes to the host instead,
 * which is also the correct Podcasting 2.0 default: a valueTimeSplit
 * *redirects* part of the show's value, so anything not redirected is simply
 * still the show's.
 */
function distribute(
  buckets: Record<string, number>,
  msat: number,
  allocation: StreamAllocation[],
): Record<string, number> {
  const next = { ...buckets };
  const add = (bucket: string, amount: number) => {
    if (amount > 0) next[bucket] = (next[bucket] ?? 0) + amount;
  };
  const usable = allocation.filter((a) => Number.isFinite(a.fraction) && a.fraction > 0);
  const total = usable.reduce((s, a) => s + a.fraction, 0);
  if (total <= 0) {
    add(HOST_BUCKET, msat);
    return next;
  }
  // Over-allocation can only be a caller bug; scaling keeps the tick's total
  // honest rather than charging more than the rate promised.
  const scale = total > 1 ? 1 / total : 1;
  for (const a of usable) add(a.bucket, msat * a.fraction * scale);
  if (total < 1) add(HOST_BUCKET, msat * (1 - total));
  return next;
}

/**
 * Advance the ledger by however much listening happened since the last call.
 *
 * **Elapsed time is `min(wall-clock delta, playback-position delta)`.** Neither
 * signal is usable alone:
 *
 * - **Wall clock alone bills sleep and stalls.** A laptop that suspends for six
 *   hours with the tab open wakes owing six hours of sats; a stalled buffer
 *   bills silence.
 * - **Position alone bills seeking.** Dragging the scrubber forward ten minutes
 *   would charge for ten minutes nobody heard.
 *
 * Taking the smaller charges only for time that BOTH advanced through and
 * played — which is also why the tick cap can be loose. This is specifically
 * what makes backgrounded mobile listening correct: iOS suspends timers while
 * the audio keeps playing, so a tick may cover minutes rather than the nominal
 * second, and both signals agree that those minutes were genuinely listened to.
 * Counting ticks instead of measuring them would under-pay such a session by up
 * to 60×.
 *
 * Accrues in millisats, **unrounded**, so a sub-sat-per-tick rate isn't
 * distorted 3,600 times an hour; only whole sats ever leave (see settlePlan).
 * Rounding each tick looks tidier and is wrong in a way that compounds: at
 * 1 Hz it biases every tick in the same direction — up to 0.5 msat each, so
 * ~1.8 sats an hour, ~3% at a 1 sat/min rate — and it always errs against
 * whichever side the rate happens to round toward. Keeping the fraction means
 * the error is bounded by the sat the ledger is carrying anyway.
 *
 * **The surplus from a double position step is carried, not discarded**
 * (`posCarryMs`). Position is a floored whole second pushed by `timeupdate`;
 * the engine ticks on its own 1 Hz timer. The two drift, so a tick occasionally
 * spans two position steps and the next spans none. Taking `min()` per tick
 * clips the double and bills nothing for the empty one, and because `min()`
 * only ever clips upward, the error never cancels — it is a permanent
 * one-directional under-payment (0.1–2.5% depending on how jittery `timeupdate`
 * delivery is). Carrying the surplus lets the empty tick spend what the double
 * tick genuinely observed.
 *
 * **The carry can never make a tick bill more than its own wall clock** — the
 * `min(wallMs, …)` clip is applied after the carry is added, which is what
 * keeps every rule above intact. It is discarded outright on a seek, a pause, a
 * non-finite position, or a delta past the tick cap: a jump is not drift, and a
 * forward seek funding later idle ticks would reintroduce the exact failure the
 * min() rule exists to prevent.
 *
 * **The same elapsed time advances `billedMs`, the payout clock**, and it does
 * so whether or not a rate is being charged — per-track mode ticks this with
 * `ratePerMin: 0`. Settling on played time rather than wall time is what makes
 * a full window exactly `ratePerMin x STREAM_SETTLE_INTERVAL_MS`; see that
 * constant for what the wall-clock version cost.
 *
 * Always returns a ledger stamped with the current tick, even when nothing
 * accrued — a paused stretch must not become a giant delta the moment playback
 * resumes.
 */
export function accrue(
  ledger: StreamLedger,
  args: {
    nowMs: number;
    positionSec: number;
    playing: boolean;
    ratePerMin: number;
    /** Where this tick's sats go. Omitted = all to the host's value block. */
    allocation?: StreamAllocation[];
    /** This tick was heard as Anonymous — see `anonMsat`. */
    anonymous: boolean;
    /** ...and under None — see `noneMsat`. */
    none?: boolean;
    /** What plays, for `timed`, and the most that its minutes may come to, msat. */
    counted?: { target: string; maxMsat: number };
  },
): StreamLedger {
  const { nowMs, positionSec, playing, ratePerMin, allocation, anonymous, none, counted } = args;
  const finite = Number.isFinite(positionSec);
  const pos = finite ? positionSec : ledger.lastPositionSec;
  const wallMs = nowMs - ledger.lastTickMs;
  const posMs = (pos - ledger.lastPositionSec) * 1000;

  // A seek (either direction), a non-finite position, or a delta past the tick
  // cap invalidates the carry. Only sub-second drift is drift.
  const seeked =
    !finite
    || posMs < 0
    || posMs - wallMs > STREAM_SEEK_TOLERANCE_MS
    || posMs > STREAM_MAX_TICK_MS;
  const carryIn = seeked || !playing ? 0 : ledger.posCarryMs;

  // Every non-accruing exit clears the carry: it represents playback time, and
  // a pause or a stall means there wasn't any.
  const stamped: StreamLedger = {
    ...ledger,
    lastTickMs: nowMs,
    lastPositionSec: pos,
    posCarryMs: 0,
  };
  if (!playing || !finite) return stamped;

  // The carry is added BEFORE the wall clip, never after — that ordering is
  // what guarantees a tick can't bill more time than actually passed.
  const elapsedMs = Math.min(Math.max(0, Math.min(wallMs, posMs + carryIn)), STREAM_MAX_TICK_MS);
  // A seek zeroes the carry on the way OUT as well as on the way in. Zeroing
  // only `carryIn` still banks the seek's own excess — a 10-minute scrub would
  // leave a full carry behind for the next idle ticks to spend, which is the
  // precise failure min(wall, position) exists to prevent.
  const posCarryMs = seeked
    ? 0
    : Math.min(Math.max(0, carryIn + posMs - elapsedMs), STREAM_POS_CARRY_MAX_MS);
  if (elapsedMs <= 0) return { ...stamped, posCarryMs };

  // The payout clock advances on time PLAYED, and it advances in both units —
  // the rate check below gates only the money. Per-track mode ticks this
  // function with `ratePerMin: 0`, so a clock gated on the rate would never
  // reach an interval settle at all: a show sitting on one long track would
  // wait for a boundary that never comes.
  const billedMs = ledger.billedMs + elapsedMs;
  // Rate 0 still clears the carry (it is `stamped`'s 0 that survives here, not
  // the one computed above). The carry corrects a per-minute under-payment, and
  // there is no per-minute payment to correct in track mode — banking it there
  // would hand a unit switch a free head start.
  if (!(ratePerMin > 0)) return { ...stamped, billedMs };

  const before = counted ? ledger.timed?.[counted.target] ?? 0 : 0;
  const msat = Math.min((elapsedMs / 60_000) * ratePerMin * 1000, counted ? Math.max(0, counted.maxMsat - before) : Infinity);
  return {
    ...stamped, posCarryMs, billedMs, ...earn(ledger, msat, allocation, anonymous, none),
    ...(counted && msat > 0 ? { timed: { ...ledger.timed, [counted.target]: before + msat } } : {}),
  };
}

/** Add `msat` to the buckets, and what hides it on the very same allocation. */
function earn(
  ledger: StreamLedger,
  msat: number,
  allocation: StreamAllocation[] = [{ bucket: HOST_BUCKET, fraction: 1 }],
  anonymous: boolean,
  none = false,
): Pick<StreamLedger, 'buckets' | 'anonMsat' | 'noneMsat'> {
  return {
    buckets: distribute(ledger.buckets, msat, allocation),
    anonMsat: anonymous || none ? distribute(ledger.anonMsat, msat, allocation) : ledger.anonMsat,
    noneMsat: none ? distribute(ledger.noneMsat, msat, allocation) : ledger.noneMsat,
  };
}

/**
 * Credit a FIXED sum, independent of elapsed time — the per-track payment mode.
 *
 * The rate path pays `rate × time`, so a six-minute song earns three times what
 * a two-minute one does for the same attention. Per-track mode pays the same
 * amount for either, which is how a listener actually thinks about what a song
 * is worth. This is a different payment *policy*, not a different payment path:
 * the sum lands in the ordinary per-bucket ledger and settles through the same
 * `settleBatch`, boundary edge and boostagram as everything else.
 *
 * It shares `distribute` with `accrue` deliberately, so a block with a
 * `remotePercentage` below 100 splits the fixed amount between track and host
 * on exactly the same rule — and the conservation guarantee (every msat lands
 * in exactly one bucket, shortfall to the host) holds identically.
 *
 * **Time bookkeeping is NOT touched here.** The engine still runs `accrue` with
 * `ratePerMin: 0` on every tick in this mode, which stamps `lastTickMs` /
 * `lastPositionSec` and clears the carry without accruing. Skipping that would
 * leave the clock fields stale, and switching the unit back to per-minute
 * mid-show would then bill one enormous catch-up tick.
 *
 * A non-finite or non-positive `msat` returns the ledger untouched rather than
 * poisoning a bucket with NaN — a bucket that can never be settled or cleared.
 *
 * **The fixed amount REPLACES the minutes that this target already counted** (`timed`), so
 * the song costs `msat` and not `msat` plus its first 30 seconds. Those minutes stay where
 * they are, paid or not, and only the rest is added.
 */
export function creditFixed(
  ledger: StreamLedger,
  args: {
    msat: number;
    /** Where the fixed sum goes. Omitted = all to the host's value block. */
    allocation?: StreamAllocation[];
    /** The track bucket being paid. Recorded on the ledger so the guards
     *  against paying it twice survive a reload — see `creditedRun`. */
    bucket?: string;
    nowMs?: number;
    /** The run was heard as Anonymous, all of it or a part — see `TrackRun.anonymous`. */
    anonymous: boolean;
    /** ...or under None. */
    none?: boolean;
  },
): StreamLedger {
  const { msat, allocation, bucket, nowMs, anonymous, none } = args;
  if (!Number.isFinite(msat) || msat <= 0) return ledger;
  const { [bucket ?? '']: minutes = 0, ...timed } = ledger.timed ?? {};
  const next: StreamLedger = { ...ledger, ...earn(ledger, Math.max(0, msat - minutes), allocation, anonymous, none) };
  if (minutes) next.timed = timed;
  if (bucket && typeof nowMs === 'number' && Number.isFinite(nowMs)) {
    next.creditedRun = bucket;
    next.creditedAt = { ...ledger.creditedAt, [bucket]: nowMs };
  }
  return next;
}

/**
 * Is there anything in this ledger that a reload must not forget? The sats, and with none of
 * them left also what a song has paid already: its fixed amount (`creditedRun`, `creditedAt`)
 * or its minutes (`timed`), which are paid again without the mark.
 */
export function worthSaving(l: StreamLedger): boolean {
  const any = (o: Record<string, number> = {}) => Object.values(o).some((n) => n > 0);
  return any(l.buckets) || l.billedMs > 0 || !!l.creditedRun || any(l.creditedAt) || any(l.timed);
}

/** All that waits in the buckets of this allocation now counts as heard as Anonymous, or under
 *  None. A bucket with a share of 0 has nothing of it: a song at 100 % must not hide the talk
 *  before it. The same ledger comes back when it does already: the caller writes a new one to
 *  the disk. */
export function hideWaiting(ledger: StreamLedger, allocation: StreamAllocation[], none = false): StreamLedger {
  const as = none ? ledger.noneMsat : ledger.anonMsat;
  const shown = allocation.filter(({ bucket, fraction }) => fraction > 0 && ledger.buckets[bucket] > 0 && as[bucket] !== ledger.buckets[bucket]);
  if (!shown.length) return ledger;
  const all = Object.fromEntries(shown.map(({ bucket }) => [bucket, ledger.buckets[bucket]]));
  return { ...ledger, anonMsat: { ...ledger.anonMsat, ...all }, ...(none ? { noneMsat: { ...ledger.noneMsat, ...all } } : {}) };
}

/**
 * Forget the credited-run marker once a different target is current.
 *
 * Called every tick with whatever is playing now. Returns the ledger UNTOUCHED
 * when there is nothing to clear, so it can't churn object identity 60 times a
 * minute — the ledger is persisted to localStorage on a schedule and compared
 * by the UI's change signature.
 */
export function clearCreditedRun(ledger: StreamLedger, currentBucket: string | null): StreamLedger {
  if (!ledger.creditedRun || ledger.creditedRun === currentBucket) return ledger;
  const next = { ...ledger };
  delete next.creditedRun;
  return next;
}

/**
 * Has the fixed amount for this target been counted, so that nothing more is due for it now?
 *
 * The run that earned it, or one that starts again within the debounce. An album's own song
 * has no end but the end of the item, so for that one it stays true as long as the ledger does.
 */
function paidFixed(ledger: StreamLedger, target: string, nowMs: number): boolean {
  const at = ledger.creditedAt?.[target];
  return ledger.creditedRun === target
    || (at !== undefined && (target === ITEM_SONG || nowMs - at < STREAM_TRACK_CREDIT_DEBOUNCE_MS));
}

/**
 * One second of listening, counted ONE way. The whole policy of the amounts is here, pure, so
 * `check:stream` can play a show against it; the engine only says what plays.
 *
 * - **Per minute only:** every second counts by the clock.
 * - **Per track only:** every redirect earns the fixed amount, once per run, after
 *   `STREAM_TRACK_MIN_PLAY_MS` of play. A host's own segment is one too. The show itself earns
 *   nothing, and an album has no redirect.
 * - **Both** (Chad, 2026-12-29: "Yes both and not the selector"): a target that the code can
 *   PROVE is a song (`isProvenSong`, lib/util.ts) earns the fixed amount, an album's or a
 *   playlist's own item too. All else counts by the clock. Until a song has played its 30
 *   seconds it counts by the clock as well, and never more than its fixed amount; then the
 *   fixed amount takes the place of those minutes (`creditFixed`) and its clock stops. So a
 *   song costs its fixed amount, and one that is left early costs its minutes.
 *
 * A target that has earned its fixed amount counts no minutes in ANY mode, so a change of the
 * amounts in the middle of a song does not pay the rest of it a second way.
 *
 * `known: false` = a song window is open here, or a live show is on, and nobody has said yet
 * what it pays. That is no answer, so it does not end a run: a reload in the middle of a song
 * reads the windows a moment later, and forgetting `creditedRun` meanwhile paid it twice.
 *
 * `save` = write the ledger to the disk now. A fixed amount that a reload forgets is counted again.
 */
export function streamTick(
  ledger: StreamLedger,
  run: TrackRun | undefined,
  args: {
    nowMs: number;
    positionSec: number;
    playing: boolean;
    mode: StreamMode;
    ratePerMin: number;
    amountPerTrack: number;
    allocation: StreamAllocation[];
    anonymous: boolean;
    none?: boolean;
    song: boolean;
    known: boolean;
  },
): { ledger: StreamLedger; run: TrackRun | undefined; save: boolean } {
  const { nowMs, positionSec, playing, mode, amountPerTrack, allocation, anonymous, none, song, known } = args;
  const { perMinute, perTrack } = modeParts(mode);
  const redirect = allocationTrackBucket(allocation);
  const target = redirect ?? (song && known ? ITEM_SONG : null);
  /** What earns the fixed amount here. */
  const fixed = perTrack && (perMinute ? song : redirect !== null) ? target : null;

  const before = target !== null || known ? clearCreditedRun(ledger, target) : ledger;
  const paid = target !== null && paidFixed(before, target, nowMs);
  let next = accrue(before, {
    nowMs, positionSec, playing, allocation, anonymous, none,
    ratePerMin: perMinute && !paid ? args.ratePerMin : 0,
    ...(target !== null ? { counted: { target, maxMsat: fixed !== null ? amountPerTrack * 1000 : Infinity } } : {}),
  });
  // Back to the show, or no fixed amount for this: the run is over, and does not go on with
  // its clock if the same target comes back.
  if (fixed === null) return { ledger: next, run: undefined, save: false };
  if (!playing) return { ledger: next, run, save: false };

  const elapsedMs = next.billedMs - before.billedMs;
  const ran = advanceTrackRun(run, fixed, elapsedMs, anonymous, none);
  let save = false;
  // The sum is for the whole song, so a second of it heard as Anonymous hides all of it, also
  // after the credit, while its payment waits for the song to end. The disk has those sats
  // since the credit: without the mark, an app that is killed now leaves them to go out with
  // the name.
  if (anonymous && elapsedMs > 0 && next.creditedRun === fixed) {
    const hidden = hideWaiting(next, allocation, none);
    save = hidden !== next;
    next = hidden;
  }
  if (ran.credited || ran.playedMs < STREAM_TRACK_MIN_PLAY_MS || paidFixed(next, fixed, nowMs)) return { ledger: next, run: ran, save };
  // Through the same allocation a second uses, so a block with remotePercentage below 100
  // splits the fixed sum between track and host on exactly the rate path's rule.
  next = creditFixed(next, { msat: amountPerTrack * 1000, allocation, bucket: fixed, nowMs, anonymous: !!ran.anonymous, none: ran.none });
  return { ledger: next, run: { ...ran, credited: true }, save: true };
}

/**
 * Decide whether to pay now, and for how much.
 *
 * Returns null to keep accruing. On a settle, `nextLedger` has the paid sats
 * REMOVED (the sub-sat remainder is carried, never dropped) and the settle
 * clock reset — the caller must adopt it before awaiting the payment, or a
 * second tick spends the same sats again.
 *
 * `force` (the press on play, a song boundary, an item change) skips the interval wait but NOT the
 * minimum: forcing a 2-sat run across five recipients is strictly worse than
 * carrying it to the next session, which `bmb:stream_pending` exists to allow.
 */
export function settlePlan(
  ledger: StreamLedger,
  args: { bucket: string; nowMs: number; recipientCount: number; force?: boolean },
): { sats: number; nextLedger: StreamLedger } | null {
  const { bucket, nowMs, recipientCount, force = false } = args;
  // The eligibility test reads the HONEST floored amount, never the payable one
  // — a track bucket rounds up, and testing the rounded figure would quietly
  // lift a 9.2-sat bucket over a 10-sat gate that exists because a 3-sat
  // payment costs the same routing fee as a 300-sat one.
  if (accruedSats(ledger, bucket) < bucketFloor(recipientCount)) return null;
  if (!force && ledger.billedMs < STREAM_SETTLE_INTERVAL_MS) return null;
  const sats = payableSats(ledger, bucket);
  // `lastSettleMs` no longer gates anything — `billedMs` does — but it is still
  // stamped: `storage.streamPending` requires the field, and it is the only
  // record of when money last moved for this item.
  return { sats, nextLedger: { ...drain(ledger, bucket, sats), lastSettleMs: nowMs } };
}

/** The dust floor a bucket must clear before it is worth a Lightning payment. */
function bucketFloor(recipientCount: number): number {
  return Math.max(STREAM_MIN_SETTLE_SATS, Math.max(1, recipientCount));
}

/**
 * Whole sats a bucket pays when it settles — and the two bucket kinds get
 * OPPOSITE rules, because they have opposite lifetimes.
 *
 * **The host bucket floors and carries.** It accumulates across the whole
 * episode and is paid again and again, so a sub-sat remainder left behind is
 * genuinely carried and reaches the next batch. This is also what keeps a clean
 * window exact: an ordinary podcast has only this bucket, and ten minutes at
 * 10 sats/min must settle 100, not 101.
 *
 * **A track bucket rounds UP and is drained to nothing.** Its key is the
 * track's guid, a `<podcast:valueTimeSplit>` boundary force-settles it, and the
 * track does not play again — so "carry the remainder" means "drop it at the
 * next item change", which is what it did: six tracks sharing a clean 100 sent
 * 96 and the missing 4 were discarded with the pending ledger. Rounding up
 * hands the artist the whole window instead.
 *
 * **The accepted cost, so nobody quietly reverts it to a floor:** this spends
 * up to 1 sat per track more than the meter accrued — roughly 15 sats over an
 * hour-long music show, unattended. That runs against this area's usual
 * direction and is a deliberate product decision, not an oversight.
 *
 * The epsilon is not decoration on either side. A clean 100-sat window holds
 * 100000.00000000063 msat, so a bare `Math.ceil` returns 101 and destroys the
 * exactness the payout clock exists to give.
 */
function payableSats(ledger: StreamLedger, bucket: string): number {
  const msat = ledger.buckets[bucket] ?? 0;
  if (bucket === HOST_BUCKET) return accruedSats(ledger, bucket);
  return Math.max(0, Math.ceil((msat - FLOOR_EPSILON_MSAT) / 1000));
}

/**
 * Take `sats` out of one bucket.
 *
 * Clamped at 0 because a rounded-up track bucket owes more than it holds, and
 * because the epsilon in `accruedSats` can round the last sat up out of a
 * balance a hair under it. A negative balance is not merely untidy:
 * `storage.streamPending` rejects the WHOLE ledger over one, so it would
 * silently discard every other bucket's real sats too.
 *
 * The key is dropped once spent, so a fifty-track show doesn't persist fifty
 * dead entries for the rest of the episode. The threshold is the flooring
 * epsilon, not zero: an exactly-drained bucket lands a few parts in 10¹³ above
 * it in binary, and `> 0` would keep that float dust — and its key — alive
 * forever.
 *
 * What was heard as Anonymous leaves first (`anonMsat`), and of that what was heard under
 * None (`noneMsat`): one payment without a name clears it. Last out instead, a few of its msat would stay behind every payment and hide the name
 * of a listener who has shown it for hours.
 */
function drain(ledger: StreamLedger, bucket: string, sats: number): StreamLedger {
  const less = (from: Record<string, number>) => {
    const left = Math.max(0, (from[bucket] ?? 0) - sats * 1000);
    const next = { ...from };
    if (left > FLOOR_EPSILON_MSAT) next[bucket] = left;
    else delete next[bucket];
    return next;
  };
  return { ...ledger, buckets: less(ledger.buckets), anonMsat: less(ledger.anonMsat), noneMsat: less(ledger.noneMsat) };
}

/**
 * Which track an allocation is crediting, or null when it's all going to the
 * host — no valueTimeSplit covers this position, or the show has none.
 *
 * Exists so the engine can notice a track BOUNDARY and settle there. Batching
 * straight through one isn't merely a worse label on the payment: a track that
 * straddles the ten-minute mark is paid TWICE — a partial run at the mark, the
 * remainder in a later batch — so on a 111-minute playlist of ~4-minute tracks
 * the window boundaries cost roughly twice the payments they save. Settling at
 * the boundary makes it exactly one payment per track, which is cheaper AND the
 * thing a listener would describe.
 *
 * Forcing here is safe because `settleBatch` still applies the per-bucket floor
 * and returns the ledger UNTOUCHED when nothing clears it — so a boundary that
 * arrives with dust in the bucket is a genuine no-op and doesn't restamp the
 * interval the host bucket is still waiting on.
 *
 * A host-only allocation returns null rather than HOST_BUCKET, so the gap
 * between two tracks reads as "the track ended" — which it did.
 */
export function allocationTrackBucket(allocation: StreamAllocation[]): string | null {
  for (const a of allocation) {
    if (a.bucket !== HOST_BUCKET && a.fraction > 0) return a.bucket;
  }
  return null;
}

/**
 * Stable key for a track across replays.
 *
 * Lives here rather than in streaming.ts because a live target needs the same
 * key and `lib/v4v/live-value.ts` is imported BY streaming.ts — a second copy
 * of the format string is how two callers silently stop agreeing on which
 * bucket a track's sats are in.
 *
 * `fallbackId` is for a target that names no remote item at all: a Split Kit
 * block for a track that isn't in any feed still needs a stable identity, or
 * every push mints a new bucket and strands the last one's accrual. It is used
 * ONLY when there is no remote item, so a real one produces a byte-identical
 * key to before. The `t:` prefix is shared, so `fundedBuckets`' host-first sort
 * and every `bucket !== HOST_BUCKET` test are unaffected.
 */
export function trackBucket(
  // Structural, not `ValueTimeSplit`, so this file keeps its no-imports rule and
  // stays loadable by `node --experimental-strip-types` (see the header).
  split: { remoteItem?: { feedGuid?: string; itemGuid?: string } },
  fallbackId?: string,
): string {
  const feedGuid = split.remoteItem?.feedGuid;
  const itemGuid = split.remoteItem?.itemGuid;
  if (!feedGuid && !itemGuid && fallbackId) return `t:${fallbackId}`;
  return `t:${feedGuid ?? ''}:${itemGuid ?? ''}`;
}

/**
 * Buckets currently holding something, host first.
 *
 * Host-first matters on a force-settle: it's the one bucket that accumulates
 * across every track, so it's both the most likely to clear the floor and the
 * one whose payment the listener would most expect to have gone through.
 */
export function fundedBuckets(ledger: StreamLedger): string[] {
  return Object.keys(ledger.buckets)
    .filter((b) => (ledger.buckets[b] ?? 0) > 0)
    .sort((a, b) => (a === HOST_BUCKET ? -1 : b === HOST_BUCKET ? 1 : a.localeCompare(b)));
}

/**
 * The podcaster took a song out of the windows, so it never played (`correct`,
 * lib/v4v/streaming.ts). `keepMsat`, what an earlier record holds for it, stays. The rest was
 * counted now:
 *
 * - **per minute** it is time that was heard, so it moves to the show's own bucket;
 * - **per track** it is the amount for that song, which nobody earned. It is not sent: the
 *   song that did play earns its own, and the listener would pay two amounts for one song.
 * - **both:** the second one when its fixed amount was counted, else the first.
 *
 * Sats heard as Anonymous, or under None, keep that on both sides.
 */
export function songGone(ledger: StreamLedger, bucket: string, keepMsat: number, mode: StreamMode): StreamLedger {
  const held = ledger.buckets[bucket] ?? 0;
  const keep = Math.min(held, Math.max(0, keepMsat));
  if (bucket === HOST_BUCKET || held <= keep) return ledger;
  const fixed = mode === 'track' || (mode === 'both' && ledger.creditedAt?.[bucket] !== undefined);
  const moved = fixed ? 0 : held - keep;
  const put = (from: Record<string, number>, kept: number, more: number) => {
    const next = { ...from };
    if (kept > 0) next[bucket] = kept; else delete next[bucket];
    if (more > 0) next[HOST_BUCKET] = (next[HOST_BUCKET] ?? 0) + more;
    return next;
  };
  const part = (from: Record<string, number>) => put(from, Math.min(from[bucket] ?? 0, keep), Math.min(from[bucket] ?? 0, moved));
  return { ...ledger, buckets: put(ledger.buckets, keep, moved), anonMsat: part(ledger.anonMsat), noneMsat: part(ledger.noneMsat) };
}

/** One bucket's payment, produced by settleBatch. */
export interface SettleRun {
  bucket: string;
  sats: number;
  /** How much of it was heard as Anonymous, msat. Above 0, the payment carries no name. */
  anonMsat: number;
  /** How much of that was heard under None. Above 0, it goes out as None does. */
  noneMsat: number;
}

/**
 * Decide the whole batch: which buckets pay now, and what the ledger looks like
 * afterwards.
 *
 * **The settle interval is evaluated ONCE, here, for the entire batch — never
 * per bucket.** That is the entire reason this function exists rather than the
 * caller looping over `settlePlan`. `settlePlan` stamps `lastSettleMs` on the
 * ledger it returns, so a loop that adopts each result as the input to the next
 * checks bucket 2 against a stamp bucket 1 wrote microseconds earlier — and
 * bucket 2, and every bucket after it, silently fails the gate. It shipped that
 * way: a music show with a host bucket plus fifteen tracks drained ONE bucket
 * per ten minutes, so in practice nothing settled during the episode at all and
 * everything bunched into the force-settle at the end. The bug is invisible on
 * an ordinary podcast, which only ever has one bucket.
 *
 * The per-bucket FLOOR is still enforced, inside `settlePlan` — a bucket under
 * it carries to the next batch, across tracks and across replays.
 *
 * `recipientCountFor` is a callback for the same reason `accrue` takes an
 * `allocation`: which recipients a bucket pays is a Podcasting 2.0 question,
 * and this module deliberately imports nothing.
 */
export function settleBatch(
  ledger: StreamLedger,
  args: {
    nowMs: number;
    force?: boolean;
    recipientCountFor: (bucket: string) => number;
  },
): { runs: SettleRun[]; nextLedger: StreamLedger } {
  const { nowMs, force = false, recipientCountFor } = args;
  const due = force || ledger.billedMs >= STREAM_SETTLE_INTERVAL_MS;
  if (!due) return { runs: [], nextLedger: ledger };

  let next = ledger;
  const runs: SettleRun[] = [];
  // Iterate the SNAPSHOT, not `next`: settlePlan deletes drained keys, and
  // host-first ordering has to stay stable across the batch.
  for (const bucket of fundedBuckets(ledger)) {
    // force: true — the interval was already decided above, for all of them.
    const plan = settlePlan(next, {
      bucket,
      nowMs,
      recipientCount: recipientCountFor(bucket),
      force: true,
    });
    if (!plan) continue;
    const { nextLedger } = plan;
    const gone = (part: 'anonMsat' | 'noneMsat') => (next[part][bucket] ?? 0) - (nextLedger[part][bucket] ?? 0);
    runs.push({ bucket, sats: plan.sats, anonMsat: gone('anonMsat'), noneMsat: gone('noneMsat') });
    next = nextLedger;
  }
  // The payout clock is consumed by the BATCH, and only when the batch actually
  // paid. A batch where every bucket sat under its floor is a genuine no-op —
  // the same reason it must not restamp anything else — so the clock stays
  // where it is and the next tick tries again.
  //
  // SUBTRACTED, not zeroed: the tick that crosses the mark overshoots it by up
  // to a tick's worth of playback, and discarding that overshoot every window
  // makes each one bill a little over ten minutes, which surfaces as an
  // occasional 101 among the 100s. Carrying it keeps payouts on exact interval
  // boundaries. A force settle mid-window is below one interval and floors to 0
  // by the same expression, restarting the clock, which is what it should do.
  if (!runs.length) return { runs, nextLedger: next };
  return {
    runs,
    nextLedger: { ...next, billedMs: Math.max(0, next.billedMs - STREAM_SETTLE_INTERVAL_MS) },
  };
}

/**
 * Whole sats currently owed — the single flooring rule, used by both the UI
 * meter and settlePlan so they can never disagree about what's payable.
 *
 * The epsilon is not decoration. Accrual sums an unrounded fraction thousands
 * of times, so a balance that is exactly 1000 msat in decimal lands a few parts
 * in 10¹³ below it in binary — and a bare floor turns that into **zero sats**.
 * Left alone it doesn't cost a rounding error, it costs a whole sat at every
 * boundary: an hour at 1 sat/min settles 59 instead of 60, forever, in the same
 * direction. The epsilon is nine orders of magnitude below a sat and nine above
 * the error it absorbs.
 */
const FLOOR_EPSILON_MSAT = 1e-6;

/** Pass a bucket for one recipient's balance; omit it for the item total. */
export function accruedSats(ledger: StreamLedger, bucket?: string): number {
  const msat =
    bucket === undefined
      ? Object.values(ledger.buckets).reduce((s, v) => s + v, 0)
      : ledger.buckets[bucket] ?? 0;
  return Math.floor((msat + FLOOR_EPSILON_MSAT) / 1000);
}

/**
 * Ms of PLAYBACK until the next scheduled settle; 0 once it's due. For the UI
 * readout.
 *
 * It counts listening, not clock, so it freezes while playback is paused —
 * which is the honest answer, since a paused window accrues nothing and its
 * payout genuinely is not approaching.
 */
export function msUntilSettle(ledger: StreamLedger): number {
  return Math.max(0, STREAM_SETTLE_INTERVAL_MS - ledger.billedMs);
}

/**
 * Whether a restored pending accrual is too old to pay. A ledger from last
 * week belongs to a listening session the user has forgotten; charging for it
 * out of nowhere is worse than dropping the sats.
 */
export function isStaleLedger(ledger: StreamLedger, nowMs: number): boolean {
  return nowMs - ledger.lastTickMs > STREAM_PENDING_MAX_AGE_MS;
}

/**
 * How many consecutive polls must report a live broadcast OVER before the
 * engine believes it and settles.
 *
 * Two, not one, for the reason `applyLiveStatuses` gives for its own
 * second-miss rule: `/api/live-value` reads RSS only, while `/api/feed` merges
 * Podcast Index, so a feed that drops its `<podcast:liveItem>` for one
 * regeneration is a normal thing to observe mid-broadcast. Two polls is ~40 s.
 *
 * Erring long is nearly free — nothing accrues meanwhile, because a dead stream
 * stops advancing `positionSec` and `accrue` charges `min(wall Δ, position Δ)`.
 * Erring SHORT stops paying an artist somebody is still listening to.
 */
export const STREAM_ENDED_OBSERVATIONS = 2;

/**
 * Decide whether a live broadcast is over, from one poll answer plus the count
 * so far. Pure so `check:stream` can pin it: the inline version of this was six
 * lines of counter arithmetic inside an async `fetch` handler, which no check
 * script can reach and which gates an unattended payment.
 *
 * `status` is `/api/live-value`'s `liveStatus` field — `'ended'` when the guid
 * is no longer among the feed's live items, otherwise the item's own status.
 *
 * THREE RULES, and each is a way to get this wrong:
 *
 * - **`null`/`undefined` is NOT evidence.** An answer that omits the field
 *   tells us nothing, so it must neither count toward ending nor reset a count
 *   already accrued. Treating absence as `'ended'` would end a broadcast on a
 *   route that simply got older; treating it as `'live'` would reset a genuine
 *   two-strike sequence forever on a feed that intermittently omits it.
 * - **`'live'` RESETS to zero**, which is what lets a rebroadcast revive and a
 *   one-regeneration dropout heal — the same allowance `applyLiveStatuses`
 *   makes when a guid reappears.
 * - **`'pending'` counts toward ended.** A live item that has gone back to
 *   scheduled is not broadcasting, and `streaming.ts` already refuses to meter
 *   a `'pending'` item for exactly that reason. Counting it keeps the two
 *   agreeing rather than leaving a context open on an item the engine would
 *   never have opened one for.
 */
export function endedVerdict(
  seen: number,
  status: 'pending' | 'live' | 'ended' | null | undefined,
): { seen: number; ended: boolean } {
  if (status == null) return { seen, ended: seen >= STREAM_ENDED_OBSERVATIONS };
  if (status === 'live') return { seen: 0, ended: false };
  const next = seen + 1;
  return { seen: next, ended: next >= STREAM_ENDED_OBSERVATIONS };
}

/**
 * May a settle that paid nobody put its sats back on the ledger?
 *
 * **Not when a wallet never answered.** A reply timeout means the request was
 * published and the wallet may have paid (`NwcIndeterminateError`,
 * `BoostResult.indeterminate`). Refunding that run returns its sats to the
 * bucket and the next billing window sends them again: the same recipients
 * paid twice from an unattended timer, with no screen in front of it. A run
 * that definitely failed (refused, no route, no wallet) is refundable. A run
 * with ONE unanswered leg is not, even when the other legs refused, because the
 * ledger moves a whole bucket and cannot refund a leg. **Losing sats is
 * recoverable; sending them twice is not** (docs/money-boosts.md, rule 11).
 */
export function failedRunIsRefundable(indeterminate: boolean): boolean {
  return !indeterminate;
}

// ---------------------------------------------------------------------------
// The balance that waits while the player is paused.
//
// Nothing is sent while something is paused; the unsent sats go out once, at the
// listener's press on play (Chad, 2026-12-22). So they wait on the DISK, and the disk is
// the truth: a page that pauses, closes or is ended leaves its record, and the page where
// play is pressed TAKES the record (removes it) before it pays. That is what makes the
// same sats go out once with two tabs open. docs/streaming.md, "Nothing is sent while the
// player is paused".
// ---------------------------------------------------------------------------

/** Who a bucket's sats belong to. The shapes of `lib/types.ts`, written out here because
 *  this module imports nothing, not even a type. */
export interface BalancePayee {
  value: {
    type: string;
    method: string;
    suggested?: string;
    recipients: Array<{ name?: string; type: string; address: string; customKey?: string; customValue?: string; split: number; fee?: boolean }>;
  };
  /** A song's own fields, for a bucket that a song earned (`ValueTimeSplit`). */
  title?: string;
  feedTitle?: string;
  parentFeedGuid?: string | null;
  remoteItem?: { feedGuid: string; itemGuid?: string; medium?: string };
  event?: { eventGuid?: string; blockGuid?: string; eventAPI?: string };
  blockType?: string;
}

/** The item that earned a balance: what a payment says about it, and nothing more. */
export interface BalanceItem {
  episode: { id: number; guid?: string; feedId?: number; podcastGuid?: string; title: string };
  podcast: { id: number; podcastGuid?: string; title: string; url?: string; medium?: string };
}

/** One record under `bmb:stream_pending:<id>`: the unsent sats of one item. */
export interface StreamBalance extends StreamLedger {
  /** A page is PLAYING this item and still adds to the record. Absent = it waits. */
  open?: boolean;
  /** The page load that wrote it. */
  tab?: string;
  /** When it was last written. */
  savedMs: number;
  /** The account that heard it; absent = nobody was signed in. */
  npub?: string;
  /**
   * Only the item itself takes it up, when it plays again: no press on another item sends it.
   * Every balance was like this before 2026-12-22, and one that no wallet could pay still is,
   * or a dead wallet would build up a debt from item to item.
   */
  itemOnly?: boolean;
  /** Absent only in a record of a version before 2026-12-22, which can pay no other item. */
  item?: BalanceItem;
  payees?: Record<string, BalancePayee>;
}

/**
 * How long a record that a page is adding to may go unwritten before that page counts as
 * gone (the phone ended the app). A page that plays writes every 10 s, and a browser runs
 * the timers of a background page at least once a minute.
 */
export const STREAM_OWNER_SILENT_MS = 90_000;

/**
 * May this page take the balance, at a press? Not while another page still adds to it: that
 * page will send it. Not when another ACCOUNT heard it: the wallet here is not theirs. The
 * age rule is `isStaleLedger`, but not for the item in this page's player (`playerKey`) that
 * this same page load heard: that one never left memory before, and did not age either.
 */
export function balanceWaits(b: StreamBalance, who: { tab: string; npub: string | null; nowMs: number; playerKey: string | null }): boolean {
  if (b.npub && b.npub !== who.npub) return false;
  if (b.open && who.nowMs - b.savedMs <= STREAM_OWNER_SILENT_MS) return false;
  return (b.tab === who.tab && b.key === who.playerKey) || !isStaleLedger(b, who.nowMs);
}

/** The balances of ONE item as one: two tabs, or a refused payment beside what waits. The
 *  newest record names the item, the show's receivers and the song paid last. */
export function mergeBalances(list: StreamBalance[]): StreamBalance {
  const [newest, ...older] = [...list].sort((a, b) => b.savedMs - a.savedMs);
  const sum = (x: Record<string, number>, y: Record<string, number>) => {
    const out = { ...x };
    for (const [k, msat] of Object.entries(y)) out[k] = (out[k] ?? 0) + msat;
    return out;
  };
  return older.reduce((m, b) => {
    const creditedAt = { ...m.creditedAt };
    for (const [k, ms] of Object.entries(b.creditedAt ?? {})) creditedAt[k] = Math.max(creditedAt[k] ?? 0, ms);
    return {
      ...m, creditedAt,
      timed: sum(m.timed ?? {}, b.timed ?? {}),
      buckets: sum(m.buckets, b.buckets),
      anonMsat: sum(m.anonMsat, b.anonMsat),
      noneMsat: sum(m.noneMsat, b.noneMsat),
      billedMs: Math.max(m.billedMs, b.billedMs),
      item: m.item ?? b.item,
      payees: { ...b.payees, ...m.payees },
    };
  }, newest);
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The named fields of `o` that are text. A field that is there and is no text fails the read; `null` is not there. */
function texts(o: Record<string, unknown>, fields: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    if (o[f] === undefined || o[f] === null) continue;
    if (!isText(o[f])) throw new Error(f);
    out[f] = o[f] as string;
  }
  return out;
}
function requireNumber(v: unknown, min = -Infinity): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error('number');
  return v;
}

function readPayee(raw: unknown): BalancePayee {
  if (!isObject(raw) || !isObject(raw.value) || !Array.isArray(raw.value.recipients) || !raw.value.recipients.length) throw new Error('payee');
  const recipients = raw.value.recipients.map((r: unknown) => {
    if (!isObject(r) || !isText(r.address) || !r.address || !isText(r.type)) throw new Error('recipient');
    return {
      ...texts(r, ['name', 'customKey', 'customValue']),
      type: r.type, address: r.address, split: requireNumber(r.split),
      ...(r.fee === true ? { fee: true } : {}),
    };
  });
  const { type, method, suggested } = texts(raw.value, ['type', 'method', 'suggested']);
  const remote = isObject(raw.remoteItem) ? texts(raw.remoteItem, ['feedGuid', 'itemGuid', 'medium']) : null;
  return {
    value: { type: type ?? 'lightning', method: method ?? 'keysend', ...(suggested ? { suggested } : {}), recipients },
    ...texts(raw, ['title', 'feedTitle', 'blockType']),
    ...(raw.parentFeedGuid === null ? { parentFeedGuid: null } : texts(raw, ['parentFeedGuid'])),
    ...(remote?.feedGuid ? { remoteItem: { ...remote, feedGuid: remote.feedGuid } } : {}),
    ...(isObject(raw.event) ? { event: texts(raw.event, ['eventGuid', 'blockGuid', 'eventAPI']) } : {}),
  };
}

function readItem(raw: unknown): BalanceItem {
  if (!isObject(raw) || !isObject(raw.episode) || !isObject(raw.podcast)) throw new Error('item');
  const { episode: e, podcast: p } = raw;
  return {
    episode: {
      id: requireNumber(e.id), title: '', ...texts(e, ['guid', 'podcastGuid', 'title']),
      ...(e.feedId === undefined ? {} : { feedId: requireNumber(e.feedId) }),
    },
    podcast: { id: requireNumber(p.id), title: '', ...texts(p, ['podcastGuid', 'title', 'url', 'medium']) },
  };
}

/**
 * A record from the disk, or null. It becomes a PAYMENT, so half a record is none: a
 * balance, a receiver or an item that is not whole reads as nothing pending, never as a
 * partial one with a plausible amount. Only the fields named here come back.
 *
 * `anonMsat` that is missing (a build before 2026-12-24) or not whole costs no sats, only the
 * name: nobody can tell how those sats were heard, so all of them count as Anonymous. With no
 * `noneMsat` (a build before 2026-12-29) none of them was heard under None, which did not
 * exist; one that is not whole counts for all that is Anonymous.
 */
export function parseStreamBalance(raw: string | null): StreamBalance | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!isObject(v) || !isText(v.key) || !v.key || !isObject(v.buckets)) return null;
    // Every balance is checked: one NaN or negative entry would poison the total or read
    // as a credit.
    const buckets: Record<string, number> = {};
    for (const [bucket, msat] of Object.entries(v.buckets)) buckets[bucket] = requireNumber(msat, 0);
    const partOf = (said: unknown, all: Record<string, number>) => ({
      ...(isObject(said) && Object.values(said).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) ? said as Record<string, number> : all),
    });
    const anonMsat = partOf(v.anonMsat, buckets);
    const noneMsat = v.noneMsat === undefined ? {} : partOf(v.noneMsat, anonMsat);
    // The clocks and the per-track double-pay guards are put right rather than refused: a
    // record from before a field existed must not lose the sats in `buckets`.
    const orZero = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
    const numbersOf = (o: unknown, min = -Infinity) => Object.fromEntries(
      Object.entries(isObject(o) ? o : {}).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= min));
    const creditedAt = numbersOf(v.creditedAt);
    const timed = numbersOf(v.timed, 0);
    const lastTickMs = requireNumber(v.lastTickMs);
    const payees = v.item === undefined ? undefined
      : Object.fromEntries(Object.entries(isObject(v.payees) ? v.payees : {}).map(([bucket, p]) => [bucket, readPayee(p)]));
    if (payees && !payees[HOST_BUCKET]) return null;
    return {
      key: v.key, buckets, anonMsat, noneMsat, lastTickMs,
      lastPositionSec: requireNumber(v.lastPositionSec), lastSettleMs: requireNumber(v.lastSettleMs),
      posCarryMs: orZero(v.posCarryMs), billedMs: orZero(v.billedMs),
      ...(isText(v.creditedRun) ? { creditedRun: v.creditedRun } : {}), creditedAt,
      ...(Object.keys(timed).length ? { timed } : {}),
      ...(v.open === true ? { open: true } : {}),
      ...(v.itemOnly === true ? { itemOnly: true } : {}),
      ...texts(v, ['tab', 'npub']),
      savedMs: typeof v.savedMs === 'number' && Number.isFinite(v.savedMs) ? v.savedMs : lastTickMs,
      ...(payees ? { item: readItem(v.item), payees } : {}),
    };
  } catch {
    return null;
  }
}

// ── The name on a streamed payment (`bmb:stream_name`) ──────────────────────

/**
 * What a streamed payment says about the listener. `anonymous`: the site's name and no key.
 * `none`: no name at all, no key, and `nostr: false` (Chad, 2026-12-29: "Yes, lightning only
 * like boosts"). Offered on alpha only (`<StreamNameChoice>`), and obeyed wherever it is stored.
 */
export type StreamName = 'name' | 'anonymous' | 'none';

/** Two choices that both count for one payment, or one second: the one that says less. */
export const saysLess = (a: StreamName, b: StreamName): StreamName =>
  (a === 'none' || b === 'none' ? 'none' : a === 'anonymous' || b === 'anonymous' ? 'anonymous' : 'name');

/**
 * The choice, from the raw stored values. `stored` alone decides, once it is there.
 *
 * Until 2026-12-24 there was no such key and the BOOST choice decided (`bmb:share_nostr`,
 * `bmb:share_nostr_as`). A device with none gets its first value from those two, ONCE:
 * `storage.streamName` stores the answer, so no later change of the boost choice reaches a
 * streamed payment. It keeps what that listener's payments did: Anonymous stays Anonymous;
 * My feed sent the name; "Don't post" sent the name too, also over an earlier Anonymous.
 *
 * A value that this build does not know says nothing sure, so it is Anonymous. So is 'none' to
 * a build from before 2026-12-29.
 */
export function readStreamName(stored: string | null, share: string | null, shareAs: string | null): StreamName {
  if (stored !== null) return stored === 'name' || stored === 'none' ? stored : 'anonymous';
  return share === '0' || shareAs === null || shareAs === 'self' ? 'name' : 'anonymous';
}

// ── Retrying a failed split load ────────────────────────────────────────────

/**
 * What one `/api/value-splits` load for the playing item proved.
 *
 * - `ok`: a complete answer — every window that names a track resolved to a
 *   payee, or the episode has none. Nothing to ask again.
 * - `none`: the episode has no `<podcast:valueTimeSplit>`, or the route said
 *   404 ("episode not found"), which is an answer.
 * - `failed`: we could not ask — a network error, a timeout, a 5xx or 429.
 * - `incomplete`: an answer in which some window names a track whose album
 *   feed did not answer, so that window has no payee YET.
 */
export type SplitLoadState = 'ok' | 'none' | 'failed' | 'incomplete';

/**
 * The wait before each retry (Chad's choice, option A, 2026-11-26): 30 s, then
 * 1 min, then 2 min, then every 5 min for as long as the item plays.
 */
export const SPLIT_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;
export const SPLIT_RETRY_STEADY_MS = 300_000;

/**
 * When to ask for the splits again after a load answered `state`, or null for
 * never. `retriesMade` counts the retries already run (0 after the first load).
 *
 * WHY THIS EXISTS (full-code review, 2026-11-19, finding 8). The engine loaded
 * the splits ONCE per context. A failed or incomplete load was rightly not
 * cached, so a later context asked again — but the context that took the
 * failure kept an empty map for its whole life, so every song window of a
 * music show streamed to the HOST until the listener changed item. The sats
 * accrued before a retry lands still go to the host: they were accrued while
 * the show's own block was the only payee we knew, and moving them would mean
 * editing the ledger, which a retry has no business doing.
 *
 * `incomplete` retries on the same schedule as `failed`: the windows that did
 * resolve are adopted at once, and the rest arrive when their album feed
 * answers.
 */
export function splitRetryDelayMs(state: SplitLoadState, retriesMade: number): number | null {
  if (state === 'ok' || state === 'none') return null;
  return SPLIT_RETRY_DELAYS_MS[retriesMade] ?? SPLIT_RETRY_STEADY_MS;
}

/**
 * Is a scheduled retry due on this tick? Only while the item PLAYS — a paused
 * listener accrues nothing, so there is nothing for a retry to redirect — and
 * never while a load is still in flight, or a slow answer and its retry race to
 * write the same map.
 */
export function splitRetryDue(nextAtMs: number, nowMs: number, playing: boolean, inFlight: boolean): boolean {
  return playing && !inFlight && nowMs >= nextAtMs;
}
