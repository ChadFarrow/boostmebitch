# The alpha site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (workspace rule 10: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `alpha.boostmebitch.com` serves the branch `alpha`, which holds the code of the branch under test, with an `ALPHA` tag.

**Architecture:** `lib/beta.ts` gains a second build flag and one `SITE_STAGE`; the tag, `noindex` and the report site read it. The branch and the domain are git and Vercel steps, not code.

**Tech Stack:** Next.js 15 (`NEXT_PUBLIC_*` inlined at build), CDP e2e (`scripts/e2e-beta.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-06-alpha-site-design.md`

## Global Constraints

- Variable `NEXT_PUBLIC_ALPHA`; only `'1'` turns it on; written literally once in `lib/beta.ts`.
- `SITE_STAGE: 'alpha' | 'beta' | null`; alpha wins when both are set.
- The tag text is `ALPHA` or `BETA`; the report site is `alpha.<domain>` / `beta.<domain>` / `<domain>`.
- No change to `lib/brand.ts`, `next.config.mjs`, the `review-routes` block or `lib/cross-brand-cors.ts`.

## Review Focus

- A build with neither flag: no tag, no `noindex`, the report says the bare domain (`BETA_EXPECT=off`).
- A beta build still says BETA everywhere (`BETA_EXPECT=on`).
- The e2e never files a report in any mode.

---

### Task 1: Pin the alpha marker (RED)

**Files:** Modify `scripts/e2e-beta.mjs`

- [ ] `BETA_EXPECT` accepts `alpha`: the tag text `ALPHA`, `noindex`, report site `alpha.${DOMAIN}`; the usage header names it.
- [ ] Run against a dev server started with `NEXT_PUBLIC_ALPHA=1`. Expected: the tag and site checks FAIL.

### Task 2: The marker (GREEN)

**Files:** Modify `lib/beta.ts`, `app/layout.tsx`, `components/bug-report-modal.tsx` (only if the default changes its call), `.env.example`

**Interfaces:** Produces `IS_ALPHA`, `SITE_STAGE`, `reportSite(domain, stage = SITE_STAGE)`.

- [ ] Implement; the tag renders `SITE_STAGE.toUpperCase()`, robots noindex when `SITE_STAGE`.
- [ ] Run `BETA_EXPECT=alpha` (ALPHA server), `on` (BETA server), `off` (no flag). Expected: all pass. Commit.

### Task 3: Docs and checks

**Files:** `docs/ops.md` ("The alpha site"), `CLAUDE.md` (the test address and the step after a merge), `docs/testing.md` (the e2e:beta row)

- [ ] `npm run typecheck && npm run lint && npm run check`. Commit.
