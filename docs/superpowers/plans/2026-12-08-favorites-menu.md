# Favorites settings in the account menu — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline, workspace rule 10).

**Goal:** The favorites settings open from the account menu in one root-hosted window; `/favorites` keeps the list.

**Architecture:** A store flag `favSettings` opens `<FavoritesSettingsHost>` (mounted in `app/layout.tsx`). The tools move verbatim from `components/favorites-page.tsx` to `components/favorites-settings.tsx`. A busy context keeps the window from closing while a child dialog or tool works.

**Tech Stack:** Next 15, React, Zustand, CDP e2e scripts on `scripts/cdp.mjs` + `scripts/local-relay.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-08-favorites-menu-design.md`

## Global Constraints

- Saved pages and New lists make no favorites write; only the moved tools and hearts publish kind:10333.
- Move code verbatim; callers that test the `null` from `syncFavoritesNow` stay as they are.
- No edit to the `review-routes` block of CLAUDE.md.
- Rows use `MenuRowFrame`/`MenuRow`; every first-screen row ≥ 52px, glyph in the Nostr colour.
- Tests run against the local relay and an in-page signer, never a real account.

## Review Focus

1. Escape or back inside the mode-switch dialog while it publishes must not close the window under it.
2. The player-form menu opens the window above the fullscreen player.
3. A signed-out visitor still reaches OPML import (Saved footer → `/favorites` → button).
4. The menu's first screen at 320×568 still reaches Sign out (it gains three rows).
5. The All favorites count never says 0 before the list is read.

### Task 1: The window, and the tools moved into it

**Files:** Create `components/favorites-settings.tsx`; Modify `lib/store.ts` (flag), `app/layout.tsx` (host), `components/favorites-page.tsx` (remove the row, the library OPML box and the moved tools; header button), `components/favorites-privacy.tsx` (report the open dialog), `components/saved-page.tsx` (footer words); Test: `scripts/e2e-favorites.mjs`, `scripts/e2e-fav-privacy-refusal.mjs`, `scripts/e2e-opml.mjs`, `scripts/e2e-restore-check.mjs`.

**Interfaces — Produces:** `favSettings: boolean`, `setFavSettings(open: boolean)` in the store; `FavoritesSettingsHost()`; `useFavoritesTotal(): number`; `useReportFavoritesBusy(key: string, on: boolean)`; DOM hooks `[data-fav-settings-open]`, `[data-fav-settings]` (the window), `[data-opml-export]`.

- [ ] Step 1: in the four e2e scripts, after each `Page.navigate` to `/favorites`, press `[data-fav-settings-open]` and wait for `[data-fav-settings]` before touching a moved control (`Favorites are`, `check private favorites`, RESTORE, `[data-opml-library]`). Run one (e2e:opml) on a build of the base: Expected FAIL (no `[data-fav-settings-open]`).
- [ ] Step 2: implement per the spec. The window: `ModalShell label="Your favorites" dismissable={!busy} closeButton={!busy}`; sections "Who can see them" (signed in), "Backup and restore" (signed in, gated with the mode's `mounted`), "OPML" (import box + export button with the returned sentence in a polite live region).
- [ ] Step 3: typecheck, lint, `npm run check`; build; run the four scripts against the prod server and the local relay. Expected: all pass.
- [ ] Step 4: commit.

### Task 2: The account menu rows

**Files:** Modify `components/nostr-auth/account-menu.tsx`; Test: `scripts/e2e-account-menu.mjs` (§1 row list, §3 favorites rows, a new §9 for the window: opens from each row and from the player form, the count, Escape inside the mode dialog keeps the window).

**Interfaces — Consumes:** Task 1's store flag and `useFavoritesTotal`.

- [ ] Step 1: change §1's expected rows to `['all-favorites', 'fav-privacy', 'fav-tools', 'posting', 'spam', 'new-badge', 'theme', 'bug', 'signout']`, §3 to "the Favorites list row opens the window", and add §9. Run: Expected FAIL.
- [ ] Step 2: add the group (label "Your favorites"), the three rows, and the Posting row change. Opening the window closes the menu first (`setOpen(false)`, then `setFavSettings(true)`), as the wallet row does.
- [ ] Step 3: run e2e:accountmenu and e2e-layout §7 (dock pages) on a fresh build. Expected: all pass.
- [ ] Step 4: docs (`docs/ui.md` sections on BACKUP, the private check, RESTORE and OPML name the window; CLAUDE.md read-before ui row gains `favorites-settings.tsx`), commit.
