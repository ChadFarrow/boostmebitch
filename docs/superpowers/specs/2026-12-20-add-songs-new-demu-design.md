# NEW and DEMU tabs in Add songs — design

2026-12-20. Repo `boostmebitch`, base `ui-batch`. Approved by Chad the same day ("yes").

## Intent

Chad, 2026-12-20, about to update his own playlist: "When we hit add song, could we also
show the newest released songs on there also? Since we have search and favorites already,
we might as well show the new. And let's add a demu tab in there as well."

## What he approved

`SEARCH · NEW · DEMU · FAVORITES`

- NEW is the list of /music and DEMU is the list of /demu: the same routes, the same order,
  and the red X's of /admin apply to both.
- Both lists hold albums and singles, not songs. A single has **+ ADD**: one press adds its
  song. An album opens to show its songs and has **+ ADD ALL**, as in SEARCH.
- Each row shows its date. A box at the top filters by artist or title.
- The check for songs that cannot play is the one SEARCH uses.

## Approaches

- **Albums and singles, as the two pages list them (picked).** Nothing new on the server,
  and the tab and the page cannot disagree.
- **A flat list of songs.** One new 21-track album would fill the screen, and the app would
  have to read every album first. Rejected.

## Left to the builder, and decided

- `episodeCount` is a hint: it only picks the words + ADD or + ADD ALL. The press loads the
  feed and says how many songs went in.
- A list is fetched when its tab is first opened, once, and then kept with its filter, its
  revealed rows and its place. An opened album belongs to the tab it was opened from.
- "Could not load" with TRY AGAIN, never an empty list, as on the two pages.
- No week headings: the date on the row is enough in a sheet.

## Plan (run inline)

1. `components/community/add-songs-browse.tsx`: `<AddSongsBrowse source hidden row>`.
2. `add-songs-sheet.tsx`: the two tabs, one `albumRow` for SEARCH, NEW and DEMU, an opened
   album for each tab, the place of each view.
3. `e2e:addalbum` section 12, `docs/ui.md`, `docs/feeds.md`.
