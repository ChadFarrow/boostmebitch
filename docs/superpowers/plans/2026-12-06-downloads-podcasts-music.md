# Downloads: podcasts and music in two sections — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (workspace rule 10: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/downloads` shows a Podcasts section and a Music section, each with its own DELETE; the "Delete after playing" switch sits in Podcasts only.

**Architecture:** One pure rule, `downloadSection(feedMedium)`, in `lib/util.ts` beside `deletesAfterPlay`, defined from it so the two can never disagree; pinned by `check:downloads`. `components/downloads-page.tsx` splits the finished rows with it and renders each half through the existing `groupDownloads` → `<DownloadRow>`/`<ShowGroup>`.

**Tech Stack:** Next.js 15, React, Tailwind; `scripts/check-downloads.mjs` (node, strip-types); CDP e2e on `scripts/cdp.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-06-downloads-podcasts-music-design.md`

## Global Constraints

- An unknown medium (absent `feedMedium`) goes in **Music** — the side "Delete after playing" keeps.
- Order on the page: Not finished, Podcasts, Music.
- Podcasts section always renders (it holds the switch); Music renders only with rows.
- Section DELETE: finished rows of that section only, by key via `downloadManager.remove`; asks first (sentence with count + size, answer `DELETE <n>`, CANCEL); hidden while `readError`.
- Top DELETE ALL unchanged.
- No new record field; no change to what the switch deletes.

## Review Focus

- A section DELETE must not touch the other section or the Not finished rows — e2e asserts the Music rows and records survive DELETE of Podcasts.
- A read error must hide both section DELETEs (same reason as DELETE ALL) — e2e asserts it.
- A record with no `feedMedium` must land in Music — check vector and e2e seed one.
- A library with only music must still show the switch (Podcasts section, empty line) — e2e asserts it.
- 390 px phone: heading row (title, count, DELETE) must not overflow — e2e measures `scrollWidth <= clientWidth` under CDP device emulation.

---

### Task 1: `downloadSection` rule + check vectors

**Files:**
- Modify: `lib/util.ts` (after `deletesAfterPlay`)
- Test: `scripts/check-downloads.mjs` (section "Delete after playing keeps a file whose medium is not known", plus the import line and the naive replay `call`)

**Interfaces:**
- Produces: `export type DownloadSection = 'podcasts' | 'music';` and `export function downloadSection(feedMedium: string | null | undefined): DownloadSection` — `'podcasts'` exactly when `deletesAfterPlay(feedMedium)`.

- [ ] **Step 1: Vectors** — kind `section`: `undefined → 'music'`, `null → 'music'`, `'' → 'podcasts'`, `'podcast' → 'podcasts'`, `'music' → 'music'`, `'musicL' → 'music'`, `'Music' → 'music'`; and a loop asserting `downloadSection(m) === (deletesAfterPlay(m) ? 'podcasts' : 'music')` over every medium in the section. Naive: `m === 'music' ? 'music' : 'podcasts'` (differs on undefined/null/musicL/Music).
- [ ] **Step 2:** `npm run check:downloads` → FAIL (`downloadSection` is not exported).
- [ ] **Step 3:** Implement in `lib/util.ts`.
- [ ] **Step 4:** `npm run check:downloads` → PASS.
- [ ] **Step 5:** Commit.

### Task 2: The two sections on `/downloads`

**Files:**
- Modify: `components/downloads-page.tsx`
- Create: `scripts/e2e-download-sections.mjs`; `package.json` script `e2e:dlsections`
- Modify: `docs/downloads.md` ("The `/downloads` page" — new subsection "Podcasts and music are two sections"; "Delete after playing" — the switch's place), `docs/testing.md` or the e2e list if it names every e2e

**Interfaces:**
- Consumes: `downloadSection` (Task 1), `groupDownloads`, `downloadManager.remove`.
- Produces: markup hooks for the e2e: `<section data-dl-section="podcasts|music">`, its DELETE `data-dl-section-delete`, the answer `data-dl-section-confirm`.

- [ ] **Step 1: e2e first** — seed IndexedDB `downloads` (as `e2e-album.mjs` section 5 does) with 2 podcast records (`feedMedium: 'podcast'`, one show), 2 album tracks (`'music'`, one album), 1 record with no `feedMedium`. Assert: two sections in order podcasts, music; counts 2 and 3; the `role=switch` is inside the podcasts section and nowhere else; DELETE in podcasts → sentence → `DELETE 2` → podcasts section shows its empty line, music still has 3 rows and IndexedDB still holds the 3 music keys; the switch is still shown; phone 390 px no horizontal overflow; read-error path is covered by `e2e:downloadsread` (DELETE hidden) — extend its assertion to the section DELETEs.
- [ ] **Step 2:** Run against the current page → FAIL (no sections).
- [ ] **Step 3:** Implement: split `rows` by `downloadSection(r.feedMedium)`; a `<DownloadSectionBlock>` renders heading (h2, count · size), its DELETE with the ask, then the `groupDownloads` list; the switch moves into the Podcasts block with the new sentence: "An episode's download is removed when it plays to the end. Music is never removed."
- [ ] **Step 4:** `npm run e2e:dlsections`, `npm run e2e:downloadsread`, `npm run e2e:album` (section 5 groups) → PASS. Typecheck, lint, `npm run check`.
- [ ] **Step 5:** Docs, commit, PR to `ui-batch`, review gate.
