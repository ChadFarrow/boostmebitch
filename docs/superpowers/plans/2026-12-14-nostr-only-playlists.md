# Nostr-only playlists Implementation Plan

> **2026-12-20: the kind is now `32333`.** This file keeps `30333`, the number of the day it was written
> (docs/feeds.md, "Nostr-only playlists").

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

## Slices (slice 1 = #912; slices 2 and 3 on the same branch, no merge: Chad, 2026-12-14 17:50Z)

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

Chad, 2026-12-14 17:50Z: build slices 2 and 3 with NO merge. They go on the #912 branch
(`nostr-playlists`, draft + `hold`); `c27b4a47` is the slice 1 tip. `git merge origin/ui-batch`
to follow the base, never a rebase.

**Files:** `lib/nostr/playlist-event.ts`, `lib/nostr/playlists.ts`,
`components/community/playlist-maker.tsx`, `components/community/local-drafts-list.tsx`,
`lib/community/local-drafts.ts`, `scripts/check-nostr-playlist.mjs`,
`scripts/e2e-nostr-playlist-maker.mjs` (`npm run e2e:nostrmaker`), `docs/feeds.md`, `docs/testing.md`,
`.env.example`, `docs/ops.md`.

**Interfaces (produced):**
- leaf: `relayHintAllowed(url: string): boolean` (false for loopback, private and link-local IP
  literals, `localhost`, `*.localhost`, `*.local`; it judges the host string only, no DNS);
  `foldLine(s: string): string` (control characters to one space, trimmed) applied to `title`
  and `maker` at parse time; `encodeBase(createdAt, id)` / `decodeBase(s)` for the
  `nostr:<created_at>:<id>` string kept in `PlaylistDraftCache.expectedUpdatedAt`.
- `lib/nostr/playlists.ts`: `NostrBase { createdAt; id }`; `PlaylistChangedError { newer: ParsedNostrPlaylist; base }`,
  `PlaylistUnreadableError`, `PlaylistTooLargeError`, `PlaylistGoneError`;
  `publishNostrPlaylist(draft: PlaylistDraft, identity) → { naddr, d, address, base }`;
  `saveNostrPlaylist(naddr, draft, base, identity) → { base }`;
  `deleteNostrPlaylist(naddr, identity) → void`. `found` reads also carry `answered: string[]`.
- `lib/community/local-drafts.ts`: `nostrDraftSlot(d) = 'nostr-' + d`, `nostrDraftD(slot)`.

**Steps:**
- [ ] check vectors first (RED): `relayHintAllowed` (127.0.0.1, 10.x, 172.16–31.x, 192.168.x,
  169.254.x, `[::1]`, `[fd00::1]`, `[fe80::1]`, `localhost`, `a.localhost`, `box.local` refused;
  `relay.damus.io`, `172.32.0.1`, `10.example.com` kept); `foldLine` on `\n`, `\u2028`, `\u0085`;
  base round trip and junk; **writer/reader agreement**: every draft `validatePlaylistDraft`
  accepts at its caps (title 120, description 1000, name 64, art 2048) parses back through
  `parsePlaylistEvent(buildPlaylistTemplate(...))` with the same text and songs; `boostagramFeedUrl`
  (naddr → undefined, https → itself, undefined → undefined) and `isNostrPlaylistRef` vectors.
- [ ] leaf + `decodePlaylistNaddr` + the NIP-65 extra relays use `relayHintAllowed`; GREEN.
- [ ] Rebroadcast only when BOTH relay reads were `complete` (security note 2).
- [ ] Writer functions. SAVE and DELETE re-read with `fetchNostrPlaylist(naddr, { fresh: true })`;
  `unreadable` refuses ("The relays did not answer. Nothing was saved."); a newest id that is not
  the base refuses with `PlaylistChangedError`. `overBudget` runs before the signer. Every write is
  `signAndPublish(..., { owner })` + `assertPublished`, to `resolvePublishRelays` ∪ the relays
  that answered the read. DELETE: tombstone (assert), then kind 5 `['a', address], ['k','30333']`
  with `created_at` ≥ the tombstone's (assert). After a write the `reads` entry is replaced.
- [ ] Maker: a choice "RSS feed" (default) / "Nostr only" beside PUBLISH, shown only to a
  signed-in account on a NEW playlist with the switch on; never for a guest key. Branch BEFORE
  `submit()` (`submitNostr`). `?naddr=` loads the RAW text (never masked) for its maker only;
  others get "Only the person who made this playlist can edit it." Draft slot `nostr-<d>`; its
  `expectedUpdatedAt` holds the base. Published: a line with OPEN (`/?playlist=<naddr>`) and
  COPY LINK. DELETE says "A delete was sent to the relays", never "erased".
- [ ] Drafts list: a `nostr-` slot opens `/playlists/make?naddr=`; "+ PLAYLIST" skips it (as it
  skips every edit slot today).
- [ ] e2e:nostrmaker at 1280 and 390 mobile, local relay, throwaway NIP-07 key over a CDP binding:
  signed out shows no choice; publish Nostr only → the relay holds one kind 30333 with show-first
  `i` tags and our `client`; `/?playlist=` plays it; edit + SAVE → newer version; a second
  version written behind the form → SAVE refused with the newer title named, edits kept; a silent
  relay → SAVE refused, nothing written; DELETE → tombstone + kind 5, link says deleted; an
  over-budget draft → refused before any signer call. No UPLOAD, no BOOST.
- [ ] Docs: `docs/feeds.md` section gets the writer; `.env.example` + `docs/ops.md` name
  `NEXT_PUBLIC_NOSTR_PLAYLISTS`. checks.sh, then the review gate (no merge after it).

**Rulings:**
- Stale SAVE keeps the user's edits and names the newer version (title, song count) instead of
  replacing the form: the RSS maker's 409 does the same, and replacing the form loses work. Cost
  if wrong: the maker must press SAVE again knowingly to overwrite.
- DELETE does not refuse on a changed base: the maker asked to delete whatever version is newest.

### Task 4 — discovery and moderation (slice 3)

**Files:** `lib/nostr/playlist-event.ts` (moderator list), `lib/nostr/playlists.ts` (scans,
moderation read/write), `components/playlists-page.tsx` + a new
`components/community/nostr-playlist-rows.tsx`, `components/admin-page.tsx` + a new
`components/community/admin-nostr-playlists.tsx`, `components/home-page.tsx` (hidden link),
`scripts/check-nostr-playlist.mjs`, `scripts/e2e-nostr-playlist-mod.mjs` (`npm run e2e:nostrmod`).

**Interfaces (produced):** `PLAYLIST_MODERATOR_PUBKEYS: readonly string[]` (hex; EMPTY until Chad
confirms his npub); `playlistModerators()` = the constant, or `NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST`
only when `NODE_ENV !== 'production'` (pinned by a subprocess vector); `readModeration() →
{ state: 'ok', mod } | { state: 'degraded' } | { state: 'none' }` (`none` = no moderator set);
`scanNostrPlaylists({ authors? , limit }) → { items: NostrPlaylistSummary[], complete }` with the
kind 5 check; `moderatePlaylist(action, identity)` (read-merge-publish, refuses on a degraded read).

**Steps:**
- [ ] vectors: moderators empty in production even with the test variable set; a moderation event
  from a non-moderator ignored; union of two moderators; `moderationTagsAfter` round trips.
- [ ] Buddy masking: `cleanText` at the one display mapping (`nostrPlaylistPodcast` and the row
  summaries), Buddy only, loaded by dynamic import; the maker's `?naddr=` keeps the raw text.
- [ ] `/playlists`: a Nostr block with Featured, Yours, People you follow, Everyone. Everyone and
  Featured wait for the moderation read; degraded → "We could not read the hide list. Try again."
  + RETRY; no moderator set → "Everyone shows once this site has a moderator." Search filters the
  block's titles and maker names; a pasted `naddr1…` opens the playlist.
- [ ] Direct link: hidden or banned → "This playlist is hidden on this site". The maker's own
  `?naddr=` edit is never blocked by a hide.
- [ ] `/admin` tab "Nostr playlists" for a moderator account only: HIDE / UNHIDE / FEATURE /
  UNFEATURE per playlist, BAN / UNBAN per maker; read-merge-publish with `owner`; a degraded read
  refuses ("Could not read the current list. Nothing was changed.").
- [ ] e2e:nostrmod (local relay, throwaway moderator via the test variable on `next dev`): hide →
  gone from Everyone and the link says hidden; feature → in Featured; ban → every playlist of that
  maker gone; a silent relay makes HIDE refuse and publish nothing; Buddy masking (a Buddy dev
  server) shows asterisks, the edit form shows the raw text.

**Rulings:**
- A degraded moderation read on a DIRECT link shows the playlist: the link was shared on purpose,
  and withholding it on a flaky relay reads as "gone". Everyone and Featured still withhold.
  Cost if wrong: a hidden playlist shows by its link while the hide list cannot be read.
- With no moderator set, Everyone is withheld and says why; Featured is empty.

### Task 5 — zap, heart, share card (slice 4)

Device heart keyed by address; ZAP the maker through the existing tile (no `maker_ln`); share card
in `generateMetadata` reading FIXED relays only (never the naddr hints) for about 3 s.
