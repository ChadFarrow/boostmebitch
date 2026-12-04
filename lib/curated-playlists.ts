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
 * they span two hosts and four authors, and **no publisher feed lists them**:
 * v4vmusic.com publishes none — measured, `/publisher.xml`, `/feed.xml` and
 * `/playlists.xml` all 404 and `/api/playlists` answers 401 — so the zero-deploy
 * road this module prefers genuinely does not exist for them.
 *
 * **They are a separate collection rather than extras appended to ChadF's.**
 * The previous arrangement (`EXTRA_PLAYLIST_URLS`) appended them to that feed's
 * own children, which put Ashna's and Aaron of Essex's work in a row the app
 * introduces as ChadF's — the same false claim about authorship that keeps them
 * out of the publisher feed itself. Two collections cost one more heading; one
 * collection costs somebody else's credit.
 *
 * Named for what it IS, never for a host: the Lightning Thrashes entry is on
 * cdn.kolomona.com, so "v4vmusic playlists" would have been false on screen the
 * day it shipped.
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
export const COMMUNITY_COLLECTION_TITLE = 'Community playlists';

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
  // Libre, 383 tracks. The one entry not on v4vmusic, and the reason this
  // collection is not named after a host.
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
  // "The College Years Playlist" — Herbivore Fan, 10 tracks. Its owner keeps the
  // feed on ericpp.github.io, not on v4vmusic.
  'https://ericpp.github.io/rss/herbivore_college_years.xml',
  // "Best of Lightning Thrashes Playlist" — Sir Libre, 49 tracks.
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/best-of-lightning-thrashes-playlist-rss.xml',
  // "Boostagram Ball Playlist 1 to 25" — 278 tracks.
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/001-to-025-boostagram-ball-playlist.xml',
];

/**
 * The v4vmusic.com page of a curated playlist, by its feed URL: the row's credit
 * line ("made on v4vmusic.com") links to it.
 *
 * Only the entries added from Chad's pick of 2026-12-04 carry one. The seven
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
  'https://ericpp.github.io/rss/herbivore_college_years.xml': 'https://v4vmusic.com/?playlist=cmffv869200v3od1ydva7dsf2',
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/best-of-lightning-thrashes-playlist-rss.xml': 'https://v4vmusic.com/?playlist=cme7uk1gb0056p91y8rkhctp1',
  'https://cdn.kolomona.com/podcasts/lightning-thrashes/playlists/001-to-025-boostagram-ball-playlist.xml': 'https://v4vmusic.com/?playlist=cme2su0cv0hzcli1xm4kre8lo',
};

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
