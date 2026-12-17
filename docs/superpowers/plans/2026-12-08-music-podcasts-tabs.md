# Music and Podcasts tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (workspace rule 10: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Layout B: a Music tab (For you · New · DeMu · Playlists) and a Podcasts tab replace the New tab, with a New music page of every value-block music feed, newest first.

**Architecture:** Pure list rules go in `lib/demu.ts` (import-free, pinned by `check:demu`); the server roster in `lib/pi.ts` reuses DeMu's inputs and value helpers in its own cache; `/api/new-music` applies DeMu's red X's like `/api/demu`. The client splits `components/new-page.tsx` into two pages and adds a link strip like `<LibraryNav>`.

**Tech Stack:** Next.js 15 app router, React, Zustand, Tailwind; check scripts under plain Node.

**Spec:** `docs/superpowers/specs/2026-12-08-music-podcasts-tabs-design.md`

## Global Constraints

- Base and PR target: `ui-batch` (UI change, review gate). No real boost or payment in tests.
- Every host, value block only (`NEW_MUSIC_NEEDS_VALUE = true`, one switch), AI music stays, spam = `DEMU_HIDE_LIST` + `DEMU_HIDE_AUTHORS` + red X's (album and tag).
- At most 1,000 albums in the answer; value questions only for the newest 1,500 candidates; at most 400 batch guids and 300 item feeds a refresh.
- Rows keep `medium: 'music'` (a ♥ writes it to kind:10333).
- User-Agent: every PI call goes through existing `pi()`/`fetchValueFeedIds` (BRAND.userAgent) — no new fetch.
- `lib/demu.ts` stays import-free; `CLAUDE.md` stays under 50,000 chars.
- Chrome in tests: `--mute-audio`, temp profile, `Browser.close`.

## Review Focus

- A listener who follows nobody: `/music/for-you` and `/podcasts` show their old empty sentences, not a blank page — Task 4 browser test.
- An old link or installed-app page at `/new` or `/new?view=music` lands on the right tab — Task 4 browser test.
- Opening Podcasts must not clear the Music badge (and back) — Task 3 `check:tabs` vector on `markSeen` scope + Task 4 browser test.
- A PI failure in the refresh: the page says "Could not load" with retry, never "0 albums" — Task 2 (`answered:false`) + Task 4 browser test with a cold server.
- A feed on a platform with no named badge must not wear the DeMu emu — Task 1 check vector.

---

### Task 1: New music list rules (pure)

**Files:** Modify `lib/demu.ts`, `scripts/check-demu.mjs`; Create `public/demu-apps/wavlake.png` (96 px, from wavlake.com's own icon).

**Interfaces — Produces:**
- `export const NEW_MUSIC_NEEDS_VALUE = true`, `NEW_MUSIC_MAX = 1000`, `NEW_MUSIC_WINDOW = 1500`.
- `DemuApp` gains `'wavlake'` (label `Wavlake`); `demuAppOf` returns it for `/wavlake/i` in the generator (before Fountain).
- `export function newMusicRows(rows: readonly PiMusicRow[], closedService: (url: string) => string | null): DemuAlbum[]` — like `demuRosterRows` but NO platform rule: drops `dead === 1` and a closed host only; one row per guid (newer wins, `isNewer`); `app` = `demuAppOf(...)`, except `'self'` is kept only when `isDemuFeed(row, closedService)` (else `app` absent). A row with no `generator` string is kept (no DeMu fail-closed here).
- `export function newMusicWindow(albums: readonly DemuAlbum[], nowSec: number, n: number): DemuAlbum[]` — `sortDemuAlbums(albums, nowSec).slice(0, n)`.

- [ ] Step 1: add vectors to `check-demu.mjs`: a Wavlake, a Fountain, a Podhome and a self-hosted row all pass `newMusicRows`; a `dead: 1` row and an RSS Blue row drop; a row on `fountain.fm` with generator `'Other'` (a platform, so not DeMu, and no named app) gets `app === undefined`; a self-hosted blank generator gets `'self'`; a Wavlake row gets `'wavlake'`; two rows one guid keep the newer; `newMusicWindow` of 3 rows with n=2 keeps the two newest. Add `wavlake` to the picture check (already generic). Add `newMusicRows, newMusicWindow, NEW_MUSIC_*` to the import line.
- [ ] Step 2: `npm run check:demu` → FAIL (not exported).
- [ ] Step 3: implement; fetch `https://wavlake.com/` icon (apple-touch-icon or favicon), `sips -z 96 96` to `public/demu-apps/wavlake.png`; add its source line to the DeMu badge list in `docs/ui.md`.
- [ ] Step 4: `npm run check:demu` → `all ok`.
- [ ] Step 5: commit.

### Task 2: Server roster and `/api/new-music`

**Files:** Modify `lib/pi.ts`; Create `app/api/new-music/route.ts`; Modify `docs/feeds.md` (new section after the DeMu roster).

**Interfaces — Consumes:** Task 1. **Produces:**
- `export async function getNewMusicRoster(req: Request): Promise<{ albums: DemuAlbum[]; answered: boolean; fetchedAt: number; texts: Map<number, string> }>` — bounded cache (1 entry, fresh 3 h, servable 24 h), one refresh in flight, refresh behind the answer when stale (`after()` as DeMu), cold wait 8 s then `answered: false`; failed refresh → `null`, never cached.
- Refresh: `pi('/podcasts/bymedium?medium=music', DEMU_MAX_BYTES)` + `fetchValueFeedIds()` in parallel → `newMusicRows` → overlay `seenAt`/`newTracks` from `demuNow()` by id → `newMusicWindow(…, NEW_MUSIC_WINDOW)` → if `NEW_MUSIC_NEEDS_VALUE`: `batchHasValue(demuValueGaps(win, valueIds, DEMU_HIDDEN).slice(0, 400))`, `demuItemValue(demuItemValueGaps(win, valueIds, batch, DEMU_HIDDEN).slice(0, 300))`, then `keepForDemu(win, {valueIds, batch, items, hidden: DEMU_HIDDEN, hiddenAuthors: DEMU_HIDDEN_AUTHORS})`; else only the hidden filters → `.slice(0, NEW_MUSIC_MAX)`. `texts` = generator by id (for tag X's).
- Route: `rateLimit(req, 'new-music', 30)`; `withErrorHandling`; `readDemuHidesForPage()` + `applyDemuHides` exactly as `app/api/demu/route.ts`; answered → `public, max-age=300, s-maxage=300, stale-while-revalidate=86400`; not answered or X's unknown → `NO_STORE`.

- [ ] Step 1: implement; `npm run typecheck && npm run lint` → clean.
- [ ] Step 2: dev server on a 4000–4099 port is not needed (Mac): run `npm run dev -- -p 5101`, `curl -s localhost:5101/api/new-music | node -e` count, first title, `answered`, that no album has guid `aa9471ed-f45b-5a15-9e72-9b4ea6f6af3b` or author `Gabe Barrett`, that Wavlake rows are present, ≤ 1000 rows, and sorted newest first. Note the refresh time and call count from the log.
- [ ] Step 3: commit.

### Task 3: Tabs, badges and the seen split

**Files:** Modify `lib/tabs.ts`, `scripts/check-tabs.mjs`, `lib/use-new-counts.ts`, `components/tab-bar.tsx`, `components/library-nav.tsx`, `docs/storage.md` (`bmb:new_seen` row: written per tab).

**Interfaces — Produces:**
- `TabId = 'home' | 'music' | 'podcasts' | 'live' | 'upnext' | 'library'`. ROOTS: `/music`, `/demu`, `/playlists` → `music`; `/podcasts`, `/new` → `podcasts`; `/live`; `/listen`, `/queue`; `/favorites`, `/downloads` → `library`.
- `useNewCounts({ markSeen?: 'episodes' | 'music' })` returns `{ episodes, music, unseenEpisodes, unseenMusic, feeds, artists }`; `markSeen` writes only that half (the other half's seen list is kept as it is).
- Tab bar: six tabs in that order; Music icon a note, Podcasts icon a microphone; Music badge `newBadgeText(unseenMusic)`, Podcasts badge `newBadgeText(unseenEpisodes)`, both behind `newBadge`.
- `LibraryNav` pages: favorites, downloads only.

- [ ] Step 1: update `check-tabs.mjs` PATHS: `/music`, `/music/for-you`, `/demu`, `/demu/about`, `/playlists`, `/playlists/make` → `music`; `/podcasts`, `/new` → `podcasts`; `/musical` and `/podcastsx` → null (segment vectors); `/favorites` → library; naive roots updated.
- [ ] Step 2: `npm run check:tabs` → FAIL.
- [ ] Step 3: implement the four files.
- [ ] Step 4: `npm run check:tabs && npm run typecheck` → pass.
- [ ] Step 5: commit.

### Task 4: Pages, redirects, Home, docs, browser test

**Files:** Create `components/music-nav.tsx`, `components/new-music-page.tsx`, `lib/new-music-view.ts`, `components/music-for-you.tsx`, `components/podcasts-page.tsx`, `app/music/page.tsx`, `app/music/for-you/page.tsx`, `app/podcasts/page.tsx`; Modify `app/new/page.tsx` (redirect), `app/demu/page.tsx`, `app/playlists/page.tsx`, `components/home-page.tsx`; Delete `components/new-page.tsx`; Modify `scripts/e2e-layout.mjs`, `docs/ui.md`, `CLAUDE.md` (table rows only), `app/sw.js/route.ts` comment if it names `/new`.

**Interfaces — Consumes:** Tasks 1–3.
- `MusicNav({ active }: { active: 'foryou' | 'new' | 'demu' | 'playlists' })` — links `/music/for-you` (label `For you`, plus ` · N` when the painted music count N > 0), `/music`, `/demu`, `/playlists`; the `LibraryNav` look.
- `NewMusicPage()` — `DemuPage`'s structure on `/api/new-music`: heading `new music.`, intro `Every music album and single with a value block, from every host, newest first.`, count `N albums`, search, groups, `ShowMore`, cover badge (app logo; emu for `self`; none when `app` absent), origin `{ path: '/music', label: 'new music' }`, view memory in `newMusicView`.
- `MusicForYou()` / `PodcastsPage()` — the two halves of the old `NewPage` with its state table, each with `useNewCounts({ markSeen: 'music' | 'episodes' })`; origins `/music/for-you` and `/podcasts`.
- `/new`: `redirect(view === 'music' ? '/music/for-you' : '/podcasts')`.
- Home: remove the BROWSE DEMU link and the `home-playlists-heading` section (and imports they leave unused).

- [ ] Step 1: implement; `npm run typecheck && npm run lint && npm run check` → pass.
- [ ] Step 2: update `e2e-layout.mjs` dock labels/hrefs and badge selectors (`a[href="/music"]`, `a[href="/podcasts"]`), its New-page steps to `/music/for-you` and `/podcasts`.
- [ ] Step 3: browser test, phone (CDP mobile 390×844) and desktop (1280×800): dock order and lit tab on each route; `/new` and `/new?view=music` redirects; `/music` list loads, newest first, search filters, a tap opens an album; no Board Game Design Lab; Wavlake badge shows; DeMu and Playlists carry the strip; Home shows no BROWSE DEMU or Playlists block; Music badge stays after opening Podcasts; no horizontal overflow; touch targets ≥ 24 px. `npm run e2e:layout` passes.
- [ ] Step 4: docs: `docs/ui.md` dock section (layout B), the New page section becomes "Music › For you and Podcasts", DeMu/Playlists strip, a "New music page" section; `CLAUDE.md` ui row adds `app/{music,podcasts}/`, `music-*.tsx`, `podcasts-page.tsx`, `new-music-page.tsx`; feeds row adds `app/api/new-music/`. `npm run check:claudemd` passes.
- [ ] Step 5: commit, push, draft PR to `ui-batch`, review gate, merge, rebuild alpha.
