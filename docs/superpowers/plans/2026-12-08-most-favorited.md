# Most favorited Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Chad: plans run inline). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Podcasts › Most favorited and Music › Most favorited: the shows and albums the most people favorited on Nostr, counted about once an hour from public kind:10333 favorites.

**Architecture:** A server route counts. It reads every kind:10333 from a fixed relay list over raw WebSockets, keeps each author's newest verified event, counts only authors whose newest verified kind:0 has a name, and counts distinct authors per `podcast:guid:` `i` tag. Podcast Index's batch-by-guid names each guid with 2+ people. Pure rules (newest per author, the name rule, the count, the medium split, the cut, whether a new count may replace the last) live in an import-free leaf pinned by `check:mostfav`. The result (totals only) is kept in memory and in the Vercel Runtime Cache, served at once, and recounted behind the answer when older than 1 hour (the DeMu saved-copy pattern; Vercel crons fire on production only, and Chad tests on alpha).

**Tech Stack:** Next 15 route (Node 24 global `WebSocket`), `nostr-tools/pure` `verifyEvent`, Podcast Index `/podcasts/batch/byguid`, `lib/vercel-runtime.ts`.

**Spec:** Chad's rules, relayed by bob (Telegram 403/408/418, 2026-12-08):
- Count the public kind:10333 `i` tags, `podcast:guid:` only.
- Count only accounts whose kind:0 has a name (display_name or name), checked at each hourly count.
- Podcasts › Most favorited: start at a minimum of 2 people; raise the minimum until 10 or fewer remain; drop all ties at the cut; sort by count, high to low.
- Music › Most favorited: every album or single with 2 or more people, highest count first.

## Global Constraints

- Store and send totals only: guid, PI id, title, author, art, medium, count. No pubkey, no per-person list, in the cache, the response, a log or a fixture (Chad: no favorites copy on a BMB server).
- A count that did not hear from the relays must not replace the last good one (`relay-publishing.md`: never record an absence you did not observe).
- Fixed relay lists only; never a relay named by an event (SSRF from the server).
- Every server request names itself with `BRAND.userAgent` (rule 17), except where a relay refuses the header (measured).
- `lib/nostr/` is browser-only; the server module imports none of it.
- Read every third-party body with a cap; cap events and bytes per relay; close every socket.

## Review Focus

1. A relay that errors or times out: the run is degraded and keeps the last copy.
2. kind:0 relays that do not answer: not "nobody has a name" (degraded).
3. 11 shows tied at 2 people: the Podcasts list is empty, and the page says so.
4. A guid that PI does not hold: the row drops; a PI 429/5xx keeps the last copy.
5. A hostile relay: wrong kind, bad signature, huge tags, endless events.

---

### Task 1: The pure rules — `lib/most-favorited.ts` + `check:mostfav`

**Files:** Create `lib/most-favorited.ts`, `scripts/check-most-favorited.mjs`; Modify `package.json`, `docs/claude-reference/check-scripts.md`.

**Produces:** `newestPerAuthor(events)`, `favoriteGuids(event)`, `profileHasName(content)`, `countFavorites(favs, named)`, `mostFavoritedSide(medium)`, `podcastsMostFavorited(rows)`, `musicMostFavorited(rows)`, `mostFavoritedMayReplace(prev, next, now)`, `MOST_FAVORITED_FRESH_MS`.

- [ ] Write the check first (RED: module missing): newest wins, equal `created_at` the lower id; `i` tags with `podcast:guid:` only (not `podcast:item:guid:`, not other tags), lower-cased, one per author; a name in `display_name` or `name`, trimmed, string only, bad JSON is no name; the cut vectors (under 10, exactly 10, ties across the cut, 11 tied at 2 = empty, sort by count then title); music >=2; the medium split (`music` only for Music; `musicL`, `publisher` neither; anything else and none for Podcasts); the replace rule (no prev; zero relays answered; fewer relays and fewer authors; a prev older than 7 days).
- [ ] Implement; check GREEN; `import-free` asserted.

### Task 2: The count on the server — `lib/most-favorited-server.ts`, `app/api/most-favorited/route.ts`

**Files:** Create both; Modify `lib/pi.ts` (export `batchFeedsByGuid`, shared with `batchHasValue`).

- [ ] Raw socket REQ per relay: verify, kind check, caps, `finally` close, EOSE flag.
- [ ] Count, PI names, split and cut; copy in memory + Runtime Cache; serve at once; recount behind after 1 h, single-flight; cold wait bounded.
- [ ] Route: `rateLimit`, `Cache-Control` on 200 only, `answered: false` never cached.
- [ ] Verify: GET on local dev against the real relays and PI; read the counts; GET on the PR's Vercel preview before the gate.

### Task 3: The pages — `components/most-favorited-page.tsx`, `app/{podcasts,music}/most-favorited/`

- [ ] Rows: cover, title, author, count; tap opens the show with "← back to most favorited"; no heart. States: loading, could not load (RETRY), empty.
- [ ] Nav: Podcasts gets a 3rd tab; Music a 6th — run e2e:layout §7 at 320/360 RED first, then rule on the label. `tabForPath` vectors.
- [ ] e2e:layout section with a stubbed `/api/most-favorited`: rows, order, counts, empty and failed states, the back link, no overflow at 320.

### Task 4: Docs and ship

- [ ] `docs/feeds.md` (the count and the copy), `docs/nostr.md` (a server read of kind:10333), `docs/ui.md` (the pages), CLAUDE.md table rows for the new files.
- [ ] typecheck, lint, `npm run check`, e2e:layout dev + prod `--offline`; PR to ui-batch; gate; alpha.
