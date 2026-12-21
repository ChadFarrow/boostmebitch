// The switch for Nostr-only playlists (kind 32333,
// docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md). Import-free:
// `check:nostrplaylist` loads it under plain Node.
//
// OFF means this deploy neither READS nor WRITES the kind: a `?playlist=naddr1…`
// link falls back to the browse page and asks no relay. `ui-batch` reaches www
// in Chad's batch merge, so the read path is gated too, not only the maker.
export const NOSTR_PLAYLISTS_ON: boolean = process.env.NEXT_PUBLIC_NOSTR_PLAYLISTS === 'on';

// The POINTER form of kind 32333 (PC20-Nostr `pc20-playlists.md`; plan "playlist
// directory and the Nostr update signal", PR 4). ON: an account's SAVE or PUBLISH of
// an RSS playlist with "Also send to Nostr" ticked (lib/nostr-send.ts; off until the
// account ticks it, Chad 2026-12-20) sends a pointer (its feed URL, feed GUID, title
// and cover, no songs) in place of the full Nostr copy, and an naddr that names a
// pointer opens only when its feed answers for the key that signed it
// (`/api/nostr/playlist-trust`).
//
// On alpha only since 2026-12-20 (Chad); off on www, beta and Buddy. INDEPENDENT of
// `NOSTR_PLAYLISTS_ON`: a deploy can send pointers with the Nostr-only playlists
// still off, and with this one off alpha sends the full copy, under the same box.
export const NOSTR_PLAYLIST_POINTERS_ON: boolean = process.env.NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS === 'on';
