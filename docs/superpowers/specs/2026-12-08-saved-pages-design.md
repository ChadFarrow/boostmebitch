# Five tabs, and a Saved page under Music and Podcasts (PR 3a)

Approved by Chad on 2026-12-08 through bob (Telegram 374–389, mockup B
"no Library tab": `~/Vibe/agent-dispatcher/handoffs/img/bmb-music/2026-12-08-podcasts-B-no-library.png`),
and the split into PRs 3a / 3b / 4 / 5 confirmed by bob the same day.

## Why

Chad: "Maybe we move favorites into music and podcast and remove the library
tab?", "Because this page has always been hard to read", "Then downloads can be
there too", "Music and podcast are just what you have favorites or saved at this
point." Then "1": five tabs, Podcasts = For you + Saved, Music = For you · New ·
DeMu · Playlists · Saved, settings to the account menu (PR 4), Recommended later
(PR 5), and the new tracks of favorited albums to Music › For you (PR 3b).

## Approaches

- **A. Keep the Library tab with All / Music / Podcasts filters.** Rejected by
  Chad (mockup A).
- **B (picked). No Library tab; each tab has a Saved page.** Short sections with
  `ALL N →`.
- **How ALL → opens the full list (builder's call):** the existing `/favorites`
  with a preset filter, not a second list. `/favorites` is the one page whose
  hearts publish the shared kind:10333 event; a second full list is a second
  writer.

## Design

### The dock

Home · Music · Podcasts · Live · Up Next. `/favorites` and `/downloads` stay as
pages and light no tab (the account menu reaches `/favorites` in PR 4; until
then each Saved page links to it). Offline (`navigator.onLine === false`) Music
opens `/music/saved` and Podcasts `/podcasts/saved`.

### The switches

- Music: For you · New · DeMu · Playlists · **Saved** (`/music/saved`).
- Podcasts (new `<PodcastsNav>`): **For you** (`/podcasts`, the page as it is) ·
  **Saved** (`/podcasts/saved`). Recommended joins in PR 5.

### The side of a favorite

One pure rule, `savedSide(medium)`: `music`, `musicl` and `publisher` are Music;
every other declared medium is Podcasts; no medium is `unknown`, which neither
page lists and both name in one line ("N favorites have no known type yet",
linking to All favorites). Downloads keep their own rule (`downloadSection`), so
the DOWNLOADED counts equal the two sections of `/downloads`.

### Music › Saved

- **ALBUMS · N** (`music` feeds) and **SINGLES · N** (`music` items; `/favorites`' own word, from `crossSplitLabel`): cover tiles,
  4 across on a phone, 8 on a desktop; `ALL N →` opens `/favorites?tab=music&split=feeds|items`.
- **PLAYLISTS · N** (`musicl` feeds, device-only ones too), only when not empty:
  tiles, `ALL N →` to `/favorites?tab=musicl`.
- **ARTISTS · N**: the favorited publisher feeds and the ♡ ARTIST follows, one
  chip each (deduped by guid), 8 chips and a `+N` chip that shows the rest in place.
- **DOWNLOADED · N**: the first 3 music downloads as `/downloads` draws them
  (play, show), `ALL N →` to `/downloads`.

### Podcasts › Saved

- **SHOWS · N** (`podcast` feeds) and **EPISODES · N** (`podcast` items), and one
  section per other Podcasts-side medium that has favorites (video, audiobook…),
  named as `/favorites` names it (`crossSplitLabel`).
- **DOWNLOADED · N**: the first 3 podcast downloads; `ALL N →` to `/downloads`,
  shown also at 0, because "Delete after playing" is set there.

### Both pages

- A tile or row opens the show with "← back to saved" (its own list-handoff origin).
- They render and link only: no heart, no favorites write.
- DOWNLOADED renders at once, never behind the favorites sync state.
- Offline, DOWNLOADED comes first.
- Footer: "All favorites, with backup, restore and OPML →" (`/favorites`).
- Nothing at all on the side: one card with how to fill it.

### `/favorites`

Reads `?tab=<medium>&split=feeds|items` once from `window.location` on mount and
applies it as if the reader had pressed that filter. Otherwise unchanged.

### Offline documents

The service worker precaches `/music`, `/podcasts`, `/music/saved` and
`/podcasts/saved` beside `/`, `/downloads` and `/favorites`, so a tap with
`navigator.onLine` wrong still lands on a page whose switch leads to Saved.

## Not in 3a

The account-menu settings (PR 4), Recommended (PR 5), the album-track move
(PR 3b), and "Most favorited" (waits for Chad).
