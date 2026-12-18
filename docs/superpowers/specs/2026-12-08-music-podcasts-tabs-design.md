# Music and Podcasts tabs, and the New music page

Approved by Chad on 2026-12-08 (bob, Telegram 322–349): layout B of three
mockups, answers "1" and "2", then the spam and AI corrections. Mockups:
`~/Vibe/agent-dispatcher/handoffs/img/bmb-music/2026-12-08-bmb-music-{a,b,c,desktop}.png`.

## Why

Chad: "Since BMB has a DeMu button I want to have a page to show all new music
also", "Sorted new to old like the DeMu", "I think I might need a dedicated music
section on the app for this and playlist", "Main page is still the search all and
Nostr feed but there is a music section with this new music addition, DeMu and
playlist", and "podcast also having a dedicated section in the library and the
app".

## Approaches (mockups)

- **A.** One Browse tab (All / Music / Podcasts), the New tab stays. 6 tabs.
- **B (picked: "I like b").** A Music tab and a Podcasts tab. The New tab splits:
  its Music half goes to Music › For you, its Episodes half to Podcasts › For you,
  and each tab carries its own badge. 6 tabs.
- **C.** Browse replaces New. 5 tabs.

## Design

### The dock

Home · Music · Podcasts · Live · Up Next · Library. Six cells clear the 44px floor
(the floor breaks at seven, `components/tab-bar.tsx`). The same bar serves desktop.

- **Music** lights `/music`, `/music/for-you`, `/demu` (and `/demu/about`) and
  `/playlists` (and `/playlists/make`). Its badge counts the unseen rows of For you
  (new albums from followed artists).
- **Podcasts** lights `/podcasts`. Its badge counts the unseen new episodes.
- **Library** keeps Favorites and Downloaded. Playlists moves to Music.
- **`/new`** redirects: `/new?view=music` to `/music/for-you`, `/new` to
  `/podcasts`, so old links and the installed app's old pages land.
- Opening a For you page marks ITS rows seen only (`useNewCounts({ markSeen })`),
  so the other tab keeps its number. The menu switch "New count on the tab" hides
  both numbers.

### The Music section

A link strip like `<LibraryNav>`: FOR YOU · NEW · DEMU · PLAYLISTS.

- **For you** (`/music/for-you`): the old New › Music half, unchanged.
- **New** (`/music`, the tab's landing page): the New music page below.
- **DeMu** (`/demu`) and **Playlists** (`/playlists`): the pages as they are, with
  the strip on top.

### The Podcasts section

`/podcasts`: the old New › Episodes half (new episodes of followed shows, DOWNLOAD
+ QUEUE ALL), unchanged. Trending and New shows come in a later PR.

### Home

Search all and the Nostr feed. The BROWSE DEMU button and the Playlists block
leave Home; the Music tab holds both. The search's DEMU type and its "browse all
DeMu →" link stay.

### The New music page (`/music`, `/api/new-music`)

- **What is on it (Chad's final rule):** every music feed in Podcast Index, from
  every host (Wavlake, Fountain, Podhome, Epoch Radio, self-hosted), that has a
  value block. AI-made music stays. Only spam goes.
- **The spam list is DeMu's (Chad: "Use the same spam list from the DeMu tab"):**
  the code list `lib/demu-hide-list.ts` (guids and authors) and every red X of
  /admin (album and tag). One list: an X hides the feed on both pages.
- **The value rule is one switch** (`NEW_MUSIC_NEEDS_VALUE` in `lib/demu.ts`), so
  it can be turned off in one line.
- **Order:** newest first, as DeMu (`sortDemuAlbums`). A platform stamps the date
  of a release, so the newest track's date places a row; a DeMu album also carries
  DeMu's `seenAt`, and an album on DeMu only joins the list (since 2026-12-16,
  `newMusicWithDemu`; docs/feeds.md).
- **How far back:** the newest 1,000 albums. All of them (about 8,700) would be
  about 3.6 MB of JSON, too much for a phone.
- **Data:** the same `/podcasts/bymedium?medium=music` call and value sources as
  DeMu, in a cache of its own (fresh 3 h, a failed refresh never cached). The value
  questions are asked only for the newest window, so a refresh costs a bounded
  number of calls. No saved copy and no new-feed check yet: a new feed shows at
  the next rebuild, 3 hours at most.
- **A row:** as on DeMu (cover, title, artist, tracks, date, "new", ♥); a tap opens
  the album (play, boost, download, + playlist). The cover badge names the app;
  the yellow emu marks only a feed that passes the DeMu host rule. Wavlake gets
  its own badge.
- A search box filters the whole list in the browser, as on DeMu.

## Later PRs

1. /admin lists the New music albums, so Chad can red X spam that is only there
   (the same table and keys).
2. Library: All / Music / Podcasts on Favorites and Downloaded; Podcasts ›
   Trending and New shows.

## Builder's calls

- The Music tab lands on New, not For you: New is what Chad asked for, and For
  you is empty for a listener who follows nobody.
- 3 hours fresh, window 1,500, at most 400 batch and 300 item questions a refresh.
- No new-feed check and no saved copy in this PR.
