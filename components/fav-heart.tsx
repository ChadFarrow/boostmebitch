'use client';
import { useEffect, useState } from 'react';
import type {
  Episode,
  Podcast,
  FavoriteEpisode,
  FavoritePodcast,
  ValueTimeSplit,
} from '@/lib/types';
import { BRAND } from '@/lib/brand';
import { useApp } from '@/lib/store';
import { favoritesMode, requestFavoritesSync } from '@/lib/nostr';
import { favoriteIdsFor, isPlaylistMedium, itemFavoriteMedium, targetWord, trackFavoriteMedium } from '@/lib/util';
import { cachedPodcastByGuid, warmPodcastCache } from '@/lib/podcast-meta';
import { looksLikeFeedGuid } from '@/lib/nostr/favorites-list';
import { communityIdFromFeedUrl } from '@/lib/curated-playlists';
import { followAt, sameFeedAddress } from '@/lib/new-music';
import { setArtistFollow, useArtistFollows } from '@/lib/use-artist-follows';
import { deviceFeedKey, deviceHeartKey, dropDeviceFavorite, setDeviceFavorite, useDeviceFavorite } from '@/lib/device-favorites';

// The ♡ / ♥ favorite toggle. Lives in its own module (rather than lists.tsx)
// because several unrelated surfaces render it — the podcast rows + show header
// in lists.tsx, the episode list and detail view, the fullscreen player, and the
// podroll row — and having podroll reach into lists.tsx for it while lists.tsx
// imports <Podroll> made a module cycle. `size`: 'sm' is the slim chip used in
// list rows; 'md' matches .btn-ghost dimensions; 'tile' is the `.tile` shape
// the three action rows are built from (show header, episode page, fullscreen
// player).
//
// Both shows and episodes go into ONE Nostr list, so both toggles schedule the
// same `requestFavoritesSync`. See lib/nostr/favorites.ts.

// 'tile' is the episode page's action-row shape: `.tile` from globals.css —
// glyph over word, 52px, full width of its grid cell — with the heart's own
// ON colours layered on. The word is always shown at this size; the tile is
// as wide as its neighbours whatever it says.
//
// 'quiet' is a text control with no box, for a secondary row that must not read
// as a second row of buttons (the clip page; Chad, 2026-12-17: "add some features
// to the clip pages but also keep them simple"). Small type, muted until ON, the
// word kept at every width (two bare ♡ would not say which is which), and a
// 44px touch height on a phone (24 on a pointer screen) from min-h, not padding.
type Size = 'sm' | 'md' | 'tile' | 'quiet';

// `flex-shrink-0` is in the BASE string on purpose — a fixed-size control should
// not squash. The mobile fix is making it SMALL (the 'sm' chip drops its word
// below sm:), not making it shrinkable.
//
// Touch target comes from min-h/min-w rather than padding: adding `py` to 'sm'
// would change the chip on DESKTOP too, visibly, at lists.tsx (favorite-episode
// rows) and podroll.tsx, where it is `self-center` and ~18px tall.
function heartClasses(isFav: boolean, size: Size) {
  if (size === 'tile') {
    return `tile ${isFav ? 'border-nostr text-nostr [@media(hover:hover)]:hover:border-nostr [@media(hover:hover)]:hover:bg-nostr/10' : '[@media(hover:hover)]:hover:border-nostr/70 [@media(hover:hover)]:hover:text-nostr'}`;
  }
  if (size === 'quiet') {
    return `inline-flex items-center gap-1 px-1 font-mono uppercase tracking-wider text-xs leading-none min-h-11 sm:min-h-6 flex-shrink-0 transition active:translate-y-px ${
      isFav ? 'text-nostr' : 'text-muted [@media(hover:hover)]:hover:text-nostr'
    }`;
  }
  return `inline-flex items-center justify-center font-mono uppercase tracking-wider border transition active:translate-y-px flex-shrink-0 ${
    size === 'md'
      ? 'gap-1.5 px-2.5 py-2 text-sm sm:gap-2 sm:px-4'
      : 'gap-1.5 px-3 text-xs leading-none min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0'
  } ${
    isFav
      ? 'border-nostr text-nostr [@media(hover:hover)]:hover:bg-nostr/10'
      : 'border-bone/40 text-bone/70 [@media(hover:hover)]:hover:border-nostr/70 [@media(hover:hover)]:hover:text-nostr'
  }`;
}

/**
 * What a feed heart's name says it saves: "Favorite album" on an album row, not
 * "Favorite podcast" (UI review, 2026-12-08). `targetWord`'s word, with SHOW
 * read as "podcast", the word these hearts always used for a show.
 */
function heartLabel(podcast: Pick<Podcast, 'medium'>): string {
  // `targetWord` reads the medium alone, so a stored favorite (no full Podcast
  // yet) gets the same word as the feed it names.
  const w = targetWord('feed', podcast as Podcast);
  return w === 'SHOW' ? 'podcast' : w.toLowerCase();
}

/**
 * What stands in the place of a heart when ANOTHER APP saved the entry
 * (`carried`, lib/types.ts): it is a favorite, and there is nothing to press.
 *
 * **NO CONTROL, at any size, and that is the privacy rule** (docs/nostr.md): the
 * entry can be a private one, and this app may not decide where it goes. The
 * same answer /favorites and `<ArtistFollowButton>` give. `HeartButton` picks it,
 * so every heart has it. No box round it at any size: a box is what the buttons
 * beside it have. On a phone the 'sm' chip is the ♥ alone, as the heart is.
 */
function ElsewhereMark({ size, word }: { size: Size; word?: string }) {
  const says = `${word ? `${word.toLowerCase()} ` : ''}in favorites`;
  const box = {
    tile: 'flex-col gap-1 h-[52px] w-full px-1 text-[11px] text-center',
    quiet: 'gap-1 px-1 text-xs min-h-11 sm:min-h-6',
    md: 'gap-1.5 px-2 py-2 text-xs',
    sm: 'gap-1.5 px-1 text-xs min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0',
  }[size];
  return (
    <span
      role="img"
      data-fav-elsewhere
      aria-label={`${says}, saved in another app`}
      title="In your favorites, saved in another app. Change it there."
      className={`inline-flex items-center justify-center flex-shrink-0 font-mono uppercase tracking-wider leading-none text-nostr ${box}`}
    >
      <span className="text-base leading-none">♥</span>
      <span className={size === 'sm' ? 'hidden sm:inline' : undefined}>{says}</span>
    </span>
  );
}

function HeartButton({
  isFav,
  size,
  synced,
  onToggle,
  label,
  word,
  deviceOnly = false,
  waiting = false,
  elsewhere = false,
}: {
  isFav: boolean;
  size: Size;
  synced: boolean;
  onToggle: (e: React.MouseEvent) => void;
  label: string;
  /** Replaces FAVORITE. See `nameTarget` on the exported hearts. */
  word?: string;
  /** Saved on this device until Podcast Index lists the playlist
   *  (`bmb:devfavs`): the title says so instead of claiming a sync. See
   *  `DeviceFavHeart`. */
  deviceOnly?: boolean;
  /** Saved on this device, and Podcast Index lists it, but nobody has said yet
   *  that it may go on the account's list. See the move in `GuidFavHeart`. */
  waiting?: boolean;
  /** Another app's entry (`carried`): said, never offered as a control. */
  elsewhere?: boolean;
}) {
  if (elsewhere) return <ElsewhereMark size={size} word={word} />;
  return (
    <button
      onClick={onToggle}
      aria-pressed={isFav}
      aria-label={isFav ? `Unfavorite ${label}` : `Favorite ${label}`}
      title={
        waiting
          ? 'Unfavorite (saved on this device, not on your Nostr list yet)'
          : deviceOnly
          // "Until", not "only": the favorite moves to the account's list
          // once Podcast Index holds the playlist (`GuidFavHeart`).
          ? (isFav ? 'Unfavorite (saved on this device until Podcast Index lists this playlist)' : 'Favorite on this device (until Podcast Index lists this playlist)')
          : synced
            ? (isFav ? 'Unfavorite (synced to Nostr)' : 'Favorite (syncs to Nostr)')
            : (isFav ? 'Unfavorite' : 'Favorite (sign in with Nostr to sync)')
      }
      className={heartClasses(isFav, size)}
    >
      {/* FIXED-WIDTH GLYPH BOX, and it is the other half of the no-shift rule
          below. Making the word state-independent was not enough: ♥ and ♡ are
          not the same width. Neither is in JetBrains Mono, so each falls back
          per glyph — measured under CDP at both sizes, ♥ is 0.849em and ♡ is
          0.653em, so toggling still resized the chip by ~3.2px at 'sm' and
          ~3.5px at 'md' and still moved BOOST.

          `w-[0.9em]` clears the wider glyph at both sizes and scales with the
          font size, so one value covers 'sm' and 'md'. It is a CAP as much as a
          floor: on a platform whose fallback font is wider than this
          measurement, the glyph overflows the box symmetrically — `text-center`
          — and the chip's width still does not change. A `min-w` would have
          fixed macOS and let the shift straight back in somewhere else. */}
      <span
        className={`inline-block w-[0.9em] text-center ${
          size === 'sm' || size === 'quiet' ? 'text-base leading-none' : 'text-lg leading-none'
        }`}
      >
        {isFav ? '♥' : '♡'}
      </span>
      {/* 'sm' is the list-row chip: at 390px it competes with a BOOST button and
          the episode title inside a ~314px row, and the word alone is ~70px of
          it — so below sm: it collapses to the glyph and leans on the aria-label
          above, which already carries the full meaning. 'md' keeps the word at
          every width: it lives in a full-width cluster and is deliberately
          dimensioned to match .btn-ghost (see the note at the top of this file).
          `hidden` is display:none, so the label is not a flex item and gap-1.5
          contributes nothing — the mobile chip is exactly a 44x44 glyph square. */}
      {/* THE WORD DOES NOT CHANGE WITH STATE, AND THAT IS A LAYOUT RULE, not a
          copy preference. It read FAVORITE / FAVORITED, one character apart, so
          toggling a heart RESIZED THE CHIP — and this control is the last item
          in right-aligned clusters, so the resize pushed its neighbours. In a
          playlist row, favoriting a track shunted that row's BOOST ~11px left
          while every other row's stayed put; in the show header it moved SHARE.
          Reported 2026-08-29 as happening "across the site", which it was: one
          component, every surface. Reserving the wider width would also have
          fixed it, at the cost of ~8px of dead space in every unfavorited chip.

          Dropping the swap costs nothing, because the state was never carried
          by the word: the glyph fills to ♥ and the border and text go magenta.
          That is the argument this file already made for the `word` case, where
          repeating the state in text was the redundancy that made two adjacent
          hearts indistinguishable — it just applies equally when `word` is
          unset. The aria-label is untouched and still spells out the whole
          action ("Unfavorite podcast"), so nothing is lost to a screen reader. */}
      <span className={size === 'sm' ? 'hidden sm:inline' : undefined}>
        {word ?? (size === 'tile' ? 'FAV' : 'FAVORITE')}
      </span>
    </button>
  );
}

/**
 * The `<podcast:medium>` that may be published for a feed, or undefined.
 *
 * **Only what the FEED declared ever reaches the wire.** `Podcast.medium` is
 * populated from Podcast Index (`lib/pi.ts`) or the RSS channel parse
 * (`app/api/feed/route.ts`) — both of those are the feed speaking, and both are
 * fine. What is not fine is this app's own conclusion about a show: a guess
 * published to a shared list is one no other app will ever correct, and the
 * position exists precisely because the list carries podcasts and music at once.
 *
 * The one synthetic value in the codebase is the publisher stub `<HomePage>`
 * builds for a cold restore — `{ id: 0, title: 'Publisher', medium: 'publisher' }`
 * — which is a back-button label, not a declaration. It has no `podcastGuid`, so
 * it can't be favorited today, but that is an accident of an unrelated guard
 * rather than a rule. `id <= 0` means nothing ever resolved this feed, and the
 * only negative-id record whose medium IS a declaration is a stored community
 * playlist.
 */
function declaredMedium(podcast?: Podcast | null): string | undefined {
  // FAIL-CLOSED. `id <= 0` means nothing ever resolved this feed, so its medium
  // is no declaration — with ONE exception: a community playlist is also
  // negative-id (never a Podcast Index record) but its `musicL` comes from our
  // own store, and `communityIdFromFeedUrl` is the test for exactly that.
  if (!podcast) return undefined;
  if (podcast.id <= 0 && !communityIdFromFeedUrl(podcast.url)) return undefined;
  return podcast.medium;
}

/**
 * `nameTarget` makes the button read `♡ SHOW` / `♡ ALBUM` instead of
 * `♡ FAVORITE`. Pass it wherever a show heart and an episode heart sit in the
 * SAME cluster — today that is only the fullscreen player, where the two
 * rendered identical words next to each other and nothing on screen said which
 * one favorited what. Everywhere else a heart is alone in its row and the plain
 * FAVORITE is the better word, so this is opt-in rather than the default.
 */
export function FavHeart({
  podcast,
  size = 'sm',
  nameTarget = false,
}: {
  podcast: Podcast;
  size?: Size;
  nameTarget?: boolean;
}) {
  // A feed with no canonical GUID has no favorite on the shared list. A
  // PLAYLIST without one still gets a heart, saved on this device until PI lists it
  // (`DeviceFavHeart`); anything else gets none.
  return podcast.podcastGuid
    ? <GuidFavHeart podcast={podcast} size={size} nameTarget={nameTarget} />
    : <DeviceFavHeart podcast={podcast} size={size} nameTarget={nameTarget} />;
}

function favoriteFrom(podcast: Podcast, guid: string, addedAt: number): FavoritePodcast {
  return {
    id: podcast.id,
    podcastGuid: guid,
    title: podcast.title,
    author: podcast.author,
    image: podcast.image,
    artwork: podcast.artwork,
    url: podcast.url,
    medium: declaredMedium(podcast),
    addedAt,
  };
}

function GuidFavHeart({ podcast, size, nameTarget }: { podcast: Podcast; size: Size; nameTarget: boolean }) {
  const guid = podcast.podcastGuid!;
  const isFav = useApp((s) => !!s.favorites[guid]);
  const elsewhere = useApp((s) => !!s.favorites[guid]?.carried);
  const addFavorite = useApp((s) => s.addFavorite);
  const removeFavorite = useApp((s) => s.removeFavorite);
  const identity = useApp((s) => s.identity);
  const favoritesSync = useApp((s) => s.favoritesSync);
  const mayAdd = useApp((s) => s.favoritesMayAdd);
  const npub = identity?.npub ?? null;

  // **The move of a device-only favorite to the shared list.** A playlist saved
  // on this device while Podcast Index did not hold it (`DeviceFavHeart`), now
  // rendered from a Podcast Index RECORD: a real feed id and not `isPreview`, so PI answered for
  // this feed, and with it a guid every app resolves. Added through the same
  // `addFavorite` + `requestFavoritesSync` a press uses, then the device entry
  // goes. Signed in it waits for a SETTLED read of the list (`ok`, or `off`,
  // where the list stays on this device anyway): a cycle started on an
  // unhydrated store is how a list gets damaged (docs/nostr.md). And it waits
  // until the list itself says where a favorite goes (`mayAddUnasked`): nobody
  // pressed anything here, so the move never makes a list, and never adds to an
  // empty one that states no mode. The account's stored mode is not the test: the
  // app writes 'public' there by itself for an empty list, and until 2026-12-26
  // this published a public list for an account that never chose. The reader's
  // next ♡ makes the list, and the move follows it. A BMB-hosted
  // playlist (negative id) never moves: its rows always carry the guid, so no
  // device entry is ever made for one.
  // `!isPreview` as well as the id: a record built from RSS is never PI's
  // answer, whatever id a future builder gives it.
  const moveKey = podcast.id > 0 && !podcast.isPreview ? deviceFeedKey(podcast.url) : null;
  const held = useDeviceFavorite(npub, moveKey);
  useEffect(() => {
    if (!held || !moveKey) return;
    // An entry moves only for its own account. `addFavorite` writes for the account
    // of the store, which can be a step ahead of this render.
    if ((useApp.getState().identity?.npub ?? null) !== npub) return;
    // 'off' as the MODE too: the settings of another device can make it 'public'
    // under a status that still says 'off', and then the cycle would publish.
    const local = !identity || (favoritesSync === 'off' && favoritesMode(identity.npub) === 'off');
    // And a yes under another setting is no yes: see `favoritesMayAdd`.
    if (!local && !(favoritesSync === 'ok' && mayAdd && mayAdd === favoritesMode(identity.npub))) return;
    if (!useApp.getState().favorites[guid]) {
      addFavorite(favoriteFrom(podcast, guid, held.addedAt || Date.now()));
      requestFavoritesSync(identity);
    }
    dropDeviceFavorite(npub, moveKey);
  }, [held, moveKey, guid, identity, npub, favoritesSync, mayAdd, addFavorite, podcast]);

  // While the move waits, the playlist IS saved: an empty heart would read as a
  // lost save. A press takes it off this device and publishes nothing.
  const waiting = !!held && !isFav;

  function toggle(e: React.MouseEvent) {
    // Cards and rows that embed this heart are themselves clickable (play /
    // open the show), so the toggle must not bubble.
    e.stopPropagation();
    e.preventDefault();
    if (waiting && moveKey) {
      dropDeviceFavorite(npub, moveKey);
      return;
    }
    if (isFav) {
      removeFavorite(guid);
    } else {
      addFavorite(favoriteFrom(podcast, guid, Date.now()));
    }
    requestFavoritesSync(identity);
  }

  return (
    <HeartButton
      isFav={isFav || waiting}
      size={size}
      synced={!!identity && !waiting}
      waiting={waiting}
      onToggle={toggle}
      label={waiting ? 'playlist on this device' : heartLabel(podcast)}
      word={nameTarget ? targetWord('feed', podcast) : undefined}
      elsewhere={elsewhere}
    />
  );
}

/**
 * The favorites map indexed by `deviceFeedKey` of each feed URL, built once per
 * map. The store's selectors run on every store change (playback ticks among
 * them), so a per-heart scan of a 500-entry library with a URL parse each was
 * the cost to avoid.
 */
const byFeedKey = new WeakMap<object, Map<string, FavoritePodcast>>();
function favoritesByFeedKey(favorites: Record<string, FavoritePodcast>): Map<string, FavoritePodcast> {
  let index = byFeedKey.get(favorites);
  if (!index) {
    index = new Map();
    for (const f of Object.values(favorites)) {
      const k = deviceFeedKey(f.url);
      if (k && !index.has(k)) index.set(k, f);
    }
    byFeedKey.set(favorites, index);
  }
  return index;
}

/**
 * The heart of a PLAYLIST that Podcast Index does not hold, saved ON THIS DEVICE
 * ONLY (`bmb:devfavs`, lib/device-favorites.ts). Chad, 2026-11-29: every
 * community playlist gets a heart, in PI or not; "worst case scenario they stay
 * local to Boost Me Bitch".
 *
 * Nothing here reaches Nostr: with no guid any app can resolve, the shared list
 * has no way to name this feed (`DeviceFavorite` in lib/types.ts). It shows on
 * /favorites under its own heading, and moves to the shared list by itself once
 * a Podcast Index record for the feed is rendered (`GuidFavHeart`).
 *
 * **The same feed may already be a REAL favorite.** Under a Podcast Index rate
 * limit every playlist row is built from its RSS, with no guid, including the
 * ones PI holds and the reader favorited on an earlier load. So the heart first
 * looks for a favorite with this feed URL: filled, and a press removes THAT
 * favorite, rather than an empty heart over a real favorite whose press would
 * save a second copy here.
 */
function DeviceFavHeart({ podcast, size, nameTarget }: { podcast: Podcast; size: Size; nameTarget: boolean }) {
  const identity = useApp((s) => s.identity);
  const removeFavorite = useApp((s) => s.removeFavorite);
  const npub = identity?.npub ?? null;
  const key = deviceHeartKey(podcast);
  const held = useDeviceFavorite(npub, key);
  const real = useApp((s) => (key ? favoritesByFeedKey(s.favorites).get(key) : undefined));

  if (!key) return null;

  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    if (real) {
      removeFavorite(real.podcastGuid);
      requestFavoritesSync(identity);
      return;
    }
    setDeviceFavorite(npub, podcast, !held);
  }

  return (
    <HeartButton
      isFav={!!real || !!held}
      size={size}
      synced={!!identity && !!real}
      deviceOnly={!real}
      onToggle={toggle}
      label={real ? 'playlist' : 'playlist on this device'}
      word={nameTarget ? targetWord('feed', podcast) : undefined}
      elsewhere={!!real?.carried}
    />
  );
}

/**
 * ♡ ARTIST — follow the album's artist (its publisher feed) for Music ›
 * Following. **A Boost Me Bitch follow, on this device only — never a
 * favorite** (the owner's choice, 2026-11-15, until cross-app artist
 * favorites are decided): it writes `bmb:artists:<npub>` and nothing reaches
 * Nostr, so an artist feed Podcast Index does not hold (every Wavlake artist,
 * on 2026-11-15) can be followed without putting an entry no other app can open
 * on the shared kind:10333 list. That is also why it needs no Podcast Index
 * lookup: it stores the feed URL the album names.
 *
 * **The artist is that ADDRESS, never the guid the album names beside it**
 * (`followAt`, `withArtistFollow`). A guid here is the album's word about
 * another feed: a wrong or copied one lit this chip for an artist the reader
 * does not follow, and two presses put that artist in place of the real one.
 *
 * Same chip as `<FavHeart>` (`heartClasses`, the fixed glyph box), so the
 * album page's two hearts look alike; the title and label say where it goes.
 * An artist already in the reader's FAVORITES (a publisher feed hearted from
 * search) is shown as a stamp instead: Music › Following has it already, and this
 * chip must not remove a shared favorite.
 */
export function ArtistFollowChip({
  feedGuid,
  feedUrl,
  artistName,
}: {
  feedGuid: string;
  feedUrl: string;
  artistName?: string;
}) {
  const npub = useApp((s) => s.identity?.npub ?? null);
  const inFavorites = useApp((s) =>
    // By the address too, once this device knows it. The guid alone is the album's word.
    Object.values(s.favorites).some((f) => f.medium?.toLowerCase() === 'publisher'
      && (f.url ? sameFeedAddress(f.url, feedUrl) : f.podcastGuid?.toLowerCase() === feedGuid.toLowerCase())),
  );
  const follows = useArtistFollows(npub);
  const [unsaved, setUnsaved] = useState(false);
  const own = followAt(follows, feedUrl);
  const following = !!own;
  // The key the follow had, so a slip and a second press put the same one back:
  // what Music › Following has seen of an artist is kept under it.
  const [had, setHad] = useState<string>();
  const who = artistName || 'this artist';

  if (inFavorites) {
    return (
      <span className="stamp text-nostr border-nostr/60" title={`${who} is in your favorites. Music › Following shows the new albums.`}>
        ♥ ARTIST IN FAVORITES
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-artist-follow>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (own) setHad(own.feedGuid);
          setUnsaved(!setArtistFollow(npub, { feedGuid: had, feedUrl, title: artistName }, !own));
        }}
        aria-pressed={following}
        aria-label={following ? `Stop following ${who}` : `Follow ${who} for new music`}
        title={
          following
            ? 'Stop following. New albums from this artist show on Music › Following.'
            : `Follow for new albums on Music › Following. Kept in ${BRAND.displayName} on this device; not added to your shared favorites.`
        }
        className={heartClasses(following, 'sm')}
      >
        <span className="inline-block w-[0.9em] text-center text-base leading-none">{following ? '♥' : '♡'}</span>
        <span>ARTIST</span>
      </button>
      {unsaved && <span className="text-[11px] text-muted">This device could not save that.</span>}
    </span>
  );
}

/**
 * The same toggle for a single episode. `podcast` supplies the parent feed's
 * guid and URL, which the episode itself often doesn't carry — PI's
 * /episodes/byguid needs `podcastguid`, so an episode favorite with no parent
 * feed is unresolvable on any other device and is not offered at all.
 */
/**
 * The heart for a row on the favorites list itself, where the entry is ALREADY
 * a `FavoriteEpisode`.
 *
 * Separate from {@link FavEpisodeHeart} because that one builds a favorite out
 * of an `Episode` + its parent `Podcast`, and the favorites list has neither —
 * it has the stored row. Reconstructing a synthetic `Episode` just to hand it
 * back would drop whatever the stored row knows that an `Episode` has no field
 * for (the medium hint another app wrote, most obviously), so an unfavorite
 * followed by a re-favorite would quietly downgrade the entry. Re-adding the
 * stored object verbatim is lossless.
 *
 * `addedAt` is deliberately NOT restamped: the row keeps its place in the list
 * instead of jumping to the top, which is what you want when the toggle was a
 * misfire.
 */
export function FavEpisodeRowHeart({
  favorite,
  size = 'sm',
}: {
  favorite: FavoriteEpisode;
  size?: Size;
}) {
  const isFav = useApp((s) => !!favorite.itemGuid && !!s.favoriteEpisodes[favorite.itemGuid]);
  const elsewhere = useApp((s) => !!s.favoriteEpisodes[favorite.itemGuid]?.carried);
  const addFavoriteEpisode = useApp((s) => s.addFavoriteEpisode);
  const removeFavoriteEpisode = useApp((s) => s.removeFavoriteEpisode);
  const identity = useApp((s) => s.identity);

  function toggle(e: React.MouseEvent) {
    // The row is clickable (it opens the show), so the toggle must not bubble.
    e.stopPropagation();
    e.preventDefault();
    if (isFav) removeFavoriteEpisode(favorite.itemGuid);
    else addFavoriteEpisode(favorite);
    requestFavoritesSync(identity);
  }

  return (
    <HeartButton isFav={isFav} size={size} synced={!!identity} onToggle={toggle} label="episode" elsewhere={elsewhere} />
  );
}

/**
 * The feed-row twin of {@link FavEpisodeRowHeart}, for a row on the favorites
 * list that is ALREADY a `FavoritePodcast`.
 *
 * Separate from {@link FavHeart} for the same reason the episode pair is split:
 * that one builds a favorite out of a `Podcast`, and an unresolved row has no
 * `Podcast` — it has a guid, an `addedAt`, and possibly a `medium` hint another
 * app wrote, which is a field `Podcast` has no home for and `declaredMedium`
 * cannot recover. Round-tripping through `<FavHeart>` would therefore let an
 * unfavorite-then-refavorite silently downgrade the entry to a bare guid, and
 * for a feed Podcast Index has never indexed that hint is the ONLY description
 * of it that will ever exist. Re-adding the stored object verbatim is lossless.
 *
 * `addedAt` is deliberately NOT restamped, so a misfired toggle leaves the row
 * where it was instead of bubbling it to the top of a recent-sorted list.
 */
export function FavFeedRowHeart({
  favorite,
  size = 'sm',
}: {
  favorite: FavoritePodcast;
  size?: Size;
}) {
  const isFav = useApp((s) => !!favorite.podcastGuid && !!s.favorites[favorite.podcastGuid]);
  const elsewhere = useApp((s) => !!s.favorites[favorite.podcastGuid]?.carried);
  const addFavorite = useApp((s) => s.addFavorite);
  const removeFavorite = useApp((s) => s.removeFavorite);
  const identity = useApp((s) => s.identity);

  function toggle(e: React.MouseEvent) {
    // The row may be clickable (it opens the show), so the toggle must not
    // bubble — the unresolved row is inert today, but that is not a property
    // this component should depend on its caller keeping.
    e.stopPropagation();
    e.preventDefault();
    if (isFav) removeFavorite(favorite.podcastGuid);
    else addFavorite(favorite);
    requestFavoritesSync(identity);
  }

  return (
    <HeartButton isFav={isFav} size={size} synced={!!identity} onToggle={toggle} label={heartLabel(favorite)} elsewhere={elsewhere} />
  );
}

/**
 * Whether `<FavEpisodeHeart>` would draw this episode filled — the same
 * expression, so a surface that shows the state without the control (the
 * episode row's ♥ mark on a phone, where the heart is inside its `⋯` menu)
 * cannot disagree with the heart.
 */
/**
 * Whether `<FavEpisodeHeart>` renders at all: both halves of the identifier,
 * the item guid to name it and the feed guid to find it. Exported so the
 * episode row's `⋯` menu can tell it would open empty without mounting the
 * heart to find out.
 */
export function canFavoriteEpisode(episode: Episode, podcast?: Podcast | null): boolean {
  return !!favoriteIdsFor(episode, podcast);
}

export function useEpisodeFavorited(episode: Episode): boolean {
  const itemGuid = episode.guid;
  return useApp((s) => !!itemGuid && !!s.favoriteEpisodes[itemGuid]);
}

/**
 * `<FavEpisodeHeart>`'s album prefetch, COALESCED: every heart that mounts in
 * the same 50 ms adds its album here, and one `warmPodcastCache` call (one
 * batch request per 100 guids) reads them all. The batch route is limited to
 * 30 requests a minute per IP and favorites hydration needs it too, so one
 * request per heart would let a page of note cards spend that budget.
 * `parentReads` holds every guid queued or in flight, so a remount (or a
 * second heart for the same album) does not ask twice before the cache has
 * the answer.
 */
const parentReads = new Set<string>();
let parentQueue: string[] = [];
let parentTimer: ReturnType<typeof setTimeout> | null = null;
function prefetchParent(guid: string): void {
  if (parentReads.has(guid) || cachedPodcastByGuid(guid) !== undefined) return;
  parentReads.add(guid);
  parentQueue.push(guid);
  parentTimer ??= setTimeout(() => {
    const guids = parentQueue;
    parentQueue = [];
    parentTimer = null;
    // The batch door, not `resolvePodcastByGuid`: a warm-up never trips the
    // tab-wide PI breaker on a 5xx (`warmPodcastCache` says why), and it
    // caches the same three-state answer the press reads.
    void warmPodcastCache(guids).finally(() => { for (const g of guids) parentReads.delete(g); });
  }, 50);
}

export function FavEpisodeHeart({
  episode,
  podcast,
  size = 'sm',
  nameTarget = false,
}: {
  episode: Episode;
  podcast?: Podcast | null;
  size?: Size;
  /** See the note on {@link FavHeart}. */
  nameTarget?: boolean;
}) {
  const ids = favoriteIdsFor(episode, podcast);
  const itemGuid = ids?.itemGuid;
  const feedGuid = ids?.feedGuid;
  /**
   * **The container feed is not always the item's parent.**
   *
   * Every surface that existed when this component was written showed episodes
   * OF the feed it was handed, so copying that feed's `url`, `medium`, title and
   * art onto the favorite was the same thing as reading them off the parent. A
   * `musicL` playlist breaks that: it lists tracks that live in hundreds of
   * OTHER feeds, so the container's URL is the playlist's and its medium is
   * `musicl`, and both would be published as facts about the TRACK — to a
   * shared kind:10333 event other apps read, with no undo.
   *
   * The episode's own `podcastGuid` (which `buildEpisode` fills from PI) is the
   * discriminator. Where it agrees with the container — which is every existing
   * caller — the output below is byte-identical to what it always was, so this
   * is not a change to the favorites wire for any surface shipping today.
   *
   * It lives here rather than as a prop at the call site because a prop is
   * something a future surface can forget to pass, and the cost of forgetting
   * is silent and unrecoverable.
   *
   * **A list feed is never the parent, not even by fallback** (`favoriteIdsFor`,
   * the rule `downloadParentFeed` and `payableValue` use). Until 2026-12-10 a
   * track on a playlist that named no feed of its own took the PLAYLIST's guid
   * here, and with it the playlist's URL, title, cover and `musicl`: a guessed
   * item published to kind:10333 for good. Such a track now has no heart, and
   * the favorite's `feedId` is the track's own (the route stamped the
   * playlist's on 66 of 67 rows), so `/favorites` opens the album.
   */
  const containerIsParent = !!ids?.containerIsParent;
  const isFav = useEpisodeFavorited(episode);
  const elsewhere = useApp((s) => !!itemGuid && !!s.favoriteEpisodes[itemGuid]?.carried);
  const addFavoriteEpisode = useApp((s) => s.addFavoriteEpisode);
  const removeFavoriteEpisode = useApp((s) => s.removeFavoriteEpisode);
  const identity = useApp((s) => s.identity);

  /**
   * **A track on a PLAYLIST: fetch its album's record before the press.** The
   * playlist cannot give the track a medium (it is not the parent), and the
   * row carries none, so a heart pressed here saved no medium: the song sat
   * under MEDIUM UNKNOWN and SHUFFLE skipped it (Chad, 2026-11-26; display
   * fixed by `useParentFeeds`). This reads the album's Podcast Index record
   * into the cache once, so the press below can take its medium SYNCHRONOUSLY.
   * The press never waits and never patches a saved row afterwards: a late
   * patch is a second write to kind:10333. A miss (not cached yet, PI does not
   * hold it, no medium) saves no medium, as before.
   *
   * Only on a list container, so a show or album page (the parent itself)
   * asks for nothing. Hearts that mount together share one `/api/by-guid/batch`
   * request (`prefetchParent`), then the 7-day cache.
   */
  const prefetchGuid = !containerIsParent && !isFav && podcast && isPlaylistMedium(podcast)
    && feedGuid && looksLikeFeedGuid(feedGuid) ? feedGuid : null;
  useEffect(() => {
    if (prefetchGuid) prefetchParent(prefetchGuid);
  }, [prefetchGuid]);

  // Same rule as <FavHeart>: no canonical identifier, no heart. An episode
  // needs both halves — the item guid to name it and the feed guid to find it.
  if (!ids || !itemGuid || !feedGuid) return null;

  function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();
    if (isFav) {
      removeFavoriteEpisode(itemGuid!);
    } else {
      const fav: FavoriteEpisode = {
        itemGuid: itemGuid!,
        feedGuid: feedGuid!,
        feedId: ids?.feedId,
        feedUrl: containerIsParent ? podcast?.url : undefined,
        title: episode.title,
        podcastTitle: episode.feedTitle || (containerIsParent ? podcast?.title : undefined),
        image: episode.image || episode.feedImage
          || (containerIsParent ? podcast?.image : undefined),
        enclosureUrl: episode.enclosureUrl,
        datePublished: episode.datePublished,
        // The PARENT FEED's medium — Podcasting 2.0 has no per-item one. Read
        // off `podcast` only when that feed really is the parent (see
        // `containerIsParent` above), else off the parent's own Podcast Index
        // record when it is already cached (the prefetch above). Never fetched
        // here, and never a list or publisher medium (`itemFavoriteMedium`).
        medium: itemFavoriteMedium(
          (containerIsParent ? declaredMedium(podcast) : undefined)
            ?? declaredMedium(cachedPodcastByGuid(feedGuid!)),
        ),
        addedAt: Date.now(),
      };
      addFavoriteEpisode(fav);
    }
    requestFavoritesSync(identity);
  }

  return (
    <HeartButton
      isFav={isFav}
      size={size}
      synced={!!identity}
      onToggle={toggle}
      label="episode"
      word={nameTarget ? targetWord('item', podcast) : undefined}
      elsewhere={elsewhere}
    />
  );
}

/**
 * The heart for a TRACK a show played — one `<podcast:valueTimeSplit>` window,
 * as rendered by a track row of `<EpisodeContents>`.
 *
 * **Two surfaces build one of these, and the second has no timeline.**
 * `<LivePlayedTracks>` renders the blocks a LIVE show has put on air, which
 * `lib/v4v/live-value.ts` normalizes into this same synthetic window shape — so
 * favoriting a song off a live broadcast, off a DJ set's track list, or off the
 * artist's own album all produce the *same entry*, which is the point. Nothing
 * below needs to know which one it is, and nothing below should learn: a rule
 * that reads the show doing the playing is a rule that would have to be told
 * about the next surface too.
 *
 * **It binds to the window, not to the row's position in the list.** That list
 * interleaves windows with chapters, and a chapter row never gets one of these:
 * `mergeEpisodeContents` maps nothing between the two, so the `split` handed in
 * here is always the one the row was built from. See `<EpisodeContents>`.
 *
 * The favorite it writes points at the **artist's own release**, not at the
 * episode that played it: `remoteItem` carries a `feedGuid`/`itemGuid` pair
 * naming the track on the album feed it lives on, which is precisely the two
 * halves `<FavEpisodeHeart>` refuses to work without. So this is the same
 * `FavoriteEpisode` every other episode heart writes and goes onto the same
 * kind:10333 list — favoriting a song off a DJ set and favoriting it off the
 * artist's album produce the *same entry*, which is the point. Nothing about
 * the show doing the playing is recorded, and nothing should be.
 *
 * **A window that Podcast Index couldn't resolve still gets a heart.** Title
 * and cover come from resolution and are merely nice; the identifiers come off
 * the wire and are the whole record. Withholding the control until PI has
 * crawled the album would hide it on exactly the independent releases this app
 * exists to pay — and the favorites hydrator already renders an unresolved
 * entry as a placeholder and fills it in on a later load.
 *
 * **The one exception is a parent that can never resolve, not merely one that
 * hasn't yet.** A host's `remoteItem.feedGuid` is sometimes a PUBLISHER feed,
 * whose `<podcast:remoteItem>` entries name the real album feeds — the resolver
 * walks that chain and still returns a title and a cover, so the row looks
 * fully resolved while its `feedGuid` names something `/episodes/byguid` cannot
 * take as a `podcastguid`. `parentFeedGuid` is what carries that verdict back:
 * the recovered album guid when the walk found one, `null` when it didn't. A
 * placeholder that fills itself in is fine; one that never can is an entry the
 * user cannot open in this app or any other, on a list with no undo, so it is
 * the same refusal `<FavEpisodeHeart>` makes for an episode with no parent feed.
 *
 * `medium` is `remoteItem.medium`, the host's feed declaring what it pointed
 * at, and when the host wrote none (every marker measured), the remote feed's
 * OWN `<podcast:medium>` from its Podcast Index record (`feedMedium`), but only
 * while the favorite names that same feed (`trackFavoriteMedium`, `lib/util.ts`).
 * Both are declarations. This app's own guess that a track in a music show must
 * be `music` is not, and a guess published to a list other apps read is one no
 * other app will ever correct. Same rule `declaredMedium` applies above.
 */
export function FavTrackHeart({
  split,
  size = 'sm',
}: {
  split: ValueTimeSplit;
  size?: Size;
}) {
  const itemGuid = split.remoteItem?.itemGuid;
  // `parentFeedGuid` OVERRIDES the wire value when resolution learned better,
  // and `null` positively withdraws it — see the note above. `??` alone would
  // be wrong twice: it would let the publisher guid through on null, and it
  // would ignore a recovered album guid whenever the wire also had one.
  const feedGuid =
    split.parentFeedGuid === null
      ? undefined
      : split.parentFeedGuid ?? split.remoteItem?.feedGuid;
  const isFav = useApp((s) => !!itemGuid && !!s.favoriteEpisodes[itemGuid]);
  const elsewhere = useApp((s) => !!itemGuid && !!s.favoriteEpisodes[itemGuid]?.carried);
  const addFavoriteEpisode = useApp((s) => s.addFavoriteEpisode);
  const removeFavoriteEpisode = useApp((s) => s.removeFavoriteEpisode);
  const identity = useApp((s) => s.identity);

  // Same rule as every other heart: no canonical identifier, no heart. A
  // window with no remote item is a plain time-boxed value override — there is
  // no track for it to name.
  if (!itemGuid || !feedGuid) return null;

  function toggle(e: React.MouseEvent) {
    // The row is a seek button, so the toggle must not bubble.
    e.stopPropagation();
    e.preventDefault();
    if (isFav) {
      removeFavoriteEpisode(itemGuid!);
    } else {
      const fav: FavoriteEpisode = {
        itemGuid: itemGuid!,
        feedGuid: feedGuid!,
        // Both absent on a window PI couldn't resolve — see above.
        feedId: split.feedId,
        title: split.title,
        podcastTitle: split.feedTitle,
        image: split.image,
        // The host's declaration, else the remote feed's own (see above).
        medium: trackFavoriteMedium(split),
        addedAt: Date.now(),
      };
      addFavoriteEpisode(fav);
    }
    requestFavoritesSync(identity);
  }

  return (
    <HeartButton
      isFav={isFav}
      size={size}
      synced={!!identity}
      onToggle={toggle}
      // Named, not the bare "track" the other hearts pass: fifteen rows of
      // "Favorite track" is fifteen indistinguishable controls to anyone
      // reading by label rather than by the title beside it. No `word` —
      // one heart per row, so FAVORITE is unambiguous on screen and
      // `nameTarget` is for clusters where two hearts sit side by side.
      label={split.title ? `track ${split.title}` : 'track'}
      elsewhere={elsewhere}
    />
  );
}
