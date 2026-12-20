# A WebLN pick stays; no pick, no WebLN — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (workspace rule 10: plans run inline) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** WebLN pays only after the person pressed WebLN on this device, and that pick survives a reload until they pick another wallet or press Disconnect.

**Architecture:** One device-wide `bmb:webln_picked` key, written only by the WebLN presses and cleared by `weblnDisable()`. `isWeblnChosen()` in `lib/v4v/webln.ts` (enabled in this page load, or picked and present) replaces `isWeblnEnabled()` wherever the question is "is WebLN the person's wallet", and `railWhenUnnamed` loses its presence fallback.

**Tech Stack:** Next.js 15 / React client components, Zustand, `lib/storage.ts` helpers, `check:*` node scripts, CDP e2e scripts (`scripts/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-17-webln-pick-stays-design.md`

## Global Constraints

- No call to `window.webln` when a page loads: no `enable()`, no `getBalance()` without a press or a payment.
- An old `bmb:rail_pref` of `webln` is never a pick (it is written by every payment and synced by the kind:30078 settings backup).
- `bmb:webln_picked` is device-wide (no npub suffix), value `'1'`, a setting: not in `EVICTABLE_PREFIXES`; every access through `lib/storage.ts`.
- `lib/util.ts` keeps a type-only import line; `railWhenUnnamed` stays pure.
- No real payment; every e2e uses its WebLN stand-in and refuses `/api/keysend`, `/api/lnurl`, BoostBox.

## Review Focus

1. A device with `bmb:rail_pref=webln` from an old fallback payment, no pick, only the extension: BOOST does not pay and the extension is asked nothing (Task 4, weblnrail section 3).
2. A stored pick with the extension gone (no `window.webln`): no wallet, no crash, SEND disabled (Task 4, weblnprompt section 7).
3. A stored pick, then NWC connected in the wallet modal: `clearOtherWallets` clears the pick; after a reload NWC pays (Task 4, weblnrail section 4).
4. A page load with a stored pick: zero `enable()` and zero `getBalance()` before the first press or payment (Task 4, weblnprompt section 6).
5. Disconnect, then reload: the extension is not a wallet any more (Task 4, weblnprompt section 7).

---

### Task 1: The rule — `railWhenUnnamed` takes `weblnChosen`

**Files:**
- Modify: `lib/util.ts` (`railWhenUnnamed` and its doc comment, ~4122-4151)
- Test: `scripts/check-nwcerror.mjs` (the `railWhenUnnamed` block, ~774-815)

**Interfaces:**
- Produces: `railWhenUnnamed(pref: 'nwc'|'spark'|'webln'|null, ready: { nwc: boolean; spark: boolean; weblnChosen: boolean }): 'nwc'|'spark'|'webln'|null` — pref while its rail is ready, then NWC > Spark > WebLN-if-chosen, else null.

- [ ] **Step 1: Rewrite the vectors.** Fixture `f = { nwc, spark, enabled, picked, present }`; real input `{ nwc, spark, weblnChosen: enabled || (picked && present) }`; `naive` = the rule that shipped until 2026-12-17 (pref webln on `enabled`, presence fallback). Vectors (label → want, naive agrees?):
  - only the extension, no pick, no pref → `null`, naive `webln` (disagrees)
  - only the extension, no pick, old pref webln → `null` (disagrees)
  - picked, not enabled (after a reload), present, no other wallet → `webln` (agrees)
  - picked, after a reload, NWC connected, pref webln → `webln` (disagrees: naive NWC)
  - picked, extension gone → `null` (agrees)
  - NWC connected, old pref webln, no pick, present → `nwc` (agrees)
  - NWC connected, picked, pref nwc → `nwc` (agrees)
  - Spark connected, no pick, present → `spark` (agrees)
  - enabled in this page load, pref webln, NWC connected → `webln` (agrees)
  - nothing → `null` (agrees)
  Keep the existing "the naive line fails N vectors" count check with the new N (3).
- [ ] **Step 2: Run** `node scripts/check-nwcerror.mjs` → FAIL (old signature ignores `weblnChosen`).
- [ ] **Step 3: Change `railWhenUnnamed`** to the Interfaces signature; doc comment: the 2026-12-17 decision (Chad's words), why `railPref` is not a pick, that the pick lives in `bmb:webln_picked`.
- [ ] **Step 4: Run** `node scripts/check-nwcerror.mjs` → all PASS; `npm run typecheck` → only `lib/v4v/boost.ts` errors (fixed in Task 2).
- [ ] **Step 5: Commit** with Task 2 (typecheck must pass per commit).

### Task 2: The stored pick and `isWeblnChosen()`

**Files:**
- Modify: `lib/storage.ts` (KEYS + accessor near `railPref`), `docs/storage.md` (row), `lib/v4v/webln.ts`, `lib/v4v/boost.ts:115-118`

**Interfaces:**
- Produces: `storage.weblnPicked: { get(): boolean; set(): void; clear(): void }`; `isWeblnChosen(): boolean` = `weblnEnabled || (storage.weblnPicked.get() && hasWebln())`; `pickRail()` passes `{ nwc, spark, weblnChosen: isWeblnChosen() }`.
- `weblnPicked()` and `weblnEnable()` (after `ensureWebln()` resolves) call `storage.weblnPicked.set()` and `notify()` when it changed; `weblnDisable()` clears it and notifies.
- `balanceWanted` starts, once per page load, from `storage.weblnPicked.get()`; a refused read still clears only the in-memory flag (#958's latch holds for the page load).

- [ ] **Step 1:** Add the key/accessor and the `docs/storage.md` row (device-wide; set only by a WebLN press; cleared by Disconnect and by connecting another wallet; never synced).
- [ ] **Step 2:** Implement the Interfaces in `webln.ts`; update its header comments (the pick now persists; payment still never picks).
- [ ] **Step 3:** `pickRail()` passes `weblnChosen`.
- [ ] **Step 4: Run** `npm run typecheck && npm run lint && npm run check` → PASS.
- [ ] **Step 5: Commit** Tasks 1+2: `fix(webln): a present extension is no wallet; a WebLN pick persists`.

### Task 3: Every "is WebLN the person's wallet" reads `isWeblnChosen()`

**Files:**
- Modify: `lib/v4v/wallets.ts` (`hasAnyWallet`), `components/wallet-modal.tsx` (`railConnected`, `getActiveRail` + comment), `components/wallet-balance.tsx` (`weblnReady` initial + `useWalletChange`), `components/webln-wallet.tsx` (`enabled` state → chosen), `components/nostr-auth/index.tsx:309` (`otherWallet`), `docs/wallets.md` (the "rail that pays" paragraph and its three bullets; the "Wallet balance display" WebLN bullet).

- [ ] **Step 1:** Swap each call; `availableRails()` keeps `hasWebln()` (offering WebLN is fine, a press on it is a pick).
- [ ] **Step 2:** Rewrite the `docs/wallets.md` paragraph: the decision, the stored pick, why `railPref` is not one, the cost (a person who paid through a present extension must pick WebLN once), the pins.
- [ ] **Step 3: Run** `npm run typecheck && npm run lint && npm run check` → PASS. Commit.

### Task 4: The e2e pins

**Files:**
- Modify: `scripts/cdp.mjs` (`PICK_WEBLN` snippet + inside `WEBLN_PRESENT`), `scripts/e2e-webln-rail.mjs`, `scripts/e2e-webln-balance-prompt.mjs`, and the own-stub scripts that count on a present extension as the wallet: `e2e-boost-default`, `e2e-boost-footer`, `e2e-boost-note-signer`, `e2e-boost-note-wording`, `e2e-boost-tap`, `e2e-mention-links`, `e2e-note-zap`, `e2e-nowplaying-menu`, `e2e-playlist-track-ids`, `e2e-playlist-zap`, `e2e-receipts-paused`, `e2e-value-msat-total` (add `${PICK_WEBLN}` to the stub).

**Interfaces:**
- Produces: `export const PICK_WEBLN = "try { localStorage.setItem('bmb:webln_picked', '1'); } catch {}"` in `scripts/cdp.mjs`.

- [ ] **Step 1: weblnrail** — section 2: after the reload WebLN still pays (pref webln + pick), NWC is not asked; section 3: only the extension, old `bmb:rail_pref=webln`, no pick → SEND disabled, "⚡ NO WALLET — CONNECT ONE", extension asked nothing; then WebLN row in the wallet modal → BOOST pays through WebLN; reload → pays again (one `enable()` at SEND); new section 4: picked, then NWC connected in the wallet modal → after a reload NWC pays, extension asked nothing.
- [ ] **Step 2: weblnprompt** — section 2: only the extension, never picked: no payment possible, extension asked nothing; section 6: pick in the wallet modal, reload: zero calls on load, BOOST pays, then at most one balance read per surface; section 7: Disconnect, reload: not a wallet, zero calls; and a stored pick with no `window.webln`: SEND disabled, no uncaught exception.
- [ ] **Step 3: Run** the two new scripts against a dev server of `origin/main` (a detached temp worktree) to see the new checks fail, then against this branch → PASS.
- [ ] **Step 4:** Add `PICK_WEBLN` to the listed own-stub scripts.
- [ ] **Step 5: Run** on one `next build` + `next start` (BMB): weblnrail, weblnprompt, walletrail, and each listed own-stub script plus `e2e-modal-close`, `e2e-splits-row`; any failure is compared against `origin/main` on the same server before it is called pre-existing. Run weblnprompt and weblnrail on a Buddy build too. Commit.

### Task 5: Ship

- [ ] `bash checks.sh` → PASS; open the PR (draft) against `main`, body with what was tested and not (real Alby, streaming settle after a reload, phones); review gate; leave the merge to Chad; after his merge: main into `ui-batch` (update `use-wallet-first.ts`'s "Such a person pays" comment there), alpha, beta.
