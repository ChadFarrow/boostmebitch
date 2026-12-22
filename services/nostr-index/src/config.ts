// Environment parsing, in one place, fail-closed.
//
// Every optional feature here is off when its variable is unset — the same
// shape the main app uses for SITE_NOSTR_SK and ANDROID_CERT_SHA256. An unset
// value must never become a guess.

import { indexUserAgent } from './user-agent.ts';

function req(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}

function num(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Which halves of the service this process runs. Unset means 'all'.
 *
 * **Validated, not cast.** This was `as 'all' | 'api' | 'indexer'`, which makes
 * any string type-check — and `src/index.ts` tests for the three literals
 * exactly, so `INDEX_ROLE=API`, or a value pasted into a dashboard with a
 * trailing character, started NEITHER half. Signal handlers do not hold Node
 * open, so the process then exited 0 once the pool went idle: a deploy that
 * looks like a clean start and indexes nothing, serves nothing, and reports no
 * error. Same class as `brandIdFrom` in the app, and the same answer — refuse
 * the unrecognized value rather than let it become a silent no-op. This file's
 * own rule at the top: an unset value must never become a guess.
 */
function role(): 'all' | 'api' | 'indexer' {
  const raw = process.env.INDEX_ROLE?.trim();
  if (!raw) return 'all';
  if (raw === 'all' || raw === 'api' || raw === 'indexer') return raw;
  throw new Error(`INDEX_ROLE must be one of all, api, indexer — got ${JSON.stringify(raw)}`);
}

/**
 * A switch that is ON when unset. Validated for the reason `role()` is: a value
 * that is neither `on` nor `off` refuses to start rather than becoming a guess.
 */
function onUnlessOff(name: string): boolean {
  const raw = process.env[name]?.trim();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') return false;
  throw new Error(`${name} must be on or off — got ${JSON.stringify(raw)}`);
}

function list(name: string, fallback: string[]): string[] {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const out = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return out.length ? out : fallback;
}

// These four, and the omission is the point. A relay that connects and then
// answers nothing does not cost nothing: every query here resolves on AGGREGATE
// eose, so it pins each stage to the ceiling instead. `wss://relay.nostr.band`
// was exactly that and was measured out on 2026-08-25 — asked for this corpus's
// own filters it returned 0 events and never EOSE'd. It sat in this default for
// another week regardless, because INDEX_RELAYS overrode it in Railway and the
// running service was fine; a fresh environment with that variable unset would
// have inherited the relay the measurement removed. Keep this list equal to the
// app's `DEFAULT_RELAYS` (lib/nostr/relays.ts), which carries the numbers.
export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://relay.fountain.fm',
];

// Profile outboxes, unioned in for kind:0. Duplicated rather than imported so
// this service stays decoupled from lib/ — which is deliberate, and is also why
// it drifted: this said "same three the app already uses" while the app had been
// down to one since 2026-08-25. `nostr.bitcoiner.social` and `eden.nostr.land`
// cost ~5.9s a stage there and between them held ONE profile of about ninety
// that the trimmed set did not — and that one is reachable anyway, through the
// NIP-65 outbox fallback the wasted window was starving. Decoupled means the
// lists may differ for a reason, never that a claim about the other one can go
// unchecked.
export const PROFILE_RELAYS = [
  'wss://purplepag.es',
];

// Asked for boost notes (CORE_FILTERS, src/indexer.ts) and for nothing else: this
// relay takes boosts only, so it holds no profile, repost, zap or live activity to
// ask for. Not part of DEFAULT_RELAYS for that reason, in the app too, where the
// same address is `BOOST_NOTE_RELAY` (lib/nostr/boost-relay.ts). Measured
// 2026-12-22 with this service's own filters: every REQ got its EOSE in 0.11 to
// 0.35 s.
export const BOOST_RELAYS = [
  'wss://relay.onlyboosts.social',
];

export const config = {
  databaseUrl: req('DATABASE_URL'),
  // The shared secret every read request must carry. Required even though the
  // data is public: without it this is an uncapped query surface onto our own
  // Postgres, reachable by anyone who finds the hostname.
  apiKey: req('INDEX_API_KEY'),
  port: num('PORT', 8080),
  // 'all' runs the API and the indexer in one process (cheapest). Split into
  // two Railway services later by setting this per service.
  role: role(),

  relays: list('INDEX_RELAYS', DEFAULT_RELAYS),
  profileRelays: list('INDEX_PROFILE_RELAYS', PROFILE_RELAYS),
  boostRelays: list('INDEX_BOOST_RELAYS', BOOST_RELAYS),

  // How far back the first backfill walks. Older notes still arrive if a
  // relay serves them; this only bounds the initial history sweep.
  backfillDays: num('INDEX_BACKFILL_DAYS', 180),

  // Podcast Index warm-fill. Absent means the pi_* tables are only filled by
  // client requests, never proactively — the service still works.
  piKey: process.env.PODCAST_INDEX_KEY?.trim() || '',
  piSecret: process.env.PODCAST_INDEX_SECRET?.trim() || '',
  appName: indexUserAgent(),

  // How stale a pi_* row may be before the warm-fill refreshes it.
  piTtlHours: num('INDEX_PI_TTL_HOURS', 24 * 7),

  // The same for a row recording PI's "not found". Far shorter, because the
  // two go stale in opposite directions: a feed rarely loses an episode, but an
  // episode PI has not crawled yet is the ordinary state of a new one. Under
  // the week-long TTL a playlist's newest entry read "not in Podcast Index"
  // for seven days after PI had it.
  piMissTtlHours: num('INDEX_PI_MISS_TTL_HOURS', 1),

  // How often tracked-pubkey subscriptions are reconsidered. Exposed mainly so
  // verify/check-indexer.mjs can drive it in milliseconds instead of minutes.
  resubscribeIntervalMs: num('INDEX_RESUBSCRIBE_MS', 60_000),

  // How often relay connectivity is checked, and how many all-dead checks in a
  // row rebuild every subscription. Same reason as above: the reconnect test
  // in verify/check-indexer.mjs cannot wait two minutes per assertion.
  connectivityCheckMs: num('INDEX_CONNECTIVITY_MS', 60_000),

  // The first wait before a subscription that ONE relay closed is asked of it
  // again (then 2x, 4x; `relaySubscription` in src/indexer.ts). Exposed for
  // verify/check-indexer.mjs, as above.
  relayRetryMs: num('INDEX_RELAY_RETRY_MS', 30_000),

  // The first wait before a failed event write is tried again (then 4x, 20x;
  // `ingestRetryDelay`). Exposed for verify/check-indexer.mjs, as above.
  ingestRetryMs: num('INDEX_INGEST_RETRY_MS', 30_000),

  // How often the kind:30311 subscription is re-issued so its `since` window
  // does not go stale. Hourly; a filter is evaluated once, at REQ time.
  liveResubscribeMs: num('INDEX_LIVE_RESUBSCRIBE_MS', 3_600_000),

  // The hourly delete of kind:30311 versions older than the live window plus a
  // day (src/retention.ts). On unless `INDEX_LIVE_PRUNE=off`: it is what keeps
  // the volume from filling, so the default is to run it, and `off` stops it
  // without a code change.
  livePrune: onUnlessOff('INDEX_LIVE_PRUNE'),
  livePruneMs: num('INDEX_LIVE_PRUNE_MS', 3_600_000),
};

export type Config = typeof config;
