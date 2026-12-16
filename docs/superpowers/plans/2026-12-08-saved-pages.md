# Five tabs and Saved pages (PR 3a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline). Steps use `- [ ]`.

**Goal:** Drop the Library tab; add Music › Saved and Podcasts › Saved; offline the two tabs open Saved.

**Architecture:** Pure rules in `lib/tabs.ts` (import-free, `check:tabs`). One `<SavedPage side>` reads the store, the artist follows and the download manager, renders short sections and links to `/favorites` (preset filter) and `/downloads`. It writes nothing.

**Spec:** `docs/superpowers/specs/2026-12-08-saved-pages-design.md`

## Global Constraints

- Base `origin/ui-batch`; PR to `ui-batch` through the review gate.
- `lib/tabs.ts` stays import-free. Storage only through `lib/storage.ts`. No new `bmb:*` key.
- No favorites write from a Saved page. Hearts stay on `/favorites` and the show page.
- Every control at least 24x24 CSS px; no horizontal overflow at 390 px.
- `docs/downloads.md` before `app/sw.js/route.ts`; `docs/ui.md` before the dock files.

## Review Focus

1. A favorite with no medium (unresolved) appears on neither page: the "no known type" line must say so.
2. A Saved count that disagrees with `/favorites` for the same filter.
3. Offline with `navigator.onLine === true` (captive portal): the tap must land on a precached page.
4. DOWNLOADED blocked behind a favorites sync that never answers.
5. A device-only playlist favorite (`bmb:devfavs`) missing from PLAYLISTS.

### Task 1: the rules (`lib/tabs.ts`, `scripts/check-tabs.mjs`)

- [ ] Vectors first: `tabForPath` gives `null` for `/favorites`, `/downloads`; `music` for `/music/saved`; `podcasts` for `/podcasts/saved`. `tabHref('music', true) === '/music'`, `tabHref('music', false) === '/music/saved'`, same for podcasts; `tabHref('home', false) === '/'`. `savedSide`: music, MUSIC, musicL, publisher → `music`; podcast, video, film, audiobook, newsletter, blog, any other word → `podcasts`; `undefined`, `''`, `'  '` → `unknown`. Run `npm run check:tabs`: FAIL.
- [ ] Implement: `TabId` without `library`; ROOTS without `/favorites`, `/downloads`; `tabHref(id: TabId, online: boolean): string`; `savedSide(medium?: string): 'music' | 'podcasts' | 'unknown'`; delete `libraryHref`. Run: PASS.

### Task 2: dock and switches

- [ ] `components/tab-bar.tsx`: five tabs, `href={tabHref(tab.id, online)}`; doc comment.
- [ ] `components/music-nav.tsx`: Saved (`/music/saved`). New `components/podcasts-nav.tsx`: For you (`/podcasts`) · Saved (`/podcasts/saved`), Podcasts badge mark on For you as Music does. `app/podcasts/page.tsx` renders it.

### Task 3: `/favorites` preset

- [ ] `components/favorites-page.tsx`: on mount, read `tab` and `split` from `window.location.search`; when `tab` is present, `update({ tab, split: split ?? 'all' })` once.

### Task 4: downloads pieces

- [ ] `components/downloads-page.tsx`: export `useDownloadCovers(rows)` (the blob-URL effect, moved) and `DownloadRow`; `DownloadsPage` uses the hook. No behavior change.

### Task 5: `<SavedPage>` and routes

- [ ] `components/saved-page.tsx`: sections per the spec; `useParentFeeds` + `displayMedium` for items as `/favorites` does; device rows from `storage` via the same reader `/favorites` uses; follows via `useArtistFollows`; downloads via `downloadManager` + `useDownloadsVersion`; `useOnline` puts DOWNLOADED first; handoff origin `{ path, label: 'saved' }`; data-testids `saved-section` with `data-saved-key` and `data-saved-count`.
- [ ] `app/music/saved/page.tsx`, `app/podcasts/saved/page.tsx` with the switch and `<SavedPage>`.

### Task 6: offline documents

- [ ] `app/sw.js/route.ts`: precache list adds `/music`, `/podcasts`, `/music/saved`, `/podcasts/saved`; comment.

### Task 7: tests and docs

- [ ] `scripts/e2e-layout.mjs`: five tabs; `/favorites` and `/downloads` light none; Music switch has Saved; Podcasts switch; seeded favorites → each Saved section count equals the `/favorites` count under the same preset; ALL → lands on `/favorites` with that filter active; offline hrefs; 390/1280 layout of both Saved pages.
- [ ] `scripts/e2e-downloads.mjs`, `scripts/e2e-queue.mjs`: dock label pins.
- [ ] Docs: `docs/ui.md` (layout section, Saved pages), `docs/downloads.md` (precache), `docs/claude-reference/check-scripts.md` (check:tabs row), CLAUDE.md ui row (`saved-page.tsx`, `podcasts-nav.tsx`, `app/{music,podcasts}/saved/`); `npm run check:claudemd`.
- [ ] typecheck, lint, `npm run check`, e2e:layout (dev and prod build), commit.
