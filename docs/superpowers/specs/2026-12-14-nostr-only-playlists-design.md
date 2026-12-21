# Nostr-only playlists — a playlist that lives only on relays

> **2026-12-20: the kind is now `32333`.** This file keeps `30333`, the number of the day it was written
> (docs/feeds.md, "Nostr-only playlists").

Design, 2026-12-14. Chad answered the five design decisions on 2026-12-14 (D1–D5 below); what is
still open before a build is listed at the end. **Scope change, same day (D6, below): a playlist an
ACCOUNT makes in the BMB maker is now published in BOTH forms**, the hosted RSS feed of
`docs/feeds.md` ("Community playlists") and a Nostr event, and an existing RSS playlist gets its
Nostr copy when its maker next SAVEs it. The Nostr-only choice stays.

## Intent

Chad asked how a playlist made on BMB could be shared to Nostr "so I don't have to host them".
His words (2026-12-14):

- "The idea of using Nostr is so no one has to host anything."
- "Yes this is where I'm leaning with using Nostr. The current rss way works and I want to see how
  we do it with only Nostr. This does mean rss apps can't see them but that's fine for now."

So: a playlist that is **one signed Nostr event and nothing else**. No database row, no feed
route, no redirect, no cover route, no server state per playlist. The maker's key signs it, public
relays hold it, and BMB and Buddy read it straight from the relays. Podcast Index and RSS podcast
apps do not see it, and that is accepted for now.

## Goals

- A listener **signed in with Nostr** makes, edits and deletes a playlist that exists only as a
  Nostr event. A visitor with no Nostr account keeps the RSS way (D3).
- Anyone opens it by a link, plays it, boosts its songs and zaps its maker, on both brands.
- `/playlists` and search show these playlists beside the RSS ones, with no database.
- The song tag is the same form the favorites list (kind 10333) ends with, so one parser reads both.

## Non-goals

- RSS podcast apps and Podcast Index seeing these playlists (Chad: "fine for now").
- Turning a Nostr-only playlist into an RSS one, or the reverse. (An RSS playlist does get a Nostr
  COPY, D6; the RSS row stays.)
- Native Nostr audio (kind 36787 tracks). Every song is an RSS song, named by its guids.
- A private playlist. Every playlist event is public.

## Anti-goals (a failure even if it "works")

- **A server that holds a copy that matters.** A cache that speeds things up is fine; a playlist
  that exists only because our server stored it is the thing Chad asked to remove.
- **The maker gets a cut.** "No `<podcast:value>`, ever" (Chad, 2026-11-15) carries over: the event
  carries no `zap` split, and a row's sats go to the song's own value block only.
- **A playlist that shows up empty or wrong in another Nostr music app.** Publishing our shape under
  a kind whose readers expect a different shape pollutes their app.
- **Treating "no relay answered" as "deleted".** The read-trust rule (`relay-publishing.md`) holds.
- **A song tag form that forks from favorites.** Two parsers for one tag drift apart.

## What exists today (and what this replaces for a Nostr-only playlist)

| Today (RSS community playlist) | Nostr-only playlist |
|---|---|
| Postgres row (`lib/community/store.ts`), the authority | The newest event at the playlist's address, on relays |
| `GET /feeds/playlists/<uuid>.xml` | none |
| Publisher feed `/feeds/publishers/<npub>.xml` | none (a relay query by author does the same job) |
| Cover `GET /feeds/playlists/<uuid>.jpg` (server-built 2x2 grid) | the art link, else a grid drawn in the browser |
| NIP-98 write to `/api/community-playlists` | the maker signs the playlist event itself |
| 409 on a stale SAVE | read-then-write against the newest event (below) |
| Delete = 410 | a tombstone version plus a NIP-09 request (below) |
| Admin red X and ban list in the DB | a moderation event signed by an admin npub (below) |
| `maker_ln` stored hint for the ZAP tile | gone; the two relay hints stay |
| Podcast Index notice, podping, GitHub archive | none |
| `?playlist=<guid>` | `?playlist=naddr1…` |

**What stays on Vercel:** the app itself, and the shared read routes every playlist already uses:
`/api/episode-by-guid/batch` (rows), `/api/item-value` (who a row pays), `/api/audio-probe` and
`/api/episode-by-guid` (the song checks), `/api/art` (pictures), and the page metadata. None of them
keeps state per playlist.

## Approaches considered for the event kind

The kind decides who else can read the playlist. Facts checked 2026-12-14:

- **Kind 34139 is registered** in `nostr-protocol/registry-of-kinds` as "Music Playlist": an
  addressable event, `title` required, tracks as `a` tags. MSP 2.0 writes it for albums (with `d` =
  the album's podcast guid) and points its `a` tags at kind 36787 track events. Derek Ross's zaptrax
  NIP draft uses it the same way. Most RSS songs have no 36787 event, and BMB must not publish one
  for a song it does not own.
- **NIP-0a** (`nostr-protocol/nips#1043`, kind 31337) is still unmerged. Wavlake's draft uses other
  numbers again (30440/30441/30443).
- **NIP-51 bookmark sets** (kind 30003) are what zaptrax uses for "mixed-source" playlists, with `r`
  URL tags and `t` `music`. NIP-51 lists no `i` tag for sets.
- **The favorites list** is kind 10333 in the PC20-Nostr spec, with NIP-73 `i` tags, and is not yet
  registered (it waits for PC20-Nostr #59).

| | A. A new addressable kind in the PC20-Nostr spec (**chosen**) | B. Reuse 34139 with `i` tags | C. NIP-51 bookmark set (30003) with `i` tags |
|---|---|---|---|
| Who reads it | BMB and Buddy now; OnlyBoosts and StableKraft can, from the same spec as favorites | Every 34139 reader: zaptrax reads it; nodecast probably (not checked). MSP writes 34139 and never reads it | Every NIP-51 client |
| What they show | Nothing (unknown kind; the `alt` tag gives a line of text) | An **empty playlist**: zaptrax's `parseNostrMusicPlaylist` (`src/hooks/useNostrMusicTracks.ts`) accepts any event with `d`, `title` and `alt`, and takes tracks from `a` tags only, so ours lists with 0 tracks (read from the code, not run) | The playlist inside the maker's own bookmark lists, with tags they cannot play |
| Risk | No reader outside the PC20 apps until one adopts it | Pollutes their apps; their `d` = podcast guid convention collides with ours | Another client that edits the set can drop the `i` tags; mixes with real bookmarks |
| Relay `drops.basspistol.org` (music kinds only) | Probably refused (not measured) | Accepted | Probably refused |
| Spec work | A section in PC20-Nostr beside favorites, then a registry PR | A PR to the 34139 definition to allow `i` tags | A NIP-51 change, or a stretch of it |

**D1, decided (Chad, 2026-12-14): A**, a new kind in the PC20 spec, beside favorites. It is the
only choice that shows no other app a broken playlist, and it puts the playlist under the same spec,
the same tag form and the same readers as favorites. Its cost is reach: today only the PC20 apps
read it. This spec calls the kind `K` below.

### What the PC20-Nostr spec PR needs

The kind is defined in `ChadFarrow/PC20-Nostr` before any app writes it, as favorites was. The PR
holds:

1. **The kind number.** Chad picks it in that PR; it is not the builder's choice, because it goes
   into the public registry. `30333` is free in `nostr-protocol/registry-of-kinds` on 2026-12-14 and
   sits beside `10333`; the registry and the NIPs README are read again on the day of the PR.
2. **The event:** addressable (`d` is a random id, never a podcast guid), the tags of "The event"
   below, and that tag order is the playlist order.
3. **The song tag:** the same `i` form as a favorites episode entry, by reference to the favorites
   text, so one rule covers both. Readers accept both forms; writers use the form the favorites spec
   says apps write (PC20-Nostr #59, below).
4. **No payee in the event:** no `zap` or value tag; a song pays its own value block.
5. **Versions and delete:** the newest version wins (ties: lowest id), `created_at` after the
   version read, the tombstone version, and the kind 5 read.
6. **Relays and size:** publish to the author's NIP-65 write relays, and the size note (a bunker
   signer and a default strfry relay cap a playlist near 300 songs).
6a. **The feed pointer (D6):** an optional `["r", "<https feed URL>"]` says the same playlist is
   also an RSS feed at that address. A reader may open the feed instead; it is never a song. The
   event stays the full playlist on its own (the `i` tags are all there), so a reader that ignores
   `r` loses nothing.
7. **Test vectors** in the conformance suite, as favorites has.
8. **After it merges:** a `registry-of-kinds` PR for the kind, the same step that waits for 10333.

## The event

```json
{
  "kind": K,
  "pubkey": "<maker>",
  "created_at": 1765700000,
  "tags": [
    ["d", "<random uuid, made once at the first PUBLISH>"],
    ["title", "Songs for the drive"],
    ["description", "One line about the playlist"],
    ["image", "https://blossom.primal.net/<sha256>.jpg"],
    ["maker", "ChadF"],
    ["i", "podcast:guid:917393e3-…", "podcast:item:guid:cc59b81e-…"],
    ["i", "podcast:guid:bfd4d7c4-…", "podcast:item:guid:0a1b2c3d-…"],
    ["client", "BoostMeBitch"],
    ["alt", "Music playlist: Songs for the drive (20 songs)"]
  ],
  "content": ""
}
```

- **Addressable, not plain replaceable.** One maker has many playlists, so the address is
  `K:<pubkey>:<d>`. The `d` is a fresh random UUID, never a title slug (a rename keeps the
  address) and never a podcast guid (it is not a feed).
- **Songs are `i` tags, and tag order is the playlist order.** One song is one tag, in exactly the
  form the favorites list uses for an episode or track. The `i` tag has no URL hint (the favorites
  spec leaves that slot empty) and no song title: a reader resolves each song by its guids, as every
  playlist row is resolved today.
- **The song tag form is a dependency, not a decision here.** The favorites list writes the
  show-first form today. PC20-Nostr #59 proposes the episode-first form
  (`["i", "podcast:item:guid:…", "", "podcast:guid:…"]`), and no app writes it until Chad gives a
  separate yes. So: **the reader accepts both forms from day one** (the favorites parser already
  tells them apart by length), and **the writer uses whatever form favorites writes on the day this
  ships**. Two facts for that decision: the old-app risk that makes the favorites change slow does
  not exist for a new kind (no old reader of `K` exists), and only the episode-first form lets a
  relay answer "which playlists hold this song" (`#i` indexes the first value).
- **`title`, `description`, `image`** follow the RSS maker's rules today: title 1–120 characters,
  description up to 1000, image `https://` up to 2048 characters and checked by `checkArt`'s rules
  in the browser. The MADE BY box becomes the `maker` tag (the maker's typed name, as
  `<itunes:author>` today; empty means no tag).
- **`client`** comes from `clientTag()` (`BRAND.wireName`), so a reader can tell which site made it.
- **No `zap` tag, no `value`, no `medium` tag.** The kind says it is a music playlist.
- **`content` is empty.** The description is a tag, so a future client that shows `content` as text
  shows nothing unexpected.

### Size: the cap is a byte budget, not a song count

Measured 2026-12-14 (an event built locally, nothing signed or sent):

| Songs | Event JSON, show-first | Event JSON, episode-first | Wrapped in a NIP-46 `sign_event` request |
|---|---|---|---|
| 250 | 29.5 KB | 30.3 KB | 31.1–32.4 KB |
| 450 | 52.5 KB | 53.9 KB | 55.3–57.6 KB |
| 500 | 58.3 KB | 59.8 KB | 61.4–63.9 KB |
| 1000 | 115.8 KB | 118.8 KB | 121.9–126.9 KB |
| 2000 | 230.8 KB | 236.8 KB | 242.9–252.9 KB |

(36-character item guids. Across 14,402 songs in the public `chadf-musicl-playlists` feeds the
average item guid is 36.6 characters, but some reach 418, and 500 songs of 80-character guids make
an 82 KB event.)

The ceilings:

1. **strfry's default event cap is 65,536 bytes** (`maxEventSize` in `hoytech/strfry`'s
   `strfry.conf`, read 2026-12-14; also `maxNumTags` 2000 and `maxTagValSize` 1024). damus, primal,
   `drops.basspistol.org` and `relay.powr.build` run strfry. Their NIP-11 documents state only the
   WebSocket frame (`max_message_length`: 1,000,000 on damus and primal, 131,072 on basspistol and
   powr), not the event cap, so whether they kept the default is not known without a publish.
   `nos.lol` and `relay.nostrconnect.com` sent no NIP-11 document. `purplepag.es` states
   `max_event_tags` 2000. **So a playlist of more than about 1,990 songs fails on a default strfry by
   tag count alone.**
2. **A bunker signer is the tightest path.** Clave, Sidecar and Amber over NIP-46 get the event as a
   kind 24133 request on a signer relay (`relay.nostrconnect.com`, `relay.powr.build`). The request
   is the `sign_event` JSON, NIP-44 padded (to the next 8 KB step at this size, and NIP-44 stops at
   65,535 bytes of plaintext, `docs/signers.md`), then base64, which adds a third. Computed
   2026-12-14 (not sent):

   | Songs | Event JSON | `sign_event` plaintext | Padded | Kind 24133 event |
   |---|---|---|---|---|
   | 250 | 30.0 KB | 32.1 KB | 32,768 | about 44 KB |
   | 320 | 38.2 KB | 40.9 KB | 40,960 | about 55 KB |
   | 330 | 39.4 KB | 42.2 KB | 49,152 | about 66 KB: **over strfry's default** |
   | 500 | 59.5 KB | 63.6 KB | 65,536 | about 88 KB |

   The signed reply comes back the same way and is about 200 bytes larger. So on a signer relay
   with strfry's default cap, the largest playlist a bunker can sign is about **310 songs**.
3. **Amber over NIP-55 passes the event in an intent.** The largest event that survives that path is
   not measured.

**So the v1 rule is a byte budget:** the maker measures the unsigned event before it asks for a
signature and refuses PUBLISH above **37,000 bytes**, about **300 songs** with normal guids, with a
message that names the song count that fits. One budget for every signer, so a playlist made with a
browser extension can still be edited later from a phone with Clave. It is below `MAX_SONGS` (500)
of the RSS maker. **The budget goes up only after the build measures it** against a default strfry
and a real bunker round trip (test plan). A browser extension or a local key could carry about
60,000 bytes (about 500 songs), if Chad wants a larger budget for those paths only.

A Nostr-only playlist **cannot hold Chad's long playlists** (1,000–2,100 songs) in one event. A
playlist made of several linked events is possible later; it is left out of v1 because every part is
a separate signature and a separate thing to keep in step.

## Relays

- **Publish** to `resolvePublishRelays()` (the maker's NIP-65 write relays unioned with
  `DEFAULT_RELAYS`), through `signAndPublish` with its `owner`, and record nothing until
  `assertPublished` passes.
- **Read one playlist** from the `naddr`'s relay hints, the maker's NIP-65 write relays (kind 10002
  from `PROFILE_RELAYS`), and `DEFAULT_RELAYS`. Take the newest event (ties: lowest id, as the
  favorites spec says). When a relay holds an older version, send it the newest one as it is (no new
  signature), as the favorites spec text proposes.
- **Discovery scans** use `DEFAULT_RELAYS` with `FEED_QUIET_MS` (the broad-scan rule). A music relay
  is added only after it is measured with this app's own filter, and only if it takes kind `K`.
- **Not found has three states**: found; not found (every reached relay answered and none had it);
  could not read (anything else). Only the second one says "This playlist is not on Nostr".

## How `/playlists` and search find them, with no database

Three sources, merged and de-duplicated by address:

1. **Yours:** `{kinds:[K], authors:[you]}`. Shown in "Your playlists".
2. **People you follow:** `{kinds:[K], authors:<your follows>}` in chunks, when signed in.
3. **Everyone:** `{kinds:[K], limit:200}` on the scan relays, newest first, **after** the moderation
   event below is read. A relay answers at most 500 events (`max_limit` 500 on every relay that
   states it: damus, primal, fountain, basspistol, purplepag.es, powr), so "everyone" is the newest
   few hundred, not every playlist ever made. Both brands show this row (D5).

Plus **Featured:** the `a` tags of the admin-signed moderation event (below), so Chad can put a
playlist on the page by hand.

**Search** matches the typed words against the titles and maker names the three sources returned,
with the same typo tolerance as the RSS lanes. NIP-50 search is not assumed (few relays support it).
A link pasted into search (`naddr1…` or a BMB link that holds one) opens the playlist.

**D2, decided (Chad, 2026-12-14): relays only in v1.** The read index (`services/nostr-index`, on
Railway) does not subscribe to kind `K`. It may come later as a speed step, if the scan is slow or
sees too few playlists; it would be a shared cache, never the authority.

## Edit and delete

- **Edit = a newer event at the same address.** The maker loads the newest version and keeps its
  `(created_at, id)` as the base. At SAVE it reads again; if the newest is no longer the base, it
  refuses with "This playlist was changed somewhere else" and shows the newer version (the 409 of
  today, done on the client). The new event's `created_at` is later than the base's, even with a
  slow clock. Unsaved edits keep the draft rules of today (`storage.playlistDraft`, keyed by the
  address instead of the uuid).
- **Delete = two events.** First a **tombstone**: a new version at the same address with no `i`
  tags, a `["deleted", "1"]` tag and an empty title. Every relay keeps only the newest version of an
  address, so a relay that ignores NIP-09 still serves the tombstone. Then a **NIP-09 kind 5** with
  the `a` address. A relay that honours NIP-09 then drops the tombstone too, and a relay that missed
  both still serves the old live version. So **every read of one playlist also asks
  `{kinds:[5], authors:[maker], '#a':[address]}`** on the same relays, and the reader shows "This
  playlist was deleted" when the newest version is a tombstone, or when a kind 5 from the maker is
  at least as new as the newest version it found. A scan for `/playlists` does the same check for
  the playlists it shows. The page never says the playlist is erased from every relay; it says a
  delete was sent, as MSP does.

## Both forms: the Nostr copy of an RSS playlist (D6)

**D6, decided (Chad, 2026-12-14): "Any new ones do both and when a user changes a current one it
now goes to Nostr also".** Chad wants real playlists in both forms, so other apps have them to test
against.

- **Who:** a signed-in account, with the switch on. The maker's PUBLISH AS choice is "RSS feed and
  Nostr" (picked first) or "Nostr only". **A guest key stays RSS only, with no Nostr copy** (Chad,
  2026-12-14, when asked about the guest key: "Keep rss only").
- **When:** after the RSS row is saved (PUBLISH, and every SAVE of an existing RSS playlist), the
  maker signs and sends the copy. It runs in its own try: a copy that fails never turns a saved
  playlist into an error. The maker says "Saved. The Nostr copy was not sent", with the reason and
  RETRY. A SAVE therefore asks the signer twice (the NIP-98 write, then the event).
- **What:** `d` is the row's id, so one RSS playlist has one address forever. `["r", <feed URL>]`
  points at the feed (6a above). The text and songs are what the server STORED (on Buddy, masked
  at write time), read back after the save, never the form, so the two forms say the same thing.
  The copy is signed by the account that owns the row; a row whose owner is another key gets none.
- **Source of truth: the RSS row.** Each BMB SAVE replaces the copy. A change made to the copy in
  another Nostr app is overwritten at the next BMB SAVE, and the edit form says so ("A change made to
  that copy in another app is replaced"). BMB never reads the copy back into the row.
- **Too large:** a playlist past the event budget (about 300 songs) stays RSS only, and the maker says
  so in a plain line. If an older copy exists (the playlist grew), it is deleted (tombstone + kind 5)
  so no stale half-list stays on the relays.
- **Delete:** the RSS DELETE also deletes the copy (tombstone + kind 5), when a copy is on the
  relays. `/admin` DELETE and BAN act on the row only; the copy then outlives them until moderation
  (below) hides it. That gap closes with the moderation slice.
- **Listing:** `/playlists` shows the RSS row; a scan that finds the copy collapses it into that row
  only when the event's author is the row's owner (else anyone could shadow a row by reusing its id
  as `d`).

## No guest key in v1 (D3)

**D3, decided (Chad, 2026-12-14): a Nostr-only playlist needs a Nostr account.** A visitor with no
account keeps the RSS way, with the guest key of today (`docs/feeds.md`, "Making a playlist without a
Nostr account"), unchanged. The maker offers **Nostr only** only to a signed-in account. The reason
it is left out: a guest key would have to sign a public event, and if the browser lost the key,
nobody could edit or delete that playlist, Chad included.

## Moderation without the database

There is no row to delete, so moderation is a **read filter**:

- **One moderation event**, kind 30078 (NIP-78 app data), `d` `boostmebitch:playlist-moderation`,
  signed by an admin npub with that admin's own signer on `/admin`. Tags: `p` for a banned maker
  (all their playlists hide), `a` for one hidden playlist, and `a` with a `featured` marker for the
  Featured row. The site key and the server sign nothing.
- **The browser must know whose event to read.** `ADMIN_NPUBS` is a server variable, so the
  moderator npubs become a public constant (an npub is public), and a reader takes the event only
  from those keys.
- **It is a whole-list replaceable event, so the favorites rules apply to it**: read the newest,
  merge the change, publish, never on a degraded read, `assertPublished`, `owner` on
  `signAndPublish`, and a `created_at` after the version read. With two moderators, each signs their
  own event, and a reader unions them, so one moderator cannot overwrite the other's list.
- **Buddy reads a second event** (`d` `boostmebuddy:playlist-moderation`) as well as the first, so
  Buddy can hide more than BMB. Buddy also masks profanity in titles, descriptions and maker names
  when it renders them (the masking the RSS route does at write time moves to read time).
- **"Everyone" is an open scan with a deny list.** A new playlist by anyone shows until a moderator
  hides it, as on the RSS list today, where any maker shows until banned. **D5, decided (Chad,
  2026-12-14): Buddy shows "Everyone" too**, with the deny list and the profanity masking at read
  time.
- **A reader shows "Everyone" and "Featured" only after the moderation event is read.** If it cannot
  be read, those two rows say so and offer RETRY ("a guard that silently withholds must say so");
  "Yours" and "People you follow" still show.
- A direct link to a hidden playlist opens a "This playlist is hidden on this site" screen, not the
  playlist.

**D4, decided (Chad, 2026-12-14): an admin npub signs the moderation event**, with that admin's own
signer on `/admin`. No new secret goes on Vercel, and the site key (`SITE_NOSTR_SK`) signs nothing
here.

## Hostile input moves to the reader

Any app or script can publish kind `K`, so every check the routes do at write time is done again
when the event is read:

- Signature (nostr-tools' pool verifies), kind, `d` length, title and description length and
  secret-key check (`textHoldsSecret`: a playlist whose text holds an `nsec` or NWC string is not
  shown), image through `httpUrl` and `safeUrlAttr`, at most 5000 `i` tags read
  (`MAX_PLAYLIST_REFS`), each `i` tag parsed by the favorites parser and `songIdsFit`, unknown tags
  ignored.
- **The writer refuses a secret before it signs.** A published event cannot be called back.
- **A `?` anywhere in the event is an Amber hazard** (`check:ambersafe`), not only in the title:
  some item guids are permalink URLs (the longest measured is 418 characters), and a guid cannot be
  rewritten. So the whole event JSON goes through `escapeJsonForAmber`
  (`lib/nostr/amber-safe-text.ts`) before it is handed to Amber, as a boost note does; the signed
  bytes stay plain JSON.
- **Song checks run in the browser before PUBLISH**, as today (`whyNotPlayable`, `checkAlbum`,
  `MIN_SONGS`). The server's `verifySongs` has no write to guard, so it goes.

## Playing, paying and zapping

- **The player** reads the event, turns its `i` tags into refs, and resolves rows through
  `/api/episode-by-guid/batch`, `PLAYLIST_PAGE_SIZE` (50) at a time, as `/api/playlist` does for an
  RSS playlist today. No server route reads the relays for the player.
- **The playlist is a list medium.** The `Podcast` built from the event has medium `musicL`, no
  podcast guid and no value block, so `isPlaylistMedium`, `payableValue` and `favoriteIdsFor` treat
  it as a container that is never a song's parent. Rows are asked about by `episode.podcastGuid`.
  **Whose value block pays a row does not change** (`docs/feeds.md`): the song's own, never the
  playlist's.
- **ZAP the maker** is a NIP-57 zap to the event's author with the playlist's `a` tag, read from the
  maker's kind:0 `lud16`. The tile keeps the two relay hints of `docs/money-boosts.md` ("A HINT
  lights the tile"): the cached kind:0, then the first kind:0 a relay sends. The third, stored hint
  (`maker_ln`) goes, because there is no row. Only the settled read names the payee, as today.
- **A boost note heard on a Nostr playlist** names it with the `a` tag and a `?playlist=naddr1…`
  link. `noteBrandFor` sees no hosted feed origin, so the note wears the active brand.

## Links, share and favorites

- **Deep link:** `?playlist=naddr1…` (the naddr carries kind, author, `d` and relay hints). The page
  tells an naddr from a guid or feed URL by its prefix. Old `?playlist=` links are unchanged.
- **Share:** `https://<this brand's origin>/?playlist=naddr1…`, and `nostr:naddr1…` for Nostr
  clients. A share card (`generateMetadata`) does one bounded server-side relay read (about 3 s) for
  the title and art; on a miss it shows the generic brand card. Nothing is stored.
- **Cover:** the `image` link. With no link, the browser draws the 2x2 grid from the first four
  different song pictures (`pickCoverLinks`, `coverSpots`, already client-side for the maker
  preview). No server builds a cover image.
- **The heart:** a Nostr playlist has no podcast guid, so it cannot go on kind 10333 as an `i` tag.
  v1 uses the device-only path of #737 (`bmb:devfavs`), keyed by the address. An `a` entry in the
  favorites list is a PC20-Nostr spec change first.

## Brand differences

- Both brands read and write the same kind and the same events; a playlist made on one plays on the
  other. The `client` tag says which site made it.
- Buddy reads its extra moderation event and masks words at render time (above).
- `BRAND` names only the `client` tag and the share origin. The `d` tag and the moderation `d` tags
  are fixed strings, not per brand, except the Buddy moderation event, which exists only for Buddy.

## Launch

- Behind a new switch, `NEXT_PUBLIC_NOSTR_PLAYLISTS=on`, on alpha first. The maker gets a choice at
  PUBLISH: **RSS feed** (today's way, the default) or **Nostr only**, the second only when signed in
  with Nostr (D3). Changing the default is Chad's call after alpha.
- The pure parts (build the event, parse it, the byte budget, the tombstone, the moderation filter)
  go in one import-free module with a `check:*` script and vectors, as `check:community` does today.

## Test plan for the build (throwaway keys only)

No event goes to a public relay, from any key. Chad's account is never used.

- **Pure checks** (new `check:*`): both song tag forms read; tag order kept; hostile tags refused
  (secret in text, `javascript:` image, 5001 `i` tags, an `i` tag of the wrong length); byte budget
  at 36,999 and 37,001 bytes; tombstone read as deleted; moderation filter (`p`, `a`, featured); newest
  version wins and ties go to the lowest id.
- **Local relay** (`npm run relay`) with throwaway keys: publish, read back, edit, a stale SAVE
  refused, delete (tombstone and kind 5), a relay that holds an old version gets the newest, three
  read states (found, not found, could not read with a relay that never answers).
- **strfry with its default config** in the sandbox (Docker, `--memory 2g --cpus 1`): an event just
  over 65,536 bytes and one with 2001 tags are refused, and a kind 24133 request for a 37,000-byte
  playlist passes. Then a real NIP-46 round trip against a local bunker on that relay at the budget,
  so the budget is proved, not computed.
- **Public relays: NIP-11 reads only**, never a write.
- **Browser e2e** (headless Chrome, muted, CDP): make a playlist signed in with a throwaway key;
  signed out, the maker offers no Nostr-only choice and the guest RSS path is unchanged; open its
  `?playlist=naddr1…` link in a fresh profile, play two rows, the ZAP tile against a stubbed LNURL
  endpoint (no sats move), `/playlists` with the three sources and a hidden playlist, Buddy masking,
  phone layout under device emulation.
- **Signers:** the bunker path at the byte budget against a local bunker. Amber over NIP-55 with a
  large event and a `?` in the title, and Clave, are real-phone tests only when Chad asks.

## Chad's decisions (2026-12-14, on Telegram)

| | Decision | Answer |
|---|---|---|
| D1 | The kind | A new kind in the PC20 spec, beside favorites |
| D2 | The Railway read index for `/playlists` and search | Not in v1: relays only; maybe later |
| D3 | Nostr-only playlists for a visitor with no Nostr account | No: they need a Nostr account; guests keep the RSS way |
| D4 | Who signs the moderation event | An admin npub |
| D5 | Does Buddy show "Everyone"? | Yes, with the deny list and profanity masking at read time |
| D6 | An account's maker playlists | Both forms: RSS and a Nostr copy at each PUBLISH and SAVE; Nostr only stays a choice; a guest key stays RSS only |

## Before a build can start

1. **The favorites song form** (PC20-Nostr #59): the playlist writes the `i` form that favorites
   writes. Chad's separate yes on the episode-first form decides which form that is on the day the
   build ships. The reader takes both forms either way, so a build can start before that yes only
   if it writes the form favorites writes then (show-first today).
2. **The PC20-Nostr spec PR for kind `K`** (the list above), with **the kind number, which Chad
   picks**. It follows #59, because it refers to the favorites song tag.
3. **The moderator npubs** as a public constant: which admin npubs sign the moderation event (today
   `ADMIN_NPUBS` holds them only on the server).
4. **A larger size budget** is not needed to start; the 37,000-byte budget holds until the build
   measures the bunker path.

## Calls made in this design (Chad may overrule)

- Addressable event with a random UUID `d`; songs as favorites-form `i` tags, no title hint.
- A 37,000-byte budget (about 300 songs) for every signer, set by the bunker path; no multi-event
  playlists in v1.
- No `zap` split on the event; ZAP the maker by NIP-57 from kind:0.
- Delete is a tombstone plus NIP-09.
- Moderation is a read filter from a kind 30078 event per moderator; "Everyone" waits for it.
- A boost note heard on a Nostr playlist wears the active brand (no hosted feed origin).
- Every read of one playlist also asks for the maker's kind 5 by `#a`.
- The heart is device-only in v1.
- The browser draws the cover; the share card does one bounded server read and stores nothing.
- Behind `NEXT_PUBLIC_NOSTR_PLAYLISTS`, alpha first, RSS stays the default.
- The Nostr copy (D6): the RSS row is the source of truth and each SAVE overwrites the copy; `d` = the
  row's id; an `r` tag points at the feed; built from the stored row; too large = RSS only, an old
  copy deleted; `/playlists` collapses a copy into its row only when the authors match.

## Left to the builder

- Nothing about the kind: its number comes from the PC20-Nostr PR.
- How the `Podcast` object for a Nostr playlist gets an id that never collides with a Podcast Index
  id, and how `<HomePage>`'s URL mirror handles `?playlist=naddr1…`.
- Where the new module lives (`lib/nostr/` for relay reads, an import-free leaf for the pure parts),
  keeping `lib/storage.ts` under `lib/nostr/` (`check:amber`).
- The words of the PUBLISH choice, short, in the style of today's start choice.
