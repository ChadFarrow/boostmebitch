/**
 * The app's own relay, `OWN_RELAY` (`lib/beta.ts` says which sites use it). Chad, 2026-12-31:
 * "I want a relay so I do t have to rely on primal and others." docs/nostr.md, "The app's own relay".
 *
 * IT STANDS BESIDE THE LIST OF RELAYS, never in it:
 *   - nobody waits for it while a relay of the list took the event or answered the read;
 *   - when no relay of the list did, its answer is enough, so then it is waited for;
 *   - its refusal is a line in the console and never a failure on the screen;
 *   - a caller that names its relays, and a person's own `bmb:relays` list, send it nothing.
 *
 * It takes podcast posts of this app and four kinds of lists. It refuses all else, so a kind
 * comes here only by a line of its own at its publish. No wallet backup ever does.
 */
import type { Event, Filter, SimplePool } from 'nostr-tools';
import { OWN_RELAY } from '../beta';
import { storage } from '../storage';
import { bare } from './boost-relay';
import { besideOwn } from './relays';
import { collectEventsByAuthors, collectEventsDetailed, type DetailedCollect } from './event-queries';
import { FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS } from './pool';
import type { ReadExpectation } from './read-trust';

/** `OWN_RELAY` for this send or read, or null. `exact`: the caller named its relays. */
export function ownRelay(exact = false): string | null {
  return OWN_RELAY && !exact && !storage.relays.get() ? OWN_RELAY : null;
}

/** One send to `OWN_RELAY`. It never rejects: true is "it has the event". `listTook`: did a relay of
 *  the list take this event? Known at the first yes, or when each one said no. */
export type OwnSend = (pool: SimplePool, signed: Event, listTook?: Promise<boolean>) => Promise<boolean>;

/** The sends of this tab by event id, the last `MAX_SENT` of them. */
const sent = new Map<string, Promise<boolean>>();
/** The ids that it said "blocked" or "invalid" to, or that it has a newer version or a deletion of.
 *  For a LIST that is its last word (own-list.ts).
 *  Not for a post: a boost note is blocked until its receipt is there. */
export const refused = new Set<string>();
const MAX_SENT = 200;

/**
 * Send one event there, once. A second send of an id waits for the first one: nostr-tools keeps
 * ONE waiting publish per event id and relay, so two at a time leave the first with no answer.
 * It goes out again only when the first did not get there.
 */
export function sendOnce(pool: SimplePool, url: string, e: Event): Promise<boolean> {
  const run = (sent.get(e.id) ?? Promise.resolve(false)).then((took) => took || pool.publish([url], e)[0].then(
    () => true,
    (why: unknown) => {
      const said = why instanceof Error ? why.message : String(why);
      if (/^\s*(blocked|invalid|replaced|deleted):/i.test(said)) refused.add(e.id);
      console.info(`[own-relay] did not take kind ${e.kind}:`, said);
      return false;
    },
  ));
  sent.delete(e.id);
  sent.set(e.id, run);
  if (sent.size > MAX_SENT) sent.delete(sent.keys().next().value!);
  return run;
}

/**
 * The send to `OWN_RELAY`, for `publishSignedEvent`, or null when nothing goes there.
 *
 * `after`: an event that must be there first. The relay takes a person's boost note only when it
 * holds the receipt that the note quotes. So the note waits for that receipt's OK, and a receipt
 * that did not get there goes out again. The relays of the list do not wait for any of it.
 */
export function ownSend(exact = false, after?: Event): OwnSend | null {
  const url = ownRelay(exact);
  if (!url) return null;
  return async (pool, signed) => (!after || await sendOnce(pool, url, after)) && sendOnce(pool, url, signed);
}

/** `ownSend` for a comment, a reply or a quote: nothing for one that is not about a podcast. */
export function ownSendPost(tags: readonly string[][]): OwnSend | null {
  return tags.some((t) => t[0] === 'i' && t[1]?.startsWith('podcast:')) ? ownSend() : null;
}

/** The most that a read waits for this relay while another one is connected. */
export const OWN_READ_WAIT_MS = 1000;
/** After an answer later than that, no read waits for it for this long: a page has six reads in a row. */
const SLOW_PAUSE_MS = 60_000;
let slowUntil = 0;

/** Wait for `ask`, which never rejects, beside relays that are there: until `until` at most.
 *  `always`: also in the pause after a late answer, for a read before a save (own-list.ts). */
export async function waitBeside(ask: Promise<unknown>, until: number, always = false): Promise<void> {
  const paused = !always && Date.now() < slowUntil;
  const left = paused ? 0 : Math.max(0, until - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([ask.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), left); })]);
  clearTimeout(timer);
  // A read in the pause did not wait. That says nothing about the relay, so it is no new pause.
  if (late && (!paused || Date.now() >= until)) slowUntil = Date.now() + SLOW_PAUSE_MS;
}

/**
 * The events of `main`, a read of `relays`, and those that `own` holds for the same filter.
 *
 * Its own read, never one more relay in the main one: a relay that takes the socket and says
 * nothing holds a whole read for 8 s (`askBoostRelay`, discover.ts). So this one adds a second at
 * most, once a minute. With no relay of the list connected it is the only source, and the read
 * then waits until it is done.
 */
export async function withOwnRelay(
  pool: SimplePool,
  own: string | null,
  relays: readonly string[],
  filter: Filter,
  main: Promise<{ events: Event[] }>,
): Promise<Event[]> {
  if (!own) return (await main).events;
  const until = Date.now() + OWN_READ_WAIT_MS;
  let held: Event[] = [];
  const ask = collectEventsByAuthors(pool, [own], filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS)
    .then((r) => { held = r.events; }, () => {});
  const { events } = await main;
  await (!events.length && !anyConnected(pool, relays) ? ask : waitBeside(ask, until));
  return [...events, ...held];
}

/** One of `relays` is connected now. */
export function anyConnected(pool: SimplePool, relays: readonly string[]): boolean {
  const up = new Set([...pool.listConnectionStatus()].filter(([, open]) => open).map(([url]) => bare(url)));
  return relays.some((url) => up.has(bare(url)));
}

/**
 * `collectEventsDetailed` of `relays`, with the events that `OWN_RELAY` holds for the same filter.
 *
 * `reached`, `answered` and `complete` speak of `relays` alone: this one holds the posts of this app
 * since it opened and no more, so "there is none" is never its word. `ownOnly`: the ids that no
 * other relay gave. `ownSilent`: this one did not answer, so it can hold more. `before`: a write
 * follows this read, so the relay always gets its second.
 */
export async function collectBesideOwn(
  relays: string[],
  filter: Filter,
  maxWait?: number,
  expect?: ReadExpectation,
  before = false,
): Promise<DetailedCollect & { ownOnly: Set<string>; ownSilent: boolean }> {
  const url = ownRelay();
  const until = Date.now() + OWN_READ_WAIT_MS;
  let own: Event[] = [];
  let ownSilent = !!url;
  const ask = url ? collectEventsDetailed([url], filter, maxWait, expect).then((r) => { own = r.events; ownSilent = !r.complete; }, () => {}) : null;
  const main = await collectEventsDetailed(url ? besideOwn(relays) : relays, filter, maxWait, expect);
  if (ask) await (main.reached ? waitBeside(ask, until, before) : ask);
  const theirs = new Set(main.events.map((e) => e.id));
  const more = own.filter((e) => !theirs.has(e.id));
  return { ...main, events: [...main.events, ...more], ownOnly: new Set(more.map((e) => e.id)), ownSilent };
}
