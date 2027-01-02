'use client';
import { create } from 'zustand';
import type { Episode, Podcast, FavoriteEpisode, FavoritePodcast, HistoryItem, QueueItem, ValueBlock, ValueTimeSplit, AlternateEnclosure } from './types';
import type { FavoritesPrivacy, NostrIdentity, ProfileMetadata, PublishReason } from './nostr';

/** Why `favoritesSync` is 'degraded' — see the field for the extra value. */
export type FavoritesSyncReason = PublishReason | 'private-withheld';
/** See `favoritesSyncCount`. `removed` is absent for 'create-pending' and 'add-pending'. */
export interface FavoritesSyncCount { removed?: number; total: number; named?: string[] }
import { quietly, storage, type PlayVersion, type StoredPlayAs } from './storage';
import { PLACE_SYNC } from './beta';
import { noteQueueChange, queueIsSynced } from './queue-log';
import { resolvePublishRelays } from './nostr/relays';
import { scheduleMuteSave, stopMuteSave, unionMutedPubkeys, type MuteListState, type MuteSaveJob, type MuteUnsaved } from './nostr/mutes';
import { applyMuteEdits, editMutes } from './nostr/mute-state';
import { mutedWordsOf } from './nostr/reply-spam';
import {
  addToHistory, epKey, insertShuffled, isPlayableRow, keepPlayingShowList, LISTEN_QUEUE_CAP, listKey, queuePlace,
  moveRow, nextPlayableIndexBy, nextPlayableIndexRepeating,
  playingRowIndex, playingShowList, playsAsTracks, episodeIsGone, episodeSound, episodeVideo, isHlsUrl, mainFileIsVideo, soundAlternates, soundBeside, queueNextPlace, queueShowFor, restorePlayList, shuffleIndexOf, speedShowKey, trimForQueue,
  sameFile, withAlternatesIfAbsent, withClipVideo, type ShowList,
} from './util';
import type { ClipVideo } from './community/clip-rules';
import { bookmarkVideo, bookmarkRange, type ClipBookmark } from './community/bookmark-rules';
import { dataSaverOn } from './slow-video';
import { resumeKey, savedStartSec } from './resume-position';
import { downloadManager } from './downloads/download-manager';

/** Which view the sign-in modal opens on. See `signInIntent` below. */
export type SignInIntent = 'default' | 'google';

/** A window that pays, as a list opened it (`openPayWindow`). What it pays is taken at the press. */
export type PayWindow =
  | { kind: 'boost'; podcast: Podcast; episode?: Episode; positionSec?: number }
  | { kind: 'zap'; person: { pubkey: string; npub: string; profile: ProfileMetadata | null }; eventId: string; identity: NostrIdentity };
let payWindowId = 0;
/** What a pay window is for: two presses of one button give the same one. */
const payWindowKey = (w: PayWindow) => w.kind === 'zap'
  ? `zap|${w.eventId}`
  : `boost|${w.podcast.id}|${w.podcast.podcastGuid ?? ''}|${w.episode ? epKey(w.episode) : ''}`;

/** A listener clip in play — see `AppState.clip`. */
export interface ClipPlay {
  id: string;
  startSec: number;
  endSec: number;
  title: string;
  /** `epKey` of the episode the clip belongs to. */
  key: string;
  /** True once `<Player>` paused at `endSec`. */
  ended: boolean;
  /** With `ended`: it never played, because its start is past the end of the file. */
  past?: boolean;
  /** A VIDEO clip, and the file it was made from: it starts with the picture. */
  video?: ClipVideo;
  /** The listener pressed Video in this video clip: its picture stays, also when it is slow. */
  asked?: boolean;
}

/** True when `clip` is playing over `episode` (it holds the resume position and history). */
export function clipHolds(clip: ClipPlay | null, episode: Episode | undefined): boolean {
  return !!clip && !!episode && clip.key === epKey(episode);
}

/** The clip maker, opened from a bookmark: the player holds the bookmark's episode for it. */
export interface MakerHold {
  mark: ClipBookmark;
  /** `epKey` of the bookmark's episode. */
  key: string;
  /** What was in the player. It goes back there, paused, when the maker closes. */
  before: Pick<AppState, 'current' | 'positionSec' | 'videoMode' | 'shuffle' | 'keptQueue' | 'previewKey' | 'clip'>;
}

/** The episode is in the player for the clip maker only. That is no listening: its place, the
 *  history, Up Next and what a reload opens stay as they are, and nothing plays after its end. */
export function makerHolds(s: Pick<AppState, 'clipMaker'>, episode: Episode | undefined): boolean {
  return !!s.clipMaker && !!episode && s.clipMaker.key === epKey(episode);
}

/** The picture that a video clip brought is in play (or was: also after its end). Not the
 *  listener's choice for the episode, so nothing about it is remembered for that. */
export function clipBringsPicture(s: Pick<AppState, 'clip' | 'current'>): boolean {
  return !!s.clip?.video && clipHolds(s.clip, s.current?.episode);
}

/** The file that a video clip, or the bookmark in the clip maker, put on the episode in the player
 *  (`withClipVideo`): the feed's own list still has to say whether it is there. */
export const broughtVideo = (s: Pick<AppState, 'clip' | 'clipMaker' | 'current'>) =>
  (clipBringsPicture(s) ? s.clip?.video : makerHolds(s, s.current?.episode) && s.clipMaker ? bookmarkVideo(s.clipMaker.mark) : undefined);

/** See `favoritesSync` below. */
export type FavoritesSyncStatus = 'idle' | 'loading' | 'ok' | 'degraded' | 'off';

/** See `favoritesPrivateHalf` below. */
export type FavoritesPrivateHalf = 'unknown' | 'none' | 'present';

/** How it is known that a video has no sound here: see `noSoundFiles`. */
export type MuteWhy = 'kind' | 'none' | 'heard';

interface AppState {
  identity: NostrIdentity | null;
  setIdentity: (i: NostrIdentity | null) => void;

  current: { episode: Episode; podcast: Podcast } | null;
  isPlaying: boolean;
  positionSec: number;
  episodeQueue: Episode[];
  /**
   * The show `episodeQueue` is the list OF — the podcast `<EpisodeList>` (or the
   * album ▶) wrote it for. Not derivable from the rows: a playlist row carries
   * its album's ids. Compare with `sameList`.
   */
  episodeQueueOwner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null;
  /**
   * The PLAYING show's list, kept when a page wrote another show's list over
   * `episodeQueue` while it played (`keepPlayingShowList`). ⏮, ⏭ and the end of
   * a track walk the list of the show that plays — `episodeQueue` when it is
   * that list, else this one (`playingShowList`) — so opening a playlist that
   * holds the playing song no longer sends the album on to the playlist's next
   * row. Memory only, like `episodeQueue`.
   */
  keptQueue: ShowList | null;

  /** `startSec` omitted = resume where this episode was left (0 if never, or
   *  if it never resumes — see lib/resume-position.ts). An explicit start, 0
   *  included, always wins: a chapter tap or a `?t=` link names its second. */
  play: (episode: Episode, podcast: Podcast, startSec?: number) => void;
  /**
   * `play`, for a start that a LINK makes (`?t=`, `/stream/…`, `/live/…`), with no press by
   * the listener. `linkStarts` counts them: the streaming engine lets waiting sats out at a
   * press only, and anyone can post a link (docs/streaming.md).
   */
  playFromLink: (episode: Episode, podcast: Podcast, startSec?: number) => void;
  linkStarts: number;
  /**
   * Play ONE song from its start and stop at its end — the playlist maker's
   * preview. `previewKey` is that song's `epKey`; `<Player>`'s `ended` handler
   * stops instead of advancing when it names the item that ended, so the
   * preview never walks into an album, the draft or the listen queue.
   * `play` and `cue` clear it.
   */
  playPreview: (episode: Episode, podcast: Podcast) => void;
  previewKey: string | null;
  /**
   * A listener clip playing (docs/feeds.md, "Clips"). `key` is the `epKey` of the episode it
   * belongs to; it acts only while that episode is `current`. `<Player>` pauses at `endSec`
   * (`useClipStop`) and marks it `ended`; the next PLAY clears it and the episode plays on.
   * While it holds, the resume position and the play history are not written, so playing a
   * clip never moves the listener's place in the episode. `play`, `cue`, `playPreview` and
   * `restoreLive` clear it.
   */
  clip: ClipPlay | null;
  /** Play a clip: the episode at `startSec`, stopping at `endSec`. `asIs` is the clip maker's
   *  own preview: the picture or the sound that is on stays on. */
  playClip: (episode: Episode, podcast: Podcast, c: Omit<ClipPlay, 'key' | 'ended' | 'past' | 'asked'>, asIs?: boolean) => void;
  setClip: (c: ClipPlay | null) => void;
  /** MAKE A CLIP on a bookmark (docs/ui.md, "Bookmarks for a clip"): `<Player>` shows the maker. */
  clipMaker: MakerHold | null;
  /** Loads the episode PAUSED at the start of the new clip. What plays is paused, not lost. */
  openClipMaker: (episode: Episode, podcast: Podcast, mark: ClipBookmark) => void;
  closeClipMaker: () => void;
  /** Goes up when a video clip took another video file of the episode that is loaded, so that
   *  `<Player>` loads that file. */
  clipFiles: number;
  /** Where a page (a clip's own) and the clip maker want the picture: `<Player>` puts its one
   *  <video> there. The maker's goes first, then the full player's stage, then the page's. */
  pictureBoxes: { page: HTMLElement | null; sheet: HTMLElement | null };
  setPictureBox: (place: 'page' | 'sheet', box: HTMLElement | null) => void;
  /** `play` without starting playback — the item is loaded, paused, at its
   *  saved place. For a surface that opens the now-playing screen on an item
   *  (a HISTORY row) without making the press an autoplay. `startSec`, as
   *  `play` takes it: a `?t=` link that may not autoplay parks at its second. */
  cue: (episode: Episode, podcast: Podcast, startSec?: number) => void;
  /**
   * A refresh picks a LIVE item back up (docs/ui.md): the item as its feed
   * reads it now, at the live edge, playing if it played before the refresh,
   * with the full-screen player as it was. `autoResumeKey` marks the start as
   * the page's own, so a browser's refusal shows "tap to resume".
   */
  restoreLive: (episode: Episode, podcast: Podcast, o: { playing: boolean; expanded: boolean }) => void;
  /** The item whose start after a refresh was the page's own, until it plays or is refused. */
  autoResumeKey: string | null;
  /** The item whose start after a refresh the browser refused: `<LiveEdge>` offers TAP TO RESUME. */
  liveResumeBlocked: string | null;
  /** `play()` was refused (`NotAllowedError`) for `key`. Marks it blocked only when that start was the page's own. */
  noteAutoplayRefused: (key: string) => void;
  /** The element plays: the page's own start is over, refused or not. */
  clearAutoResume: () => void;
  /**
   * The player waits for a lost signal (`useSignalWait`, its only writer).
   * `isPlaying` stays TRUE through it, because the listener still means to play, so
   * anything that must not run over silence reads this too: the streaming engine
   * counts and sends nothing while it is true.
   */
  signalWait: boolean;
  setSignalWait: (b: boolean) => void;
  /** The element plays, silent, and is not at its place yet (`armStartSeek`, its only writer):
   *  nothing is heard, so the streaming engine counts nothing, as in a wait for the signal. */
  jumping: boolean;
  setJumping: (b: boolean) => void;
  togglePlay: () => void;
  setPlaying: (b: boolean) => void;
  setPosition: (s: number) => void;

  // Whether the current item shows its video (`episodeVideo`) rather than playing as
  // sound. <VideoToggle> sets it; <Player> reads it to route the shared <video>.
  //
  // EVERY place that sets `current` to an item writes the start value again, with
  // `startsWithPicture(episode, podcast)`: the version the listener picked for that
  // episode (`picks`), else true when its MAIN file is a video, false for
  // everything else. Miss one and the next item inherits the last one's switch: a video
  // starts as sound, or an audio item says "Video". `check:mainvideo` counts the sites.
  videoMode: boolean;
  /** The LISTENER's press on 🎧 Audio or 📺 Video, which is remembered for the episode. */
  setVideoMode: (b: boolean) => void;
  /** The APP goes to the sound (a picture that failed or may not start): no choice, so
   *  nothing is remembered. `failed`: the video that did not load. */
  playAsSound: (failed?: string) => void;
  /** Videos that did not load in this tab. A picked one stays the sound until the next press
   *  on 📺 Video, or a reload: the host or the signal may be back. */
  failedPictures: ReadonlySet<string>;
  /** The version the listener picked, by `resumeKey` (`bmb:play_as`). It wins over the main
   *  file, the data saver and a slow picture, also after a reload. */
  picks: ReadonlyMap<string, PlayVersion>;
  /** Files a feed calls a video that hold no picture, found by playing them (`<Player>`).
   *  This tab only. They get no Video button and start as sound. */
  soundOnlyFiles: ReadonlySet<string>;
  markSoundOnly: (url: string) => void;
  /** Video files whose sound this browser cannot play, and how that is known: by the `kind` of
   *  sound in the file, because it holds `none` (both before play,
   *  components/player/video-sound.ts), or `heard` in the player
   *  (components/player/use-silent-video.ts). This tab, and for a day after a reload. */
  noSoundFiles: ReadonlyMap<string, MuteWhy>;
  /** `toSound`: when that file is the current item's picture, its audio file plays now. */
  markNoSound: (url: string, toSound: boolean, why?: MuteWhy) => void;
  /** The host has another file at that address now. Not over what the player `heard`. */
  clearNoSound: (url: string) => void;
  /** A press on 📺 Video that stayed on the audio file, because the video has no sound here:
   *  the item, and a number, so that each press is said. */
  pictureRefused: { key: string; n: number } | null;

  // A seek request for the CURRENT episode, consumed by <Player> (which owns the
  // audio element). The nonce lets the same target fire twice. Surfaces that
  // aren't the player — e.g. a transcript line or chapter in the detail view —
  // request a seek through this instead of touching the media element.
  seekReq: { t: number; n: number; starts?: boolean } | null;
  /** `starts`: ▶ follows in this same press, and the jump waits for it (player/start-seek.ts). */
  requestSeek: (t: number, starts?: boolean) => void;
  // Swap the CURRENT item's value block without disturbing playback — the live
  // value switch (lib/v4v/live-value.ts). Every `episode.value` reader follows
  // for free. A no-op unless `guid` is the item playing now, so a resolve that
  // lands after the user moved on can't retarget their payment.
  syncCurrentValue: (guid: string, value: ValueBlock | null) => void;
  /** The payee of the Nostr stream in the player, read after the press that played it: its value
   *  block and what is known of it, and nothing else, for the reason above. */
  settleCurrentStream: (read: Pick<Episode, 'guid' | 'value' | 'liveValueState'>) => void;
  // Refresh both `value` and `valueTimeSplits` from a live feed read.
  // A downloaded episode's stored block may name a payee the feed has since
  // dropped; `payableValue` reads `episode.value` first, so the stale copy
  // outranks the feed's own.
  markCurrentValueUnread: (guid: string) => void;
  /**
   * The playing item's `<podcast:alternateEnclosure>` renditions, read from its
   * feed at play time (`/api/item-value`). Only fills a field that is ABSENT:
   * an episode built from the feed already carries the feed's own answer.
   */
  refreshCurrentAlternates: (guid: string, alts: AlternateEnclosure[] | undefined) => void;
  refreshCurrentValue: (guid: string, value: ValueBlock | null | undefined, vts: ValueTimeSplit[] | undefined) => void;
  /** The playing item's chapters file has this address now (`lib/late-fix.ts`). */
  refreshCurrentChapters: (guid: string, chaptersUrl: string) => void;
  /** Counts the looks for a late correction of the item in the player, for `useChapters`. */
  lateFixLook: number;
  /** `complete` is false while the list has rows still to load — a playlist
   *  page with a next page. REPEAT wraps only a complete list: wrapping a
   *  prefix would restart the playlist at track 50 of 300. */
  setEpisodeQueue: (episodes: Episode[], owner: Pick<Podcast, 'id' | 'podcastGuid' | 'url'> | null, complete?: boolean) => void;
  /** False while `episodeQueue` is a prefix of its list (see `setEpisodeQueue`). */
  episodeQueueComplete: boolean;

  /**
   * The list that REPEATS (docs/ui.md, "The playlist shuffle and repeat"):
   * `listKey` of a playlist, or null. Past the last playable track of that
   * playlist — in order, or in a shuffle it started — playback goes on from the
   * first, and ⏭ on the last track does the same. Memory only. It names ONE
   * list, so a track of any other show stops at its end exactly as before.
   */
  repeatList: string | null;
  setRepeatList: (key: string | null) => void;
  /**
   * Advance to the next PLAYABLE row, and say whether there was one.
   *
   * The boolean exists for `<Player>`'s `onEnded`: without it the end of the
   * last track left `isPlaying` true over an element that had stopped, so the
   * transport drew ❚❚ over silence — the glyph lying about what a press will
   * do. Callers that only want the move ignore the return.
   *
   * **These two are the LISTENER's ⏮/⏭** — `<TransportControls>` and the lock
   * screen — and they walk past a file this tab knows is dead
   * (`listenerPassesOver`). A list moving on by itself uses `stepOnEnd`.
   */
  playNext: () => boolean;
  playPrev: () => boolean;
  /**
   * The step a feed whose rows are tracks takes when one ENDS (`<Player>`'s
   * `stepOnItsOwn`): `playNext` without the pass over dead files. That path
   * lands on a dead file on purpose — `advanceOnItsOwn` logs and steps past
   * it, and a dead LAST track reaches the element, whose message says why the
   * album stopped. Passing over it here would end the album in silence.
   */
  stepOnEnd: () => boolean;
  /**
   * Enclosure URLs this tab knows are DEAD: the early check (or the check after
   * a load error) got 404/410 from the host, or the element refused the file
   * while our server answered (`<Player>`'s `onMediaError`). Memory only — a
   * reload asks again. In the store, not a module variable, so ⏮/⏭ redraw
   * when a file joins it: `<TransportControls>` disables a button whose only
   * rows left are dead.
   */
  goneFiles: ReadonlySet<string>;
  /** Video files that were too slow for the connection: their items play as sound from then
   *  on, also when they come back, and for a day after a reload. Only a press shows the
   *  picture before that. */
  slowPictures: ReadonlySet<string>;
  /** The current item's picture is too slow: play its audio file. */
  pictureTooSlow: () => void;
  markFileGone: (url: string) => void;
  /**
   * What a track ENDING would move to, without moving — or null.
   *
   * `<Player>`'s `onEnded` advances when the listen queue holds the item, or
   * when its show plays as tracks; anything else stops. So: those two tests,
   * then `stepTo(+1)`, which is pure and asks the lists in the order the real
   * step does. For the beta-only early fetch (`use-next-prefetch.ts`).
   */
  peekNextOnEnd: () => { episode: Episode; podcast: Podcast } | null;
  /**
   * Go on to `peekNextOnEnd` and KEEP the item that played in Up Next: a wait for the
   * signal gave up on it, so it was not heard to its end. It goes below the last row that is
   * `onDevice`, which plays with no signal. True when it moved.
   */
  stepKeeping: (onDevice: (episode: Episode) => boolean) => boolean;

  /**
   * The "Up Next" listen queue — a SECOND queue, and deliberately not a
   * replacement for `episodeQueue`.
   *
   * `episodeQueue` is one feed's display order: written by `<EpisodeList>` on
   * every mount, thrown away on the next, never chosen by anybody, and gone
   * with the tab. This one the listener assembles by hand across different
   * shows and it persists per npub. The two coexist, and the precedence is
   * stated once, in `stepTo`.
   *
   * **With an empty listen queue every playback path behaves exactly as it did
   * before this existed** — that is the property to protect when editing here,
   * and `stepTo`'s `.length` short-circuit is what makes it cheap as well as
   * true.
   */
  listenQueue: QueueItem[];
  /**
   * False when the last queue write did not reach DISK.
   *
   * `safeSet` parks a value it cannot persist in a memory mirror, so a full or
   * blocked store loses the queue on the next load while behaving perfectly
   * all session. That reads as "it forgot my queue", never as a storage fault,
   * so `<QueueList>` says it out loud rather than letting it be silent.
   */
  listenQueueSaved: boolean;
  /** Append, unless the row cannot be played, is already queued, is live, or
   *  the queue is full. Returns whether it was added. */
  enqueueEpisode: (episode: Episode, podcast: Podcast) => boolean;
  removeFromQueue: (episode: Episode, podcast?: Podcast | null) => void;
  moveQueueItem: (index: number, dir: -1 | 1) => void;
  /** Up Next: this row plays after the one in the player, which goes on top with it, or goes to the top (`queueNextPlace`). */
  queueItemNext: (index: number) => void;
  clearQueue: () => void;
  /** Jump to a queued item. **Removes nothing** — see the drain rules on
   *  `stepTo`. */
  playFromQueue: (index: number) => void;
  /**
   * Point the player at the queue's head **without playing it**, when nothing
   * is playing and the queue is not empty.
   *
   * This is what makes a persisted queue REACHABLE. `<Player>` renders nothing
   * without a `current`, and the Up Next panel lives inside it — so somebody
   * who queued three episodes, closed the tab and came back had a queue on
   * disk with no way to see it, and no way to start it. `current` is
   * in-memory, so every reload lands in exactly that state.
   *
   * It must not start playback: an autoplay the listener did not ask for is
   * the wrong answer, and a browser would block it anyway, leaving `isPlaying`
   * true over an element that never started — the ❚❚-over-silence lie again.
   */
  revealQueue: () => void;
  /**
   * Point the player at the episode that was in it when the app was last
   * open (`bmb:now_playing`), paused, at its saved place — `revealQueue`'s
   * rules, and asked BEFORE it. Without this a reload always landed on the
   * queue's head, which is not what somebody was listening to when they
   * played a feed row or a later queue row.
   */
  revealNowPlaying: () => void;
  /** Another device of this account listened later: its item, paused, at the place that
   *  `takePosition` just saved. Nothing happens while something plays. */
  revealTaken: (item: QueueItem) => void;
  /**
   * An account signs out, or another one signs in, on alpha: with "Keep my place on my other
   * devices" on, its item leaves the player and the disk (while it plays, the disk only).
   * What still plays is not the next person's listening (`heardForeign`).
   */
  forgetSyncedItem: (npub: string) => void;
  /** `epKey` of the item that was in the player when an account left. */
  heardForeign: string | null;
  setListenQueue: (items: QueueItem[]) => void;
  /**
   * Carry a signed-out queue onto an account that has none, at sign-in.
   *
   * It lives here rather than in `<NostrAuth>` because it is a WRITE, and every
   * other queue write goes through `persistQueue` — the choke point whose own
   * comment says "five writers is five places to forget". This was the sixth,
   * it called `storage.listenQueue.set` directly, and it dropped the boolean.
   * So an adopted queue could live in `safeSet`'s memory mirror alone while
   * `listenQueueSaved` still reported it safe, which is the one thing that flag
   * exists to say.
   */
  adoptListenQueue: (npub: string) => void;
  /** The queue after a cycle of "Sync my queue" (lib/queue-sync-run.ts). Changes no sound:
   *  what plays goes on, also when another device took it off the list. */
  setSyncedQueue: (items: QueueItem[]) => void;
  /**
   * What `<Player>`'s `<audio onEnded>` asks FIRST, returning whether the
   * shuffle or the listen queue owned this ending. False changes nothing,
   * leaving the medium gate there to decide exactly as it did before.
   */
  handlePlaybackEnded: () => boolean;

  /**
   * The favorites shuffle (docs/ui.md, "The favorites shuffle"; an album page
   * starts it too, "The album shuffle") — a THIRD list,
   * beside `episodeQueue` and the listen queue, and asked FIRST for the tracks
   * it holds. Not `episodeQueue`: `<EpisodeList>` rewrites that whenever a show
   * is open, and its step carries the current track's show to the next track.
   * Not Up Next: that holds fifty and is the listener's own list.
   *
   * Memory only, and null whenever no shuffle runs — which is what keeps every
   * existing path reached exactly as before. `id` tells a late `extendShuffle`
   * from one meant for a shuffle that has since been replaced.
   */
  /** `source` is the `listKey` of the playlist that started it (REPEAT reads
   *  it); null for the favorites and album shuffles. */
  shuffle: { id: number; items: QueueItem[]; source?: string | null } | null;
  /** Start a shuffle on `items[0]`, playing. Returns its id, or null (and changes
   *  nothing) for an empty list. Synchronous on purpose: iOS ties `play()` to
   *  the press. */
  startShuffle: (items: QueueItem[], source?: string | null) => number | null;
  /** Add tracks that loaded after the shuffle started, at random places after
   *  the one playing. A no-op unless shuffle `id` is still the one running. */
  extendShuffle: (id: number, more: QueueItem[]) => void;
  /** Jump to a row of the shuffle. Removes nothing and does not end it. */
  playFromShuffle: (index: number) => void;
  /**
   * The `id` of the shuffle that was running when an account signed out or
   * was switched (`forgetPlayList`). It goes on playing in memory, but
   * `useNowPlaying` never writes it to `bmb:play_list` again — a playlist page
   * joining it late, or REPEAT, would otherwise put the old account's list
   * (private favorites included) back on disk for the next person's load.
   */
  playListForeignShuffle: number | null;
  /**
   * Sign-out and an account switch: remove `bmb:play_list` and keep the
   * running shuffle off disk. NOT when the app ended a dead session
   * (`abandonRestoredSession`): that is no new person.
   */
  forgetPlayList: () => void;

  /**
   * The play history on the Listen tab: podcast episodes this device played
   * for a minute, newest first, so somebody who queued several and listened to
   * a few can go back and BOOST them — the queue drains each one as it ends.
   * Device-wide (`bmb:play_history`); `addToHistory` owns the order and cap.
   */
  playHistory: HistoryItem[];
  /** False when the last history write did not reach DISK — `listenQueueSaved`'s reason. */
  playHistorySaved: boolean;
  /**
   * Record one listen. `use-play-history.ts` is the one caller, and decides
   * WHEN (a minute of listening, podcasts only); this shapes the item exactly
   * as an enqueue does — `trimForQueue`, and `queueShowFor` so a playlist row
   * records its own show, never the curator's.
   */
  recordListen: (episode: Episode, podcast: Podcast) => void;
  removeFromHistory: (key: string) => void;
  clearHistory: () => void;

  // Whether the fullscreen "Now Playing" player is expanded. Lifted into the
  // store so surfaces outside <Player> (e.g. a live-stream card) can open it.
  // <Player> still owns the <FullscreenPlayer> render — this is just the flag.
  playerExpanded: boolean;
  setPlayerExpanded: (b: boolean) => void;

  // Whether the buffer can currently afford heavy third-party artwork —
  // <Player>'s `artOk` gate, after the "nothing is playing, so there is no
  // enclosure to outrank" allowance. Chapter and live-block art is arbitrary
  // media, routinely on the same origin as the audio and routinely enormous,
  // and one ungated surface starves the element just as thoroughly as two.
  //
  // Lifted into the store because the gate now has a consumer <Player> cannot
  // reach by prop: <LivePlayedTracks> renders on the episode page as well as
  // inside <FullscreenPlayer>. True by default so a surface that mounts before
  // playback starts is not blank. <Player> is the only writer.
  artOk: boolean;
  setArtOk: (b: boolean) => void;

  // A `blob:` URL for the CURRENT item's downloaded cover, or null.
  //
  // Lifted for the same reason as `artOk` above, and it is the same shape of
  // bug: the cover was stored with every download and only `/downloads` could
  // read it, through `downloadManager.coverUrlFor`. So on a plane the episode
  // played from local bytes under a coloured initial tile, and the phase that
  // promised "the cover comes too" delivered it to one surface out of the
  // three that paint now-playing art. Reported from an iPhone.
  //
  // It is a fallback RUNG, never a replacement: see <PodcastCover>'s
  // `localSrc`. Chapter and track art still win whenever the network answers.
  //
  // <Player> is the only writer, and it owns revoking the previous URL — an
  // unrevoked one pins the whole decoded image for the life of the document.
  nowPlayingCover: string | null;
  setNowPlayingCover: (u: string | null) => void;

  // Player speed, one of `PLAYBACK_RATES` (lib/util.ts). Starts at 1 and is
  // hydrated from `storage.playbackRate` by <Player>'s mount, never read at
  // store creation — this module is evaluated on the server too. The setter
  // writes through to storage: the global speed always, and the current
  // podcast's own speed too (`speedKeyFor`), so a show plays at what was last
  // chosen for it and a show never touched plays at the last speed chosen
  // anywhere. `useShowSpeed` re-resolves it when `current` moves to another
  // show. <Player> applies it to the media element and forces 1× on a live item
  // and a music item (`isMusicItem`), and inside a hold (`musicHold`). This stays
  // the speed the listener SET through all of those.
  playbackRate: number;
  setPlaybackRate: (r: number) => void;

  // The player's volume (0..1) and mute, applied by <Player> to BOTH media
  // elements, so a switch between the <audio> and the <video> (📺 Video, a
  // native HLS refusal, the background hand-back) keeps what the listener set.
  // `volume` starts at 1 and is hydrated from `storage.volume` by <Player>'s
  // mount, like `playbackRate`; `setVolume` writes through. `muted` is in
  // memory only and starts false: a mute that survived a reload would be a
  // player that plays silence (Chad, 2026-12-05: a live stream looping one
  // ad, "I just want to mute it").
  volume: number;
  setVolume: (v: number) => void;
  muted: boolean;
  setMuted: (b: boolean) => void;

  // True while the position is inside a song of an episode (`musicHoldSpans`,
  // lib/util.ts), so the audio plays at 1× whatever `playbackRate` says. In memory
  // only and never written through `setPlaybackRate`: a hold is not a choice, and
  // a saved 1× would outrank the global speed for ever. <Player>'s
  // `useMusicHold` is the only writer, and only when it changes, so the position
  // ticks do not re-render anything that reads it.
  musicHold: boolean;

  // Whether the Nostr sign-in modal is open. Lifted into the store so surfaces
  // other than the header (e.g. the fullscreen player / live chat) can open it
  // without leaving the page. <NostrAuth> owns the modal render.
  //
  // `signInIntent` lets a caller open the modal straight into the Google
  // onboarding panel instead of the signer tabs, so the header can offer
  // "Continue with Google" as a peer of the other logins rather than something
  // you find only after choosing "Sign in with Nostr" — the people that flow
  // exists for are exactly the ones who don't know what Nostr is. It's an
  // opening intent, not modal state: the panel's own back affordance returns to
  // the default view, and every existing setSignInOpen(true) call is unchanged.
  signInOpen: boolean;
  signInIntent: SignInIntent;
  setSignInOpen: (b: boolean, intent?: SignInIntent) => void;

  // Whether the Lightning wallet modal is open. Lifted into the store — like
  // signInOpen — so any surface can open the one shared <WalletModal> (owned by
  // <WalletControl> in the header) without prop-drilling. Wallet auth is fully
  // independent of Nostr: connecting a wallet never requires an identity.
  walletOpen: boolean;
  /** `'backup'`: the window opens on its Backup and disconnect screen (Settings › Nostr). */
  walletScreen: 'backup' | null;
  setWalletOpen: (b: boolean, screen?: 'backup') => void;

  // True while a wallet we have positive evidence for is coming back up on
  // page load. Without it the header reads `hasAnyWallet()`, which is false
  // during the Spark SDK import + operator handshake, and offers "Connect
  // wallet" for a wallet the user already has. Set only when a restore is
  // genuinely expected (see doLoadProfile) — never speculatively, or it just
  // relabels the button for people who have no wallet at all.
  walletRestoring: boolean;
  /**
   * True when a page load DELIBERATELY did not read this account's
   * encrypted-to-self backups (Spark seed, NWC URI, synced settings).
   *
   * Set on Amber only. Amber's approval sheet renders decrypted plaintext, so
   * an unattended decrypt on page load puts a **seed phrase** on screen before
   * the user has touched anything — see `doLoadProfile`. Refusing is right; a
   * user whose wallet then does not come back on a new device, with nothing
   * explaining why, is not. CLAUDE.md: a guard that silently withholds must say
   * so, and this flag is how.
   */
  walletBackupWithheld: boolean;
  /**
   * The npub whose Spark backup this page load found RETIRED and left down
   * (#736): OnlyBoosts tags the backup `["status","retired"]` when the wallet
   * is replaced or disconnected there, and a tagged backup is not restored by
   * itself. The Spark form says so above "Restore from Nostr", which still
   * opens it. Keyed by npub so it never speaks for another account; null when
   * nothing was withheld. A guard that silently withholds must say so.
   */
  sparkRetiredFor: string | null;
  /**
   * A press meant to mark the Spark backup on Nostr and the mark did not land
   * (#736, `markSparkBackup` in lib/spark-backup-tag.ts): `retire` — Spark was
   * turned off or replaced, but the backup still reads as in use, so OnlyBoosts
   * or another device may open it; `reopen` — Restore from Nostr opened a
   * retired backup, which still reads as turned off elsewhere. `key` — Restore
   * from Nostr found no backup and opened the wallet that the account's own key
   * makes. The wallet window says so. Keyed by npub; null when there is nothing
   * to say.
   */
  sparkTagNote: { npub: string; kind: 'retire' | 'reopen' | 'key' } | null;
  setWalletRestoring: (b: boolean) => void;
  setWalletBackupWithheld: (b: boolean) => void;
  setSparkRetiredFor: (npub: string | null) => void;
  setSparkTagNote: (note: { npub: string; kind: 'retire' | 'reopen' | 'key' } | null) => void;

  // The podcast currently shown in the detail view. Lifted into the store so
  // surfaces outside `app/page.tsx` (e.g. a podcast-name link in a Nostr note
  // card) can navigate to a show without prop-drilling.
  selectedPodcast: Podcast | null;
  selectPodcast: (p: Podcast | null) => void;
  /**
   * Where the show on screen was opened FROM, when that was another route.
   *
   * The detail view lives on `/` and its back control used to be unconditional
   * — "← back to results", clearing the selection in place. That was true while
   * every way into a show was on `/`. It is not true now: `/favorites` and
   * `/npub/<npub>` both open a show by setting this store and navigating here,
   * so the back control offered a return to a results list the user had never
   * seen and no way at all back to the page they actually came from.
   *
   * `label` rides along rather than being derived from `path`, because
   * `/npub/<npub>` cannot be turned into "boosts" by inspection and a route
   * that names itself is one fewer thing to keep in sync.
   *
   * In-memory like the rest of the navigation state, so a reload of
   * `/?podcast=…` correctly forgets it — that visitor arrived by URL and has no
   * origin to go back to.
   */
  showOrigin: { path: string; label: string } | null;
  setShowOrigin: (o: { path: string; label: string } | null) => void;
  // Refresh selectedPodcast with a fresher/enriched copy of the SAME show —
  // e.g. the RSS-enriched podcast from /api/feed, which carries funding /
  // medium / podroll that PI's by-guid lookup doesn't index — WITHOUT touching
  // the current episode/discussion navigation. No-op for a different show.
  syncSelectedPodcast: (p: Podcast | null) => void;

  // When set, the page swaps to a full-screen discussion view for this
  // episode's podcast:socialInteract thread (opened from the "💬 discussion"
  // button). Takes precedence over the detail/browse views in app/page.tsx.
  discussionEpisode: Episode | null;
  openDiscussion: (e: Episode) => void;
  closeDiscussion: () => void;

  // When set, the page shows a full-screen episode detail view for this
  // episode (opened from the episode list). Sits between the podcast detail
  // view and the discussion view in the navigation stack.
  selectedEpisode: Episode | null;
  openEpisode: (e: Episode) => void;
  closeEpisode: () => void;

  favorites: Record<string, FavoritePodcast>;
  isFavorite: (guid: string | undefined) => boolean;
  addFavorite: (p: FavoritePodcast) => void;
  /** Many at once — the OPML import. One write and one render, not N. An id
   *  already in the map is left exactly as it is. Returns whether the write
   *  reached disk (`safeSet`'s answer), so the caller can say when it did not. */
  addFavorites: (ps: FavoritePodcast[]) => boolean;
  removeFavorite: (guid: string) => void;
  /** Whether the list reached disk, as `storage.favorites.set` answers it. */
  setFavorites: (next: Record<string, FavoritePodcast>) => boolean;

  // Episode favorites, keyed by item guid. Separate map from `favorites`
  // because the two carry different shapes and resolve through different PI
  // endpoints; they share one Nostr list (see lib/nostr/favorites.ts).
  favoriteEpisodes: Record<string, FavoriteEpisode>;
  isFavoriteEpisode: (itemGuid: string | undefined) => boolean;
  addFavoriteEpisode: (e: FavoriteEpisode) => void;
  removeFavoriteEpisode: (itemGuid: string) => void;
  setFavoriteEpisodes: (next: Record<string, FavoriteEpisode>) => boolean;

  // Whether the favorites relay round-trip is working, so the UI can tell
  // "we couldn't ask" apart from "your list is empty". Those two render
  // identically otherwise, and on a device with no cache the second one reads
  // as "your favorites are gone" — which is what made the degraded-read guard
  // look like the bug it was actually preventing.
  //
  //   'idle'     no read attempted this session (signed out, or pre-hydration)
  //   'loading'  a read is in flight
  //   'ok'       a trustworthy read landed, so an empty list is really empty
  //   'degraded' nothing answered — whatever is on screen is this device's copy
  //
  // In-memory only, deliberately: a persisted "the relays were down" is a lie
  // by the next page load. Written by hydrateFavorites and by syncFavorites'
  // callbacks (see favorites-sync.ts), cleared to 'idle' wherever nostr-auth
  // tears an identity down. NOT reset inside setIdentity — that runs
  // mid-hydration with the enriched identity and would clobber a fresh 'ok'.
  // ONE flag, where there used to be one per list.
  //
  // That is a consequence of the format change, not a relaxation of the old
  // rule. Two flags existed because there were two events that could fail
  // independently, and a single flag across them let a good read on one clear
  // the notice the other's failure had raised — handing the user a confident
  // empty state for their whole track library. There is one event now, so a
  // partial failure is not expressible and one flag cannot lie.
  //
  // 'idle' still is not a failure: it is the pre-hydration and signed-out
  // state, and a consumer that treats it as one shows every visitor a relay
  // warning before anything has been attempted.
  //
  // 'off' is NOT 'idle', and the difference is a whole render state. Both mean
  // "no read has happened", but 'idle' means *not yet* and 'off' means *not
  // ever* — the user chose "not on Nostr". A surface that folds them together
  // sits on "loading your favorites…" forever, because the thing it is waiting
  // for is never going to start. Anything that treats 'idle' as in-flight has
  // to exclude 'off' explicitly.
  favoritesSync: FavoritesSyncStatus;
  /**
   * WHY the last cycle withheld, when it did.
   *
   * `favoritesSync` alone says "we didn't write", which was enough while every
   * withholding had the same cause and the same sentence. It no longer is: a
   * private half this signer cannot decrypt and a relay set that never answered
   * both render as a shorter list, and the user cannot tell "hidden here by
   * choice" from "this app has not been able to open it" without being told
   * which. Null while the status is anything but 'degraded'.
   *
   * 'private-withheld' is the hydrator's, not the planner's: the planner
   * answers 'private-unreadable' for any half it did not get to read, and only
   * the hydrator knows whether that is because the decrypt FAILED or because
   * it was never asked — an Amber user, or a bunker user who chose "ask me
   * again instead", is not prompted on load (`listDecryptOnLoadOk`), and a
   * bunker that has not reconnected yet is not asked either. Same split
   * `mutesSyncReason` makes below; the
   * notice words them differently because one is a fault and one is a choice.
   */
  favoritesSyncReason: FavoritesSyncReason | null;
  /**
   * The numbers a withheld publish needs on screen, when its reason has any.
   * `'mass-removal'`: how many entries the publish would take off the list
   * read, out of how many. `'create-pending'`: how many favorites this device
   * would put on a NEW list. `'add-pending'`: how many on the empty list that is there. `'private-missing'`: how many private favorites
   * this device holds that the list no longer has. `'private-unknown'`: how many
   * new ones wait, and which (`named`, as claims), for an answer about those
   * alone. Null with every other reason. Issue #600.
   */
  favoritesSyncCount: FavoritesSyncCount | null;
  setFavoritesSync: (s: FavoritesSyncStatus, reason?: FavoritesSyncReason, count?: FavoritesSyncCount) => void;
  /** Back to 'idle', for the identity teardowns in nostr-auth. Kept as its own
   *  call so the three places that clear it can't drift. Clears
   *  `favoritesMayAdd`, `favoritesPrivateHalf` and `favoritesPrivateBytes` too: each is an
   *  observation about ONE account. */
  resetFavoritesSync: () => void;

  /**
   * May a change that nobody pressed for go into this account's list? What
   * `mayAddUnasked` said about the last list read or published: the favorites
   * setting it said yes UNDER, or null for no, and until then. A yes counts only
   * while the setting is still that one: another device's can arrive after the read.
   */
  favoritesMayAdd: FavoritesPrivacy | null;
  setFavoritesMayAdd: (under: FavoritesPrivacy | null) => void;

  /**
   * Does the stored kind:10333 carry an encrypted half at all.
   *
   * Read off `FavoritesRead.content` being non-empty, which is a plain field of
   * the event the hydrator already fetches — **no decrypt, no signer prompt**.
   * That is the whole point: "is there a private half" is answerable for free,
   * while "what is in it" costs an approval sheet, and the repair tool on
   * /favorites is worth showing only for the first answer.
   *
   * 'unknown' is a real third state and must never be flattened into 'none'.
   * It covers signed out, a read still in flight, and a read that came back
   * untrustworthy — and the last of those is why: hiding the one control that
   * repairs a private half, on the strength of a read that never answered,
   * hides it from exactly the person who needs it. <RelayTools> shows the tool
   * on 'present' and while `favoritesSync` is 'degraded', and hides it
   * otherwise.
   *
   * `privateUnreadable` counts as 'present': a half this signer cannot open is
   * still a half, and it is the state most in need of the tool.
   */
  favoritesPrivateHalf: FavoritesPrivateHalf;
  setFavoritesPrivateHalf: (h: FavoritesPrivateHalf) => void;

  /**
   * The private half's plaintext size in UTF-8 bytes, as the last read that
   * OPENED it measured it: 0 when it holds nothing, null when no read has
   * opened it. Past `PRIVATE_PLAINTEXT_WARN` the event outgrows the size many
   * relays accept, which `<FavoritesPrivacyControl>` says on screen.
   */
  favoritesPrivateBytes: number | null;
  setFavoritesPrivateBytes: (n: number | null) => void;

  /**
   * The "where should these go?" dialog is open.
   *
   * Lifted for the same reason `signInOpen` and `walletOpen` are: the thing
   * that decides it has to open is `requestFavoritesSync`, the one funnel every
   * heart goes through, and the thing that renders it is a modal mounted once
   * in <AppHeader>. Thirteen heart render sites cannot each own a dialog.
   */
  favPrivacyPrompt: boolean;
  setFavPrivacyPrompt: (open: boolean) => void;


  // Everybody this screen BLOCKS: the signed-in account's NIP-51 kind:10000 mute
  // list, hydrated on login from the user's relay event, plus the people blocked
  // on this device while nobody was signed in (`blockedPubkeys` below). Filter is
  // applied at render time in NoteCard and every other surface that shows what
  // another person wrote (docs/nostr.md, "Muting a person").
  mutedPubkeys: Set<string>;
  /** The `word` tags of the same list, lower case (`mutedWordsOf`). A note or
   *  reply whose text contains one is hidden like a muted author's
   *  (`mutedWordHit`). This app writes no word mutes; another client does. */
  mutedWords: string[];
  /** The "Hide likely spam" switch (`storage.spamFold`,
   *  inverted). True: a reply the spam rule marks is not rendered and no fold
   *  box is either. False: it is folded behind "N replies hidden as likely
   *  spam · SHOW". ON by default (Chad, 2026-11-29). `<NoteCard>` selects it. */
  hideSpam: boolean;
  /** Writes the switch through and then reads it BACK, so the control shows
   *  what persisted (or what `safeSet`'s memory mirror holds this visit). */
  setHideSpam: (hide: boolean) => void;
  /** The "New count on the tab" switch (`storage.newBadgeOff`,
   *  inverted). True: the New tab shows how many new episodes and albums wait,
   *  and the app checks for them when it opens (`<NewCheckOnOpen>`). False: no
   *  number and no check on open; New still checks when it opens. ON by default
   *  (Chad, 2026-12-05). `<TabBar>` and `<NewCheckOnOpen>` select it. */
  newBadge: boolean;
  /** Writes the switch through and reads it back, as `setHideSpam`. */
  setNewBadge: (on: boolean) => void;
  isMuted: (pubkey: string | undefined) => boolean;
  /** Who the MUTE dialog asks about, or null while it is closed. Lifted, and
   *  the dialog mounted once in the layout (`<BlockHost>`): the press comes from
   *  a card that is gone the moment the block lands, and from every route. */
  blockAsk: { pubkey: string; name: string } | null;
  askBlock: (who: { pubkey: string; name: string } | null) => void;
  /** The pay windows that a card or a row of a list opened, drawn by `<PayWindows>` in the layout:
   *  a list changes by itself, and a window inside it went with its row, or with the whole list.
   *  A list of them: two rows can each read their feed and then open. One for each thing to pay:
   *  the windows are `dynamic()`, so a second press can come before the first one is drawn. */
  payWindows: (PayWindow & { id: number })[];
  openPayWindow: (w: PayWindow) => void;
  closePayWindow: (id: number) => void;
  /** The "Muted accounts" window, for a visitor with no account menu. */
  blockedOpen: boolean;
  setBlockedOpen: (open: boolean) => void;
  mutePubkey: (pubkey: string) => void;
  unmutePubkey: (pubkey: string) => void;
  /** The ONE way to put a mute list in the store: authors and words together,
   *  so no caller can set one and leave the other describing an older list. */
  setMutes: (state: MuteListState) => void;
  /**
   * Whether the last hydration could open the PRIVATE half of the mute list.
   *
   * It exists because a withheld private half renders as a SHORTER LIST and
   * nothing else — indistinguishable from an account that muted fewer people,
   * which is the silent-guard failure CLAUDE.md forbids. The blob is preserved
   * verbatim either way, so nothing is lost; the user simply has no way to know
   * their private mutes are not being applied on this device.
   *
   * 'idle' is the pre-hydration and signed-out state, never a failure. 'ok'
   * covers both "there is no private half" and "we opened it".
   */
  mutesSync: 'idle' | 'ok' | 'degraded';
  /**
   * WHY it is withheld, because the user's next move differs.
   *
   * 'withheld' — we did not ask: we chose not to (an out-of-browser signer on
   * a cold start), or the session's bunker had not reconnected yet, in which
   * case `hydrateMutes` opens it by itself when it does. Nothing is wrong; the
   * control spends the prompt on purpose.
   * 'private-unreadable' — we asked and could not open it. Retrying is worth a
   * try; the cipher may be one this signer does not implement.
   * 'unread' — no relay answered, so not even the public half is known. What is
   * saved on this device filters, nothing is published over it, and
   * `startMutesReadRetry` reads again by itself.
   *
   * Null while the status is anything but 'degraded'.
   */
  mutesSyncReason: 'withheld' | 'private-unreadable' | 'unread' | null;
  setMutesSync: (s: 'idle' | 'ok' | 'degraded', reason?: 'withheld' | 'private-unreadable' | 'unread') => void;
  /**
   * <MutesSyncNotice>'s button is waiting for the signer. Here and not in the
   * component, which unmounts with the account menu: closed and opened again
   * mid-wait, its button was pressable, and a second press asked the signer twice.
   */
  mutesLoading: boolean;
  setMutesLoading: (on: boolean) => void;
  /**
   * The pubkey whose last mute-list publish kept its private entries on this
   * device, because the signer cannot encrypt them (`saveMuteList`). Null
   * once a publish could. <MutesSyncNotice> says so for the signed-in account.
   */
  mutesKeptHere: string | null;
  /**
   * The account whose last block or unblock is on no relay after its own tries, and
   * why. Null when nothing waits. <MutesSyncNotice> says so, with a RETRY.
   */
  mutesUnsaved: { pubkey: string; why: MuteUnsaved } | null;

  // Increments whenever a boost is written to localStorage so feed surfaces
  // can re-derive without polling. Source of truth stays in storage.boosts.
  boostsTick: number;
  bumpBoosts: () => void;
}


// A FAVORITES WRITE THAT DID NOT REACH DISK MUST NOT LEAVE ITS BASELINE BEHIND.
//
// `storage.favBaseline` is a promise that this device's local state will keep
// asserting those ids, and it is what tells another app's entry from one the
// user removed here. It is a few hundred bytes. The favourites it speaks for
// are hundreds of KB of titles, authors and artwork URLs, written to a
// different key with no atomicity between them.
//
// So the small one lands and the large one does not. `safeSet` falls back to an
// in-memory mirror it cannot persist, and the next page load reads a baseline
// naming every favourite beside a cache holding none — which reads as "this
// device removed all of them". That is how a live account lost 213 groups and
// 232 items on 2026-08-21.
//
// `trustedBaseline` (lib/nostr/favorites-sync.ts) already refuses a baseline on
// a device caching NOTHING. This covers the case it cannot see: a STALE cache,
// where an older, smaller write persisted and the newer one did not. Non-empty,
// so it looks believable, and the difference between the two is a silent
// partial delete.
//
// Clearing costs one delayed unfavourite; the next successful cycle rewrites
// both keys together. Both callers pass the npub they just wrote under, so a
// signed-out (guest) write has no baseline to drop.
/**
 * Record whether this device is holding nothing ON PURPOSE.
 *
 * An empty store beside a baseline that claims ids is two different situations
 * with identical bytes — an unhydrated store, and a user who unfavorited
 * everything — and `baselineIsTrustworthy` refused both. Refusing the first is
 * what stopped a live account losing 213 groups on 2026-08-21. Refusing the
 * second is why "delete all my favorites" silently did nothing and every entry
 * came back on the next reload.
 *
 * The difference is only knowable HERE, at the moment of the action: an
 * unhydrated store never calls a remover. So the removers record it and the
 * adders clear it, and every reader downstream gets an answer instead of a
 * guess.
 *
 * Deliberately keyed off the FULL local set, both maps together — they share
 * one event, so "empty" means empty of both.
 */
/**
 * Record — or retire — "the user deliberately emptied their whole list".
 *
 * This flag is the most powerful thing in the favorites path: `deliberatelyEmpty`
 * makes `baselineIsTrustworthy` return true UNCONDITIONALLY, and
 * `emptyIsIntentional` waves the merge past `wholesale-delete`. It switches off
 * both wipe guards at once, so what sets it has to be a real statement of
 * intent, not a coincidence.
 *
 * **"The store is empty now" is NOT that statement, and the difference is the
 * 2026-08-21 wipe.** On a device whose favorites cache failed to reach disk —
 * quota or blocked storage on iOS Safari, both documented — the library renders
 * empty while `bmb:favBaseline:*` (a few hundred bytes, so it landed) still
 * names all 213 ids. The user taps one heart on and off, the store is `{}`/`{}`,
 * and the naive version writes the flag. The next cycle then trusts that
 * baseline, skips the guard, and publishes the shared kind:10333 empty.
 *
 * So setting it takes two things the naive version does not ask for:
 *
 *   - the cache write LANDED (`landed`) — a flag recorded beside a cache that
 *     did not persist is a claim about a list nobody can see, and
 *   - the store COVERED what the baseline claims before this removal, so what
 *     was cleared really was the whole list rather than the part this device
 *     happened to be showing.
 *
 * Retiring it is unconditional, and must stay that way: a non-empty store is
 * proof the user did not clear everything, whatever they did a moment ago.
 */
function markClearedIfEmpty(
  npub: string | undefined,
  favorites: Record<string, unknown>,
  episodes: Record<string, unknown>,
  prevFavorites: Record<string, unknown>,
  prevEpisodes: Record<string, unknown>,
  landed: boolean,
) {
  if (!npub) return;
  const empty = Object.keys(favorites).length === 0 && Object.keys(episodes).length === 0;
  if (!empty) {
    storage.favCleared.set(npub, false);
    return;
  }
  if (!landed) return;
  const baseline = storage.favBaseline.get(npub);
  const held = new Set([...Object.keys(prevFavorites), ...Object.keys(prevEpisodes)]);
  // The baseline stores full NIP-73 identifier strings; the store is keyed by
  // bare guids. Compare on the trailing guid so the two are talking about the
  // same thing.
  const bareId = (id: string) => id.slice(id.lastIndexOf(':') + 1);
  const claimed = [
    ...baseline.feeds, ...baseline.items,
    ...(baseline.privateFeeds ?? []), ...(baseline.privateItems ?? []),
  ];
  const covered = claimed.every((id) => held.has(bareId(id)));
  if (!covered) return;
  storage.favCleared.set(npub, true);
}

function dropBaselineIfWriteFailed(landed: boolean, npub: string | undefined, what: string) {
  if (landed || !npub) return;
  // **The PUBLIC half only.** The two-field literal reads back with
  // `privateFeeds: []` / `privateItems: []`, which disowns every private claim
  // as a side effect — and the private entries live in a different place and
  // were not affected by this failed write. Unclaimed, `mergeFavoritesList`
  // reads them as another writer's and carries them through every republish:
  // unremovable, while the app still renders a heart for them.
  storage.favBaseline.set(npub, { ...storage.favBaseline.get(npub), feeds: [], items: [] });
  storage.favBefore.set(npub, null);
  console.warn(
    `[favorites] the ${what} cache did not reach disk — dropping this device's baseline so it `
    + 'cannot be read as a removal on the next load. Local state is intact for this session only.',
  );
}

/** Where `current` sits in the listen queue, or -1.
 *
 *  The `.length` short-circuit is not a micro-optimisation: it is what makes
 *  "an empty listen queue costs nothing" literally true, down to not running
 *  `epKey`. */
function queueIndexOf(s: AppState): number {
  if (!s.current || !s.listenQueue.length) return -1;
  return queuePlace(s.listenQueue, s.current.episode, s.current.podcast);
}

/** A press on 📺 Video that changes nothing. */
const refusePicture = (s: AppState): Partial<AppState> =>
  (s.current ? { pictureRefused: { key: epKey(s.current.episode), n: (s.pictureRefused?.n ?? 0) + 1 } } : {});

/**
 * Where the row of Up Next that the player has now is, playing or paused, or -1. Not when the
 * item plays from the favorites shuffle, which is asked before the queue (`stepTo`), or as a
 * preview: the queue then does not go on after it, and its order stays as it is.
 */
export function queueCurrentAt(s: AppState): number {
  if (!s.listenQueue.length || !s.current || shuffleIndex(s) >= 0 || s.previewKey === epKey(s.current.episode)) return -1;
  return queueIndexOf(s);
}

/**
 * The queue with the item that the player has on top, and that move said to the other devices.
 * **Also when it is on top already**: the list can hold a row above it that `setSyncedQueue` shows
 * below it, and what the listener moves next counts from the screen. A move that the list has
 * already goes nowhere (`plan`).
 */
function currentOnTop(s: AppState): QueueItem[] {
  const at = queueCurrentAt(s);
  if (at < 0) return s.listenQueue;
  const rows = moveRow(s.listenQueue, at, 0);
  persistQueue(s, rows, rows[0]);
  return rows;
}

const queuedEpisode = (i: QueueItem) => i.episode;

/** The version the listener picked for this episode, or undefined. A live item and a stream
 *  have none: they start with the sound each time (`hlsOnAudio` in `<Player>`). */
export function pickOf(episode: Episode, podcast: Podcast): PlayVersion | undefined {
  return takesPick(episode) ? useApp.getState().picks.get(resumeKey(episode, podcast)) : undefined;
}
const takesPick = (e: Episode) => e.liveStatus !== 'live' && e.liveStatus !== 'pending' && !isHlsUrl(e.enclosureUrl);

/** Change what `bmb:play_as` holds. Read again first: another tab may have written. */
function editPlayAs(edit: (p: StoredPlayAs) => void): void {
  const p = storage.playAs.get();
  edit(p);
  if (!storage.playAs.set(p)) console.warn('[player] Audio or Video did not reach disk: it holds for this session only.');
}

/** The start value of `videoMode`, for every place that sets `current`: does this item
 *  start with the picture? As the listener picked for it (Chad, 2026-12-26: "remember which
 *  version was being played"). With no pick: when its main file is a video, but not when its
 *  download is the SOUND: the listener put that on the device to play it with no network, and
 *  the picture would stream over it. Never a file this tab played and found to hold only
 *  sound.
 *
 *  `clip`: it starts as a VIDEO clip. Then the picture is what was asked for, also over a pick
 *  of Audio; but it gives way where the picture failed or cannot sound here, and, with a sound
 *  file beside it and no pick of Video, where it was too slow or the data saver is on. */
export function startsWithPicture(episode: Episode, podcast: Podcast, clip = false): boolean {
  const video = episodeVideo(episode)?.source;
  if (!video || useApp.getState().soundOnlyFiles.has(video)) return false;
  const pick = pickOf(episode, podcast);
  if (clip) {
    return !pictureHasNoSound(episode) && !useApp.getState().failedPictures.has(video) && !pictureOutOfReach(episode)
      && (pick === 'video' || !clipSoundInstead(episode));
  }
  if (pick === 'audio') return false;
  if (pick === 'video') return !pictureHasNoSound(episode) && !useApp.getState().failedPictures.has(video) && !pictureOutOfReach(episode);
  return mainFileIsVideo(episode) && !downloadManager.holdsSound(episode) && !soundInstead(episode, podcast);
}

/** No network, and the video is not on the device. Downloads that are not read yet say
 *  nothing, and `<Player>` asks again when they are. */
function pictureOutOfReach(episode: Episode): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
    && (!mainFileIsVideo(episode) || downloadManager.holdsSound(episode) || downloadManager.localKeyFor(episode) === null);
}

/**
 * Why the app plays this item as sound when nobody asked for that, or null: this browser
 * cannot play the sound of its video (`noSoundFiles`, also of a copy on the device, but not
 * with no network: that copy is then all there is), its picture
 * was too slow (`slowPictures`), or the browser's data saver is on. Only an item that has an
 * audio file beside its video, never over the version the listener picked, and not one with a
 * copy on the device: its sound is the listener's own choice, and its picture costs no data. The press does
 * not win over a video with no sound here (`pictureHasNoSound`). With the
 * downloads not read yet nothing is decided; `<Player>` asks again. The surfaces say it while
 * it holds.
 */
export function soundInstead(episode: Episode, podcast: Podcast): 'silent' | 'slow' | 'saver' | null {
  const { goneFiles, noSoundFiles, slowPictures } = useApp.getState();
  if (!mainFileIsVideo(episode) || episodeSound(episode, goneFiles).source === episode.enclosureUrl) return null;
  const video = episodeVideo(episode)!.source;
  if (downloadManager.holdsSound(episode)) return null;
  if (noSoundFiles.has(video)) return pictureHasNoSound(episode) ? 'silent' : null;
  if (pickOf(episode, podcast)) return null;
  if (downloadManager.localKeyFor(episode) !== null) return null;
  return slowPictures.has(video) ? 'slow' : dataSaverOn() ? 'saver' : null;
}

/** `soundInstead` for a video clip, which can also be of an EXTRA video. A download counts only
 *  when it is the picture: that one is never too slow. */
export function clipSoundInstead(episode: Episode): 'slow' | 'saver' | null {
  const { goneFiles, slowPictures } = useApp.getState();
  const onDevice = mainFileIsVideo(episode) && downloadManager.localKeyFor(episode) !== null && !downloadManager.holdsSound(episode);
  if (onDevice || !soundBeside(episode, goneFiles)) return null;
  return slowPictures.has(episodeVideo(episode)?.source ?? '') ? 'slow' : dataSaverOn() ? 'saver' : null;
}

/**
 * This browser cannot play the sound of the item's video, and the item has an audio file: the
 * app never goes to that picture, also not at a press on 📺 Video (Chad, 2026-12-24: "when they
 * click on the video, we just say that it doesn't have sound"). With no network a copy of the
 * video on the device is all there is, so that one plays.
 */
export function pictureHasNoSound(episode: Episode): boolean {
  const { goneFiles, noSoundFiles } = useApp.getState();
  const video = episodeVideo(episode)?.source;
  if (!video || !noSoundFiles.has(video) || !soundBeside(episode, goneFiles)) return false;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return !offline || downloadManager.localKeyFor(episode) === null || downloadManager.holdsSound(episode);
}

/** Where `current` sits in the shuffle, or -1 — with no shuffle, -1 before
 *  anything else runs. */
function shuffleIndex(s: AppState): number {
  if (!s.current || !s.shuffle) return -1;
  return shuffleIndexOf(s.shuffle.items, s.current.episode);
}

/** `current` set to one shuffle row, playing — the shape every move inside the
 *  shuffle shares. Each row carries its own show, so the start rule is asked
 *  about THAT show. */
function shuffleRow(item: QueueItem): Partial<AppState> {
  return {
    current: { episode: item.episode, podcast: item.podcast },
    isPlaying: true,
    positionSec: savedStartSec(item.episode, item.podcast),
    videoMode: startsWithPicture(item.episode, item.podcast),
    // A left-over preview stops playback when the song it names ends — which
    // would stop the shuffle the day it reaches that song.
    previewKey: null,
  };
}

/**
 * Must a press of ⏮/⏭ walk PAST this row? Yes when its file is in `gone` and
 * the phone holds no copy of it.
 *
 * WHY THE PRESS, AND NOT ONLY THE ENDING (review of the merged #541/#545/#547,
 * 2026-11-14): the skip in `<Player>` worked only when a list moved on by
 * itself. A press landed on the dead file, and
 * - **⏮ could not get back past a dead track.** In a shuffle C → D (dead,
 *   skipped) → E, ⏮ on E loaded D, D failed, and the skip moved FORWARD — to E
 *   again, at 0:00. Every press did the same, so C was out of reach.
 * - **on the lock screen it loaded a known-dead file in the background**, and
 *   on an iPhone that load error ends the page's audio (#555): the next track
 *   sits at 0:00 under a page that believes it plays. Since #547 iOS shows
 *   ⏮/⏭ there for music, so a press reached this.
 *
 * A DOWNLOADED song plays from the phone whatever its host answers — the
 * early check's own rule — and `localKeyFor` answering `undefined` (the
 * download index not read yet) is "maybe", so that row is landed on too.
 */
export function listenerPassesOver(gone: ReadonlySet<string>, episode: Episode): boolean {
  if (!episodeIsGone(gone, episode)) return false;
  return downloadManager.localKeyFor(episode) === null;
}

/** `listenerPassesOver` for one state, or nothing to pass when no file is dead. */
function listenerPass(s: AppState): ((e: Episode) => boolean) | undefined {
  const gone = s.goneFiles;
  return gone.size ? (e) => listenerPassesOver(gone, e) : undefined;
}

let shuffleSeq = 0;

/** Does REPEAT wrap the shuffle? Only one a repeating playlist started. */
function shuffleRepeats(s: AppState): boolean {
  return !!s.repeatList && !!s.shuffle?.source && s.shuffle.source === s.repeatList;
}

/** Does REPEAT wrap `list`, the playing show's rows? Only the repeating
 *  playlist's own rows (they play with it as their show), and only once the
 *  list is all loaded. */
function episodeQueueRepeats(s: AppState, list: ShowList): boolean {
  return !!s.repeatList && list.complete && !!s.current
    && listKey(s.current.podcast) === s.repeatList;
}

/** `episodeQueue` and its two fields as one `ShowList`. */
export function openedList(s: Pick<AppState, 'episodeQueue' | 'episodeQueueOwner' | 'episodeQueueComplete'>): ShowList {
  return { episodes: s.episodeQueue, owner: s.episodeQueueOwner, complete: s.episodeQueueComplete };
}

/**
 * The state patch that moves playback one PLAYABLE row along `step`, or `null`
 * when there is nowhere to go.
 *
 * Shared by `playNext` and `playPrev` because the two differ by the sign alone,
 * and the interesting half — which rows may be landed on — is `nextPlayableIndex`
 * in lib/util.ts, where it can be read by `<TransportControls>` too.
 *
 * **Two queues, and the listen queue wins.** It wins only when it holds what is
 * playing, which is what keeps the whole feature additive: `queueIndexOf`
 * answers -1 for anything that was never queued, and every line below that
 * guard is the code that shipped before the queue existed, reached on exactly
 * the states it was reached on before.
 *
 * In the third branch `podcast` is carried from the current item rather than
 * looked up, because the list walked is one feed's display order and every row
 * in it belongs to the same show. **That is the sentence the listen queue
 * breaks**, and why a queued item carries its own.
 *
 * **That list is the PLAYING show's, never the list opened last**
 * (`playingShowList`): `episodeQueue` when the page on screen is that show,
 * else `keptQueue`, else nowhere to go. One song is a row of its album and of
 * every playlist naming it, under the same id, so a row match alone walked a
 * playlist opened after its album's song started, under the album's show
 * (full-code review 2026-11-19; `e2e:albumpanel` 6–11).
 *
 * `passOver` is the listener's press (`listenerPass`): the same walk, past the
 * files this tab knows are dead, in all three lists.
 */
function stepTo(
  s: AppState,
  step: 1 | -1,
  passOver?: (e: Episode) => boolean,
): Partial<AppState> | null {
  if (!s.current) return null;
  const passItem = passOver && ((i: QueueItem) => passOver(i.episode));

  // The shuffle is asked FIRST for its own tracks. A hearted single can also
  // sit in Up Next; asked second, reaching it would drain it from Up Next and
  // leave the shuffle. It never drains — it is a list, and ⏮ goes back — and
  // it refuses at either end rather than falling through to another list.
  const sIdx = shuffleIndex(s);
  if (sIdx >= 0) {
    const items = s.shuffle!.items;
    const to = nextPlayableIndexRepeating(items, sIdx, step, queuedEpisode, passItem, shuffleRepeats(s));
    return to < 0 ? null : shuffleRow(items[to]);
  }

  const qIdx = queueIndexOf(s);
  if (qIdx >= 0) return queueStepTo(s, qIdx, step, passItem);

  const list = playingShowList(s.current, openedList(s), s.keptQueue);
  if (!list) return null;
  // By `isPlayingRow`, not `id` alone: a favorites-shuffle track reaches the
  // player under an id the album's own row does not carry.
  const idx = playingRowIndex(list.episodes, s.current);
  const to = nextPlayableIndexRepeating(list.episodes, idx, step, (e) => e, passOver, episodeQueueRepeats(s, list));
  if (to < 0) return null;
  const episode = list.episodes[to];
  return {
    current: { episode, podcast: s.current.podcast },
    isPlaying: true,
    // Same resume rule as `play()`. A `playsAsTracks` queue gets 0 from it.
    positionSec: savedStartSec(episode, s.current.podcast),
    videoMode: startsWithPicture(episode, s.current.podcast),
  };
}

/**
 * One step inside the listen queue.
 *
 * **Forward DRAINS, back does not.** An item you skip past is one you are done
 * with, so it leaves — otherwise the only way to empty a queue is to listen to
 * all of it and a skipped item comes round forever. Going back is a
 * correction, not a completion, so it moves and removes nothing. Tapping a row
 * (`playFromQueue`) is the third motion and removes nothing either: it puts that row on top.
 *
 * **It returns `null` at the end rather than clearing and stopping**, which is
 * where this departs from the design PR #132 shipped. `nextPlayableIndexBy`
 * refusing a step is what `<TransportControls>` reads to disable the button,
 * and the rule there runs both ways: a control may not be enabled to do
 * something other than what it draws. A skip glyph that stops playback and
 * empties the last row is drawn wrong. The last item still leaves — when it
 * FINISHES, which is `handlePlaybackEnded`'s job.
 *
 * **Forward also drains the DEAD items a press walked over** (`passOver`) —
 * the automatic skip drains those too (`skipDeadTrack`), and one left behind
 * would sit in Up Next for good. Only those: a row the walk passes for having
 * no audio stays where it was, as it always has. Back still removes nothing.
 */
function queueStepTo(
  s: AppState,
  qIdx: number,
  step: 1 | -1,
  passOver?: (i: QueueItem) => boolean,
): Partial<AppState> | null {
  const to = nextPlayableIndexBy(s.listenQueue, qIdx, step, queuedEpisode, passOver);
  if (to < 0) return null;
  const item = s.listenQueue[to];
  return {
    // Filtering by INDEX off the pre-step array, never by key off the new one.
    ...(step === 1
      ? { listenQueue: s.listenQueue.filter((it, i) => i !== qIdx && !(i > qIdx && i < to && passOver?.(it))) }
      : null),
    current: { episode: item.episode, podcast: item.podcast },
    isPlaying: true,
    // Same resume rule as `play()` and the episode-list `stepTo`. Each item
    // carries its own show, so the saved place is looked up against THAT.
    positionSec: savedStartSec(item.episode, item.podcast),
    videoMode: startsWithPicture(item.episode, item.podcast),
  };
}

/** The history's write-through, on `persistQueue`'s terms. */
function persistHistory(items: HistoryItem[]): boolean {
  const landed = storage.playHistory.set(items);
  if (!landed) {
    console.warn(
      '[history] the play history did not reach disk — it holds for this session only. '
      + 'The store is full or blocked.',
    );
  }
  return landed;
}

/**
 * Write the queue through to disk, and do not drop `safeSet`'s answer.
 *
 * Same choke-point shape as `editAccountMutes` below, and the same reason: five
 * writers is five places to forget. `s` is the state BEFORE the change: the two queues
 * beside each other say what the listener did.
 */
function persistQueue(s: Pick<AppState, 'identity' | 'listenQueue'>, items: QueueItem[], moved?: QueueItem): boolean {
  const npub = s.identity?.npub ?? null;
  // "Sync my queue": what changed goes to the person's other devices (lib/queue-log.ts).
  const logged = noteQueueChange(npub, s.listenQueue, items, moved);
  const landed = storage.listenQueue.set(npub, items) && logged;
  if (!landed) {
    console.warn(
      '[queue] Up Next did not reach disk — it holds for this session only. '
      + 'The store is full or blocked.',
    );
  }
  return landed;
}

/**
 * Apply a step patch, persisting the queue when the step changed it.
 *
 * The boolean is "did playback MOVE", which is what `<Player>`'s `onEnded`
 * asks. It is deliberately `!!patch.current` rather than `!!patch`: a drain can
 * change state without moving, and answering true for one would leave
 * `isPlaying` true over an element that has stopped — the ❚❚-over-silence bug
 * the return value exists for.
 */
function applyStep(
  patch: Partial<AppState> | null,
  set: (p: Partial<AppState>) => void,
  get: () => AppState,
): boolean {
  if (!patch) return false;
  set(patch.listenQueue
    ? { ...patch, listenQueueSaved: persistQueue(get(), patch.listenQueue) }
    : patch);
  return !!patch.current;
}

/** The player's state when `play` or `playFromLink` starts an item. */
const started = (episode: Episode, podcast: Podcast, startSec?: number) => ({
  current: { episode, podcast },
  isPlaying: true,
  positionSec: startSec ?? savedStartSec(episode, podcast),
  videoMode: startsWithPicture(episode, podcast),
  shuffle: null,
  previewKey: null,
  clip: null,
});

/** `item` in the player, PAUSED, at its saved place (`revealNowPlaying`, `revealTaken`). */
const revealed = (s: AppState, item: QueueItem) => {
  const current = { episode: item.episode, podcast: item.podcast };
  // The LIST that owned it comes back in the same `set` (docs/ui.md, "A
  // resume keeps the list"): the shuffle, or the album's or playlist's rows,
  // only when it holds this item (`restorePlayList`). Never through
  // `startShuffle` or `shuffleRow`, which PLAY — this is a reveal, paused.
  const back = restorePlayList(storage.playList.get(), current, s.episodeQueueOwner);
  return {
    current,
    positionSec: savedStartSec(item.episode, item.podcast),
    videoMode: startsWithPicture(item.episode, item.podcast),
    ...(back?.shuffle ? { shuffle: { id: ++shuffleSeq, ...back.shuffle } } : {}),
    ...(back?.episodeQueue ? {
      episodeQueue: [...back.episodeQueue.episodes],
      episodeQueueOwner: back.episodeQueue.owner,
      episodeQueueComplete: back.episodeQueue.complete,
    } : {}),
    ...(back?.keptQueue ? { keptQueue: back.keptQueue } : {}),
    ...(back?.repeatList ? { repeatList: back.repeatList } : {}),
  };
};

export const useApp = create<AppState>((set, get) => ({
  identity: null,
  setIdentity: (i) => {
    const before = get().identity?.pubkey;
    if (before && before !== i?.pubkey) stopMuteSave(before);
    set({ identity: i });
  },

  current: null,
  isPlaying: false,
  positionSec: 0,
  episodeQueue: [],
  episodeQueueOwner: null,
  keptQueue: null,

  previewKey: null,
  clip: null,
  clipFiles: 0,
  pictureBoxes: { page: null, sheet: null },
  setPictureBox: (place, box) => set((s) => (s.pictureBoxes[place] === box ? {} : { pictureBoxes: { ...s.pictureBoxes, [place]: box } })),
  playClip: (asked, podcast, c, asIs) => {
    const st = get();
    const episode = c.video ? withClipVideo(asked, c.video) : asked;
    const clip: ClipPlay = { ...c, key: epKey(episode), ended: false };
    // The same episode already loaded: seek it, so the element and its buffer stay. By show AND
    // guid (`queuePlace`): another feed can use the same item GUID, and is another episode.
    if (st.current && queuePlace([st.current], episode, podcast) === 0) {
      const ep = c.video ? withClipVideo(st.current.episode, c.video) : st.current.episode;
      // The picture of a video clip played before is not the episode's own: a sound clip after
      // it starts as the episode does. Else what is on stays on, as before there were video clips.
      const starts = asIs || !(c.video || clipBringsPicture(st)) ? st.videoMode : startsWithPicture(ep, podcast, !!c.video);
      set({
        clip,
        isPlaying: true,
        previewKey: null,
        ...(ep !== st.current.episode ? { current: { ...st.current, episode: ep }, clipFiles: st.clipFiles + 1 } : {}),
        // Another file: it starts at the clip, and not at the place of the one before.
        ...(starts !== st.videoMode || ep !== st.current.episode ? { videoMode: starts, positionSec: c.startSec } : {}),
      });
      st.requestSeek(c.startSec);
      return;
    }
    set({
      current: { episode, podcast },
      isPlaying: true,
      positionSec: c.startSec,
      videoMode: startsWithPicture(episode, podcast, !!c.video),
      shuffle: null,
      previewKey: null,
      clip,
    });
  },
  setClip: (c) => set({ clip: c }),
  clipMaker: null,
  openClipMaker: (asked, podcast, mark) => {
    // The pause first, by itself: it writes the place of what plays (`useResumePosition`).
    if (get().isPlaying) set({ isPlaying: false });
    const st = get();
    const { current, positionSec, videoMode, shuffle, keptQueue, previewKey, clip } = st;
    const same = !!current && queuePlace([current], asked, podcast) === 0;
    // One that names no show makes no clip: the item that was looked up takes its place.
    const keep = same && !!(current.podcast.podcastGuid || current.episode.podcastGuid);
    const from = keep ? current.episode : asked;
    const video = bookmarkVideo(mark);
    const episode = video ? withClipVideo(from, video) : from;
    const t = bookmarkRange(mark.t).start;
    set({
      clipMaker: { mark, key: epKey(episode), before: { current, positionSec, videoMode, shuffle, keptQueue, previewKey, clip } },
      current: keep && episode === from ? current : { episode, podcast: keep ? current.podcast : podcast },
      ...(same && episode !== from ? { clipFiles: st.clipFiles + 1 } : {}),
      videoMode: !!mark.video && startsWithPicture(episode, podcast, true),
      positionSec: t,
      shuffle: null,
      previewKey: null,
      clip: null,
    });
    if (same) st.requestSeek(t);
  },
  closeClipMaker: () => {
    const st = get();
    const held = st.clipMaker;
    if (!held) return;
    // Two steps: while the first one runs, the maker's place is still held.
    // Not when the listener went on to something else, on the lock screen.
    if (makerHolds(st, st.current?.episode)) {
      const { before } = held;
      const same = !!before.current && queuePlace([st.current!], before.current.episode, before.current.podcast) === 0;
      const otherFile = same && episodeVideo(before.current!.episode)?.source !== episodeVideo(st.current!.episode)?.source;
      set({
        ...before,
        // The item as it is now: its value block can be read by this time.
        ...(same && !otherFile ? { current: st.current } : {}),
        ...(otherFile ? { clipFiles: st.clipFiles + 1 } : {}),
        isPlaying: false,
      });
      if (same) st.requestSeek(before.positionSec);
    }
    set({ clipMaker: null });
  },
  // `play` and `cue` END a shuffle: they are how the listener picks something
  // else, and a list left behind would wake up the day one of its tracks plays
  // again. The shuffle's own moves set `current` directly and never call these.
  play: (episode, podcast, startSec) => set(started(episode, podcast, startSec)),
  // One `set`, so a subscriber sees the start and its mark together.
  playFromLink: (episode, podcast, startSec) => set((s) => ({ ...started(episode, podcast, startSec), linkStarts: s.linkStarts + 1 })),
  linkStarts: 0,
  // A preview is a choice made outside the shuffle, so it ends it, as `play` does.
  playPreview: (episode, podcast) =>
    set({
      current: { episode, podcast },
      isPlaying: true,
      positionSec: 0,
      videoMode: startsWithPicture(episode, podcast),
      previewKey: epKey(episode),
      shuffle: null,
      clip: null,
    }),
  cue: (episode, podcast, startSec) =>
    set({
      previewKey: null,
      clip: null,
      current: { episode, podcast },
      isPlaying: false,
      positionSec: startSec ?? savedStartSec(episode, podcast),
      videoMode: startsWithPicture(episode, podcast),
      shuffle: null,
    }),
  restoreLive: (episode, podcast, o) =>
    set({
      current: { episode, podcast },
      isPlaying: o.playing,
      // A live item has no place to come back to: it starts at the live edge.
      positionSec: 0,
      videoMode: startsWithPicture(episode, podcast),
      shuffle: null,
      previewKey: null,
      clip: null,
      playerExpanded: o.expanded,
      autoResumeKey: o.playing ? epKey(episode) : null,
      liveResumeBlocked: null,
    }),
  autoResumeKey: null,
  liveResumeBlocked: null,
  noteAutoplayRefused: (key) =>
    set((s) => (s.autoResumeKey === key ? { autoResumeKey: null, liveResumeBlocked: key } : {})),
  clearAutoResume: () =>
    set((s) => (s.autoResumeKey || s.liveResumeBlocked ? { autoResumeKey: null, liveResumeBlocked: null } : {})),
  signalWait: false,
  jumping: false,
  setJumping: (b) => set((s) => (s.jumping === b ? {} : { jumping: b })),
  setSignalWait: (b) => set((s) => (s.signalWait === b ? {} : { signalWait: b })),
  togglePlay: () => set((s) => ({ isPlaying: !s.isPlaying })),
  setPlaying: (b) => set({ isPlaying: b }),
  setPosition: (s) => set({ positionSec: s }),

  videoMode: false,
  setVideoMode: (b) => {
    const { current } = get();
    if (b && current && pictureHasNoSound(current.episode)) { set((s) => refusePicture(s)); return; }
    if (!current || !takesPick(current.episode)) { set({ videoMode: b }); return; }
    const key = resumeKey(current.episode, current.podcast);
    const v = b ? 'video' : 'audio';
    // In a video clip the press is about the clip (`asked`), so the episode keeps the choice it had.
    const keeps = !clipBringsPicture(get());
    if (keeps) editPlayAs((p) => p.picks.set(key, { v, at: Date.now() }));
    const video = episodeVideo(current.episode)?.source;
    set((s) => ({
      videoMode: b,
      ...(keeps ? { picks: new Map(s.picks).set(key, v) } : { clip: s.clip && { ...s.clip, asked: b } }),
      ...(b && s.failedPictures.size ? { failedPictures: new Set([...s.failedPictures].filter((url) => url !== video)) } : {}),
    }));
  },
  playAsSound: (failed) => set((s) => ({ videoMode: false, ...(failed ? { failedPictures: new Set(s.failedPictures).add(failed) } : {}) })),
  failedPictures: new Set<string>(),
  picks: new Map<string, PlayVersion>(),
  slowPictures: new Set<string>(),
  pictureTooSlow: () => {
    const { current } = get();
    const video = current && episodeVideo(current.episode)?.source;
    if (!video) return;
    editPlayAs((p) => p.fails.set(video, { why: 'slow', at: Date.now() }));
    set((s) => ({ videoMode: false, slowPictures: new Set(s.slowPictures).add(video) }));
  },
  noSoundFiles: new Map<string, MuteWhy>(),
  pictureRefused: null,
  markNoSound: (url, toSound, why = 'heard') => {
    const s = get();
    const now = s.noSoundFiles.get(url);
    const known = now === why || (now && why === 'heard');
    if (!known) editPlayAs((p) => p.fails.set(url, { why, at: Date.now() }));
    const leaves = toSound && s.videoMode && !!s.current && episodeVideo(s.current.episode)?.source === url;
    set({
      ...(known ? {} : { noSoundFiles: new Map(s.noSoundFiles).set(url, why) }),
      // The press on 📺 Video that led here gets its answer.
      ...(leaves ? { videoMode: false, ...(pickOf(s.current!.episode, s.current!.podcast) === 'video' ? refusePicture(s) : {}) } : {}),
    });
  },
  clearNoSound: (url) => {
    const { noSoundFiles } = get();
    if (!noSoundFiles.has(url) || noSoundFiles.get(url) === 'heard') return;
    const left = new Map(noSoundFiles);
    left.delete(url);
    editPlayAs((p) => p.fails.delete(url));
    set({ noSoundFiles: left });
  },
  soundOnlyFiles: new Set<string>(),
  markSoundOnly: (url) =>
    set((s) => (s.soundOnlyFiles.has(url) ? {} : { soundOnlyFiles: new Set(s.soundOnlyFiles).add(url) })),

  seekReq: null,
  requestSeek: (t, starts) => set((s) => ({ seekReq: { t, n: (s.seekReq?.n ?? 0) + 1, starts } })),
  // Replaces `value` and NOTHING else. Touching episode.id or enclosureUrl
  // would re-run <Player>'s source effect (deps [episode.id, videoMode]) and
  // kill playback and the hls.js attachment mid-broadcast.
  syncCurrentValue: (guid, value) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid) return {};
      if (s.current.episode.value === value) return {};
      return { current: { ...s.current, episode: { ...s.current.episode, value } } };
    }),
  settleCurrentStream: ({ guid, value, liveValueState }) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid) return {};
      return { current: { ...s.current, episode: { ...s.current.episode, value, liveValueState } } };
    }),
  refreshCurrentValue: (guid, value, vts) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid) return {};
      const ep = { ...s.current.episode };
      let changed = false;
      if (value !== undefined && ep.value !== value) { ep.value = value; changed = true; }
      if (vts !== undefined && ep.valueTimeSplits !== vts) { ep.valueTimeSplits = vts; changed = true; }
      return changed ? { current: { ...s.current, episode: ep } } : {};
    }),
  refreshCurrentChapters: (guid, chaptersUrl) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid || s.current.episode.chaptersUrl === chaptersUrl) return {};
      return { current: { ...s.current, episode: { ...s.current.episode, chaptersUrl } } };
    }),
  lateFixLook: 0,
  refreshCurrentAlternates: (guid, read) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid) return {};
      // A video clip, or a bookmark of one, brought its own file to an episode with no list
      // (`withClipVideo`). Now the feed's list is here, and it wins.
      const own = broughtVideo(s);
      const had = s.current.episode.alternateEnclosures;
      if (own && read?.length && had?.length === 1 && had[0].source === own.url) {
        const { podcast } = s.current;
        const episode = withClipVideo({ ...s.current.episode, alternateEnclosures: read }, own);
        const moved = !sameFile(episodeVideo(episode)?.source, own.url);
        return {
          current: { podcast, episode },
          ...(moved ? { clipFiles: s.clipFiles + 1 } : {}),
          videoMode: s.videoMode && (!!s.clip?.asked || startsWithPicture(episode, podcast, true)),
        };
      }
      // A main file that is a video plays its picture already: another video under it would
      // change what plays. Its audio file is wanted (`episodeSound`).
      const alts = mainFileIsVideo(s.current.episode) ? soundAlternates(read) : read;
      const ep = withAlternatesIfAbsent(s.current.episode, alts);
      if (ep === s.current.episode) return {};
      const { podcast } = s.current;
      return {
        current: { podcast, episode: ep },
        // Its audio file is known only now, and the data saver is on: no more of the video.
        ...(s.videoMode && soundInstead(ep, podcast) ? { videoMode: false } : {}),
        // Its extra video is known only now, and the listener picked that.
        ...(!s.videoMode && !episodeVideo(s.current.episode) ? { videoMode: startsWithPicture(ep, podcast) } : {}),
      };
    }),
  // The feed did not answer, so BOOST says that rather than "no value block".
  markCurrentValueUnread: (guid) =>
    set((s) => {
      if (!s.current || !guid || s.current.episode.guid !== guid) return {};
      if (s.current.episode.value !== undefined) return {};
      return { current: { ...s.current, episode: { ...s.current.episode, liveValueState: 'unread' } } };
    }),
  // Owner and rows in one `set`, and the playing show's list kept when another
  // show's list replaces it (`keepPlayingShowList`).
  setEpisodeQueue: (episodes, owner, complete = true) => set((s) => ({
    episodeQueue: episodes,
    episodeQueueOwner: owner,
    episodeQueueComplete: complete,
    keptQueue: keepPlayingShowList(s.current, openedList(s), s.keptQueue, owner),
  })),
  episodeQueueComplete: true,
  repeatList: null,
  setRepeatList: (key) => set({ repeatList: key }),
  // Both step through `nextPlayableIndex`, never `idx ± 1`. A playlist's queue
  // holds a row for every `<podcast:remoteItem>` including the ones Podcast
  // Index could not resolve, and those carry an EMPTY enclosure — so the plain
  // arithmetic hands the player a dead track, which reports as playing and is
  // silent. See `isPlayableRow`; `<TransportControls>` reads the same helper so
  // ⏮/⏭ cannot be enabled over a step these refuse to take.
  playNext: () => applyStep(stepTo(get(), 1, listenerPass(get())), set, get),
  playPrev: () => applyStep(stepTo(get(), -1, listenerPass(get())), set, get),
  stepOnEnd: () => applyStep(stepTo(get(), 1), set, get),
  goneFiles: new Set<string>(),
  // A NEW set on each addition, so a subscriber redraws; the same one when the
  // URL is already there, so nothing redraws for nothing.
  markFileGone: (url) => {
    const { current, goneFiles, noSoundFiles, videoMode } = get();
    if (goneFiles.has(url)) return;
    // The audio file that stands in for a video with no sound here?
    const stoodIn = !!current && !videoMode && soundBeside(current.episode, goneFiles) === url
      && noSoundFiles.has(episodeVideo(current.episode)?.source ?? '');
    set({ goneFiles: new Set(goneFiles).add(url) });
    // Then the picture comes back, unless another audio file is left. Also when the listener
    // picked Audio: there is no other sound.
    if (stoodIn) set({ videoMode: mainFileIsVideo(current.episode) && !pictureHasNoSound(current.episode) });
  },
  peekNextOnEnd: () => {
    const s = get();
    if (!s.current) return null;
    if (queueIndexOf(s) < 0 && !playsAsTracks(s.current.podcast)) return null;
    return stepTo(s, 1)?.current ?? null;
  },
  stepKeeping: (onDevice) => {
    const waited = get().current;
    if (!waited || !get().peekNextOnEnd()) return false;
    const patch = stepTo(get(), 1);
    if (!patch) return false;
    delete patch.listenQueue;
    const moved = applyStep(patch, set, get);
    // The new one is on top now (`putPlayingFirst`), and the one that waited is under it: it would
    // be asked again after each downloaded row, with a full wait in silence each time. Below the
    // last row that plays with no signal, it is asked once, when nothing else can play.
    const s = get();
    const at = queuePlace(s.listenQueue, waited.episode, waited.podcast);
    if (moved && at === 1 && queueCurrentAt(s) === 0) {
      const last = s.listenQueue.findLastIndex((i) => onDevice(i.episode));
      if (last > at) {
        const next = moveRow(s.listenQueue, at, last);
        set({ listenQueue: next, listenQueueSaved: persistQueue(s, next, next[last]) });
      }
    }
    return moved;
  },

  listenQueue: storage.listenQueue.get(null),
  listenQueueSaved: true,
  enqueueEpisode: (episode, podcast) => {
    const s = get();
    // An unresolved row, or one with no enclosure, reports as playing and is
    // silent — `isPlayableRow`'s whole subject. Refusing it at the door keeps
    // the queue a list of things that will actually play, which is what the
    // panel claims it is.
    if (!isPlayableRow(episode)) return false;
    // A broadcast is not a "later": `liveStatus: 'pending'` has no audio at
    // all, and a live enclosure's relevance expires while it sits in a queue.
    if (episode.liveStatus) return false;
    if (s.listenQueue.length >= LISTEN_QUEUE_CAP) return false;
    if (queuePlace(s.listenQueue, episode, podcast) >= 0) return false;

    // `queueShowFor`, never the `podcast` we were handed — see its note. The
    // gate is HERE rather than in <QueueButton> because there are two enqueue
    // surfaces, and a rule applied at one of them is not applied.
    const next = [...s.listenQueue, { episode: trimForQueue(episode), podcast: queueShowFor(episode, podcast) }];
    set({ listenQueue: next, listenQueueSaved: persistQueue(s, next) });
    putPlayingFirst(); // it can be what plays
    // **Adding while nothing plays SELECTS the queue's head, paused.** The
    // panel lives inside <FullscreenPlayer>, which does not mount without a
    // `current`, so without this the queue is invisible and has no way in. It
    // is the queue's HEAD rather than the item just added, because the head is
    // what plays first — and it never starts playback, because the button says
    // queue, not play.
    get().revealQueue();
    return true;
  },
  removeFromQueue: (episode, podcast) =>
    set((s) => {
      const at = queuePlace(s.listenQueue, episode, podcast);
      if (at < 0) return {};
      const next = s.listenQueue.filter((_, i) => i !== at);
      return { listenQueue: next, listenQueueSaved: persistQueue(s, next) };
    }),
  moveQueueItem: (index, dir) =>
    set((s) => {
      const to = index + dir;
      if (index < 0 || index >= s.listenQueue.length) return {};
      if (to < 0 || to >= s.listenQueue.length) return {};
      // What plays is first, and the arrows are off there too (`<QueueList>`).
      if (s.isPlaying && Math.min(index, to) === 0 && queueCurrentAt(s) === 0) return {};
      if (queueCurrentAt(s) === 0) currentOnTop(s);
      const next = moveRow(s.listenQueue, index, to);
      return { listenQueue: next, listenQueueSaved: persistQueue(s, next, next[to]) };
    }),
  queueItemNext: (index) =>
    set((s) => {
      const row = s.listenQueue[index];
      const to = row ? queueNextPlace(index, queueCurrentAt(s)) : null;
      if (to === null) return {};
      // The item in the player goes on top with it: else its start would move it away from the
      // row that was to play after it, and the rows that were above it would come in between.
      const rows = currentOnTop(s);
      const next = moveRow(rows, rows.indexOf(row), to);
      return { listenQueue: next, listenQueueSaved: persistQueue({ ...s, listenQueue: rows }, next, row) };
    }),
  clearQueue: () =>
    set((s) => {
      if (!s.listenQueue.length) return {};
      return { listenQueue: [], listenQueueSaved: persistQueue(s, []) };
    }),
  playFromQueue: (index) =>
    set((s) => {
      const item = s.listenQueue[index];
      if (!item || !isPlayableRow(item.episode)) return {};
      return {
        current: { episode: item.episode, podcast: item.podcast },
        isPlaying: true,
        positionSec: savedStartSec(item.episode, item.podcast),
        videoMode: startsWithPicture(item.episode, item.podcast),
        // A tap on an Up Next row is the listener picking something else — see `play`.
        shuffle: null,
        // And a left-over preview would stop Up Next the day it reaches the
        // song it names — `play` and `cue` clear it; this sets `current` itself.
        previewKey: null,
      };
    }),
  revealQueue: () =>
    set((s) => {
      if (s.current || !s.listenQueue.length) return {};
      const head = s.listenQueue.find((i) => isPlayableRow(i.episode));
      if (!head) return {};
      return {
        current: { episode: head.episode, podcast: head.podcast },
        // Revealed, not playing — but the press that starts it should land
        // where the listener left it, like any other `play()`.
        positionSec: savedStartSec(head.episode, head.podcast),
        videoMode: startsWithPicture(head.episode, head.podcast),
        shuffle: null,
      };
    }),
  revealNowPlaying: () =>
    set((s) => {
      if (s.current) return {};
      const last = storage.nowPlaying.get();
      if (!last || !isPlayableRow(last.episode) || last.episode.liveStatus) return {};
      return revealed(s, last);
    }),
  revealTaken: (item) =>
    set((s) => (s.isPlaying ? {} : { shuffle: null, previewKey: null, clip: null, ...revealed(s, item) })),
  heardForeign: null,
  forgetSyncedItem: (npub) => {
    if (!PLACE_SYNC) return;
    const synced = storage.nowSync.get(npub) !== null;
    storage.heard.clear();
    storage.nowCopy.clear(npub);
    if (synced) { storage.nowPlaying.clear(); storage.liveLast.clear(); }
    set((s) => {
      if (!s.current) return {};
      if (!synced || s.isPlaying) return { heardForeign: epKey(s.current.episode) };
      return { current: null, positionSec: 0, shuffle: null, keptQueue: null, previewKey: null, clip: null, clipMaker: null, playerExpanded: false };
    });
  },
  // Replaces, never unions. An order nobody chose is worse than either order,
  // so a queue arriving from another account's cache does not get merged into
  // the one on screen.
  setListenQueue: (items) => set({ listenQueue: items }),

  // Adoption MOVES the guest queue, it does not copy it. Left under `:guest`,
  // the same bytes were restored on the next signed-out load and adopted again
  // by whichever account signed in next — A's queue on B's first sign-in, on a
  // shared device. Cleared only once the account's copy LANDED, so a failed
  // write never loses the queue from both places.
  //
  // An account that has a queue of its own keeps that one alone, and the guest's stays
  // where it is. With "Sync my queue" on, the two are joined, as any two devices are.
  adoptListenQueue: (npub) => set((s) => {
    const own = storage.listenQueue.get(npub);
    if (own.length && !queueIsSynced(npub)) return { listenQueue: own };
    const more = s.listenQueue.filter((i) => queuePlace(own, i.episode, i.podcast) < 0);
    if (!more.length) return { listenQueue: own };
    const next = [...own, ...more];
    const logged = noteQueueChange(npub, own, next);
    const landed = storage.listenQueue.set(npub, next) && logged;
    if (landed) storage.listenQueue.clear(null);
    return { listenQueue: next, listenQueueSaved: landed };
  }),
  // Never through `persistQueue`: what came from another device is no change of this one.
  setSyncedQueue: (rows) => set((s) => {
    // Another device can put a row above the one that plays here. It is shown first all the same,
    // and nothing goes out for it: two devices that play would answer each other for ever.
    const at = s.isPlaying ? queueCurrentAt({ ...s, listenQueue: rows }) : -1;
    const items = at > 0 ? moveRow(rows, at, 0) : rows;
    if (items.length === s.listenQueue.length && items.every((i, n) => i === s.listenQueue[n])) return {};
    return { listenQueue: items, listenQueueSaved: storage.listenQueue.set(s.identity?.npub ?? null, items) };
  }),

  handlePlaybackEnded: () => {
    const s = get();
    // The shuffle first, for `stepTo`'s reason. At its last track it STOPS and
    // claims the ending: falling through would hand the listener whatever
    // `episodeQueue` holds, the list of an album they opened along the way.
    // Up Next waits until the listener starts it (Chad, 2026-11-12).
    const sIdx = shuffleIndex(s);
    if (sIdx >= 0) {
      const items = s.shuffle!.items;
      const to = nextPlayableIndexRepeating(items, sIdx, 1, queuedEpisode, undefined, shuffleRepeats(s));
      set(to < 0 ? { isPlaying: false } : shuffleRow(items[to]));
      return true;
    }

    const qIdx = queueIndexOf(s);
    if (qIdx < 0) return false;   // not ours — the caller's own rules apply

    // `to` is computed against the PRE-removal array and `rest` is built from
    // the same one by index. Compute the target after the filter and every
    // drain skips an item.
    const to = nextPlayableIndexBy(s.listenQueue, qIdx, 1, queuedEpisode);
    const rest = s.listenQueue.filter((_, i) => i !== qIdx);
    if (to < 0) {
      // The last item finishes and leaves. Playback stops here rather than
      // falling through to the medium gate, which would hand the listener
      // whatever `episodeQueue` happens to hold — the episode list of a show
      // they left two items ago.
      set({ listenQueue: rest, listenQueueSaved: persistQueue(s, rest), isPlaying: false });
      return true;
    }
    const item = s.listenQueue[to];
    set({
      listenQueue: rest,
      listenQueueSaved: persistQueue(s, rest),
      current: { episode: item.episode, podcast: item.podcast },
      isPlaying: true,
      positionSec: savedStartSec(item.episode, item.podcast),
      videoMode: startsWithPicture(item.episode, item.podcast),
    });
    return true;
  },

  shuffle: null,
  playListForeignShuffle: null,
  forgetPlayList: () => {
    storage.playList.clear();
    set((s) => ({ playListForeignShuffle: s.shuffle?.id ?? null }));
  },
  startShuffle: (items, source = null) => {
    if (!items.length) return null;
    const id = ++shuffleSeq;
    set({ shuffle: { id, items, source }, ...shuffleRow(items[0]) });
    return id;
  },
  extendShuffle: (id, more) =>
    set((s) => {
      if (!s.shuffle || s.shuffle.id !== id || !more.length) return {};
      const have = new Set(s.shuffle.items.map((i) => epKey(i.episode)));
      const fresh = more.filter((i) => !have.has(epKey(i.episode)));
      if (!fresh.length) return {};
      // After the track playing now (-1 when it is not in the shuffle any
      // more), so ⏭ and a track ending still reach every one.
      const items = insertShuffled(s.shuffle.items, shuffleIndex(s), fresh);
      return { shuffle: { ...s.shuffle, items } };
    }),
  playFromShuffle: (index) =>
    set((s) => {
      const item = s.shuffle?.items[index];
      if (!item || !isPlayableRow(item.episode)) return {};
      return shuffleRow(item);
    }),

  playHistory: storage.playHistory.get(),
  playHistorySaved: true,
  recordListen: (episode, podcast) =>
    set((s) => {
      const next = addToHistory(
        s.playHistory,
        { episode: trimForQueue(episode), podcast: queueShowFor(episode, podcast) },
        Date.now(),
      );
      return { playHistory: next, playHistorySaved: persistHistory(next) };
    }),
  removeFromHistory: (key) =>
    set((s) => {
      const next = s.playHistory.filter((h) => epKey(h.episode) !== key);
      if (next.length === s.playHistory.length) return {};
      return { playHistory: next, playHistorySaved: persistHistory(next) };
    }),
  // A REMOVAL rather than a write of `[]`, for the reason `listenQueue.clear`
  // gives: a write a full store refuses leaves the old bytes on disk.
  clearHistory: () =>
    set((s) => {
      if (!s.playHistory.length) return {};
      storage.playHistory.clear();
      return { playHistory: [], playHistorySaved: true };
    }),

  playerExpanded: false,
  setPlayerExpanded: (b) => set({ playerExpanded: b }),

  playbackRate: 1,
  setPlaybackRate: (r) => {
    storage.playbackRate.set(r);
    const showKey = speedKeyFor(get().current);
    if (showKey) storage.playbackRate.setShow(showKey, r);
    set({ playbackRate: r });
  },
  musicHold: false,
  volume: 1,
  setVolume: (v) => {
    storage.volume.set(v);
    set({ volume: storage.volume.get() });
  },
  muted: false,
  setMuted: (b) => set({ muted: b }),

  artOk: true,
  setArtOk: (b) => set({ artOk: b }),

  nowPlayingCover: null,
  setNowPlayingCover: (u) => set({ nowPlayingCover: u }),

  signInOpen: false,
  signInIntent: 'default',
  // Reset the intent on close so the next opener that doesn't pass one gets the
  // default view rather than inheriting the last caller's.
  setSignInOpen: (b, intent) => set({ signInOpen: b, signInIntent: b ? (intent ?? 'default') : 'default' }),

  walletOpen: false,
  walletScreen: null,
  setWalletOpen: (b, screen) => set({ walletOpen: b, walletScreen: (b && screen) || null }),

  walletRestoring: false,
  setWalletRestoring: (b) => set({ walletRestoring: b }),
  walletBackupWithheld: false,
  setWalletBackupWithheld: (b) => set({ walletBackupWithheld: b }),
  sparkRetiredFor: null,
  setSparkRetiredFor: (npub) => set({ sparkRetiredFor: npub }),
  sparkTagNote: null,
  setSparkTagNote: (note) => set({ sparkTagNote: note }),

  selectedPodcast: null,
  // Leaving the detail view (or switching shows) also drops any open
  // discussion and episode detail so stale views can't outlive their podcast.
  // Clearing `showOrigin` here rather than at each call site is what makes the
  // default safe: an ordinary selection — a search result, a podroll card, a
  // deep link — resets the origin without knowing the field exists, and only
  // the two handoffs that genuinely came from elsewhere set it back, right
  // after this call. The inverse (set everywhere, clear at the exits) is the
  // shape that leaves one exit forgotten and sends the user to a page they were
  // never on.
  selectPodcast: (p) =>
    set({ selectedPodcast: p, discussionEpisode: null, selectedEpisode: null, showOrigin: null }),

  showOrigin: null,
  setShowOrigin: (o) => set({ showOrigin: o }),
  syncSelectedPodcast: (p) =>
    set((s) => {
      if (!p || !s.selectedPodcast) return {};
      const same =
        (!!p.podcastGuid && p.podcastGuid === s.selectedPodcast.podcastGuid) ||
        p.id === s.selectedPodcast.id;
      return same ? { selectedPodcast: p } : {};
    }),

  discussionEpisode: null,
  openDiscussion: (e) => set({ discussionEpisode: e }),
  closeDiscussion: () => set({ discussionEpisode: null }),

  selectedEpisode: null,
  openEpisode: (e) => set({ selectedEpisode: e, discussionEpisode: null }),
  closeEpisode: () => set({ selectedEpisode: null }),

  // Hydrate from the guest cache on store creation; once a user signs in,
  // nostr-auth.tsx replaces this with the per-npub set.
  favorites: storage.favorites.get(null),
  isFavorite: (guid) => !!guid && !!get().favorites[guid],
  addFavorite: (p) => set((s) => {
    const next = { ...s.favorites, [p.podcastGuid]: p };
    const landed = storage.favorites.set(s.identity?.npub, next);
    dropBaselineIfWriteFailed(landed, s.identity?.npub, 'favorites');
    markClearedIfEmpty(s.identity?.npub, next, s.favoriteEpisodes, s.favorites, s.favoriteEpisodes, landed);
    return { favorites: next };
  }),
  // A user action like `addFavorite`, so it marks like one — but it never
  // REPLACES an entry: an import that re-adds a show must not reset its
  // `addedAt` or drop what another app's hint put on it.
  addFavorites: (ps) => {
    let landed = true;
    set((s) => {
      const fresh = ps.filter((p) => !s.favorites[p.podcastGuid]);
      if (!fresh.length) return s;
      const next = { ...s.favorites };
      for (const p of fresh) next[p.podcastGuid] = p;
      landed = storage.favorites.set(s.identity?.npub, next);
      dropBaselineIfWriteFailed(landed, s.identity?.npub, 'favorites');
      markClearedIfEmpty(s.identity?.npub, next, s.favoriteEpisodes, s.favorites, s.favoriteEpisodes, landed);
      return { favorites: next };
    });
    return landed;
  },
  removeFavorite: (guid) => set((s) => {
    if (!s.favorites[guid]) return s;
    const next = { ...s.favorites };
    delete next[guid];
    const landed = storage.favorites.set(s.identity?.npub, next);
    dropBaselineIfWriteFailed(landed, s.identity?.npub, 'favorites');
    markClearedIfEmpty(s.identity?.npub, next, s.favoriteEpisodes, s.favorites, s.favoriteEpisodes, landed);
    return { favorites: next };
  }),
  // NOT marked: this is the bulk painter (hydration, sign-in, teardown), and
  // nothing it does is a statement of user intent. Painting an empty store
  // during hydration is exactly the state the marker exists to be distinguished
  // FROM, so setting it here would erase the distinction.
  setFavorites: (next) => {
    const npub = get().identity?.npub;
    const landed = storage.favorites.set(npub, next);
    dropBaselineIfWriteFailed(landed, npub, 'favorites');
    set({ favorites: next });
    return landed;
  },

  favoriteEpisodes: storage.favoriteEpisodes.get(null),
  isFavoriteEpisode: (itemGuid) => !!itemGuid && !!get().favoriteEpisodes[itemGuid],
  addFavoriteEpisode: (e) => set((s) => {
    const next = { ...s.favoriteEpisodes, [e.itemGuid]: e };
    const landed = storage.favoriteEpisodes.set(s.identity?.npub, next);
    dropBaselineIfWriteFailed(landed, s.identity?.npub, 'favorite-episodes');
    markClearedIfEmpty(s.identity?.npub, s.favorites, next, s.favorites, s.favoriteEpisodes, landed);
    return { favoriteEpisodes: next };
  }),
  removeFavoriteEpisode: (itemGuid) => set((s) => {
    if (!s.favoriteEpisodes[itemGuid]) return s;
    const next = { ...s.favoriteEpisodes };
    delete next[itemGuid];
    const landed = storage.favoriteEpisodes.set(s.identity?.npub, next);
    dropBaselineIfWriteFailed(landed, s.identity?.npub, 'favorite-episodes');
    markClearedIfEmpty(s.identity?.npub, s.favorites, next, s.favorites, s.favoriteEpisodes, landed);
    return { favoriteEpisodes: next };
  }),
  setFavoriteEpisodes: (next) => {
    const npub = get().identity?.npub;
    const landed = storage.favoriteEpisodes.set(npub, next);
    dropBaselineIfWriteFailed(landed, npub, 'favorite-episodes');
    set({ favoriteEpisodes: next });
    return landed;
  },

  favoritesSync: 'idle',
  favoritesSyncReason: null,
  favoritesSyncCount: null,
  favoritesMayAdd: null,
  setFavoritesMayAdd: (under) => set({ favoritesMayAdd: under }),
  favoritesPrivateHalf: 'unknown',
  setFavoritesPrivateHalf: (h) => set({ favoritesPrivateHalf: h }),
  favoritesPrivateBytes: null,
  setFavoritesPrivateBytes: (n) => set({ favoritesPrivateBytes: n }),
  // The reason is cleared on every non-degraded status rather than left behind:
  // a stale "your signer couldn't decrypt this" sitting under a healthy 'ok' is
  // a notice about a problem that is over, which is the same lie as a silent
  // withholding pointed the other way.
  setFavoritesSync: (s, reason, count) =>
    set({
      favoritesSync: s,
      favoritesSyncReason: s === 'degraded' ? (reason ?? null) : null,
      favoritesSyncCount: s === 'degraded' ? (count ?? null) : null,
    }),
  resetFavoritesSync: () => set({
    favoritesSync: 'idle', favoritesSyncReason: null, favoritesSyncCount: null,
    favoritesMayAdd: null, favoritesPrivateHalf: 'unknown', favoritesPrivateBytes: null,
  }),

  favPrivacyPrompt: false,
  setFavPrivacyPrompt: (open) => set({ favPrivacyPrompt: open }),

  // Hydrate from the guest cache; once the user signs in, hydrateMutes
  // replaces this with their NIP-51 set reconciled against the relay event.
  mutedPubkeys: blockedPubkeys(storage.muted.get(null)),
  mutedWords: mutedWordsOf(storage.muted.get(null)),
  hideSpam: !storage.spamFold.get(),
  setHideSpam: (hide) => {
    storage.spamFold.set(!hide);
    set({ hideSpam: !storage.spamFold.get() });
  },
  newBadge: !storage.newBadgeOff.get(),
  setNewBadge: (on) => {
    storage.newBadgeOff.set(!on);
    set({ newBadge: !storage.newBadgeOff.get() });
  },
  isMuted: (pubkey) => !!pubkey && get().mutedPubkeys.has(pubkey),
  blockAsk: null,
  askBlock: (who) => set({ blockAsk: who }),
  payWindows: [],
  openPayWindow: (w) => set((s) => (s.payWindows.some((o) => payWindowKey(o) === payWindowKey(w))
    ? s : { payWindows: [...s.payWindows, { ...w, id: ++payWindowId }] })),
  closePayWindow: (id) => set((s) => ({ payWindows: s.payWindows.filter((w) => w.id !== id) })),
  blockedOpen: false,
  setBlockedOpen: (open) => set({ blockedOpen: open }),
  mutePubkey: (pubkey) => set((s) => {
    if (!pubkey || s.mutedPubkeys.has(pubkey)) return s;
    // New mutes default to PRIVATE — matches Damus's default. A signer that
    // cannot encrypt keeps them on this device only (`saveMuteList`).
    if (s.identity) return { mutedPubkeys: blockedPubkeys(editAccountMutes(s.identity, pubkey, true)) };
    const cur = storage.muted.get(null);
    const next = { ...cur, privatePubkeys: [...cur.privatePubkeys.filter((p) => p !== pubkey), pubkey], updatedAt: Math.floor(Date.now() / 1000) };
    writeDeviceMutes(next);
    return { mutedPubkeys: blockedPubkeys(next) };
  }),
  unmutePubkey: (pubkey) => set((s) => {
    if (!pubkey || !s.mutedPubkeys.has(pubkey)) return s;
    // Off this device's own list too. With an account signed in, that is a
    // second list, and a block found only there changes nothing the account holds:
    // no publish, or an unblock would sign a kind:10000 that says nothing new.
    const device = storage.muted.get(null);
    if (unionMutedPubkeys(device).has(pubkey)) writeDeviceMutes(withoutPubkey(device, pubkey));
    if (!s.identity) return { mutedPubkeys: blockedPubkeys(storage.muted.get(null)) };
    const cur = storage.muted.shown(s.identity.npub);
    if (!unionMutedPubkeys(cur).has(pubkey)) return { mutedPubkeys: blockedPubkeys(cur) };
    return { mutedPubkeys: blockedPubkeys(editAccountMutes(s.identity, pubkey, false)) };
  }),
  setMutes: (state) => set((s) => {
    const words = mutedWordsOf(state);
    // Keep the old array when the words did not change: `<NoteCard>` selects
    // it, and a new reference on every hydrate re-renders every card for nothing.
    const same = words.length === s.mutedWords.length && words.every((w, i) => w === s.mutedWords[i]);
    return { mutedPubkeys: blockedPubkeys(state), mutedWords: same ? s.mutedWords : words };
  }),

  mutesSync: 'idle',
  mutesSyncReason: null,
  // Reason cleared on every non-degraded status, for the same reason
  // setFavoritesSync does it: a stale explanation under a healthy status is a
  // notice about a problem that is over.
  setMutesSync: (s, reason) =>
    set({ mutesSync: s, mutesSyncReason: s === 'degraded' ? (reason ?? null) : null }),
  mutesLoading: false,
  mutesKeptHere: null,
  mutesUnsaved: null,
  setMutesLoading: (on) => set({ mutesLoading: on }),

  boostsTick: 0,
  bumpBoosts: () => set((s) => ({ boostsTick: s.boostsTick + 1 })),
}));

/**
 * Everybody hidden here: `state` (the signed-in account's list, or the device's
 * own when nobody is signed in) plus the DEVICE's own list, `storage.muted.get(null)`.
 *
 * The device list is what a visitor with no account blocked. It keeps working
 * after they sign in, on this device: a sign-in that brought a blocked person
 * back would be a block that did not hold. It is never merged into the account's
 * list, because that list is published (kind:10000) and the visitor never asked
 * for that. An unblock takes the person off both (`unmutePubkey`).
 */
function blockedPubkeys(state: MuteListState): Set<string> {
  return new Set([...unionMutedPubkeys(state), ...unionMutedPubkeys(storage.muted.get(null))]);
}

function withoutPubkey(state: MuteListState, pubkey: string): MuteListState {
  return {
    ...state,
    publicPubkeys: state.publicPubkeys.filter((p) => p !== pubkey),
    privatePubkeys: state.privatePubkeys.filter((p) => p !== pubkey),
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

/** The list of a visitor with no account. It stays on this device: nothing can sign it. */
function writeDeviceMutes(state: MuteListState): void {
  if (!storage.muted.set(null, state)) warnMutesNotOnDisk();
}

// The write fell back to safeSet's in-memory mirror: storage is blocked (Private
// Browsing, "Block All Cookies", a content blocker) or too full for even this. The
// block filters for the rest of the session and is gone on the next load — which
// reads as "I muted them and they came back", not as a storage problem.
function warnMutesNotOnDisk(): void {
  console.warn('[mutes] could not write a mute to storage — it will not survive a reload unless a relay has it');
}

/**
 * One press on an account's list. The saved list stays what the relays held; the press
 * waits beside it (`MuteEdits`) and `saveMuteList` puts it into the list the relays hold
 * by then. Returns the list to show.
 */
function editAccountMutes(identity: NostrIdentity, pubkey: string, block: boolean): MuteListState {
  const { npub } = identity;
  if (!storage.muted.setEdits(npub, editMutes(storage.muted.edits(npub), pubkey, block))) warnMutesNotOnDisk();
  saveMutes(identity);
  return storage.muted.shown(npub);
}

/** Send what waits for this account, `delayMs` from now. */
export function saveMutes(identity: NostrIdentity, delayMs?: number): void {
  // The live identity: its write relays can arrive after the press.
  const relays = () => {
    const now = useApp.getState().identity;
    return resolvePublishRelays(now?.pubkey === identity.pubkey ? now : identity);
  };
  scheduleMuteSave(muteJob(identity), relays, 0, delayMs);
}

/** `identity`'s block list, for the read and the save (lib/nostr/mutes.ts). */
export function muteJob(identity: NostrIdentity): MuteSaveJob {
  const { npub, pubkey } = identity;
  return {
    npub,
    pubkey,
    signedIn: () => useApp.getState().identity?.pubkey === pubkey,
    syncOn: () => storage.nostrSync.on('mutes', npub),
    load: () => ({ saved: storage.muted.get(npub), edits: storage.muted.edits(npub), keptHere: storage.muted.keptHere(npub) }),
    store: (list, edits) => {
      // `at` says which version the saved list is, so it must not outlive a list that
      // did not reach disk. 0: the list speaks for itself.
      const landed = storage.muted.set(npub, list);
      const kept = storage.muted.setEdits(npub, landed ? edits : { ...edits, at: 0 });
      if (!landed || !kept) warnMutesNotOnDisk();
      // A relay can take the list after the account left. What it took is still true.
      if (useApp.getState().identity?.pubkey === pubkey) useApp.getState().setMutes(applyMuteEdits(list, edits));
    },
    keptHere: (kept) => {
      if (!storage.muted.setKeptHere(npub, kept)) warnMutesNotOnDisk();
      if (!storage.nostrSync.on('mutes', npub)) return; // turned off meanwhile: no line about Nostr
      if (kept !== (useApp.getState().mutesKeptHere === pubkey)) useApp.setState({ mutesKeptHere: kept ? pubkey : null });
    },
    unsaved: (why) => {
      // A new object for each failed save, also for the same reason: the notice's
      // RETRY ends when it changes.
      // Nor a line about a save that the person turned off meanwhile.
      if (why && storage.nostrSync.on('mutes', npub)) useApp.setState({ mutesUnsaved: { pubkey, why } });
      else if (useApp.getState().mutesUnsaved?.pubkey === pubkey) useApp.setState({ mutesUnsaved: null });
    },
  };
}

/**
 * Clear the show/episode/discussion selection, for a plain `<Link href="/">`.
 *
 * `selectedPodcast` is module-level and deliberately SURVIVES a client route
 * change — that is the whole mechanism `<FavoritesPage>`'s store-then-navigate
 * handoff runs on, and `<HomePage>`'s mount-time restore early-returns on
 * `if (useApp.getState().selectedPodcast) return;` so the handoff can't be
 * overwritten by a stale URL param.
 *
 * The cost is that a page which ALSO offers an ordinary link back to `/` hands
 * the user their last-opened show instead of the home page: `<HomePage>` never
 * clears the selection on mount, so a link labelled "Go to home" re-enters the
 * detail view and the selection-to-URL mirror then writes `?podcast=<old>` into
 * the address bar. Nothing on screen says why. `goHome()` on the home route
 * clears it in place; every other route needs this on the link itself.
 *
 * Lives here rather than in a component because both `<AppHeader>` and
 * `<FavoritesPage>` need it, and `components/` importing from `components/` is
 * the edge that already produced one module cycle in this repo.
 */
export function clearShowSelection() {
  useApp.getState().selectPodcast(null);
}

/**
 * The speed an item is SET to: its show's own speed when it has one, else the
 * global speed. A track feed, an HLS enclosure and a live item have no show
 * entry (`speedShowKey` is null), so they take the global one — and <Player>
 * still plays a live item and a music item at 1× (`isMusicItem`), so the global
 * speed reaches neither element and neither can change it.
 */
export function resolvePlaybackRate(current: { episode: Episode; podcast: Podcast } | null): number {
  const showKey = speedKeyFor(current);
  return (showKey ? storage.playbackRate.getShow(showKey) : null) ?? storage.playbackRate.get();
}

/**
 * The item's medium, with its download RECORD as the witness when the show
 * carries none. `/downloads` rebuilds the show with `dbRowToPodcast`, which has
 * no medium — the rule `deletableAfterPlay` follows for the same reason
 * (docs/downloads.md).
 */
function witnessedMedium({ episode, podcast }: { episode: Episode; podcast: Podcast }): string | undefined {
  return podcast.medium ?? downloadManager.feedMediumFor(episode);
}

/**
 * `speedShowKey` for the item in the player, with the witnessed medium, so an
 * album track played from `/downloads` saves no speed for its album.
 */
export function speedKeyFor(current: { episode: Episode; podcast: Podcast } | null): string | null {
  if (!current) return null;
  const { episode, podcast } = current;
  const medium = witnessedMedium(current);
  return speedShowKey(episode, medium === podcast.medium ? podcast : { ...podcast, medium });
}

/**
 * Whether the item in the player is a song on its own: an album or playlist
 * track. Music is hard-coded at 1×, so <Player> plays it there and the callers
 * of the speed controls hide them, as on a live item. Not `speedKeyFor() === null`,
 * which is also true of an HLS enclosure and of an item with no ids.
 */
export function isMusicItem(current: { episode: Episode; podcast: Podcast } | null): boolean {
  return !!current && playsAsTracks({ medium: witnessedMedium(current) });
}

/**
 * `<Player>`'s answer when the element refuses `refused` (the spec lets a
 * browser throw `NotSupportedError` for a speed it cannot play). It drops the
 * stored speed that holds `refused` — the show's own entry, the global one, or
 * both — and re-resolves, so the element and the tile agree on what plays.
 *
 * **Not `setPlaybackRate(1)`.** That writes `'1'` as the show's own choice,
 * and an entry outranks the global speed for ever: a refusal is not a choice.
 * If the re-resolved speed is refused too, the apply effect runs again and
 * this drops that one, so it ends at 1×.
 */
export function dropRefusedPlaybackRate(refused: number): void {
  const current = useApp.getState().current;
  const showKey = speedKeyFor(current);
  // What this browser cannot play is not the person's choice for another device.
  quietly(() => {
    if (showKey && storage.playbackRate.getShow(showKey) === refused) storage.playbackRate.clearShow(showKey);
    if (storage.playbackRate.get() === refused) storage.playbackRate.set(1);
  });
  const next = resolvePlaybackRate(current);
  // A refused speed held by neither key (it cannot be today) must still leave
  // the store, or the tile names a speed the element is not playing.
  useApp.setState({ playbackRate: next === refused ? 1 : next });
}

/** Does this tab know the file is dead? (`goneFiles`.) For `<Player>` and the
 *  early check, which read it outside a render. */
export function isKnownGoneFile(url: string | undefined): boolean {
  return !!url && useApp.getState().goneFiles.has(url);
}
/** …and is there no file of this episode left to play? */
export function isKnownGoneEpisode(episode: Episode): boolean {
  return episodeIsGone(useApp.getState().goneFiles, episode);
}

// What this device knows from before (`bmb:play_as`). Now and not in an effect: a page can put an
// item in the player before `<Player>` has mounted. Not in the initial state, which the server and
// React's hydration use.
if (typeof window !== 'undefined') {
  const { picks, fails } = storage.playAs.get();
  useApp.setState({
    picks: new Map([...picks].map(([key, { v }]) => [key, v])),
    slowPictures: new Set([...fails].filter(([, f]) => f.why === 'slow').map(([url]) => url)),
    noSoundFiles: new Map([...fails].flatMap(([url, { why }]) => (why === 'slow' ? [] : [[url, why] as const]))),
  });
}

// WHAT PLAYS IS FIRST (#1064). An item of Up Next that starts goes to the top, and the rest keeps
// its order. Here and not at each place that starts one: a tap on its row, the play button on a
// queue that was saved with it in the middle, its own show's page, ⏭ over a row with no audio.
// Only a START, so a queue that changes under what plays is not written again.
function putPlayingFirst(was?: AppState): void {
  const s = useApp.getState();
  const at = s.isPlaying ? queueCurrentAt(s) : -1;
  if (at < 0) return;
  // A start of the first one changes no row. It does say where a "next" note from another app goes.
  if (at === 0) { noteQueueChange(s.identity?.npub, s.listenQueue, s.listenQueue, s.listenQueue[0]); return; }
  // The one that was in the player and first may be first on this screen only (`setSyncedQueue`):
  // it is said too, else the list puts another row between the two (`currentOnTop`).
  if (was && queueCurrentAt(was) === 0 && s.listenQueue[0] === was.listenQueue[0]) persistQueue(s, s.listenQueue, s.listenQueue[0]);
  const next = moveRow(s.listenQueue, at, 0);
  useApp.setState({ listenQueue: next, listenQueueSaved: persistQueue(s, next, next[0]) });
}
useApp.subscribe((s, was) => {
  if (!s.isPlaying || !s.current || makerHolds(s, s.current.episode)) return;
  if (was.isPlaying && was.current && (was.current === s.current || queuePlace([was.current], s.current.episode, s.current.podcast) === 0)) return;
  putPlayingFirst(was);
});
