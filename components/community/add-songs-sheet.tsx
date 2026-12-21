'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { ModalShell } from '@/components/modal-shell';
import { UnderlineTabs, tabPanelProps } from '@/components/underline-tabs';
import { RowThumb } from '@/components/chapter-ui';
import { songCannotPlay } from '@/lib/moved-feeds';
import { looksLikeSecretKey } from '@/lib/nostr/npub-input';
import { loadFeed } from '@/lib/podcast-meta';
import { artCandidates, isMusicMedium } from '@/lib/util';
import { displayImage, displayMedium, lacksMediumOrImage, useParentFeeds } from '@/lib/use-parent-media';
import { whyNotPlayable, type CannotAdd, type SongKnown } from './song-check';
import { SongPreviewButton } from '@/components/community/song-preview-button';
import type { Episode, FavoriteEpisode, Podcast } from '@/lib/types';
import { albumAddText, type AddSongsOutcome, type PlaylistSong } from '@/lib/community/rules';
import type { DraftSong } from '@/lib/community/local-drafts';
import { ALBUM_CUT_LINE, albumRefusal, albumTarget, checkAlbumTarget, type AlbumTarget } from './save-to-playlist';
import { CannotAddList, allRefused } from './cannot-add';
import { AddSongsBrowse, type BrowseExtra, type BrowseSource } from './add-songs-browse';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

/** What the maker keeps for a song so its row has words and a picture. */
export type SongLabel = { title: string; artist?: string; image?: string };

type Tab = 'search' | BrowseSource | 'favorites';
const TABS: { id: Tab; label: string }[] = [
  { id: 'search', label: 'SEARCH' },
  { id: 'new', label: 'NEW' },
  { id: 'demu', label: 'DEMU' },
  { id: 'favorites', label: 'FAVORITES' },
];

/** Where the opened album's back button goes, by the tab it was opened from. */
const BACK: Record<Tab, string> = { search: '← RESULTS', new: '← NEW', demu: '← DEMU', favorites: '← BACK' };

/** An opened album. `id`: the row it was opened from, so the two show one state. */
type Opened = { id: number; podcast: Podcast; episodes: Episode[]; truncated: boolean };

const ROW_BTN = 'btn-mini min-w-[5.5rem] min-h-[44px] sm:min-h-0 shrink-0';
const NO_ROWS: FavoriteEpisode[] = [];
const same = (a: PlaylistSong, feedGuid: string, itemGuid: string) => a.feedGuid === feedGuid && a.itemGuid === itemGuid;

function Thumb({ image, fallback }: { image?: string; fallback?: string }) {
  // Two slots here and both pictures are the same show's, so the small copy of each.
  const [src, alt] = artCandidates(image, fallback, 160, { smallFirst: true });
  return <RowThumb src={src} fallback={alt} className="w-10 h-10 rounded object-cover flex-shrink-0 border border-bone/15" />;
}

/**
 * The button that adds is the button that takes out again, so the second tap of a quick
 * double tap on + ADD must not undo it: false for a moment after `on` became true.
 */
function useSettled(on: boolean): () => boolean {
  const since = useRef(0);
  const was = useRef(on);
  useEffect(() => { if (on && !was.current) since.current = Date.now(); was.current = on; }, [on]);
  return () => Date.now() - since.current > 600;
}

/** A PUBLISH, SAVE or DELETE is out, so the list may not change. */
const NOT_NOW = 'Not taken out: the playlist is being sent.';

/** A row's state while + ADD checks it, or the reason it was refused. */
type Check = { checking: true } | { refused: string };

function SongRow({ title, artist, image, added, onAdd, onRemove, preview, check }: {
  title: string; artist?: string; image?: string; added: boolean; onAdd?: () => void; onRemove: () => boolean;
  preview?: { feedGuid: string; itemGuid: string; episode?: Episode; podcast?: Podcast };
  check?: Check;
}) {
  const settled = useSettled(added);
  const [stuck, setStuck] = useState(false);
  useEffect(() => { if (!added) setStuck(false); }, [added]);
  return (
    <li className="flex flex-wrap items-center gap-3 py-2" data-add-row>
      {preview ? <SongPreviewButton {...preview} title={title} image={image} /> : <Thumb image={image} />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{title}</p>
        {artist && <p className="truncate text-xs text-muted">{artist}</p>}
      </div>
      {!onAdd ? (
        <span className="text-[11px] text-muted shrink-0">cannot be added</span>
      ) : added ? (
        // A press takes it out again (Chad, 2026-12-19: "will not let me unselect something I
        // selected"). The same button element as + ADD, so the focus stays on it.
        <button type="button" className={`${ROW_BTN} text-bolt`} onClick={() => { if (settled()) setStuck(!onRemove()); }} aria-label={`✓ ADDED. Remove ${title}`} data-added>
          ✓ ADDED <span aria-hidden className="text-bone/70">×</span>
        </button>
      ) : check && 'refused' in check ? (
        <span className="text-[11px] text-muted shrink-0">cannot be added</span>
      ) : (
        <button type="button" className={ROW_BTN} onClick={onAdd} disabled={!!check} aria-label={`Add ${title}`}>
          {check ? 'CHECKING…' : '+ ADD'}
        </button>
      )}
      {added && stuck && <p className="basis-full text-xs text-muted" role="status" data-remove-refused>{NOT_NOW} Press it again.</p>}
      {check && 'refused' in check && (
        <p className="basis-full text-xs text-muted" role="status" data-add-refused>{check.refused}</p>
      )}
    </li>
  );
}

/**
 * A whole album on its way in, or what came of it. `put`: the songs that THIS press put in,
 * never one that was there before, so its UNDO takes out those and no other. Every other
 * answer may be pressed again.
 */
type AlbumAdd =
  | { state: 'loading' }
  | { state: 'checking'; done: number; of: number }
  | { state: 'done'; added: boolean; text: string; cannot: CannotAdd[]; cut?: boolean; put?: PlaylistSong[] };

/** What + ADD ALL says: the progress, then the result, then the songs that cannot go in. */
function AlbumAddStatus({ add, className = '' }: { add?: AlbumAdd; className?: string }) {
  return (
    // Always rendered (WCAG 4.1.3). The moving count is not announced song by song.
    <div role="status" className={add ? `text-xs ${className}` : 'sr-only'} data-album-status>
      {add?.state === 'loading' && <p className="text-muted">Opening the album…</p>}
      {add?.state === 'checking' && (
        <p className="text-muted">
          <span className="sr-only">Checking the songs…</span>
          <span aria-hidden>Checking {add.done} of {add.of}…</span>
        </p>
      )}
      {add?.state === 'done' && (
        <>
          {/* The mark only in amber: a whole line of it is 2:1 on the light theme's cream. */}
          <p className={add.added ? 'text-bone' : 'text-bone/80'} data-album-result>{add.added && <><span className="text-bolt">✓</span>{' '}</>}{add.text}</p>
          {add.cut && <p className="mt-1 text-bone/70">{ALBUM_CUT_LINE}</p>}
          <CannotAddList items={add.cannot} />
        </>
      )}
    </div>
  );
}

function AddAlbumButton({ title, count, single, add, undo, onPress, onUndo }: {
  title: string; count?: number; add?: AlbumAdd;
  /** One track, as Podcast Index counts it: the button says + ADD. The press is the same. */
  single?: boolean;
  /** How many songs of this press are still in the playlist. */
  undo: number; onPress: () => void; onUndo: () => void;
}) {
  const busy = !!add && add.state !== 'done';
  const added = add?.state === 'done' && add.added;
  const settled = useSettled(added);
  return (
    <button
      type="button"
      className="btn-mini min-w-[5.5rem] min-h-[44px] sm:min-h-8 shrink-0 border-bone/60 text-bone"
      // aria-disabled, never `disabled`: a button that becomes disabled drops focus to
      // <body>, outside the sheet. The press itself is ignored while busy.
      aria-disabled={busy}
      onClick={() => { if (busy) return; if (!added) onPress(); else if (settled()) onUndo(); }}
      // The visible words come first in the name (WCAG 2.5.3).
      aria-label={added ? `UNDO: take ${undo === 1 ? '1 song' : `${undo} songs`} of ${title} out again` : single ? `+ ADD ${title}` : `+ ADD ALL ${count ? `${count} ` : ''}songs of ${title}`}
      data-add-album
    >
      {added ? 'UNDO' : busy ? '…' : single ? '+ ADD' : count ? `+ ADD ALL ${count}` : '+ ADD ALL'}
    </button>
  );
}

export function AddSongsSheet({ songs, onAdd, onRemove, onAddAlbum, onLate, onClose, playlistTitle, unsaved }: {
  songs: PlaylistSong[];
  onAdd: (s: PlaylistSong, label: SongLabel) => void;
  /** Adds them all in one change, or none. A string: the maker cannot take them now, and why. */
  onAddAlbum: (items: DraftSong[]) => AddSongsOutcome | string;
  /** Takes these out, in one change. False: the maker cannot change the list now. */
  onRemove: (songs: PlaylistSong[]) => boolean;
  /** What a whole album came to when its add ended after the sheet was closed. */
  onLate: (text: string) => void;
  /** The browser refused to store the draft: said here too, where the songs are added. */
  unsaved?: boolean;
  onClose: () => void;
  playlistTitle: string;
}) {
  const [tab, setTab] = useState<Tab>('search');
  const has = (feedGuid: string, itemGuid: string) => songs.some((s) => same(s, feedGuid, itemGuid));

  // Each row's check, by item guid. A song is added only after `whyNotPlayable`
  // says yes; a refusal stays on its row with the reason.
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const checkThenAdd = async (
    song: PlaylistSong,
    label: SongLabel,
    known: SongKnown,
  ) => {
    const k = song.itemGuid;
    if (checks[k]) return;
    setChecks((c) => ({ ...c, [k]: { checking: true } }));
    const why = await whyNotPlayable(song.feedGuid, song.itemGuid, known);
    if (!live.current) return;
    if (why) {
      setChecks((c) => ({ ...c, [k]: { refused: why } }));
      return;
    }
    setChecks((c) => { const n = { ...c }; delete n[k]; return n; });
    onAdd(song, label);
  };

  // ---- SEARCH ---------------------------------------------------------------
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [albums, setAlbums] = useState<Podcast[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false);
  // One opened album for each tab, so a look at another tab does not close it.
  const [opened, setOpened] = useState<Partial<Record<Tab, Opened>>>({});
  const album = opened[tab] ?? null;
  const [opening, setOpening] = useState<number | null>(null);
  // On the row that was pressed: a list can be long, and its top is then off the screen.
  const [openError, setOpenError] = useState<{ id: number; text: string } | null>(null);
  const secret = useMemo(() => looksLikeSecretKey(q), [q]);

  // A generation counter: clearTimeout cannot reach a request already in flight, so a slow answer for
  // "bow" must not replace the results for "bowl after bowl".
  const genRef = useRef(0);
  useEffect(() => {
    // An nsec is refused before any fetch: a key sent to a server cannot be recalled.
    setOpenError(null);
    if (!q.trim() || secret) {
      genRef.current++;
      setAlbums(null); setSearching(false); setSearchError(false);
      return;
    }
    const gen = ++genRef.current;
    const timer = setTimeout(async () => {
      setSearching(true); setSearchError(false);
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&type=music`);
        if (!r.ok) throw new Error(`search ${r.status}`);
        const data = await r.json();
        if (gen !== genRef.current) return;
        setAlbums(Array.isArray(data?.feeds) ? (data.feeds as Podcast[]) : []);
      } catch {
        if (gen === genRef.current) { setAlbums([]); setSearchError(true); }
      } finally {
        if (gen === genRef.current) setSearching(false);
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [q, secret]);

  // ---- NEW AND DEMU: mounted at the first visit, then kept (`AddSongsBrowse`) --------
  const [visited, setVisited] = useState<BrowseSource[]>([]);

  // ---- THE PLACE IN EACH VIEW ---------------------------------------------------
  // The sheet is ONE scroll box for every tab and every opened album. Each view keeps its
  // place: back from an album opened at row 200 is row 200. Read before the change, never
  // in an effect's cleanup: the shorter view has cut `scrollTop` down by then.
  const headRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const box = () => headRef.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
  const places = useRef<Record<string, number>>({});
  const view = `${tab}:${album ? album.id : 'list'}`;
  const shownView = useRef(view);
  const keepPlace = () => { places.current[shownView.current] = box()?.scrollTop ?? 0; };
  useLayoutEffect(() => {
    const from = shownView.current;
    if (from === view) return;
    shownView.current = view;
    const b = box();
    if (!b) return;
    b.scrollTop = places.current[view] ?? 0;
    // The pressed control is gone, and focus with it: to the back button, or to the row
    // the album was opened from. Only a LOST focus is moved: after a tap on an iPhone
    // focus is still on the sheet, and a script focus there draws a ring.
    if (b.contains(document.activeElement)) return;
    const row = from.startsWith(`${tab}:`) ? b.querySelector<HTMLElement>(`[data-browse="${tab}"] [data-album-row="${from.split(':')[1]}"], [data-results] [data-album-row="${from.split(':')[1]}"]`) : null;
    (backRef.current ?? row ?? b).focus({ preventScroll: true });
  }, [view, tab]);
  function changeTab(next: Tab) {
    keepPlace();
    setOpenError(null);
    if (next === 'new' || next === 'demu') setVisited((v) => (v.includes(next) ? v : [...v, next]));
    setTab(next);
  }

  async function openAlbum(p: Podcast) {
    const from = tab;
    const fail = (text: string) => setOpenError({ id: p.id, text });
    setOpening(p.id); setOpenError(null);
    try {
      const res = await loadFeed(p.id > 0 ? { feedId: p.id } : { feedUrl: p.url ?? '' });
      if (!res.podcast || !res.episodes) { fail('Could not open that album. Try again.'); return; }
      if (!isMusicMedium(res.podcast)) { fail('That feed is not a music album.'); return; }
      // The person may have gone to another tab while it loaded: that tab stays as it is.
      if (shownView.current === `${from}:list`) keepPlace();
      places.current[`${from}:${p.id}`] = 0;
      setOpened((o) => ({ ...o, [from]: { id: p.id, podcast: res.podcast!, episodes: res.episodes!, truncated: !!res.truncated } }));
    } catch {
      fail('Could not open that album. Try again.');
    } finally {
      setOpening(null);
    }
  }

  // ---- A WHOLE ALBUM (Chad, 2026-12-03) ------------------------------------------
  // By the RESULT row's id, so the row and the opened album show one state. Closing the
  // sheet does not stop an add under way: it ends in the maker's list, all or nothing.
  const [albumAdds, setAlbumAdds] = useState<Record<number, AlbumAdd>>({});
  const adding = useRef<Set<number>>(new Set());
  async function addWholeAlbum(id: number, title: string, load: () => Promise<AlbumTarget | string>) {
    // Read synchronously: a second press before the re-render must not check twice.
    if (adding.current.has(id)) return;
    adding.current.add(id);
    const set = (a: AlbumAdd) => setAlbumAdds((m) => ({ ...m, [id]: a }));
    const end = (a: Extract<AlbumAdd, { state: 'done' }>) => { set(a); if (!live.current) onLate(`${title}: ${a.text}`); };
    const fail = (text: string, cannot: CannotAdd[] = []) => end({ state: 'done', added: false, text, cannot });
    try {
      set({ state: 'loading' });
      const target = await load();
      if (typeof target === 'string') return fail(target);
      const whole = albumRefusal(target);
      if (whole) return fail(whole.text, whole.list);
      const of = target.songs.length;
      set({ state: 'checking', done: 0, of });
      const c = await checkAlbumTarget(target, (done) => set({ state: 'checking', done, of }));
      const cannot = [...target.cannot, ...c.refused];
      if (!c.ok.length) { const none = allRefused(cannot); return fail(none.text, none.list); }
      const out = onAddAlbum(c.ok.map((t) => ({ song: { feedGuid: t.feedGuid, itemGuid: t.itemGuid }, label: t.label })));
      if (typeof out === 'string') return fail(out);
      const added = out.result === 'added';
      end({ state: 'done', added, text: albumAddText(out, c.ok.length), cannot, cut: target.truncated, ...(added ? { put: out.songs.slice(-out.added) } : {}) });
    } finally {
      adding.current.delete(id);
    }
  }
  /** The songs of an album's press that are still in the playlist. */
  const stillIn = (id: number) => {
    const a = albumAdds[id];
    return a?.state === 'done' ? (a.put ?? []).filter((s) => has(s.feedGuid, s.itemGuid)) : [];
  };
  /** An album's state as it is NOW: with every song of its press taken out one by one, it was not added. */
  const albumAdd = (id: number): AlbumAdd | undefined => {
    const a = albumAdds[id];
    return a?.state === 'done' && a.put && !stillIn(id).length ? undefined : a;
  };
  const undoAlbum = (id: number) => {
    const out = stillIn(id);
    const ok = onRemove(out);
    setAlbumAdds((m) => ({ ...m, [id]: !ok
      ? { ...(m[id] as Extract<AlbumAdd, { state: 'done' }>), text: `${NOT_NOW} Press UNDO again.` }
      : { state: 'done', added: false, text: `Took ${out.length === 1 ? '1 song' : `${out.length} songs`} out again`, cannot: [] } }));
  };
  /** The album of a search result, loaded by the press. A reason when it cannot be opened. */
  async function loadAlbum(p: Podcast): Promise<AlbumTarget | string> {
    try {
      const res = await loadFeed(p.id > 0 ? { feedId: p.id } : { feedUrl: p.url ?? '' });
      if (!res.podcast || !res.episodes) return 'Could not open that album. Try again.';
      return albumTarget(res.podcast, res.episodes, !!res.truncated) ?? 'That feed is not a music album.';
    } catch {
      return 'Could not open that album. Try again.';
    }
  }

  // ---- FAVORITES ------------------------------------------------------------
  const favoriteEpisodes = useApp((s) => s.favoriteEpisodes);
  const favRows = useMemo(() => Object.values(favoriteEpisodes).filter((f) => f.itemGuid && f.feedGuid), [favoriteEpisodes]);
  // A saved song with no medium or no art of its own takes its ALBUM'S, as Podcast Index
  // reports it — display only, the rows stay the store's (`useParentFeeds` says why). Asked
  // only while this tab is open: SEARCH never reads it.
  const parents = useParentFeeds(tab === 'favorites' ? favRows : NO_ROWS, lacksMediumOrImage);
  const savedSongs = useMemo(
    () => favRows
      // A favorite of unknown medium is a track only in the shape <FavTrackHeart> writes: it sets no
      // enclosureUrl, where <FavEpisodeHeart> always does.
      .filter((f) => {
        const medium = displayMedium(f, parents);
        return medium === undefined ? !f.enclosureUrl : medium.toLowerCase() === 'music';
      })
      .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)),
    [favRows, parents],
  );
  // A saved song that cannot play because its host closed is not offered (Chad, 2026-12-19:
  // "RSS blue stuff still shows up in my favorites"): + ADD refused it only after the press.
  // Display only: it stays a favorite, and /favorites is where it is replaced or removed.
  const favSongs = useMemo(() => savedSongs.filter((f) => !songCannotPlay(f)), [savedSongs]);
  const leftOut = savedSongs.length - favSongs.length;

  // An empty library is a claim: make it only once the read has answered.
  const sync = useApp((s) => s.favoritesSync);
  // Signed out the read never starts (`favoritesSync` stays 'idle'), so "Loading" would never end.
  const signedIn = useApp((s) => !!s.identity);
  const albumGuid = album?.podcast.podcastGuid;
  const wholeAlbum = useMemo(() => (album ? albumTarget(album.podcast, album.episodes, album.truncated) : null), [album]);
  /** One album of SEARCH, NEW or DEMU: the row opens it, the button beside it adds all of it. */
  const albumRow = (p: Podcast, extra?: BrowseExtra) => (
    <li key={p.id} data-album-item>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left min-h-11"
          onClick={() => openAlbum(p)}
          disabled={opening !== null}
          data-album-row={p.id}
        >
          <Thumb image={p.image} fallback={p.artwork} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{p.title}</span>
            {p.author && <span className="block truncate text-xs text-muted">{p.author}</span>}
            {extra?.detail && <span className="block truncate text-xs text-muted" data-album-detail>{extra.detail}</span>}
          </span>
          <span className="text-[11px] text-muted shrink-0">
            {opening === p.id ? '…' : <><span className="hidden sm:inline">OPEN </span>›</>}
          </span>
        </button>
        {/* A sibling of the row's own button, never inside it. */}
        <AddAlbumButton title={p.title} single={extra?.single} add={albumAdd(p.id)} undo={stillIn(p.id).length} onUndo={() => undoAlbum(p.id)} onPress={() => void addWholeAlbum(p.id, p.title, () => loadAlbum(p))} />
      </div>
      {openError?.id === p.id && <p role="alert" className="pb-2 text-xs text-bone/80" data-open-error>{openError.text}</p>}
      <AlbumAddStatus add={albumAdd(p.id)} className="pb-2" />
    </li>
  );
  return (
    <ModalShell onClose={onClose} label="Add songs" className="w-full max-w-2xl h-full" clearsPlayer={false}>
      <div ref={headRef} className="sticky top-0 z-10 bg-ink border-b border-bone/15 px-4 pt-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-xl">Add songs</h2>
            <p className="truncate text-xs text-muted" data-testid="add-count">{songs.length} in {playlistTitle.trim() || 'your playlist'}</p>
            {unsaved && <p className="text-xs text-bone/80" role="status" data-testid="add-unsaved">This draft is not being saved on this device.</p>}
          </div>
          <button type="button" className="btn-bolt btn-compact shrink-0" onClick={onClose}>DONE</button>
        </div>
        {/* The margin is on a box round the strip: its own `max-w-full` held it 32px short of
            the sheet, and four tabs need that room at 390px. */}
        <div className="mt-2 -mx-4">
          <UnderlineTabs tabs={TABS} active={tab} onChange={changeTab} idBase="add-songs" className="px-2 border-b-0" />
        </div>
      </div>

      <div className="px-4 pb-6 pt-3" {...tabPanelProps('add-songs', tab)}>
        {tab === 'search' && !album && (
          <>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input
                  ref={searchRef}
                  type="text"
                  enterKeyHint="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search albums and artists"
                  aria-label="Search albums and artists"
                  data-add-songs-search
                  className={`w-full bg-transparent border border-bone/40 px-3 py-2 text-sm focus:border-bone outline-none ${SEARCH_CLEAR_PAD}`}
                  autoComplete="off"
                />
                <SearchClear value={q} onClear={() => setQ('')} inputRef={searchRef} />
              </div>
              <span className="stamp shrink-0">♫ MUSIC</span>
            </div>
            <p className="mt-2 text-xs text-muted">Open an album to pick songs, or press + ADD ALL for the whole album.</p>
            {secret && (
              <p role="alert" className="mt-3 border border-bone/30 p-3 text-sm" data-testid="search-secret">
                That looks like a secret key. It was not sent. Never paste it into a search box.
              </p>
            )}
            {searching && <p className="mt-3 text-sm text-muted">Searching…</p>}
            {searchError && <p className="mt-3 text-sm text-muted">Search failed. Try again.</p>}
            {!searching && !searchError && albums && albums.length === 0 && (
              <p className="mt-3 text-sm text-muted">No albums found. Try another word.</p>
            )}
            {albums && albums.length > 0 && (
              <ul className="mt-2 divide-y divide-bone/15" aria-label="Albums" data-results>
                {albums.map((p) => albumRow(p))}
              </ul>
            )}
          </>
        )}

        {visited.map((source) => (
          <AddSongsBrowse key={source} source={source} hidden={tab !== source || !!album} row={albumRow} />
        ))}

        {album && (
          <>
            <button ref={backRef} type="button" className="btn-mini" onClick={() => { keepPlace(); setOpened((o) => ({ ...o, [tab]: undefined })); }} data-album-back>{BACK[tab]}</button>
            <h3 className="mt-3 truncate font-display text-lg">{album.podcast.title}</h3>
            {/* One song needs no "all": its own + ADD is below. */}
            {(wholeAlbum?.songs.length ?? 0) + (wholeAlbum?.cannot.length ?? 0) > 1 && (
              <div className="mt-2">
                <AddAlbumButton
                  title={album.podcast.title}
                  count={wholeAlbum?.songs.length}
                  add={albumAdd(album.id)}
                  undo={stillIn(album.id).length}
                  onUndo={() => undoAlbum(album.id)}
                  onPress={() => void addWholeAlbum(album.id, album.podcast.title, async () => albumTarget(album.podcast, album.episodes, album.truncated) ?? 'That feed is not a music album.')}
                />
                <AlbumAddStatus add={albumAdd(album.id)} className="mt-2" />
              </div>
            )}
            {album.episodes.length === 0 && <p className="mt-3 text-sm text-muted">This album has no songs.</p>}
            <ul className="mt-2 divide-y divide-bone/15" aria-label="Songs in this album">
              {album.episodes.map((e) => {
                const feedGuid = e.podcastGuid ?? albumGuid;
                const ok = !!e.guid && !!feedGuid;
                const artist = album.podcast.author ?? album.podcast.title;
                const image = e.image ?? album.podcast.image;
                // The album's URL is the item's feed only when the item belongs to that album.
                const feedUrl = album.podcast.url && feedGuid === albumGuid ? album.podcast.url : undefined;
                return (
                  <SongRow
                    key={e.id}
                    title={e.title}
                    artist={artist}
                    image={image}
                    preview={ok ? { feedGuid: feedGuid!, itemGuid: e.guid!, episode: e, podcast: album.podcast } : undefined}
                    added={ok && has(feedGuid!, e.guid!)}
                    check={ok ? checks[e.guid!] : undefined}
                    onRemove={() => onRemove([{ feedGuid: feedGuid!, itemGuid: e.guid! }])}
                    onAdd={ok ? () => checkThenAdd(
                      { feedGuid: feedGuid!, itemGuid: e.guid!, ...(feedUrl ? { feedUrl } : {}) },
                      {
                        title: e.title,
                        ...(artist ? { artist } : {}),
                        ...(image ? { image } : {}),
                      },
                      { enclosureUrl: e.enclosureUrl, feedUrl: album.podcast.url },
                    ) : undefined}
                  />
                );
              })}
            </ul>
          </>
        )}

        {tab === 'favorites' && leftOut > 0 && (
          <p className="mb-2 text-xs text-bone/70" data-fav-left-out>
            {leftOut === 1 ? '1 saved song is' : `${leftOut} saved songs are`} left out: {leftOut === 1 ? 'its' : 'their'} host closed.{' '}
            <Link href="/favorites" className="underline underline-offset-2 hover:text-bone">See Favorites</Link>
          </p>
        )}
        {tab === 'favorites' && (
          favSongs.length === 0 && leftOut > 0 ? null : favSongs.length === 0 ? (
            !signedIn ? (
              <p className="text-sm text-muted" data-testid="fav-signed-out">Sign in with Nostr to add songs you saved with ♡. SEARCH works now.</p>
            ) : sync === 'idle' || sync === 'loading' ? (
              <p className="text-sm text-muted" data-testid="fav-loading">Loading your saved songs…</p>
            ) : sync === 'degraded' ? (
              <p className="text-sm text-muted" data-testid="fav-degraded">Your saved songs could not be read. Try again later.</p>
            ) : (
              <p className="text-sm text-muted">No saved songs yet. Tap ♡ on a song to save it.</p>
            )
          ) : (
            <ul className="divide-y divide-bone/15" aria-label="Saved songs">
              {favSongs.map((f) => { const image = displayImage(f, parents); return (
                <SongRow
                  key={f.itemGuid}
                  title={f.title ?? 'Song'}
                  artist={f.podcastTitle}
                  image={image}
                  preview={{ feedGuid: f.feedGuid!, itemGuid: f.itemGuid }}
                  added={has(f.feedGuid!, f.itemGuid)}
                  check={checks[f.itemGuid]}
                  onRemove={() => onRemove([{ feedGuid: f.feedGuid!, itemGuid: f.itemGuid }])}
                  onAdd={() => checkThenAdd(
                    { feedGuid: f.feedGuid!, itemGuid: f.itemGuid, ...(f.feedUrl ? { feedUrl: f.feedUrl } : {}) },
                    { title: f.title ?? 'Song', ...(f.podcastTitle ? { artist: f.podcastTitle } : {}), ...(image ? { image } : {}) },
                    { enclosureUrl: f.enclosureUrl, feedUrl: f.feedUrl },
                  )}
                />
              ); })}
            </ul>
          )
        )}
      </div>
    </ModalShell>
  );
}
