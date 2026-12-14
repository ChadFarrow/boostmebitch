/**
 * The two curated playlist collections, as DATA — the URLs and nothing else.
 *
 * An import-free leaf, because both sides of the server/browser boundary need
 * the same list and neither may import the other's module:
 * `lib/playlist-collection.ts` (browser-only — it reaches this app's own API
 * routes and trips the client-side Podcast Index breaker) renders the
 * collections on `/playlists`, and `lib/curated-roster.ts` (server-only — it
 * reads the feeds directly) makes the same playlists findable from
 * `/api/search` before Podcast Index has indexed them. Two copies of a URL list
 * is the StableKraft failure this module's comments describe; one list, two
 * readers, is the fix.
 */

/**
 * ChadF's musicL **publisher** feed — the app's single curated entry point.
 *
 * It is a publisher feed rather than a list of playlist URLs, and that is the
 * whole point: the publisher lists its children, so a playlist added there
 * appears here the same day with no code change. StableKraft takes the other
 * road and hardcodes its twelve playlist URLs — in five separate places, which
 * have already drifted apart from each other and from the collection's own
 * FEEDS.md, and each of which lists a different subset.
 *
 * Nothing else in the app is curated; the rest is search. One constant is the
 * smallest thing that makes a collection discoverable without pasting a URL,
 * and `/api/publisher` was already able to render it.
 */
export const MUSICL_PUBLISHER_URL =
  'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/chadf-musicl-publisher.xml';

/**
 * The SECOND curated collection: playlists other people made.
 *
 * The feed above is ChadF's and lists what ChadF publishes. These are not his,
 * they span several hosts and authors, and **no publisher feed lists them**:
 * v4vmusic.com publishes none — measured, `/publisher.xml`, `/feed.xml` and
 * `/playlists.xml` all 404 and `/api/playlists` answers 401 (with `?public=true`
 * it answers a JSON listing to pick from, not a feed) — so the zero-deploy road
 * this module prefers genuinely does not exist for them.
 *
 * **They are a separate collection rather than extras appended to ChadF's.**
 * The previous arrangement (`EXTRA_PLAYLIST_URLS`) appended them to that feed's
 * own children, which put Ashna's and Aaron of Essex's work in a row the app
 * introduces as ChadF's — the same false claim about authorship that keeps them
 * out of the publisher feed itself. Two collections cost one more heading; one
 * collection costs somebody else's credit.
 *
 * Named for what it IS, never for a host. Inside it the rows are grouped by the
 * APP a playlist was made on (`COMMUNITY_PLAYLIST_APPS`, below), never by the
 * host of its feed: three entries live on cdn.kolomona.com and one on
 * ericpp.github.io, and every one of them is a v4vmusic.com playlist — its
 * public list names all 18 (measured 2026-12-04, Silvie's on 2026-12-14). The two podtunes.app charts
 * (added 2026-12-08) are the second app's.
 *
 * **The page reads the whole list in ONE request** (`/api/curated-playlists`),
 * which resolves it on the server and is shared through the CDN. It used to be
 * one `/api/search` call per entry, against that route's 60/min per-IP limit,
 * and the list was held to about twelve for that reason. A URL in the codebase
 * still needs a deploy to change, and `lib/curated-roster.ts` resolves the same
 * list for search, so keep it to playlists someone chose (Chad's pick of
 * 2026-12-04 took it to 17).
 *
 * **Consent: add only a playlist whose owner PUBLISHED a feed** (Chad,
 * 2026-12-04: "I want to make sure these are meant to be shared"). On v4vmusic
 * a feed exists only after the owner presses "Publish Playlist to RSS Feed?",
 * and the public list (`/api/playlists?public=true`) then carries its
 * `feedUrl`. Never build a feed for a playlist that has none.
 *
 * **A v4vmusic `/s/<n>` link is a WEB PAGE, not a feed.** It answers 200 with
 * HTML and no `<podcast:medium>`, so it looks addable and resolves to nothing;
 * `/s/<n>.xml` serves the same HTML and the GUIDs in that markup 404. Several
 * v4vmusic playlists have no RSS feed at all and cannot be shown here in any
 * form. Check for the medium tag before adding a URL.
 */
export const COMMUNITY_COLLECTION_URL = 'bmb:collection:community';

/** What the Community collection is CALLED, wherever it is introduced. */
export const COMMUNITY_COLLECTION_TITLE = 'Community music playlists';

export const COMMUNITY_PLAYLIST_URLS: readonly string[] = [
  // "Christmas" — Sir Libre, 36 tracks. Moved here from the extras that used to
  // hang off ChadF's feed: same third-party authorship as the rest of this list.
  'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml',
  // "ChadF's favorite V4V albums" — ChadF, 13 tracks. His, but made ON
  // v4vmusic rather than by the tooling that writes the publisher feed, so it
  // belongs with the list it was made alongside.
  'https://v4vmusic.com/playlist/2a52af08-f6dc-4910-9943-bf226aeb82e9.xml',
  // "New Music Nudge Unit" — Aaron of Essex, 76 tracks.
  'https://v4vmusic.com/playlist/334bb12d-1f72-4c0e-88e1-266bd1e2dff9.xml',
  // "This is Haleen - Electronic" — Ashna, 19 tracks.
  'https://v4vmusic.com/playlist/9a3a90a2-7e76-438a-b382-c75eae85cf0a.xml',
  // "This is Haleen - Acoustic" — Ashna, 32 tracks.
  'https://v4vmusic.com/playlist/833e9177-d363-4869-8f4e-29a0afd747ac.xml',
  // "Massif - Damn Your Idols" — Ashna, 26 tracks.
  'https://v4vmusic.com/playlist/7585c2bd-c334-4e1b-bd9e-8c957279a5c4.xml',
  // "Lightning Thrashes Playlist episodes 1 - 60" — Kolomona Myer AKA Sir
  // Libre, 383 tracks. Its feed is on cdn.kolomona.com, but it is a v4vmusic.com
  // playlist: the public list (`/api/playlists?public=true`) names it, id
  // cme2swos50ihwli1xhfb2uz0a (measured 2026-12-04).
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/001-to-060-lightning-thrashes-playlist.xml',
  // Chad's pick from v4vmusic.com's public playlists (2026-12-04, "v4v ticked"),
  // newest first. Each owner published the feed. Track counts are the feed's
  // own remote items on that day.
  // "In The Flow" — Two For Tunestr, 17 tracks.
  'https://v4vmusic.com/playlist/b8362522-18ef-4fb4-8221-0e3d470c76d8.xml',
  // "Nostr Gang" — Nostr Gang, 10 tracks. The one somebody asked BMB to add.
  'https://v4vmusic.com/playlist/aa66cc11-ea7e-40c9-acfb-e78ef2b3ad14.xml',
  // "For Sallyforth" — boo-bury, 34 tracks.
  'https://v4vmusic.com/playlist/ef7bcfb7-68fc-400f-b953-6c547604c357.xml',
  // "This Is: My Friend Jimi" — TJ Doerfel, 17 tracks.
  'https://v4vmusic.com/playlist/2b93eb4b-99b1-4ef5-bee7-4c3483e89604.xml',
  // "two four 'n six more" — Coinlaffs, 30 tracks.
  'https://v4vmusic.com/playlist/a1e0d00d-67fd-4d4b-b1d8-1025f303d63e.xml',
  // "Strange Love's Fav Tracks" — Strange Love, 10 tracks.
  'https://v4vmusic.com/playlist/20b23a40-7adc-48c8-9281-9fcbb87814c0.xml',
  // "BTCPhoto favorites" — BTCPhoto, 36 tracks.
  'https://v4vmusic.com/playlist/c78c7559-8f06-4964-9d01-9fd17a0bac23.xml',
  // "Silvie's Playlist" — Silvie AKA Dame of the Absurd, 94 tracks (2026-12-14).
  // It had no feed on 2026-12-04; its owner published one since. Chad, 2026-12-14:
  // "Add all that aren't spam or that I said to hide" — the four he left unticked
  // on 2026-12-04 (OpenDAW, Urban Disturbance, My music, Songs for Drum Practice)
  // and the one-track "A" stay out, by his answer that day.
  'https://v4vmusic.com/playlist/39a09b5a-837f-4868-b0da-561cd35929b9.xml',
  // "The College Years Playlist" — Herbivore Fan, 10 tracks. Its owner keeps the
  // feed on ericpp.github.io, not on v4vmusic.
  'https://ericpp.github.io/rss/herbivore_college_years.xml',
  // "Best of Lightning Thrashes Playlist" — Sir Libre, 49 tracks.
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/best-of-lightning-thrashes-playlist-rss.xml',
  // "Boostagram Ball Playlist 1 to 25" — 278 tracks.
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/001-to-025-boostagram-ball-playlist.xml',
  // The two podtunes.app charts (Chad, 2026-12-08: "see if we can maybe add
  // those to the community playlist ... if they're actual playlist"). Both are
  // musicL feeds of remote items with a fixed <podcast:guid>, built by podtunes
  // from its listeners' boosts and downloads and rebuilt every Friday 00:00 UTC,
  // so the tracks change weekly and the URL and guid stay. Neither is in Podcast
  // Index (measured 2026-12-08), so each row is an RSS preview. Their group is
  // podtunes.app (`PODTUNES_PLAYLIST_URLS`, below), never v4vmusic.com.
  // "podtunes Charts – Top 100 Tracks" — 77 tracks on 2026-12-08.
  'https://podtunes.app/api/public/charts/tracks.xml',
  // "podtunes Charts – Top 50 Singles" — 32 tracks on 2026-12-08.
  'https://podtunes.app/api/public/charts/singles.xml',
  // "Nate Johnivan & Bands" — ChadF, 157 tracks (chadf-musicl-playlists #19,
  // 2026-12-10). Chad, 2026-12-10: "I want that in my playlist section at the
  // top and not the music show ones I made at the bottom". It is ALSO a child of
  // his publisher feed (MUSICL_PUBLISHER_URL), and stays there; `/playlists`
  // hides it from that section (`withoutRows`). Its group is ChadF's own
  // (`CHADF_PLAYLIST_URLS`, below), never v4vmusic.com. Not in Podcast Index on
  // the day it was added, so the row is an RSS preview until PI crawls it.
  'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/nate-johnivan-playlist.xml',
];

/**
 * The entries of `COMMUNITY_PLAYLIST_URLS` that were made on podtunes.app: its
 * own group on `/playlists`. Each one is ALSO in that list, because the route
 * and the search roster read only that list; `check:community` fails when an
 * entry here is missing there, or a curated feed sits in two apps.
 */
const PODTUNES_PLAYLIST_URLS: readonly string[] = [
  'https://podtunes.app/api/public/charts/tracks.xml',
  'https://podtunes.app/api/public/charts/singles.xml',
];

/**
 * The entries of `COMMUNITY_PLAYLIST_URLS` that ChadF made himself, with his own
 * tooling in chadf-musicl-playlists rather than on an outside app: their own
 * group, first among the outside apps (Chad wants them "at the top"). Each one is
 * ALSO in that list, as podtunes.app's are.
 *
 * A playlist here may also be a child of his publisher feed; `/playlists` then
 * shows it in this group only, never again in "ChadF's music playlists" below.
 */
const CHADF_PLAYLIST_URLS: readonly string[] = [
  'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/nate-johnivan-playlist.xml',
];

/**
 * The v4vmusic.com page of a curated playlist, by its feed URL: the row's credit
 * line ("made on v4vmusic.com") links to it.
 *
 * Only the entries added from Chad's pick of 2026-12-04, and those added
 * after it, carry one. The seven
 * above them were on the site before, and Chad asked that an entry already
 * listed stays as it is.
 *
 * A SEPARATE map, never a field on the array above: `scripts/e2e-device-favorites.mjs`
 * reads that array as plain quoted strings, by position.
 */
export const COMMUNITY_PLAYLIST_SOURCES: Readonly<Record<string, string>> = {
  'https://v4vmusic.com/playlist/b8362522-18ef-4fb4-8221-0e3d470c76d8.xml': 'https://v4vmusic.com/?playlist=cmwphrdls0p1iod01pl6nqa87',
  'https://v4vmusic.com/playlist/aa66cc11-ea7e-40c9-acfb-e78ef2b3ad14.xml': 'https://v4vmusic.com/?playlist=cmq3tm4g2021eod0inlrfp476',
  'https://v4vmusic.com/playlist/ef7bcfb7-68fc-400f-b953-6c547604c357.xml': 'https://v4vmusic.com/?playlist=cmpayn088057uod0iv8vaasbv',
  'https://v4vmusic.com/playlist/2b93eb4b-99b1-4ef5-bee7-4c3483e89604.xml': 'https://v4vmusic.com/?playlist=cmofsioxo3kkrod0jp2m3sujn',
  'https://v4vmusic.com/playlist/a1e0d00d-67fd-4d4b-b1d8-1025f303d63e.xml': 'https://v4vmusic.com/?playlist=cmknl4ld80045od0ivguql60f',
  'https://v4vmusic.com/playlist/20b23a40-7adc-48c8-9281-9fcbb87814c0.xml': 'https://v4vmusic.com/?playlist=cmk2scunq06zwod0i3y3hlp6b',
  'https://v4vmusic.com/playlist/c78c7559-8f06-4964-9d01-9fd17a0bac23.xml': 'https://v4vmusic.com/?playlist=cmja7hml407mhod0igtnv06no',
  'https://v4vmusic.com/playlist/39a09b5a-837f-4868-b0da-561cd35929b9.xml': 'https://v4vmusic.com/?playlist=cmj39ca83001xod0i7o3edfnk',
  'https://ericpp.github.io/rss/herbivore_college_years.xml': 'https://v4vmusic.com/?playlist=cmffv869200v3od1ydva7dsf2',
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/best-of-lightning-thrashes-playlist-rss.xml': 'https://v4vmusic.com/?playlist=cme7uk1gb0056p91y8rkhctp1',
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/001-to-025-boostagram-ball-playlist.xml': 'https://v4vmusic.com/?playlist=cme2su0cv0hzcli1xm4kre8lo',
};

/**
 * An app OTHER than this one where listeners make playlists: one group of the
 * Community section on `/playlists`, headed "Made on <name>", with a link to
 * where a listener makes a playlist there (Chad, 2026-12-04: "the separate apps
 * are starting to let you make playlist, sort that between the boost me bitch
 * playlist and the V for V music playlist. Just so people know").
 *
 * The playlists made on THIS app are not in it: they are the store's rows, and
 * the page puts them first under the brand's own name.
 */
export interface PlaylistApp {
  /** Stable key: the React key and the group's `data-playlist-app`. */
  readonly id: string;
  /** The app as it is written on screen, after "Made on". */
  readonly name: string;
  /**
   * The group's heading when it is not "Made on <name>": a group of playlists
   * made by hand rather than on an app (ChadF's own) names its maker instead.
   */
  readonly heading?: string;
  /**
   * Where a listener makes a playlist on that app (https): its own make page when
   * it has one, else its home page (Chad: "if there's not, then just put a link
   * for v4vmusic.com"). Absent for a group with no app behind it: no make link.
   */
  readonly makeUrl?: string;
  /**
   * The curated feeds made on that app, or listed there with the feed kept on
   * another host. Every entry of `COMMUNITY_PLAYLIST_URLS` is in exactly one app
   * (`check:community`).
   */
  readonly urls: readonly string[];
}

/**
 * The outside apps, in the order the page shows their groups.
 *
 * **Grouped by where the playlist was MADE, never by the host of its feed**: the
 * three cdn.kolomona.com feeds and the ericpp.github.io one are v4vmusic.com
 * playlists. A row is matched to its app by `feedUrlKey`, because Podcast Index
 * hands back its own spelling of a URL (`groupCommunityRows`).
 *
 * **Another app:** add an entry with its own `urls`, add those URLs to
 * `COMMUNITY_PLAYLIST_URLS` (the route and the search roster read only that
 * list), and leave them out of v4vmusic.com's list, as podtunes.app's and
 * ChadF's are. Keep
 * `COMMUNITY_PLAYLIST_URLS` an array of quoted strings:
 * `scripts/e2e-device-favorites.mjs` reads it as text, by position.
 */
export const COMMUNITY_PLAYLIST_APPS: readonly PlaylistApp[] = [
  {
    // Not an app: the playlists ChadF made with his own tooling. First, because
    // Chad wants them at the top (2026-12-10). No make link: there is nowhere a
    // listener makes one.
    id: 'chadf',
    name: 'ChadF',
    heading: 'Made by ChadF',
    urls: CHADF_PLAYLIST_URLS,
  },
  {
    id: 'v4vmusic',
    name: 'v4vmusic.com',
    // The page with the "Create Playlist" button, read from its page bundle on
    // 2026-12-04 (its strings ask the listener to log in; not tried, since
    // nothing is written to v4vmusic.com). `/playlists/new`, `/create` and
    // `/my-playlists` all 404.
    makeUrl: 'https://v4vmusic.com/playlists',
    urls: COMMUNITY_PLAYLIST_URLS.filter((u) => !PODTUNES_PLAYLIST_URLS.includes(u) && !CHADF_PLAYLIST_URLS.includes(u)),
  },
  {
    id: 'podtunes',
    name: 'podtunes.app',
    // Its "Your playlists" tab makes one: "Build your own mixes: create a
    // playlist here or pick 'Add to playlist' on any track" (its page bundle,
    // read 2026-12-08; nothing written there). `/playlists/new` and `/create` 404.
    makeUrl: 'https://podtunes.app/playlists',
    urls: PODTUNES_PLAYLIST_URLS,
  },
];

/**
 * Community playlists: BMB-hosted musicL feeds that listeners publish. The leaf
 * may not import `lib/brand.ts`, so the default is the buddy origin as a literal;
 * `check:community` asserts it equals `BRANDS.buddy.origin` when the env is unset.
 */
export const COMMUNITY_FEED_ORIGIN: string =
  process.env.NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN || 'https://www.boostmebuddy.com';

export const COMMUNITY_FEED_PATH = '/feeds/playlists/';

/** The feature switch: the maker, the list, search, admin and every write read it. */
export const COMMUNITY_PLAYLISTS_ON: boolean = process.env.NEXT_PUBLIC_COMMUNITY_PLAYLISTS === 'on';

/**
 * SERVER ONLY: the reads that keep a PUBLISHED playlist working — its feed file and
 * cover (`/feeds/playlists/*`), playing it from its feed URL (`/api/playlist`), and
 * finding it by guid (`/api/by-guid`). On wherever the feature is on, and also on a
 * deploy with `COMMUNITY_FEEDS=on` and the feature off. Production ran that way until
 * the maker launched there (2026-12-02), and it is how to turn the maker off without
 * losing the published feeds. The name has no
 * `NEXT_PUBLIC_` prefix, so a browser bundle always reads it as false.
 */
export const COMMUNITY_FEEDS_ON: boolean = COMMUNITY_PLAYLISTS_ON || process.env.COMMUNITY_FEEDS === 'on';

export function communityFeedUrl(id: string): string {
  return `${COMMUNITY_FEED_ORIGIN}${COMMUNITY_FEED_PATH}${id}.xml`;
}

export function communityCoverUrl(id: string, version: number): string {
  return `${COMMUNITY_FEED_ORIGIN}${COMMUNITY_FEED_PATH}${id}.jpg?v=${version}`;
}

/**
 * Each maker's publisher feed: `<origin>/feeds/publishers/<npub>.xml` lists every playlist
 * the maker published, and each of those playlists names it in `<podcast:publisher>`.
 * Keyed by npub (bech32, lower case), the form a person can share and read.
 */
export const COMMUNITY_PUBLISHER_PATH = '/feeds/publishers/';

export function communityPublisherFeedUrl(npub: string): string {
  return `${COMMUNITY_FEED_ORIGIN}${COMMUNITY_PUBLISHER_PATH}${npub}.xml`;
}

/** Cache-busting version for a cover: whole seconds of `updatedAt`. */
export function coverVersion(updatedAt: string): number {
  return Math.floor(Date.parse(updatedAt) / 1000);
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** The id when `url` is exactly `<origin>/feeds/playlists/<uuid>.xml`, else null. */
export function communityIdFromFeedUrl(url: string | undefined): string | null {
  if (!url) return null;
  const prefix = `${COMMUNITY_FEED_ORIGIN}${COMMUNITY_FEED_PATH}`;
  if (!url.startsWith(prefix)) return null;
  const m = new RegExp(`^(${UUID})\\.xml$`, 'i').exec(url.slice(prefix.length));
  return m ? m[1] : null;
}
