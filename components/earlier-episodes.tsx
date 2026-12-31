'use client';

// EARLIER, the second list on Podcasts › Following (Chad, 2026-12-25: "we have
// the new stuff shown but then we have a reverse chronological list of your past
// episodes"). The last 90 days of the shows the reader follows, newest first,
// also what they cleared, queued or played. An episode stands in ONE of the two
// lists (`paintedEarlierRows`). Drawn as Music › Following draws its rows.
//
// - No ✕ and no CLEAR: age empties it.
// - It moves no mark and no badge: `bmb:newmarks` is only read here.
// - Every press goes through the FEED's own episode (`useCoverPlay().track`,
//   `loadEpisodeFromFeed`), as in NEW EPISODES: these rows name no payee.
// - "Nothing" is said only when every followed show answered.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { loadEpisodeFromFeed } from '@/lib/podcast-meta';
import { EARLIER_CAP, EARLIER_PER_SHOW, epKey, paintedEarlierRows } from '@/lib/util';
import { fmtDuration } from '@/lib/format';
import { savedSide } from '@/lib/tabs';
import { useOnline } from '@/lib/use-online';
import { filterFinds } from '@/lib/text-filter';
import { ListSearch, SEARCH_ROOM } from './filter-box';
import { earlierProgress, fillEarlier, followedShows, readEarlier, showOfRow, subscribeEarlier } from '@/lib/earlier-episodes';
import type { EarlierRow, Episode, FavoritePodcast, NewEpisodeMarks, Podcast } from '@/lib/types';
import { PodcastRow, PODCAST_ROWS } from './lists';
import { DateGroupHeading, ShowMore, useRevealed } from './lists/grouping';
import { PlayedMark } from './lists/played-mark';
import { ResumeLeft } from './lists/resume-left';
import { useCoverPlay } from './lists/use-album-cover-play';
import { DateAndAge } from './following-page';
import { DownloadButton } from './download-button';
import { NoteQueueButton } from './note-queue-button';

/** Rows shown, by account, so Back from an episode finds the list as long as it was. */
const shownBefore = new Map<string, number>();
const showsWord = (n: number) => (n === 1 ? 'show' : 'shows');

export function EarlierEpisodes({ npub, newRows, record, ready, onOpen }: {
  npub: string | null;
  /** The rows NEW EPISODES shows. */
  newRows: readonly Episode[];
  record: NewEpisodeMarks;
  /** The library is read and the check has ended: the fill may ask. */
  ready: boolean;
  onOpen?: (e: Episode) => void;
}) {
  const favorites = useApp((s) => s.favorites);
  const online = useOnline();
  const cover = useCoverPlay();
  const [stored, setStored] = useState(() => readEarlier(npub));
  const [filling, setFilling] = useState(() => earlierProgress(npub));
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const read = () => { setStored(readEarlier(npub)); setFilling(earlierProgress(npub)); };
    read();
    return subscribeEarlier(read);
  }, [npub]);

  const followed = useMemo(() => followedShows(favorites), [favorites]);
  const followedKey = [...followed.keys()].sort((a, b) => a - b).join(',');
  const idle = !filling;
  useEffect(() => {
    // Again when a fill ends: a show followed meanwhile was not in it. It asks
    // nothing when every show has an answer or a fresh failure.
    if (ready && online && idle && followedKey) void fillEarlier(npub);
  }, [ready, online, idle, followedKey, npub]);

  const rows = useMemo(() => paintedEarlierRows(
    stored.rows,
    new Set(newRows.map((e) => epKey(e))),
    new Set(record.dismissed ?? []),
    record.marks,
    new Map([...followed].map(([id, f]) => [id, f.podcastGuid])),
    now.getTime(),
  ), [stored.rows, newRows, record, followed, now]);

  // All rows, not only the ones shown. NEW EPISODES above has its own few rows and stays as it is.
  const [words, setWords] = useState('');
  const keepSearch = useRef<() => void>(() => {});
  const found = useMemo(
    () => (words ? rows.filter((r) => filterFinds(words, r.title, showLine((followed.get(r.feedId) ?? showOfRow(r))?.title, r, favorites))) : rows),
    [rows, words, followed, favorites],
  );
  // Two counts, so that the list is as long as it was when the words go.
  const whole = useRevealed(rows, undefined, shownBefore.get(npub ?? ':guest'));
  const hits = useRevealed(found, words);
  const { visible, remaining, more } = words ? hits : whole;
  const { shown } = whole;
  useEffect(() => { shownBefore.set(npub ?? ':guest', shown); }, [npub, shown]);

  const unanswered = [...followed.keys()].filter((id) => !stored.filled[id]);
  /** Some show has more than this list keeps. */
  const limited = useMemo(() => {
    const n = new Map<number, number>();
    for (const r of stored.rows) n.set(r.feedId, (n.get(r.feedId) ?? 0) + 1);
    return stored.rows.length >= EARLIER_CAP || [...n.values()].some((x) => x >= EARLIER_PER_SHOW);
  }, [stored.rows]);
  const missed = unanswered.filter((id) => stored.missed[id]).length;
  const waiting = unanswered.length > missed;
  /** A show Podcast Index has not named yet was not asked, so nothing is claimed for it. */
  const unresolved = Object.values(favorites).some((f) => !(f.id > 0) && savedSide(f.medium) !== 'music');
  const again = useCallback(() => void fillEarlier(npub, true), [npub]);

  return (
    <section data-earlier className={`mt-6 ${words ? SEARCH_ROOM : ''}`}>
      <DateGroupHeading label="earlier, up to 90 days" />
      <ListSearch
        path="earlier"
        total={rows.length}
        what="episodes"
        label="Search earlier episodes"
        finds="Finds an episode or a show."
        words={words}
        onWords={setWords}
        keepRef={keepSearch}
        found={found.length}
        // Never "nothing" while a followed show has not answered. The lines below say why, with "Try again".
        loading={!unanswered.length && !filling ? undefined
          : `${online && (filling || (waiting && !ready)) ? 'Still loading' : 'Some of your shows did not answer yet'}, ${rows.length} episodes searched.`}
      />
      {found.length > 0 && (
        // The row's two buttons are the `<li>`'s own items (see `footer` below).
        // The text keeps 7rem: at 200 % text it takes a line of its own, where
        // two buttons beside it left one letter of the title.
        <ul className={`${PODCAST_ROWS} [&>li]:items-center max-sm:[&>li]:gap-2 [&>li>div:empty]:hidden [&>li>button.flex-1]:min-w-[7rem] [&>li>button.w-9]:my-1`}>
          {visible.map((r) => (
            <Row key={`${r.feedId}|${epKey(r)}`} row={r} show={(followed.get(r.feedId) ?? showOfRow(r))!} from={showLine(undefined, r, favorites)} now={now} cover={cover} onOpen={onOpen && ((e) => { keepSearch.current(); onOpen(e); })} />
          ))}
        </ul>
      )}
      <ShowMore remaining={remaining} onClick={more} noun="episodes" />
      <div data-earlier-state className="mt-3 space-y-2 px-1 text-xs text-muted">
        {!online ? (
          <p role="status">
            {rows.length ? 'No connection. This list can be out of date.' : 'No connection. Earlier episodes show here when you are online again.'}
          </p>
        ) : filling || (waiting && !ready) ? (
          <p role="status">
            Getting the earlier episodes of your shows{filling && filling.total > 40 ? ` (${filling.done} of ${filling.total})` : ''}…
          </p>
        ) : (
          <>
            {missed > 0 && (
              <p role="status">
                Could not get the earlier episodes of {missed < followed.size ? `${missed} of your ${followed.size} shows` : 'your shows'}.{' '}
                <button type="button" onClick={again} className="btn-inline hit-44 min-h-6">Try again</button>
              </p>
            )}
            {waiting && (
              <p>
                {unanswered.length - missed} more {showsWord(unanswered.length - missed)} to get.{' '}
                <button type="button" onClick={again} className="btn-inline hit-44 min-h-6">Get the rest</button>
              </p>
            )}
            {!rows.length && !unanswered.length && (
              <p data-earlier-none>{newRows.length ? 'No other episodes' : 'No episodes'} from {unresolved ? 'the shows checked' : 'your shows'} in the last 90 days.</p>
            )}
          </>
        )}
        {limited && !remaining && <p>This list has the newest episodes of each show. A show’s own page has all of them.</p>}
      </div>
    </section>
  );
}

/**
 * `Dec 23 · 2 days · 50:00 · ✓ PLAYED`, in both lists of the page. Two lines on
 * a phone, so that nothing is cut. "1 h 23 min left" is wider than the text at
 * 320px, so it may break there; it ran under the buttons.
 */
export function EpisodeWhen({ episode, show, now }: { episode: Episode; show?: FavoritePodcast; now: Date }) {
  return (
    <span className="flex min-w-0 flex-col sm:flex-row sm:flex-wrap sm:gap-x-1">
      {episode.datePublished ? <DateAndAge sec={episode.datePublished} now={now} /> : null}
      <span className="flex min-w-0 flex-wrap gap-x-1 max-[359px]:[&>span]:whitespace-normal">
        {episode.duration ? (
          <span className="whitespace-nowrap">
            {episode.datePublished ? <span className="max-sm:hidden">· </span> : null}{fmtDuration(episode.duration)}
          </span>
        ) : null}
        {show && <ResumeLeft episode={episode} podcast={show as Podcast} />}
        {show && <PlayedMark episode={episode} podcast={show as Podcast} />}
      </span>
    </span>
  );
}

/**
 * `Badlands Media · from Baseless Conspiracies`: the show, and the followed
 * playlist that brought the row, by the name the reader's favorite has.
 */
export function showLine(
  title: string | undefined,
  row: Pick<Episode, 'viaPlaylist'>,
  favorites: Readonly<Record<string, FavoritePodcast>>,
): string | undefined {
  const list = row.viaPlaylist ? favorites[row.viaPlaylist]?.title : undefined;
  return [title, list && `from ${list}`].filter(Boolean).join(' · ') || undefined;
}

function Row({ row, show, from, now, cover, onOpen }: {
  row: EarlierRow;
  show: FavoritePodcast;
  from?: string;
  now: Date;
  cover: ReturnType<typeof useCoverPlay>;
  onOpen?: (e: Episode) => void;
}) {
  const episode = useMemo<Episode>(() => ({
    ...row, podcastGuid: show.podcastGuid, feedTitle: show.title, feedImage: show.image ?? show.artwork,
  }), [row, show]);
  const { guid } = row;
  const load = () => loadEpisodeFromFeed(row.feedId, guid!);
  return (
    <PodcastRow
      podcast={{
        id: row.feedId, podcastGuid: show.podcastGuid, title: row.title, author: show.title,
        image: row.image, artwork: show.image ?? show.artwork,
      }}
      selected={false}
      onSelect={() => onOpen?.(episode)}
      showV4VStamp={false}
      detail={(
        <>
          {/* A line of its own: the show's line is cut at one, and on a phone
              that left "from K…" of the name that explains the row. */}
          {from && <span className="line-clamp-2 whitespace-normal break-words">{from}</span>}
          <EpisodeWhen episode={episode} show={show} now={now} />
        </>
      )}
      coverPlay={cover.track(episode, 'episode') ?? undefined}
      // Not the show's ♡: it is lit on every row here, and a press by mistake
      // would unfollow the show.
      heart={<></>}
      // In `footer`, so they are the row's own flex items: a download error then
      // takes a full line under the row (`<DownloadButton size="icon">`).
      footer={guid ? (
        <>
          <NoteQueueButton
            episode={episode}
            compact
            onQueue={async () => {
              const loaded = await load();
              if (!loaded?.episode) return false;
              return useApp.getState().enqueueEpisode(loaded.episode, loaded.podcast);
            }}
          />
          <DownloadButton
            episode={episode}
            size="icon"
            resolve={async () => {
              const loaded = await load();
              return loaded?.episode ? { episode: loaded.episode, podcast: loaded.podcast } : null;
            }}
          />
        </>
      ) : undefined}
    />
  );
}
