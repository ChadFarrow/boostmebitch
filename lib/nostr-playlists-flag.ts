// The switch for Nostr-only playlists (kind 30333,
// docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md). Import-free:
// `check:nostrplaylist` loads it under plain Node.
//
// OFF means this deploy neither READS nor WRITES the kind: a `?playlist=naddr1…`
// link falls back to the browse page and asks no relay. `ui-batch` reaches www
// in Chad's batch merge, so the read path is gated too, not only the maker.
export const NOSTR_PLAYLISTS_ON: boolean = process.env.NEXT_PUBLIC_NOSTR_PLAYLISTS === 'on';
