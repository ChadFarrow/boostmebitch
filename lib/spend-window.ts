// A sliding one-minute BUDGET per key, for `spendLimit` in lib/rate-limit.ts.
//
// `rateLimit` counts calls: every call costs 1. This charges each call its own
// COST — for `/api/audio`, the bytes the host says it will send — so one key may
// spend at most `budget` in any `windowMs`. With every cost 1 it is the same
// rule as `rateLimit`: admit while the live total stays within the limit, and
// record nothing for a refusal.
//
// In memory, per server instance, like `rateLimit` — best-effort damping, not a
// hard guarantee. The key ceiling is there for the same reason as `rateLimit`'s
// MAX_BUCKETS: a key is built from a request header, so a caller rotating that
// header grows this map until the next sweep, and the ceiling bounds it.
//
// IMPORT-FREE ON PURPOSE: `check:audiolimit` loads it under plain Node with a
// fake clock (docs/claude-reference/check-scripts.md).

export interface SpendWindow {
  /** Whether `cost` more fits within `budget` for `key` at `now`. Records nothing. */
  fits(key: string, cost: number, budget: number, now: number): boolean;
  /** Record `cost` against `key` at `now`. Call it only after `fits` said yes,
   *  with the same `budget`: an unusable cost is charged as `fits` charged it. */
  spend(key: string, cost: number, budget: number, now: number): void;
  /** How many keys it holds now. */
  readonly size: number;
}

interface Spent {
  t: number;
  cost: number;
}

export function createSpendWindow(windowMs: number, maxKeys: number): SpendWindow {
  const keys = new Map<string, Spent[]>();
  let lastSweep = 0;

  const live = (key: string, now: number): Spent[] => (keys.get(key) ?? []).filter((s) => now - s.t < windowMs);

  // Lazy, at most once a window, so a key nobody uses again does not stay.
  const sweep = (now: number): void => {
    if (now - lastSweep <= windowMs) return;
    lastSweep = now;
    for (const [k, list] of keys) {
      const kept = list.filter((s) => now - s.t < windowMs);
      if (kept.length) keys.set(k, kept);
      else keys.delete(k);
    }
  };

  return {
    fits(key, cost, budget, now) {
      sweep(now);
      const spent = live(key, now).reduce((sum, s) => sum + s.cost, 0);
      return spent + safeCost(cost, budget) <= budget;
    },
    spend(key, cost, budget, now) {
      sweep(now);
      // At the ceiling, evict oldest-first (a Map iterates in insertion order),
      // as `rateLimit` does: a lost key only forgives a caller its earlier
      // spend, which is better than a map that stops being bounded.
      if (!keys.has(key) && keys.size >= maxKeys) {
        const oldest = keys.keys().next();
        if (!oldest.done) keys.delete(oldest.value);
      }
      const list = live(key, now);
      list.push({ t: now, cost: safeCost(cost, budget) });
      keys.set(key, list);
    },
    get size() {
      return keys.size;
    },
  };
}

/** A cost that is not a finite number of at least 0 is charged the whole
 *  budget: the caller could not say what the call costs, so it costs the most. */
function safeCost(cost: number, budget: number): number {
  return Number.isFinite(cost) && cost >= 0 ? cost : budget;
}
