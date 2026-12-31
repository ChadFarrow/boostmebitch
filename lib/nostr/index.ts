// Barrel re-export so callers can keep using `@/lib/nostr` after the split.
// New code can import from the specific submodule (`@/lib/nostr/favorites`)
// for clearer dependency graphs.

export {
  loginWithExtension,
  loginWithAmber,
  loginWithBunker,
  loginWithNostrConnect,
  loginWithLocalKey,
  loginWithNsec,
  restoreAmberSigner,
  restoreBunkerSigner,
  startBunkerRevive,
  checkSignerLink,
  startLocalRestore,
  subscribeLocalKeyWait,
  endSession,
  clearAmberSigner,
  clearBunkerSigner,
  clearLocalSigner,
  shortNpub,
  coerceProfileMetadata,
  type BunkerRestoreResult,
  type SignerCheck,
  type NostrIdentity,
  type ProfileMetadata,
} from './auth';

export { isAmberActive, canSignUnattended, getNip44, listDecryptDefault, listDecryptOnLoadOk, subscribeSigner } from './signer';
// Exported for abandonRestoredSession: dropping the polyfill without wiping
// the stored key (which is what clearLocalSigner does).
export { deactivateLocalSigner } from './signer';
export { isKeyEphemeral } from './local-key-store';
export { newSession, onSessionEnd, sessionEndText } from './session-end';
export { isGoogleAuthConfigured } from './google-auth';
export { isLikelyAndroid, isLikelyIOS, normalizeAmberPubkey } from './amber';
export {
  bunkerRefusal,
  bunkerRequestTooLarge,
  subscribeBunkerHealth,
  subscribeBunkerApproval,
  cancelBunkerApprovalWait,
  subscribeBunkerRestore,
  clearPendingBunkerAttempts,
  looksLikeBunkerInput,
  nostrConnectUri,
  nostrConnectReady,
  hasPendingNostrConnect,
  type BunkerApprovalStage,
  type BunkerRestoreStage,
} from './bunker';
export {
  claveOpenLink,
  claveUniversalLink,
  CLAVE_APP_STORE_URL,
} from './clave';
export { primalConnectUrl, PRIMAL_PLAY_URL } from './primal';

export { fetchProfile, fetchProfileDetailed, fetchRawProfile, publishProfile } from './profile';

export {
  DEFAULT_RELAYS,
  fetchRelayList,
  resolvePublishRelays,
} from './relays';

export {
  fetchAllPodcastNotes,
  fetchPodcastNotes,
  fetchEpisodeNotes,
  fetchSocialInteractThread,
  fetchBoostsSentBy,
  fetchBoostsReceivedBy,
  fetchZapsReceivedBy,
  fetchProfilesFor,
  quotedEventIds,
  noteFromEvent,
  notePerson,
  isPodcastComment,
  type DiscoveredNote,
  type ReceivedZap,
} from './discover';

export { parseZapReceipt, zapSats, type ZapReceipt } from './zap-receipt';
export type { Nip73Refs } from './zap-request';
export { mintSummaryReceipt, type QuotedZapReceipt } from './zap-summary-receipt';

export {
  useNostrFeed, useVisibleNotes, visibleNotes, LocalNoteSink, type AddLocalNote,
  NotesOfShow, SpamReplies, useSpamReplyIds, spamReplyIdsIn,
} from './use-feed';
export { mutedWordHit } from './reply-spam';

// The read index (services/nostr-index). Every one of these returns null when
// there is no index, it is unreachable, or it holds nothing — never an empty
// array, which would read as "there are none".
export {
  indexedGlobalNotes,
  indexedPodcastNotes,
  indexedEpisodeNotes,
  indexedBoostsSentBy,
  indexedBoostsReceivedBy,
  indexedZapsReceivedBy,
  indexedLiveStreams,
} from './index-client';

export { useViewerReposts } from './viewer-state';

export {
  publishBoostNote,
  publishBoostNoteViaSite,
  noteNpubs,
  receiptRefUrls,
  siteLandingUrl,
} from './boost-notes';
export { STAMP_FAILURE_TEXT, type SiteNoteState, type StampFailure } from '../site-stamp';

export {
  type PublishedNote,
  SignStoppedError,
  WrongSignerError,
} from './publish';

export {
  overOwn,
  ownWordOnly,
  FAVORITES_KIND,
  LIST_ALT,
  showId,
  itemId,
  looksLikeFeedGuid,
  parseShowGuid,
  parseItemGuid,
  identifierKind,
  parseFavoritesList,
  groupLocalFavorites,
  mergeFavoritesList,
  tagsFromList,
  baselineFrom,
  baselineHalf,
  baselineForHalves,
  encodePrivateFavorites,
  decodePrivateFavorites,
  planFavoritesPublish,
  partitionList,
  fetchFavoritesList,
  publishFavoritesTags,
  syncFavorites,
  withdrawFavorites,
  PRIVATE_FAVORITES_ENABLED,
  PRIVATE_PLAINTEXT_MAX,
  PRIVATE_PLAINTEXT_WARN,
  type FavoriteEntry,
  type FavoritesBaseline,
  type FavoritesPrivacy,
  type FavoritesRead,
  type ListHalf,
  type LocalList,
  type ParsedList,
  type PublishReason,
  type SyncOptions,
} from './favorites';

// `scheduleSyncFavorites` deliberately isn't here any more: every favorites
// cycle has to be both debounced and queued, and a scheduler that skipped the
// queue was a second way in. Use `requestFavoritesSync`.
export {
  favoritesMode,
  seedFavoritesMode,
  privateFavoritesEnabled,
  unattendedDecryptOk,
  onFavoritesModeNeeded,
  localFavoriteEntries,
  localFavoriteList,
  requestFavoritesSync,
  serializeFavoritesCycle,
  storeFavoritesBaseline,
  markHeldPrivate,
  movePrivateToPublic,
  addAsPublic,
  syncFavoritesNow,
  syncFavoritesNowDetailed,
  withdrawThisDevice,
  type FavoritesCycleOutcome,
} from './favorites-sync';

export {
  fetchEncryptedMnemonic,
  fetchEncryptedMnemonicDetailed,
  readSparkBackup,
  decryptSparkBackup,
  publishEncryptedMnemonic,
  restampSparkBackup,
  recordSparkBackup,
  forgetSparkBackup,
  sparkBackupOn,
  backUpSparkWallet,
  removeSparkBackup,
  type SparkRestampOutcome,
  fetchEncryptedNwc,
  fetchEncryptedNwcDetailed,
  publishEncryptedNwc,
  deleteEncryptedNwc,
  readNwcBackupHead,
  backupIsAnotherDevices,
  type NwcBackupHead,
} from './wallet-backup';

export { sendRemovals } from './own-list';
export { nowSyncState, removeNowPlaying, setNowSync, testSigner, type NowSyncState } from './now-playing';
export { bookmarkSyncState, removeBookmarkList, testBookmarkSigner, type BookmarkSyncState } from './bookmark-list';
export { queueSwitchFor, queueSyncState, testQueueSigner, type QueueSyncState } from './queue-list';

export {
  hydrateSettings,
  removeSettingsFromNostr,
  recordLastRail,
  recordFavoritesPrivacy,
  tryFavoritesPrivacy,
} from './settings-backup';

export {
  favoriteFromPodcast, favoritesShowsResolved, hydrateFavorites, keepFavoritesOnRelays,
  removePrivateFavoritesHere, restorePrivateFavorites, startFavoritesReadRetry,
} from './favorites-hydrator';

export {
  MUTES_KIND,
  emptyMuteState,
  fetchMutedPubkeys,
  unionMutedPubkeys,
  classifyMuteContent,
  parseMuteTags,
  type MuteListState,
  type MuteCipher,
} from './mutes';

export { hydrateMutes, startMutesReadRetry } from './mutes-hydrator';

export {
  fetchNostrLiveEvents,
  fetchLiveStreamByAddr,
  fetchLatestStreamByPubkey,
  streamNaddr,
  resolveStreamV4V,
  resolveStreamV4VRetrying,
  streamToEpisode,
  streamToPodcast,
  streamIdOf,
  parseStreamId,
  isLiveStreamId,
  liveHostShareUrl,
  LIVE_STREAM_RELAYS,
  type NostrLiveStream,
  type StreamV4V,
} from './live-streams';

export { subscribeLiveChat, publishLiveChat, streamChatAddr } from './live-chat';
