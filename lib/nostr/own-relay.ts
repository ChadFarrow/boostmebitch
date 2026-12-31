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
import { collectEventsByAuthors } from './event-queries';
import { FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS } from './pool';

/** `OWN_RELAY` for this send or read, or null. `exact`: the caller named its relays. */
export function ownRelay(exact = false): string | null {
  return OWN_RELAY && !exact && !storage.relays.get() ? OWN_RELAY : null;
}

/** One send to `OWN_RELAY`. It never rejects: true is "it has the event". */
export type OwnSend = (pool: SimplePool, signed: Event) => Promise<boolean>;

/** The sends of this tab by event id, the last `MAX_SENT` of them. */
const sent = new Map<string, Promise<boolean>>();
const MAX_SENT = 200;

/**
 * Send one event there, once. A second send of an id waits for the first one: nostr-tools keeps
 * ONE waiting publish per event id and relay, so two at a time leave the first with no answer.
 * It goes out again only when the first did not get there.
 */
function sendOnce(pool: SimplePool, url: string, e: Event): Promise<boolean> {
  const run = (sent.get(e.id) ?? Promise.resolve(false)).then((took) => took || pool.publish([url], e)[0].then(
    () => true,
    (why: unknown) => {
      console.info(`[own-relay] did not take kind ${e.kind}:`, why instanceof Error ? why.message : why);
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

/** The most that a read waits for this relay while another one is connected. */
export const OWN_READ_WAIT_MS = 1000;
/** After an answer later than that, no read waits for it for this long: a page has six reads in a row. */
const SLOW_PAUSE_MS = 60_000;
let slowUntil = 0;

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
  let held: Event[] | null = null;
  const ask = collectEventsByAuthors(pool, [own], filter, [], FEED_QUERY_MAX_WAIT_MS, FEED_QUIET_MS)
    .then((r) => { held = r.events; }, () => { held = []; });
  const { events } = await main;
  const answered = () => held !== null;
  if (!answered()) {
    if (!events.length && !anyConnected(pool, relays)) {
      await ask;
    } else {
      const paused = Date.now() < slowUntil;
      const left = paused ? 0 : until - Date.now();
      if (left > 0) await Promise.race([ask, new Promise((r) => setTimeout(r, left))]);
      // A read in the pause did not wait. That says nothing about the relay, so it is no new pause.
      if (!answered() && (!paused || Date.now() >= until)) slowUntil = Date.now() + SLOW_PAUSE_MS;
    }
  }
  return [...events, ...(held ?? [])];
}

function anyConnected(pool: SimplePool, relays: readonly string[]): boolean {
  const up = new Set([...pool.listConnectionStatus()].filter(([, open]) => open).map(([url]) => bare(url)));
  return relays.some((url) => up.has(bare(url)));
}
