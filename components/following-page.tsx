'use client';

// Music › Following (`/music/for-you`): layout A, "strip + list" (Chad,
// 2026-12-25, over two others). His words on the page before it: "This page
// could use a redesign for artists follow".
//
// - A ROW OF ARTIST PICTURES, new ones first with a NEW tag, and ALL N to the
//   page with every artist (`/music/artists`). A picture opens the artist's
//   page (`/music/artist`).
// - ONE LIST under it, drawn as Music › New draws its rows (`<PodcastRow>`: the
//   cover plays, the row opens): the new albums of followed artists AND the new
//   tracks of saved albums, newest first, in two groups: new since the last
//   visit, then earlier. They were two folding sections with a ✕ on each row
//   and a CLEAR under each.
// - NO CLEAR AND NO ✕. A row moves to "earlier" after the visit that showed it
//   and leaves 90 days after its date (`inNewWindow`). What was removed with ✕
//   or CLEAR before this page stays removed: `dismissed` is still read.
// - Nothing empty is drawn, and "Checked at …" says how old the answer is.
//
// The two CHECKS did not change: `runNewMusicCheck` (albums, hourly) and
// `runNewEpisodesCheck` (tracks, one record and one pass with Podcasts), on
// their own clocks, throttles and settle windows. This page only watches them.
// The rules about what may be claimed while a read runs are in the table of
// components/new-lists.tsx.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { clearShowSelection, useApp } from '@/lib/store';
import { readCappedJson } from '@/lib/capped-body';
import { storage } from '@/lib/storage';
import { demuAge, demuDateLabel, demuOrderSec, type DemuAlbum } from '@/lib/demu';
import { epKey, fnvHash, isMusicMedium } from '@/lib/util';
import { newEpisodesAskableOn, splitNewEpisodeRows } from '@/lib/tabs';
import {
  artistStrip, favoriteArtists, inNewWindow, newMusicArtists, paintedNewMusicRows, rowKey, rowTime,
  type NewMusicAlbum, type NewMusicRow,
} from '@/lib/new-music';
import {
  fillArtistFaces, runNewMusicCheck, SETTLE_MS, watchNewMusicCheck,
} from '@/lib/new-music-check';
import {
  runNewEpisodesCheck, SETTLE_MS as EPISODES_SETTLE_MS, watchNewEpisodesCheck,
} from '@/lib/new-episodes-check';
import { visitSeen, touchVisit } from '@/lib/visit-seen';
import { useFollowedArtists, useNewMusicRecord, type FollowedArtist } from '@/lib/use-followed-artists';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { ARTISTS_PATH, ARTIST_PATH, artistHref, usePageStep } from '@/lib/page-step';
import { rememberListPlace } from '@/lib/list-place';
import { useListHandoff, type ShowOrigin } from '@/lib/use-list-handoff';
import { useOnline } from '@/lib/use-online';
import type { Episode, FavoritePodcast, NewEpisodeMarks, Podcast } from '@/lib/types';
import { FavEpisodeHeart, PodcastRow, PODCAST_ROWS } from './lists';
import { DateGroupHeading } from './lists/grouping';
import { PlayedMark } from './lists/played-mark';
import { useCoverPlay } from './lists/use-album-cover-play';
import { PodcastCover } from './podcast-cover';

export const FOLLOWING_ORIGIN: ShowOrigin = { path: '/music/for-you', label: 'following' };

/** Artists that fit one row on a phone without a scroll. */
const ONE_ROW = 5;

/**
 * An album as the show page needs it. One Podcast Index does not hold yet is
 * stored with id 0 and opens by its feed address, which `<HomePage>` does only
 * for a record marked `isPreview` and `<EpisodeList>` only with a non-zero id,
 * so it gets the id the RSS reader gives a preview feed
 * (`previewPodcastFromChannel` in lib/pi.ts).
 */
export function albumAsPodcast(a: NewMusicAlbum): Podcast {
  if (a.id > 0) return { ...a };
  return { ...a, id: -fnvHash(a.url ?? a.podcastGuid ?? a.title), isPreview: true };
}

export const trackLabel = (n: number | undefined) => (!n ? null : n === 1 ? 'single' : `${n} tracks`);

/**
 * `Dec 15 · 10 days`, the age in the accent, as Music › New writes it. It wraps
 * between its parts: `<PodcastRow>` keeps the line whole, and with a word
 * `before` the date it ran under the ♡ at 320px.
 */
export function DateAndAge({ sec, now, before }: { sec: number; now: Date; before?: string }) {
  return (
    <span className="min-w-0 whitespace-normal">
      {before}
      <span className="whitespace-nowrap">{demuDateLabel(sec, now)}</span>{' '}
      <span className="whitespace-nowrap text-bolt">· {demuAge(sec, now)}</span>
    </span>
  );
}

type Item =
  | { kind: 'album'; key: string; sec: number; row: NewMusicRow }
  | { kind: 'track'; key: string; sec: number; episode: Episode; album: FavoritePodcast | undefined };

/** `12:08 AM` today, `Dec 23, 12:08 AM` on another day. */
function clock(ms: number, now: Date): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString()
    ? time
    : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The visit's baseline (`visitSeen`), renewed when the app comes back after the gap. */
function useVisit(npub: string | null) {
  const key = npub ?? ':guest';
  const read = useCallback(() => visitSeen(key, () => storage.newSeen.get(npub), Date.now()), [key, npub]);
  // In the first render, before `useNewCounts` marks the rows (it does that in
  // an effect). Client only: the caller mounts after hydration.
  const [seen, setSeen] = useState(read);
  useEffect(() => {
    setSeen(read());
    const on = () => {
      if (document.visibilityState === 'visible') setSeen(read());
      else touchVisit(key, Date.now());
    };
    document.addEventListener('visibilitychange', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
      touchVisit(key, Date.now());
    };
  }, [read, key]);
  return useMemo(() => ({ albums: new Set(seen.music), tracks: new Set(seen.episodes) }), [seen]);
}

/** Both checks, watched and started as the two sections did. */
function useChecks(npub: string | null, online: boolean) {
  const favorites = useApp((s) => s.favorites);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const follows = useArtistFollows(npub);
  const [albumsBusy, setAlbumsBusy] = useState(false);
  const [tracksPhase, setTracksPhase] = useState<'idle' | 'checking' | 'done' | 'failed'>('idle');
  const [artistsMissed, setArtistsMissed] = useState(0);
  const [artistsLeft, setArtistsLeft] = useState(0);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [showsMissed, setShowsMissed] = useState(0);
  const [showsLeft, setShowsLeft] = useState(0);
  const [saved, setSaved] = useState({ albums: true, tracks: true });
  const [marks, setMarks] = useState<NewEpisodeMarks>(() => storage.newEpisodeMarks.get(npub));
  const [ran, setRan] = useState(false);

  useEffect(() => {
    const read = () => setMarks(storage.newEpisodeMarks.get(npub));
    read();
    return storage.newEpisodeMarks.subscribe(read);
  }, [npub]);

  useEffect(() => {
    setArtistsMissed(storage.newMusic.get(npub).uncovered ?? 0);
    const nothing = () => {};
    const offAlbums = watchNewMusicCheck(npub, {
      // The rows come from the record on disk (`useNewMusicRecord`).
      setRecord: nothing, setRows: nothing, setProgress,
      setPhase: (p) => { setAlbumsBusy(p === 'checking'); if (p === 'done') setRan(true); },
      setUncovered: setArtistsMissed,
      setDeferred: setArtistsLeft,
      setSaved: (ok) => setSaved((s) => ({ ...s, albums: ok })),
    });
    const offTracks = watchNewEpisodesCheck(npub, {
      // Rows painted while a pass still runs, before they are on disk.
      setRows: (rows) => setMarks((m) => ({ ...m, rows })),
      setRecord: setMarks, setChecked: nothing, setProgress: nothing,
      setPhase: setTracksPhase, setUncovered: setShowsMissed, setDeferred: setShowsLeft,
      setMarksSaved: (ok) => setSaved((s) => ({ ...s, tracks: ok })),
    });
    return () => { offAlbums(); offTracks(); };
  }, [npub]);

  // A stable key over what each check asks about, never the `favorites` object:
  // the store replaces it on every heart. Signed in, the library is not settled
  // until the relay read lands, and a pass over the cached half would spend the
  // throttle the full one needs.
  const artists = useMemo(() => newMusicArtists(favoriteArtists(favorites), follows), [favorites, follows]);
  const artistKey = artists.map((a) => `${a.podcastGuid}|${a.url ?? ''}`).sort().join(',');
  const showKey = useMemo(
    () => Object.values(favorites).filter((f) => f.id > 0).map((f) => f.id).sort((a, b) => a - b).join(','),
    [favorites],
  );
  const hydrating = !!npub && (favoritesSync === 'idle' || favoritesSync === 'loading');
  const tracksToAsk = newEpisodesAskableOn(favorites, 'music');

  useEffect(() => {
    if (!artistKey || hydrating || !online) return;
    const t = setTimeout(() => {
      void runNewMusicCheck(npub, false).then(() => {
        const { identity, favorites: latest } = useApp.getState();
        // The store may hold another account by now.
        if ((identity?.npub ?? null) !== npub) return;
        void fillArtistFaces(npub, newMusicArtists(favoriteArtists(latest), storage.artistFollows.get(npub)));
      });
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [artistKey, hydrating, online, npub]);
  useEffect(() => {
    if (!showKey || !tracksToAsk || hydrating || !online) return;
    const t = setTimeout(() => void runNewEpisodesCheck(npub, false), EPISODES_SETTLE_MS);
    return () => clearTimeout(t);
  }, [showKey, tracksToAsk, hydrating, online, npub]);

  const again = useCallback(() => {
    if (tracksToAsk) void runNewEpisodesCheck(npub, true);
    if (artistKey) void runNewMusicCheck(npub, true);
  }, [npub, tracksToAsk, artistKey]);

  return {
    marks, again, tracksToAsk, progress,
    // Each count only while there is somebody to ask: the stored one outlives
    // the last unfollow, and "Try again" could then never clear its line.
    artistsLeft: artistKey ? artistsLeft : 0, artistsMissed: artistKey ? artistsMissed : 0,
    showsMissed: tracksToAsk ? showsMissed : 0, showsLeft: tracksToAsk ? showsLeft : 0,
    busy: albumsBusy || (tracksToAsk && tracksPhase === 'checking'),
    tracksFailed: tracksToAsk && tracksPhase === 'failed',
    saved: saved.albums && saved.tracks,
    albumsRan: ran, tracksRan: tracksPhase === 'done',
  };
}

/** The page's body where the reader follows an artist or saved an album. */
export function FollowingList({ npub }: { npub: string | null }) {
  const favorites = useApp((s) => s.favorites);
  const artists = useFollowedArtists(npub);
  const record = useNewMusicRecord(npub);
  const online = useOnline();
  const checks = useChecks(npub, online);
  const seen = useVisit(npub);
  // One for both groups: a press in one must cancel a press still loading in the other.
  const cover = useCoverPlay();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  const { fresh, earlier, freshAt } = useMemo(() => {
    const items: Item[] = [];
    if (record) {
      const all = newMusicArtists(favoriteArtists(favorites), storage.artistFollows.get(npub));
      for (const row of paintedNewMusicRows(record, all, now.getTime())) {
        items.push({ kind: 'album', key: rowKey(row), sec: rowTime(row), row });
      }
    }
    if (checks.tracksToAsk) {
      const gone = new Set(checks.marks.dismissed ?? []);
      const byId = new Map(Object.values(favorites).filter((f) => f.id > 0).map((f) => [f.id, f]));
      for (const e of splitNewEpisodeRows(checks.marks.rows ?? [], favorites).music) {
        const key = epKey(e);
        if (gone.has(key) || !inNewWindow(e.datePublished, now.getTime())) continue;
        items.push({ kind: 'track', key, sec: e.datePublished ?? 0, episode: e, album: byId.get(e.feedId ?? 0) });
      }
    }
    items.sort((a, b) => b.sec - a.sec);
    const isNew = (i: Item) => !(i.kind === 'album' ? seen.albums : seen.tracks).has(i.key);
    const at = new Map<string, number>();
    for (const i of items) {
      if (i.kind === 'album' && isNew(i) && !at.has(i.row.publisherGuid)) at.set(i.row.publisherGuid, i.sec);
    }
    return { fresh: items.filter(isNew), earlier: items.filter((i) => !isNew(i)), freshAt: at };
    // `artists` stands for the follows read from disk above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, checks.marks, checks.tracksToAsk, favorites, artists, seen, now, npub]);

  const strip = useMemo(() => artistStrip(artists, freshAt), [artists, freshAt]);
  const rows = fresh.length + earlier.length;
  // "Nothing new" is a claim, so each check that applies must have earned it: it
  // answered, for everything it asked. Offline, the last answer on disk speaks.
  // A failed pass stamps `checkedAt` too, so the time alone proves nothing.
  const albumsClear = !!record && (!strip.length
    || (record.checkedAt > 0 && !record.uncovered && !checks.artistsMissed && (checks.albumsRan || !online)));
  const tracksClear = !checks.tracksToAsk
    || (checks.marks.checkedAt > 0 && !checks.marks.failed && !checks.marks.uncovered && !checks.showsMissed
      && !checks.tracksFailed && (checks.tracksRan || !online));
  // A follow or a save made inside the check's own pause has not been asked yet,
  // and the pass that returned early does not count it. An album Podcast Index
  // has not resolved (id 0) cannot be asked about at all.
  const { marks } = checks;
  const someLeft = checks.artistsLeft + checks.showsLeft > 0
    || strip.some((a) => !record?.checked[a.podcastGuid])
    || Object.values(favorites).some((f) => isMusicMedium(f)
      && (!(f.id > 0) || (!(f.podcastGuid in marks.marks) && !(f.podcastGuid in (marks.seeded ?? {})))));

  return (
    <div data-following>
      {strip.length > 0 && <ArtistStrip artists={strip} />}
      {fresh.length > 0 && (
        <section data-following-group="new" className="mt-5">
          <DateGroupHeading label="new since your last visit" count={String(fresh.length)} />
          <Rows items={fresh} now={now} cover={cover} />
        </section>
      )}
      {earlier.length > 0 && (
        <section data-following-group="earlier" className="mt-5">
          <DateGroupHeading label="earlier, up to 90 days" />
          <Rows items={earlier} now={now} cover={cover} />
        </section>
      )}
      {rows === 0 && albumsClear && tracksClear && !checks.busy && (
        <p data-following-none className="mt-5 px-1 text-sm text-muted">
          {someLeft ? 'Nothing new from the ones checked.' : 'Nothing new in the last 90 days.'}
        </p>
      )}
      <CheckLines
        checks={checks} now={now} online={online}
        checkedAt={oldest(strip.length ? record?.checkedAt : undefined, checks.tracksToAsk ? checks.marks.checkedAt : undefined)}
      />
    </div>
  );
}

/** The older of the two checks: the time BOTH answers are at least as new as. */
function oldest(...at: (number | undefined)[]): number {
  const have = at.filter((n): n is number => n !== undefined);
  return have.length ? Math.min(...have) : 0;
}

/** When the list was checked, and what the check could not say. */
function CheckLines({ checks, now, online, checkedAt }: {
  checks: ReturnType<typeof useChecks>; now: Date; online: boolean; checkedAt: number;
}) {
  const press = (word: string) => (
    <button type="button" onClick={checks.again} className="btn-inline hit-44 min-h-6">{word}</button>
  );
  const { artistsMissed, artistsLeft, showsMissed, showsLeft, progress } = checks;
  const missed = [
    artistsMissed > 0 && `${artistsMissed} of your artists`,
    showsMissed > 0 && `${showsMissed} of your favorites`,
  ].filter(Boolean).join(' and ');
  const left = [
    artistsLeft > 0 && `${artistsLeft} more ${artistsLeft === 1 ? 'artist' : 'artists'}`,
    showsLeft > 0 && `${showsLeft} more ${showsLeft === 1 ? 'favorite' : 'favorites'}`,
  ].filter(Boolean).join(' and ');
  return (
    <div data-following-checked className="mt-4 space-y-2 px-1 text-xs text-muted">
      {!online ? (
        <p role="status">No connection.{checkedAt > 0 && ` This list is from ${clock(checkedAt, now)}.`}</p>
      ) : checks.busy ? (
        <p role="status">
          Checking for new music{progress.total > 1 && progress.done < progress.total ? ` (${progress.done} of ${progress.total} artists)` : ''}…
        </p>
      ) : checkedAt > 0 ? (
        <p>Checked at {clock(checkedAt, now)}. {press('Check again')}</p>
      ) : null}
      {online && !checks.busy && (
        <>
          {checks.tracksFailed && <p>Could not check for new tracks. {press('Try again')}</p>}
          {missed && <p>Could not check {missed}. {press('Try again')}</p>}
          {left && <p>{left} {artistsLeft + showsLeft === 1 ? 'has' : 'have'} not been checked yet. {press('Check the rest')}</p>}
        </>
      )}
      {!checks.saved && <p>This device could not save this list. The same music can show as new again.</p>}
    </div>
  );
}

function ArtistStrip({ artists }: { artists: (FollowedArtist & { fresh: boolean })[] }) {
  const step = usePageStep(FOLLOWING_ORIGIN, ARTIST_PATH);
  const all = usePageStep(FOLLOWING_ORIGIN, ARTISTS_PATH);
  const few = artists.length <= ONE_ROW;
  return (
    <section aria-labelledby="following-artists" data-artist-strip={artists.length}>
      <div className="flex items-center justify-between gap-3 px-1 lg:px-0">
        <h2 id="following-artists" className="font-mono text-xs uppercase tracking-widest text-muted">artists</h2>
        <a
          href={ARTISTS_PATH}
          onClick={(e) => all(e, ARTISTS_PATH)}
          aria-label={`All ${artists.length} ${artists.length === 1 ? 'artist' : 'artists'}`}
          className="hit-44 inline-flex min-h-8 items-center font-mono text-xs uppercase tracking-widest text-bolt"
        >
          all {artists.length} →
        </a>
      </div>
      {/* Five fit one phone row, so five or fewer do not scroll, except under
          360px or at a large text size (the rem minimum): there a fifth of the
          row is too narrow, and "Heartseed" broke inside the word. More scroll sideways, out to the screen's edge, so a cut
          picture says there is more. */}
      <ul
        className={few
          ? '-mx-4 grid grid-cols-[repeat(5,minmax(3.5rem,1fr))] gap-2 overflow-x-auto overscroll-x-contain px-4 pb-1 pt-1 [scrollbar-width:none] max-[359px]:flex max-[359px]:gap-3 lg:mx-0 lg:flex lg:gap-4 lg:px-0'
          : '-mx-4 flex gap-3 overflow-x-auto overscroll-x-contain px-4 pb-1 pt-1 [scrollbar-width:none] lg:mx-0 lg:gap-4 lg:px-0 lg:[scrollbar-width:thin]'}
      >
        {artists.map((a) => (
          <li key={a.podcastGuid} className={few ? 'min-w-0 max-[359px]:w-[4.5rem] max-[359px]:flex-shrink-0 lg:w-24' : 'w-[4.5rem] flex-shrink-0 lg:w-24'}>
            <ArtistLink artist={a} step={step} className="block active:opacity-70">
              <span className="relative block">
                <PodcastCover
                  image={a.image}
                  artwork={a.cover}
                  title={a.name}
                  seed={a.podcastGuid}
                  className={`aspect-square w-full border text-2xl ${a.fresh ? 'border-bolt' : 'border-bone/20'}`}
                />
                {a.fresh && (
                  <span className="absolute left-0 top-0 bg-bolt px-1 py-0.5 text-[11px] font-semibold uppercase leading-none tracking-wider text-on-bolt">new</span>
                )}
              </span>
              <span className="mt-1.5 line-clamp-2 break-words font-display text-xs leading-tight">{a.name}</span>
            </ArtistLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** An artist nothing resolved an address for has no page to open: text, not a dead link. */
export function ArtistLink({ artist, step, className, children }: {
  artist: FollowedArtist;
  step: (e: React.MouseEvent<HTMLAnchorElement>, url: string) => void;
  className: string;
  children: React.ReactNode;
}) {
  if (!artist.url) return <span className={className}>{children}</span>;
  const href = artistHref(artist.url);
  return <a href={href} onClick={(e) => step(e, href)} className={className}>{children}</a>;
}

function Rows({ items, now, cover }: { items: Item[]; now: Date; cover: ReturnType<typeof useCoverPlay> }) {
  const { openFeed, openNewEpisode } = useListHandoff(FOLLOWING_ORIGIN);
  const router = useRouter();

  function openAlbum(a: NewMusicAlbum) {
    if (a.id > 0 || a.url) { openFeed(albumAsPodcast(a)); return; }
    // Only a guid: the show page's own link looks it up.
    clearShowSelection();
    rememberListPlace();
    router.push(`/music/view?album=${encodeURIComponent(a.podcastGuid ?? '')}`);
  }

  return (
    <ul className={PODCAST_ROWS}>
      {items.map((i) => {
        if (i.kind === 'album') {
          const { album, date } = i.row;
          const p = albumAsPodcast(album);
          return (
            <PodcastRow
              key={i.key}
              podcast={{ ...p, author: p.author || i.row.publisherTitle }}
              selected={false}
              onSelect={() => openAlbum(album)}
              showV4VStamp={false}
              // An id of 0 can also mean nobody asked Podcast Index.
              piUnasked
              meta={trackLabel(album.episodeCount)}
              detail={<DateAndAge sec={i.sec} now={now} before={date ? undefined : 'found '} />}
              coverPlay={(album.id > 0 || album.url ? cover.album(p) : null) ?? undefined}
            />
          );
        }
        const { episode: e, album } = i;
        return (
          <PodcastRow
            key={i.key}
            podcast={{
              id: e.feedId ?? 0,
              podcastGuid: album?.podcastGuid,
              title: e.title,
              // Podcast Index's episode records carry no feed title here, so the
              // saved album names itself.
              author: [album?.author, e.feedTitle || album?.title].filter(Boolean).join(' · '),
              image: e.image,
              artwork: e.feedImage ?? album?.image,
            }}
            selected={false}
            onSelect={() => void openNewEpisode(e)}
            showV4VStamp={false}
            detail={(
              <span className="flex items-baseline gap-1">
                {e.datePublished ? <DateAndAge sec={e.datePublished} now={now} before="new track · " /> : 'new track'}
                {album && <PlayedMark episode={e} podcast={album as Podcast} />}
              </span>
            )}
            coverPlay={cover.track(e) ?? undefined}
            heart={album ? <FavEpisodeHeart episode={e} podcast={album as Podcast} /> : undefined}
          />
        );
      })}
    </ul>
  );
}

/**
 * Where the reader follows no artist: how to follow one, and (with nothing else
 * on the page) new albums to start with, from the list Music › New shows.
 */
export function NoArtists({ start }: { start: boolean }) {
  return (
    <>
      <div className="card p-5" data-no-artists>
        <p className="font-display text-xl">You follow no artists yet.</p>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Open an album and press{' '}
          <span className="inline-flex items-center gap-1 border border-nostr px-1.5 py-0.5 align-middle text-xs uppercase tracking-wider text-nostr">♡ artist</span>{' '}
          under the artist’s name. Each new album from that artist then shows here.
        </p>
      </div>
      {start && <StartAlbums />}
    </>
  );
}

const START_ROWS = 6;

function StartAlbums() {
  const [albums, setAlbums] = useState<DemuAlbum[]>([]);
  const { openFeed } = useListHandoff(FOLLOWING_ORIGIN);
  const cover = useCoverPlay();
  const [now] = useState(() => new Date());
  useEffect(() => {
    let gone = false;
    // A suggestion, so a failure draws nothing: the card above says what to do.
    fetch('/api/new-music')
      .then((r) => (r.ok ? readCappedJson(r) : null))
      .then((b) => {
        const d = b as { answered?: unknown; albums?: DemuAlbum[] } | null;
        if (!gone && d?.answered === true && Array.isArray(d.albums)) setAlbums(d.albums.slice(0, START_ROWS));
      })
      .catch(() => {});
    return () => { gone = true; };
  }, []);
  if (!albums.length) return null;
  return (
    <section data-start-albums aria-labelledby="start-albums" className="mt-6">
      <div className="mb-1 flex items-center justify-between gap-3 px-1">
        <h2 id="start-albums" className="font-mono text-xs uppercase tracking-widest text-muted">new albums to start with</h2>
        <Link href="/music" className="hit-44 inline-flex min-h-8 flex-shrink-0 items-center font-mono text-xs uppercase tracking-widest text-bolt">
          all new music →
        </Link>
      </div>
      <ul className={PODCAST_ROWS}>
        {albums.map((a) => {
          const p = a as unknown as Podcast;
          const sec = demuOrderSec(a, Math.floor(now.getTime() / 1000));
          return (
            <PodcastRow
              key={p.id}
              podcast={p}
              selected={false}
              onSelect={openFeed}
              showV4VStamp={false}
              meta={trackLabel(a.episodeCount)}
              detail={sec ? <DateAndAge sec={sec} now={now} /> : null}
              coverPlay={cover.album(p) ?? undefined}
            />
          );
        })}
      </ul>
    </section>
  );
}
