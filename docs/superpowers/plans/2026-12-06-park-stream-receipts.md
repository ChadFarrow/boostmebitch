# Park the streaming receipts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (workspace rule 10: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The streaming receipts and totals switches leave the app and nothing publishes kind:3369/33369, while the code stays and comes back with one build variable.

**Architecture:** One build-time constant in `lib/storage.ts` gates the two accessors every publish path already reads, and `<StreamReceipts>` renders nothing while parked. `lib/v4v/streaming.ts` does not change.

**Tech Stack:** Next.js 15 (`NEXT_PUBLIC_*` inlined at build), CDP e2e (`scripts/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-park-stream-receipts-design.md`

## Global Constraints

- Variable: `NEXT_PUBLIC_STREAM_RECEIPTS`; `'1'` = offered, anything else = parked.
- While parked, `storage.streamReceipts.get()` and `storage.streamSummaries.get()` return `false` and remove `bmb:stream_receipts` and `bmb:stream_summaries`.
- No change to `lib/v4v/streaming.ts`, `lib/nostr/value-playback*.ts`, the storage key names, LIKE, FOLLOW or ZAP.
- With `RECEIPTS=1` (dev server started with `NEXT_PUBLIC_STREAM_RECEIPTS=1`) both e2e scripts run today's receipts checks unchanged.

## Review Focus

- A listener who opted in before the park: no switch, no publish, and the stored `'1'` is gone (Task 1, section 2 parked check).
- Signed out with a stored `'1'`: the wallet's Streaming screen has no switch and the key is gone (Task 1, section 6 parked check).
- The Posting row with a stored `'1'` says only `Boosts: my feed` (Task 1).
- Rules of hooks: the parked gate must not early-return inside the component that holds the switch state (Task 2: a wrapper).
- `e2e:vpsummary` drives the summary cycle without the accessors; it must stay green (Task 3).

---

### Task 1: Pin the parked state (RED)

**Files:** Modify `scripts/e2e-account-menu.mjs`, `scripts/e2e-wallet-screens.mjs`

**Interfaces:** Produces `const RECEIPTS = process.env.RECEIPTS === '1'` at the top of each script.

- [ ] `e2e-account-menu.mjs` section 2: wrap every receipts/totals check (switch names, the #828 disclosure checks, tones, notices, `bmb:stream_summaries`, the `streaming record on` row values) in `if (RECEIPTS)`. Else, seeded with `bmb:stream_receipts=1` and `bmb:stream_summaries=1`: `t.equal('parked: no switch on Posting to Nostr', <switch count>, 0)`, `t.ok('parked: the stored opt-in is cleared', both keys === null)`, `t.equal('parked: the row says only the boost choice', rowValue('posting'), 'Boosts: my feed')`. Keep the share-choice checks outside the branch.
- [ ] Section 6: the current body under `if (RECEIPTS)`. Else: signed in and signed out, each with a stored `'1'`, the Streaming screen opens (wait on `[data-wallet-back]`) and `t.ok('parked: no receipts switch in the wallet', !walletReceipts)`, and the key reads back `null`. The header and doc comment name the parked default and `RECEIPTS=1`.
- [ ] `e2e-wallet-screens.mjs`: `PARKED = RECEIPTS ? [] : ['switch Public record of my streaming payments', 'switch Also publish a total per show or album']`; drop those from each `EXPECTED` list before the compare, and `t.ok('parked: no receipts switch on any screen', !have.some((n) => PARKED.includes(n)))`.
- [ ] Run both against the dev server (no variable). Expected: the parked checks FAIL, the rest pass.

### Task 2: The park (GREEN)

**Files:** Modify `lib/storage.ts`, `components/streaming-settings.tsx`, `.env.example`

**Interfaces:** Produces `export const STREAM_RECEIPTS_OFFERED: boolean` in `lib/storage.ts`; `<StreamReceipts>` keeps its props.

- [ ] `lib/storage.ts`: the constant (literal `process.env.NEXT_PUBLIC_STREAM_RECEIPTS === '1'`, so Next inlines it), a doc comment (Chad 2026-12-06, why the keys are cleared), and both `get`s return `false` after `safeRemove` of both keys while parked.
- [ ] `components/streaming-settings.tsx`: rename today's body to `StreamReceiptsSwitches`; `export function StreamReceipts(props)` returns it only when `STREAM_RECEIPTS_OFFERED`, else `null`.
- [ ] `.env.example`: a commented `# NEXT_PUBLIC_STREAM_RECEIPTS=1` with one line on what it does.
- [ ] Rerun both scripts (no variable): all pass. Restart the dev server with `NEXT_PUBLIC_STREAM_RECEIPTS=1` (`rm -rf .next` first) and run both with `RECEIPTS=1`: all pass. Commit.

### Task 3: Docs and the wider run

**Files:** `docs/value-playback.md`, `docs/streaming.md`, `docs/ui.md`, `docs/testing.md` (one "parked 2026-12-06" line each, naming the variable and `RECEIPTS=1`).

- [ ] `npm run typecheck && npm run lint && npm run check`; `npm run e2e:vpsummary`; `e2e:npmenu`, `e2e:signoutsaving`, `e2e:accountswitch` against the parked server. Commit.
