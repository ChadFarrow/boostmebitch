# New tracks of saved albums on Music › For you (PR 3b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The new tracks of favorited music albums leave Podcasts and show on Music › For you (Chad, Telegram 368, 2026-12-08: "new tracks of favorited MUSIC albums move from Podcasts to Music > For you"; Podcasts then lists only non-music favorites).

**Architecture:** One record (`bmb:newmarks`) and one check (`runNewEpisodesCheck`) stay. The rows split at PAINT time by one pure function in `lib/tabs.ts`, keyed on the medium of the favorited show a row's `feedId` names. The section, the badge and DOWNLOAD + QUEUE ALL all read that one split. Seen marks of track rows stay in `seen.episodes`, the half whose stored set holds their keys.

**Tech Stack:** Next.js 15 client components, Zustand store, `lib/storage.ts`, `check:tabs` (plain Node, `--experimental-strip-types`), `e2e:layout` and `e2e:newbatch` (CDP).

**Spec:** `docs/superpowers/specs/2026-12-08-saved-pages-design.md` (names this as PR 3b) and bob's confirmed plan of 2026-12-08: "one record and one check; split the rows at paint time with a pure, pinned function; the marks of track rows sit in the half whose stored set holds their keys; pin that opening Podcasts does not clear the Music number, and back; QUEUE ALL takes only the painted rows."

## Global Constraints

- `lib/tabs.ts` stays import-free; `lib/util.ts` keeps a type-only import line.
- Hearts publish kind:10333: nothing in this PR writes favorites.
- QUEUE and DOWNLOAD on a row keep the `loadEpisodeFromFeed` round trip (per-track splits are a money rule).
- A badge never counts a row its section hides.
- `CLAUDE.md` is near its 50,000-character budget: add no new file that needs a row there.

## Review Focus

1. Podcasts' `nextNewSeen` must get the WHOLE stored episode-key list, or it deletes the marks For you wrote and the Music number comes back.
2. CLEAR on one page must not empty the other page's rows on disk.
3. A DOWNLOAD + QUEUE ALL run started on one page must not paint its progress in the other page's section.
4. A row whose show has no medium, no favorite, or `id` 0 stays on Podcasts; no row falls in neither half.
5. Only albums favorited: Podcasts says how to get a show, not "No new episodes to show yet".

---

### Task 1: The split and the two-half seen write (`lib/tabs.ts`, `check:tabs`)

**Files:** Modify `lib/tabs.ts`, `scripts/check-tabs.mjs`.

**Interfaces — Produces:**
- `type NewPage = 'podcasts' | 'music'`
- `newEpisodeSide(feedId: number | undefined, favorites: Readonly<Record<string, { id: number; medium?: string }>>): NewPage` — `'music'` only when a favorite with that `id` (> 0) has `savedSide(medium) === 'music'`.
- `splitNewEpisodeRows<R extends { feedId?: number }>(rows: readonly R[], favorites): { podcasts: R[]; music: R[] }`
- `newEpisodesAskableOn(favorites, page: NewPage): boolean` — a favorite with `id > 0` on that page.
- `nextSeenRecord(seen, painted: { episodes: string[]; music: string[] }, stored: { episodes: string[]; music: string[] }): { episodes: string[]; music: string[] } | null` (replaces the section-keyed form).

- [ ] Vectors first: split by medium (music, musicL, publisher to music; podcast, video, none, unknown feed, id 0 to podcasts); every row in exactly one half; askable per page; seen: Podcasts then For you and For you then Podcasts, each number stays at 0 ("does not come back"), and Podcasts with the whole stored list keeps the track marks. Run `npm run check:tabs`: FAIL (functions missing).
- [ ] Implement; `npm run check:tabs` passes.

### Task 2: Counts and the section by page

**Files:** Modify `lib/use-new-counts.ts`, `components/favorites-new-episodes.tsx`, `components/new-lists.tsx`.

- `useNewCounts({ markSeen?: NewPage })`: `unseenEpisodes` = Podcasts rows; `unseenMusic` = albums + tracks; `feeds` and `tracks` = askable per page; one `storage.newSeen.set` per change, with the whole stored episode-key list.
- `<FavoritesNewEpisodes page>`: paints `splitNewEpisodeRows(rows)[page]`; heading NEW EPISODES or NEW TRACKS; list id `fav-new-list` or `fav-new-tracks`; own collapse key; CLEAR and the batch take the painted rows only, and CLEAR removes only those keys from disk.
- `<MusicForYou>`: NEW TRACKS (open with `openNewEpisode`, origin for you) and the albums section; copy names both. `<PodcastsPage>`: `feeds` and `unresolvedShows` count non-music favorites only.

### Task 3: DOWNLOAD + QUEUE ALL by page

**Files:** Modify `lib/new-episodes-batch.ts`, `components/favorites-new-episodes-batch.tsx`.

- The run records the page it was started on (`scope`); a section shows the running card and the closing sentence only for its own page. The music page says "track"/"tracks".

### Task 4: Tests and docs

- `e2e:layout` §3: an album favorite with a track row — Music counts it, Podcasts does not; each page clears only its own number, and neither comes back; CLEAR on For you leaves the Podcasts rows on disk. §4: a track opens and comes back to for you. `e2e:newbatch`: QUEUE ALL on Podcasts leaves the track row on disk.
- Docs: `docs/ui.md` (layout B New paragraph), `docs/storage.md` and `lib/storage.ts` (`bmb:new_seen`: the episodes half holds marks from both pages), `docs/downloads.md` (the batch is per page), `docs/claude-reference/check-scripts.md` (`check:tabs`).
