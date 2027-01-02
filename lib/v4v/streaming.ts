'use client';

// Streaming sats — the third Podcasting 2.0 payment mode, alongside the boost
// button and per-track boost-all.
//
// This is a ledger + a clock on top of the existing engine, NOT a new payment
// path: settlement calls the same `sendBoost()` every boost goes through, with
// an unattended `action` on the boostagram (a field lib/types.ts and
// lib/v4v/boostbox.ts already carry) — 'auto' for a song, 'stream' for the
// show, decided per leg by `streamAction`. Nothing about rails, splits, TLV or
// the lnaddress→keysend upgrade changes here. See buildBoostagram and actionFor.
//
// The arithmetic lives in ./stream-ledger.ts so `npm run check:stream` can pin
// it from plain Node. What lives HERE is the part that talks to the store, the
// wallet and the clock — and its own rules, each of which is about the one
// property that makes this feature different from every other payment in the
// app: **it spends money unattended, on a timer, with no confirmation step.**
//
//   - NOTHING IS SENT WHILE THE PLAYER IS PAUSED (Chad, 2026-12-22). The unsent sats
//     wait on the disk, with their item and its receivers, and go out once at the
//     listener's press on play: `sounding`, `claim`, `sweep`, `hold`.
//   - Settlement is SERIALIZED and the ledger is debited BEFORE the await.
//   - Two consecutive failures stop the engine for that item rather than
//     accruing a debt against a wallet that plainly can't pay it — and a rail
//     that provably CANNOT pay this value block stops after one, because a
//     retry is guaranteed to fail the same way. Connecting a wallet or changing
//     the rate is the way back; both clear the give-up state.
//   - Teardown does NOT settle. <Player>'s cleanup runs on every Fast Refresh,
//     and a payment fired from a teardown can't be observed — see
//     releaseContext.
//   - The observable notifies only when something the UI renders changed, not
//     once a second. <FullscreenPlayer> is always mounted, so an unconditional
//     notify re-rendered the meter 60×/min for people who never opened it.
//   - No NOTE is published and nothing plays a sound. Streaming is ambient; a note
//     per settle would spam the user's feed and a ping every ten minutes would be
//     hostile. A payment can make a quiet public record (`noteRecord`), which no
//     timeline shows, and only for a listener who turned that on.
//
// `valueTimeSplits` ARE covered: the ledger accrues into per-track buckets that
// settle independently against their own value blocks, so a music show pays the
// artist whose track is playing rather than paying a whole ten-minute batch to
// whoever happened to be on when the timer fired. Boost-all remains the way to
// pay every track at once, on purpose.

import type { Episode, Podcast, Boostagram, BoostResult, ValueBlock, ValueRecipient, ValueTimeSplit } from '@/lib/types';
import { useApp } from '@/lib/store';
import { IS_ALPHA } from '@/lib/beta';
import { storage, STREAM_RECEIPTS_OFFERED, subscribeStreamRate as onStoredRateChange } from '@/lib/storage';
import { createObservable } from '@/lib/pubsub';
import { createBoundedCache } from '@/lib/bounded-cache';
import { loadItemValue } from '@/lib/podcast-meta';
// resolveSenderName lives in lib/brand.ts, NOT in the boost modal that owns the
// "From" field — importing it from `components/` here would invert the v4v
// swap-out boundary and pull a 'use client' React module into the engine.
import { boostagramFeedUrl, boostFeedId, boostItemId, boostPageUrl, explainPaymentError, getErrorMessage, hasValueRecipients, isProvenSong, mapLimit, missedCode, missedLegs, missedText, missedWhy, needsKeysend, paidSats, payableValue, payeeId, payeeNameKey, payeeToday, settleMayHavePaid, splitAtPosition, splitsOfAnswer, showStorageKey, paidPlaces, randomId, streamAction, knownWindows, playsMusic, triedAgainText, valueNotRead, WALLET_CHANGED_MSG, windowsKey } from '@/lib/util';
import { BRAND, resolveSenderName } from '@/lib/brand';
import { isLiveStreamId } from '@/lib/nostr/live-streams';
import { canSignUnattended } from '@/lib/nostr/signer';
import { resolvePublishRelays } from '@/lib/nostr/relays';
import { BY_SITE, keepQuietRecord, recordBy, startQuietRecords } from '@/lib/nostr/quiet-record-run';
import { queueSummaryUpdate } from '@/lib/nostr/value-playback';
import { COMMUNITY_FEED_PREFIX } from '@/lib/curated-playlists';
import { sendBoost, payerOf, pickRail, paidAny, type Rail } from './boost';
import { subscribeNwc } from './nwc-state';
import { subscribeSpark } from './spark';
import { subscribeWebln } from './webln';
import { liveEndedGuid, liveTargetSnapshot, payeesOf, subscribeLiveTarget, type LiveTarget } from './live-value';
import {
  accruedSats,
  allocationTrackBucket,
  balanceWaits,
  createLedger,
  endSong,
  failedRunIsRefundable,
  fundedBuckets,
  HOST_BUCKET,
  isShowPart,
  isStaleLedger,
  leaveSong,
  markHeard,
  mergeBalances,
  missedParts,
  partStart,
  resumeAt,
  saysLess,
  songCosts,
  songGone,
  msUntilSettle,
  settleBatch,
  splitRetryDelayMs,
  splitRetryDue,
  STREAM_OWNER_SILENT_MS,
  STREAM_TRACK_MIN_PLAY_MS,
  streamTick,
  tickSteps,
  trackBucket,
  windowKnown,
  withSpan,
  worthSaving,
  type BalancePayee,
  type HeardSpan,
  type MissedShare,
  type SplitLoadState,
  type StreamAllocation,
  type StreamBalance,
  type StreamLedger,
  type StreamMode,
  type StreamName,
} from './stream-ledger';

const TICK_MS = 1_000;
/** How often the ledger is mirrored to localStorage while simply accruing.
 *  Edges (a payment, a pause, an item change, page hide) persist immediately. */
const PERSIST_EVERY_MS = 10_000;
/** Consecutive failed settles before streaming stops for the current item. */
const MAX_CONSECUTIVE_FAILURES = 2;
/** How long a press waits for a wallet before its payment fails with "no wallet
 *  connected": an extension that loads late, or a Spark wallet that the page brings back
 *  (`walletRestoring`), which takes some seconds after a cold start. */
const WALLET_WAIT_MS = 10_000;
const WALLET_RESTORE_WAIT_MS = 60_000;

/** Everything the current item is being streamed against. */
interface StreamContext {
  key: string;
  episode: Episode;
  podcast: Podcast;
  value: ValueBlock;
  ratePerMin: number;
  /**
   * Resolved `<podcast:valueTimeSplit>` windows for this item, indexed by
   * bucket key. Empty for an ordinary podcast; populated for a music show
   * whose payment target changes track by track.
   */
  splits: Map<string, ValueTimeSplit>;
  /** `windowsKey` of the windows the page held when this context opened. Absent on a live item. */
  windows?: string;
  /** The context that took over when the podcaster corrected the windows (`correct`). */
  correctedTo?: StreamContext;
  /** This context is the one after a correction: a song outside `splits` never played. */
  corrected?: boolean;
  /**
   * Who the sats of an EARLIER context belong to, per bucket, as its record on the disk
   * names them. Apart from `splits`, because it says nothing about now: it must not take a
   * window in `allocationAt`, and a receiver that the feed names today wins (`splitOf`).
   */
  owedTo?: Map<string, ValueTimeSplit>;
  /** How much of each bucket in the ledger came from such a record and is not paid yet, msat. */
  savedMsat?: Record<string, number>;
  /** Rebuilt from such a record (`contextOf`), which does not say if the item was live. */
  rebuilt?: true;
  /** The account that hears it, for the record on the disk. */
  npub?: string;
  /** No wallet was connected at the last save (`persist`). */
  noWallet?: boolean;
  /**
   * The next `/api/value-splits` retry for this context, or null/undefined for
   * none (`splitRetryDelayMs`). `retries` counts the retries already run.
   */
  splitRetry?: { retries: number; nextAtMs: number } | null;
  /** A split load for this context is in flight (`splitRetryDue`). */
  splitsLoading?: boolean;
  /**
   * Track being credited as of the last tick — `undefined` until the first one,
   * so opening a context can't read as a boundary. `null` means the host.
   */
  lastTrack?: string | null;
  /**
   * Live shows only: the bucket the live-value watcher says is playing right
   * now, or null for the show's own block. A live stream has no position to
   * meter a `<podcast:valueTimeSplit>` window against, so the target is pushed
   * in rather than looked up — but it lands in the SAME `splits` map under the
   * same kind of bucket key, so the ledger, the settle edge and the boostagram
   * shape are all the valueTimeSplit ones, unchanged.
   */
  liveBucket?: string | null;
  /** The feed's song windows after a correction, also those that name nobody to pay (`windowsOf`). */
  feedWindows?: readonly ValueTimeSplit[];
  /** The last answer about the windows, also those that name nobody to pay: only an answer has the
   *  medium of the feed that a window points at (`playsMusicNow`). */
  answered?: readonly ValueTimeSplit[];
  /**
   * Split Kit correlation ids, PER BUCKET, captured when that bucket was
   * adopted.
   *
   * Not read from the watcher's live snapshot at settle time, which is what it
   * looked like it could be: a track boundary is a settle edge, and the boundary
   * is detected AFTER `adoptLiveTarget` has already moved `liveBucket` to the
   * incoming track — so a snapshot read would attach the incoming block's ids to
   * the outgoing track's payment, or (with a `liveBucket === bucket` guard)
   * attach none at all to the one settle these ids exist for.
   */
  liveEvents?: Map<string, LiveEventIds>;
  /**
   * Split Kit's block KIND, PER BUCKET, captured when that bucket was adopted.
   *
   * Recorded here for the same reason `liveEvents` is, and it is the same trap:
   * the settle that pays a track fires at the NEXT track's boundary, by which
   * time the watcher's snapshot names a different block. Reading `blockType`
   * live at settle time would label each song with the kind of the song that
   * replaced it.
   *
   * Read by `actionFor`, to choose the boostagram's `action` word, and by
   * `isProvenSong`: per track, what is no proven song must have played for 30
   * seconds. It does not gate payment: every kind of block earns.
   */
  liveBlockTypes?: Map<string, string>;
  /** Which amount is on. */
  mode: StreamMode;
  /** The fixed sum per track, when the mode has one. */
  amountPerTrack: number;
  /** What played at the last tick is a song (`playsSong`), for the meter. */
  song?: boolean;
  /**
   * Opaque id grouping every settle of ONE listen, for the `session` tag on a
   * kind:3369 record. Stamped by openContext rather than by the caller: `next`
   * is rebuilt on every 1 Hz tick and only the literal that actually reaches
   * openContext becomes the context, so generating it at the call site would
   * burn a UUID a second and still hand over the wrong one.
   *
   * Deliberately NOT persisted with the ledger. A session is one uninterrupted
   * listen; a reload is a new one, and claiming otherwise would tell a consumer
   * two runs were contiguous when a gap of any length sits between them.
   */
  sessionId?: string;
  /** When this listen began, ms. Absent for a balance that goes out by itself (`contextOf`). */
  openedMs?: number;
  /**
   * Feed guids that got a record during this listen, for the kind:33369 summary
   * pass at release (parked).
   *
   * Populated in `noteRecord` rather than wherever a payment happens, and only
   * past every one of its refusals, because a summary is derived from records —
   * an id with none has nothing to summarize and would cost a pair of relay
   * reads to confirm it.
   */
  summarizedFeeds?: Map<string, string | undefined>;
}

/** The ids Split Kit uses to tie a payment back to the block that earned it. */
type LiveEventIds = NonNullable<LiveTarget['event']>;

/**
 * Resolved splits per episode, so an episode replayed (or resumed after a skip
 * away and back) doesn't re-fetch. `null` records "asked, nothing usable" so a
 * show without splits doesn't re-ask every time it starts.
 *
 * Keyed on `feedId:episodeId`, not the bare episode id: RSS-derived episodes
 * get `-fnvHash(guid)` ids, and fnvHash is 31-bit, so two episodes from
 * different feeds can collide. A collision here doesn't render wrong — it pays
 * ANOTHER SHOW'S ARTISTS. One extra field on a money path.
 *
 * And on the WINDOWS (`windowsKey`): a podcaster corrects them after the episode is
 * out, and the songs of before the correction must not come back out of here
 * (docs/feeds.md, "A late correction").
 */
/**
 * BOUNDED, because a music playlist makes every TRACK an episode.
 *
 * This was a hand-rolled `Map` with no cap, no TTL and no eviction, on the
 * playback path — so a 200-track listening session accumulated 200 entries, each
 * holding a nested map of value blocks, for the life of the tab.
 * `createBoundedCache` is what this repo uses instead, for the reason its own
 * entry in CLAUDE.md's table gives: both RSS caches were keyed by feed-supplied
 * data and grew forever, and past a TTL an entry stopped being SERVED without
 * ever being DELETED.
 *
 * NO BYTE BUDGET, deliberately, and that is not the oversight `check:cache`
 * exists to catch. The rule there is that an entry cap is not a memory bound
 * WHEN THE VALUES ARE WHOLE RESPONSE BODIES; these are a handful of
 * `ValueTimeSplit` records per episode, so the count genuinely bounds the memory.
 * A `sizeOf` over a nested Map would be a fiction priced in invented units.
 *
 * The TTL is the one judgement here, and it is on a money path, so: an hour.
 * Expiry costs ONE re-request of `/api/value-splits` and returns fresher splits,
 * while holding a stale value block decides who gets paid. Both directions are
 * cheap and only one of them is wrong, so it leans short. A `null` entry — "asked,
 * nothing usable" — ages the same way, so a show without splits re-asks at most
 * once an hour of continuous play.
 */
const splitCache = createBoundedCache<readonly ValueTimeSplit[] | null>({
  maxAgeMs: 60 * 60 * 1000,
  maxEntries: 100,
});

function splitCacheKey(episode: Episode): string {
  return `${episode.feedId}:${episode.id}:${windowsKey(episode.valueTimeSplits)}`;
}

/**
 * Fetch and index this episode's time splits.
 *
 * Only splits that RESOLVED to a real value block are kept. An unresolved one
 * (a stale feedGuid, a feed Podcast Index has never crawled — the same ~50%
 * coverage gap that forced the RSS fallback in resolveValueTimeSplits) falls
 * back to the host's value block rather than being dropped, because its
 * window's sats have already been accrued from the listener. That is also the
 * spec-correct default: a valueTimeSplit *redirects* part of the show's value
 * for a window, so anything that can't be redirected is still the show's.
 *
 * `corrected` is the answer when the feed has OTHER windows now than the page. It is
 * not cached: the address and the cache key name the page's own.
 */
async function loadSplits(episode: Episode): Promise<{ windows?: readonly ValueTimeSplit[]; state: SplitLoadState; corrected?: ValueTimeSplit[] }> {
  const cacheKey = splitCacheKey(episode);
  // `undefined` (absent or aged out) and a stored `null` ("asked, nothing
  // usable") stay distinguishable — that distinction is what stops a show
  // without splits re-asking on every start, and `BoundedCache.get` preserves it
  // by wrapping the value rather than returning it bare.
  const cached = splitCache.get(cacheKey, Date.now());
  if (cached !== undefined) return cached.value ? { windows: cached.value, state: 'ok' } : { state: 'none' };
  if (!episode.valueTimeSplits?.length) {
    splitCache.set(cacheKey, null, Date.now());
    return { state: 'none' };
  }
  try {
    // A DEADLINE, because the context retries only when no load is in flight
    // (`splitRetryDue`): one fetch that never settles would otherwise end every
    // retry for the life of the context — finding 8 again, from the other side.
    const asked = windowsKey(episode.valueTimeSplits);
    const res = await fetch(`/api/value-splits?feedId=${episode.feedId}&episodeId=${episode.id}&w=${asked}`, {
      signal: AbortSignal.timeout(SPLITS_FETCH_TIMEOUT_MS),
    });
    // A 429 or 500 still carries a JSON `{ error }` body, which parsed to "no
    // splits" and was CACHED as a miss for the hour — every song window in the
    // episode then streamed to the host. A non-2xx is a failure to ask, not an
    // answer, so it goes to the uncached branch below. A 404 ("episode not
    // found") IS an answer and stays a cached miss.
    if (!res.ok && res.status !== 404) throw new Error(`value-splits ${res.status}`);
    if (res.status === 404) {
      splitCache.set(cacheKey, null, Date.now());
      return { state: 'none' };
    }
    const data = await res.json();
    const windows = splitsOfAnswer(data, episode.valueTimeSplits) ?? [];
    // A window whose album feed did not answer has no payee YET. Not cached, or
    // that artist's windows stream to the show for the hour after the host is back.
    const complete = windows.every((s) => !s.remoteItem?.itemGuid || hasValueRecipients(s.value));
    // `unproven`: the show's host did not answer. The payees are used, and asked for again.
    if (data.unproven) return { windows, state: 'incomplete' };
    if (windowsKey(windows) !== asked) return { windows, state: complete ? 'ok' : 'incomplete', corrected: windows };
    if (complete) splitCache.set(cacheKey, windows, Date.now());
    return { windows, state: complete ? 'ok' : 'incomplete' };
  } catch {
    // Not cached as a miss: a network blip must not pin the whole episode to
    // the host block for the rest of the session. The context retries it
    // (`startSplitLoad`).
    return { state: 'failed' };
  }
}

/** The windows with a payee, by bucket. */
function songsIn(windows: readonly ValueTimeSplit[]): Map<string, ValueTimeSplit> {
  return new Map(windows.flatMap((w) => (hasValueRecipients(w.value) ? [[trackBucket(w), w] as const] : [])));
}

/** How long one `/api/value-splits` request may take. */
const SPLITS_FETCH_TIMEOUT_MS = 15_000;

/**
 * Load this context's splits, and schedule the next try if the answer was not
 * final (`splitRetryDelayMs`, Chad's option A: 30 s, 1 min, 2 min, then every
 * 5 min while the item plays — `tick()` runs it).
 *
 * MERGES, NEVER REPLACES. `ctx.splits` is append-only for the same reason it
 * is for live (`adoptLiveTarget`): a bucket carrying under the floor still has
 * to resolve to its OWN artist when it clears, and an entry already adopted is
 * never changed under it. A late answer adds only the windows it newly knows.
 *
 * Bound to the context OBJECT, not its key: a context reopened for the same
 * item runs its own load and its own schedule, and an older load landing after
 * it must not reschedule the new one. An answer with other windows than the page's is a
 * correction, so it opens a context too (`correct`).
 */
function startSplitLoad(asking: StreamContext, retriesMade: number) {
  asking.splitsLoading = true;
  void loadSplits(asking.episode).then(({ windows, state, corrected }) => {
    asking.splitsLoading = false;
    if (ctx !== asking) return;
    const c = corrected ? correct(asking, corrected) : asking;
    if (windows) c.answered = windows;
    for (const [bucket, split] of songsIn(windows ?? [])) {
      if (!c.splits.has(bucket)) c.splits.set(bucket, split);
    }
    const delay = splitRetryDelayMs(state, retriesMade);
    c.splitRetry = delay === null ? null : { retries: retriesMade, nextAtMs: Date.now() + delay };
    if (delay !== null) {
      console.warn(`[stream] value splits ${state} — song windows pay the show until they load; asking again in ${Math.round(delay / 1000)} s`);
    }
    notifyIfChanged();
  });
}

/**
 * The podcaster CORRECTED the song windows while the item was in the player: `windows` are
 * the feed's of now (docs/feeds.md, "A late correction").
 *
 * A NEW context with the same ledger, for the same reason `startSplitLoad` only merges: the
 * songs of one context never change under it. The song of an old window that is in no window
 * now never played, so what was counted for it here is not its artist's (`songGone`). A song that
 * both lists have keeps its payee and its sats, whatever its times. **Sats that waited on the
 * disk go to the receivers saved with them all the same** (docs/claude-reference/
 * boost-invariants.md, 3): `savedMsat` tells the two apart, here and for a payment in line.
 */
function correct(c: StreamContext, windows: readonly ValueTimeSplit[], of: Partial<StreamContext> = {}): StreamContext {
  // Before the record is written again below: another page can have taken it while this one slept.
  if (ledger) ledger = stillOurs(ledger);
  // `windows` can be the songs with a payee alone. A song that has none yet is no talk.
  const all = of.episode?.valueTimeSplits ?? windows;
  const songs = new Set(windows.map((w) => trackBucket(w)));
  // What plays, by the old windows. A song's window can also have moved away from here: then the
  // target changes with no end, and it plays later. The same for talk where a song plays now.
  const run = ledger?.run;
  if (run && (isShowPart(run.target) || splitOf(c, run.target))) {
    const here = splitAtPosition(all, ledger!.lastPositionSec);
    if (here ? trackBucket(here) !== run.target : !isShowPart(run.target)) ledger = leaveSong(ledger!);
  }
  // Paused, the ledger is a view of the records: all of it is saved.
  for (const bucket of ledger && owned ? fundedBuckets(ledger) : []) {
    if (!songs.has(bucket)) ledger = songGone(ledger!, bucket, c.savedMsat?.[bucket] ?? 0, c.mode);
  }
  const known = knownWindows(windows, [...c.splits.values()]);
  // One map for the receipts of both, so the summary at the end names every feed of the listen.
  c.summarizedFeeds ??= new Map();
  const next: StreamContext = {
    ...c, ...of,
    feedWindows: all,
    splits: songsIn(windows.map((w, i) => (hasValueRecipients(w.value) ? w : known[i]))),
    answered: undefined,
    corrected: true,
    splitRetry: null,
    splitsLoading: false,
  };
  c.correctedTo = next;
  ctx = next;
  if (ledger) persist(next, ledger);
  return next;
}

/** `c`, or the context that a correction put in its place while a payment stood in line. */
function newest(c: StreamContext): StreamContext {
  return c.correctedTo ? newest(c.correctedTo) : c;
}

/** The bucket that a payment in line belongs to now: the show's when a correction took its
 *  song out of the windows, unless the sats were saved for that song (`correct`). */
function bucketNow(c: StreamContext, run: SettleRun): string {
  return c.corrected && !run.saved && !c.splits.has(run.bucket) ? HOST_BUCKET : run.bucket;
}

/**
 * Adopt a live "now playing" target into a context.
 *
 * `splits` is APPEND-ONLY here — the outgoing track's entry stays. A bucket
 * that carried under the per-bucket floor still has to resolve to its OWN
 * artist whenever it finally clears, and deleting it would route that artist's
 * dust to the host through targetFor's fallback.
 */
function adoptLiveTarget(c: StreamContext, t: LiveTarget | null) {
  if (!t || t.guid !== c.episode.guid) {
    c.liveBucket = null;
    return;
  }
  if (!t.split || !hasValueRecipients(t.split.value)) {
    c.liveBucket = null;
    return;
  }
  // The watcher's own key, not trackBucket(t.split) — a Split Kit block that
  // names no feed has no remoteItem to derive one from, and inventing a guid to
  // put there would ship it as `remote_feed_guid`. See LiveTarget.bucketKey.
  const bucket = t.bucketKey || trackBucket(t.split);
  c.splits.set(bucket, t.split);
  // Recorded against the bucket while we still know which block it was. The
  // settle that pays this track happens at the NEXT track's boundary, by which
  // time the watcher's snapshot names a different block.
  if (t.event && (t.event.eventGuid || t.event.blockGuid || t.event.eventAPI)) {
    (c.liveEvents ??= new Map()).set(bucket, t.event);
  }
  // Same timing, same reason: this is the only moment we know which block this
  // bucket IS. See StreamContext.liveBlockTypes.
  if (t.blockType) (c.liveBlockTypes ??= new Map()).set(bucket, t.blockType);
  c.liveBucket = bucket;
}

/** The song windows of the item, as its feed has them now. */
function windowsOf(c: StreamContext): readonly ValueTimeSplit[] | undefined {
  return c.feedWindows ?? c.episode.valueTimeSplits;
}

/** Is what plays now a song, as far as the code can prove it (`isProvenSong`)? */
function playsSong(c: StreamContext, redirect: string | null): boolean {
  const split = redirect ? c.splits.get(redirect) : undefined;
  return isProvenSong(c.podcast, c.episode.liveStatus === 'live', split && { blockType: c.liveBlockTypes?.get(redirect!), split });
}

/**
 * Does the item play music, as far as anybody knows now (`playsMusic`)? On a live show, whose songs
 * are named one by one, `streamTick` keeps the yes.
 */
function playsMusicNow(c: StreamContext): boolean {
  const live = c.episode.liveStatus === 'live';
  return playsMusic(c.podcast, live, live
    ? [...c.splits].map(([bucket, split]) => ({ blockType: c.liveBlockTypes?.get(bucket), split }))
    // The window of the show (`noMusicIn`) reads the same answer, so the two never disagree.
    : (c.answered ?? (windowsOf(c) ?? []).map((w) => c.splits.get(trackBucket(w)) ?? w)).map((split) => ({ split })));
}

/**
 * Who a live block pays that is no song: the show's own block, a photo, a promo. For what is a song,
 * or may be one, nothing: two songs of one artist are two songs.
 */
function segmentPayees(c: StreamContext, redirect: string | null): string | undefined {
  if (redirect && (c.song || !c.liveBlockTypes?.get(redirect))) return undefined;
  return payeesOf(redirect ? c.splits.get(redirect)?.value : c.value) || undefined;
}

/**
 * Does anybody know yet what this second pays? Not while a song window is open here and its
 * payee is still being read, nor before the watcher has said what a live show plays. The
 * second goes to the show then, as ever, but it does not end the run of a song
 * (`streamTick`, `known`). A window that names nobody to pay is read again for as long as the
 * item plays, and it is no answer for its own song only (`windowKnown`). A live show that went
 * silent (`LiveTarget.noTalk`) has not said that what played is over.
 */
function targetKnown(c: StreamContext, live: LiveTarget | null, positionSec: number, run: StreamLedger['run']): boolean {
  if (c.episode.liveStatus === 'live') return !!live && live.guid === c.episode.guid && live.noTalk !== 'silent';
  if (!c.splitsLoading && !c.splitRetry) return true;
  const open = splitAtPosition(windowsOf(c), positionSec);
  return !open || windowKnown(run, trackBucket(open), c.splits.has(trackBucket(open)));
}

/**
 * The split covering a playback position, if any.
 *
 * The window arithmetic itself lives in `lib/util.ts:splitAtPosition`, shared
 * with the boost modal so the two can't drift: the engine credits accrual by
 * this rule and the modal picks a payment target by it, and a one-second
 * disagreement at a boundary pays one artist while crediting another for the
 * same moment. This wrapper only adapts the bucket map to a list.
 */
function splitAt(splits: Map<string, ValueTimeSplit>, positionSec: number): ValueTimeSplit | null {
  return splitAtPosition([...splits.values()], positionSec);
}

/**
 * Where the current second's sats belong.
 *
 * `remotePercentage` is the share the publisher redirected to the track; the
 * remainder stays with the show. The host's share is accrued into ONE bucket
 * across every track rather than a per-track host leg (which is what
 * BoostAllModal does) — a boost needs per-track correlation because it's a
 * discrete event, whereas a streamed host share is the same recipient for the
 * whole episode, and paying it once per batch instead of once per track is the
 * difference between one Lightning payment and a dozen.
 */
function allocationAt(c: StreamContext, positionSec: number): StreamAllocation[] {
  // Live shows resolve their target by polling the feed, not by position, so
  // this branch sits ABOVE splitAt — a live split carries duration 0 and would
  // never match a window. An unresolvable live bucket falls back to the host
  // block rather than to nothing: those sats have already been accrued from the
  // listener, and an unresolved redirect is still the show's value.
  if (c.liveBucket) {
    const live = c.splits.get(c.liveBucket);
    if (!live || !hasValueRecipients(live.value)) return [{ bucket: HOST_BUCKET, fraction: 1 }];
    const livePct = Math.min(100, Math.max(0, live.remotePercentage ?? 100));
    return [
      { bucket: c.liveBucket, fraction: livePct / 100 },
      { bucket: HOST_BUCKET, fraction: 1 - livePct / 100 },
    ];
  }
  const split = c.splits.size ? splitAt(c.splits, positionSec) : null;
  if (!split) return [{ bucket: HOST_BUCKET, fraction: 1 }];
  const pct = Math.min(100, Math.max(0, split.remotePercentage ?? 100));
  return [
    { bucket: trackBucket(split), fraction: pct / 100 },
    { bucket: HOST_BUCKET, fraction: 1 - pct / 100 },
  ];
}

const observable = createObservable();
/** UI subscription — fires on accrual, settle, failure and eligibility changes. */
export const subscribeStreaming = observable.subscribe;

let timer: ReturnType<typeof setInterval> | null = null;
let ctx: StreamContext | null = null;
let ledger: StreamLedger | null = null;
let lastPersistMs = 0;
/** The listening that pays for fixed amounts, over all items: `STREAM_PLAY_BANK_MS`. */
let playBankMs: number | undefined;
/** Counts the ticks in which something was heard: `SettleRun.atEnd`. */
let heardTicks = 0;

/** This page load, in the records that it writes. */
const TAB = randomId();
/**
 * Sound plays: the player is not paused, and its place has moved since. **Nothing is sent
 * while this is false.** Not `isPlaying` alone, which is also true for a start that the
 * browser refuses. It stays true from one item to the next, and through a wait for the
 * signal (which has its own gate).
 */
let sounding = false;
let seenKey: string | null = null;
let seenPos = 0;
/** The player went from paused to playing, and not by the page's own start after a refresh
 *  (`autoResumeKey`) or by a link (`playFromLink`). It becomes `pressAt` when the sound comes. */
let pressed = false;
/** The last press that brought sound; 0 = none yet. It lets out what was saved before it. */
let pressAt = 0;
/** This item's own balance goes out at the press: as soon as the wallet and the songs are there. */
let pressDue = false;
/** When `sweep` runs next. Twice per press: at once, and when a page that was ended while it
 *  played has been silent for long enough (`STREAM_OWNER_SILENT_MS`). */
let sweepAtMs = Infinity;
/** The choice about the name at the last tick. */
let wasHeard: StreamName = 'name';
/** Whose public record a payment may make (`recordBy`), by the last tick, and since when without a break
 *  (`markHeard`). A page load begins with "nobody": what was heard before it, no tick here saw. */
let heardBy: string | null = null;
let openAtMs = Infinity;
/** `ledger` is this page's own, with an `open` record on the disk. False = it is only a view,
 *  for the meter, of what waits there. */
let owned = false;
/** That record's id, while there is one. */
let recordId: string | null = null;

// Settles run one at a time. Same reasoning as the promise `chain` in
// lib/nostr/follows.ts: a track change landing mid-payment must queue behind
// the in-flight one rather than race it.
let chain: Promise<void> = Promise.resolve();
/** Queued + in-flight settles. A count, not a flag: with two queued, the first
 *  one finishing would otherwise clear the meter's "sending…" while the second
 *  is still moving money. */
let pendingSettles = 0;
/** Failures in a row FOR THE CURRENT ITEM — reset on every item change, or a
 *  single failure on item A plus a single failure on item B would give up on B
 *  after one. */
let consecutiveFailures = 0;
/** Item key streaming has given up on. */
let disabledKey: string | null = null;
let stoppedReason: StreamStoppedReason = null;
let lastError: string | null = null;
/** Item `lastError` belongs to. Without it a failure on one episode paints its
 *  warning on every episode after it for the rest of the page session. */
let lastErrorKey: string | null = null;
let sessionSentSats = 0;

/**
 * Sats confirmed sent by the settle batch currently running.
 *
 * A force settle (`maybeSettle(…, force)`) returns a `runs` array, not one run:
 * on a music show, turning streaming off flushes every accrued track bucket in
 * a single batch, chained sequentially. So "this settle failed" and "no sats
 * left the wallet" are DIFFERENT claims — bucket 1 can pay and bucket 2 fail,
 * and `lastError` then describes only the last one. The readout used to say
 * "nothing was sent" over exactly that, which is a false statement about money
 * the user has already spent.
 *
 * Reset in chain order rather than at enqueue time, so a batch queued behind a
 * still-running one doesn't zero the count the earlier batch is accumulating.
 */
let batchSentSats = 0;
/** `batchSentSats` at the moment `lastError` was recorded — what the failing
 *  batch had ALREADY paid before it hit the failure the meter is showing. */
let lastErrorSentSats = 0;
/**
 * The failing settle may in fact have paid.
 *
 * A NIP-47 reply timeout is not a refusal (CLAUDE.md's `NwcIndeterminateError`
 * rule): the request was published and the wallet may have settled it. The
 * ENGINE deliberately keeps treating that as a failure — the safe direction for
 * an unattended payer, and the ledger was already debited — but the READOUT
 * must not turn it into "nothing was sent", which is the same false ✗ the boost
 * modal is forbidden from rendering.
 */
let lastErrorIndeterminate = false;
/**
 * The legs of the last payment that did not arrive, while the others did, and the item it was for: the meter's
 * line "3 sats did not reach Ada". In memory only. The next payment replaces it (`maybeSettle`). An item is
 * paid when the one after it plays already, so the line goes along to that one and no further (`noteSound`).
 */
let short: { key: string; npub: string | null; legs: BoostResult[] } | null = null;

/**
 * Why streaming gave up — which decides what the UI can honestly offer as a fix.
 *
 * `'failures'` is a wallet that couldn't pay right now, so retrying is
 * meaningful. `'rail-cannot-pay'` is a capability gap (Spark can't keysend, and
 * this show pays node pubkeys) — retrying is guaranteed to fail identically, so
 * telling the user to change the rate just loops them.
 */
export type StreamStoppedReason = 'failures' | 'rail-cannot-pay' | null;

/**
 * Per track, with nothing owed: why no amount is named for what plays. `'channel'` = the live show
 * has not said what plays, `'payee'` = nobody knows yet whom this part pays, `'paid'` = it had its
 * amount, `'nothing'` = it pays none (the seconds between two songs, a block that names nobody),
 * `'music'` = the item plays no music, so nothing in it does, `'nosong'` = a live show that has
 * played no song yet: its talk pays if a song comes next.
 */
export type StreamIdle = 'channel' | 'payee' | 'paid' | 'nothing' | 'music' | 'nosong';

export interface StreamingStatus {
  /** Streaming is on and accruing for whatever is playing right now. */
  active: boolean;
  /**
   * Resolved rate for the current item, sats/min. **0 means streaming is OFF
   * for what is playing** — for this show, or globally — and stays the ON
   * signal in track mode (see resolveStreamPlan).
   *
   * Read from the live context while one exists and from the show's settings
   * when one doesn't, so it does not collapse to 0 the moment streaming gives
   * up on an item. `active` is what says whether anything is accruing right
   * now; this says what the user asked for.
   */
  ratePerMin: number;
  /** Which amount is on. `'none'` = the switch is on and both amounts are off. */
  mode: StreamMode;
  /** Sats per track. */
  amountPerTrack: number;
  /** What the block that plays costs when it ends, on top of what is owed already. 0 = it earns
   *  no fixed amount. With one, no countdown is shown. */
  endSats: number;
  /** What ends then. A part = no song that the app can prove: the show's own part, or a live segment. */
  ends: 'track' | 'part' | 'show';
  /** Set while there is no amount and no countdown to name. */
  idle: StreamIdle | null;
  accruedSats: number;
  msUntilSettle: number;
  settling: boolean;
  /** Last settle failure for the item now playing, cleared by the next success. */
  lastError: string | null;
  /** True once streaming gave up on this item. See stoppedReason for the way back. */
  stopped: boolean;
  stoppedReason: StreamStoppedReason;
  /** Title of the `<podcast:valueTimeSplit>` track currently being credited,
   *  or null when the show's own value block is. */
  currentTrack: string | null;
  /**
   * True when what's accruing settles at the next BLOCK CHANGE rather than on
   * `msUntilSettle`.
   *
   * A live Split Kit show pays out when the host moves to the next track — the
   * boundary force-settles — which on a music show is minutes sooner than the
   * ten-minute interval. The countdown is still technically running underneath,
   * but showing it is a readout answering "when does my money move?" with a
   * number that is almost never the answer. Same obligation as the global
   * streaming switch: a settings surface must not state a confident wrong
   * figure about spending.
   */
  settlesOnBlockChange: boolean;
  /** Cover art for the live block being credited, when it ships one. Null for
   *  everything else, so no other surface changes. */
  blockImage: string | null;
  /** Sats that arrived this session, across items. */
  sessionSentSats: number;
  /** What the last payment did not deliver, in words (`missedText`), or null. It is no failure: streaming goes on. */
  short: string | null;
  /**
   * Sats the batch that ended in `lastError` had ALREADY paid before it failed.
   *
   * Scoped to the current item exactly like `lastError`, and 0 whenever there
   * is no error to describe. Non-zero means a partial send: the failure is real
   * and so is the spend, so no surface may say "nothing was sent".
   */
  lastErrorSentSats: number;
  /**
   * `lastError` came from a wallet that never answered, so the sats it names may
   * or may not have gone out. Distinct from `lastErrorSentSats`: that one is
   * about OTHER buckets that definitely paid, this one is about this bucket
   * being unknowable. Either is enough to make "nothing was sent" a lie.
   */
  lastErrorIndeterminate: boolean;
}

/** The show's own part ends before enough of it has played to pay (`STREAM_TRACK_MIN_PLAY_MS`), as
 *  the seconds between two songs do: name no amount for it. */
function inGap(c: StreamContext, l: StreamLedger): boolean {
  if (!l.run || !isShowPart(l.run.target) || c.episode.liveStatus === 'live') return false;
  let next = Infinity;
  for (const w of windowsOf(c) ?? []) if (w.startTime > l.lastPositionSec && w.startTime < next) next = w.startTime;
  return l.run.playedMs + (next - l.lastPositionSec) * 1000 < STREAM_TRACK_MIN_PLAY_MS;
}

function idleNow(c: StreamContext, l: StreamLedger): StreamIdle | null {
  if (c.mode !== 'track') return null;
  // No run: whether the block before is over says nothing of the payee of this one.
  if (!targetKnown(c, liveTargetSnapshot(), l.lastPositionSec, undefined)) return c.episode.liveStatus === 'live' ? 'channel' : 'payee';
  if (l.run?.again) return 'paid';
  // An item whose feed is not read yet has no windows, and that says nothing.
  if (l.run && !l.music && !valueNotRead(c.episode)) return c.episode.liveStatus === 'live' ? 'nosong' : 'music';
  // Null before the first second of an item, and of an amount that was changed in a pause.
  return (l.run ? inGap(c, l) : l.billedMs > 0) ? 'nothing' : null;
}

/** What ends when the block that plays ends. */
function endsNow(c: StreamContext, l: StreamLedger): StreamingStatus['ends'] {
  if (!l.run || l.run.song) return 'track';
  // Live on a music feed with no channel, and it has named no song: one block.
  return c.episode.liveStatus === 'live' && !c.episode.liveValue && !c.splits.size ? 'show' : 'part';
}

export function streamingStatus(): StreamingStatus {
  const cur = useApp.getState().current;
  const currentKey = cur ? itemKey(cur.episode, cur.podcast) : null;
  const isStopped = !!disabledKey && disabledKey === currentKey;
  // With no live context the SETTINGS are still the honest answer to "what is
  // this show streaming?", and this is precisely when the meter is on screen:
  // it renders for a failed settle long after the context that ran it is gone
  // (give-up tears one down, and so does turning streaming off — which is
  // itself a settle edge for the time already listened). Reading the rate off
  // the torn-down context reported `streaming 0 sats/min` over the error, which
  // is false twice: it claims to be streaming, and it names a rate nobody set.
  // Worse, it reported the same 0 for a show still streaming at 10 as for one
  // that is genuinely off, so the readout could not distinguish "paused, and
  // fixing your wallet resumes it" from "off, nothing more will be tried".
  // Memoized by show, so this is at most one localStorage read per show.
  const plan = ctx ? null : cur ? cachedStreamPlan(cur.podcast) : null;
  // The press sends what waits at once, so while it waits for one there is no interval and no
  // next song to name: it is due. A balance under the floor stays, and keeps its countdown.
  const due = !!ctx && !!ledger && (!sounding || pressDue) && payable(ctx, ledger);
  const endSats = ctx && ledger && !due && !inGap(ctx, ledger) ? songCosts(ledger) : 0;
  const owed = ledger ? accruedSats(ledger) : 0;
  const why = ctx && ledger && !endSats ? idleNow(ctx, ledger) : null;
  return {
    active: !!ctx && !!ledger,
    ratePerMin: ctx?.ratePerMin ?? plan?.ratePerMin ?? 0,
    mode: ctx?.mode ?? plan?.mode ?? 'rate',
    amountPerTrack: ctx?.amountPerTrack ?? plan?.amountPerTrack ?? 0,
    endSats,
    ends: ctx && ledger ? endsNow(ctx, ledger) : 'track',
    // Sats that wait or are on their way say more than a reason. "No songs" is one for the whole item,
    // so it stands beside the minutes that were heard before the listener changed to per track.
    idle: why === 'music' || (!owed && !pendingSettles) ? why : null,
    accruedSats: owed,
    msUntilSettle: ledger && !due ? msUntilSettle(ledger) : 0,
    settling: pendingSettles > 0,
    // Scoped to the item it happened on, exactly like `stopped` below.
    lastError: lastErrorKey && lastErrorKey === currentKey ? lastError : null,
    // Same scoping as `lastError` itself — they describe one event, so a
    // partial-send figure must never outlive the error it qualifies and land
    // beside a different item's failure.
    lastErrorSentSats: lastErrorKey && lastErrorKey === currentKey ? lastErrorSentSats : 0,
    lastErrorIndeterminate:
      lastErrorKey && lastErrorKey === currentKey ? lastErrorIndeterminate : false,
    stopped: isStopped,
    stoppedReason: isStopped ? stoppedReason : null,
    // A live show's target comes from the watcher, not from a position window.
    // This line is the only visible proof the redirect is being followed at
    // all — without it, streaming looks identical whether the artist is being
    // paid or not.
    currentTrack: ctx?.liveBucket
      ? ctx.splits.get(ctx.liveBucket)?.title ?? null
      : ctx?.splits.size
        ? splitAt(ctx.splits, useApp.getState().positionSec)?.title ?? null
        : null,
    settlesOnBlockChange: !!ctx?.liveBucket && !due,
    blockImage: (ctx?.liveBucket && ctx.splits.get(ctx.liveBucket)?.image) || null,
    sessionSentSats,
    short: short && short.npub === accountHere() && (ctx || short.key === currentKey) ? missedText(short.legs, IS_ALPHA) : null,
  };
}

/**
 * Notify the UI only when something it renders actually changed.
 *
 * The engine ticks at 1 Hz and `streamingStatus()` returns a fresh object every
 * time, so an unconditional notify re-rendered every subscriber 60×/min. That
 * is not theoretical: `<FullscreenPlayer>` is ALWAYS mounted (translated
 * off-screen when collapsed), so `<StreamMeter>` re-rendered a minute at a time
 * for users who never opened it. The countdown is compared in whole minutes
 * because that is the resolution the meter displays.
 */
let lastSig = '';
function notifyIfChanged() {
  const s = streamingStatus();
  const sig = [
    s.active, s.ratePerMin, s.accruedSats, s.settling, s.stopped, s.stoppedReason,
    s.lastError, s.currentTrack, s.sessionSentSats, Math.ceil(s.msUntilSettle / 60_000),
    // Both are rendered, so both have to be able to wake a subscriber. Art in
    // particular changes on its own schedule: two blocks can share a title
    // (a re-run interstitial) while carrying different covers.
    s.settlesOnBlockChange, s.blockImage,
    // Which amount is on, and what the block that plays costs, are rendered: none may go stale.
    s.mode, s.amountPerTrack, s.endSats, s.ends, s.idle,
    // Both qualify the error line's copy, and neither is implied by
    // `s.lastError`: a batch can fail twice with the identical message while
    // the sats-already-sent figure changes underneath it.
    s.lastErrorSentSats, s.lastErrorIndeterminate, s.short,
  ].join('|');
  if (sig === lastSig) return;
  lastSig = sig;
  observable.notify();
}

/**
 * Key a per-show rate override is stored under.
 *
 * Delegates to `showStorageKey` (`lib/util.ts`) now that the episode-order
 * toggle keys off the same value. Kept as a re-export under this name so every
 * `storage.streaming.*Show*` call site reads the same way it always has, and so
 * a reader here does not have to know the helper moved.
 */
export const streamShowKey = showStorageKey;

/**
 * The rate that applies to a show: the per-show override when one exists —
 * INCLUDING an explicit 0, which means "never stream this show" and has to
 * outrank the global rate — otherwise the global rate, otherwise off.
 *
 * Module-local: `resolveStreamPlan` supersedes it as the public answer, since
 * the rate alone no longer describes what a show is streaming.
 */
function resolveStreamRate(podcast: Podcast | null | undefined): number {
  if (!podcast) return 0;
  const show = storage.streaming.getShow(streamShowKey(podcast));
  if (show !== null) return show;
  return storage.streaming.get() ?? 0;
}

/**
 * What a show is streaming: which amounts, and how much.
 *
 * `ratePerMin` keeps its existing meaning throughout — including as the ON
 * signal (`> 0` means streaming is enabled for this show, `0` means off, and an
 * explicit per-show 0 still outranks a global rate). That stays true with the
 * amount per track alone: the rate is seeded and remembered independently of
 * its switch, so it is still a valid non-zero number, it just isn't what gets
 * charged. With BOTH amounts off nothing can ever be due, so the signal is 0.
 *
 * One signal for "does this show stream" is deliberate: two that could disagree
 * are precisely the ambiguity the tri-state rules in `lib/storage.ts` exist to
 * prevent.
 */
export interface StreamPlan {
  ratePerMin: number;
  mode: StreamMode;
  /** Sats per track, when the mode has them. */
  amountPerTrack: number;
}

export function resolveStreamPlan(podcast: Podcast | null | undefined): StreamPlan {
  const showKey = podcast ? streamShowKey(podcast) : null;
  const mode = storage.streaming.getEffectiveMode(showKey);
  return {
    ratePerMin: mode === 'none' ? 0 : resolveStreamRate(podcast),
    mode,
    amountPerTrack: storage.streaming.getEffectiveAmount(showKey),
  };
}

/**
 * Same answer as resolveStreamRate, memoized for the 1 Hz tick.
 *
 * Invalidated from `onRateChange`, which every setter in `storage.streaming`
 * notifies — so this is exact, not merely fresh-enough. (Known, pre-existing:
 * nothing in the app listens for cross-tab `storage` events, so a rate changed
 * in another tab isn't seen live here either way.)
 */
let rateCache: { showKey: string; plan: StreamPlan } | null = null;

function cachedStreamPlan(podcast: Podcast): StreamPlan {
  const showKey = streamShowKey(podcast);
  if (rateCache && rateCache.showKey === showKey) return rateCache.plan;
  const plan = resolveStreamPlan(podcast);
  rateCache = { showKey, plan };
  return plan;
}

function itemKey(episode: Episode, podcast: Podcast): string {
  return `${podcast.podcastGuid || podcast.id}::${episode.guid || episode.id}`;
}

/** The redirect that a bucket pays: the feed's own answer first, then the saved one. */
function splitOf(c: StreamContext, bucket: string): ValueTimeSplit | undefined {
  return bucket === HOST_BUCKET ? undefined : c.splits.get(bucket) ?? c.owedTo?.get(bucket);
}

/** What goes to the disk for `c`: the sats, the item that earned them, and who each bucket
 *  belongs to. */
function balanceOf(c: StreamContext, l: StreamLedger, how: Pick<StreamBalance, 'open' | 'itemOnly'>): StreamBalance {
  const { episode: e, podcast: p } = c;
  const payees: Record<string, BalancePayee> = { [HOST_BUCKET]: { value: c.value } };
  for (const [bucket, msat] of Object.entries(l.buckets)) {
    const s = msat > 0 ? splitOf(c, bucket) : undefined;
    if (!s || !hasValueRecipients(s.value)) continue;
    payees[bucket] = {
      value: s.value!, title: s.title, feedTitle: s.feedTitle, parentFeedGuid: s.parentFeedGuid, remoteItem: s.remoteItem,
      event: c.liveEvents?.get(bucket), blockType: c.liveBlockTypes?.get(bucket),
    };
  }
  return {
    ...l, ...how, tab: TAB, savedMs: Date.now(), npub: c.npub, payees,
    item: {
      episode: { id: e.id, guid: e.guid, feedId: e.feedId, podcastGuid: e.podcastGuid, title: e.title },
      podcast: { id: p.id, podcastGuid: p.podcastGuid, title: p.title, url: p.url, medium: p.medium },
    },
  };
}

/** The ledger's own fields of a record. */
function ledgerOf({ open: _o, itemOnly: _y, tab: _t, savedMs: _s, npub: _n, item: _i, payees: _p, ...l }: StreamBalance): StreamLedger {
  return l;
}

/** Mirror this page's own ledger to its record. Only while it owns one: a view of what waits
 *  on the disk, written back, would be a second copy of the same sats. */
function persist(c: StreamContext, l: StreamLedger, open = true) {
  if (!owned) return;
  const now = Date.now();
  // Heard with no wallet connected: no debt for the day that one is. An account that left took its
  // wallet along, and that says nothing about what it heard.
  if (!otherAccount(c)) c.noWallet = !pickRail() && !walletIsLate(now);
  if (worthSaving(l)) {
    // Only a write starts the 10 s, so the first seconds heard reach the disk at once.
    lastPersistMs = now;
    storage.streamPending.set(recordId ??= randomId(), balanceOf(c, l, { open, itemOnly: c.noWallet }));
  } else if (recordId) { storage.streamPending.take(recordId); recordId = null; }
}

/** The record of a balance that waits: a new one each time, and `claim` or `sweep` adds them up. */
function leave(c: StreamContext, l: StreamLedger, itemOnly = false) {
  if (accruedSats(l) > 0) storage.streamPending.set(randomId(), balanceOf(c, l, { itemOnly }));
}

/** A ledger's money, gone: every field that says how much, for how long, and heard how. */
const NO_SATS: Pick<StreamLedger, 'buckets' | 'anonMsat' | 'noneMsat' | 'heard' | 'billedMs' | 'timed' | 'run'> = { buckets: {}, anonMsat: {}, noneMsat: {}, heard: undefined, billedMs: 0, timed: {}, run: undefined };

/** This page's own ledger, unless another page took its record (this one was silent for so
 *  long that it read as gone). Then those sats are that page's to send. */
function stillOurs(l: StreamLedger): StreamLedger {
  if (!recordId || storage.streamPending.has(recordId)) return l;
  recordId = null;
  if (ctx) ctx.savedMsat = undefined;
  // The block goes on here, and its minutes stay in `timed`: that page sends them, and the block
  // still costs one fixed amount.
  return { ...l, ...NO_SATS, timed: l.timed, run: l.run };
}

/** The records that this page may take now, its own open one left out. */
function waitingRecords(now: number) {
  const who = { tab: TAB, npub: accountHere(), nowMs: now, playerKey: playerKey() };
  return storage.streamPending.list().filter((r) => r.id !== recordId && balanceWaits(r.balance, who));
}

/** What waits for this item, for the meter. The disk stays the truth: nothing is taken. The
 *  clocks start now, or the time since the pause would count as one large tick. `billedMs`
 *  is kept: it pairs with the sats, so a reload nine minutes in pays in one minute, not ten. */
function viewOf(c: StreamContext, now: number): StreamLedger {
  const mine = waitingRecords(now).flatMap((r) => (r.balance.key === c.key ? [goesOn(c, r.balance)] : []));
  return {
    ...(mine.length ? ledgerOf(mergeBalances(mine)) : createLedger(c.key, now)),
    lastTickMs: now, lastPositionSec: useApp.getState().positionSec, lastSettleMs: now, posCarryMs: 0,
  };
}

/** A record of this item, for the place where the player is now. */
function goesOn(c: StreamContext, b: StreamBalance): StreamBalance {
  return resumeAt(b, useApp.getState().positionSec, c.episode.liveStatus === 'live');
}

/** The receivers that a record names, for the buckets of `c` that no feed names today. */
function owe(c: StreamContext, payees: StreamBalance['payees']) {
  for (const [bucket, { value, title, feedTitle, parentFeedGuid, remoteItem, event, blockType }] of Object.entries(payees ?? {})) {
    if (bucket === HOST_BUCKET) continue;
    (c.owedTo ??= new Map()).set(bucket, { startTime: 0, duration: 0, value, title, feedTitle, parentFeedGuid, remoteItem });
    if (event && !c.liveEvents?.has(bucket)) (c.liveEvents ??= new Map()).set(bucket, event);
    if (blockType && !c.liveBlockTypes?.has(bucket)) (c.liveBlockTypes ??= new Map()).set(bucket, blockType);
  }
}

/** Would a settle send anything? */
function payable(c: StreamContext, l: StreamLedger): boolean {
  return settleBatch(l, { nowMs: Date.now(), force: true, recipientCountFor: (b) => targetFor(c, b).value.recipients.length }).runs.length > 0;
}

/**
 * Sound plays, so this page takes what waits for the item, and its own record is `open` from
 * here on. **A record is removed before its sats count here** (`take`): whoever removes it
 * owns them. At the start the ledger in memory is only a view of those same records, so its
 * sats do not count. What was saved before the last press goes out now; what was saved later
 * (a refused payment) was already tried for that press, and waits for the next one or for
 * the payout clock. **It writes the record again, so `stillOurs` comes first** (`tick`).
 */
function claim(c: StreamContext, now: number, start: boolean) {
  if (!ledger) return;
  const taken = waitingRecords(now)
    .filter((r) => r.balance.key === c.key && (start || r.balance.savedMs < pressAt) && storage.streamPending.take(r.id))
    .map((r) => goesOn(c, r.balance));
  const mine = { ...ledger, ...(start ? NO_SATS : {}), savedMs: now };
  const whole = mergeBalances([mine, ...taken]);
  owe(c, whole.payees);
  const saved: Record<string, number> = start ? {} : { ...c.savedMsat };
  for (const { buckets } of taken) for (const [bucket, msat] of Object.entries(buckets)) saved[bucket] = (saved[bucket] ?? 0) + msat;
  c.savedMsat = saved;
  owned = true;
  ledger = ledgerOf(whole);
  if (start) lastPersistMs = 0; // the view of a paused item used the same clock
  persist(c, ledger);
  if (taken.some((b) => b.savedMs < pressAt) && payable(c, ledger)) pressDue = true;
}

/**
 * At a press: what waits for every OTHER item goes to that item's own receivers, under its
 * own name. The record is the only thing here that names them. `unread` is the item in the
 * player while its feed has not answered: it is paid from the feed, a moment later.
 */
function sweep(unread: string | null, now: number) {
  const byItem = new Map<string, ReturnType<typeof waitingRecords>>();
  for (const r of waitingRecords(now)) {
    const { key, item, itemOnly, savedMs } = r.balance;
    if (!item || itemOnly || savedMs >= pressAt || key === ctx?.key || key === unread || key === disabledKey) continue;
    byItem.set(key, [...(byItem.get(key) ?? []), r]);
  }
  for (const records of byItem.values()) {
    const all = mergeBalances(records.map((r) => r.balance));
    if (!payable(contextOf(all), ledgerOf(all))) continue;
    const taken = records.filter((r) => storage.streamPending.take(r.id)).map((r) => r.balance);
    if (!taken.length) continue;
    const b = mergeBalances(taken);
    const c = contextOf(b);
    maybeSettle(c, ledgerOf(b), true);
    chain = chain.then(() => maybeQueueSummaries(c));
  }
}

/** The context of an item that is not in the player, as its record has it. */
function contextOf(b: StreamBalance): StreamContext {
  const c: StreamContext = {
    key: b.key, episode: b.item!.episode as Episode, podcast: b.item!.podcast as Podcast, value: b.payees![HOST_BUCKET].value,
    ratePerMin: 0, mode: 'rate', amountPerTrack: 0, splits: new Map(), npub: b.npub, sessionId: randomId().slice(0, 8),
    savedMsat: b.buckets, rebuilt: true,
  };
  owe(c, b.payees);
  return c;
}

/** The sound stops: the balance stays on the disk, for whichever page the next press is in. */
function hold() {
  if (owned && ctx && ledger) {
    ledger = stillOurs(ledger);
    persist(ctx, ledger, false);
  }
  owned = false;
  recordId = null;
  pressDue = false;
}

/** The wallet can still come after this press. */
function walletIsLate(now: number): boolean {
  return !pickRail() && now - pressAt < (useApp.getState().walletRestoring ? WALLET_RESTORE_WAIT_MS : WALLET_WAIT_MS);
}

/** Another tab signed in as somebody else. NWC has one connection per device, so it can be theirs now,
 *  and this page sends nothing on it. Spark's wallet is this page's own. */
function isTheirWallet(): boolean {
  const here = useApp.getState().identity?.npub;
  return !!here && here !== storage.npub.get() && pickRail() === 'nwc';
}

/** THE GATE. No payment is queued while this is false: paused, no signal, no wallet yet, or
 *  a ledger that is only a view of the disk. */
function maySend(now: number): boolean {
  return sounding && (owned || !ctx) && !useApp.getState().signalWait && !walletIsLate(now) && !isTheirWallet();
}

/**
 * The choice of the streaming section ("Name on streamed payments"), read from the disk each
 * time: another tab can change it. **Never the boost share choice**, which decided this until
 * 2026-12-24 (Chad, 2026-12-23: "that setting should be set in the streaming section and not
 * rely on the setting in the Boostagram section").
 *
 * It is one of two reasons for a payment without a name. The other is on the sats: time heard
 * as Anonymous or under None stays so (`StreamLedger.anonMsat`, `noneMsat`), whatever the
 * choice is when they go out.
 */
const streamingName = (): StreamName => storage.streamName.get();
/** Anonymous, or None. */
function streamingIsAnonymous(): boolean {
  return streamingName() !== 'name';
}

/**
 * May a payment's public record, or a total of them, go out under the user's own key?
 *
 * **This is NOT `!streamingIsAnonymous()`: all three terms are needed, and none repeats
 * another.** `streamingIsAnonymous` answers a question about ATTRIBUTION — does `sender_id`
 * ride along on the payment — and it reads streaming's own choice and nothing else. The
 * publish question is wider: the user must be posting to Nostr at all, and AS THEMSELVES.
 *
 *  - `shareNostr`: "Don't post", in the boost modal. Without this term, signed, public,
 *    timestamped records go out for the user who chose to publish less, and the on-screen
 *    notice explaining the suppression goes away at the same moment.
 *  - `shareNostrAs !== 'site'`: "Anonymous", in the boost modal. That listener can have "My
 *    name" on streamed payments, so `streamingIsAnonymous` says nothing about them.
 *  - `!streamingIsAnonymous()`: "Anonymous" or "None", in the streaming section. A record is
 *    signed, so the signature is the name that such a payment does not carry.
 *
 * This is the test of the PARKED switch, and `receiptsWithheld` mirrors it. The choice for streamed sats
 * (alpha) is a choice of its own: `recordAs`, lib/nostr/quiet-record-run.ts.
 */
function streamingMayPublish(): boolean {
  return storage.shareNostr.get() && storage.shareNostrAs.get() !== 'site' && !streamingIsAnonymous();
}

/** Who the payment says it's from: name and key, the site's name, or nobody. */
function senderFields(as: StreamName): { sender_name?: string; sender_id?: string } {
  if (as === 'none') return {};
  const anonymous = as === 'anonymous';
  const identity = useApp.getState().identity;
  const typed =
    storage.senderName.get(identity?.npub)
    || identity?.profile?.display_name
    || identity?.profile?.name
    || '';
  return {
    // `resolveSenderName` is the ONE place "From" becomes a wire value, and it
    // owns the anonymous substitution itself — so the typed name is passed
    // through rather than blanked here. Two expressions for one rule is how a
    // later change to it (a length cap, a different substitution) silently
    // misses the unattended payer, the one surface with no confirmation screen.
    sender_name: resolveSenderName(typed, anonymous),
    sender_id: anonymous ? undefined : identity?.pubkey,
  };
}

/**
 * WHAT this bucket's payment is for, as a feed guid and an item guid.
 *
 * One function because two wire formats carry these same two values and MUST
 * agree: the boostagram's `remote_feed_guid`/`remote_item_guid`, and the NIP-73
 * `i` tags on the kind:3369 record. The entire use of a record is that a
 * consumer can filter `#i` and find the payment it describes — two independent
 * derivations is how a track's record comes to name the playlist while the
 * boostagram names the song, with nothing on either side saying so.
 *
 * A track bucket resolves to its `<podcast:valueTimeSplit>` remote item; the
 * host bucket resolves to the show and the episode. Note the record uses the
 * SAME pair the boostagram puts in `remote_*` rather than the boostagram's
 * primary `podcast`/`episode` fields: those name the playlist the listener
 * chose, and the record is about who got paid.
 */
function paymentIds(
  c: StreamContext,
  bucket: string,
): { feedGuid?: string; itemGuid?: string } {
  const split = splitOf(c, bucket);
  if (split) {
    // THREE STATES, exactly as `<FavTrackHeart>` reads them (components/fav-heart.tsx).
    // A host may point a `<podcast:valueTimeSplit>` at a PUBLISHER feed, whose
    // `<podcast:remoteItem>` entries name the real albums — so the wire guid is
    // not always the album, and `resolveOneSplit` records what it learned:
    // `undefined` means nothing was learned (the wire value stands), a string is
    // a recovered album guid that OUTRANKS the wire, and `null` means known
    // unresolvable.
    //
    // `??` alone would be wrong in both directions, and here the cost is
    // permanent: an `i` tag and a kind:33369 `d` address are published, and the
    // summary is monotonic, so an address no client can resolve to an album can
    // never be rewritten downward. On `null` we withhold the id rather than
    // publish one we have already established nobody can open.
    const feedGuid =
      split.parentFeedGuid === null
        ? undefined
        : split.parentFeedGuid ?? split.remoteItem?.feedGuid;
    return { feedGuid, itemGuid: split.remoteItem?.itemGuid };
  }
  // THE CONTAINER IS NOT ALWAYS THE PARENT, and `Episode.podcastGuid` is the
  // only thing that can say so. On every feed whose items are its own the two
  // are the same value, so this is a no-op there. On a `<podcast:medium>musicL`
  // PLAYLIST they are not: the item is a track resolved out of some other
  // artist's album, and `c.podcast` is the curated list the listener opened.
  //
  // Taking the container's guid there names a feed that does not contain the
  // item — an `i` tag and a kind:33369 `d` address no consumer can resolve back
  // to anything. The summary is MONOTONIC, so a wrong address is permanent: it
  // can never be rewritten downward or withdrawn. And it is the exact mistake
  // the split branch above spends twenty lines avoiding, arriving through the
  // one path that has no split to consult.
  return {
    feedGuid: c.episode.podcastGuid ?? c.podcast.podcastGuid,
    itemGuid: c.episode.guid,
  };
}

/**
 * The boostagram for one bucket's payment.
 *
 * For a TRACK bucket this mirrors BoostAllModal exactly: primary fields
 * describe the HOST episode (the playlist the listener actually chose), and
 * `remote_feed_guid`/`remote_item_guid` identify the track. The receiving
 * artist sees the listener's real context rather than their own track
 * mangled into the podcast field, and the host's Helipad can correlate which
 * track earned the payment. Don't "simplify" it by putting the track in the
 * primary fields.
 *
 * `action` is per LEG, and `streamAction` (lib/util.ts) decides it: 'auto' when
 * this leg pays a SONG, 'stream' when it pays the SHOW. Both are Podcasting 2.0
 * words for an unattended payment and 'boost' stays reserved for the button
 * either way, so neither of these reaches a host's boost feed. Confirmed against
 * a real Helipad: 'auto' lands in the Stream tab carrying an AutoBoost marker.
 *
 * It used to be a flat 'auto' on the argument that the word describes CADENCE —
 * 'stream' being the per-minute drip, while we batch on a ten-minute timer
 * (SETTLE_INTERVAL_MS) because a per-minute LNURL invoice per leg is
 * unaffordable on a BOLT11-only rail. That reasoning is real and it is why a
 * music leg is still 'auto', but it made every talk show's ambient payments read
 * as AutoBoosts in a host's stats when what earned them was time on the SHOW.
 * The cost of the change is the known one: a talk show's ten-minute batch now
 * reads as a minute's worth of listening in a receiver that counts by cadence.
 *
 * Read `streamAction`'s comment before touching this — which signals can find a
 * music show is measured there, and the two obvious tests both fail.
 */
function buildBoostagram(c: StreamContext, run: Pick<SettleRun, 'bucket' | 'sats' | 'atPositionSec'>, as: StreamName): Boostagram {
  const { bucket, sats, atPositionSec } = run;
  const { episode, podcast } = c;
  const { feedGuid, itemGuid } = paymentIds(c, bucket);
  return {
    app_name: BRAND.wireName,
    app_version: '0.1.0',
    podcast: podcast.title,
    feedID: boostFeedId(podcast, episode),
    url: boostagramFeedUrl(podcast, COMMUNITY_FEED_PREFIX),
    ts: Math.max(0, Math.floor(atPositionSec)),
    value_msat_total: sats * 1000,
    action: actionFor(c, bucket),
    uuid: randomId(),
    episode: episode.title,
    itemID: boostItemId(episode),
    episode_guid: episode.guid,
    remote_feed_guid: feedGuid,
    remote_item_guid: itemGuid,
    // Split Kit correlation for THIS bucket's block — recorded when the bucket
    // was adopted, because by the time a track's sats settle the watcher has
    // usually moved on. Absent for every other kind of payment, and
    // JSON.stringify drops undefined keys, so those stay byte-identical.
    ...(bucket !== HOST_BUCKET ? c.liveEvents?.get(bucket) ?? {} : {}),
    ...senderFields(as),
    // `false` asks each receiver not to post this payment: with None, and with "Don't post" for
    // boosts, read when this one goes out. The listener's own public record (alpha) changes nothing
    // here: it is quiet, and a receiver's bot would post the payment as a note with their name.
    // Never `true`: no screen asks to post a streamed payment.
    nostr: as === 'none' || !storage.shareNostr.get() ? false : undefined,
  };
}

/** The page for a BoostBox record. A live item has no second to link to, and a rebuilt one cannot say. */
function pageOf(c: StreamContext, atPositionSec: number): string | undefined {
  return boostPageUrl(BRAND.origin, c.podcast, c.episode, c.rebuilt ? 0 : atPositionSec);
}

/** The value block a bucket pays into, and a label for the log. */
function targetFor(c: StreamContext, bucket: string): { value: ValueBlock; label?: string } {
  const split = splitOf(c, bucket);
  // A bucket whose split vanished (cache cleared mid-episode) falls back to the
  // host block rather than stranding sats that were already accrued.
  if (!split || !hasValueRecipients(split.value)) return { value: c.value };
  return { value: split.value!, label: split.title };
}

/**
 * The `action` word this leg's payment carries. One expression, so the
 * boostagram and the kind:3369 record can never disagree about what earned it.
 *
 * **The host-fallback test is the same one `targetFor` makes, and it has to
 * be.** A bucket whose split vanished mid-episode pays the SHOW's block, and a
 * bucket key alone cannot see that — it would keep the song's `blockType` from
 * when the bucket was adopted and label a payment to the host as music. Both
 * functions therefore ask `hasValueRecipients(split.value)`, and they move
 * together.
 */
function actionFor(c: StreamContext, bucket: string): 'stream' | 'auto' {
  const split = splitOf(c, bucket);
  if (!split || !hasValueRecipients(split.value)) return streamAction(c.podcast);
  return streamAction(c.podcast, {
    blockType: c.liveBlockTypes?.get(bucket),
    remoteItemMedium: split.remoteItem?.medium,
  });
}

/** The account of THIS page, whose wallet pays. Another tab can sign in as another account, and only
 *  the disk knows that one. The disk answers while a page load has no account in the store yet. */
const accountHere = (): string | null => useApp.getState().identity?.npub ?? storage.npub.get();

/** What this context heard belongs to an account that is not signed in any more. A listen that
 *  started signed out has no account, and goes on after a sign-in. */
const otherAccount = (c: StreamContext): boolean => !!c.npub && c.npub !== accountHere();

/** One payment in line. */
interface SettleRun {
  bucket: string;
  sats: number;
  /** Some of it waited on the disk, with its receivers (`savedMsat`). */
  saved: boolean;
  /** The part of `sats` that was heard as Anonymous, msat, and the part of that under None. */
  anonMsat: number;
  noneMsat: number;
  atPositionSec: number;
  /** Wall-clock ms this billing window opened, for a refund. */
  windowStartMs: number;
  /** When its sats were heard, for its public record. Absent: it gets none. */
  heard?: HeardSpan;
  /** When the listener last heard the item: a balance that comes back keeps its age. */
  heardMs: number;
  /** The item played to its end (`settlePlayedOut`), when so many ticks were heard. While nothing
   *  was heard since, the player is paused by itself, and not by the listener. */
  atEnd: number | null;
}

/**
 * Give unsent sats back after a failed run.
 *
 * The live ledger when the item still sounds; otherwise a record of its own under the item's
 * key, which waits for the next press like any other. The second path matters: a settle can
 * still be in flight when the listener pauses, moves on or closes the page.
 *
 * What does NOT change: a refund never lands in a DIFFERENT item's accrual, and never goes
 * to another item's receivers, or to another account's balance. **And no debt builds up against a wallet that cannot pay**: a
 * payment that was `tried` when its item was not in the player goes back to that item only, as
 * it always did. So an item that is left behind gets one try, at the next press, and a wallet
 * that is topped up in the evening does not pay a day of listening at once.
 */
function refund(from: StreamContext, run: SettleRun, tried = true) {
  const c = newest(from);
  const { sats, anonMsat, noneMsat } = run;
  const bucket = bucketNow(c, run);
  if (ctx?.key === c.key && owned && ledger && !otherAccount(c)) {
    const l = stillOurs(ledger); // first: it clears `savedMsat` with the sats
    if (run.saved) ctx.savedMsat = { ...ctx.savedMsat, [bucket]: (ctx.savedMsat?.[bucket] ?? 0) + sats * 1000 };
    const split = splitOf(c, bucket);
    if (split && !splitOf(ctx, bucket)) (ctx.owedTo ??= new Map()).set(bucket, split);
    ledger = {
      ...l,
      buckets: { ...l.buckets, [bucket]: (l.buckets[bucket] ?? 0) + sats * 1000 },
      anonMsat: { ...l.anonMsat, [bucket]: (l.anonMsat[bucket] ?? 0) + anonMsat },
      noneMsat: { ...l.noneMsat, [bucket]: (l.noneMsat[bucket] ?? 0) + noneMsat },
      heard: withSpan(l.heard, bucket, run.heard, openAtMs),
    };
    persist(ctx, ledger);
    return;
  }
  const back = { ...createLedger(c.key, run.heardMs), lastPositionSec: run.atPositionSec, lastSettleMs: run.windowStartMs, buckets: { [bucket]: sats * 1000 }, anonMsat: { [bucket]: anonMsat }, noneMsat: { [bucket]: noneMsat }, heard: withSpan(undefined, bucket, run.heard) };
  leave(c, back, tried);
  if (ctx?.key === c.key && !owned) ledger = viewOf(ctx, Date.now());
}

/** The item in the player. */
function playerKey(): string | null {
  const cur = useApp.getState().current;
  return cur ? itemKey(cur.episode, cur.podcast) : null;
}

/**
 * Record a failed settle against the item it happened on.
 *
 * `indeterminate` is carried separately from `message` because the two answer
 * different questions: the message says what went wrong, this says whether the
 * sats may have moved anyway. Defaulted to false so the non-payment failures
 * above (no wallet, rail can't pay) keep their honest "nothing was sent" — a
 * settle that never reached a wallet definitively didn't spend anything.
 *
 * A payment for an item that is NOT in the player (`sweep`, or the last settle of the item
 * before this one) says nothing about the item that is: it neither counts toward its
 * give-up nor covers its message.
 */
function noteFailure(
  c: StreamContext,
  message: string,
  reason: StreamStoppedReason,
  indeterminate = false,
) {
  const inPlayer = c.key === playerKey();
  if (!inPlayer && lastErrorKey === playerKey()) return;
  lastError = message;
  lastErrorKey = c.key;
  lastErrorSentSats = batchSentSats;
  lastErrorIndeterminate = indeterminate;
  if (!inPlayer) return;
  consecutiveFailures++;
  // 'rail-cannot-pay' gives up immediately: it's a capability gap, not a bad
  // moment, so a second attempt is guaranteed to fail identically.
  const giveUp =
    reason === 'rail-cannot-pay' || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
  if (!giveUp) return;
  disabledKey = c.key;
  stoppedReason = reason;
  // One entry per item, not per attempt — a broken wallet must not fill a
  // capped log with noise, but "why did nothing send?" has to be answerable.
  storage.streamed.add(useApp.getState().identity?.npub, {
    ts: Date.now(),
    sats: 0,
    podcastTitle: c.podcast.title,
    podcastGuid: c.podcast.podcastGuid,
    episodeTitle: c.episode.title,
    ok: false,
    error: message,
  });
}

/** What the public record of this run would name if it settles now, and whose it is. Null: none. */
function recordFor(c: StreamContext, run: SettleRun, as: StreamName) {
  const by = recordBy();
  if (!by || !run.heard || as === 'none') return null;
  // Under their own key: all of it heard so, by this account, and the payment carried the name.
  const self = by !== BY_SITE;
  const npub = useApp.getState().identity?.npub;
  if (self ? run.heard.by !== by || as !== 'name' : run.heard.by !== BY_SITE && run.heard.by !== npub) return null;
  const split = splitOf(c, run.bucket);
  if (split && !hasValueRecipients(split.value)) return null;
  const place = paidPlaces(c, paymentIds(c, run.bucket), split, COMMUNITY_FEED_PREFIX);
  return place && { self, place, feedTitle: split?.feedTitle ?? c.podcast.title };
}

/**
 * Keep the public record (kind 3369) of a payment that SETTLED. `lib/nostr/quiet-record-run.ts`
 * signs it and sends it, now or when it can; docs/value-playback.md has the design.
 *
 * Called from runSettle's success branch and nowhere else: a record says that money moved, and a
 * wallet that never answered (NIP-47 timeout) may have paid or not. A signed record cannot be
 * taken back, so an unknown result gets none, and the amount is the sum of the legs that paid.
 *
 * No record at all (`recordFor`):
 *  1. **The person did not choose one**, or the payment says nothing ("None"): `recordBy`. A
 *     payment without a name never gets a record under the person's key: the signature IS the
 *     pubkey. Under "Anonymous" the site signs, and nothing about the person goes in.
 *  2. **Its sats were not heard under that choice** (`run.heard`, `markHeard`), or by another account.
 *  3. **It names no public feed** (`paidPlaces`), or its ids and its receivers disagree: the song's
 *     guid with the show's value block.
 *
 * TOTAL BY CONSTRUCTION, and that stands between a bookkeeping bug and a money bug: the call is
 * inside runSettle's `try`, whose `catch` REFUNDS. A throw from here would credit sats that have
 * left the wallet, and the next settle would pay them again.
 */
function noteRecord(c: StreamContext, run: SettleRun, results: BoostResult[], sent: Boostagram, as: StreamName) {
  try {
    const { identity } = useApp.getState();
    const record = recordFor(c, run, as);
    const msat = paidSats(results) * 1000;
    if (!record || !run.heard || msat <= 0) return;
    const { self, place } = record;
    // For the parked totals (kind 33369): one address for each feed, named by the feed.
    if (self) (c.summarizedFeeds ??= new Map()).set(place.feed, record.feedTitle);
    const facts = { at: Math.floor(Date.now() / 1000), msat, action: actionFor(c, run.bucket), ...place };
    keepQuietRecord(!self || !identity ? { as: 'site', npub: identity?.npub ?? null, ...facts } : {
      as: 'self',
      npub: identity.npub,
      pubkey: identity.pubkey,
      start: Math.floor(run.heard.from / 1000),
      end: Math.floor(run.heard.to / 1000),
      position: sent.ts,
      app: sent.app_name,
      name: sent.sender_name,
      // A pause puts sats on the disk too, so only their time says if they are of an older listen.
      session: run.heard.from < (c.openedMs ?? 0) ? undefined : c.sessionId,
      ...facts,
    });
  } catch (e) {
    console.warn('[3369] record skipped', (e as Error)?.message ?? e);
  }
}

/** A payment settled, and some of its legs did not: the meter says so until the next one. */
function saysShort(c: StreamContext, results: BoostResult[], npub: string | null) {
  const legs = results.filter((r) => !r.ok);
  if (legs.length) short = { key: c.key, npub, legs: [...(short?.npub === npub ? short.legs : []), ...legs] };
}

/**
 * One page at a time works on the list of missed shares. The disk alone cannot say who came first: two tabs are two
 * processes, each sees the other's write a moment later, and a press in both at once paid twice (`e2e:heldsats` 23).
 * A browser with no locks (an address with no https, an old Safari) works at once, as with one tab.
 */
async function oneTabAtATime(work: () => unknown): Promise<void> {
  if (navigator.locks) await navigator.locks.request('bmb:stream_missed', async () => { await work(); });
  else await work();
}

/**
 * On alpha, the shares that surely did not arrive go on the list with "Try all again once" (`tryMissedAgain`).
 * Only those of a run that is NOT given back (`refund`): these sats were debited, and no settle sends them again.
 *
 * TOTAL BY CONSTRUCTION, for the reason that `noteRecord` gives: it stands in the same `try`.
 */
function listMissed(c: StreamContext, run: SettleRun, results: BoostResult[], as: StreamName, npub: string | null) {
  if (!IS_ALPHA) return;
  try {
    const now = Date.now();
    const all = targetFor(c, run.bucket).value.recipients;
    const shares = missedLegs(results, true).map((r): MissedShare => {
      const msat = r.sats * 1000;
      const whole = balanceOf(c, { ...createLedger(c.key, now), buckets: { [run.bucket]: msat }, lastPositionSec: run.atPositionSec }, {});
      // A song whose receivers are gone was paid as the show's own part (`targetFor`).
      const bucket = whole.payees![run.bucket] ? run.bucket : HOST_BUCKET;
      const payee = whole.payees![bucket]!;
      const value = { ...payee.value, recipients: [{ ...r.recipient, split: 100 }] };
      const name = payeeNameKey(r.recipient);
      return {
        id: [payeeId(r.recipient), c.key, bucket].join(' '),
        balance: {
          ...whole,
          npub: npub ?? undefined,
          buckets: { [bucket]: msat },
          anonMsat: as === 'name' ? {} : { [bucket]: msat },
          noneMsat: as === 'none' ? { [bucket]: msat } : {},
          // The show's block is not needed for a song, and a record has one (`contextOf`): it names this receiver too.
          payees: { [HOST_BUCKET]: { value }, [bucket]: { ...payee, value } },
        },
        why: missedCode(r),
        times: 1,
        ...(all.filter((x) => payeeNameKey(x) === name).length === 1 ? { alone: true } : {}),
      };
    });
    if (!shares.length) return;
    // Never awaited by the line of payments: a page that tries the list holds the lock while it pays.
    void oneTabAtATime(() => storage.streamMissed.add(npub, shares)).then(() => observable.notify(), notListed);
  } catch (e) {
    notListed(e);
  }
}

const notListed = (e: unknown) => console.warn('[streaming] a missed share was not noted', (e as Error)?.message ?? e);

async function runSettle(c: StreamContext, run: SettleRun) {
  const { bucket, sats } = run;
  // Its account left while it stood in line, or the wallet did: it waits for that account.
  if (otherAccount(c) || isTheirWallet()) {
    refund(c, run, false);
    return;
  }
  // The listener paused while it stood in line. A payment that is on its way is not stopped;
  // this one is not on its way yet, so it waits for the next press. The last item stops by
  // itself at its end: nobody paused there. When something played since, the next item or this
  // one again, a pause is the listener's.
  if (!useApp.getState().isPlaying && !(run.atEnd === heardTicks && c.key === playerKey())) {
    refund(c, run, false);
    return;
  }
  const rail = pickRail();
  if (!rail) {
    refund(c, run);
    noteFailure(c, 'no wallet connected', 'failures');
    return;
  }
  const { value, label } = targetFor(c, bucket);
  // Spark is BOLT11-only, so a value block of nothing but node pubkeys (by
  // ADDRESS: feeds label Lightning addresses `node` too) can never be paid
  // from it — no amount of retrying changes that, and telling the
  // user to change the rate just loops them through the same failure.
  if (rail === 'spark' && value.recipients.every(needsKeysend)) {
    refund(c, run);
    noteFailure(
      c,
      "this show pays Lightning nodes directly, which the Spark wallet can't send",
      'rail-cannot-pay',
    );
    return;
  }
  // Set before the throw below so the catch can tell a wallet that REFUSED from
  // one that never answered. It can't be recovered from the Error — the two
  // arrive as the same string — and `results` is out of scope by then.
  let indeterminate = false;
  // Decided here, at the moment it goes out, so a press on Anonymous counts for a payment that
  // stands in line or that waited since yesterday. The other way round it does not: sats that
  // were heard as Anonymous go out without a name after a press on "My name" too. None as well.
  const as = saysLess(streamingName(), run.noneMsat > 0 ? 'none' : run.anonMsat > 0 ? 'anonymous' : 'name');
  const npub = c.npub ?? useApp.getState().identity?.npub ?? null;
  try {
    const boostagram = buildBoostagram(c, run, as);
    const results = await sendBoost({
      value,
      totalSats: sats,
      boostagram,
      // The feed that holds `episode_guid`, for an LNURL leg's BoostBox
      // record — never a track bucket's feed, which rides in remote_*.
      feedGuid: c.episode.podcastGuid ?? c.podcast.podcastGuid,
      boostLink: pageOf(c, run.atPositionSec),
      rail,
    });
    if (!paidAny(results)) {
      indeterminate = settleMayHavePaid(results);
      if (!failedRunIsRefundable(indeterminate)) listMissed(c, run, results, as, npub);
      throw new Error(results.find((r) => r.error)?.error || 'no recipient could be paid');
    }
    if (c.key === playerKey()) consecutiveFailures = 0;
    if (lastErrorKey === c.key) clearLastError();
    // What arrived, not what was asked for: a leg that failed, or gave no answer, is in none of the three.
    const paid = paidSats(results);
    sessionSentSats += paid;
    batchSentSats += paid;
    storage.streamed.add(npub, {
      ts: Date.now(),
      sats: paid,
      podcastTitle: c.podcast.title,
      podcastGuid: c.podcast.podcastGuid,
      // The track title when a valueTimeSplit earned it, so the log says who
      // was actually paid rather than crediting everything to the playlist.
      episodeTitle: label ?? c.episode.title,
      ok: true,
    });
    // Inside the paidAny() gate on purpose — see noteRecord, which swallows
    // everything precisely because this sits inside a try whose catch refunds
    // the bucket. Last in the branch so the local log is already written
    // whatever happens here.
    noteRecord(c, run, results, boostagram, as);
    saysShort(c, results, npub);
    listMissed(c, run, results, as, npub);
  } catch (e) {
    // A partial failure never lands here — paidAny() means money moved, and
    // re-sending the whole batch to recover one failed leg would pay the
    // others twice.
    //
    // Nor is a wallet that never ANSWERED refunded: it may have paid, and the
    // next window would send the same sats again. `failedRunIsRefundable`.
    // The sats stay debited; `noteFailure` still counts the run and tells the
    // user the payment may have gone through.
    // An account that left did not fail: its sats wait as they were, and the
    // next account reads nothing of it.
    const left = otherAccount(c);
    if (failedRunIsRefundable(indeterminate)) refund(c, run, !left);
    if (!left) noteFailure(c, getErrorMessage(e, 'streaming payment failed'), 'failures', indeterminate);
  }
}

/**
 * Settle if the plan says to, then queue the payment.
 *
 * **The ledger is debited synchronously, before the payment is awaited.** This
 * is the ordering rule of the whole file: crediting the deduction after the
 * await leaves the same sats sitting in the ledger for the next tick to spend
 * again — a real double-spend, not a rounding error. The cost of this
 * direction is that a payment which fails has to be refunded (above), and one
 * that dies with the tab is simply lost. Losing sats is recoverable; sending
 * them twice from someone's wallet is not.
 *
 * **Every caller stands behind `maySend`**, and this is the one place that queues a payment.
 */
function maybeSettle(c: StreamContext, l: StreamLedger, force: boolean, atEnd = false): StreamLedger {
  // The settle interval belongs to the BATCH and each bucket's floor belongs to
  // the BUCKET — settleBatch enforces both, and the split is deliberate. This
  // used to be a loop over settlePlan here, which failed the interval gate for
  // every bucket after the first; see the note on settleBatch.
  //
  // A track that only got 40 seconds of play stays under its floor and CARRIES,
  // across the rest of the episode and across replays (the bucket key is the
  // track's guid), so a short track eventually gets paid rather than being
  // rounded away every batch — and no artist is paid dust at a full routing fee.
  const { runs, nextLedger } = settleBatch(l, {
    nowMs: Date.now(),
    force,
    recipientCountFor: (bucket) => targetFor(c, bucket).value.recipients.length,
  });
  if (!runs.length) return l;
  // The line about the payment before these ends here. Payments that are still under way keep theirs.
  if (!pendingSettles) short = null;
  // Debited and persisted synchronously, BEFORE any payment is awaited. The
  // chain callbacks below can only run on a later microtask, so there is no
  // window in which the same sats are both owed and in flight. A swept balance is off the
  // disk already; what stays of it is under the floor.
  if (c === ctx) persist(c, nextLedger); else leave(c, nextLedger);
  const atPositionSec = nextLedger.lastPositionSec;
  // Captured from the ledger BEFORE settleBatch stamped the new one: by the time a
  // chained settle runs, `ledger` has moved on.
  const windowStartMs = l.lastSettleMs;
  const heardMs = l.lastTickMs;
  // "How much did THIS batch already pay before it failed" — so it resets at the
  // batch boundary, and does so as a link in `chain` rather than here. Enqueue
  // order is not run order: a batch queued while an earlier one is still
  // settling would otherwise zero the count mid-flight and the meter would
  // under-report what the earlier batch had sent.
  chain = chain.then(() => {
    batchSentSats = 0;
  });
  for (const { bucket, sats, anonMsat, noneMsat, heard } of runs) {
    const run = { bucket, sats, anonMsat, noneMsat, heard, atPositionSec, windowStartMs, heardMs, atEnd: atEnd ? heardTicks : null, saved: !!c.savedMsat?.[bucket] };
    if (run.saved) c.savedMsat = { ...c.savedMsat, [bucket]: 0 };
    pendingSettles++;
    chain = chain
      .then(() => runSettle(newest(c), { ...run, bucket: bucketNow(newest(c), run) }))
      .finally(() => {
        pendingSettles--;
        notifyIfChanged();
      });
  }
  return nextLedger;
}

/**
 * Hand this listen's feed ids to the kind:33369 summary queue.
 *
 * The guards are `noteRecord`'s, plus one: **summaries require
 * receipts.** A summary is derived from receipts, so with receipts off there is
 * nothing new to derive from and the only effect would be republishing an
 * unchanged total — which the predicate refuses anyway, after paying for two
 * relay reads to find out.
 *
 * Re-read here rather than captured when the receipt was published, because a
 * listener may turn either switch off mid-listen and the honest reading of that
 * is "stop", not "finish what was queued".
 *
 * Total by construction, for the same reason `noteRecord` is — and the
 * reason is now stronger. `releaseContext` queues this as a link in the settle
 * `chain` rather than calling it on the tick, so a throw would reject `chain`
 * and take every later settle down with it, not just the current tick.
 */
function maybeQueueSummaries(c: StreamContext) {
  try {
    const feeds = c.summarizedFeeds;
    if (!feeds?.size) return;
    if (!storage.streamReceipts.get()) return;
    if (!storage.streamSummaries.get()) return;
    if (!streamingMayPublish()) return;
    if (!canSignUnattended()) return;
    const identity = useApp.getState().identity;
    if (!identity?.pubkey) return;
    queueSummaryUpdate({
      ids: Array.from(feeds, ([id, label]) => ({
        id: `podcast:guid:${id}`,
        idKind: 'podcast:guid',
        label,
      })),
      pubkey: identity.pubkey,
      relays: resolvePublishRelays(identity),
      mayPublish: streamingMayPublish,
    });
  } catch (e) {
    console.warn('[33369] summaries not queued', e);
  }
}

/**
 * Tear down the current item.
 *
 * `settle: true` for the real edges — item change, streaming turned off,
 * playback no longer eligible — where the listener has finished with this item
 * and what they owe should go out under its own metadata. **Only while the player
 * sounds** (`maySend`): paused, the balance waits on the disk for the next press.
 *
 * `settle: false` for engine shutdown, and that is not a detail. `<Player>`'s
 * cleanup runs on every Fast Refresh, so a settling teardown means editing a
 * comment fires a real Lightning payment. It is the same argument onPageHide
 * already makes: a payment started while we're being torn down can't be
 * observed, and one sent without its deduction recorded is the double-spend
 * this whole file is ordered to prevent. Nothing is lost — the balance waits on
 * the disk for the next press.
 */
function releaseContext(settle: boolean) {
  // A block that had no end here was left, also when the player is paused.
  if (settle && ledger) ledger = leaveSong(stillOurs(ledger));
  if (settle && ctx && ledger && maySend(Date.now())) ledger = maybeSettle(ctx, ledger, true);
  // Queue the kind:33369 summaries for the feeds this listen actually paid.
  //
  // **Gated on `settle` for the same reason the settle itself is.** The
  // `settle: false` path is engine shutdown, and <Player>'s cleanup runs on
  // every Fast Refresh — a summary pass there means editing a comment fires a
  // signature request and a pair of relay writes, which is the dev-loop
  // version of the bug that makes teardown non-settling.
  //
  // Queued as a LINK IN `chain`, after the settles above, not on this tick.
  //
  // `summarizedFeeds` is written inside `noteRecord`, which runs inside
  // `runSettle` — and `maybeSettle` only ENQUEUES that. Reading the map here
  // synchronously therefore misses the release settle's feeds, and when the
  // release settle is the listen's ONLY settle the map is still empty, so
  // `maybeQueueSummaries` hits `if (!feeds?.size) return` and queues nothing at
  // all. That is not an edge case: STREAM_SETTLE_INTERVAL_MS is ten minutes of
  // billed playback, so every listen shorter than that has exactly one settle.
  // The map is per-context and starts empty each time, so "the next listen picks
  // it up" does not rescue it either — a listener who works in short sessions
  // would never publish a summary at all.
  //
  // Chaining is enough, and does not need the publish to have landed: the
  // `summarizedFeeds.set` is synchronous inside `noteRecord`, ahead of
  // the fire-and-forget relay write. `ctx` is captured because it is nulled
  // below, before the callback runs. `maybeQueueSummaries` is total by
  // construction, which matters more here than it did on the tick: a throw would
  // now reject `chain` and take every later settle with it.
  if (settle && ctx) {
    const summarized = ctx;
    chain = chain.then(() => maybeQueueSummaries(summarized));
  }
  hold();
  ctx = null;
  ledger = null;
  // Per-item state dies with the item: a single failure here plus a single
  // failure on the next item must not add up to a give-up on the next item.
  consecutiveFailures = 0;
  // The meter subscribes to this observable and tick() only notifies while a
  // context is live — without this, going inactive would leave the last
  // accrual painted on screen forever.
  notifyIfChanged();
}

/**
 * Open the item in the player. The ledger is a VIEW of what waits on the disk for it, until
 * sound plays and `claim` takes it.
 *
 * Records end here, as they always did: one over a day old (`isStaleLedger`; not this item's
 * own, heard in this page), and what this page left of another item that no press can send,
 * because no bucket is over the floor or because it is for that item only.
 *
 * `now` is the tick's own. Read again here it could be a millisecond later: the first second counts
 * from the tick, so it was "heard before the opening", and its record lost the session (`noteRecord`).
 */
function openContext(c: StreamContext, now: number) {
  // Fire-and-forget: the first ticks accrue to the host while this resolves,
  // which is the right default and costs at most a second or two of a long
  // episode. Guarded on identity so a resolve landing after the user has
  // skipped away can't retarget the item now playing.
  if (c.episode.valueTimeSplits?.length) startSplitLoad(c, 0);
  for (const { id, balance: b } of storage.streamPending.list()) {
    // Another account heard it, and its press can send it.
    if (b.npub && b.npub !== accountHere() && !isStaleLedger(b, now)) continue;
    const left = b.tab === TAB && b.key !== c.key;
    const spent = left && (b.itemOnly || !b.item || !payable(contextOf(b), ledgerOf(b)));
    if (spent || (isStaleLedger(b, now) && (left || b.tab !== TAB))) storage.streamPending.take(id);
  }
  c.npub = accountHere() ?? undefined;
  // `randomId`, not `crypto.randomUUID`: this runs from the bare
  // `setInterval(tick)` callback with no `try` above it, and `randomUUID` is
  // secure-context-only. Over `http://<LAN-IP>` a bare call throws before
  // `ctx = c`, so every later tick fails the same way and the engine accrues
  // nothing, pays nothing and says nothing.
  c.sessionId = randomId().slice(0, 8);
  c.openedMs = now;
  ledger = viewOf(c, now);
  ctx = c;
}

/** Does sound play, and did a press bring it? See `sounding`. */
function noteSound(st: ReturnType<typeof useApp.getState>, key: string | null, now: number) {
  const moved = key === seenKey && st.positionSec > seenPos;
  if (key !== seenKey && short && short.key !== seenKey) short = null;
  seenKey = key;
  seenPos = st.positionSec;
  if (!st.isPlaying) {
    if (sounding) hold();
    sounding = false;
  } else if (!sounding && !st.signalWait && !st.jumping && moved) {
    sounding = true;
    if (pressed) { pressAt = now; sweepAtMs = now; }
    pressed = false;
  }
}

/**
 * Count what played since the last call into the ledger, and say who is paid at this place. The
 * tick and the end of an item are its two callers.
 */
function countTo(c: StreamContext, now: number, positionSec: number, playing: boolean, heard: StreamName): string | null {
  const live = c.episode.liveStatus === 'live';
  const target = liveTargetSnapshot();
  const windows = windowsOf(c) ?? [];
  // Per minute, a long tick goes to the target at its end, as it always has.
  const edges = !live && c.mode === 'track' ? windows.flatMap((w) => [w.startTime, w.startTime + w.duration]) : [];
  const music = playsMusicNow(c);
  let save = false;
  const before = ledger?.billedMs ?? 0;
  for (const at of ledger ? tickSteps(ledger, now, positionSec, edges) : []) {
    const allocation = allocationAt(c, at.positionSec);
    const redirect = allocationTrackBucket(allocation);
    c.song = playsSong(c, redirect);
    const part = live ? null : partStart(windows, at.positionSec);
    const counted = streamTick({ ...ledger!, playBankMs }, {
      ...at,
      playing,
      mode: c.mode,
      ratePerMin: c.ratePerMin,
      amountPerTrack: c.amountPerTrack,
      allocation,
      anonymous: heard !== 'name',
      none: heard === 'none',
      song: c.song,
      own: live ? !target?.noTalk : part !== null,
      known: targetKnown(c, target, at.positionSec, ledger!.run),
      startSec: live ? null : splitAt(c.splits, at.positionSec)?.startTime ?? part ?? 0,
      payee: live ? segmentPayees(c, redirect) : undefined,
      music,
    });
    const elapsedMs = counted.ledger.billedMs - ledger!.billedMs;
    ledger = heardBy ? markHeard(ledger!, counted.ledger, { allocation, fromMs: at.nowMs - elapsedMs, toMs: at.nowMs, openMs: openAtMs, by: heardBy }) : counted.ledger;
    playBankMs = ledger.playBankMs;
    save ||= counted.save;
  }
  if ((ledger?.billedMs ?? 0) > before) heardTicks += 1;
  // A fixed amount is money, and so is the mark that hides it: don't wait for the 10 s
  // cadence, or a reload inside that gap loses it, or sends it with the name.
  if (save && ledger) persist(c, ledger);
  return allocationTrackBucket(allocationAt(c, positionSec));
}

/** What plays ended with its item, or with its live show: its last block earned the fixed amount. */
function endsWithItem(l: StreamLedger, now: number): StreamLedger {
  const next = endSong({ ...l, playBankMs }, now);
  playBankMs = next.playBankMs;
  return next;
}

function tick() {
  const st = useApp.getState();
  const cur = st.current;
  const key = cur ? itemKey(cur.episode, cur.podcast) : null;
  const now = Date.now();
  noteSound(st, key, now);
  // The second before a press was heard under the choice before it, so both ticks count.
  const name = streamingName();
  const heard = saysLess(name, wasHeard);
  wasHeard = name;
  // A change of the choice, the name or the account ends the stretch: this second is in none.
  const by = recordBy();
  if (by !== heardBy) { heardBy = by; openAtMs = by ? now : Infinity; }

  // Whatever the current item is, decide whether it's streamable at all.
  let next: StreamContext | null = null;
  /** Streaming is on for the item, but its feed has not said yet whom it pays. */
  let unread: string | null = null;
  const liveTarget = liveTargetSnapshot();
  if (cur && key && key !== disabledKey) {
    // On a live show the watcher has overwritten `episode.value` with the
    // artist's block so boosts follow it — so the HOST bucket's own target has
    // to come from the pre-swap block it kept, or the show's share would be
    // paid to whichever artist was on when the context opened.
    const value = liveTarget && liveTarget.guid === cur.episode.guid
      ? liveTarget.hostValue ?? cur.podcast.value
      // `payableValue`, never `episode.value ?? podcast.value`: on a PLAYLIST the
      // container's block belongs to the CURATOR, and this payer spends on a
      // timer with no confirmation step in front of it — so the wrong-payee
      // mistake the boost modal would at least render to somebody would here be
      // made six times an hour with nobody looking.
      : payableValue(cur.episode, cur.podcast);
    const plan = cachedStreamPlan(cur.podcast);
    const rate = plan.ratePerMin;
    // Live streams are the NIP-57 zap path (see the boost modal's live branch);
    // they have no finite position to meter against and their value block is
    // synthesized per-viewer.
    // A 'pending' live item is scheduled, not broadcasting — there is nothing
    // playing, so metering it would bill wall-clock against silence.
    //
    // AN ENDED BROADCAST IS INELIGIBLE FOR THE SAME REASON, and expressing it
    // here rather than as its own branch is the whole change: an item that
    // stops being eligible already falls out of `next`, and the line below
    // turns that into `releaseContext(true)` — a force settle under the item's
    // OWN metadata, with the kind:3369 record and the kind:33369 summary that
    // go with it. No new control flow, and no second settle path to keep in
    // step with the first.
    //
    // Without it the context stays open on a finished show. Nothing accrues —
    // a dead stream stops advancing `positionSec` and `accrue` charges
    // `min(wall Δ, position Δ)` — but the remainder sits unsettled until the
    // listener happens to pause or navigate, so the artist is paid late for
    // no reason. `liveEndedGuid()` is only set after two consecutive polls
    // agreed, so a feed that drops its live item for one regeneration cannot
    // close a show somebody is still listening to.
    const eligible =
      rate > 0
      && !isLiveStreamId(cur.episode.guid)
      && cur.episode.liveStatus !== 'pending'
      && liveEndedGuid() !== cur.episode.guid
      && hasValueRecipients(value);
    if (rate > 0 && !hasValueRecipients(value)) unread = key;
    if (eligible) {
      // Nothing to say on a live item, or while the item's feed is not read (`valueNotRead`).
      const windows = cur.episode.liveStatus || valueNotRead(cur.episode) ? undefined : windowsKey(cur.episode.valueTimeSplits);
      next = {
        windows,
        key,
        episode: cur.episode,
        podcast: cur.podcast,
        value: value!,
        ratePerMin: rate,
        mode: plan.mode,
        amountPerTrack: plan.amountPerTrack,
        // Populated asynchronously below. Until it lands, ticks accrue to the
        // host — correct rather than merely convenient: with no resolved
        // redirect, the show's own value block IS the target.
        splits: songsIn(splitCache.get(splitCacheKey(cur.episode), Date.now())?.value ?? []),
      };
    }
  }

  // The account changed: what it heard waits on the disk for it (`balanceWaits`), and the item opens
  // again for whoever is here now.
  if (ctx && otherAccount(ctx)) releaseContext(false);
  // Item changed, or streaming was turned off — settle the old item under its
  // OWN metadata before anything else happens.
  if (ctx && (!next || next.key !== ctx.key)) {
    // The broadcast is over, and the listener was there: its last block ended.
    if (ledger && owned && key === ctx.key && liveEndedGuid() === ctx.episode.guid) ledger = endsWithItem(ledger, now);
    releaseContext(true);
  }
  // Rate, mode and amount can all change mid-listen; keep the context's copies
  // live so the meter and the accrual agree.
  if (ctx && next) {
    // Not from a live show to its recording under one guid: the songs of the show did play.
    if (next.windows !== undefined && ctx.windows !== next.windows && !ctx.episode.liveStatus) {
      const { episode, windows, splits } = next;
      // Not resolved yet: the payee of a song is its album's, so none is taken from the window itself.
      const raw = (episode.valueTimeSplits ?? []).map((w) => (w.remoteItem ? { ...w, value: undefined } : w));
      const c = correct(ctx, splits.size ? [...splits.values()] : raw, { episode, windows });
      if (episode.valueTimeSplits?.length) startSplitLoad(c, 0);
    }
    ctx.ratePerMin = next.ratePerMin;
    ctx.mode = next.mode;
    ctx.amountPerTrack = next.amountPerTrack;
  } else if (next) openContext(next, now);

  // First of all: a page that slept can have lost its record to another page, which sent it.
  if (owned && ledger) ledger = stillOurs(ledger);
  if (sounding && ctx && !owned) claim(ctx, now, true);
  if (now >= sweepAtMs && maySend(now) && pickRail()) {
    const again = now - pressAt > STREAM_OWNER_SILENT_MS;
    if (again && ctx) claim(ctx, now, false);
    sweep(unread, now);
    sweepAtMs = again ? Infinity : pressAt + STREAM_OWNER_SILENT_MS + TICK_MS;
  }
  if (!ctx || !ledger) return;

  // Adopted per tick rather than on the watcher's callback: the context may not
  // exist when a target lands, and re-reading here is what makes the two
  // independent timers agree without either owning the other.
  adoptLiveTarget(ctx, liveTarget);

  // The press lets this item's own balance out, before the second that has just played is
  // added to it. The songs come first: a bucket whose song is not read yet would go to the
  // receiver that the record names, and the feed's own answer is the better one.
  if (pressDue && maySend(now) && !ctx.splitsLoading) {
    pressDue = false;
    ledger = maybeSettle(ctx, ledger, true);
  }

  // A WAIT FOR THE SIGNAL IS SILENCE UNDER `isPlaying` (`useSignalWait`): nothing is
  // counted and nothing is sent, because a payment needs the same network.
  // Nothing is counted either while a jump is not done (`jumping`): the bar names a place that
  // nobody hears. Sats that were heard before it may go out.
  const playing = st.isPlaying && !st.signalWait && !st.jumping;
  // A split load that failed or came back incomplete is asked again while the
  // item plays (finding 8). Sats accrued before it lands stay with the host.
  if (playing && ctx.splitRetry && splitRetryDue(ctx.splitRetry.nextAtMs, now, st.isPlaying, !!ctx.splitsLoading)) {
    startSplitLoad(ctx, ctx.splitRetry.retries + 1);
  }
  const track = countTo(ctx, now, st.positionSec, playing, heard);

  // A valueTimeSplit boundary is a settle edge too: the track the money was
  // accruing for has ended, and holding its bucket until an unrelated ten-minute
  // mark is what splits one track's payment into two. Evaluated AFTER the tick is
  // counted, so the straddling second lands on the incoming track first (the pinned
  // boundary rule) and the outgoing bucket is complete when it pays.
  const trackChanged = ctx.lastTrack !== undefined && ctx.lastTrack !== track;

  // Kept through a wait, so a seek made in it still settles the song it left.
  if (!st.signalWait) ctx.lastTrack = track;

  // A pause is no settle edge (Chad, 2026-12-22): `noteSound` put the balance on hold
  // before this line, and the press sends it.
  if (maySend(now) && !pressDue) ledger = maybeSettle(ctx, ledger, trackChanged);

  if (now - lastPersistMs >= PERSIST_EVERY_MS) {
    // Paused, the meter shows what waits: another tab can have sent it since.
    if (owned) persist(ctx, ledger);
    else { ledger = viewOf(ctx, now); lastPersistMs = now; }
  }
  notifyIfChanged();
}

/**
 * An item played to its END: its last block earned its fixed amount, and its balance goes out now.
 * Nothing plays after the last one, and that is not a listener's pause, so there may be no
 * press after it.
 *
 * Called by `<Player>` in the event that ends the item, before the next one is in the store.
 * `atSec` is the element's own place: the store's can be a second old, or already the next
 * item's. **A slider dragged to the end fires the same event**, and `countTo` sees the jump.
 * `whole: false` = what ended was a trailer, not the item.
 */
export function settlePlayedOut(item: { episode: Episode; podcast: Podcast }, atSec: number, whole = true) {
  const now = Date.now();
  if (!ctx || !ledger || ctx.key !== itemKey(item.episode, item.podcast)) return;
  ledger = stillOurs(ledger);
  // An audio stream that drops fires it too, and that is no end of a live show.
  if (owned && whole && ctx.episode.liveStatus !== 'live') {
    countTo(ctx, now, atSec, true, saysLess(streamingName(), wasHeard));
    ledger = endsWithItem(ledger, now);
    persist(ctx, ledger);
  }
  if (maySend(now)) ledger = maybeSettle(ctx, ledger, true, true);
}

/**
 * Persist on the way out. Deliberately does NOT try to settle: a payment
 * started here cannot finish, and firing one we can't observe is how a
 * settlement gets sent without the deduction ever being recorded. The accrual
 * survives on disk, no longer `open`, and waits there for a press. A page that comes back
 * (bfcache) goes on with the same record, unless another page took it.
 */
function onPageHide() {
  if (!owned || !ctx || !ledger) return;
  ledger = stillOurs(ledger);
  persist(ctx, ledger, false);
}

function clearLastError() {
  lastError = null;
  lastErrorKey = null;
  // Cleared with the error they qualify. Leaving them set would caption the
  // NEXT failure with the previous one's partial-send figure.
  lastErrorSentSats = 0;
  lastErrorIndeterminate = false;
}

// --- "Try all again once" (alpha) -----------------------------------------------------------------

/** What the press is doing, and what it came to. For one account, and until the page that shows it is left. */
let trying = false;
let tried: { npub: string | null; said: string } | null = null;
export const missedStatus = () => ({ trying, said: tried && tried.npub === accountHere() ? tried.said : null });
/** The press is over. `said` is '' when there was nothing on the list any more: another tab had it. */
function endTry(npub: string | null, said: string) {
  trying = false;
  tried = said ? { npub, said } : null;
  observable.notify();
}
/** The words were read. */
export function forgetTried() {
  if (!trying) tried = null;
}

/** With these nothing was tried: the wallet, or the code, never got as far as the receiver. */
const NOT_TRIED: readonly string[] = ['no_wallet', 'wallet_changed', 'relay_unreachable', 'engine'];
/** With these the wallet has too few sats for this share. It stays on the list, and the next one can be smaller. */
const TOO_FEW_SATS: readonly string[] = ['balance', 'budget'];
/** How long the look at the feeds may take, all of them. After it, the receiver of the payment that failed is the answer. */
const PAYEE_NOW_MS = 10_000;
/** The lock is held at least so long after the list left the disk, so that every other tab has seen it go. */
const SEEN_GONE_MS = 500;

/** The receiver of each share (by its id) as the feed of its item names them now (`payeeToday`). Each item is read once. */
async function receiversNow(shares: MissedShare[]): Promise<Map<string, ValueRecipient>> {
  const late = new Promise<null>((resolve) => { setTimeout(() => resolve(null), PAYEE_NOW_MS); });
  const reads = new Map<string, Promise<readonly ValueRecipient[]>>();
  return new Map(await mapLimit(shares, 4, async (m): Promise<[string, ValueRecipient]> => {
    const { bucket, to } = missedParts(m)!;
    const c = contextOf(m.balance);
    const { feedGuid, itemGuid } = paymentIds(c, bucket);
    const feedId = bucket === HOST_BUCKET ? c.episode.feedId ?? 0 : 0;
    const item = JSON.stringify([feedGuid ?? feedId, itemGuid]);
    const read = reads.get(item) ?? Promise.race([late, loadItemValue({ guid: itemGuid, podcastGuid: feedGuid, feedId }, c.podcast, { fresh: true })])
      .then((now) => (now?.read && now.value?.recipients) || [], () => []);
    reads.set(item, read);
    return [m.id, payeeToday(to as ValueRecipient, await read, !!m.alone)];
  }));
}

/**
 * The listener pressed "Try all again once": each share that did not arrive is paid one time, to the receiver that
 * missed it, for the item it was for, and then it is off the list, paid or not (Chad, 2027-01-01).
 *
 *  - **Only this press sends.** No tick, no start and no press on play calls it. It is a payment that a person
 *    asks for, so it also goes out while the player is paused.
 *  - **The list leaves the disk BEFORE the first payment** (`take`), by `oneTabAtATime`, so a second
 *    press or a second tab finds nothing. What a closed page did not reach is lost with it, the safe direction.
 *  - **It is empty afterwards**, also when a payment fails again or gets no answer. Only a share that was not
 *    tried goes back on it: no wallet, offline, another account, a wallet that changed on the way, or one with too
 *    few sats. What stops the round is a word about OUR wallet, so it is not read from an answer of the receiver's
 *    address (`noInvoice`): that text can hold any words, and one receiver would hold up all others.
 *  - It stands in the one line of payments (`chain`), on the wallet of the press.
 *  - It makes no public record (kind 3369): that one says when the sats were heard, and this is later.
 */
export function tryMissedAgain(npub: string | null) {
  // `npub`: whose list is on the screen. In the first moments of a page that can be nobody's yet.
  if (trying || npub !== accountHere()) return;
  const rail = pickRail();
  const cannot = typeof navigator !== 'undefined' && navigator.onLine === false ? 'You are offline'
    : isTheirWallet() ? 'Another tab signed in with another account'
    : !rail ? 'No wallet is connected' : null;
  if (cannot || !rail) return endTry(npub, `${cannot}, so nothing was sent. The list stays.`);
  const payer = payerOf(rail);
  tried = null;
  trying = true;
  short = null; // the meter's line can be about one of them
  observable.notify();
  let said = '';
  void oneTabAtATime(async () => {
    const receivers = await receiversNow(storage.streamMissed.list(npub));
    const shares = storage.streamMissed.take(npub);
    if (!shares.length) return;
    const gone = new Promise((resolve) => { setTimeout(resolve, SEEN_GONE_MS); });
    const paid = chain.then(() => payMissed(shares, receivers, rail, payer, npub));
    chain = paid.then(() => {}, () => {}); // the next payment does not wait for the lock, and does not fail with this one
    said = await paid;
    await gone;
  }).catch((e) => {
    console.warn('[streaming] the second try stopped', (e as Error)?.message ?? e);
    said = 'The browser stopped it. What is still on the list was not sent.';
  }).finally(() => endTry(npub, said));
}

async function payMissed(shares: MissedShare[], receivers: Map<string, ValueRecipient>, rail: Rail, payer: string | null, npub: string | null): Promise<string> {
  const results: BoostResult[] = [];
  const left: MissedShare[] = [];
  const whys = new Set<string>();
  for (const [i, m] of shares.entries()) {
    const { bucket, to, sats } = missedParts(m)!;
    const c = contextOf(m.balance);
    const recipient = receivers.get(m.id) ?? (to as ValueRecipient);
    const { noneMsat, anonMsat } = m.balance;
    const as = saysLess(streamingName(), noneMsat[bucket] ? 'none' : anonMsat[bucket] ? 'anonymous' : 'name');
    let r: BoostResult;
    try {
      // Another account since the press, here or in another tab: its wallet does not pay this.
      if (npub !== accountHere() || isTheirWallet()) throw new Error(WALLET_CHANGED_MSG);
      [r] = await sendBoost({
        value: { ...targetFor(c, bucket).value, recipients: [recipient] },
        totalSats: sats,
        boostagram: buildBoostagram(c, { bucket, sats, atPositionSec: m.balance.lastPositionSec }, as),
        feedGuid: c.episode.podcastGuid ?? c.podcast.podcastGuid,
        boostLink: pageOf(c, m.balance.lastPositionSec),
        rail,
        payer,
      });
    } catch (e) {
      r = { recipient, sats, ok: false, error: getErrorMessage(e, 'the payment failed') };
    }
    const code = r.ok || r.indeterminate || r.noInvoice ? '' : explainPaymentError(r.error).code;
    const stop = NOT_TRIED.includes(code);
    if (stop || TOO_FEW_SATS.includes(code)) {
      const stays = shares.slice(i, stop ? undefined : i + 1);
      storage.streamMissed.add(npub, stays); // at once: the page can close before the last payment
      left.push(...stays);
      whys.add(missedWhy(code));
      if (stop) break;
      continue;
    }
    results.push(r);
    if (!r.ok) continue;
    sessionSentSats += r.sats;
    storage.streamed.add(npub, {
      ts: Date.now(), sats: r.sats, podcastTitle: c.podcast.title, podcastGuid: c.podcast.podcastGuid,
      episodeTitle: targetFor(c, bucket).label ?? c.episode.title, ok: true,
    });
  }
  const rest = left.reduce((n, m) => n + missedParts(m)!.sats, 0);
  return [
    results.length ? triedAgainText(results, left.length > 0) : 'Nothing was sent.',
    left.length && `${rest.toLocaleString('en-US')} ${rest === 1 ? 'sat stays' : 'sats stay'} on the list: ${[...whys].join(', ')}.`,
  ].filter(Boolean).join(' ');
}

/** Drop the give-up state so the current item can be attempted again. */
function clearGiveUp() {
  disabledKey = null;
  stoppedReason = null;
  consecutiveFailures = 0;
  clearLastError();
  notifyIfChanged();
}

/** A rate change is one of the user's two "try again" gestures. */
function onRateChange() {
  rateCache = null;
  clearGiveUp();
}

/**
 * Connecting a wallet is the OTHER one, and the more important of the two.
 *
 * The commonest first failure by far is 'no wallet connected', so the natural
 * fix — go and connect one — left streaming disabled for that item with no
 * visible way back. Gated on pickRail() so a DISCONNECT notification doesn't
 * pointlessly re-arm an engine that still has nothing to pay with.
 */
function onWalletChange() {
  if (pickRail()) clearGiveUp();
}

let unsubRate: (() => void) | null = null;
let unsubWallets: Array<() => void> = [];
let unsubLive: (() => void) | null = null;
let unsubPress: (() => void) | null = null;

let stopRecords: (() => void) | null = null;

/** Started once from <Player>'s mount effect. Idempotent. */
export function startStreamingEngine() {
  if (timer || typeof window === 'undefined') return;
  // The press itself, not a read of `isPlaying` once a second: `autoResumeKey` is gone
  // again as soon as the element plays. A start that a LINK made (`playFromLink`) is no press
  // either: whoever wrote the link would send the waiting sats of every item.
  unsubPress = useApp.subscribe((s, prev) => {
    if (s.isPlaying !== prev.isPlaying) pressed = s.isPlaying && !s.autoResumeKey && s.linkStarts === prev.linkStarts;
  });
  rateCache = null;
  // Before the listener can reach the boost choice, in this tab or in a tab with an old build.
  storage.streamName.get();
  timer = setInterval(tick, TICK_MS);
  // A live switch repaints the meter's track line on the watcher's schedule
  // rather than waiting up to a second for the next tick. The tick is still
  // what adopts it — this only notifies.
  unsubLive = subscribeLiveTarget(notifyIfChanged);
  unsubRate = onStoredRateChange(onRateChange);
  unsubWallets = [
    subscribeNwc(onWalletChange),
    subscribeSpark(onWalletChange),
    subscribeWebln(onWalletChange),
  ];
  window.addEventListener('pagehide', onPageHide);
  if (IS_ALPHA || STREAM_RECEIPTS_OFFERED) stopRecords = startQuietRecords(streamingMayPublish);
}

/**
 * Stop the clock and drop the current item WITHOUT settling — see
 * releaseContext. Module state that outlives this (`chain`, `pendingSettles`,
 * `disabledKey`, `sessionSentSats`) is deliberate: `chain` is what keeps
 * settles serialized across a remount, and `pendingSettles` is what keeps the
 * meter honest about money still in flight. Only a true HMR swap of this module
 * resets them, which is dev-only.
 */
export function stopStreamingEngine() {
  if (timer) { clearInterval(timer); timer = null; }
  if (unsubRate) { unsubRate(); unsubRate = null; }
  if (unsubLive) { unsubLive(); unsubLive = null; }
  if (unsubPress) { unsubPress(); unsubPress = null; }
  stopRecords?.();
  stopRecords = null;
  for (const un of unsubWallets) un();
  unsubWallets = [];
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
  releaseContext(false);
  // The sound goes on over a Fast Refresh, and that is no press.
  sounding = false;
  pressed = false;
  sweepAtMs = Infinity;
  // Force: releaseContext already notified through the signature check, but a
  // stop must always reach subscribers so a mounted meter can clear itself.
  lastSig = '';
  observable.notify();
}
