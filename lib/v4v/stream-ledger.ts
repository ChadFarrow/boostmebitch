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
 * Which amount streams: per minute, per track, or neither. **Never the two at once** (Chad,
 * 2026-12-30: "You shouldn't have both one at once"), and one value, so nothing can store that.
 */
export type StreamMode = 'rate' | 'track' | 'none';

/** What is on the disk. Absent = no opinion (null). Any other text is per minute, the way it
 *  was before the key existed; so is `'both'`, a choice for some days from 2026-12-29. */
export function readStreamMode(raw: string | null): StreamMode | null {
  if (raw === null) return null;
  return raw === 'track' || raw === 'none' ? raw : 'rate';
}

/**
 * The song that an album's or a playlist's item IS, in `run`, `creditedAt` and `timed`. Its
 * sats are in `HOST_BUCKET` like the show's own, and that key is empty text, which reads as
 * "nothing" in all three.
 */
export const ITEM_SONG = 'item';

/**
 * The show's own part, in the same three: what the host says between two songs, a whole episode
 * without one, or a live show's own block. In a recorded show each part is a block of its own, so
 * the key says where it begins (`show:534`): a jump from one into another leaves the first.
 */
const SHOW_PART = 'show';

export function isShowPart(target: string | undefined): boolean {
  return target === SHOW_PART || !!target?.startsWith(`${SHOW_PART}:`);
}

/**
 * Where the show's own part at `positionSec` begins: at the end of the last song window before it,
 * else at 0. Null inside a window, also one that names nobody to pay: a song plays there. The rule
 * for a window that is open, and for one that says no time, is that of `splitAtPosition`
 * (lib/util.ts).
 */
export function partStart(windows: ReadonlyArray<{ startTime: number; duration: number }> | null | undefined, positionSec: number): number | null {
  if (!Number.isFinite(positionSec)) return null;
  let start = 0;
  for (const { startTime, duration } of windows ?? []) {
    if (!Number.isFinite(startTime) || !Number.isFinite(duration) || duration <= 0 || positionSec < startTime) continue;
    if (positionSec < startTime + duration) return null;
    start = Math.max(start, startTime + duration);
  }
  return start;
}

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
   * The block that plays now, or the last one that played before a pause (`streamTick`): a song,
   * or the show's own part.
   *
   * **On the LEDGER, not the context, because the money is on the ledger.** The context is
   * rebuilt on every reload, Fast Refresh and item change, while the balance comes back from
   * `bmb:stream_pending`. Lost at a reload, a song that was half heard as Anonymous goes out
   * with the name.
   */
  run?: TrackRun;
  /**
   * The item plays music (`playsMusic`, lib/util.ts): without it no block earns a fixed amount.
   * On a live show it stays once a song was named: the talk after the last song is its talk too.
   */
  music?: true;
  /** When the fixed amount of each target was last counted, across runs: `TrackRun.again`. */
  creditedAt?: Record<string, number>;
  /**
   * What the MINUTE amount has put into `buckets` for this play of each target, msat; still
   * here when it was paid since.
   *
   * It is what keeps one moment from being paid two ways: the fixed amount for a song is this
   * much smaller (`creditFixed`). A block has such minutes when the listener went from the amount
   * per minute to the one per track in the middle of it, or left it and came back to go on. A play
   * from the start is a new one, and has none. Another item in between drops them with the ledger.
   */
  timed?: Record<string, number>;
  /**
   * When the sats of each bucket were heard, for the public record of the payment that takes them
   * (docs/value-playback.md). **Only time that such a record may name is in here** (`markHeard`):
   * a bucket with sats and no entry gets no record. No payment reads it.
   */
  heard?: Record<string, HeardSpan>;
  /** What is in the bank of `STREAM_PLAY_BANK_MS`. Absent = full. Never read from the disk. */
  playBankMs?: number;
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
  /** The mode and the rate that `posCarryMs` was heard under. Another one begins with no carry. */
  carryFor?: string;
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
 * How long a target must have PLAYED before its end earns the fixed amount, when the code cannot
 * prove that it is a song.
 *
 * The show's own part is such a target: a recorded show has gaps of 1 to 4 seconds between two
 * songs, and those must never pay. So is a live block that is not a song: the host shares a photo,
 * puts a phone number on screen, flips to a promo. They are the show, and the host is who the
 * listener chose, so they SHOULD earn. What must not earn is a target nobody spent any time on.
 * Two photos landed 16 seconds apart on a real broadcast and fired two full payments.
 *
 * **A proven song has no such floor** (Chad, 2026-12-29: "always pay the per-track amount
 * once, when a track ends"): it earns at its end, however short it is. How OFTEN that can
 * happen has a limit: `STREAM_PLAY_BANK_MS`.
 *
 * **Deliberately NOT a filter on Split Kit's block `type`.** Refusing `chapter`/`podcast` blocks
 * was built and then removed: it would have cut a show's own segments out of an amount that the
 * listener chose for the show ("Talking too", Chad, 2026-12-30).
 */
export const STREAM_TRACK_MIN_PLAY_MS = 30_000;

/**
 * The fixed amount costs 30 seconds of listening from a bank that listening fills, and the bank
 * holds three of them.
 *
 * The feed says where a song begins and ends, and that it is one. Without a limit an episode
 * with 200 windows of a second each, or an album of such files, takes 200 fixed amounts in 200
 * seconds. With it: three at once, then one for each 30 seconds PLAYED, whatever a feed says.
 * A song that is heard for 30 seconds or more always pays, because it brings its own; a short
 * one between longer ones does too. A song over the limit pays nothing.
 *
 * It is one bank for all items (`playBankMs` in lib/v4v/streaming.ts): each item of an album
 * has a ledger of its own.
 */
export const STREAM_PLAY_BANK_MS = 3 * STREAM_TRACK_MIN_PLAY_MS;

/**
 * A jump that lands this close to the end of a song is a SKIP of it, and not its end: nobody
 * drags the slider to the last seconds of a song to hear it. After a jump the song must play for
 * this long before its end counts, and so must one that the listener joins in the middle. The
 * same goes for talk.
 */
export const STREAM_END_HEARD_MS = 10_000;

/** The fastest speed of the player (`PLAYBACK_RATES`, lib/util.ts; `check:stream` compares). */
export const STREAM_TOP_SPEED = 5;

/** From when to when a payment's sats were heard, unix ms, and the account (npub) that heard them. */
export interface HeardSpan { from: number; to: number; by: string }

/** The three fields that say how much waits, and how it was heard. */
export type Sats = Pick<StreamLedger, 'buckets' | 'anonMsat' | 'noneMsat'>;

/**
 * One run of a payment target, from the tick after it began to its end, or to the moment the
 * listener leaves it. A pause and a reload do not end it.
 */
export interface TrackRun {
  target: string;
  /** Time PLAYED on it, ms: 0 while paused. */
  playedMs: number;
  /** The part of it since the last jump ahead, or since the listener came in. */
  sinceJumpMs: number;
  /** There was one: the listener did not hear the song from its start to here. */
  jumped?: boolean;
  /** Some of it was heard as Anonymous. A block earns ONE fixed sum, so all of it is. */
  anonymous?: boolean;
  /** The same for None, which is Anonymous too. */
  none?: boolean;
  /** It earned its fixed amount already, and this is no new play of it: the listener went back
   *  a bit, or a live target flapped. No second fixed amount is due for it. */
  again?: boolean;
  /** What its end earns, msat, by the settings of its last tick. 0 = nothing. */
  dueMsat: number;
  /** The code can prove that it is a song. */
  song: boolean;
  /** Who a live block pays that is no song. The next one that pays the same people is the same block. */
  payee?: string;
  /** Who shares the fixed amount: the allocation of its last tick. Never read from the disk:
   *  absent, this page has not played the block yet, so nobody can say that it heard the end. */
  shares?: StreamAllocation[];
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

/** A tick longer than this can hold the end of a song and more after it: `tickSteps`. */
export const STREAM_LONG_TICK_MS = 2_500;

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
 * **A rate of 0 carries too** (2026-12-30). Per track, the time played decides if a
 * song was heard to its end (`endSong`): with the surplus thrown away, 9.99 s were
 * counted of 14 that played, and the song paid nothing. **A change of the mode or the
 * rate clears the carry** (`carryFor`), so time heard for no rate never pays by the minute.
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
    /** What plays, for `timed`. */
    target?: string;
    /** With the rate: what the carry belongs to. */
    mode?: StreamMode;
  },
): StreamLedger {
  const { nowMs, positionSec, playing, ratePerMin, allocation, anonymous, none, target } = args;
  const carryFor = `${args.mode ?? ''}:${ratePerMin}`;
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
  const carryIn = seeked || !playing || ledger.carryFor !== carryFor ? 0 : ledger.posCarryMs;

  // `stamped` holds no carry: it is what a pause, a wait or an unknown position
  // returns, and none of them played. Every other exit puts what is left back,
  // a rate of 0 too.
  const stamped: StreamLedger = {
    ...ledger,
    lastTickMs: nowMs,
    lastPositionSec: pos,
    posCarryMs: 0,
    carryFor,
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

  // The payout clock advances on time PLAYED, and it advances with either amount —
  // the rate check below gates only the money. Per-track mode ticks this
  // function with `ratePerMin: 0`, so a clock gated on the rate would never
  // reach an interval settle at all: a show sitting on one long track would
  // wait for a boundary that never comes.
  const billedMs = ledger.billedMs + elapsedMs;
  if (!(ratePerMin > 0)) return { ...stamped, posCarryMs, billedMs };

  const msat = (elapsedMs / 60_000) * ratePerMin * 1000;
  return {
    ...stamped, posCarryMs, billedMs, ...earn(ledger, msat, allocation, anonymous, none),
    ...(target === undefined ? {} : { timed: { ...ledger.timed, [target]: (ledger.timed?.[target] ?? 0) + msat } }),
  };
}

/** Add `msat` to the buckets, and what hides it on the very same allocation. */
function earn(
  ledger: StreamLedger,
  msat: number,
  allocation: StreamAllocation[] = [{ bucket: HOST_BUCKET, fraction: 1 }],
  anonymous: boolean,
  none = false,
): Sats {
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
 * `lastPositionSec`, moves `billedMs` on and keeps the carry, without a sat. A
 * change of the mode or the rate clears the carry (`carryFor`). Skipping that would
 * leave the clock fields stale, and switching the unit back to per-minute
 * mid-show would then bill one enormous catch-up tick.
 *
 * A non-finite or non-positive `msat` returns the ledger untouched rather than
 * poisoning a bucket with NaN — a bucket that can never be settled or cleared.
 *
 * **The fixed amount REPLACES the minutes that this target already counted** (`timed`), so
 * the song costs `msat` and not `msat` plus those minutes. They stay where they are, paid or
 * not, and only the rest is added.
 */
export function creditFixed(
  ledger: StreamLedger,
  args: {
    msat: number;
    /** Where the fixed sum goes. Omitted = all to the host's value block. */
    allocation?: StreamAllocation[];
    /** What is being paid. Recorded on the ledger so the guard against paying it twice
     *  survives a reload — see `creditedAt`. */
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
    next.creditedAt = { ...ledger.creditedAt, [bucket]: nowMs };
  }
  return next;
}

/**
 * Is there anything in this ledger that a reload must not forget? The sats, and with none of
 * them left also the song that plays (`run`), and what a song has paid already: its fixed
 * amount (`creditedAt`) or its minutes (`timed`), which are paid again without the mark.
 */
export function worthSaving(l: StreamLedger): boolean {
  const any = (o: Record<string, number> = {}) => Object.values(o).some((n) => n > 0);
  return any(l.buckets) || l.billedMs > 0 || !!l.run || any(l.creditedAt) || any(l.timed);
}

/**
 * `spans` with `span` added to `bucket`. Two stretches are one when they touch, or when a record
 * was allowed all the time since `openMs` (`markHeard`). Else the later one stays: nobody can say
 * here that all of the time between them may be named.
 */
export function withSpan(spans: StreamLedger['heard'], bucket: string, span: HeardSpan | undefined, openMs = Infinity): StreamLedger['heard'] {
  if (!span) return spans;
  const had = spans?.[bucket] ?? span;
  const [first, last] = had.from <= span.from ? [had, span] : [span, had];
  const one = last.by === first.by && (last.from - first.to <= STREAM_LONG_TICK_MS || first.to >= openMs);
  return { ...spans, [bucket]: one ? { from: first.from, to: Math.max(first.to, last.to), by: first.by } : last };
}

/** `spans` without `bucket`; absent when nothing is left. */
function withoutSpan(spans: StreamLedger['heard'], bucket: string): StreamLedger['heard'] {
  if (!spans?.[bucket]) return spans;
  const next = { ...spans };
  delete next[bucket];
  return Object.keys(next).length ? next : undefined;
}

/**
 * `after` is `before` with `fromMs` to `toMs` counted for `allocation`: write down when its buckets
 * were heard, for the record of their next payment.
 *
 * `openMs` is since when, without a break, this page knows that a record may be made for `by`: the
 * switch is on, and nothing says Anonymous, None or "Don't post". Time before it is left out: it was
 * heard under another choice, or nobody here can tell (a reload, another item). So a stretch
 * that ended before it is not made longer, a new one begins. **No `start` and `end` ever have time
 * in between that was heard as Anonymous** (the fault of the first version, whose `start` was the
 * last payment of the whole item).
 *
 * A bucket with no sats and no song in it starts new too: what was heard before was paid, or left.
 */
export function markHeard(
  before: StreamLedger,
  after: StreamLedger,
  args: { allocation: StreamAllocation[]; fromMs: number; toMs: number; openMs: number; by: string },
): StreamLedger {
  const { allocation, toMs, openMs, by } = args;
  if (!(toMs > openMs) || !(toMs > args.fromMs)) return after;
  const from = Math.max(args.fromMs, openMs);
  const sats = (l: StreamLedger, bucket: string) => l.buckets[bucket] ?? 0;
  // Who earns by this second: a song that plays, for all who share its amount, or the minutes.
  const now = new Set(allocation.filter((a) => a.fraction > 0 && (after.run || sats(after, a.bucket) > sats(before, a.bucket))).map((a) => a.bucket));
  /** The block before this second pays the bucket: at its end, which can be this second. */
  const inSong = (bucket: string) => !!before.run?.shares?.some((a) => a.bucket === bucket && a.fraction > 0);
  /** That block goes on in this second, or has just paid. A gap or a skipped song did neither. */
  const kept = (bucket: string) => (!!before.run && after.run?.target === before.run.target) || sats(after, bucket) > sats(before, bucket);
  const heard: Record<string, HeardSpan> = {};
  for (const [bucket, span] of Object.entries(after.heard ?? {})) {
    if (now.has(bucket) || sats(after, bucket) > 0 || inSong(bucket)) heard[bucket] = span;
  }
  for (const bucket of now) {
    const had = heard[bucket];
    const goesOn = had && had.by === by && had.to >= openMs && (sats(before, bucket) > 0 || (inSong(bucket) && kept(bucket)));
    heard[bucket] = { from: goesOn ? had.from : from, to: toMs, by };
  }
  return { ...after, heard };
}

const NOTHING: Sats = { buckets: {}, anonMsat: {}, noneMsat: {} };

/** Two sums of sats as one. */
function addSats(a: Sats, b: Sats): Sats {
  const sum = (x: Record<string, number>, y: Record<string, number>) => {
    const out = { ...x };
    for (const [k, msat] of Object.entries(y)) out[k] = (out[k] ?? 0) + msat;
    return out;
  };
  return { buckets: sum(a.buckets, b.buckets), anonMsat: sum(a.anonMsat, b.anonMsat), noneMsat: sum(a.noneMsat, b.noneMsat) };
}

/** The listener LEFT the block before its end, or the podcaster's correction says that it does not
 *  play here (`correct`, lib/v4v/streaming.ts): the amount per track pays nothing for it. */
export function leaveSong(ledger: StreamLedger): StreamLedger {
  return ledger.run ? { ...ledger, run: undefined } : ledger;
}

/** The block that plays goes on under another key: a correction moved where the talk begins, or a
 *  live show pushed another block for the same people. Its minutes come along. */
function renamed(ledger: StreamLedger, target: string, sincePartStartMs: number): StreamLedger {
  const run = ledger.run!;
  const { [run.target]: minutes = 0, ...timed } = ledger.timed ?? {};
  if (minutes) timed[target] = (timed[target] ?? 0) + minutes;
  // What was heard before the place where it begins now was no part of it, or a gap could pay.
  return { ...ledger, timed, run: { ...run, target, playedMs: Math.min(run.playedMs, sincePartStartMs) } };
}

/**
 * The block that plays ENDED, and the listener heard it end: the fixed amount is due, once. Without
 * a fixed amount for it here, it is left like any other. So is all that plays in an item without
 * music (Chad, 2026-12-30: "This per track setting should only apply to Podcast that play music").
 */
export function endSong(ledger: StreamLedger, nowMs: number): StreamLedger {
  const { run } = ledger;
  if (!run) return ledger;
  if (!run.shares || (run.jumped && run.sinceJumpMs < STREAM_END_HEARD_MS)) return leaveSong(ledger);
  const bank = ledger.playBankMs ?? STREAM_PLAY_BANK_MS;
  if (run.again || !ledger.music || !(run.dueMsat > 0) || !(run.song || run.playedMs >= STREAM_TRACK_MIN_PLAY_MS) || bank < STREAM_TRACK_MIN_PLAY_MS) {
    // This play of it is over, so its minutes are no part of the next one.
    return withoutTimed(leaveSong(ledger), run.target);
  }
  const paid = creditFixed({ ...ledger, run: undefined }, { msat: run.dueMsat, allocation: run.shares, bucket: run.target, nowMs, anonymous: !!run.anonymous, none: run.none });
  return { ...paid, playBankMs: bank - STREAM_TRACK_MIN_PLAY_MS };
}

/** `ms` more of listening in the bank. */
function banked(ledger: StreamLedger, ms: number): number | undefined {
  const bank = (ledger.playBankMs ?? STREAM_PLAY_BANK_MS) + ms;
  return bank < STREAM_PLAY_BANK_MS ? bank : undefined;
}

/**
 * What the block that plays will cost when it ends, on top of what is owed already. 0 for what
 * earns no fixed amount. For the screen.
 */
export function songCosts(ledger: StreamLedger): number {
  const { run } = ledger;
  if (!run || run.again || !(run.dueMsat > 0)) return 0;
  // As if it was heard to the end: the screen names the most that it can cost.
  const heard = { ...ledger, playBankMs: undefined, run: { ...run, jumped: undefined, playedMs: STREAM_TRACK_MIN_PLAY_MS, shares: run.shares ?? [] } };
  return accruedSats(endSong(heard, 0)) - accruedSats(ledger);
}

function withoutTimed(ledger: StreamLedger, target: string): StreamLedger {
  if (ledger.timed?.[target] === undefined) return ledger;
  const timed = { ...ledger.timed };
  delete timed[target];
  return { ...ledger, timed };
}

/**
 * A song window is open. Does anybody know what it pays? With no payee yet, nobody does, and a
 * reload in the middle of that song must not end it. But the song that ran BEFORE it is over,
 * whoever is paid here: a window that names nobody never gets an answer, and until then a skip
 * over it paid that song, and a skip out of it lost its amount.
 */
export function windowKnown(run: TrackRun | undefined, bucket: string, hasPayee: boolean): boolean {
  return hasPayee || (!!run && run.target !== bucket);
}

/** The sound is on for a second or two before the page takes the record. */
const STREAM_RESUME_SEC = 5;

/** A record from the disk goes on at `positionSec`. A place further on is a jump. */
export function resumeAt<T extends StreamLedger>(record: T, positionSec: number, live: boolean): T {
  if (!record.run || live || positionSec - record.lastPositionSec <= STREAM_RESUME_SEC) return record;
  return { ...record, run: { ...record.run, jumped: true, sinceJumpMs: 0 } };
}

/** The player is at a place that playing does not explain, at any speed. */
function leaps(ledger: StreamLedger, nowMs: number, positionSec: number): boolean {
  const posMs = (positionSec - ledger.lastPositionSec) * 1000;
  return !(posMs >= 0) || posMs > STREAM_MAX_TICK_MS
    || posMs > (nowMs - ledger.lastTickMs) * STREAM_TOP_SPEED + STREAM_SEEK_TOLERANCE_MS;
}

const MAX_TICK_EDGES = 200;

/**
 * The moments to count between the last tick and now: the edges of the song windows in between,
 * then now. A phone can hold the timer back while the sound goes on, and a tick of four
 * minutes can hold the end of one song and a whole other song. An ordinary tick is one step,
 * and the second across an edge is the incoming song's.
 */
export function tickSteps(ledger: StreamLedger, nowMs: number, positionSec: number, edges: readonly number[]): Array<{ nowMs: number; positionSec: number }> {
  const { lastTickMs, lastPositionSec: from } = ledger;
  const wall = nowMs - lastTickMs;
  const all = wall <= STREAM_LONG_TICK_MS || leaps(ledger, nowMs, positionSec) ? []
    : [...new Set(edges)].filter((e) => e > from && e < positionSec).sort((a, b) => a - b);
  // Each step reads all windows again, so the thousands that a hostile feed can name would hold the page.
  const inside = all.length > MAX_TICK_EDGES ? [] : all;
  return [
    // A hair before the edge, so the time up to it goes to what played until there.
    ...inside.map((e) => ({ nowMs: Math.round(lastTickMs + wall * ((e - from) / (positionSec - from))), positionSec: e - 0.001 })),
    { nowMs, positionSec },
  ];
}

/**
 * One second of listening, counted ONE way. The whole policy of the amounts is here, pure, so
 * `check:stream` can play a show against it; the engine only says what plays.
 *
 * - **Per minute:** every second counts by the clock, songs and talk.
 * - **Per track:** every value block earns the fixed amount once, WHEN IT ENDS (Chad, 2026-12-30:
 *   "If I set per track to 100 every track and talking part get 100 sats when it's over"). A block
 *   is a song, an album's item, a block of a live show, or the show's own part between two songs.
 *   One that is left before its end earns nothing. One that the code cannot PROVE is a song
 *   (`isProvenSong`, lib/util.ts) must have played for `STREAM_TRACK_MIN_PLAY_MS`. **In an item
 *   that plays no music nothing earns it** (`music`): that one streams per minute, or not at all.
 *
 * **An END is a target that changes while the player plays on.** A seek across the edge, a
 * change while it is paused, another item and a page that is gone are all "left". The end of
 * the ITEM is no change of target: the engine says it (`endSong`). A redirect inside an album's
 * song is no end of that song either.
 *
 * `own` = the show's own part plays: no song window is open here, and a live show has said so.
 *
 * `known: false` = nobody has said yet what this second pays: a song window is open and its payee
 * is being read, or a live show is silent. That is no answer, so it does not end a run: a reload in
 * the middle of a song reads the windows a moment later.
 *
 * `startSec` = where in the item the target begins; `null` on a live show, where the position
 * says nothing (a stream that starts again is at another one).
 *
 * `music` = the item plays music, as far as anybody knows now. A recorded show can be corrected, so
 * there the last word counts. A live show says what it is with its first song, and that song pays
 * the block before it; a block that ended earlier has earned nothing.
 *
 * `payee` = who a live block pays that is no song. "Per track should do per valueblock change"
 * (Chad): a photo, a promo and the show's own block that pay the same people are one block.
 *
 * `save` = write the ledger to the disk now, not up to 10 s later.
 */
export function streamTick(
  ledger: StreamLedger,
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
    own: boolean;
    known: boolean;
    startSec: number | null;
    payee?: string;
    music: boolean;
  },
): { ledger: StreamLedger; save: boolean } {
  const { nowMs, positionSec, playing, mode, allocation, anonymous, none, song, known, startSec, payee } = args;
  const live = startSec === null;
  ledger = { ...ledger, music: args.music || (live && ledger.music) || undefined };
  const showPart = args.own ? (live ? SHOW_PART : `${SHOW_PART}:${startSec}`) : null;
  const target = allocationTrackBucket(allocation) ?? (known ? (song ? ITEM_SONG : showPart) : null);
  const leap = live ? nowMs - ledger.lastTickMs > STREAM_MAX_TICK_MS : leaps(ledger, nowMs, positionSec);
  /** A part was not heard. To go back is no such thing. */
  const missed = leap && !(positionSec < ledger.lastPositionSec);

  let before = ledger;
  const was = ledger.run;
  if (was && was.target !== target && (target !== null || known)) {
    // Between two parts of talk there is a song, so with no jump they are one that a correction moved.
    const goesOn = target !== null && !leap && ((isShowPart(was.target) && isShowPart(target)) || (!!payee && was.payee === payee));
    if (goesOn) before = renamed(ledger, target, live ? Infinity : (positionSec - startSec) * 1000);
    else before = playing && !leap && was.target !== ITEM_SONG ? endSong(ledger, nowMs) : leaveSong(ledger);
  }
  const time = { nowMs, positionSec, playing, allocation, anonymous, none, mode };
  /** What a block costs is what the settings say NOW, and one second without the name hides all of it.
   *  Also for one that only waits here, in a pause or while a live show is silent. */
  const asSet = (r: TrackRun, heardMs: number): TrackRun => ({
    ...r,
    dueMsat: mode === 'track' ? args.amountPerTrack * 1000 : 0,
    ...(heardMs > 0 && (anonymous || none) ? { anonymous: true } : {}),
    ...(heardMs > 0 && none ? { none } : {}),
  });
  // The mark that hides a song is worth a write: without it, an app that is killed now sends
  // the song with the name.
  const marked = (now: TrackRun, then: TrackRun) => now.anonymous !== then.anonymous || now.none !== then.none;
  const ratePerMin = playing && mode === 'rate' ? args.ratePerMin : 0;
  if (!playing || target === null) {
    const next = accrue(before, { ...time, ratePerMin });
    const heardMs = next.billedMs - before.billedMs;
    const run = before.run && { ...asSet(before.run, heardMs), ...(!playing && missed ? { jumped: true, sinceJumpMs: 0 } : {}) };
    return { ledger: { ...next, run, playBankMs: banked(before, heardMs) }, save: before !== ledger || (!!run && marked(run, before.run!)) };
  }

  let run = before.run;
  if (!run) {
    const earned = before.creditedAt?.[target];
    // All the talk of a live show has one name, and a photo of the hosts can come again: a second
    // part is a part, so only a flap of some seconds is the same one.
    const flapMs = isShowPart(target) || payee ? STREAM_END_HEARD_MS : STREAM_TRACK_CREDIT_DEBOUNCE_MS;
    const fromStart = !live && (positionSec - startSec <= STREAM_END_HEARD_MS / 1000 || (!leap && ledger.lastPositionSec <= startSec));
    if (fromStart) before = withoutTimed(before, target);
    run = {
      target, playedMs: 0, sinceJumpMs: 0, dueMsat: 0, song,
      ...(fromStart ? {} : { jumped: true }),
      // A live target says no start, so there the clock tells a flap from the host's second play.
      ...(earned !== undefined && (live ? nowMs - earned < flapMs : !fromStart) ? { again: true } : {}),
    };
  }

  const next = accrue(before, { ...time, ratePerMin, target });
  const elapsedMs = next.billedMs - before.billedMs;
  // On a live show the time of the tick that saw the change can be the last block's.
  const played = before.run || !live ? elapsedMs : 0;
  const after: TrackRun = {
    ...asSet(run, elapsedMs), song, payee, shares: allocation,
    playedMs: run.playedMs + played,
    sinceJumpMs: missed ? 0 : run.sinceJumpMs + played,
    ...(missed && before.run ? { jumped: true } : {}),
  };
  return { ledger: { ...next, run: after, playBankMs: banked(before, elapsedMs) }, save: before !== ledger || marked(after, run) };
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
  return {
    ...ledger, buckets: less(ledger.buckets), anonMsat: less(ledger.anonMsat), noneMsat: less(ledger.noneMsat),
    ...(ledger.heard ? { heard: withoutSpan(ledger.heard, bucket) } : {}),
  };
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
 *
 * Sats heard as Anonymous, or under None, keep that on both sides.
 */
export function songGone(ledger: StreamLedger, bucket: string, keepMsat: number, mode: StreamMode): StreamLedger {
  const held = ledger.buckets[bucket] ?? 0;
  const keep = Math.min(held, Math.max(0, keepMsat));
  if (bucket === HOST_BUCKET || held <= keep) return ledger;
  const moved = mode === 'track' ? 0 : held - keep;
  const put = (from: Record<string, number>, kept: number, more: number) => {
    const next = { ...from };
    if (kept > 0) next[bucket] = kept; else delete next[bucket];
    if (more > 0) next[HOST_BUCKET] = (next[HOST_BUCKET] ?? 0) + more;
    return next;
  };
  const part = (from: Record<string, number>) => put(from, Math.min(from[bucket] ?? 0, keep), Math.min(from[bucket] ?? 0, moved));
  return {
    ...ledger, buckets: put(ledger.buckets, keep, moved), anonMsat: part(ledger.anonMsat), noneMsat: part(ledger.noneMsat),
    ...(ledger.heard && moved > 0 ? { heard: withSpan(ledger.heard, HOST_BUCKET, ledger.heard[bucket]) } : {}),
  };
}

/** One bucket's payment, produced by settleBatch. */
export interface SettleRun {
  bucket: string;
  sats: number;
  /** How much of it was heard as Anonymous, msat. Above 0, the payment carries no name. */
  anonMsat: number;
  /** How much of that was heard under None. Above 0, it goes out as None does. */
  noneMsat: number;
  /** When it was heard, for its record. Absent: it gets none. */
  heard?: HeardSpan;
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
    const heard = next.heard?.[bucket];
    runs.push({ bucket, sats: plan.sats, anonMsat: gone('anonMsat'), noneMsat: gone('noneMsat'), ...(heard ? { heard } : {}) });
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

/** Two pages in one song: it still earns one fixed amount. */
function mergeRuns(a: TrackRun, b: TrackRun): TrackRun {
  return {
    ...a,
    ...(a.anonymous || b.anonymous ? { anonymous: true } : {}),
    ...(a.none || b.none ? { none: true } : {}),
    ...(a.again || b.again ? { again: true } : {}),
  };
}

/** The balances of ONE item as one: two tabs, or a refused payment beside what waits. The
 *  newest record names the item, the show's receivers and the song paid last. */
export function mergeBalances(list: StreamBalance[]): StreamBalance {
  const sorted = [...list].sort((a, b) => b.savedMs - a.savedMs);
  // One item plays one song: the newest record that is in one says which. Another record that was
  // in another song has left it.
  const song = sorted.find((b) => b.run)?.run?.target;
  const [newest, ...older] = sorted.map((b) => (b.run && b.run.target !== song ? { ...b, ...leaveSong(b) } : b));
  const sum = (x: Record<string, number>, y: Record<string, number>) => addSats({ ...NOTHING, buckets: x }, { ...NOTHING, buckets: y }).buckets;
  return older.reduce((m, b) => {
    const creditedAt = { ...m.creditedAt };
    for (const [k, ms] of Object.entries(b.creditedAt ?? {})) creditedAt[k] = Math.max(creditedAt[k] ?? 0, ms);
    const heard = Object.entries(b.heard ?? {}).reduce((all, [bucket, span]) => withSpan(all, bucket, span), m.heard);
    return {
      ...m, creditedAt, ...addSats(m, b),
      run: m.run && b.run ? mergeRuns(m.run, b.run) : m.run ?? b.run,
      timed: sum(m.timed ?? {}, b.timed ?? {}),
      music: m.music ?? b.music,
      ...(heard ? { heard } : {}),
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

/** The sats of a record. A balance that is not whole fails the read. */
function readSats(v: Record<string, unknown>): Sats {
  if (!isObject(v.buckets)) throw new Error('buckets');
  // Every balance is checked: one NaN or negative entry would poison the total or read
  // as a credit.
  const buckets: Record<string, number> = {};
  for (const [bucket, msat] of Object.entries(v.buckets)) buckets[bucket] = requireNumber(msat, 0);
  const partOf = (said: unknown, all: Record<string, number>) => ({
    ...(isObject(said) && Object.values(said).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) ? said as Record<string, number> : all),
  });
  const anonMsat = partOf(v.anonMsat, buckets);
  return { buckets, anonMsat, noneMsat: v.noneMsat === undefined ? {} : partOf(v.noneMsat, anonMsat) };
}

/**
 * The song of a record. One that is not whole is none, and costs only itself: the balance beside
 * it stays. Until 2026-12-29 a song earned its amount after 30 seconds and the record said so
 * with `creditedRun`: its end must not earn a second one.
 *
 * `minutes` = what the builds with "both amounts" held back in it (some days from 2026-12-29).
 * They were heard, so `parseStreamBalance` puts them with the rest, as a part of this song.
 */
function readRun(v: Record<string, unknown>): { run?: TrackRun; minutes?: Sats } {
  if (isText(v.creditedRun) && v.creditedRun) {
    return { run: { target: v.creditedRun, playedMs: 0, sinceJumpMs: 0, dueMsat: 0, song: false, again: true } };
  }
  const r = v.run;
  try {
    if (!isObject(r) || !isText(r.target) || !r.target) return {};
    return {
      run: {
        target: r.target, playedMs: requireNumber(r.playedMs, 0), sinceJumpMs: requireNumber(r.sinceJumpMs, 0),
        dueMsat: requireNumber(r.dueMsat, 0), song: r.song === true,
        ...(r.jumped === true ? { jumped: true } : {}), ...(r.again === true ? { again: true } : {}),
        ...(r.anonymous === true || r.none === true ? { anonymous: true } : {}), ...(r.none === true ? { none: true } : {}),
        ...(isText(r.payee) ? { payee: r.payee } : {}),
      },
      ...(r.minutes === undefined ? {} : { minutes: readSats(isObject(r.minutes) ? r.minutes : {}) }),
    };
  } catch {
    return {};
  }
}

/** When the sats of a record were heard. One that is not whole is none: those sats get no record. */
function readHeard(raw: unknown): { heard?: Record<string, HeardSpan> } {
  const whole = Object.entries(isObject(raw) ? raw : {}).flatMap(([bucket, s]): Array<[string, HeardSpan]> => (
    isObject(s) && typeof s.from === 'number' && typeof s.to === 'number' && s.from > 0 && s.to >= s.from && Number.isFinite(s.to) && isText(s.by) && s.by
      ? [[bucket, { from: s.from, to: s.to, by: s.by }]] : []));
  return whole.length ? { heard: Object.fromEntries(whole) } : {};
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
    const sats = readSats(v);
    // The clocks and the per-track double-pay guards are put right rather than refused: a
    // record from before a field existed must not lose the sats in `buckets`.
    const orZero = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
    const numbersOf = (o: unknown, min = -Infinity) => Object.fromEntries(
      Object.entries(isObject(o) ? o : {}).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= min));
    const creditedAt = numbersOf(v.creditedAt);
    const timed = numbersOf(v.timed, 0);
    const { run, minutes = NOTHING } = readRun(v);
    const held = Object.values(minutes.buckets).reduce((n, msat) => n + msat, 0);
    if (run && held > 0) timed[run.target] = (timed[run.target] ?? 0) + held;
    const lastTickMs = requireNumber(v.lastTickMs);
    const payees = v.item === undefined ? undefined
      : Object.fromEntries(Object.entries(isObject(v.payees) ? v.payees : {}).map(([bucket, p]) => [bucket, readPayee(p)]));
    if (payees && !payees[HOST_BUCKET]) return null;
    return {
      key: v.key, ...addSats(sats, minutes), lastTickMs,
      lastPositionSec: requireNumber(v.lastPositionSec), lastSettleMs: requireNumber(v.lastSettleMs),
      posCarryMs: orZero(v.posCarryMs), billedMs: orZero(v.billedMs),
      ...(run ? { run } : {}), ...(v.music === true ? { music: true as const } : {}), creditedAt, ...readHeard(v.heard),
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

// ── What did not arrive (`bmb:stream_missed:<npub>`, alpha only) ────────────

/**
 * One share of a streamed payment that did not arrive, while another receiver of that payment got theirs. A
 * payment that reached nobody has none: its sats go back to the balance (`refund`). Nor has a share whose wallet
 * gave no answer: it may have arrived.
 *
 * `balance` is a record as it waits in a pause, of this share alone: one bucket, one receiver, and the item it
 * was for. So the press on "Try all again once" pays it as any other streamed payment.
 */
export interface MissedShare {
  /** The receiver, the item, and the part of it. Two misses of the same are one entry. */
  id: string;
  balance: StreamBalance;
  /** Why, the last time: a fixed word (`PaymentErrorCode`), never a text from a wallet or a server. */
  why: string;
  times: number;
  /** No other receiver of that payment had this name (`payeeToday`). */
  alone?: boolean;
}

/** The list stays short for a person who never presses. */
export const MISSED_CAP = 50;
export const MISSED_MAX_AGE_MS = 14 * 86_400_000;

/** What one entry pays, or null when it is not whole: it becomes a payment, so half an entry is none. */
export function missedParts({ balance: b }: MissedShare): { bucket: string; to: BalancePayee['value']['recipients'][number]; sats: number } | null {
  const [only, more] = Object.entries(b.buckets);
  if (!only || more) return null;
  const [bucket, msat] = only;
  const recipients = b.payees?.[bucket]?.value.recipients ?? [];
  return b.item && recipients.length === 1 && msat >= 1000 && Number.isSafeInteger(msat / 1000) ? { bucket, to: recipients[0]!, sats: msat / 1000 } : null;
}

const notTooOld = (m: MissedShare, nowMs: number) => nowMs - m.balance.savedMs <= MISSED_MAX_AGE_MS;

/** The list from the disk, newest first. An entry that is not whole, or too old, is not in it. */
export function readMissed(raw: string | null, nowMs: number): MissedShare[] {
  let list: unknown;
  try { list = JSON.parse(raw ?? '[]'); } catch { return []; }
  return (Array.isArray(list) ? list : []).slice(0, MISSED_CAP).flatMap((m: unknown): MissedShare[] => {
    const balance = isObject(m) && isText(m.id) && isText(m.why) && Number.isSafeInteger(m.times) ? parseStreamBalance(JSON.stringify(m.balance)) : null;
    if (!balance) return [];
    const { id, why, times, alone } = m as unknown as MissedShare;
    const whole = { id, balance, why, times: Math.max(1, times), ...(alone === true ? { alone } : {}) };
    return missedParts(whole) && notTooOld(whole, nowMs) ? [whole] : [];
  });
}

/** `list` with `more` on it, newest first. The sats of one receiver for one item add up; the newest miss says why. */
export function addMissed(list: readonly MissedShare[], more: readonly MissedShare[], nowMs: number): MissedShare[] {
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of more) {
    const had = byId.get(m.id);
    byId.set(m.id, had ? { ...m, balance: { ...m.balance, ...addSats(had.balance, m.balance) }, times: had.times + m.times } : m);
  }
  return [...byId.values()].filter((m) => notTooOld(m, nowMs)).sort((a, b) => b.balance.savedMs - a.balance.savedMs).slice(0, MISSED_CAP);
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
