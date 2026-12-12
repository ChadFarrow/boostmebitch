# Downloads: podcasts and music in two sections

Approved by Chad on 2026-12-06 (bob topic chat, answer "a").

## Why

Chad (2026-12-06, from the iPhone app, Library → Downloaded): "I want my podcast
and my music to be separate. And the remove after play settings should really
only be for podcasts and not for music." Then: "Same thing with the delete all
button, that should be for podcast or music or all … if you download [music], you
want to keep it longer than you would, say, a podcast, and when you finish it, you
want to delete it."

Music is downloaded to keep. A podcast episode is downloaded to hear once. The
page showed both in one list, with one DELETE ALL and a "Delete after playing"
switch that looked as if it applied to everything.

## What exists

- "Delete after playing" already removes **podcast episodes only**:
  `deletesAfterPlay(feedMedium)` (`lib/util.ts`) is true only for a known medium
  that does not play as tracks. An unknown medium (a record from before the
  field, a playlist track) is kept. Only the page did not show this.
- DELETE ALL (`downloadManager.clearAll`) removes every finished and unfinished
  download.

## Approaches

- **A. Two sections on one page (picked).** Podcasts, then Music, each with its
  count, size and its own DELETE. The setting sits in the Podcasts section. The
  top DELETE ALL stays and removes everything. Nothing is hidden; the setting's
  place says what it applies to.
- B. A "Show: All / Podcasts / Music" menu like Favorites. DELETE ALL removes what
  the menu shows; the setting shows only on Podcasts. One more tap, and the
  setting is hidden on All. Not picked.

## Design

- **The section boundary IS the setting's boundary.** A download goes in Podcasts
  exactly when "Delete after playing" may remove it, and in Music otherwise —
  one pure rule next to `deletesAfterPlay`, pinned by `check:downloads`. So an
  unknown medium (an old record, a playlist track) goes in Music, the side that
  keeps its files. (Builder's call, told to Chad before his answer.)
- **Order:** the "Not finished" list stays on top as one list. Then Podcasts,
  then Music.
- **Podcasts section:** always shown, because it holds the setting. Heading with
  count and size, its DELETE, the "Delete after playing" switch, then the rows
  (grouped by show as today). With no podcast rows it says so in one line.
- **Music section:** shown when it has rows. Heading with count and size, its
  DELETE, then the rows.
- **Section DELETE** removes that section's finished downloads, by key, the
  same call a row's DELETE makes. It asks first, in the shape a show group's
  DELETE already uses: a sentence with the count and size, an answer naming the
  count, and CANCEL. Hidden while the read failed, as DELETE ALL is.
- **Top DELETE ALL** is unchanged: everything, finished and not.
- **The switch's sentence** loses "Album tracks stay, and so do downloads saved
  before this setting existed": in its new place it says a podcast episode is
  removed when it plays to the end, and music never is.

## Not in scope

- No new record field. A `podcastL` playlist's episodes (container is not their
  parent) stay unknown, so they show under Music and the setting keeps them, as
  today.
- No change to what "Delete after playing" deletes, to `clearAll`, or to the
  download records.
