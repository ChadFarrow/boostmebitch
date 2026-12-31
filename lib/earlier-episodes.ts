import { useApp } from './store';
import { storage } from './storage';
import { splitNewEpisodeRows } from './tabs';
import { EARLIER_MAX_FEEDS, mapLimit, mergeEarlierRows, packEarlierRow, rowIsFollowed } from './util';
import { readCappedJson } from './capped-body';
import { createObservable } from './pubsub';
import type { EarlierRecord, EarlierRow, Episode, FavoritePodcast } from './types';

/**
 * EARLIER on Podcasts › Following: what fills `bmb:earlier`, and who may write it.
 *
 * THREE SOURCES, the cheapest first.
 * 1. A row that leaves NEW EPISODES (`keepAsEarlier`): CLEAR, ✕ and DOWNLOAD +
 *    QUEUE ALL move it here.
 * 2. What the ordinary check was sent anyway (`noteFetchedEpisodes`): no request.
 * 3. ONE FILL per show (`fillEarlier`), only with the page open: the last 90
 *    days, which neither of the two can know on a new device. Then once a week,
 *    for what a truncated check could not bring.
 *
 * It never writes `bmb:newmarks`, so it cannot move a mark or a badge.
 */

const REFILL_SEC = 7 * 86_400;
/** A show that did not answer is left alone this long, unless the reader asks. */
const RETRY_SEC = 15 * 60;
/** Requests one fill may issue, two at a time, against the route's 20 a minute. */
const MAX_REQUESTS = 10;

export interface EarlierProgress { done: number; total: number }

const changed = createObservable();
/** A record that did not fit on disk, by account: the page works without room. */
const unsaved = new Map<string, EarlierRecord>();
const filling = new Map<string, EarlierProgress>();
const keyOf = (npub: string | null) => npub ?? ':guest';

export const subscribeEarlier = (fn: () => void) => changed.subscribe(fn);
export const earlierProgress = (npub: string | null): EarlierProgress | null => filling.get(keyOf(npub)) ?? null;
export const readEarlier = (npub: string | null): EarlierRecord =>
  unsaved.get(keyOf(npub)) ?? storage.earlierEpisodes.get(npub);

function write(npub: string | null, record: EarlierRecord): void {
  if (storage.earlierEpisodes.set(npub, record)) unsaved.delete(keyOf(npub));
  else unsaved.set(keyOf(npub), record);
  changed.notify();
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** Rows that leave NEW EPISODES by the reader's own press. */
export function keepAsEarlier(npub: string | null, rows: readonly Episode[]): void {
  const podcasts = splitNewEpisodeRows(rows, useApp.getState().favorites).podcasts;
  const kept = podcasts.map((e) => packEarlierRow(e, true)).filter((r) => r !== null);
  if (!kept.length) return;
  const record = readEarlier(npub);
  write(npub, { ...record, rows: mergeEarlierRows(record.rows, kept, Date.now()) });
}

/** The check's own answers. Nothing for a reader who never opened Podcasts. */
export function noteFetchedEpisodes(npub: string | null, episodes: readonly Episode[]): void {
  const record = readEarlier(npub);
  if (!record.rows.length && !Object.keys(record.filled).length) return;
  const found = splitNewEpisodeRows(episodes, useApp.getState().favorites).podcasts
    .map((e) => packEarlierRow(e)).filter((r) => r !== null);
  if (found.length) write(npub, { ...record, rows: mergeEarlierRows(record.rows, found, Date.now()) });
}

/** The show of a row that a playlist brought, for a show that is no favorite. */
export function showOfRow(e: Episode | EarlierRow): FavoritePodcast | undefined {
  if (!e.viaPlaylist || !e.podcastGuid) return undefined;
  return { id: e.feedId, podcastGuid: e.podcastGuid, title: e.feedTitle, image: e.image, addedAt: 0 };
}

/** The followed shows EARLIER lists: Podcast Index id -> the favorite. */
export function followedShows(favorites: Readonly<Record<string, FavoritePodcast>>): Map<number, FavoritePodcast> {
  const all = Object.values(favorites).filter((f) => f.id > 0).map((f) => ({ feedId: f.id, fav: f }));
  return new Map(splitNewEpisodeRows(all, favorites).podcasts.map((x) => [x.feedId, x.fav]));
}

/**
 * Ask for the shows this device has no 90 days of, or none this week. One at a
 * time per account. The list is written ONCE at the end: the answers are newest
 * first per request, so painting each would move rows under the reader's finger.
 */
export async function fillEarlier(npub: string | null, force = false): Promise<void> {
  const key = keyOf(npub);
  if (filling.has(key)) return;
  const app = useApp.getState();
  if ((app.identity?.npub ?? null) !== npub) return;
  const followed = followedShows(app.favorites);
  let before = readEarlier(npub);
  // An unfollowed show gives its room back, and is asked again if it returns.
  // Not over a library that could not be read in full.
  if (app.favoritesSync !== 'degraded' && Object.keys(before.filled).some((id) => !followed.has(Number(id)))) {
    const mine = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).filter(([id]) => followed.has(Number(id))));
    const guids = new Set([...followed.values()].map((f) => f.podcastGuid));
    before = { rows: before.rows.filter((r) => rowIsFollowed(r, followed, guids)), filled: mine(before.filled), missed: mine(before.missed) };
    write(npub, before);
  }
  const now = nowSec();
  const need = [...followed.keys()]
    .filter((id) => now - (before.filled[id] ?? 0) > REFILL_SEC && (force || now - (before.missed[id] ?? 0) > RETRY_SEC))
    // A show with nothing yet before a weekly refill.
    .sort((a, b) => (before.filled[a] ?? 0) - (before.filled[b] ?? 0))
    .slice(0, EARLIER_MAX_FEEDS * MAX_REQUESTS);
  if (!need.length) return;

  filling.set(key, { done: 0, total: need.length });
  changed.notify();
  const batches: number[][] = [];
  for (let i = 0; i < need.length; i += EARLIER_MAX_FEEDS) batches.push(need.slice(i, i + EARLIER_MAX_FEEDS));
  const found: EarlierRow[] = [];
  const covered = new Set<number>();
  try {
    await mapLimit(batches, 2, async (ids) => {
      try {
        const res = await fetch(`/api/new-episodes/earlier?feeds=${ids.join(',')}`);
        if (!res.ok) throw new Error(String(res.status));
        const d = (await readCappedJson(res)) as { episodes?: unknown; covered?: unknown };
        const asked = new Set(ids);
        for (const e of Array.isArray(d.episodes) ? (d.episodes as EarlierRow[]) : []) {
          const row = asked.has(e?.feedId) ? packEarlierRow(e) : null;
          if (row) found.push(row);
        }
        for (const id of Array.isArray(d.covered) ? d.covered : []) if (asked.has(id)) covered.add(id);
      } catch {
        // Its shows stay out of `covered`, so the page says it could not get them.
      }
      filling.set(key, { done: Math.min(need.length, (filling.get(key)?.done ?? 0) + ids.length), total: need.length });
      changed.notify();
    });
  } finally {
    filling.delete(key);
    // Read again: a row may have left NEW EPISODES, or a check ended, meanwhile.
    const record = readEarlier(npub);
    const filled = { ...record.filled };
    const missed = { ...record.missed };
    const at = nowSec();
    for (const id of need) {
      if (covered.has(id)) { filled[id] = at; delete missed[id]; } else missed[id] = at;
    }
    write(npub, { rows: mergeEarlierRows(record.rows, found, Date.now()), filled, missed });
  }
}
