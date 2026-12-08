// SERVER-ONLY. Podcasts › Most favorited and Music › Most favorited: the count.
//
// It reads every kind:10333 (PC20 favorites) from a FIXED list of relays, keeps each
// author's newest verified event, keeps the authors whose newest verified kind:0 has a
// name, counts the distinct named authors of each `podcast:guid:`, and asks Podcast Index
// for the feeds with 2 or more. The rules are pure and pinned (lib/most-favorited.ts,
// `check:mostfav`).
//
// TOTALS ONLY. No pubkey and no per-person list leaves this file: not in the copy, not
// in the answer, not in a log (Chad: no favorites copy on a BMB server).
//
// "Hourly": the count is kept in memory and in the Vercel Runtime Cache (the DeMu copy's
// store), served at once, and counted again behind the answer when it is older than an
// hour. Not a Vercel Cron: a cron fires on production only, and Chad tests on alpha.
//
// Raw sockets and `verifyEvent`, not a nostr-tools pool: `lib/nostr/` is browser-only,
// and nostr-tools 2.19.4's pool leaks a MessagePort per message under Node.
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { BRAND } from './brand';
import { demuMaySave } from './demu-copy';
import {
  MOST_FAVORITED_COPY_VERSION, MOST_FAVORITED_FRESH_MS, MOST_FAVORITED_MIN_PEOPLE, countFavorites, mostFavoritedMayReplace,
  mostFavoritedSide, musicMostFavorited, newestPerAuthor, parseMostFavoritedCopy, podcastsMostFavorited, profileHasName,
  type MostFavoritedCopy, type MostFavoritedRow,
} from './most-favorited';
import { podcastsByGuids } from './pi';
import { runAfter, vercelRuntime, type VercelRuntime } from './vercel-runtime';

/**
 * Where favorites are read. FIXED, never a relay an event names (that would let a
 * stranger point this server at any host). relay.fountain.fm is left out: it holds no
 * kind:10333 and never sends EOSE (measured 2026-09-03).
 */
const FAVORITES_RELAYS = ['wss://relay.primal.net', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://podtards.com', 'wss://chadf.nostr1.com'];
/** Where names are read: the profile relay first, then two large ones. */
const PROFILE_RELAYS = ['wss://purplepag.es', 'wss://relay.primal.net', 'wss://relay.damus.io'];
/**
 * Every socket names itself with BRAND.userAgent (rule 17), except where the relay
 * refuses the header: relay.damus.io answered EOSE without it and failed the connection
 * with it (measured 2026-11-29 for the Haven dashboard, and again 2026-12-08).
 */
const NO_UA_RELAYS = new Set(['wss://relay.damus.io']);

const RELAY_WAIT_MS = 8000;
const RELAY_MAX_EVENTS = 5000;
/** All a relay may send in one query. A kind:10333 measured 40 KB at most (2026-12-08). */
const RELAY_MAX_BYTES = 16 * 1024 * 1024;
const MESSAGE_MAX_BYTES = 512 * 1024;
const AUTHORS_MAX = 5000;
const AUTHORS_PER_REQ = 250;
/** Podcast Index names at most this many guids, the most favorited first. */
const GUIDS_MAX = 500;
/** A count that failed or was refused is not tried again before this. */
const RETRY_MS = 5 * 60_000;
/** A visitor with no count at all waits this long for the first one. */
const COLD_WAIT_MS = 15_000;
/** The store keeps a copy this long; a count older than an hour is redone behind the answer. */
const COPY_TTL_S = 30 * 24 * 60 * 60;

/** One per environment and branch, as the DeMu copy (a branch may change the rules). */
const COPY_KEY = `most-favorited:${MOST_FAVORITED_COPY_VERSION}:${process.env.VERCEL_ENV || 'local'}:${process.env.VERCEL_GIT_COMMIT_REF || 'none'}`;

type OpenSocket = new (url: string, init?: { headers: Record<string, string> }) => WebSocket;

/**
 * One REQ to one relay, closed at EOSE, at a cap, or after RELAY_WAIT_MS. `eose` is true
 * only when the relay said it sent everything: a timeout, an error, a CLOSED or a cap is
 * "did not answer", never "holds nothing". Each event is checked for its kind and its
 * signature before it counts.
 */
function reqOnce(url: string, filter: Record<string, unknown>, kind: number, accept: (e: Event) => boolean = () => true): Promise<{ events: Event[]; eose: boolean }> {
  return new Promise((resolve) => {
    const events: Event[] = [];
    let bytes = 0;
    let settled = false;
    let ws: WebSocket | undefined;
    const finish = (eose: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // Already closed.
      }
      resolve({ events, eose });
    };
    const timer = setTimeout(() => finish(false), RELAY_WAIT_MS);
    try {
      ws = NO_UA_RELAYS.has(url)
        ? new WebSocket(url)
        : new (WebSocket as unknown as OpenSocket)(url, { headers: { 'User-Agent': BRAND.userAgent } });
    } catch {
      finish(false);
      return;
    }
    ws.onopen = () => {
      try {
        ws?.send(JSON.stringify(['REQ', 'mf', filter]));
      } catch {
        finish(false);
      }
    };
    ws.onmessage = (m: MessageEvent) => {
      if (settled || typeof m.data !== 'string') return;
      bytes += m.data.length;
      if (bytes > RELAY_MAX_BYTES) return finish(false);
      if (m.data.length > MESSAGE_MAX_BYTES) return;
      let d: unknown;
      try {
        d = JSON.parse(m.data);
      } catch {
        return;
      }
      if (!Array.isArray(d) || d[1] !== 'mf') return;
      if (d[0] === 'EOSE') return finish(true);
      if (d[0] === 'CLOSED') return finish(false);
      if (d[0] !== 'EVENT') return;
      const e = d[2] as Event;
      let good = false;
      try {
        good = !!e && typeof e === 'object' && e.kind === kind && accept(e) && verifyEvent(e);
      } catch {
        good = false;
      }
      if (!good) return;
      events.push(e);
      if (events.length >= RELAY_MAX_EVENTS) finish(false);
    };
    ws.onerror = () => finish(false);
    ws.onclose = () => finish(false);
  });
}

/** One count from the relays and Podcast Index. Throws on a PI failure. */
async function countOnce(): Promise<MostFavoritedCopy> {
  const favRuns = await Promise.all(FAVORITES_RELAYS.map((u) => reqOnce(u, { kinds: [10333], limit: RELAY_MAX_EVENTS }, 10333)));
  const favorites = newestPerAuthor(favRuns.flatMap((r) => r.events));
  const lists = [...favorites.values()].slice(0, AUTHORS_MAX);
  const authors = lists.map((e) => e.pubkey);

  const chunks: string[][] = [];
  for (let i = 0; i < authors.length; i += AUTHORS_PER_REQ) chunks.push(authors.slice(i, i + AUTHORS_PER_REQ));
  const profRuns = await Promise.all(PROFILE_RELAYS.map(async (u) => {
    const events: Event[] = [];
    let eose = true;
    for (const c of chunks) {
      const wanted = new Set(c);
      const r = await reqOnce(u, { kinds: [0], authors: c }, 0, (e) => wanted.has(e.pubkey));
      events.push(...r.events);
      eose &&= r.eose;
    }
    return { events, eose };
  }));
  const profiles = newestPerAuthor(profRuns.flatMap((r) => r.events));
  const named = new Set<string>();
  for (const [pubkey, e] of profiles) if (profileHasName(e.content)) named.add(pubkey);

  const counted = [...countFavorites(lists, named)]
    .filter(([, n]) => n >= MOST_FAVORITED_MIN_PEOPLE)
    .sort((a, b) => b[1] - a[1])
    .slice(0, GUIDS_MAX);
  const feeds = counted.length ? await podcastsByGuids(counted.map(([g]) => g)) : new Map();
  const rows: (MostFavoritedRow & { side: 'podcasts' | 'music' | null })[] = [];
  for (const [guid, count] of counted) {
    const p = feeds.get(guid);
    // A guid Podcast Index does not hold cannot be shown or opened, so it is not listed.
    if (!p || !(p.id > 0) || !p.title) continue;
    rows.push({
      guid, id: p.id, title: p.title, count, side: mostFavoritedSide(p.medium),
      ...(p.author ? { author: p.author } : {}),
      ...(p.image ? { image: p.image } : {}),
      ...(p.artwork ? { artwork: p.artwork } : {}),
      ...(p.medium ? { medium: p.medium } : {}),
    });
  }
  const strip = ({ side: _side, ...r }: MostFavoritedRow & { side: unknown }): MostFavoritedRow => r;
  const now = Date.now();
  return {
    v: MOST_FAVORITED_COPY_VERSION,
    countedAt: now,
    health: {
      countedAt: now,
      authors: favorites.size,
      named: named.size,
      eventRelays: favRuns.filter((r) => r.eose).length,
      profileRelays: profRuns.filter((r) => r.eose).length,
    },
    podcasts: podcastsMostFavorited(rows.filter((r) => r.side === 'podcasts')).map(strip),
    music: musicMostFavorited(rows.filter((r) => r.side === 'music')).map(strip),
  };
}

let current: MostFavoritedCopy | null = null;
let counting: Promise<MostFavoritedCopy | null> | null = null;
let triedAt = 0;

/** Count once (one at a time per instance); keep the result only if it may replace the last. */
function recount(runtime: VercelRuntime): Promise<MostFavoritedCopy | null> {
  if (counting) return counting;
  triedAt = Date.now();
  counting = (async () => {
    try {
      const next = await countOnce();
      if (!mostFavoritedMayReplace(current?.health ?? null, next.health, Date.now())) {
        const h = next.health;
        console.warn(`[most-favorited] count not kept: ${h.eventRelays}/${FAVORITES_RELAYS.length} favorites relays, ${h.profileRelays}/${PROFILE_RELAYS.length} profile relays, ${h.authors} authors, ${h.named} named`);
        return current;
      }
      const h = next.health;
      // Counts only, never who: enough to tell a quiet relay from a real change.
      console.info(`[most-favorited] counted: ${h.eventRelays}/${FAVORITES_RELAYS.length} favorites relays, ${h.profileRelays}/${PROFILE_RELAYS.length} profile relays, ${h.authors} authors, ${h.named} named, ${next.podcasts.length} shows, ${next.music.length} albums`);
      current = next;
      await runtime.write(COPY_KEY, next, COPY_TTL_S);
      return next;
    } catch (e) {
      console.warn('[most-favorited] count failed; the last one stays:', e instanceof Error ? e.message : e);
      return current;
    } finally {
      counting = null;
    }
  })();
  return counting;
}

/**
 * The lists for `/api/most-favorited`. With a count in hand (or a stored copy) it answers
 * at once and counts again behind the answer when the count is older than an hour. With
 * neither, it waits up to COLD_WAIT_MS for a first count; `null` means "not counted yet",
 * never "nobody favorites anything".
 */
export async function getMostFavorited(req: Request): Promise<MostFavoritedCopy | null> {
  const runtime = vercelRuntime(demuMaySave(process.env.VERCEL_ENV, process.env.VERCEL_URL, req.headers.get('host')));
  if (!current) {
    const stored = parseMostFavoritedCopy(await runtime.read(COPY_KEY));
    // Another request may have counted while this one read the store.
    const meanwhile = current as MostFavoritedCopy | null;
    if (stored && (!meanwhile || stored.countedAt > meanwhile.countedAt)) current = stored;
  }
  const due = Date.now() - triedAt > RETRY_MS;
  if (current) {
    if (Date.now() - current.countedAt > MOST_FAVORITED_FRESH_MS && due && !counting) runAfter(async () => { await recount(runtime); });
    return current;
  }
  if (!due && !counting) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    recount(runtime),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), COLD_WAIT_MS); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}
