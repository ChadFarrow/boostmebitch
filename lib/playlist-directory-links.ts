import { COMMUNITY_FEED_ORIGIN } from './curated-playlists';

// The addresses the playlist directory gives out (`/playlists`' last line and
// `/playlists/directory`), in one place so the two pages cannot drift apart.
//
// The two OPML files are served on the feed origin only (Boost Me Buddy; every other
// host answers 301 there), so both pages link the ABSOLUTE address on
// `COMMUNITY_FEED_ORIGIN`, never a relative one: on the bitch site a relative link
// would be one redirect longer, and an app builder copies what the page shows.
// The paths are the routes' own (`PLAYLISTS_OPML_PATH`, `DIRECTORY_OPML_PATH` in
// lib/opml.ts on `main`, #942 and #943). They are written here because that module
// is not on this branch yet; once `main` is merged in, import those two constants.

/** List A: every playlist made on this app (`app/feeds/playlists.opml/route.ts`). */
export const PLAYLISTS_OPML_URL = `${COMMUNITY_FEED_ORIGIN}/feeds/playlists.opml`;
/** List B: every playlist `/playlists` shows, one group per source (`app/feeds/directory.opml/route.ts`). */
export const DIRECTORY_OPML_URL = `${COMMUNITY_FEED_ORIGIN}/feeds/directory.opml`;
/** The kind 30333 spec (PC20-Nostr `pc20-playlists.md`, PC20-Nostr #60). */
export const PLAYLISTS_SPEC_URL = 'https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-playlists.md';
/**
 * The relay filter that finds every playlist event. `30333` is `NOSTR_PLAYLIST_KIND`
 * (lib/nostr/playlist-event.ts); written as text here so `/playlists` does not load
 * the Nostr code to print one line. check:playlistdir pins the two equal.
 */
export const PLAYLISTS_NOSTR_FILTER = '{"kinds":[30333]}';
/** The directory page. */
export const PLAYLIST_DIRECTORY_PATH = '/playlists/directory';
