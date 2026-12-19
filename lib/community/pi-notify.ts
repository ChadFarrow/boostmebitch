import { after } from 'next/server';
import { authHeaders } from '../pi';
import { BRANDS } from '../brand';
import { COMMUNITY_FEED_ORIGIN, communityFeedUrl } from '../curated-playlists';
import { readCappedJson } from '../capped-body';
import { safeFetch } from '../safe-fetch';
import { mapLimit } from '../util';
import {
  latePodpingWaitMs, piNotifyBase, piNoticeAllowed, podpingAllowed, piSecondNotifyMs, piFeedIdFrom, MIN_SONGS, PI_API_BASE,
  PI_NOTICE_DAY_MS, PI_NOTICE_THROTTLE_MS,
} from './rules';
import { podpingTarget, sendPodpings } from './podping-notify';
import {
  claimPiNotice, claimPodping, ensurePodpingColumns, isMissingColumn, listOwedPodpings, listPiStates, podpingSentBefore, readPiNoticeRow, readPodpingRow,
  setPiFeedId, type PiState,
} from './store';

// SERVER-ONLY. Tells Podcast Index about a community playlist feed, so people can
// find it there (Chad, 2026-11-19: "they get submitted to the podcast index so
// that people can search for them from there"; test playlists too). AUTOMATIC at
// PUBLISH and SAVE, with no button (Chad, 2026-11-23: "the users doesnt even need
// to know"), and with NO write key (Chad: "msp does not have write access and
// never has").
//
// A NOTICE IS PUBLIC AND MAY BE PERMANENT: Podcast Index has no delete. So it is OFF
// unless `piNotifyBase` (lib/community/rules.ts, pinned by check:community) says yes:
// `COMMUNITY_PI_NOTIFY=on` (the notice only: the podping has its own switch), the real
// feed origin, and Vercel production or the `beta` branch. A test's `PI_NOTIFY_API`
// may name only a loopback stub.
//
// - `publish` (a create, or an owner SAVE), the way MSP-2.0 does it
//   (`api/_utils/feedUtils.ts`): first the rules (`piNoticeAllowed`: not banned, at
//   least MIN_SONGS songs, one notice per feed per 10 minutes, and a first notice
//   counts against 5 per owner and 30 over all makers a day), then the feed must
//   answer 200, then `hub/pubnotify` with NO key headers (a User-Agent only),
//   `PI_SECOND_NOTIFY_MS` later a second `hub/pubnotify`, then a read-key lookup
//   (`podcasts/byguid`, then `podcasts/byfeedurl`) that stores the PI feed id.
// - `gone` (a delete): `hub/pubnotify`, so PI reads the 410. It cannot remove the
//   feed. No rules: a delete happens once.
//
// THE PODPING IS A SEPARATE PATH ON ITS OWN SWITCH (Chad, 2026-12-16: `COMMUNITY_PODPING`,
// beta first, then production, while the Podcast Index notice stays off). Same moments,
// same feeds, its own gate (`podpingTarget`), its own rules on its own columns
// (`podpingAllowed`, `podping_at`, `podping_first_at`): a podping never stamps a notice
// column, and a notice never stamps a podping one. With only the podping on, no Podcast
// Index call is made at all. A delete's podping does not ask the rules, but goes only
// for a feed that had a podping before (`podping_first_at`): a feed no app was told
// about needs no 410 news, and a create-then-delete loop must not send podpings.
//
// `add/byfeedurl` is NOT sent: it needs a key with PI's write permission, every
// key Chad has is read-only, and it answered 401 on every call (docs/feeds.md).
//
// It never throws, and a response never waits for it (`after()`). Every outcome is
// one log line with the `[community-pi]` prefix; no line carries a key or a token.

export type PiNotifyKind = 'publish' | 'gone';

/** At most this many playlists are being announced at once (a ban can delete many). */
const PI_NOTIFY_FANOUT = 4;
/** One PI call; the whole publish path must stay inside the routes' `maxDuration` (60 s). */
const PI_CALL_MS = 8_000;
/** The feed's own answer, and each lookup. */
const FEED_CHECK_MS = 5_000;
const LOOKUP_MS = 5_000;

const LOG = '[community-pi]';
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The FEED's brand, on either deploy, as the feed's own <generator> is: every playlist
// feed is on Boost Me Buddy's origin. MSP sends its own name the same way.
const userAgent = () => BRANDS.buddy.userAgent;

function piBase(): string | null {
  return piNotifyBase({
    notify: process.env.COMMUNITY_PI_NOTIFY,
    override: process.env.PI_NOTIFY_API,
    vercelEnv: process.env.VERCEL_ENV,
    gitRef: process.env.VERCEL_GIT_COMMIT_REF,
    feedOrigin: COMMUNITY_FEED_ORIGIN,
  });
}

/** Whether this deploy tells Podcast Index at all (the dashboard's switch list). */
export const piNotifyOn = (): boolean => piBase() !== null;

/** PI's `{ status, description, feed }`, or null when the body is not that. */
async function piAnswer(r: Response, cap = 16 * 1024): Promise<Record<string, unknown> | null> {
  const body = await readCappedJson(r, cap).catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
}

/**
 * One `hub/pubnotify`, as MSP sends it: a GET with a User-Agent and NO `X-Auth-*`
 * headers. PI answers `{"status":"true","description":"Feed marked for immediate
 * update."}`, the same words for a feed it holds and one it does not.
 */
async function pubnotify(base: string, feedUrl: string, which: string): Promise<void> {
  try {
    const r = await fetch(`${base}/hub/pubnotify?url=${encodeURIComponent(feedUrl)}`, {
      headers: { 'User-Agent': userAgent() }, cache: 'no-store', signal: AbortSignal.timeout(PI_CALL_MS),
    });
    const a = await piAnswer(r);
    const said = String(a?.description ?? '').slice(0, 120);
    // PI says `status: "true"` as a STRING.
    if (r.ok && a?.status === 'true') console.log(LOG, `hub/pubnotify ${which}:`, r.status, said, feedUrl);
    else console.warn(LOG, `hub/pubnotify ${which} answered`, r.status, said, feedUrl);
  } catch (e) {
    console.warn(LOG, `hub/pubnotify ${which} failed:`, why(e), feedUrl);
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The status our own feed answers, or null when it could not be read. On a deploy
 * the feed is `https://www.boostmebuddy.com/…` (the gate makes sure), read through
 * `safeFetch`. Only when the notices go to a test's loopback stub may a loopback
 * feed be read with a plain fetch: nothing leaves the machine then.
 */
async function feedStatus(feedUrl: string, toStub: boolean): Promise<number | null> {
  try {
    const init: RequestInit = { headers: { 'User-Agent': userAgent() }, signal: AbortSignal.timeout(FEED_CHECK_MS) };
    const loop = LOOPBACK.has(new URL(feedUrl).hostname);
    const r = toStub && loop
      ? await fetch(feedUrl, { ...init, cache: 'no-store', redirect: 'manual' })
      : await safeFetch(feedUrl, init);
    await r.body?.cancel().catch(() => {});
    return r.status;
  } catch {
    return null;
  }
}

/**
 * The feed's Podcast Index id, with the READ key: `podcasts/byguid`, then
 * `podcasts/byfeedurl`. Null when neither lists it, or neither answered: a new
 * feed takes PI some minutes (Chad: "adding new feeds can take up to 15 minutes").
 * `signal` bounds a whole /admin pass.
 */
export async function lookupPiFeedId(
  base: string, podcastGuid: string, feedUrl: string, signal?: AbortSignal,
): Promise<number | null> {
  let headers: Record<string, string>;
  try {
    headers = authHeaders();
  } catch {
    return null; // no read key on this server: nothing to ask with
  }
  for (const path of [
    `/podcasts/byguid?guid=${encodeURIComponent(podcastGuid)}`,
    `/podcasts/byfeedurl?url=${encodeURIComponent(feedUrl)}`,
  ]) {
    try {
      const t = AbortSignal.timeout(LOOKUP_MS);
      const r = await fetch(`${base}${path}`, {
        headers, cache: 'no-store', signal: signal ? AbortSignal.any([signal, t]) : t,
      });
      const id = piFeedIdFrom(await piAnswer(r, 256 * 1024));
      if (id) return id;
    } catch {
      if (signal?.aborted) return null;
    }
  }
  return null;
}

async function announcePublish(id: string, base: string): Promise<void> {
  const feedUrl = communityFeedUrl(id);
  const now = new Date();
  let row;
  try {
    row = await readPiNoticeRow(id, now, PI_NOTICE_DAY_MS);
  } catch (e) {
    // Fail closed: without the state the rules cannot be applied.
    console.warn(LOG, isMissingColumn(e)
      ? 'no notice: the pi_* columns are missing, run `npm run community:schema`:'
      : `no notice: could not read the notice state (${why(e)}):`, feedUrl);
    return;
  }
  if (!row) {
    console.log(LOG, 'no notice (the playlist is gone):', feedUrl);
    return;
  }
  const verdict = piNoticeAllowed({
    banned: row.banned,
    songCount: row.songCount,
    inIndex: row.piFeedId !== null,
    notifiedBefore: row.piFirstNotifiedAt !== null,
    lastNotifiedAt: row.piNotifiedAt ? row.piNotifiedAt.getTime() : null,
    ownerFirstToday: row.ownerFirstToday,
    allFirstToday: row.allFirstToday,
    now: now.getTime(),
  });
  if (!verdict.send) {
    console.log(LOG, `no notice (${verdict.reason}):`, feedUrl);
    return;
  }
  const toStub = base !== PI_API_BASE;
  const status = await feedStatus(feedUrl, toStub);
  if (status !== 200) {
    console.warn(LOG, `no notice: the feed answered ${status ?? 'nothing'}:`, feedUrl);
    return;
  }
  const claimed = await claimPiNotice(id, row.piNotifiedAt, now).catch((e) => {
    console.warn(LOG, `no notice: could not record it (${why(e)}):`, feedUrl);
    return null;
  });
  if (claimed === false) {
    console.log(LOG, 'no notice: another request sent it:', feedUrl);
    return;
  }
  if (claimed === null) return;
  console.log(LOG, verdict.first ? 'first notice:' : 'notice:', feedUrl);

  await pubnotify(base, feedUrl, '1/2');
  await sleep(piSecondNotifyMs(process.env.PI_NOTIFY_SETTLE_MS, toStub));
  await pubnotify(base, feedUrl, '2/2');
  if (row.piFeedId !== null) return;
  const found = await lookupPiFeedId(base, row.podcastGuid, feedUrl);
  if (!found) {
    console.log(LOG, 'not in Podcast Index yet:', feedUrl);
    return;
  }
  await setPiFeedId(id, found).then(
    () => console.log(LOG, `in Podcast Index as feed ${found}:`, feedUrl),
    (e) => console.warn(LOG, `in Podcast Index as feed ${found}, not stored (${why(e)}):`, feedUrl),
  );
}

async function announceGone(id: string, base: string): Promise<void> {
  await pubnotify(base, communityFeedUrl(id), '(gone)');
}

const PP_LOG = '[community-podping]';

/** Is the pusher a test's loopback stub? Then a loopback feed may be read with a plain fetch. */
function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    return LOOPBACK.has(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/** Playlists whose late podping this instance waits to send: more SAVEs add no second wait. */
const waiting = new Set<string>();

/**
 * The podping of a publish or SAVE, on its own rules and state: `podpingAllowed`, then
 * the feed must answer 200, then the claim of `podping_at` (one podping when two SAVEs
 * race), then the podping. The first one on a database makes the podping columns
 * (`ensurePodpingColumns`); when it cannot, no podping goes (fail closed).
 *
 * A SAVE inside the 10 minutes waits here for their end and asks once more (`late`), so
 * the last SAVE of a burst is announced too (Chad, 2026-12-19: a podping for every
 * playlist update). One podping covers them all: it names the feed, and its reader gets
 * the newest one. The claim still lets only one go per window. When the server stops
 * during the wait, `sendOwedPodpings` sends it.
 */
async function podpingPublish(id: string, ping: string, late = false): Promise<void> {
  const feedUrl = communityFeedUrl(id);
  const now = new Date();
  let row;
  try {
    row = await readPodpingRow(id, now, PI_NOTICE_DAY_MS).catch(async (e) => {
      if (!isMissingColumn(e)) throw e;
      await ensurePodpingColumns();
      console.log(PP_LOG, 'made the podping_* columns');
      return readPodpingRow(id, now, PI_NOTICE_DAY_MS);
    });
  } catch (e) {
    console.warn(PP_LOG, isMissingColumn(e)
      ? 'no podping: the podping_* columns are missing, run `npm run community:schema`:'
      : `no podping: could not read its state (${why(e)}):`, feedUrl);
    return;
  }
  if (!row) {
    console.log(PP_LOG, 'no podping (the playlist is gone):', feedUrl);
    return;
  }
  const verdict = podpingAllowed({
    banned: row.banned,
    songCount: row.songCount,
    notifiedBefore: row.podpingFirstAt !== null,
    lastNotifiedAt: row.podpingAt ? row.podpingAt.getTime() : null,
    ownerFirstToday: row.ownerFirstToday,
    allFirstToday: row.allFirstToday,
    now: row.now.getTime(),
  });
  if (!verdict.send) {
    if (verdict.reason !== 'throttled' || !row.podpingAt || late) {
      console.log(PP_LOG, `no podping (${verdict.reason}):`, feedUrl);
      return;
    }
    if (waiting.has(id)) {
      console.log(PP_LOG, 'no podping now, a late one waits already:', feedUrl);
      return;
    }
    const ms = latePodpingWaitMs(row.podpingAt.getTime(), row.now.getTime());
    console.log(PP_LOG, `no podping now, a late one in ${Math.round(ms / 1000)} s:`, feedUrl);
    waiting.add(id);
    // Off the list BEFORE the state is read again: a SAVE from here on waits for itself.
    await sleep(ms).finally(() => waiting.delete(id));
    return podpingPublish(id, ping, true);
  }
  const status = await feedStatus(feedUrl, isLoopbackEndpoint(ping));
  if (status !== 200) {
    console.warn(PP_LOG, `no podping: the feed answered ${status ?? 'nothing'}:`, feedUrl);
    return;
  }
  const claimed = await claimPodping(id, row.podpingAt, row.now).catch((e) => {
    console.warn(PP_LOG, `no podping: could not record it (${why(e)}):`, feedUrl);
    return null;
  });
  if (claimed === false) {
    console.log(PP_LOG, 'no podping: another request sent it:', feedUrl);
    return;
  }
  if (claimed === null) return;
  await sendPodpings(ping, [feedUrl]);
}

/** One run sends at most this many, and the next run the rest: three rounds of slow calls fit the cron's 120 s. */
const OWED_PER_RUN = 12;

/**
 * The late podpings that no request sent, because the server stopped during its wait. The
 * 2-hourly cron runs it (app/api/cron/live-feeds), when the database is awake anyway.
 * Each goes by `podpingPublish`, so the rules and the claim hold. Never throws.
 */
export async function sendOwedPodpings(): Promise<void> {
  const ping = podpingTarget();
  if (!ping) return;
  try {
    const ids = await listOwedPodpings(PI_NOTICE_THROTTLE_MS, MIN_SONGS, OWED_PER_RUN);
    if (ids.length) console.log(PP_LOG, 'owed podpings:', ids.length);
    await mapLimit(ids, PI_NOTIFY_FANOUT, (id) => podpingPublish(id, ping, true).catch((e) => {
      console.warn(PP_LOG, 'failed:', why(e), communityFeedUrl(id));
    }));
  } catch (e) {
    console.warn(PP_LOG, `no owed podping: could not read the list (${why(e)})`);
  }
}

/**
 * A delete's podping: no throttle and no caps (a delete happens once, and the apps
 * must read the 410), but only for a feed that had a podping before. Without the
 * podping columns, or when they cannot be read, nothing goes (fail closed).
 */
async function podpingGone(id: string, ping: string): Promise<void> {
  const feedUrl = communityFeedUrl(id);
  let sent: boolean;
  try {
    sent = await podpingSentBefore(id);
  } catch (e) {
    console.warn(PP_LOG, isMissingColumn(e)
      ? 'no podping: the podping_* columns are missing, run `npm run community:schema`:'
      : `no podping: could not read its state (${why(e)}):`, feedUrl);
    return;
  }
  if (!sent) {
    console.log(PP_LOG, 'no podping (it never had one):', feedUrl);
    return;
  }
  await sendPodpings(ping, [feedUrl]);
}

/**
 * Announce one playlist, or several, after the response is sent (`after()` keeps
 * the serverless function alive for it), `PI_NOTIFY_FANOUT` at a time. Takes the
 * playlist IDS: a publish reads the playlist's notice state from the store. Never
 * throws; outside a request scope it falls back to fire-and-forget.
 */
export function notifyPodcastIndexAfter(ids: string | string[], kind: PiNotifyKind): void {
  const base = piBase();
  // The podping goes out at the same moments, for the same feeds, on its OWN switch and
  // rules (`podpingTarget`, `podpingAllowed`): the two never wait on or stamp each other.
  const ping = podpingTarget();
  if (!base && !ping) return;
  // Lower case, as the store and the published address write it: an id comes from a request,
  // and one in capitals finds the same row but would announce a second address for good.
  const list = (Array.isArray(ids) ? ids : [ids]).map((id) => id.toLowerCase());
  if (list.length === 0) return;
  const piOne = kind === 'publish' ? announcePublish : announceGone;
  const ppOne = kind === 'publish' ? podpingPublish : podpingGone;
  const run = () => mapLimit(list, PI_NOTIFY_FANOUT, (id) => Promise.all([
    base ? piOne(id, base).catch((e) => { console.warn(LOG, 'failed:', why(e), communityFeedUrl(id)); }) : null,
    ping ? ppOne(id, ping).catch((e) => { console.warn(PP_LOG, 'failed:', why(e), communityFeedUrl(id)); }) : null,
  ])).then(() => {}, () => {});
  try {
    after(run);
  } catch {
    void run();
  }
}

/** /admin looks up at most this many unlisted playlists per load, inside this time. */
const ADMIN_LOOKUPS = 24;
const ADMIN_LOOKUP_BUDGET_MS = 6_000;

/** A playlist's Podcast Index state on /admin. `asked`: a lookup ran during this load. */
export interface AdminPiState { id: string; piFeedId: number | null; piNotifiedAt: string | null; asked: boolean }

/**
 * The Podcast Index state of the live playlists for /admin, or null when the store
 * has no pi_* columns yet. Playlists with no stored id are looked up first (the
 * newest `ADMIN_LOOKUPS`, all inside `ADMIN_LOOKUP_BUDGET_MS`), and an id found is
 * stored. Lookups go where the notices go (`piBase`): none when that is off.
 */
export async function adminPiStates(limit: number): Promise<AdminPiState[] | null> {
  let states: PiState[];
  try {
    states = await listPiStates(limit);
  } catch (e) {
    if (isMissingColumn(e)) return null;
    throw e;
  }
  const base = piBase();
  const out: AdminPiState[] = states.map((s) => ({ id: s.id, piFeedId: s.piFeedId, piNotifiedAt: s.piNotifiedAt, asked: false }));
  if (!base) return out;
  const todo = out.filter((s) => s.piFeedId === null).slice(0, ADMIN_LOOKUPS);
  const guid = new Map(states.map((s) => [s.id, s.podcastGuid]));
  const budget = AbortSignal.timeout(ADMIN_LOOKUP_BUDGET_MS);
  await mapLimit(todo, 6, async (s) => {
    const found = await lookupPiFeedId(base, guid.get(s.id) ?? '', communityFeedUrl(s.id), budget);
    if (budget.aborted) return;
    s.asked = true;
    if (!found) return;
    s.piFeedId = found;
    await setPiFeedId(s.id, found).catch(() => {});
  }).catch(() => {});
  return out;
}
