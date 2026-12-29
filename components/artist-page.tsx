'use client';

// `/music/artist?feed=<artist feed URL>`: one artist under the Music tab
// (layout A, Chad, 2026-12-25): the picture, the name, FOLLOWING and the albums,
// newest first. It replaced the bare list of albums on Home (`/?publisher=`),
// whose links come here (components/home-page.tsx).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useArtistFollows } from '@/lib/use-artist-follows';
import { storage } from '@/lib/storage';
import { loadCollection } from '@/lib/playlist-collection';
import { readCappedJson } from '@/lib/capped-body';
import { httpUrl, isMusicMedium, isPlaylistMedium, NEW_EPISODES_LATEST_MAX_FEEDS } from '@/lib/util';
import { coverForArtist, sameFeedAddress, splitListing } from '@/lib/new-music';
import { ARTISTS_PATH, artistHref, useArrival, usePageStep } from '@/lib/page-step';
import { useFollowedArtists } from '@/lib/use-followed-artists';
import { useListHandoff } from '@/lib/use-list-handoff';
import { useOnline } from '@/lib/use-online';
import type { Podcast } from '@/lib/types';
import { ArtistFollowButton } from './artist-follow-button';
import { DateAndAge, FOLLOWING_ORIGIN, trackLabel } from './following-page';
import { PodcastResults } from './lists';
import { DateGroupHeading } from './lists/grouping';
import { useAlbumCoverPlay } from './lists/use-album-cover-play';
import { PageBack } from './page-back';
import { PodcastCover } from './podcast-cover';

export function ArtistPage() {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const { search, origin, onBack } = useArrival(FOLLOWING_ORIGIN);
  const feed = search === null ? null : httpUrl(new URLSearchParams(search).get('feed'));
  return (
    <>
      <PageBack origin={origin} onClick={onBack} />
      {search === null ? (
        <p className="py-8 text-sm text-muted">loading the artist…</p>
      ) : feed ? <Artist key={`${npub ?? 'guest'}|${feed}`} npub={npub} feedUrl={feed} /> : (
        <p className="mt-6 text-sm text-muted">This link names no artist.</p>
      )}
    </>
  );
}

interface Loaded {
  guid?: string;
  name?: string;
  image?: string;
  cover?: string;
  /** Newest first where dates came, then the feed's own order. */
  albums: Podcast[];
  listed: number;
  noPi: boolean;
  dates: Record<number, number>;
  at: number;
}

/** What the page showed, so "← back" from an album draws at once and at the
 *  same place. A few artists for a few minutes; never on disk. */
const KEEP_MS = 5 * 60 * 1000;
const KEEP = 10;
const kept = new Map<string, Loaded>();

/** Requests for dates on one page: 24 albums each (`NEW_EPISODES_LATEST_MAX_FEEDS`). */
const DATE_ASKS = 2;

async function datesOf(albums: readonly Podcast[]): Promise<Record<number, number>> {
  const dates: Record<number, number> = {};
  const ids = albums.map((a) => a.id).filter((id) => id > 0);
  for (let i = 0; i < Math.min(ids.length, DATE_ASKS * NEW_EPISODES_LATEST_MAX_FEEDS); i += NEW_EPISODES_LATEST_MAX_FEEDS) {
    try {
      const res = await fetch(`/api/new-episodes?latest=1&feeds=${ids.slice(i, i + NEW_EPISODES_LATEST_MAX_FEEDS).join(',')}`);
      if (!res.ok) break;
      const d = (await readCappedJson(res)) as { episodes?: { feedId?: unknown; datePublished?: unknown }[] };
      for (const e of Array.isArray(d.episodes) ? d.episodes : []) {
        if (typeof e?.feedId === 'number' && typeof e.datePublished === 'number') {
          dates[e.feedId] = Math.max(dates[e.feedId] ?? 0, e.datePublished);
        }
      }
    } catch { break; }
  }
  return dates;
}

async function loadArtist(feedUrl: string): Promise<Loaded | null> {
  const c = await loadCollection(feedUrl);
  if (!c) return null;
  // Dates BEFORE the first paint: a list that sorts itself under a finger
  // opens the wrong album.
  const dates = await datesOf(c.feeds);
  const albums = c.feeds
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (dates[y.a.id] ?? 0) - (dates[x.a.id] ?? 0) || x.i - y.i)
    .map((x) => x.a);
  const out: Loaded = {
    guid: c.guid, name: c.title, image: c.image, cover: coverForArtist(albums, dates, []),
    albums, listed: c.listed, noPi: c.couldNotAskPi, dates, at: Date.now(),
  };
  kept.delete(feedUrl);
  kept.set(feedUrl, out);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return out;
}

function Artist({ npub, feedUrl }: { npub: string | null; feedUrl: string }) {
  const followed = useFollowedArtists(npub);
  const [data, setData] = useState<Loaded | null>(() => {
    const k = kept.get(feedUrl);
    return k && Date.now() - k.at < KEEP_MS ? k : null;
  });
  const [failed, setFailed] = useState(false);
  const [now] = useState(() => new Date());
  const [tries, setTries] = useState(0);
  const online = useOnline();
  const have = !!data;

  useEffect(() => {
    if (have) return;
    let gone = false;
    setFailed(false);
    void loadArtist(feedUrl).then((d) => {
      if (gone) return;
      if (d) setData(d); else setFailed(true);
    });
    return () => { gone = true; };
  }, [feedUrl, have, tries]);

  // The artist as the reader follows them. THE ADDRESS SAYS WHO THIS IS: a feed
  // states its own guid and nobody checks it, so a feed that copied a followed
  // artist's guid must not become that artist.
  const live = useMemo(() => followed.find((a) => sameFeedAddress(a.url, feedUrl)), [followed, feedUrl]);
  // Held after an unfollow, so the button can follow again.
  const [known, setKnown] = useState(live);
  useEffect(() => { if (live) setKnown(live); }, [live]);
  // The same guid at ANOTHER address: a copy, or this artist's feed moved. No
  // button then, only the way to the list with that artist's own button: a heart
  // here took the real artist off the shared list, under the copy's name.
  const follows = useArtistFollows(npub);
  const elsewhere = useMemo(() => {
    const g = data?.guid?.toLowerCase();
    if (!g || known) return undefined;
    const artist = followed.find((a) => a.podcastGuid.toLowerCase() === g);
    if (artist) return { name: artist.name, listed: true };
    // A followed playlist maker is not among the artists.
    const f = Object.values(follows).find((x) => x.feedGuid.toLowerCase() === g && !sameFeedAddress(x.feedUrl, feedUrl));
    return f && { name: f.title || 'this artist', listed: false };
  }, [data?.guid, known, followed, follows, feedUrl]);

  const name = data?.name || known?.name || (failed ? 'Artist' : '');
  const guid = known?.podcastGuid ?? data?.guid;
  const list = data ? splitListing(data.albums, isPlaylistMedium) : null;
  // An album can name a publisher that lists only podcasts or videos.
  const word = list?.maker ? 'playlist'
    : data?.albums.length && data.albums.every((a) => a.medium && !isMusicMedium(a)) ? 'feed' : 'album';

  // The answer names this artist and shows their picture: keep both for the
  // Following page of a reader who follows them.
  const followedGuid = live?.podcastGuid;
  useEffect(() => {
    if (!data || !followedGuid) return;
    const { name: title, image, cover, at } = data;
    storage.artistFaces.put(npub, { [followedGuid]: { at, ...(title && { title }), ...(image && { image }), ...(cover && { cover }) } });
  }, [data, followedGuid, npub]);

  const origin = useMemo(() => ({ path: artistHref(feedUrl), label: 'artist' }), [feedUrl]);
  const { openFeed } = useListHandoff(origin);
  const step = usePageStep(origin, ARTISTS_PATH);
  const coverPlay = useAlbumCoverPlay();
  const retry = useCallback(() => setTries((n) => n + 1), []);
  const dated = !!data && data.albums.some((a) => data.dates[a.id]);

  return (
    <div data-artist-page>
      {/* The rem minimum is what wraps the text under the picture at a large text size. */}
      <div className="mt-4 flex flex-wrap gap-4">
        <PodcastCover
          image={data?.image ?? known?.image}
          artwork={data?.cover ?? known?.cover}
          title={name}
          seed={guid ?? feedUrl}
          className="h-28 w-28 flex-shrink-0 self-start border border-bone/20 text-4xl sm:h-36 sm:w-36"
        />
        <div className="flex min-w-[9.5rem] flex-1 flex-col items-start justify-between gap-3">
          <div className="min-w-0 max-w-full">
            <h1 className="break-words font-display text-2xl font-semibold leading-tight sm:text-4xl">{name || (data ? 'Artist' : 'loading…')}</h1>
            {data && (
              <p className="mt-1 text-sm text-muted">
                {/* "N of M" when an album could not be read: the bare number
                    would be a claim about the artist's catalogue. */}
                {data.albums.length < data.listed ? `${data.albums.length} of ${data.listed}` : data.albums.length}{' '}
                {data.listed === 1 ? word : `${word}s`}
              </p>
            )}
          </div>
          {guid && !list?.maker && (
            elsewhere ? (
              <p data-artist-elsewhere className="text-sm text-muted">
                You follow {elsewhere.name} at another address.
                {elsewhere.listed && (
                  <>{' '}<a href={ARTISTS_PATH} onClick={(e) => step(e, ARTISTS_PATH)} className="btn-inline hit-44">See all artists</a></>
                )}
              </p>
            ) : <ArtistFollowButton feedGuid={guid} feedUrl={feedUrl} name={name} favorite={known?.favorite} />
          )}
        </div>
      </div>
      {!data && !failed && <p role="status" className="mt-6 px-1 text-sm text-muted">loading the albums…</p>}
      {!data && failed && (
        <p role="status" className="mt-6 flex flex-wrap items-center gap-3 px-1 text-sm">
          <span className="text-muted">Could not load the albums.{!online && ' There is no connection.'}</span>
          <button type="button" onClick={retry} className="btn-ghost btn-compact min-h-11">try again</button>
        </p>
      )}
      {data && (data.albums.length ? (
        <section className="list-panel mt-6">
          <DateGroupHeading label={dated ? `${word}s, newest first` : `${word}s`} />
          <PodcastResults
            feeds={data.albums}
            selected={null}
            onSelect={openFeed}
            piUnasked={data.noPi}
            meta={(p) => trackLabel(p.episodeCount)}
            detail={(p) => (data.dates[p.id] ? <DateAndAge sec={data.dates[p.id]} now={now} /> : null)}
            coverPlay={coverPlay}
          />
        </section>
      ) : (
        <p className="mt-6 px-1 text-sm text-muted">
          {data.listed > 0 ? 'Could not load the albums.' : 'This artist’s feed lists no albums.'}
        </p>
      ))}
    </div>
  );
}
