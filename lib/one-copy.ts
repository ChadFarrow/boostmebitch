// SERVER-ONLY. The lists' door to the two-copies rule (lib/self-hosted-first.ts, which says
// what it is and why): search, the publisher page, New music and Top.
//
// WHAT IT COSTS. The rule needs each copy's songs and value block, and no list row carries
// them. So a list is first asked whether it holds a pair of a listed artist at all, which
// reads nothing: every other search answers as fast as before. For a pair, both feeds are
// read once (RSS, because only a feed names a payee) and what the rule compares is kept: in
// memory, and in the Vercel Runtime Cache, so a new instance or a deploy does not read them
// again. Older than an hour, it still answers and is read again behind the answer; older
// than a day (an hour on a shared host), it is not used.
//
// It never throws and never holds a list back past `COPY_WAIT_MS`. A pair that is not
// decided by then stays two rows, and `answered: false` tells the route not to cache that.
import { createBoundedCache } from './bounded-cache';
import { getAlbumCopyFeed, getEpisodes } from './pi';
import {
  copyCandidates, copyFacts, isWavlakeUrl, keepCopyFacts, oneRowPerAlbum, parseCopyFacts, supersededCopies,
  COPY_FACTS_KEEP_MS, type CopyFacts, type ListedAlbum,
} from './self-hosted-first';
import { SELF_HOSTED_ARTISTS } from './self-hosted-artists';
import { FEED_FANOUT, mapLimit } from './util';
import { runAfter, vercelRuntime, type VercelRuntime } from './vercel-runtime';

/** A cold pair costs at most this. Longy's 21 feeds take 0.6 to 1.2 s, 8 at a time (2026-12-22). */
const COPY_WAIT_MS = 2500;
/** Facts older than this are read again, behind the answer. */
const COPY_FRESH_MS = 60 * 60_000;
/** A shared host's feed is confirmed by whom it pays, and its owner can change that at any
 *  time. So those facts are not used past an hour, and are read again after half of it. */
const SHARED_KEEP_MS = 60 * 60_000;
const onSharedHost = (row: ListedAlbum) => SELF_HOSTED_ARTISTS.some((a) => a.pays && row.url!.startsWith(a.from));
const keepMsOf = (row: ListedAlbum) => (onSharedHost(row) ? SHARED_KEEP_MS : COPY_FACTS_KEEP_MS);
const freshMsOf = (row: ListedAlbum) => (onSharedHost(row) ? SHARED_KEEP_MS / 2 : COPY_FRESH_MS);
/** One list starts at most this many feed reads; the next request takes the rest. */
const COPY_READS_MAX = 60;
/** A feed that did not answer is not asked again before this, so a dead host does not slow each search. */
const COPY_RETRY_MS = 10 * 60_000;
/** How often an instance looks in the store for what another one read. */
const STORE_AGAIN_MS = 60_000;
/** Podcast Index's songs of a Wavlake album whose feed is gone. A full answer may be cut, so it counts as none. */
const PI_SONGS_MAX = 100;

/** Raise the number when `copyFacts`, or a parser it reads through, changes its answer. */
const STORE_KEY = `album-copies:1:${process.env.VERCEL_ENV || 'local'}:${process.env.VERCEL_GIT_COMMIT_REF || 'none'}`;

let known: Record<string, CopyFacts> = {};
let storeReadAt = 0;
let storeReading: Promise<void> | null = null;
const failed = createBoundedCache<true>({ maxAgeMs: COPY_RETRY_MS, maxEntries: 300 });
const reading = new Map<string, Promise<void>>();

async function factsOf(row: ListedAlbum): Promise<CopyFacts | null> {
  const feed = await getAlbumCopyFeed(row.url!);
  if (feed && (feed.songs.length || !isWavlakeUrl(row.url))) return copyFacts(feed, Date.now());
  if (!isWavlakeUrl(row.url) || !(row.id > 0)) return null;
  // Wavlake answers 404 for an album that left it, and the song count of that copy decides
  // whether the other one has fewer. Podcast Index still holds its songs; nothing is paid by them.
  const songs = await getEpisodes(row.id, PI_SONGS_MAX);
  if (songs.length >= PI_SONGS_MAX) return null;
  return copyFacts({
    channel: null, timeSplits: false, gone: true,
    songs: songs.map((s) => ({ title: s.title ?? '', audioUrl: s.enclosureUrl ?? '', value: null })),
  }, Date.now());
}

/** One read per feed at a time, however many lists ask. Never throws. */
function readFacts(row: ListedAlbum): Promise<void> {
  const url = row.url!;
  const running = reading.get(url);
  if (running) return running;
  const read = factsOf(row)
    .catch(() => null)
    .then((facts) => {
      if (facts) known = keepCopyFacts([known, { [url]: facts }], Date.now());
      else failed.set(url, true, Date.now());
    })
    .finally(() => { reading.delete(url); });
  reading.set(url, read);
  return read;
}

/** One read at a time: a second list on a new instance waits for it, and does not read the feeds. */
function readStore(runtime: VercelRuntime): Promise<void> {
  storeReading ??= runtime.read(STORE_KEY).then((raw) => {
    known = keepCopyFacts([known, parseCopyFacts(raw, Date.now())], Date.now());
    storeReadAt = Date.now();
  }).finally(() => { storeReading = null; });
  return storeReading;
}

/** Reads what the store holds first, so two instances do not write over each other's reads. */
async function saveFacts(runtime: VercelRuntime): Promise<void> {
  await readStore(runtime);
  await runtime.write(STORE_KEY, known, COPY_FACTS_KEEP_MS / 1000);
}

const ageOf = (row: ListedAlbum, now: number) => {
  const facts = known[row.url!];
  return facts ? now - facts.at : Infinity;
};
/** Not known, or too old to use, and not refused a moment ago. */
const isMissing = (row: ListedAlbum) => {
  const now = Date.now();
  return ageOf(row, now) >= keepMsOf(row) && !failed.get(row.url!, now);
};

/** Fill `known` for these rows. Resolves when every read ended; `true` when it read a feed. */
async function learn(rows: readonly ListedAlbum[], runtime: VercelRuntime): Promise<boolean> {
  if (Date.now() - storeReadAt >= STORE_AGAIN_MS) await readStore(runtime);
  const missing = rows.filter(isMissing).slice(0, COPY_READS_MAX);
  await mapLimit(missing, FEED_FANOUT, readFacts);
  return missing.length > 0;
}

/**
 * The list with one row per album: the self-hosted copy in place of Wavlake's, for the
 * artists on the hand-kept list. The same rows when there is no such pair.
 */
export async function oneCopyOfEach<T extends ListedAlbum>(rows: readonly T[]): Promise<{ rows: readonly T[]; answered: boolean }> {
  try {
    const asked = copyCandidates(rows, SELF_HOSTED_ARTISTS);
    if (!asked.length) return { rows, answered: true };
    const runtime = vercelRuntime(true);
    if (asked.some(isMissing)) {
      const work = learn(asked, runtime);
      runAfter(async () => { if (await work) await saveFacts(runtime); });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, COPY_WAIT_MS); })])
        .finally(() => { if (timer) clearTimeout(timer); });
    }
    const now = Date.now();
    const stale = asked.filter((r) => { const age = ageOf(r, now); return age >= freshMsOf(r) && age < keepMsOf(r) && !failed.get(r.url!, now); });
    if (stale.length) {
      runAfter(async () => {
        await mapLimit(stale.slice(0, COPY_READS_MAX), FEED_FANOUT, readFacts);
        await saveFacts(runtime);
      });
    }
    const facts = new Map(asked.flatMap((r) => (ageOf(r, now) < keepMsOf(r) ? [[r.url!, known[r.url!]] as const] : [])));
    return { rows: oneRowPerAlbum(rows, supersededCopies(rows, facts, SELF_HOSTED_ARTISTS)), answered: !asked.some(isMissing) };
  } catch (e) {
    console.warn('[one-copy] the list shows both copies:', e instanceof Error ? e.message : e);
    return { rows, answered: false };
  }
}
