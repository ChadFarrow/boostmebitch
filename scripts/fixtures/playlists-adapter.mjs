// This app's kind 32333 reader, in the five functions PC20-Nostr's playlist
// vectors drive (`conformance/playlists-adapter.d.ts`, `playlists.test.mjs`).
//
//   PC20_PLAYLISTS_ADAPTER=<this file> node --test <PC20-Nostr>/conformance/playlists.test.mjs
//
// `npm run check:playlistconformance` runs it. A thin shim over the SHIPPING
// modules, never a copy: the reader is lib/playlist-pointer.ts, and a feed's
// channel is read by `playlistFeedFacts` (lib/feed-xml.ts), as the trust route
// and the collector read it (lib/playlist-trust.ts).

import { classifyPlaylist, newestVersions, playlistDeleted, eventTrust, pointersForGuid } from '../../lib/playlist-pointer.ts';
import { playlistFeedFacts } from '../../lib/feed-xml.ts';

export const classify = (ev) => classifyPlaylist(ev);

export const newest = (events) => newestVersions(events);

export const isDeleted = (ev, kind5s = []) => playlistDeleted(ev, kind5s);

/** `response` is `{status, body}`, or null when the fetch never answered. */
export const trust = (ev, response) => eventTrust(ev, response && typeof response.status === 'number'
  ? { status: response.status, facts: response.status === 200 && typeof response.body === 'string' ? playlistFeedFacts(response.body) : null }
  : null);

export const forGuid = (events, guid, knownFeedUrl = null) => pointersForGuid(events, guid, knownFeedUrl ?? null);
