# Account menu style Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (workspace rule 10: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every row and sub-screen of the account menu has the wallet's row style, magenta for Nostr and yellow for Lightning, with clearer receipts words and icons for Report a bug and Sign out.

**Architecture:** A leaf `components/menu-row.tsx` holds the one row look. `MenuRow` and the account look of the three shared switch rows render through it. Colour follows the host: `tone` on the receipts switches, `look` on the switch rows.

**Tech Stack:** Next.js 15, React, Tailwind 3.4, CDP e2e (`scripts/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-account-menu-style-design.md`

## Global Constraints

- The item order and every storage key stay as they are.
- `<ShareNostrPicker>`, `export-key.tsx` and the wallet modal are not edited.
- The signed-out dropdown (`auth-control.tsx`) keeps its look: the switch rows' default `look` is the dropdown one.
- Report a bug and Sign out keep `textContent` exactly "Report a bug" / "Sign out" (icons are SVG).
- No `hoverOnlyWhenSupported`; the hover gate is on these rows' classes only.

## Review Focus

- The signed-out "Sign in ▾" dropdown still shows its three switch rows as before (`e2e:replyspam`, `e2e:newopen` drive them).
- The player's account menu (`overlay`) has no switch rows and still opens (`e2e:npmenu`).
- The wallet's Streaming screen keeps a yellow receipts switch (`e2e:accountmenu` section 6, `e2e:walletscreens`).
- Light theme: magenta and yellow glyphs stay readable (screenshots).
- 320×568: no overflow, Sign out reachable (`e2e:accountmenu` section 8).

---

### Task 1: Pin the look (RED)

**Files:** Modify `scripts/e2e-account-menu.mjs`

- [ ] Section 1: the rows, in order, are `posting, spam, new-badge, theme, bug, signout` (each row carries `data-menu-row`); every row's `[data-row-label]` starts at the same x (±0.5px); every row has a non-empty `[data-row-glyph]` whose colour is the `nostr` colour; every row is at least 52px; the ON boxes (`[data-row-onoff]`) are `nostr`-coloured while on; the header has a `NOSTR ACCOUNT` stamp.
- [ ] Section 1: with `Emulation.setEmulatedMedia` `hover: none`, a mouse over a row leaves its label colour unchanged; with `hover: hover` it turns `nostr`.
- [ ] Section 2: the receipts switch is `[data-receipts-switch]`, named "Public record of my streaming payments"; its track is `nostr`-coloured on this screen; the totals switch is `[data-totals-switch]`. The Posting row value says `streaming record on`.
- [ ] Section 6: `walletReceipts` selects `[data-receipts-switch]`; on the wallet the track is `bolt`-coloured.
- [ ] Run `APP_URL=http://127.0.0.1:5130 node scripts/e2e-account-menu.mjs`. Expected: these checks FAIL, the rest pass.

### Task 2: The rows and the header (GREEN for section 1)

**Files:** Create `components/menu-row.tsx`; modify `components/icons.tsx` (`BugIcon`, `SignOutIcon`), `components/spam-toggle.tsx`, `components/new-badge-toggle.tsx`, `components/theme-toggle.tsx` (`look?: 'dropdown' | 'account'`), `components/nostr-auth/account-menu.tsx`.

- [ ] `MenuRowFrame({ id, glyph: ReactNode, glyphClass?, label, value?, valueWarn?, trailing?, role?, ariaChecked?, onClick, rowRef?, ...data })`; `OnOffBox({ on })` (magenta).
- [ ] Rerun section 1. Expected: PASS.

### Task 3: Sub-screens and receipts (GREEN for sections 2 and 6)

**Files:** Modify `components/streaming-settings.tsx` (`StreamSwitch` `label` + `tone`, `StreamReceipts` `tone`, data attributes, copy), `components/nostr-auth/account-menu.tsx` (`postingSummary`, `PostingScreen` labels, `ListUnlockSection`).

- [ ] Rerun the whole script. Expected: all pass. SHOTS for the gate.

### Task 4: Docs and the wider run

**Files:** `docs/ui.md` (account menu section), `docs/testing.md` row if it names the 44/52 rule, `docs/value-playback.md` if it quotes the old label.

- [ ] `npm run typecheck && npm run lint && npm run check`; rerun `e2e:npmenu`, `e2e:mutes`, `e2e:accountswitch`, `e2e:signoutsaving`, `e2e:replyspam`, `e2e:newopen`, `e2e:walletscreens`.
