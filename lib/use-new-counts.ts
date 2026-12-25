'use client';

import { useEffect, useMemo, useState } from 'react';
import { storage, type NewSeen } from './storage';
import { useApp } from './store';
import { useArtistFollows } from './use-artist-follows';
import { epKey, paintedNewEpisodeKeys } from './util';
import { askableArtistGuids, favoriteArtists, inNewWindow, newMusicArtists, paintedNewMusicKeys, rowKey } from './new-music';
import { newEpisodesAskableOn, nextSeenRecord, splitNewEpisodeRows, unseenNewCount, type NewPage } from './tabs';

/**
 * What the two New pages can show for the signed-in account (`:guest` signed
 * out, the key both use): the rows waiting in new episodes (`/podcasts`), and
 * on `/music/for-you` the new albums from followed artists plus the new tracks
 * of saved albums (PR 3b: the same `bmb:newmarks` rows, split at paint time by
 * `splitNewEpisodeRows`), how many of each that page has not shown yet
 * (`unseenEpisodes` is the Podcasts tab's badge, `unseenMusic` the Music
 * tab's: albums + tracks), and whether each list has anything to ask about.
 *
 * THE ROWS ON DISK ARE THE SOURCE, never a check: the passes write them, here
 * or wherever they run — when New opens, and when the app opens or comes back
 * (`<NewCheckOnOpen>`, Chad 2026-12-05, which replaced "only when New opens").
 * Both setters notify, so ✕, CLEAR, a check pass and DOWNLOAD + QUEUE ALL move
 * the counts at once, with no reload. The menu's "New count on the tab" switch
 * hides the number in `<TabBar>`, not here.
 *
 * BUT IT COUNTS WHAT THE LISTS PAINT, not every stored row: each section hides
 * rows it cannot clear (no resolved show; an artist no longer followed or found
 * to be a playlist maker), and the disk keeps them until a full pass prunes
 * them. The rules are the sections' own (`newEpisodesAskableOn`,
 * `splitNewEpisodeRows`, `askableArtistGuids`), so the labels and the lists
 * agree, and the badge never counts a row the lists do not show.
 *
 * A BADGE CLEARS WHEN ITS PAGE OPENS (Chad, 2026-12-07: "When I click the new
 * tab can the notification clear?"; split per tab in layout B, 2026-12-08). Each
 * number is the painted rows less the ones `storage.newSeen` holds. The rows stay
 * until the reader acts on them (✕, CLEAR, the queue), on Following until 90
 * days after their date; only the number goes.
 * `markSeen: 'podcasts'` (`<PodcastsPage>`) or `'music'` (`<MusicForYou>`) writes
 * every row THAT page paints as seen while it is open, never a row of the other
 * page (`nextSeenRecord`, with every stored key of each half, so the other
 * page's marks stay), also while the switch is off (or turning it on would
 * bring a number back over rows already looked at), and again when a pass lands
 * a row there. A track's mark sits in the `episodes` half with the podcast
 * episodes, because that is the record that stores its row.
 * A row that comes after the last look brings the number back, counting only
 * the rows that came after it.
 *
 * Zero on the server and on the first render.
 */
export function useNewCounts({ markSeen }: { markSeen?: NewPage } = {}): {
  /** The Podcasts tab's number: painted episode rows Podcasts has not shown. */
  unseenEpisodes: number;
  /** The Music tab's number: painted album and track rows For you has not shown. */
  unseenMusic: number;
  /** Podcasts' new-episode list has a show to ask about (`newEpisodesAskableOn`). */
  feeds: boolean;
  /** For you's new-tracks list has a saved album to ask about. */
  tracks: boolean;
  artists: number;
} {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const favorites = useApp((s) => s.favorites);
  const follows = useArtistFollows(npub);
  const [records, setRecords] = useState<{
    npub: string | null;
    episodes: ReturnType<typeof storage.newEpisodeMarks.get>;
    music: ReturnType<typeof storage.newMusic.get>;
    seen: NewSeen;
  } | null>(null);
  useEffect(() => {
    // The seen marks in the SAME read as the rows, so a load on /new never
    // paints the number for a frame before the marks arrive.
    const read = () => setRecords({
      npub,
      episodes: storage.newEpisodeMarks.get(npub),
      music: storage.newMusic.get(npub),
      seen: storage.newSeen.get(npub),
    });
    read();
    const offEpisodes = storage.newEpisodeMarks.subscribe(read);
    const offMusic = storage.newMusic.subscribe(read);
    const offSeen = storage.newSeen.subscribe(read);
    return () => { offEpisodes(); offMusic(); offSeen(); };
  }, [npub]);
  const counted = useMemo(() => {
    if (!records) return null;
    const publishers = newMusicArtists(favoriteArtists(favorites), follows);
    // The one split the sections paint by, and each page's own hide rule: a
    // page whose list hides counts nothing.
    const split = splitNewEpisodeRows(records.episodes.rows ?? [], favorites);
    const feeds = newEpisodesAskableOn(favorites, 'podcasts');
    const tracks = newEpisodesAskableOn(favorites, 'music');
    const { dismissed } = records.episodes;
    const episodeKeys = feeds ? paintedNewEpisodeKeys({ rows: split.podcasts, dismissed }, favorites) : [];
    // Following drops a row 90 days after its date, tracks and albums alike.
    const now = Date.now();
    const liveTracks = split.music.filter((e) => inNewWindow(e.datePublished, now));
    const trackKeys = tracks ? paintedNewEpisodeKeys({ rows: liveTracks, dismissed }, favorites) : [];
    const musicKeys = paintedNewMusicKeys(records.music, publishers, now);
    return {
      episodeKeys,
      trackKeys,
      musicKeys,
      unseenEpisodes: unseenNewCount(episodeKeys, records.seen.episodes),
      unseenMusic: unseenNewCount(musicKeys, records.seen.music) + unseenNewCount(trackKeys, records.seen.episodes),
      feeds,
      tracks,
      artists: askableArtistGuids(publishers, records.music.makers).size,
    };
  }, [records, favorites, follows]);

  // The keys of the rows not seen yet: the effect runs when THEY change, not on
  // every render, so a write that did not reach disk cannot loop.
  const unseenKey = useMemo(() => {
    if (!counted || !records || !(counted.unseenEpisodes + counted.unseenMusic)) return '';
    const ep = new Set(records.seen.episodes);
    const mu = new Set(records.seen.music);
    return JSON.stringify([
      counted.episodeKeys.filter((k) => !ep.has(k)),
      counted.trackKeys.filter((k) => !ep.has(k)),
      counted.musicKeys.filter((k) => !mu.has(k)),
    ]);
  }, [counted, records]);

  useEffect(() => {
    if (!markSeen || !unseenKey || !records || !counted) return;
    // A read from the account before a switch: its rows are not this account's.
    if (records.npub !== npub) return;
    // Only the rows this page paints: the other tab keeps its number. ONE write
    // for both halves (For you marks albums AND tracks), against EVERY stored
    // key of each half, so the other page's marks are kept (`nextSeenRecord`).
    const painted = markSeen === 'podcasts'
      ? { episodes: counted.episodeKeys, music: [] }
      : { episodes: counted.trackKeys, music: counted.musicKeys };
    const next = nextSeenRecord(records.seen, painted, {
      episodes: (records.episodes.rows ?? []).map(epKey),
      music: records.music.rows.map(rowKey),
    });
    if (next) storage.newSeen.set(npub, next);
    // `records` and `counted` are read at the change of `unseenKey`, which
    // moves with every change to them that the write depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markSeen, unseenKey, npub]);

  if (!counted) return { unseenEpisodes: 0, unseenMusic: 0, feeds: false, tracks: false, artists: 0 };
  return {
    unseenEpisodes: counted.unseenEpisodes, unseenMusic: counted.unseenMusic,
    feeds: counted.feeds, tracks: counted.tracks, artists: counted.artists,
  };
}
