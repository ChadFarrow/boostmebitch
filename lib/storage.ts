'use client';

// Single source of truth for the `bmb:*` localStorage namespace.
// Every browser-persisted value goes through these typed accessors so the
// raw key strings live in exactly one file and SSR/quota guards aren't
// duplicated across components.

import type { DeviceFavorite, EarlierRecord, EarlierRow, Episode, NewEpisodeMarks, FavoriteEpisode, FavoritePodcast, HistoryItem, PlaylistMark, Podcast, QueueItem, StoredBoost } from './types';
import type { DiscoveredNote, FavoritesBaseline, FavoritesPrivacy, MuteListState, ProfileMetadata } from './nostr';
// Value import, so it must come from the import-free leaf rather than the
// './nostr' barrel: the barrel pulls in relays.ts, which imports this module,
// and unlike the type-only line above a value import does NOT erase.
import { applyMuteEdits, emptyMuteState, type MuteCipher, type MuteEdits } from './nostr/mute-state';
// `lib/util.ts` imports nothing at runtime (its one import line is type-only,
// which is what lets the check scripts load it under plain Node), so taking a
// value import from it here cannot close a cycle.
import { capDismissed, EARLIER_CAP, FAV_NEW_CAP, packEarlierRow, feedUrlKey, httpUrl, packPlayList, PLAY_HISTORY_CAP, PLAYBACK_RATES, readLiveRefresh, LIVE_LAST_WINDOW_MS, readPlayList, trimForQueue, withoutStoredValue, episodeWithoutValue, type LiveRefresh, type PlayList } from './util';
import type { PlaylistDraft, PlaylistSong } from './community/rules';
// An import-free leaf (`check:clips`).
import { noBookmarks, readBookmarks, type BookmarkStore } from './community/bookmark-rules';
import type { Heard, HeardHere } from './now-sync';
import { keepNotes, readLog, type Change, type OpenedNote, type RelayWord } from './queue-sync';
import type { Event as NostrEvent } from 'nostr-tools';
// An import-free leaf (`check:stream` runs it under plain Node).
import { addMissed, parseStreamBalance, readMissed, readStreamMode, readStreamName, type MissedShare, type StreamBalance, type StreamMode, type StreamName } from './v4v/stream-ledger';
// An import-free leaf (`check:newmusic` scans it), so a value import here
// cannot close a cycle.
import {
  capKeys, followId, NEW_MUSIC_CAP, NEW_MUSIC_DISMISSED_CAP, NEW_MUSIC_SEEN_CAP,
  type ArtistFace, type ArtistFollow, type NewMusicRecord, type NewMusicRow,
} from './new-music';
import {
  DEFAULT_STREAM_AMOUNT_PER_TRACK,
  DEFAULT_STREAM_RATE_PER_MIN,
  STREAM_AMOUNT_MAX_SATS,
  STREAM_AMOUNT_MIN_SATS,
  STREAM_RATE_MAX_PER_MIN,
} from './v4v/stream-ledger';
import { coerceProfileMetadata } from './nostr/profile-metadata';
import type { PayeeAddress } from './nostr/live-payees';
import { readWaitingRecord, type RecordAs, type WaitingRecord } from './nostr/quiet-record';
import { parsePodrollCache, type PodrollCache } from './podroll-recs';
import { formatSparkBackupRecord, parseSparkBackupRecord, parseSparkMark, type SparkBackupRecord, type SparkDeviceMark } from './nostr/spark-backup-state';
import { isPlaybackLogLine, PLAYBACK_LOG_CAP } from './playback-log-line';
import { createObservable } from './pubsub';
// An import-free leaf (`check:sitesettings`).
import { readRecord, type SiteRecord } from './nostr/site-settings';
import { readHoldSnapshot, holdSnapshotFresh, MAX_SAVED_ROWS, type IrcHoldSnapshot } from './irc/protocol';

// Rail-pref changes need to reach live UI (account-menu summary, balance
// chip, open wallet modal) no matter who wrote them — recordLastRail after
// a boost, the settings restore from Nostr in loadProfile, or the wallet modal's
// switch picker. Notifying from the setter is the one choke point that
// covers every writer.
const railPrefObservable = createObservable();
export const subscribeRailPref = railPrefObservable.subscribe;

/**
 * Where this account's favorites go changed.
 *
 * Two surfaces render it — the /favorites control and the first-favorite
 * prompt — and a third (the sync notice) changes its wording by it, so a write
 * has to reach all of them. Without this the control the user just pressed
 * shows the old value until something else re-renders the page, which reads as
 * a control that does not work.
 */
const favPrivacyObservable = createObservable();
export const subscribeFavPrivacy = favPrivacyObservable.subscribe;

/** Where a boost note goes changed. The settings list says it beside the control that sets it. */
const boostShareObservable = createObservable();
export const subscribeBoostShare = boostShareObservable.subscribe;

// Streaming-rate changes reach three live surfaces that don't share a parent:
// the global control on the settings page, the per-show chip in the episode list, and
// the streaming engine itself (which reads the rate every tick but must react
// immediately when a user turns streaming off mid-listen). Same one-choke-point
// reasoning as railPrefObservable — notify from the setter, not the callers.
const streamRateObservable = createObservable();
export const subscribeStreamRate = streamRateObservable.subscribe;

// Not `streamRateObservable`: a rate change is the user's "try again", so the engine drops
// its give-up state on it (`onRateChange`). A choice about the name must not start a payment.
const streamNameObservable = createObservable();
/** This tab, and another tab (the `storage` event): the engine reads the disk, so a screen that
 *  stays open must not say Anonymous while the payments carry the name. */
export const subscribeStreamName = (fn: () => void): (() => void) => {
  const off = streamNameObservable.subscribe(fn);
  if (typeof window === 'undefined') return off;
  const onStorage = (e: StorageEvent) => { if (e.key === KEYS.streamName || e.key === null) fn(); };
  window.addEventListener('storage', onStorage);
  return () => { off(); window.removeEventListener('storage', onStorage); };
};

/** A sign-in that this app ended by itself: whose it was, and what kind of signer it had. */
export interface EndedSession { npub: string; name: string; via: 'bunker' | 'local' | 'ext' }

/** The community-playlist maker's saved draft (`storage.playlistDraft`). */
export interface PlaylistDraftCache {
  draft: PlaylistDraft;
  editingId: string | null;
  expectedUpdatedAt: string | null;
  /** Keyed by `itemGuid`, so a reload repaints titles without a fetch. */
  labels: Record<string, { title: string; artist?: string; image?: string }>;
  /** When the draft was started (ms), to list drafts newest first. Absent on an older draft. */
  createdAt?: number;
}

/**
 * A playlist draft slot under one identity (`storage.playlistDraft.list`):
 * `'default'` is the maker's new-playlist slot, `new-<id>` a further named draft
 * started from "+ PLAYLIST", and anything else the id of a PUBLISHED playlist
 * being edited (its unsaved changes).
 */
export type PlaylistDraftSlot = 'default' | `new-${string}` | (string & {});
/** The prefix of an extra unpublished draft's slot id; a server id is a UUID, so it never starts so. */
export const NEW_DRAFT_PREFIX = 'new-';

// A default boost amount changed. It is shown in two places: Settings ›
// Wallet and payments, and the SET AS DEFAULT control of each pay window — so a write from
// either one has to reach the other. Notified from the setter, as above.
const amountDefaultObservable = createObservable();
export const subscribeAmountDefaults = amountDefaultObservable.subscribe;

// A playlist draft slot was written or cleared in THIS tab (`playlistDraft.watch`).
const playlistDraftChanged = createObservable();

// "Also send to Nostr" changed (`storage.nostrSend`). Its box in a form and its row on
// Settings › Nostr show one value, so a
// write from either one has to reach the other.
const nostrSendObservable = createObservable();
export const subscribeNostrSend = nostrSendObservable.subscribe;

/** A press on the choice for streamed sats (`storage.streamRecordAs`), also on the one that is on. */
const streamRecordAsObservable = createObservable();
export const subscribeStreamRecordAs = streamRecordAsObservable.subscribe;

// A sync switch (`storage.nostrSync`) or "Open my private lists by themselves"
// (`storage.listUnlock`) changed. Both have more than one reader on screen.
const nostrSettingsObservable = createObservable();
export const subscribeNostrSettings = nostrSettingsObservable.subscribe;

/** What `storage.nostrSync` switches: the mute list (kind 10000), the app settings
 *  (kind 30078, `boostmebitch:settings`), the Spark wallet backup (kind 30078,
 *  `boostmebitch:wallet:spark`; off stops the sends only, a backup there still opens the
 *  wallet). Never renamed: a saved "off" lives under it. */
export type NostrSyncId = 'mutes' | 'settings' | 'spark';
/** The fields of the synced app settings, by name (`storage.settingsWaiting`). */
export type SyncedSettingsField = 'railPref' | 'favPrivacy';
/** A change of one field that has not gone out: when (unix seconds), and the value before it.
 *  `stays`: made by a boost with "Don't post" (`boostWrites`), so it starts no send of its own. */
export interface WaitingSetting { at: number; was: string | null; stays?: true }
export type WaitingSettings = Partial<Record<SyncedSettingsField, WaitingSetting>>;
/** One version of the now-playing note (`storage.nowCopy`): the event, and what it says.
 *  `kept`: the person was asked about this one and kept what is here, so it is not asked again. */
export interface NowCopy extends Heard { id: string; created_at: number; kept?: true }
/** What waits for the relays in the synced queue (`storage.queueLog`). `turn`: the switch was
 *  pressed on and no relay has that yet. `staleSince`: since when each read was an old copy. */
export interface QueueLog { log: Change[]; turn: 'on' | null; staleSince: number | null }
/** The newest queue event this device read or sent, whole, and its plaintext. */
export interface QueueMark { event: NostrEvent; text: string | null }
/** One version of the synced app settings: the event, and what it says (`storage.settingsCopy`). */
export interface SettingsCopy { id: string; created_at: number; railPref?: RailPref; favPrivacy?: FavoritesPrivacy }

const KEYS = {
  npub: 'bmb:npub',
  signer: 'bmb:signer',               // 'amber' | 'bunker' | 'local' when a polyfill signer is active; absent = NIP-07 extension or none
  nwcUri: 'bmb:nwc_uri',              // LEGACY: the NWC connection string in plaintext, as builds before 2026-12-15 kept it. Read only to migrate it into the sealed `bmb-keys` record `nwc-uri` (lib/v4v/nwc-state.ts), then deleted. Never written.
  nwcId: 'bmb:nwc_id',                // SHA-256 (hex) of the connected NWC string, never the string. The synchronous, cross-tab "a wallet is connected, and it is THIS one" that `hasNwc()` reads; the string itself is sealed in IndexedDB (lib/nostr/local-key-store.ts).
  nwcMethods: 'bmb:nwc_methods',      // { id, methods } — NIP-47 capability list for the CURRENT connection, tagged with the connection's `bmb:nwc_id` so a switched wallet invalidates it. Held `{ uri, methods }` before 2026-12-15, a second plaintext copy of the string: migrated on load.
  relays: 'bmb:relays',
  senderNamePrefix: 'bmb:sender_name', // + ':<npub>' — the boost modal's "From". Per-npub because it's an identity-linked display name, not a device setting.
  ircNickPrefix: 'bmb:irc_nick', // + ':<npub>' — the IRC chat's nick (docs/irc.md). Per-npub for the same reason as sender_name.
  ircHoldPrefix: 'bmb:irc_hold', // + ':<channel, lower case>' — the IRC chat's held session on this device: the hold token, the last line number, the nick and the last 200 rows, so a refresh, a lock or a reopened app resumes it with the same nick (docs/irc.md "A refresh is a drop"). localStorage since 2026-11-24 (Chad reopened the app and met his own nick as "taken"). Cleared on HOLD GONE, QUIT and a leave; stale after 6 h. NOT evictable: dropping it brings back exactly that "taken" nick, so it displaces caches like a setting.
  shareNostr: 'bmb:share_nostr',
  shareNostrAs: 'bmb:share_nostr_as', // 'site' when a signed-in user prefers boost notes signed by the site key; absent = own key
  streamReceipts: 'bmb:stream_receipts', // '1' when the listener opted into publishing kind:3369 value-playback receipts for streaming settles. Absent = OFF, unlike shareNostr — see the accessor.
  streamSummaries: 'bmb:stream_summaries', // '1' when the listener also opted into kind:33369 running totals. Absent = OFF. Requires streamReceipts — a summary is derived FROM receipts.
  nostrSendPrefix: 'bmb:nostr_send', // + ':<type>:<npub>' — '1' when THIS account ticked "Also send to Nostr" for that type (lib/nostr-send.ts: `playlists`). Absent or '0' = OFF: a save on this site never posts to Nostr by itself (Chad, 2026-12-20). Per account, so a second account on this device starts with it off. A user DECISION, not a cache: deliberately absent from EVICTABLE_PREFIXES.
  nostrSyncPrefix: 'bmb:nostr_sync', // + ':<mutes|settings>:<npub>' — '0' when THIS account turned that off on "Nostr settings" on this device: the app then neither reads nor sends that event (and asks the signer nothing for it). Absent = ON, the default. A user DECISION, not a cache: deliberately absent from EVICTABLE_PREFIXES, since evicting it sends again what the person stopped.
  nowSyncPrefix: 'bmb:now_sync', // + ':<npub>' — "Keep my place on my other devices" (alpha only): `<signer kind>` while on, `<signer kind>:<n>` after n requests in a row that the signer did not answer, 'stopped' after too many, absent = OFF, the default. The kind is in it because the yes is for the signer that was tested: another kind of signer reads as off. Per account and per device. A user DECISION, not a cache: deliberately absent from EVICTABLE_PREFIXES.
  nowCopyPrefix: 'bmb:now_copy', // + ':<npub>' — { id, created_at, feed, item, t, d, at, end?, kept? }: the newest now-playing note this device sent or opened, so the same one on a relay is not opened again (one request to the signer less). `kept`: the person kept what is here, so this note is not asked about again; the next note has no such mark. Removed at sign-out.
  bookmarkSyncPrefix: 'bmb:bookmark_sync', // + ':<npub>' — "Sync my bookmarks" (alpha only): the values of `nowSyncPrefix`, absent = OFF, the default. While it is there, whatever its value, the account has a bookmark list of its own. Per account and per device. A user DECISION: deliberately absent from EVICTABLE_PREFIXES.
  bookmarkCopyPrefix: 'bmb:bookmark_copy', // + ':<npub>' — { id, created_at, text }: the newest bookmark list on Nostr that this device sent or opened, in plain text. Gone when the switch goes off. Not evictable: without it the signer opens the list again.
  queueSyncPrefix: 'bmb:queue_sync', // + ':<npub>' — "Sync my queue" (alpha only): `<signer kind>` while on, `<signer kind>:<n>` after n requests in a row that the signer did not answer, 'stopped' after too many, 'press' = on, but only a press on SYNC QUEUE asks the signer (Amber, or a signer that asks each time), absent = OFF, the default. Per account and per device. A user DECISION: deliberately absent from EVICTABLE_PREFIXES.
  queueLogPrefix: 'bmb:queue_log', // + ':<npub>' — QueueLog: the changes of Up Next made here that the relays have not shown back yet, and a press of the switch that no relay has yet. Alpha only, while the switch is on. NOT a cache: evicting it brings back what the person played or deleted, or loses what they added, so deliberately absent from EVICTABLE_PREFIXES.
  queueMarkPrefix: 'bmb:queue_mark', // + ':<npub>' — QueueMark: the newest queue event (kind 32334) this device read or sent, whole, and what is in it. It is what tells an old copy on a relay from the newest one, so deliberately absent from EVICTABLE_PREFIXES.
  queueNotesPrefix: 'bmb:queue_notes', // + ':<npub>' — { [note id]: OpenedNote }: what each add note (kind 8334, "+ Queue" in another app) says, so the signer opens each one once and not once per load. Alpha only, while the switch is on. Only the text of a note for this queue is kept (`noteText`): one that turns out to be something else, a wallet backup, is ''. Losing it costs one request per note that is not on the list yet, so it is a cache; it is small (300 at most, 31 days) and stays out of EVICTABLE_PREFIXES.
  queueRelays: 'bmb:queue_relays', // { [relay]: 'yes' | 'no' | 'once' } — each relay's last word on the queue's kind (`RelayWord`, lib/queue-sync.ts). Alpha only. One per DEVICE: it says nothing about a person. Losing it costs one refused event for each relay.
  heard: 'bmb:heard', // HeardHere (lib/now-sync.ts) — what somebody last LISTENED to on this device, the place, when, and for which account: what decides whether this device or another one is newer. DEVICE-wide like bmb:now_playing. Written on alpha only. Not a cache: nothing can rebuild it, so deliberately absent from EVICTABLE_PREFIXES.
  settingsWaitingPrefix: 'bmb:settings_waiting', // + ':<npub>' — { [field]: { at, was } }: app-settings fields changed on this device that no relay has yet, written before the publish. `applySyncedSettings` decides by them whether the copy on Nostr or this device is newer. Absent = none. A user DECISION, not a cache: deliberately absent from EVICTABLE_PREFIXES, since evicting it lets an old backup undo a favorites privacy choice.
  settingsCopyPrefix: 'bmb:settings_copy', // + ':<npub>' — { id, created_at, railPref?, favPrivacy? }: the newest settings event this device sent or opened, so the same one on a relay is not opened again (one request less on a remote signer or Amber). Losing it costs that request.
  ownRemovalsPrefix: 'bmb:own_removals', // + ':<pubkey>' — signed events: the removals of a list that the app's own relay does not have yet (lib/nostr/own-list.ts, `sendRemovals`). Sent again at a page load, then gone. Not evictable: the old list would stay there
  askedGone: 'bmb:asked_gone', // string[] — the addresses (`<kind>:<pubkey>:<d>`) of clips and playlists that somebody asked to remove here and that no relay removed yet. After an outage the app does not hand these to the other relays (lib/nostr/clips.ts, playlists.ts). Only on a site that uses the app's own relay. Not evictable.
  listSeenPrefix: 'bmb:list_seen', // + ':<pubkey>:<kind>[:<d>]' — { id, created_at }: the newest version of a list on Nostr that this device saw, for the lists that also live on the app's own relay (lib/nostr/own-list.ts). An older copy there is then no answer. No content, so it stays after a sign-out. Not evictable: without it an old copy can come back while the other relays are down.
  siteSettingsPrefix: 'bmb:site_settings', // + ':<npub>' — SiteRecord (lib/nostr/site-settings.ts), alpha only: the synced settings of this SITE, each with the time of its last change, which of them wait for a relay, and the newest event this device knows. A user DECISION: deliberately absent from EVICTABLE_PREFIXES.
  siteSignerPrefix: 'bmb:site_signer', // + ':<npub>' — alpha only: the KIND of signer that was seen to answer by itself, so the site settings may go out with no press. The shape of `nowSyncPrefix`. Not evictable.
  siteOwner: 'bmb:site_owner', // alpha only: the npub last signed in here, whose settings the device-wide keys hold. Another account never sends them as its own. Not evictable.
  favCollapsed: 'bmb:fav_collapsed',  // string[] of COLLAPSED favorites group headings ('show:<medium>' / 'ep:<medium>'). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  sectionCollapsed: 'bmb:sect_collapsed', // string[] of COLLAPSED section keys: <FeedSection>'s 'npub:sent' / 'npub:recv', and <NpubPlaylists>' 'npub:playlists'. Same sense and same reasoning as favCollapsed below — a section this device has never seen must default to VISIBLE. A device SETTING, not a cache: deliberately absent from EVICTABLE_PREFIXES.
  playlistDraftPrefix: 'bmb:playlist_draft', // + ':<npub>' (new playlist), ':<npub>:<id>' (editing that playlist), ':<npub>:new-<id>' (a further unpublished draft, started from the player's "+ PLAYLIST") and ':guest' (a new playlist made signed out, MOVED to the account at sign-in) — the community-playlist maker's unsent draft, with the song labels. A user's unsent WORK, so a setting: deliberately absent from EVICTABLE_PREFIXES.
  favView: 'bmb:fav_view',            // JSON {tab,sort,split} — the /favorites control row. A device SETTING, not a cache: deliberately absent from EVICTABLE_PREFIXES. (Replaced 'bmb:fav_panel_open', which described a home-page panel that no longer exists; stale values there are inert.)
  newMarksPrefix: 'bmb:newmarks',     // + ':<npub>' — `{ checkedAt, marks: { [podcastGuid]: datePublished }, rows, uncovered, failed }`: the "new episodes" list on /podcasts (/new in layout E, /favorites before it) AND what this device has already shown you of it. The rows are the persisted thing and the marks describe them — holding the rows in React state alone made the CHECK consume the list rather than the reader. Seconds, because that is the unit Podcast Index's `since` takes back. A user-facing READ MARKER, not a cache — nothing on any wire records what this device showed somebody — so deliberately absent from EVICTABLE_PREFIXES, same class as bmb:listen_queue and bmb:ep_order. Evicting it does not cost a refetch, it re-announces a week of episodes as new. Pruned to the current favorites on every write (lib/util.ts `pruneMarks`).
  artistFollowsPrefix: 'bmb:artists', // + ':<npub>' — `{ [feedGuid]: { feedGuid, feedUrl, title, addedAt } }`: artists followed with ♡ ARTIST on an album page, for NEW MUSIC. ON THIS DEVICE ONLY and on purpose: never on the shared kind:10333 list until cross-app artist favorites are decided (owner, 2026-11-15) — see `ArtistFollow` in lib/new-music.ts. A user DECISION, not a cache, so deliberately absent from EVICTABLE_PREFIXES.
  artistFacesPrefix: 'bmb:artist_faces', // + ':<npub>' — `{ [feedGuid, lowercase]: { title, image, cover, at } }`: the name and the picture of each followed artist, as the artist's own feed states them (`ArtistFace` in lib/new-music.ts), for Music › Following. Written by the new-music check, which reads that feed anyway, so the page asks for no picture at an open. A CACHE, so it is in EVICTABLE_PREFIXES: evicting it costs one feed read per artist, once.
  deviceFavoritesPrefix: 'bmb:devfavs', // + ':<npub>' — `{ [feedUrlKey]: { feedUrl, title, author, image, medium, addedAt } }`: playlists favorited ON THIS DEVICE (until PI lists them) because Podcast Index does not hold them, so no guid can go on the shared kind:10333 list (Chad, 2026-11-29). Moved to the real favorites by `<FavHeart>` once PI answers with a record — see `DeviceFavorite` in lib/types.ts. A user DECISION, not a cache, so deliberately absent from EVICTABLE_PREFIXES.
  newMusicPrefix: 'bmb:newmusic',     // + ':<npub>' — `{ checkedAt, seen: { [publisherGuid]: albumKey[] }, checked, rows, dismissed, uncovered, makers }`: the "new music" list on /music/for-you (/new in layout E, /favorites before it) (new albums from favorited PUBLISHER feeds) AND which albums this device has seen each artist list. `makers` names the publisher feeds that list only playlists — a playlist maker's, never an artist's (lib/new-music.ts `splitListing`). A user-facing READ MARKER like bmb:newmarks, not a cache, so deliberately absent from EVICTABLE_PREFIXES: evicting it makes every artist a first look again and drops the list the reader has not read. Pruned to the current publisher favorites on every pass (lib/new-music.ts `pruneNewMusic`).
  earlierPrefix: 'bmb:earlier',        // + ':<npub>' — `{ rows, filled: { [feedId]: sec }, missed }`: EARLIER on /podcasts, the last 90 days of the followed shows (`EarlierRecord` in lib/types.ts). At most EARLIER_CAP rows of about 570 characters. A CACHE, so it is in EVICTABLE_PREFIXES: evicting it costs one fill (one request per 40 shows). Never read by a badge.
  newSeenPrefix: 'bmb:new_seen',      // + ':<npub>' — `{ episodes: epKey[], music: albumKey[] }`: the New rows this device has SHOWN — episodes on /podcasts, music on /music/for-you (one page, /new, in layout E) — so each tab's number counts only the rows that came after the last look (Chad, 2026-12-07: "When I click the new tab can the notification clear?"). The halves are the two RECORDS, not the two pages: since PR 3b For you also paints the new tracks of saved albums, which are bmb:newmarks rows, so their marks sit in `episodes` with Podcasts' (a mark lives with the record that stores its row). Each page writes only the rows it paints, while it is open, against EVERY stored key of each half (lib/tabs.ts `nextSeenRecord`), and only the keys of rows still stored (lib/tabs.ts `nextNewSeen`), so the two row caps bound it. Its own key, not a field of bmb:newmarks or bmb:newmusic: a pass read-modify-writes those, and a pass that started before the visit would write the marks away. A READ MARKER like those two, so deliberately absent from EVICTABLE_PREFIXES: evicting it puts the number back over rows the reader has already looked at.
  listenQueuePrefix: 'bmb:listen_queue', // + ':<npub>' — the "Up Next" cross-show listen queue. An ORDERED ARRAY, never a keyed object: the order IS the data. A user DECISION, not a network-regenerable cache — deliberately absent from EVICTABLE_PREFIXES, same class as bmb:ep_order and bmb:list_unlock. Items are trimmed at ENQUEUE (lib/util.ts `trimForQueue`); an ADD is refused at LISTEN_QUEUE_CAP, and nothing here cuts a longer queue. No migration from any global key: there has never been one.
  favoritesPrefix: 'bmb:favorites',
  favoriteEpisodesPrefix: 'bmb:favepisodes', // + ':<npub>' — favorited episodes, keyed by item guid
  favClearedPrefix: 'bmb:fav_cleared', // + ':<npub>' — '1' while this device is DELIBERATELY holding no favorites. The one thing that tells "the user unfavorited everything" from "the store has not hydrated yet", which are otherwise the same bytes: an empty store beside a baseline that claims ids. Set only by a removal that empties the list; cleared by any add and by the publish that carries the removal.
  favPrivacyPrefix: 'bmb:fav_privacy', // + ':<npub>' — 'public' | 'private' | 'off'. WHERE this account's favorites go, not a cache: absent means "never chosen", which is a third state the hydrator seeds from the wire and the first-favorite prompt asks about. Deliberately absent from EVICTABLE_PREFIXES — evicting it would silently republish a private list in plaintext.
  favPrivateOptIn: 'bmb:fav_private_optin', // device-wide '1' — the escape hatch for testing the private half before PRIVATE_FAVORITES_ENABLED goes true. Not per-npub: it is a build switch a human flips on their own machine, not a user preference.
  favBeforePrefix: 'bmb:fav_before', // + ':<npub>' — the same as `favBaselinePrefix`, from before the first save that only the app's own relay has (own-list.ts). Gone when a relay of the list gives a version
  favBaselinePrefix: 'bmb:favbaseline', // + ':<npub>' — {feeds,items} of NIP-73 ids this device last agreed with the kind:10333 list on. NOT a cache: without it a shared, replaceable, many-writer event can't tell "another app added this" from "I removed this". See lib/nostr/favorites-list.ts.
  podcastMetaPrefix: 'bmb:pmeta',     // /api/by-guid result, keyed by guid
  episodeMetaPrefix: 'bmb:epmeta',    // /api/episode-by-guid result, keyed by '<feedGuid>:<itemGuid>'
  feedNotesPrefix: 'bmb:feed',        // last DiscoveredNote[] per feed surface
  podrollRecsPrefix: 'bmb:podrecs',   // + ':<npub>' — `{ v: 1, sources: { [savedShowGuid]: { at, items: PodrollRef[] } } }`: Podcasts › Recommended's copy of each saved show's <podcast:podroll>, read by /api/podrolls (lib/podroll-recs.ts). A CACHE, so it is in EVICTABLE_PREFIXES: evicting it costs one feed read per saved show on the next visit, nothing else. One entry per SHOW with its own date, so the daily refresh and a new favorite read only the shows that need it. A show that could not be read is never written (unread is not empty).
  socialThreadPrefix: 'bmb:social',   // last DiscoveredNote[] per podcast:socialInteract URI
  playbackLogPrefix: 'bmb:plog',      // string[] — the last PLAYBACK_LOG_CAP lines of lib/playback-log.ts, one key (`bmb:plog:device`). DEVICE-wide. A DIAGNOSTIC, so it is the FIRST namespace EVICTABLE_PREFIXES drops: losing it costs a bug report some detail and nothing else.
  boostsPrefix: 'bmb:boosts',         // sent-boost log, keyed by npub or 'guest'
  profilePrefix: 'bmb:profile4',      // kind:0 metadata, keyed by pubkey (hex). Bumped on each PROFILE_RELAYS expansion — and here, to flush negative-cache entries poisoned by a relay-stall bug — so stale misses don't pin missing profiles for the miss TTL.
  payeePrefix: 'bmb:payee',           // + ':<pubkey>' — `PayeeAddress`: where a relay said this person is paid. NOT `profilePrefix`, which the read index fills too and which keeps no date.
  mutedPrefix: 'bmb:muted',           // NIP-51 kind:10000 mute list cache, keyed by npub or 'guest'
  mutesEditsPrefix: 'bmb:mutes_edits', // + ':<npub>' — what this device blocked and unblocked that no relay has yet, and the version `mutedPrefix` is (`MuteEdits`). A user DECISION: deliberately absent from EVICTABLE_PREFIXES.
  mutesKeptHerePrefix: 'bmb:mutes_kept_here', // + ':<npub>' — '1' while this device holds private mutes its signer could not encrypt, so a load keeps them (`hydrateMutes`)
  bunker: 'bmb:bunker',               // NIP-46 bunker session: { uri, pubkey? } — single value (one bunker connection at a time). The client key is sealed in `bmb-keys` (`bunker-sk`); a `clientSk` field here is a pre-2026-12-15 record, migrated on load (lib/nostr/bunker-keys.ts).
  sessionEnded: 'bmb:session_ended',  // { npub, name, via, at } — the sign-in that THIS APP ended with no press, because it was proven dead (lib/nostr/session-end.ts). The header and the sign-in window say so until the next sign-in or the ×. Not a cache: deliberately absent from EVICTABLE_PREFIXES.
  ncPending: 'bmb:nc_pending',        // the nostrconnect:// pairing we are WAITING on: { uri, ts, parked? }. Survives a navigation away, so an app-switch that reloads the tab can resume instead of orphaning the pairing. Ephemeral by TTL. Its client key is sealed in `bmb-keys` (`nc-sk`), as bmb:bunker's is; a `clientSk` field here is legacy, migrated on load.
  railPref: 'bmb:rail_pref',          // user's preferred boost rail; absent = follow pickRail() priority. 'nwc' | 'spark' | 'webln'.
  weblnPick: 'bmb:webln_picked',      // 'balance' | 'quiet' — the person PICKED WebLN on this device by a press (wallet modal row, "Enable for this site", "Switch wallet" row, boost modal "Pay via"). Absent = never picked, so a present extension is NOT a wallet (Chad, 2026-12-17). 'quiet' = picked, but the extension refused a balance read: no balance read until the next pick press. Cleared by Disconnect and by connecting another wallet (`weblnDisable`). Device-wide, never synced, not a cache: deliberately absent from EVICTABLE_PREFIXES. `bmb:rail_pref` 'webln' is NOT a pick.
  walletBalancePrefix: 'bmb:wallet_balance', // last-known balance + rail per npub, used to paint the header chip instantly while the SDK / NWC client reconnects on page load
  nwcBackupOwedPrefix: 'bmb:nwc_backup_owed', // per-npub '1' while a Disconnect still owes the tombstone of this account's NWC backup: the local connection is gone, the backup on Nostr is not (no signer, or the delete failed). Stops every automatic restore of that backup until the delete lands or the user restores it by hand. A user DECISION, not a cache: deliberately absent from EVICTABLE_PREFIXES.
  nwcBackupPrefix: 'bmb:nwc_backup',  // per-npub `<eventId>@<created_at>` (or legacy '1') when the user opted in to backing up their NWC connection string to Nostr (kind:30078, boostmebitch:wallet:nwc)
  followsPrefix: 'bmb:follows',       // per-npub last-known-good kind:3 follow set ({ at, hexes }) — a nuke-guard signal, see lib/nostr/follows.ts
  writeRelaysPrefix: 'bmb:wrelays',   // + ':<npub>' — that account's NIP-65 (kind:10002) WRITE relays, cached so the next load can read the shared lists from the same relays it publishes them to. NOT evictable: losing it re-opens the read-narrower-than-write window, see lib/nostr/relays.ts.
  listUnlockPrefix: 'bmb:list_unlock', // + ':<npub>' — '1' once THIS account has explicitly opened its private favorites/mutes on this device, '0' once it turned the switch off. Either lets or stops the two hydrators decrypting those two coordinates on load. LISTS ONLY: the wallet mnemonic is never covered, and reads `unattendedDecryptOk()` alone. Absent means "never chosen", and the signer kind then decides (`listDecryptOnLoadOk`): a NIP-46 bunker opens them, Amber does not. Deliberately absent from EVICTABLE_PREFIXES — evicting it silently undoes a choice the user made, which reads as the setting not sticking.
  favPrivatePlainPrefix: 'bmb:fav_private_plain', // + ':<npub>' — `{ content, plaintext }`: the private half of this account's kind:10333 as this device last opened or wrote it. Reused only for a `content` byte-identical to the one on the wire, so an unchanged list asks the signer nothing on the next load. A CACHE: evicting it costs one decrypt, so it is in EVICTABLE_PREFIXES.
  sparkOptOutPrefix: 'bmb:spark:opted_out', // + ':<npub>' — set when THAT account explicitly disconnects Spark or replaces a CONNECTED Spark with another rail; suppresses auto-restore on its next login. Never set when Spark wasn't connected (connecting NWC/WebLN on a Spark-less device must not block a later restore). Cleared by every Spark connect path. The account's BACKUP now carries the same word as `["status","retired"]` (#736), and the newer of the two wins — see `sparkMarkAtPrefix` and lib/nostr/spark-backup-state.ts.
  sparkMarkAtPrefix: 'bmb:spark:mark_at', // + ':<npub>' — WHEN `bmb:spark:opted_out:<npub>` was last written (ms), so the sign-in can tell whether the backup's retired tag or this device's mark is newer (#736). A separate key so the mark itself stays '1'/'0' and a build from before this rule still reads it. Absent = a mark written before the time was kept; see `markTime` in lib/nostr/spark-backup-state.ts for what that is worth. Not a cache: deliberately absent from EVICTABLE_PREFIXES.
  sparkBackupPrefix: 'bmb:spark:backup', // + ':<npub>' — `<eventId>:<sha256 of content>` of the Spark backup this device's wallet came from or wrote. Never the content. It is how a disconnect knows the backup on the relays is THIS wallet before it tags it retired: a wallet replaced elsewhere since is not ours to retire (#736). Not a cache: deliberately absent from EVICTABLE_PREFIXES.
  // NOTE: the bare `bmb:spark:opted_out` (no npub suffix) is a DEAD key from
  // the pre-per-npub code. It is deliberately never read or written — see the
  // long note in sparkOptOut.get. It still sits in the localStorage of anyone
  // who used the app before that refactor; leave it there, it is inert.
  // Amber's NIP-55 callback round trip. localStorage, NOT sessionStorage, and
  // that is a measurement rather than a preference: Brave opens Amber's callback
  // in a NEW TAB (Pixel 6, real https origin, tab count 15 -> 16), and
  // sessionStorage is per-tab, so a tab-scoped record is never there when the
  // callback lands. Neither key may ever hold a secret — see the accessors and
  // AMBER_PERSISTABLE_TYPES.
  amberPending: 'bmb:amber_pending',  // the NIP-55 request we dispatched and are waiting on: a random request id, the method, a timestamp, and the route to return to. No payload, no key material.
  amberResult: 'bmb:amber_result',    // the result Amber handed back, parked until the caller re-asks. ONLY ever a get_public_key result, i.e. a PUBLIC key — a decrypt result is a plaintext and is refused rather than written here.
  theme: 'bmb:theme',                 // 'light' when user chose light mode; absent = dark (default). FOUC-blocker in app/layout.tsx reads this synchronously to set data-theme on <html> before paint.
  // ── sessionStorage, NOT localStorage ──────────────────────────────────────
  // Both die with the tab, which is exactly why they're allowed to hold what
  // they hold. Accessed via storage.nwcSessionUri / storage.piBreaker at the
  // foot of this file, never through safeGet/safeSet — those are localStorage
  // and their memory mirror would outlive the tab lifetime that makes these
  // safe.
  nwcUriSessPrefix: 'bmb:nwc_uri_sess', // + ':<npub>' — NWC URI parked across a same-account sign-out → sign-in in one tab. A SPENDING CREDENTIAL; tab-scoped on purpose.
  amberTab: 'bmb:amber_tab',          // the rid of the Amber request THIS TAB dispatched. Its presence on /amber-callback means the callback replaced the very window that asked, instead of opening a new tab beside it.
  piDead: 'bmb:pi:dead',              // '1' while the Podcast Index breaker is tripped. Survives a reload (an outage doesn't end because someone refreshed), not the tab.
  launcher: 'bmb:launcher',           // the `android-app://<package>/` package that opened this tab at `/`, per lib/launcher.ts. A package NAME and nothing else; tab-scoped because the referrer belongs to the first document.
  launcherDismissed: 'bmb:launcher_dismissed', // '1' once the unofficial-app notice was dismissed in this tab.
  pageStep: 'bmb:page_step',          // the step from a Music page to an artist page that is under way: the address and the page it came from (lib/page-step.ts). Taken by the page that arrives.
  liveRefresh: 'bmb:live_refresh',    // the LIVE item in this tab's player when the page hid: feed id, item guid, playing, full screen open, time. A refresh within 5 min reads the item from its feed again and picks it back up (docs/ui.md). Ids only, never the episode. Tab-scoped: a new tab is a fresh load.
  // Streaming rate and streaming on/off are SEPARATE keys, at both scopes, so
  // switching streaming off doesn't destroy the number the user typed. Also the
  // prefixes for the per-show overrides `…:<podcastGuid|feedId>`.
  streamRate: 'bmb:stream_rate',      // remembered sats-per-minute — a positive number or absent; never 0, and never removed by the toggle
  streamMode: 'bmb:stream_mode',      // which amount is on: 'rate' (per minute), 'track' or 'none'; absent = 'rate', and so is a 'both' of 2026-12-29 to 31 (`readStreamMode`). Show-scope entry overrides the global one, same precedence as the rate.
  streamAmount: 'bmb:stream_amount',  // remembered sats-per-TRACK, kept separate from streamRate so flipping the unit never destroys the other number
  streamName: 'bmb:stream_name',      // 'name' | 'anonymous' | 'none': do streamed payments carry the listener's name and key? For every show. First value: see `readStreamName`; any other text reads as 'anonymous'. A device SETTING, not a cache: deliberately absent from EVICTABLE_PREFIXES.
  playbackRate: 'bmb:playback_rate', // player speed from PLAYBACK_RATES; absent = 1×. Also the prefix for a podcast's own speed `…:<speedShowKey>`, which overrides the global one. A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  volume: 'bmb:volume',            // the player's volume, '0.05'..'0.95' in 0.05 steps; absent = full (1). Mute is NOT stored: a reload that starts silent reads as a broken player. A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  epOrder: 'bmb:ep_order',            // per-SHOW episode order: 'oldest' when the user flipped that show to oldest-first; absent = newest-first (the feed's own order). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  streamOn: 'bmb:stream_on',          // '1' on | '0' off | absent = no opinion. Absent at global scope means OFF (streaming is opt-in); absent at show scope means "as the global switch", and so does '-', which says that the show has a number of its own (`setShowRate`); an explicit '0' means "never stream this show" and outranks the global switch.
  streamPending: 'bmb:stream_pending', // + ':<id>' — one StreamBalance per item and page: the unsent streamed sats, with the item and the receivers they belong to. They wait here while the player is paused, for a press on play. NOT a cache: deliberately absent from EVICTABLE_PREFIXES.
  streamRecordAs: 'bmb:stream_record_as', // + ':<npub>' or ':guest' — 'self' | 'site' | 'none': who signs the public record of a streamed payment ("Streamed sats" on Settings › Nostr, alpha only). Absent = not chosen yet, which sends nothing. Per account and per device: a user DECISION, not a cache, so deliberately absent from EVICTABLE_PREFIXES.
  streamRecord: 'bmb:stream_record',   // + ':<id>' — one public record (kind 3369) of a streamed payment that waits for the signer or for a relay (lib/nostr/quiet-record.ts). Gone when it is sent, when the choice changes, and after 7 days. NOT a cache: deliberately absent from EVICTABLE_PREFIXES.
  streamMissed: 'bmb:stream_missed',   // + ':<npub>' or ':guest' — the shares of streamed payments that did not arrive, for "Try all again once" (alpha only). 50 at most, 14 days at most, and gone with the press. NOT a cache: deliberately absent from EVICTABLE_PREFIXES.
  streamedPrefix: 'bmb:streamed',     // + ':<npub>' — settled-stream log. Deliberately NOT bmb:boosts (see the accessor note).
  // The amount each boost surface OPENS with, saved by its SET AS DEFAULT control. Three keys, never one: boost-all multiplies its number by the track count, so a single-boost default read there is an album spend N times larger. Digits only; absent = the surface's own start (blank for the single boost, 100 for the other two). Device settings, not caches — deliberately absent from EVICTABLE_PREFIXES.
  boostDefault: 'bmb:boost_default',        // the single boost modal
  boostAllDefault: 'bmb:boost_all_default', // boost-all, PER TRACK
  zapDefault: 'bmb:zap_default',            // the note card's zap dialog
  deleteAfterPlay: 'bmb:dl_delete_played', // '1' when a podcast episode's download is deleted once it plays to the end; absent = keep (the default). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  newBadgeOff: 'bmb:new_badge_off', // '1' when the "New count on the tab" switch is OFF on this device: the New tab shows no number, and the app does not run the New checks when it opens (New's own check still runs when New opens). Absent = ON (the default, Chad 2026-12-05). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES, as bmb:spam_fold.
  whatsNew: 'bmb:whats_new', // the id of the newest "What's new" entry (lib/whats-new.ts) this device has seen and closed, or stamped on a first visit. DEVICE-wide, not per-npub: the note is about the app, not an account. A READ MARKER, not a cache — deliberately absent from EVICTABLE_PREFIXES: evicting it shows the note again.
  spamFold: 'bmb:spam_fold', // '1' when the "Hide likely spam" switch is OFF on this device, so a reply the spam rule marks is folded behind "N replies hidden as likely spam · SHOW"; absent = hidden, no fold (the default, Chad 2026-11-29). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  gifMotion: 'bmb:gif_motion', // '1' when the GIF picker plays its GIFs although Reduce Motion is on (its "Play anyway"); absent = still pictures under Reduce Motion (the default). A device SETTING, not a cache — deliberately absent from EVICTABLE_PREFIXES.
  resume: 'bmb:resume',               // Record<resumeKey, ResumeEntry> — where each unfinished podcast episode was left, capped at RESUME_CAP newest. DEVICE-wide, not per-npub. Not a cache: nothing can rebuild it, so deliberately absent from EVICTABLE_PREFIXES.
  played: 'bmb:played',               // Record<resumeKey, epoch ms> — podcast episodes this device played to the end, capped at PLAYED_CAP newest. DEVICE-wide like bmb:resume, and for the same reason not a cache.
  nowPlaying: 'bmb:now_playing',      // QueueItem — the episode last in the player, so a reload reopens IT (paused) rather than the queue's head. DEVICE-wide like bmb:resume; the place inside it is bmb:resume's job. Not a cache: nothing can rebuild what was in the player, so deliberately absent from EVICTABLE_PREFIXES.
  playAs: 'bmb:play_as',             // StoredPlayAs — which VERSION the listener picked, Audio or Video, for each episode that has both (`picks`, by resumeKey, PICKS_CAP newest), and the video files that failed here in the last day (`fails`, by URL, FAILS_CAP newest). DEVICE-wide like bmb:resume; never sent anywhere. Not a cache: nothing can rebuild a choice, so deliberately absent from EVICTABLE_PREFIXES.
  liveLast: 'bmb:live_last',          // the LIVE item last in the player: feed id, item guid, time. A cold start within 6 h reads it from its feed again and shows it PAUSED (docs/ui.md). Ids only, as above. Removed when anything else plays, or when the feed says it is over.
  playList: 'bmb:play_list',          // StoredPlayList (lib/util.ts) — the LIST that owned the episode in bmb:now_playing: the shuffle, or the playing album's or playlist's rows in order, so a load puts ⏮/⏭ back with the song (Chad, iPhone, 2026-11-30: "I can't continue my shuffle"). DEVICE-wide like bmb:now_playing. No value block on disk. Capped at PLAY_LIST_CAP rows. Not a cache: nothing can rebuild a shuffle's order, so deliberately absent from EVICTABLE_PREFIXES.
  clipBookmarks: 'bmb:clip_bookmarks', // BookmarkStore (lib/community/bookmark-rules.ts) — the places in episodes that a listener marked to clip later, and the ids and times of removed ones. DEVICE-wide like bmb:resume; + ':<npub>' is the list of an account with "Sync my bookmarks" on, which goes to Nostr encrypted (alpha only). Not a cache: nothing can rebuild it, so deliberately absent from EVICTABLE_PREFIXES.
  playHistory: 'bmb:play_history',    // HistoryItem[] newest first — podcast episodes this device played for a minute, for the Listen tab's HISTORY (boost them later). A LOG capped at PLAY_HISTORY_CAP: the oldest goes. DEVICE-wide like bmb:resume, and not a cache: nothing on the network can rebuild what somebody listened to, so deliberately absent from EVICTABLE_PREFIXES.
} as const;

/** The device's list, or the one of an account that syncs it. */
const clipBookmarksKey = (npub: string | null) => (npub ? `${KEYS.clipBookmarks}:${npub}` : KEYS.clipBookmarks);
export interface BookmarkCopy { id: string; created_at: number; text: string }

/** An Amber request we dispatched and are waiting on across a page load.
 *  Deliberately carries no payload and no secret — just enough to recognise
 *  the answer when it navigates back. */
export interface AmberPending {
  /** 32 lowercase hex, from `newAmberRequestId()`. */
  rid: string;
  /** The NIP-55 method, so the result can be shape-checked for the right thing. */
  type: 'get_public_key' | 'sign_event' | 'nip04_encrypt' | 'nip04_decrypt' | 'nip44_encrypt' | 'nip44_decrypt';
  /** `Date.now()` at dispatch. Used for the pending TTL, which is deliberately
   *  longer than the in-memory promise timeout: the promise giving up is not
   *  the same event as the request becoming unmatchable. */
  ts: number;
  /** Where the user was, so the callback can send them back rather than to `/`. */
  origin?: string;
  /**
   * True when the request left a home-screen (standalone display-mode) window.
   * Android delivers Amber's https callback to the default BROWSER, never to
   * that window, so the callback page must not navigate the tab it lands in
   * into a second copy of the app — the window that asked is still open, and
   * `amberResult.subscribe` is how it learns the answer arrived.
   */
  standalone?: boolean;
}

/**
 * Which Amber results may be written to disk at all.
 *
 * `bmb:amber_result` is localStorage (see the accessor for why), so this is the
 * line between "a public key waiting to be picked up" and "the user's decrypted
 * private data sitting in a browser profile". `get_public_key` returns a PUBLIC
 * key and is safe. `nip04_decrypt` / `nip44_decrypt` return plaintext and are
 * not; `sign_event` returns an event the user may not have published yet.
 *
 * Adding a type here is a security decision, not a feature flag. It is also NOT
 * the same list as `RESUMABLE_TYPES` in lib/nostr/amber.ts, which answers a
 * different question — whether a request can afford a page reload. A type must
 * satisfy BOTH to round-trip through a callback.
 */
export const AMBER_PERSISTABLE_TYPES: ReadonlySet<string> = new Set(['get_public_key']);

/** A result Amber handed back, parked until the caller re-issues its request. */
export interface AmberParkedResult {
  rid: string;
  type: AmberPending['type'];
  /** The raw string Amber returned. NOT validated here. */
  value: string;
  ts: number;
}

/** `bmb:new_seen:<npub>` — the keys of the New rows this device has shown on
 *  /podcasts (`epKey`, NEW EPISODES) and /music/for-you (`rowKey`, NEW MUSIC). Two lists, because
 *  an episode guid is free text from a feed and could spell an album key. */
export interface NewSeen {
  episodes: string[];
  music: string[];
}

export type RailPref = 'nwc' | 'spark' | 'webln';
/** The surfaces that save their own default amount — see `storage.amountDefault`. */
export type AmountDefaultKind = 'boost' | 'boostAll' | 'zap';
export type ShareNostrAs = 'self' | 'site';
export type ThemeMode = 'light' | 'dark';
export interface CachedWalletBalance {
  rail: RailPref;
  /** What that rail could SEND when it was read — on NWC, budget-capped. */
  balance: number;
  ts: number;
  /**
   * True when a per-connection NWC budget capped that number. Carried so the
   * cached paint on page load keeps the caveat the live read would print; an
   * older record without the field reads as `false`, which only costs the
   * caveat for the second it takes the first read to land.
   */
  limited?: boolean;
}

/** One settled streaming payment run — the `bmb:streamed:<npub>` log. */
export interface StreamedEntry {
  /** Unix MILLIseconds — note `timeAgo` in lib/format.tsx takes SECONDS. */
  ts: number;
  sats: number;                // total sent in that run; 0 on a failure entry
  podcastTitle: string;
  podcastGuid?: string;
  episodeTitle?: string;
  ok: boolean;                 // at least one leg paid
  /** Why it failed, on `ok: false` entries. Written once per item when
   *  streaming gives up, never once per attempt — otherwise a dead wallet
   *  would fill the capped log with the same line. */
  error?: string;
}

export type SignerKind = 'amber' | 'bunker' | 'local';

/**
 * The `/favorites` control row. `tab` is a `groupByMedium` bucket key — a
 * lowercased `<podcast:medium>`, or `'~unknown'`, or `'all'` — and is a plain
 * string on purpose: the medium vocabulary is open, so a closed union here
 * would reject exactly the media a newer app introduces.
 */
export interface FavView {
  tab: string;
  sort: 'recent' | 'az';
  split: 'all' | 'feeds' | 'items';
}

/**
 * `recent` rather than `az`, because "what did I just save" is the question a
 * library page gets asked. It also puts the unresolved placeholders last —
 * `addedAt: 0` means "not known yet" — which is where they belong.
 */
const DEFAULT_FAV_VIEW: FavView = { tab: 'all', sort: 'recent', split: 'all' };

const BOOSTS_CAP = 200;
const STREAMED_CAP = 100;

/**
 * Re-validate a stored boost's ONE href-bearing field on the way back off disk.
 *
 * `lib/v4v/boostbox.ts` runs BoostBox's `url` through `httpUrl` when it arrives,
 * and that is the right place for it — but this log is persisted and capped by
 * COUNT, never by age, so an entry written before that guard existed survives
 * until 200 newer boosts push it out. For most people that is indefinitely.
 * `<BoostCard>` renders the field as a live `href`, and React does not block a
 * `javascript:` href — it only warns in dev — in the origin that holds the NWC
 * spending credential, the bunker `clientSk` and, since Google onboarding, the
 * local nsec. One press of "📦 boostbox" in the user's own boost history is the
 * whole exploit, and it needs no new response from the service.
 *
 * So the disk is treated as a SECOND parse boundary, exactly as
 * `storage.profile.get` treats its cell — a value already on disk from an older
 * build must not become safe merely because the writer was later fixed.
 *
 * Narrow on purpose: `boostboxUrl` is the only field here that becomes an
 * `href`. `message` goes through `linkify`, whose pattern is anchored to
 * `https?://`, and `podcastImage` is an image source, which cannot execute.
 * A rejected url is dropped rather than rendered inert, because the link is
 * decoration over the descriptor and a missing one costs nothing.
 */
/**
 * One NEW MUSIC row, as `storage.newMusic` reads AND writes it: a WHITELIST of
 * the album fields the section renders and opens with, so neither a full
 * `Podcast` handed to `set` (a kilobyte of description, a value block) nor a
 * tampered entry on disk passes through. The album's `url` is the feed address
 * the show page loads, so it must be http(s) (`httpUrl`); a bad one is dropped
 * and the row still opens by its PI id. null for a row the section cannot place.
 */
function coerceNewMusicRow(r: unknown): NewMusicRow | null {
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const a = o.album as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object') return null;
  if (typeof a.title !== 'string' || typeof o.publisherGuid !== 'string') return null;
  if (typeof o.foundAt !== 'number' || !Number.isFinite(o.foundAt)) return null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const album: NewMusicRow['album'] = {
    id: typeof a.id === 'number' && Number.isInteger(a.id) && a.id > 0 ? a.id : 0,
    title: a.title,
  };
  const guid = str(a.podcastGuid);
  if (guid) album.podcastGuid = guid;
  const url = httpUrl(str(a.url));
  if (url) album.url = url;
  for (const f of ['author', 'image', 'artwork', 'medium'] as const) {
    const v = str(a[f]);
    if (v) album[f] = v;
  }
  if (typeof a.episodeCount === 'number' && Number.isInteger(a.episodeCount) && a.episodeCount > 0) {
    album.episodeCount = a.episodeCount;
  }
  if (!guid && !url && !album.id) return null;
  const row: NewMusicRow = { album, publisherGuid: o.publisherGuid, foundAt: o.foundAt };
  const title = str(o.publisherTitle);
  if (title) row.publisherTitle = title;
  if (typeof o.date === 'number' && Number.isFinite(o.date) && o.date > 0) row.date = o.date;
  return row;
}

/** Artists followed on this device. Read and written per ENTRY: one bad
 *  entry must not unfollow the rest. The address must be http(s) — it is the
 *  feed NEW MUSIC reads — and the key a short guid with no spaces, or the
 *  address itself (`followId`). */
const MAX_ARTIST_FOLLOWS = 500;
const artistKeyOk = (k: string) => !!k && k.length <= (k.startsWith('at:') ? 2100 : 100) && !/\s/.test(k);
function coerceArtistFollows(raw: unknown): Record<string, ArtistFollow> {
  const out: Record<string, ArtistFollow> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const v of Object.values(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_ARTIST_FOLLOWS) break;
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const feedUrl = httpUrl(typeof o.feedUrl === 'string' ? o.feedUrl : undefined);
    if (typeof o.feedGuid !== 'string' || !o.feedGuid.trim() || !feedUrl) continue;
    const feedGuid = followId({ feedGuid: o.feedGuid, feedUrl });
    if (!artistKeyOk(feedGuid)) continue;
    const f: ArtistFollow = {
      feedGuid,
      feedUrl,
      addedAt: typeof o.addedAt === 'number' && Number.isFinite(o.addedAt) ? o.addedAt : 0,
    };
    if (typeof o.title === 'string' && o.title.trim()) f.title = o.title.trim().slice(0, 300);
    out[feedGuid] = f;
  }
  return out;
}
const artistFollowsChanged = createObservable();

/** Artist names and pictures, by lowercased feed guid. Read and written per
 *  ENTRY. A picture must be http(s): it is feed-supplied. The oldest answers
 *  go first past the cap. */
const MAX_ARTIST_FACES = 500;
function coerceArtistFaces(raw: unknown): Record<string, ArtistFace> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const list: [string, ArtistFace][] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!artistKeyOk(k) || !v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    if (typeof o.at !== 'number' || !Number.isFinite(o.at)) continue;
    const f: ArtistFace = { at: o.at };
    if (typeof o.title === 'string' && o.title.trim()) f.title = o.title.trim().slice(0, 300);
    for (const s of ['image', 'cover'] as const) {
      const src = httpUrl(typeof o[s] === 'string' ? (o[s] as string) : undefined);
      if (src && src.length <= 2048) f[s] = src;
    }
    list.push([k.toLowerCase(), f]);
  }
  if (list.length > MAX_ARTIST_FACES) {
    list.sort((a, b) => b[1].at - a[1].at);
    list.length = MAX_ARTIST_FACES;
  }
  return Object.fromEntries(list);
}
const artistFacesChanged = createObservable();
/** The two NEW lists — the New tab's badge counts them (`lib/use-new-counts.ts`). Notified
 *  from the setters, so every writer is covered: a check pass, ✕, CLEAR, and the
 *  DOWNLOAD + QUEUE ALL run in `lib/new-episodes-batch.ts`. */
const newEpisodeMarksChanged = createObservable();
const newMusicChanged = createObservable();
/** `bmb:new_seen` — notified from its setter, so a tab's number goes the moment its page marks the rows seen. */
const newSeenChanged = createObservable();

/** Playlists favorited on this device until PI lists them. Read and written per ENTRY, like
 *  the artist follows: one bad entry must not drop the rest. Keyed by
 *  `feedUrlKey` of an http(s) feed address, whatever key the value arrived
 *  under, so two spellings of one feed cannot both be stored. */
const MAX_DEVICE_FAVORITES = 500;
function coerceDeviceFavorites(raw: unknown): Record<string, DeviceFavorite> {
  const out: Record<string, DeviceFavorite> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  for (const v of Object.values(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_DEVICE_FAVORITES) break;
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const feedUrl = httpUrl(typeof o.feedUrl === 'string' ? o.feedUrl : undefined);
    if (!feedUrl || feedUrl.length > 2048) continue;
    const key = feedUrlKey(feedUrl);
    if (!key) continue;
    const f: DeviceFavorite = {
      feedUrl,
      addedAt: typeof o.addedAt === 'number' && Number.isFinite(o.addedAt) ? o.addedAt : 0,
    };
    const title = text(o.title, 300);
    const author = text(o.author, 300);
    const medium = text(o.medium, 40)?.toLowerCase();
    const image = httpUrl(typeof o.image === 'string' ? o.image : undefined);
    if (title) f.title = title;
    if (author) f.author = author;
    if (medium) f.medium = medium;
    if (image && image.length <= 2048) f.image = image;
    out[key] = f;
  }
  return out;
}
const deviceFavoritesChanged = createObservable();

function coerceStoredBoost(b: StoredBoost): StoredBoost {
  if (!b || !Array.isArray(b.legs)) return b;
  if (!b.legs.some((l) => l?.boostboxUrl)) return b;
  return {
    ...b,
    legs: b.legs.map((l) =>
      l?.boostboxUrl ? { ...l, boostboxUrl: httpUrl(l.boostboxUrl) ?? undefined } : l,
    ),
  };
}
const RESUME_CAP = 200;
const PLAYED_CAP = 1000;
const PICKS_CAP = 200;
const FAILS_CAP = 20;
/** A video that was too slow, or had no sound here, is tried again after this. */
const FAIL_HOLD_MS = 24 * 60 * 60_000;
/** A longer guid or address is not kept: a feed writes it. */
const PLAY_AS_KEY_MAX = 1000;

/** The two versions of an episode that has both. */
export type PlayVersion = 'audio' | 'video';
/** Why a video gave way to the sound by itself: too slow, or no sound here (`MuteWhy` in lib/store.ts). */
export type VideoFail = 'slow' | 'kind' | 'none' | 'heard';
/** `bmb:play_as`. `at` is epoch ms. */
export interface StoredPlayAs {
  picks: Map<string, { v: PlayVersion; at: number }>;
  fails: Map<string, { why: VideoFail; at: number }>;
}

/** The entries of `raw` that pass `ok`; anything else in it is dropped, not the rest. */
function keptEntries<T>(raw: unknown, ok: (v: Record<string, unknown>) => T | null): Map<string, T> {
  const out = new Map<string, T>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const kept = v && typeof v === 'object' && Number.isFinite((v as { at?: unknown }).at) ? ok(v as Record<string, unknown>) : null;
    if (kept) out.set(k, kept);
  }
  return out;
}

const shortKeys = <T>(map: Map<string, T>) => new Map([...map].filter(([k]) => k.length <= PLAY_AS_KEY_MAX));

const newest = <T extends { at: number }>(map: Map<string, T>, cap: number) =>
  Object.fromEntries([...map].sort((a, b) => b[1].at - a[1].at).slice(0, cap));

/** Where one episode was left. `t` and `d` are seconds, `at` is epoch ms. `d`
 *  is 0 when neither the media element nor the feed gave a duration. The rules
 *  for what may be written live in lib/resume-position.ts, not here. */
export interface ResumeEntry { t: number; d: number; at: number }

function isResumeEntry(v: unknown): v is ResumeEntry {
  if (!v || typeof v !== 'object') return false;
  const { t, d, at } = v as Record<string, unknown>;
  return typeof t === 'number' && Number.isFinite(t) && t >= 0
    && typeof d === 'number' && Number.isFinite(d) && d >= 0
    && typeof at === 'number' && Number.isFinite(at);
}

const isBrowser = () => typeof window !== 'undefined';

/**
 * Values whose localStorage write did NOT land, kept for the rest of the
 * session so the control the user just touched still works.
 *
 * A swallowed write is worse than a visible failure: every setting in this file
 * is read straight back out of storage, so a UI with no local state of its own
 * (`<StreamRate>` is exactly that) renders the OLD value and the control looks
 * broken — tap it, nothing happens, no error anywhere. That is precisely how
 * "I can't turn on streaming sats on iOS Safari" presents.
 *
 * Two causes, both real and both silent: a hostile localStorage (Private
 * Browsing, "Block All Cookies", content blockers) where `setItem` throws
 * SecurityError, and a FULL one — iOS Safari's per-origin quota is the
 * tightest in the wild, and this app caches whole nostr events, so a
 * long-lived install fills it and then every write throws QuotaExceededError,
 * down to a one-byte `bmb:stream_on`. Reads keep working, so nothing else on
 * screen looks wrong.
 *
 * Lost on reload — persistence is the user's to fix, and callers surface that
 * via the `isEphemeral` accessors — but the session is honest either way.
 * Caches are deliberately NOT mirrored here: they exist to save a refetch, and
 * holding a megabyte of notes in a Map to work around storage pressure just
 * moves the problem.
 */
const memoryMirror = new Map<string, string>();

/**
 * Namespaces that may be thrown away to make room for a write that matters,
 * ordered biggest-payoff-first. Every one is a network-regenerable cache: no
 * user setting, no identity, no credential, nothing that can't be refetched.
 *
 * The two note caches come first because they hold whole nostr events (~1 KB
 * apiece, unbounded per feed surface and per socialInteract URI) and account
 * for nearly all of the bytes; the profile and by-guid caches are small but
 * numerous and cost a visible refetch, so they go last.
 */
const EVICTABLE_PREFIXES = [
  KEYS.playbackLogPrefix,
  KEYS.socialThreadPrefix,
  KEYS.feedNotesPrefix,
  // One feed read per saved show to rebuild, so after the note caches.
  KEYS.podrollRecsPrefix,
  // The largest of these, and one request per 40 followed shows to rebuild.
  KEYS.earlierPrefix,
  // One feed read per followed artist to rebuild, once.
  KEYS.artistFacesPrefix,
  KEYS.profilePrefix,
  KEYS.payeePrefix,
  KEYS.podcastMetaPrefix,
  KEYS.episodeMetaPrefix,
  // Last: one entry per account, and dropping it costs a signer decrypt.
  KEYS.favPrivatePlainPrefix,
] as const;

const isEvictableKey = (key: string) =>
  EVICTABLE_PREFIXES.some((p) => key.startsWith(`${p}:`));

function rawKeys(): string[] {
  try { return Object.keys(localStorage); } catch { return []; }
}

/** Drop one cache namespace. Returns false when it held nothing to drop. */
function evictNamespace(prefix: string): boolean {
  const doomed = rawKeys().filter((k) => k.startsWith(`${prefix}:`));
  if (doomed.length === 0) return false;
  for (const k of doomed) {
    try { localStorage.removeItem(k); } catch { /* ignore */ }
  }
  return true;
}

function writeThrough(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function safeGet(key: string): string | null {
  if (!isBrowser()) return null;
  // Mirror FIRST. It holds a value only when the write to disk failed, and a
  // quota failure does not delete the key, so disk still has the OLD value —
  // reading disk first let that stale value win and froze the control the
  // mirror exists to keep working. `safeSet` clears the mirror on every write
  // that lands and `safeRemove` clears it first, so it can never shadow newer
  // data on disk.
  const held = memoryMirror.get(key);
  if (held !== undefined) return held;
  return onDisk(key);
}

/** What a reload finds: the disk alone, without `memoryMirror`. */
function onDisk(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

/**
 * Returns whether the value actually reached disk.
 *
 * On a full store this evicts caches and retries, one namespace at a time so a
 * single failed setting doesn't wipe every cache the app has: **a cache never
 * displaces a setting, and a setting always displaces a cache.** A failing
 * write of an evictable key is therefore left to fail — dropping other caches
 * to fit one more cache is thrash, and the cost of skipping it is a refetch.
 */
function safeSet(key: string, value: string): boolean {
  const landed = safeSetOnly(key, value);
  settingWritten?.(key, staysHere);
  return landed;
}

/**
 * The synced settings of a site (lib/nostr/site-settings-run.ts, alpha only) hear of each
 * write HERE, the one place that every setter passes, so a new control cannot forget it. It
 * gets the key and reads the value back through the typed accessor. Nobody else listens, and
 * with no listener nothing happens.
 */
let settingWritten: ((key: string, stays: boolean) => void) | null = null;
export function watchSettingWrites(fn: (key: string, stays: boolean) => void): () => void {
  settingWritten = fn;
  return () => { if (settingWritten === fn) settingWritten = null; };
}
/** Writes that no person chose: what another device sent, a speed that this browser refused. */
export function quietly(write: () => void): void {
  const fn = settingWritten;
  settingWritten = null;
  try { write(); } finally { settingWritten = fn; }
}
/**
 * The settings that a boost writes by itself: the wallet that paid and the "From" name. With
 * "Don't post" (`stays`) nothing of that boost may go to Nostr, so such a write is kept and
 * starts no send. It goes out in the note of the next setting that the person changes.
 */
let staysHere = false;
export function boostWrites(stays: boolean, write: () => void): void {
  staysHere = stays;
  try { write(); } finally { staysHere = false; }
}

function safeSetOnly(key: string, value: string): boolean {
  if (!isBrowser()) return false;
  if (writeThrough(key, value)) {
    memoryMirror.delete(key);
    return true;
  }
  if (!isEvictableKey(key)) {
    for (const prefix of EVICTABLE_PREFIXES) {
      if (!evictNamespace(prefix)) continue;
      if (writeThrough(key, value)) {
        memoryMirror.delete(key);
        return true;
      }
    }
    // Storage is blocked outright, or too full for even a few bytes. Hold the
    // value for this session rather than discarding what the user just chose.
    memoryMirror.set(key, value);
  }
  return false;
}

function safeRemove(key: string) {
  // Mirror first: a removal that only cleared disk would let the in-memory
  // copy resurrect the value on the next read — a disconnected wallet or a
  // cleared override coming back to life.
  memoryMirror.delete(key);
  if (!isBrowser()) return;
  try { localStorage.removeItem(key); } catch { /* ignore */ }
  settingWritten?.(key, staysHere);
}

function safeKeys(): string[] {
  if (!isBrowser()) return [];
  // Union with the mirror, or a setting held only in memory would be invisible
  // to the key scans that count them (`showsExplicitlyOn`).
  return [...new Set([...rawKeys(), ...memoryMirror.keys()])];
}

/** True when `key`'s current value is only held in memory — i.e. its write
 *  didn't persist and a reload will lose it. Backs the soft hints that tell
 *  the user their setting won't survive, instead of letting them find out. */
const isMemoryOnly = (key: string) => memoryMirror.has(key);

// Per-identity storage keys: signed-out users share a single `:guest` bucket;
// signed-in users get one bucket per npub. Centralized so the convention
// lives in exactly one place.
/**
 * Slots per account: the new-playlist draft, one per playlist being edited
 * (`:<id>`), and one per further unpublished draft started from "+ PLAYLIST"
 * (`:new-<id>`). Signed out (`null`) the base is `:guest`.
 */
function draftKey(npub: string | null, editId?: string) {
  const base = identityKey(KEYS.playlistDraftPrefix, npub);
  return editId ? `${base}:${editId}` : base;
}

/** A stored playlist draft, or null: a bad shape reads as no draft. */
function parsePlaylistDraft(raw: string | null): PlaylistDraftCache | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    const d = v?.draft;
    if (!d || typeof d !== 'object' || !Array.isArray(d.songs)) return null;
    const songs: PlaylistSong[] = [];
    for (const s of d.songs) {
      if (typeof s?.feedGuid !== 'string' || typeof s?.itemGuid !== 'string') continue;
      songs.push(typeof s.feedUrl === 'string'
        ? { feedGuid: s.feedGuid, itemGuid: s.itemGuid, feedUrl: s.feedUrl }
        : { feedGuid: s.feedGuid, itemGuid: s.itemGuid });
    }
    const labels: Array<[string, PlaylistDraftCache['labels'][string]]> = [];
    if (v.labels && typeof v.labels === 'object') {
      for (const [k, l] of Object.entries(v.labels as Record<string, unknown>)) {
        const t = (l as { title?: unknown })?.title;
        if (typeof t !== 'string') continue;
        const o = l as { artist?: unknown; image?: unknown };
        labels.push([k, {
          title: t,
          ...(typeof o.artist === 'string' ? { artist: o.artist } : {}),
          ...(typeof o.image === 'string' ? { image: o.image } : {}),
        }]);
      }
    }
    return {
      draft: {
        title: typeof d.title === 'string' ? d.title : '',
        description: typeof d.description === 'string' ? d.description : '',
        // A draft saved before the NAME box existed has none.
        ownerName: typeof d.ownerName === 'string' ? d.ownerName : '',
        artUrl: typeof d.artUrl === 'string' ? d.artUrl : null,
        songs,
      },
      editingId: typeof v.editingId === 'string' ? v.editingId : null,
      expectedUpdatedAt: typeof v.expectedUpdatedAt === 'string' ? v.expectedUpdatedAt : null,
      // Never `labels[k] = …`: a feed may name an item `__proto__`.
      labels: Object.fromEntries(labels),
      ...(typeof v.createdAt === 'number' && Number.isFinite(v.createdAt) ? { createdAt: v.createdAt } : {}),
    };
  } catch {
    return null;
  }
}

function identityKey(prefix: string, npub: string | null | undefined) {
  return `${prefix}:${npub ?? 'guest'}`;
}

/**
 * Write the Spark "do not restore" mark and the time it was written (#736).
 * The old time goes FIRST: a mark whose time write then fails reads as one
 * written before times were kept (`markTime`), never as a new mark wearing an
 * old mark's time, which could lose to a backup it is newer than.
 */
function writeSparkMark(npub: string | null | undefined, mark: SparkDeviceMark): boolean {
  safeRemove(identityKey(KEYS.sparkMarkAtPrefix, npub));
  const ok = safeSet(identityKey(KEYS.sparkOptOutPrefix, npub), mark.out ? '1' : '0');
  if (ok && mark.at !== null) safeSet(identityKey(KEYS.sparkMarkAtPrefix, npub), String(Math.floor(mark.at)));
  return ok;
}

/** One saved IRC hold per channel; IRC channel names compare without case. */
function ircHoldKey(channel: string) {
  return `${KEYS.ircHoldPrefix}:${channel.toLowerCase()}`;
}

/**
 * Parse a stored streaming rate, or null when absent/garbage/out of range.
 *
 * A rate is always a POSITIVE number here: "off" is the separate `bmb:stream_on`
 * flag's job, never a zero in this field. That separation is what lets the
 * toggle turn streaming off without destroying the number the user typed.
 *
 * The bound and the reject-to-null are the point: this value is multiplied by
 * elapsed time and paid on a timer with no confirmation step, so a corrupt key
 * (another tab, a hand-edited devtools value, a half-written string) must
 * degrade to "off" rather than to an unbounded spend.
 */
function saneRate(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > STREAM_RATE_MAX_PER_MIN) return null;
  return Math.floor(n);
}

/** `saneRate` for the per-track amount — same corrupt-reads-as-absent rule.
 *  A real amount under `STREAM_AMOUNT_MIN_SATS` (stored before the floor) is
 *  raised to it rather than read as absent. */
function saneAmount(raw: string | null): number | null {
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > STREAM_AMOUNT_MAX_SATS) return null;
  return Math.max(STREAM_AMOUNT_MIN_SATS, Math.floor(n));
}

/** The device-wide keys that sync, by the name of their setting (lib/nostr/site-settings.ts). */
const SETTING_KEYS: Record<string, string> = {
  [KEYS.theme]: 'theme', [KEYS.playbackRate]: 'speed', [KEYS.boostDefault]: 'boost', [KEYS.boostAllDefault]: 'boostAll',
  [KEYS.zapDefault]: 'zap', [KEYS.railPref]: 'rail', [KEYS.streamRate]: 'streamRate', [KEYS.streamAmount]: 'streamAmount',
  [KEYS.streamMode]: 'streamUnit', [KEYS.shareNostr]: 'postBoosts', [KEYS.shareNostrAs]: 'postAs', [KEYS.streamName]: 'streamName',
  [KEYS.spamFold]: 'hideSpam', [KEYS.newBadgeOff]: 'newCount', [KEYS.favView]: 'favView',
};

const AMOUNT_DEFAULT_KEYS: Record<AmountDefaultKind, string> = {
  boost: KEYS.boostDefault,
  boostAll: KEYS.boostAllDefault,
  zap: KEYS.zapDefault,
};

/**
 * A stored default amount, or null. Digits only, because `set` only ever
 * writes `String(n)` of a safe integer — so `'1e3'`, `'100.5'` or `'-5'` came
 * from somewhere else, and reads as no default rather than as a guess.
 *
 * It rejects only GARBAGE. The boost minimum lives with the boost components
 * (`MIN_BOOST_SATS`), and storage must not import a component, so the reader
 * there (`readAmountDefault`) applies it.
 */
function saneDefaultSats(raw: string | null): number | null {
  if (raw === null || !/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function clampAmount(sats: number): number {
  return Math.min(STREAM_AMOUNT_MAX_SATS, Math.max(STREAM_AMOUNT_MIN_SATS, Math.floor(sats)));
}

function readMode(key: string): StreamMode | null {
  return readStreamMode(safeGet(key));
}

/** `bmb:stream_on:<show>` of a show that has a number of its own and no ON or OFF: `readOn` says
 *  null, also in a build from before it. One character, so it fits where a '1' stood on a full disk. */
const NO_SWITCH = '-';

/** Read an on/off flag: true, false, or null for "no opinion recorded". */
function readOn(key: string): boolean | null {
  const v = safeGet(key);
  if (v === '1') return true;
  if (v === '0') return false;
  return null;
}

// Generic time-bounded cache cell. `t` is the unix-ms write time; `v` is the
// payload. Reads return null when missing, unparseable, or older than ttlMs.
interface CacheCell<T> {
  t: number;
  v: T;
}

function getTimed<T>(key: string, ttlMs: number): T | null {
  const raw = safeGet(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CacheCell<T>;
    if (!parsed || typeof parsed.t !== 'number') return null;
    if (Date.now() - parsed.t > ttlMs) return null;
    return parsed.v;
  } catch {
    return null;
  }
}

/** A display cache names no payee: it can hold a block from an older build for days. */
function withoutCachedValue<T extends { value?: unknown }>(v: T | null): T | null {
  if (!v) return v;
  const copy = { ...v };
  delete copy.value;
  return copy;
}

function setTimed<T>(key: string, value: T) {
  const cell: CacheCell<T> = { t: Date.now(), v: value };
  safeSet(key, JSON.stringify(cell));
}

const PODCAST_META_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const PROFILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;      // 7 days for found profiles
const PROFILE_MISS_TTL_MS = 15 * 60 * 1000;          // 15 min for known-missing — short so PROFILE_RELAYS additions / temporary relay outages re-resolve naturally on the user's next visit

// Mute-list shape coercion lives here (rather than in lib/nostr/mutes.ts) so
// the storage layer owns every legacy-format migration. Two shapes accepted:
//   - current: MuteListState directly (object with publicPubkeys etc.)
//   - legacy:  `{ pubkeys, otherTags, updatedAt }` written before the
//              public/private split — promoted to public-only.
//
// `emptyMuteState` itself is imported from the import-free leaf rather than
// redefined: it used to be a private copy here, identical to the one in
// lib/nostr/mutes.ts, and two constructors for one persisted shape is how a
// field added on one side goes missing on the other. Importing it from
// ./nostr/mutes instead would close a storage → mutes → relays → storage cycle,
// which is why the leaf exists.
function coerceToMuteState(parsed: unknown): MuteListState {
  if (!parsed || typeof parsed !== 'object') return emptyMuteState();
  const p = parsed as Record<string, unknown>;
  const stringArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  const tagArray = (v: unknown): string[][] =>
    Array.isArray(v) ? v.filter((x): x is string[] => Array.isArray(x)) : [];
  const ts = typeof p.updatedAt === 'number' ? p.updatedAt : 0;
  // Validated against the literals rather than passed through: a persisted
  // value this build does not understand must not reach `publishMuteList`,
  // which chooses an encryption cipher from it.
  const cipher = (v: unknown): MuteCipher | undefined =>
    v === 'plaintext' || v === 'nip04' || v === 'nip44' || v === 'unknown' ? v : undefined;

  // Legacy shape: only the unscoped `pubkeys` field, no `publicPubkeys`.
  if (Array.isArray(p.pubkeys) && !Array.isArray(p.publicPubkeys)) {
    return {
      publicPubkeys: stringArray(p.pubkeys),
      publicOtherTags: tagArray(p.otherTags),
      privatePubkeys: [],
      privateOtherTags: [],
      updatedAt: ts,
    };
  }

  return {
    publicPubkeys: stringArray(p.publicPubkeys),
    publicOtherTags: tagArray(p.publicOtherTags),
    privatePubkeys: stringArray(p.privatePubkeys),
    privateOtherTags: tagArray(p.privateOtherTags),
    unreadablePrivateContent:
      typeof p.unreadablePrivateContent === 'string' ? p.unreadablePrivateContent : undefined,
    // SAME RULE, AND THIS FIELD IS THE REASON THE RULE EXISTS TWICE. Dropping it
    // here does not lose a mute — it makes every cold start on an out-of-browser
    // signer fail to recognize a private half this device already opened, park
    // it again, and tell the user it stayed shut. Which is exactly the bug the
    // field was added to fix, reintroduced by an omission rather than by a
    // change of behaviour.
    knownPrivateContent:
      typeof p.knownPrivateContent === 'string' ? p.knownPrivateContent : undefined,
    // READ THIS BACK, or the field dies on every reload. This function rebuilds
    // the state field by field, so one it does not name is dropped silently —
    // and the symptom is not a missing field, it is `publishMuteList` seeing no
    // observed cipher and rewriting a NIP-44 list as NIP-04 the next time a
    // local mute is saved (`saveMuteList`). Unreadable to the client that
    // wrote it, with nothing on screen saying so.
    privateCipher: cipher(p.privateCipher),
    updatedAt: ts,
  };
}

/**
 * Read a cached `DiscoveredNote[]` — the shape `feedNotes` and `socialThread`
 * both store — or null when absent or unreadable. Tolerates the legacy
 * `{ t, v }` wrapper, and normalizes `replies` recursively, because notes
 * cached before that field existed on the type would crash any consumer that
 * iterates `note.replies`.
 */
function readCachedNotes(fullKey: string): DiscoveredNote[] | null {
  const raw = safeGet(fullKey);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const arr: unknown = Array.isArray(parsed)
      ? parsed
      : parsed && Array.isArray(parsed.v)
        ? parsed.v
        : null;
    if (!arr) return null;
    const normalize = (n: DiscoveredNote): DiscoveredNote => ({
      ...n,
      replies: Array.isArray(n.replies) ? n.replies.map(normalize) : [],
    });
    return (arr as DiscoveredNote[]).map(normalize);
  } catch {
    return null;
  }
}

/** A `string[]` of COLLAPSED heading keys — the shape both collapse settings
 *  share. An empty set removes the key rather than storing '[]': nothing
 *  collapsed is the default. */
function collapsedKeys(key: string) {
  return {
    get: (): string[] => {
      const raw = safeGet(key);
      if (!raw) return [];
      try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.filter((k): k is string => typeof k === 'string') : [];
      } catch {
        return [];
      }
    },
    set: (v: string[]) => (v.length ? safeSet(key, JSON.stringify(v)) : safeRemove(key)),
  };
}

/**
 * Whether this build offers the streaming receipts and running totals
 * (kind:3369 / kind:33369, `docs/value-playback.md`). **PARKED by default**
 * (Chad, 2026-12-06: "I don't think that's something we need to work on now";
 * "just remove it from the UI and stuff, but definitely keep the code"; and
 * again on 2026-12-11, after a desktop signer asked him to sign a kind:3369
 * from a background tab of www: "stop the 3369/33369 events for now").
 *
 * `NEXT_PUBLIC_STREAM_RECEIPTS=1` at BUILD time brings the feature back as it
 * was: the switches on the settings page (Nostr, and Wallet and payments),
 * and the publishing behind them. Written as the literal
 * `process.env.NEXT_PUBLIC_…` so Next inlines it into the browser bundle.
 * This is the ONE switch: nothing else needs to change.
 *
 * While parked, `streamReceipts.get()` and `streamSummaries.get()` answer
 * `false`. Every publish path reads them first (the receipt and the summary
 * queue in `lib/v4v/streaming.ts`, the summary flush in
 * `lib/nostr/value-playback.ts`), so nothing is signed or published, also for a
 * listener who opted in before the park. The stored opt-ins
 * (`bmb:stream_receipts`, `bmb:stream_summaries`) are KEPT as they are; only the
 * reads ignore them (Chad, 2026-12-12: "keep the stored choices, remove the
 * clean-up"). A build that offers the feature again reads them back as stored.
 */
export const STREAM_RECEIPTS_OFFERED: boolean = process.env.NEXT_PUBLIC_STREAM_RECEIPTS === '1';

/**
 * A "name" that only memory holds (a store too full for it) gives way to whatever the disk has:
 * another tab stored that later. This tab's own "name" is the shorter text, so over a stored
 * "anonymous" it always fits. An "anonymous" in memory gives way to a "none" on the disk only,
 * and a "none" to nothing.
 */
const streamNameNow = () => {
  const held = safeGet(KEYS.streamName);
  const disk = onDisk(KEYS.streamName);
  return readStreamName(held === 'name' || disk === 'none' ? disk ?? held : held, safeGet(KEYS.shareNostr), safeGet(KEYS.shareNostrAs));
};
/** Before a boost choice changes: what streamed payments do now stays, whatever it becomes.
 *  Quietly: nobody chose a name here, and as a choice it would undo "Anonymous" of another device. */
function keepStreamName() {
  if (safeGet(KEYS.streamName) === null) quietly(() => { safeSet(KEYS.streamName, streamNameNow()); });
}

/**
 * The one way to write a boost share key.
 *
 * On a store too full for `bmb:stream_name`, a kept "Anonymous" lives in memory only, and the
 * two boost keys on disk can be all that says so after a reload. A boost choice that would undo
 * that stays in memory with it: on disk alone it would put the name back on streamed payments.
 * So does an "on" for an "Anonymous" that only memory holds (whose name is written first,
 * `setPost`): on disk alone it is "My feed". **Only those two.** Any other boost choice goes to the
 * disk as ever, or a listener on a full store who picks "Don't post" is back on "My feed" after a
 * reload.
 */
function setBoostShare(key: string, value: string): boolean {
  keepStreamName();
  const kept = streamNameNow();
  // There may be room by now. `kept` is never less private than what another tab stored.
  if (isMemoryOnly(KEYS.streamName)) quietly(() => { safeSet(KEYS.streamName, kept); });
  const reloadSays = (read: (k: string) => string | null) => readStreamName(read(KEYS.streamName), read(KEYS.shareNostr), read(KEYS.shareNostrAs));
  const bare = key === KEYS.shareNostr && value === '1' && safeGet(KEYS.shareNostrAs) === 'site' && onDisk(KEYS.shareNostrAs) !== 'site';
  if (bare || (kept !== 'name' && reloadSays(onDisk) !== 'name' && reloadSays((k) => (k === key ? value : onDisk(k))) === 'name')) {
    memoryMirror.set(key, value);
    boostShareObservable.notify();
    return false;
  }
  const landed = safeSet(key, value);
  boostShareObservable.notify();
  return landed;
}

const streamPendingKey = (id: string) => (id ? `${KEYS.streamPending}:${id}` : KEYS.streamPending);

interface SignedEvent { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string }
/** Every kept removal of this account but the one of the list that `e` belongs to, and `more`. */
function saveOwnRemovals(e: SignedEvent, more: SignedEvent[]): void {
  // A kind 5 is about its own few events: each one stays.
  const list = ({ kind, tags, id }: SignedEvent) => `${kind}:${kind === 5 ? id : tags.find((t) => t[0] === 'd')?.[1] ?? ''}`;
  const all = [...storage.ownRemovals.get(e.pubkey).filter((x) => list(x) !== list(e)), ...more];
  // Counted apart: many likes that were taken back must not push out the removal of a list.
  const left = [...all.filter((x) => x.kind !== 5).slice(-50), ...all.filter((x) => x.kind === 5).slice(-50)];
  const key = `${KEYS.ownRemovalsPrefix}:${e.pubkey}`;
  if (left.length) safeSet(key, JSON.stringify(left)); else safeRemove(key);
}

function askedGone(): string[] {
  try {
    const v: unknown = JSON.parse(safeGet(KEYS.askedGone) ?? '[]');
    return Array.isArray(v) ? v.filter((a): a is string => typeof a === 'string') : [];
  } catch { return []; }
}

const listSeenKey = (pubkey: string, kind: number, d?: string) => [KEYS.listSeenPrefix, pubkey, kind, ...(d === undefined ? [] : [d])].join(':');

/** A favorites baseline from its text, or null when there is none that can be read. The two private
 *  arrays read back as [] when absent: a baseline from before the private half existed is
 *  all-public, and "unknown" would make the first private cycle on an upgraded device treat every
 *  entry as another app's. */
function readBaseline(raw: string | null): FavoritesBaseline | null {
  if (!raw) return null;
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  try {
    const p = JSON.parse(raw);
    return {
      feeds: strings(p?.feeds), items: strings(p?.items),
      privateFeeds: strings(p?.privateFeeds), privateItems: strings(p?.privateItems), privateHere: strings(p?.privateHere),
    };
  } catch {
    return null;
  }
}

export const storage = {
  npub: {
    get: () => safeGet(KEYS.npub),
    set: (v: string) => safeSet(KEYS.npub, v),
    clear: () => safeRemove(KEYS.npub),
    /** True when a part of this sign-in did not reach disk (a full or blocked store),
     *  so the next page load does not find it. */
    isEphemeral: (): boolean => [KEYS.npub, KEYS.signer, KEYS.bunker].some(isMemoryOnly),
  },

  /** Which signer the user picked. Absent = NIP-07 extension or signed out;
   *  'amber' = Android Amber app via NIP-55 deep links;
   *  'bunker' = NIP-46 remote signer via the persisted bunker session;
   *  'local' = a key this app holds, kept in IndexedDB under a non-extractable
   *  CryptoKey (see lib/nostr/local-key-store.ts) — NOT in localStorage.
   *  Read on page load to decide which polyfill to install onto window.nostr. */
  signer: {
    get: (): SignerKind | null => {
      const v = safeGet(KEYS.signer);
      if (v === 'amber') return 'amber';
      if (v === 'bunker') return 'bunker';
      if (v === 'local') return 'local';
      return null;
    },
    set: (v: SignerKind) => safeSet(KEYS.signer, v),
    clear: () => safeRemove(KEYS.signer),
  },

  /** NIP-46 bunker session. `uri` is the original bunker:// (or the
   *  nostrconnect:// we generated, in which case parsing back to a
   *  BunkerPointer is done from the URI on reload). The hex client secret key
   *  that encrypts the DM transport with the bunker is NOT here: it is sealed
   *  in IndexedDB (`lib/nostr/bunker-keys.ts`), because with it a thief talks
   *  to the user's bunker as this app. The URI stays here, synchronous,
   *  because the restore and the link check key on it before any await.
   *
   *  `pubkey` is the user's hex pubkey the signer named when this session was
   *  made, so the restore asks the signer ONE question (`connect`) instead of
   *  two (`get_public_key` too): on Clave each one is a push the phone must
   *  answer. It is only as trusted as `uri` beside it, and the restore uses it
   *  only when it is the `bmb:npub` key (`restoreBunkerFromStorage`): a
   *  mismatch counts as none, so the restore asks. A record from before
   *  2026-12-16 has none; its first restore asks and writes it back. */
  bunker: {
    get: (): { uri: string; pubkey?: string } | null => {
      const raw = safeGet(KEYS.bunker);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.uri !== 'string') return null;
        // A malformed pubkey is no pubkey: the restore then asks the signer.
        return typeof parsed.pubkey === 'string' && /^[0-9a-f]{64}$/.test(parsed.pubkey)
          ? { uri: parsed.uri, pubkey: parsed.pubkey }
          : { uri: parsed.uri };
      } catch {
        return null;
      }
    },
    set: (v: { uri: string; pubkey?: string }) =>
      // Lower case: a signer may answer in upper case, and `get` reads lower only.
      safeSet(KEYS.bunker, JSON.stringify(v.pubkey ? { uri: v.uri, pubkey: v.pubkey.toLowerCase() } : { uri: v.uri })),
    /** The plaintext `clientSk` of a record a build before 2026-12-15 wrote,
     *  for the migration only. */
    legacyClientSk: (): string | null => {
      const raw = safeGet(KEYS.bunker);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.clientSk === 'string' ? parsed.clientSk : null;
      } catch {
        return null;
      }
    },
    clear: () => safeRemove(KEYS.bunker),
  },

  /** The sign-in that this app ended by itself (`KEYS.sessionEnded`). */
  sessionEnded: {
    get: (): EndedSession | null => {
      const raw = safeGet(KEYS.sessionEnded);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw);
        if (!v || typeof v.npub !== 'string' || typeof v.name !== 'string') return null;
        if (v.via !== 'bunker' && v.via !== 'local' && v.via !== 'ext') return null;
        return { npub: v.npub, name: v.name, via: v.via };
      } catch {
        return null;
      }
    },
    set: (v: EndedSession) => safeSet(KEYS.sessionEnded, JSON.stringify({ npub: v.npub, name: v.name, via: v.via, at: Date.now() })),
    clear: () => safeRemove(KEYS.sessionEnded),
  },

  /**
   * The `nostrconnect://` pairing currently being waited on.
   *
   * WHY THIS IS ON DISK AND `nostrconnectMemo` IS NOT ENOUGH. Reported from an
   * iPhone: Clave listed BoostMeBitch as a connected client with Full
   * permission while the page still showed "Sign in". The pairing had
   * succeeded — on Clave's side only. Handing the URI to the app navigated the
   * tab (a scripted click on a Universal Link lands on the web page
   * rather than opening the app), so by the time the user came back the page
   * had reloaded: module state gone, subscription gone, and the ack delivered
   * to nobody. kind:24133 is ephemeral, so nothing can replay it. (The tab
   * navigated because a Universal Link only reaches the app from a real tap on
   * a real anchor, and the launcher fires a scripted click — see
   * lib/nostr/clave.ts.)
   *
   * Persisting the pairing does not recover that ack. What it recovers is the
   * ABILITY TO ASK AGAIN: the same client secret key means Clave recognises an
   * already-approved client and re-acks without a second approval, so "Send the
   * request to Clave again" works after a reload instead of minting a stranger.
   *
   * `clientSk` is the ephemeral CLIENT identity for one NIP-46 transport, never
   * the user's key — the same value `bmb:bunker` already persists, and for the
   * same reason. It is cleared on a successful sign-in of any kind and on
   * sign-out, PARKED (kept, flagged) when the sheet closes — see
   * `clearPendingBunkerAttempts` — and ignored once older than its TTL.
   */
  ncPending: {
    // `parked`: the user CLOSED the sign-in sheet on this pairing. The key is
    // kept for the next try (the signer may already hold a row for it), but a
    // parked pairing is not one to land the sheet on — `hasPendingNostrConnect`.
    //
    // The client key is NOT in this record: it is sealed (`nc-sk`,
    // lib/nostr/bunker-keys.ts). `legacyClientSk` reads one a build before
    // 2026-12-15 wrote, for the migration only.
    get: (): { uri: string; ts: number; parked?: true } | null => {
      const raw = safeGet(KEYS.ncPending);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.uri !== 'string') return null;
        if (typeof parsed.ts !== 'number' || !Number.isFinite(parsed.ts)) return null;
        if (!parsed.uri.startsWith('nostrconnect://')) return null;
        const v: { uri: string; ts: number; parked?: true } = { uri: parsed.uri, ts: parsed.ts };
        if (parsed.parked === true) v.parked = true;
        return v;
      } catch {
        return null;
      }
    },
    set: (v: { uri: string; ts: number; parked?: true }) => {
      const out: { uri: string; ts: number; parked?: true } = { uri: v.uri, ts: v.ts };
      if (v.parked) out.parked = true;
      return safeSet(KEYS.ncPending, JSON.stringify(out));
    },
    legacyClientSk: (): string | null => {
      const raw = safeGet(KEYS.ncPending);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.clientSk === 'string' ? parsed.clientSk : null;
      } catch {
        return null;
      }
    },
    clear: () => safeRemove(KEYS.ncPending),
  },

  /**
   * The NWC connection string IN PLAINTEXT, where builds before 2026-12-15
   * kept it. Read once per load to migrate it into the sealed `bmb-keys`
   * record (lib/v4v/nwc-state.ts), then deleted. There is no `set`: nothing may
   * write the string here again. The string lives in IndexedDB now, and
   * `nwcId` below is what synchronous code reads.
   */
  nwcLegacyUri: {
    get: () => safeGet(KEYS.nwcUri),
    clear: () => safeRemove(KEYS.nwcUri),
  },

  /**
   * SHA-256 (hex) of the connected NWC string: present exactly while a wallet
   * is connected. Synchronous and shared by every tab, so `hasNwc()` answers on
   * the first render after a reload and a Disconnect in one tab reaches the
   * others at once — neither of which an IndexedDB read can do. A hash of a
   * string with a 256-bit secret in it gives that secret away to nobody.
   */
  nwcId: {
    get: () => safeGet(KEYS.nwcId),
    set: (v: string) => safeSet(KEYS.nwcId, v),
    clear: () => safeRemove(KEYS.nwcId),
    /** True when the localStorage write failed and the id is held in memory. */
    isEphemeral: () => isMemoryOnly(KEYS.nwcId),
    /** The storage key, for a `storage` event listener in another tab. */
    key: KEYS.nwcId,
    legacyKey: KEYS.nwcUri,
  },

  /**
   * The connected wallet's NIP-47 method list, captured at connect time so it
   * survives a reload. Stored WITH the URI it was fetched for: a wallet swap
   * changes the URI, the recorded one no longer matches, and the stale
   * capability is ignored rather than misreported for the new wallet.
   *
   * Read by `nwcGetMethods()`, which is what decides whether a boost to a
   * lightning address may take the keysend path — without persistence that
   * decision would cost a get_info round trip mid-payment on every reload.
   */
  nwcMethods: {
    get: (): { id: string; methods: string[] } | null => {
      const raw = safeGet(KEYS.nwcMethods);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw);
        if (typeof v?.id !== 'string' || !Array.isArray(v?.methods)) return null;
        return { id: v.id, methods: v.methods.filter((m: unknown) => typeof m === 'string') };
      } catch {
        return null;
      }
    },
    set: (v: { id: string; methods: string[] }) =>
      safeSet(KEYS.nwcMethods, JSON.stringify({ id: v.id, methods: v.methods })),
    /** A record in the pre-2026-12-15 shape `{ uri, methods }`, which carried
     *  a second plaintext copy of the connection string. For the migration
     *  only (lib/v4v/nwc-state.ts), which rewrites it keyed by the id. */
    legacy: (): { uri: string; methods: string[] } | null => {
      const raw = safeGet(KEYS.nwcMethods);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw);
        if (typeof v?.uri !== 'string' || !Array.isArray(v?.methods)) return null;
        return { uri: v.uri, methods: v.methods.filter((m: unknown) => typeof m === 'string') };
      } catch {
        return null;
      }
    },
    clear: () => safeRemove(KEYS.nwcMethods),
  },

  /**
   * User's preferred boost rail. Set when they pick a rail in the boost
   * modal's picker so the next boost defaults to the same wallet. Falls
   * back to `pickRail()` priority (NWC > Spark > WebLN) when unset or
   * when the preferred rail is not connected — for `webln`, not ENABLED in
   * this page load, which a reload resets (`railWhenUnnamed`, lib/util.ts).
   */
  railPref: {
    get: (): RailPref | null => {
      const v = safeGet(KEYS.railPref);
      if (v === 'nwc' || v === 'spark' || v === 'webln') return v;
      return null;
    },
    set: (v: RailPref) => { safeSet(KEYS.railPref, v); railPrefObservable.notify(); },
    clear: () => { safeRemove(KEYS.railPref); railPrefObservable.notify(); },
  },

  /**
   * The person's WebLN pick on this device (`bmb:webln_picked`). Only
   * lib/v4v/webln.ts reads and writes it, and it notifies WebLN's own
   * subscribers, so this accessor notifies nobody.
   *   'balance' — picked; the balance may be read once WebLN is enabled.
   *   'quiet'   — picked; the extension refused a balance read, so no read
   *               until the next pick press.
   *   null      — never picked (or disconnected): the extension is no wallet.
   */
  weblnPick: {
    get: (): 'balance' | 'quiet' | null => {
      const v = safeGet(KEYS.weblnPick);
      return v === 'balance' || v === 'quiet' ? v : null;
    },
    set: (v: 'balance' | 'quiet') => { safeSet(KEYS.weblnPick, v); },
    clear: () => { safeRemove(KEYS.weblnPick); },
  },

  /**
   * Has this account explicitly opened its private list halves on this device?
   *
   * Set only from a control the user pressed. It is consent, not a cache, so it
   * is recorded per npub and never inferred from anything the app did on its
   * own.
   *
   * What it may widen is deliberately narrow. `unattendedDecryptOk()` refuses an
   * out-of-browser signer a decrypt on page load because Amber renders the
   * PLAINTEXT on its approval sheet — measured putting twelve BIP-39 words
   * full-screen at launch. That measurement was about the WALLET MNEMONIC. The
   * same predicate also gates the favorites and mutes halves, whose plaintext is
   * a list of podcast ids and muted pubkeys, and there the per-load cost is paid
   * by every Amber user on every cold start for a decrypt they then approve by
   * hand anyway.
   *
   * So this flag covers those two lists and NOTHING else. The mnemonic keeps the
   * unconditional gate; see `listDecryptOnLoadOk` in lib/nostr/signer.ts, which
   * is the only reader.
   *
   * THREE states since 2026-12-06, because "never chosen" stopped meaning
   * "off". Chad: decrypt both lists on load for a NIP-46 bunker with no press,
   * "because I guess the user could set permissions in their signer for this".
   * So absent now lets the signer kind decide (`chosen` answers `null`), and
   * the switch turned off must write an explicit `'0'` — removing the key,
   * as it did, would turn the default straight back on for a bunker.
   */
  listUnlock: {
    /** Pressed ON (`'1'`). */
    get: (npub: string | null | undefined): boolean =>
      safeGet(identityKey(KEYS.listUnlockPrefix, npub)) === '1',
    /** The user's choice, or `null` when they never made one. The gate's read. */
    chosen: (npub: string | null | undefined): boolean | null => {
      const v = safeGet(identityKey(KEYS.listUnlockPrefix, npub));
      return v === '1' ? true : v === '0' ? false : null;
    },
    set: (npub: string | null | undefined, on: boolean): boolean => {
      const landed = safeSet(identityKey(KEYS.listUnlockPrefix, npub), on ? '1' : '0');
      nostrSettingsObservable.notify();
      return landed;
    },
    /** Back to "never chosen": the signer kind decides again. */
    clear: (npub: string | null | undefined): void => {
      safeRemove(identityKey(KEYS.listUnlockPrefix, npub));
      nostrSettingsObservable.notify();
    },
  },

  /**
   * The plaintext of this account's PRIVATE favorites half, as this device last
   * decrypted it (`readPrivateHalf`) or encrypted it (`syncFavorites`).
   *
   * `get` answers only for a `content` byte-identical to the one stored, so the
   * answer is exactly what a decrypt of that ciphertext under this key returns —
   * the same bytes, without a signer request. A list another app changed has a
   * new `content` and is decrypted as before. It is the favorites twin of the
   * mute list's `knownPrivateContent`, kept apart because the favorites cache
   * holds no copy of the private TAGS in wire order, which the merge needs.
   *
   * The caller still runs the plaintext through `decodePrivateFavorites`, so a
   * damaged entry reads as a miss, never as an empty half.
   */
  favPrivatePlain: {
    get: (npub: string | null | undefined, content: string): string | null => {
      if (!content) return null;
      const raw = safeGet(identityKey(KEYS.favPrivatePlainPrefix, npub));
      if (!raw) return null;
      try {
        const v = JSON.parse(raw) as { content?: unknown; plaintext?: unknown };
        return v && v.content === content && typeof v.plaintext === 'string' ? v.plaintext : null;
      } catch {
        return null;
      }
    },
    set: (npub: string | null | undefined, content: string, plaintext: string): boolean =>
      !!content && safeSet(identityKey(KEYS.favPrivatePlainPrefix, npub), JSON.stringify({ content, plaintext })),
  },

  /**
   * "This account turned Spark off" — **per-npub**, `:guest` when signed out.
   *
   * This was a single global key, which conflated device with identity: the
   * flag answers a per-account question ("does THIS user want Spark?") but was
   * stored once per browser. Two ways that bit:
   *   - a Google signup for a brand-new key was suppressed by an opt-out some
   *     other identity had made, leaving new users with no wallet at all;
   *   - clearing it on that new account's behalf resurrected Spark for the
   *     identity that had deliberately turned it off.
   *
   * The legacy global value is deliberately NOT read, and `get` says why: it
   * recorded that some identity once turned Spark off, and inheriting it cost
   * a real user their wallet.
   */
  sparkOptOut: {
    get: (npub: string | null | undefined): boolean => {
      // Tri-state on purpose: '1' = opted out, '0' = explicitly opted IN,
      // absent = no opinion yet.
      //
      // The pre-per-npub GLOBAL `bmb:spark:opted_out` is deliberately NOT read
      // here any more. Inheriting it looked conservative and was the opposite:
      // it recorded that *some* identity on this origin once turned Spark off,
      // under code that couldn't tell identities apart — so applying it to
      // every future npub reproduced the exact device-vs-identity conflation
      // the per-npub split exists to end.
      //
      // It cost a real user their wallet. A production origin still carried a
      // stale global '1' from the old code; a returning Google account had no
      // scoped entry, inherited the '1', and deriveSparkFromLocalKey refused to
      // bring the wallet up — silently, with no way for them to know why.
      //
      // The two failure directions are not symmetric, and that's the whole
      // argument. Wrongly restoring a wallet is visible and self-correcting:
      // the user disconnects, which writes a proper per-npub '1'. Wrongly
      // withholding one is invisible and permanent. This flag only suppresses
      // an auto-restore — it guards no funds and no privacy — so the mild,
      // recoverable direction is the right one to fail in.
      const scoped = safeGet(identityKey(KEYS.sparkOptOutPrefix, npub));
      return scoped === '1';
    },
    /**
     * The mark with the time it was written (#736): the sign-in compares it
     * with the backup's `["status","retired"]` tag, and the newer word wins
     * (`sparkSignInVerdict`). Null = no opinion recorded.
     */
    mark: (npub: string | null | undefined): SparkDeviceMark | null =>
      parseSparkMark(
        safeGet(identityKey(KEYS.sparkOptOutPrefix, npub)),
        safeGet(identityKey(KEYS.sparkMarkAtPrefix, npub)),
      ),
    set: (npub: string | null | undefined) => writeSparkMark(npub, { out: true, at: Date.now() }),
    /** Records an explicit "this account wants Spark" — see the tri-state note. */
    clear: (npub: string | null | undefined) => writeSparkMark(npub, { out: false, at: Date.now() }),
    /** Record the BACKUP's word as this device's, at the backup's own time. */
    adopt: (npub: string | null | undefined, mark: SparkDeviceMark) => writeSparkMark(npub, mark),
  },

  /**
   * Which Spark backup this device's wallet came from or wrote (#736): its
   * event id and the SHA-256 of its content, never the content. A disconnect
   * tags the backup retired only when the backup on the relays is this one
   * (`sparkRestampVerdict`), so a wallet the user replaced on another device or
   * in OnlyBoosts since is never retired from here.
   */
  sparkBackup: {
    get: (npub: string | null | undefined): SparkBackupRecord | null =>
      parseSparkBackupRecord(safeGet(identityKey(KEYS.sparkBackupPrefix, npub))),
    // Both notify: "this wallet has no backup" is on screen in up to three places.
    set: (npub: string | null | undefined, rec: SparkBackupRecord) => {
      const kept = safeSet(identityKey(KEYS.sparkBackupPrefix, npub), formatSparkBackupRecord(rec));
      nostrSettingsObservable.notify();
      return kept;
    },
    clear: (npub: string | null | undefined) => {
      safeRemove(identityKey(KEYS.sparkBackupPrefix, npub));
      nostrSettingsObservable.notify();
    },
  },

  /** Per-npub opt-in flag: '1' when the user wants their NWC connection
   *  string encrypted and backed up to Nostr (kind:30078). Absent = off
   *  (the default — an NWC URI is a spending credential). */
  nwcBackup: {
    /** The opt-in flag. True for BOTH value shapes — see `written` below. */
    get: (npub: string | null | undefined) =>
      !!safeGet(identityKey(KEYS.nwcBackupPrefix, npub)),
    /**
     * WHICH backup event this device wrote or restored from, or null when it
     * does not know.
     *
     * The flag alone said "this device once backed up a connection", and one
     * account on two devices is two writers at one coordinate: each device's
     * box stays checked while only the LAST publish is on the relays. Knowing
     * the event lets the card say whether the backup is still this device's
     * connection by reading the event's id — no decrypt, so no signer prompt —
     * and lets Disconnect leave another device's backup alone.
     *
     * Stored as `<id>@<created_at>`. `'1'` is the shape written before this,
     * and still by the same-tab session restore, which never saw an event; it
     * reads as null here and as true in `get`, so no existing flag is lost.
     */
    written: (npub: string | null | undefined): { id: string; createdAt: number } | null => {
      const m = /^([0-9a-f]{64})@(\d+)$/.exec(safeGet(identityKey(KEYS.nwcBackupPrefix, npub)) ?? '');
      return m ? { id: m[1], createdAt: Number(m[2]) } : null;
    },
    set: (npub: string | null | undefined, event?: { id: string; created_at: number }) =>
      safeSet(
        identityKey(KEYS.nwcBackupPrefix, npub),
        event && /^[0-9a-f]{64}$/.test(event.id) ? `${event.id}@${event.created_at}` : '1',
      ),
    clear: (npub: string | null | undefined) =>
      safeRemove(identityKey(KEYS.nwcBackupPrefix, npub)),
  },

  /**
   * A Disconnect that could not remove the account's NWC backup from Nostr
   * (no signer yet, or the delete failed). Disconnect now ALWAYS clears this
   * device's copy (security review 2026-12-15, L1: a user who wants the
   * credential off a device must be able to remove it), so this mark is what
   * keeps the backup from bringing the connection straight back: every
   * automatic restore skips an account that owes the delete, and the connect
   * form offers the delete again. Cleared when it lands, or when the user
   * restores the backup by hand.
   */
  nwcBackupOwed: {
    get: (npub: string | null | undefined) => safeGet(identityKey(KEYS.nwcBackupOwedPrefix, npub)) === '1',
    set: (npub: string | null | undefined) => safeSet(identityKey(KEYS.nwcBackupOwedPrefix, npub), '1'),
    clear: (npub: string | null | undefined) => safeRemove(identityKey(KEYS.nwcBackupOwedPrefix, npub)),
  },

  /**
   * Per-npub last-known-good follow set (hex pubkeys) and the `created_at` of its
   * event — a nuke-guard signal for kind:3, NOT used for rendering. Written only
   * from a REAL kind:3 (never a possibly-false-empty fetch), so a value here that
   * contradicts a live empty or OLDER read is strong evidence that the relay with
   * the real list did not answer; setFollow then refuses to publish over it.
   */
  follows: {
    get: (npub: string | null | undefined): { at: number; hexes: string[] } | null => {
      const raw = safeGet(identityKey(KEYS.followsPrefix, npub));
      if (!raw) return null;
      try {
        const v = JSON.parse(raw);
        if (Array.isArray(v)) return { at: 0, hexes: v }; // saved before 2026-12-25, with no date
        return Array.isArray(v?.hexes) && Number.isFinite(v.at) ? v : null;
      } catch { return null; }
    },
    set: (npub: string | null | undefined, v: { at: number; hexes: string[] }) =>
      safeSet(identityKey(KEYS.followsPrefix, npub), JSON.stringify(v)),
    clear: (npub: string | null | undefined) =>
      safeRemove(identityKey(KEYS.followsPrefix, npub)),
  },

  /**
   * That account's NIP-65 kind:10002 WRITE relays, from the last load that
   * resolved them.
   *
   * This is a routing hint, not content, and it exists because the read and the
   * write of every shared list must target the SAME relay set. `loadProfile`
   * fetches kind:10002 in parallel with the favorites and mute-list hydrations,
   * so on a cold load those two ran against `DEFAULT_RELAYS` alone while every
   * publish went to `resolvePublishRelays` — the user's write relays UNIONED
   * with the defaults. A read narrower than its write is how you overwrite data
   * you never saw, and on a device with no local cache it renders as the list
   * simply not being there. Caching the set is what lets the next load start
   * wide instead of paying a second relay round trip for it.
   *
   * Deliberately absent from `EVICTABLE_PREFIXES`. It is a few hundred bytes,
   * and the cost of dropping it is not a refetch — it is one cold load reading
   * the narrow set again. Same reasoning as `favBaselinePrefix` and
   * `followsPrefix`, which are also small, also regenerable in principle, and
   * also load-bearing for a write decision.
   *
   * Never written from an empty result: "this account has no kind:10002" and
   * "nothing answered" are the same `null` out of `fetchRelayList`, and
   * adopting the second would wipe a good hint on one bad query.
   */
  writeRelays: {
    get: (npub: string | null | undefined): string[] => {
      const raw = safeGet(identityKey(KEYS.writeRelaysPrefix, npub));
      if (!raw) return [];
      try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? (arr as string[]).filter((r) => typeof r === 'string') : [];
      } catch { return []; }
    },
    /** No-op for an empty list — see the note above. */
    set: (npub: string | null | undefined, relays: string[]) => {
      if (!relays.length) return false;
      return safeSet(identityKey(KEYS.writeRelaysPrefix, npub), JSON.stringify(relays));
    },
    clear: (npub: string | null | undefined) =>
      safeRemove(identityKey(KEYS.writeRelaysPrefix, npub)),
  },

  /**
   * Which way round one show's episode list runs.
   *
   * PER SHOW, keyed by `showStorageKey(podcast)` — the same key the per-show
   * streaming override uses. The reason to read a feed oldest-first belongs to
   * the show, not the person: a serialized drama or a course wants it and a
   * daily news show does not, so one global flip would be wrong for most of a
   * library the moment it is right for one show.
   *
   * **Absent means newest-first, and flipping back REMOVES the key** rather
   * than writing `'newest'`, so there is exactly one sentinel for the default —
   * the `theme` idiom below. That also keeps the cost of the per-show scheme
   * honest: keys only accumulate for shows somebody deliberately reversed.
   * Nothing prunes them, which is accepted here for the reason `bmb:stream_*`
   * accepts it — a few bytes each, and losing one silently would change what a
   * list says.
   *
   * A SETTING, not a cache: it is not in `EVICTABLE_PREFIXES`, so a full store
   * evicts note blobs before it touches this.
   */
  episodeOrder: {
    getShow: (showKey: string): 'oldest' | null =>
      (showKey && safeGet(`${KEYS.epOrder}:${showKey}`) === 'oldest' ? 'oldest' : null),
    setShow: (showKey: string, oldestFirst: boolean) => {
      if (!showKey) return;
      const key = `${KEYS.epOrder}:${showKey}`;
      if (oldestFirst) safeSet(key, 'oldest');
      else safeRemove(key);
    },
  },

  /**
   * The player's volume, 0..1. Absent = 1 (full), and full removes the key, so
   * there is one sentinel for "default". Stored in 0.05 steps: the slider's own
   * step, so a dragged value and a stored value cannot drift apart. Anything
   * unreadable plays at full volume — a corrupt value must never leave the
   * player silent with nothing on screen saying why. **0 is never stored**: the
   * slider's 0 is MUTE, which keeps the last volume, so the floor here is 0.05.
   * Not read at all on iOS, where `volume` is read-only and the slider is not
   * shown.
   */
  volume: {
    get: (): number => {
      const raw = safeGet(KEYS.volume);
      if (raw === null) return 1;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 && n < 1 ? Math.max(0.05, Math.round(n * 20) / 20) : 1;
    },
    set: (v: number) => {
      const n = Number.isFinite(v) && v > 0 ? Math.max(0.05, Math.round(Math.min(1, v) * 20) / 20) : 1;
      if (n >= 1) safeRemove(KEYS.volume);
      else safeSet(KEYS.volume, String(n));
    },
  },

  /**
   * Player speed. Absent = 1×, and setting 1× removes the key so there is one
   * sentinel for "default". Read against the `PLAYBACK_RATES` allowlist, so
   * anything else — corrupt, hand-edited, or from a build with a different
   * list — plays at normal speed. A SETTING, not a cache: not evictable.
   */
  playbackRate: {
    get: (): number => {
      const n = Number(safeGet(KEYS.playbackRate));
      return (PLAYBACK_RATES as readonly number[]).includes(n) ? n : 1;
    },
    set: (rate: number) => {
      if (rate === 1 || !(PLAYBACK_RATES as readonly number[]).includes(rate)) safeRemove(KEYS.playbackRate);
      else safeSet(KEYS.playbackRate, String(rate));
    },
    /**
     * One podcast's own speed, keyed by `speedShowKey`. `null` = no entry, so
     * the show plays at the global speed. Unlike the global key, 1× IS
     * written: a show at 1× under a global 2× is a choice, not the default.
     * Read against the same allowlist; anything else is `null`.
     */
    getShow: (showKey: string): number | null => {
      if (!showKey) return null;
      const raw = safeGet(`${KEYS.playbackRate}:${showKey}`);
      const n = Number(raw);
      return raw !== null && (PLAYBACK_RATES as readonly number[]).includes(n) ? n : null;
    },
    setShow: (showKey: string, rate: number) => {
      if (!showKey) return;
      const key = `${KEYS.playbackRate}:${showKey}`;
      if ((PLAYBACK_RATES as readonly number[]).includes(rate)) safeSet(key, String(rate));
      else safeRemove(key);
    },
    /** Remove one show's entry, so it plays at the global speed again. */
    clearShow: (showKey: string) => {
      if (showKey) safeRemove(`${KEYS.playbackRate}:${showKey}`);
    },
  },

  /** Per-device theme preference. Absent = dark (the app default). Only
   *  'light' is ever written; flipping back to dark removes the key so
   *  there's a single sentinel state for "default". */
  theme: {
    get: (): ThemeMode => (safeGet(KEYS.theme) === 'light' ? 'light' : 'dark'),
    set: (v: ThemeMode) => {
      if (v === 'light') safeSet(KEYS.theme, 'light');
      else safeRemove(KEYS.theme);
    },
  },

  /**
   * Last-known wallet balance + the rail it came from, per npub. Used by
   * the header chip + boost-modal balance to paint a number instantly on
   * page load while the underlying SDK reconnects (Breez Spark's WASM load
   * + connect + sync can take 5-10 s; NWC's first RPC has its own latency).
   * The cached value is replaced as soon as a fresh fetch lands.
   *
   * `balance` is the SPENDABLE number, which on NWC is capped by the
   * connection's budget — `limited` records that it was, so the cached paint
   * carries the same caveat the live read does.
   */
  walletBalance: {
    get: (npub: string | null | undefined): CachedWalletBalance | null => {
      const raw = safeGet(identityKey(KEYS.walletBalancePrefix, npub));
      if (!raw) return null;
      try {
        const p = JSON.parse(raw);
        if (
          (p?.rail === 'nwc' || p?.rail === 'spark' || p?.rail === 'webln')
          && typeof p?.balance === 'number' && Number.isFinite(p.balance)
          && typeof p?.ts === 'number'
        ) {
          return { ...p, limited: p?.limited === true } as CachedWalletBalance;
        }
        return null;
      } catch { return null; }
    },
    set: (
      npub: string | null | undefined,
      rail: RailPref,
      balance: number,
      limited = false,
    ) => {
      safeSet(
        identityKey(KEYS.walletBalancePrefix, npub),
        JSON.stringify({ rail, balance, ts: Date.now(), limited }),
      );
    },
    clear: (npub: string | null | undefined) =>
      safeRemove(identityKey(KEYS.walletBalancePrefix, npub)),
  },

  /**
   * Which <FeedSection> headings the user has collapsed.
   *
   * COLLAPSED keys are stored, never expanded ones — the same rule, and the
   * same reason, as `favCollapsed` below: a section this device has never seen
   * must default to VISIBLE. Storing expanded keys would fold away every
   * section added later, behind a heading the user never touched.
   *
   * Keys are caller-chosen and namespaced by surface ('npub:sent',
   * 'npub:recv'), so two surfaces adding a "received" section don't collapse
   * each other's. Stale keys are harmless and left alone.
   */
  sectionCollapsed: collapsedKeys(KEYS.sectionCollapsed),

  /**
   * Which favorites group headings the user has collapsed.
   *
   * COLLAPSED keys are stored, never expanded ones, and the distinction is
   * load-bearing: the medium vocabulary is open (see `groupByMedium`), so a
   * medium this device has never grouped by must default to VISIBLE. Storing
   * expanded keys would hide every future group behind a heading the user
   * never touched, and hiding a favorite is the one failure this control must
   * not have.
   *
   * Keys are namespaced by list — 'show:<medium>' and 'ep:<medium>' — because
   * both lists group by medium and 'music' appears in each. One shared key
   * would collapse a user's albums the moment they collapsed their tracks.
   *
   * Stale keys (a medium the user no longer has anything under) are harmless
   * and left alone: the set is bounded by the medium vocabulary, and pruning
   * on write would mean a device that momentarily resolved nothing — a PI
   * outage, mid-hydration — silently forgetting the user's choice.
   */
  favCollapsed: collapsedKeys(KEYS.favCollapsed),

  /**
   * How the user last left the `/favorites` controls: medium tab, sort order,
   * and which half of the library is on screen.
   *
   * One key rather than three, because the three are read together on every
   * render of that page and written together by one handler — three keys would
   * be three `safeSet` calls that can independently fail on a full store,
   * leaving a control row in a state the user never chose.
   *
   * **Every field falls back on its own.** A value from a newer build (a tab
   * naming a medium this build doesn't render, a sort we dropped) must not
   * take the other two down with it, so each is validated separately and a bad
   * one resolves to the default rather than discarding the object. The tab is
   * deliberately NOT validated against the medium vocabulary here — that
   * vocabulary is open and lives in `groupByMedium`; the page falls through to
   * `all` when the tab names a medium the user no longer has anything under.
   *
   * A device view setting, not per-npub, and not evictable — a cache may never
   * displace a setting.
   */
  favView: {
    get: (): FavView => {
      const raw = safeGet(KEYS.favView);
      if (!raw) return { ...DEFAULT_FAV_VIEW };
      try {
        const v = JSON.parse(raw);
        return {
          tab: typeof v?.tab === 'string' ? v.tab : DEFAULT_FAV_VIEW.tab,
          sort: v?.sort === 'az' || v?.sort === 'recent' ? v.sort : DEFAULT_FAV_VIEW.sort,
          split:
            v?.split === 'feeds' || v?.split === 'items' || v?.split === 'all'
              ? v.split
              : DEFAULT_FAV_VIEW.split,
        };
      } catch {
        return { ...DEFAULT_FAV_VIEW };
      }
    },
    set: (v: FavView) => safeSet(KEYS.favView, JSON.stringify(v)),
  },

  /**
   * The community-playlist maker's saved draft, per npub (`null`: the signed-out
   * `:guest` slot): what the page restores on a reload, so ten songs picked one at
   * a time are not lost to a refresh or a signer round trip. `labels` is keyed by `itemGuid` and lets the rows repaint
   * their titles with no fetch. A user's unsent work, so never evicted.
   * The read keeps only what the page can use: a bad shape reads as no draft.
   */
  playlistDraft: {
    get: (npub: string | null, editId?: string): PlaylistDraftCache | null =>
      parsePlaylistDraft(safeGet(draftKey(npub, editId))),
    /**
     * Every draft slot this identity holds, newest first: the default slot, each
     * `new-<id>` draft and each published playlist's unsaved edit. The ONE place
     * the prefix is enumerated. A slot that does not parse is left out.
     */
    list: (npub: string | null): Array<{ slot: PlaylistDraftSlot; cache: PlaylistDraftCache }> => {
      const base = draftKey(npub);
      const out: Array<{ slot: PlaylistDraftSlot; cache: PlaylistDraftCache }> = [];
      for (const k of safeKeys()) {
        let slot: string;
        if (k === base) slot = 'default';
        else if (k.startsWith(base + ':')) slot = k.slice(base.length + 1);
        else continue;
        // One level only: `:<npub>:<id>`, never a longer key that shares the prefix.
        if (!slot || slot.includes(':')) continue;
        const cache = parsePlaylistDraft(safeGet(k));
        if (cache) out.push({ slot, cache });
      }
      return out.sort((a, b) => (b.cache.createdAt ?? 0) - (a.cache.createdAt ?? 0));
    },
    /** Returns whether the value reached DISK. Notifies `watch`. */
    set: (npub: string | null, v: PlaylistDraftCache, editId?: string): boolean => {
      const ok = safeSet(draftKey(npub, editId), JSON.stringify(v));
      playlistDraftChanged.notify();
      return ok;
    },
    /**
     * `set` for an ADD from outside the maker ("+ PLAYLIST"): it reaches DISK or changes
     * nothing. A refused `set` stays readable in memory and notifies, which is right for
     * the maker's own form and wrong here: the maker open on this slot took the songs in
     * while the sheet said "Not saved". Notifies `watch` only when it landed.
     */
    setOrKeep: (npub: string | null, v: PlaylistDraftCache, editId?: string): boolean => {
      const key = draftKey(npub, editId);
      const held = memoryMirror.get(key);
      const ok = safeSet(key, JSON.stringify(v));
      if (ok) playlistDraftChanged.notify();
      else if (held === undefined) memoryMirror.delete(key);
      else memoryMirror.set(key, held);
      return ok;
    },
    /** A REMOVAL, for `listenQueue.clear`'s reason. Notifies `watch`. */
    clear: (npub: string | null, editId?: string) => {
      safeRemove(draftKey(npub, editId));
      playlistDraftChanged.notify();
    },
    /**
     * Run `fn` when ONE slot may have changed, whoever wrote it: this tab (any
     * `set`/`clear` here; `fn` re-reads its slot) or another tab (the `storage`
     * event, which never fires in the writer). Both, because the player's
     * "+ PLAYLIST" sheet writes into the slot the maker may have open in the SAME
     * document, where no `storage` event fires — and the maker, which writes its
     * whole draft on every change, lost that song at its next edit (PR #673).
     */
    watch: (npub: string | null, editId: string | undefined, fn: () => void): (() => void) => {
      if (typeof window === 'undefined') return () => {};
      const key = draftKey(npub, editId);
      const off = playlistDraftChanged.subscribe(fn);
      const onStorage = (e: StorageEvent) => { if (e.key === key || e.key === null) fn(); };
      window.addEventListener('storage', onStorage);
      return () => { off(); window.removeEventListener('storage', onStorage); };
    },
  },

  /** User's publish-relay override (manual, rare). null = no override set. */
  relays: {
    get: (): string[] | null => {
      const raw = safeGet(KEYS.relays);
      if (!raw) return null;
      try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) && arr.length ? arr : null;
      } catch {
        return null;
      }
    },
    set: (v: string[]) => safeSet(KEYS.relays, JSON.stringify(v)),
    clear: () => safeRemove(KEYS.relays),
    /** True when an override is in effect (used by UI to label the relay source). */
    isOverridden: () => safeGet(KEYS.relays) !== null,
  },

  /**
   * The boost modal's "From" name, per-npub (`:guest` signed out).
   *
   * It was one global key, and that leaked a real name across identities: a
   * user who had boosted as themselves, then signed in with a Google-onboarded
   * account, got their old name pre-filled in the "From" box — and it outranks
   * the profile name in the modal's fallback chain, so it would have shipped in
   * the boostagram's `sender_name`. That ties a generated npub straight back to
   * the identity it was designed not to be linked to.
   *
   * **Deliberately no migration from the old global key**, unlike sparkOptOut's
   * legacy fallback. There's no way to know which identity that name belonged
   * to, so adopting it into whichever npub reads first would recreate exactly
   * the leak this fixes. The name is one field and costs nothing to retype; the
   * orphaned key is a few harmless bytes.
   */
  senderName: {
    get: (npub: string | null | undefined) => safeGet(identityKey(KEYS.senderNamePrefix, npub)),
    set: (npub: string | null | undefined, v: string) =>
      safeSet(identityKey(KEYS.senderNamePrefix, npub), v),
  },

  /**
   * The nick last used in the IRC chat beside a live stream (docs/irc.md),
   * per-npub (`:guest` signed out) for the `senderName` reason above: a nick
   * typed under one identity must not pre-fill the box under another, where it
   * would tie the two together in a public channel. Only the nick: the chat
   * lines are kept only while the hold service holds the session, in `ircHold`.
   */
  ircNick: {
    get: (npub: string | null | undefined) => safeGet(identityKey(KEYS.ircNickPrefix, npub)),
    set: (npub: string | null | undefined, v: string) =>
      safeSet(identityKey(KEYS.ircNickPrefix, npub), v),
  },

  /**
   * Whether the boost modal defaults to publishing a Nostr note. Unset = true
   * (existing behavior); user can flip to false to make every boost private
   * (Lightning only) until they re-enable it.
   */
  shareNostr: {
    get: (): boolean => safeGet(KEYS.shareNostr) !== '0',
    set: (v: boolean) => setBoostShare(KEYS.shareNostr, v ? '1' : '0'),
  },

  /**
   * WHO signs the boost note when sharing is on and the user is signed in:
   * 'self' (default) = their own Nostr key, 'site' = the site's identity
   * (the same server-signed path signed-out boosts use). Signed-out shares
   * always go via the site key regardless of this value.
   */
  shareNostrAs: {
    get: (): ShareNostrAs => (safeGet(KEYS.shareNostrAs) === 'site' ? 'site' : 'self'),
    set: (v: ShareNostrAs) => setBoostShare(KEYS.shareNostrAs, v),
  },

  /**
   * Whether a streaming settle publishes a kind:3369 value-playback receipt.
   *
   * **Unset = OFF, which is the opposite of `shareNostr` above, and the
   * asymmetry is the point.** That one governs one note per button press,
   * describing a payment the user just chose to make. This one governs a
   * continuous, public, timestamped record of what was played and when — a
   * disclosure nobody consented to by ticking "post my boosts". Defaulting it
   * on, or folding it into `shareNostr`, would borrow that consent for
   * something materially larger.
   *
   * `set` returns whether the write reached disk. A settings control here has no
   * local state and renders whatever reads back, so a dropped write freezes the
   * switch with no error anywhere — see the safeSet notes in CLAUDE.md.
   */
  streamReceipts: {
    // Parked unless STREAM_RECEIPTS_OFFERED: off, whatever is stored.
    get: (): boolean => STREAM_RECEIPTS_OFFERED && safeGet(KEYS.streamReceipts) === '1',
    set: (v: boolean): boolean => safeSet(KEYS.streamReceipts, v ? '1' : '0'),
  },

  /**
   * "Also send to Nostr", per type and per account (`lib/nostr-send.ts`, which is the
   * one reader: `maySendToNostr`). **Unset = OFF**, the opposite of `shareNostr`: a
   * boost note is the one post a press of SEND makes, and this box decides whether a
   * SAVE on our own site ALSO posts something public under the user's key (Chad,
   * 2026-12-20: "we shouldn't be just sending stuff to Nostr for the user"). Once
   * ticked it stays ticked for every next save, until the user unticks it ("similar to
   * how Fountain works"). Per account, never device-wide: a second account on this
   * device has made no choice. `set` returns whether the value reached disk and
   * notifies `subscribeNostrSend`.
   */
  nostrSend: {
    get: (type: string, npub: string | null | undefined): boolean => {
      if (!npub) return false;
      return safeGet(`${KEYS.nostrSendPrefix}:${type}:${npub}`) === '1';
    },
    /** Did this account ever answer? A no sends as little as no answer, but it is one. */
    answered: (type: string, npub: string): boolean => safeGet(`${KEYS.nostrSendPrefix}:${type}:${npub}`) !== null,
    /** Null: as if nobody ever answered (RESET TO DEFAULTS). */
    set: (type: string, npub: string, v: boolean | null): boolean => {
      const key = `${KEYS.nostrSendPrefix}:${type}:${npub}`;
      if (v === null) safeRemove(key);
      const landed = v === null ? safeGet(key) === null : safeSet(key, v ? '1' : '0');
      nostrSendObservable.notify();
      return landed;
    },
  },

  /**
   * The switches "Mute list" and "App settings" on "Nostr settings", per account on this
   * device (Chad, 2026-12-21). **Unset = ON.** Off: no read, no request to the signer and no
   * publish of that event; what the relays hold stays as it is. Read at the moment of use,
   * and again after every wait, because it can change while a signer holds a request.
   * `set` returns whether the value reached disk.
   */
  nostrSync: {
    on: (id: NostrSyncId, npub: string | null | undefined): boolean =>
      !npub || safeGet(`${KEYS.nostrSyncPrefix}:${id}:${npub}`) !== '0',
    set: (id: NostrSyncId, npub: string, on: boolean): boolean => {
      const landed = safeSet(`${KEYS.nostrSyncPrefix}:${id}:${npub}`, on ? '1' : '0');
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /**
   * "Keep my place on my other devices" (alpha only; lib/nostr/now-playing.ts reads it).
   * The raw value: see `nowSyncPrefix`. Null = off.
   */
  nowSync: {
    get: (npub: string): string | null => safeGet(`${KEYS.nowSyncPrefix}:${npub}`),
    /** Returns whether it reached disk. Null turns it off. */
    set: (npub: string, v: string | null): boolean => {
      const key = `${KEYS.nowSyncPrefix}:${npub}`;
      const landed = v === null ? (safeRemove(key), true) : safeSet(key, v);
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /** "Sync my bookmarks" (alpha only; lib/nostr/bookmark-list.ts reads it). The values of
   *  `nowSync` above. Null = off. */
  bookmarkSync: {
    get: (npub: string): string | null => safeGet(`${KEYS.bookmarkSyncPrefix}:${npub}`),
    /** Returns whether it reached disk. Null turns it off. */
    set: (npub: string, v: string | null): boolean => {
      const key = `${KEYS.bookmarkSyncPrefix}:${npub}`;
      const landed = v === null ? (safeRemove(key), true) : safeSet(key, v);
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /** The newest list of bookmarks on Nostr that this device sent or opened, so it is opened once. */
  bookmarkCopy: {
    get: (npub: string): BookmarkCopy | null => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.bookmarkCopyPrefix}:${npub}`) ?? 'null') as BookmarkCopy | null;
        return typeof v?.id === 'string' && typeof v.created_at === 'number' && typeof v.text === 'string' ? v : null;
      } catch { return null; }
    },
    set: (npub: string, v: BookmarkCopy | null): boolean => {
      const key = `${KEYS.bookmarkCopyPrefix}:${npub}`;
      return v ? safeSet(key, JSON.stringify(v)) : (safeRemove(key), true);
    },
  },
  /** The newest now-playing note that this device sent or opened. */
  nowCopy: {
    get: (npub: string): NowCopy | null => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.nowCopyPrefix}:${npub}`) ?? 'null') as NowCopy | null;
        return typeof v?.id === 'string' && typeof v.created_at === 'number' && typeof v.at === 'number' && typeof v.item === 'string' ? v : null;
      } catch { return null; }
    },
    set: (npub: string, copy: NowCopy): boolean => safeSet(`${KEYS.nowCopyPrefix}:${npub}`, JSON.stringify(copy)),
    clear: (npub: string) => safeRemove(`${KEYS.nowCopyPrefix}:${npub}`),
  },
  /** "Sync my queue" (alpha only; lib/nostr/queue-list.ts reads it). The raw value: see
   *  `queueSyncPrefix`. Null = off. */
  queueSync: {
    get: (npub: string): string | null => safeGet(`${KEYS.queueSyncPrefix}:${npub}`),
    /** Returns whether it reached disk. Null turns it off. */
    set: (npub: string, v: string | null): boolean => {
      const key = `${KEYS.queueSyncPrefix}:${npub}`;
      const landed = v === null ? (safeRemove(key), true) : safeSet(key, v);
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /** What this device changed in Up Next that the relays have not shown back yet. */
  queueLog: {
    get: (npub: string): QueueLog => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.queueLogPrefix}:${npub}`) ?? 'null') as Partial<QueueLog> | null;
        return {
          log: readLog(v?.log),
          turn: v?.turn === 'on' ? 'on' : null,
          staleSince: typeof v?.staleSince === 'number' ? v.staleSince : null,
        };
      } catch { return { log: [], turn: null, staleSince: null }; }
    },
    set: (npub: string, v: QueueLog): boolean => safeSet(`${KEYS.queueLogPrefix}:${npub}`, JSON.stringify(v)),
    clear: (npub: string) => safeRemove(`${KEYS.queueLogPrefix}:${npub}`),
  },
  /** The newest queue event this device knows, and its plaintext (null: it did not open). */
  queueMark: {
    get: (npub: string): QueueMark | null => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.queueMarkPrefix}:${npub}`) ?? 'null') as QueueMark | null;
        const e = v?.event;
        return e && typeof e.id === 'string' && typeof e.sig === 'string' && typeof e.created_at === 'number' && Array.isArray(e.tags)
          ? { event: e, text: typeof v.text === 'string' ? v.text : null } : null;
      } catch { return null; }
    },
    set: (npub: string, v: QueueMark): boolean => safeSet(`${KEYS.queueMarkPrefix}:${npub}`, JSON.stringify(v)),
  },
  /** The add notes this device opened, by id. */
  queueNotes: {
    get: (npub: string): Record<string, OpenedNote> => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.queueNotesPrefix}:${npub}`) ?? 'null') as Record<string, OpenedNote> | null;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        return Object.fromEntries(Object.entries(v).filter(([, n]) => typeof n?.at === 'number' && typeof n.openedAt === 'number' && (n.text === null || typeof n.text === 'string')));
      } catch { return {}; }
    },
    set: (npub: string, v: Record<string, OpenedNote>): boolean =>
      safeSet(`${KEYS.queueNotesPrefix}:${npub}`, JSON.stringify(keepNotes(v, Date.now() / 1000))),
    clear: (npub: string) => safeRemove(`${KEYS.queueNotesPrefix}:${npub}`),
  },
  /** What each relay said to the last queue event it was offered. */
  queueRelays: {
    get: (): Record<string, RelayWord> => {
      try {
        const v = JSON.parse(safeGet(KEYS.queueRelays) ?? 'null') as unknown;
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, RelayWord>) : {};
      } catch { return {}; }
    },
    set: (v: Record<string, RelayWord>): boolean => safeSet(KEYS.queueRelays, JSON.stringify(v)),
  },
  /** What somebody last listened to on this device (`HeardHere`). */
  heard: {
    get: (): HeardHere | null => {
      try {
        const v = JSON.parse(safeGet(KEYS.heard) ?? 'null') as HeardHere | null;
        return typeof v?.at === 'number' && typeof v.t === 'number' && typeof v.item === 'string' ? v : null;
      } catch { return null; }
    },
    set: (v: HeardHere): boolean => safeSet(KEYS.heard, JSON.stringify(v)),
    clear: () => safeRemove(KEYS.heard),
  },
  /**
   * The app-settings fields this account changed here that no relay has yet. Written BEFORE
   * the publish and removed after a relay accepted it (lib/nostr/settings-backup.ts), so a
   * refusal, a reload or "App settings" off loses nothing. A field goes out after a read of
   * the copy, unless another device changed the same field later.
   */
  settingsWaiting: {
    get: (npub: string): WaitingSettings => {
      const out: WaitingSettings = {};
      try {
        const v = JSON.parse(safeGet(`${KEYS.settingsWaitingPrefix}:${npub}`) ?? '{}') as Record<string, Partial<WaitingSetting> | undefined>;
        for (const f of ['railPref', 'favPrivacy'] as const) {
          const x = v?.[f];
          if (x && typeof x.at === 'number') out[f] = { at: x.at, was: typeof x.was === 'string' ? x.was : null, ...(x.stays === true ? { stays: true } : {}) };
        }
      } catch { /* none */ }
      return out;
    },
    /** Is there a change to send? One that `stays` waits for the next of these. */
    any: (npub: string): boolean => Object.values(storage.settingsWaiting.get(npub)).some((w) => !w.stays),
    /** Is a change on no relay yet, whether it goes by itself or not? */
    unsent: (npub: string): boolean => Object.keys(storage.settingsWaiting.get(npub)).length > 0,
    /** A person asks for a send: what `stays` waits like any other change. */
    free: (npub: string): void => {
      const all = Object.entries(storage.settingsWaiting.get(npub)).map(([f, { at, was }]) => [f, { at, was }]);
      if (all.length) storage.settingsWaiting.set(npub, Object.fromEntries(all) as WaitingSettings);
    },
    /** A second change keeps the FIRST `was`: that is the value the copy on Nostr may hold. One
     *  that waits to be sent still does after a write that `stays`. */
    add: (npub: string, field: SyncedSettingsField, was: string | null, stays = false): void => {
      const all = storage.settingsWaiting.get(npub);
      const before = all[field];
      all[field] = {
        at: Math.max(Math.floor(Date.now() / 1000), before?.at ?? 0), was: before ? before.was : was,
        ...(stays && (!before || before.stays) ? { stays: true } : {}),
      };
      storage.settingsWaiting.set(npub, all);
    },
    set: (npub: string, all: WaitingSettings): void => {
      const key = `${KEYS.settingsWaitingPrefix}:${npub}`;
      if (Object.keys(all).length) safeSet(key, JSON.stringify(all)); else safeRemove(key);
      nostrSettingsObservable.notify();
    },
  },
  /**
   * The newest copy of the app settings that this device sent or opened: its event id, its
   * date and what it says. The same id on a relay needs no decrypt, which on a remote signer
   * or Amber is one more request at each change. Losing it costs that request once.
   */
  settingsCopy: {
    get: (npub: string): SettingsCopy | null => {
      try {
        const v = JSON.parse(safeGet(`${KEYS.settingsCopyPrefix}:${npub}`) ?? 'null') as SettingsCopy | null;
        return typeof v?.id === 'string' && typeof v.created_at === 'number' ? v : null;
      } catch { return null; }
    },
    set: (npub: string, copy: SettingsCopy): boolean => safeSet(`${KEYS.settingsCopyPrefix}:${npub}`, JSON.stringify(copy)),
  },
  /** The newest version of a list on Nostr that this device saw: its id and its date, no more. */
  listSeen: {
    get: (pubkey: string, kind: number, d?: string): { id: string; created_at: number } | null => {
      try {
        const v = JSON.parse(safeGet(listSeenKey(pubkey, kind, d)) ?? 'null');
        return typeof v?.id === 'string' && typeof v.created_at === 'number' ? v : null;
      } catch { return null; }
    },
    set: (pubkey: string, kind: number, d: string | undefined, v: { id: string; created_at: number }): boolean =>
      safeSet(listSeenKey(pubkey, kind, d), JSON.stringify(v)),
  },
  /** The removals that the app's own relay does not have yet: signed events, one per list, and each kind 5. */
  ownRemovals: {
    get: (pubkey: string): SignedEvent[] => {
      try {
        const v: unknown = JSON.parse(safeGet(`${KEYS.ownRemovalsPrefix}:${pubkey}`) ?? '[]');
        return Array.isArray(v) ? v.filter((e): e is SignedEvent => e?.pubkey === pubkey && typeof e.id === 'string' && typeof e.kind === 'number' && Array.isArray(e.tags)) : [];
      } catch { return []; }
    },
    put: (e: SignedEvent): void => saveOwnRemovals(e, [e]),
    drop: (e: SignedEvent): void => saveOwnRemovals(e, []),
  },
  /** What somebody asked to remove and that still stands somewhere, by address. */
  askedGone: {
    has: (address: string): boolean => askedGone().includes(address),
    set: (address: string, on: boolean): void => {
      const was = askedGone();
      if (was.includes(address) === on) return;
      const left = [...was.filter((a) => a !== address), ...(on ? [address] : [])].slice(-200);
      if (left.length) safeSet(KEYS.askedGone, JSON.stringify(left)); else safeRemove(KEYS.askedGone);
    },
  },
  /** The synced settings of this site, for one account (alpha only; lib/nostr/site-settings.ts). */
  siteSettings: {
    get: (npub: string): SiteRecord => readRecord(safeGet(`${KEYS.siteSettingsPrefix}:${npub}`)),
    set: (npub: string, r: SiteRecord): boolean => {
      const landed = safeSet(`${KEYS.siteSettingsPrefix}:${npub}`, JSON.stringify(r));
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /** The signer that may be asked for them with no press: the values of `nowSync` above. */
  siteSigner: {
    get: (npub: string): string | null => safeGet(`${KEYS.siteSignerPrefix}:${npub}`),
    set: (npub: string, v: string | null): boolean => {
      const key = `${KEYS.siteSignerPrefix}:${npub}`;
      const landed = v === null ? (safeRemove(key), true) : safeSet(key, v);
      nostrSettingsObservable.notify();
      return landed;
    },
  },
  /** Whose settings the device-wide keys hold. */
  siteOwner: {
    get: (): string | null => safeGet(KEYS.siteOwner),
    set: (npub: string): boolean => safeSet(KEYS.siteOwner, npub),
  },
  /** The shows with a speed or an order of their own, for the first send of the site settings. */
  perShowKeys: (): { speed: string[]; order: string[] } => {
    const after = (p: string) => safeKeys().filter((k) => k.startsWith(`${p}:`)).map((k) => k.slice(p.length + 1));
    return { speed: after(KEYS.playbackRate), order: after(KEYS.epOrder) };
  },
  /** The synced setting that `key` holds (`fieldsOf`), or null. For `watchSettingWrites`. */
  settingOf: (key: string, npub: string): string | null => {
    const fixed = SETTING_KEYS[key];
    if (fixed) return fixed;
    for (const [prefix, name] of [[KEYS.playbackRate, 'speed'], [KEYS.epOrder, 'order']]) {
      if (key.startsWith(`${prefix}:`)) return `${name}:${key.slice(prefix.length + 1)}`;
    }
    return key === `${KEYS.senderNamePrefix}:${npub}` ? 'from'
      : key === `${KEYS.nostrSendPrefix}:playlists:${npub}` ? 'sendPlaylists' : null;
  },
  /**
   * Whether a finished listen also publishes a kind:33369 running total.
   *
   * **A separate key from `streamReceipts`, and off by default even when
   * receipts are on.** The two are not the same disclosure. A receipt is one
   * event among hundreds, findable only by someone who already queries this
   * pubkey. A summary sits at a STABLE, GUESSABLE address —
   * `(pubkey, 33369, podcast:guid:<feedGuid>)` — so a single `#d` filter
   * answers "who has streamed to this show", each answer carrying a total and
   * a date range rather than needing anyone to assemble one. It is also
   * monotonic, and therefore permanent by design.
   *
   * No new fact is revealed: the receipts are public and already `#i`-indexed.
   * What changes is the cost of asking, from a query plus arithmetic to one
   * lookup. That is enough of a difference to be its own switch.
   */
  streamSummaries: {
    // Parked unless STREAM_RECEIPTS_OFFERED: off, whatever is stored.
    get: (): boolean => STREAM_RECEIPTS_OFFERED && safeGet(KEYS.streamSummaries) === '1',
    set: (v: boolean): boolean => safeSet(KEYS.streamSummaries, v ? '1' : '0'),
  },

  /**
   * The amount a boost surface opens with — one key per surface, chosen by
   * the user with its SET AS DEFAULT control (`<DefaultAmountControl>`).
   * `set` returns whether the value reached disk, and `isEphemeral` says the
   * value is held only for this visit, so the control can say so rather than
   * let the user find out on their next boost.
   */
  amountDefault: {
    get: (kind: AmountDefaultKind): number | null => saneDefaultSats(safeGet(AMOUNT_DEFAULT_KEYS[kind])),
    set: (kind: AmountDefaultKind, sats: number): boolean => {
      if (!Number.isSafeInteger(sats) || sats <= 0) return false;
      const onDisk = safeSet(AMOUNT_DEFAULT_KEYS[kind], String(sats));
      amountDefaultObservable.notify();
      return onDisk;
    },
    clear: (kind: AmountDefaultKind): void => {
      safeRemove(AMOUNT_DEFAULT_KEYS[kind]);
      amountDefaultObservable.notify();
    },
    isEphemeral: (kind: AmountDefaultKind): boolean => isMemoryOnly(AMOUNT_DEFAULT_KEYS[kind]),
  },

  /** Delete a podcast episode's download when it plays to the end. Absent =
   *  OFF: a download is something the listener chose to keep, so only they may
   *  turn this on (docs/downloads.md). Off removes the key, one sentinel for
   *  the default. Returns whether the value reached disk, for the control. */
  deleteAfterPlay: {
    get: (): boolean => safeGet(KEYS.deleteAfterPlay) === '1',
    set: (v: boolean): boolean => {
      if (v) return safeSet(KEYS.deleteAfterPlay, '1');
      safeRemove(KEYS.deleteAfterPlay);
      return true;
    },
  },

  /** The "New count on the tab" switch, stored INVERTED:
   *  `true` means the switch is OFF — the New tab shows no number and the app
   *  does not check for new episodes and albums when it opens (`<NewCheckOnOpen>`).
   *  Absent = on (the default, Chad 2026-12-05); on removes the key. Read
   *  through the store's `newBadge`. Returns whether it reached disk. See
   *  docs/storage.md. */
  newBadgeOff: {
    get: (): boolean => safeGet(KEYS.newBadgeOff) === '1',
    set: (v: boolean): boolean => {
      if (v) return safeSet(KEYS.newBadgeOff, '1');
      safeRemove(KEYS.newBadgeOff);
      return true;
    },
  },
  /** The id of the newest "What's new" entry this device has seen
   *  (`lib/whats-new.ts`, `<WhatsNew>`). Null when absent: a first visit, or a
   *  device from before the note existed — `hasPastUse` tells the two apart.
   *  `set` returns whether it reached disk. See docs/storage.md. */
  whatsNew: {
    get: (): string | null => safeGet(KEYS.whatsNew),
    set: (id: string): boolean => safeSet(KEYS.whatsNew, id),
  },
  /** Whether this device used the app before: true when storage holds any
   *  `bmb:*` key that is a setting or a record, not a cache or the
   *  diagnostic log (`EVICTABLE_PREFIXES`), and not `bmb:whats_new` itself.
   *  A first visit writes only caches in its first seconds (measured
   *  2026-12-12: `bmb:plog:device`, `bmb:feed:global`, `bmb:pmeta:*`,
   *  `bmb:epmeta:*`, `bmb:profile4:*`), so a cache key proves nothing about a
   *  PAST visit. Used by the "What's new" note only. */
  hasPastUse: (): boolean =>
    rawKeys().some((k) => k.startsWith('bmb:') && k !== KEYS.whatsNew && !isEvictableKey(k)),
  /** The "Hide likely spam" switch, stored INVERTED: `true`
   *  means the switch is OFF and a reply the spam rule marks is folded behind
   *  "N replies hidden as likely spam · SHOW" (`<NoteCard>`). Absent = hidden,
   *  with no fold (the default, Chad 2026-11-29); on removes the key. Read
   *  through the store's `hideSpam`, never directly by a card. Returns whether
   *  it reached disk. See docs/nostr.md, "Spam replies". */
  spamFold: {
    get: (): boolean => safeGet(KEYS.spamFold) === '1',
    set: (v: boolean): boolean => {
      if (v) return safeSet(KEYS.spamFold, '1');
      safeRemove(KEYS.spamFold);
      return true;
    },
  },

  /** The GIF picker's "Play anyway": play its GIFs although this device asks
   *  for reduced motion (Chad, iPhone, 2026-11-14). Absent = still pictures,
   *  the accessible default; off removes the key. Returns whether it reached
   *  disk. See docs/money-boosts.md, "A GIF on a boost". */
  gifMotion: {
    get: (): boolean => safeGet(KEYS.gifMotion) === '1',
    set: (v: boolean): boolean => {
      if (v) return safeSet(KEYS.gifMotion, '1');
      safeRemove(KEYS.gifMotion);
      return true;
    },
  },

  /**
   * /api/by-guid resolutions, persisted across sessions. 7-day TTL — show
   * titles + artwork barely change so a longer window is fine, and the
   * payload is small (~200 B per guid).
   */
  podcastMeta: {
    get: (guid: string): Podcast | null =>
      withoutCachedValue(getTimed<Podcast>(`${KEYS.podcastMetaPrefix}:${guid}`, PODCAST_META_TTL_MS)),
    set: (guid: string, v: Podcast) =>
      setTimed(`${KEYS.podcastMetaPrefix}:${guid}`, v),
  },

  /** /api/episode-by-guid result, keyed '<feedGuid>:<itemGuid>'. Same TTL and
   *  eviction class as podcastMeta — a network-regenerable display cache. */
  episodeMeta: {
    // A record with no guid is a miss an older build stored as an answer. See
    // `getEpisodeByGuid`. Read as absent, so the next load asks again.
    get: (key: string): Episode | null => {
      const cached = withoutCachedValue(getTimed<Episode>(`${KEYS.episodeMetaPrefix}:${key}`, PODCAST_META_TTL_MS));
      return cached?.guid ? cached : null;
    },
    set: (key: string, v: Episode) =>
      setTimed(`${KEYS.episodeMetaPrefix}:${key}`, v),
  },

  /**
   * Last DiscoveredNote[] per feed surface. Used by `useNostrFeed` for the
   * stale-while-revalidate paint: returned regardless of age (no TTL) since
   * a mount also reads the relays in full (Home not within a minute of its
   * last read, `feed-pause.ts`). Stored as a bare array on disk; the legacy
   * `{ t, v }` wrapper from earlier versions is still accepted on read so
   * an existing user's cache survives the deploy. Keys: 'global' for the
   * global feed, 'podcast:<guid>' per podcast.
   */
  feedNotes: {
    get: (key: string): DiscoveredNote[] | null => readCachedNotes(`${KEYS.feedNotesPrefix}:${key}`),
    set: (key: string, v: DiscoveredNote[]) =>
      safeSet(`${KEYS.feedNotesPrefix}:${key}`, JSON.stringify(v)),
  },

  /**
   * Last DiscoveredNote[] per `podcast:socialInteract` URI. Same
   * stale-while-revalidate paint as `feedNotes` (returned regardless of age;
   * every mount of `EpisodeSocialThread` revalidates). Keyed by the raw
   * `nostr:` URI, which is stable per episode. Reads through the same
   * `readCachedNotes` as `feedNotes` — the recursive `replies` normalizer and
   * the legacy `{ t, v }` tolerance.
   */
  socialThread: {
    get: (uri: string): DiscoveredNote[] | null => readCachedNotes(`${KEYS.socialThreadPrefix}:${uri}`),
    set: (uri: string, v: DiscoveredNote[]) =>
      safeSet(`${KEYS.socialThreadPrefix}:${uri}`, JSON.stringify(v)),
  },

  /**
   * Sent-boost log, namespaced by npub (`:guest` when signed out). Used by the
   * "view your sends" surface that intermixes with the global Nostr feed.
   * Capped at BOOSTS_CAP newest-first; oldest entries are dropped on overflow.
   */
  boosts: {
    get: (npub: string | null | undefined): StoredBoost[] => {
      const raw = safeGet(identityKey(KEYS.boostsPrefix, npub));
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return (parsed as StoredBoost[]).map(coerceStoredBoost);
      } catch {
        return [];
      }
    },
    set: (npub: string | null | undefined, list: StoredBoost[]) => {
      const trimmed = list.slice(0, BOOSTS_CAP);
      safeSet(identityKey(KEYS.boostsPrefix, npub), JSON.stringify(trimmed));
    },
    add: (npub: string | null | undefined, entry: StoredBoost) => {
      const list = storage.boosts.get(npub);
      storage.boosts.set(npub, [entry, ...list]);
    },
    update: (
      npub: string | null | undefined,
      uuid: string,
      patch: Partial<StoredBoost>,
    ) => {
      const list = storage.boosts.get(npub);
      const idx = list.findIndex((b) => b.uuid === uuid);
      if (idx < 0) return;
      const next = [...list];
      next[idx] = { ...next[idx], ...patch };
      storage.boosts.set(npub, next);
    },
  },

  /**
   * Per-pubkey kind:0 cache shared across every feed surface. Stores both
   * found profiles (7-day TTL) and known-missing pubkeys (1-hour negative TTL)
   * so we don't hammer relays for authors who haven't published metadata.
   *
   * `get` is tri-state:
   *   - ProfileMetadata → fresh hit, use it
   *   - null            → fresh negative hit, skip the network
   *   - undefined       → stale or never cached, caller should fetch
   */
  profile: {
    get: (pubkey: string): ProfileMetadata | null | undefined => {
      const raw = safeGet(`${KEYS.profilePrefix}:${pubkey}`);
      if (!raw) return undefined;
      try {
        const cell = JSON.parse(raw) as CacheCell<ProfileMetadata | null>;
        if (!cell || typeof cell.t !== 'number') return undefined;
        const ttl = cell.v === null ? PROFILE_MISS_TTL_MS : PROFILE_TTL_MS;
        if (Date.now() - cell.t > ttl) return undefined;
        // Re-coerce on read so caches written by older versions of the app
        // (which trusted the kind:0 JSON shape) can't ship a non-string
        // `name` / `display_name` to the UI and crash a `.trim()` call.
        if (cell.v === null) return null;
        return coerceProfileMetadata(cell.v);
      } catch {
        return undefined;
      }
    },
    set: (pubkey: string, v: ProfileMetadata) =>
      setTimed(`${KEYS.profilePrefix}:${pubkey}`, v),
    setMiss: (pubkey: string) =>
      setTimed<ProfileMetadata | null>(`${KEYS.profilePrefix}:${pubkey}`, null),

    /**
     * Every profile this device has cached, as [pubkey, metadata] pairs.
     *
     * For the @-mention picker, which needs to answer "who do I know called
     * ali…" on a keystroke with no network at all. Reading each entry through
     * `get` above rather than parsing here keeps the TTL, the negative-cache
     * rule and the re-coercion in ONE place — a second parser would be the one
     * that ships a non-string `name` to a `.trim()` call.
     *
     * Misses (`null`) and expired entries are skipped: they carry no name, so
     * they are nothing to offer. Bounded by however many profiles this device
     * has seen, which is the same set `get` already serves one at a time.
     */
    all: (): [string, ProfileMetadata][] => {
      if (!isBrowser()) return [];
      const out: [string, ProfileMetadata][] = [];
      for (const key of rawKeys()) {
        if (!key.startsWith(`${KEYS.profilePrefix}:`)) continue;
        const pubkey = key.slice(KEYS.profilePrefix.length + 1);
        const meta = storage.profile.get(pubkey);
        if (meta) out.push([pubkey, meta]);
      }
      return out;
    },
  },

  /**
   * The Lightning address of a person who is paid (a live show's payee, the author of a zapped note,
   * the signed-in person for a reply), from the newest kind:0 that a RELAY gave this device. Read and
   * written in lib/nostr/live-streams.ts alone (`readPayees`, `keptPayee`). It answers when the relays
   * do not, for as long as a cached profile lives.
   */
  payee: {
    get: (pubkey: string): PayeeAddress | null => {
      const v = getTimed<Partial<PayeeAddress>>(`${KEYS.payeePrefix}:${pubkey}`, PROFILE_TTL_MS);
      if (!v || typeof v.at !== 'number') return null;
      const text = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
      return { at: v.at, name: text(v.name), address: text(v.address), lud06: text(v.lud06) };
    },
    set: (pubkey: string, v: PayeeAddress) => setTimed(`${KEYS.payeePrefix}:${pubkey}`, v),
  },

  /**
   * NIP-51 kind:10000 mute-list cache. Trafficks in `MuteListState` directly
   * (public + private p-tags, preserved non-`p` tags on each side, and any
   * opaque private-content blob we couldn't decrypt). Read also tolerates
   * the legacy `{ pubkeys, otherTags, updatedAt }` shape written by earlier
   * versions of the app — those are promoted to public-only.
   */
  muted: {
    get: (npub: string | null | undefined): MuteListState => {
      const raw = safeGet(identityKey(KEYS.mutedPrefix, npub));
      if (!raw) return emptyMuteState();
      try {
        return coerceToMuteState(JSON.parse(raw));
      } catch {
        return emptyMuteState();
      }
    },
    /**
     * Returns whether the value reached DISK. Don't drop that answer: a mute
     * that only made it into `safeSet`'s in-memory mirror filters correctly for
     * the rest of the session and is gone on the next load, which presents
     * exactly as "I muted them and they came back". The relay copy is the only
     * durable record in that case, so a signed-in caller must still publish.
     */
    set: (npub: string | null | undefined, v: MuteListState): boolean =>
      safeSet(identityKey(KEYS.mutedPrefix, npub), JSON.stringify(v)),
    /**
     * True while this device holds private entries that its signer could not
     * encrypt, so they are on no relay. A separate key, not a field of the state:
     * every writer of the state rebuilds it field by field, and one that forgot a
     * field would drop it. Written by `muteJob` (lib/store.ts), read by
     * `reconcileMutes`.
     */
    keptHere: (npub: string | null | undefined): boolean =>
      safeGet(identityKey(KEYS.mutesKeptHerePrefix, npub)) === '1',
    setKeptHere: (npub: string | null | undefined, kept: boolean): boolean =>
      kept ? safeSet(identityKey(KEYS.mutesKeptHerePrefix, npub), '1') : (safeRemove(identityKey(KEYS.mutesKeptHerePrefix, npub)), true),
    /**
     * An account's changes that no relay has yet, and the version its saved list is.
     * Null: a list saved before 2026-12-21, or none. A key of its own, because the list
     * must stay what the relays held: with the changes inside it, nobody could tell them
     * from people another app added or removed since (`reconcileMutes`).
     */
    edits: (npub: string): MuteEdits | null => {
      const raw = safeGet(`${KEYS.mutesEditsPrefix}:${npub}`);
      if (!raw) return null;
      try {
        const p = JSON.parse(raw) as Partial<Record<keyof MuteEdits, unknown>> | null;
        if (!p || typeof p !== 'object') return null;
        const keys = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
        return { at: typeof p.at === 'number' ? p.at : 0, add: keys(p.add), remove: keys(p.remove) };
      } catch {
        return null;
      }
    },
    /** Returns whether it reached disk, like `set`. */
    setEdits: (npub: string, e: MuteEdits): boolean => safeSet(`${KEYS.mutesEditsPrefix}:${npub}`, JSON.stringify(e)),
    /** The list with this device's own changes in it: what the screen filters by. */
    shown: (npub: string | null | undefined): MuteListState =>
      applyMuteEdits(storage.muted.get(npub), npub ? storage.muted.edits(npub) : null),
  },

  /**
   * Streaming settings — on/off, the per-minute rate, the unit, and the per-track
   * amount. Two scopes, resolved by `resolveStreamPlan` in
   * lib/v4v/streaming.ts: what a show has of its own wins over the global one.
   *
   * **The four are kept apart at show scope too** (Chad, 2027-01-01). A show with its own number
   * or its own pick still goes on and off with the global switch, until the person presses the
   * switch of that show. Until then a number needed the show's own ON, so the window of a show
   * that followed the default was locked: one typed digit would have pinned it ON past a later
   * global OFF (security review of #941).
   *
   * **What equals the default is the default:** a number or a pick that a person gives a show and
   * that is the default's too is not stored, so a later change of the default reaches the show,
   * as its window says ("Both numbers are your default amounts"). Only "both amounts off" is
   * always stored: an OFF must not go away with a later ON in Settings.
   *
   * **The rate and the on/off switch are separate keys.** The control is a
   * toggle plus a number, and a user who switches streaming off must get their
   * number back when they switch it on again — so "off" can never be encoded as
   * a 0 in the rate field, which is what destroyed it. (Encoding off as a
   * negative rate was the other option and is worse: `saneRate` rejects
   * negatives as corruption, so overloading the sign fights the rule that a
   * corrupt value must read as off.)
   *
   * **`getShow` stays tri-state, and that is load-bearing.** `null` means
   * "nothing of its own counts — take the global answer"; `0` means "never
   * stream this show" and must survive the global switch going on later. It is
   * DERIVED from the per-show on/off flag rather than from a magic zero, so the
   * rule is structural instead of conventional.
   *
   * Both scopes read the number through `saneRate`, so a corrupted key degrades
   * to off rather than to an unbounded spend. The cap is deliberately low —
   * anyone wanting to move more than that per minute wants a boost, which asks.
   *
   * **No migration from any earlier shape, deliberately.** A rate present with
   * no on-flag reads as OFF, which is the safe direction for a feature that
   * spends money unattended and must be opted into.
   */
  streaming: {
    /**
     * The GLOBAL EFFECTIVE rate. 0 = streaming off, which is the default for a
     * new install and for any half-written state.
     */
    get: (): number | null => (readOn(KEYS.streamOn) === true ? saneRate(safeGet(KEYS.streamRate)) : 0),
    /** Is the global switch on? */
    isOn: (): boolean => readOn(KEYS.streamOn) === true,
    /** The remembered number the input field shows, regardless of on/off. */
    getRemembered: (): number =>
      saneRate(safeGet(KEYS.streamRate)) ?? DEFAULT_STREAM_RATE_PER_MIN,
    /**
     * How many shows stream by a setting of their own, whatever the default says now. Zero is the
     * one answer that lets a screen say "nothing streams" about the default.
     *
     * A show that somebody turned ON counts, unless its amounts are both off. So does one with its
     * own pick and no switch, **while the main switch is on and both default amounts are off**:
     * then its pick is what makes it stream. With the main switch off such a show stops, and with
     * an amount on, the default's line says already that shows stream.
     *
     * `mainOn`: as if the main switch stood there, for a line that says what a press on it starts.
     */
    showsExplicitlyOn: (mainOn: boolean = storage.streaming.isOn()): number => {
      const withOwn = (name: string) => safeKeys().filter((k) => k.startsWith(`${name}:`)).map((k) => k.slice(name.length + 1));
      const byPick = mainOn && storage.streaming.getMode() === 'none'
        ? withOwn(KEYS.streamMode).filter((show) => storage.streaming.getShowOn(show) !== false) : [];
      return [...new Set([...withOwn(KEYS.streamOn).filter((show) => storage.streaming.getShowOn(show)), ...byPick])]
        .filter((show) => storage.streaming.getEffectiveMode(show) !== 'none').length;
    },
    /**
     * Flip the global switch. Turning it on with nothing remembered seeds the
     * default, so `get()` can never answer "on but no rate" — which would read
     * as off and make the switch lie about what it just did.
     */
    setOn: (on: boolean) => {
      // The default that stood there already: nobody chose an amount, so no other device hears of it.
      if (on && saneRate(safeGet(KEYS.streamRate)) === null) {
        quietly(() => { safeSet(KEYS.streamRate, String(DEFAULT_STREAM_RATE_PER_MIN)); });
      }
      safeSet(KEYS.streamOn, on ? '1' : '0');
      streamRateObservable.notify();
    },
    /** Set the remembered rate. Never touches the on/off switch. */
    setRate: (satsPerMin: number) => {
      const n = Math.min(STREAM_RATE_MAX_PER_MIN, Math.max(1, Math.floor(satsPerMin)));
      safeSet(KEYS.streamRate, String(n));
      streamRateObservable.notify();
    },

    /**
     * The SHOW EFFECTIVE rate. null = nothing of its own counts now, take the global
     * answer; 0 = never stream this show, outranking the global switch. A show with a
     * number and no ON or OFF of its own goes on and off with the global switch.
     */
    getShow: (showKey: string): number | null => {
      if (!showKey) return null;
      const on = storage.streaming.getShowOn(showKey);
      if (on === false) return 0;
      if (on === null) return storage.streaming.isOn() ? storage.streaming.getShowRemembered(showKey) : null;
      return storage.streaming.getEffectiveRate(showKey);
    },
    /** This show's own ON or OFF. null = it has none, and goes with the global switch. */
    getShowOn: (showKey: string): boolean | null =>
      showKey ? readOn(`${KEYS.streamOn}:${showKey}`) : null,
    /**
     * The per-minute number of this show alone; null = it has none.
     *
     * **A number with no `stream_on` key beside it does not count.** Builds from before
     * 2026-12-16 let a person type one while the show followed the default, and no build
     * ever paid it: it must not start to with an update. `setShowRate` writes that key.
     */
    getShowRemembered: (showKey: string): number | null =>
      showKey && ['1', '0', NO_SWITCH].includes(safeGet(`${KEYS.streamOn}:${showKey}`) ?? '') ? saneRate(safeGet(`${KEYS.streamRate}:${showKey}`)) : null,
    /** The per-minute number in force, on or off: show → global → default, the chain of
     *  `getEffectiveAmount`, so "on" can never resolve to no number. */
    getEffectiveRate: (showKey?: string | null): number =>
      (showKey ? storage.streaming.getShowRemembered(showKey) : null) ?? storage.streaming.getRemembered(),
    /**
     * `true`/`false` write this show's own ON or OFF; `null` takes it away, so the show goes
     * with the global switch again. Its numbers and its pick stay: they have their own keys.
     */
    setShowOn: (showKey: string, on: boolean | null) => {
      if (!showKey) return;
      const onKey = `${KEYS.streamOn}:${showKey}`;
      const own = storage.streaming.getShowRemembered(showKey) !== null;
      // One that did not count until now must not begin to with this press.
      if (!own) safeRemove(`${KEYS.streamRate}:${showKey}`);
      if (on !== null) safeSet(onKey, on ? '1' : '0');
      else if (own) safeSet(onKey, NO_SWITCH);
      else safeRemove(onKey);
      streamRateObservable.notify();
    },
    setShowRate: (showKey: string, satsPerMin: number) => {
      if (!showKey) return;
      const n = Math.min(STREAM_RATE_MAX_PER_MIN, Math.max(1, Math.floor(satsPerMin)));
      const own = n !== storage.streaming.getRemembered();
      if (own) safeSet(`${KEYS.streamRate}:${showKey}`, String(n));
      else safeRemove(`${KEYS.streamRate}:${showKey}`);
      if (storage.streaming.getShowOn(showKey) === null) {
        if (own) safeSet(`${KEYS.streamOn}:${showKey}`, NO_SWITCH);
        else safeRemove(`${KEYS.streamOn}:${showKey}`);
      }
      streamRateObservable.notify();
    },
    /** "Use default amounts": this show has no number of its own any more, so the two defaults
     *  count. Which of the two is on stays, and so does its ON or OFF. */
    clearShowAmounts: (showKey: string) => {
      if (!showKey) return;
      safeRemove(`${KEYS.streamRate}:${showKey}`);
      safeRemove(`${KEYS.streamAmount}:${showKey}`);
      if (storage.streaming.getShowOn(showKey) === null) safeRemove(`${KEYS.streamOn}:${showKey}`);
      streamRateObservable.notify();
    },
    /**
     * True when a switch or an amount of this scope is only held in memory, so a
     * reload loses it. Same soft-hint role as `nwcUri.isEphemeral`, and it matters more
     * here: the switch reads straight back out of storage with no local state,
     * so before the memory mirror existed a failed write left the control
     * visibly inert — the user tapped ON and it stayed OFF, with no error.
     */
    isEphemeral: (showKey?: string | null): boolean =>
      [KEYS.streamOn, KEYS.streamMode, KEYS.streamRate, KEYS.streamAmount].some((k) => isMemoryOnly(showKey ? `${k}:${showKey}` : k)),

    // --- The two amounts: per minute, and a fixed one per track -------------
    //
    // The rate path pays `rate × time`, so a six-minute song earns three times
    // what a two-minute one does. Per-track pays both the same, which is how a
    // listener thinks about what a song is worth. The mode says which one is
    // ON, or neither. Never both (Chad, 2026-12-30; docs/streaming.md).
    //
    // Mode and amount are their own keys, and the amount is deliberately NOT
    // stored in `streamRate`: the two numbers mean different things and each
    // has to survive its own switch, exactly as the rate survives the main one.
    // Precedence mirrors the rate's — a per-show value overrides the global
    // one, absent means "follow the default".

    /** The global mode. Absent reads as 'rate', the behaviour before this key. */
    getMode: (): StreamMode => readMode(KEYS.streamMode) ?? 'rate',
    /** null = this show has no opinion, follow the global mode. */
    getShowMode: (showKey: string): StreamMode | null =>
      showKey ? readMode(`${KEYS.streamMode}:${showKey}`) : null,
    /** The mode actually in force for a scope. */
    getEffectiveMode: (showKey?: string | null): StreamMode =>
      (showKey ? readMode(`${KEYS.streamMode}:${showKey}`) : null)
      ?? readMode(KEYS.streamMode)
      ?? 'rate',
    setMode: (mode: StreamMode) => {
      safeSet(KEYS.streamMode, mode);
      streamRateObservable.notify();
    },
    setShowMode: (showKey: string, mode: StreamMode | null) => {
      if (!showKey) return;
      const key = `${KEYS.streamMode}:${showKey}`;
      if (mode === null || (mode !== 'none' && mode === storage.streaming.getMode())) safeRemove(key);
      else safeSet(key, mode);
      streamRateObservable.notify();
    },

    /** The remembered per-track amount the input shows, on or off. */
    getAmountRemembered: (): number =>
      saneAmount(safeGet(KEYS.streamAmount)) ?? DEFAULT_STREAM_AMOUNT_PER_TRACK,
    /** null = nothing remembered for this show. */
    getShowAmountRemembered: (showKey: string): number | null =>
      showKey ? saneAmount(safeGet(`${KEYS.streamAmount}:${showKey}`)) : null,
    /**
     * The amount actually in force. Falls back show → global → default, the
     * same chain `getShow` uses for the rate, so "on" can never resolve to an
     * amount of zero and make the control lie about what it is spending.
     */
    getEffectiveAmount: (showKey?: string | null): number =>
      (showKey ? saneAmount(safeGet(`${KEYS.streamAmount}:${showKey}`)) : null)
      ?? saneAmount(safeGet(KEYS.streamAmount))
      ?? DEFAULT_STREAM_AMOUNT_PER_TRACK,
    setAmount: (sats: number) => {
      const n = clampAmount(sats);
      safeSet(KEYS.streamAmount, String(n));
      streamRateObservable.notify();
    },
    setShowAmount: (showKey: string, sats: number) => {
      if (!showKey) return;
      const n = clampAmount(sats);
      if (n === storage.streaming.getAmountRemembered()) safeRemove(`${KEYS.streamAmount}:${showKey}`);
      else safeSet(`${KEYS.streamAmount}:${showKey}`, String(n));
      streamRateObservable.notify();
    },
  },

  /**
   * Do streamed payments carry the listener's name and Nostr key, the site's name, or nobody's
   * (`none`: also `nostr: false`; on the screen on alpha only, `StreamName`)? One choice for
   * the device, as the streaming default is, and for every show. It is about the PAYMENT; the
   * boost share choice (`shareNostr`, `shareNostrAs`) is about boosts and decided this too
   * until 2026-12-24 (`readStreamName` has what each device kept).
   *
   * `get` stores the kept value only where a boost choice is stored: on a new device it would
   * be a setting that nobody made, and `hasPastUse` would greet a first visit.
   */
  streamName: {
    get: (): StreamName => {
      if (safeGet(KEYS.shareNostr) !== null || safeGet(KEYS.shareNostrAs) !== null) keepStreamName();
      return streamNameNow();
    },
    set: (v: StreamName) => {
      safeSet(KEYS.streamName, v);
      streamNameObservable.notify();
    },
    /** Held in memory only, so a reload loses it — as `streaming.isEphemeral`. */
    isEphemeral: (): boolean => isMemoryOnly(KEYS.streamName) && onDisk(KEYS.streamName) !== streamNameNow(),
  },

  /**
   * The unsent streamed sats: one record per item and page, `bmb:stream_pending:<id>`.
   *
   * While the player plays, its record is a mirror of the ledger in memory (every ~10 s and
   * on every edge). While it is paused, closed or ended, the record IS the balance, and it
   * waits for a press on play. **Take a record before you pay it** (`take`): whoever removes
   * it owns the sats, so two tabs can never send the same ones.
   *
   * A key per record and not one list: two tabs write at the same time, and a list read and
   * written back would lose the other's entry. The bare key is the record of a version
   * before 2026-12-22. `parseStreamBalance` refuses a record that is not whole: this value
   * becomes a payment.
   */
  streamPending: {
    list: (): Array<{ id: string; balance: StreamBalance }> => safeKeys()
      .filter((k) => k === KEYS.streamPending || k.startsWith(`${KEYS.streamPending}:`))
      .flatMap((k) => {
        const balance = parseStreamBalance(safeGet(k));
        return balance ? [{ id: k.slice(KEYS.streamPending.length + 1), balance }] : [];
      }),
    has: (id: string): boolean => safeGet(streamPendingKey(id)) !== null,
    set: (id: string, b: StreamBalance) => safeSet(streamPendingKey(id), JSON.stringify(b)),
    /** Remove it, and say whether it was there and is gone. On false, pay nothing. */
    take: (id: string): boolean => {
      const key = streamPendingKey(id);
      if (safeGet(key) === null) return false;
      safeRemove(key);
      return safeGet(key) === null;
    },
  },

  /** "Streamed sats" on Settings › Nostr: who signs the public record of each streamed payment, per account
   *  (`recordAs`, lib/nostr/quiet-record-run.ts, is the one reader that decides by it). */
  streamRecordAs: {
    /** Null: not chosen yet, which sends nothing, as "None" does. Signed out there is no `self`. */
    get: (npub: string | null): RecordAs | null => {
      const v = safeGet(identityKey(KEYS.streamRecordAs, npub));
      return v === 'site' || v === 'none' || (v === 'self' && npub) ? v as RecordAs : null;
    },
    /** What still waits was made under the choice before, so it never goes out. */
    set: (npub: string | null, v: RecordAs | null): boolean => {
      const key = identityKey(KEYS.streamRecordAs, npub);
      if (storage.streamRecordAs.get(npub) !== v) storage.streamRecords.drop(npub);
      if (v === null) safeRemove(key);
      const landed = v === null ? safeGet(key) === null : safeSet(key, v);
      streamRecordAsObservable.notify();
      return landed;
    },
  },

  /** The public records of streamed payments that wait (`lib/nostr/quiet-record-run.ts`), oldest
   *  first. **Taken away before the signer is asked**: whoever takes it, asks, once. */
  streamRecords: {
    /** The oldest first. With no `npub`: of every account. */
    list: (npub?: string | null): Array<{ id: string; record: WaitingRecord }> => safeKeys()
      .filter((k) => k.startsWith(`${KEYS.streamRecord}:`))
      .flatMap((k) => {
        const record = readWaitingRecord(safeGet(k));
        return record && (npub === undefined || record.npub === npub) ? [{ id: k.slice(KEYS.streamRecord.length + 1), record }] : [];
      })
      .sort((a, b) => a.record.at - b.record.at),
    set: (id: string, r: WaitingRecord): boolean => safeSet(`${KEYS.streamRecord}:${id}`, JSON.stringify(r)),
    /** Remove it, and say whether it was there and is gone. On false, ask and send nothing. */
    take: (id: string): boolean => {
      const key = `${KEYS.streamRecord}:${id}`;
      if (safeGet(key) === null) return false;
      safeRemove(key);
      return safeGet(key) === null;
    },
    drop: (npub: string | null) => { for (const { id } of storage.streamRecords.list(npub)) storage.streamRecords.take(id); },
  },

  /**
   * The shares of streamed payments that did not arrive, newest first (`MissedShare`, lib/v4v/stream-ledger.ts).
   * Per account, like the log below: another person on this browser neither sees nor pays them.
   *
   * **Take the list before you pay it** (`take`): a payment of it is made only by whoever took it off the disk, so
   * two presses, or two tabs, pay it once. One key and not one for each entry, because the press takes them all.
   */
  streamMissed: {
    list: (npub: string | null | undefined): MissedShare[] => readMissed(safeGet(identityKey(KEYS.streamMissed, npub)), Date.now()),
    add: (npub: string | null | undefined, more: readonly MissedShare[]) => {
      if (more.length) safeSet(identityKey(KEYS.streamMissed, npub), JSON.stringify(addMissed(storage.streamMissed.list(npub), more, Date.now())));
    },
    /** All of them, off the disk. None when they are gone already, or do not go: then pay nothing. */
    take: (npub: string | null | undefined): MissedShare[] => {
      const key = identityKey(KEYS.streamMissed, npub);
      const all = storage.streamMissed.list(npub);
      safeRemove(key);
      return safeGet(key) === null ? all : [];
    },
  },

  /**
   * Settled streaming runs, per npub — the user's "what did streaming cost me"
   * record, newest first.
   *
   * **Separate from `boosts` on purpose.** That log is capped at 200 AND is
   * rendered into the global Nostr feed as the user's own sends; six settlements
   * an hour would both evict real boosts within a day and bury the feed under
   * ambient background payments nobody chose to publish.
   */
  streamed: {
    get: (npub: string | null | undefined): StreamedEntry[] => {
      const raw = safeGet(identityKey(KEYS.streamedPrefix, npub));
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as StreamedEntry[]) : [];
      } catch {
        return [];
      }
    },
    add: (npub: string | null | undefined, entry: StreamedEntry) => {
      const list = storage.streamed.get(npub);
      safeSet(
        identityKey(KEYS.streamedPrefix, npub),
        JSON.stringify([entry, ...list].slice(0, STREAMED_CAP)),
      );
    },
  },

  /**
   * Where each unfinished podcast episode was left, keyed by `resumeKey` in
   * lib/resume-position.ts — the only caller, and the place the rules live.
   * This layer validates and caps, nothing more.
   *
   * **Device-wide, not per-npub.** Where a file stopped playing describes this
   * device's player, the way `bmb:ep_order` describes its list, and a position
   * saved while signed out must still be there after a sign-in.
   *
   * **Not a cache, so not evictable.** No request can rebuild it. The cap keeps
   * it small (about 150 bytes an entry), and a full store evicts note blobs
   * before it touches this.
   *
   * A malformed entry is DROPPED on read rather than failing the whole map: one
   * bad field must not cost the listener every other episode's place.
   */
  resumePositions: {
    get: (): Record<string, ResumeEntry> => {
      const raw = safeGet(KEYS.resume);
      if (!raw) return {};
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out: Record<string, ResumeEntry> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (isResumeEntry(v)) out[k] = { t: v.t, d: v.d, at: v.at };
        }
        return out;
      } catch {
        return {};
      }
    },
    /** Keeps the RESUME_CAP most recently written entries. Returns whether the
     *  value reached disk. */
    set: (map: Record<string, ResumeEntry>): boolean => {
      const entries = Object.entries(map);
      const kept = entries.length > RESUME_CAP
        ? entries.sort((a, b) => b[1].at - a[1].at).slice(0, RESUME_CAP)
        : entries;
      return safeSet(KEYS.resume, JSON.stringify(Object.fromEntries(kept)));
    },
  },

  /**
   * Which version of an episode plays here: what the listener PICKED with the Audio | Video
   * switch, and which videos failed by themselves. The rules are in lib/store.ts
   * (`startsWithPicture`, `soundInstead`), the only caller; this layer validates, caps, and
   * drops a failure after a day. Written at the press, never on the way out: iOS throws a
   * page away with no `pagehide`.
   */
  playAs: {
    get: (): StoredPlayAs => {
      let raw: { picks?: unknown; fails?: unknown } | null = null;
      try { raw = JSON.parse(safeGet(KEYS.playAs) ?? 'null'); } catch { /* as none */ }
      const now = Date.now();
      return {
        picks: keptEntries(raw?.picks, ({ v, at }) => (v === 'audio' || v === 'video' ? { v, at: at as number } : null)),
        fails: keptEntries(raw?.fails, ({ why, at }) => (
          (why === 'slow' || why === 'kind' || why === 'none' || why === 'heard') && Math.abs(now - (at as number)) < FAIL_HOLD_MS
            ? { why, at: at as number } : null)),
      };
    },
    /** Returns whether the value reached disk. */
    set: ({ picks, fails }: StoredPlayAs): boolean => safeSet(KEYS.playAs, JSON.stringify({
      picks: newest(shortKeys(picks), PICKS_CAP),
      fails: newest(shortKeys(fails), FAILS_CAP),
    })),
  },

  /**
   * Podcast episodes this device played to the end: `resumeKey` → epoch ms of
   * the finish. Written by lib/resume-position.ts when it drops a finished
   * episode's resume entry, and read only to draw a PLAYED mark.
   *
   * **Device-wide and not evictable**, for the reasons `resumePositions` gives:
   * no request can rebuild it. About 80 bytes an entry, so the cap keeps it
   * near 80 KB. A malformed entry is dropped on read, not the map.
   */
  playedEpisodes: {
    get: (): Record<string, number> => {
      const raw = safeGet(KEYS.played);
      if (!raw) return {};
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
        }
        return out;
      } catch {
        return {};
      }
    },
    /** Keeps the PLAYED_CAP most recent finishes. Returns whether the value
     *  reached disk. */
    set: (map: Record<string, number>): boolean => {
      const entries = Object.entries(map);
      const kept = entries.length > PLAYED_CAP
        ? entries.sort((a, b) => b[1] - a[1]).slice(0, PLAYED_CAP)
        : entries;
      return safeSet(KEYS.played, JSON.stringify(Object.fromEntries(kept)));
    },
  },

  /**
   * The "Up Next" listen queue, per npub (`:guest` signed out).
   *
   * **An ARRAY, not a `Record`, because the order is the data.** Every other
   * per-npub user value here is keyed by guid; this one is a list the listener
   * reorders by hand, and a keyed object would leave that order to whatever
   * `Object.keys` returns.
   *
   * **A user decision, not a cache**, so deliberately absent from
   * `EVICTABLE_PREFIXES`. Nothing on the network can rebuild a queue somebody
   * assembled, which is the whole membership test for that list. The
   * consequence runs the other way too and is worth knowing: because it is not
   * evictable, a queue write on a full store will evict `bmb:social:*` /
   * `bmb:feed:*` to fit. That is the correct precedence — a cache never
   * displaces a setting — and it is why the cap in `lib/util.ts` matters.
   *
   * **The cap is on ADDS, never here.** Two devices that join their queues
   * ("Sync my queue") can hold more than 50 together, and a cut at 50 in this
   * read or write deleted the rest without a word.
   *
   * The read REFUSES a row with no audio or no show. An older schema or a
   * hand-edited value would otherwise put a dead track in the player, which
   * reports as playing and is silent — the same refusal `isPlayableRow` makes
   * one level up, kept here as well because this is the one input that does not
   * come from the app. One row without audio stays: an item another device queued
   * that this one could not load yet (`unresolved`, with both its guids). It is
   * shown as "could not load", and no walk of the queue plays it.
   */
  listenQueue: {
    get: (npub: string | null | undefined): QueueItem[] => {
      const raw = safeGet(identityKey(KEYS.listenQueuePrefix, npub));
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return (parsed as QueueItem[])
          .filter((i) => typeof i?.podcast?.id === 'number'
            && (!!i.episode?.enclosureUrl || (!!i.episode?.unresolved && !!i.episode.guid && !!i.episode.podcastGuid)))
          // A copy from disk names no payee: `<Player>` asks the feed on play.
          .map(withoutStoredValue);
      } catch {
        return [];
      }
    },
    /** Returns whether the value reached DISK. `persistQueue` in lib/store.ts
     *  must not drop that answer: a queue held only in `safeSet`'s memory
     *  mirror works all session and is gone on the next load, which presents as
     *  "it forgot my queue", never as a storage fault. */
    set: (npub: string | null | undefined, v: QueueItem[]): boolean =>
      safeSet(
        identityKey(KEYS.listenQueuePrefix, npub),
        JSON.stringify(v),
      ),
    /**
     * Emptying a bucket is a REMOVAL, not a write of `[]`.
     *
     * `set(npub, [])` goes through `safeSet`, which on a full or blocked store
     * returns false and parks the value in the memory mirror — leaving the old
     * bytes on disk to be read back on the next load. `get` returns `[]` for a
     * missing key, so this is identical on a healthy store and correct on a sick
     * one. The sign-out path in `<NostrAuth>` is the caller that needs it: its
     * whole job there is that the `:guest` queue must not come back, and it was
     * dropping `safeSet`'s answer.
     */
    clear: (npub: string | null | undefined) =>
      safeRemove(identityKey(KEYS.listenQueuePrefix, npub)),
  },

  /**
   * Bookmarks for a clip (docs/ui.md, "Bookmarks for a clip"). **DEVICE-wide**, for
   * `bmb:resume`'s reason: they are made signed out too, and a sign-out leaves them.
   * lib/clip-bookmarks.ts is the only caller.
   */
  clipBookmarks: {
    /** `npub`: the list of an account that syncs it (`owner` in lib/clip-bookmarks.ts). */
    get: (npub: string | null): BookmarkStore => {
      try { return readBookmarks(JSON.parse(safeGet(clipBookmarksKey(npub)) ?? 'null')); } catch { return noBookmarks(); }
    },
    /** Returns whether the value reached DISK: the line on the screen says when it did not. */
    set: (v: BookmarkStore | null, npub: string | null): boolean => (
      v ? safeSet(clipBookmarksKey(npub), JSON.stringify(v)) : (safeRemove(clipBookmarksKey(npub)), true)),
  },

  /**
   * The play history on the Listen tab: podcast episodes this device played for
   * a minute, newest first (`addToHistory` in lib/util.ts owns the order, the
   * dedupe and the cap; this only stores and validates).
   *
   * **DEVICE-wide, not per-npub**, for `bmb:resume`'s reason: it describes this
   * device's player, and the use it exists for — listen to a few, then go back
   * and boost them — includes listening signed out and signing in to boost.
   * There is no `:guest` bucket to adopt and no account switch to get wrong.
   *
   * **Not a cache**, so not in `EVICTABLE_PREFIXES`: no request can rebuild
   * what somebody listened to. The cap is the queue's, so this can never
   * outweigh the queue on disk.
   *
   * The read refuses a row with no audio, no show or no time, for the queue's
   * reason — the one input here that does not come from the app — and a row
   * with a non-number `at` would sort and render as "NaN ago".
   */
  playHistory: {
    get: (): HistoryItem[] => {
      const raw = safeGet(KEYS.playHistory);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return (parsed as HistoryItem[])
          .filter((h) => !!h?.episode?.enclosureUrl
            && typeof h?.podcast?.id === 'number'
            && Number.isFinite(h?.at))
          .slice(0, PLAY_HISTORY_CAP)
          // A copy from disk names no payee, see `listenQueue.get`.
          .map(withoutStoredValue);
      } catch {
        return [];
      }
    },
    /** Returns whether the value reached DISK; the store keeps that answer. */
    set: (v: HistoryItem[]): boolean =>
      safeSet(KEYS.playHistory, JSON.stringify(v.slice(0, PLAY_HISTORY_CAP))),
    /** A REMOVAL, not a write of `[]` — `listenQueue.clear` says why. */
    clear: () => safeRemove(KEYS.playHistory),
  },

  /**
   * The playback diagnostic log (`lib/playback-log.ts`), oldest line first.
   *
   * On disk rather than in memory because the case it exists for is a page
   * the OS stopped or discarded while the screen was off: the lines written
   * before that are the evidence, and memory does not outlive it. Lines that
   * fail `isPlaybackLogLine` are dropped on read, so a value from an older
   * format cannot reach a bug report.
   */
  playbackLog: {
    get: (): string[] => {
      const raw = safeGet(`${KEYS.playbackLogPrefix}:device`);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((l): l is string => typeof l === 'string' && isPlaybackLogLine(l))
          .slice(-PLAYBACK_LOG_CAP);
      } catch {
        return [];
      }
    },
    set: (lines: string[]): boolean =>
      safeSet(`${KEYS.playbackLogPrefix}:device`, JSON.stringify(lines.slice(-PLAYBACK_LOG_CAP))),
    clear: () => safeRemove(`${KEYS.playbackLogPrefix}:device`),
  },

  /**
   * The episode last in the player — `revealNowPlaying` puts it back, paused,
   * on the next load. Without it a reload landed on the listen queue's HEAD
   * (`revealQueue`), which is not what somebody who tapped a feed row, or a
   * later queue row, was listening to.
   *
   * Stored as a queue item is (`trimForQueue`), and validated on read for the
   * queue's reason: it is the one input here that does not come from the app.
   */
  nowPlaying: {
    get: (): QueueItem | null => {
      const raw = safeGet(KEYS.nowPlaying);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as QueueItem;
        // A copy from disk names no payee, see `listenQueue.get`. This one goes
        // straight into `current` (`revealNowPlaying`), and `<Player>` then asks.
        return parsed?.episode?.enclosureUrl && typeof parsed?.podcast?.id === 'number'
          ? withoutStoredValue(parsed)
          : null;
      } catch {
        return null;
      }
    },
    set: (v: QueueItem): boolean => safeSet(KEYS.nowPlaying, JSON.stringify(v)),
    /** Sign-out on alpha only, with a synced item (`forgetSyncedItem`). */
    clear: () => safeRemove(KEYS.nowPlaying),
  },

  /**
   * The list that owned the episode in `bmb:now_playing` — the shuffle, or the
   * playing album's or playlist's rows — so `revealNowPlaying` puts ⏮/⏭ back
   * with the song (docs/ui.md, "A resume keeps the list"). `useNowPlaying` is
   * the one writer, `revealNowPlaying` the one reader.
   *
   * The read is `readPlayList` (lib/util.ts): per entry, no value block, and
   * capped, because this is input like every key here. The write is
   * `packPlayList`, which drops the value blocks and keeps a window around the
   * playing row for a list longer than `PLAY_LIST_CAP`.
   */
  playList: {
    get: (): PlayList | null => {
      const raw = safeGet(KEYS.playList);
      if (!raw) return null;
      try {
        return readPlayList(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    /** Returns whether it reached DISK — `nowPlaying.set`'s contract. */
    set: (list: PlayList, current: { episode: Episode; podcast: Podcast }): boolean =>
      safeSet(KEYS.playList, JSON.stringify(packPlayList(list, current))),
    /** A REMOVAL, never a write of nothing: `listenQueue.clear`'s reason. */
    clear: () => safeRemove(KEYS.playList),
  },

  /**
   * What this device has already shown you, per favorited show.
   *
   * The read is TOLERANT per entry and the write is not: a malformed or
   * half-written mark is dropped and the rest survive, because refusing the
   * whole map because one entry is wrong would re-announce every episode of
   * every show — the wall this feature exists to avoid.
   *
   * Not `getTimed`/`setTimed`. Those expire the whole cell on a TTL, and an
   * EXPIRED mark set is worse than no mark set: it re-offers a week of
   * episodes the reader already dismissed.
   */
  newEpisodeMarks: {
    get: (npub: string | null | undefined): NewEpisodeMarks => {
      const raw = safeGet(identityKey(KEYS.newMarksPrefix, npub));
      if (!raw) return { checkedAt: 0, marks: {} };
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return { checkedAt: 0, marks: {} };
        const marks: Record<string, number> = {};
        for (const [guid, v] of Object.entries(parsed.marks ?? {})) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) marks[guid] = v;
        }
        // Same per-entry rule as the marks. A bad entry is a show asked for
        // its latest episode once more, which costs one request and nothing else.
        const seeded: Record<string, number> = {};
        for (const [guid, v] of Object.entries(parsed.seeded ?? {})) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) seeded[guid] = v;
        }
        // Per ENTRY, like the marks above and for the same reason: refusing
        // the whole array over one bad row empties a list the reader has not
        // seen yet, and the next pass cannot rebuild it — the marks have
        // already moved past those episodes.
        //
        // The two fields tested are the two the section cannot work without.
        // `feedId` is what `pruneNewRows` matches on and what the queue press
        // resolves through, and `datePublished` is what orders the list and
        // what a mark is made of. A row missing either is not a row this
        // surface can place. Deliberately NOT a whitelist of the rest: these
        // bytes were written by `trimForQueue` over our own API's answer, and
        // nothing here reaches an `href` — `<PodcastCover>` renders the two
        // image fields as an `<img src>`, which cannot execute.
        const rows: Episode[] = [];
        if (Array.isArray(parsed.rows)) {
          for (const r of parsed.rows) {
            if (!r || typeof r !== 'object') continue;
            if (typeof r.feedId !== 'number') continue;
            if (typeof r.datePublished !== 'number') continue;
            // A copy from disk names no payee, see `listenQueue.get`.
            rows.push(episodeWithoutValue(r as Episode));
            if (rows.length >= FAV_NEW_CAP) break;
          }
        }
        // Per entry again. A bad one is a playlist checked as if for the first
        // time: one row at most, never the whole list.
        const playlists: Record<string, PlaylistMark> = {};
        const secs = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
        for (const [guid, v] of Object.entries(parsed.playlists ?? {})) {
          const m = v as PlaylistMark | null;
          if (!m || typeof m !== 'object' || !secs(m.at)) continue;
          const wait = Object.entries(m.wait ?? {}).filter(([, at]) => secs(at));
          playlists[guid] = {
            at: m.at,
            ...(typeof m.seen === 'string' && { seen: m.seen }),
            ...(wait.length && { wait: Object.fromEntries(wait) }),
            ...(secs(m.next) && { next: m.next }),
            ...(secs(m.fails) && { fails: m.fails }),
          };
        }
        return {
          checkedAt: typeof parsed.checkedAt === 'number' ? parsed.checkedAt : 0,
          marks,
          playlists,
          listsLeft: typeof parsed.listsLeft === 'number' ? parsed.listsLeft : 0,
          rows,
          uncovered: Number.isInteger(parsed.uncovered) && parsed.uncovered > 0 ? parsed.uncovered : 0,
          failed: parsed.failed === true,
          // The NEWEST keys — `capDismissed` — or the row just removed is the one
          // forgotten.
          dismissed: Array.isArray(parsed.dismissed)
            ? capDismissed(parsed.dismissed.filter((k: unknown) => typeof k === 'string'))
            : undefined,
          seeded,
        };
      } catch {
        return { checkedAt: 0, marks: {} };
      }
    },
    /** Returns whether the value reached DISK, and the caller must not drop
     *  that answer: marks held only in `safeSet`'s memory mirror work all
     *  session and are gone on the next load, so the same episodes come back
     *  announced as new. That presents as the feature being broken, never as a
     *  storage fault — the same contract `favorites` and `listenQueue` carry. */
    set: (npub: string | null | undefined, v: NewEpisodeMarks): boolean => {
      const ok = safeSet(
        identityKey(KEYS.newMarksPrefix, npub),
        // TRIMMED here rather than at the caller, so every writer gets it.
        // `description` on a Podcast Index record is routinely a kilobyte of
        // show notes and this section renders none of it, so keeping it would
        // multiply a not-evictable key by about twenty for nothing. Same
        // helper, and the same denylist reasoning, as the listen queue.
        JSON.stringify(
          v.rows ? { ...v, rows: v.rows.slice(0, FAV_NEW_CAP).map(trimForQueue) } : v,
        ),
      );
      newEpisodeMarksChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => newEpisodeMarksChanged.subscribe(fn),
  },

  /**
   * Podcasts › Recommended's podroll copy, per account (`bmb:podrecs`). Read
   * through `parsePodrollCache`, which checks it as it checks an answer: a bad
   * entry is dropped, never trusted. `set` returns whether it reached disk.
   */
  podrollRecs: {
    get: (npub: string | null | undefined): PodrollCache | null => {
      const raw = safeGet(identityKey(KEYS.podrollRecsPrefix, npub));
      if (!raw) return null;
      try {
        return parsePodrollCache(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    set: (npub: string | null | undefined, v: PodrollCache): boolean =>
      safeSet(identityKey(KEYS.podrollRecsPrefix, npub), JSON.stringify(v)),
  },

  /**
   * The NEW MUSIC section's record — see `bmb:newmusic` in KEYS and
   * `lib/new-music.ts`. Read PER ENTRY, like `newEpisodeMarks`: one bad row or
   * one bad artist must not empty a list the reader has not read, nor turn
   * every artist into a first look.
   */
  newMusic: {
    get: (npub: string | null | undefined): NewMusicRecord => {
      const empty: NewMusicRecord = { checkedAt: 0, seen: {}, checked: {}, rows: [] };
      const raw = safeGet(identityKey(KEYS.newMusicPrefix, npub));
      if (!raw) return empty;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
        const seen: Record<string, string[]> = {};
        if (parsed.seen && typeof parsed.seen === 'object') {
          for (const [g, v] of Object.entries(parsed.seen)) {
            if (Array.isArray(v)) seen[g] = v.filter((k): k is string => typeof k === 'string').slice(-NEW_MUSIC_SEEN_CAP);
          }
        }
        const checked: Record<string, number> = {};
        if (parsed.checked && typeof parsed.checked === 'object') {
          for (const [g, v] of Object.entries(parsed.checked)) {
            if (typeof v === 'number' && Number.isFinite(v) && v > 0) checked[g] = v;
          }
        }
        const rows: NewMusicRow[] = [];
        if (Array.isArray(parsed.rows)) {
          for (const r of parsed.rows) {
            const row = coerceNewMusicRow(r);
            if (row) rows.push(row);
            if (rows.length >= NEW_MUSIC_CAP) break;
          }
        }
        return {
          checkedAt: typeof parsed.checkedAt === 'number' && Number.isFinite(parsed.checkedAt) ? parsed.checkedAt : 0,
          seen,
          checked,
          rows,
          dismissed: Array.isArray(parsed.dismissed)
            ? capKeys(parsed.dismissed.filter((k: unknown) => typeof k === 'string'), NEW_MUSIC_DISMISSED_CAP)
            : undefined,
          uncovered: Number.isInteger(parsed.uncovered) && parsed.uncovered > 0 ? parsed.uncovered : 0,
          // Lost, a playlist maker counts as an artist again until the next
          // pass reads it — no row is ever shown from it in between.
          makers: Array.isArray(parsed.makers)
            ? parsed.makers.filter((g: unknown): g is string => typeof g === 'string')
            : undefined,
        };
      } catch {
        return empty;
      }
    },
    /** Returns whether the value reached DISK — the `newEpisodeMarks` contract:
     *  a `seen` list held only in memory is gone on the next load, and every
     *  artist's whole listing then counts as a first look again. Rows are
     *  written through `coerceNewMusicRow`, so a full `Podcast` handed in
     *  (description, value block, podroll) never reaches this key. */
    set: (npub: string | null | undefined, v: NewMusicRecord): boolean => {
      const ok = safeSet(
        identityKey(KEYS.newMusicPrefix, npub),
        JSON.stringify({
          ...v,
          rows: v.rows.slice(0, NEW_MUSIC_CAP).map(coerceNewMusicRow).filter(Boolean),
          dismissed: v.dismissed ? capKeys(v.dismissed, NEW_MUSIC_DISMISSED_CAP) : undefined,
        }),
      );
      newMusicChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => newMusicChanged.subscribe(fn),
  },

  /**
   * The New rows this device has SHOWN on /podcasts and /music/for-you — see `bmb:new_seen` in KEYS.
   * The New tab's number is the painted rows less these (`lib/use-new-counts.ts`).
   * Read per entry and capped at the row caps, so a tampered value cannot grow
   * past what the lists can hold; a bad value reads as nothing seen, which
   * shows the number again and loses nothing.
   */
  newSeen: {
    get: (npub: string | null | undefined): NewSeen => {
      const empty: NewSeen = { episodes: [], music: [] };
      const raw = safeGet(identityKey(KEYS.newSeenPrefix, npub));
      if (!raw) return empty;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
        const keys = (v: unknown, cap: number) =>
          Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && k.length > 0).slice(-cap) : [];
        return { episodes: keys(parsed.episodes, FAV_NEW_CAP), music: keys(parsed.music, NEW_MUSIC_CAP) };
      } catch {
        return empty;
      }
    },
    /** Returns whether the value reached disk. A mark held only in memory
     *  brings the number back on the next load, over rows already looked at. */
    set: (npub: string | null | undefined, v: NewSeen): boolean => {
      const ok = safeSet(
        identityKey(KEYS.newSeenPrefix, npub),
        JSON.stringify({ episodes: v.episodes.slice(-FAV_NEW_CAP), music: v.music.slice(-NEW_MUSIC_CAP) }),
      );
      newSeenChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => newSeenChanged.subscribe(fn),
  },

  /** Artists followed on THIS device (♡ ARTIST) — see `bmb:artists` in KEYS.
   *  `set` returns whether the value reached disk and notifies `subscribe`. */
  artistFollows: {
    get: (npub: string | null | undefined): Record<string, ArtistFollow> => {
      const raw = safeGet(identityKey(KEYS.artistFollowsPrefix, npub));
      if (!raw) return {};
      try { return coerceArtistFollows(JSON.parse(raw)); } catch { return {}; }
    },
    set: (npub: string | null | undefined, v: Record<string, ArtistFollow>): boolean => {
      const ok = safeSet(identityKey(KEYS.artistFollowsPrefix, npub), JSON.stringify(coerceArtistFollows(v)));
      artistFollowsChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => artistFollowsChanged.subscribe(fn),
  },

  /** EARLIER on /podcasts — see `bmb:earlier` in KEYS. `set` returns whether it
   *  reached disk; lib/earlier-episodes.ts keeps the list when it did not. */
  earlierEpisodes: {
    get: (npub: string | null | undefined): EarlierRecord => {
      const empty: EarlierRecord = { rows: [], filled: {}, missed: {} };
      const raw = safeGet(identityKey(KEYS.earlierPrefix, npub));
      if (!raw) return empty;
      try {
        const p = JSON.parse(raw);
        const times = (o: unknown) => Object.fromEntries(
          Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'number' && v > 0),
        ) as Record<string, number>;
        const text = (v: unknown) => v === undefined || typeof v === 'string';
        const rows: EarlierRow[] = [];
        for (const r of Array.isArray(p?.rows) ? p.rows : []) {
          if (!r || typeof r !== 'object' || typeof r.title !== 'string') continue;
          if (![r.guid, r.image, r.enclosureUrl, r.enclosureType, r.viaPlaylist, r.podcastGuid, r.feedTitle].every(text)) continue;
          const row = packEarlierRow(r as EarlierRow);
          if (row) rows.push(row);
          if (rows.length >= EARLIER_CAP) break;
        }
        return { rows, filled: times(p?.filled), missed: times(p?.missed) };
      } catch { return empty; }
    },
    set: (npub: string | null | undefined, v: EarlierRecord): boolean =>
      safeSet(identityKey(KEYS.earlierPrefix, npub), JSON.stringify(v)),
  },

  /** Names and pictures of followed artists — see `bmb:artist_faces` in KEYS.
   *  `put` merges over what is on DISK, field by field, so a page and a check
   *  pass that both write keep each other's answers. */
  artistFaces: {
    get: (npub: string | null | undefined): Record<string, ArtistFace> => {
      const raw = safeGet(identityKey(KEYS.artistFacesPrefix, npub));
      if (!raw) return {};
      try { return coerceArtistFaces(JSON.parse(raw)); } catch { return {}; }
    },
    put: (npub: string | null | undefined, faces: Record<string, ArtistFace>): boolean => {
      const next = storage.artistFaces.get(npub);
      for (const [g, f] of Object.entries(faces)) {
        const k = g.toLowerCase();
        next[k] = { ...next[k], ...f };
      }
      const ok = safeSet(identityKey(KEYS.artistFacesPrefix, npub), JSON.stringify(coerceArtistFaces(next)));
      artistFacesChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => artistFacesChanged.subscribe(fn),
  },

  /** Playlists favorited on THIS device until PI lists them — see `bmb:devfavs` in KEYS.
   *  `set` returns whether the value reached disk and notifies `subscribe`. */
  deviceFavorites: {
    get: (npub: string | null | undefined): Record<string, DeviceFavorite> => {
      const raw = safeGet(identityKey(KEYS.deviceFavoritesPrefix, npub));
      if (!raw) return {};
      try { return coerceDeviceFavorites(JSON.parse(raw)); } catch { return {}; }
    },
    set: (npub: string | null | undefined, v: Record<string, DeviceFavorite>): boolean => {
      const ok = safeSet(identityKey(KEYS.deviceFavoritesPrefix, npub), JSON.stringify(coerceDeviceFavorites(v)));
      deviceFavoritesChanged.notify();
      return ok;
    },
    subscribe: (fn: () => void) => deviceFavoritesChanged.subscribe(fn),
  },

  /** Favorites are namespaced by npub; signed-out users use `:guest`. */
  favorites: {
    get: (npub: string | null | undefined): Record<string, FavoritePodcast> => {
      const raw = safeGet(identityKey(KEYS.favoritesPrefix, npub));
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object'
          ? (parsed as Record<string, FavoritePodcast>)
          : {};
      } catch {
        return {};
      }
    },
    /** Returns whether the value reached DISK. See `persistFavorites` in
     *  lib/store.ts for why a caller must not drop that answer. */
    set: (npub: string | null | undefined, v: Record<string, FavoritePodcast>): boolean =>
      safeSet(identityKey(KEYS.favoritesPrefix, npub), JSON.stringify(v)),
  },

  /** Favorited episodes, keyed by item guid. Same npub namespacing as favorites. */
  favoriteEpisodes: {
    get: (npub: string | null | undefined): Record<string, FavoriteEpisode> => {
      const raw = safeGet(identityKey(KEYS.favoriteEpisodesPrefix, npub));
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object'
          ? (parsed as Record<string, FavoriteEpisode>)
          : {};
      } catch {
        return {};
      }
    },
    /** Returns whether the value reached DISK — same contract as `favorites`. */
    set: (npub: string | null | undefined, v: Record<string, FavoriteEpisode>): boolean =>
      safeSet(identityKey(KEYS.favoriteEpisodesPrefix, npub), JSON.stringify(v)),
  },

  /**
   * What this device last agreed with the kind:10333 favorites list on.
   *
   * It answers the one question a SECOND writer to a shared replaceable event
   * must answer and a single writer never faces: an entry on the relay and
   * absent from local state is either something another app added, or something
   * this device just unfavorited. Prefer the relay and unfavoriting silently
   * stops working; prefer local state and you delete the other app's entries.
   *
   * Losing it is not fatal — an empty baseline yields no removals, so the next
   * publish is a pure union — but it does mean one unfavorite fails to
   * propagate. So it is a setting, not a cache, and never appears in
   * EVICTABLE_PREFIXES.
   *
   * **It starts EMPTY, and is deliberately NOT seeded from the two pre-10333
   * keys.** Those describe a different event at a different address. Carrying
   * them over asserts that this device published those ids *to the 10333 list*,
   * which it never did — so any entry sitting on 10333 that this device did not
   * write reads as "mine, and I removed it" and gets deleted on the first
   * publish. That shipped for one build and deleted a real album favorite that
   * existed only on the other app's side: the id was in the old baseline, absent
   * from local, and the merge did exactly what a truthful baseline would have
   * meant.
   *
   * Empty is both safe and correct here. Safe, because an empty baseline yields
   * no removals — the first publish is a pure union. Correct, because a removal
   * this device made before the cutover was already propagated to the OLD list;
   * it has no pending removals against a list it has never written to. The only
   * cost is that an unfavorite made between hydration and the first successful
   * publish waits for the next toggle, which is recoverable in a way that
   * deleting another app's entry is not.
   */
  favBaseline: {
    get: (npub: string | null | undefined): FavoritesBaseline =>
      readBaseline(safeGet(identityKey(KEYS.favBaselinePrefix, npub))) ?? { feeds: [], items: [] },
    set: (npub: string | null | undefined, v: FavoritesBaseline) => {
      safeSet(identityKey(KEYS.favBaselinePrefix, npub), JSON.stringify(v));
    },
  },
  /** The baseline from before the first save that only the app's own relay has (`agreedBefore`,
   *  favorites-sync.ts). Null: no such save. `sealed`: only its encrypted half waits still. */
  favBefore: {
    get: (npub: string): (FavoritesBaseline & { sealed: boolean }) | null => {
      const raw = safeGet(`${KEYS.favBeforePrefix}:${npub}`);
      const v = readBaseline(raw);
      return v && { ...v, sealed: JSON.parse(raw!)?.sealed === true };
    },
    set: (npub: string, v: (FavoritesBaseline & { sealed: boolean }) | null) => {
      if (v) safeSet(`${KEYS.favBeforePrefix}:${npub}`, JSON.stringify(v));
      else safeRemove(`${KEYS.favBeforePrefix}:${npub}`);
    },
  },

  /**
   * Where this account's favorites go: public tags, encrypted `content`, or
   * nowhere.
   *
   * THREE states plus absent, and absent is load-bearing — it means "never
   * chosen", which is what the first-favorite prompt asks about and what the
   * hydrator seeds from the wire. Collapsing it to a 'public' default would
   * publish a list before the user was ever offered the choice, which is the
   * one ordering this feature exists to get right.
   *
   * Per-npub, because it describes an identity's list rather than this machine.
   * `'off'` is the exception in spirit — it stops THIS device syncing — but it
   * still keys by npub so signing into a second account on the same browser
   * does not inherit a decision made about the first.
   */
  favPrivacy: {
    get: (npub: string | null | undefined): FavoritesPrivacy | null => {
      const v = safeGet(identityKey(KEYS.favPrivacyPrefix, npub));
      return v === 'public' || v === 'private' || v === 'off' ? v : null;
    },
    set: (npub: string | null | undefined, v: FavoritesPrivacy): boolean => {
      const landed = safeSet(identityKey(KEYS.favPrivacyPrefix, npub), v);
      favPrivacyObservable.notify();
      return landed;
    },
    clear: (npub: string | null | undefined) => {
      safeRemove(identityKey(KEYS.favPrivacyPrefix, npub));
      favPrivacyObservable.notify();
    },
  },

  /**
   * "This device is holding no favorites ON PURPOSE."
   *
   * An empty store beside a baseline that claims ids has two readings, and
   * until this key there was no way to tell them apart:
   *
   *   the store has not hydrated yet   → believing the baseline deletes the
   *                                      user's whole library (2026-08-21)
   *   the user unfavorited everything  → NOT believing it means the removal
   *                                      never publishes, and the next reload
   *                                      re-adopts every entry off the relay
   *
   * `baselineIsTrustworthy` refused both, which made the second impossible:
   * "delete all my favorites" silently did nothing and they came back. This
   * records the difference at the only moment it is knowable — the removal
   * itself. An unhydrated store never calls `removeFavorite`, so a set flag is
   * proof of intent rather than an inference from state.
   *
   * Per-npub, and NOT evictable: losing it re-opens the bug it closes.
   */
  favCleared: {
    get: (npub: string | null | undefined): boolean =>
      safeGet(identityKey(KEYS.favClearedPrefix, npub)) === '1',
    set: (npub: string | null | undefined, on: boolean) => {
      if (on) safeSet(identityKey(KEYS.favClearedPrefix, npub), '1');
      else safeRemove(identityKey(KEYS.favClearedPrefix, npub));
    },
  },

  /**
   * The device escape hatch for the private half, ahead of
   * `PRIVATE_FAVORITES_ENABLED`. Set by `window.bmbEnablePrivateFavorites()`.
   */
  favPrivateOptIn: {
    get: (): boolean => safeGet(KEYS.favPrivateOptIn) === '1',
    set: (on: boolean) => {
      if (on) safeSet(KEYS.favPrivateOptIn, '1');
      else safeRemove(KEYS.favPrivateOptIn);
      favPrivacyObservable.notify();
    },
  },

  /**
   * The LIVE item in this tab's player when the page hid (docs/ui.md, "A
   * refresh picks a live stream back up"; Chad, 2026-11-22: "if you're
   * listening to a live stream and you hit refresh ... you want it to pick
   * back up"). `bmb:now_playing` never holds a live item, so without this a
   * refresh reopened whatever was in the player before the show. Ids only: the
   * reload reads the item from its feed again (`loadEpisodeFromFeed`), because
   * a copy from disk names no payee. sessionStorage, so a new tab or a tab
   * refreshed after 5 minutes (`LIVE_REFRESH_WINDOW_MS`) opens as a fresh load does.
   */
  liveRefresh: {
    get: (): LiveRefresh | null => {
      if (!isBrowser()) return null;
      try {
        const raw = sessionStorage.getItem(KEYS.liveRefresh);
        return raw ? readLiveRefresh(JSON.parse(raw), Date.now()) : null;
      } catch { return null; }
    },
    set: (v: LiveRefresh) => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.liveRefresh, JSON.stringify(v)); } catch { /* blocked or full: a refresh then opens as a fresh load */ }
    },
    clear: () => {
      if (!isBrowser()) return;
      try { sessionStorage.removeItem(KEYS.liveRefresh); } catch { /* blocked */ }
    },
  },

  /**
   * The same item for a COLD START (docs/ui.md, "A cold start: the first press"): the phone
   * ended the home-screen app, and sessionStorage went with it. It never starts by itself
   * and never opens the full-screen player, so only the ids and the time are kept.
   */
  liveLast: {
    get: (): LiveRefresh | null => {
      const raw = safeGet(KEYS.liveLast);
      if (!raw) return null;
      try {
        const v = readLiveRefresh(JSON.parse(raw), Date.now(), LIVE_LAST_WINDOW_MS);
        return v && { ...v, playing: false, expanded: false };
      } catch { return null; }
    },
    set: (v: Pick<LiveRefresh, 'feedId' | 'guid' | 'at'>) => { safeSet(KEYS.liveLast, JSON.stringify(v)); },
    clear: () => safeRemove(KEYS.liveLast),
  },

  /**
   * The IRC chat's held session ON THIS DEVICE, one per channel (docs/irc.md,
   * "A refresh is a drop"): the panel saves it when the chat is joined and
   * when the page hides, and the next page on that show resumes it with
   * `HOLD RESUME` instead of registering again (Chad, 2026-11-22: "if you
   * refresh the page, you should come back with your nick and chat").
   *
   * localStorage, not sessionStorage (it was until 2026-11-24): Chad joined
   * #MMO as BMB, closed the app, opened it again, typed BMB, and got "That
   * nick is taken" — his own held chat had it, and the tab-scoped copy that
   * could resume it died with the app. The cost, accepted in the hold plan:
   * the next person to open that show's chat in the same browser, while the
   * hold lasts, goes into this chat. A second window that resumes takes the
   * session over (close 4001), as before, and the window that lost it never
   * clears it (`clear` matches the token).
   *
   * It holds the hold token, which resumes the listener's IRC session: never
   * put it in a URL (the gateway logs URLs). Read back through
   * `readHoldSnapshot`, field by field, because the token goes to the gateway
   * and the rows to the screen. Through `safeSet`, and NOT evictable: a dropped
   * copy is exactly the "taken" nick it exists to prevent.
   */
  ircHold: {
    get: (channel: string): IrcHoldSnapshot | null => {
      const raw = safeGet(ircHoldKey(channel));
      if (!raw) return null;
      try {
        const v = readHoldSnapshot(JSON.parse(raw));
        return v && v.channel.toLowerCase() === channel.toLowerCase() ? v : null;
      } catch { return null; }
    },
    /** Whether it reached disk. With no room for the rows it keeps the token alone: the nick still comes back, and the resume replays what the service kept. */
    set: (v: IrcHoldSnapshot): boolean => {
      const key = ircHoldKey(v.channel);
      if (safeSet(key, JSON.stringify({ ...v, rows: v.rows.slice(-MAX_SAVED_ROWS) }))) return true;
      return safeSet(key, JSON.stringify({ ...v, rows: [] }));
    },
    /**
     * Forget the channel's saved hold. With `token`, only when it is that
     * session's: another window that resumed the session (or started one of
     * its own) saves under the same key, and must keep it.
     */
    clear: (channel: string, token?: string) => {
      const key = ircHoldKey(channel);
      if (token !== undefined) {
        const raw = safeGet(key);
        let saved: unknown = null;
        try { saved = raw ? JSON.parse(raw) : null; } catch { /* unreadable: ours to drop */ }
        if (saved && typeof saved === 'object' && (saved as { token?: unknown }).token !== token) return;
      }
      safeRemove(key);
    },
    /** Drop every channel's saved hold that is past `holdSnapshotFresh` (6 h) or unreadable. */
    prune: (nowMs: number) => {
      for (const key of safeKeys()) {
        if (!key.startsWith(`${KEYS.ircHoldPrefix}:`)) continue;
        let v: IrcHoldSnapshot | null = null;
        try { v = readHoldSnapshot(JSON.parse(safeGet(key) ?? 'null')); } catch { /* unreadable */ }
        if (!v || !holdSnapshotFresh(v, nowMs)) safeRemove(key);
      }
    },
  },

  /**
   * The NWC URI parked across a same-account sign-out → sign-in inside one tab.
   *
   * sessionStorage, not localStorage, and deliberately so: it dies with the tab,
   * which is the whole reason it's an acceptable place to hold a **spending
   * credential** at all. That's why it doesn't go through safeGet/safeSet —
   * those read and write localStorage, and the memory mirror would outlive the
   * window this value is allowed to exist in.
   *
   * It IS here rather than inline, because the key was hand-written as a
   * template literal in four places across two files. CLAUDE.md's rule — every
   * `bmb:*` access through a typed helper — was written for localStorage and
   * this slipped through the gap. The stakes are the reason it matters: the
   * remove in the disconnect path is what stops a wallet the user disconnected
   * coming back on the next sign-in, and it was one character away from no
   * longer matching the writer, with nothing to catch the mismatch.
   */
  nwcSessionUri: {
    get: (npub: string | null | undefined): string | null => {
      if (!isBrowser()) return null;
      try { return sessionStorage.getItem(identityKey(KEYS.nwcUriSessPrefix, npub)); } catch { return null; }
    },
    set: (npub: string | null | undefined, uri: string) => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(identityKey(KEYS.nwcUriSessPrefix, npub), uri); } catch { /* blocked */ }
    },
    clear: (npub: string | null | undefined) => {
      if (!isBrowser()) return;
      try { sessionStorage.removeItem(identityKey(KEYS.nwcUriSessPrefix, npub)); } catch { /* blocked */ }
    },
  },

  /**
   * The in-flight Amber (NIP-55) request, and the result it comes back with.
   *
   * These exist because Amber returns a `callbackUrl` result by NAVIGATING to
   * it, which reloads the page and destroys the promise `invokeAmber`'s caller
   * is awaiting. Nothing in memory survives that, so the request has to be
   * recognisable on the other side of the load.
   *
   * localStorage, NOT sessionStorage, and that was decided by measurement
   * rather than taste. The first version used sessionStorage, reasoning a
   * request should die with the tab. On a Pixel 6 against a real https origin,
   * **Brave opens Amber's callback in a NEW TAB** — tab count went 15 to 16 —
   * and sessionStorage is per-tab, so the pending record was never there. The
   * callback page said so honestly and offered a manual paste, which is the
   * right failure, but it is still a failure: the automatic path never ran.
   *
   * THE PRICE OF localStorage IS THAT THIS REACHES DISK, so the rule that
   * replaces the tab lifetime is: **neither key may ever hold a secret.**
   * `amberPending` carries no payload at all, and `amberResult` is gated by
   * `AMBER_PERSISTABLE_TYPES` — a decrypt result is the user's PLAINTEXT and is
   * refused rather than written.
   *
   * `get` is defensive in the `streamPending` style — every field is checked and
   * anything malformed reads as absent. The input is attacker-reachable: any
   * page or app can navigate to /amber-callback, and a half-written record must
   * fail closed rather than match something.
   */
  amberPending: {
    get: (): AmberPending | null => {
      const raw = safeGet(KEYS.amberPending);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw) as Record<string, unknown>;
        const { rid, type, ts } = v;
        if (typeof rid !== 'string' || !/^[0-9a-f]{32}$/.test(rid)) return null;
        if (typeof type !== 'string' || !type) return null;
        if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
        // `origin` is optional: it records the route to return to, and a record
        // written before it existed is still a usable one.
        const origin = typeof v.origin === 'string' ? v.origin : undefined;
        const standalone = v.standalone === true ? true : undefined;
        return { rid, type: type as AmberPending['type'], ts, origin, standalone };
      } catch {
        return null;
      }
    },
    set: (pending: AmberPending) => { safeSet(KEYS.amberPending, JSON.stringify(pending)); },
    clear: () => { safeRemove(KEYS.amberPending); },
  },

  /**
   * The rid of the Amber request THIS TAB dispatched, if any.
   *
   * sessionStorage on purpose, and it answers the one question `amberPending`
   * cannot: that record is localStorage, so every window of the origin reads
   * it. sessionStorage survives a same-origin navigation inside one tab and is
   * absent in a newly opened one. So on /amber-callback, a rid that matches the
   * pending record means the callback REPLACED the window that asked; anything
   * else means it landed somewhere that window cannot see.
   *
   * That is the distinction `standalone` alone gets wrong. A Trusted Web
   * Activity matches `(display-mode: standalone)` AND takes the https callback
   * into its own window — measured on a Pixel 6, where the callback resolved to
   * CustomTabActivity with `document.referrer` = `android-app://<pkg>/` and
   * `matchMedia('(display-mode: standalone)').matches` was true. A display-mode
   * test alone therefore tells that window to park an answer and wait for a
   * second window that does not exist.
   *
   * A request id and nothing else. No secret may go here.
   */
  amberTab: {
    get: (): string | null => {
      if (!isBrowser()) return null;
      try { return sessionStorage.getItem(KEYS.amberTab); } catch { return null; }
    },
    set: (rid: string) => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.amberTab, rid); } catch { /* blocked */ }
    },
    clear: () => {
      if (!isBrowser()) return;
      try { sessionStorage.removeItem(KEYS.amberTab); } catch { /* blocked */ }
    },
  },

  amberResult: {
    get: (): AmberParkedResult | null => {
      const raw = safeGet(KEYS.amberResult);
      if (!raw) return null;
      try {
        const v = JSON.parse(raw) as Record<string, unknown>;
        const { rid, type, value, ts } = v;
        if (typeof rid !== 'string' || !/^[0-9a-f]{32}$/.test(rid)) return null;
        // Re-checked on the way OUT as well as in: a value already on disk from
        // an older build must not become readable by widening the set later.
        if (typeof type !== 'string' || !AMBER_PERSISTABLE_TYPES.has(type)) return null;
        if (typeof value !== 'string' || !value) return null;
        if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
        return { rid, type: type as AmberPending['type'], value, ts };
      } catch {
        return null;
      }
    },
    /**
     * Park a result. Returns false — and writes NOTHING — for a type whose
     * result is not safe to put on disk. This is the guard that keeps the
     * localStorage decision honest; do NOT move it to the call site, because
     * the caller that gets it wrong will be a future one adding a type to
     * RESUMABLE_TYPES without reading any of this.
     */
    set: (result: AmberParkedResult): boolean => {
      if (!AMBER_PERSISTABLE_TYPES.has(result.type)) return false;
      // Hand back whether the value actually REACHED DISK, rather than a bare
      // `true`. On a full or blocked store `safeSet` falls back to the memory
      // mirror, which no other window can read and which fires no `storage`
      // event — so the window that asked waits out its timeout while this page
      // claims the sign-in landed. The caller's refusal screen is the honest
      // answer, and it still shows the raw value for a manual paste.
      return safeSet(KEYS.amberResult, JSON.stringify(result));
    },
    /** Read and delete in one step. A parked result is single-use: leaving it
     *  behind would let a stale answer resolve a later request. */
    take: (): AmberParkedResult | null => {
      const got = storage.amberResult.get();
      storage.amberResult.clear();
      return got;
    },
    clear: () => { safeRemove(KEYS.amberResult); },
    /**
     * Run `fn` when ANOTHER window of this origin parks a result.
     *
     * The `storage` event fires in every other same-origin window when a key
     * is written, and never in the writer — which is exactly the shape of the
     * callback: it lands in a browser tab while the window that asked is a
     * home-screen app that never reloads. Without this that window waits out
     * its 60 s and reports "Amber did not respond" over a sign-in that
     * completed. Only a WRITE is reported; the `clear` that `take` performs is
     * ignored, so the consumer of one result cannot wake the others.
     */
    subscribe: (fn: () => void): (() => void) => {
      if (typeof window === 'undefined') return () => {};
      const onStorage = (e: StorageEvent) => {
        if (e.key === KEYS.amberResult && e.newValue) fn();
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    },
  },

  /** The Android package that opened this tab, per lib/launcher.ts. sessionStorage: the answer belongs to the tab. */
  launcher: {
    get: (): string | null => {
      if (!isBrowser()) return null;
      try { return sessionStorage.getItem(KEYS.launcher); } catch { return null; }
    },
    set: (pkg: string) => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.launcher, pkg); } catch { /* blocked */ }
    },
  },
  /** The step to an artist page that is under way (lib/page-step.ts).
   *  sessionStorage: offline the router loads a DOCUMENT for it, and it belongs
   *  to this tab. `take` reads it once. */
  pageStep: {
    put: (v: { url: string; from: { path: string; label: string } }) => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.pageStep, JSON.stringify({ ...v, at: Date.now() })); } catch { /* blocked */ }
    },
    take: (): { url: string; from: { path: string; label: string } } | null => {
      if (!isBrowser()) return null;
      try {
        const v = JSON.parse(sessionStorage.getItem(KEYS.pageStep) ?? 'null') as
          { url?: unknown; from?: { path?: unknown; label?: unknown }; at?: unknown } | null;
        sessionStorage.removeItem(KEYS.pageStep);
        // Same-origin paths only, and a step that never arrived goes stale.
        const local = (s: unknown): s is string => typeof s === 'string' && /^\/(?![/\\])/.test(s);
        if (!v || typeof v.at !== 'number' || Math.abs(Date.now() - v.at) > 60_000) return null;
        if (!local(v.url) || !local(v.from?.path) || typeof v.from?.label !== 'string') return null;
        return { url: v.url, from: { path: v.from.path, label: v.from.label } };
      } catch { return null; }
    },
  },
  launcherNoticeDismissed: {
    get: (): boolean => {
      if (!isBrowser()) return false;
      try { return sessionStorage.getItem(KEYS.launcherDismissed) === '1'; } catch { return false; }
    },
    set: () => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.launcherDismissed, '1'); } catch { /* blocked */ }
    },
  },

  /**
   * Client-side circuit breaker for Podcast Index metadata resolution.
   *
   * sessionStorage for the same reason as `nwcSessionUri` — it should survive a
   * reload (a PI outage doesn't end because someone refreshed) but not outlive
   * the tab.
   */
  piBreaker: {
    /** True while PI is considered usable. Fails OPEN: unreadable storage must not disable resolution. */
    isAlive: (): boolean => {
      if (!isBrowser()) return true;
      try { return sessionStorage.getItem(KEYS.piDead) !== '1'; } catch { return true; }
    },
    trip: () => {
      if (!isBrowser()) return;
      try { sessionStorage.setItem(KEYS.piDead, '1'); } catch { /* blocked */ }
    },
    reset: () => {
      if (!isBrowser()) return;
      try { sessionStorage.removeItem(KEYS.piDead); } catch { /* blocked */ }
    },
  },
};
