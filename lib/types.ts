// Podcasting 2.0 value block types — mirrors the spec, not Podcast Index's exact JSON shape

export interface ValueRecipient {
  name?: string;
  type: 'node' | 'lnaddress' | string;
  address: string;        // node pubkey for keysend, ln-addr for lnaddress
  customKey?: string;
  customValue?: string;
  split: number;          // weight, not percent
  fee?: boolean;
}

export interface ValueBlock {
  type: 'lightning' | string;
  method: 'keysend' | 'lnaddress' | string;
  suggested?: string;     // BTC, e.g. "0.00000005000"
  recipients: ValueRecipient[];
}

export interface ValueTimeSplitRemoteItem {
  feedGuid: string;
  itemGuid?: string;
  medium?: string;
}

export interface ValueTimeSplit {
  startTime: number;
  duration: number;
  remoteStartTime?: number;
  remotePercentage?: number;   // % of sats going to remoteItem (rest goes to episode value block)
  remoteItem?: ValueTimeSplitRemoteItem;
  // Populated by /api/value-splits after resolution:
  value?: ValueBlock | null;
  title?: string;
  image?: string;
  feedId?: number;
  /** The remote item's PARENT FEED title — the album the track belongs to, not
   *  the show playing it. Carried so a track favorite can record it:
   *  `<FavTrackHeart>` writes a `FavoriteEpisode` whose `podcastTitle` is this,
   *  and without it a freshly-favorited track sits on the favorites list with no
   *  album name until Podcast Index re-resolves it on some later load. */
  feedTitle?: string;
  /**
   * The ARTIST — the parent feed's `author`, and display-only.
   *
   * Podcast Index carries it on the FEED record and not on the episode one, so
   * it costs a second lookup and is filled in only where a surface names the
   * song to a person: `<LivePlayedTracks>` today. A block's own `title` is the
   * track, `feedTitle` is the album, and neither of them answers "who is this?"
   * — a single-track album feed titles itself after the song, so on the live
   * played list every row read as a bare track name with nothing saying whose
   * it was.
   *
   * **Nothing may key off it or pay it.** It is a string a feed wrote about
   * itself; the payees are `value.recipients` and the identity of the track is
   * `remoteItem`. Absent whenever the lookup missed, failed, or was never made,
   * which is ordinary — a surface renders what it has and says nothing more.
   */
  artist?: string;
  /**
   * The remote item's OWN length in seconds, from Podcast Index or its feed. A
   * marker's `duration` is hand-written and can be wrong by days, so this is what
   * decides how long a song holds 1× (`musicHoldSpans`). Absent whenever no lookup
   * knew it. **Nothing may pay by it.**
   */
  trackDuration?: number;
  /**
   * The remote feed's own `medium`, from its Podcast Index record. Absent when the
   * lookup missed, failed or was never made. Not `remoteItem.medium`, which is what
   * the HOST declared and which streaming labels read; see `withFeedMediums`. A
   * track favorite falls back to it only when the host declared none
   * (`trackFavoriteMedium`). **It never picks who is paid.** It is one proof that a
   * window is a song, which picks between the listener's own two streaming amounts
   * (`isProvenSong`).
   */
  feedMedium?: string;
  /**
   * The remote item's own `<podcast:transcript>` — the song's lyrics — and its
   * MIME type, from the same Podcast Index record that named its title (the best
   * timed one, `pickBestTranscript`). Cue times count from the start of the
   * TRACK; `cuesOnShowClock` (lib/transcript.ts) moves them onto the show's.
   * Absent when the record names none, or the lookup missed or was never made.
   * Display-only.
   */
  transcriptUrl?: string;
  transcriptType?: string;
  episodeGuid?: string;
  /**
   * The feed guid that actually CONTAINS this track, when resolution learned
   * that `remoteItem.feedGuid` isn't it. Three states, and all three are load-
   * bearing for `<FavTrackHeart>`:
   *
   *   - `undefined` — nothing learned. Fall back to `remoteItem.feedGuid`; a
   *     favorite recorded against it may be a placeholder until Podcast Index
   *     crawls the item, which is ordinary and self-healing.
   *   - a string — the real album guid: recovered by walking a publisher feed,
   *     or the album's guid of today when its feed changed it
   *     (`RENUMBERED_ALBUMS`, lib/moved-feeds.ts). Use it in place of
   *     `remoteItem.feedGuid`.
   *   - `null` — the host's `feedGuid` points at a PUBLISHER feed and the album
   *     it led to declares no guid of its own. There is no resolvable parent to
   *     record, so no favorite may be offered: `/episodes/byguid` needs a real
   *     `podcastguid`, and a favorite published to the shared kind:10333 list
   *     without one can never be opened, here or in any other app. Same rule
   *     `<FavEpisodeHeart>` already applies to an episode with no parent feed.
   */
  parentFeedGuid?: string | null;
}

/**
 * One entry from a Podcasting 2.0 `<podcast:chapters>` JSON file.
 *
 * **It lives here rather than in `lib/chapters.ts` so `lib/util.ts` can name
 * it.** `mergeEpisodeContents` interleaves chapters with `ValueTimeSplit`
 * windows, and `lib/chapters.ts` is a `'use client'` module that already
 * imports `isMusicMedium` from `lib/util.ts` — importing back would be a cycle,
 * and would put a React module on the import graph of the one file that has to
 * stay loadable under `node --experimental-strip-types` for `check:vts`.
 * `lib/chapters.ts` re-exports it, so every existing import site is unchanged.
 */
export interface ChapterEntry {
  startTime: number;
  title?: string;
  img?: string;   // per-chapter artwork (Podcasting 2.0 chapters `img`)
  url?: string;   // per-chapter external link (chapters `url`)
  /** The file says `"toc": false`: this entry changes the picture and nothing
   *  else. It is never listed, marked, named or stepped to (`listedChapters`,
   *  `chapterPictureAt` in `lib/util.ts`). Absent on a normal chapter. */
  pictureOnly?: true;
}

// A single <podcast:funding> entry — a host's non-Lightning support link
// (Patreon, Buy Me a Coffee, etc.). `message` is the tag's text content, shown
// as a label/tooltip. Channel-scoped; PI indexes one, RSS may carry several.
export interface FundingLink {
  url: string;
  message?: string;
}

// A single <podcast:podroll> entry — another show the host recommends.
// Channel-scoped remote item (feedGuid/feedUrl, no itemGuid). Resolved to a
// full Podcast client-side via resolvePodcastByGuid.
export interface PodrollItem {
  feedGuid: string;
  feedUrl?: string;
}

// A Nostr identity a feed declares for itself via
// <podcast:txt purpose="nostr">npub1…</podcast:txt> — the show/artist at channel
// level, a specific track's artist at item level. Both forms are carried so
// consumers never have to re-decode: `npub` is what a note body mentions,
// `pubkey` is the hex a NIP-01 `p` tag needs. Validated at parse time in
// lib/pi.ts (nip19.decode), so a value that reaches here is a real npub.
export interface FeedNpub {
  npub: string;
  pubkey: string;
}

export interface Podcast {
  id: number;
  podcastGuid?: string;   // namespace UUID for NIP-73 podcast:guid:
  itunesId?: number;      // Apple Podcasts ID — used by pod.link smart-links
  title: string;
  author?: string;
  /** How many episodes or tracks Podcast Index counts in the feed. Display
   *  only ("8 tracks", "single"); absent when PI gave none. */
  episodeCount?: number;
  description?: string;
  /** RSS channel <image><url>. Often the publisher's preferred art but may
   *  404 when self-hosted on a since-broken domain. */
  image?: string;
  /** RSS <itunes:image>, mirrored by PI under `artwork`. Tried as a
   *  second-chance source when `image` fails to load. */
  artwork?: string;
  url?: string;           // RSS feed URL
  medium?: string;        // podcast:medium (e.g. 'music', 'publisher')
  generator?: string;     // PI's copy of <generator>; the DEMU search lane reads it (lib/demu.ts)
  value?: ValueBlock | null;
  /** True when Podcast Index lists a value block for this show. A DISPLAY hint for
   *  the ⚡ V4V stamp and nothing else: it names nobody and opens no BOOST, so a
   *  show can carry it and still have no BOOST, because only its feed names a payee.
   *  Read it through `carriesV4V`. */
  v4vHint?: boolean;
  /** On a `medium=publisher` row of a TYPED search only: the mediums its
   *  remoteItems name (`parsePublisherMediums`), which decide the choice it is
   *  listed under (`matchesSearchType`). Absent means unread or unnamed, and
   *  such a publisher stays under PODCASTS, the residual bucket. */
  publisherMediums?: string[];
  podroll?: PodrollItem[]; // <podcast:podroll> — host-recommended shows (from RSS)
  /** The ARTIST (publisher) feed this album's channel names — either the
   *  spec's `<podcast:publisher>` wrapper or Wavlake's bare
   *  `<podcast:remoteItem medium="publisher">` (`parsePublisherRef`). From RSS
   *  only. Naming it is not resolving it: Podcast Index often does not hold
   *  it, so `<ArtistFollowChip>` follows it on this device only and never
   *  writes it to the shared favorites list. */
  publisherFeed?: { feedGuid: string; feedUrl: string };
  funding?: FundingLink[]; // <podcast:funding> — non-Lightning support links
  nostrNpubs?: FeedNpub[]; // <podcast:txt purpose="nostr"> — the show's own npub(s), from RSS
  /** Synthetic feed parsed directly from raw RSS because it isn't in Podcast
   *  Index — a preview so a publisher can see how a test feed displays before
   *  submitting it to PI. Carries a negative `id` (`-fnvHash(url)`) and no
   *  `podcastGuid`, which disables favorite/share/Nostr and URL mirroring. */
  isPreview?: boolean;
  /** A Nostr playlist (kind 32333, `url` is its naddr) that is the copy of this RSS
   *  feed (its `r` tag): it is not "Nostr only" (lib/nostr/playlists.ts). */
  nostrCopyOf?: string;
}

export interface SocialInteract {
  uri: string;          // nostr: URI (note1, nevent1)
  accountId?: string;   // npub of the account that posted it
  priority?: number;
}

// A Podcasting 2.0 <podcast:alternateEnclosure> — an alternate rendition of the
// same episode (e.g. a video version, or a different bitrate/codec). Each block
// carries one or more <podcast:source uri> mirrors; we keep the first usable
// source. Used to offer a "Video" playback option alongside the audio enclosure.
export interface AlternateEnclosure {
  /** MIME type from the `type` attr, e.g. "video/mp4" or "audio/mpeg". */
  type?: string;
  /** Human label from the `title` attr, e.g. "Video". */
  title?: string;
  /** Chosen media URL — the first `<podcast:source uri>` (mirror). */
  source: string;
  /** Byte length from the `length` attr, if present. */
  length?: number;
  /** Bitrate (bits/s) from the `bitrate` attr, if present. */
  bitrate?: number;
  /** Pixel height for video variants (`height` attr), if present. */
  height?: number;
  /** `default="true"` — the publisher's preferred rendition. */
  default?: boolean;
  /** The `rel` attr. Absent or `default`: the same programme as the enclosure. Another word
   *  ("Behind the Scenes") names other content, which must never play as the episode. */
  rel?: string;
}

export interface Episode {
  id: number;
  guid?: string;          // episode GUID for NIP-73 podcast:item:guid:
  title: string;
  description?: string;
  contentEncoded?: string; // Sanitized HTML from RSS <content:encoded> — full show notes
  link?: string;          // Episode web page (RSS <link> / PI `link`) — full notes live here
  enclosureUrl: string;
  enclosureType?: string;
  /**
   * Byte length from RSS's `<enclosure length>`, mirrored by PI as
   * `enclosureLength`. Absent, 0 or plainly wrong on plenty of feeds, so it is
   * a HINT and never a fact: treat it as "roughly how big" and let the response
   * `Content-Length` be the number anything depends on.
   *
   * It exists because the download button spends the listener's bandwidth on a
   * feature that exists precisely because bandwidth is scarce — measured
   * 2026-09-09, Homegrown Hits episodes run 160–190 MB each. Saying so before
   * the press is the whole point; being a few percent out does not matter.
   */
  enclosureLength?: number;
  /** Podcasting 2.0 <podcast:alternateEnclosure> renditions (e.g. a video
   *  version). Parsed from RSS — PI doesn't index the tag. */
  alternateEnclosures?: AlternateEnclosure[];
  /** This item's own `<podcast:funding>` links. The namespace allows the tag
   *  in `<item>` as well as `<channel>`; an item without one falls back to
   *  `podcast.funding` where it is shown. Parsed from RSS through `httpUrl`. */
  funding?: FundingLink[];
  duration?: number;
  datePublished?: number;
  image?: string;
  feedId: number;
  feedTitle?: string;
  feedImage?: string;
  podcastGuid?: string;
  episode?: number | null;     // <podcast:episode> / <itunes:episode> if present
  season?: number | null;      // <podcast:season> if present (disc number for music)
  chaptersUrl?: string;        // PI exposes Podcasting 2.0 chapters JSON URL
  /** Chosen <podcast:transcript> URL — the best *timed* transcript for this
   *  episode (JSON > SRT > VTT), fetched + parsed client-side by lib/transcript.ts. */
  transcriptUrl?: string;
  /** MIME type of `transcriptUrl` so the parser knows the format. */
  transcriptType?: string;
  value?: ValueBlock | null;
  valueTimeSplits?: ValueTimeSplit[];
  socialInteract?: SocialInteract[];
  /**
   * Set ONLY on a placeholder row standing in for a `musicL` playlist track
   * that could not be turned into a real episode. The two values are not
   * interchangeable and must never be collapsed — see lib/pi-batch.ts:
   *
   *   'not-found'      Podcast Index answered, and does not hold this track.
   *                    A settled answer, cacheable, and the row says so.
   *   'could-not-ask'  We never got an answer (PI down, our own rate limit).
   *                    NOT evidence about the track: the response carrying one
   *                    of these is `no-store` and the row offers a retry.
   *
   * A row carrying this has an empty `enclosureUrl`, so every play control must
   * be suppressed rather than merely disabled.
   */
  unresolved?: 'not-found' | 'could-not-ask';
  /**
   * The album and the artist of a playlist's track, for the SEARCH BOX of the list and for nothing
   * else: never shown, never a name in a payment or a note. They come from the StableKraft
   * database (`lib/playlist-db-map.ts`), a crawl that can be months old. `feedTitle` is what a
   * payment and the player read, and those rows leave it empty.
   */
  searchText?: string;
  /**
   * The `<podcast:txt purpose="episode">` caption this row sat under in a
   * playlist, when the feed published one. A HEADING, not an identifier: it is
   * free text the playlist author wrote, it is not unique, and nothing may key
   * off it. Absent on every non-playlist row, and on playlists that publish no
   * markers (the LocalBitcoiners list publishes none; Greatest Hits publishes
   * play counts instead — see `playlistPlays`).
   *
   * It rides on the row rather than in a separate groups array so that a page
   * appended by "load more" carries its own captions — the heading logic is then
   * a comparison with the previous row and works across page boundaries with no
   * extra state to keep in sync.
   */
  playlistGroup?: string;
  /**
   * The `<podcast:txt purpose="playcount">` marker this row sat under in a
   * playlist — how many times the curator's shows played the track. The
   * Greatest Hits list is ordered by it, and the list renders a heading above
   * each run ("24 PLAYS · 1 TRACK", see `PlayGroup`). A number parsed off the
   * marker, never its text (`PlaylistItemRef.plays`); absent on every
   * non-playlist row and on playlists that publish no such marker. Rides on
   * the row for the same "load more" reason `playlistGroup` does: the heading
   * is a comparison with the previous row.
   */
  playlistPlays?: number;
  /**
   * NEW EPISODES only: the guid of the favorited podcast playlist that brought
   * this row. Its show is then often not a favorite, so this is what keeps the
   * row on the list (`pruneNewRows`) and what the row's line names.
   */
  viaPlaylist?: string;
  /** Podcast 2.0 <podcast:liveItem> status. Set on items returned by PI's
   *  /episodes/live endpoint. We filter out 'ended' upstream, so only
   *  'live' and 'pending' should ever reach the client. */
  liveStatus?: 'pending' | 'live' | 'ended';
  /** Scheduled start, unix seconds. */
  liveStartTime?: number;
  /** The live item's `end` attribute, unix seconds — the publisher's own
   *  declaration of when the broadcast finishes. Load-bearing because
   *  `status="live"` is a flag a human flips and humans forget: an `end` in the
   *  past means the show is over whatever the status says. See
   *  `liveBroadcastIsOver` (`lib/util.ts`). RSS-only; PI does not index it. */
  liveEndTime?: number;
  /** `<podcast:liveValue uri protocol>` inside the live item — a push channel
   *  the show broadcasts its current payment target on. This is what The Split
   *  Kit publishes, and it is how the live V4V music shows actually switch
   *  wallets; the RSS-rewriting signals below are the fallback. `uri` has
   *  already been through `httpUrl`. */
  liveValue?: { uri: string; protocol: string };
  /** A <podcast:remoteItem> published INSIDE this <podcast:liveItem> — the
   *  "now playing" pointer a live music show rewrites per track. There is no
   *  live valueTimeSplit tag (a live stream has no absolute time base to sync
   *  to); updating the live item is the convention that actually ships. */
  liveRemoteItem?: ValueTimeSplitRemoteItem;
  /** <podcast:valueTimeSplit> children found inside this live item. Kept
   *  separate from `valueTimeSplits` because their startTime/duration are
   *  meaningless for a live stream — only a lone entry is interpretable, as
   *  "now playing". See resolveLiveSplit. */
  liveValueTimeSplits?: ValueTimeSplit[];
  /** Nostr live streams only: the actual host's pubkey — the NIP-53 `p` tag
   *  with role "host", falling back to the event author. Platform-published
   *  streams (Shosho, zap.stream) are authored by the PLATFORM's key, so the
   *  `/live/<npub>` share link must be built from this, not from the stream
   *  id's author half. */
  liveHostPubkey?: string;
  /** Nostr live streams only: the keys a zap to this broadcast pays (the host,
   *  or the event's own `zap` splits). A receipt that pays anybody else is not
   *  part of the stream's total. */
  livePayeePubkeys?: string[];
  /** Why a Nostr live stream's `value` is null, when it is not simply "this
   *  host takes no boosts". Absent means `value` is authoritative.
   *
   *  'pending' — the host's kind:0 has not answered yet. The first paint of a
   *              stream happens before the read starts, so this is the state
   *              every broadcast passes through.
   *  'unread'  — the read was too degraded to believe a missing address.
   *
   *  BOOST is disabled in all three cases; only the SENTENCE differs, and that
   *  is the whole point. "Stream has no value block" over a stream we merely
   *  failed to read is a claim about somebody's money that we had not earned.
   *  Set by `streamToEpisode` from the `StreamV4V` it is handed, and to 'unread'
   *  by `markCurrentValueUnread` when an ordinary item's feed did not answer. */
  liveValueState?: 'pending' | 'unread';
  /** <podcast:txt purpose="nostr"> published inside this <item> — the track's
   *  or episode's own artist, distinct from the channel-level show npub. Both
   *  are tagged on a boost note; see lib/nostr/boost-notes.ts. */
  nostrNpubs?: FeedNpub[];
}

/**
 * One run of a play-count-ordered playlist: how many tracks sit under the
 * `<podcast:txt purpose="playcount">` marker for `plays`. Counted over the
 * WHOLE list by `/api/playlist`, in wire order, so a paged client can head
 * each run with a total it has not loaded yet.
 */
export interface PlayGroup { plays: number; tracks: number }

export interface Boostagram {
  app_name: string;
  app_version?: string;
  podcast?: string;
  episode?: string;
  feedID?: number;
  itemID?: number;
  url?: string;
  ts?: number;            // playback timestamp in seconds
  value_msat?: number;    // per-leg amount in msats (set per recipient in v4v/boost.ts)
  // The amount the listener TYPED, in msats, identical on every leg — bLIP-10:
  // "TOTAL … all splits together, before fees. The actual number someone
  // entered in their player". A valueTimeSplit redirect's track and show legs
  // both carry it; it is never a leg group's share, and never summed across
  // legs. Boost All types an amount PER TRACK, so that is its total.
  // → docs/money-boosts.md
  value_msat_total?: number;
  message?: string;
  sender_name?: string;
  sender_id?: string;     // nostr pubkey if signed in
  /** Where the recipient may send a reply boost back to. **Either a node
   *  pubkey or a lightning address** — the receiver tells them apart by the
   *  `@`, and resolves an address itself. `reply_custom_key` /
   *  `reply_custom_value` are the sub-account routing pair for a shared
   *  custodial node and go on the wire together or not at all; the key is a
   *  record NUMBER, because a receiver reading it as an integer treats a
   *  quoted one as absent and rejects the reply. All three are built by
   *  `replyFieldsFor` (lib/v4v/keysend-lookup.ts) and dropped entirely on an
   *  anonymous boost, like `sender_id` — a lightning address names its
   *  owner. */
  reply_address?: string;
  reply_custom_key?: number;
  reply_custom_value?: string;
  action: 'boost' | 'stream' | 'auto';
  name?: string;             // recipient name, set per leg in lib/v4v/boost.ts
  uuid?: string;             // unique boost ID — shared across all legs
  /** RSS <podcast:guid> (NIP-73). Inside a song window or a live redirect it is
   *  the TRACK's feed. The PLAYED feed's guid is deliberately not on this type —
   *  every key here is keysend-onion bytes — see `sendBoost`'s `feedGuid`. */
  remote_feed_guid?: string;
  episode_guid?: string;     // RSS item <guid>
  remote_item_guid?: string; // duplicate of episode_guid for aggregator compat
  /** The Split Kit's own correlation ids, echoed back when a live show's
   *  payment target came off its `<podcast:liveValue>` channel. Split Kit ties
   *  a payment to the block that earned it through these; the standard
   *  `remote_*_guid` fields above still carry the track, so nothing here
   *  replaces them. */
  eventGuid?: string;
  blockGuid?: string;
  eventAPI?: string;
  /**
   * EXPERIMENTAL. What the person chose about posting this payment to Nostr, so that a receiver
   * can respect it. `true`: the choice on the screen was to post ("My feed" and "Anonymous", or
   * the ticked box of somebody signed out). `false`: "Don't post", or the empty box, or "None"
   * for streamed payments. Absent: no such choice was on the screen. It records a choice and proves nothing, because nobody signs
   * it, and most apps never send it, so a payment without it is treated as always.
   *
   * Not optional, so each record that this app builds has to answer; `undefined` goes on no
   * wire. The value is the picker's at the press, never a fixed word (`check:zapreceipt`).
   * → docs/money-boosts.md, "The person's choice about posting"
   */
  nostr: boolean | undefined;
}

/**
 * An NWC leg's payment hash, and what to send to pay that same hash again: the
 * keysend with the preimage the app made for it, or the same BOLT11. Paying the
 * same hash is what makes a retry safe — a node that already took a payment for
 * it refuses a second one. See docs/money-boosts.md, "The unanswered wallet".
 */
export interface NwcLegCheck {
  paymentHash: string;
  resend:
    | { kind: 'keysend'; pubkey: string; amountMsat: number; tlv: { type: number; value: string }[]; preimage: string }
    | { kind: 'invoice'; invoice: string };
}

export interface BoostResult {
  recipient: ValueRecipient;
  sats: number;
  ok: boolean;
  /**
   * The leg neither succeeded nor provably failed — the wallet was asked and
   * never answered (see NwcIndeterminateError). `ok` is false because we have
   * no preimage, but the sats may well have gone out, so nothing may present
   * this as a failure and nothing may retry it — except `resendLeg`, under the
   * leg's own `nwcCheck`, once the wallet has said that payment failed.
   */
  indeterminate?: boolean;
  /**
   * The user pressed CANCEL before this leg STARTED, so no wallet was asked
   * and nothing can have moved. `ok` is false, and it is not a failure either:
   * render it as "not sent", never ✗. Set only by `stoppedLeg` (lib/util.ts).
   */
  stopped?: boolean;
  /**
   * The recipient's Lightning address gave no invoice, so no wallet was asked to pay: this leg surely did
   * not pay. A fact from the code (`payLnurl`), where `error` is a text, and can be the recipient's own.
   */
  noInvoice?: boolean;
  /**
   * How to ask the NWC wallet about this leg, and how to pay the SAME payment
   * again: set on a leg the wallet never answered (and kept through a resend).
   * IN MEMORY ONLY — a keysend's preimage is in it, and `storedBoostLegs` maps
   * its fields one by one so this never reaches storage.
   */
  nwcCheck?: NwcLegCheck;
  preimage?: string;
  error?: string;
  // Set on LNURL legs when BoostBox accepted the metadata. The URL is the
  // public landing page; the id is the last path segment.
  boostboxUrl?: string;
  boostboxId?: string;
}

/**
 * One sent boost, captured locally for the "My Boosts" panel. Indexed by uuid.
 * Stored in `bmb:boosts:<npub>` (or `:guest` when signed out).
 */
export interface StoredBoost {
  uuid: string;
  ts: number;                  // unix ms — when the user confirmed
  podcastTitle: string;
  podcastId?: number;
  podcastGuid?: string;
  podcastImage?: string;
  episodeTitle?: string;
  episodeGuid?: string;
  sats: number;                // intent total, in sats
  message?: string;
  senderName?: string;
  noteId?: string;             // nostr event id of the boost note, if published
  legs: StoredBoostLeg[];
}

export interface StoredBoostLeg {
  recipient: string;           // node pubkey or lightning address
  recipientName?: string;
  sats: number;
  ok: boolean;
  /** See BoostResult.indeterminate — the log must not claim a failure either. */
  indeterminate?: boolean;
  error?: string;
  boostboxUrl?: string;         // present on LNURL legs when BoostBox accepted
}

/**
 * A playlist favorited ON THIS DEVICE until PI lists it (`bmb:devfavs:<npub>`), because
 * Podcast Index does not hold it, so no device can resolve a guid for it (Chad,
 * 2026-11-29: "Worst case scenario they stay local to Boost Me Bitch").
 *
 * **Never on the shared kind:10333 list, and never in the `favorites` store
 * map** — that map is what `localFavoriteEntries()` publishes. The list keys a
 * feed by guid alone and carries no URL, so a guid PI cannot resolve is an entry
 * no app can ever open, with no undo. Here the feed URL is the whole record.
 *
 * Keyed by `feedUrlKey(feedUrl)`, never by the `<podcast:guid>` the feed
 * declares: a feed can claim any guid. It moves to the shared list on its own
 * once Podcast Index holds the feed (`<FavHeart>`, lib/device-favorites.ts).
 */
export interface DeviceFavorite {
  /** The http(s) feed address: the favorite itself, and what opens it. */
  feedUrl: string;
  title?: string;
  author?: string;
  image?: string;
  /** `<podcast:medium>` as the feed declared it (lowercase, `musicl`). */
  medium?: string;
  /** unix ms. */
  addedAt: number;
}

/**
 * A favorited show.
 *
 * **The favorite IS `podcastGuid`; everything else is display cache.** That
 * split is load-bearing, not stylistic: the store is what
 * `localFavoriteEntries()` publishes from, so an entry that Podcast Index
 * couldn't resolve must still hold a row here. Dropping it instead used to
 * prune the store, and because the baseline was recorded from the *pre-prune*
 * set, the next page load read every unresolved entry as a local removal and
 * published the deletion to a list other apps read. One PI outage, one reload.
 *
 * So `title` and a real `id` are optional-by-absence, and a row without them
 * renders as unresolved rather than vanishing — which is also what the spec
 * asks for ("keep it on the list, keep republishing it, and render it as
 * unresolved").
 */
export interface FavoritePodcast {
  /** Podcast Index feed ID. 0 until this device resolves one. */
  id: number;
  podcastGuid: string;    // canonical NIP-73 identifier (key)
  /** Absent until PI resolves the guid — never a reason to drop the favorite. */
  title?: string;
  author?: string;
  image?: string;
  /** Mirror of Podcast.artwork — second-chance source when `image` 404s. */
  artwork?: string;
  url?: string;           // RSS feed URL
  /**
   * `<podcast:medium>` — what the FEED declared, never what this app's UI
   * concluded. Resolved from Podcast Index where we have it, otherwise the
   * position-4 hint another app left on the wire.
   *
   * **Absent means "not known", which is not the same as `podcast`.** The list
   * carries podcasts and music at once by design, so whichever way you default
   * you are wrong about half of it — unknown is its own bucket everywhere it
   * is rendered.
   */
  medium?: string;
  /** unix ms — used for sort + last-write-wins merge. 0 means "not known yet",
   *  so a first real resolve stamps its own rather than inheriting a
   *  placeholder's; see the resolve merge in favorites-hydrator.ts. */
  addedAt: number;  /**
   * On the list, but NOT this device's to publish.
   *
   * The kind:10333 event has two halves and this app writes into one of them.
   * Entries in the other half that our baseline does not claim are another
   * writer's — or our own, written by an app whose baseline we cannot see. They
   * are still the user's favorites, so they are RENDERED; they are not ours to
   * assert, so `localFavoriteEntries()` skips them and they never enter a tag
   * array this device signs.
   *
   * **Both halves of that sentence are load-bearing.** Dropping them instead —
   * which is what `claimedByBaseline` did before this field existed — hides a
   * user's own favorites from them on the device they just made the choice on,
   * which is the failure the format's own private-half note warns about.
   * Publishing them instead turns a private entry into a plaintext `i` tag on
   * the next cycle, which relays index and which cannot be taken back.
   */
  carried?: boolean;
}

/**
 * One row of EARLIER on Podcasts › Following (`packEarlierRow`): what the row
 * draws, and what finds its episode in the feed. No show notes and no value
 * block: a press loads the feed's own episode first, as a NEW EPISODES row does.
 */
export type EarlierRow = Pick<
  Episode,
  'id' | 'guid' | 'feedId' | 'title' | 'datePublished' | 'duration' | 'image' | 'enclosureUrl' | 'enclosureType'
  // The last two only beside `viaPlaylist`: its show is often not a favorite.
  | 'viaPlaylist' | 'podcastGuid' | 'feedTitle'
> & {
  /** It stood in NEW EPISODES on this device, so the per-show limit never drops it. */
  own?: true;
};

/** `bmb:earlier:<npub>` — see `storage.earlierEpisodes`. */
export interface EarlierRecord {
  rows: EarlierRow[];
  /** Podcast Index feed id -> when its last 90 days were answered, unix SECONDS. */
  filled: Record<string, number>;
  /** Feed id -> when an ask for them last failed, unix SECONDS. */
  missed: Record<string, number>;
}

/**
 * What this device has already SHOWN you, per favorited show.
 *
 * `marks` is `podcastGuid -> datePublished` of the newest episode already
 * offered, in unix SECONDS — byte-identical to what Podcast Index's `since`
 * takes back, which is why it is seconds and not milliseconds. `checkedAt` is
 * unix MILLISECONDS of the last completed check, and it rides here rather than
 * in a second key because the two are always written together: a throttle that
 * can disagree with the marks it throttles is worse than no throttle.
 *
 * It lives HERE rather than in lib/util.ts for the same reason {@link QueueItem}
 * does: lib/storage.ts types its accessor with it, and storage.ts sits UNDER
 * the store. The pure rules that read and write it — `sinceForBatch`,
 * `selectNewEpisodes`, `advanceMarks`, `pruneMarks` — are in lib/util.ts,
 * pinned by `check:favnew`.
 */
export interface NewEpisodeMarks {
  /** Unix MS of the last completed check. 0 means there has never been one. */
  checkedAt: number;
  /** podcastGuid -> newest `datePublished` already shown, unix SECONDS. */
  marks: Record<string, number>;
  /**
   * THE LIST ITSELF, and it is here because the marks alone cannot stand in
   * for it.
   *
   * A mark says "this feed was checked up to here". It does not say what the
   * reader still has waiting. While the rows lived only in React state, one
   * pass advanced every mark and the rows died with the component — so a
   * second visit inside the fifteen-minute throttle painted nothing, and a
   * visit after it re-checked against the advanced marks and also painted
   * nothing. The section was empty on every visit but the one render that
   * followed a check, which reads as the feature being broken.
   *
   * So the list is the persisted thing and the marks describe it: a feed's
   * mark advances to the newest of ITS rows that survived into this array,
   * never to a row that was merely fetched (`mergeNewEpisodeRows` first, then
   * `advanceMarks` over the merged list). A row therefore leaves this list
   * only by an explicit clear (CLEAR, ✕), by its show being unfavorited, or by
   * `FAV_NEW_CAP` pushing the oldest out — never by age (since 2026-10-01) and
   * never because a pass happened while nobody was looking.
   *
   * Absent on a record written before this field existed, which reads as an
   * empty list: the first pass after an upgrade refills it.
   */
  rows?: Episode[];
  /**
   * The OUTCOME of the pass that stamped `checkedAt`: how many shows it asked
   * about did not come back, and whether none did. The throttle repaints from
   * this record without asking again, so without these a reload inside the
   * window turned a failed pass into "Nothing new". Absent reads as 0 / false.
   */
  uncovered?: number;
  failed?: boolean;
  /** Keys of rows the reader explicitly removed (✕ or CLEAR).  Persisted so
   *  that a truncated batch — whose marks cannot advance — does not re-offer
   *  them on the next pass. The NEWEST `FAV_NEW_CAP` are kept (`capDismissed`). */
  dismissed?: string[];
  /**
   * podcastGuid -> when this show's FIRST check (its latest episode,
   * `selectLatestEpisodes`) was answered, unix seconds. A show missing here is
   * asked `/api/new-episodes?latest=1` once, on top of the ordinary check —
   * which is how a device that already had marks got the latest episodes once,
   * by the owner's choice (2026-10-01). Only a COVERED show is recorded, so a
   * failed ask is retried. Pruned to the favorites like `marks` (`pruneMarks`),
   * so a re-favorited show is asked again. Absent reads as `{}`.
   */
  seeded?: Record<string, number>;
  /** podcastGuid -> what this device knows of a favorite read as a PLAYLIST. */
  playlists?: Record<string, PlaylistMark>;
  /** Playlists that the last pass had no place for. Absent reads as 0. */
  listsLeft?: number;
}

/**
 * The mark of a podcast playlist. Its feed is a list of references with no
 * date, so "new" is "not in `seen`", never "after a date".
 */
export interface PlaylistMark {
  /** Unix seconds of the last ask, answered or not. The stalest is asked first. */
  at: number;
  /** The references already dealt with: `playlistRefKey`s joined with a dot.
   *  Absent: this feed has never been read as a podcast playlist. */
  seen?: string;
  /** Reference -> when Podcast Index first did not hold it, unix seconds. */
  wait?: Record<string, number>;
  /** Do not ask the feed's host before this, unix seconds: the feed is no
   *  podcast playlist, or a feed never read as one does not answer. */
  next?: number;
  /** Reads that failed since the last answer, for a feed never read as one. */
  fails?: number;
}

/**
 * One entry in the "Up Next" listen queue: an episode AND the show it belongs
 * to.
 *
 * **The pair is the point.** `stepTo` (lib/store.ts) can reuse
 * `current.podcast` when it walks `episodeQueue`, because that array is one
 * feed's display order and every row in it belongs to the same show. This
 * queue mixes shows, so the next item is usually a different one: its artwork,
 * its title and — the half that matters — its VALUE BLOCK have to travel with
 * it. Carrying the previous podcast forward would point the BOOST button and
 * the streaming engine at the artist who was playing a moment ago.
 *
 * It lives HERE rather than in lib/store.ts because lib/storage.ts types its
 * accessor with it, and storage.ts sits UNDER the store: declaring it there
 * would close a `storage -> store -> storage` import cycle, which does not
 * fail the build — it surfaces as an export that plainly exists reading back
 * as `undefined`.
 */
export interface QueueItem {
  episode: Episode;
  podcast: Podcast;
  /** The app that the person added it from, by an add note ("Sync my queue"). Text to show. */
  via?: string;
}

/**
 * One entry in the play history on the Listen tab: a podcast episode this
 * device played for at least a minute, and when (`at`, epoch ms of the listen).
 *
 * The queue's PAIR, for the queue's reason — a history row plays again and
 * opens BOOST, so its show has to travel with it — plus a time. The episode is
 * `trimForQueue`d and the show is `queueShowFor`'s, exactly as an enqueue
 * stores them. BOOST does not pay from this copy: it loads the episode from its
 * feed again first (`<HistoryBoostButton>`), because a stored value block can
 * name a payee the feed has since dropped.
 */
export interface HistoryItem extends QueueItem {
  at: number;
}

/**
 * `/api/moved`: where a favorite on a CLOSED host (`lib/moved-feeds.ts`) may
 * have gone under a NEW guid. Only offered, never followed on its own — see
 * `movedCandidates`. A same-guid copy is followed by the resolvers instead, so
 * it answers with no candidates.
 */
export interface MovedAnswer {
  /** The closed service the feed was on (`'RSS Blue'`), or null when it is not on one. */
  service: string | null;
  /** At most three; each with its items, value blocks stripped. */
  candidates: { podcast: Podcast; items: Episode[] }[];
}

/**
 * A favorited episode. Keyed by `itemGuid` (NIP-73 `podcast:item:guid:`), with
 * `feedGuid` carried alongside because PI's /episodes/byguid wants
 * `podcastguid` — an item guid on its own is not enough to resolve one.
 * Everything after those two is display cache, refreshed on hydration.
 *
 * Same rule as {@link FavoritePodcast}: the favorite is the guid. An entry
 * whose parent feed is unknown is unresolvable, not deletable.
 */
export interface FavoriteEpisode {
  itemGuid: string;       // <guid> of the RSS item — the key
  /** Parent <podcast:guid>. Absent when the wire entry carried no position-3
   *  parent ref, which makes the item unresolvable through PI but still the
   *  user's favorite. */
  feedGuid?: string;
  feedId?: number;        // Podcast Index feed ID, when known
  feedUrl?: string;       // parent RSS feed URL — a legacy position-2 hint
  /** Absent until PI resolves the item. */
  title?: string;
  podcastTitle?: string;
  image?: string;
  enclosureUrl?: string;
  datePublished?: number;
  /** The PARENT FEED's `<podcast:medium>` — Podcasting 2.0 has no per-item
   *  medium. Same "absent means unknown" rule as {@link FavoritePodcast}. */
  medium?: string;
  addedAt: number;        // unix ms — 0 means "not known yet"
  /**
   * On the list, but NOT this device's to publish.
   *
   * The kind:10333 event has two halves and this app writes into one of them.
   * Entries in the other half that our baseline does not claim are another
   * writer's — or our own, written by an app whose baseline we cannot see. They
   * are still the user's favorites, so they are RENDERED; they are not ours to
   * assert, so `localFavoriteEntries()` skips them and they never enter a tag
   * array this device signs.
   *
   * **Both halves of that sentence are load-bearing.** Dropping them instead —
   * which is what `claimedByBaseline` did before this field existed — hides a
   * user's own favorites from them on the device they just made the choice on,
   * which is the failure the format's own private-half note warns about.
   * Publishing them instead turns a private entry into a plaintext `i` tag on
   * the next cycle, which relays index and which cannot be taken back.
   */
  carried?: boolean;
}

/**
 * One `<podcast:liveItem>` on the wire between `/api/live-shows` and the Live
 * page.
 *
 * Deliberately NOT an `Episode`. The route answers with a LIST, and an
 * `Episode` carries show notes, transcripts, chapters and value-time-splits —
 * none of which a live card renders and all of which multiply by the number of
 * shows on air. This is the subset a card actually needs, plus the feed
 * identifiers required to open the show or resolve who to pay.
 *
 * `liveShowToEpisode` / `liveShowToPodcast` (`lib/util.ts`) turn one back into
 * the pair the player stores, the same way `streamToEpisode` /
 * `streamToPodcast` do for a Nostr broadcast.
 */
export interface LiveShow {
  /** The live item's own guid, when the publisher declared one. */
  guid?: string;
  title: string;
  description?: string;
  image?: string;
  /** The live stream URL. Empty for a `pending` item that names none yet. */
  enclosureUrl: string;
  enclosureType?: string;
  liveStatus: 'live' | 'pending';
  /** Scheduled or actual start, unix seconds. */
  liveStartTime?: number;
  value?: ValueBlock | null;
  /**
   * The item's `<podcast:liveValue>` push channel (The Split Kit), as the RSS
   * parser read it — `uri` already through `httpUrl`.
   *
   * Carried because the live-value watcher opens the socket from the PLAYING
   * episode and nowhere else (`attachSocket`), and `/api/live-value` does not
   * hand it back. Without it, PLAY on a `/live` card followed the show by RSS
   * polling only — no Split Kit target, no track art, the host paid for every
   * song — while the same item played from its show page connected.
   */
  liveValue?: { uri: string; protocol: string };
  /**
   * The live item's `<podcast:alternateEnclosure>` renditions, as the RSS
   * parser read them — a video stream beside the audio enclosure (Homegrown
   * Hits: Owncast HLS beside an Icecast MP3).
   *
   * Carried for the reason `liveValue` is: `<VideoToggle>` reads the PLAYING
   * episode, so a field this row drops is a 📺 Video that PLAY on `/live` never
   * offers. Absent on a Podcast Index row, which indexes no such tag.
   */
  alternateEnclosures?: AlternateEnclosure[];
  feedId: number;
  feedTitle?: string;
  feedImage?: string;
  /** The parent feed's RSS URL, when Podcast Index could name it. */
  feedUrl?: string;
  podcastGuid?: string;
  /**
   * Whether the publisher's own RSS was read for this feed.
   *
   * `false` means the row is Podcast Index's word alone — PI lags the live
   * transition in both directions, so an unverified row may be a broadcast that
   * has already finished. The page renders it and says the list may be stale;
   * it must never silently drop it, because "we could not read the feed" is not
   * evidence the show ended. See `mergeLiveOverPi`.
   */
  verified: boolean;
  /**
   * A 24/7 station rather than a broadcast (`liveItemIsAlwaysOn`): `/live`
   * files it under 📻 24/7 and does not count it as a show on air. Absent on
   * every other row.
   */
  alwaysOn?: boolean;
  /** Its place in Chad's own list of stations (`OwnStation`, lib/live-stations.ts). Absent
   *  on a row that only a feed gave. */
  ownRank?: number;
  /** The show's feed did not answer, so `value: null` is no claim that it names nobody. */
  valueUnread?: true;
  /** An entry of that list he pinned: first on the 24/7 tab, for every visitor. */
  pinned?: true;
}

/**
 * What one read of a feed says about who one of its items pays (`/api/item-value`).
 * `read: false` means the document never arrived, which is a different answer
 * from `value: null`, a feed that names nobody.
 */
export type ItemPayment =
  | { read: false }
  | {
      read: true;
      value: ValueBlock | null;
      valueTimeSplits: ValueTimeSplit[];
      /**
       * The item's `<podcast:alternateEnclosure>` renditions, from the same
       * read. Not a payment fact: it rides along because an episode Podcast
       * Index built never read its feed, and this is the one read such an
       * episode gets when it PLAYS (Chad, 2026-11-26: "play-time with audio
       * loading first"). `<Player>` writes it to `current`, and
       * `<VideoToggle>` offers 📺 Video once it lands. Absent when the item
       * names none or is not in the feed.
       */
      alternateEnclosures?: AlternateEnclosure[];
      /** The item's `<podcast:chapters>` address, as the feed has it now. */
      chaptersUrl?: string;
      /**
       * Only for a page that said which windows it holds (`w`): these differ, and the feed's
       * host did not answer just now, or its feed has no such item. So they prove no
       * correction, and the page keeps its own (docs/feeds.md, "A late correction").
       */
      unproven?: true;
    };
