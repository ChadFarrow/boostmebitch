import { useApp } from './store';
import { storage } from './storage';
import { loadCollection } from './playlist-collection';
import { readCappedJson } from './capped-body';
import { isPlaylistMedium, NEW_EPISODES_LATEST_MAX_FEEDS } from './util';
import {
  albumKeys, coverForArtist, favoriteArtists, mergeNewMusicRows, newMusicArtists, planPublisher, pruneNewMusic,
  rowKey, selectNewMusic, splitListing, stalestFirst, withTrackCounts,
  type ArtistFace, type NewMusicAlbum, type NewMusicArtist, type NewMusicRecord, type NewMusicRow, type PublisherPlan,
} from './new-music';

/**
 * The NEW MUSIC check pass — new albums from the followed artists — moved word
 * for word out of the page's section (2026-12-05), so the app can run it
 * when it opens, not only when New opens. One pass per account, whoever asks,
 * and a section that mounts during a pass watches it; the reasons are the same
 * as for NEW EPISODES (`lib/new-episodes-check.ts`).
 */

export type NewMusicPhase = 'idle' | 'checking' | 'done';
type Progress = { done: number; total: number };
type Values = {
  record: NewMusicRecord;
  phase: NewMusicPhase;
  rows: NewMusicRow[];
  uncovered: number;
  deferred: number;
  progress: Progress;
  saved: boolean;
};
/** What a section hands the pass: one setter per piece of its state. */
export type NewMusicCheckSink = {
  setRecord: (v: NewMusicRecord) => void;
  setPhase: (v: NewMusicPhase) => void;
  setRows: (v: NewMusicRow[]) => void;
  setUncovered: (v: number) => void;
  setDeferred: (v: number) => void;
  setProgress: (v: Progress) => void;
  setSaved: (v: boolean) => void;
};
const SINK_OF: { [K in keyof Values]: keyof NewMusicCheckSink } = {
  record: 'setRecord', phase: 'setPhase', rows: 'setRows', uncovered: 'setUncovered',
  deferred: 'setDeferred', progress: 'setProgress', saved: 'setSaved',
};

/** A pass runs at most this often. Publisher feeds change far more slowly than
 *  shows publish, and a pass is the costliest read on this page. */
export const CHECK_MIN_MS = 60 * 60 * 1000;
/**
 * Artists one pass asks about. Each is a request against `/api/publisher`'s 30
 * a minute per IP — shared with the playlists page — so 20 in series leaves
 * room for a reader browsing at the same moment. A larger following is covered
 * over the next passes, stalest first; nothing is lost, only later.
 */
const MAX_ARTISTS = 20;
/**
 * Longer than `<FavoritesNewEpisodes>`' settle window (1.2 s), so its pass
 * starts first: both hit `/api/new-episodes`, and a reader opening the page
 * should see the episodes answer first. Restarted by each change to the ask
 * set, so a cold hydration produces one pass over the settled library.
 */
export const SETTLE_MS = 2500;

/** Only the fields the row renders and opens with. `storage.newMusic` keeps the
 *  same whitelist, so a full `Podcast` never reaches the key either way. */
function pickAlbum(p: NewMusicAlbum): NewMusicAlbum {
  const a: NewMusicAlbum = { id: p.id > 0 ? p.id : 0, title: p.title };
  if (p.podcastGuid) a.podcastGuid = p.podcastGuid;
  if (p.url) a.url = p.url;
  if (p.author) a.author = p.author;
  if (p.image) a.image = p.image;
  if (p.artwork) a.artwork = p.artwork;
  if (p.medium) a.medium = p.medium;
  if (p.episodeCount) a.episodeCount = p.episodeCount;
  return a;
}

/** Keyed by account, as in `<FavoritesNewEpisodes>`: a boolean left true by
 *  account A's pass refused account B's first check after a switch. */
const running = new Set<string>();
/** The sections on screen, by account (`npub ?? ':guest'`). */
const sinks = new Map<string, Set<NewMusicCheckSink>>();
/** What the running pass has painted so far, by account: replayed to a section
 *  that starts watching mid-pass. Dropped when the pass settles. */
const live = new Map<string, Partial<Values>>();

function send<K extends keyof Values>(key: string, k: K, v: Values[K]): void {
  const snap = live.get(key);
  if (snap) snap[k] = v;
  for (const s of sinks.get(key) ?? []) (s[SINK_OF[k]] as (x: Values[K]) => void)(v);
}

function outlet(key: string) {
  const to = <K extends keyof Values>(k: K) => (v: Values[K]) => send(key, k, v);
  return {
    setRecord: to('record'), setPhase: to('phase'), setRows: to('rows'), setUncovered: to('uncovered'),
    setDeferred: to('deferred'), setProgress: to('progress'), setSaved: to('saved'),
    /** `setProgress((p) => ({ done: p.done + n, total: p.total }))`, as the
     *  section wrote it, against what the pass has sent. */
    addProgress: (n: number) => {
      const p = live.get(key)?.progress ?? { done: 0, total: 0 };
      send(key, 'progress', { done: p.done + n, total: p.total });
    },
  };
}

/**
 * A section's mount: paint `npub`'s passes into `sink` until the returned
 * function runs. A pass already running is replayed into it at once.
 */
export function watchNewMusicCheck(npub: string | null, sink: NewMusicCheckSink): () => void {
  const key = npub ?? ':guest';
  let set = sinks.get(key);
  if (!set) sinks.set(key, (set = new Set()));
  set.add(sink);
  const snap = live.get(key);
  if (snap) {
    for (const k of Object.keys(snap) as (keyof Values)[]) {
      (sink[SINK_OF[k]] as (x: unknown) => void)(snap[k]);
    }
  }
  return () => {
    set.delete(sink);
    if (!set.size) sinks.delete(key);
  };
}

/**
 * Run the pass for `npub` (null = signed out, `:guest`). `force` skips the
 * throttle (`CHECK_MIN_MS`). A second call while a pass for the same account
 * runs returns at once: the caller's section is already watching it.
 */
export async function runNewMusicCheck(npub: string | null, force: boolean): Promise<void> {
    const runKey = npub ?? ':guest';
    if (running.has(runKey)) return;
    const out = outlet(runKey);

    const favs = useApp.getState().favorites;
    const pubs = newMusicArtists(favoriteArtists(favs), storage.artistFollows.get(npub));
    // PRUNED FIRST, so an unfavorited artist's rows leave at the next visit
    // even when the throttle stops the pass from asking anything.
    const stored = pruneNewMusic(storage.newMusic.get(npub), pubs.map((f) => f.podcastGuid));
    const byGuid = new Map(pubs.map((f) => [f.podcastGuid, f]));
    const askable = pubs.filter((f) => !!f.url && /^https?:\/\//i.test(f.url));
    const noAddress = pubs.length - askable.length;
    const asked = stalestFirst(askable.map((f) => f.podcastGuid), stored.checked)
      .slice(0, MAX_ARTISTS)
      .map((g) => byGuid.get(g)!);
    out.setDeferred(askable.length - asked.length);

    if (!force && Date.now() - stored.checkedAt < CHECK_MIN_MS) {
      // Inside the throttle: repaint the stored list and the stored outcome.
      out.setRecord(stored);
      out.setRows(stored.rows);
      out.setUncovered(stored.uncovered ?? 0);
      out.setPhase('done');
      return;
    }
    if (!asked.length) {
      out.setUncovered(noAddress);
      out.setPhase('done');
      return;
    }

    running.add(runKey);
    // What a section that opens mid-pass is painted with first.
    live.set(runKey, { deferred: askable.length - asked.length });
    out.setPhase('checking');
    out.setProgress({ done: 0, total: asked.length });
    const now = Date.now();
    const seen = { ...stored.seen };
    const checked = { ...stored.checked };
    const plans: { pub: NewMusicArtist; plan: PublisherPlan }[] = [];
    // The name and the picture each feed states, and its albums for a cover.
    const faces: { guid: string; face: ArtistFace; albums: NewMusicAlbum[] }[] = [];
    const makers = new Set(stored.makers ?? []);
    let failed = 0;

    try {
      for (const pub of asked) {
        // null is "could not read" — a failed request, an unreadable feed, or
        // none of its albums resolving. Its `seen` stays as it was, so nothing
        // it lists is skipped over, and it counts as not checked.
        const c = await loadCollection(pub.url!);
        if (c) {
          checked[pub.podcastGuid] = Date.now();
          const { albums, maker } = splitListing(c.feeds, isPlaylistMedium);
          if (maker) {
            // A playlist maker: nothing it lists is an album, so it keeps no
            // `seen`. If it lists albums one day, that is a first look.
            makers.add(pub.podcastGuid);
            delete seen[pub.podcastGuid];
          } else {
            makers.delete(pub.podcastGuid);
            const plan = planPublisher(stored.seen[pub.podcastGuid], albums);
            seen[pub.podcastGuid] = plan.nextSeen;
            plans.push({ pub, plan });
            const face: ArtistFace = { at: Date.now() };
            if (c.title) face.title = c.title;
            if (c.image) face.image = c.image;
            faces.push({ guid: pub.podcastGuid, face, albums });
          }
        } else {
          failed += 1;
        }
        out.addProgress(1);
      }

      /**
       * THE DATES, for the candidates Podcast Index holds: each album's newest
       * track, one PI call per album through the route's `latest=1` branch, in
       * series, `NEW_EPISODES_LATEST_MAX_FEEDS` a request. A later look with a
       * failed request still shows a new album, undated — the safe direction.
       */
      const ids = [...new Set(plans.flatMap(({ plan }) => plan.candidates.map((a) => a.id)).filter((id) => id > 0))];
      const dates: Record<number, number> = {};
      const undated = new Set<number>();
      for (let i = 0; i < ids.length; i += NEW_EPISODES_LATEST_MAX_FEEDS) {
        const chunk = ids.slice(i, i + NEW_EPISODES_LATEST_MAX_FEEDS);
        try {
          const res = await fetch(`/api/new-episodes?latest=1&feeds=${chunk.join(',')}`);
          if (!res.ok) throw new Error(String(res.status));
          const data = (await readCappedJson(res)) as { episodes?: unknown };
          const episodes = Array.isArray(data.episodes) ? data.episodes : [];
          for (const e of episodes as { feedId?: unknown; datePublished?: unknown }[]) {
            if (typeof e?.feedId !== 'number' || typeof e.datePublished !== 'number') continue;
            dates[e.feedId] = Math.max(dates[e.feedId] ?? 0, e.datePublished);
          }
        } catch {
          for (const id of chunk) undated.add(id);
        }
      }

      /**
       * A FIRST LOOK WHOSE DATES DID NOT COME BACK IS NOT A FIRST LOOK YET.
       * Writing its seen list would mark the whole catalogue seen with no
       * "latest" named, so the artist's newest album could never show — on a
       * 429 from Podcast Index, which is ordinary (measured 2026-11-15 on
       * Nate Johnivan's Wavlake feed). So that artist keeps no seen list and no
       * check time, counts as "could not check", and the next pass looks again.
       */
      const notYet = new Set(
        plans
          .filter(({ plan }) => plan.first && plan.candidates.some((a) => undated.has(a.id)))
          .map(({ pub }) => pub.podcastGuid),
      );
      for (const g of notYet) {
        delete seen[g];
        if (stored.checked[g] !== undefined) checked[g] = stored.checked[g];
        else delete checked[g];
        failed += 1;
      }

      const favoriteKeys = new Set(Object.values(favs).flatMap((f) => albumKeys(f)));
      const nowSec = Math.floor(Date.now() / 1000);
      const fresh: NewMusicRow[] = plans.filter(({ pub }) => !notYet.has(pub.podcastGuid)).flatMap(({ pub, plan }) =>
        selectNewMusic({ first: plan.first, candidates: plan.candidates, dates, nowSec, favoriteKeys }).map((r) => {
          const row: NewMusicRow = { album: pickAlbum(r.album), publisherGuid: pub.podcastGuid, foundAt: now };
          if (pub.title) row.publisherTitle = pub.title;
          if (r.date !== undefined) row.date = r.date;
          return row;
        }),
      );

      // Read the disk AGAIN for what the reader removed while the pass ran: ✕
      // and CLEAR write their keys straight to disk, and the rows this pass
      // started from would otherwise bring them back.
      const latest = storage.newMusic.get(npub);
      const dismissedKeys = new Set([...(stored.dismissed ?? []), ...(latest.dismissed ?? [])]);
      const keptRows = stored.rows.filter(
        (r) => !makers.has(r.publisherGuid) && latest.rows.some((l) => rowKey(l) === rowKey(r)),
      );
      const next: NewMusicRecord = {
        checkedAt: now,
        seen,
        checked,
        rows: mergeNewMusicRows(withTrackCounts(keptRows, faces.flatMap((f) => f.albums)), fresh, dismissedKeys),
        dismissed: latest.dismissed ?? stored.dismissed,
        uncovered: failed + noAddress,
        makers: [...makers],
      };
      const ok = storage.newMusic.set(npub, next);
      const had = storage.artistFaces.get(npub);
      storage.artistFaces.put(npub, Object.fromEntries(faces.map(({ guid, face, albums }) => {
        const rows = next.rows.filter((r) => r.publisherGuid === guid);
        const cover = coverForArtist(albums, dates, rows);
        // A pass that dated nothing knows only the feed's own order: it does not
        // replace the newest album's cover from a pass that knew.
        const knows = rows.length > 0 || albums.some((a) => dates[a.id]);
        return [guid, cover && (knows || !had[guid.toLowerCase()]?.cover) ? { ...face, cover } : face];
      })));
      out.setSaved(ok);
      out.setRecord(next);
      out.setRows(next.rows);
      out.setUncovered(next.uncovered ?? 0);
    } finally {
      running.delete(runKey);
      live.delete(runKey);
      out.setPhase('done');
    }
}

/** Artists `fillArtistFaces` asks about in one page session. */
const MAX_FACES = 10;
/** Asked already in this page session, whatever the answer was. */
const faceAsked = new Set<string>();
let filling = false;

/**
 * The pictures of artists this device has NEVER had an answer for: a follow
 * made before pictures were kept, while the hourly throttle holds the check
 * pass that would bring them. `/api/publisher?face=1` reads one feed and asks
 * Podcast Index nothing.
 *
 * **Never one request per artist at each open.** An artist with any stored
 * answer is not asked, a feed that did not answer is stored as asked (`at` and
 * nothing else; the next check pass asks it anyway), at most `MAX_FACES` go out
 * in a page session, and they go one at a time. Nothing while a pass runs: it
 * reads the same feeds.
 */
export async function fillArtistFaces(npub: string | null, artists: readonly NewMusicArtist[]): Promise<void> {
  if (filling || running.has(npub ?? ':guest')) return;
  filling = true;
  try {
    for (const a of artists) {
      if (faceAsked.size >= MAX_FACES) return;
      const key = a.podcastGuid.toLowerCase();
      if (!a.url || !/^https?:\/\//i.test(a.url) || faceAsked.has(key) || storage.artistFaces.get(npub)[key]) continue;
      faceAsked.add(key);
      const face: ArtistFace = { at: Date.now() };
      try {
        const res = await fetch(`/api/publisher?face=1&feedUrl=${encodeURIComponent(a.url)}`);
        // Our own limit: not an answer about this artist, so nothing is kept.
        if (res.status === 429) return;
        if (res.ok) {
          const d = (await readCappedJson(res)) as { title?: unknown; image?: unknown };
          if (typeof d.title === 'string') face.title = d.title;
          if (typeof d.image === 'string') face.image = d.image;
        }
      } catch {
        // No connection is not an answer about the feed either.
        return;
      }
      storage.artistFaces.put(npub, { [key]: face });
    }
  } finally {
    filling = false;
  }
}
