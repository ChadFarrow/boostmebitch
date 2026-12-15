'use client';

// "+ PLAYLIST": save the song on screen to a playlist instead of to favorites
// (Chad, 2026-11-25: someone making a playlist for an event wanted to collect
// songs while listening, without putting them in their favorites). It sits
// BESIDE the heart, never inside it: the heart stays one tap, favorites only.
//
// An add never sends anything. It writes a draft on this device
// (`lib/community/local-drafts.ts`): a new unpublished playlist, or the unsaved
// changes of a published one. The maker's PUBLISH or SAVE then signs once and
// sends one podping, however many songs were added (docs/feeds.md).

import { useEffect, useRef, useState } from 'react';
import { useApp, isMusicItem } from '@/lib/store';
import { favoriteIdsFor, isMusicMedium } from '@/lib/util';
import { storage, type PlaylistDraftSlot } from '@/lib/storage';
import { ModalShell } from '@/components/modal-shell';
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { useGuestKey } from '@/lib/community/use-guest-key';
import { fetchCommunityPlaylists } from '@/lib/community/client';
import { MAX_SONGS, MIN_SONGS, MAX_TITLE_LEN, albumAddText, songIdsFit, type CommunityPlaylistSummary } from '@/lib/community/rules';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import {
  addToLocalDraft, addToPublished, heldExtra, isNewDraftSlot, moveGuestNewDrafts, startDraftWith,
  type DraftAddOutcome, type SongLabel,
} from '@/lib/community/local-drafts';
import { checkAlbum, whyNotPlayable, type CannotAdd, type SongKnown } from './song-check';
import { CannotAddList, allRefused } from './cannot-add';
import type { Episode, Podcast, ValueTimeSplit } from '@/lib/types';

/** The song a "+ PLAYLIST" saves: the TRACK's own feed, never a playlist that lists it. */
export interface SaveTarget {
  feedGuid: string;
  itemGuid: string;
  label: SongLabel;
  /** Its audio file when known, so the playable check asks nothing twice. */
  enclosureUrl?: string;
}

/**
 * The target for an episode row or the item in the player, or null when there is
 * no song to save. The feed guid is chosen as `<FavEpisodeHeart>` chooses it
 * (`favoriteIdsFor`): the episode's own `podcastGuid`, and the container's only
 * when the container is not a list — inside a `musicL` playlist the container
 * is never the track's parent, and its guid would save the PLAYLIST.
 * Music only (`isMusicItem`, which counts a playlist's tracks): a community
 * playlist is `musicL`, and the server refuses a song that is not music.
 */
export function targetFromEpisode(episode: Episode, podcast?: Podcast | null): SaveTarget | null {
  if (!podcast) return null;
  // The heart's own rule (`favoriteIdsFor`): on a playlist, a track that names
  // no feed of its own has NO feed guid, never the playlist's.
  const ids = favoriteIdsFor(episode, podcast);
  if (!ids) return null;
  if (!isMusicItem({ episode, podcast })) return null;
  const { feedGuid, containerIsParent } = ids;
  const artist = episode.feedTitle || (containerIsParent ? podcast.title : undefined);
  const image = episode.image || episode.feedImage || (containerIsParent ? podcast.image : undefined);
  return {
    feedGuid, itemGuid: ids.itemGuid,
    label: { title: episode.title || 'Untitled', ...(artist ? { artist } : {}), ...(image ? { image } : {}) },
    ...(episode.enclosureUrl ? { enclosureUrl: episode.enclosureUrl } : {}),
  };
}

/**
 * The target for a `<podcast:valueTimeSplit>` window or a live block, or null.
 * The same feed-guid rule as `<FavTrackHeart>`: `parentFeedGuid` overrides the
 * wire value, and `null` withdraws it (a publisher feed, which no song lives in).
 */
export function targetFromSplit(split: ValueTimeSplit): SaveTarget | null {
  const itemGuid = split.remoteItem?.itemGuid;
  const feedGuid = split.parentFeedGuid === null ? undefined : split.parentFeedGuid ?? split.remoteItem?.feedGuid;
  if (!itemGuid || !feedGuid) return null;
  const medium = split.remoteItem?.medium?.toLowerCase();
  // An unknown medium is let through: the server checks again at PUBLISH.
  if (medium && medium !== 'music') return null;
  return {
    feedGuid, itemGuid,
    label: {
      title: split.title || 'Untitled',
      ...(split.artist || split.feedTitle ? { artist: split.artist || split.feedTitle } : {}),
      ...(split.image ? { image: split.image } : {}),
    },
  };
}

/** A whole album: every song of it that can go in a playlist, in album order. */
export interface AlbumTarget {
  title: string;
  songs: SaveTarget[];
  /** The songs that cannot go in whatever the playlist, known before any check. */
  cannot: CannotAdd[];
  /** The app could not load the whole feed, so "every song" is not what is in `songs`. */
  truncated: boolean;
  /** The album's feed address, for the host check. */
  feedUrl?: string;
}

/**
 * The album behind a feed, or null when it is not one: music only, as
 * `targetFromEpisode` is (a podcast show and a `musicL` playlist have no album add).
 * `episodes` in ALBUM order, never the order toggle's: the songs go in as the album
 * lists them. Live items are not songs of the album. Each song is built by
 * `targetFromEpisode`, so its feed guid follows the one rule; the row's artist is
 * the album's. A song with no item guid, no feed guid or an id too long to store
 * is named in `cannot`, never dropped in silence.
 */
export function albumTarget(podcast: Podcast, episodes: Episode[], truncated = false): AlbumTarget | null {
  if (!isMusicMedium(podcast)) return null;
  const songs: SaveTarget[] = [];
  const cannot: CannotAdd[] = [];
  const seen = new Set<string>();
  for (const e of episodes) {
    if (e.liveStatus) continue;
    const t = targetFromEpisode(e, podcast);
    if (!t || !songIdsFit(t.feedGuid, t.itemGuid)) {
      cannot.push({
        title: e.title || 'Untitled',
        why: !e.guid ? 'The song has no ID.'
          : t ? 'The song has an ID that is too long.'
            // A preview record never carries a feed guid, whatever its feed says, and is no
            // answer about Podcast Index (`previewPodcastFromChannel`, lib/pi.ts).
            : podcast.isPreview ? 'The app has no confirmed ID for this album.' : 'The album has no ID (podcast:guid).',
      });
      continue;
    }
    const key = `${t.feedGuid}\u0000${t.itemGuid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { enclosureUrl, ...rest } = t;
    songs.push({
      ...rest,
      label: { ...t.label, ...(podcast.author ? { artist: podcast.author } : {}) },
      // A negative id is a row read from the feed, newer than Podcast Index's copy of it,
      // and PUBLISH refuses a song the index lacks. With no file handed in, the check asks it.
      ...(enclosureUrl && e.id > 0 ? { enclosureUrl } : {}),
    });
  }
  return {
    title: podcast.title || 'Untitled album', songs, cannot, truncated,
    ...(podcast.url ? { feedUrl: podcast.url } : {}),
  };
}

/** Why the whole album cannot go in ANY playlist, with the songs to list under it; null when it may. */
export function albumRefusal(a: AlbumTarget): { text: string; list: CannotAdd[] } | null {
  if (!a.songs.length) return allRefused(a.cannot);
  if (a.songs.length > MAX_SONGS) {
    return { text: `This album has ${a.songs.length} songs. A playlist holds up to ${MAX_SONGS}, so the whole album cannot go in one.`, list: a.cannot };
  }
  return null;
}

/** The playable check over a whole album (`checkAlbum`). */
export function checkAlbumTarget(a: AlbumTarget, onProgress: (done: number) => void) {
  const known = (t: SaveTarget): SongKnown => ({
    ...(t.enclosureUrl ? { enclosureUrl: t.enclosureUrl } : {}),
    ...(a.feedUrl ? { feedUrl: a.feedUrl } : {}),
  });
  return checkAlbum(a.songs, known, onProgress);
}

/** Said when `AlbumTarget.truncated`. */
export const ALBUM_CUT_LINE = 'This album is longer than the app can load, so its last songs are not included.';

type Size = 'sm' | 'tile';

function triggerClasses(size: Size) {
  if (size === 'tile') return 'tile hover:border-bolt/70 hover:text-bolt';
  // The heart's 'sm' chip (`fav-heart.tsx`): 44×44 below sm:, the word from sm:.
  return 'inline-flex items-center justify-center gap-1.5 px-3 font-mono uppercase tracking-wider text-xs leading-none border transition active:translate-y-px flex-shrink-0 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 border-bone/40 text-bone/70 hover:border-bolt/70 hover:text-bolt';
}

/**
 * The "+ PLAYLIST" control. Renders nothing while the playlist maker is off
 * (`COMMUNITY_PLAYLISTS_ON`) or when there is no song to save.
 *
 * **Inside a `⋯` menu, pass `onOpen` and render `<SaveToPlaylistSheet>` OUTSIDE
 * the menu.** A menu closes on a press or an outside click, and a click inside
 * the sheet is outside the menu: a sheet owned by the button would unmount with
 * the menu under the user's finger (STREAM's dialog lives outside for the same reason).
 */
export function SaveToPlaylistButton({
  target,
  size = 'sm',
  onOpen,
}: {
  target: SaveTarget | null;
  size?: Size;
  onOpen?: (target: SaveTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!COMMUNITY_PLAYLISTS_ON || !target) return null;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          // Rows are seek and open buttons: the press must not reach them.
          e.stopPropagation();
          e.preventDefault();
          if (onOpen) onOpen(target);
          else setOpen(true);
        }}
        className={triggerClasses(size)}
        aria-haspopup="dialog"
        aria-label={`Save ${target.label.title} to a music playlist`}
        title="Save to a music playlist"
        data-save-to-playlist
      >
        <span aria-hidden className={`inline-block w-[0.9em] text-center ${size === 'sm' ? 'text-base' : 'text-lg'} leading-none`}>+</span>
        <span className={size === 'sm' ? 'hidden sm:inline' : undefined}>PLAYLIST</span>
      </button>
      {open && <SaveToPlaylistSheet target={target} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * "+ ALBUM TO PLAYLIST" on the album page, beside ⤮ SHUFFLE and DOWNLOAD ALBUM: the
 * same sheet, every song of the album at once (Chad, 2026-12-03). Two songs or more,
 * as those two: one track is not an album, and its row's ⋯ has + PLAYLIST.
 */
export function SaveAlbumButton({ podcast, episodes, truncated }: { podcast: Podcast; episodes: Episode[]; truncated?: boolean }) {
  // The target is taken at the PRESS: a list that changes under an open sheet must
  // not change what the sheet says it adds.
  const [target, setTarget] = useState<AlbumTarget | null>(null);
  // An add under way when the sheet was closed still ends here, so it is never silent.
  const [late, setLate] = useState<string | null>(null);
  if (!COMMUNITY_PLAYLISTS_ON || !isMusicMedium(podcast)) return null;
  const count = episodes.filter((e) => !e.liveStatus).length;
  if (count < 2) return null;
  return (
    <>
      <button
        type="button"
        // `.btn-mini` with bone text, as ⤮ SHUFFLE: muted text read as disabled on a phone.
        className="btn-mini border-bone/60 text-bone"
        onClick={() => { setLate(null); setTarget(albumTarget(podcast, episodes, truncated)); }}
        aria-haspopup="dialog"
        data-save-album
      >
        <span aria-hidden>+</span> ALBUM TO PLAYLIST
        <span className="sr-only">, all {count} songs</span>
      </button>
      <p role="status" className={late ? 'basis-full text-xs text-bone/80' : 'sr-only'} data-album-late>{late}</p>
      {target && <SaveToPlaylistSheet target={target} onClose={() => setTarget(null)} onLate={setLate} />}
    </>
  );
}

/** A row in the sheet: an unpublished draft, or a published playlist of this person. */
type Row =
  | { kind: 'local'; slot: PlaylistDraftSlot; title: string; count: number; npub: string | null }
  | { kind: 'published'; id: string; title: string; count: number; held: number; slotNpub: string };

type RowState = 'busy' | DraftAddOutcome | { refused: string };

/** What the check found: the songs that may go in, the ones that may not, and one reason for a single song. */
type Checked = { ok: SaveTarget[]; refused: CannotAdd[] };

const OUTCOME_TEXT: Record<Exclude<DraftAddOutcome['result'], 'added'>, string> = {
  already: 'Already in it',
  full: 'This playlist is full',
  'not-saved': 'Not saved: this browser refused to store it',
  'not-loaded': 'Could not load this playlist. Try again.',
  gone: 'Nothing added: this playlist is no longer on this device',
};

export function SaveToPlaylistSheet({ target, onClose, onLate }: {
  target: SaveTarget | AlbumTarget;
  onClose: () => void;
  /** What an add came to when it ended after the sheet was closed. */
  onLate?: (text: string) => void;
}) {
  const album = 'songs' in target ? target : null;
  const wholeRefusal = album ? albumRefusal(album) : null;
  const albumCount = album ? album.songs.length + album.cannot.length : 0;
  const identity = useApp((s) => s.identity);
  const npub = identity?.npub ?? null;
  const pubkey = identity?.pubkey ?? null;
  // The guest key's PUBLIC half, read only: looking at this sheet never makes one.
  const guest = useGuestKey();
  const [local, setLocal] = useState<Row[]>([]);
  // `null` while loading; `'failed'` when no list could be read (never "you have none").
  const [published, setPublished] = useState<Row[] | 'failed' | null>(null);
  const [states, setStates] = useState<Record<string, RowState>>({});
  // The playable check runs once per sheet, on the first add. A ref: two presses
  // before the re-render must share one check, which is a request per album song.
  const verdict = useRef<Promise<Checked> | null>(null);
  // The album's check: how many songs are done, and what it refused.
  const [checkedCount, setCheckedCount] = useState(0);
  const [refused, setRefused] = useState<CannotAdd[]>([]);
  const [naming, setNaming] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newNote, setNewNote] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // The rows a press is working on or has added to, read SYNCHRONOUSLY: `states`
  // is the render's copy, so a second tap before the re-render saw nothing, added
  // again, got "already", and showed "Already in it" over a real add.
  const claimed = useRef<Set<string>>(new Set());
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // The same for CREATE: two presses before the re-render made two drafts.
  const creating = useRef(false);
  // Where focus goes after CREATE: the name form unmounts with the focused CREATE
  // in it, and focus left on <body> is outside the sheet, so Escape and Tab stopped working.
  const newBtnRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (refocus && !naming) { newBtnRef.current?.focus(); setRefocus(false); }
  }, [refocus, naming]);

  // The unpublished drafts on this device.
  useEffect(() => {
    if (npub) moveGuestNewDrafts(npub);
    const rows: Row[] = [];
    for (const { slot, cache } of storage.playlistDraft.list(npub)) {
      const isDefault = slot === 'default';
      if (!isDefault && !isNewDraftSlot(slot)) continue;
      const d = cache.draft;
      // The maker's default slot is shown only when something is in it.
      if (isDefault && !d.title.trim() && !d.songs.length) continue;
      rows.push({ kind: 'local', slot, title: d.title.trim() || 'Untitled playlist', count: d.songs.length, npub });
    }
    setLocal(rows);
  }, [npub, reload]);

  // The published playlists this person may edit: the account's, and those this
  // browser made with no account (its guest key).
  useEffect(() => {
    if (guest === undefined) return;
    let live = true;
    setPublished(null);
    (async () => {
      const owners: Array<{ hex: string; slotNpub: string }> = [];
      if (pubkey && npub) owners.push({ hex: pubkey, slotNpub: npub });
      if (guest && guest.pubkey !== pubkey) owners.push({ hex: guest.pubkey, slotNpub: guest.npub });
      if (!owners.length) { if (live) setPublished([]); return; }
      const lists = await Promise.all(owners.map((o) => fetchCommunityPlaylists(o.hex)));
      if (!live) return;
      if (lists.every((l) => l === null)) { setPublished('failed'); return; }
      const rows: Row[] = [];
      lists.forEach((l, i) => {
        for (const p of (l ?? []) as CommunityPlaylistSummary[]) {
          rows.push({
            kind: 'published', id: p.id, title: p.title, count: p.songCount,
            held: heldExtra(owners[i].slotNpub, p.id, p.songCount), slotNpub: owners[i].slotNpub,
          });
        }
      });
      setPublished(rows);
    })();
    return () => { live = false; };
  }, [guest, pubkey, npub, reload]);

  /** The playable check, asked once. */
  function playable(): Promise<Checked> {
    if (verdict.current) return verdict.current;
    const p: Promise<Checked> = 'songs' in target
      ? checkAlbumTarget(target, setCheckedCount).then((c) => { setRefused(c.refused); return c; })
      : whyNotPlayable(target.feedGuid, target.itemGuid, target.enclosureUrl ? { enclosureUrl: target.enclosureUrl } : {})
        .then((why) => (why ? { ok: [], refused: [{ title: target.label.title, why }] } : { ok: [target], refused: [] }));
    verdict.current = p;
    return p;
  }

  /** Why nothing may go in: the song's own reason, or one line for a whole album (its songs are listed above). */
  const nothing = (c: Checked) => (c.ok.length ? null : album ? 'No song of this album can go in.' : c.refused[0]?.why ?? null);
  const items = (c: Checked) => c.ok.map((t) => ({ song: { feedGuid: t.feedGuid, itemGuid: t.itemGuid }, label: t.label }));
  const keyOf = (r: Row) => (r.kind === 'local' ? `l:${r.slot}` : `p:${r.id}`);

  async function add(r: Row) {
    const key = keyOf(r);
    if (claimed.current.has(key)) return;
    claimed.current.add(key);
    setStates((s) => ({ ...s, [key]: 'busy' }));
    const c = await playable();
    const why = nothing(c);
    if (why) {
      claimed.current.delete(key);
      setStates((s) => ({ ...s, [key]: { refused: why } }));
      if (!live.current) onLate?.(`${r.title}: ${why}`);
      return;
    }
    const out = r.kind === 'local'
      ? addToLocalDraft(r.npub, r.slot, items(c))
      : await addToPublished(r.slotNpub, r.id, items(c));
    // An added row stays claimed (its button reads ✓); any other answer may be pressed again.
    if (out.result !== 'added') claimed.current.delete(key);
    setStates((s) => ({ ...s, [key]: out }));
    if (!live.current) onLate?.(`${r.title}: ${'room' in out ? albumAddText(out, c.ok.length) : OUTCOME_TEXT[out.result]}`);
    if (out.result === 'added') {
      const n = out.added;
      if (r.kind === 'local') setLocal((rows) => rows.map((x) => (keyOf(x) === key && x.kind === 'local' ? { ...x, count: x.count + n } : x)));
      else setPublished((rows) => Array.isArray(rows) ? rows.map((x) => (keyOf(x) === key && x.kind === 'published' ? { ...x, held: x.held + n } : x)) : rows);
    }
  }

  async function create() {
    const title = newTitle.trim();
    if (!title) { setNewNote('Give the playlist a name.'); return; }
    if (title.length > MAX_TITLE_LEN) { setNewNote(`The name can be up to ${MAX_TITLE_LEN} characters.`); return; }
    // The title is published later: a pasted key must not go into it.
    if (textHoldsSecret(title)) { setNewNote('That looks like a secret key. Do not put it in a playlist name.'); return; }
    if (creating.current) return;
    creating.current = true;
    const late = (text: string) => { if (!live.current) onLate?.(`${title}: ${text}`); };
    try {
      setNewNote(album ? 'Checking the songs…' : 'Checking the song…');
      const c = await playable();
      const why = nothing(c);
      if (why) { setNewNote(album ? why : `This song cannot go in a playlist: ${why}`); late(why); return; }
      // Signed in or out during the check: the draft would go to the account of the press,
      // or to the guest drafts, which the next sign-in takes.
      if ((useApp.getState().identity?.npub ?? null) !== npub) {
        const moved = 'Not added: the account changed. Press CREATE again.';
        setNewNote(moved); late(moved); return;
      }
      const slot = startDraftWith(npub, title, items(c));
      if (!slot) { setNewNote('Not saved: this browser refused to store it.'); late('Not saved: this browser refused to store it'); return; }
      late(`Added ${c.ok.length === 1 ? '1 song' : `${c.ok.length} songs`}`);
      claimed.current.add(`l:${slot}`);
      setNaming(false); setNewTitle(''); setNewNote(null); setRefocus(true);
      setStates((s) => ({ ...s, [`l:${slot}`]: { result: 'added', added: c.ok.length, already: 0, room: 0 } }));
      setReload((n) => n + 1);
    } finally {
      creating.current = false;
    }
  }

  // The songs the check let in: what an album row's outcome counts against.
  const verdictCount = album ? album.songs.length - refused.length : 1;
  // The moving count is not announced song by song: a screen reader hears one line.
  const checking = album && (
    <>
      <span className="sr-only">Checking the songs…</span>
      <span aria-hidden>Checking {Math.min(checkedCount, album.songs.length)} of {album.songs.length}…</span>
    </>
  );

  function statusText(r: Row) {
    const st = states[keyOf(r)];
    if (!st) return null;
    if (st === 'busy') return <span className="text-[11px] text-muted">{album ? checking : '…'}</span>;
    if ('refused' in st) return <span className="text-[11px] text-muted">{st.refused}</span>;
    if (st.result === 'added') return (
      // A whole line in amber is 2:1 on the light theme's cream: the mark only.
      <span className={`text-[11px] ${album ? 'text-bone' : 'text-bolt'}`} data-added>{album ? <><span className="text-bolt">✓</span> {albumAddText(st, verdictCount)}</> : '✓ ADDED'}</span>
    );
    if (album && 'room' in st) return <span className="text-[11px] text-muted">{albumAddText(st, verdictCount)}</span>;
    return <span className="text-[11px] text-muted">{OUTCOME_TEXT[st.result]}</span>;
  }

  // The outcome of + ADD is a status message (WCAG 4.1.3): a live region that is
  // ALWAYS rendered, so a screen reader announces the text when it changes. A
  // region mounted together with its text is often not announced at all.
  function status(r: Row) {
    return <p role="status">{statusText(r)}</p>;
  }

  function rowLine(r: Row) {
    if (r.kind === 'local') {
      return r.count >= MIN_SONGS
        ? `${r.count} songs · not published`
        : `${r.count} of ${MIN_SONGS} songs · not published`;
    }
    return r.held > 0 ? `${r.count} songs · +${r.held} not saved` : `${r.count} songs · published`;
  }

  function renderRow(r: Row) {
    const st = states[keyOf(r)];
    const isAdded = !!st && typeof st === 'object' && 'result' in st && st.result === 'added';
    return (
      <li key={keyOf(r)} className="flex items-center gap-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{r.title}</p>
          <p className="truncate text-xs text-muted">{rowLine(r)}</p>
          {status(r)}
        </div>
        <button
          type="button"
          className="btn-mini min-w-[4.5rem] shrink-0"
          onClick={() => add(r)}
          // aria-disabled, never `disabled`: a button that becomes disabled drops
          // focus to <body>, outside the sheet, and Escape stops closing it.
          // `add` ignores a press while busy or once added.
          aria-disabled={st === 'busy' || isAdded}
          aria-label={isAdded ? `Added to ${r.title}` : `Add to ${r.title}`}
        >
          {isAdded ? '✓' : '+ ADD'}
        </button>
      </li>
    );
  }

  return (
    // A React event from inside a portal still bubbles up the COMPONENT tree, and
    // this sheet is mounted inside list rows whose own press plays the track: a
    // CREATE or ADD here started playback behind the sheet. Nothing pressed in
    // the sheet may reach the row. `contents` keeps the span out of the layout.
    <span
      className="contents"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
    <ModalShell onClose={onClose} label="Save to a music playlist" className="w-full max-w-md [--modal-pad:1rem]" closeButton clearsPlayer={false}>
      <div className="px-4 pt-4 pb-5">
        <h2 className="font-display text-xl">Save to a music playlist</h2>
        {'songs' in target ? (
          // The count keeps its place. It is the ALBUM's, so the songs that go in and the
          // ones listed below as refused add up to it.
          <p className="mt-1 flex gap-1 text-xs text-muted">
            <span className="truncate">{target.title}</span>
            <span className="shrink-0">· {albumCount === 1 ? '1 song' : `${albumCount} songs`}</span>
          </p>
        ) : (
          <p className="truncate text-xs text-muted mt-1">
            {target.label.title}{target.label.artist ? ` · ${target.label.artist}` : ''}
          </p>
        )}
        {album && (
          <>
            {wholeRefusal && <p className="mt-3 text-sm text-bone/80" data-album-refusal>{wholeRefusal.text}</p>}
            {album.truncated && !wholeRefusal && <p className="mt-2 text-xs text-bone/70" data-album-cut>{ALBUM_CUT_LINE}</p>}
            {/* Always rendered: what the check refuses is announced when it lands. */}
            <div role="status"><CannotAddList items={wholeRefusal ? wholeRefusal.list : [...album.cannot, ...refused]} /></div>
          </>
        )}
        {!wholeRefusal && (
        <>
        <p className="text-xs text-bone/70 mt-3 leading-relaxed">
          Songs are kept on this device. Nothing is published until you open the playlist
          in PLAYLISTS and press PUBLISH or SAVE. A new playlist needs {MIN_SONGS} songs.
        </p>

        <div className="mt-4">
          {naming ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => { e.preventDefault(); void create(); }}
            >
              <input
                className="input flex-1 min-w-0"
                value={newTitle}
                onChange={(e) => { setNewTitle(e.target.value); setNewNote(null); }}
                placeholder="Playlist name"
                aria-label="New playlist name"
                maxLength={MAX_TITLE_LEN}
                autoFocus
              />
              <button type="submit" className="btn-bolt btn-compact shrink-0">CREATE</button>
              {/* A live region, always rendered (WCAG 4.1.3): "Checking the song…" and each
                  refusal are announced. Hidden while empty, so the form keeps its height. */}
              <p role="status" className={newNote ? 'w-full text-xs text-muted' : 'sr-only'}>{newNote}</p>
            </form>
          ) : (
            <button ref={newBtnRef} type="button" className="btn-mini" onClick={() => setNaming(true)} data-new-playlist>
              + NEW MUSIC PLAYLIST
            </button>
          )}
        </div>

        <h3 className="text-[11px] uppercase tracking-widest text-muted mt-5">On this device</h3>
        {local.length ? (
          <ul className="divide-y divide-bone/10">{local.map(renderRow)}</ul>
        ) : (
          <p className="text-xs text-muted py-2">No unpublished music playlists on this device.</p>
        )}

        {(identity || guest) && (
          <>
            <h3 className="text-[11px] uppercase tracking-widest text-muted mt-5">Published</h3>
            {published === null ? (
              <p className="text-xs text-muted py-2">Loading your music playlists…</p>
            ) : published === 'failed' ? (
              <p className="text-xs text-muted py-2">
                Could not load your music playlists.{' '}
                <button type="button" className="btn-inline" onClick={() => setReload((n) => n + 1)}>Try again</button>
              </p>
            ) : published.length ? (
              <ul className="divide-y divide-bone/10">{published.map(renderRow)}</ul>
            ) : (
              <p className="text-xs text-muted py-2">You have not published a music playlist yet.</p>
            )}
          </>
        )}
        </>
        )}
      </div>
    </ModalShell>
    </span>
  );
}
