# Nostr-only playlists Implementation Plan

> **For agentic workers:** run inline with superpowers:executing-plans (workspace rule 10: plans
> run inline, never subagent-driven). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A playlist made on BMB that lives only on Nostr (kind 30333): no database row, no feed
route, read and played straight from relays, behind `NEXT_PUBLIC_NOSTR_PLAYLISTS=on`.

**Architecture:** An import-free leaf builds, parses and judges the event; a browser module in
`lib/nostr/` reads and writes it on relays. A Nostr playlist is an ordinary `Podcast` whose `url`
is its `naddr1…`, so `loadPlaylistPage` — the one door every playlist reader uses — branches on
that prefix and builds the page in the browser through `/api/episode-by-guid/batch`.

**Tech stack:** Next 15, React, Zustand, nostr-tools 2.19.4 (pinned), plain-Node `check:*` scripts,
CDP e2e on `scripts/local-relay.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-14-nostr-only-playlists-design.md`

## Global Constraints

- The kind is `NOSTR_PLAYLIST_KIND = 30333` (Chad, 2026-12-14), in ONE constant.
- Byte budget: refuse PUBLISH above **37,000 bytes** of the unsigned event JSON (UTF-8).
- Read at most **5000** `i` tags (`MAX_PLAYLIST_REFS`).
- WRITE the show-first song tag `['i','podcast:guid:<feed>','podcast:item:guid:<item>']`; READ it
  and the episode-first form `['i','podcast:item:guid:<item>','','podcast:guid:<feed>']`.
- Tags: `d` (random UUID), `title` ≤120, `description` ≤1000, `image` https ≤2048, `maker` ≤64,
  `i`…, `client` (`clientTag()`), `alt`; delete adds `['deleted','1']`; `content` empty.
- Moderation: kind 30078, `d` `boostmebitch:playlist-moderation` (Buddy also reads
  `boostmebuddy:playlist-moderation`); `p` = banned maker, `a` = hidden, `['a',addr,'','featured']`
  = Featured; signed by a moderator npub from a public constant.
- With the switch off, nothing reads or writes kind 30333 (ui-batch reaches www in Chad's batch).
- No test publishes from Chad's key or a site key; e2e uses a local relay and throwaway keys.
- `newPool()` only; `assertPublished` on every write; `owner` on every `signAndPublish`; a
  read-merge-republish reads with `collectEventsDetailed` and writes to `answeredRelays`.

## Review Focus

1. A pasted or shared `?playlist=naddr1…` on a deploy with the switch off: the page falls back to
   browse and asks no relay (Task 2 pins it).
2. A relay that connects and never answers: the read says "could not read", never "not found"
   (Task 2, `collectEventsDetailed.complete`).
3. A playlist whose `i` tag names a guid longer than the batch route accepts: the row is dropped
   before the request, never a forever-retryable `could-not-ask` (Task 2).
4. A third-party kind 30333 with an `nsec` in its title: never rendered (Task 1 vector).
5. An edit SAVE after another device saved: refused with the newer version shown (Task 3).

## Slices (one PR each, each to `ui-batch`, each from fresh `origin/ui-batch`)

### Task 1 — the pure leaf and its check (slice 1)

**Files:** create `lib/nostr/playlist-event.ts` (import-free), `lib/nostr-playlists-flag.ts`
(import-free), `scripts/check-nostr-playlist.mjs`; modify `package.json` (`check:nostrplaylist`),
`docs/claude-reference/check-scripts.md` (table row).

**Produces:**
- `NOSTR_PLAYLIST_KIND`, `NOSTR_PLAYLIST_MAX_BYTES`, `MAX_PLAYLIST_REFS`, `PLAYLIST_MODERATION_D`,
  `BUDDY_PLAYLIST_MODERATION_D`, `PLAYLIST_MODERATOR_PUBKEYS: string[]` (hex).
- `interface NostrPlaylistSong { feedGuid; itemGuid }`,
  `interface NostrPlaylistDraft { d; title; description; image: string|null; maker; songs }`.
- `buildPlaylistTemplate(draft, createdAt, client: string[]): EventTemplate-shaped object`.
- `buildTombstoneTemplate(d, createdAt, client)`.
- `playlistTemplateBytes(t): number` and `overBudget(t): boolean`.
- `parsePlaylistEvent(ev, deps: { holdsSecret, httpUrl, songFits }): ParsedPlaylist | null` —
  null = refused (wrong kind, no `d`, a length over its cap, a secret in text).
- `songsFromTags(tags, songFits)`, `newestPlaylistEvent(events)` (newer `created_at`; tie →
  lowest id), `deletedByKind5(newest, kind5s)`, `playlistAddress(pubkey, d)`.
- `parseModeration(events, moderators, dTags) → { banned, hidden, featured }`,
  `moderationHides(mod, address, pubkey)`, `moderationTagsAfter(tags, action)`.
- `NOSTR_PLAYLISTS_ON` (flag leaf).

**Vectors (each must fail against a naive version first):** both song forms read, order kept,
dupes dropped; legacy 2-element item tag and wrong-length tags ignored; 5001 `i` tags → 5000;
`javascript:` image → `image: null`; secret in title/description/maker → null; title of 121 →
null; budget at 36,999 / 37,001 bytes; tombstone → `deleted: true`; kind 5 as new → deleted,
older → not; newest wins, tie → lowest id; moderation `p`, `a`, featured, a non-moderator's event
ignored, two moderators unioned, an older version of one moderator ignored; `moderationTagsAfter`
keeps unknown tags.

### Task 2 — read and play by link (slice 1)

**Files:** create `lib/nostr/playlists.ts` (browser); modify `lib/podcast-meta.ts`
(`loadPlaylistPage` branch), `lib/util.ts` (`readPlaylistParam` naddr arm, `showShareUrl`),
`lib/nostr/index.ts` (barrel), `.env.example`, `docs/feeds.md`, `docs/nostr.md`;
create `scripts/e2e-nostr-playlist.mjs`, `package.json` (`e2e:nostrplaylist`).

**Produces:**
- `isNostrPlaylistRef(s): boolean` (`naddr1` prefix, in `lib/util.ts`, import-free side).
- `fetchNostrPlaylist(naddr): Promise<NostrPlaylistRead>` with
  `{ state: 'found', playlist, event } | { state: 'deleted' } | { state: 'missing' } | { state: 'unreadable' }`,
  relays = naddr hints ∪ maker NIP-65 write ∪ `DEFAULT_RELAYS`, kind 5 by `#a` in parallel,
  `unreadable` unless `complete` or an event is in hand; cached 60 s per address.
- `nostrPlaylistPodcast(parsed, naddr): Podcast` — `id = -fnvHash(address)`, `url = naddr`,
  `medium 'musicL'`, `isPreview: true`, no `podcastGuid`, no `value`, `nostrNpubs` = maker.
- `loadNostrPlaylistPage({ feedUrl, offset, limit }): Promise<PlaylistResponse>` — songs failing
  `songIdsFit` dropped, a page POSTed to `/api/episode-by-guid/batch`, a missing key →
  `could-not-ask` placeholder, `null` → `not-found`, `nextOffset` computed here (the reader IS the
  server for this list).

**e2e:** seed signed events on a local relay (throwaway key), open `/?playlist=naddr1…` at 1280 and
390 mobile: header title, rows, play two rows; a tombstoned one and a missing one fall back to
browse; a silent relay reads as unreadable; switch-off server asks no relay.

### Task 3 — maker publish, edit, delete (slice 2)

`components/community/playlist-maker.tsx` gets a PUBLISH choice (RSS feed default / Nostr only,
signed in only). `lib/nostr/playlists.ts` gains `publishNostrPlaylist`, `saveNostrPlaylist(base)`
(re-read with `collectEventsDetailed`, refuse "This playlist was changed somewhere else"),
`deleteNostrPlaylist` (tombstone + kind 5). Edit route `/playlists/make?naddr=…`; drafts keyed by
address. e2e: publish, read back, edit, stale SAVE refused, delete, signed-out shows no choice.

### Task 4 — discovery and moderation (slice 3)

`/playlists`: Featured, Yours, People you follow, Everyone (after the moderation read; RETRY when
degraded), search over titles and maker names, naddr paste in search. `/admin` tab "Nostr
playlists": hide / unhide / ban / feature, signed by the admin's own signer, read-merge-publish.
Buddy masks profanity at render. Hidden direct link → "This playlist is hidden on this site".

### Task 5 — zap, heart, share card (slice 4)

Device heart keyed by address; ZAP the maker through the existing tile (no `maker_ln`); share card
in `generateMetadata` reading FIXED relays only (never the naddr hints) for about 3 s.
