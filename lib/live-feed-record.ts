/**
 * What the live check knows of a show from Podcast Index, remembered for an hour.
 *
 * The Live page asks about the visitor's own shows every minute, and nearly all of those
 * answers are the same as a minute ago: where the feed is, and its name and picture. Whether
 * the show is ON AIR is not in here. That is read from the feed's own RSS each time.
 *
 * **Nobody is paid from this memory.** `LiveFeedRecord` has no field for a payee, and
 * `recordOf` copies field by field, so what Podcast Index says of a show's value cannot come
 * along. `getPodcast` (lib/pi.ts) keeps no copy, because the payment routes call it. What is
 * remembered is WHERE the feed is, and the feed names the payee. So while a show is on air, or
 * a station, its address is asked for again after `LIVE_ON_AIR_MS`: a show that moved may have
 * left its old feed, with its old payee, in place.
 *
 * It is the memory of one server instance, like `seenLiveCache` in the live route.
 *
 * Import-free, so `check:liverecord` runs the shipping code. The instance is in lib/pi.ts.
 */
export interface LiveFeedRecord {
  id: number;
  url?: string;
  podcastGuid?: string;
  title?: string;
  image?: string;
}

/** How long a record is used without asking again. */
export const LIVE_RECORD_MS = 60 * 60 * 1000;
/** After a failed read of the feed, a record older than this is asked for again: the show may
 *  have moved. It also bounds how often a host that stays down costs a call, and how long
 *  "Podcast Index holds no such show" is believed. */
export const LIVE_RECHECK_MS = 5 * 60 * 1000;
/** The same for a show whose row names a payee, on air or a station of the hand-made list: as
 *  long as the Live page lets a row name one (`PAYEE_MAX_S`, components/live-page.tsx). */
export const LIVE_ON_AIR_MS = 15 * 60 * 1000;

/** The cache of it (`createBoundedCache`). The day is for when Podcast Index does not answer:
 *  an old address is better than none, and the feed behind it is read anyway. */
export const LIVE_RECORD_CACHE = {
  maxAgeMs: 24 * 60 * 60 * 1000,
  maxEntries: 5000,
  maxBytes: 4 * 1024 * 1024,
  sizeOf: (r: LiveFeedRecord | null) =>
    r ? [r.url, r.podcastGuid, r.title, r.image].reduce((n, s) => n + (s?.length ?? 0), 0) : 0,
};

interface Deps {
  /** Podcast Index's record of a show; `null` when it holds none. Throws when it did not answer. */
  ask(id: number): Promise<(LiveFeedRecord & { artwork?: string }) | null>;
  cache: {
    get(key: string, now: number): { value: LiveFeedRecord | null; ageMs: number } | undefined;
    set(key: string, value: LiveFeedRecord | null, now: number): void;
  };
  /** How long this failure asks us to be quiet, or null when it is not a refusal. */
  refusedForMs(e: unknown): number | null;
  now?: () => number;
}

/** `asked: false`: nobody could say anything about this show. */
type Look = { record: LiveFeedRecord | null; asked: boolean; failure?: unknown };

const recordOf = (p: LiveFeedRecord & { artwork?: string }): LiveFeedRecord => ({
  id: p.id, url: p.url, podcastGuid: p.podcastGuid, title: p.title, image: p.image ?? p.artwork,
});

export function createLiveFeedRecords({ ask: askPi, cache, refusedForMs, now = Date.now }: Deps) {
  /** Requests that come together share one call. */
  const asking = new Map<number, Promise<LiveFeedRecord | null>>();
  let quiet: { until: number; refusal: unknown } | null = null;
  /** When an ask failed (no refusal) about a show whose old record serves: an outage costs that
   *  show one timeout each `LIVE_RECHECK_MS`, not one at every poll. */
  const failedAt = new Map<number, number>();

  /** Make a call to Podcast Index for the live check, or repeat its refusal while that lasts. */
  async function ask<T>(call: () => Promise<T>): Promise<T> {
    if (quiet && now() < quiet.until) throw quiet.refusal;
    try {
      return await call();
    } catch (e) {
      const ms = refusedForMs(e);
      if (ms !== null) quiet = { until: Math.max(quiet?.until ?? 0, now() + ms), refusal: e };
      throw e;
    }
  }

  function askOnce(id: number): Promise<LiveFeedRecord | null> {
    const running = asking.get(id);
    if (running) return running;
    const mine = ask(() => askPi(id))
      .then((p) => {
        const record = p && recordOf(p);
        cache.set(String(id), record, now());
        return record;
      })
      .finally(() => asking.delete(id));
    asking.set(id, mine);
    return mine;
  }

  async function look(id: number, maxAgeMs: number, mayAsk: () => boolean): Promise<Look> {
    const hit = cache.get(String(id), now());
    if (hit && hit.ageMs < (hit.value ? maxAgeMs : LIVE_RECHECK_MS)) return { record: hit.value, asked: true };
    const old = hit?.value ?? null;
    if (!mayAsk() || (old && now() - (failedAt.get(id) ?? -Infinity) < LIVE_RECHECK_MS)) return { record: old, asked: false };
    try {
      const record = await askOnce(id);
      failedAt.delete(id);
      return { record, asked: true };
    } catch (failure) {
      if (failedAt.size >= LIVE_RECORD_CACHE.maxEntries) failedAt.clear();
      if (old && refusedForMs(failure) === null) failedAt.set(id, now());
      return { record: old, asked: false, failure };
    }
  }

  return {
    ask,

    /** One show. Throws only when Podcast Index did not answer and nothing is remembered. */
    async get(id: number, maxAgeMs = LIVE_RECORD_MS): Promise<LiveFeedRecord | null> {
      const { record, failure } = await look(id, maxAgeMs, () => true);
      if (failure !== undefined && !record) throw failure;
      return record;
    },

    /**
     * Many shows, `walk` being the bounded walk. After the first failure the rest comes from
     * memory only, so an outage costs one timeout and not one for each show. `missing` names
     * the shows that nobody could be asked about: NOT shows that do not exist.
     */
    async many(
      ids: number[],
      walk: (ids: number[], one: (id: number) => Promise<void>) => Promise<unknown>,
      maxAgeMs: (id: number) => number = () => LIVE_RECORD_MS,
    ) {
      const records = new Map<number, LiveFeedRecord>();
      const missing: number[] = [];
      let failure: unknown;
      await walk(ids, async (id) => {
        const got = await look(id, maxAgeMs(id), () => failure === undefined);
        failure ??= got.failure;
        if (got.record) records.set(id, got.record);
        else if (!got.asked) missing.push(id);
      });
      return { records, missing, failure };
    },
  };
}
