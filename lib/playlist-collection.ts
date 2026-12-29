import { piMaybeUp, tripPiBreaker } from '@/lib/podcast-meta';
import type { Podcast } from '@/lib/types';
import { communityPlaylistToPodcast, countBatches, piConfirmedMisses, readPlaylistMakers, readTrackCounts } from '@/lib/util';
import { COMMUNITY_COLLECTION_URL, COMMUNITY_PLAYLIST_URLS, COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { fetchCommunityPlaylistsState } from '@/lib/community/client';

/**
 * The curated playlist collection: which feed it comes from, and how to read it.
 *
 * Browser-only — it calls `fetch` against this app's own API routes and trips
 * the client-side Podcast Index breaker. It lived at the top of
 * `components/home-page.tsx` while `<HomePage>` was the only surface that
 * showed a collection; `/playlists` is now the second, and `<HomePage>` still
 * needs `loadCollection` for its `?publisher=` cold restore and for a
 * third-party publisher feed a visitor found by searching. Two copies of this
 * fetch had already drifted apart once inside that one file.
 */

// The URLs themselves live in an import-free leaf, because the server reads the
// same list (`lib/curated-roster.ts`, for search) and cannot import this module.
// Re-exported so the callers that already import them from here do not move.
export {
  MUSICL_PUBLISHER_URL,
  COMMUNITY_COLLECTION_URL,
  COMMUNITY_COLLECTION_TITLE,
} from '@/lib/curated-playlists';

/**
 * One collection's children — a publisher feed's, or a curated URL list's.
 *
 * Shared by four callers — both sections of `/playlists`, the `?publisher=`
 * cold restore, and `handleSelect` on a publisher row found by searching.
 *
 * **Which collection is decided by the URL, and one of them has no feed behind
 * it.** `COMMUNITY_COLLECTION_URL` is a sentinel, not an address: it must be a
 * string because it round-trips through `?publisher=`, and the `bmb:` scheme
 * makes a collision with a real feed impossible rather than unlikely —
 * `assertSafeFetchUrl` accepts only http(s), and `/api/search`'s
 * `looksLikeFeedUrl` requires `^https?://`, so no feed this app can reach is
 * spelled that way, while `new URL()` still parses it.
 *
 * **Nothing is ever injected into somebody else's collection.** `handleSelect`
 * runs for ANY publisher feed, including one a visitor found by searching, so a
 * feed URL returns that feed's own children and nothing more.
 *
 * Returns null when the collection itself could not be loaded, which the caller
 * renders as an error. An individual child that fails to resolve is dropped
 * instead, and `listed` is what says so.
 *
 * **`listed` is how many entries this collection SHOULD hold**, against
 * `feeds.length` for how many resolved. They disagree when a child could be
 * neither found in Podcast Index nor read from its RSS — routine while PI is
 * rate limiting, and invisible without this, because a surface holding only the
 * survivors will print that number as a fact about the collection. A caller
 * that states a count must compare the two first.
 *
 * **`null` covers a THROWN failure too, not just a non-ok status.** A bare
 * `fetch` rejects when the device is offline or the request is blocked, so for
 * the life of this function the doc line above was false and each caller had to
 * carry its own `try`/`catch` to make it true — two copies at the time, and a
 * third surface would have been one forgotten `catch` away from a page stuck on
 * "loading" forever, with an unhandled rejection as the only trace. The guard
 * belongs with the promise it describes.
 */
export interface Collection {
  feeds: Podcast[];
  /** How many entries the collection names — see the note above. */
  listed: number;
  /**
   * True when the rows were read from RSS because Podcast Index was rate
   * limiting. The list is COMPLETE and the feeds are authoritative, but every
   * record is `isPreview` — no PI id, no guid — so the rows stamp "NOT IN PI"
   * and `<FavHeart>` withholds the favorite. A surface that renders it must say
   * so: a whole page of missing hearts is otherwise indistinguishable from a
   * feature that does not exist, which is the failure this repo has already
   * paid for on the BOOST button.
   */
  couldNotAskPi: boolean;
  /** A publisher feed's OWN guid, name and picture (`/api/publisher`), when it
   *  states them: the artist on Music › Following. Absent for the Community list. */
  guid?: string;
  title?: string;
  image?: string;
  /**
   * Community only: the store of playlists made on BMB could not be read, so
   * that half is MISSING — said by name, never folded into `listed`.
   */
  storeDown?: boolean;
  /**
   * Community only: the server said it has NO store (`configured: false`: no
   * `COMMUNITY_DB_URL` on this deploy). Not a failure, so never `storeDown`:
   * `/playlists` says saving is off here instead of "0 playlists".
   */
  storeOff?: boolean;
  /**
   * Community only: how many of `feeds`, from the front, came from the store —
   * the playlists made on THIS app. `/playlists` groups the rows by the app they
   * were made on, and this is the store's own word for which rows are ours,
   * whatever URL a row carries.
   */
  stored?: number;
  /**
   * Community only: the curated feeds that their owner deleted. They are in neither
   * `feeds` nor `listed`; the page needs their names, because it counts each app's
   * playlists from the list in the code (`groupCommunityRows`).
   */
  gone?: readonly string[];
}

/**
 * `onStored` (Community only) is handed the rows made on BMB the moment the
 * store answers, BEFORE the curated half — which pays a Podcast Index lookup per
 * feed — is done. The store answers in milliseconds, and those are the
 * playlists BMB hosts, so they never wait on a third party (Chad, 2026-11-15:
 * "The playlists hosted on Boost Me Bitch should always load"). The final
 * `Collection` still carries every row, stored first.
 */
export async function loadCollection(
  feedUrl: string,
  onStored?: (feeds: Podcast[]) => void,
): Promise<Collection | null> {
  try {
    if (feedUrl === COMMUNITY_COLLECTION_URL) return await loadCommunity(onStored);
    // A non-http(s) value is not a publisher feed, and refusing it HERE is what
    // keeps a missed sentinel branch honest. Sent to `/api/publisher` instead,
    // `safeFetch` rejects the scheme, `fetchFeedXml` SWALLOWS the throw,
    // `getPublisherAlbumUrls` returns [], and the route answers a **cached 200
    // `{feeds: []}`** — a confident "this publisher lists nothing" about a
    // collection nobody read, held at the edge for five minutes. Verified
    // against the running route, not reasoned about.
    if (!/^https?:\/\//i.test(feedUrl)) return null;
    const res = await fetch(`/api/publisher?feedUrl=${encodeURIComponent(feedUrl)}`);
    if (!res.ok) {
      // A 5xx is normally the route saying PI itself is down, so it trips the
      // breaker rather than rendering an empty collection. **Except when the
      // route names a different upstream**: it answers 502 `upstream: 'feed'`
      // when the PUBLISHER's own document could not be read, and PI had nothing
      // to do with that. Tripping there would disable metadata resolution for
      // the whole tab because raw.githubusercontent.com blipped.
      if (res.status >= 500) {
        const why = await res.json().catch(() => null);
        if (why?.upstream !== 'feed') tripPiBreaker();
      }
      return null;
    }
    const body = await res.json();
    const own: Podcast[] = body.feeds ?? [];
    // Falls back to what arrived rather than to 0: an older deploy of the route
    // does not send `listed`, and a 0 there would read as "everything is
    // missing" on a collection that is perfectly complete.
    const ownListed: number = typeof body.listed === 'number' ? body.listed : own.length;
    const couldNotAskPi: boolean = body.couldNotAskPi === true;
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return { feeds: own, listed: ownListed, couldNotAskPi, guid: text(body.guid), title: text(body.title), image: text(body.image) };
  } catch {
    return null;
  }
}

/**
 * The Community collection: playlists made on BMB first (newest first), then the
 * curated URL list.
 *
 * **A store that cannot be reached is a missing HALF, not an empty store.**
 * `fetchCommunityPlaylists` answers `null` for a failure and `[]` for "nobody has
 * made one", and only the second is a fact. On `null` this sets `storeDown`, so
 * the page names what is missing (and offers RETRY) rather than folding it into
 * a count; `listed` stays true to what was counted.
 *
 * **The two reads run in parallel** — they share nothing, and the store answers
 * in milliseconds while the curated list pays for Podcast Index.
 *
 * **One feed URL, one row.** A curated entry whose URL a stored playlist holds is
 * dropped after the merge and is not counted in `listed`. Rows are keyed by
 * `p.id`, so two rows for one feed would make the second unreachable.
 *
 * The stored rows are built from our own database, so they need no Podcast Index
 * call and are never counted against `couldNotAskPi`.
 */
async function loadCommunity(onStored?: (feeds: Podcast[]) => void): Promise<Collection | null> {
  const curated = [...new Set(COMMUNITY_PLAYLIST_URLS)];
  const storeRead = COMMUNITY_PLAYLISTS_ON
    ? fetchCommunityPlaylistsState()
    : Promise.resolve({ playlists: [], configured: true });
  void storeRead.then((s) => {
    const l = s?.playlists;
    if (l && l.length) onStored?.(l.map(communityPlaylistToPodcast));
  });
  const [state, rest] = await Promise.all([storeRead, loadCurated()]);
  const list = state ? state.playlists : null;
  const storeDown = list === null;
  const storeOff = state?.configured === false;
  const stored = (list ?? []).map(communityPlaylistToPodcast);
  const have = new Set(stored.map((p) => p.url));
  const dupes = curated.filter((u) => have.has(u) && !rest?.gone?.includes(u)).length;
  if (!rest) {
    // The curated half failed outright. With stored rows in hand the page can
    // still show them, with the curated ones counted as missing.
    if (!stored.length) return null;
    return { feeds: stored, listed: stored.length + curated.length - dupes, couldNotAskPi: false, storeDown, storeOff, stored: stored.length };
  }
  return {
    feeds: [...stored, ...rest.feeds.filter((f) => !have.has(f.url))],
    listed: stored.length + rest.listed - dupes,
    couldNotAskPi: rest.couldNotAskPi,
    storeDown,
    storeOff,
    stored: stored.length,
    gone: rest.gone,
  };
}

/**
 * The curated URL list, resolved by the server in ONE request
 * (`/api/curated-playlists`).
 *
 * It used to be one `/api/search` call per entry from here, bounded at
 * `PI_FANOUT`, against that route's 60/min per-IP limit, which held the list to
 * about twelve. The route resolves the list the way `/api/publisher` resolves a
 * publisher's children, and the CDN shares one answer between visitors.
 *
 * `listed` is the length of the list, less the playlists their owner deleted
 * (`gone`), so the caller's "N of M" line works as it
 * does for a publisher feed. `couldNotAskPi` is the route's: true when Podcast
 * Index rate limited it or failed, so every row was read from RSS.
 *
 * **It never trips the Podcast Index breaker.** The route answers from the
 * feeds' own RSS when PI fails, so a non-ok answer here is this list's read
 * failing (`upstream: 'feed'`), not PI.
 */
export async function loadCurated(): Promise<Collection | null> {
  try {
    const res = await fetch('/api/curated-playlists');
    if (!res.ok) return null;
    const body = await res.json();
    const feeds: Podcast[] = Array.isArray(body?.feeds) ? body.feeds : [];
    if (!feeds.length) return null;
    const listed: number = typeof body.listed === 'number' ? body.listed : feeds.length;
    const gone: string[] = Array.isArray(body.gone) ? body.gone.filter((u: unknown) => typeof u === 'string') : [];
    return { feeds, listed, couldNotAskPi: body.couldNotAskPi === true, gone };
  } catch {
    return null;
  }
}

/** The playlists that other apps made and the search found, with the app or site of each. */
export interface CollectedRows {
  rows: { feed: Podcast; from: string }[];
  listed: number;
  couldNotAskPi: boolean;
}

/**
 * The collected playlists (`/api/collected-playlists`), or null when they could not be
 * read. Call it only where the page was told that a source is on: the route is a 404
 * everywhere else.
 */
export async function loadCollected(): Promise<CollectedRows | null> {
  try {
    const res = await fetch('/api/collected-playlists');
    if (!res.ok) return null;
    const body = await res.json();
    if (!Array.isArray(body?.rows)) return null;
    return { rows: body.rows, listed: typeof body.listed === 'number' ? body.listed : body.rows.length, couldNotAskPi: body.couldNotAskPi === true };
  } catch {
    return null;
  }
}

/**
 * The deduped track counts for a list of playlists, by feed URL. A URL missing
 * from the answer is "we could not ask" and shows no count.
 *
 * **One request per `PLAYLIST_COUNT_MAX` rows** (`/api/playlist-counts`), never
 * one per row. The page used to ask `/api/playlist` once per row and stopped at
 * 12, because every row spent the 30-per-minute allowance that OPENING a
 * playlist needs, plus a Podcast Index lookup for a number PI does not hold. With
 * 25 rows on the page, 13 had no count (Chad, 2026-11-28). The count route reads
 * the RSS only (or our store), on its own allowance, and takes the length from
 * the same channel read `/api/playlist` takes its `total` from.
 *
 * The batches are sorted (`countBatches`), so the same set is the same query
 * string for every viewer and the shared cache answers it. A batch that fails —
 * a 429 on a household IP, a network blip — costs only its own rows their count:
 * never a 0, which would read as an empty playlist (`readTrackCounts`).
 */
export async function playlistTrackCounts(
  feedUrls: readonly (string | undefined)[],
): Promise<{ counts: Record<string, number>; makers: Record<string, string[]> }> {
  const counts: Record<string, number> = {};
  // The keys each feed names as its maker (`readPlaylistMakers`), read from the
  // same answer: "Your music playlists" lists a curated feed that names the
  // signed-in key.
  const makers: Record<string, string[]> = {};
  for (const batch of countBatches(feedUrls)) {
    try {
      const q = new URLSearchParams();
      for (const u of batch) q.append('url', u);
      const res = await fetch(`/api/playlist-counts?${q}`);
      if (!res.ok) continue;
      const body = await res.json();
      Object.assign(counts, readTrackCounts(body, batch));
      Object.assign(makers, readPlaylistMakers(body, batch));
    } catch {
      /* this batch's rows keep no count */
    }
  }
  return { counts, makers };
}

/** The most guids one `/api/by-guid/batch` request takes (`MAX_BATCH` in `lib/pi-batch.ts`). */
const PI_ASK_MAX = 100;

/**
 * The playlist guids Podcast Index ANSWERED "not found" for, or null when nothing
 * could be asked. `/playlists` stamps a BMB-made row `NOT IN PI` only when its guid
 * is in the set (Chad, 2026-11-18: "my playlist need a not on PI badge").
 *
 * **A stored row is built from our own database, so its `isPreview` says nothing
 * about Podcast Index**, and the page used to suppress the stamp on every one of
 * them. A BMB playlist goes to PI only once `COMMUNITY_PI_NOTIFY` is on and it is
 * published or saved (docs/feeds.md, "Podcast Index"), PI may refuse or be slow to
 * crawl it, and anybody can submit a feed URL to PI, so "not in PI" is still a fact
 * to ask for and never one to assume.
 *
 * ONE request for the whole list, through the batch door. A key the answer leaves
 * out is "could not ask" and stamps nothing (`piConfirmedMisses`).
 *
 * **Deliberately NOT `warmPodcastCache`.** That fills the tab's metadata cache, and
 * a PI miss lands there as a cached `null` for the guid. `/api/by-guid` answers
 * these same guids from the store on a PI miss (that is how a favorite or a
 * `?podcast=` link opens a BMB-made playlist), and a cached `null` would stop
 * `resolvePodcastByGuid` from ever asking it for the rest of the tab.
 *
 * Does not trip the breaker, for the reason `warmPodcastCache` gives: a stamp is
 * an annotation, and it must not switch off metadata for the whole tab.
 */
export async function playlistsNotInPi(guids: readonly string[]): Promise<Set<string> | null> {
  const asked = [...new Set(guids.filter(Boolean))].slice(0, PI_ASK_MAX);
  if (!asked.length) return new Set();
  if (!piMaybeUp()) return null;
  try {
    const r = await fetch(`/api/by-guid/batch?guids=${asked.map(encodeURIComponent).join(',')}`);
    if (!r.ok) return null;
    const body = (await r.json()) as { podcasts?: unknown } | null;
    return new Set(piConfirmedMisses(asked, body?.podcasts));
  } catch {
    return null;
  }
}
