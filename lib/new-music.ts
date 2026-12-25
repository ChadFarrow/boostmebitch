/**
 * NEW MUSIC — the pure half of the section on /new (on /favorites until layout
 * E) that shows new albums from the artists (publisher feeds) the reader
 * favorited.
 *
 * **An artist is a favorited PUBLISHER FEED** (`<podcast:medium>publisher`), the
 * feed a music host publishes per artist to list that artist's albums as
 * `<podcast:remoteItem>`s. A new album is a NEW FEED, so the NEW EPISODES check
 * — which asks Podcast Index what came out on feeds already in the library —
 * can never see one. The publisher feed is the only document that names it.
 *
 * The flow, and which half lives where:
 *
 * 1. The check pass (lib/new-music-check.ts) reads each favorited publisher feed through
 *    `/api/publisher` (the route the playlists page and the publisher view
 *    already use), which answers with the albums it lists, resolved.
 * 2. `splitListing` (here) drops the playlists from that list. A feed that
 *    lists only playlists is a playlist maker's, and not an artist's.
 *    `planPublisher` (here) splits the albums into what was seen and what was
 *    not, against what this device remembers for that artist.
 * 3. The component asks `/api/new-episodes?latest=1` for each candidate's
 *    newest track, which is the nearest thing an album has to a release date.
 * 4. `selectNewMusic` (here) decides which candidates become rows.
 * 5. `mergeNewMusicRows` (here) folds them into the persisted list.
 *
 * **IMPORT-FREE, and it must stay so**: `scripts/check-newmusic.mjs` loads it
 * under plain Node with `--experimental-strip-types`, and the scan there rejects
 * even a type-only relative import. That is why the album shape below is its
 * own structural type rather than `Podcast` from `lib/types.ts` — a `Podcast`
 * satisfies it.
 */

/**
 * An artist followed with ♡ ARTIST on the album page — on THIS DEVICE ONLY.
 *
 * **Never on the shared kind:10333 list** (the owner's choice, 2026-11-15,
 * until cross-app artist favorites are decided). A feed favorite there is keyed
 * by guid alone and carries no feed URL, so an artist feed Podcast Index does
 * not hold — every Wavlake artist feed, on 2026-11-15 — would be an entry no
 * other device or app can open. Kept in `bmb:artists:<npub>` instead, with the
 * URL, so NEW MUSIC can read the feed without Podcast Index.
 */
export interface ArtistFollow {
  /** What the follow is kept under (`followId`): the guid the artist's OWN feed
   *  states, or `at:<address>`. A follow from before 2026-12-25 can hold the
   *  guid an album named. */
  feedGuid: string;
  /** The artist feed's address — what NEW MUSIC reads. */
  feedUrl: string;
  /** The artist's name, from the album it was followed on. */
  title?: string;
  /** Unix ms. */
  addedAt: number;
}

/** A feed's address, so `http`/`https`, `www.` and one trailing slash make no second artist. */
const addressOf = (url: string | undefined) => (url ? urlKey(url)?.replace(/^https?:\/\/(www\.)?/i, '') : '') || '';
export const sameFeedAddress = (a: string | undefined, b: string | undefined) => !!addressOf(a) && addressOf(a) === addressOf(b);
const AT = 'at:';

/**
 * The key of a follow: the guid it came with, or the address of the feed.
 * `at:` is the address's own form, so a feed that states another artist's
 * `at:…` as its guid gets its own.
 */
export function followId(f: { feedGuid?: string; feedUrl: string }): string {
  const g = f.feedGuid?.trim() ?? '';
  return g && !g.startsWith(AT) ? g : AT + addressOf(f.feedUrl);
}

/** The follow of the artist whose feed is at `feedUrl`. THE ADDRESS SAYS WHO IT
 *  IS: a guid is only what some feed wrote, an album's or a copy's. */
export function followAt(follows: Readonly<Record<string, ArtistFollow>>, feedUrl: string | undefined): ArtistFollow | undefined {
  const at = addressOf(feedUrl);
  return at ? Object.values(follows).find((f) => addressOf(f.feedUrl) === at) : undefined;
}

/**
 * The follows after a press on one artist's heart. Off takes away the follow at
 * this address and no other; on never writes over a follow at another address,
 * whatever guid the two share.
 *
 * `feedGuid` is the guid the artist's OWN feed stated, or the key a follow had
 * before. Never the one an album names: that is the album's word about
 * somebody else.
 */
export function withArtistFollow(
  follows: Readonly<Record<string, ArtistFollow>>,
  artist: { feedGuid?: string; feedUrl: string; title?: string },
  on: boolean,
  now: number,
): Record<string, ArtistFollow> {
  const at = addressOf(artist.feedUrl);
  const next = Object.fromEntries(Object.entries(follows).filter(([, f]) => addressOf(f.feedUrl) !== at));
  if (!on) return next;
  const id = followId(artist);
  const taken = Object.keys(next).some((k) => k.toLowerCase() === id.toLowerCase());
  const feedGuid = taken ? followId({ feedUrl: artist.feedUrl }) : id;
  next[feedGuid] = { feedGuid, feedUrl: artist.feedUrl, ...(artist.title ? { title: artist.title } : {}), addedAt: now };
  return next;
}

/** One artist NEW MUSIC asks about, from either source. */
export interface NewMusicArtist {
  podcastGuid: string;
  url?: string;
  title?: string;
}

/**
 * Every artist NEW MUSIC follows: the publisher feeds in the reader's
 * FAVORITES first, then the ones followed on this device only. One artist in
 * both is one artist (the same address, or guids equal without case), and the
 * favorite's record wins — it is the one Podcast Index resolved. A follow with
 * no guid or no address is skipped: it cannot be asked about.
 */
export function newMusicArtists(
  publisherFavorites: readonly NewMusicArtist[],
  follows: Readonly<Record<string, ArtistFollow>>,
): NewMusicArtist[] {
  const out: NewMusicArtist[] = [];
  const have = new Set<string>();
  const at = new Set<string>();
  for (const a of publisherFavorites) {
    const k = a.podcastGuid?.trim().toLowerCase();
    if (!k || have.has(k)) continue;
    have.add(k);
    at.add(addressOf(a.url));
    out.push(a);
  }
  for (const f of Object.values(follows)) {
    const k = f.feedGuid?.trim().toLowerCase();
    if (!k || !f.feedUrl || have.has(k) || at.has(addressOf(f.feedUrl))) continue;
    have.add(k);
    at.add(addressOf(f.feedUrl));
    const a: NewMusicArtist = { podcastGuid: f.feedGuid, url: f.feedUrl };
    if (f.title) a.title = f.title;
    out.push(a);
  }
  return out;
}

/**
 * What an artist's own feed says about the artist: the name and the picture
 * Music › Following draws. `/api/publisher` sends both; the check pass stores
 * them (`bmb:artist_faces`), so a page opens with no request for them.
 *
 * `at` with neither is a feed that was READ or asked and states nothing: it is
 * kept, so the page does not ask again at each open.
 */
export interface ArtistFace {
  title?: string;
  image?: string;
  /** The cover of the artist's newest album this device knows, for an artist
   *  whose feed states no picture (or one that does not load). */
  cover?: string;
  /** Unix ms of the last answer. */
  at: number;
}

/**
 * The cover that stands for an artist with no picture: the newest album by the
 * dates the pass has, else the newest row already stored for the artist, else
 * the first album listed that has a cover. Never a guess at the artist.
 */
export function coverForArtist(
  albums: readonly NewMusicAlbum[],
  dates: Readonly<Record<number, number>>,
  rows: readonly Pick<NewMusicRow, 'album'>[],
): string | undefined {
  const art = (a: NewMusicAlbum) => a.image || a.artwork || undefined;
  let best: string | undefined;
  let bestDate = 0;
  for (const a of albums) {
    const d = a.id > 0 ? dates[a.id] ?? 0 : 0;
    const src = art(a);
    if (src && d > bestDate) { best = src; bestDate = d; }
  }
  if (best) return best;
  for (const r of rows) { const src = art(r.album); if (src) return src; }
  for (const a of albums) { const src = art(a); if (src) return src; }
  return undefined;
}

/**
 * The artist row at the top of Music › Following: the artists with something
 * new since the last visit first, the newest of them first, then the others
 * A to Z. `freshAt` is unix seconds of each artist's newest NEW album, by guid.
 */
export function artistStrip<A extends { podcastGuid: string; name: string }>(
  artists: readonly A[],
  freshAt: ReadonlyMap<string, number>,
): (A & { fresh: boolean })[] {
  return artists
    .map((a) => ({ ...a, fresh: freshAt.has(a.podcastGuid) }))
    .sort((a, b) => {
      if (a.fresh !== b.fresh) return a.fresh ? -1 : 1;
      const d = a.fresh ? freshAt.get(b.podcastGuid)! - freshAt.get(a.podcastGuid)! : 0;
      return d || a.name.localeCompare(b.name);
    });
}

/** The fields of an album this section reads. A `Podcast` satisfies it. */
export interface NewMusicAlbum {
  /** Podcast Index feed id; 0 when PI does not hold the feed (yet). */
  id: number;
  podcastGuid?: string;
  url?: string;
  title: string;
  author?: string;
  image?: string;
  artwork?: string;
  medium?: string;
  /** Tracks in the album, when Podcast Index counted them. */
  episodeCount?: number;
}

export interface NewMusicRow {
  album: NewMusicAlbum;
  /** The favorited publisher feed's `podcastGuid` — the artist the row is FROM. */
  publisherGuid: string;
  /** The artist's name as the reader's favorite holds it. */
  publisherTitle?: string;
  /** Unix SECONDS: the album's newest track, when Podcast Index could say. */
  date?: number;
  /** Unix MS: the pass that found the row. Orders a row with no `date`. */
  foundAt: number;
}

export interface NewMusicRecord {
  /** Unix ms of the last pass that issued a request — the throttle. */
  checkedAt: number;
  /** Per artist (publisher `podcastGuid`): the album KEYS this device has seen
   *  listed. Absent means the artist has never been read: a FIRST look. */
  seen: Record<string, string[]>;
  /** Per artist: unix ms of the last successful read. Orders the pass. */
  checked: Record<string, number>;
  rows: NewMusicRow[];
  /** Row keys the reader removed (✕ / CLEAR), so a later pass cannot bring
   *  them back. Newest last, capped. */
  dismissed?: string[];
  /** Artists a request was made for that did not come back, last pass. */
  uncovered?: number;
  /** Publisher guids whose last read listed playlists and no album: playlist
   *  MAKERS, not artists (`splitListing`). No rows, no `seen`, not counted. */
  makers?: string[];
}

/**
 * How far back a "new" album may be. Ninety days, the window the NEW EPISODES
 * first check uses for a show's latest episode (`selectLatestEpisodes`), so the
 * two sections on one page agree about what "new" means.
 */
export const NEW_MUSIC_WINDOW_SECS = 90 * 24 * 60 * 60;
/** Rows kept. A cap on a not-evictable key, not a page size. */
export const NEW_MUSIC_CAP = 100;
/**
 * Album keys kept per artist. Two per album (guid and URL), and `/api/publisher`
 * reads at most 100 albums (`MAX_PUBLISHER_ALBUMS`), so 200 holds every album
 * that route can ever return, twice keyed.
 */
export const NEW_MUSIC_SEEN_CAP = 200;
/** Dismissed row keys kept. */
export const NEW_MUSIC_DISMISSED_CAP = 200;

/**
 * The URL as a key: the host lowercased and one trailing slash dropped, the
 * path left alone — paths are case-sensitive, and two feeds differing only in
 * case are two feeds.
 */
function urlKey(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    const path = u.pathname.length > 1 && u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname;
    return `${u.protocol}//${u.host.toLowerCase()}${path === '/' ? '' : path}${u.search}`;
  } catch {
    return s.replace(/\/$/, '');
  }
}

/**
 * Every key an album can be recognised by: its guid, then its URL.
 *
 * **BOTH, and a match on either is a match.** Podcast Index answers with a guid
 * and a URL; the RSS fallback `/api/publisher` takes while PI rate limits
 * (`couldNotAskPi`) may carry the URL alone, because a channel need not declare
 * `<podcast:guid>`. Recognising an album by its guid only would re-announce
 * every album of an artist the pass after PI was busy.
 */
export function albumKeys(a: Pick<NewMusicAlbum, 'podcastGuid' | 'url'>): string[] {
  const keys: string[] = [];
  const guid = a.podcastGuid?.trim().toLowerCase();
  if (guid) keys.push(`guid:${guid}`);
  const url = a.url ? urlKey(a.url) : null;
  if (url) keys.push(`url:${url}`);
  return keys;
}

/** A row's one identity: the album's first key. React key and dismiss key. */
export function rowKey(row: Pick<NewMusicRow, 'album'>): string {
  return albumKeys(row.album)[0] ?? `title:${row.album.title}`;
}

/**
 * The publisher feeds among the reader's favorites, as NEW MUSIC artists: the
 * favorites whose medium is `publisher` (any case) and that carry a guid.
 * Structural, so a `FavoritePodcast` fits without a type import here.
 */
export function favoriteArtists(
  favorites: Readonly<Record<string, { medium?: string; podcastGuid: string; url?: string; title?: string }>>,
): NewMusicArtist[] {
  return Object.values(favorites)
    .filter((f) => f.medium?.toLowerCase() === 'publisher' && !!f.podcastGuid)
    .map((f) => ({ podcastGuid: f.podcastGuid, url: f.url, title: f.title }));
}

/**
 * The artists NEW MUSIC asks about and PAINTS: every artist it follows
 * (`newMusicArtists`) not found to be a playlist maker. The section shows only
 * the rows of these, heads its list with their count, and hides with none; the
 * badge and /new read the same set, so the three cannot disagree.
 */
export function askableArtistGuids(
  publishers: readonly Pick<NewMusicArtist, 'podcastGuid'>[],
  makers?: readonly string[],
): Set<string> {
  const isMaker = new Set(makers ?? []);
  return new Set(publishers.map((p) => p.podcastGuid).filter((g) => !isMaker.has(g)));
}

/**
 * How many NEW MUSIC rows the list paints: the stored rows of an artist still
 * followed and not a playlist maker (`askableArtistGuids`), less any whose
 * `rowKey` the reader dismissed — the rule `countNewEpisodeRows` (lib/util.ts)
 * gives the episode list, for the New tab's badge.
 *
 * The rows of an artist no longer followed stay on disk until a full pass
 * prunes them, and inside the 60-minute throttle, or with no artist left to
 * ask about, no pass runs: a count of the disk sat on the dock over a list that
 * hid them, with no control to clear them. Pinned by `check:tabs`.
 */
export function countNewMusicRows(
  record: Pick<NewMusicRecord, 'rows' | 'dismissed' | 'makers'>,
  publishers: readonly Pick<NewMusicArtist, 'podcastGuid'>[],
): number {
  return paintedNewMusicKeys(record, publishers).length;
}

/**
 * Whether something dated `sec` (unix seconds) is still on Music › Following.
 * A row leaves the page 90 days after its date (`NEW_MUSIC_WINDOW_SECS`): the
 * page has no CLEAR, so age is what empties it. The page and the dock's number
 * read this one rule, or the number counts a row nobody can see. No date is
 * not old.
 */
export function inNewWindow(sec: number | undefined, nowMs: number): boolean {
  return sec === undefined || !(sec > 0) || sec >= Math.floor(nowMs / 1000) - NEW_MUSIC_WINDOW_SECS;
}

/**
 * The `rowKey` of each NEW MUSIC row the list paints — the rows
 * `countNewMusicRows` counts, by the same rule. The New tab's number counts the
 * ones New has not shown yet (`unseenNewCount`, lib/tabs.ts). Pinned by
 * `check:tabs`.
 */
export function paintedNewMusicKeys(
  record: Pick<NewMusicRecord, 'rows' | 'dismissed' | 'makers'>,
  publishers: readonly Pick<NewMusicArtist, 'podcastGuid'>[],
  nowMs?: number,
): string[] {
  return paintedNewMusicRows(record, publishers, nowMs).map(rowKey);
}

/** The rows themselves, by the same rule. With `nowMs`, a row past the 90-day
 *  window is out (`inNewWindow`): both callers in the app pass it. */
export function paintedNewMusicRows(
  record: Pick<NewMusicRecord, 'rows' | 'dismissed' | 'makers'>,
  publishers: readonly Pick<NewMusicArtist, 'podcastGuid'>[],
  nowMs?: number,
): NewMusicRow[] {
  const artists = askableArtistGuids(publishers, record.makers);
  const gone = new Set(record.dismissed ?? []);
  return (record.rows ?? []).filter((r) =>
    artists.has(r.publisherGuid) && !gone.has(rowKey(r)) && (nowMs === undefined || inNewWindow(rowTime(r), nowMs)));
}

/** Keep the newest `n`, a repeat moving to its latest position. */
export function capKeys(keys: readonly string[], n: number): string[] {
  const out: string[] = [];
  const at = new Map<string, number>();
  for (const k of keys) {
    const prev = at.get(k);
    if (prev !== undefined) out[prev] = '';
    at.set(k, out.length);
    out.push(k);
  }
  return out.filter(Boolean).slice(-n);
}

/**
 * A publisher feed's listing with every PLAYLIST taken out, and whether what is
 * left makes the feed an artist's.
 *
 * **A PLAYLIST MAKER IS NOT AN ARTIST** (the owner's choice, 2026-11-17). Since
 * #586 each community playlist maker has a publisher feed too, and it lists the
 * maker's playlists (`medium="musicL"`) where an artist's lists albums. Read as
 * an artist's, each playlist the maker publishes is announced as a new album,
 * and the heading counts the maker among "the artists you follow".
 *
 * The test is each child's OWN medium, as Podcast Index or its RSS gives it,
 * through the caller's `isPlaylist` — `isPlaylistMedium` from `lib/util.ts`,
 * which this module may not import. A child with no medium stays an album: that
 * is the reading NEW MUSIC had before this rule, and the safe direction.
 *
 * `maker` is true only when the feed listed something and none of it is an
 * album. A listing of nothing is an artist with no albums yet, as before; a
 * listing of albums AND playlists is an artist, and only its albums count.
 */
export function splitListing<T extends NewMusicAlbum>(
  feeds: readonly T[],
  isPlaylist: (f: T) => boolean,
): { albums: T[]; maker: boolean } {
  const albums = feeds.filter((f) => !isPlaylist(f));
  return { albums, maker: feeds.length > 0 && albums.length === 0 };
}

export interface PublisherPlan {
  /** True when this device has never read this artist. */
  first: boolean;
  /**
   * On a first look, EVERY album listed — the candidates for "the artist's
   * latest". On a later look, only the albums not seen before.
   */
  candidates: NewMusicAlbum[];
  /** What `seen` becomes for this artist once the pass is written. */
  nextSeen: string[];
}

/**
 * One artist's listing against what this device has seen of it.
 *
 * **Absent `prevSeen` is a first look; an EMPTY one is not.** A publisher feed
 * read once while it listed nothing has been seen — everything it lists later
 * is new.
 *
 * **A first look marks EVERY listed album seen.** Without that the next pass
 * calls the artist's whole back catalogue new, which is the obvious version and
 * the one `scripts/check-newmusic.mjs` replays as `naive()`. Whether one of
 * them is still shown — the artist's latest — is `selectNewMusic`'s decision,
 * not this one's.
 *
 * Only call this for a publisher feed that was READ. A failed read keeps the
 * artist's `seen` as it was, so nothing it listed is skipped over.
 */
export function planPublisher(prevSeen: readonly string[] | undefined, albums: readonly NewMusicAlbum[]): PublisherPlan {
  const first = prevSeen === undefined;
  const seen = new Set(prevSeen ?? []);
  const candidates: NewMusicAlbum[] = [];
  const added: string[] = [];
  for (const a of albums) {
    const keys = albumKeys(a);
    if (!keys.length) continue;
    const known = keys.some((k) => seen.has(k));
    if (first || !known) candidates.push(a);
    for (const k of keys) if (!seen.has(k)) added.push(k);
  }
  return { first, candidates, nextSeen: capKeys([...(prevSeen ?? []), ...added], NEW_MUSIC_SEEN_CAP) };
}

export interface SelectInput {
  first: boolean;
  candidates: readonly NewMusicAlbum[];
  /** Album PI feed id → unix seconds of its newest track. */
  dates: Readonly<Record<number, number>>;
  nowSec: number;
  /** Every key of every album already in the reader's favorites. */
  favoriteKeys: ReadonlySet<string>;
}

/** The candidates that become rows — without `publisherGuid` or `foundAt`,
 *  which the caller knows and this does not. */
export function selectNewMusic(input: SelectInput): Pick<NewMusicRow, 'album' | 'date'>[] {
  const { first, candidates, dates, nowSec, favoriteKeys } = input;
  const floor = nowSec - NEW_MUSIC_WINDOW_SECS;
  const dateOf = (a: NewMusicAlbum): number | undefined => {
    const d = a.id > 0 ? dates[a.id] : undefined;
    // A date in the future is a feed's typo, not a release; it would win
    // "newest" for ever. A day of slack for clocks.
    return typeof d === 'number' && Number.isFinite(d) && d > 0 && d <= nowSec + 86_400 ? d : undefined;
  };
  const isFavorite = (a: NewMusicAlbum) => albumKeys(a).some((k) => favoriteKeys.has(k));
  const row = (a: NewMusicAlbum, d: number | undefined) => (d === undefined ? { album: a } : { album: a, date: d });

  if (first) {
    /**
     * A FIRST LOOK SHOWS THE ARTIST'S LATEST ALBUM, at most one, and only when
     * it is inside the window — the rule the NEW EPISODES first check follows
     * for a show (the owner's choice there, 2026-10-01). With no dates there is
     * no "latest" to name, so nothing is shown rather than a guess.
     *
     * Newest among ALL listed albums, and only then the favorites test: when
     * the newest is already a favorite, the reader has it, and falling back to
     * the second newest would announce an older album as the news.
     */
    let best: NewMusicAlbum | undefined;
    let bestDate = -1;
    for (const a of candidates) {
      const d = dateOf(a);
      if (d !== undefined && d > bestDate) { best = a; bestDate = d; }
    }
    if (!best || bestDate < floor || isFavorite(best)) return [];
    return [row(best, bestDate)];
  }

  /**
   * A LATER LOOK: every album not seen before, except one that is already a
   * favorite, or one Podcast Index dates outside the window. The last rule is
   * for an artist moving an old catalogue onto a new host, which lists old
   * albums as new feeds. An album with NO date is a row — a new album is often
   * not in Podcast Index yet, and that is the case this section exists for.
   */
  const out: Pick<NewMusicRow, 'album' | 'date'>[] = [];
  for (const a of candidates) {
    if (isFavorite(a)) continue;
    const d = dateOf(a);
    if (d !== undefined && d < floor) continue;
    out.push(row(a, d));
  }
  return out;
}

/** Seconds to order a row by: its date, else when it was found. */
export function rowTime(r: Pick<NewMusicRow, 'date' | 'foundAt'>): number {
  return r.date ?? Math.floor(r.foundAt / 1000);
}

/**
 * The stored rows with the track count the listing now gives. A row stored
 * before counts were kept has none, and the stored row wins a merge, so
 * without this it would never get one. ONLY the count: a guid or an address
 * filled in here would change the row's key, and with it the marks that say
 * the reader has seen it (`rowKey`).
 */
export function withTrackCounts(rows: readonly NewMusicRow[], albums: readonly NewMusicAlbum[]): NewMusicRow[] {
  const byKey = new Map<string, number>();
  for (const a of albums) if (a.episodeCount) for (const k of albumKeys(a)) byKey.set(k, a.episodeCount);
  if (!byKey.size) return [...rows];
  return rows.map((r) => {
    const n = albumKeys(r.album).map((k) => byKey.get(k)).find((v) => v !== undefined);
    return n === undefined || n === r.album.episodeCount ? r : { ...r, album: { ...r.album, episodeCount: n } };
  });
}

/**
 * The stored list with a pass's new rows folded in.
 *
 * A row already stored WINS over the same album found again: its `foundAt` is
 * when the reader could first have seen it. Same album means any shared key.
 * A dismissed key — under either of the album's keys — never comes back.
 * Newest first, capped at `NEW_MUSIC_CAP`, oldest dropped.
 */
export function mergeNewMusicRows(
  stored: readonly NewMusicRow[],
  fresh: readonly NewMusicRow[],
  dismissed: ReadonlySet<string> | undefined,
): NewMusicRow[] {
  const taken = new Set<string>();
  const out: NewMusicRow[] = [];
  for (const r of [...stored, ...fresh]) {
    const keys = albumKeys(r.album);
    const ks = keys.length ? keys : [rowKey(r)];
    if (ks.some((k) => taken.has(k) || dismissed?.has(k))) continue;
    for (const k of ks) taken.add(k);
    out.push(r);
  }
  out.sort((a, b) => rowTime(b) - rowTime(a));
  return out.slice(0, NEW_MUSIC_CAP);
}

/**
 * The record with every artist the reader no longer favorites taken out: its
 * rows, its `seen`, its check time and its maker mark. Dropping `seen` is what
 * makes a re-favorite a first look again rather than a flood of everything
 * released since. The rows of a playlist MAKER go too, whoever follows it: a
 * row stored before the pass found it out is a playlist, not an album. Returns
 * a new record; the argument is not changed.
 */
export function pruneNewMusic(record: NewMusicRecord, publisherGuids: readonly string[]): NewMusicRecord {
  const keep = new Set(publisherGuids);
  const pick = <T>(m: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(m)) if (keep.has(k)) out[k] = v;
    return out;
  };
  const makers = (record.makers ?? []).filter((g) => keep.has(g));
  const isMaker = new Set(makers);
  return {
    ...record,
    seen: pick(record.seen),
    checked: pick(record.checked),
    rows: record.rows.filter((r) => keep.has(r.publisherGuid) && !isMaker.has(r.publisherGuid)),
    makers,
  };
}

/**
 * Artists in the order a pass asks about them: never read first, then the
 * oldest read. A pass has a ceiling, and this order makes the next pass cover
 * what this one did not. Stable among equals.
 */
export function stalestFirst(guids: readonly string[], checked: Readonly<Record<string, number>>): string[] {
  return guids
    .map((g, i) => ({ g, i, t: checked[g] ?? 0 }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.g);
}
