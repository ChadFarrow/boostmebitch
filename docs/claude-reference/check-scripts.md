# The `check:*` scripts — index and rules for writing one

Moved word for word from `CLAUDE.md` on 2026-11-29, so the files every session loads stay under Claude Code's 150,000-character instruction limit. `CLAUDE.md` keeps this section's heading and one line that says when to read this file: read it before you add or change a `check:*` script, a module one pins, or an import in a module a check loads under plain Node. **A new rule for this area goes here, not back into `CLAUDE.md`.** Paths and links below are relative to the repo root, as they were in `CLAUDE.md`.

**The `check:*` scripts are this repo's tests.** Each guards a function whose silent breakage costs a user something irreversible; treat a failure as a stop. **Each script's header carries the full reasoning — the failure it was written against, the fixture provenance, the `naive()` it replays. Read it before editing the module it pins.** The table only indexes, and `check:claudemd` fails when a script or a `docs/` file is missing from this file.

| Command | Pins | Cost of silent breakage |
| --- | --- | --- |
| `check:spark` | `sparkMnemonicFromKey`, `deriveBackupKey`, `sparkAccountNumber` through the INSTALLED Spark SDK | every derived wallet moves; every backup unreadable; an SDK bump opens an empty wallet for every seed |
| `check:sparkretired` | `sparkSignInVerdict`, `parseSparkMark`, `remoteStateOf`, `isRetiredBackup` — whether a Spark backup tagged `["status","retired"]` (OnlyBoosts, #736) or this device's mark wins at sign-in | a wallet the user turned off comes back and pays; or every pre-#736 opt-out is overruled and those wallets come back |
| `check:sanitizer` | `safeUrlAttr` — the show-notes URL allowlist | a feed runs JS beside the wallet |
| `check:ssrf` | `assertSafeFetchUrl` | feed data aims the server at cloud metadata |
| `check:audiolimit` | what one client may take through `/api/audio` in a minute: `audioCharge`, `AUDIO_REQUESTS_PER_MIN`, `AUDIO_FULL_FILES_PER_MIN` (`lib/downloads/audio-limit.ts`), `createSpendWindow` (`lib/spend-window.ts`) and the route's order, replaying a real 10-track album; and that `audioCharge` agrees with `proxyBodyLength` (an encoded answer costs a whole file) | DOWNLOAD ALBUM refuses the last tracks of an album from a host with no CORS header; or the bandwidth bound of 6 whole files a minute per client is lost, for example to a gzip answer that states its compressed size |
| `check:liveblock` | `parseLiveBlock` — Split Kit live-value → value block | a live show pays the wrong node, or drops an artist |
| `check:keysend` | `keysend-lookup.ts` — the rail each lnaddress leg leaves on | boostagram lost while sats land, or a lookalike domain diverts the payee |
| `check:lnurl` | `buildLnurlComment`, `retryableLegs` — the comment budget, leg retries | a leg's metadata lost, or a retry pays twice |
| `check:npub` | `parseFeedNpubs` — feed npubs → `p`-tags | a note `p`-tags a stranger under the site's key, permanently |
| `check:mentions` | `noteMentionTags` — which of the TWO `p`-tag sources may notify | one unauthenticated POST notifies strangers |
| `check:stream` | `stream-ledger.ts` — accrual, settlement, money constants | streaming drains a wallet, pays nothing, or pays twice |
| `check:favsync` | `favorites-list.ts` — the kind:10333 wire format, merge and baselines | another app's favorites deleted, no undo |
| `check:lease` | `createLeasePool` — the refcount sharing ONE NIP-47 socket | the socket closes **under a payment in flight** |
| `check:nwcerror` | `nwc-errors.ts` — what a NIP-47 failure proves, whether a leg may be retried | an unanswered wallet shown as ✗ makes **every leg pay again** |
| `check:feedxml` | `readAttr` — the attribute reader EVERY feed parser uses | a decoy attribute steers the payee |
| `check:vts` | `splitAtPosition`, `splitTrackAndHost`, `splitSats`, `streamAction`, `splitsShownAt`, `trackSharePct` | a boost and a stream credit different artists; the splits row names someone a boost does not pay |
| `check:readtrust` | `read-trust.ts` — is an EMPTY read "nobody has it" or "nothing answered"; and `supersedes`, which copy of a replaceable event wins (newest, then lowest id) | an unverified read DELETES |
| `check:assetlinks` | `assetlinks.ts` — the Digital Asset Links statement | delegates the origin holding the NWC credential |
| `check:amber` | `amber-callback-url.ts` — the `nostrsigner:` bytes and the returned fragment | Android signing breaks (failed twice) |
| `check:ambersafe` | `amber-safe-text.ts` — getting an NWC string past Amber | every NWC backup from Android fails, silently |
| `check:nip46error` | `isApprovalPending`, `nip46RequestFits` (the 65535-byte ceiling), `holdErrorsForResult`, `restoreRefusal` | Clave signs nothing; a follow list over 849 reads as a dead signer |
| `check:vpsummary` | `value-playback-summary.ts` — the kind:33369 arithmetic and publish predicate | two writers rewrite one address forever |
| `check:nwcbudget` | `parseNwcBudget`, `spendableSats` — a NIP-47 `get_budget` answer, and which number is spendable | advertises sats the budget will refuse, or blanks a wallet that can pay |
| `check:musicl` | `parsePlaylistRemoteItems`, `isPlaylistMedium`, `playsAsTracks`, `readsEpisodeDocs`, **`curatedNotListed`**, **`payableValue`**, **`feedItemValue`**, **`feedEnclosure`**, **`valueNotRead`**, **`boostGate`**, **`withoutStoredValue`**, `piConfirmedMisses`, `feedUrlsMatchBarWhitespace`, a source scan | a playlist publishes no `<item>`, so a mis-parse pays the CURATOR; a payee no feed names gets paid; PI's stale file hides plays from OP3 |
| `check:mutes` | `classifyMuteContent`, `parseMuteTags`, `privateHalfAlreadyOpened` — which cipher a kind:10000 private half is written in | another client's mute list re-encoded, unreadable, from a successful publish |
| `check:chapters` | `chapters-json.ts` — the one corruption a chapters document may carry | chapter titles lose characters |
| `check:landing` | `scripts/nav-landing.mjs`, a source scan: no handler navigates and closes a `<ModalShell>` or the full player on one path; every literal href or push names a page in `app/` or `public/`. Vectors: #904, 117cb8ad^ and their fixes | a press lands on the wrong page or the 404 page, with every other check green |
| `check:art` | `artWidth`, `artCandidates`, `artGateOpen` | a failing proxy blanks every cover |
| `check:gif` | `gif-first-frame.ts` — the block walk cutting an animated cover to frame one | attacker-chosen bytes |
| `check:notelink` | `episodeLinkInNote` — which URL a note card unfurls to; a boost note's link line (`noteSiteLine`, `notePageLine`) and our card taking it back off (`withoutSiteDomainLine`) | an attacker's link under a real show's artwork; a cut guid or a card-drawing link in a note nobody can edit |
| `check:zapreceipt` | `zapRequestTags`, `validateSummaryRequest` — the receipt the site signs | the site attests a stranger's payment |
| `check:sitestamp` | `site-stamp.ts` — the stamp token, sign gate, 1% price, and `foreignScheme`, the URI schemes a site note may carry (#877) | an unpaid note signed; RETRY NOTE pays twice; a `javascript:` token signed under the site's name |
| `check:cache` | `createBoundedCache` — the age, entry AND byte bounds | memory grows unbounded |
| `check:fanout` | `probeThenBatch`, `PI_FANOUT` — the bounded PI fan-out | a rate-limited burst repeats on every load |
| `check:playlistdb` | `dbRowToEpisode` — another app's DB row as a track we render, with no payee and no feed id (`feedOf`: a caller's container id never becomes the row's) | a mapped column type-checks and pays the wrong payee; a playlist track names the PLAYLIST as its own feed (SHOW opens it, `feedID` names it) |
| `check:community` | `validatePlaylistDraft`, `artVerdict`, `cleanText`, `buildPlaylistFeedXml`, `buildPublisherFeedXml`, `verifyNip98`, `curatedSourceFor` and the curated list… | a feed no app parses, a write by a non-owner, or a credit line lost to Podcast Index's spelling of a URL |
| `check:favbackup` | `lib/favorites-export.ts` — what a backup file must prove before we republish it — and `checkRestore`/`restoreTags`, what a restore flags and repairs | a tampered file republishes a list nobody signed |
| `check:relaysocket` | `reclaimSocket`, `installNip46Resubscribe` — a socket or NIP-46 subscription the pin drops | publishes or answers reach nobody |
| `check:playlistarchive` | `scripts/playlist-archive.mjs` — the GitHub copy of every community playlist | a copy deleted on a short list, or overwritten by an error page |
| `check:playlistrss` | `CopyRssButton` and every read of a playlist's feed URL — a source scan, proved on the pre-#717 bytes; and `showShareUrl`'s `?playlist=<feed url>` for a playlist with no guid, round-tripped through `readPlaylistParam` | the raw feed address on every playlist again; no SHARE on a v4vmusic playlist |
| `check:coverpick` | `community/cover-pick.ts` (`pickCoverTiles`, `pickCoverLinks`, `samePicture`, `coverSpots`) — which four pictures a playlist's grid shows | a picture twice on a cover, a real one left out, or a 500-song playlist that fetches without end |
| `check:guestkey` | `community/guest-key.ts` — the browser key a playlist with no Nostr account is signed by | the key in a string, log or request; a read error overwrites it |
| `check:sealedstore` | `local-key-store.ts` + `sealed-slot.ts` — the `bmb-keys` records that seal the NWC string and the NIP-46 client keys beside the nsec, the sync cache in front of them, and the migration out of plaintext `localStorage` | a slow disk read as "nothing stored" signs a bunker user out or drops a wallet; two tabs' wrap keys orphan a ciphertext; a sign-out deletes the key a wallet string needs; the plaintext copy deleted before the sealed one is proven |
| `check:livemerge`, `check:livescan` | `mergeLiveOverPi`, `readPrefixThenScan` — when a read may DELETE a live row | an unreadable feed ends a live show |
| `check:liveover` | `liveBroadcastIsOver` — stale `live` flags | a badge over silence, or none |
| `check:livestart` | `liveStartDepth`, `latchLiveDepth`, `liveRebufferGoal`, `liveBufferAhead`, `liveInGap`, `liveHoldDone`, `liveHlsPrefersHlsJs` — how far behind live an HLS stream starts, what a stalled one buffers before it plays on, and which browsers skip their own HLS player for it | a 2 s-segment stream starts 8 s behind and drops out on every playlist pause; a small window starts closer than before; every hold runs to its 15 s ceiling on a hairline hole; or the Android app or an iPhone loses its native player |
| `check:liveversions` | `keepNewestVersions`, `streamAddrOf` (`lib/nostr/live-versions.ts`) — which kind:30311 version wins when the index and the relays disagree; replays the real Stream Road events of 2026-12-05 | an `ended` broadcast stays on "Live on Nostr" beside its restart, for up to 2 h |
| `check:liveroster`, `check:livealwayson`, `check:liveupcoming` | `liveRosterFeedOrder`, `mergeUpcomingSeen`, `favoritesFirst` — which feeds the live cap keeps | a show on air trimmed |
| `check:feedscan` | `findBlocks`/`findTags` — the linear scanner every feed parser uses | 1 MB of `<!--` pins a lambda for a minute |
| `check:cappedbody` | `capped-body.ts` — the capped readers, server AND browser | one feed fills the heap |
| `check:brand` | `BRANDS`, `clientTag` — **and the buddy brand's FILES + the two Android package ids** | the other brand's word on the family-friendly deploy |
| `check:downloads` | `downloadKey`, `roomVerdict`, `albumPlan`, `newEpisodesBatchPlan`, `batchStep`, `downloadParentFeed`, **`ownFeedId`**, **`downloadFeedId`**, **`boostFeedId`**, **`favoriteIdsFor`** | a download nothing finds; a NEW EPISODES row removed before its episode is stored and queued; a playlist track recorded under the PLAYLIST, so BOOST on `/downloads` cannot pay its artist; a playlist's id read as its track's feed id (SHOW opens the playlist, a boostagram's `feedID` names it); a heart that publishes the playlist's guid for a track that names no feed (kind:10333, no undo) |
| `check:audiowire` | `/api/audio`'s length through Next's real `sendResponse` | no progress bar; a truncated file kept |
| `check:queue` | `epKey`, `trimForQueue`, `listenStep`, `shuffle*`, `advanceBeforeEnd`, `coverStartSeeks`, `playingShowList`, `*PlayList*`, `queueShowFor`'s id (`showId`) | the queue removes the wrong episode; a queued playlist track's show carries the playlist's id; history claims unsettled sats; a cover ▶ goes on mid-song instead of starting over; ⏭ walks the playlist opened last, not the album that plays; a resume brings back the song without its shuffle, or a stored value block outranks the feed |
| `check:favnew` | `selectNewEpisodes`, `advanceMarks` | a new episode nobody sees, or a year of back catalogue |
| `check:likes` | `tallyLikes`, `likeTags`, `unlikeTags` | a like Fountain cannot count |
| `check:echo` | `boostEchoIds` — which bot announcement repeats a boost note the sender signed | one boost on two cards |
| `check:deletions` | `deletedNoteIds` — feed NIP-09 | strangers hide boosts |
| `check:testnotes` | `isTestBoostNote` — leaked test notes | a real boost hidden |
| `check:replyspam` | `spamReplyIds`, `mutedWordHit` | spam shown, or real replies folded |
| `check:newmusic` | `new-music.ts`, `parsePublisherRef` | old albums called new, new ones missed |
| `check:opml` | `parseOpml`, `planOpmlImport` (what leaves the device) | a paid feed's key sent to Podcast Index |
| `check:moved` | `moved-feeds.ts` — which hosts are closed, the copy a dead feed follows unasked; which redirect chain is a 301 move and which PI entry may stand in for it (#708) | a copycat feed collects boosts; a 302 or another guid's feed is read as the show |
| `check:demu` | `isDemuFeed` | Wavlake passes as DeMu |
| `check:demuadmin` | `demuTagGroup`, `applyDemuHides`, `demuAdminList`, `demuPlainText` — /admin's DeMu list and Chad's red X's; `DEMU_HIDES_SCHEMA` equal to `scripts/community-schema.sql` | a new version of an X'd tool back on /demu, an album hidden that nobody X'd, a count that differs from what /demu serves, a bidi character in a tag |
| `check:democopy` | `parseDemuCopy`, `demuRefreshDue`, `demuCopyIsBetter`, `demuListChanged` — the saved copy of the /demu list | half a list shown as the list, an old deploy's list kept, a heart that publishes a wrong medium |
| `check:demunew` | `demuNewness`, `demuClock` — when an album on /demu last had something new | an edit or a moved feed jumps to the top, or a new track stays at the bottom |
| `check:irc` | `lib/irc/protocol.ts`, `lib/irc/shows.ts` | typed text becomes a second IRC command |
| `check:trackorder` | `listedTrackGuids`, `onlyListedEpisodes`, `rssCatchUpAfter`, `compareEpisodeOrder`, `piCeilingCutList` | a show lists a deleted episode, or hides a real one |

**The import-free arrangement is enforced, not just documented.** Each module a check loads under plain Node (`favorites-list.ts`, `read-trust.ts`, `lease.ts`, `brand.ts`, `site-stamp.ts`, `community/rules.ts`, `community/cover-pick.ts` and the other leaves) must have no imports; `nwc-errors.ts`, `favorites-export.ts`, `relay-socket.ts`, `boost-echo.ts`, `community/{clean-text,guest-key}.ts` and `v4v/lnurl-bech32.ts` may import bare npm packages only. `scripts/import-free.mjs` scans for it, every check pinning one calls it, and **it rejects type-only relative imports too** (type-stripping erases them, so only the scan sees a module one `type` deletion from breaking). **`mute-state.ts` shows the rule shapes the code**: `MuteCipher` and `classifyMuteContent` live beside `MuteListState`, because a second leaf would need an `import type`.

Each check **imports the real module** via `node --experimental-strip-types`: a copy passes green while shipping code drifts. Each carries a *must-still-work* half: over-blocking is a regression too. **Vectors were generated by the shipping code; if one fails, fix the code — never edit the vector to match.**

**Build a fixture from the WIRE, not the struct you parse it into, and check a new vector fails against something before you keep it** — a round-trip built from your own fields cannot fail, which is how `check:favsync`'s vector named "lossless" sat green while every publish dropped what another app wrote past position 3. Run it against the old implementation first, else the *obvious wrong* one: `naive()`.

**Make the replay TOTAL, not a hand-written second list** — `check-assetlinks.mjs` named six of twenty-nine, so a section sat green against nothing. Vectors are recorded as **calls** (`{ kind, args }`) and the replay walks the list; the must-still-work half is exempted one vector at a time with `{ alsoNaive: true }`, **a CLAIM that `naive()` still agrees, which `scripts/replay-vectors.mjs` asserts** (three exemptions were hiding faults).
