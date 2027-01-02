import { IS_ALPHA, IS_BETA, OWN_RELAY, PLACE_SYNC, SETTINGS_SITE, SITE_STAGE } from '@/lib/beta';
import { CLIPS_ON, CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { anyCollectOn, collectSwitches, foundTabOn } from '@/lib/community/collect-rules';
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { IRC_GATEWAY_URL, ircGatewayOk } from '@/lib/irc/shows';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from '@/lib/nostr-playlists-flag';
import { ONE_CHOICE } from '@/lib/nostr-send';
import { STREAM_RECEIPTS_OFFERED } from '@/lib/stream-receipts-flag';

/**
 * The features that stand behind a switch, and whether THIS site has them: `GET /api/site-features`
 * (docs/ops.md, "What is on where"). Public: plain names, no setting's name and no value.
 *
 * - `on` is the switch that the code itself asks, never a yes or no written here.
 * - An `id` is read by another program. Never rename one.
 * - NEVER IMPORT A `'use client'` FILE HERE. A route gets a stand-in for each of its values, and that
 *   stand-in is always true. So each switch is in a file of its own.
 *
 * `check:sitefeatures` is red for a switch that no line here has.
 */
export interface SiteFeature { id: string; name: string; on: boolean }

export const SITE: string = SITE_STAGE ?? 'www';

const COLLECT = collectSwitches(process.env);

export const SITE_FEATURES: readonly SiteFeature[] = [
  { id: 'clips', name: 'Clips', on: CLIPS_ON },
  { id: 'clip-videos', name: 'Save a clip as a video', on: CLIPS_ON },
  { id: 'clip-bookmarks', name: 'Bookmarks for a clip', on: CLIPS_ON },
  { id: 'bookmark-sync', name: 'My clip bookmarks on all my devices', on: IS_ALPHA && CLIPS_ON },
  { id: 'clips-nostr', name: 'Post a clip to Nostr', on: CLIP_EVENTS_ON },
  { id: 'queue-sync', name: 'My queue on all my devices', on: IS_ALPHA },
  { id: 'keep-place', name: 'My place in an episode on all my devices', on: PLACE_SYNC },
  { id: 'settings-sync', name: 'My settings on all my devices', on: SETTINGS_SITE !== null },
  { id: 'nostr-choice', name: 'One choice for what I post to Nostr', on: ONE_CHOICE },
  { id: 'streamed-record', name: 'A public record of streamed sats', on: IS_ALPHA },
  { id: 'stream-no-name', name: 'Stream sats with no name', on: IS_ALPHA },
  { id: 'did-not-arrive', name: 'Streamed sats that did not arrive: try again', on: IS_ALPHA },
  { id: 'own-relay', name: 'The app’s own Nostr relay', on: OWN_RELAY !== null },
  { id: 'favorites-repair', name: 'Old copies of my favorites are updated', on: IS_ALPHA },
  { id: 'playlist-maker', name: 'Make a playlist', on: COMMUNITY_PLAYLISTS_ON },
  { id: 'nostr-playlists', name: 'Playlists on Nostr only', on: NOSTR_PLAYLISTS_ON },
  { id: 'playlist-pointers', name: 'Tell Nostr apps about a playlist', on: COMMUNITY_PLAYLISTS_ON && NOSTR_PLAYLIST_POINTERS_ON },
  { id: 'collected-playlists', name: 'Playlists from other apps', on: anyCollectOn(COLLECT) },
  { id: 'found-playlists', name: 'Found playlists in the admin dashboard', on: foundTabOn(COLLECT, IS_BETA) },
  { id: 'live-chat-irc', name: 'IRC chat on live shows', on: ircGatewayOk(IRC_GATEWAY_URL) },
  { id: 'stream-receipts', name: 'Receipts for streamed sats (paused)', on: STREAM_RECEIPTS_OFFERED },
];
