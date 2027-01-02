# Nostr — identity, lists, live streams, notes, feeds

Read before touching `lib/nostr/*` (non-signer), `components/*note*`, `components/*feed*`, or `live-chat.tsx`.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the reasoning.

## Nostr identity enrichment

`loginWithExtension()` returns only `{ pubkey, npub }`. After login, `components/nostr-auth/index.tsx:loadProfile` merges these in parallel:

- **kind:0 profile** — `name`, `display_name`, `picture`, `nip05`, `about` → header avatar, boost-modal "From" auto-fill.
- **NIP-65 relay list (kind:10002)** — unmarked + `write` entries → publish target.
- **Favorites (kind:10333, no `d` tag)** — shared cross-app list, one plain replaceable event per pubkey; see Favorites and [the spec](https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-favorites.md). The three addresses it replaced (kind:30078 `d:podcast:favorites` and `d:podcast:favorites:items`, kind:30003 `d:boostmebitch:favorites`) are read-only, for the one-time migration.
- **NIP-51 mutes (kind:10000)** — public p-tags, plus a private half in `content` that is **NIP-04 *or* NIP-44 *or* plaintext**, decided per event by `classifyMuteContent`. See Mutes.
- **Spark backup (kind:30078, `d:boostmebitch:wallet:spark`)** — NIP-44 v2 encrypted-to-self mnemonic; best-effort silent restore, failures swallowed.
- **Settings (kind:30078, `d:boostmebitch:settings`)** — NIP-44 encrypted-to-self JSON: `favPrivacy`, and a `railPref` from before 2027-01-01 that is carried as it stands. Read before each send ("Nostr settings" below). `lib/nostr/settings-backup.ts`.
- **NWC backup (kind:30078, `d:boostmebitch:wallet:nwc`)** — NIP-44 encrypted-to-self `{ uri }`, **opt-in only**. Restored into the sealed store (`saveNwcUri`: the string in IndexedDB `bmb-keys`, its SHA-256 in `bmb:nwc_id`) when this device has none, and not while the account owes the backup's delete (`bmb:nwc_backup_owed:<npub>`, docs/wallets.md). `lib/nostr/wallet-backup.ts`.

NIP-07 perms ever requested: `getPublicKey`, `signEvent`, `nip04.{en,de}crypt` and `nip44.{en,de}crypt` (private mutes use whichever the event is written in; wallet backup is always NIP-44). No DMs, no reactions. **kind:3 contacts** are read + written, but only for Follows — on demand when a follow button renders, never in `loadProfile`; `signEvent` already covers it. **Past 849 follows, no REMOTE signer can sign one at all** — a kind:3 is the user's whole list in one event, and nostr-tools hits NIP-44's 65535-byte plaintext ceiling before any relay is contacted, so the fault is on this side of the wire and no signer can change it. `sizedBy` (`lib/nostr/bunker.ts`) refuses the request up front and `<FollowButton>` says so with the count; see the follow-list section in [`signers.md`](signers.md).

**Fast-path identity hydration.** On page load, cached `bmb:npub` is decoded synchronously via `nip19.decode` into a bare `{ pubkey, npub }` identity, and `storage.profile` + `storage.favorites` + `storage.muted` land in the store within the same frame. The signer is called lazily, only when something needs to sign.

**Relay query timeouts.** Every `pool.querySync` passes a `maxWait` from `lib/nostr/pool.ts`: `QUERY_MAX_WAIT_MS = 4000` for single-author lookups, `FEED_QUERY_MAX_WAIT_MS = 8000` for broad feed scans. Without these a stalled relay pins the tab in loading.

**Single-latest-event lookups don't `querySync`.** `fetchLatestEvent` (`lib/nostr/event-queries.ts`) uses `subscribeMany` and resolves at the earliest of all-relays-EOSE, **1.5 s after the first matching event** (grace window for a newer replaceable version), or `maxWait`. `querySync` waits for every relay, so one dead relay in a 20-relay union pinned every restore at the full timeout.

**Never record an absence you didn't reliably observe.** A null from `fetchLatestEvent` means either "every relay answered and none had it" or "nothing answered in time" — any caller writing a **negative cache** must tell them apart. `fetchProfile` didn't — it called `storage.profile.setMiss(pubkey)` on any null — so a sign-in coinciding with one relay 503ing cached a miss for a kind:0 live on five relays, pinning a bare npub for the full 15-minute `PROFILE_MISS_TTL_MS`.

- **`fetchLatestEventDetailed`** returns `{ event, trustworthy }`; `fetchLatestEvent` is a thin wrapper, so callers that don't cache misses are unaffected.
- `trustworthy` is a **signal, not a guarantee** — a relay that never connects doesn't hold nostr-tools' aggregate `oneose` open, so EOSE means "every *reachable* relay confirmed none." Same caveat as the kind:3 `ok` flag.
- An event that arrives but won't parse **is** a cacheable miss — we heard back.
- **A relay that CONNECTS and then says nothing stays in the denominator — and our own close at the deadline must not take it out.** Three outcomes per relay, three different counts (`perRelayRead`): never connected leaves `reached` (a dead default must not degrade every read); connected and refused with `CLOSED` before EOSE leaves it too (we learned nothing); connected, took the REQ and stayed silent stays `reached` and unanswered, which degrades the read. Until 2026-11-26 the third case read as the first: `finish()` closed every sub before resolving, and nostr-tools' `sub.close()` runs the sub's `onclose` synchronously — the "closed on us" branch — so every relay still silent at the deadline was dropped by our own hand, and an absence beside it read as trustworthy. That is the read `backupOverwriteVerdict` trusts before a derived Spark seed may replace the backup coordinate. The counts are now taken before the closes and `terminal` ignores anything after `settled`. Pinned by `npm run e2e:readtrust` (scripted relays that answer, hang, refuse and are absent), which `check:readtrust` cannot do under plain Node.
- Same discipline as `fetchFollowList`'s `ok` and `resolveProfilesForNotes`' `firstHealthy`. **Apply it to any new negative cache.**

**`resolvePublishRelays(identity)`** (`lib/nostr/relays.ts`) is the single source of truth for publish targets: `bmb:relays` override, else NIP-65 write relays **unioned with `DEFAULT_RELAYS`**, capped at 20. The union (not write-relays-*instead-of*) is deliberate — a user whose write relays are all dead/AUTH-gated was getting "published to 0/N relays" on a boost that paid. A manual override is used as-is.

**`BOOST_NOTE_RELAY` (`lib/nostr/boost-relay.ts`) is `wss://relay.onlyboosts.social`, and it gets boost notes (kind:1), and the Up Next queue (32334, and it is read for the add notes 8334 too; "The queue on your other devices"), and the quiet records of streamed sats (3369, since 2027-01-01; [`value-playback.md`](value-playback.md)), and nothing else** (Chad and Reed, 2026-12-19: a note sent there shows on onlyboosts.social sooner, and the relay is a central store of boosts). **It is asked for boost notes too, and for the queue, and for nothing else** (Chad, 2026-12-22: "we should also be checking the only boost.social relay now for Nostr boost as well").

- **Never put it in `DEFAULT_RELAYS`.** Its policy (ReedBTC/onlyboosts, `relay/policy/policy.py`) refuses ordinary notes, reposts, clips, playlists and our zap receipts, and it would take a reply to a podcast note and keep it as a boost. Favorites (10333) do not go there either, until Reed has looked at the new format.
- **It gets the note FIRST, and every other relay after it** (Chad, 2026-12-21: "can we send it to that relay first and then the others are sent after"; `sendBoostNote`, boost-relay.ts). "After" is: it took the note, refused it, could not be reached, or `BOOST_FIRST_WAIT_MS` (500 ms) went by. So it can delay the others and never stop them. Boost notes only: no other event has an order.
- **What the screen waits for: the person's relays, as before, and that one answer.** Its socket opens before the signer is asked, and the others' sockets open while it is asked, so the cost is one answer (about 40 ms, measured 2026-12-22 from the sandbox; about 170 ms on a cold socket, when the signer answers with no prompt) and a dead relay of the person's costs what it did. A relay that is down costs the whole 500 ms, so do not raise that number.
- **It is not counted**: "Published to N/M" counts the person's relays only. It is outside the cap of 20, so it takes no place from them. A person who lists it themselves gets one copy there, still first, and that one counts. A refusal is one `[boost-relay]` console line; a feed with no `podcast:guid` is refused every time.
- **The five boost reads ask it BESIDE the default relays, never in one union with them** (`askBoostRelay`, discover.ts: global, show, episode, sent by, received by). The page takes what it has answered when the main read is done, and never waits for it. Inside the main read, a relay that takes the socket and says nothing held a show with no notes for 8 s and a show with notes for 34 s (measured in `e2e:boostreads`, 2026-12-22). It is asked for no reply, profile, quote, deletion or relay list: it does not hold them. Notes are deduped by event id, as always. The read index asks it for its core group only ([`nostr-index.md`](nostr-index.md)).
- **What that read adds, measured 2026-12-22 with this app's own filters:** every query got its EOSE in 0.11 to 0.35 s. Of its 584 boost notes of the last ten days, 2 were on no other relay asked, and the others held 144 podcast notes that it did not have. So it makes a boost show sooner; it does not replace a default relay.
- **A note that only this relay took is NOT published.** No follower's client asks it, so "posted" would be false, though this app's own pages show it. On the site path it would also take RETRY NOTE away, and that retry sends the same event id. A note under the person's own key says "Published to 0/N", with no retry, as before.
- **A named relay list is the whole list**: `args.relays` and `opts.relays` (tests) never get it, and neither does a note under the person's own key with a `bmb:relays` override. The site path does not read that override: an Anonymous note goes to `DEFAULT_RELAYS` and to this relay. So the modals pass `author: identity` to `publishBoostNote`, never `relays`.
- **The app has no way to delete a boost note**, so no kind:5 goes there. Code that adds one must send the kind:5 to this relay too.
- **`OWNER_RELAY` (`wss://chadf.nostr1.com`) is the second one, with the same rules** (Chad, 2026-12-19: "I would like everything sent there as well", and not in the default list, "since that's a personal relay"). It gets the note with the person's relays, and nothing waits for its answer. It takes whitelisted keys only, so a listener's own note is refused there and a one-time key's too: that is normal. A new site key goes on its whitelist, which Chad edits. The browser still connects there, and the owner runs that relay, so the privacy page names it. No zap receipt goes there.
- Pins: `check:boostrelay`, `e2e:boostrelay`, `e2e:boostreads` for the reads, and `e2e:sitestamp` for the two modals. **No test may reach the real relay: Reed counts what arrives.**

**The app's own relay is `OWN_RELAY` (`lib/beta.ts`), `wss://relay.boostmebitch.com`** (Chad, 2026-12-31: "I want a relay so I do t have to rely on primal and others."). The app still sends everything to the relays above. This one is there so that the app goes on working when Primal, Damus, nos.lol and Fountain are all down. Its code is `lib/nostr/own-relay.ts`; its rules are in the repo chadf-server (`server/relay/policy.py`).

- **`OWN_RELAY_SITES` in `lib/beta.ts` is the one switch, and every site is on it** (Chad, 2027-01-01, after days of tests on alpha: "can we set up WWW to start sending stuff to this relay"). Boost Me Buddy counts as `'www'`, so its privacy page names an address of the other brand, and says why. The privacy page and `/llms.txt` name the relay only where the switch is on, and a kind or a list only where that site has it: clips, records of streamed sats, bookmarks and the queue are on alpha only, and a playlist goes to Nostr only with its own switch.
- **Its socket is the first one that a page opens, and a connect to it may take 7 s** (`openOwnFirst`, `pool.ts`). Chrome holds each new socket of a tab back by up to 5 s when many of its sockets failed: after 16 failed ones the next opened after 1.7 to 4.8 s (2026-12-31). In an outage the other relays fail at each read, and nostr-tools gives up after 4.4 s. So the one relay that worked was late: a page showed no boost and no like, and a like was not sent. Against the real rules of the relay all 4 full runs of `e2e:outage` were red, and none before had shown it, because the clock of that test ran ten times too fast for Chrome's own. **The socket of a remote signer is held back in the same way**: in an outage it can take 8 s after a page load until the signer is there. A press before that waits for it (`lateSigner`, [`signers.md`](signers.md), "A press waits for a signer that is on its way").
- **It stands BESIDE the list of relays, never in it.** It takes podcast events of this app only, so in `DEFAULT_RELAYS` it would refuse most of what the app sends, and each refusal would count as a relay that failed. A caller that names its relays and a `bmb:relays` override send it nothing and ask it nothing (`ownRelay`). A NIP-65 list or a link that names it adds no second copy, and its "none" is no answer there either (`besideOwn`, relays.ts).
- **What goes there: boost notes and their receipts, a person's lists, and what a person posts about a podcast** (the next two sections). Each kind comes by a line of its own at its publish, and `check:ownrelay` holds the list of the files that may do it. **No wallet backup goes there** (Chad, 2026-12-31: "Yes exclude the wallets for now"); the relay refuses them too.
- **The receipt goes first, and the note waits for its OK** (`ownSend(exact, receipt)`). The relay takes a person's boost note only when it holds the 9735 that the note quotes, signed by this site's key. A receipt that did not get there goes out again right before the note. The relays of the list wait for none of this.
- **Two notes never go there: a person's note with no receipt, and the note of a one-time key.** The relay refuses both, always. They are on the other relays, as before.
- **It never slows or fails a send.** Nobody waits for it while a relay of the list took the event: "Published to N/M" counts the list only, and a refusal is one `[own-relay]` console line. When NO relay of the list took the event, its answer is waited for (`OWN_ONLY_WAIT_MS`, 5 s at most), the note counts as posted, and it is the one relay in `acceptedRelays` and in the link. Else it is in neither: the number would depend on which relay was faster. This differs from `BOOST_NOTE_RELAY` on purpose: this app's pages read their boosts from here, so "posted" is true.
- **The boost reads ask it beside the main read** (`withOwnRelay`: the five boost reads and the events that they quote). It is a full source and not an accelerator, so a read waits for it: one second at most, and after a slow answer not at all for a minute. A read in that minute starts it again only when it lasted its full second and this relay still had not answered. With no relay of the list connected, the read waits until this one is done.
- **A post that it missed while it was down is not sent there later.** The other relays have it.
- Pins: `check:ownrelay`, `e2e:ownrelay` (against a stand-in, or against its real rules in Docker), and `e2e:sitestamp` for the two modals. **No test may reach the real relay.**

**A person's lists on the app's own relay** (`lib/nostr/own-list.ts`; Chad, 2026-12-31: "But shouldn't we be saving all of the users data?"): the favorites (10333), the settings (30078 `boostmebitch:settings`, and the site's own), the place in an episode, and on alpha the bookmarks and the queue. `readList` is the ONE read of all of them. Two groups that do not wait for each other: the relays of the list, and this one.

- **The newest version of both groups wins, in each read.** A save goes to both at once and counts as saved when one relay took it, this one included: in an outage it is the only one.
- **"There is no list" from this relay alone is no answer.** It is never counted in `answered`, so it never starts a new list. On 2026-11-18 a sign-in put 2 favorites in the place of 81, because one relay said "none".
- **A save over a version that only this relay gave is dated one second after THAT version, not now** (`dateOver`, `own.alone`). Other apps do not write here, so an old version here is normal, and a device that is new cannot tell. In the first build, one ♡ in an outage over a list of 3 went out with the date of now and beat the newer list of 5 on every relay that came back (found in review, before a merge). Now the newer list wins, and the device adds its change to it: the favorites keep the baseline from before the outage beside (`agreedBefore`, `bmb:fav_before`) and join it to the later claims at the next version that a relay of the list gives (`claimsAfterOutage`; the claims of an encrypted half wait for the read that opens it, or a heart of the outage is lost in a Private list), the shared settings keep their change waiting, and no change of the queue is final by such a version (`alone` in `QueueRead`). The bookmarks and the site's settings carry a time per entry and need no more. The place is one value with the time of the listening.
- **An old copy of this relay never wins over a version that this device saw.** `bmb:list_seen` keeps the date of the newest version that this device saw. An older one from this relay reads as "no answer" (`own.silent`), and the newest version goes there again.
- **Nothing goes over its copy before it answered, or when that copy is newer than the version that the new one was made from** (`sendOverOwn`). A read before a save always gives it its second, also in the pause after a slow answer: after an outage it can hold the only copy of the last change.
- **A relay that is behind gets the newest version again, the same signed event** (`bringUpToDate`), so the signer is not asked. This is new for the big relays too: one that was down at a save kept its old version for good. When this relay alone gave the newest version, each one is first asked for a deletion of that address (`sendAgain`): a list that was deleted in another app must not come back from here. **The favorites send only to this relay so**: on the others an older copy can be the last good list, and `mayReplaceCopies` decides that, on alpha only. So on beta and the main site a favorite that only this relay took in an outage reaches the others with the person's next change of the favorites, not at the next page load.
- **This relay is a copy of the others, with no measure of what is gone** (`bringOwnUpToDate`; at each page load before any refusal, and at a press that has nothing to publish). A list that was removed or made shorter in another app, which does not write here, must not stay readable here: `/privacy` promises that. Its own job does the same each hour from Damus, Primal, nos.lol and Ditto, also when nobody opens the app again (`job.py catchup`, chadf-server). So an old copy here is never the last good list for long: that is in the nightly backups, for 7 days.
- **"Remove from Nostr" writes the empty newer version there too, and is done only when a relay of the LIST took it** (`assertRemoved`). This relay gets it after that (`afterList`): with the empty version here alone, the next press said "There is no copy on Nostr" while every other relay held the list. Down at that moment, it gets the removal at the next page load on the same device (`bmb:own_removals`, `sendRemovals`): after a removal the app reads that list no more, so no look would bring it there, and the favorites offer no second press. The relay deletes what an empty version replaces; its backups keep it 14 days at most. Such a removal is dated now, also over a version that only this relay gave.
- **The favorites are shared with other apps, so to take entries off them asks for more** (`ownWordOnly`): a removal, a switch to Private and a RESTORE are refused when only this relay gave the list and too few of the others answered. In review, a removal made from an old copy here went over a newer list on relays that came back before the signature. A switch to Private is also done only when a relay of the list took it, like a removal: else the dialog closed while the list still stood there in plain text.
- **Known limits.** A change that only this relay took is lost when the device that made it never opens the app again, and a newer list stands on a relay that was down, or another device saved while this relay answered later than its second. A new device in an outage can get an old copy that says Public from a person who chose Private while this relay was down, or with a list of relays of their own (`bmb:relays`): a ♡ then stands here in plain text until the outage is over, and in the nightly backups of this relay for 14 days at most. After an outage, "A change made here is not on Nostr yet" can stand at the settings until the next change, with a signer that a page load does not ask: nothing is lost. A list that another app deleted by its address, and that only this relay still has, shows for that one load: it goes to no relay again, and the deletion comes here in the same load or from the relay's hourly job. A deletion that names the event id alone is not found by that question (`sendAgain`); a relay that has it refuses the list itself.
- **No wallet backup**: `wallet-backup.ts` has a read and a send of its own, `check:ownrelay` keeps it so, and `e2e:ownlists` sends both backups and looks.
- Pins: `check:ownrelay`, `e2e:ownlists`.

**A person's posts on the app's own relay**: a comment, a reply and a quote (kind 1), the like of an episode (17), a playlist (32333) and the moderator's list (30078), a clip and its note (35333, 1), the record of streamed sats (3369), and the kind 5 that removes one. Each goes there with `own: ownSend()` at its publish. A repost (6), a summary (33369), a live chat line, a profile, a follow list and a mute list do not: the relay refuses them.

- **A reply or a quote goes there only when it names a podcast** (`ownSendPost`). The relay takes an answer to any event that it holds; an answer to any other note is not its business.
- **The reads that must know "every relay answered" use `collectBesideOwn`**: likes, playlists, clips. It adds this relay's events, and `complete`, `reached` and `answered` go on speaking of the list alone. So an outage shows a like count as `N+`, a playlist that only a big relay has as "could not ask", and a clip note as "unsure", never as "there is none". **"None" from this relay is never an answer.**
- **A playlist or a clip that only this relay has goes to the others at the next look**, as it was signed: it was saved in an outage. The other way round too: when this relay alone holds a version that is older or removed, it gets the newest one, or the kind 5. (When a relay of the list still has the same old version, this one keeps it until its hourly job.) That also when the read is not whole, because this relay is a copy of the others: a playlist that was removed in another app must not stay here because one relay is silent. For a playlist only then: a visitor's browser would else send it the playlists of strangers, and it takes 10 new keys a day from one address. The note of a clip goes too, for 7 days.
- **A post that its author deleted in another app is not shown because this relay still has it.** Notes ask for deletions by the note's id anyway. A like that this relay alone holds costs one more question, by its id (`fetchEpisodeLikes`): the read by episode does not find a deletion that names no episode, and the other relays dropped the like itself. The relay's own job takes the deletion each hour.
- **The site is asked before a clip goes to the others, and a clip that stands here alone is removed here alone** (`passOn`, `removeClipEvent`, clips.ts). The maker can hide their name on it, or delete it, before the others are back. In review (2026-12-31) the next look then sent the clip to every relay, with the key that "Hide name" hides; and a removal names that key too. A read before a removal passes nothing on, for a playlist also. "Here alone" needs a yes or a no from each relay of `DEFAULT_RELAYS`: with one of them down the removal goes to all.
- **A removal that failed is remembered** (`bmb:asked_gone`): "Still on Nostr" was the answer in an outage, so the next look must not hand the clip or the playlist to the others. A new SEND, SAVE or removal ends it, and so does a removal that finds it nowhere, with the answer of this relay in it. This device only: another one does not know of the press.
- **A SAVE of a playlist over a version that only this relay gave is dated one second after that version** (`ownAlone`, as `dateOver`). A newer version on a relay that was down then wins, and the edit is lost: a playlist has no merge. A clip needs no such date, because its words come from the site's own copy.
- **A record of streamed sats that only this relay took still waits on the device**, signed, and goes to the others later. Other apps read a person's sats there.
- **A playlist or a clip is "removed" only when a relay of the list took it** (`assertRemoved`), and this relay gets the removal after that, or at the next page load when it was down (`afterList`, `sendRemovals`), as with a list. A like is different: this app reads the removal from here, so this relay alone is enough. When this relay missed it, the device keeps it in the same way (`besideList`). **"It was not on Nostr" needs the answer of this relay too** (`ownSilent`, `noneInRead`): it can hold the only copy, saved in an outage. While it is silent, the edit form, a SAVE, an opened playlist and a DELETE say that not every relay answered (`cannotTell`), and REMOVE IT FROM NOSTR sends the removal. The POST of a clip goes on all the same: this relay never stops a post. So the row can say "Not on Nostr", and a press can post a second note, when the first one stands on this relay alone and it does not answer.
- **Names and pictures are not on this relay.** When no relay of the list is connected, `fetchProfiles` and `fetchProfile` ask the read index (`indexProfiles`, `GET /profiles`), which knows who boosted. `fetchProfiles` asks it too when the relays are connected and not one said a word until the time ran out. **`timedOut` says that, not `allEosed`**: the close of the subscriptions makes nostr-tools report the aggregate EOSE, so that flag is true after a timeout. Each profile is checked against its signature. `fetchProfileDetailed` never does, and nothing of this answer goes into `storage.profile`. A profile that this device has goes before the index's: the signed-in person's own address is the reply address of their boosts. A device that has none (a new one, or a profile older than 7 days) takes the index's in an outage, and that can be an old address of the person. **The names of a mute list never come from the index** (`index: false`): the index is our server, and a mute can be private. ⚡ zap on a note card takes the name from that profile, never the address (docs/money-boosts.md, "⚡ zap on a note").
- **Known limits.** A comment, a reply, a quote or a like that one side missed is not sent there later. The same for a like that was taken back in an outage: it is gone here, and other apps go on showing it. A note that its author deleted while this relay was down can show again in an outage. A playlist or a clip that another app deleted by its event id only, and not by its address, goes to the others again when this relay still has it. The moderator's list comes from this relay alone in an outage of all the others: a hide that it missed does not count until they are back.
- Pins: `check:ownrelay`, `e2e:ownposts`, and `e2e:outage` in a browser.

**`backupReadRelays(identity)`** (same module) is the READ-side set for an encrypted-to-self kind:30078 backup — the union of `resolvePublishRelays` *and* `DEFAULT_RELAYS`, deduped, capped at 20. The union rather than just the publish set covers a specific race: on a fresh sign-in via Amber on Android, NIP-65 hydrates *in parallel* with everything else inside `loadProfile`, so a user who taps "Restore from Nostr" before that resolves has `identity.writeRelays` still undefined and `resolvePublishRelays` falling back to `DEFAULT_RELAYS`. If the backup was originally published from a session that *did* have write relays, it may live only on the user's outbox — and a narrowed read would miss it. Querying both sides covers either case without weakening the publish path, which still targets only the user's intended write relays.

**This matters more than a normal read because of how the failure presents: a backup read that silently narrows its relay set doesn't error, it reports "no backup exists"** — which is the one answer a restore path must never get wrong, and downstream of it sits a *replaceable* event that a backfill may then overwrite. Shared rather than per-module because it was duplicated byte-for-byte in `wallet-backup.ts` and `settings-backup.ts`, and the second copy's own comment already said so ("Mirrors wallet-backup.ts:readRelays"). See [`signers.md`](signers.md) for the decrypt half of the same path.

**A sign-in paints the account's caches into the store before hydration runs — the page-load restore effect is a different path and does not cover it.** That effect early-returns on `if (identity) return;`, so `completeSignIn` (the extension / Amber / bunker / local sign-in path, and the extension account-switch detector) never reached it. The gap was not cosmetic. `localFavoriteEntries()` reads the **store**, seeded from the `:guest` bucket; `storage.favBaseline` is read from **disk** and names every id this device last agreed with the relay on. Signing in on a device that already had favorites therefore handed `mergeFavoritesList` an empty `local` beside a full baseline — the removal test *ours, and we no longer hold it*, satisfied for every entry at once. The merge came out empty; `setFavorites` writes through to localStorage; the device's own cache went with it. `planFavoritesPublish` refused the publish, so the relay copy survived — the local one did not.

Favorites **union** the store rather than replace it, unlike the restore path: a signed-out user's favorites live in the store and are adopted on first sign-in by design, and the identity-switch block above has already cleared the store when this is a switch, so nothing leaks from A into B. Mutes **replace**, matching the restore effect — there is no guest-mute adoption path, and showing a `:guest` mute the account's own state doesn't carry renders a control the user cannot turn off. Mutes had the milder half of the same gap: the store kept the guest set until `hydrateMutes` resolved, so a hydration that hung (see the decrypt rule below) left the mute list empty for the whole session rather than falling back to the cache already on disk.

**Plan before you paint. `setFavorites`/`setFavoriteEpisodes` write THROUGH to localStorage, and that cache is an INPUT to the next hydrate, not a copy of its output.** `cached[feed.feedGuid]` in `runHydrate` is the only thing that tells a real album favorite from a group opened purely to place a track — the wire cannot restate that distinction — so painting an empty merge does not blank a screen, it destroys the record that keeps those rows recoverable, and the next load reads every one of them as placement-only, permanently.

`planFavoritesPublish` already knew the shape that must never be believed. It was consulted too late and too narrowly: it ran **after** the store had been replaced, and only `plan.publish` was read, so `wholesale-delete` fell through to the `else` branch and called `onSynced(plan.baseline)` — `baselineFrom(local)`, i.e. an EMPTY baseline, recorded as agreement, beside an `'ok'` status, for a list the planner had just refused to write. That is the exact failure the `wholesale-delete` reason exists to prevent, committed one layer out from `syncFavorites`, which gets it right.

Two shapes now refuse, and both behave exactly like a degraded read — keep what is on screen, publish nothing, record **no** baseline:

- `plan.reason === 'wholesale-delete'` — the merge is empty over a **relay** list that is not.
- The merge is empty over a **cache** that is not. Same mistake, caught when the relay copy is missing too (a narrowed read, or another app's delete arriving before this device has hydrated).

Both surface `<FavoritesSyncNotice>`. Its wording names the consequence — "couldn't confirm your list" — rather than one cause, because from the notice the two are indistinguishable and "couldn't reach the relays" would be a lie in the second case. The user's action is identical either way.

**Read a shared list from the relays you WRITE it to, and don't start the read before you know what those are.** Favorites (kind:10333) and mutes (kind:10000) both read-merge-republish, and the republish targets `resolvePublishRelays` — the user's NIP-65 write set unioned with `DEFAULT_RELAYS`. `loadProfile` used to fire both hydrations *alongside* the kind:10002 query that produces that write set, so `identity.writeRelays` was still undefined and both reads saw the defaults alone. That is the same race `backupReadRelays` exists for, one level up, and it is worse here than for a backup: these two events are replaceable and multi-writer, so a merge computed against a version that never included half the relays is a merge that can publish over data it never saw.

**Be precise about the size of that hole, because `resolvePublishRelays` unions `DEFAULT_RELAYS` into every publish and so absorbs most of it.** For an event *this app* wrote, a defaults-only read is a SUBSET of where it was sent and normally finds it. Four narrower cases survive, and only the first is ordinary:

1. **Another app is the writer.** Nothing makes a third-party client publish to our five defaults; it publishes to the user's outbox. This app never *creates* a kind:10000 — Damus, Amethyst and Coracle do — and kind:10333 is shared by design, so both are exposed. `hydrateMutes` compounded it by passing `undefined` for `queryRelays`, which `fetchMutedPubkeys` reads as `DEFAULT_RELAYS`.
2. **The 20 cap.** `writeRelays` are listed first, so an account with 20 or more slices every default off the publish set.
3. **Partial acceptance.** `assertPublished` requires only one relay, so an event all five defaults refused lives on a write relay alone and is still recorded as published.
4. **An override.** `bmb:relays` replaces the defaults rather than joining them. Nothing in the UI sets it, so this is theoretical.

**This is the invariant "read from where you write", not the explanation for a reported disappearance.** An earlier version of this section claimed the second — that signing in on a phone showed no favorites *because* the events lived only on the user's write relays. That was never demonstrated, and for favorites the union above makes it unlikely. The reported symptom is explained by [`ui.md`](ui.md)'s in-flight empty-library claim, and possibly by the sign-in cache wipe below.

Two things fix it together, and neither is sufficient alone:

- **`bmb:wrelays:<npub>` caches the resolved write set**, and `resolvePublishRelays` falls back to it whenever `identity.writeRelays` is absent. That covers every caller at once rather than asking each to remember, which is the same reason the sanitize step lives there. The live NIP-65 answer always wins over the cache — a user who narrows their write set must not keep publishing to relays they just dropped — and an empty answer is never cached, since `fetchRelayList` returns the same `null` for "no kind:10002" and "nothing answered".
- **`fetchRelayList` asks `DEFAULT_RELAYS ∪ PROFILE_RELAYS` (purplepag.es), never the defaults alone.** On a device or origin with no cached write set, its answer is the ONLY way the write set exists, and every read above falls back to the defaults without it. It queried the defaults alone until 2026-11-23, and on a new Vercel preview origin the owner's Spark backup — on two of his four write relays, none of them a default — read as *"No backup found on your write relays."*: damus failed to connect, nos.lol hung, and primal and fountain did not hold his kind:10002. purplepag.es held it and sent EOSE in under a second, a miss included, so it costs no wait (`querySync` already waits for the slowest default). The figures are in the comment above `fetchRelayList`.
- **Hydration awaits the write set when this device has no cached one.** That is a first-sign-in-per-account cost only, paid against a query already in flight, and it is what makes the cache exist in the first place. Every later load starts wide immediately.

**A new read of a shared, replaceable, multi-writer event inherits this: pass the publish relay set explicitly, and treat a missing one as a reason to wait rather than a reason to narrow.** `fetchFavoritesList` already refuses to default its `queryRelays` for exactly this reason; `fetchMutedPubkeys` still has a default, and the hydrator now overrides it.

**Cap every signer decrypt — a NIP-07 extension that goes away does not reject, it hangs.** `withDecryptTimeout` (`lib/nostr/signer.ts`) is shared by the NIP-44 backup reads and the NIP-04 private-mutes read. iOS Safari kills an extension's background while a relay query is in flight, so the decrypt issued after that query returns never settles: no rejection to catch, no error to log, just a pending promise. `hydrateMutes` awaits it and its caller swallows failures with `.catch(() => {})`, so the entire mute list was lost in silence on that path. The timeout turns the hang into the branch that already exists — park the ciphertext verbatim, keep this device's cached private entries — which is a degradation the code already handles correctly.

**`sanitizeRelays(urls)`** drops any entry that isn't a parseable `ws://`/`wss://` URL (gated on `new URL()`), dedupes, strips trailing slashes. Applied at **every point an untrusted relay list enters a pool query**: `fetchRelayList`'s NIP-65 parse, the output of `resolvePublishRelays` (falls back to `DEFAULT_RELAYS` if sanitizing empties it), and in `lib/nostr/discover.ts` — `fetchAuthorWriteRelays`, `fetchQuotedEvents`, `fetchSocialInteractThread`.

A corrupt entry (a NIP-65 `r`-tag of `"avatar wss://purplerelay.com"`, or spam stuffed into one) otherwise reaches nostr-tools' `normalizeURL`, which **throws `Invalid URL` synchronously inside `pool.querySync`/`subscribeMany`**; that rejection escapes per-call try/catch and aborts the whole flow. **A `startsWith('wss://')` check does not catch this** — only `new URL()` does, because a comma in the host is what throws. Defense in depth: `collectEventsByAuthors` wraps its `subscribeMany` so a survivor resolves empty rather than aborting.


## Favorites (kind:10333) — SHARED with other apps

♡ toggles a favorite on a podcast row (`<FavHeart>`), an episode row
(`<FavEpisodeHeart>`) or a track a show played (`<FavTrackHeart>`), all in
`components/fav-heart.tsx`. They go into **one**
plain replaceable event at **kind 10333** — no `d` tag, one per pubkey — an
app-neutral address shared with StableKraft and any other app implementing
[the spec](https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-favorites.md).

**That document, not this code, is the spec, and it is not ours to change.** It
lives in its own app-neutral repo precisely so neither implementation owns it. A
change to the format is a PR there first; `docs/pc20-favorites.md` is only a
stub pointing at it. The kind is **self-assigned, not NIP-allocated** — relay
filters are kind-scoped, so a later NIP landing on 10333 would put two unrelated
event types into every query either app makes.

### `content` — the private half, and the carry rule

`content` used to be empty and public, on the reasoning that a second app has to
be able to read this list. Half of that is still true, and the other half was
always wrong: `i` is a **single-letter tag**, so relays index it, and a `#i`
filter answers *which pubkeys favorited this feed*. The list is searchable in
reverse, not merely readable by someone who already has the pubkey. `content` is
the only free slot in the event, and the spec now specifies NIP-51's split for
it — public entries in tags, private entries in `content` as a stringified tag
array, NIP-44 encrypted to the author's own key.

**Two switched pieces, and the order is not ours to choose.**

**1. The carry rule is ON, unconditionally, and it has nothing to do with
whether this app uses a private half.** The spec's rule 4 — *carry what you
can't read* — covers TAGS and says nothing about `content`, so a writer
following the document to the letter republishes the empty string the format has
specified from the start, and erases every private entry another app wrote:
silently, on someone else's device, with no undo, while behaving correctly by
the document it was written against. `publishFavoritesTags` therefore **takes**
`content` rather than hardcoding `''`, and the only two sources are the read
(verbatim) or an encryption the plan asked for. A `''` written by habit is
another app's private favorites deleted.

**2. The private half is behind `PRIVATE_FAVORITES_ENABLED`, and it is now
true** (#232) — StableKraft carries `content`, so the other writer this was
waiting on has shipped. `storage.favPrivateOptIn` (set by
`window.bmbEnablePrivateFavorites()`) remains the per-machine hatch.

**The gate stops you CHOOSING private; it must never retire a list that is
already private.** It is enforced at the three places a human chooses — the
disabled segment, the disabled radio, `<FavoritesPrivacyModal>`'s apply — and
nowhere else. `favoritesMode` reports the stored value unchanged and
`seedFavoritesMode` adopts `'private'` off the wire whether the gate is open or
not. The tempting version, downgrading a stored `'private'` to `'public'` so
the flag is a real off switch, shipped for one commit and is a **plaintext
leak**: a device that already keeps its favorites in `content` would read
`'public'`, put `localFavoriteList()` in the public half, and republish the
whole library as relay-indexed `i` tags beside the encrypted half it was
ignoring. A build that cannot offer private must not silently do the opposite.

**And it must never gate the DECRYPT.** Put it in `runHydrate`'s
`decryptPrivate` and an account already in private mode reads back as
`privateUnreadable` on every load, which makes `wantsPrivateWrite` true, which
returns `'private-unreadable'` before the paint — degraded forever, with an
"unlock" that re-enters the same gated path, over a list sitting readable on the
relays. It also poisons `seedFavoritesMode`, which counts an unreadable half as
evidence of a private one: never attempting the decrypt makes that true for ANY
non-empty `content`, so a third app's field seeds mode `'private'` on a build
that could not use one. Enforce the gate where a human chooses, nowhere else.

**ONE choice for the whole list, not one per entry.** The spec permits a split;
this app deliberately does not offer one. `localFavoriteList()` goes wholly into
one half and the other is still read, merged and carried, so another app's
entries survive either way — and one choice is the difference between two merges
per cycle and 2N of them.

Four things break under a private half, and none of them is optional:

- **Idempotence, immediately.** NIP-44 draws a fresh nonce per encryption, so
  the same entries produce different bytes every time. Compare ciphertext and
  `planFavoritesPublish` can never report `'unchanged'` — every page load
  republishes and two apps rewrite the event at each other forever,
  self-inflicted. The comparison is on the **decrypted arrays**, and the
  ciphertext is compared only where we could not decrypt it. `encryptPrivate` on
  the plan is false in the common case and that is the point.
- **The baseline gains a half.** Moving an entry public→private is a removal on
  one side and an addition on the other. Against one shared baseline those
  cancel destructively: the public merge sees *ours, and we no longer hold it*
  and drops it, and the private append pass sees the same id in the baseline and
  skips it as *another app removed this*. Gone from both halves, one publish,
  every other guard satisfied. `privateFeeds`/`privateItems` are optional and
  absent reads as `[]`, so a baseline written before this shipped reads as
  all-public — which is what it is. `baselineHalf` is the only way either merge
  should reach one.
- **Which half a claim may be COMPUTED from.** Three positions exist and only
  the middle one is right. Splitting one local list by mode
  (`baselineForHalves(local, privateLocal)`) **blanks** the inactive half, so an
  ordinary publish disowns every claim on it and those entries become
  unremovable — *"I unfavorited 2 and they came back"*. Deriving **both** halves
  from their merges over-corrects: `syncFavorites` hands the inactive half
  `EMPTY_LOCAL` on every cycle, so a claim made off its merge has nothing
  backing it next time round and the removal test drops the whole half. Cycle 1
  claims another writer's entries and cycle 2 deletes them — a public-mode
  device published `content: ''` over a foreign private half, and a private-mode
  device published `[]` over a foreign public one, both measured against the
  shipping module. Cycle 1 need not publish for this: the hydrator records a
  baseline on `'unchanged'` too. So the **active** half is `baselineOfList` of
  its merge, and the inactive one is `previousBaseline` — carried, which keeps
  the claims made while it WAS active so a switch still removes what it moved.
  A **withdrawal** feeds neither half and takes down everything this device
  claimed, so afterwards it claims nothing in either; carrying there would make
  `fresh` suppress an entry the user later re-favorites. **The pin has to be two
  cycles**, because a single cycle emits correct bytes and only the baseline
  beside them is wrong.
- **Rendering a half is adopting it, and adopting the wrong one leaks.** The
  store writes through to `localStorage` and returns as `local`, which goes
  wholly into the active half — so anything the hydrator paints out of the
  inactive half is republished into the active one. Own entries: that is the
  switch working. Another writer's: a migration nobody asked for, and in the
  private→public direction a disclosure, since `i` is single-letter and relays
  index it. `claimedByBaseline` filters the inactive half's rows to what this
  device claims; the active half is joined whole. A foreign private half is
  therefore carried but not shown, which is the deliberate cost.
- **`wholesale-delete` had to widen, and only to the UNION.** Its test is *the
  merge came out empty over a read that is not*, and switching to private is
  exactly that shape — so a per-half test would refuse the feature it exists to
  protect. The union is the honest question because both halves are fed from one
  local list: an unhydrated store empties them together, while a switch moves
  entries across and the total never drops. Pinned both ways in `check:favsync`.
- **Amber.** `nip44_encrypt` reaches it through the `nostrsigner:` URI, which Amber up
  to 6.6.9 URL-decodes whole and only then splits on `?` — and item guids are routinely
  permalink URLs, which is exactly why `parseItemGuid` is not UUID-gated. One
  favorited track with a query string in its guid would make every private
  publish on Android fail forever, with a message that reads as *"Amber isn't
  installed"*. `encodeAmberSafe` is the usual answer and is **wrong here**: it
  would put `bmb1.…` inside the ciphertext and the other app would find
  something it has never been told about. `encodePrivateFavorites` writes `?` as
  the JSON escape `\u003f` instead — an escape every JSON reader already
  understands, so interop is untouched.

**A private half we could not open is not a private half that is empty.** Four
causes collapse to one `privateUnreadable` state: the caller declined to spend a
prompt, the signer has no NIP-44, the decrypt threw or timed out, and the
plaintext was not a tag array. Downstream they mean the same thing — carry the
ciphertext, derive nothing from it, report it — and collapsing them here is what
stops a fifth being handled differently by accident.

That last cause used to be an open hole in `lib/nostr/mutes.ts` and is now
closed: a `JSON.parse` succeeding on a non-array left the blob marked readable
and empty, and the next republish rewrote `content` from those empty lists.
`parseMuteTags` answers `null` for it, the caller parks, and `check:mutes` pins
it against the version that returned `[]`.

**The cold start never asks Amber to decrypt.** Its approval sheet renders the
plaintext, and `mutes-hydrator.ts` measured approving one on a Pixel 6 returning
the user to the launcher, so the request never resolved and the prompt came
straight back. `hydrateFavorites` gates on `unattendedDecryptOk()` as well as on
`decryptWithTimeout`'s own refusal — the library one arrives as a rejection
inside a `.catch(() => {})`, which is invisible. `syncFavoritesNow(identity,
'user-initiated')`, behind the sync notice's **unlock**, is the route in.

**Size.** `PRIVATE_PLAINTEXT_MAX` is 60 KB. NIP-44 v2 as originally published
capped plaintext at 65535 bytes; a library built to that text rejects anything
past it, and an unreadable private list is indistinguishable from an empty one.
Ciphertext runs 1.5–1.9× the plaintext after padding and base64.

**The line that matters in practice is 40,960 bytes (`PRIVATE_PLAINTEXT_WARN`),
and it is a padding step, not a guess.** NIP-44 pads a plaintext of 40,960 bytes
to 40,960 (54,704 characters of base64), and one byte more to 49,152 (65,628
characters). The second is past the 65,536-byte event limit of strfry's default
config and past what a NIP-46 request can carry (`NIP46_MAX_REQUEST_BYTES`,
65,535): so over a bunker a list past the line cannot be SIGNED at all, and on
many relays it cannot be stored. Three consequences, all since 2026-12-20:
`syncFavorites` and the hydrator pass `privateMax: PRIVATE_PLAINTEXT_WARN` on a
bunker, so the planner answers `'private-too-large'` instead of sending a sign
request the transport refuses; a `BunkerRequestTooLargeError` from the encrypt
or the sign maps to the same reason; and "Who can see them" shows the size past
the line (`favoritesPrivateBytes`, measured where the half opened).
`check:favsync` measures both sides of the line with the real `nip44.v2`, and
`npm run e2e:favprivate` §3 drives the warning.

**An emptied private half is a question (`'private-missing'`).** A writer that
replaces the list without carrying `content` takes the whole private half away
in one event, and the merge reads every absence as a removal. With nothing new
on this device the `'wholesale-delete'` guard held it, but stuck, behind a retry
that reads the same list; with ONE new local favorite the planner published that
one into an empty half and the hydrator painted 1 of N, so the device's copy was
gone too. `missingPrivateEntries` counts the entries the baseline claims as
private that neither half of the read names, and in a private list only when the
read private half has no entry at all (a half with entries left is the ordinary
removal case). From ONE missing entry the planner returns `'private-missing'`
before the paint and the notice asks; a floor of three, as `massRemoval` has,
dropped the last copy of one or two. **"restore them"**
(`restorePrivateFavorites`) runs ONE cycle whose baseline has no private claims
on what this device holds, so the merge reads those entries as additions and
encrypts them back in (nothing is stored first: a denied signature leaves the
claims, the entries and the question), then hydrates: the held paint missed what
the other app added, and a list that went public behind the question needs its
new mode. **"remove them here"** (`removePrivateFavoritesHere`) answers
`removalConfirmed` with the count, the merge drops them, and nothing is
published, because the list on the relays already lacks them. That count answers
this question only, not a `'mass-removal'` in the same pass.

**In a PUBLIC list the two answers change**, because the mode follows a
`visibility: public` that the other writer stated (`seedFavoritesMode`). Every
entry this device holds then feeds the PUBLIC merge, and only the private
baseline claims these, so the merge reads them as new local favorites. An
ordinary cycle would publish them as plaintext `i` tags, which relays index and
nobody can take back. So **"restore them" is not offered** (the notice says the
list is public now and points at Private in "Settings, Favorites"; a cycle that
settles on public ignores `restorePrivate`), **"remove them here" takes the
claimed entries off this device first**, with their private claims
(`dropPrivateClaimsHere`), before the cycle runs, **and no `removalConfirmed`
lets it through**. A private half that still holds other entries is no excuse
there either, so the missing ones are counted then too. Pinned by
`npm run e2e:favprivate` §6 and §7.

**A public cycle nobody pressed for puts no known-private entry in the public
half (`splitKnownPrivate`).** The question covers what the list LACKS. When the
encrypted half still holds the entries, nothing is missing, and the public merge
would take them in all the same (§12). The mode can turn public with no press on this
device, because another writer can state it and the setting is synced. So both
callers split the held list: what a private claim or `privateHere` names, and the
public half does not, feeds the PRIVATE merge, which keeps it; the rest feeds the
public one. It holds whether or not the half opened. When it did not, the
hydrator paints nothing (the paint would drop them from this device) and says the
half was not opened, while a ♡ that adds nothing new still publishes the public half and
carries `content`. The planner's wipe guard counts the hidden entries, or taking off the
last public favorite would read as an empty store. Only a press that answers
"Public" moves a private half to public (`chosePublic`, `licensedPublic`): the
dialog, and "move them into my public list". The second answers only for the entries that its
confirmation counted (`movePrivateToPublic`, `covers`): a private favorite that only this device
holds is still a question, and one that another app encrypted meanwhile stays encrypted (§16).
It states no `visibility` that the list does not have, or another writer would move what it left.
`auditHalves` counts an episode with its show, and the move takes its entries from that same count.
**The tags are read once more before the signature (`unansweredPublic`)**: a known-private entry
that the relay did not name in public, and that no answer covers, holds the publish, whatever rule
let it through. Each rule above closes one way in, and a new way in was found four times.

**What another writer keeps private is not in any baseline, so the half itself is asked
(`splitTheirs`, 2026-12-25).** Every guard above reads claims, and those name what this device
put there. An entry of another app passed them all: off and on again at its heart, or held here
before the first read, it was "new" and went out as a tag. Now:

- A public cycle that would ADD something (`newlyPublic`) reads the encrypted half first: from
  `plainCache` when the bytes are the ones this device opened before, else with one unattended
  request, and only when the person lets their lists open by themselves (`mayAskAlone`,
  `listDecryptOnLoadOk`). The answer only SORTS: `content` still goes back byte for byte.
- What the half names, the public one does not, and no claim covers is that writer's. It feeds
  neither merge, and its row is marked `carried` (`onTheirs`), also on an open page.
- **A half that did not open says nothing, and nothing is not "public".** The cycle is held as
  `'private-unknown'`, with a notice: unlock, or "add it as public", which answers for the entries
  it counted (`answeredPublic`) and no other. A cycle that only removes still goes out. Rows known
  as `carried` keep their mark through such a load. A bunker that was only late settles it with no
  press (`onSignerAbsent`, `openFavoritesWhenSignerReturns`).
- `unansweredPublic` counts what the half of this read names as known, for every cycle.
- **A null mode still publishes nothing, also after a press on a notice.** "unlock" can open a list
  with both halves and no stated mode, and the cycle after it took "no mode" for public.
  `syncFavoritesNow` and `addAsPublic` ask "public or private?" instead (`askedFirst`).
- Another writer's rows do not count for the wipe guard while the half that has them is open: the
  paint draws them from there.

Pinned by `check:favsync` and `e2e:favprivate` §18 to §21. `tags` that only gain a `medium` or `k`
line are published on load as before: they name nothing new.

**Moving only on a press is narrower than the spec, on purpose**: there, a writer that can read both halves converges toward the
stated mode by itself. Only a writer that breaks the spec leaves that state, an `i` tag cannot be taken back, and a move that waits for
a press loses nothing.

**A press in the privacy dialog covers everything this device holds**
(`coversHeld` in `syncFavorites`), in both directions. The switch to Private that
the notice names is therefore the restore: with the old claims it was refused by
a question that offers no restore there, or left the entries out (§8). A switch
to Public publishes them, because that is what the dialog says. Nothing else
does.

**A later answer wins over a running cycle (`settingNow`).** A cycle reads the
setting when it starts, and its read can wait for the signer for 30 s. "Not on
Nostr", or Private under a public cycle, pressed in that time now stops it before
the signature (§16). "Also remove my entries" counts as
"Not on Nostr" from the press on (`withdrawing`): it records the setting only when
the entries are gone, and it waits behind the very cycle that it must stop. The
setting is read again after the encryption and after the signature (`beforePublish`),
which a signer can hold too: until a relay has the event, the later answer wins.

**A press that the list overrules ends there.** `effectiveListMode` lets a stated
mode win when the encrypted half did not open, so a press on Private over a list
that states public settles on PUBLIC, and a press is exempt from the split. So
`syncFavorites` refuses when the settled mode is not the answer, and the dialog
puts the setting back (§12 and §14).

**The press carries its answer; the cycle never reads it back from the setting.**
A cycle waits in the queue, and a page load's read ahead of it (30 s on a bunker
that waits for a tap) puts the list's stated mode over the setting. "Private"
pressed then must not run as an answer "Public" (§15). `cycleOptionsFor` takes the
answer and records it again when the cycle starts. "Not on Nostr" starts no
cycle, so `runHydrate` asks for it again after each wait (`stoppedSyncing`), and
`applySyncedSettings` leaves a setting that changed while the backup was fetched.

**What is favorited in Private mode is private from the press on**
(`markHeldPrivate`, called by `requestFavoritesSync` and by the first answer in
the dialog). The claim comes only with a publish that lands, and the signer can
deny it; the next load of a list made public elsewhere then published the entry.
REPLACE carries the mark to the copy (`markReplacedPrivate`).

**A stated mode that agrees with the setting is an answer too.** Without that,
`seedFavoritesMode` fell through to its guess, and a list that states public with
entries in the encrypted half only turned the setting to Private on every second
load (§14).

**The app may not forget that an entry is private while it holds it
(`privateHere`).** The claims are the only mark of privacy, and more than one
path clears them. "Not on Nostr" from this very question is one: when another app
took the entries off already, the withdrawal has nothing to publish and records
an empty baseline over private favorites that are still held. So every baseline write goes through `storeFavoritesBaseline`, and
`privateStillHere` moves a private claim that disappears while the entry is still
held into `privateHere`. In a public list those are asked about like missing
ones, even when the private half did not open or no list exists. In
a private list they mean nothing: the merge adds them back, encrypted. The mark
ends when a half claims the entry again or the entry is unfavorited. Only two
writes may bypass it: `dropBaselineIfWriteFailed`, which spreads the old value,
and a restore from a backup, which empties the store first. The setting is
synced, so another device's "Public" reaches this one without a press here; that
is a question, not an answer (§10).

**Each tab remembers the marks it saw (`favoritesBaseline`, `withTabMarks`).** The
baseline is one for all tabs, and the held list is each tab's own memory. "Remove
them here" in one tab takes the entries and their marks off the disk while another
tab still shows them, and its next ♡ would then read them as new public favorites.
So a reader that asks what is PRIVATE uses `favoritesBaseline`, never
`storage.favBaseline.get`: it adds the marks that this tab saw, for entries that it
still holds and that no half claims. The other tab then asks its own question
(§17). **The marks go to the disk with the rows**: a ♡ writes every row of its tab to
the disk, so without the marks the next page load would read them as new. A store
subscription in `favorites-sync.ts` does it for every change of the rows, the paint
of the cached ones included, and `storeFavoritesBaseline` forgets a mark only when
neither the tab nor the disk holds the entry. The same marks stay when `trustedBaseline` drops the claims, because the rows
can be missing from the disk alone (a full store).

**`withdrawThisDevice` answers `'nothing-there'` only with a list in hand that
names none of this device's claims**, so that press ends in "Not on Nostr". When
NO relay returned the list, the baseline is proof that there was one, and the
planner answers `'create-held'`: nothing is recorded, the claims stay, and the
dialog says that the list was not found. When fewer than `MIN_ABSENCE_ANSWERS`
relays answered it answers `'degraded'`, because one relay can hold an old
version. The first form of this answer covered both, and the dialog recorded "Not
on Nostr" over entries that were still on the relays (§10).

**It answers `'rows-gone'`, and runs no cycle, when this device lost its own copy of
the entries** (another tab, a full store) while the stored claims still name them.
`trustedBaseline` drops those claims, so a cycle can remove nothing, and it would
record its own empty claims: the dialog would then have nothing to offer, and the
next press would end the sync without the removal. So the dialog keeps the offer and
says to reload the page and to wait until the favorites are back (on Amber they come
with the "unlock" of the notice). The same press then takes the entries off (§17).
That load claims the entries of the half that the list's mode names. An entry in the
other half counts as another app's from then on, and stays.

**A withdrawal looks for this device's entries in BOTH halves
(`withdrawalClaims`).** Another device can have moved the list to the other half
since this one last agreed with it, and each half against its own claims finds
nothing of ours there, although the entries are on the list.
For that one merge every claim, and `privateHere`, counts in both halves. It is
never stored: an ordinary cycle with shared claims deletes what a mode switch
moves (§13).

**A load that paints the encrypted half in Private mode claims those entries at
once (`withPaintedPrivate`)**, and does not wait for the publish that may follow.
The signer can deny that publish, and the entries would then be held with no mark
(§13). Only when the rows reached disk,
and never for the inactive half, whose rows are `carried`.

**An item is matched by the pair of show and item guid** (`namesOf`) when the
question and the split ask "does the list name this?". Two shows can hold one item
guid. An entry that tells no show, on either side, matches by the guid alone.

### Testing it without touching a real relay

"Testing locally" and "testing against local data" are different things, and
the gap is the hazard: a dev server on localhost still publishes to
damus.io / primal.net / nos.lol under your real npub, to the event StableKraft
shares. A replaceable event keeps no history, so a bug found that way is found
in production, on someone else's device too.

Three scripts close it:

- **`npm run relay`** — ~40 lines of NIP-01 on `ws://127.0.0.1:7447`, in-memory,
  with replaceable-event semantics (which is the behaviour under test). Point
  the app at it with `bmb:relays`, which REPLACES the default set rather than
  joining it:
  `localStorage.setItem('bmb:relays', JSON.stringify(['ws://127.0.0.1:7447']))`.
  Note this covers the favorites read and write; `PROFILE_RELAYS` is a separate
  fixed list and still reads other people's kind:0 from the public network.
- **`npm run seed:relay -- <npub>`** — copies that account's real kind:10333 off
  the public relays into the local one, strictly read-only. An empty relay is a
  real state and worth testing, but it is the EASY one; the states that have
  cost this repo data need a list with history in it — another app's entries, a
  group that exists only to place a track, a non-UUID item guid.
- **`npm run check:conformance`** — the spec's own 35 test vectors
  (`PC20-Nostr/conformance/vectors.test.mjs`, stated in prose beside it in
  `conformance/vectors.md`) run against THIS merge, through
  the thin shim in `scripts/conformance-adapter.mjs`. The suite lives in the
  spec's repo on purpose — a copy here would drift from the document the way a
  reimplemented check drifts from shipping code — so it needs
  `../PC20-Nostr` beside this checkout, or `PC20_NOSTR_DIR`. Its first run
  found the duplicate-group drop (spec vector 19) and four vectors the
  document had wrong. When it disagrees with `check:favsync`, the spec is the
  authority: fix the code, or change the spec by PR at PC20-Nostr first.
- **`npm run e2e:favorites`** — the whole loop with no account involved at all: a
  throwaway key in the test process reached from the page over a CDP binding, so
  `window.nostr` is indistinguishable from an extension and the NIP-44 is the
  real one. It pins the public publish, the move into `content`, a `?`-bearing
  item guid surviving, **idempotence across two reloads**, and that the library
  still renders. `--headed` to watch it.

That last one exists because everything else guarding this feature is either a
pure function or a DOM assertion, and neither can see the wiring between them —
which is where this feature kept breaking.

### Where a favorite goes — public, private, or nowhere

**The EVENT says which half it lives in, and that outranks anything this device
holds.** `["visibility","public"|"private"]`, per PC20-Nostr's *"A list is
public or private. It is never both, and never partly"*. It goes **second,
immediately after `alt`** (#49), so the list says what it is before it says
what is on it; a reader must still accept it anywhere. Multi-letter on purpose: relays
index single-letter tags, so a `["v", …]` would let a `#v=private` filter
enumerate the pubkeys that keep a private list.

**Why a tag, when the ciphertext already says it.** Almost. "Whichever half
holds entries is the mode" answers for every list that has entries, and it is
what both writers did. It cannot answer for a list that has NONE — a new
account, or one whose last favorite was just removed — and that is where every
user starts. There is no safe default there: guessing `'public'` publishes their
next favorite as a relay-indexed `i` tag on the account of someone who chose
Private in another app an hour ago. The tag also gives a both-halves list a
direction to fold in, which emptiness deliberately refuses to supply.

**`effectiveListMode` (import-free leaf, pinned by `check:favsync`) is the ONE
decision, and it answers two questions at once on purpose** — which half this
cycle writes, and whether it may say so on the wire. Splitting them is how a
writer publishes into one half while the tag names the other.

- **A stated mode outranks `favPrivacy`.** That key rides in the kind:30078
  settings backup, whose d-tag is unbranded, so a stale one is restored on every
  sign-in on every device and both deploys. Two apps therefore hold opposite
  answers about one shared event; letting whichever published last win is how a
  287-entry list flips halves on a page load with nothing on screen. Measured.
- **Only `userChose` may write the tag or change one.** The answer itself goes
  with the press (`syncFavoritesNowDetailed(…, choice)`, `cycleOptionsFor`), from
  where a human actually answers — `<FavoritesPrivacyControl>`'s `apply`, and
  "move them into my public list" — and nowhere else. A
  heart toggle says "save this", not "move the whole list between halves of a
  shared event". Stamping this app's standing default on a legacy list states a
  mode nobody picked, and on a list that already has a private half that stamp
  is what would license disclosing it.
- **Changing it also requires having READ the other half.** A signer with no
  NIP-44 cannot move what it cannot see, so declaring the list public while
  those entries stay encrypted publishes a false claim about someone's privacy —
  and the next writer converges on the strength of it. An EMPTY private half is
  exempt: there is nothing to be blind to, and treating it as opaque would
  freeze every new account on such a signer at whatever the first writer guessed.
- **With the tag, `private → public` may move another app's entries; without
  it, it may not.** The asymmetry existed because no app could tell the user's
  intent for the whole list from the event. The tag is that intent. `syncFavorites`
  folds the halves in that direction only when the user is choosing public now in
  an app that can read the other half; a list that already says public is not
  enough here (`splitKnownPrivate`, "An emptied private half is a question").
- **`'off'` is local and is not on the wire.** There is no third value. Writing
  one would tell every other writer to stop on the strength of one device's
  setting.

**OMITTING `stating` FROM A `planFavoritesPublish` CALL RETRACTS THE TAG, and
that is not a convenience default.** `tagsFromList` rebuilds the whole array
from the model and `visibility` is a managed tag (so a read does NOT carry it in
`foreignTags` — carrying it would replay the copy read AND emit our own, with
the stale one second). A caller that says nothing therefore emits an event
*without* the tag, silently withdrawing a mode another app stated. It defaults
to `statedVisibility(readTags)`; an explicit `null` is the deliberate "state
nothing". `<FavoritesHydrator>` plans a cycle of its own and is exactly such a
caller: omitting it turned **every hydrate on a stated list into a
`wholesale-delete` refusal**, degraded notice up, because the rebuilt tags no
longer matched the read. Found by `npm run e2e:favorites`, not by any vector.

**The tag goes on the EVENT and never inside `privateTags`.** That array becomes
`content`, and a mode stated inside a half is a claim about the list made where
no reader may act on it — this module's own parser drops one it finds there.
`withVisibility` is applied once, to the array that really is the event's.

`storage.favPrivacy:<npub>` holds `'public' | 'private' | 'off'`, and **absent is
a real fourth state** meaning *never chosen*. Flattening it to `'public'` would
publish a list before the user was ever offered the choice, which is the one
ordering this feature exists to get right.

- **Existing accounts are seeded, never interrogated — but only when the wire can
  actually say.** `seedFavoritesMode` reads the answer off the wire during
  hydration: the `visibility` tag first, and only then `seedModeFromWire` in the
  import-free leaf so `check:favsync` can hold it — only-public ⇒ `'public'`,
  only-private ⇒ `'private'`, both ⇒ null, and the user is asked. **Nothing at all ⇒ `'public'`, and
  that is a default, not a choice** (PC20-Nostr#47): see "A publish that nobody pressed for" below.
  A prompt aimed
  at someone with 200 favorites is a question about a decision made long ago, and
  answering it wrong is a publish.

  **THE AMBIGUOUS CASE MUST NOT GUESS, AND THE TWO WRONG GUESSES ARE NOT
  SYMMETRICAL.** This is one shared multi-writer event, so a plaintext `i` tag
  from any other writer sits happily beside an encrypted half. Testing `hasPublic`
  first — which is what shipped — fails OPEN: a device seeded `'public'` over a
  private account paints the decrypted entries into its store, and the next
  publish emits every one as a plaintext, relay-indexed, `#i`-searchable tag, on
  a replaceable event with no history and with nothing on screen. Reversing it
  fails differently: a genuinely public account beside another app's private half
  would be moved INTO `content` — no disclosure, but a real edit that an app
  without NIP-44 reads as an empty list. So each half answers only for itself.
  A null mode publishes nothing at all, so the safe state is also the default.

  Found by `/security-review` on this branch and reproduced end to end against a
  mixed event; the old ordering published a private entry in plaintext on the
  first heart tap.
- **The question is asked in `requestFavoritesSync`**, the one funnel all five
  hearts reach across thirteen render sites — the same reasoning that puts
  `recordLivePlay` in `setTarget`. A check at the toggle is five places to
  forget. The favorite is applied to the store *first*, so the heart fills on the
  tap and the question comes after: publishing publicly and then asking "public
  or private?" is backwards, and a relay that has the bytes cannot be asked to
  forget them.
- **The prompt is reached through ONE module-level slot, and a slot registered by
  a route-scoped component is a silent no-op everywhere else.**
  `onFavoritesModeNeeded` holds a single callback that only exists while its
  registrant is mounted. `<FavoritesPrivacyPrompt>` lived in `<AppHeader>`, which
  renders on `/` and `/favorites` — while `<Player>` is in the ROOT LAYOUT, so
  `<FullscreenPlayer>` renders hearts on every route. A ♡ pressed on
  `/npub/<npub>`, `/live/<npub>` or `/stream/<naddr>` reached `promptForMode?.()`
  as `null`: the heart filled, the store wrote through to localStorage, no dialog
  appeared, and the favorite reached no relay — until the user happened to
  re-toggle the same item back on `/`. It is the same shape as the `<HomePage>`
  route-scoped rule in [`ui.md`](ui.md) and fails the same way, which is the
  hardest way to notice: **a dead control is indistinguishable from a slow one.**
  Register from the layout, beside `<Player>`, whenever the thing that triggers
  the callback can fire from any route.
- **`'off'` reads and publishes nothing**, and leaves what is already on the
  relay exactly where it is — we do not delete on someone's behalf from a
  settings change. `withdrawThisDevice` is the explicit route, and it is the only
  caller allowed past `wholesale-delete`, via `userConfirmedWithdrawal`. It
  removes only what this device's **baseline** claims, so another app's entries
  — and a group of ours that is the only thing naming a surviving foreign item's
  parent — are untouched.
- **The offer to withdraw is gated on the BASELINE, not on the mode.** They come
  apart: seeding only runs off a trustworthy read, so bad relays leave the mode
  unset on a device with a full baseline, and gating on the mode hid the one
  control that removes your entries from exactly the person whose entries were
  out there. When the baseline really is empty the offer is dropped but the
  silence is not — "not on Nostr" reads as a promise about the past as much as
  the future.
- **The choice follows the npub** through `SyncedSettings.favPrivacy` on the
  existing kind:30078 `boostmebitch:settings` event, so a phone set to Private
  stops a laptop publishing the same list in plaintext. It is a *corroborator*,
  not the authority — the kind:10333 event itself says which half the entries are
  in. It carries the two answers the wire cannot state: `'off'`, and the choice
  of an account whose list is still empty. **A send is never one field, and
  never this device's whole view either**: it is the copy that was just read,
  with only the fields changed here in it (`sendSettings`).

**A track favorite is an ordinary item favorite, and it names the artist's
release rather than the show that played it.** `<FavTrackHeart>` builds its
`FavoriteEpisode` out of a `<podcast:valueTimeSplit>`'s `remoteItem`, whose
`feedGuid`/`itemGuid` pair points at the track on the album feed it lives on —
so favoriting a song off a DJ set and favoriting it off the artist's own album
produce the **same entry**, and nothing about the intermediary is recorded.
There is no third entry type here and there must not be: the format has feeds
and items, a track is an item, and inventing a "track played by show X" shape
would be a spec change (see above) to express something the spec already says.
Reasoning about which list the rows come from is in
[`ui.md`](ui.md#tracks-podcastvaluetimesplit--the-list-a-chapter-list-is-not).

**But `remoteItem.feedGuid` is not always the track's parent feed, and the
difference is invisible in a resolved row.** A host may point a
`valueTimeSplit` at a **publisher** feed, whose `<podcast:remoteItem>` entries
name the real album feeds; `resolveRemoteItemFromRss` walks that chain and
returns a value block, a title and a cover either way, so the row looks fully
resolved while its `feedGuid` names something `/episodes/byguid` will never
accept as a `podcastguid`. Recording it publishes an entry to the shared
kind:10333 list that **no app can ever open** — not a placeholder that fills
itself in on a later load, which is ordinary and fine, but a permanent one.
`ValueTimeSplit.parentFeedGuid` carries the verdict back in three states:
`undefined` (nothing learned — use the wire value, a placeholder is fine), a
string (the album's own `<podcast:guid>`, recovered during the walk — use it
instead), and `null` (walked to a publisher, album declared no guid — **offer
no heart at all**, the same refusal `<FavEpisodeHeart>` makes for an episode
with no parent feed). The distinction matters because the naive test —
"suppress when `episodeGuid` is missing" — over-blocks: that is also true when
PI simply hasn't crawled the item yet, which is exactly the independent release
this app exists to pay.

### Tag order is the data

This is the one property everything else follows from, and the easiest thing in
the format to break by accident.

An `i` tag is `['i', feedId, itemId]`, and **position 2 is optional**:

| Tag | Meaning |
|---|---|
| `['alt', 'PC 2.0 Favorites']` | NIP-31 label, first, ours — a read `alt` is discarded and re-emitted |
| `['medium', v]` | a **running value**: applies to every entry after it, until the next one |
| `['i', 'podcast:guid:<uuid>']` | a **feed favorite**. Two elements |
| `['i', 'podcast:guid:<uuid>', 'podcast:item:guid:<guid>']` | **item `X` of feed `F`**. Three elements, and it names its own feed |
| `['i', 'podcast:item:guid:<guid>']` | **legacy** item — belongs to the **most recently opened** feed group |
| `['i', 'podcast:item:guid:<guid>', <url hint or ''>, 'podcast:guid:<uuid>']` | **item first** (the review's NIP-73 layout): item `X` of feed `F`, the feed at position 3. Read always; never written by this app. See below |
| `['i', 'podcast:publisher:guid:<uuid>']` | an artist. Belongs to no feed, and this app carries one without originating it |
| `['k', kind]` | trailing, **one per distinct kind** — ignored entirely on read |

**The element count is the whole difference between a feed favorite and an item
favorite** — their position 1 is byte-for-byte the same string. Branch on
position 1 alone and one saved episode reads as a followed show, which is worse
than losing it: the app is confidently wrong and republishes the mistake.

**An entry's kind is the kind of its LAST identifier** (`entryKind`) — position 2
when there is one, position 1 otherwise. Read position 1 alone and
`podcast:item:guid` never reaches the `k` tags at all, so `#k` discovery stops
finding item favorites on every list. Still a table lookup, never a string split,
and that matters most at position 2, where a URL-shaped item guid is the value
most likely to sit.

**An unreadable position 2 is an unreadable ENTRY, not a feed favorite.** Nothing
but `podcast:item:guid:` is defined there today, so an entry carrying something
else belongs to a writer newer than us. Carry the whole tag; reading it as a
two-element feed entry turns their entry into a followed show.

**Item first: READ it, do not WRITE it.** Relays index the FIRST value of a
tag only (NIP-01), and NIP-73 makes the second a URL hint. The layout above puts
the FEED first, so `#i podcast:item:guid:X` finds no list that saved episode X,
`#i podcast:guid:F` finds every list with one episode of F as if it followed F,
and its `k` names `podcast:item:guid` while every indexed value is a
`podcast:guid` — all three measured on a strfry test relay (2026-12-05; the
script and the report are on PR #815, a draft that never merges). The
2026-11-29 review of the spec proposes `['i', item, <url hint>, feed]`
(finding 2). This app READS it (`itemFirstPair`) as an item node of the feed at
position 3 and carries it byte for byte, but never WRITES it: the reference
merge and onlyboosts take any item-first tag longer than two elements for legacy
and re-file it under the album above it (finding 3), so a real list written in
it is damaged by the next publish of either. Writing it is a spec change at
PC20-Nostr first, every reader before any writer.
**Legacy is EXACTLY two elements**: an item-first tag with a URL hint and no feed
is a valid NIP-73 tag that names no feed, and it is carried, never placed.

Before this, the reader carried an item-first tag (as `loose`) and nothing else:
it rendered as an episode with no show, `entryKind` read its `''` URL hint as the
identifier and answered null (no `k` tag, and its whole `medium` run left
unbanded), and `countRemoval` keyed it by the feed at its last position, so two
episodes of one feed counted as one entry. `check:favsync` ("Item first") pins
each of those.

**`created_at` is `max(now, read + 1)`** (`nextCreatedAt`; review finding 1).
NIP-01 keeps the newest replaceable event, so a device whose clock is behind the
writer it read signs an event the relays discard. Measured on strfry (PR #815):
it answers that write `OK false "replaced: have newer event"`.
**That honest answer does not protect the list.** `assertPublished` needs ONE
acceptor, and publish sets are partial: a relay holding a stale copy answers
`OK true` to the same write, the baseline is recorded, and the next read takes
the newer list from the relay that refused — the favorite is gone with no error.
Signing after the read removes the case for every copy the read SAW: a relay
the read did not reach can still hold a newer list, and nothing here can date
past what it never saw. On an equal
`created_at` the relay keeps the LOWEST id, and so does `fetchLatestEventDetailed`
now (`supersedes` in `read-trust.ts`, pinned by `check:readtrust`); it compared
the time alone, so two devices could each take a different event for the list. Not done:
the review's "warn and do not publish when the read is far in the future" — that
needs a user-visible `PublishReason`, and strfry already refuses a `created_at`
more than 900 s ahead (`invalid: created_at too late`), which surfaces as a
degraded publish.

**An older copy on a relay (alpha only, Chad, 2026-12-25).** A relay that was down
at a publish keeps its old copy, and an app that reads only that relay reads an old
list. So a page load on alpha sends that relay the newest list it read: the same
signed event (`resendList`, `lib/nostr/favorites.ts`). Nothing is signed or dated
again, no signer is asked, and a relay that got a newer list meanwhile refuses it.

**The older copy can also be the last good list.** When another app wipes a list, the
wipe is the newest event, and this app accepts another app's removals, so nothing in
the cycle marks it. The spec first asked for this send with only a "may" for holding
it; Reed Bender showed two ways that it loses a list on OnlyBoosts, and the rule in
the spec is now the one here (PC20-Nostr#59, vector 35): **send only over a copy that
the app's own check compared with the newest list on this same read.** Here:

- `fetchLatestEventDetailed` returns each relay's own copy (`copies`), so the
  comparison and the send stand on one read. A copy from an earlier read, or this
  device's saved list, is no evidence: an earlier read can have saved the wipe.
- `mayReplaceCopies` (`favorites-list.ts`) compares each copy with the newest list, in
  both halves together and in each half alone: a big removal (`massRemoval`, the
  measure of issue #600), or nothing left of what it held, is a doubt. A move from one
  half to the other takes nothing away.
- **One doubt stops the send to every relay**, not to that one only. That is stricter
  than the spec: a relay with an old copy is a small fault, a list written over is a
  big one. A relay of the read that did not answer is a doubt too, also one that never
  connected, so a dead relay in the person's list keeps the repair off.
- **An older copy's encrypted half is never opened**, because that asks the signer. It
  counts only when its bytes are the newest list's, or when it has none. So a private
  list whose encrypted half changed is not repaired.
- The call is in `runHydrate`, at `'unchanged'`: every refusal of the cycle has
  returned before it, and the account and the setting were checked once more. A cycle
  that publishes sends its own newer list to all relays and needs no repair.
- A repair that holds back says why in the console, not on screen: the person has lost
  nothing, and the next load looks again.

Beta and the main site send nothing (`IS_ALPHA`). Pins: `check:favsync` ("An older copy
on a relay"), `check:readtrust` (`resend`), and `npm run e2e:favoldcopy`, which runs
with `EXPECT=off` against a build without the flag.

**This app ships stages 2 and 4 of the migration; stage 3 is deliberately not
done.** It reads and writes the three-element form, rewrites a legacy item once,
claims the (feed, item) pair, and bands each run. A placement feed entry already
on the wire is still carried rather than retracted — that is stage 3, and the
spec says to hold it back longest. It stops writing NEW ones, because an item
names its own feed and needs no group above it to place it.

**A reader still on stage 0 misreads every item entry we write**, taking
`podcast:guid:F` at position 1 and showing a followed show where one saved
episode was meant. That is a deploy-order dependency on StableKraft rather than a
code one. `scripts/conformance.mjs` records which vectors are red and why: 31 of 35 green, and none of the four reds is this migration's.

**Carry the whole tag, never rebuild it from the model.** A `FeedGroup` records
the `i` tags it was read from (`feedTag`, `itemTags`) and an `ItemEntry` records
its own, and `tagsFromList` emits those back verbatim; only a node this device
originated is built from the model. Rebuilding an entry as `['i', id]`
type-checks, renders correctly, and strips every item of the guid that makes it
resolvable — position 3 is undefined, which is exactly where the next revision
will put something.

The legacy path is **mandatory, not a courtesy**: every list in production is
full of two-element item tags, and dropping it does not lose a label, it makes
every item favorite already published unresolvable by anybody. An item guid is
unique only inside its feed — Podcast Index refuses `/episodes/byguid` without a
`feedid`, `feedurl` or `podcastguid` beside it.

**A legacy tag is rewritten once, and the identifier MOVES.** The whole tag is
replaced: position 1 becomes the feed's identifier, taken from the group the item
was read under, and the item's goes to position 2. It is not a third element
appended. The rewrite must be idempotent — reading the result back changes
nothing — or every load republishes, forever. An item whose feed nobody knows is
the exception: it goes back exactly as it arrived, because a placeholder guid is
an invented one and a wrong feed resolves to the wrong thing.

**A baseline claim on an item is the PAIR** (`itemClaim`), never the item guid.
The same item guid under two feeds is two different favorites, so a claim keyed
on the guid alone takes both back at once. The encoding puts the feed first — a
feed guid is a UUID and holds no separator, an item guid is routinely a permalink
URL — and `claimedItem` accepts the bare legacy form too, so a baseline written
before this reads correctly and is rewritten by the next publish. **A paired
claim OPENS with `podcast:guid:`**, so anything that sorts claims by prefix must
ask `isItemClaim` first or it files every item claim under feeds.

**Tag order inside a run is now PRESCRIBED**, in four bands: items naming no
feed, artists, feeds, then items grouped by the feed they name. Within a band the
read order stands and a new entry lands at the end of its band. Preserving only
converges if every writer preserves; prescribing converges even against a writer
that does not sort. **Band 0 is not cosmetic** — an orphan takes its feed from
the entry above it, so putting it after the feeds hands it whichever album ended
up last. **A run holding a tag we cannot classify is emitted as read**, because a
tag with no kind has no band.

So a client that parses entries into structs and rebuilds the array from them —
sorting, deduping, or emitting groups in a different order — silently reattaches
every item to the wrong feed and re-labels everything past a medium boundary.
Nothing else in the format recovers the association, and nothing looks wrong on
screen. **The parsed model is therefore an ordered node list** (`ParsedList.nodes`,
each a `FeedGroup`, an `ItemEntry` or a `LooseEntry`), the merge is an *edit* of
that list, and `tagsFromList` walks it in place. An `ItemEntry` depends on
nothing above it — that is the point of the three-element form — but `medium` is
still a running value, so the ordered walk is still the right shape.

This is the predecessor format's mistake one level up. That design carried a
feed URL, a parent guid and a medium at positions 2–4 *inside* each `i` tag, and
this app rebuilt the tag from a three-field struct — deleting every position past
the third, on every entry, on every publish, for the feature's entire life. The
fix there was to carry the whole tag; the fix here is to carry the whole array.

Two emission rules exist only to keep that array stable:

- **Unknown-medium nodes are emitted FIRST**, ahead of any `medium` tag.
  Appending them would make them inherit whatever medium was declared last, and
  minting `['medium','unknown']` would write a value no reader has been told
  about. Ahead of the first tag is the one position that says "not told" without
  inventing anything. **Never default a missing medium to `podcast`** — the list
  carries podcasts and music at once by design, so a default is wrong for
  exactly the half the hint exists to separate.
- **Band order decides where inside a run an entry sits**, and same-medium
  entries stay contiguous. This means our first publish after an interleaved or
  legacy read legitimately differs from what we read — so **idempotence is
  `merge(parse(output)) === output`**, not `output === input`. A vector written
  the naive way fails correctly and gets "fixed" wrongly.

`k` is ignored on read and the kind comes from the entry's last identifier via a
known-kinds **table**, never string-scanning: item guids are routinely permalink
URLs, so "everything before the last colon" on
`podcast:item:guid:https://example.com/ep/42` yields `podcast:item:guid:https`, a
tag no relay filter matches, breaking discovery with nothing visibly wrong. An
earlier revision of the spec paired a `k` with every `i`; **a reader must accept
both layouts**, and one that walks `i`/`k` in pairs reads a current-form list as
an empty library rather than as an error.

### Publish only when the bytes change — and reframe both sides first

Rule 5 says compare the merged tag array against the array you read and publish
nothing if they match. Read literally, that is a churn loop: **two conforming
events differ byte for byte.** A reader must accept a `k` beside every `i`; a
writer must emit one `k` per distinct kind at the end. Both layouts are legal and
mean the same list, and the position of `alt`, the position of `visibility` and
the order of the `k` tags are free the same way. Compare the read as it arrived
and a list nobody touched reports a change on every load — and if the other app
compares raw too, neither of you ever stops.

So both sides go through `frameForCompare` first, which regenerates `alt`,
restates `visibility` and rebuilds the trailing `k` tags from the entries
actually present. It is narrow on purpose: `medium` is positional and stays
exactly where it is, and an entry we cannot parse passes through untouched, so a
genuine difference still shows up as one. This app's own reordering
(unknown-medium first, same-medium contiguous) still publishes once and settles.

Two things it is easy to get wrong in the same direction:

- **Frame the read with the visibility IT states, never with ours.** Ours would
  make a list that predates the tag differ from itself forever, republishing on
  every load. A list that genuinely lacks the tag differs once, and that publish
  is the migration.
- **`'unchanged'` is gated on the event EXISTING.** It is a claim that the relay
  already holds these bytes, and an absent event holds none. Framing an empty
  read yields our `alt` tag, so without the gate a signed-in user with no
  favorites matches their own empty merge and gets `'unchanged'` — which is
  `'nothing-to-create'`'s case wearing a name that tells `syncFavorites` to
  record a baseline for an event nobody wrote.

The same framing runs on the private half's comparison, with no `visibility` on
either side: it is a tag array with the same free slots, and each spurious
difference there costs a signer round trip to re-encrypt a list nothing changed.

### A feed group is not always a favorite

Opening a group is the only way to name an item's parent, so **a group appears
whether or not the user favorited the feed**. On the live list this was built
against, 211 groups carry 50 unambiguous favorites; the other 161 exist so a
favorited track can name its album. (Measured 2026-08-20 with `npm run
probe:favorites`; it was 197/38 when this was written. The ratio is what
matters and it has held — roughly three-quarters of the groups are there to
place a track, not because anyone favorited the album.)

**Only an *itemless* group reads back as a feed favorite** (`partitionList`
reports `itemless`), and that stays true while legacy items are still on the
list. It stops being needed at stage 3: once every item names its own feed,
nothing is on the list for structural reasons and a feed entry IS a favorite. An
`ItemEntry` already yields no `ListFeed` at all, so another app's three-element
entry never manufactures an album favorite here. Treating every `podcast:guid:` as one manufactures albums
the user never made, on every page load — the reference implementation read its
own output back and would have created 114 of them. Inventing a favorite is
worse than missing one, and the missing case self-corrects as soon as the feed is
the only thing left on that group.

The hydrator has **one exception**, a record that predates the ambiguity and is
not contradicted by the wire, only unrepresentable in it:

- `storage.favorites` — this device's own cache. The user favorited it *here*.

There was going to be a second — a pre-10333 event that named the feed
outright, worth 46 of one user's 94 album favorites on a device hydrating
without a cache. It went away with the migration path (see *There is no
migration path* below), so a fresh device now recovers only what the wire
states unambiguously plus whatever this device already cached. Don't go
looking for `explicitFeeds` in the hydrator; it isn't there.

The converse limitation has no workaround: **unfavoriting a feed while a track
of it stays favorited is invisible on the wire.** The placement group and the
feed favorite are the same bytes, so a writer cannot signal the removal and a
reader cannot detect it. It is removed locally and stays for everyone else.

### The baseline — foreign entry, or one you removed?

There is deliberately no "publish my favorites" function. One replaceable event
with many writers has no partial update, so a blind publish deletes whatever the
other app added, silently, with no undo. `syncFavorites` reads → merges →
publishes as one step and the exported surface gives a caller no way to skip the
read.

`storage.favBaseline` (`{feeds, items}` of full NIP-73 ids) answers the question
a **second** writer must answer and a single writer never faces: an entry on the
relay and absent from local state is *either* something another app added *or*
something this device just unfavorited. Prefer the relay and unfavoriting
silently stops working; prefer local state and you delete the other app's
entries.

`feeds` records every group this device **emitted** — favorited or opened purely
to place an item — because the question it answers is "did I write this group",
which is what licenses dropping it once its last item is gone. It is emphatically
not "did the user favorite this feed"; conflating the two either manufactures
favorites or strands empty groups forever.

Rules the merge encodes (`mergeFavoritesList`):

- **Item removals are reconciled under EVERY group**, not only groups we still
  hold — otherwise unfavoriting a track whose album we've since dropped never
  propagates.
- **A group we published keeps its place while any item under it survives.**
  Dropping it takes the other app's items with it, since the group is the only
  thing naming their parent. It is dropped only once nothing is left to place.
- **Items read off the wire keep their wire position**; local-only items append.
  Imposing our own order on every republish means two apps reorder the event at
  each other forever, each publish locally reasonable, the only symptom being
  that it never stops.
- **The append pass honours the baseline**, so an entry another app *removed* is
  not resurrected by this device on the next cycle.
- **An empty baseline deletes nothing** — a device that hasn't hydrated is not
  making a claim. An empty local set *beside* a full baseline is **ambiguous**,
  not a clear-all; see *"I deleted them all" and "the store never loaded"* below.
- **A local value never overwrites a non-empty one another writer set.** The
  medium is filled only into a gap; "prefer my own resolved value" is what makes
  two apps rewrite the event against each other forever.
- **`changed` is a BYTE comparison against what the relay holds**, not a
  membership one — order and grouping are semantic, so two lists with identical
  membership can mean different things. Comparing against the read rather than a
  digest of our own last publish is also what lets us notice another app has
  edited the event since. Byte-equality with the read *is* the idempotence
  vector, executed on every cycle in production.

**A degraded read publishes nothing.** `fetchFavoritesList` reports `trustworthy`
(from `fetchLatestEventDetailed`), and both `syncFavorites` and `hydrateFavorites`
bail on false. Under wholesale replacement this is the most expensive mistake the
format allows: one bad read, republished, is the entire list. Same rule as kind:3
and kind:0. The read also passes `dTag: ''` as its `ReadExpectation` — which
`acceptsEvent` treats as matching an **absent** `d` — so an addressable event
sharing the kind can't be laundered into the user's favorites.

#### "I deleted them all" and "the store never loaded" are the SAME BYTES

An empty local set beside a baseline that claims ids is both an unhydrated store
— believing it cost a live account 213 groups and 232 items on 2026-08-21 — and
a user who unfavorited everything. Only the moment of the action tells them
apart. `baselineIsTrustworthy` and `wholesale-delete` refused both, so deleting a
whole list silently did nothing: the removal never published, the cycle recorded
an EMPTY baseline over the real one, and the next reload re-adopted every entry
off the relay. Reported from a real account and reproduced with the private half
switched off, so it predates it.

`storage.favCleared` records the intent where it is knowable. The store's
removers write it, the adders clear it, and **`setFavorites` deliberately does
not touch it** — painting an empty store during hydration is the very state it
distinguishes from. It reaches the guards as `emptyIsIntentional` (the planner)
and a third argument to `baselineIsTrustworthy`, and it is **never inferred from
state**: the withdrawal dialog is its only other provenance. `onSynced` retires
it once the removal lands, or a later unhydrated load rides through on
permission granted for a different act.

It is the most powerful value in this path — `deliberatelyEmpty` makes
`baselineIsTrustworthy` return true UNCONDITIONALLY *and* waves the merge past
`wholesale-delete`, so it switches off both wipe guards at once. **"The store is
empty now" is not the statement of intent that earns it.** `markClearedIfEmpty`
wrote it whenever both maps came out empty after a removal, reasoning that an
unhydrated store never calls a remover. True, and not enough: on a device whose
favorites cache failed to reach disk (quota or blocked storage on iOS Safari,
both documented) the library renders empty beside a baseline that landed and
still names every id, so ONE heart tapped on and off disarms both guards.
Setting it therefore needs two things the obvious version does not ask for: the
cache write **landed**, and the store **covered** what the baseline claims
before the removal. Retiring it stays unconditional — a non-empty store is proof
the user did not clear everything, whatever they did a moment ago.

#### A carried claim retires with the entry it names, and not before it

The baseline describes BOTH halves every cycle: the ACTIVE one derived from the
merge, the inactive one CARRIED from what this device last asserted. Recompute
the inactive one and you claim every entry in that half, another writer's
included; nothing backs the claim next cycle, so the removal test deletes the
whole half at once. Two cycles to appear, so every single-cycle test passes over
it.

**Carrying a claim is not the same as keeping it alive past its entry**, which
is the half of that rule this app got wrong until PC20-Nostr#40 (spec vector 31).
This writer edits the inactive half too — the claim-back takes entries out of it,
a whole-list move empties it outright — and a claim left behind by either can
never be satisfied again. The one thing it can still do is fire the removal test,
so the moment a second app writes that entry back into that half, we delete it:
silently, on someone else's device, with no undo. Exactly the failure the carry
rule exists to prevent, arriving from the other side.

`carriedClaims` therefore keeps a claim on **two** conditions, and each is what
stops the other from being wrong:

- **Not already claimed in the ACTIVE half.** An entry the move carried across
  is claimed where it landed. A second copy of that claim, on the half it left,
  is the stale claim above.
- **Still in that half, OR still held here.** Presence alone is not the test —
  that was the shipped bug. An entry we still HOLD keeps its claim wherever it
  sits, because there the claim is the resurrection guard: the merge re-adds
  what we hold and the baseline is the only thing that stops it. Retire it and
  what another app removed comes back on the next cycle, for good.

Neither true means the entry is gone and the removal is already published, so
the claim is spent. **Retiring only ever REMOVES claims**, so it can never claim
another writer's entry — which is the whole thing the carry rule protects, and
the reason "which half counts as active" turned out not to need an answer here.

**`planFavoritesPublish` cannot work this out from `local` and `privateLocal`.**
Those are one list split by the mode, so on any cycle one of them is empty, and
neither answers *do we still hold this* about the other half. The device's whole
holdings arrive as `held`, and **every** caller passes it — including
`runHydrate`, which is not optional: it records `plan.baseline` on `unchanged`
and `nothing-to-create`, so a hydrator that leaves `held` out retires a held
claim on every page load, through the door the publish path does not watch.

**One deliberate divergence from the spec's reference: an UNREADABLE half is
carried verbatim, the active-claims test included.** A half we could not read is
a half we did not edit. And this app's active baseline claims what it RENDERS,
another writer's entries included, so applying that test to bytes we cannot open
would retire a private claim because a stranger's public entry happens to share
the identifier — a removal that can never be redone.

#### A cycle that paints nothing claims only what this device holds

`plan.baseline` claims the whole ACTIVE half, because `runHydrate` puts that half
into the store before it records the claim. `syncFavorites` paints nothing: a
heart press, a mode switch and a restore merge, publish and record. An entry
another app added since the last load would then be claimed and not held, which is
the spelling of "the user removed it here", and the next cycle would take it off
the shared list: after a second heart press, or in the hydrate that follows a
switch to Private.

`claimsHeldHere` is the filter, and `syncFavorites` passes both of its records
(`published` and `unchanged`) through it: a claim stays when this device holds the
entry or claimed it before. An unclaimed entry is carried by every merge, and the
next hydrate paints it and claims it. **It is not in the planner on purpose**: the
hydrator's `local` is taken before the paint, so the same filter there would
disown the list a new device just adopted. Pinned by `check:favsync` ("a cycle
that paints nothing") and `npm run e2e:favprivate` §9. A single cycle emits
correct bytes here too, so a test needs TWO cycles.

#### The count is `localFed`, never `nodes.length`

A carried entry is not evidence that this device holds anything. With a private
half the `wholesale-delete` guard asks the union of both halves, because a mode
switch legitimately empties one side. The obvious union reads the merged totals,
and its justification — *both halves are fed from ONE local list* — is false for
the half that matters: `mergeFavoritesList` also CARRIES another writer's entries
through untouched, and those are fed by no local state at all.

So ONE foreign entry in the private half makes that side non-zero while the
public merge is legitimately 0, the guard never fires, and the public half
publishes as an alt-only tag array — the 2026-08-21 wipe, arriving from the guard
written to prevent it. That is not exotic: StableKraft writes private entries
(436 of them when `PRIVATE_FAVORITES_ENABLED` was turned on in #232), so a
foreign private half is the normal state of a real account, and an unhydrated
store is what every page load looks like before hydration.

`mergeFavoritesList` therefore reports `ParsedList.localFed` — nodes emitted
because THIS device holds them — and **both** guards count it: the planner's and
`runHydrate`'s own cache-based refusal are independent, and fixing one leaves the
other painting an empty store through to `localStorage`.

#### The baseline is only as good as the cache that backs it

`storage.favBaseline` and `storage.favorites` are separate `localStorage` keys
with no atomicity and wildly different sizes — bare ids against hundreds of KB of
titles, authors and artwork URLs. The small one reaches disk while the large one
does not: `safeSet` mirrors a write it cannot land into memory, and **that mirror
does not survive a reload**. The next load then reads a baseline naming every
favorite beside a cache holding none — the exact input that satisfies the removal
test for all of them.

Both baseline readers (`syncOptionsFor` and the hydrator) therefore go through
**`trustedBaseline(npub)`**, which drops a baseline claiming ids while the device
caches nothing; `baselineIsTrustworthy` is the pure half, in the import-free leaf,
pinned by `check:favsync` spec vector 2c. Note what it deliberately does NOT ask:
"the baseline names more than we hold" is the ordinary state mid-removal and must
stay publishable. **A new baseline reader uses that helper** — reading
`storage.favBaseline` directly is how one caller comes to believe a baseline no
other caller does.

#### A create cannot know what it replaces — so it needs two answers, and a person (issue #600)

**On 2026-11-18 a sign-in replaced an 81-entry list with 2.** The read found no
kind:10333 event and was `trustworthy`: `readIsTrustworthy` counts only relays
that CONNECTED, so one relay answering "none" while the relays holding the list
were slow or down was proof enough. The planner then had no list to compare
against, merged the two favorites the browser held (the signed-out `:guest`
bucket) over nothing, and the hydrator published that on its own. Every wipe
guard above compares against a list that was READ; a create compares against
nothing, so none of them could fire. The published event (`535e897d…`) is byte
for byte what `tagsFromList` makes from two shows over an empty read — no
`visibility`, `medium` ahead of the `i` tags — which `check:favsync`'s #600
section asserts.

Four rules, each pinned there or in `npm run e2e:signin-favorites`:

- **A create needs `MIN_ABSENCE_ANSWERS` (2) relays to have said "no list"**
  (`absenceConfirmed`), or every relay asked when fewer were — a `bmb:relays`
  override of one relay can only get one answer. `FavoritesRead.answered`
  carries the count and `planFavoritesPublish` takes it as `absence`, REQUIRED
  in the type so a caller cannot forget it. Fewer is `'degraded'` — "couldn't
  confirm your list", retried by the read retry — never a publish. Two, not
  "all": one dead relay in a user's set would otherwise block their first
  favorite forever.
- **A page load or a sign-in never creates the list.** `runHydrate` paints the
  rows and sets `'create-pending'`; `<FavoritesSyncNotice>` offers RETRY (first)
  and SAVE AS NEW LIST. A ♡ still creates it, because a tap is the user asking —
  on a device that never saw a list.
- **A publish that nobody pressed for adds only to a list that says where favorites go**
  (`mayAddUnasked`, 2026-12-26). That is a list with an entry in the open half or a stated
  `visibility`, or an account set to Private. **The stored mode is not the test**: on an empty wire
  this app writes `'public'` there itself, and the settings backup carries that to other devices, so
  it cannot be told from a choice. The move of a device-only playlist tested it, from its first
  version (#738), and a page load made a public list for an account that never chose. With an empty
  list that states no mode, a first sign-in with favorites on the device did the same. Now the move
  waits (`favoritesMayAdd` in the store), and `runHydrate` sets `'add-pending'`: the notice offers
  SAVE TO NOSTR. With no known mode (both halves, or `content` that opens onto nothing) a page load
  also opened the "where should your favorites live?" question; a ♡ opens it now. A ♡ itself is
  unchanged. The cost, accepted: an account that chose Public and has no list yet also waits for one ♡.
  Pinned by `check:favsync`, `npm run e2e:devfavs`, `npm run e2e:signin-favorites` G and
  `npm run e2e:favprivate` §20.
- **A device that SAW a list never creates one** (`'create-held'`, Chad's call
  on #601). The baseline is recorded only when this device and the relays
  agreed on a list, so `baselineSawList` — any entry in any of its four halves,
  read from the RAW stored baseline, never `trustedBaseline` — is proof one
  existed, and "no list" then means the read missed it. The planner takes it as
  `sawList`, required like `absence`, so the page load AND a ♡ (through
  `syncOptionsFor`) are held: the notice offers RETRY alone, and
  `favoritesReadRetryable` lets the read retry re-read on its own. The ♡ half is
  not optional: the merge reads "in the baseline, absent from the read" as
  "removed by another app", so a create there publishes ONLY the new entries —
  one show over the list the device saw (`check:favsync`'s naive vector). The
  cost, accepted: a list deleted from every relay leaves that device retrying
  until a backup file is restored. A device whose cache holds only baselined
  entries was already refused by the older empty-merge guard; this covers the
  one that also holds something new.
- **A publish that takes more than half of the list read (and at least
  `MASS_REMOVAL_MIN`) is held as `'mass-removal'`** until the user answers
  "This would remove 79 of your 81 favorites". A signer's approval sheet never
  says that, so the question has to be ours. The hydrator holds it BEFORE the
  paint, or the shrunk store would write through and answer the question itself.
  KEEP is `keepFavoritesOnRelays` — drop the baseline, re-hydrate as a union;
  REMOVE confirms exactly the count shown (`removalConfirmed`), so a removal that
  grew under the prompt is asked again. A delete-all and a withdrawal are the
  user's own request and are not asked twice. `countRemoval` keys each entry on
  its LAST identifier over both halves, so a legacy item rewritten to three
  elements, or a mode switch, removes nothing.

### Carry what you can't read

An identifier kind outside the table, a tag type we have no meaning for, a `k`
naming a kind we never emit, a malformed `podcast:guid:<not-a-uuid>` — all belong
to a writer newer or older than us and ride through untouched as `LooseEntry`
nodes holding the **whole tag**, because a future writer may use NIP-73's third
element (the spec reserves it for a feed-URL fallback). Rebuilding the tag from
its identifier would delete that.

A loose node deliberately does **not** close the open group: an unrecognized `i`
sitting between a feed and its items must not re-parent the ones after it. The
entries around it belong to a writer that knew what it meant, and our not
understanding one of them is not licence to move the others.

`parseShowGuid` is UUID-gated and `bareFeedGuid` must reject exactly what it
rejects — otherwise we'd open groups whose emitted `podcast:guid:` we can't read
back, the array would never reach a fixed point, and two writers would rewrite
the event at each other forever. `parseItemGuid` is **not** gated: an RSS `<guid>`
is an arbitrary publisher-chosen string, and the live list carries
`thenogs-donkey-01-porky-piggin-it` alongside 226 UUIDs.

Malformed guids are separated at read (`partitionList().malformed`), never
dropped at write — older versions of this app wrote feed IDs and live-episode
strings there. `window.bmbCleanFavorites()` is an explicit, user-invoked purge.
"This app can't read it" is not the same claim as "this is junk".

### There is no migration path

kind:10333 is the only favorites address this app reads or writes. The three it
replaced — kind:30078 `d:podcast:favorites` and `d:podcast:favorites:items`, and
kind:30003 `d:boostmebitch:favorites` — are **gone from the code entirely**, not
merely unwritten. Their events are still on relays, untouched, and remain the
rollback path; nothing here reads them.

A one-time fold of those addresses did exist for one build and was removed
deliberately. Two things are worth recording from it, because both are reasons
not to bring it back casually:

- **It recovered real data**, so removing it has a cost: the format cannot say
  "this album is favorited" once a track of it is, and the old events could.
  On the list this was developed against that was 46 of 94 album favorites,
  visible only on a device whose local cache already held them. A device
  hydrating fresh now sees the itemless groups and nothing more.
- **It destroyed real data**, which is why it went. The new baseline was seeded
  from the *old* baseline keys, which asserts that this device published those
  ids to the 10333 list — a list it had never written to. An album that existed
  only on the other app's side was in that stale baseline, absent from local, and
  the merge correctly read "mine, and I removed it" and deleted it. The merge was
  right; the input was a lie. **A baseline may only ever describe the list it
  belongs to.** `storage.favBaseline` therefore starts empty, and empty is the
  safe direction: no removals, so a first publish is a pure union.

### Rendering

Caches `bmb:favorites:<npub>` and `bmb:favepisodes:<npub>` (or `:guest`) render
instantly; toggles are optimistic and publish is **debounced 1.5 s**.

**The store maps are the source of truth for what gets published, not a render
cache.** Every entry on the merged list gets a row whether or not Podcast Index
resolved it; an unresolved row renders as a placeholder. Building those maps from
resolved entries only meant a PI outage pruned the store while the baseline still
named the un-pruned set — so the next page load read every unresolved entry as a
local removal and published the deletion. One outage plus one reload.
`addedAt: 0` means "not known yet", so a first real resolve stamps its own rather
than inheriting a placeholder's and sinking to the bottom forever.

**Medium sorts the list, and absent is its own bucket.** `<FavoritesPage>`
(`components/favorites-page.tsx`) builds its tab strip out of `groupByMedium`'s
own output (`components/lists/grouping.tsx`) rather than a hand-written list of
media, which is what keeps `MEDIUM_ORDER`'s ordering, medium-unknown last and
never folded into `podcast`, and a feed-supplied label that is never normalized
beyond lowercasing for the bucket key. Case is folded for bucketing only, and an
unrecognized value keeps its own label because the vocabulary is open. `'all'`
and `'~unknown'` are the two tab keys that name no medium, so `feedNoun` /
`itemNoun` give both the generic word: calling an undeclared-medium row a "show"
makes exactly the claim that keeping the bucket separate exists to refuse.
Precedence is `resolved ?? wire hint`: PI wins where we have
it, the hint fills the gap, and **a disagreement is a stale hint, not an error —
render your own value and never republish to correct the wire.** The hint is what
makes the split possible on first paint at all: resolution is one PI request per
entry, so a 300-entry library is 300 round trips before anything can be sorted,
and for a delisted feed there is no other answer ever. An item's medium is its
**parent feed's** (Podcasting 2.0 has no per-item medium), taken from the group
it sits in — deliberately not a per-parent `/podcasts/byguid` fan-out whose only
purpose would be a hint.

**Item favorites another app added are ordinary rows.** They used to need a
separate quarantine slot (`foreignFavoriteEpisodes`), because on the two-address
design copying an item entry found on the *feeds* list over to the *items* list
made it removable from one and not the other — so unfavoriting it brought it back
on every load, forever. One event means no relocation, so the hazard is gone and
the slot with it. What keeps another app's entries safe now is the baseline, per
entry.

### A degraded read must be VISIBLE

The guard being right is only half of it. Keeping local state and saying nothing
renders identically to "your list is empty", and on a device with no cache (new
browser, private tab, second device) that is a blank library indistinguishable
from "your favorites are gone". It cost about half an hour of production
debugging: the app looked broken, the correct address gate was suspected twice,
and a revert that would have re-exposed every user to the shared list was nearly
shipped for a bug that didn't exist. Read-path and write-path skips are equally
silent, so both report through one in-memory `favoritesSync` flag (`lib/store.ts`,
`'idle' | 'loading' | 'ok' | 'degraded'`):

- `hydrateFavorites` sets it, and sets `'ok'` **immediately after the
  trustworthy check** rather than at the end — everything past that point is
  Podcast Index resolution, which fails for unrelated reasons and must not be
  reported as a relay problem. It's wrapped so a throw lands on `'degraded'`,
  because the caller in `nostr-auth` swallows it and the status would otherwise
  sit on `'loading'` forever. **So `'ok'` does not mean the library is
  resolved**: a reader that needs the resolved list (the New checks the app runs
  when it opens) waits on `favoritesShowsResolved(npub)`, which starts nothing:
  the running cycle's SHOW half, settled once the store holds the resolved
  shows and on every way the cycle ends, never rejected. **Not the whole
  cycle**: the saved tracks resolve after the shows (a batch, then one request
  per item it did not answer), no New pass reads a track, and waiting for them
  held the app's check until a tap on New ran it (2026-12-05;
  `e2e:newopen` section 9 holds the tracks through the pass).
- `syncFavorites` reports through the optional `onDegraded` on `SyncOptions`,
  injected in `syncOptionsFor` exactly like `onSynced` — the callback shape is
  what keeps `favorites.ts` free of React and browser globals. `onSynced` sets
  `'ok'` in the same place, so a publish that lands clears a notice an earlier
  failed read put up.
- **ONE flag, where there used to be one per list.** That is a consequence of the
  format change, not a relaxation: two flags existed because two events could
  fail independently, and a single flag across them let a good read on one clear
  the notice the other's failure raised. There is one event now, so a partial
  failure is not expressible and one flag cannot lie. **`'idle'` is still not a
  failure** — it is the pre-hydration and signed-out state.
- `<FavoritesSyncNotice>` (`components/favorites-sync-notice.tsx`) renders it in
  the home-page aside, with a retry that also calls `resetPiBreaker()` — the PI
  breaker lives in sessionStorage and survives reloads for the life of the tab,
  so a combined outage otherwise leaves episodes short-circuiting to null with no
  fetch and no way back. `showFavoritesPanel` includes `favoritesDegraded` so the
  panel opens with nothing in it — otherwise the notice has nowhere to go in
  exactly the case it exists for. Never render it signed out: favorites are local
  by design there and there's no relay failure to report.
- **Hydration is single-flight, keyed by npub**, and every cycle is serialized
  through `serializeFavoritesCycle` — hydration and a heart-toggle publish are
  the same cycle as far as the relays are concerned, and two running concurrently
  merge against the same read, so whichever publishes second overwrites the
  first's changes. The retry button is what made that reachable.
- `setFavoritesSync('idle')` sits beside all three `setFavorites({})` teardowns
  in `nostr-auth`, or B inherits A's notice. It is deliberately **not** reset
  inside `setIdentity`, which runs mid-hydration with the enriched identity and
  would clobber a fresh `'ok'`.

**AND THE READ RETRIES ITSELF, because on a phone the radio is simply late.**
`startFavoritesReadRetry` (`favorites-hydrator.ts`, mounted by `<NostrAuth>`
beside `startBunkerRevive`) is #428's ladder pointed at this read: rungs at 2 s,
8 s and 20 s, re-armed on `online`/`focus`/`visibilitychange`. Reported from an
Android phone signed in with Amber: *"I still get this retry message but the
Amber login seems to reconnect ok … the retry message gets displayed before the
red light disappears."* Both readers start at t=0 of a cold launch — every
Android launch is one (`docs/android.md`) — and the radio is up for neither. The
signer got a ladder in #428 and came back in 5–10 seconds; this read had none, so
a correct notice outlived the fault that raised it and could only be cleared by
hand.

Three properties, and two of them were wrong in the first draft:

- **Only a SUCCESS resets the budget.** Resetting on "not degraded" re-armed
  rung 1 from the `'loading'` each retry causes: measured against a relay port
  nothing listens on, two reads every four seconds for as long as the page was
  open, instead of three and silence.
- **Only the reasonless degradation is retried** (`favoritesReadRetryable`,
  pinned by `check:favsync`). A withheld private half is a choice, an unreadable
  one needs a press — a timer must never raise an Amber sheet showing somebody's
  plaintext — and `wholesale-delete`, `private-too-large` and `mode-ambiguous`
  are not transport faults at all.
- **Unattended, always**, and the cycle is still single-flight per npub, so a
  rung landing on a user's toggle queues behind it rather than merging against
  the same read.

`e2e:favorites` section 9 pins it against a relay that connects and answers
nothing — `reached` 1, `answered` 0, which is a radio mid-association — then
points the same page at a working relay with nothing pressed. Two fixtures that
look identical on screen are deliberately not used, and both were tried first:
blocking every WebSocket (the app then never reads at all, so nothing fails),
and this suite's EOSE-answering `bad` relay (that read is trustworthy and empty,
so over a non-empty cache it raises `wholesale-delete` — the same sentence, a
refusal that must never be retried on a timer). Without the mount the notice
sits for 45 s; with it, 2 s.

**A refusal is a `null`, not a throw — a caller that acts on success must test
the return value.** `syncFavorites` (and `withdrawFavorites` through it) returns
`Promise<PublishedNote | null>`, and returns `null` *without recording anything*
on a degraded read, on `'wholesale-delete'`, on `'private-unreadable'`, on
`'private-too-large'`, and when the publish reached no relay —
`NoRelayAcceptedError` is swallowed into `onDegraded`. Nothing rejects, so
`await` looks like success and a `try/catch` catches nothing.

The privacy dialog's "Also remove my entries from Nostr" discarded that value:
one relay wobble and it recorded mode `'off'`, closed clean, and told the user
their entries were taken down while they sat on the relays — and `'off'` then
stops both `runHydrate` and `requestFavoritesSync`, so nothing ever retries. The
refusal has to leave the mode **unrecorded**; that is what keeps the retry real.
Any new caller that writes durable state on the strength of a cycle inherits
this — it is `assertPublished`'s rule one layer up, and the same reason that one
exists.

**And a `null` is ALSO "nothing to say" — so a caller that reports the result
reads `syncFavoritesNowDetailed`, never the bare `null`.** When the relay already
holds exactly these bytes, `syncFavorites` records the baseline through
`onSynced` and returns `null` too. `syncFavoritesNowDetailed` and
`withdrawThisDevice` answer a `FavoritesCycleOutcome` — `published`,
`unchanged` or `refused` (with the reason), and for a withdrawal
`nothing-there` or `rows-gone` — told apart by which callback the
cycle called: every return path calls exactly one, or neither when it refuses
before reading, and "unchanged" is a claim only `onSynced` may make. The switch
half of the privacy dialog discarded the answer (full-code review 2026-11-19,
finding 14): a refused move closed the dialog while the entries stayed where
they were — for a switch to Private, in plaintext, under a control reading
Private. A refused move now keeps the dialog open with the reason; the mode
stays recorded (reverting it would publish the next heart under the mode the
person left) and every later cycle retries the move to Private. A move to Public is
made by the press only (`splitKnownPrivate`).

**The dialog's "hold" is reported SYNCHRONOUSLY, before the mode is written.**
`<FavoritesPrivacyPrompt>` closes itself once a mode exists, unless the dialog
holds it. The hold used to be reported from an effect, which runs in the same
commit as the mode write — and a parent's effect reads the state of its own
render, so the prompt unmounted at the instant of Save, before the publish had
answered. `apply` now calls `onBusyChange(true)` before the mode is written,
and the effect keeps the hold while an error is on screen.
`npm run e2e:favrefusal` drives both (a fixture relay that answers REQs and
refuses EVENTs); against the code before the fix, both scenarios fail.

### Module split

`lib/nostr/favorites-list.ts` is the wire format, the merge, **and the private
half's plaintext** (`encodePrivateFavorites` / `decodePrivateFavorites`), and has
**zero imports** so `npm run check:favsync` can load the real thing under plain
Node — a
reimplemented copy in the check script would stay green while the shipping merge
drifted, the exact failure being guarded. `favorites-legacy.ts` is import-free
for the same reason. `lib/nostr/favorites.ts` holds the I/O and re-exports both.
**Don't add an import to either pure module.**

`npm run probe:favorites -- <npub> [--dump f.json]` prints what is actually on
the relays for all four addresses, read-only, and is where the check script's
fixtures should come from — real wire data carries shapes nobody thinks to
invent.

Sign-out clears in-memory favorites; the per-npub caches are left so re-signing
in is fast. `bmb:favbaseline:<npub>` is deliberately **not** cleared on an
identity switch — it's per-npub, so switching back to A must find A's baseline
where A left it.

**Switching identities must wipe in-memory state — for favorites that's
correctness, not tidiness.** `hydrateFavorites` reads the store rather than the
per-npub cache (deliberately — that's how a signed-**out** user's favorites get
adopted on first sign-in), and adoption publishes whatever it finds there under
the incoming key. So carrying account A's favorites across a switch writes A's
list to relays under B's key. `completeSignIn`'s
`identity && identity.pubkey !== id.pubkey` branch therefore clears `favorites`,
`favoriteEpisodes`, `mutedPubkeys` and `resetFollows()` alongside the wallet
teardown — signed-out → signed-in leaves `identity` null, skips the block, and
still adopts as intended. (`hydrateMutes` reads the per-npub cache and was
already correct; cleared for consistency. `resetFollows()` is explicit because
`useFollows` only resets the singleton once a `<FollowButton>` effect runs, and a
stale `ok: true` gates the kind:3 publish path.)


## Nostr-only playlists (kind 32333) — a reader that trusts nothing

`lib/nostr/playlists.ts` reads one playlist from its naddr's relay hints (`wss://` only, at most
four, through `sanitizeRelays`: an naddr is attacker-chosen), `DEFAULT_RELAYS`, and the maker's
NIP-65 write relays, asked at the same time as the first read so a playlist on the defaults costs
one round. The maker's kind 5 for the address (`#a`) is asked on the same relays: a tombstone, or a
kind 5 at least as new as the newest version, reads as deleted. The newest version wins
(`newestPlaylistEvent`, lowest id on a tie). Two versions seen means a relay holds an old one, and
the tab sends it the newest once (`publishSignedEvent` to the relays that answered). A read is kept
a minute; `unreadable` never is. The rules of the format are the import-free leaf
`lib/nostr/playlist-event.ts` (`check:nostrplaylist`); the page half is in docs/feeds.md.

## Muting a person

Chad, 2026-12-20: *"yes, start both now"*, to Block, Report and the terms for the web app (the App
Store's guideline 1.2 asks for them, and they are useful with no app). **A block is a mute.** The
list is the kind:10000 mute list below, and there is no second one. **The word for the user is
"Mute", never "Block"** (Chad, 2026-12-21, of BLOCK: "might be too strong"; "technically it is using
your mute list and I think mutes friendly term"): Mute, Unmute, Muted accounts. The code and this
section still say block (`<BlockButton>`, `useBlocked`). **In an audio app a bare "mute" is the
sound**, so where something plays the text says who (MUTE MAKER, UNMUTE HOST, the label "Mute
<name>"), and the icon is ⊖, never a speaker.

- **One set hides a person everywhere: the store's `mutedPubkeys`.** Note cards, zap cards and chat
  rows read it themselves. The surfaces with no note go through `lib/use-blocked.ts`: community and
  Nostr playlists (the list, a search, the playlist's own page), clips (Home, the show, the episode,
  `/clips`, the clip's page), the broadcast cards on `/live`, and `/live/<npub>`, `/stream/<naddr>`
  and `/npub/<npub>`. **A new surface that shows what another person made filters by that set**, and
  `npm run e2e:block` gets a row for it. Filter at render, never at the read: a block and an unblock
  must show at once, and a page cursor counts what was READ.
- **A blocked person's own page says so and carries UNMUTE** (`<BlockedNotice>`). `/live` and
  `/stream` start nothing: an address a person opens must not play somebody they blocked.
- **`<BlockButton>` asks through one dialog in the layout** (`<BlockHost>`, `askBlock`). The card
  that asked is gone the moment the block lands, so a dialog inside it would go too. It says what
  happens on Nostr before the press, and that a broadcast of theirs which plays stops.
- **With no account the block stays on the device**: the `bmb:muted:*` record of a visitor, which
  the store always had. **It keeps working after a sign-in, and is never merged into the account's
  list**, because that list is PUBLISHED and the visitor never asked for that. `blockedPubkeys`
  (`lib/store.ts`) is the union; an unblock takes the person off both, and publishes only when the
  account's own list held them. "Muted accounts" is on Settings › General, and in the footer for a
  visitor who is not signed in.
- **A playlist is somebody's only when that is a fact** (`playlistAuthor`): our store's row or the
  author of a kind:32333. A third-party feed names any key it likes in `<podcast:txt>`, so MUTE is
  not offered on one. The curated list still HIDES a feed that names a blocked key.
- **Two things a block cannot reach.** A clip whose maker hid their name carries no key. And the
  site keys sign every boost sent with no account, so blocking one hides all of those: the dialog
  says that.
- **MUTE needs a proven key, and the question names THAT key.** Signed in, the press puts it in a
  signed list that other apps obey too. A broadcast is blocked by its host only when the event speaks
  for them (`streamBlockKey`: with standing `other`, a stranger's `p` tag, it is the publisher), and a
  zap receipt is shown at all only when the person it names signed the request inside it
  (`signedZapRequest`, behind `parseZapReceipt`): anybody can publish a receipt that names somebody
  else. The question shows the short npub under the name, because a name can be copied.
- **With "Mute list" off on "Nostr settings" the block stays on the device too**, for that account,
  and the question says so. It is sent when the switch is on again.
- **A block pauses that person's broadcast** when it is what plays (`<BlockHost>`), also when the
  block arrives late from the relays.
- **No hydration from the list.** It comes out of localStorage, so a server-rendered page asks
  `useBlocked`, which is false until the page has hydrated.
- IRC is not covered.

## Mutes (NIP-51 kind:10000)

⊖ on a `<NoteCard>` mutes that author (see above). Interoperates with Damus/Amethyst/Coracle. `MuteListState` (`lib/nostr/mutes.ts`) carries parallel **public** p-tags (event tags) and **private** p-tags (an encrypted JSON tag-array in `event.content`). New mutes go private (Damus default); when the private half cannot be opened, the read path parks the raw ciphertext in `unreadablePrivateContent` and the publish path passes it through verbatim — **we never destroy private mutes set in another client** — while new private mutes stay on this device until the half is opened. **A private entry never goes out in clear, with any signer.** A signer that cannot encrypt in the list's cipher keeps the private entries on this device (`storage.muted.keptHere`, so a load that finds the newer relay copy keeps them too), carries the relays' private half as this device read it (`knownPrivateContent`), and publishes nothing when it does not know those bytes; the account menu says so (`mutesKeptHere`, `<MutesSyncNotice>`). Pinned by `e2e:mutes` step 6. Non-`p` tags (`e`, `t`, `word`) are preserved verbatim too.

### A mute list belongs to one account, and the account can change mid-wait (#785)

The store holds ONE mute list and ONE status, the publish waits 1.5 s, and the
signer is whatever is active when it is asked. So a read or a publish that
account A started kept going after the user switched to B: A's mutes and A's
"couldn't open your private mute list" line appeared on B's screen, and A's list,
signed by B's key, REPLACED B's list on the relays. Reproduced with an extension,
a remote signer and a pasted key. Four guards, each owning its own checks in
`npm run e2e:accountswitch`:

- **`hydrateMutes` returns when its account is no longer the store's `identity`**,
  before it writes anything and again after the read. The store's identity and not
  `storage.npub`, which another tab can change.
- **`saveMuteList` and `publishMuteList` ask the job's `signedIn()` before the
  encrypt and again before the signature.** Signed out counts as no: a signer is
  not asked after its account left.
- **`signAndPublish({ owner })` compares the signature's pubkey and publishes
  nothing on a mismatch** (`WrongSignerError`). It is the only one that sees an
  extension or a remote signer change accounts by itself.
- **`encryptForOwner` (`publish.ts`) asks an extension for its account right after
  it encrypted** (2026-12-20). The encrypt and the signature are two requests, so
  an extension can be on B for the first and on A for the second: the signature
  is A's, the text is one A cannot open, and it replaces A's good copy. For a
  wallet backup that copy may be the only one. Every text that a person encrypts
  to themselves goes through it (mutes, favorites, the settings, both wallet
  backups; `check:mutes` scans for a bare `.encrypt(`). Only an extension is
  asked: the other signers hold one account per session, and Amber or a remote
  signer would open another app for the question.

**Mute, then switch inside the 1.5 s: the change is kept, not published under the
wrong key, and not lost.** It waits under A in `bmb:mutes_edits:<npub>` (next
section), so A's next sign-in on this device publishes it. **The timer is per
account**: with one for all, B's first mute cancelled A's waiting publish before it
could be refused.

Publishing during the sign-out instead was rejected: a remote signer is
disconnected and a pasted key erased in the same press.

### A block is a change, put into the list the relays hold

Several apps write a person's one kind:10000, and there is no undo. Until 2026-12-21
this app published **its whole saved copy**, and the newer of two copies won. Each of
these lost people that another app had muted (`npm run e2e:mutesafe`, all red before):

- a load that NO RELAY ANSWERED looked like "there is no list", so the saved copy went
  out, dated now, over a newer list;
- a MUTE pressed before the list had loaded made the saved copy the newer one;
- so did a MUTE after another app had changed the list, and one while the newest list
  was on a slow relay.

**So the saved list (`bmb:muted:<npub>`) is only ever a version the relays held, and a
press waits beside it** in `MuteEdits` (`{ at, add, remove }`, `bmb:mutes_edits:<npub>`;
`at` is the version the saved list is). The screen filters by both
(`storage.muted.shown`). `saveMuteList` (`lib/nostr/mutes.ts`) is the one publisher:

1. **It reads again first**, with no grace exit (`collectEventsDetailed`), whatever the
   load read, and writes only to the relays that answered.
2. **`mayWriteMutes` decides if that read is good enough.** A list at least as new as
   the known one, from every relay that took the question, and those are more than half
   of the listed ones: yes. None, or an older one,
   where a newer one is known: only when every relay on the list says so. A first list:
   the same, because a phone that reached one relay of five must not start one over the
   list on the other four. A read that is not good enough is tried again after 2 s and
   8 s. **On the last try a silent relay counts as down**, and more than half is enough
   for a first list, or one relay that hangs would keep every block off Nostr for good.
   **Where a newer list can still be missed:** no relay that answers has it, and the one
   that does could not be reached while more than half answered, or gave no answer in
   three tries.
3. **It puts the changes into the list it just read** (`reconcileMutes`), signs, and
   dates it after that list. A half that is shut or in a cipher this signer lacks goes
   out byte for byte, so a block waits (`writableMuteEdits`) and only a public person's
   unblock can go.
4. **Only what a relay took is settled** (`assertPublished`). A press made while the
   signer had the event stays a change. Runs take turns per account, and a new run stops
   one that still waits for the signer: it carries every change, and a signature that
   never comes must not hold the saves after it. **Only a press does that.** A load and a
   return to the page leave a running save alone (`muteSaveRunning`), or the person who
   came back from their signer would be asked again. A sign-out does stop it
   (`stopMuteSave`): the change goes out at the next sign-in. And a list that was signed after a
   load brought a newer one is not sent (`beforePublish`).
5. **A change that a shut private half keeps back says so** (`waitsForPrivateHalf`, the
   `'shut'` line), with the button that opens it. Private words an earlier signer could
   not encrypt stay marked (`keptHere`) until a relay has them.

**The load publishes nothing from its own read.** It brings the saved list up to the
relays', and starts a save when a change is left. **A read that nothing answered shows
the saved mutes, says so in the account menu, and is tried again by itself**
(`startMutesReadRetry`: 2 s, 8 s, 20 s, then each wake).

**A block that is not saved is said** (`mutesUnsaved`, a line with RETRY in the account
menu and the dot on its button): it filters here at once, so nothing else tells the
person that their other devices do not have it. A signer that said no is not asked again
by itself, only by RETRY or the next load.

**A copy saved by an older build has the changes INSIDE it** (no `MuteEdits` record).
Where it is newer than the relays' list, what it holds beyond that list becomes a change.
Its unblocks cannot be told from people that another app added, so those stay blocked:
one press again, where the other guess would lose somebody with nothing said.

### A sign-out while a save is on its way asks first

Chad, 2026-12-04, on the gap the section above left open for favorites and the
settings backup: "make sure nothing's being saved while someone's logging out ...
if a process is underway and someone tries to log out, maybe give them a
warning". So `useSignOut` asks **"Still saving"** before anything else
(`components/nostr-auth/saving-dialog.tsx`) whenever `savesPending()`
(`lib/nostr/debounced-publish.ts`) says a save is still on its way. With nothing
pending it asks nothing, and sign-out stays one press.

- **What counts as pending.** Every delayed publish of an account's list goes
  through `createScheduledPublish` — mutes, favorites, the settings backup, the
  favorites privacy choice — and counts from the moment it is scheduled until
  its publish settles. A signature `signAndPublish` waits for counts too, but
  **only until the signer answers**: the relays' half cannot go out under another
  account, and a slow relay must not stand in front of every sign-out. A follow
  counts from the press until its publish settles (`setFollow`), because it reads
  the list first. **A new
  delayed publish uses `createScheduledPublish`, never a bare `setTimeout`**, or
  sign-out cannot see it.
- **Wait** starts every waiting save at once (`flushScheduledSaves`), then signs
  out when nothing is pending. A signer that never answers would hold it
  forever, so after 10 s the card says so and counts down, and **30 s after Wait
  it signs out by itself**, as "Sign out anyway" does (Chad: "b"). Whoever
  pressed Wait asked to be signed out, and on a shared device a hung signer must
  not keep the account and its NWC credential signed in. **"Sign out anyway"
  stays live throughout.** With a `'local'` signer the limit only ends the
  wait: the sign-out then asks its erase confirm as always, and never erases the
  key by itself. (A local signer signs in this tab, so in practice it never
  reaches the limit.)
- **Sign out anyway** cancels nothing. A waiting mute publish still fires, is
  refused for the account that left, and stays saved on this device (the section
  above). A waiting favorites sync cycle reads the store when its timer fires,
  and sign-out has emptied it, so the wholesale-delete refusal ("REFUSING to
  publish", `lib/nostr/favorites.ts`) stops it, not the owner check. A publish
  whose list is already built (a RESTORE waiting on its signature,
  `e2e:restorecheck` §4) goes out if the signer answers with the old account's
  key, and is refused (`publishFavoritesTags`' `owner`, `WrongSignerError`) if
  it answers with any other. Favorites has no `signedIn()` check before the
  signature, as mutes do. A waiting settings publish goes as it did before this
  question existed; if the signer answers with another account it is refused
  (its `owner`, since 2026-12-20).
- **× (or Escape, or the backdrop)** keeps the account signed in; the save goes
  on by itself.
- **Each sign-out starts a new count** (`forgetPendingSaves`, Chad: "c"). A
  signature the old signer never answered stays pending for the life of the tab,
  so every later sign-out — another account's too — asked about it. Nothing is
  cancelled: a waiting timer still fires and its run counts from then.
- **A sign-out belongs to the account that pressed it.** The question and the
  `'local'` erase confirm are waits, and the account can change during one (a
  failed restore, a sign-in). Run on, the old sign-out stashed B's NWC URI under
  A's npub — handed to A at A's next sign-in in that tab — signed B out and
  revoked B's bunker pairing, with no press from B (review gate, PR #787). So the
  question closes when the store's account changes, and `signout()` stops after
  each wait unless the account is still the one that pressed, read from the
  store.
- **A sign-out nobody pressed asks nothing** (`signout({ ask: false })`).
  `<NostrAuth>`'s focus check signs out when the extension reports another
  account and then will not give it. The extension already holds the other key,
  so "Wait" would sign the leaving account's list with it, and × would keep the
  leaving account signed in over that key (review gate, PR #787). It goes at
  once, as every sign-out did before the question existed.
- **The question ends with its card.** When the menu that drew it unmounts, it
  ends as × does. Left open, a "Wait" would sign out whenever the signer
  answered, with no card, no countdown and no 30 s limit. A backstop: the
  now-playing screen's × pops the card's history entry first, which closes the
  question as × anyway (measured), and no press reaches the unmount itself.

Pinned by `npm run e2e:signoutsaving`: nothing pending is one press; a pending
mute and a pending favorite each reach the relay under the account's own key
before the sign-out; "anyway" signs out at once; × stays signed in; a signer that
never answers (the sign-out by itself at 30 s, then a next sign-out that asks
nothing); the now-playing screen's menu, which shares `useSignOut`; an account
change under an open question; the extension's account change, which signs out
at once with no question; and the now-playing screen's × under "Wait".

### The private half is not NIP-04 — it is whatever the writer used

NIP-51 originally specified NIP-04 for private list items and later moved them
to NIP-44; a few clients leave the tags in `content` unencrypted altogether. So
the cipher is a property of the bytes, not a constant, and this module read all
of it as NIP-04 for the whole life of the feature.

The bug that surfaced it: signing in on iOS with **Clave** answered
`nip04_decrypt failed: Invalid base64`. A NIP-44 payload carries no `?iv=`, so a
NIP-04 decrypt splits on it, gets `undefined` for the IV, and throws while
base64-decoding that. Nothing was destroyed — the failure parks the blob — but
the private half was unreadable forever, and a request that could not succeed
went to the user's phone on every cold start.

`classifyMuteContent` (`lib/nostr/mute-state.ts`, import-free, pinned by
`npm run check:mutes`) decides it from the bytes before any signer is asked, and
**the order of its tests is the correctness property**: a JSON-array test runs
BEFORE the `?iv=` test, because a `word` mute may hold the literal text `?iv=`
and a plaintext list would otherwise be sent to a decrypt it never needed. The
reverse mistake is impossible — the base64 alphabet has no `[`, `"` or `,` — so
the order is safe rather than lucky.

The verdict is recorded as `MuteListState.privateCipher` and carried through
`storage.muted` to `publishMuteList`, **which re-encrypts in the form it read**.
Rewriting a NIP-44 list as NIP-04 makes it unreadable to the client that wrote
it, from a publish that looks entirely successful on this side. One place drops
the field silently if you forget it: `coerceToMuteState` (`lib/storage.ts`)
rebuilds the state field by field.

A `'plaintext'` half is read but never written back: `content` there is
specified as encrypted, so plaintext is a malformed event rather than another
writer's choice, and re-encoding loses nothing because we read it. A list this
app creates from nothing prefers NIP-44, which is what NIP-51 says today.

### A withheld private half now says so

`<MutesSyncNotice>` (`components/mutes-sync-notice.tsx`, mounted in the account
menu and beside `<FavoritesSyncNotice>` on `/favorites`) is the mute equivalent of
the favorites notice, and closes the gap `docs/signers.md` had listed as missing.
**It left the home page on 2026-12-03** (Chad: *"I think that signer message needs
a better place also. It interrupts the sites home page"*, then *"A, put it in the
account menu"*, from mock-ups of three places). A menu is closed most of the time,
so the account button carries a dot while the list is shut, and its accessible name
ends in "private mute list not opened": without the dot the withholding is silent
again. It is the dot a disconnected signer has, and that one wins the name. The
wait for the signer is `mutesLoading` in the store, not state in the notice: the
notice unmounts with the menu, and a reopened menu offered the button a second time.
`<FavoritesSyncNotice>` stays on `/`: it holds publishes that could replace the
whole list, and the hearts it is about are on that page.
It renders **only** when a private half exists and stayed shut — otherwise a
permanent banner for every Amber and bunker user, which is how a notice stops
being read.

Two reasons, two sentences, because the user's next move differs.
`'withheld'` means we did not ask: we chose not to (`unattendedDecryptOk()` is
false), or the session's bunker had not reconnected yet, in which case the half
opens by itself when it does (`docs/signers.md`, "A bunker that answers after
the read"). Either way nothing is broken and the control spends the prompt on
purpose.
`'private-unreadable'` means we asked and it did not open, which is worth a
retry and may mean the signer does not implement the cipher the list uses. Both
run `hydrateMutes(identity, 'user-initiated')` — the one path that spends a
prompt on an out-of-browser signer.

**A decrypt refused before it was sent is `'withheld'` too, in both hydrators
(2026-12-20).** With Amber and `list_unlock` set, `listDecryptOnLoadOk` is true,
so the hydrators asked, and `decryptWithTimeout` refused the unattended NIP-44
decrypt (`UnattendedDecryptRefused`) — which the catch reported as "⚠ couldn't
open" on every cold start, over a request nobody had made. `onWithheld` on both
reads maps it to the calm sentence. The NIP-04 half of the mute list now goes
through `nip04DecryptWithTimeout` with the same refusal; it was a bare call, so
on the same account it sent `nip04_decrypt` to Amber on every load.

**The favorites notice makes the same split since 2026-09-03, and it did not
before.** `planFavoritesPublish` answers `'private-unreadable'` for any half it
did not get to read, whichever the cause, so `<FavoritesSyncNotice>` said *"⚠
Your signer couldn't open the private half"* on every Amber cold start — over a
read the hydrator had deliberately skipped. Reported as an error from a phone
screenshot beside the (correctly worded) mutes notice. The hydrator is the one
place that knows whether `decryptPrivate` was true, so it maps the planner's
answer to `'private-withheld'` when the decrypt was never attempted
(`FavoritesSyncReason` in `lib/store.ts`), and the notice words that one as a
choice with no ⚠. The control is the same `unlock` for both. Since 2026-12-06 it
also remembers an opened half across loads, as `privateHalfAlreadyOpened` does
for mutes: `readPrivateHalf` asks `plainCache` (`storage.favPrivatePlain`, the
plaintext by its exact ciphertext) in place of the decrypt request, on any
read that may decrypt — after the bunker wait and the cipher check, so a half
that reads as open still means the signer is there. So an unchanged list asks the signer nothing, which is what made a
bunker's default decrypt on load acceptable (see signers.md).

### A half we have opened once is not asked about again

**The notice above was PERMANENT, and a permanent notice is the failure it was
written to avoid.** `unattendedDecryptOk()` is false for Amber and for a bunker
on every page load, so those signers parked the private half every time. The
user pressed **load**, the half opened, the notice went — and the next load
parked the identical bytes and said it stayed shut again. Reported as *"still
getting this error"*, and the button was working perfectly each time.

Nothing remembered the answer. `MuteListState` recorded the decoded
`privatePubkeys` but not **which ciphertext they came from**, so a later read
could not tell a blob it had never seen from the one it decoded last week.

`MuteListState.knownPrivateContent` is that missing fact: the exact `content`
string whose plaintext produced `privatePubkeys` / `privateOtherTags` on this
device. `privateHalfAlreadyOpened(read, cached)` (`lib/nostr/mute-state.ts`,
pinned by `check:mutes`) compares it to what the wire is carrying **right now**,
and `hydrateMutes` then treats a match as a successful read: cached private
entries, no park, nothing on screen, no signer touched.

Three properties, each a way to get it wrong:

- **The comparison is exact string equality, and must stay one.** Not a prefix,
  not a length, not a hash. Answering true licences two things at once —
  suppressing the notice, and *dropping the park*, which lets `publishMuteList`
  rebuild the private half from this device's entries instead of round-tripping
  the blob. Both are correct on the document we actually read and destructive on
  any other: a loose test republishes our stale entries over another client's
  newer ones, on their device, with no undo.
- **A publish must record the ciphertext it wrote.** Encryption is
  non-deterministic, so a re-encryption of the same entries is a different
  string that cannot be recomputed later. `publishMuteList` returns the list it
  published with that content in `knownPrivateContent`, once a relay accepted it
  (that decides which bytes the next read finds), and `saveMuteList` stores it. Without this the notice returns every time the user mutes anybody,
  which is the same bug wearing a different hat.
- **A rewrite by another client must bring the notice back.** The bytes differ,
  the match fails, the half parks. That is correct: there is a new document this
  device has not read. (Once the user has granted the standing permission below,
  the new bytes are decrypted instead of parked — still a fresh read, never a
  reuse.)

**The match is asked BEFORE the signer, not only when the signer may not be
asked.** It began as the answer for a load that may not decrypt. Then an unlock
became a standing permission (`listDecryptOnLoadOk`, see signers.md), and every
cold start after it decrypted the same unchanged ciphertext again — a round trip
each load, and a prompt each load on a signer that approves every request by
hand. `fetchMutedPubkeys` now takes `alreadyOpened(content)` and asks it first;
a yes parks the blob without decrypting, and the reopen path above takes this
device's plaintext exactly as it does when decrypting is not allowed. It is a
**callback, not a value read up front**: it runs after the relay answered, with
nothing awaited between it and the hydrator's own read of the cache, so the two
cannot disagree. `e2e:mutes` 5c pins both halves — no decrypt on a reload of the
same bytes, and a decrypt (with the new bytes remembered) after another client
rewrites them. The first half was red on main from #316 until this existed.

**Dropping the park also fixes a silent half nobody had reported.** While
`unreadablePrivateContent` is set, `publishMuteList` writes the blob verbatim
and ignores `privatePubkeys` **entirely** — but `mutePubkey` puts every new mute
there (Damus's default). So on an out-of-browser signer a new mute filtered on
that device, persisted on that device, and **never reached a relay**: absent on
the user's other client, with nothing on screen. Carrying the blob is still
right while it is genuinely unopened, so that branch now says what it costs in a
`console.warn` rather than dropping the entries in silence.

Pinned end to end by `npm run e2e:mutes` scenario **5c**: a real NIP-46 bunker,
press the button, reload, and assert the notice does not return, no decrypt is
re-sent, and the private mute survives. Neutering the predicate reproduces the
user's exact sentence on the reload, which is how the assertion was proved to
bite.

Filtering is at render time (`<NoteCard>` early-returns null; feeds filter top-level + replies before mapping). It hides muted authors and, since 2026-11-26, muted words (see "Spam replies"). `bmb:muted:<npub>` is `MuteListState` JSON; `lib/storage.ts` auto-promotes the legacy `{ pubkeys, otherTags }` shape on read. The account menu has a "Muted accounts" row with the count (only while the list has someone; its id is still `muted`), and its screen lists them with an unmute each; the kind:0 lookups fire only while that screen is open (`<MutedAccountsSection>` mounts with it). Until 2026-12-05 it was a collapsible "Muted accounts (N)" in the menu's body.

**A reconcile reads its local side AFTER the network round trip, never before it.** `hydrateMutes` took `storage.muted.get(npub)` as its first line and then awaited `fetchMutedPubkeys`, so every decision below was made against a snapshot taken up to ten seconds earlier — this hydration does not even *start* until the NIP-65 write set resolves (up to 4 s), then spends up to another 4 s on `fetchLatestEvent`, plus a NIP-04 decrypt. That window is not idle time: it is the user scrolling the feed the page has already painted, which is exactly when a spam account gets muted. A mute made in it was invisible to the reconcile, and both branches then wrote a state without it — to the store, so the note reappeared on screen a few seconds after being hidden, and to `bmb:muted:<npub>`, so it did not survive the reload either. The local-ahead branch also *republished* the loss, so the deletion propagated to the relays and to the user's other clients. (Since 2026-12-21 a press is its own record, so a late read could at worst repeat it; the order stays.) Reported as "I keep muting this account but it keeps showing up", which is precisely what it does: the mute works, then a background promise undoes it. **Everything after the read is synchronous, so reading late closes the window rather than narrowing it** — a `setTimeout`-free tail is what makes that true, and a new `await` added below that line reopens the bug. `favorites-hydrator.ts` already reads its merge inputs (`localFavoriteEntries()`, `trustedBaseline()`) after its own await; mutes was the one that did not.

**`MuteListState` and `emptyMuteState()` are defined in `lib/nostr/mute-state.ts`, an import-free leaf, and re-exported by `mutes.ts`.** Both `mutes.ts` and `lib/storage.ts` need them, and `storage.ts` cannot import from `mutes.ts`: that closes a cycle, because `mutes.ts` → `relays.ts` → `../storage` (relays reads `storage.relays` for the user's relay override). So the shared piece moves **down** to a leaf rather than sideways. `storage.ts` takes the *value* import from the leaf directly while keeping `MuteListState` as a type-only import from the `./nostr` barrel — type imports erase and cannot cycle, value imports can, and the distinction is the whole reason this compiles.

Two constructors for one persisted shape is how a field added on one side goes missing on the other, which is what made this worth fixing rather than leaving: `storage.ts` had a private copy identical to the exported one. Note this leaf is a **different** thing from the four modules `scripts/import-free.mjs` enforces — those are import-free so a check script can load them under plain Node; this one is import-free to break a cycle. Same discipline, different reason, and it should not be added to that script's list.

## Follows (NIP-02 kind:3)

`+ Follow` / `✓ Following` on **note cards** (`<FollowButton>` in `nostr-note-card.tsx`'s author header) and on **npubs in show notes** (`notes-follows.ts`). Hidden signed-out and on the viewer's own pubkey. This is the **only** place the app touches kind:3. **The box is 28px high and on a card the finger has 44px** (`after:` in `<FollowButton>`: up into the card's padding, down to the show's name, over no other link; `e2e:follows` measures it). In show notes there is no larger target, only 4px of margin: two guests can stand on two lines, and a press beside the button of one must not follow the other.

`lib/nostr/follows.ts` is the single surface:

- **`setFollow(identity, hex, follow)`** is the one writer. `follow` is what the person PRESSED, never the opposite of what a list says: a retry repeats that press.
- **`fetchFollowList(identity)`** reads a kind:3 TO SHOW IT, from a broad union (write ∪ default ∪ profile relays), and returns `{ event, following: Set<hex>, ok }`. It stops at the first list that arrives, so it may miss a newer one on a slow relay. `ok` is true only when an event arrived or every relay EOSE'd; the buttons stay disabled until then.
- **The invariant: never publish over a list you did not just read.** This is the classic kind:3 footgun: the event is the whole follow list, every Nostr app writes it, and it has no history.

**Every press reads the list again, and the change goes into THAT list** (2026-12-25, `npm run e2e:follows`). Until then a press published the list of the page load with one person more or less, and a page can be hours old: whoever made the list shorter in another app meanwhile got everybody back at the next Follow, under a newer date. The way is the mute list's ("A block is a change, put into the list the relays hold"):

1. **`readFollowsToReplace` reads with no grace exit** (`collectEventsDetailed`), and `mayWriteMutes` decides if that read is good enough. If not, it reads again after 2 s and after 8 s. Then nothing is published, the list on screen stays, and the button says `↻ retry`. A relay that takes the question and never answers therefore costs a press about 20 s; on the third try such a relay counts as down, as for mutes.
2. **The base is the newest list**: the one just read, or the one this page has when every relay answered with an older one. `storage.follows` (`bmb:follows:<npub>`, `{ at, hexes }`) keeps the DATE of the newest list this device saw, so after a reload an older list from one relay is still recognized as old while the relay with the newer one is silent. An older list never replaces that record.
3. **When the list says already what the press asks for, nothing is signed or published**; the button and the counts show the fresh list. They do so too when the signer then says no.
4. **It is written only to the publish relays that answered**, dated later than the list it replaces, with every other tag and the `content` kept. A newer list that another tab saw while the signer had the event stops it (`beforePublish`).

**Nuke-guard.** Every relay answered "none" but `storage.follows` has people, or every one answered with a list older than its date and this page does not hold the newer one: refused. The relay with the real list is then not among those asked (right after a login, before NIP-65 loaded), and a user who really emptied the list has an event with no `p` tags. Only an account with no record here may start a first list, and only once every listed relay has answered, or more than half on the third try: a relay that failed to connect may hold the list.

**Shared singleton** (also `follows.ts`): `ensureFollowsLoaded` / `subscribeFollows` / `followsSnapshot` / `setFollow` / `resetFollows`. **One kind:3 fetch app-wide to show the buttons** (a 20-card feed does 1 fetch), and **presses take turns** (a promise `chain`), so two quick follows can't read the same list and drop each other. `ensureFollowsLoaded` pins `loadedFor` only when `fetched.ok`, so a degraded fetch retries instead of freezing the buttons; `<FollowButton>` surfaces retry when `!ok && !loading`. `components/follow-button.tsx` holds the hook + button; show-notes buttons use the same singleton so both stay in sync. The singleton is store-free (no zustand import) to avoid a cycle with `lib/store`.


## Editing the user's own profile (kind:0)

`<ProfileEditor>` (`components/profile-editor.tsx`), opened from the account menu. Fields: `display_name`, `name`, `picture`, `lud16`. Every signer type can use it — nothing here needs the raw key. **A field absent from that list is preserved, not deleted** — `about` was dropped, and a user who set it elsewhere still has it, because the editor merges rather than rebuilds.

**One name box, not two.** `display_name` is what renders (every client here and in the wild resolves `display_name || name`); `name` is the older handle some clients show as `@name`, and onboarding sets both to the same string, so for most users the second box is noise. There is one Name box and **no opt-in** — the `name` field appears only for a profile that already carries a genuinely different handle (both non-empty and unequal), set in some other client. **Hidden means synced, not ignored:** with the box off screen, save writes `name = display_name`. That auto-reveal is not a nicety; without it the only two alternatives both lose data. Overwriting a distinct handle with the display name destroys a field the user deliberately set, invisibly. Leaving `name` at its old value is the tempting version and it strands the profile — the merge preserves keys it doesn't manage, so a `name` the editor stopped showing would be unreachable and permanently disagree with the display name wherever a handle is rendered.

**kind:0 is replaceable, so this is the same footgun as kind:3 one kind over: what we publish REPLACES the profile everywhere, and anything we didn't carry forward is deleted from every client with no error.** Two rules, both enforced in the editor:

- **Merge over the RAW fetched content, never over `ProfileMetadata`.** `fetchProfile` returns what `coerceProfileMetadata` allows through — seven known string fields (`auth.ts`'s `PROFILE_STRING_FIELDS`) — because render paths need defending against `name` arriving as a number. Correct for display, catastrophic for editing: `banner`, `website`, `bot` and every custom field another client set simply aren't in the object, so a form built over it deletes them on the first save. **`fetchRawProfile` (`lib/nostr/profile.ts`) exists for this and only this** — it returns the author's parsed content object untouched, and the editor spreads its five keys over it. A blank input **deletes** its key rather than writing `''`, so cleared fields read as absent instead of as an empty string other clients render.
- **Refuse to publish on an untrustworthy read.** `fetchRawProfile` returns `trustworthy` from `fetchLatestEventDetailed` — the same flag `fetchProfile` uses to decide whether an absence is cacheable. An edit assembled after "no relay answered" wipes exactly as thoroughly as one assembled from a truncated parse; the trigger is a timeout instead of a whitelist, and "nobody had it" and "nothing answered" are the same `null` without the flag. The editor shows a retry instead of a form. Don't relax this into "publish anyway if we got *something*" — a newer kind:0 on an unreached relay loses to ours on `created_at`.

**`publishProfile` (`lib/nostr/profile.ts`) is the single kind:0 write path**, shared with onboarding's `provision-profile.ts`, so the relay set (`resolvePublishRelays ∪ PROFILE_RELAYS`, capped 20 — purplepag.es is the outbox Damus and Amethyst read) and the post-publish `storage.profile` reseed can't drift. It publishes `content` verbatim and deliberately does **not** merge for the caller: that would need its own fetch, and a second fetch is a second chance to get an untrustworthy null and wipe the profile. **The reseed is gated on `acceptedRelays.length > 0`** — the cache is a claim about what the network holds, so reseeding after a publish every relay refused caches a profile that exists nowhere, and the user sees a saved name that survives reloads until the miss TTL expires. That gate is what lets the editor's `acceptedRelays.length === 0` error mean something. Onboarding skips the merge safely by construction — a key generated seconds ago has no kind:0 to preserve.

**`picture` must accept `data:image/`, not just `https://`.** The app writes its own generated identicon as an inline `data:image/svg+xml;base64,…` (`lib/nostr/generated-profile.ts`), so an http(s)-only validator rejects the value the editor just loaded — Publish disabled and `save()` refusing on open, for every account that hasn't replaced its avatar. That shipped and was caught in review, not testing, because the test account had already set an https picture. The check is an allowlist of those two shapes (`data:text/html` and `javascript:` stay rejected), matching `safeUrlAttr`'s posture rather than denylisting bad schemes.

**`displayName` (camelCase) is the one field the editor updates without showing.** It's the pre-NIP-24 spelling of `display_name`, deprecated but still written by clients in the wild (Jumble writes it) and still *read* in preference by some. Left untouched it doesn't stay harmless — it keeps the old name, so the profile disagrees with itself and a stale name renders wherever that key wins. It's not a separate field, it's the same field spelled differently, which is why it's the sole exception to "preserve what we don't manage". Updated **only when already present**: creating it would spread a deprecated convention to every profile we touch, deleting it would break the clients still reading it.

**`lud16` IS offered now, and the paragraph it replaces asked to be revisited before that happened — so here is what changed.** The old reasoning was that the field belongs to whichever client can actually ISSUE an address: `@buildonspark/spark-sdk` ships no lightning-address registration API, so the Spark wallet provisioned at signup cannot advertise itself. **That half is still true and this does not challenge it.** The editor issues nothing; it records an address the user already owns somewhere else. Those are different jobs, and conflating them is what kept the box off the screen.

**What forced the revisit is that a second feature now depends on the field, and the old trade was priced against only one.** `lud16` was described as costing a zap button — real, but external, and arguably somebody else's client's problem. It is now also the ONLY source this app has for a boostagram's `reply_address` (see [`docs/money-boosts.md`](money-boosts.md)), so an empty one silently disables a feature of this app, for the users least able to diagnose it: anybody onboarded through Google had no `lud16`, no way to set one here, and no indication that either thing was true.

**The merge is still what makes it safe, and it is now doing more work, not less.** An address set in Jumble, Primal or anywhere else is loaded into the box rather than overwritten blind, so the editor shows the user their real current value before they can change it. Verified against live relays — a rename changed only the name fields and left every foreign field byte-identical. A blank box deletes the key rather than writing `''`, the same rule the other fields follow.

**It is validated before publish, and that is not decoration.** `isLightningAddress` (`lib/util.ts`) requires a single `@`, a non-empty name and a bare hostname with a dot. A kind:0 is what other clients PAY against, so a typo here is not a form error the user sees — it is a profile that silently cannot be zapped or replied to, reported by nobody. `app/api/keysend` re-validates the same shape server-side and must keep doing so: two checks is defence in depth, not drift, because a server never trusts a shape a client says it checked.

## Nostr live streams (NIP-53 kind:30311)

A **"Live on Nostr"** horizontal card row renders above the global feed on the browse view only (`components/nostr-live-streams.tsx`, mounted when `!inDetailView`). Pure Nostr, independent of Podcast Index. **One row, tab-selected** (saves the vertical space of stacked sections): a **Live / 24-7 / Upcoming** pill selector filters the single scroll row, defaulting to **Live** so current streams aren't buried behind a long upcoming list, and auto-falling back to the first non-empty group. Only non-empty groups get a tab. **24/7** = perpetual radio-style stations, detected by the `24/7` title convention (`/\b24\s*[/\-]\s*7\b/i`) since NIP-53 has no "perpetual" field. Polling is gated on document visibility + a 45 s floor, not a blind 60 s + every-focus refetch of the 7-relay query.

**Stream id is `<64hex pubkey>:<dTag>`** (the NIP-33 address tail), carried as `episode.guid`. Use the helpers in `lib/nostr/live-streams.ts` — `streamIdOf`, `parseStreamId` (validates the 64-hex pubkey), `isLiveStreamId` — and `streamChatAddr(streamId)` in live-chat.ts for the `30311:`-prefixed chat/zap `a`-tag. Don't inline `indexOf(':')`/`slice`/`/^[0-9a-f]{64}:/`.

**Fetch + filter.** `fetchNostrLiveEvents()` queries kind:30311 over `LIVE_STREAM_RELAYS` (`DEFAULT_RELAYS` ∪ `wss://relay.zap.stream` + `wss://nostr.wine`, sanitized), and beside it over the read-only `wss://relay.wavlake.com` (below), within a 7-day `since` and returns the RAW versions, `ended` ones included. `shapeLiveStreams` then dedupes replaceable events by address (newest `created_at` wins, `keepNewestVersions` in the import-free `lib/nostr/live-versions.ts`), and only THEN reads the status:

- **Drops stale `live` events** older than `LIVE_FRESH_SECS` (2 h). An active 30311 is re-published while broadcasting, but most clients never publish the `ended` status — they just stop updating — so a stale `live` event is a dead broadcast. **Planned streams are exempt** (set once, ahead of time).
- **Sorts upcoming-first**, then live; within each group newest `startsAt` first.

**`relay.wavlake.com` is READ, never written (`LIVE_ANNOUNCEMENT_ONLY_RELAYS`, 2026-12-20).** Wavlake's own broadcasts are kind:30311 under a Wavlake platform key with the artist p-tagged `Host` (capital H — `streamHostPubkey` compares lower-case), and the event names only that relay; its 2026-12-18 test stream reached none of the others. Only the three kind:30311 reads ask it. **`LIVE_STREAM_RELAYS` stays without it, because that set is also where a live room's chat is published** (`publishLiveChat`, the live-stream boost's kind:1311): adding it there is a write to a relay Wavlake is still building. The chat pane therefore does not show chat that lives only on Wavlake's relay, and the host's kind:0 is read from the usual sets (Wavlake's artists publish theirs to the defaults too). The relay also carries other platforms' announcements, old ones still marked `live` (measured: 100 kind:30311 events, a dozen `live`, three fresh) — the freshness rule below and `keepNewestVersions` keep the list clean.

**Each read asks it SEPARATELY, never in one union with the other relays.** In the union, a relay that took the socket and never answered held the /live list to the quiet timer (+2.5 s) and every `/live/<npub>` to the full 8 s window, also for hosts with no link to Wavlake (measured in a browser against local relays). So `fetchNostrLiveEvents` reads it beside the main read and never waits for it: what it holds when the main read is done goes in, and a late answer waits for the next 60 s poll on a warm socket (it answers in 0.4 s against the main read's ~1.7 s, so in practice it is always in). The two deep-link reads ask it beside their main read with `ANNOUNCEMENT_ONLY_WAIT_MS` (2.5 s). In `fetchLatestStreamByPubkey` its relay still COUNTS toward `trustworthy` as it would in the union — a reached relay that did not answer means "not live" is not proved — only the wait is shorter. A link whose `naddr` hints name it gets the full window (`announcementOnlyBeside`). `check:liveread` pins all of this.

**`fetchLiveStreamByAddr(pubkey, dTag, relayHints)`** fetches ONE stream for the `/stream/<naddr>` deep link. It queries by **author only** and filters the d-tag **client-side** — NOT a `#d` filter: a stream's event often lives only on the host's relay (e.g. `fountain.fm`), which doesn't honor `#d` reliably in-browser, so the filtered query came back empty and said "not found" even when the broad main-page query found it. The stream page also **retries** — cold Firefox-private tabs have no warm DNS/TLS/WS to the host relay, so the first query can time out.

**An EMPTY tag value is an absent one, and `??` cannot see that (`firstTagValue`).** `getTag('image') ?? getTag('thumb')` falls through on `undefined` only, so a publisher that emits `["image", ""]` — from a template, whether or not a thumbnail exists yet — satisfies the fallback with an empty string and takes `thumb` out of play. Same for `summary`/`about` and for the `Untitled Stream` default. **`d` is deliberately excluded**: `d: ""` is a real NIP-33 address, and `streamAddrOf` has to keep agreeing with the parse about which broadcast one event is.

**A stream card passes BOTH art slots — `image={stream.image} artwork={profile?.picture}`, never one `??` over the two.** `<PodcastCover>`'s onError ladder can only fall through to a source it was handed, so `stream.image ?? profile?.picture` discarded the host's avatar the moment the event carried an `image` tag at all: a thumbnail that 404s, is blocked, or is a format the browser refuses left the card on the initial tile with nothing saying why. A stream's thumbnail is generated at the broadcast, so it is exactly the URL that is missing early and fine later, and the avatar is the stable one behind it. The RSS section beside it already passed both (`show.image` / `show.feedImage`), which is what made the difference invisible. **Neither of these repairs a thumbnail that loads and is simply black** — that is the host's frame, not ours.

**`streamUrl` is the PLAYABLE `streaming` tag, not the first one (`pickStreamUrl`).** NIP-53 permits several `streaming` tags on one event and fixes no order, so publishers list what they have — an HLS playlist beside an RTMP ingest/egress URL, sometimes WHEP. `tags.find` took whichever the host wrote first, and when that was the RTMP one the page did everything right except make a sound: `streamUrl` was truthy, so `/live/<npub>` opened the player and the `<video>` got a URL no browser has ever loaded. The order is HLS, then any other `http(s)` URL (a progressive/icecast stream the media element can at least attempt), then the first tag whatever it is. **That last arm is deliberate and is not a `undefined`**: for an event carrying only an unplayable URL it keeps the old behaviour, so the failure stays the player's own error rather than becoming *"this host isn't live right now"* — which is a claim about the host, and false.

**And it repairs ONE malformed value: a `streaming` URL written exactly twice (`undoubleStreamUrl`).** Measured live on Bowl After Bowl's *Bowls With Buds ft. Sir Libre*, whose single `streaming` tag read `https://owncast.bowlafterbowl.com/hls/stream.m3u8` **twice, concatenated** — the host pasted it twice, and his previous 19 broadcasts all carried the single form. The doubled value still ends in `.m3u8`, so `isHlsUrl` accepted it, `pickStreamUrl` handed it over as the best candidate, the page opened with a LIVE badge, and hls.js loaded a 301 into a 404. **Nothing on screen separated that from a host who was not broadcasting**, which is why this is worth repairing rather than leaving to the publisher: the event is replaceable and the show is over before anybody reads the console. **The test is that the two halves are IDENTICAL, and that equality is the entire safety argument** — `https://cdn.example/play?src=https://origin.example/s.m3u8`, the shape every HLS proxy emits, splits into halves that differ and is left alone. **Never loosen it to "truncate at the second scheme"**: that reads as the same repair and silently breaks every proxied stream. A URL written three times fails the equality test too, and that is correct — it repairs the one mistake it can prove. It is applied **before** the order tests above, so a doubled URL that does not end in `.m3u8` still earns the HLS classification its repaired form deserves. Not pinned by a `check:*`: `live-streams.ts` imports `../storage` and `./pool`, so it cannot load under `node --experimental-strip-types`, which is the same reason `isHlsUrl`'s classification is unpinned.

**`streamNaddr(pubkey, dTag)`** encodes the shareable `naddr` with stream-relay hints (zap.stream/fountain/nos.lol); generic defaults aren't enough for other clients to resolve a fountain-only stream.

**Stream → player/boost bridge.** `streamToEpisode(stream, value)` / `streamToPodcast(stream, profile)` map a stream onto the existing `Episode`/`Podcast` so the player, boost modal and `liveStatus` UI work unmodified: `episode.guid = stream.id`, `enclosureUrl` = the HLS `streaming` URL, `liveStatus` from status, `id`/`feedId` synthetic (`fnvHash`/0).

**Who a boost pays: `liveHosting` (`lib/nostr/live-payees.ts`), the one rule for every surface** (Chad, 2026-12-19). The NIP-53 `zap` splits of a stream count when **the host signed the event**, when **the host's proof is on it** (NIP-53 "Proof of Agreement to Participate": the 5th element of the `p` tag, the host's signature over `sha256("30311:<author>:<d>")`, so one proof holds for one broadcast of one publisher), or when **a platform in `LIVE_PLATFORMS` published it**. Otherwise the boost goes to the host. The host is the first `p` tag with the role `host`, else the event's author; on `/live/<npub>` it is the key of the link, when the event calls that key a host. Every surface reads `stream.payees`; the raw `zap` tags are on no object a surface holds (`check:livepayees` scans for that). Explicit weight `0` means the host opted that participant out, so it is dropped, **not coerced to 1**; every split at 0 is no split, and neither is a list of more than `MAX_SPLITS` (20) people: each is a payment and a read on every relay.

- **`LIVE_PLATFORMS` stays small, and a key goes on it only when the platform's own domain names it (NIP-05) and it publishes for many hosts.** A name or a website in a kind:0 proves nothing. Measured 2026-12-20 over 120 days on ten relays: 18 keys publish for another host, two put the host's proof on the event (Wavlake, and a church's own publisher), and one platform sets splits (Stream Road, each 100% to the host). The four on the list, and the four that look right and are not on it, are named with their reason in the file.
- **There is no payee behind the host.** A host with no Lightning address takes no boosts, and BOOST says *"Stream has no value block"*. The event's author is not tried: on a platform's broadcast that is the platform's key (a zap.stream event is authored by `zap.stream` itself), and the listener boosts the show. On 2026-12-20 that was 3 of the 19 fresh live streams, each of a host with no address on a small bridge.
- **A host who shares with guests from a platform that is not on the list** signs the event themselves, or the platform puts their proof on it. Until then the host gets the whole boost.

**V4V (`resolveStreamV4V`).** A `ValueBlock` of `lnaddress` recipients, from the kind:0 `lud16`/`lud06` of each of `stream.payees`. **The address comes from the relays, and the newest event wins (`readPayees`)**: each time a page or the `/live` list resolves a stream, it asks the **broad `LIVE_STREAM_RELAYS` set**, the profile outbox and the relay that the event names for that payee. For a payee whom none of the first two has, it asks the relays of the person's own list too (NIP-65). A streamer's lud16 often lives on the stream's relays. `<NostrLiveStreams>` keeps each answer by the stream's address AND its payees (`v4vKey`), because a later version of an event can name others.

- **`storage.profile` names no payee.** It is for names and pictures: the read index fills it too (`indexedLiveStreams`, the feeds, the zaps, the name search), so that a card has a name at once, and it keeps no date. `check:livepayees` scans for a read of it here.
- **`storage.payee` (`bmb:payee:<pubkey>`) keeps what a relay said, with the event's date.** An older version of a relay that is behind never replaces it, and starts its 7 days again. When no relay has the profile now, it pays for 7 days, so BOOST works in an outage. That answer has `trustworthy: false` when the relays were silent: a page asks three times before it takes it, and the list takes it and asks again at its next refreshes.
- **The whole `/live` list is one question per relay** (`newestPerAuthor`), up to 100 payees. More go out in groups of 100, because a relay sends 500 events at most and then says that this was all: a payee that was cut off would read as one with no address, and the others of the split would get that share. A payee that was not asked is not read (`UNASKED`).
- **A relay that only a show names is asked beside the others, and holds back that show alone.** Anybody can publish a show that names many slow ones, so there are 20 in one read at most, the shows on the air before the planned ones, and among them the first person of each show before the second of any, so that one show with many people does not take them all (`readShowPayees`; and 20 of the people's own lists, the first of each person before the second of anybody), and each card gets its BOOST by itself. They get a pool of their own that closes after the read (`withOneUsePool`). When only such a relay has the profile and the others are silent, the answer is not `trustworthy` and not kept; when it says that it has none, that proves nothing without the others. "No address" also needs an answer from the person's own relays, when their list names some: with all of them down, the split is closed.
- **A payee whose last known profile names no address closes the split too while no relay answers**: the person can have one since.
- **BOOST opens a moment after the page**: 1.5 s after the last payee of the group was first seen, 4 s when a relay is silent, and up to three times that for a payee who is only on the relays of their own list. **The show starts first, and `settleStream` (`lib/nostr/settle-stream.ts`) sets the payee of the player after that**, for PLAY and the title on a card, `/live/<npub>` and `/stream/<naddr>`. It is not tied to a page: a listener who closes the player leaves the page, and the show plays on in the bar, where its BOOST would else stay closed.

**A degraded kind:0 read is NOT "this host takes no boosts".** `resolveStreamV4V` returned a bare `ValueBlock | null`, so "this host publishes no Lightning address" and "no relay answered" arrived as the same `null` — and the standalone pages spent it as the first one. Measured 2026-09-11 against a live zap.stream broadcast: the host's kind:0 was on `nos.lol` and `relay.fountain.fm`, and absent from `relay.damus.io`, `relay.primal.net` and `relay.zap.stream`. Both pages already retry the kind:30311 fetch three times for exactly that reason; the V4V read went to the same relays with ONE attempt, swallowed by `.catch(() => null)`, and BOOST then rendered disabled under *"Stream has no value block"* about a show that was in fact payable. Four parts, one idea — a null must carry the reason it is null:

- **`readPayees` says for each payee whether the answer can be trusted, as `fetchProfileDetailed` does for one person (`readMaker`).** That one returns the `trustworthy` flag `fetchProfile` already computed and threw away, and `fetchProfile` now wraps it. The flag was never the expensive part; discarding it was. `readOnePayee` is the read of `readPayees` for one person who is no payee of a show: the author of a zapped note, and the signed-in person for the reply address of a boost.
- **`resolveStreamV4V` returns `StreamV4V` (`{ value, trustworthy }`)**, and `trustworthy` starts true and only ever goes false: one payee we could not read makes the whole answer unsafe to state, whatever the others said. `value` is null then too when nobody can say where that person is paid, because a block without them pays their share to the others. The `/live` list asks again for such a stream at its next refreshes, `V4V_ASKS` times in all.
- **`resolveStreamV4VRetrying` retries while the read cannot tell, gated on TRUST rather than on emptiness.** A host who genuinely publishes no address answers on the first attempt and costs nothing, which is what keeps the retry off the common path.
- **`Episode.liveValueState` (`'pending'` / `'unread'`) carries the reason to the button.** BOOST is disabled in all three cases and only the SENTENCE differs, which is the whole point: *"Stream has no value block"* over a stream we merely failed to read is a claim about somebody's money that we had not earned. `'pending'` is the state every broadcast passes through, because the first paint happens before the read starts.

**`streamToEpisode` takes the whole read rather than gaining a third positional boolean**, so a caller cannot hold the block without the reason it is null; `<NostrLiveStreams>` carries `StreamV4V` for the same reason. A boolean parameter there would be dropped by exactly the caller that most needs it — the one written next.

**Native HLS is an ATTEMPT, not a verdict — `nativeHlsFailedUrl` (`player.tsx`).** `canPlayType('application/vnd.apple.mpegurl')` answers whether the browser *implements* HLS, which on iOS is always yes; it says nothing about this playlist. Safari's own player then rejects one with `MEDIA_ERR_SRC_NOT_SUPPORTED`, and because `canPlayType` had already sent us down the native branch, hls.js was never loaded — the stream ended at *"live stream format not supported or URL unreachable"* on the platform where we had the least to say about why. **Reported from an iPhone against a zap.stream broadcast other clients played.** `onMediaError` now records the url, bumps `reloadNonce` and retries the same source through hls.js. That is a real second chance rather than a formality: Safari 17.1 ships `ManagedMediaSource`, which `Hls.isSupported()` accepts, so the MSE path desktop takes is available — it parses playlists Safari refuses, fetches over CORS, and carries the reconnect ladder. Failing even that, it names the failure (`manifestLoadError`, `manifestParsingError`, …) where the native element only ever said `4`. **Keyed by url, not a boolean**, so a new stream starts on native again while a `reloadNonce` retry of the same url stays on hls.js instead of ping-ponging; the second failure reaches the message.

**HLS video (`player.tsx`).** A single `<video>` in a **reverse portal** (`react-reverse-portal`) moves between the mini-bar thumbnail and the fullscreen art pane **without remounting** — a remount kills playback and the `hls.js` attachment. `isHlsUrl(url)` gates the video path; everything else stays on native `<audio>` (the inactive element is left srcless). `hls.js` is **dynamic-imported** on first stream play; native HLS (Safari `canPlayType`) skips it. The portal node is **created client-only** — `createHtmlPortalNode()` touches `document` and crashes Next SSR.

**Dedicated route `app/stream/[naddr]/page.tsx`.** A shared stream link is a real route, so refresh restores it. The page renders ONLY a loading / "not found" state and opens the layout's player on top — no browse header or feeds mount. Collapsing the player navigates home (`router.push('/')`); the stream keeps playing in the mini-bar. A **fast-path** skips the fetch when `current` already matches the naddr. Tapping a card calls `play(...)` instantly + `router.push('/stream/<naddr>')`; the card's PLAY button stays in the mini-bar (no nav). It also mounts a hidden `<NostrAuth>` so sign-in works there without leaving. Old `/?stream=<naddr>` links redirect here.

**Permanent per-host route `app/live/[npub]/page.tsx`.** `/stream/<naddr>` pins ONE broadcast by its dTag, and every new broadcast gets a fresh dTag — so the link a show puts in its bio dies after one episode. `/live/<npub>` resolves the host's *current* stream at click time instead. Same shell as `/stream` (placeholder-only render, opens the layout player, collapse → `router.push('/')`, hidden `<NostrAuth>`), with three differences that each exist for a reason:

- **`fetchLatestStreamByPubkey` runs THREE queries — `authors: [pubkey]`, `#p: [pubkey]`, and that `#p` again for the authors in `LIVE_PLATFORMS`** (a relay answers the second with its newest 50, and a platform's broadcast can be older than those). Platform-published streams (Shosho, zap.stream) are authored by the **platform's** key with the host in a `p` tag, so an authors-only query finds nothing for exactly the hosts most likely to hand out a share link. Host-role is checked client-side; no `#d` filter, same reasoning as `fetchLiveStreamByAddr`.
- **Several broadcasts name one host: the order is the host's own, then one with their proof, then a known platform's, then any other** (`STANDING_RANK`), and the newest start within each (Chad, 2026-12-19). The others are last and not hidden: a platform we do not know yet looks exactly like that, and a boost there goes to the host. **A live one opens ahead of a planned one whatever its place in that order**, because platforms leave planned events up (48 of 51 on 2026-12-20 had a start in the past), and one of those would keep a show that is on air off the link. Pinned by `npm run e2e:livepayees`.
- **`episode.liveHostPubkey` is what the share link is built from, never the stream id's author half** (`streamHostPubkey` — the NIP-53 `p` tag with role `host`, falling back to the event author). Building it from the address's pubkey points a platform-published stream's permanent link at the *platform*, so it would resolve to whatever that platform is streaming next.
- **Offline is a first-class state, not a 404** — name, avatar, and a "Next: <title> — starts <time>" line when the latest event is `planned`. A bio link that 404s between broadcasts reads as broken.
- **"Offline" is a CLAIM, so it needs a read that can be believed** (full-code review 2026-11-19). The two queries were `pool.querySync`, which resolves at the library's aggregate EOSE — and a failed connection fires that too, in milliseconds — so an offline phone or a relay outage read as an empty answer, and the page said the host *"isn't live right now"* while they were on air. They are `collectEventsDetailed` now, and `fetchLatestStreamByPubkey` returns `{ stream, trustworthy }`: a live stream in hand is its own proof; otherwise the absence holds only when BOTH reads are `complete`. With no believable read in three tries the page renders a third state, *"Couldn't reach the Nostr relays, so we can't tell whether they're live"*, with **↻ Try again**. A planned stream from an untrusted read still feeds the "Next:" line. Pinned by `npm run e2e:livepage` (on the old read, 5 of its checks fail).

Retries up to 3× at 800 ms, breaking early on `live`, for the cold-relay timeout `/stream` hits too. V4V enrichment lands as a second `play()` with the **same `episode.id`**, so the hls attachment isn't torn down.

**Live chat (`lib/nostr/live-chat.ts` + `components/live-chat.tsx`).** Shown in the fullscreen right pane for live streams. `subscribeLiveChat(streamId, onEvent)` owns a long-lived `SimplePool` and runs three phases: (1) `querySync` history backfill — relays trickle stored events slowly over a bare `subscribeMany`, so a reload would show only a handful; (2) one subscription per live relay for live messages; (3) a **re-sync backstop** every 12 s and on `visibilitychange`/focus, a `since`-bounded re-query, because the persistent subscription goes stale when a device backgrounds or a socket drops and the chat diverges across devices / from Fountain. **The backstop backs off** (`nextResyncDelay`, 2026-12-20): 12 s, then twice as long after each re-sync that found nothing new, up to 60 s; 12 s again when one finds a message the subscriptions missed, when an open subscription drops, and while none is open. A return to the tab or to the network re-syncs at once, ONE re-sync for the `visibilitychange` + `focus` pair. At a fixed 12 s a quiet stream page sent 84 REQs in three minutes over the six live relays and received 336 events, every one a repeat (`npm run e2e:nostrperf -- --pages=/stream/@stream --each=180`). **The back-off is safe only because a dropped subscription is opened again** (at the next re-sync, with `since`). nostr-tools never does that, so after one phone lock the poll used to be the only thing that delivered the chat, and the first version of the back-off, which left that alone, would have made every later message up to 60 s late. `subscribeLiveChat` now hands each event id to `onEvent` once, so the backfill, the subscription's `limit` and the re-syncs' 30 s of slack no longer reach the component as repeats. `npm run e2e:livechatresync` pins the cadence, the reset, the single re-sync on return, and a line pushed after every socket dropped. **`<LiveChat>` asks for its authors' profiles once per BURST, not once per render** (`PROFILE_BATCH_MS`, 250 ms): the backfill and the subscription deliver one message per socket frame and React renders between frames, so a batch per render is luck: the same room of 40 authors took 2 profile queries while repeated events kept the main thread busy, and 11 (77 REQs over seven relays) once `subscribeLiveChat` stopped passing the repeats on. The same test pins it for a room of twenty and one message that mentions 300 strangers: a query names everybody who wrote and at most 100 people who were only mentioned (`PROFILE_MENTIONS_MAX`); somebody mentioned first who then writes within the same 250 ms counts as mentioned until the next message. Together, a quiet stream page for three minutes: 129 REQs and 1,355 events before, 62 and 1,115 after.

It subscribes to **kind:[1311, 9735]** — chat messages and zap receipts tagged to the stream. `<LiveChat>` renders both through one `<ChatRow>` (zap rows add a `⚡ N sats` badge + tint), shows a total-sats-zapped line (only the receipts that `zapConfirmed` proves, see "A sum of zaps" below), resolves author/zapper/`@mention` profiles against `LIVE_STREAM_RELAYS`, renders `nostr:npub` mentions as `@names` and http links as anchors, applies the mute filter, and gates the composer on sign-in. `publishLiveChat(streamId, content, mentions?)` posts a kind:1311.

**The composer takes @mentions, and the `p` tag is the half that is invisible from the screen.** It is `<MessageInput>` — the same picker the boost modals and `<NoteCard>` use — and `publishLiveChat` runs the picked people through `mentionParts`, exactly like a reply. Four things about that are worth knowing before editing either file.

- **A body reference and a `p` tag are not the same feature.** Every client renders a `nostr:npub…` in the body as `@name`, so a chat message with the identifier and no tag looks completely correct to everybody *except the person it names*, who is never notified. Nothing on screen distinguishes the two, which is why `e2e:mentions` section 4c asserts the tag on the wire rather than trusting the render.
- **`selfSigned` is `true` here and it is a fact rather than an assumption.** `signAndPublish` reads `activeNostr()` and throws without a signer, `<LiveChat>` renders the composer only when `identity` is set, and the boost modal's chat fallback is gated on the same — so there is no site-signed kind:1311 and no unauthenticated path to the `p` tag. **A site-signed chat message would have to answer that question differently on the day it is added.**
- **The `a` root tag stays FIRST, and the `p` tags and the `client` tag are appended after it.** That tag is how every other NIP-53 client finds the message in the room at all; the rest are additive and change nothing about the shape those clients read. What any particular client does with the NIP-89 tag is its own business and is not asserted anywhere here — an ignored tag costs nothing, and this repo has been wrong twice about what a receiving tool does with something it was handed.
- **`publishLiveChat` takes an optional `relays`, defaulting to `LIVE_STREAM_RELAYS`, and no app caller passes it.** It exists so the e2e can drive the real function against the local relay — a publisher with no `relays` argument cannot be exercised without putting test events on the public set permanently. `publishBoostNoteViaSite` lacked one, and that is how 117 test notes reached the public relays (see "Test notes a script leaked"). A default rather than a required argument, so no caller can quietly publish a chat message somewhere the room is not reading.

**Text and mentions restore together after a failed send, and that is a notification rule.** `<LiveChat>`'s composer clears optimistically and puts the message back when the publish throws, but only over an untouched box — and it restores `mentions` in the same branch or not at all. A mention whose `@name` is absent from the body is APPENDED as a trailing `nostr:npub…` and still gets its `p` tag, so carrying the old picks onto a message the sender has since retyped would ring the phones of people that message never names. The live draft is mirrored in a ref because the `draft` inside the catch is the value from the render the send began in — always the text just cleared — and a functional `setDraft` can see the current value but cannot decide for `mentions` at the same time.

**Boosting a live stream is an ordinary boost payment, never a zap** (keysend or LNURL with Podcasting 2.0 metadata, since 2026-09-25), plus a kind:1311 chat line when the user shares under their own key — see Boost flow invariant 0 in [`../CLAUDE.md`](../CLAUDE.md). Interop is the shared NIP-53 standard, not per-platform code; the only variable is relay coverage.


## Episode discussion (`podcast:socialInteract`, Nostr)

Episodes (and RSS live items) can carry `<podcast:socialInteract protocol="nostr" uri="nostr:nevent1…|note1…">` pointing at a publisher-designated root note. `lib/pi.ts` parses them into `Episode.socialInteract: SocialInteract[]` (sorted by `priority`), normalizing spec `nostr:<bech32>` and non-standard `https://njump.me/<bech32>` URIs via `extractNostrUri`. PI's `/episodes/byfeedid` doesn't expose the tag, so `/api/feed` picks it up from the shared RSS pass. Only `protocol="nostr"` is kept.

**Fetch + render.** `fetchSocialInteractThread(uri, opts)` (`lib/nostr/discover.ts`) decodes the note1/nevent1, unions `DEFAULT_RELAYS` with up to 4 nevent hints, fetches the root, and BFS-assembles the reply tree via the same `assembleNotes` as the feed. **Contract:** returns `[]` for an undecodable URI or a root no relay carries; **throws** when the relay query itself fails — so the UI can tell a transient outage (offer retry) from genuine emptiness. **The note the feed names stands at the top whatever its own tags say** (`splitTopLevel`'s `anchorId`, `lib/nostr/thread-tags.ts`, pinned by `check:replytags` and `e2e:paidnotes`): a feed may name a note that is itself a reply, or a zap receipt, which names the note it paid in an `e` tag. Until 2026-12-24 such an anchor was sorted under "replies", had no parent in hand, and the whole thread was dropped: "no comments yet" over a full thread, and "this episode's thread root isn't on relays yet" for a signed-in reader. `components/episode-social-thread.tsx` is the self-contained surface, shared by the discussion view and the fullscreen player: status union `loading | ready | error`, skeleton, retry, a reply count excluding the root anchor, and a sign-in-gated composer.

**Comment composer.** A signed-in user replies to the root via `publishReply({ parent: notes[0].rawEvent })` (`lib/nostr/interactions.ts`) — a real reply, so it interoperates with other PC2.0 clients. Insert is **optimistic**: `signAndPublish` returns the signed `event` on `PublishedNote`, and `noteFromEvent` builds a `DiscoveredNote` appended under the root's `replies`. Optimistic rather than refetch because the publish relays may not overlap the query relays; a `pendingOptimistic` ref re-merges the comment if a wholesale revalidation lands during the reply-stream window.

**Faster first paint.** `fetchSocialInteractThread` fires an `onRoot(root)` callback the moment the root resolves (built from the cached profile, no extra network), so the anchor + composer appear in ~1 s while replies stream in — the component used to await root + up to 6 sequential 8 s BFS levels + profile/quote resolution before painting anything. Repeat visits paint instantly from `storage.socialThread` (per-URI, no TTL, stale-while-revalidate, mirroring `storage.feedNotes`); an error after a cache/root paint keeps what's shown and flips a quiet "couldn't refresh" hint instead of wiping it.

**Full-page discussion view (not inline, not a modal).** The `· 💬 discussion` button in the `EpisodeList` info row calls `openDiscussion(e)`; `components/home-page.tsx` renders `<DiscussionView>` *ahead of* the detail/browse branches — one of four state-driven page-level views (browse, `<EpisodeDetailView>`, detail, discussion) with a `← back to episodes` button. `discussionEpisode` lives in the store and `selectPodcast` clears it, so a thread can't outlive its show. Earlier iterations (inline in the expanded panel, then a scroll-to-thread shortcut) were dropped because a long thread ballooned the episode row and broke list scanning. The fullscreen player keeps its own inline `<EpisodeSocialThread>` — its scroll container absorbs the height.

**Inline images in notes.** `NoteCard` pulls image URLs (`jpg/jpeg/png/gif/webp/avif/bmp`, optional query string) out of the body via `extractImages` and renders `<img>` thumbnails (clickable, lazy, `max-h-80`) instead of raw links — every note surface, not just the thread. Detection is extension-based, so URLs without one (some `i.nostr.build/<hash>`) aren't caught; that would need NIP-92 `imeta` parsing. Uses `<img>`, not `next/image` (arbitrary hosts), like `PodcastCover`.

## Unfurling the episode a note links (`<NoteEpisodeCard>`)

A note that links a Fountain episode used to render as a 16px thumbnail beside
one truncating line of 11px grey text, with the raw URL repeated underneath in
magenta. **Every fact was already on screen.** The report that started this work
read as "show info for fountain links", and the first instinct — fetch the
Fountain page and scrape it — was wrong: the note already carries both guids,
`discover.ts` already parses them, `useNoteMeta` already resolves them, and the
card already drew them. It was a presentation problem wearing a data problem's
clothes. Check what is already on the event before building a fetcher.

**The note names its own link.** NIP-73 puts a URL hint in the THIRD slot of an
`i` tag — `["i", "podcast:item:guid:<guid>", "https://fountain.fm/episode/<id>"]`
— so `episodeLinkInNote` (`lib/util.ts`, pinned by `check:notelink`) asks the
note which of its URLs names the episode rather than pattern-matching a host.
Measured over 604 real podcast-tagged kind:1s on 2026-08-29: 353 carry a hint,
291 of those have it in the body. `DiscoveredNote` does not keep that third slot,
so the card reads `note.rawEvent.tags`.

**A hint is a CANDIDATE, not the answer — every tier ends at the host
allowlist.** The `i` tag and the body are written by the same author, so "the
note pointed at this" is worth nothing when the author is hostile: they satisfy
it by writing both halves. Without the allowlist an attacker publishes a kind:1
carrying a real show's `podcast:guid:` and `podcast:item:guid:`, an `i` tag
whose third slot is their own URL, and that URL in the body — and the card
unfurls under the genuine show's artwork and title, with ♡ beside a link of
their choosing. **The upgrade is what makes it worth doing**: `removeUrl` takes
the raw URL out of the body, so what a reader would have seen as a full magenta
link becomes a small `host ↗` footnote under real artwork. The cost is coverage
— a hint on an unrecognised host now leaves the note rendering as it did before
the feature existed, which is nobody's regression.

**That strip is also why the card OWES the reader a route to the link, and why
the meta line is not gated on the item.** The body no longer holds the URL, so
`host ↗` is the only surviving trace of a link the author chose to write. It may
be DEMOTED — it is an 11px footnote on the date line rather than a button,
because another app should not be drawn the same size as our own control — but
removing it edits somebody else's note. The show-only variant below is the card
that needs it most: it exists precisely because PI could not name the item, so
the author's own page is the only place the reader can still go.

**Requiring the hint to appear in the BODY is still doing real work, but it was
never the safety property.** A hint is very often the RSS FEED URL rather than a
web page — `ableandthewolf.com/static/media/feed.xml`,
`serve.podhome.fm/rss/<uuid>`, `feeds.fountain.fm/<id>` were all in that sample.
Correct NIP-73, useless as a link: unfurling one puts a card over a raw XML
document. The reasoning used to be that a note does not link its own feed XML in
its text, so membership excluded them for free — but `check:notelink` carries a
real Helipad boost note that does exactly that, and the vector asserted the feed
URL as the answer for the life of the feature. The allowlist excludes them by
construction instead of by luck.

**`feeds.fountain.fm` is why the host test is a SET, never a suffix test.**
79 of those 604 notes carried a Fountain page URL that no hint named, so a
hint-only rule would silently drop them — hence tier two, an explicit host set
plus a path allowlist. Every loose spelling accepts the feed subdomain:
`includes('fountain.fm')`, `hostname.endsWith('fountain.fm')` and
`/fountain\.fm/` all say yes to a raw RSS document, and the last two also say
yes to `fountain.fm.example.com`, which lets anyone put a card of their choosing
under someone else's note. Tier two refuses ambiguity outright: two different
episode URLs in one body means the note is not about one of them.

**Music is not an edge case.** Fountain spells episode and show as `/track/` and
`/album/`, and `/artist/` is the `podcast:publisher:guid:` target — which is
neither the item nor its show and must never be the answer. Note that
`'podcast:publisher:guid:x'.startsWith('podcast:guid:')` is false, which is why
that prefix test is written against the whole string.

**Not every tagged note is unfurled, and that is a deliberate ceiling.** 171 of
243 cards on the live global feed carry NIP-73 podcast tags; unfurling all of
them turns the feed into a wall of artwork and pushes each author's own sentence
below the fold. The link in the body is the author pointing at something.
Everything else keeps the one-line label — which is suppressed when the card
shows, because it states the same two facts with the same two click targets.

**The ceiling is on artwork, not on the controls.** A note under the label that
names a resolved episode carries the same `♡ FAVORITE` and `＋ QUEUE` as a card,
from one component (`<NoteEpisodeControls>`). Reported as "the home feed doesn't
always show a favorite or queue button". Measured on the signed-out feed on
2026-11-05, 94 podcast notes, 40 with no controls:

| Notes | Why | Now |
| --- | --- | --- |
| 12 | Episode resolved, no app link and not our note: a bot's announcement, a tagged comment | Controls under the label |
| 5 | A track boost, tagging two items on two shows | `noteOwnItemGuid` names the first pair, the host episode |
| 10 | A live item Podcast Index does not hold | Unchanged. See below |
| 6 | The item is in neither Podcast Index nor the RSS | Unchanged. There is no episode to name |
| 5 | The note tags a show and no item | Unchanged. See the show heart rule below |
| 2 | The show is not in Podcast Index | Unchanged. No label either |

**Two items on ONE show stay unanswered, and that is not caution.** MSP 2.0 and
Boostr_Bot also write `[episode, album, track]`, where the one show is the track's
album and the episode's own show is not tagged. Pairing the first item with that
show asks PI about a pair that does not exist. The `[show, item, show, item]`
shape is the one to trust: four clients write it, and on 2026-11-05 the first pair
resolved to the host episode in 14 of 15 lookups.

**No RSS fallback for an item PI does not hold, and the table is why.** Every miss
the feed could answer was a `<podcast:liveItem>`, and `enqueueEpisode` refuses a
broadcast. So a fallback would download a whole `/api/feed` per show for a heart
on a live item, and that item leaves the feed when the broadcast ends, which turns
the favorite into a row that never resolves.

**A miss must stay a miss.** PI can answer a pair it does not hold with 200 and an
empty `episode`. `getEpisodeByGuid` tested `data.episode`, which is truthy, so the
route answered with a record holding no guid and the browser kept it in
`bmb:epmeta` for seven days. An episode released that morning kept no controls for
a week after PI crawled it. The route now answers 404, and `storage.episodeMeta`
reads a stored record with no guid as absent, so the bad ones already on devices
heal on the next load. `npm run e2e:feedbuttons` pins all of this.

**The card's second art rung is the SHOW's art, whichever field holds it.**
`<PodcastCover>` steps only through the URLs it is handed, and the card hands it
the item's own art first. `buildPodcast` drops `artwork` whenever it equals
`image`, which most feeds do, so `artwork={podcast.artwork}` alone left an episode
with art of its own NO show art behind it. Homegrown Hits 157 showed it on
2026-11-07: the feed names `episode-157.gif`, the show's server answers 404, and
the card drew the initial tile while the show's cover loads everywhere else. A
track boost reaches this more often now, because `noteOwnItemGuid` sends it to
the episode rather than the show. The rung is `podcast.artwork || podcast.image`.
The e2e answers that file with a 404 itself, through Fetch interception and NOT
`Network.setBlockedURLs`: a block fails with no round trip, and an instant failure
can land between `<PodcastCover>`'s ladder reset and its remount, which leaves a
broken image with no error left to fire. That race is older than this card, and a
404 from a server does not hit it.

**The card is gated on the SHOW resolving, never on the ITEM — a presentation
decision must not be decided by Podcast Index's coverage.** It was gated on both
for two releases (`podcast && episode?.guid ? episodeLink : null`), and that read
as the feature working intermittently: one note unfurled, the note under it kept
three lines of magenta URL, and nothing on either card said why. PI missing an
item is ordinary, not exotic — it answers "not found" for a
`<podcast:liveItem>` and for anything it has not crawled, and `episodeRefOf`
never asks at all when a note tags several `podcast:item:guid:` on one show (a
boost-all across an album's tracks, which is deliberate: that note is not about
one episode). None of that is visible to the reader or to the author, so the
same link on the same feature gave opposite results for reasons neither could
act on.

**With no item record the card names the SHOW, and it does not invent an
episode.** Show art, the show's author over the show's title, no date, no
duration, no heart, and the same `host ↗` chip — the exact page the author
linked. That is the pair of facts the one-line label already stated, minus the
wall of magenta the component exists to remove. The author line is text, never a
button: an author is not a destination this app can open. `<FavEpisodeHeart>` is
dropped rather than swapped for a show heart — a show favorite is a different
subject, and the alternative is the "which target did I just favorite" trap that
`nameTarget` exists for. `podcast` stays a hard gate: with neither half resolved
there is no art and no title, so there is no card to draw.

**The card carries ONE control, and no playing or spending one.** It shipped
with PLAY, OPEN, ♡ and BOOST; at 390px those four wrapped into a ragged
2 / 2 / 1 block with the host link stranded on a line of its own. PLAY and BOOST
went first — OPEN reached an episode page carrying a full-size copy of both — and
OPEN followed, because the headline beside it is a button with the same handler.
The card body is now the tap target, the headline stays a real `<button>` so a
keyboard reaches it, and the action row holds the heart alone. It is dropped
whole rather than emptied when there is no item, since `<FavEpisodeHeart>`
returns null without both guids and a padded empty box reads as a control that
failed to draw.

If a playing or spending control comes back it needs its own fetch. `useNoteMeta`
resolves PI's *indexed* record, which carries no value block — only `/api/feed`
applies `e.value ?? podcast.value`. Opening the boost modal with the indexed
record gives a BOOST button with no recipients: a payment surface that cannot
pay, reading as our bug and really a missing fetch. The removed version went
through `loadEpisodeFromFeed` first and kept both controls DISABLED until it
answered. The heart is exempt and always was — a favorite is two guids and a
label, all of which PI already answered with, so it must not wait on a feed
download.

**The show name and the episode title are two destinations, not one.** Collapsing
them onto a single handler deletes the only route to the show from a note about
its episode — which is now also why the show name and the outbound link both call
`stopPropagation`: the area around them navigates to the episode. The show line also failed WCAG 2.5.8 at **97.5 × 15px** — at
`text-[10px]` the line box is 15px, so the control looked finished and was 9px
short. Measure under CDP device emulation; `--window-size` lays out at desktop
width and crops.


## The quiet record of a streamed payment (kind:3369)

Design: [`docs/value-playback.md`](value-playback.md). The form is PC20-Nostr's
`nip-value-playback-events.md`, which other apps read, so a change is a PR there first. What belongs
here is how it sits beside the boost note.

`quietRecord()` (`lib/nostr/quiet-record.ts`) has the boost note's layout: one NIP-73 identifier in
each `i` tag, this site's page at position 2, one `k` for each kind, an `r` tag, and the note's
sentence as `alt` (`streamSentence`, which shares its end with `boostSentence`). So one `#i` filter
finds notes and records together. Three differences, each on purpose:

- **The FIRST pair is what was PAID, and what follows is where it was heard.** A note names the show
  and the episode first and a song's pair after them. A reader that sums must take the first pair of
  a record only.
- **No `p` tag, ever** (Chad, 2026-12-30: *"I don't want these pinging the artist"*). Also no `t`, no
  `q`, no picture and no message: readers find boost notes by those.
- **`amount` is what settled**, and `alt` says it in whole sats, rounded down. A note says what the
  person chose. `action`, `start`, `end`, `position`, `session`, `app` and `name` have no
  counterpart in a note.

**No `assertPublished`.** A record that no relay took waits on the device with its signature, and
the same event is sent later (`sent`, `lib/nostr/quiet-record-run.ts`). The count of relays that took
it is logged, so "why are there no records?" stays answerable.

## Episode likes (NIP-25 kind:17)

The 👍 tile on the episode page and in the fullscreen player's ⋯ menu.
`lib/nostr/like-tally.ts` holds the rules (import-free, pinned by
`check:likes`), `lib/nostr/likes.ts` the read and the two publishers,
`lib/use-episode-likes.ts` the one store both tiles share, and
`components/episode-like-button.tsx` the tile.

**Fountain's shape IS the format, because nobody else writes it.** NIP-25 says
a reaction to something that is not a Nostr event MUST be kind:17 with NIP-73
`k` + `i` tags. Measured 2026-10-02 on the four `DEFAULT_RELAYS`: 508 podcast
kind:17s, every one Fountain's, every one content `+` and the same four tags —
`k podcast:item:guid`, `i podcast:item:guid:<guid> <hint>`, `k podcast:guid`,
`i podcast:guid:<guid> <hint>`. None was a like of a show alone. `likeTags`
reproduces that byte for byte (`check:likes` asserts it against the event Chad
pasted), plus `client`. The hints are `siteLandingUrl` — `BRAND.origin`, never
`window.location`, which is `localhost` on a dev server and would go into a
signed event. It encodes BOTH guids, because a feed guid is a feed-supplied
string however often it is a UUID, and a `&` or `#` in it breaks a link no one
can edit; for a UUID the encoding is the identity. A boost note's track hints
call it too, so the two can no longer encode differently. The `podcast:guid` is the item's PARENT feed, by
`<FavEpisodeHeart>`'s rule: a playlist that lists a track is not its show.

**Count people, not events.** Fountain publishes each like TWICE, about two
seconds apart — one episode held 62 kind:17s from 49 people. The number is the
distinct pubkeys with a standing `+` or `''`. A `-` is a dislike and an emoji a
reaction; neither counts.

**Where they are.** relay.fountain.fm held 62 events for that episode where
damus, primal and nos.lol held one between them, so the COUNT reads
`DEFAULT_RELAYS` and nothing wider. It returned exactly 500 to `limit: 2000`,
which is why `LIKE_READ_LIMIT` is 500 and a read that fills it prints `500+`.

**The viewer's own likes are a second read, in parallel, and it can look
wider.** Two things put the viewer's like where the count does not see it. The
count stops at 500, and their like may be the 501st. And they PUBLISH to
`resolvePublishRelays`, which normally holds every default but loses one under
a `bmb:relays` override or the 20-relay cap — then an unlike lands only where
the count never looks, and the like turns itself back on at the next load.
`viewerLikeRelays` (pinned by `check:likes`) reads the defaults plus, ONLY in
that case, the publish relays the count does not ask; every relay a read asks
is one it waits for, so the common case asks nothing new. It used to run only
after a capped count, in series — two full windows on the episodes that most
need it — and never for an override. A failed viewer read never takes the count
down with it. **The store keys freshness by viewer too**: a read made signed
out never looked for anybody's like, so a sign-in within the minute reads again,
and until it lands the tile has no tally and stays disabled. Partial acceptance
(the defaults refused, only a write relay took the like) is still a cost: the
read does not ask the write relays when the publish set holds every default.

**An unlike is a NIP-09 kind:5, and it carries the item `i` tag.** The read is
ONE filter, `{kinds: [17, 5], '#i': [item]}`. A bare deletion (`e` + `k` only)
never matches it, so on a relay that keeps deleted events the like reads back
on the next load and the tile turns itself on again. The one real kind:17
deletion on the default relays already carries `e`, `k:17` and `i` (another
app's "vote retracted"), so this follows a convention rather than inventing
one. The cost, stated: a deletion another app writes WITHOUT the `i` tag is
invisible to this read. None exists today — **Fountain never deletes a like**,
so whether Fountain's own app honors ours is not ours to decide.

**A deletion counts only from the like's own author.** A relay that honors
NIP-09 checks that; one that does not hands every reader every kind:5, and a
tally that honors them blindly lets anyone un-like anyone. `check:likes`
replays that wrong version (`anyDeleter`) as well as `naive()`.

**A like filed under ANOTHER show is not the viewer's to take back.** The read
is filed under the item guid alone, and item guids are not unique across feeds
(`1`, `ep-1`), so the viewer's like of guid `1` on show B arrives in show A's
read. Offered as theirs, it lit A's tile for a show they never liked, and an
unlike on A deleted their like of B. `tallyLikes` takes the parent `feedGuid`
and leaves a like whose `podcast:guid:` tags name only OTHER feeds out of
`viewerLikeIds`; a like naming no show at all stays in, because nothing says it
is another show's. The COUNT is not narrowed — it is filed the way Fountain
files it. Pinned by `check:likes`.

**The tile never prints a zero.** A count is a claim, and a read that has not
answered, or answered from fewer relays than it asked, says nothing about zero.
No likes and no answer both read plain LIKE. Muted pubkeys are counted: the
tile shows a number, never a person, so there is nothing of theirs to hide.

**And a number from a partial read prints `N+`, never `N`.** `fetchEpisodeLikes`
reports `complete` only when every relay it ASKED connected and answered —
stricter than `collectEventsDetailed`'s own `complete`, which drops a relay that
never connected from the denominator. That is right for "is this empty set
real" and wrong for this count, whose data sits on ONE relay: with
relay.fountain.fm unreachable, the other three answered, the read called itself
complete, and an episode 49 people liked read as an exact 1. `N+` is true of an
exact N too, so the `+` cannot overstate.

**Signed in, the tile is disabled until the first read lands.** Until then a
press cannot know whether it is a like or an unlike: a viewer who had already
liked published a second like, the store kept the read `loading`, the tile did
not move, and the next tap published a third.

**The store must read again when its entry goes, and must never invent one.**
`createBoundedCache` drops an entry at its 30-minute horizon inside `get` —
which is `getSnapshot` — and the episode page renders on every playback tick, so
half an hour into a long episode the entry vanished under a mounted tile. The
effect depended only on `[itemGuid, viewer]`, so nothing read again: the tile
forgot the viewer's like, their next press published a second one, and
`addMine`, finding no entry, built `{ read: [], loading: false }` and showed
"1". The effect now also depends on the entry being missing, and `addMine` with
no entry puts a `loading` one and starts a read; `load` treats a `loading` entry
with nothing in flight as owed a read, however young.

**The like is asserted.** `publishEpisodeLike` and `publishEpisodeUnlike` go
through `assertPublished`, because the store records the returned event as the
viewer's like (`mine`, kept apart from the read so a read that started before
the press cannot take it back off the tile). A refusal leaves the tile as it
was, red, and never a silent no-op. **The failure is keyed to what the press
was about** (`${itemGuid}:${liked}`): the ⋯ menu stays
open across a track change, and a later read can turn a like whose ack timed
out into a standing one, so a bare error string left RETRY over a press that
had become an unlike, or a like of the next track.

**The reason is TEXT under the tile, not a `title`** — a phone shows no
`title`, so a phone user saw a red RETRY and nothing else, and a signer that
said no, a signer that never answered, and relays that took nothing each need
something different from them. `likeFailureText` words the three; the line is a
`role="alert"` sibling of the button, `col-span-full order-last`, so in either
tile grid it takes its own row at the end instead of resizing a tile — the
`<DownloadButton>` rule, written under the control.

**A signer that never answers is said, and can be walked away from.** A NIP-07
extension that goes away does not reject, it HANGS (the same iOS Safari fault
`withDecryptTimeout` caps for decrypts), and the tile sat dimmed and disabled
until a reload. After `SIGNER_WAIT_MS` (5 s) it reads WAITING and is pressable
again; that press fires the `AbortSignal` the like passes to `signAndPublish`,
which rejects with `SignStoppedError` and DROPS a signature that arrives later —
nothing is published. **Not a timeout, on purpose:** a remote signer waiting on
a tap on another device is slow, not dead, and one that answered late used to
publish correctly; only the listener can tell which, so nothing fires on its
own. The signal gates the signature only — once the publish has begun it
changes nothing, so a press that comes too late is a no-op, never a false
"nothing was published". It is opt-in: every other caller of `signAndPublish`
waits as it always did.

**WAITING ends when the SIGNER answers, and the publish ends on the FIRST relay
that accepts.** Reported from an iPhone with Clave on full approval: every like
took a few seconds and showed WAITING. The timer ran across the signature AND
`publishSignedEvent`'s `Promise.allSettled` over the whole publish set — up to
20 relays, each with nostr-tools' 4.4 s publish timeout — so the slowest relay
set the pace and the label blamed the signer for it. `signAndPublish` now takes
`onSigned`, which the tile uses to clear the timer, and the like path passes
`settle: 'first'` (`likePublishOpts`), which resolves on the first acceptance
while the other publishes finish on the shared pool. One acceptance is all
`assertPublished` asks, and the store records only `note.event`, so nothing
reads the partial `acceptedRelays`. **Opt-in, not the default**: a caller that
reports where an event landed, or builds an `nevent` hint list from it, still
waits for every relay.

**Not done, deliberately.** The read index (`services/nostr-index`) does not
store kind:17, so the count is relay-only; adding it is a Railway deploy of its
own. No count on list rows (one `#i` per row), and no list of who liked.

## Nostr publish shape

`publishBoostNote()` in `lib/nostr/boost-notes.ts` builds a kind:1 with:

- NIP-73 `i`/`k` pairs for `podcast:guid:<feed-guid>` and (per-episode) `podcast:item:guid:<item-guid>`.
- **A playlist ROW tags its OWN feed first** (`itemFeedGuid`, `lib/util.ts`): `podcast:guid:<the row's feed>`, then the item, then the pair of a song a split paid inside it, if any, then `podcast:guid:<the playlist>` LAST with no second `k` — the shared format's rule 15, which keeps each item guid right after its own feed's. Readers take a note's first `podcast:guid:` as the item's show, so the playlist's guid paired with an item from another feed named a feed the item is not in — rev.hodl's note `b1d67bdd…` (2026-11-16) unfurled as the playlist alone, with no track. The playlist tag stays so the playlist's own page still lists the note; the boostagram's `remote_feed_guid` and the summary receipt already named the row's own feed. Narrow, like `queueShowFor`: both guids must be present and differ — **except a `*L` container with no guid**, which has no items of its own, so its row's guid stands alone. That case is ordinary: the ITDV playlist opened by its `…/main/docs/…` URL is not the URL Podcast Index holds (`…/refs/heads/main/docs/…`), so `/api/playlist` answers a guidless preview, and the narrow rule tagged no feed, asked for no artist, and printed the playlist's author (the curator) as the song's. The playlist tag is then omitted, since its guid is unknown. The same test keeps the playlist's cover out of the banner art.
- **The TRACK the boost paid, when it paid one** (`PublishArgs.track`): a boost pressed inside a `<podcast:valueTimeSplit>` window, or on a live show whose on-air Split Kit block is a song, adds the track's `podcast:guid:` and `podcast:item:guid:` `i` tags right after the episode pair, and makes the song the WHAT of the note's sentence: `to <title> by <artist> from <episode> of <show>`. `boostNoteTrack` (`lib/util.ts`, pinned by `check:vts`) decides it, and every rule there is a claim the note must not make:
  - **Only when a TRACK leg settled** (`ok && sats > 0` on the legs that paid the track's block). A boost whose track leg failed while the show's remainder went through would otherwise name an artist who got nothing, in a note nobody can edit.
  - **No extra `k` tag.** `k` names the identifier's KIND, and both kinds are already declared by the show/episode pairs.
  - **A guid the note already tags is not repeated** — a `musicL` playlist row already IS the track. **An over-long guid is dropped, never truncated**: a truncated guid names a different item.
  - **Title and artist are feed text: flattened to one line and capped at 120 characters each.** A newline in a title would otherwise forge a second line of a note the SITE may sign.
  - **A real note always fits the site-sign route, and past every real maximum the body gives way part by part — never the note.** `/api/nostr/site-sign` refuses the whole template past 4800 characters of body or 4096 of tag text. 4800 sits just above the largest REAL note, about 4,234 characters with every part at its maximum, and BOOST ALL's at about 4,280 (`e2e:mentions` measures both and fails if the limit drifts 1,000 above the first): the modal's 250-character message with four typed mentions inline, 120 characters a name, a song inside an episode, eight mentions, the track's page as the one link at its longest (a 64-character feed guid and a 128-character item guid, `notePageLine`, since 2026-12-01; about 4,025 while the line was the site's host), banner titles within 120 (the banner draws 47), and the summary receipt with three long relay hints. It was 5500 until 2026-11-22, while the body still printed two links of up to 512 characters each and the largest note measured about 5,030. The hints are relays the user writes to, so they have no maximum; three like `wss://filter.nostr.wine/<npub>?broadcast=true` add ~390. `noteLink` leaves a link over 512 out of the `r` tag and every `i` hint — never cut, simply left out. **An `i` tag whose IDENTIFIER is over 512 is left out whole, with its `k`** (`noteITag`): an item guid is feed-chosen, often a URL, and has no maximum, and until 2026-11-26 one past 512 made the route refuse the whole note, on both paths. `e2e:mentions` runs every template it builds through the route's own `validateBoostTemplate`, not a copy of its numbers. BOOST ALL lists at most `BOOST_ALL_LISTED_MAX` (20) tracks by name, then `• and K more`; its sentence keeps the full count. It was 2000 until 2026-11-17, and a real note measured 2032 there — refused, RETRY NOTE with it. The limit still bounds the free text a stranger can have the site sign (`docs/security.md`), so it is not raised further. Past every real maximum the body gives way in `SHEDS` order: the Heard-on lines, the banner line (its `imeta` goes with it), then the song, then the "by <artist>", then the receipt's `nostr:nevent` line — its `q` tag stays. One body still has no maximum: a message that repeats one @mention dozens of times, since each becomes a 69-character `nostr:npub`; the route refuses that one. The track's hints, then its tags, give way when the tags would pass 4096 (`SITE_SIGN_*` in `boost-notes.ts`, kept beside the route's numbers).
  - **The live source is the SAME snapshot the boostagram's `remote_*` came from** (`liveTargetSnapshot()`, read once in `go()`), so the note and the boostagram name one song. A block the played-tracks list would not keep — the show's own default block, a host segment with no item — is not named (`isNotPlayed`, `lib/live-played.ts`).
  - **The artist is display text**, from `/api/remote-item` (`fetchRemoteItemParent`, shared with the played list) or the played list's own row. It is asked for while the wallet pays and waited for at most 2 s (`NOTE_ARTIST_WAIT_MS`); a miss drops only the "by <artist>" words. A playlist row's artist is looked up the same way (`PublishArgs.itemArtist`).
  - `contentOverride` (Boost-all) never gets the song — its summary names every track itself.
- **A song played from a PLAYLIST: the sentence names the playlist as where it was found, and every link and hint names the song's OWN album** (Chad's spec `docs/superpowers/specs/2026-11-12-community-playlists-design.md`, "Boost notes from a playlist song", merged with the shared format on 2026-11-17). `noteContext` in `boost-notes.ts` runs `playlistBoostContext` (`lib/util.ts`, pinned by `check:community`) once per note: `container` is the playlist when it is a list medium and the song names another feed (guid-less RSS previews included), and `show` is the song's own feed (`ownShowOf`, an allowlist that carries none of the playlist's facts). Every rule follows from the container rule in CLAUDE.md:
  - **The words follow the shared format**: `boostSentence` gets the playlist as `show`, so a track on a playlist reads `to <track> by <artist> from <playlist>` (rule 3). The tags follow it too: the song's own `podcast:guid:` first (`itemFeedGuid`), then its `podcast:item:guid:`, then any track a split paid, then the playlist's `podcast:guid:` LAST with no `k` (rule 15). What reads which: `fetchPodcastNotes` (the playlist page's discussion, `<PodcastNostrFeed>`) asks `#i` for the playlist's guid and, for a playlist, nothing else, so without that last tag the note left that page; `fetchEpisodeNotes` asks the song's `podcast:item:guid:`; `nip73GuidsFromTags` (`discover.ts`) takes the FIRST `podcast:guid:` as the note's show; `inheritPodcastTags` (`interactions.ts`) copies every `podcast:` `i`/`k` onto a reply, so a reply is found on both pages too.
  - **`show` wherever the note LINKS**: the deep link in its `r` tag, and the item's `i` hint — the album and the song, never the playlist's page with the song in it. The banner keeps the sentence's words (its small line is `from <playlist>`), and its art never takes the playlist's cover (`boostArtUrls`).
  - **`🎧 Heard on <playlist> by nostr:<maker npub>`, ONE line and no link**, a block of its own under the sentence (one blank line between, the shared format's block rule) and before the site's host line (`heardOnLines`). The playlist's link left the body on 2026-11-19 (Chad, on a beta note): a playlist page has no title of its own, so a client unfurled it to the site's general card. Its `i` tag still carries that link as its hint, and `check:notelink` still reads an older note that printed it. For ANY playlist container — ChadF's, the seven community feeds, BMB-hosted ones; no npub drops ` by …`. It names the playlist a second time ON PURPOSE: the spec asked for the line before the sentence named the playlist, and Chad decides its wording on beta. The maker is the playlist's first npub. `noteNpubs` (unchanged) `p`-tags it through `podcast` only while its cap of 4 leaves room after the episode's own npubs; the Heard-on line names the maker either way, and the trailing mention run (`withMentionRun`, `check:mentions`) does not print an npub the body already names. The playlist tag's hint is on `COMMUNITY_FEED_ORIGIN` for a playlist BMB hosts and on the note brand's origin for any other. It never becomes the unfurl: `episodeLinkInNote` takes only a podcast app's URL (`check:notelink` vector).
  - **Boost All's `contentOverride` gets the Heard-on lines under its summary**; its summary's `from` is `podcast.title`, by the same rule as the sentence.
  - **The Heard-on lines give way FIRST** when a body would pass the site-sign cap (`SHEDS`): the sentence already names the playlist and its `i` tag records it. Then the banner, the song, the `by`, the receipt line, as above.
- **A song from a playlist BMB HOSTS ON THE PRODUCTION BUDDY ORIGIN is shared in Buddy's words, on either deploy** (spec decision 17). Both modals compute `noteBrand = noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN)` (`lib/brand.ts`, pinned on both deploys by `check:brand`): Buddy only when the playlist is hosted AND `COMMUNITY_FEED_ORIGIN === BRANDS.buddy.origin`. **A test store's playlist (a feed origin set to a test site) keeps the deploy's own words**: under Buddy's words an Anonymous note went to Buddy's PRODUCTION site-sign, signed by Buddy's real key, beside a Heard-on link to the test site (final review C1). The same one call is the note builder's default, the site route choice and the summary receipt's brand, which is a REQUIRED argument of `mintSummaryReceipt` so it cannot fall back to a second decision. They pass `brand` and `senderName: resolveSenderName(name, anonymous, noteBrand)` to the publish call ONLY; the boostagram keeps `resolveSenderName(name, anonymous)` and `app_name: BRAND.wireName`, because an artist's aggregator reads them to say which site paid (`check:brand` scans both modals for that). What `PublishArgs.brand` changes: the deep links and `i` hints, the banner origin (`/api/og/boost.png` on Buddy), the sentence's sender default (`boostmebuddy.com user`), **the sentence's `via <app>` and the `client` tag — one expression, `noteAppName`: the note brand's `wireName` when it is not this deploy's, else the boostagram's `app_name`.** That is the one place a note leaves the shared format's rule 7 (`via` = the boostagram's `app_name`): a Buddy-signed kind:1 that said `via BoostMeBitch` would carry the other brand's word forever. On the site path it changes the signer: `publishBoostNoteViaSite` asks `${brand.origin}` for BOTH the stamp (`/api/nostr/site-stamp`) and the signature (`/api/nostr/site-sign`), so Buddy's key signs, Buddy's address sells the stamp, and this deploy never holds the key. `mintSummaryReceipt({ …, brand })` asks the same deploy's `/api/nostr/zap-receipt-sign` and names its key. It quotes ANOTHER brand's answer only when that brand's pinned key signed it, so a note and the receipt it quotes always come from ONE deploy; this deploy's own answer needs no such test, because the stamp route's receipt check refuses a receipt its key did not sign. The receipt's NIP-73 URL hints are in the note's brand too (`receiptRefUrls`). `PublishArgs.brand` may be omitted; the builder then makes the same `noteBrandFor` decision itself. `<ShareNostrPicker brand>` names the account that will post.
  - **All three cross-origin calls need Buddy to answer with CORS** (`lib/cross-brand-cors.ts`, allows `www.`, `beta.` and `alpha.boostmebitch.com`; on `site-sign`, `site-stamp` and `zap-receipt-sign`). When Buddy cannot be reached, the stamp ladder signs the note with a one-time key and says so, like any other stamp failure — **never with this deploy's key**, which would sign Buddy's words with the other brand's. Beta leaves `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN` unset (`docs/ops.md`), so its playlists are on the Buddy origin and its notes for them ask Buddy's production routes too; `e2e:communitynote --test-origin` pins the test-origin case.
- **ONE link in the body, with no scheme: since 2026-12-01 the page of the track or episode the boost paid — `www.boostmebitch.com/?album=<feed guid>&episode=<item guid>` (`notePageLine`, `lib/util.ts`).** Chad, on his boost to Sara Jade's "Under the Ice" (note `163cd371…`), read in Nostur: the post *"didn't have a link to the track, it just had a link to Boost Me Bitch dot com"*, and Primal showed none either. From 2026-11-22 the body named only the host (below), and the track's page was only in the `r` tag and the `i` hints, which no client shows. **Primal links only `https?://` text** (`urlRegex`, primal-web-app `src/constants.ts`, read 2026-12-01), so this line is plain text there, as in Coracle, noStrudel, YakiHonne and Damus's timeline; it is a link in Nostur, Jumble and Amethyst, and in Damus's thread view. Offered `https://` — a link in every client, and a preview card of the track's page beside the banner in every client — Chad chose **`link: plain`**: no card, as 2026-11-22 decided. **The parameter is the one the page writes for itself** (`showLinkParam`): `?album=` for music, `?podcast=` for a podcast, `?playlist=` for a playlist boosted as a show; the `r` tag and the `i` hints keep `?podcast=`, and all three open the same show (`linkedShowGuid`). **Narrowest first, never cut**: the item's page; the show's page with no item guid, or one past `NOTE_ITEM_GUID_MAX` (128) encoded — an item guid is feed text and often a URL; the host when the show has no guid, its guid passes `NOTE_FEED_GUID_MAX` (64) encoded, or a playlist's guid is shaped like a URL (`readPlaylistParam`). Both guids are encoded. A song heard on a PLAYLIST keeps its playlist line, below. **Our own card hides it** (`withoutSiteDomainLine`): the whole line, our host, `/?`, one of `playlist`/`album`/`podcast`, then one word. Pinned by `check:notelink` (both functions, one replay), `e2e:mentions` section 5d (and the budget at the longest line), `e2e:notewording` sections 3, 4 and 7, and `e2e:feedbuttons` section 9.
- **From 2026-11-22 to 2026-12-01: ONE link in the body, with no scheme: the note brand's host, `www.boostmebitch.com` (`siteLine`).** It is still the last fallback above, and what notes of those days carry. Chad, on a note in jumble.social that showed the show's art three times — a card for the listen link (`https://podcastindex.org/podcast/7968805`), a card for the deep link, and the banner: *"really I just want like the 100 sat Chad and Reed podcast art that Boost Me Bitch has, and then a link to Boost Me Bitch."* The banner stays, and so do the `p` tags and the trailing mentions. The listen link left the body and its `r` tag; the deep link left the body and is now the one `r` tag, beside the `i` hints. What seven clients do with each form, read from their source on 2026-11-22 (no test note was published):

  | Client | an `https://…` URL | `www.boostmebitch.com` |
  |---|---|---|
  | Jumble | card (the last URL of each paragraph) | link, no card (`EmbeddedBareDomainParser`, since 2026-09-30: "never a preview card") |
  | Amethyst | card for every URL (`automaticallyShowUrlPreview` defaults to ALWAYS) | link (opened as `https://`), no card |
  | Nostur | card for every URL, when the note autoloads (followed or Web of Trust) | link in every view (Foundation's markdown auto-links `www.`, as `http://`), no card |
  | Damus | card for the first link, always | text in the timeline; a link in the thread view (iOS data detectors, inferred) |
  | Coracle | card at the end of a line (`show_link_previews` defaults on) | text |
  | noStrudel | card at the end of a line | text |
  | YakiHonne (web) | card for every URL | text |

  So no form is a link without a card in all seven, and a host with no scheme is the only form that is a card in none. **The `www.` form**, not the bare `boostmebitch.com`: Nostur links a bare domain only in its detail view, and the `www.` host is the origin's own, so a tap is not redirected (the apex 307s). **The host, never the deep link** (until 2026-12-01): `www.boostmebitch.com/?podcast=…&episode=…` is a line of noise wherever it is text. **Not markdown**: only Amethyst renders `[BoostMeBitch](https://…)`; Damus, Nostur and Coracle print the brackets and still draw the card. **No client draws a kind:1's `r` tag** (for Amethyst only its text renderer was read), so the deep link there adds no card. **Our own card hides the line** (`withoutSiteDomainLine`, `check:notelink`): on boostmebitch.com it names the page the reader is on. It takes the WHOLE line and never an `indexOf` (`removeUrl`), because the same word is in the default sender name (`boostmebitch.com user boosted …`) and in the banner's URL, both above it.
  - **A song heard on a PLAYLIST: the line is that playlist's page, still with no scheme — `www.boostmebitch.com/?playlist=<guid>` (`noteSiteLine`, `lib/util.ts`), since 2026-11-29.** Chad, on his boost from the Hitsgiving 2026 playlist (note `8a1cf46d…`): *"could the link in the Nostr note go to the playlist page and not just the sites page?"* Offered the `https://` form too, he chose this one: an `https://` line is a card in every client, the playlist's art beside the banner, which is what 2026-11-22 removed. One short parameter, unlike the two-guid deep link above, and `?playlist=<guid>` is the link the playlist page writes for itself (`showLinkParam`); `http://` (Nostur) 308s to it with the query kept. What the seven clients do with the path form, read from source on 2026-11-29 (no test note published): **a card in none**, because every card path reads only a URL with `http(s)://`. Jumble links it with path and query as `https://` (a `bare-url` node, which `link-previews.ts` never previews); Amethyst links it as `https://` (`SchemelessUrlSegment`; only a `LinkSegment` reaches `LinkPreview`); Nostur links it as `http://` (its preview pattern needs a scheme; whether Foundation's markdown keeps the query is closed source, GFM's www-autolink rule says it does); Damus prints text in the timeline (nostrdb's parser needs `http`) and iOS data detectors likely link it in the thread view; Coracle (`@welshman/content` requires a scheme), noStrudel (`applesauce-core`'s link regex is `https?://`) and YakiHonne print text. **The host alone** for a playlist with no guid, for an encoded guid over `NOTE_FEED_GUID_MAX` (64; left out, never cut), and for a guid shaped like a URL, which `readPlaylistParam` would read as a feed address. **The origin is `heardOrigin`**, the one the playlist's `i` hint names: Buddy's for a playlist BMB hosts. **BOOST ALL is unchanged**: its `contentOverride` body writes no link line at all. **Our card hides this line too** (`withoutSiteDomainLine`): the whole line, our host, `/?playlist=` and one word. Pinned by `check:notelink` (both functions, one replay), `e2e:mentions` 5c (self- and site-signed, and a guid-less playlist), `e2e:notewording` sections 1 and 6 (the real modal) and `e2e:feedbuttons` section 9 (the card).
- **ONE `r` tag: this site's deep link, `bmbLandingUrl`.** A note before 2026-11-22 carries two: the listen link too, from `podcastLandingUrl` (removed; it took the episode's own page, then a URL-shaped item guid, then `pod.link/<itunesId>`, the Podcast Index page, the raw RSS). `landingLinksInNote` still hides both from our card on those notes, and the site-sign route still takes two `r` tags, for a note an old open tab builds.
  - `bmbLandingUrl` appends `&episode=<guid>` (encodeURIComponent'd — unlike the podcast UUID, an item guid is arbitrary feed-chosen text and is routinely a URL). `?podcast=&episode=` is a restorable view per the URL contract and `app/page.tsx` emits episode-level OG tags for it, so the unfurl carries the episode's own title and art. Still null without a `podcastGuid`, which is what keeps live-stream boosts (synthetic podcast, no guid) from emitting one.
    - **Emitting the OG tags is not the same as a fetcher finding them, and that gap is `htmlLimitedBots` in `next.config.mjs`.** Next 15 STREAMS metadata: `generateMetadata` runs while the shell is already flushing, so for an ordinary user agent the `<meta>` tags land in the **body** (the browser hoists them; a preview fetcher reads the head and stops). Only a UA matching Next's built-in bot list gets a blocking render. Measured on the production deploy, one URL, one request each: `Twitterbot/1.0` → `og:title` at byte 5761 with `</head>` at 7398; curl's default UA → `og:title` at 22251 with `</head>` at 4024. The visible symptom was a boost note's deep link unfurling in jumble as a blank card titled with the hostname, while the same note in another client showed the episode's title, description and art — which reads as one client's bug and is not. The setting **replaces** Next's list rather than extending it, so the built-in pattern is copied verbatim and the generic-fetcher words appended; **re-copy it on a Next upgrade**, because a bot dropped from the list costs a preview card nobody will report.
      - **It does not fix jumble, and no word list can.** `scout.jumble.social` sends `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36` — captured by pointing it at a request logger — which is byte-for-byte a real Chrome UA, so any pattern that catches it catches every Chrome visitor too. What the list does buy is every *honest* fetcher (curl, axios, python-requests, and the preview services that identify themselves), which is worth having on its own. The only lever that would reach jumble is `htmlLimitedBots: /.*/`, i.e. blocking metadata for everyone, and that was measured and **declined**: three runs each against production gave ~0.35 s TTFB blocking against ~0.19 s streamed, about +150 ms on the document for every visitor, to fill in one client's small secondary link card. The picture that matters — the `/api/og/boost.png` banner — is a bare image URL in the body and renders in jumble regardless, because a client does not need a preview service to show an image it can see in the text. **Don't re-open this by widening the regex**: a pattern broad enough to match that UA is a pattern that turns streaming off for everyone, with the cost hidden in a word list instead of stated.
- **`Episode.link` is raw feed text** — `lib/pi.ts` only checks it's a non-empty string. Anything derived from it goes through **`httpUrl` (`lib/util.ts`)**, an http(s) allowlist over the WHATWG parser (same fail-closed direction as `safeUrlAttr`, returning the parser's normalized form so a value that only parsed because tab/CR/LF were stripped can't be re-emitted with them). Used both here and for the detail view's "Episode page ↗" anchor — **React does not block a `javascript:` href, it only warns in dev.**
- **`p` tags for the npubs the feed declares** via `<podcast:txt purpose="nostr|npub">` and `<podcast:person npub="…">` — episode-level first (a music track's own artist), then channel-level (the show), deduped by pubkey and capped at 4 (`noteNpubs`). Parsing + validation happen server-side in `lib/feed-xml.ts`; see [`feeds.md`](feeds.md). This is the difference between a boost being a post *about* an artist and one that reaches them — without it the note never enters their mentions.
  - **Deliberately NOT gated on the share picker's "Anonymous".** Every other identity-adjacent branch in the boost modals is, so this looks like an oversight and isn't: `anonymous` exists to stop the **sender** leaking (it drops `sender_id` and replaces `sender_name`), while a `p` tag names the **recipient**. An anonymous boost should still reach the artist. Don't "fix" it.
  - Each npub also reaches the body as `nostr:<npub>`, by `inlineMentions` then `withMentions` in `buildBoostNoteTemplate` — **not** inside `formatContent`, because `BoostAllModal` hand-builds a `contentOverride` that replaces the whole body and would silently lose the mention. A **feed** npub is always appended rather than inlined, because nobody typed its name; the trailing run therefore ends up meaning *who this boost pays*, and the inline mentions *who the sender named*. Appending post-override is the one place both content paths converge (same drift that bit the sender-name line). Append-only, so the `⚡ Boost ⚡` prefix the site-sign route validates on survives.
  - **Mentions render as `@name` in BMB's own feed too, and that took a change** — `<NoteCard>` used to run `stripNostrUris` over every body, which deleted the whole mention run before anything saw it, so every other client rendered `@alice` and ours rendered nothing. It now calls `renderNostrText` (`lib/format.tsx`), lifted out of `<LiveChat>` rather than copied — "which bech32 forms name a PERSON, and what do you show for the others" is exactly the rule that drifts between two copies until the same note renders differently on two screens. Non-person refs (`nevent`/`note`/`naddr`) are still dropped, which is what the strip was really for. `noteHasSubstance` is deliberately untouched: it still strips `nostr:` refs before measuring, and boosts short-circuit on `isBoost`, so a non-boost note whose only content is a mention is still filtered out.
    - The mentioned pubkeys are resolved in the **same batch as the note authors**, in `assembleNotes`, and ride on the note as `DiscoveredNote.mentioned`. Not by the card: `<NoteCard>` renders many at once, and a `fetchProfile` per card is the fan-out relays answer by dropping the overflow in silence. `richer` merges the field like `author`, because the index pass and the relay pass carry different profile sets and replacing on id would take a resolved `@name` back off the screen a second after it appeared.

- **`p` tags for the people the SENDER @mentioned — but only when the note is signed by the user's own key.** `noteMentionTags` (`lib/nostr/mention-tags.ts`, an import-free leaf pinned by `check:mentions`) merges the two sources and returns two lists, `tagged` and `inBody`, which are not the same set.
  - **The gate is `selfSigned`, and it is a security decision rather than a preference.** Signed out, or with the share picker on Anonymous, the note is signed by `/api/nostr/site-sign` — an **unauthenticated** endpoint publishing under a NIP-05-verified identity. That route's own comments name `p` tags as "the amplifier" and `MAX_P_TAGS` as what stops one unauthed POST becoming a mention-spam blast at strangers. A sender-chosen `p` tag there *is* that blast, so it is stripped before the template ever reaches the route. The route is unchanged and must stay a dumb bound: a bound that trusts the client to have filtered already is not one.
  - **It does NOT inherit the feed npubs' Anonymous exemption above.** That exemption exists because a feed npub names the **recipient of the money**. A sender-chosen mention names a third party the sender picked, which is neither.
  - **The mention still reaches the BODY on every path.** A name the sender typed silently vanishing from the note they just published reads as the feature being broken, and a body entry costs nobody a notification. `<MessageInput>` says on screen when a mention will not notify — a guard that withholds silently is indistinguishable from a control that is broken.
  - **The caps are per source and sum to exactly `MAX_P_TAGS`** (4 + 4 = 8), so even if the gate were lost the template still could not exceed the bound the site-sign route enforces. Do not raise `MAX_P_TAGS` to make room for more.
  - **The picker puts the NAME in the text and the identity in state**, never the npub in the message. `msg` becomes the boostagram TLV message *and* the LNURL comment, where `buildLnurlComment` truncates against the recipient's `commentAllowed` with nothing reporting it — a 63-character npub inlined there arrives clipped mid-bech32, a mangled identifier on the rail whose comment is the entire metadata channel. The `nostr:npub…` enters only the note body.

    - **It goes where the sender typed the name, not only in a run at the end** — `inlineMentions` (same import-free leaf, same check script) swaps each `@name` for its `nostr:npub…` at publish time, and `withMentions` then appends only the mentions it could not place. This is not cosmetic: with the identifier confined to a trailing block, the typed name stayed unlinked and the links appeared under an unrelated list, and **the person who built the feature reported it as not working**. If the author reads a note that way, so does every reader.
      - **Longest name first.** Display names are not prefix-free — with "Reed" and "Reed Smith" both mentioned, replacing "Reed" first leaves `@ Smith` hanging off a URI. The replacement contains no `@`, so a shorter name cannot then match inside one already placed.
      - **Every occurrence, not the first.** A sender who names someone twice meant it twice.
      - **Only where the name STANDS ALONE — never inside a link or an address.** A plain string replace turned a Castopod episode link, `https://host/@handle/episodes/x`, into `https://host/nostr:npub1…/episodes/x` when a mention was named "handle": a dead link in a note that can never be edited. It runs over the WHOLE body, so the link did not have to be typed — the episode page the note writes itself from RSS `<link>` broke the same way. `standsAlone` asks for the start of the text or whitespace before the `@` — the exact rule `activeMention` in `components/message-input.tsx` opens the picker on, so every `@name` the picker wrote passes — and, after the name, no letter, digit, `_` or `@`, and no `.`, `:`, `/` or `-` that a letter or digit follows. That leaves link paths (`/@handle`, YouTube's too), email addresses, the fediverse handle `@handle@host` and `@handle.bsky.social` whole, while `@Reed,` `@Reed.` and `@Reed's` still place. **When in doubt it does not place**: a name not placed goes to the trailing run and is still named and tagged, while a name placed inside an address breaks it for good. No lookbehind in the regex — Safari before 16.4 throws a `SyntaxError` on one, which would take the module down. Pinned by `check:mentions`, by `e2e:mentions` section 5a for the episode link, and by `e2e:mentionlinks` for a typed link through the real picker.
      - **A name edited away after picking still reaches the body**, as `remaining` — the rule above about a mention never silently vanishing is what that is for.
      - `MentionNpub.name` is optional, so a pasted npub with no profile and every note published before this field existed both fall through to the trailing run, which is the behaviour they already had.

- **A reply names the note that STARTED its thread, not only the note it answers** (`replyThreadTags`, `lib/nostr/thread-tags.ts`, pinned by `check:replytags` and `e2e:replyroot`). NIP-10, marked `e` tags: a reply to the note that started the thread carries ONE tag, marked `root`; a reply to a reply carries the thread's `root` first, then the parent as `reply`. **Until 2026-12-24 every reply carried the parent alone, marked `reply`.** Nothing showed it here, because this app threads by the parent (`getParentEventId`), and Hopp and other clients put the note outside its thread. So the check reads the tags with a second reader written from the spec text (`scripts/nip10.mjs`), never with our own.
  - **Those old replies stay on the relays, and a reply to one finds the root in the tree on the screen.** Each `<NoteCard>` hands `threadAbove` (a string, so the memo of a nested card holds) to the cards under it. `threadAbove` comes first, then the parent's own `root` tag, then the first of two or more unmarked `e` tags.
  - **`threadAbove` before the parent's `root` tag is a guard.** The first version had it the other way round, and the security review of #1029 found the hole: a stranger answers a note with `reply`, so it is drawn here, and puts a kind:9735 of their own in `root`. The user's answer then named that receipt, and this app read it as the answer's own payment. The reader no longer does ("Whose payment is it", below), but another app may, and the note is signed for good. With a kind:1 id there, the reply stood in a thread the stranger chose.
  - **"Not known" is an answer, and then the reply carries the parent as `reply` alone.** A lone `reply` or one unmarked tag names the PARENT and does not say if that parent is the root. A guess there is signed for good.
  - **`threadAbove` left out and `threadAbove={null}` are two answers.** Left out: no card stands above the parent (a top-level card, a box with no tree), so the parent's own `root` tag counts. Null: a card does stand above it and does not know its own root, as in an episode thread that opens on a reply. Then the parent's `root` tag is NOT copied, because the guard above has nothing better to put before it. The security review of #1032 found it: that PR made these threads visible, and one `null` for both cases let a stranger's `root` through. So `<NoteCard>` has no default for the prop.
  - **The relay hint is the user's own relay on both tags**, never the hint copied out of the parent: a stranger chose that URL, and clients open a socket to it.
  - The reader did not change, so every note already published looks as it did. A reply with both tags now also answers an `#e` read for the root, so it can arrive before its parent; `fetchReplyTree` and `assembleFromBundle` place it once the parent is there.

- **REPLIES, QUOTE REPOSTS AND LIVE CHAT CARRY MENTIONS TOO, through the same leaf** (`mentionParts` in `lib/nostr/mention-tags.ts`). The composer in `<NoteCard>` is `<MessageInput>` — the same picker, which is why that component moved out of `components/boost-modal/` to `components/message-input.tsx` when a third surface wanted it. **`mentionParts` itself moved DOWN into the import-free leaf when live chat became the third publisher**: it was private to `interactions.ts`, so the one function that has to take both halves together was the one thing `check:mentions` could not see, and a fourth publisher would have been free to hand-roll it and drop a half again. It now carries eight vectors of its own, six of which `naive()` — keep the inlined content, tag everybody picked — gets wrong. Three things about that path are not obvious from reading it:
  - **`selfSigned` is a REQUIRED argument of `mentionParts`, passed `true` at every call site, and that is a fact rather than an assumption.** `publishReply`, `publishQuoteRepost` and `publishLiveChat` all go through `signAndPublish`, which reads `activeNostr()` and throws without a signer, so the event is always signed by the person who typed it — there is no site-signed reply or chat route for the gate to protect against. Required rather than defaulted for the reason `decryptWithTimeout`'s `purpose` is: only the layer that knows which key will sign can answer it, and a default of `true` would let a future site-signed surface acquire the amplifier by saying nothing. **If one is ever added, it answers this differently on the same day.**
  - **The parent's author is deduped against the mention `p` tags.** Replying to someone you also `@mentioned` must not emit two `p` tags for them; `mentionParts` takes the parent pubkey as `already` and filters it.
  - **Both halves of the placement run, and dropping the second is a real bug that shipped for one commit.** `inlineMentions` returns what it could NOT place, and `withMentionRun` appends those. Taking only its `content` gave a nameless mention — a pasted npub — a `p` tag and no trace in the body: named in the event, invisible in the note. `withMentionRun` moved from `boost-notes.ts` into the shared leaf for this, since it and `inlineMentions` are two halves of one decision. Caught by `e2e:mentions` section 4b, not by review — and now also pinned as a `mentionParts` vector, because the e2e exercises the publishers that exist rather than the one somebody adds next.
  - **`maxLength` is a prop on `<MessageInput>` because 200 is a LIGHTNING limit.** It is the boostagram's budget — the keysend TLV and the LNURL comment both carry the message — and has nothing to say about a kind:1 reply, which passes its own.
  - **All FOUR publishers carry the NIP-89 `client` tag** — boost notes, replies, quote reposts and live chat messages — built by `clientTag` (`lib/brand.ts`) and never a literal. One repo, two deploys, and this string is what every reader prints as "via …". `discover.ts` reads it back, so a reply gains that line in this app's own feed too. A kind:6 repost has no text and so no mentions, but it gets the tag: leaving one publisher out is how "via BoostMeBitch" comes to mean *"…except when it was a repost"*. **Live chat was the publisher that went without**, which is the same drift one surface further along — a reader printing the line under a boost note and nothing under the message the same person typed into the room.
    - **One definition, in the import-free brand leaf, because the failure mode of a second copy is a MISSING tag rather than a wrong one.** Three call sites wrote it and the fourth simply did not, which no type and no review catches. `clientTag(appName?)` defaults rather than each caller writing `?? BRAND.wireName`: a default parameter applies to `undefined` only, so a boostagram that deliberately carries an empty `app_name` still gets an empty tag rather than the brand's. Pinned by `check:brand` against the brand LITERALS, so a hard-coded name fails on the buddy deploy — verified by breaking it on purpose.
    - **`sendZap`'s kind:9734 still carries none, deliberately.** A zap request is read by the recipient's LNURL server before any relay sees it, so an unexpected tag there is a change on the money path rather than a change to what a reader sees. That is its own decision and does not ride along with this one.

- **THE MENTION LIST IS PLACED AGAINST THE VISUAL VIEWPORT, not `innerHeight`.** It hung below the textarea at a fixed 224px, which is fine on a desktop and wrong on the device the feature is mostly used from: reported from an iPhone, the on-screen keyboard covered all but the first row and a sliver of the second, and `<TabBar>`'s dock took what the keyboard left. Both are bottom-anchored, so *below the input* is the one place a phone has no room.
  - **`window.visualViewport` is the part that has to be right.** `innerHeight` does NOT shrink when the iOS keyboard opens — the layout viewport is unchanged and only the visual one contracts — so measuring against it computes a comfortable gap that is entirely underneath the keyboard, which is the bug rather than the fix. `offsetTop` counts too, because that viewport can also be scrolled within the layout one.
  - **It re-measures on `resize` AND `scroll` of that viewport, because iOS ANIMATES the keyboard.** The first event arrives with it part-way up, so a single measurement settles on a height that is briefly right and then wrong — the "it still moved up for a bit" half of the same report.
  - **Below is preferred and the flip needs to earn it**: it flips only when below cannot show a usable list AND above is genuinely better. A flip that gains nothing is just a jump. Verified both ways under CDP — textarea near the top keeps the list below, textarea at the bottom flips it above, and it fits the viewport in both.

- **`e2e:mentions` cannot reach a public relay, and that is ENFORCED, not probed.** Its first import, `scripts/no-public-relays.mjs`, replaces the global `WebSocket` before nostr-tools loads, with one that opens to 127.0.0.1 only and ends the run on any other URL before a byte is sent. Section 0 then aims `publishBoostNoteViaSite` at a `.invalid` relay and refuses to run unless the guard refused it, and section 6 asserts the local relay was the only socket opened. **The probe it replaced leaked.** It skipped section 2 when a public relay answered, believing that the only site-signed publish; section 5b's `capture()` called the same function thirteen times a run, under a comment saying it ran "only isolated", and its stamp stand-in's 599 sent each one out from a one-time key. Nine runs on 2026-11-17 put 117 undeletable test notes on relay.primal.net and relay.fountain.fm ("Test notes a script leaked", below). Every publish now names the local relay — `publishBoostNoteViaSite` takes a `relays` option for it — so every section runs on every machine. **A new section needs no list to join**: one that reaches for a public relay stops the run the moment it tries.
  - **Candidates are local first, index second, and never relays.** `lib/nostr/mention-search.ts`: the feed's own npubs, the follow list and the cached kind:0s answer synchronously; the index answers debounced and merges *below* them. Follow-list names are warmed with one batched `fetchProfilesFor` when the picker opens. There is no relay tier because relays have no name-search primitive — building one means a broad scan per keystroke whose failure mode is a name that sometimes resolves and sometimes does not, with nothing on screen saying which. Any input taking an npub inherits the `looksLikeSecretKey` refusal, rendered.
  - **A space does NOT end the `@` query** (`activeMention` in `components/message-input.tsx`). It ended there once, so "@Sir" was as far as anybody could narrow: with many follows called "Sir …", the wanted one ("Sir TJ The Wrathful") sorted below the eight-row cap or under the iPhone keyboard, and "@Sir T" closed the list. The query is bounded by 40 characters and 3 spaces instead, a spaced query opens the list only while it has rows (so prose after an `@` closes it silently instead of saying "Nobody here"), and text that starts with an already-picked name never re-opens it. The local tier matches the whole name as a HANDLE — spaces removed, so "@sirtj" and "@sir tj" both find "Sir TJ The Wrathful" — and never a later word: "@tj" offering every "… TJ …" was tried and rejected as noise. The index still does a plain prefix with spaces kept, so "@sirtj" finds only people the local tier knows; and it trims, so the echo compare trims too, or "@Sir " reads as the index being unreachable.
  - **`feedNpubs` has a MODULE-LEVEL default, and writing `feedNpubs = []` in the destructure is an infinite render loop.** That default builds a new array on every render, `feedNpubs` is a dependency of the local-tier effect, and that effect's idle branch called `setRows([])` — also a new array, so React never bails out of the update. Render → effect → setState → render, until React gives up with *"Maximum update depth exceeded"*. **It is invisible on the screen**: the composer renders, types and picks normally, and only the console says anything, which is why it sat in `<NoteCard>`'s reply composer — the one caller passing no `feedNpubs` — until `<LiveChat>` became the second. Measured at 847 loop errors on a single page load with a composer open, and 0 after. The two boost modals never showed it because both pass a `useMemo`'d list. `setRows` now returns `prev` when it is already empty as well, so an inline `[]` from a future caller cannot reform the loop.
- **The picture, in the BODY as a bare URL and in an `imeta` tag** (`boostBannerUrl` + `withArt`). A boost note is a public post about one track, and text-only it is a wall of prose beside every other client's — the reader cannot see what was boosted without opening a link. **The body URL is what actually renders the picture**; a NIP-92 `imeta` describes an image the body already names, it does not add one, so the tag alone shows nothing anywhere. Six rules:
  - **It is a GENERATED banner, `/api/og/boost.png`, not the artwork URL.** A cover is square, and a square in a note column is a tall block that pushes the sats, the show and the message apart; the banner is 4:1 and spends the width the column has. Generating it also closes two gaps naming the feed's URL cannot: artwork whose URL carries no image extension is invisible to every client, and a feed with no artwork has nothing to show — both still get a branded banner. The route holds the drawing, the SSRF-safe cover fetch and the text bounds; see its own header.
  - **The route's path, parameter names and `.png` suffix are a permanent public contract.** Every note ever published names them, and a kind:1 cannot be edited, so a rename silently blanks the picture on all of them with no repair available. Add parameters, never repurpose one. The same permanence rule `bmbLandingUrl`'s `www` host already carries — and the `.png` lives in the PATH because a client decides whether a bare URL is an image before it has fetched anything.
  - **The artwork handed to it is the first THREE of `episode.image` → `episode.feedImage` → `podcast.image` → `podcast.artwork`, deduped, as `art`/`art2`/`art3`** — the item's own art first, then the same channel-level pair, in the same order, that `<PodcastCover>` tries on screen (PI mirrors RSS `<image><url>` as `image` and `<itunes:image>` as `artwork`, and they routinely disagree). **Sending only the first shipped an empty left third on a real show, because the first candidate is routinely unusable and nothing on this side can tell.** Homegrown Hits proves it twice in one feed: its channel `image` is a **404** on a domain that still resolves, and its episode art is a **19 MB animated GIF** — over the route's 2 MB ceiling, the same ceiling that stops a feed starving the renderer, and the same oversized-GIF behaviour `docs/ui.md` records for that feed's chapter art. One dead, one too big, one fine, and only a fetch separates them. The route tries them in order under **one 6 s deadline** rather than three independent timeouts, because three dead hosts at 4 s each is a request that outlives the platform's limit and returns nothing at all. Capped at three: the fourth is a fourth sequential fetch inside a request that has to answer. Notes published before this carry `art` alone and cannot be repaired — that is what "the parameters are a permanent contract" means in practice, and why the fix is a NEW parameter rather than a changed one.
      - **An animated GIF is cut to its FIRST FRAME rather than refused** (`lib/gif-first-frame.ts`, pinned by `check:gif`). Falling through to the next candidate was the first fix and it is not enough: on Homegrown Hits the channel-level URL is a *different, older* cover, so the banner quietly advertised the wrong artwork — a failure with no error anywhere and no way to notice except by knowing the show. Frame one sits at the front of the file (measured: **byte 606,584 of a 19 MB file**), so `readBytesUpTo` reads a bounded prefix, **cancels the rest of the transfer**, and the walk cuts it — 0.6 MB moved instead of 19, inside the ceiling that already existed. The cut copies the file's own bytes and appends a trailer; it decodes no pixels, so the surface is arithmetic over length bytes the format supplies, not an LZW decoder. **Do not "simplify" this into a bigger ceiling** — the ceiling exists because a request that has to answer must not decode 19 MB, and the byte count was never the point. `httpUrl`-validated but deliberately **not** extension-gated: the route fetches it and checks the real `Content-Type`, which is the honest test, and no client ever sees this URL.
  - **Appended by `withArt` in `buildBoostNoteTemplate`, above the mentions** — same convergence point as `withMentions` and for the same reason: `BoostAllModal`'s `contentOverride` replaces the whole body, so a picture added inside `formatContent` would be missing from every boost-all note. Above the mentions because a trailing `nostr:npub…` run is what every compose box writes last.
  - **The `imeta` tag is dropped when `url <banner>` exceeds 512 characters.** The site-sign route rejects the WHOLE template on one over-long tag item (`MAX_TAG_ITEM_LEN`), and this URL carries the artwork address plus both titles, so a long one is reachable — it would stop a signed-out user's note publishing at all. The body still names the banner, so the soft failure costs nothing on screen. **The route's `ALLOWED_TAG_NAMES` had to learn `imeta` in the same change** — that allowlist is fail-closed, and a new tag emitted here without it breaks every site-signed note.
  - **The origin is the NOTE brand's origin — this deploy's `BRAND.origin`, or Buddy's for a song from a playlist BMB hosts on the Buddy origin — never the dev server's, even under `next dev`.** Building it against the dev server so a design change can be previewed in a real note is the obvious convenience, and it is wrong twice: the URL is `http://localhost:3000`, which nobody else can resolve, and every serious Nostr client is served over HTTPS, so the browser blocks it as **mixed content** and shows nothing even on the machine that published it. Measured on jumble.social — the event carried the localhost URL in both the body and the `imeta`, and no picture appeared. Naming the production route instead means a note published before the route ships is blank only until the deploy and correct forever after; a kind:1 cannot be edited, so that is the only version of "later" available. Preview a design change by fetching the local route directly (`curl 'localhost:3000/api/og/boost.png?…'`), never by publishing a note.
- `amount` in millisats from `value_msat_total` (intent).
- `client` tag from `app_name`, default `BoostMeBitch` — or the note brand's `wireName` when it is not this deploy's (a song from a playlist BMB hosts on the Buddy origin, above).
- `t`: `boostagram` + `value4value`.

Publish target is `resolvePublishRelays(identity)`. Body lives in `formatContent()` (override per call with `contentOverride`):

```
⚡ Boost ⚡

[message, if present]

[sender name] boosted N sats to [what][ by artist][ from where][ via app]

🎧 Heard on [playlist title] by nostr:[maker npub]   (a playlist song only)

[www.boostmebitch.com/?album=<feed>&episode=<item> — the track's page, no scheme: the one link]
   (a playlist song: www.boostmebitch.com/?playlist=<guid>; no page to name: www.boostmebitch.com)

[the /api/og/boost.png banner URL — rendered as the picture]

[nostr:npub… mentions, when the feed declared any]

[nostr:nevent… of the quoted summary receipt, when a relay took one]
```

**The sentence is `boostSentence` (`lib/util.ts`, pinned by `check:vts`): what got the sats first, where it was found second.** It replaced `boosted N sats → <show>` with a `📻 <episode>` and a `🎵 <song>` line under it, whose arrow named the show whatever was paid — on a playlist row it named the curator, who was paid nothing. Chad's wording, on that note: *"boosted 121 sats to Sing For You from the ITDV music playlist"*. **The site-note stamp READS this sentence**: `stampDue` (`lib/site-stamp.ts`) prices a site note at 1% of its `amount` tag only when every `boosted N sats` in the body states that number, so rewording the phrase sends every signed-out and Anonymous note out one-time — `check:sitestamp` builds its notes with this builder and goes red first (`docs/security.md`, "The stamp").

**The sentence is a SHARED format, not this app's alone — a change in wording is a PR at PC20-Nostr first.** [`pc20-boost-notes.md`](https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-boost-notes.md) (#51, merged 2026-11-17, `draft`) made it every one of Chad's apps' sentence, and Chad's answers to its open questions (2026-11-16) are in the table: an ALBUM says `by <artist>`, and every sentence ends ` via <app>` — the boostagram's `app_name`, so the note names the app the payment named. `by` is dropped only when it equals the WHAT (`to Kurtis by kurtis` → `to Kurtis`), never because it repeats the album that is the WHERE. **Our card's `via <client>` label is left out when the body already ends a line with it** (`noteNamesClient`, `lib/util.ts`, pinned by `check:vts`) — otherwise every note in the format names the app twice. Only a line's END counts, ignoring case, and it is a string test, never a RegExp built from the tag; a note from before the format, and a receiver bot's (`📱 via Fountain` under its own `client`), keeps the label.

| Boost | what | by | where |
|---|---|---|---|
| A podcast show (no episode) | show title | — | — |
| An album (a music feed, no item) | album title | the album's `author` | — |
| A playlist (a `*L` feed, no item) | playlist title | — (its author is the curator) | — |
| An episode | episode title | — | show title |
| A track on an album (`playsAsTracks`, container is the parent) | track | the album's `author` | album title |
| A playlist row (`itemFeedGuid` answers) | item | `PublishArgs.itemArtist`, music rows only — never the playlist's `author`, which is the curator, even when the row names no feed | playlist title |
| A song inside an episode or live show (a track leg settled) | song | its artist | `<episode> of <show>` |

BOOST ALL builds its own body (`contentOverride`) with `boostAllLines`: `boosted N sats to M tracks from <show>[ (N each)] via <app>`, then one `• <track>` per paid track up to 20 (`BOOST_ALL_LISTED_MAX`), then `• and K more` — the list is the one part of that body with no maximum of its own, and the site-sign route refuses the whole note past its limit — every name through the same cleaner — the site signs that note for a signed-out user. An episode never says `by` (a podcast's author is its host). Every name goes through `noteTrackText`, so a feed title cannot add a line; a part that comes out empty is left out with its word. The amount is `value_msat_total`, the intent (invariant 7). Nothing in this repo parses the sentence back — `boostEchoIds` matches on tags — so its words are free to change; notes already published keep theirs.

`signAndPublish` handles both kind:1 boost notes and kind:10333 favorites — a third event kind is ~10 lines.

## What this app signs, and who asked

Chad, 2026-12-20: *"we shouldn't be just sending stuff to Nostr for the user, but then again they
still have to approve it. And for my sites I just have my signer set to allow all, so I don't
really know what pop-ups I'm getting"*. A signer set to allow all, and the key this app keeps on
the device (`LocalSigner`, no popup at all), sign every request with no question, so **our own
screen is the only "yes" the person sees**. The rule since then: **nothing public goes to Nostr
under the person's key unless a screen said so before the press, or the person turned it on**. A
save on this site never posts by itself: a type it could send has a box "Also send to Nostr",
OFF until ticked, then remembered (`lib/nostr-send.ts`, `storage.nostrSend`; docs/feeds.md).
"Nostr settings" (the Nostr group of the settings page) lists all of it, and turns most of it off (below).

`e2e:nostrconsent` proves the rows marked ✓ in a real browser with a fake signer that logs each
call and can refuse one kind: the NIP-07 extension, a remote signer (a NIP-46 stub on the local
relay) and the key this app keeps. Amber signs through the same `nostrApi` methods, one intent per
request, so it is asked exactly where the extension is (checked by reading `lib/nostr/amber.ts`;
no phone in the sandbox). For the app settings a stand-in answers Amber's intents
(`ambersettings`).

| What starts it | What is signed | Asked each time? | Said before? | On a refusal |
|---|---|---|---|---|
| ✓ Opening a page | nothing, but a login token (NIP-98 kind 27235, for our own server, never on a relay) on the clips page, to list your own clips | yes | no; it reaches no relay | the page lists nothing of yours |
| ✓ PUBLISH, SAVE, DELETE of a hosted playlist | the login token (27235) | yes, once per press | the button | nothing is stored; "did not sign" |
| ✓ PUBLISH or SAVE with "Also send to Nostr" ticked, UPDATE IT, RETRY | the playlist's entry, kind 32333 (a pointer to its feed, or the full copy where pointers are off), public | yes | the box and its help line | saved all the same; "Nostr apps were not told" with RETRY; no site key |
| ✓ DELETE of a playlist that is on Nostr, REMOVE IT FROM NOSTR | an empty 32333 version and a kind 5, public | yes, two | the dialog names Nostr | "was not removed" with RETRY |
| ✓ DELETE of a playlist never sent, box off, a relay silent | nothing | — | — | "could not check" with REMOVE IT FROM NOSTR |
| PUBLISH with "Nostr only" (alpha) | the playlist, kind 32333, public | yes | the choice | nothing published |
| ALPHA ONLY (`NEXT_PUBLIC_CLIP_EVENTS`). POST under a made clip video (the "Clip saved" window, `/clip/<id>`, My clips) | Blossom auth, kind 24242, for the upload server only; then for the maker's own clip the saved clip, kind 35333, and one note under the episode, kind 1, both public, with the link and the video. For anybody else's clip the upload and the note. DELETE and "Hide name" remove what is out (an empty 35333 and a kind 5; the file stays on its server) | yes, two or three | the panel: the words of the note, the size of the upload, and that both are public | nothing posted, also after a refused upload. After a refused note the file stays on the upload server, and the next try in that tab does not upload it again |
| ALPHA ONLY. POST THE LINK, NO VIDEO (no video can go out); SEND AGAIN on My clips (the clip changed) | the same with no upload and no video; SEND AGAIN: the saved clip, kind 35333, only | yes, once per event | the button, which says that there is no video | nothing posted |
| UPLOAD of a playlist's art | Blossom auth, kind 24242, sent to the upload server only | yes | the button | no upload |
| ✓ SEND in the boost window, "My feed" | the boost note, kind 1 (on a live stream also a chat line, kind 1311), public | yes | the picker in the boost window | asked once, never posted with the site key; RETRY NOTE |
| SEND, "Anonymous" | nothing by you: the site key signs (`/api/nostr/site-sign`) | — | the picker | — |
| ✓ A favorites privacy choice (the wallet too until 2027-01-01; now it is in the site's note, below) | app settings, kind 30078 `boostmebitch:settings`, NIP-44 encrypted, 1.5 s later, after a read of the copy on Nostr | yes: encrypt and sign, and first one decrypt when this device does not know that copy yet | its switch "App settings" on "Nostr settings" (off: nothing) | nothing sent; the change waits, and is asked again on the next change, and once per load where the signer may be asked at a load |
| ✓ MUTE on a person (its dialog), and a load where a mute or unmute made here is on no relay yet | the list the relays hold, kind 10000, with that change in it; a new mute in its encrypted half | yes, once per load | the dialog; its switch "Mute list" on "Nostr settings" (off: nothing, and the dialog says so) | nothing sent; asked again on the next load, never in a loop |
| A page load that finds an older copy of the favorites list on a relay (alpha) | nothing: the newest signed event goes to that relay again ("An older copy on a relay") | — | no; the relays of the list hold it already | nothing sent; a console line says why |
| A heart, and a hydration that carries a change | the favorites list, kind 10333, public or private as chosen | yes | the privacy choice ("Your favorites") | the sync notice; retried by itself |
| ✓ Create or connect a Spark wallet; a sign-in with a key-derived wallet that has no backup (an empty event is no missing one); the switch "Spark wallet backup" on again, BACK UP NOW | the wallet backup, kind 30078, encrypted | yes | the wallet window; its switch on "Nostr settings" (off: nothing) | "no backup" and RETRY, or the next sign-in retries |
| ✓ REMOVE BACKUP FROM NOSTR, offered while that switch is off and after the words were shown | an empty kind 30078 `boostmebitch:wallet:spark` over the backup, which is opened and compared first | yes: one decrypt and one signature | the button, and a second press | "Not removed"; the backup stays |
| NWC "back up" switch | the NWC backup, kind 30078, encrypted | yes | the switch | the wallet window says so |
| ✓ Create account (Google) with "Post a starter Nostr profile" ticked, its default | a starter profile, kind 0, public, and the wallet backup | no popup: the key is new and this app keeps it | the box, and both answers under it | a console line |
| ✓ The same, not ticked | nothing, then or at a later load: it also turns "Spark wallet backup" off for that account | — | the same | — |
| ✓ **ALPHA ONLY.** A streamed payment that settled, with "Streamed sats" on Anonymous (Settings › Nostr; None until the person chooses) | nothing: the SITE's key signs a record, kind 3369, public, with no name and no key of the person (`/api/nostr/stream-record-sign`) | no | the choice, whose text says what is public before the press | it waits, or it is dropped when the site refuses it |
| ✓ **ALPHA ONLY.** The same, on My feed | a record of that payment, kind 3369, public ([`value-playback.md`](value-playback.md)) | once per payment. The key that this app keeps: at once. An extension: with the app on the screen, until it once answers by itself. A remote signer: only with the app on the screen. Amber: never | the same choice | all that wait are dropped, and nothing more is asked in this session; the row says so |
| The running totals (parked, offered on no deploy) | kind 33369, public | yes | their own switch | nothing sent |
| LIKE, reply, repost, follow, ZAP, a chat message, a profile edit | kind 17 (+5 to undo), 1, 6, 3, 9734 (to the payee's server), 1311, 0 | yes | the press | nothing sent |
| A sign-in, a hydration | decrypts: the favorites private half, the mute list, the settings, a wallet backup | yes, unless this device already opened that ciphertext | — | the half stays closed and the page says so |

| ✓ REMOVE FROM NOSTR beside "App settings", offered while it is off | an empty kind 30078 `boostmebitch:settings` over the old copy; nothing when the relays hold none | yes | the button | "Not removed"; the old copy stays |
| ✓ Listening, while the switch "Keep my place on my other devices" is on (off until the person turns it on) | the now-playing note, kind 30078 `boostmebitch:now-playing`, NIP-44 encrypted ("Now playing on another device" below) | no: only a signer that answers by itself can turn it on. About 30 notes in an hour of listening, two requests each | the switch, with one line that says what goes out | nothing sent; two in a row stop the switch, and its row says so |
| ✓ A changed setting, while "My settings" is on (default on) | the settings of this site, kind 30078 `boostmebitch:settings:<site>` (`alpha`, `beta` or `www`), NIP-44 encrypted ("The settings of a site" below) | only a signer that answers by itself, once, about 6 s after the last change; every other signer on SYNC NOW | the control that was changed, or SYNC NOW | the change waits; "Nostr settings" says how many |
| ✓ REMOVE FROM NOSTR beside that switch, offered while it is off | an empty kind 30078 `boostmebitch:now-playing`; nothing when the relays hold none | yes | the button | "Not removed" |
| ✓ **ALPHA ONLY.** A clip bookmark made or removed, while the switch "Sync my bookmarks" is on (off until the person turns it on) | the bookmarks, kind 30078 `boostmebitch:bookmarks`, NIP-44 encrypted ("Clip bookmarks on your other devices" below) | no: only a signer that answers by itself can turn it on. Two requests 10 s after the last change, one for each list that another device wrote | the switch, with one line that says what goes out | the change waits on the device and My clips says so; two in a row stop the switch |
| ✓ ALPHA ONLY. REMOVE FROM NOSTR, under "Copies on Nostr", offered while it is off | an empty kind 30078 `boostmebitch:bookmarks`; nothing when the relays hold none | yes | the button | "Not removed" |
| ✓ **ALPHA ONLY.** A change of Up Next, while the switch "My queue" is on (off until the person turns it on) | the queue, kind 32334 `boostmebitch`, NIP-44 encrypted ("The queue on your other devices" below) | with a signer that answers by itself no: two requests for each change, one for each list that another device wrote, one for each add note (kind 8334) of another app. With Amber, and a signer that asks each time, only on a press of SYNC QUEUE | the switch, with one line that says what goes out | the change waits on the device and the page says so; two in a row stop the automatic part |
| ✓ ALPHA ONLY. REMOVE FROM NOSTR beside that switch, offered while it is off | a closed kind 32334 `boostmebitch`, with no content; nothing when the relays hold none | yes | the button | "Not removed" |

### One choice for all posts

Chad, 2026-12-30: *"maybe a global setting with the 3 options so it's easier for people and then they
can fine tune it if they want"*, and "Perfect" to the picture. Settings › Nostr, "Public posts":
**"What I post to Nostr"** (My feed, Anonymous, None) sets boosts, streamed sats and playlists at once,
and **"Fine tune"** under it opens a table with the same three for each. Rules and words:
`lib/nostr-posts.ts` (no imports; `check:nostrposts`). The rows and their keys:
`lib/use-nostr-posts.ts`. The page: `<PostChoice>` (`e2e:nostrposts`).

- **The top holds no value.** It is read from the rows (`topOf`) and a press writes the rows
  (`rowUnder`), so the two cannot disagree. Never give it a key: the code that posts reads
  `bmb:share_nostr`/`_as`, `bmb:stream_record_as` and `bmb:nostr_send`, and nothing else.
- **Nothing new is posted before the person picks.** Somebody who never answered for a kind has None
  there. With only boosts going out no button is pressed, and the text says "Not picked yet" and what
  goes out now. A kind that cannot do what the top says is on None: a playlist cannot be anonymous, and
  with Amber streamed sats cannot go out in the person's name.
- **The text names every kind before the press, in every state** (`postsSay`), because the press is a
  yes for each. **A kind that is added later starts on None, also for somebody whose top choice is My
  feed**: their yes was for what the words said. No button is pressed then.
- **The text says what goes out, not what is chosen**, when "Name on streamed payments" makes it less
  (`goes`, as `recordAs` and `recordBy` have it, from the STORED choice), and the line below says why
  (`useStreamRecords`): at the row while the table is open, else under the text. With Amber a stored My
  feed goes out as Anonymous when the payments are Anonymous, so the row shows that.
- **The words speak of the post, never of the payment.** A streamed payment has its own name setting, and
  its default is the person's name and key. So "with no name and no key of yours" is said of posts only,
  and while the records are Anonymous and the payments are not, a line says that the people who are paid
  still see the name.
- **A press on what is pressed counts**: it asks a signer again after its no. A write that did not
  reach the disk says "This visit only". An "on" whose "Anonymous" found no room stays off the disk with
  it (`setBoostShare`): after a reload it would be My feed.
- **Where boosts are the only kind (www, Buddy, beta) the row "When I boost" stays** (`ONE_CHOICE`).
  Signed out there is one kind too, on alpha: the row "When I stream sats" (`<GuestStreamChoice>`).
- Favorites, mutes and the backups are no posts, and stay rows of their own.

### "Nostr settings": the switches of what goes out, and is read, by itself

Chad, 2026-12-20, asked for a more granular Nostr settings menu; it is Settings › Nostr (docs/ui.md, "The
settings page"). Two switches stop what the app sends AND reads by itself, each per account on one device
(`storage.nostrSync`, unset = ON): **Mute list** (kind 10000) and **App settings** (kind 30078,
`boostmebitch:settings`). Another device has its own, so the screen says "for this device".

- **Off means no read, no request to the signer and no publish of that event.** What the relays
  hold is left as it is. **Never "clear" the mute list there**: an empty kind 10000 wipes the
  mutes in Damus and Primal too.
- **The switch is asked at the moment of use, and again after every wait** (a relay read, an
  encrypt, a signature), because it can go off while a signer holds the request: `assertMaySave`
  and `stillOn` for mutes, `mayAsk` and `stopIfOld` for the settings. A mute that is stopped so ends as
  `SignStoppedError`, which says nothing, because nothing went wrong.
- **A change made while it is off waits on this device and goes out when it is on again**, after a
  read: mutes in `storage.muted.edits` through the usual `reconcileMutes` / `saveMuteList` path, so
  names that another app added meanwhile stay; settings in `storage.settingsWaiting`, each with its
  time and the value before it. **`applySyncedSettings` keeps the change that waits**, or an old copy
  turns "Private" back into "Public", **unless another device changed the same field later**: the
  copy is newer AND no longer holds the value from before the change. The date alone does not say
  so, because one date covers every field.
- **Settings go out only over a copy the app KNOWS, with every signer and at every change**
  (`hydrateSettings`): every relay it reached answered (`readSettingsToReplace`, the rule in
  `docs/claude-reference/relay-publishing.md`), and it opened the newest copy or there is none.
  What goes out is that copy with only the fields changed here in it (`sendSettings`). A read with
  a silent relay is made again after 2 s and after 8 s, for a change and for the switch turned on.
  Else the change waits. **The row says "not on Nostr yet" from the change until a relay has it**,
  so its text must be true while a send is on its way too. A
  load with nothing to send keeps the fast read, because a new device's favorites wait for it.
- **A boost with "Don't post" starts no send** (`boostWrites`, `stays`; on a site with a note of its own, so
  everywhere since 2027-01-01, `held` of that note does this): the wallet that it paid from is marked and kept, and goes out in the note of the next change that is no such boost, or when the switch
  comes on. The row says "not on Nostr yet" for it too. Without the mark a page load would put the old
  wallet back; with a mark that sends, "Don't post" would post an event.
- **A change is marked in `storage.settingsWaiting` BEFORE the publish**, always, and the mark goes
  only when a relay took it. A publish that fails leaves it, so the next load keeps the change over
  the older copy and sends it. One scheduler and one function serve every change, and the newest run
  stops the ones before it (`latestRun`), so a change made while a signer holds a request is in the
  next event. **So the newest run must always get to its send**: an older run that is faster may
  settle the copy (the newest one then uses that), but it never starts a timer (the newest one may
  have its next read on it). `clavesettings` has a step for each. **A run of an account that left
  stops before it counts as the newest**, and `lastDate` is per account: "Sign out anyway" leaves the
  timer running, so it can end under the next account on the same page (`settingsaccount`).
- **An answer that holds neither field is not the settings** (`openSettings` gives null). Amber
  answers through the clipboard and a decrypt has no shape to check, so digits or a signed event from
  before can be read as the answer. The change then waits, as after a no.
- **The signer opens each copy once** (`storage.settingsCopy`: the id, the date and the content of the
  newest one this device sent or opened). So a favorites choice costs a remote signer or Amber two
  requests, encrypt and sign, and a third one first, the decrypt, only when another device wrote the
  copy since. A page load still asks these two nothing (`unattendedDecryptOk`). Amber gets its own 60 s
  for that decrypt (`amberTrip`), a remote signer 30 s (`bunkerApproval`).
- **A favorites choice gets looser only on news** (`applySyncedSettings`): the copy says something
  else than the last one this device knew. For Amber and a remote signer the first copy they open is
  no news, because nothing says which of the two is older: this device keeps its stricter choice and
  the copy keeps its own.
- **A favorites switch that is put back is not a choice** (`tryFavoritesPrivacy`). The dialog
  stores the new mode before the move and restores the old one when the move is refused; recorded
  as choices, those two made an old "Public" the newest word over another device's "Not on Nostr".
  The settings half (the mark or the publish) runs only after the list has moved.
- **The account is asked too after every wait** (`mayAsk`). After a sign-out the active signer can be
  the browser's extension, and it is asked nothing for the account that left; the change waits for
  that account's next sign-in here.
- **Nothing may wait on a switched-off read.** The favorites of a new device wait for the app
  settings; `hydrateSettings` resolves at once when they are off.
- **A read that is off raises no notice** (`keepMutesHere`: `mutesSync` idle, no dot).
- **RESET TO DEFAULTS writes values and starts nothing**: what waited goes at the next load or the
  next change. It leaves the favorites choice and the backups on Nostr alone.

**A third switch, "Spark wallet backup", stops the sends only** (`docs/wallets.md`, "The backup
switch"): the sign-in still reads the backup, because it opens the wallet. The three switches are
per account on one device. The page says so under "More about what is sent"; Streaming sats, on Wallet and
payments, says it beside its switch. **The Spark switch shows on every account, also with an NWC wallet
connected**: a Spark wallet that is opened next sends its encrypted seed by itself, so the "no" must be
possible before (security review of #1110).

"Open private lists without asking" is `storage.listUnlock` (docs/signers.md), on Settings › Account
and key.

**Every REMOVE FROM NOSTR of this group is behind one row, "Copies on Nostr"** (2026-12-27): a switch
that is on says there to turn it off first.

**The site key never signs in place of a refused signature** (✓ for a refused playlist entry and
a refused boost note). A refusal is asked once: the remote signer's "approval pending" wait
(`withApprovalWait`) repeats one request inside `BUNKER_APPROVAL_BUDGET_MS`, with its STOP WAITING
banner, and a refusal it reads as final ends at once.

### The settings of a site

Chad, 2026-12-25: *"all the alpha settings to sync across devices, beta to sync across devices, and then www
to sync across devices. So that way if I'm testing something, it doesn't affect the main version of the app."*
**One note per site**: kind 30078, d `boostmebitch:settings:<site>` at the user's pubkey: `alpha`, `beta` or `www`.
Boost Me Buddy is `www` too, so a person who uses both has one note for the two. Alpha has it since 2026-12-25, beta
and www since 2027-01-01, after Chad tested it on alpha. `SYNCED_SITES` (`lib/beta.ts`) is the one switch: off that
list nothing of this runs, no listener, no read, no text on the screen. Which key syncs is the table in
[`storage.md`](storage.md). The switch is "App settings"; there is no second one.

`lib/nostr/site-settings.ts` holds the rules (pure, `check:sitesettings`), `site-settings-note.ts` the note and
the signer, `site-settings-run.ts` the controls and the disk, `components/nostr-auth/site-settings.tsx` the lines
and the window. `e2e:sitesettings` runs two devices.

**The note.** NIP-44 to the person's own key: `{ v: 1, site, app, set: { <name>: [<value>, <ms>] } }`. A name
that this version does not know is carried on, and so is a value it cannot use. A text it cannot read at all is NOT
"no settings": nothing goes over it. At most 100 shows with a speed or an order each, the newest ones: a remote
signer cannot take a longer text. Others see that a setting changed, and when, never which.

**The later change wins, for each setting.** Every value has the time of its own last change.
- A time more than 10 minutes ahead is a wrong clock and loses from every normal one. It is replaced only when a
  person changes that setting here: two devices that disagree about the time would answer each other for ever.
- **Two sends at one moment**: the relay keeps one event, so the other device's change is not in it. Each device
  reads again 5 s after its own send, and sends once more what the note lacks.
- A change is on the disk, and counted as waiting, before anything goes out.

**What is a change.** `watchSettingWrites` in `lib/storage.ts`: every setter passes `safeSet`, so no control has to
think of it. The runner reads the value back and compares; what it writes itself goes through `quietly`. "Keep my
place" alone is told by its switch (`placeChosen`), because it also stops by itself, which is no choice. **"Sync my
queue" is no field**, and its row says "this switch: this device only": coming on adds the device's whole queue to
the shared list, and it needs a signer test with another kind of event. A press on another device is a yes for neither.

**The first meeting.** A device with nothing changed takes the note with no question. Where a value that was CHOSEN
here stands against another one there, one window asks: the other device's settings, or this one's. It lists every
difference. **A device that streams sats, for all shows or for one, is also asked about another amount, or another choice of the two amounts, when
its own is the default** (`firm`): 10 sats a minute with the switch on is a choice about money, and the other
number would be paid at the next press on play. Nothing is applied or sent before the answer; closed, it asks again at the next load, and CHOOSE on
"Nostr settings" opens it. A setting that only one side has goes to the other with either answer. With no note yet,
the device sends all it holds, so the next one has something to differ from; one with nothing but defaults sends nothing.

**An amount that nobody agreed on here is asked about later too** (`unsettled`, `SiteRecord.settled`). A device can
join before a note names an amount, or start to stream after it joined, and its own default stands nowhere in `doc`:
the first note with 500 then won with no question (review of #1062). So a device that streams takes a rate, a
per-track amount or `streamUnit` (which of the two is on) from the note only when it agreed on one before: a press here, an answer, or the same
value. Otherwise the same window asks, for the amounts alone, and the other settings go on. An account that leaves this
device leaves its agreement too, so a sign-in on a device that streams by another amount asks. While an item is open
the answer starts at the next load, as every amount from another device: the window says so before the press, and
"Nostr settings" and the streaming window after it (`waitsHere`). After that a later change
of the amount comes in, as for every setting, and the streaming window says so. The default that `setOn` writes at the
press on the switch is no choice of an amount.

**Both amounts off (`bmb:stream_mode` = `none`, since 2026-12-29) stays on its device**, like the main switch, because
it is one: sent, a press here would stop the payments of another device, and a value from there over it would start
payments here with no press. So `none` is no value of `streamUnit`, no question is asked about it, and `staysHere` keeps
what stands here. `both` was a value on 2026-12-29 and 30, and a note or an older build can still say it: `readDoc` reads it as `rate`,
with the same time, so it is no change, asks nothing of a device that streams per minute, and is not sent again.

**A read that is not complete.** A relay that stayed silent is not "no settings": no first meeting and no send,
and two more tries. A newer note that did come is taken, because each setting has its own time.

**What arrives never acts.** No sound, and no speed under a playing item. The amounts of streaming, and the wallet that pays, wait
while the streaming engine of this tab has an item (`engineBusy`; another tab of the same browser is not seen, and the
wallet and the name are read from the disk at each payment): a change is that engine's sign to settle and to try a failed
payment again, and both need a press on this device. Until then the screen shows the old number, which is
the one that is paid, and the same two lines name what waits: the amount, the name, the wallet. **"Anonymous" and
"None" on streamed sats do not wait**: the engine reads the name at each payment, and less is shown at once. The wallet also
waits while another window is open, because a zap takes it at the press. Streaming on or off is no field.

**What a boost with "Don't post" writes stays here** (`boostWrites`, `SiteRecord.held`): the wallet that paid and
the "From" name. SEND saves both by itself, so the boost sent an event 6 s later. They are kept with their time, start
no send, also not when another device's note comes in, and go out in the note of the next change that a person makes,
or at SYNC NOW or the switch turned on (`freed`). The line above that button counts them. The press on "Don't post"
itself is a setting, and it does sync: else the person's other device would go on posting. Its note goes out about 6 s
after the press with every setting as it is then, so a boost sent within these seconds has its wallet and name in it.

**What is no choice.** `keepStreamName` writes the name when a boost choice changes, and a signer test that a person
stops turns "Keep my place" off here: neither is recorded, or it would undo a choice of another device. A value that
the note cannot hold (a "From" name of more than 100 characters) stays on its device, and nothing replaces it.

**The signer.** By itself only one that answers by itself (`siteSigner`): the key this app keeps, or a remote signer
or an extension that passed the test. The first SYNC NOW is that test. "Keep my place" had the same one, with the same
kind of event, so its yes counts. Every other signer, and Amber always, is asked by SYNC NOW alone: a decrypt when
another device wrote, an encrypt and a signature when something waits. The answer in the window of the first
meeting is a press too, so what it chose goes out with it. Each failure has its own line: no signer to ask, a signer
that gave nothing, a relay that stayed silent, relays that did not take the note. Two failures in a row stop the asking by
itself, and SYNC NOW stays. When the app comes to the front it reads the relays (not two times in 5 s), and the
signer hears of it only when the note is new. A day of six changes in four sittings is 11 requests on both devices
together; with "Sync my queue" on, and ten changes of the queue beside four sittings, 29 (`e2e:sitesettings`,
`day` and `queue`).

**The shared note on such a site.** `boostmebitch:settings` still carries the favorites choice, with every rule of
the section above. Its `railPref` is the last wallet from before the site's own note: not applied, not changed, and carried as it stands
(`SETTINGS_SITE` in `settings-backup.ts`). REMOVE FROM NOSTR beside "App settings" empties the site's note and leaves
the shared one, and says so. Another device that finds it empty, also one that is new here, sends nothing for that: the note fills again with
the next change of a setting, or when the switch comes on.

**Another account.** The records are per npub, and a send names its owner. See "Device-wide keys and accounts" in
[`storage.md`](storage.md). The store hears of a sign-in before `storage.npub` has the account, so the runner starts
a microtask later: at once, it found nobody signed in and left the last person's settings. RESET TO DEFAULTS is a change like any other here, so it reaches the other devices, and
its text says so.

### Now playing on another device

Chad, 2026-12-25: *"I was listening to Homegrown Hits on my phone in the car, and I hit pause, and now
I'm at my Mac Mini, and it would be cool to go to boostmebitch.com and pick back up on that. Not sync
across all episodes or whatever, just sync what you're currently listening to."* Part of #471. One item
and its place, no list, no history, no PLAYED marks. The switch is "Keep my place on my other devices" on
"Nostr settings" (the row says "My place in an episode"), **off until it is turned on**. It is a field of the site's
settings note too: with "My settings" on, it comes on by itself on the person's other devices of that site whose signer
answers by itself. **`PLACE_SYNC_SITES` in `lib/beta.ts` is the one
switch: every site since 2027-01-02**, after Chad's test on his iPhone and his Mac on alpha. Off that list nothing
shows, reads, writes or signs. All sites share the one note, so alpha and the main site are two devices too.

**The app ASKS before it takes the other device's item.** Chad, 2027-01-01: *"since we're saving that like
current playback position, when I switch devices, could we have a pop-up show up saying you were listening
to this on a different device, and do you want to pick back up with that episode?"* Until then the item
came into the player by itself, paused. **Never after a plain reload or reopen on the same device**: there
the bar holds the item, PAUSED, with no question (Chad, 2026-12-22, of a Continue button: *"I hate that.
Can't the user just hit play?"*). "The pop-up" below has the rules.

`lib/now-sync.ts` holds the rules (pure, `check:nowsync`), `lib/nostr/now-playing.ts` the note and the
signer, `lib/now-sync-run.ts` the part beside the player, `components/other-device-card.tsx` the pop-up.
`e2e:nowsync` runs two devices of one account.

**The note.** Kind 30078, d `boostmebitch:now-playing` at the user's pubkey (not per brand, as the
settings backup), content NIP-44 to the person's own key:
`{ v: 1, feed, item, t, d, at, app, end? }`: the feed guid, the item guid, the place and the length in
seconds, when it was listened to (unix seconds), the app, and `end` for an item that played to its end
with nothing after it. **Others cannot read it, but they can see WHEN the person listens**: the `d` tag
names the app and the date is public. The row says so. **The two guids name the item and nothing else does**: title, art, audio address
and value block come from the feed on the device that reads, never from the note. NIP-78 kinds are not
for exchange between apps, so this one stays ours for the test. The fields are ones every Podcasting 2.0
app knows, so they can move to a shared kind once PC20-Nostr has a spec for it.

**Which device is newer: the time of the last LISTENING.**
- `bmb:heard` is what this device played last (5 s of real playback, a clip does not count). Opening the
  app, a restore, the pop-up and a PICK UP write no listening and send nothing. After a PICK UP the record is
  the other device's, with ITS time, until 5 s have played here.
- **Never "further on wins".** A person who went back on purpose listened later, so the earlier place
  is the one asked about, and `takePosition` writes it past the rewind guard of `lib/resume-position.ts`:
  that guard is about a playhead that nobody moved.
- **The event's `created_at` IS the time of the listening**, so a relay refuses an older place by itself
  (NIP-01), also from a device that was offline for a day.
- A time more than 10 minutes ahead is a wrong clock: it is ignored, and nothing is sent over it, because
  only a date still further ahead would replace it.
- Before a late send, or the first one of a visit, the app reads the relays. **No good answer is not
  "nothing there"**: then it keeps what it has and sends nothing.

**When it writes.** A phone can freeze the page right after a pause on the lock screen, and a remote
signer needs two round trips. So it also writes while it plays: one note in 2 minutes (#523), about 30
an hour, 60 requests to the signer. Two minutes is then the most that a person hears again. A pause, a page
that hides, and an item 30 s after the last note write at once. A note that failed goes out when the app
is in front again, if nothing newer is there.

**How much that is** (measured 2027-01-02): 30 notes in an hour of one episode, 36 with a pause every 5 minutes, 51 with
songs of 3.5 minutes, 60 at the most. A note is 0.7 to 0.8 KB. The app's own relay takes 120 an hour from one person. Its
software, with its real rules in a container with the memory and the CPU of the server, took the notes of 1,000 listeners
with an answer in 60 ms; at about 4,000 its CPU was full and an answer took 0.5 to 2 s. **Three limits come before that:**
400 open pages at the same time (each page holds one socket, with the switch on or off), 600 events an hour from one
internet address (20 listeners behind one), and 300 new people a day. Past each one that relay says no or is not there.
The note goes to the other relays, the place still moves, and the person sees nothing.

**When it reads.** At the start, after the device's own item is on screen, and when the app comes to
the front. It asks only while nothing plays and the person has not moved the playhead or picked
something since the read began. A note that this device sent or opened (`bmb:now_copy`), or that is
older than its own listening, is not opened: a return with nothing new costs the signer nothing.
One look for each return. **A phone that was locked has a dead link to a remote signer** (Chad, 2027-01-02:
"when I unlocked it, it didn't sync back up"), and a request before that link is built again has no way back. So the
look waits for `checkSignerLink({ join: true })` before it asks the signer, also when the rebuild is already at its
`connect`. With no link, or no answer of a relay, the same look tries again after 4 s and 15 s. After a no, or a silence of
a signer that is there, it does not. A request that went to a link which was replaced meanwhile is no strike.

**The pop-up.** A small dark window in the middle of the screen with a yellow line around it, over a dimmed
page: the art (88 px) beside the episode, the show and "Left off at 27:25 on another device", and under them
PICK BACK UP, the one yellow fill, and CANCEL. It is a `<ModalShell>`. Chad chose its weight on 2027-01-01 in
two steps. A card on the player bar was too quiet: *"it needs to be a little more obvious because … it blends
in with the site"*. A full yellow pop-up with large art was too loud: *"i like that but its a bit large and in
your face"*. The middle of the screen, the dimmed page and the line make it stand out, not its size.
With 200% text on a phone of 375 x 667 the art goes, so the place stays in sight. On a smaller screen and in
landscape the words scroll at 200%; up to 150% all fits. The buttons are always in sight.
- **It opens by itself, so it must take no tap that was meant for the page.** It waits for 0.7 s with no
  touch, key or wheel (5 s while a text field has the focus), and until no window and no menu is open and no text stands unsent in a box (a chat message). The
  full-screen player is no reason to wait, it opens over it (Chad: *"it should just be like right in the middle
  of the screen"*). It does not open on the settings and admin pages. Its buttons, Esc and the press beside it
  answer only after 0.6 s, and the focus is on the card, not on a button (`focusCard`), so an Enter or a Space
  that was on its way answers nothing.
- **It can come late.** Mostly 2 to 4 s after the app opened; up to half a minute when the signer must wake
  up first or no relay answers the first time. When it opens it looks again (`openOffer`): somebody who
  plays, or moved the playhead, since the read began is not asked.
- **Before an answer nothing changes**: not the player, not `bmb:resume` or `bmb:heard`, and no event goes
  out, also not the copy of the note to a relay that is behind (`repairNowPlaying`). Only the opened note
  is kept (`bmb:now_copy`), so the signer is not asked again.
- **PICK UP plays at once** (`pickUp`). The item is read from its feed BEFORE the pop-up opens, because an
  iPhone gives sound only to a `play()` in the task of the tap. An item that cannot be read gets no pop-up.
  The same item on both devices moves only its place, and that is rendered BEFORE the play (`flushSync`), as a
  jump that waits for it (`requestSeek(t, true)`). **Nothing is heard until the jump has worked** (ui.md, "A jump
  is done when the element says `seeked`").
  Another item leaves the old one its place in `bmb:resume`. For streaming sats the tap is a press on ▶.
- **CANCEL marks that one note, and so do Esc and a press beside the pop-up** (`kept` in `bmb:now_copy`): it is not asked about again, also not
  after a reload. The next note has no mark, so a later listening over there asks again.
- **▶ on the lock screen is a no too**, once the pop-up is open. Before that it is only a person who is busy:
  the question is dropped with no mark. A sign-out, another account and the switch turned off take it away with
  no mark.
- **No pop-up when there is nothing to choose** (`worthAsking`): the item ended there with nothing after
  it, or this device holds the same item less than 15 s away. The same song is never a choice: it starts
  at 0:00 on each device.
- **Known limit:** the note does not say which device wrote it. A sign-out takes this device's own
  record away, so after a new sign-in on the same device the pop-up can ask about what was heard here.

**Which signer.** The switch is the person's yes for this one event, so `testSigner` runs when it is
pressed: the three requests two times, the first with time for a person to approve, the second faster
than a person can. Nothing is published. A signer that passes may work with nobody there; afterwards each request goes out
ONCE (`askSignerOnce`: no re-issue on "not yet", no approval banner) with a limit of 10 s for a remote
signer. Two failures in a row stop the switch and its row says so. A failure counts only when a relay
answers and a remote signer still answers a `ping`: no network is not a no. **Nor is a remote signer
that is not connected yet**: the item is on screen before the page load has connected it, so a send
waits for it (`signerReady`), and gives up with no strike when it does not come.

| Signer | What it gets |
|---|---|
| Remote signer (NIP-46) that approves by itself | works |
| Remote signer that asks each time | stays off, with one line that says why |
| Amber over NIP-55 | no switch: it would open as an app each time |
| Browser extension (Sidecar) | works when it is set to allow; else as "asks each time" |
| The key this app keeps | works, nobody is asked |

**What is not synced:** a live show, and a feed that Podcast Index does not know by its guid, whose address can be
private. Such an item still counts as this device's listening, so an older note does not push it out. A
song comes back alone and at 0:00 (docs/ui.md, "A resume keeps the list"), and this device's own list
for it stays. A list that does not hold the item goes at PICK UP, as when a person picks another item.

**Streaming sats stay on the device where the listening was.** The pop-up changes nothing, PICK UP is a
press on ▶, and the payment code is not touched (`check:nowsync` refuses an import of it here).

**Sign-out and another account** (`forgetSyncedItem`, beside `forgetPlayList`): the records go, and with
the switch on the item leaves the player and the disk too. An item that still plays goes on, but its
listening is written for nobody (`heardForeign`).

### Clip bookmarks on your other devices (ALPHA ONLY)

Chad, 2026-12-29, of the bookmarks for a clip (docs/ui.md, "Bookmarks for a clip"): "Sinking would be
nice" (syncing), and "Yes" to one encrypted list on his own relays with a switch that is off until he
turns it on; "That works" to kind 30078 with a label of its own. The switch is "Sync my bookmarks" on
Settings › Nostr, per account and per device. Behind `IS_ALPHA`: elsewhere nothing shows, reads, writes
or signs.

`lib/community/bookmark-rules.ts` holds the merge and the text (`check:bookmarksync`),
`lib/nostr/bookmark-list.ts` the note, `lib/bookmark-sync-run.ts` the reads and sends. The signer goes
by the rules of "Now playing on another device" above (`quiet-signer.ts`): only one that answers by
itself, never Amber, two failures in a row stop the switch. `e2e:bookmarksync` runs two devices.

**The note.** Kind 30078, d `boostmebitch:bookmarks` at the user's pubkey (not per brand), NIP-44 to the
person's own key: `{ v: 1, app, shows: [[feed guid, title]], marks: [[id, at, back, t, index in shows,
item guid, length, 'main' | 'alternate' | '', title]], gone: [[id, at]] }`. It goes to
`resolvePublishRelays`: the person's write relays and the app's default ones. **Others cannot read it, but they can see that the account saved something, and when.** The
row says so.
- **No address is in it**: an enclosure or picture address can hold the key of a private feed. The device
  that reads finds the file, the video (the note says which one) and the cover through the two guids.
- **A show that Podcast Index does not know stays on the device**, as it can be a private feed. My clips
  counts those. One that is in the list already stays in it.
- **40,960 bytes at most, counted with each `?` escaped: what a remote signer can sign** ("Size" above).
  Rows are arrays and each show stands once, so 200 bookmarks fit. The oldest removals and the titles of the
  oldest rows go first; if it is still too big, nothing is sent and My clips says so. What a relay gives is bounded too (400 rows, the length of each field), and a note that cannot
  be read, or one with a later `v`, is never written over.

**The merge** (`mergeBookmarks`): for each id the LAST act wins, made, removed or put back; at the same
moment removed wins. So one added here and one removed there are both kept. A removal is told for 180 days
(150 at most, 50 when the list is full), **and always when the list that is replaced still has the row**: the
device that sent it does not know, and would send it again without end. An old one gets the date of now then, or
a third device that writes next leaves it out before the first one has read it. An act is dated after the one it answers, so a wrong clock cannot hold a bookmark. Never
drop a row for a date in the future: the other device would send it again, without end.

**When.** At the start, when the app comes to the front, when My clips opens, and 10 s after the last
change (at once when the app goes to the back), so a signer is asked once for some taps. **The newest list is read before each write, and a read
that proves nothing writes nothing.** After a send it looks again in 20 s: two devices that wrote at the
same moment both hold all of theirs. `sameBookmarks` compares the rows, not the titles, the removals or the app's
name: how many of those fit differs between devices, and they would send to each other for ever.
`check:bookmarksync` plays 300 rounds of devices that were away and wants silence at the end. 30 sends an hour
at most. `bmb:bookmark_copy` keeps the last opened note, so nothing new costs the signer nothing.

**Whose list.** With the switch off, bookmarks belong to the DEVICE (`bmb:clip_bookmarks`), signed in or
out. **Turning it on moves them into the account's list on this device** (`bmb:clip_bookmarks:<npub>`),
also those made while signed out; turning it off moves the list back to the device. So a signed-out
person, and another account, see only those of the device (`owner` in `lib/clip-bookmarks.ts`) **while the
switch is on**; off again, everybody who uses that browser sees them, and the row says so. A switch that
stopped, and one with Amber since, has TURN SYNC OFF. The
account's list stays on the disk at a sign-out, as its queue does.

**REMOVE FROM NOSTR** (while the switch is off) writes an empty note. A device that knew a list with
content then turns its switch off and keeps its bookmarks; one that turns it on later starts a new list.

### The queue on your other devices (ALPHA ONLY)

Chad, 2026-12-25, to the plan of #523: *"yes to that plan"*, and to its order (own devices first, add
notes from other apps last, alpha only): *"yes, send that order to bob"*. The switch is "Sync my queue"
on "Nostr settings", per account and per device, **off until it is turned on**, behind `IS_ALPHA`: on beta
and the main site nothing shows, reads, writes or signs. The queue screen did not change: add, move up
and down, delete, clear.

**The format is not ours alone:** PC20-Nostr `pc20-queue.md`. A change of the format or of its cycle is a
PR there first.

**One queue per app** (Reed's proposal on #523; Chad, 2026-12-25, 20:17: *"Yes"*). The list is kind 32334,
addressable, and its `d` tag names the app that owns it: `boostmebitch` here, the same on every site of this
app (**not per brand**, or the two sites would hold two queues). Only that app writes it. Kind 32334 with
another `d` is another app's queue: every read, the subscription and the filter name the `d`
(`isOwnQueue`), and one that comes in anyway is dropped.

| File | What it holds |
|---|---|
| `lib/queue-sync.ts` | the rules, pure and import-free: `plan`, `mayPublish`, `settle` of the spec (`check:queuevectors` runs its vectors on this file), and this app's half: a change on screen as a line of the log (`logChange`), a list as rows again (`joinRows`). `check:queuesync` |
| `lib/queue-log.ts` | the store's hook: `persistQueue` logs the change in the same step that writes the queue |
| `lib/nostr/queue-list.ts` | the event, the relays and the signer |
| `lib/queue-sync-run.ts` | the cycle, its timers, the rows that load, the switch |
| `lib/nostr/quiet-signer.ts` | asking a signer with nobody there, shared with the now-playing note |

**A device sends its CHANGES, never its list.** Each add, move and delete is a line in `bmb:queue_log`. A
cycle reads the newest list from the relays, puts the lines on top, shows the result and sends it. So an
old copy on one device cannot bring back what was played on another, and two changes at the same moment
both hold. A line goes only when the relays have shown it back for 30 seconds. **The first time is the one
exception**: when the switch comes on, each row of the device is an add under the list that is there. An
old queue can bring back finished episodes then, once, and Up Next says how many came.

**In doubt, the row stays and nothing is written:**
- "None" is believed only from at least two relays that answered (one, when there is only one), and every
  relay it reached. Else the queue stays, and the page says "No good answer from your relays".
- A list older than the newest one this device knows (`bmb:queue_mark`) is no news. When a minute of reads
  shows only that, the known one goes out again as its own signed bytes, with no request to the signer.
- A list that does not open, or with a date in the future, is never written over.
- **A newer list that only the subscription brought counts as read.** Without that, a cycle planned on the
  older one, and the signed result was thrown away each time (`mayPublish`): two signer requests every few
  seconds, without end (`e2e:queuesync`, `races`).
- **REMOVE FROM NOSTR works also when the relays lost the newest list:** the closed one goes over `bmb:queue_mark`.
- **What the queue holds is never cut.** `LISTEN_QUEUE_CAP` (50) refuses an add by hand. A join can be longer.
- `bmb:listen_queue` on disk, not the store, is what a cycle joins with: another tab may have added a row
  that is on this device only (`rowsNow`). The switch reads its first log from there too.
- A row whose add has not gone out never leaves the screen, also when the list has no room for it.

**An item is its show guid and its item guid.** Two shows can use the same item guid, so the queue finds its
rows with `queuePlace` (`lib/util.ts`). `epKey` itself did not change: marks on disk are made of it.
Titles, art, audio address and **the value block come from the feed on each device, never from the event**
(`loadRow`). An item that does not load keeps its row, with "Could not load.", RETRY and ✕, and no walk of
the queue plays it.

**What stays on its device**, with "this device only": a live show, an item with no guids, a feed opened
by its address (`syncPairOf`), and a show that Podcast Index does not know by its guid, which can be a
private feed. The last is asked in the same step that makes the plan (`decide`), also for a row that came
while the signer worked: a set that was read once at the start let such a row out. No answer is no yes: the
item waits. An item that a list holds already needs no question. With a signer that only a press asks,
Podcast Index is asked at each change, so the rows say it before the press.

**It never touches the sound.** What plays goes on, also when another device deleted it. A list starts
nothing and changes no payment (`check:queuesync` refuses both by source).

**When.** 3 seconds after a change (several go out as one list), at the start, when the app comes to the
front, and when the relay subscription tells of a newer list. After a send it reads again at 5 and 34
seconds, with no signer. One cycle at a time in all tabs (`navigator.locks`), 60 lists an hour at most in each tab, and one that
was signed and thrown away counts. The timer is a plain `setTimeout`, an exception to "a new delayed publish
uses `createScheduledPublish`": the change is on disk by npub and goes out at the next sign-in, so a
sign-out loses nothing and need not ask "Still saving".

**Which signer.** `testQueueSigner` runs at the press on the switch, as for the now-playing note, with an
event of THIS kind: an "always" in a signer can be for one kind. A signer that answers by itself: `on`. One
that asks, and Amber: `press`, where only SYNC QUEUE asks and one press reads, joins and sends everything.
Two failures in a row: `stopped`. Changes are still logged then, the button works, and TURN SYNC OFF is the
way out that needs no test.

A day of 5 finished episodes, 3 adds and 2 changes by hand is 20 requests on the device that changed, and
one on the other device for each time it looks (`e2e:queuesync`, `day`).

**Off** for one device: nothing is read or sent, and its queue stays. **REMOVE FROM NOSTR** writes a closed
list: each other device stops, keeps its queue and says why. **Sign-out and another account:** the log, the
mark, the switch and the queue are all by npub, so nothing goes to the next person. A guest's queue goes
under the account's own at sign-in while the switch is on; without it, only an empty account takes it.

**Relays:** the person's publish relays, with nos.lol, relay.primal.net and relay.ditto.pub. They are the same on each device, so the devices always
meet on them. Never a relay of coinos.io.

**relay.onlyboosts.social is one of them too, of the queue's kinds for 32334 and 8334 only** (Chad, 2026-12-25, 20:19, to
"Do you want to let the queue use Reed's relay?": *"Yes"*). Its policy refuses a kind that it does not know,
until Reed allows it, and on a read it only answers "none".

**A relay that does not take the kind is as if it were not in the set** (the spec, "A relay that refuses"):
else its "none" makes an empty queue look proven, it is "behind" at each read and gets the same list again,
and no change is ever final. `relayWord` keeps each relay's last word in `bmb:queue_relays`: any `OK false`
is a no, `error:` and `rate-limited:` only the second time in a row, and no answer at all says nothing. **Its
"none", its silence and its "no" do not count, an event that it holds does** (`gather`), and a read waits 1 s
at most for it. It is offered each NEW list once, and its first yes brings it back. One that says yes and
does not hold the list after a second send refuses too (`keepsNothing`). When all of them refuse, the next
start of the app forgets it (`forgetNoes`). Reed's relay starts as
one that refuses. The listener sees no error while another relay takes the list.

#### Add notes from another app (kind 8334)

One press of "+ Queue" in another app of the same person is one small private event, for example on
onlyboosts.social. It asks this queue for one episode, at the bottom or **right behind what plays**. This
app reads the notes and never writes one. Rules: the spec, "In the queue app". All in
`lib/queue-sync.ts` (`candidates`, `apply`, `notesToOpen`), so the vectors run on them.

- **They come by the subscription, 30 days of them at each opening**, and SYNC QUEUE reads them once at the
  press. No read of them needs trust: one that is missed comes later. So a relay that refuses the kind is
  asked too.
- **An entry and its `taken` tag are one event.** The tag is what keeps an episode away that was played or
  deleted after the press. A new press for the same episode is a new note, and brings it back.
- **The signer opens each note once** (`bmb:queue_notes`), only one that this list did not take, and only one
  that has the form of a NIP-44 text. **Only the newest 300, the number that the device remembers**: it asked
  for the others again each second (found in review, 2026-12-26). With nobody at the screen 60 in an hour,
  with a press ten.
- One that does not open comes after the newer ones, and is asked again after 5 minutes, after three times
  once a day. A press asks each time, and a signer that is not there (no answer to a ping) does not count.
  **It is no strike and stops nothing**: else one broken note would turn the sync off. The signer's silence
  counts at the list itself. Up Next says that something is not read yet, as long as that is so: a "Done"
  after the third no would hide a lost episode.
- **Only the text of an add note for this queue stays on the device** (`noteText`). The wallet backups are
  encrypted to the same key and their ciphertext is public, so an app that may sign for the person could put
  one into a note, and the seed words came to rest in `localStorage`. The text of a list that does not parse
  is not kept either (`bmb:queue_mark`).
- **A random 1 to 5 seconds before the cycle**, so a second open device finds the note taken. An add costs
  one request to open it and two for the list, and one or two on each other device. When two take it at one
  moment, the relay keeps one list and the entry is there once.
- **"next" goes behind the first entry when that one is in this device's player**, playing or paused, else to
  the top. A start is a line in the log for that reason, also when the row is the first already
  (`Change.still`): a "next" pressed before the start of the next episode lands behind it. Such a line is no
  change that waits: the page does not count it, and it starts no cycle.
- **A deletion from before the press does nothing once another device took the note** (`isOutdone`, vector 65).
  A phone that comes back online has the list before it has the note. So such a deletion waits, and its row
  stays, until the note is read or no relay has it (`removalsInDoubt`). Without that, the old deletion went
  out first and the episode was lost (`e2e:queuesync`, `notes2`).
- A full queue (50) takes no more: the note waits, Up Next says how many, and a deletion lets it in (with a
  signer that asks each time, the next press).
- The row says "Added from" and the name that the other app gave itself: text, at most 40 characters.

## Site Nostr identity (boost notes for signed-out users)

Since Lightning and Nostr are independent logins, a signed-out boost would otherwise never reach Nostr. The **site owns one persistent Nostr identity** that signs the note on the user's behalf, so "Share on Nostr" is usable when signed out.

- **`SITE_NOSTR_SK` is a server-only secret** (nsec or 32-byte hex), read only by `lib/nostr/site-key.ts` (`siteSecretKey()` / `sitePubkey()`) — **never** `NEXT_PUBLIC`, never shipped to the browser (a signing key in the bundle is extractable by anyone). Absent/malformed → the feature is off. Set in Vercel (Production) + `.env.local`.
- **Signing is server-side.** `app/api/nostr/site-sign/route.ts` accepts an unsigned kind:1 template and **validates it's a boost note** — kind 1, required `⚡ Boost ⚡` content prefix, `t:boostagram` + `t:value4value`, `created_at` within ±5 min for a bare template (a stamped one is bound by its stamp instead) — bounding the signing oracle so it can't sign arbitrary events as the site. 503 when unconfigured. **The tag caps bound size, not just count**: `MAX_TAGS` limits how many, `MAX_TAG_ITEMS`/`MAX_TAG_ITEM_LEN`/`MAX_TAGS_TOTAL_LEN` how big. That gap mattered because the content-prefix check constrains only `content`, so tags were the way to get attacker-chosen text signed under the site's NIP-05-verified identity. Real boost notes are ~10 short tags totalling ~600 chars, so the limits sit far above anything genuine. **`ALLOWED_TAG_NAMES` is fail-closed, so a tag `buildBoostNoteTemplate` starts emitting must be added here in the same change** or every site-signed note fails — `imeta` is the one that has been added since, capped at one because the tag carries a URL each reader's client will FETCH, and an unbounded list turns one unauthed POST into a signed instruction to load N attacker-chosen hosts from every reader's device.
- **Client path:** `publishBoostNoteViaSite()` builds the same template as `publishBoostNote` (shared `buildBoostNoteTemplate`), pays its stamp (1% of the boost) and POSTs `{ template, stamp }` to the route — the note brand's own deploy's routes, `${brand.origin}/api/nostr/site-stamp` and `/site-sign`, for a note in the other brand's words (above) — any stamp failure signs the same template with a one-time key instead (`docs/security.md`, "The stamp") — then publishes the returned signed event via `publishSignedEvent` to `DEFAULT_RELAYS`, with `BOOST_NOTE_RELAY` and `OWNER_RELAY` beside them — `opts.relays` overrides both for a test's local relay only, and both modals leave it out. It is an option, never `args.relays`: that field names a self-signed note's relays. Branch in both modals: the user's own key only when signed in **and** `storage.shareNostrAs` is `'self'` (default); the site key when signed out or the user picked "Post via boostmebitch.com". Publish failures are swallowed — the boost still pays.
- **Share UI:** `<ShareNostrPicker>` (`components/boost-modal/share-nostr-picker.tsx`), shared by both modals. Signed in → one compact pill row (My feed / Anonymous / Don't post, same pattern as the rail picker) with a single description line, persisted as `bmb:share_nostr` + `bmb:share_nostr_as`; on Anonymous, a listener who can stream gets a second line, that streamed sats have their own choice ([`streaming.md`](streaming.md), "Whose name a streamed payment carries"); signed out → a two-state checkbox.
- **NIP-05:** `app/.well-known/nostr.json/route.ts` maps `_@boostmebitch.com` to the site pubkey **derived from `SITE_NOSTR_SK`** so it can't drift. CORS-open per spec, served by the Next app (nothing to configure at the registrar).
- **Profile:** `scripts/publish-site-profile.mjs` publishes/updates the kind:0. One-off: `node --env-file=.env.local scripts/publish-site-profile.mjs`. Edit `PROFILE` and re-run (kind:0 is replaceable).


## Feed loading (`useNostrFeed`)

`lib/nostr/use-feed.ts` is the stale-while-revalidate hook behind global + per-podcast feeds:

1. **Cache always paints first.** `storage.feedNotes.get(cacheKey)` returns whatever's there regardless of age (no TTL gate), set into state synchronously in the mount effect.
2. **Full fetch on every load, with one pause on Home.** Mount and user-triggered `refresh()` both do a full relay fetch (no `since`). **The exception is a return to Home within 60 s of the last full read** (`revisitPauseMs`, `lib/nostr/feed-pause.ts`, 2026-12-21): it paints the cache and asks nothing, because each return read the whole feed from five relays again. Somebody else's new note can then show up to a minute late, counted from the START of that read. It never holds back what somebody asked for: REFRESH reads, a page reload reads (the record is in memory only), and **`publishSignedEvent` ends every pause for a kind:1, before it sends and again when the relays have answered**, so a boost, reply or quote of one's own is read on the next return. An empty answer is not recorded (offline looks the same). Only the Home feed passes the option; a new surface that passes it inherits all of this. Pinned by `npm run e2e:feedpause`. Stale cached state is replaced, not merged — simpler, and stale notes can't block new relay activity.
3. **No auto-refresh.** Mount + user click only, never a timer. Local mutations (e.g. `boostsTick` after a sent boost) intermix client-side, not via re-fetch.
4. **The relay pass commits SEVERAL times — roots, roots again as their profiles land, then the assembled tree.** `assembleNotes` hands its top-level notes to `FetchOpts.onRoots` the moment the kind:1 scan returns, before the reply / profile / quoted stages, and `useNostrFeed` commits that. Everything after that line is enrichment: it changes what a note *shows*, never which notes exist. Holding it all back until the last stage is why a relay-only load painted nothing for the whole chain while the notes themselves had arrived at the first stage. It lives in `assembleNotes` — the one funnel all six fetchers pass through — rather than at each call site, for the same reason `recordLivePlay` lives in `setTarget`. **Only the three FEED fetchers pass it**; `fetchBoostsSentBy` / `fetchBoostsReceivedBy` end with `notes.filter(n => n.isBoost)`, and `isBoost` for a Fountain wrapper is adopted from a quoted kind:9735 that is not fetched at root time — so emitting there would publish notes the final answer excludes, and `mergeNotes` unions rather than replaces, so they would never leave.
5. **`loading` means "nothing to show yet", not "a fetch is running".** It is cleared on the FIRST commit from any source. It used to be cleared only in the relay pass's `finally`, which made it a claim the screen contradicted: measured on production 2026-08-25, the feed painted from the index at 387 ms and the refresh control read `loading…` and stayed DISABLED until 22 686 ms. An early clear is safe only because `mergeNotes` unions by id — a later answer can add to what is on screen but can never take it away.

### The profile stage runs BESIDE the reply tree, not behind it

`assembleNotes` used to read: scan kind:1 → paint the roots → **await the whole
reply forest** → then fetch kind:0. Nothing about a profile lookup depends on a
reply, and the authors of the top-level notes are known the moment the scan
returns — but the `await` sat between them, so every avatar and display name on
the home page waited out a query with no relationship to it. The tree is a BFS
that runs one relay round PER DEPTH LEVEL in series, each with its own
multi-second ceiling, which is why the feed could sit on bare npubs for tens of
seconds after the notes themselves had painted. That is the shape the "profiles
load slowly" reports were describing.

The root authors' kind:0 now starts immediately and runs alongside the tree, and
`fetchProfiles` takes an `onPartial` callback so the roots repaint when the
FIRST kind:0 pass lands rather than waiting on the NIP-65 outbox fallback that
only a minority of authors need. Three things make that safe, and none of them
is obvious from the call site:

- **The prefetch is awaited before the second batch, not raced with it.**
  `fetchProfiles` reads the per-pubkey cache first, and the prefetch has been
  writing into it for the whole length of the tree, so the batch that picks up
  the reply authors queries only the authors the tree just introduced. Racing
  them would ask the same relays for the same authors twice.
- **Its rejection is caught where it is created**, not where it is awaited. It
  is created before the tree and awaited after it, so an unhandled rejection in
  between would reach the tab's error handler rather than this call site — and a
  profile lookup is never a reason to fail a feed.
- **A repaint has to earn its place.** `paintRoots` counts how many roots it can
  name and returns early when a later call cannot name more. `noteFromEvent`
  builds fresh objects every time, so `<NoteCard>`'s memo cannot absorb a
  no-change repaint — it is a full feed re-render for nothing. The first paint
  is exempt: it is the one that puts the notes on screen.

**And `mergeNotes` merges field by field rather than replacing on id, which is
what makes any of this safe to do more than once.** The passes do not arrive in
order of how much they know — the index answers in tens of milliseconds with
profiles and a whole reply forest, and the relay pass then paints its top-level
notes seconds later carrying neither. Replacing on id made that a downgrade the
reader watches happen: an avatar and a thread that were on screen vanish, and
only return when the last relay stage finishes. A kind:1 is immutable, so the
copies differ only in how much enrichment ran; `richer` therefore keeps the
newer copy but takes `author`, `replies`, `amountMsat`, `isBoost`, `mentioned`
and `quotesResolved` from whichever copy actually has them. `isBoost` matters
most — it gates `noteHasSubstance`, so losing it takes the whole note off the
feed.

### Many authors is ONE query — `fetchProfilesFor`, never `fetchProfile` per pubkey

`fetchProfile` opens **a subscription per relay** rather than a `subscribeMany`,
and that is deliberate: the per-relay `reached`/`answered` counting is what makes
its `trustworthy` flag mean anything (see `perRelayRead`). It is the right shape
for one pubkey and the wrong one for twenty. `<NostrLiveStreams>` resolved its
hosts with a `fetchProfile` per host inside a `Promise.all`, so a row of
twenty-odd streams opened roughly five times that many concurrent REQs across
five sockets. Relays cap concurrent subscriptions per connection and drop the
overflow **silently**, so the hosts that lost the race did not resolve late,
they did not resolve at all — and the `await` then sat on the slowest of them,
leaving a bare npub where a name should be on the first thing the home page
paints.

`fetchProfilesFor(pubkeys, relays?)` (`lib/nostr/discover.ts`) is the batched
door onto the same `fetchProfiles` the feeds use: one
`{ kinds:[0], authors:[…] }` per relay, with an all-found early exit, a quiet
timer, the NIP-65 outbox fallback and the negative-cache health gate. Cached
hits and cached misses are served with no network at all, so handing it the
whole list on every commit costs nothing.

The live-streams row asks it against `LIVE_STREAM_RELAYS` rather than the
defaults, because that is where those particular kind:0s are — a zap.stream or
nostr.wine host need not publish a profile to a podcast listener's relay set. It
costs no new sockets: the kind:30311 query that produced the rows opened them a
moment earlier and the shared pool keeps them warm.

**The profile outbox is unioned in directly, not opened as `withExtraRelays`
extras.** That helper closes what it opened, which is right for relay sets this
app does not choose — the hints in a note's quotes, another author's write relays —
because those are feed-supplied and unbounded. `PROFILE_RELAYS` is one fixed
relay that nearly every profile lookup queries, so tearing it down after each
batch meant re-handshaking it on the next one, and a fresh TLS + WebSocket
handshake is the dominant and most variable part of a lookup that is otherwise a
few hundred milliseconds. Worse, the two paths were working against each other:
`fetchProfile` passes it straight to `withPool` and keeps it warm, and every
batch then closed the socket it had opened.


**Four surfaces had this shape, not one.** `<NostrLiveStreams>` for its hosts,
and then again inside the V4V stage, which read the kind:0 of each payee of each
broadcast by itself, so a row where several streams carry splits was dozens of
single-author lookups. `<LiveChat>` fired one per message author, and a busy room
introduces people in bursts. `<MutedAccounts>` fired one per muted pubkey the
moment the list was expanded. The V4V stage is one `readPayees` now, and the
other three hand their whole list to `fetchProfilesFor`.

The relay cap that makes the per-pubkey form wrong: nos.lol and relay.primal.net
keep 20 subscriptions live per connection. The 21st still gets its stored events
and an EOSE and then never a live one, so an over-cap LIVE subscription looks
answered. And the read index must never index a kind that drives a destructive
write, which is why `FORBIDDEN_KINDS` is checked in `ingest.ts` and not only in
the subscription filters.

The mute list carried a second bug the batch removes: it called
`storage.profile.setMiss(pk)` itself whenever `fetchProfile` returned null — an
absence it had not reliably observed, since that function returns the same null
for "nobody has this profile" and "nothing answered", and pinning a bare npub
for the miss TTL after any relay wobble is precisely what `fetchProfile`'s own
health gate exists to prevent. `fetchProfiles` records a miss only off a query
that demonstrably answered, and writes through to `storage.profile` itself, so
neither cache write belongs at a call site.

### Every stage needs a quiet timer, because aggregate EOSE is not a bound

`pool.querySync` and `collectEventsByAuthors` both resolve at **aggregate** EOSE — every relay reached end-of-stored-events. A relay that accepts the socket and then answers nothing never sends one, so it does not slow a query down by a little, it pins it at the caller's whole `maxWait`. `warmRelays` cannot see it: `relay-health.ts` scores `pool.ensureRelay`, and a silent relay connects perfectly.

`assembleNotes` runs six such queries **in series**, so the tax multiplies. Measured on 2026-08-25 with `relay.nostr.band` in `DEFAULT_RELAYS` and `nostr.bitcoiner.social` + `eden.nostr.land` in `PROFILE_RELAYS`, `npm run probe:index` totalled **42 037 ms with every single stage returning at its ceiling** — 7025 / 7002 / 7002 / 7002 / 7002 / 7003. None of the three served an event on any filter. Trimming them and adding the missing quiet timers took the same run to **8 413 ms**.

Four stages had no backstop and now do: the reply-tree BFS and `fetchQuotedEvents` used raw `pool.querySync`, and the kind:10002 outbox plus both kind:0 passes passed `quietMs = 0`. The profile passes were left at 0 on the theory that the all-found early exit covered them — it does not, because the exit needs EVERY requested author and on the live global feed 18 of 24 had no kind:0 on the default set, so it never fired.

Two properties make the quiet timer safe, and both matter:

- **It cannot truncate a healthy relay.** It arms only after the first event arrives and every subsequent event re-arms it, so it fires on silence, never on slowness-from-the-start.
- **A quiet finish leaves `allEosed` FALSE**, because only `oneose` sets it. That is the right side of every negative-cache gate downstream: a scan that stopped early has not established an absence, so `fetchProfiles` correctly declines to record a miss.

**It is deliberately NOT applied to `fetchLiveStreamByAddr` / `fetchLatestStreamByPubkey`.** Those back a deep link that must find one specific event, often held only by a slow host relay such as fountain.fm, and the timer would arm on some other stream's event and cut that relay off. A missing row in the homepage list is a gap; a missing row there is "stream not found" on a valid link.

**Album-page track union.** `fetchPodcastNotes(podcastGuid, opts, episodeGuids?)` widens its `#i` filter to `podcast:guid:<guid>` **plus** `podcast:item:guid:<g>` per entry (OR semantics in one filter). `PodcastNostrFeed` passes every track guid **only for music feeds** (keyed into the fetch deps via a joined `guidsKey`) — music tracks have no per-track pages, so this is what surfaces boosts that tagged only a track's item guid. Regular podcasts have per-episode pages, so they don't pass the union (avoids duplication).

**Substance filter (`noteHasSubstance`, `lib/nostr/discover.ts`).** The feeds are a firehose of *every* kind:1 tagged with NIP-73 `podcast:guid`/`podcast:item:guid`. Some clients (notably **Amplify**) publish an empty kind:1 per listen — `content: ""` plus the podcast tags — which renders as a bare podcast chip; at ~1/3 of all podcast-tagged traffic these drowned out real posts. `noteHasSubstance` keeps boosts always (`isBoost`), otherwise strips `nostr:` refs + image URLs the way `<NoteCard>` does and requires non-empty body text or an image. **Filter on content, not the `client` tag** — real human comments made *via* those same clients survive, and Fountain notes (no `client` tag at all) are unaffected. Applied at render time beside the `mutedPubkeys` filter, so it doesn't touch the `bmb:feed:*` cache and a stale paint can briefly flash filtered cards. Both live in **`visibleNotes`** (`lib/nostr/use-feed.ts`) with the echo pass below; every surface that renders `<NoteCard>`s from a fetched list calls it — the global feed, the podcast and episode feeds (through `useVisibleNotes`), and both boost-explorer lists. The global feed and the explorer each carried their own copy of the filter until the echo pass needed to reach all four.

### A note its author deleted leaves the feed (NIP-09)

**The union in `useNostrFeed` has exactly one removal: a note whose author published a kind:5 naming it.** Before this the feed read no kind:5 at all. A relay that honors NIP-09 stops serving the note, but many do not, and the index pass, the `bmb:feed:*` cache and `mergeNotes` each hold a note once it has painted — so a deleted boost stayed on screen for good. Measured on 2026-10-03: the authors of 300 recent `podcast:item:guid` notes had 52 kind:5 events on three default relays, among them a boost bot deleting 40 of its own boost notes in one event.

How it runs, and why each part is shaped the way it is:

- **`assembleNotes` reads the kind:5 events in its LAST stage, beside the profile and quote reads**, so it adds no round trip. The filter is `{kinds:[5], authors, '#e': ids}` over the whole tree, roots first, in at most four chunks of 250 — the per-connection subscription cap again. It leaves the deleted notes, and the replies under them, out of what it returns.
- **It reports the ids through `FetchOpts.onDeleted`, and the hook keeps them for its lifetime.** Every commit and the cache paint filter by that set, because the index pass, a later relay commit or the cache can each bring the note back. Unlike `onRoots`, every fetcher passes it: it can only remove.
- **A deletion counts only from the note's own author** (`deletedNoteIds`, `lib/nostr/note-deletions.ts`, pinned by `check:deletions`). Anyone can sign a kind:5 naming any id, and a relay that ignores NIP-09 hands it to every reader. The `authors` filter narrows the read; the predicate is the rule. Same rule as `tallyLikes` and the index's `deletion_requests`.
- **A failed or empty read changes nothing.** The note stays, which is the behaviour before this existed. It is a removal on positive, signed evidence, never on an absence, so `read-trust.ts` has no part in it.

**What it does not do.** A deleted note can still paint for a moment on load — from the cache before the relay pass, or from a relay that ignores NIP-09 — until the last stage reports it. The set is per hook instance and is not persisted. The read covers the first 1,000 events of the tree; a deleted reply past that stays.

### Test notes a script leaked — hidden by a rule, never by a list

**On 2026-11-17 nine runs of `e2e:mentions` put 117 test boost notes on relay.primal.net and relay.fountain.fm, each from its own one-time key** (the leak and its fix are under "`e2e:mentions` cannot reach a public relay", above). No mute reaches 117 keys, and nobody holds them, so no NIP-09 deletion can ever come. They showed on the home page, on the pages of the two real feeds the fixture tags — the Wavlake album "Birdfeeder" (`fce40d63-…`) and Matt Finlay's "Kulture Collection" (`e88a4a67-…`) — and in other apps; 36 claim 9,999,999,999 sats.

- **`isTestBoostNote` (`lib/nostr/test-boost-notes.ts`, pinned by `check:testnotes`) hides a note only when BOTH halves hold**: `client` is `BoostMeBitch`, AND it carries a mark no real boost can make — `amount` 9999999999000, "Tester boosted" in the body, an `i` or `r` link under `https://example.com/`, or an all-`g` item guid / all-`f` feed guid of 16 or more. **Never a feed guid**: the notes tag two real feeds and NAME Homegrown Hits, and real people boost all three. Over-hiding is the failure nobody reports. Checked against every event on those relays from 2026-11-03: 117 hidden, none missed, the 20 real `BoostMeBitch` notes kept.
- **The literal `'BoostMeBitch'`, not `BRAND.wireName`** — the fixture's `app_name` is that string on both deploys, and both read the same relays.
- **Two places, both on the WIRE event**: `visibleNotes` (every feed hook and the npub explorer) reads `rawEvent`, and `assemble()` in `lib/nostr/index-client.ts` drops them from the index bundle before assembly, so a reply under one is orphaned and dropped too. A bundle of nothing but test notes is `null`, like an empty one.

### Spam replies — folded for every visitor, by what the spam cannot rotate

**On 2026-11-26 the signed-out home page showed 159 reply cards, and 53 were crypto "airdrop" spam.** The relay forest under the home page's notes held 67 spam replies out of 118. Of 32 keys measured, 20 had posted their first note less than a day earlier, and the keys follow each other (4 to 24 followers each). So a mute list is always behind, a follower count proves nothing, and a signed-out visitor has no mute list at all. Chad chose the rule ("A plus D, with a fold and SHOW button"); the measurement is in the header of `lib/nostr/reply-spam.ts`.

- **`spamReplyIds` (`lib/nostr/reply-spam.ts`, pinned by `check:replyspam`) marks a reply on two signals, never on its text.** The spam rotates about ten templates and swaps letters for Cyrillic, Greek, Cherokee and Armenian look-alikes, so an exact text match caught 0 of 67. (1) **The link**: a host that `HOST_SPREAD_MIN` (4) different keys link in one feed's replies, or that look-alike replies from `SEED_KEYS_MIN` (2) different keys link, marks every reply linking it — two, so one look-alike reply that links a video site cannot fold every real reply to it. A link to a media file does not count, and the two deploys' own hosts are exempt. (2) **The look-alikes**: `MIXED_WORDS_MIN` (2) words that mix ASCII letters with look-alike letters. Together: 67 of 67 spam, 0 of 51 real replies.
- **What happens to a marked reply is the viewer's switch: "Hide likely spam" on Settings › General, ON by default (Chad, 2026-11-29).** ON, `<NoteCard>` renders nothing for it — no card, no fold box, and no empty reply column under a thread whose replies are all marked. OFF, it renders "N replies hidden as likely spam · SHOW" under the thread, and SHOW renders them dimmed; a false hit then costs a tap. The replies under a marked reply go with it either way. **Why the default flipped:** a network-wide airdrop wave (Fountain's home feed showed it too) put the fold under 72 of 97 home-page posts on 2026-11-29, and 85 of the 85 replies folded that day linked `ai.evmnest.cc` or `ai.solhub.cc`; Chad did not want to see even the box. The cost is that a wrong hit is now invisible until the viewer turns the switch off, so **a rule that widens `spamReplyIds` must be measured against real replies first**, as the two in place were.
- **The switch is read in ONE place, a `useApp((s) => s.hideSpam)` selector inside `<NoteCard>`**, so every surface that renders a card follows it with no prop to forget (the card is memoized). The control is on Settings › General (`<SpamRow>`, `components/spam-toggle.tsx`), signed in and signed out: the feed works signed out. Stored device-wide as `bmb:spam_fold` (`'1'` = OFF, absent = ON; [`storage.md`](storage.md)); not in the Nostr settings backup, like the theme.
- **There is no list, no job and no stored verdict, so there is nothing to "run again".** `spamReplyIds` runs in the browser over the replies a feed holds, every time it renders, so a new key or a new host is judged on the next page load. A daily job would add nothing to the two signals; what they miss (below) needs a different signal, not a fresher run.
- **The count runs over the WHOLE FEED, not one thread** — the spam spreads one or two replies over many threads. A surface that renders a list of cards provides the set through `SpamReplies` (`useSpamReplyIds`, `lib/nostr/use-feed.ts`): the global, podcast and episode feeds, the npub explorer and the social thread. Where no surface provides it, a top-level `<NoteCard>` counts over its own thread and hands the answer down, so a new surface is weaker without it, never unprotected.
- **What it does not catch**: AI reply bots on old keys that post no link (a diet account and a stoic account the same day). A key mute still hides them. **What it can fold wrongly** (none occurred in the measured data): 4 people linking one page host in one feed's replies; look-alike spam from 2 keys that links a popular host; a writer who mixes scripts inside two words.
- **`useSpamReplyIds` returns the SAME Set while its members do not change**: the set is a context value, so a new one re-renders every memoized `<NoteCard>` on each mute press.
- **The viewer's NIP-51 `word` mutes hide a note or a reply** (`mutedWordHit`, `store.mutedWords`). Case-insensitive, anywhere in the text, as Damus matches — and also against the text with look-alikes folded, so a muted "airdrop" hides "АirdrОp". A word-muted reply leaves with the replies under it, as a muted author's does. This app writes no word mutes; another client does, and `mutes.ts` already carried the tags untouched. **`setMutes(state)` is the ONE way to put a mute list in the store**, so `mutedPubkeys` and `mutedWords` can never describe two different lists, and `visibleNotes` takes `mutedWords` as a required argument.
- **Tested by `npm run e2e:replyspam`**: the home page with a fixed index bundle of three real threads, signed out (hidden by default with no fold and no empty box; the switch OFF brings the fold, SHOW, HIDE, and survives a reload; a phone layout with the menu row measured) and signed in on a local relay (a muted word, and the account menu's switch).

### Bot announcements of a boost — one card per payment

**Some accounts re-announce boosts they see, and each announcement is a NEW signed kind:1 by the bot.** MSP 2.0's bot announces every boost its artists receive; Boostr_Bot every boost its podcasts receive. The sender's own app usually posts its own note about the same payment seconds apart, both carry the same NIP-73 tags, so every feed showed one boost as two cards (reported 2026-10-02 off the global feed: Quincy Simon's Fountain note and MSP 2.0's announcement, 3 s apart). **The id dedupe cannot see it** — the read index keys `events` on `id`, `mergeNotes` and `splitTopLevel` merge on `id`, and these are two genuine events by two keys. So nothing is dropped from the index, which stores signed events and decides nothing; `dropBoostEchoes` (`lib/nostr/boost-echo.ts`) decides which ONE a feed renders, and **the note the sender signed stays** — it holds their own words, their replies, and it is the card a zap or repost should reach.

What was measured on the relays that day, over six days of podcast-tagged kind:1:

- **Two authors write a `sender` tag** — MSP 2.0's bot (`ffff6a7a…`, `client` `MSP 2.0`) and Boostr_Bot (`adab4ccd…`) — always as an **npub**, always with an `amount` tag (msat) and a `podcast:item:guid` `i` tag. Their partner notes sat 2–80 s away.
- **`sender` is the only machine-readable link.** The bot quotes nothing. Fountain's note quotes a kind:9735 whose `P` is the payer, but the bot's one payment reference — Fountain's `?payment=` id in its `r` tag — appears nowhere in that receipt.
- **The bot can post BEFORE the sender's note** (MSP 2.0, by 3 s), so the window is two-sided.

An announcement is absorbed only when ALL of these hold, and each was a way to hide a second, real boost (`check:echo` replays every one against the sender-only `naive()`):

- **Its `sender` names the author of a note in the same list, and that note names no other sender itself.** A `sender` naming the note's OWN author is not an echo, and an announcement is never the anchor for another announcement (one exception, below: the listed accounts).
- **They share a `podcast:item:guid`** (a listed account's note may leave a guid out, but it may not name another song). When NEITHER note has one (a boost to a whole show, since 2026-12-25), the same show and one known, equal amount do. One side with an episode and one without never match.
- **They are within `ECHO_WINDOW_SEC` (600 s) of each other, in either order.**
- **Their amounts do not DISAGREE — "unknown" is not disagreement.** A Fountain note has no `amount` tag and adopts one from its quoted kind:9735 only at the quoted-event stage, so at the first paint it is `null`; requiring equality there would show the bot's card until the enrichment pass removed it. Two KNOWN, different amounts are two payments: measured, ChadF's 333-sat note on Homegrown Hits 153 and an MSP 2.0 announcement naming ChadF for 25 sats on the same episode 349 s later.
- **One sender note absorbs at most ONE announcement per bot: the one with its message (the listed accounts below), else the nearest in time.** Somebody who boosts a track twice in ten minutes from an app that posts no note the second time gets two announcements and one note; absorbing both takes a payment off the feed. Two DIFFERENT bots announcing the one boost are both absorbed.

**It runs LAST inside `visibleNotes`, on what the mute and substance filters kept** — it may only hide an announcement when the sender's own card is actually rendered. Run first, muting the sender (or the sender's note having no substance) would take the bot's card with it and the boost would leave the feed. The pass is order-independent (pairs sort by a match of the message first, then by gap, then id), so the answer does not move as `mergeNotes` re-sorts.

**A card can still change once on load, by design.** If the bot's note arrives in an earlier commit than the sender's — the index pass and the relay pass hold different sets — the announcement paints and is replaced when the sender's note lands. The reverse also holds: a Fountain note that later turns out to carry a DIFFERENT amount releases the announcement it had absorbed. Both directions converge on one card per payment.

**An announcement that names nobody ALWAYS shows, but for the listed accounts below.** **Do not add a text match for bots in general**: it would also hide a second payment, because the same message boosted twice is two boosts.

#### One boost, one card

**The rule, for every show (Chad, 2026-12-25). One boost is one card, and this one stays:**

1. the note the listener signed;
2. else the note of the show's own bot (YATA, Local Bitcoiners);
3. else the note of the website where a visitor with no account boosted (our own two sites, OnlyBoosts);
4. else ONE bot's note.

**A website's note takes a bot's card only when it says nothing that the bot does not say** (`site` in `ACCOUNTS`, `saysNoMore`; 2026-12-26). Such a note says what the visitor's browser sent, and for a sat anybody gets any text signed by our key (`/api/nostr/site-sign`). A copy of a real boost with an advertisement in it would else take the place of the bot's card, which has its facts from the payment. So:
- **Every line must be one of the site's own form, matched as it stands** (`ourSiteBoost`, `onlyBoostsBoost`): the link is this site and a show or episode of the note's own tags, each person has a `p` tag and stands once, the receipt is the note's own `q`, OnlyBoosts' picture has the file name that the site gives it, and the sentence states the sats of the `amount` tag. One other line, and the note is not read. Never test the link with `new URL`: it drops a `/../`, a password and a tab, the card draws them, and a review found an advertisement in each (2026-12-26). `check:echo` puts foreign text at every place of three real notes, and no bot's card may go: a new line in the form gets a real note there.
- **The bot must say it all too:** the same words with the same web addresses, the same name, the exact sats, and each show, episode, title and person. A title with an address in it is refused: a piece of the bot's address is another domain.
- **The banner can not be confirmed, so it is not drawn** on a website's card that took a bot's place (`noBanner`): its address holds any picture and any text.
- Then the rules below hold as for each account: the app, the time, and the words or a person's name. **The site's signature proves no payment here**, and nothing takes it for that.
- **`check:echo` writes a note with today's `boostSentence` and `notePageLine` and must read it.** A change of the form that forgets the reader leaves two cards, never a lost one.

A boost that only a bot announced keeps its card. No real boost may vanish, and two real boosts never become one: in doubt both cards stay. The choice is made on what is on the screen, so a muted listener leaves the next card in this order.

**`ACCOUNTS` in `lib/nostr/boost-echo.ts` is the list, best card first**, each account by its exact key with the reader of its fixed text (`announcedBoost`, `sameBoost`, `boostEchoes`). An account that is not on it keeps the `sender` rule above and nothing more: its text is never read, and its note never stands for another bot's.

**To add a website or a bot:**
1. Take its key from its own domain (`/.well-known/nostr.json`), or from notes that agree with listeners' own notes. Never from a profile name.
2. Read its real notes of some weeks. If its text has one fixed form, use the reader that fits (`showBotBoost`, `cardBoost`, `lineBoost`, `v4vMusicBoost`) or write one. A text that does not fit is not read, and that note stays.
3. Put the key in `ACCOUNTS` at its rank. Add `slow` when it posts minutes after the boost, and `site` when it is a website that signs for a visitor with no account (above).
4. Put real notes in `scripts/fixtures/boost-echo-events.json` and their rows in `GROUPS` (`scripts/boost-echo-events.mjs`), after you read each pair. `check:echo` fails for an account with no real note there.

**What must agree before two notes are one boost:**
- **The show, the episode, the app that sent it** (the note's `client`, or its `fountain.fm` link), **the time and the amount.** A boost for a song in a show names both episodes, and one note may leave one out; a different song beside the same show is another boost.
- **And one fact that says WHO:** the payer's key, or the same message, or between two accounts the payer's name (not a name an app gives everybody, `boostmebitch.com user`). Two people do send 3,333 sats to one episode in the same minutes. Two names that differ are two boosts, unless both notes name the same key (`contradict`). A message that is on one side only, or not the same, is another boost.
- **Words are no proof, so without the payer's key the listener's note needs Fountain's receipt** (`fountainReceipt`, `paidBefore`; reviews of #1056). Everything in a kind:1 is its writer's claim, `created_at` too: a stranger could copy the message of a boost, take the bot's card off every feed and get the answers under it. So the note must quote a kind:9735 that Fountain's server signed for a boost by the note's author, for this show, episode and amount, in the 20 minutes before the bot's note. Fountain's receipt carries the paid invoice. **Never add the keys of this app's two sites:** `/api/nostr/zap-receipt-sign` signs for anybody who asks, with no payment.
- **A note with no amount never pairs by the key alone.** A free comment by the payer, from the same app on the same episode, would else take the boost's only card.
- **The amount:** a show's bot states what arrived and, when a leg failed, what was sent; either may match. Some bots get a boost with a fee on top or taken off (429 for 420), so up to 3% passes, with the same message only.
- **The time:** 600 s; with a show's own bot 1,200 s (`SHOW_BOT_WINDOW_SEC`), because it collects about every ten minutes. After it was away YATA's bot posted three boosts 19 and 45 hours late: up to three days (`LATE_WINDOW_SEC`) pass only with the payer's key, the episode, the exact amount and an equal message of 40 characters or more.
- **Boostr_Bot gets no payer, no message and no item guid from YATA's own site**, only "📻 Episode 23". For that site alone the episode number and the exact amount are enough, and only against the show bot's card, which it posts for each boost sent there: a second boost keeps that card. Until the show bot has posted (some minutes), Boostr_Bot's card shows beside the listener's.

**The pairs join into one boost, the best match first, and one boost holds at most one listener's note, one note of each account, one payer, and no two notes that contradict each other** (another name, song, episode or message). So somebody who boosts twice with the same words keeps two cards. The matches with a listener's own note go first.

**A bot's note with words or a name but no key goes under a listener's own note only by its own match with that note, never by way of another bot's** (review of #1060). The `sender` and the amount a bot writes are what the payer's app sent, so for 1 sat a stranger gets their own key beside somebody else's words into a listed bot's note. By that way their free note would take the real card, and the host's answers under it.

**The one exception is the bot on the listener's OWN node (`owner` in `ACCOUNTS`, `nodeSays`; 2026-12-27).** Hopp puts a name and no key into the boost, so `candr_boost_bot` can name nobody, and Chad's boost to episode 019 stood on two cards. `chadf_boostbot` posts only what ChadF's node SENT, so nobody else can get a note from it: that note proves who paid, which a `sender` in any other bot's note does not. A bot's note with no key goes under the listener's own note when the node's bot is in the same boost, names its `owner` as the `sender`, and matches that bot's note itself: every fact above, the exact sats (no fee), and the same name of a person. Never a website's note, which may be a second boost sent without an account. **Give `owner` to a bot only when a stranger's payment can not make it post.** A bot that announces what a show RECEIVES never qualifies.

**A stranger's text is read only after the payer or the receipt fits, and with one pass over it.** The pass runs on the page's main thread on each change of a feed, and nothing limits the length of a note: `check:echo` times a note of 22,000 paragraphs, and a note with more than 20 `i` tags (`GUIDS_MAX`; real ones have five at most) is about no boost.

**The figures are for pairing only.** They are never a stamp, a sum, a ranking, a zap or a payment; `check:echo` fails when another file reads `announcedBoost`. A show bot's note that stays alone gets the amountless `⚡ boost` stamp, not `💬 COMMENT` and not the figure of its text: "Whose payment is it" below allows sats for the note's own payment data only. `isBoost` stays false, so the explorer's lists and sums do not change.

**Measured on 62 days (3,559 notes that pass the other filters, read 2026-12-25):** 539 notes are hidden, 368 before the list covered every show. 58 boosts still stand on two cards or more, 213 before. The new pairs were read by eye. The rule for the listener's own node took away one more card of 3,478 notes of 60 days, the one it is for (2026-12-27). The websites are read since 2026-12-26, tested on the real notes in `scripts/boost-echo-events.mjs` only; the 62 days were not counted again. **Known double, on purpose:**
- `chadf_boostbot`'s notes from before 2026-11-29: the text names nobody (its `sender` tag still works);
- a listener's own note with no Fountain receipt, beside a bot that names no key, also when another bot names it, but for the bot on the listener's own node (above). So a boost from Hopp by anybody but ChadF stands on two cards where the show's bot posts too. Only the app can end that: with the listener's key in the boost (`sender_npub`), the bot writes a `sender`;
- a website's note that says more than the bot's: "🎧 Heard on <playlist>", an artist or a person that the bot leaves out, a message that the bot cut at 400 or 500 characters, a bot that adds a fee to the sats, a web address in the message that the bot joined to the next line;
- a visitor's boost with no words and no name of their own ("boostmebitch.com user"): two people can send that in one minute;
- a boost with no message and no key, or with a name that an app gives everybody;
- a bot's note that names no episode, or another item than the listener's note does;
- a bot's second note with the same words seconds after its first (10 to 18 s, three times on one day): it may be a second boost.

**The answers under a hidden card of a listed account whose text is read move to the card that stays** (`dropBoostEchoes`; `e2e:onecard` drives all of this with the real notes), since 2026-12-25; before, they left the page with it. They are about the same boost, and a show's host answers under the bot's notes. Under any other account's hidden card they still go with it: anybody can write free text with a listener's key in `sender`. Each carries `movedFrom`, the root of its own thread, and `<NoteCard>` hands that down as `threadAbove`: with the root of the card it is drawn under, a new answer would sign a wrong `root` tag.

**`chadf_boostbot` is absorbed beside ChadF's own note since 2026-11-08.** `chadf_boostbot` (`f3bd42a9…`) posts every boost ChadF's node sends ("⚡ 333 sats 📱 via BoostMeBitch"), with no `amount` tag, and quotes a kind:9735 **it signed itself** (`P` = the bot). Until 2026-11-08 it wrote no `sender` tag either, and on 2026-10-02 Chad wanted its notes to show beside his own. On 2026-11-08 he chose the other way, for OnlyBoosts' duplicate filter: the bot now writes `["sender", <ChadF's npub>]` on every note (Helipad-to-Nostr-BoostBot #22), so this pass absorbs it like any other announcement. `check:echo` pins both shapes: a real note from before that day still shows, and the same note with the tag is absorbed. Its notes for apps that post nothing of their own (PodcastGuru, Castamatic) have no partner here and still show.

**Whose payment is it (`notePayment`, `parseQuoteRefs`, `lib/nostr/note-payment.ts`; pinned by `check:paidstamp`, `e2e:paidnotes`, `e2e:paidstamp`).** A card shows a sats stamp for the note's own payment and for no other: its own boost data (an `amount` tag, a boost `t` tag, Hopp's line below), or a kind:9735 that it QUOTES, by a `q` tag or by a `nostr:nevent1…` / `nostr:note1…` address in the text (NIP-18, NIP-27). A kind:9735 that opens an episode thread shows its own figure, also when only the invoice states it. **An `e` tag is a place in a thread and never a quote, with any marker.** Until 2026-12-24 the reader took each `e` tag for a quote, so a note that only answered a zap was drawn with its sats, and `quotedEventIds` took that zap out of the explorer's list.
  - **No real boost loses its stamp by it, and that is measured, not assumed.** 5,831 kind:1 notes from the live read index (2025-02 to 2026-12, read 2026-12-24): not one names a receipt in an `e` tag, and not one boost carries an `e` tag at all. The old and the new reader give each of them the same stamp. The 15 old `mention` tags all name a kind:1 that has its address in the text too, so a `mention` tag needs no exception.
  - **The forms are one list, `scripts/paid-note-forms.mjs`**: this app (old and new), OnlyBoosts, Fountain, Helipad through a bot, the BoostBot (old and new), StableKraft, Hopp, a bare quote, and a receipt that opens a thread. Another app's new form goes there first.
  - **Hopp writes its amount in the text and in no tag** (`hoppBoostMsat`, 2026-12-27; its [ADR 0021](https://gitlab.com/nodesignal/hopp/-/blob/main/docs/adr/0021-nostr-in-hopp.md)): `⚡ 210 sats` as a paragraph of its own, after the message or alone, then the address of the show's note, or `🎧 <show> – <episode>` with the page under it, or nothing. The line is the same in German, and Hopp posts a note for an episode or a song only, never for a boost to a whole show. A comment from Hopp is the same note without the line, so until that day each of its boosts was a "comment". **The form is exact on purpose**: `client` is `Hopp`, an episode in an `i` tag, no `e` tag, nothing else behind the line, and an address at the end is the one of the `q` tag. A comment that only speaks of sats is no boost.
  - **That line is the writer's claim, as an `amount` tag is, and it gets the same trust**: the stamp, the lists "Boosts sent" and "Boosts received", and the sum of the first. It is no proof of a payment for anything else. An `amount` tag comes first when there is one.
  - **Known limit:** with the app's name switched off in Hopp the note has no `client` tag, and it stays a comment.
  - **Known limit: a quote is a claim too.** A note that quotes ANOTHER person's receipt shows its sats, and takes that zap out of the explorer's list. That is older than the rule and it is what a quote means here; the amount comes from the receipt and the stamp says nothing about who paid.
  - **The feed cache drops a copy whose stamp cannot be its own** (`savedStampHolds`, one line in `useNostrFeed`). `richer` never takes an amount away, so a false stamp saved before that day would have stayed on a top-level card, and in the explorer's list of boosts, for as long as the cache lived.
  - **The read index sends more than this uses, on purpose.** Its `quotedEvents` serves what every `q` and `e` tag names; the client decides what is a quote.

**Whom the card of a zap receipt names and pays (`notePerson`, `eventPerson`, `zapSender`, `offersZap`; pinned by `check:zapreceipt` and `e2e:zappayee`).** A receipt is a card of its own only when a feed names it as the first note of an episode's thread. It is signed by the payee's Lightning server, so its `pubkey` is nobody's name. The card means the person who SENT the zap: the key of the kind:9734 in the `description` tag, when `signedZapRequest` accepts it. Until 2026-12-24 the card took the receipt's own key: it showed the server's name and picture, FOLLOW and MUTE meant the server, an answer notified it, and ⚡ zap paid it.
  - **`DiscoveredNote.pubkey`, `npub` and `author` are the person's; `rawEvent.pubkey` is the signer's.** `buildNote` asks for the profile by the person's key and is never handed one, so the server's Lightning address cannot stand beside the sender's key. The card asks `notePerson`, which reads the event again: a thread saved in the browser by an older version still holds the server's address.
  - **⚡ zap is there only when the sender is known, has a Lightning address, and is not the key that signed the receipt.** One key on both halves is a site or a server that may stand for a payer it does not name (this site signs an Anonymous boost's receipt so). The card still names that key, because it did sign the request; nobody is paid. A normal note keeps its ⚡ zap in every case.
  - **An `anon` tag in the request is an anonymous or a private zap**, signed by a key made for that one zap. That, no request, or a false one: the card says "Unknown sender", with no link, no FOLLOW, no MUTE and no ⚡ zap, and an answer to it carries no `p` tag.
  - **The zap that is sent names the sender in `p` and the RECEIPT in `e`** (NIP-57: the event that is zapped). The kind:9734 inside is on no relay, so its id would point at nothing.
  - **What keeps the server's key, by the specs:** the author in the `nevent` of "view on nostr" (NIP-19) and in the `q` tag of a quote (NIP-18), and the `p` tag of a repost, which NIP-18 gives to the key of the reposted event. A repost of a receipt is still a kind:6, which NIP-18 keeps for kind:1 notes; that is older and not changed.

**Boost or comment (`isPodcastComment`, `lib/nostr/discover.ts`).** A NIP-73 note WITH a payment is a boost and gets `⚡ N SATS`; the same note WITHOUT one is a comment and gets `💬 COMMENT` — Fountain publishes both, and before the stamp a comment carried no mark at all. **The test is not `!isBoost`, and the obvious version is wrong for most of the feed.** A Fountain boost is a kind:1 wrapper with no `amount` tag whose payment is the kind:9735 it quotes in a `nostr:nevent1…` body line — 132 of the 200 notes in the global index on 2026-10-02 — and `isBoost` is only adopted off that receipt in the quoted-event stage. The relay pass paints its roots BEFORE that stage (`paintRoots` → `noteFromEvent`, empty quoted map), so `!isBoost` stamps every Fountain boost "comment" for seconds on a relay-only load, then flips it. `buildNote` therefore records `quotesResolved` — every quoted id is in the map, vacuously true when there are none — and the stamp waits on it; `richer` ORs it like `isBoost`. Three consequences, each deliberate: a wrapper whose receipt no relay returns stays **unstamped for good** (it may be a boost, so "comment" would be a claim we can't back); a note from a `bmb:feed:*` cache older than the field reads `undefined`, which is not `true`; and only a **top-level** note is stamped, because `publishReply` copies the parent's NIP-73 tags onto every reply. **A quoted kind:9735 in hand makes the note a boost even when `zapReceiptAmountMsat` reads no amount from it** — `buildNote` sets `isBoost` and leaves `amountMsat` null, so the card shows the amountless `⚡ boost` stamp. Without that, a resolved quote with `isBoost` false is exactly what `isPodcastComment` stamps COMMENT, over a payment receipt it is holding. The same note now also passes `fetchBoostsSentBy`/`fetchBoostsReceivedBy`'s `isBoost` filter, which is right: it is a boost of unknown size, and the explorer's sum reads a null amount as 0.

**Writing one: `publishEpisodeComment` (`lib/nostr/interactions.ts`), from the box at the top of `<EpisodeNostrFeed>`.** Without it the only way onto an episode's list was a boost, and a show with no value block has no BOOST button — so its Comments tab was a list nobody here could add to. The tags are the boost note's NIP-73 pairs with the same `siteLandingUrl` hints, so every query that finds a boost finds the comment. Three things a boost note carries are left out, each for a reason: **`t:boostagram`/`t:value4value` and `amount`** — any one makes `buildNote` read it as a boost, a `⚡` for sats nobody sent; and **the feed's own npubs as `p` tags** — a boost tags them because it pays them, and a comment that did would notify the artist of every remark about their show (only the sender's `@` picks are tagged, through `mentionParts`). The body ends with the episode's deep link, above the mention run, because a reader in a general client otherwise sees a sentence with no subject. Self-signed only; `/api/nostr/site-sign` would refuse it anyway (no `⚡ Boost ⚡` prefix). The posted note goes on screen through `useNostrFeed`'s `addLocal`, the same union every other commit uses, so the relay copy merges into it rather than doubling it.

**`<NoteCard>`'s reply and quote composers reach the same `addLocal` through `LocalNoteSink`**, a context the three feeds provide. Before it a reply published from a card appeared only after a manual REFRESH. A reply is held in `pendingReplies` and re-attached under its parent on EVERY commit, not inserted once: `richer` takes the incoming copy's `replies` whenever it has any, so a relay pass that answers before the reply reached it would carry the parent back without it. `commit` and `addLocal` are `useCallback`'d because `addLocal` is the context value, and a new function per render re-renders every card in the feed past its `memo`. The `socialInteract` thread provides no sink — it keeps its own optimistic list — so a card there sees `null` and does nothing.



## Live streams from the read index

`<NostrLiveStreams>` reads `/feed/live` and the relays TOGETHER, the same shape
`useNostrFeed` uses for notes, with two differences that are not cosmetic.

**The union is by ADDRESS, not by event id.** A note is immutable, so unioning
notes by id is right; a kind:30311 is REPLACEABLE, so the index and the relays
routinely hold two versions of one broadcast and an id union renders the same
show twice — once as it was an hour ago and once as it is now. `shapeLiveStreams`
(`lib/nostr/live-streams.ts`) keeps the newest per `pubkey:dTag`, and it is
shared by both paths so they cannot disagree about which broadcast is current
or which one is over.

**The union is of VERSIONS, `ended` ones included — never of shaped rows.** The
index serves the newest `live`-or-`planned` version per address (`live_heads`
never holds an `ended` head), so the relays' `ended` version is the only thing
that can take a finished broadcast off the row, and it can do that only if it is
in `seenRef` when the newest version is chosen. Both sources were merged AFTER
`shapeLiveStreams`, which drops `ended`, so the index's last `live` copy always
won. Measured 2026-12-05 on Stream Road's "New Music Nudge Unit": the host
restarted the stream, `b932be87` went `ended` on every relay at 14:23:43 UTC,
the index kept serving its 14:21:43 `live` version, and `/live` showed the show
twice, both LIVE, with the dead one playing nothing. `commit` now takes raw
events (`fetchNostrLiveEvents()`, and the index rows' `rawEvent`), folds them in
with `keepNewestVersions`, and shapes the whole map once. `check:liveversions`
replays those events. **What is still open**: until the relay pass lands, the
index's stale `live` row paints for a moment, and it stays when no relay that
answered holds the `ended` version (a relay returns only its newest 200 in the
window: about 90 minutes on `relay.primal.net` that day). Making `live_heads`
drop an address whose newest version is `ended` is the server half; it needs a
`railway up`.

**The route refuses to answer when the index is behind.** Every other bundle is
public history, where an hour-old note is still true and a behind index just
means a slightly shorter feed. A live list is a claim about *right now*: served
stale it puts a finished broadcast on air, which is worse than answering
nothing, because the relay fallback would have been correct. `/feed/live`
answers 503 past five minutes, and `check-api.mjs` asserts `/feed/global` still
answers 200 under the same staleness so the gate cannot spread.

**Paint before you resolve, or the index buys nothing.** The payees of the row
are read from the relays each time. Resolving before painting spent the index's
whole advantage and then some — measured 7346 ms to first row against a 56 ms
index response. The card renders from the event
itself; the profile is a nicer name and avatar, and `value` only gates BOOST. So
the component paints from `shapeLiveStreams` immediately, then fills profiles,
then V4V, keeping resolved blocks in a ref so a second commit from the slower
source does not re-pay for what the first already answered — or blank a boost
button that was working a moment ago.

Measured end to end against a local index holding real relay data: **391 ms**
with the index, **7346 ms** without it, and the row renders either way.

## Boost explorer (`/npub/<npub>`)

A shareable, read-only page: what one npub boosted, and who boosted it.
`components/boost-explorer.tsx` renders it and the two fetchers live beside the
other feed fetchers in `lib/nostr/discover.ts`.

**The way in is the ordinary podcast search box, not a second input.** An npub is
unmistakable — `npub1…`, 63 characters of bech32, or an `nprofile`/hex/profile
link — so `<SearchBar>` runs `parseNpubInput` on the query synchronously and
offers a "Boosts for …" row instead of searching shows. A dedicated box shipped
first and was worse: two inputs side by side, each silently useless for the
other's input, and the user made to know which was which. When the query parses
as an npub the box **skips the `/api/search` fetch entirely** — a 63-character
bech32 string matches no show, so the call spends Podcast Index quota to return
nothing and then paints "no results" over the suggestion, which is the answer.
It also reports an EMPTY query upward, so the page behind it keeps the favorites
panel rather than flipping into a searching layout for a query about a person.

**Navigation hangs off the suggestion — click or Enter — never off the npub
merely parsing.** Someone pasting an npub mid-edit, or pasting one they then
correct, must not have the page moved out from under them; this is the same rule
`onResults` already follows by refusing to navigate when results arrive.

Nobody has their own npub to hand, so "my boosts" is **not** in that box — it
is on Settings › Wallet and payments. "Edit profile" is on Settings › Nostr.

### Latency

Recognizing an npub is local — no network, tens of microseconds per keystroke —
so the suggestion row is instant. The page behind it is three relay queries the
sections fire **independently on mount**, so each paints when its own resolves
and a revisit paints from `bmb:feed:*` within one frame.

Two caveats on the zaps column below, both deliberate. Its query is independent
but its **paint** is not: `zapsVisible` holds at `null` until the received-boosts
notes land, because `quotedEventIds` needs them to know which receipts are
already on screen above, so in practice that column is `max(zaps, received)`.
And it has no warm cache — `useNostrFeed` and `bmb:feed:*` are typed to
`DiscoveredNote`, so on a revisit the two boost sections repaint in a frame while
this one goes through "searching nostr relays…" again. A sibling cache namespace
is the fix if that ever matters; making `useNostrFeed` generic for one caller is
not.

Measured against a local relay (`Promise.all` of all three, 12 sent + 12 received
+ 8 zaps):

| relay behaviour | sent | received | zaps | page |
|---|---|---|---|---|
| instant reply + EOSE | 0.6 s | 0.1 s | 0.1 s | **0.6 s** |
| 120 ms round trip | 0.6 s | 0.5 s | 0.3 s | **0.6 s** |
| 400 ms round trip | 1.7 s | 1.3 s | 0.9 s | **1.7 s** |
| answers, never EOSEs | 14.8 s | 10.8 s | 2.8 s | **14.8 s** |
| accepts the socket, then silence | 12.0 s | 8.0 s | 8.0 s | **12.0 s** |

**The sent panel is the slow one, structurally, and it is worth knowing why.** It
is the only one that must resolve the author's NIP-65 write relays *before* its
own query can open — an artist who publishes to their own relay is exactly the
person whose page this is. That lookup early-exits the moment the kind:10002
arrives, but an author who has **none** waits out the whole window, so the two
windows stack. It is therefore capped at `QUERY_MAX_WAIT_MS`, not the 8 s feed
window — which is what `lib/nostr/pool.ts` documents that constant for anyway
("single-author / single-event / replaceable-event lookups … kind:10002"). Before
the cap the silent-relay case measured 16.0 s against the other panels' 8.0 s.
`fetchAuthorWriteRelays` takes `maxWait` as a parameter for this reason; leave
its default alone, since `fetchProfiles` calls it as a fallback *after* its own
query and does not stack.

**The two halves are not symmetric, and the copy on screen is load-bearing.**
`buildBoostNoteTemplate` writes `['p', <recipient pubkey>]` for every npub the
feed declared in `<podcast:txt purpose="nostr">`, deliberately un-gated on the
share picker's Anonymous — an anonymous boost should still reach the artist. So
**received is complete**: `{kinds:[1], '#p':[pubkey]}` finds a boost whoever
signed it. **Sent is not, and cannot be.** A boost is authored by the sender only
when they picked "post to my Nostr feed"; every other boost is signed by the site
key via `publishBoostNoteViaSite`, and an anonymous one drops `sender_id` and
`sender_name` on top of that. Nothing on the wire points back at the payer, so no
better filter recovers them.

That is why the sent section's caveat renders **always**, not only when the list
is empty, and why every empty message here says "surfaced from these relays"
rather than making a claim about the person. This is the same rule the favorites
degraded-read notice exists for, pointed at a read instead of a write: a short
list that reads as complete is indistinguishable from a correct one, and the
person who can't tell is the user concluding they boosted less than they did.

**Neither `#p` query may be widened to a bare `{kinds:[1], '#p':[pubkey]}`** —
that is the person's whole mentions firehose, and the `limit` would be spent on
ordinary replies before one boost arrived. Received runs two filters in parallel
and merges: `#k: ['podcast:guid','podcast:item:guid']` for every client following
the NIP-73 convention, and `#t: ['boostagram','value4value']` for a Helipad-style
aggregator that tagged the boost but no podcast. Sent takes the author's whole
timeline instead — `authors` already bounds the scan to one person, and a tag
filter there would silently drop a client whose tags we hadn't thought of.
`eventLooksLikeBoost` trims the raw events **before** `assembleNotes`, so the
reply-tree BFS never walks a mention that was never going to render.

**A sum of zaps counts only what the payee's own Lightning server signed**
(`zapConfirmed` in `zap-request.ts`, `useZapSigners`, 2026-12-20). Anybody can
publish a kind:9735, so NIP-57 has the payee's pay document name the key that
signs its receipts (`nostrPubkey`), and both totals (`/npub`, the live chat) add
up that key's receipts only.
- **Three answers, not two.** `false` marks the row "not confirmed" and keeps it
  in the list: a person who changed provider has real receipts from the old key
  (4% of the last weeks' receipts, up to 45% of a year ago, measured on 2,592).
  `null` means that the key is not known: the receipt is not counted and not
  marked. With one payee that is NO total; a chat with several adds up the ones
  whose key is known, so its total can leave receipts out.
- **In a live chat only the stream's payees count** (`Episode.livePayeePubkeys`):
  a receipt can carry the stream's `a` tag and pay the person who wrote it, whose
  own server signs whatever they like. That server is not even asked.
- **The pay document is read through `/api/lnurl`, never directly**, unlike a
  payment (`lnurlFetch`): the page's subject picks the address, and a direct read
  would tell that host the IP address of every visitor.
- What it cannot show: that the money reached the payee. The signature says which
  server wrote the receipt, nothing more.
Pinned by `check:zapreceipt` and `e2e:zapsigner`.

**Zap receipts are read, in their OWN section, and must never be merged into the
boosts list.** The history is the rule here, because both halves of it were
right. Receipts started life merged into the received list and were removed in
`9699c81`: a kind:9735 is a different object with a different author (the
recipient's LNURL server, never the payer) and different evidential weight, and
two kinds of evidence under one heading made the list answer a question ("what
was I paid") that the page does not answer. But the objection was to the **merge**
— the coverage gap was real. A payment that produced no kind:1 at all is invisible
to a boost-note query, and that is most of what a Fountain, zap.stream or Wavlake
sender pays, plus this app's own live-stream boosts, which go out as real NIP-57
zaps (boost invariant 0). So `fetchZapsReceivedBy` is back, under its own
heading, and the two lists never mix.

**The bare `#p` filter there is not the widening this section forbids two
paragraphs down.** That rule is about kind:1, where `{'#p':[pubkey]}` is the
person's whole mentions firehose and the `limit` is spent on ordinary replies
before a boost arrives. A kind:9735 is not a conversational kind: every event the
filter returns is a payment to them.

`quotedEventIds` is live again and is what keeps one payment to one card. A
Fountain-style boost publishes a kind:1 wrapper that quote-references its own
receipt, and **both `p`-tag the recipient**; split across two sections that is
the same payment twice, with the zaps total double-counting money the boosts
panel already showed. The wrapper wins — it is the richer card and its amount is
adopted off the quoted receipt in `buildNote` — so the receipt is dropped. It
must go through `parseQuoteRefs` and not a tag scan, because Fountain
writes the reference as a `nostr:nevent1…` URI in the note **body**. Dedupe on
the receipt's own id only: a receipt whose `targetEventId` names a note in the
list is someone zapping that boost note, which is a second real payment.

**The zaps panel UNIONS its two answers by receipt id; it never sets one over the
other** (full-code review 2026-11-19). It paints the read index's receipts first,
and the relay pass landed with `setZaps(z)`. `fetchZapsReceivedBy` answers `[]`
for a read that failed or that no relay answered — it catches its own errors — so
the index's receipts were replaced by "no zaps to this npub surfaced…" (measured
on main by `npm run e2e:explorerzaps`: two receipts painted, then zero). An empty
answer from one source is not an absence in the other, which is the same union
`useNostrFeed` does for the boost panels. **And the panel waits for the received
boosts only while they can still arrive:** `quotedEventIds` needs them, but a
received read that FAILED with nothing on screen leaves `received.notes` null with
`err` set, and gating on null alone held the panel at "searching nostr relays…" for
the life of the page. That second half has no e2e: `fetchBoostsReceivedBy` catches
its own reads, so no input reaches the state.
**A receipt whose zap request names no hex pubkey is skipped by
`parseZapReceipt`**, not by each reader: the request is text a stranger wrote,
`npubEncode` throws on it, and one such receipt took the whole list with it
(`e2e:explorerzaps` §5, in each source alone).

**The zaps section may print a sats total and the received-boosts one still may
not** — see the review-pass note below for why the boosts sum was removed. The
difference is what the number measures. A boost note's `amount` is
`value_msat_total`, the whole boost before the value block divides it, so it is
the same figure on every p-tagged npub's page. A receipt's amount is the invoice
**this** recipient's own LNURL server issued: a per-payee settled fact.
`zapReceiptAmountMsat` falls back to the zap request's amount only after the
receipt tag and the bolt11 HRP, and NIP-57 requires those to agree. The copy
still scopes it twice, because both limits are real — the scan is limit-bounded
("across the receipts shown", not a lifetime total) and `zapSats` floors an
unreadable msat to 0, so those rows are counted out loud rather than left to sink
into the sum. This is not licence to bring the boosts sum back.

Two further guards the surface has to name rather than apply silently.
`parseZapReceipt` returns `null` for a receipt with no kind:9734 that its author
SIGNED for this payee (`signedZapRequest`, `zap-request.ts`, since 2026-12-20:
anybody can publish a kind:9735, and an unsigned request in it named any npub as
the sender; and a request signed for somebody else, or for another stream, is no
payment here either, so EVERY `p` tag must be the request's payee and every `a`
tag must be in the request), and those are **dropped rather than attributed to the LNURL server** — a card naming
the server as the payer would be worse than no card. And mutes are filtered in
`<BoostExplorer>` as well as inside `<ZapReceiptCard>`: the card returns `null`
for a muted zapper, but `<FeedSection>` counts `notes.length` and renders one
wrapper `<div>` per item, so filtering only in the card leaves N empty rows under
a header reading `(N)`. The card keeps its own `useApp` selector regardless,
because it is memoized and a mute arriving only through props is skipped.

**This app is now a WRITER of that wrapper shape too, and the reading side needed no change.** `buildBoostNoteTemplate` quotes ONE receipt — the site-signed summary for the sats the boost actually paid (`money-boosts.md`) — in both forms: a `q` tag, `['q', id, relayHint, sitePubkey]`, the same shape `publishQuoteRepost` writes, and a `nostr:nevent1…` line, the LAST line of the body, below the mention run — the shared format's block order (PC20-Nostr `pc20-boost-notes.md` rule 12, which the receiver bots already wrote; it sat above the mentions until 2026-11-16). Both, because they buy different halves and it took three production notes to learn which: Fountain lists a note on its episode off the `q` tag, and draws the ⚡ figure off the body reference only (its own writer emits only the body form). A general client renders the body line as an embedded zap card, which is why the per-leg receipts are never quoted — one card, not one per leg. `parseQuoteRefs` reads `q` and body alike, so the dedupe below is unchanged. A site-published note carries the same quote, and `site-sign` admits it under one rule: at most one `q`, authored by the site's own key. The note's NIP-73 `i` tags now carry this site's show or episode page as the optional third element, the URL hint Fountain writes on every boost note; nothing parses it back. Boost All's summary quotes nothing, on purpose — see [`money-boosts.md`](money-boosts.md). Two consequences fall out of machinery that already existed: `quotedEventIds` dedupes our own wrapper against its receipt in `<BoostExplorer>`, exactly as it does Fountain's, so one payment stays one card; and `buildNote` leaves the amount alone, because it adopts a quoted receipt's figure only when the wrapper carries no `amount` tag and ours always does. Why the receipt rather than our own tag, and why the quoted figure is a per-leg number, is in [`money-boosts.md`](money-boosts.md) — that is the money side, and the rules that can lose funds or name the wrong payer live there.

**`lib/nostr/zap-receipt.ts` has four live callers**: `buildNote` reads a quoted
receipt's amount through `zapReceiptAmountMsat`, the note card, an answer and a
quote take their person from `eventPerson`, `<LiveChat>` renders receipts in
a stream's chat, and `fetchZapsReceivedBy` parses the zaps section. It kept
earning its place through the release where the explorer read no receipts at all,
which is why it was there to restore them. Its `zapReceiptAmountMsat`
keeps the original precedence (receipt `amount` → `bolt11` HRP → *then* the
embedded request's `amount`); the third source was appended, so it can only fire
where the old function returned `null`, leaving `buildNote` unchanged. And a
receipt's sender is never `rawEvent.pubkey` — the payer is the kind:9734 author
inside the `description` tag, which is what `parseZapReceipt` exists to reach.

**The page never reads `storage.boosts`.** That log is this device's, for the
signed-in user — on someone else's page it would show the viewer their own
boosts. `<BoostCard>` is unusable here for the same reason: it draws the avatar
out of `identity`.

### What the review pass changed, and why each was wrong

The explorer shipped in six commits and then a seventh (`5165567`) fixing six
defects a review found. Each is a different way for a read-only page to lie, so
they are worth keeping separately rather than as "review fixes".

**The received panel printed a sats total it could not support.** It summed
`DiscoveredNote.amountMsat`, which is the note's `amount` tag, which
`buildBoostNoteTemplate` sets to `value_msat_total` — **the whole boost, before
the value block divides it**. A boost note `p`-tags *every* npub the feed
declared, so one 1000-sat boost split 90/10 between an artist and their host
printed "1000 sats" on both their pages. There is no fix inside the note: the
splits live in the value block, not on this wire, so no per-payee number is
recoverable. The count stayed and the sum went. **The sent side keeps its sum** —
that npub authored the note and did pay the total, so it is the one place the
number is honest. This is the boost modal's `?`-not-`✗` rule reaching a
read-only surface: a number about money that nobody can check is worse than no
number.

**A store-driven view switch is not a navigation.** `<NoteCard>`'s show and
episode links call `selectPodcast` / `openEpisode`, which only `<HomePage>` at
`/` reads. On this route the tap set the store, scrolled to the top, and did
nothing else — no error, no feedback, indistinguishable from a slow load.
`openShow` now pushes `/` when it isn't already there. See the cross-cutting rule
in CLAUDE.md; it binds any future standalone route, not just this one.

**`repostedIds` is not decoration.** `<BoostExplorer>` didn't pass it, so
`alreadyReposted` was false on every card and a viewer could publish a second
kind:6 for a note they had already reposted. The prop is optional, so its absence
type-checks — the only defence is the convention.

**Muting the page's subject emptied the sent panel while the copy blamed
signing.** Every note in that list is authored by the subject, so the shared
`!mutedPubkeys.has(n.pubkey)` filter removes all of them at once, and the empty
message went on to explain site-signing and anonymity — a wrong explanation the
user has no way to see through. The message now names the mute. The received
list is written by other people, so the same filter is ordinary there. Same rule
as the favorites degraded-read notice: a guard that withholds has to say so.

**`decodeURIComponent` in a render body is a crash, not a parse.** Next already
decodes a route segment, and the function throws `URIError` on a malformed
percent sequence — so `/npub/50%` reached `app/error.tsx` instead of the route's
own "isn't valid" branch twelve lines below, which exists for exactly that input.
It is wrapped now. `app/live/[npub]/page.tsx` doesn't decode at all and is the
other valid answer.

**Two ordinary profile links didn't parse.** `parseNpubInput` took the text after
the last `/`, so `njump.me/npub1…/` gave an empty token and
`primal.net/p/npub1…?ref=x` kept the query string and failed the bech32 decode.
The query and hash are stripped first now, then the trailing slash, then the path
segment, then `nostr:` — that order also makes `…/nostr:npub1…` work. Handling a
pasted link is the entire reason the function does string surgery, so the real
shapes are the requirement, not an extra.

One thing deliberately **not** fixed: a bare 64-char hex string cannot be told
from an event id — they are the same shape — so a pasted event id resolves to a
person who does not exist and both panels come back empty. The bech32 forms
(`note1…`, `nevent1…`) are rejected properly. The doc comment says so rather than
claiming note ids are rejected in general.

### The suggestion row names a person, not an npub

`Boosts for npub180c…wsyjh6w6` is not something anyone can check. You pasted a
string you cannot read, and the row asks you to commit to a navigation on the
strength of it — **the profile name is the confirmation that you pasted the right
npub**, which is the whole job of that row.

`<SearchBar>` resolves the kind:0 for `npubHit.pubkey` and renders `<Avatar>`
plus the display name. Three details are load-bearing:

- **Seed from `storage.profile` synchronously, then fetch.** A name already in
  cache paints in the same frame as the row; without the seed it arrives a second
  later and pushes the layout under a cursor that is already moving.
- **Read that cache in an effect, never during render.** The box is
  server-rendered at `/`. This row can never be in the server HTML (it needs
  typed input), so it would get away with it — and that is exactly why the habit
  is worth refusing here, on the surface where it is free.
- **The short npub holds the name slot until a profile lands**, and permanently
  for an npub with no kind:0, so the row never reads "Boosts for" and then
  nothing. `<Avatar>`'s deterministic colored initial does the same job for the
  picture. The avatar **replaces** the ⚡ rather than joining it — the input's own
  left icon already carries that.

The npub is deliberately not kept beside a resolved name. It is one line, and the
full npub is in the input directly above for anyone who wants to compare it.

### The playlists this npub made (with community playlists only)

`<NpubPlaylists>` (`components/npub-playlists.tsx`) puts a **Music playlists** section
first on the page: the community playlists the npub made in this app, read from
`/api/community-playlists?owner=<hex>`. Chad asked for it on 2026-11-19 and asked
that it ship with community playlists, so **it sits behind
`COMMUNITY_PLAYLISTS_ON`, the switch the maker and the list read** — off, it
renders nothing and sends no request, and the main site keeps today's page.

- **Only playlists made here.** The maker's key is a column in our own store, so
  the owner query is exact. A feed from another app that names the npub in
  `<podcast:txt purpose="npub">` cannot be found from the npub: Podcast Index does
  not search by key, and reading every curated feed on each visit is a fan-out
  for a guess. The description says "made in this app" for that reason.
- **`null` is no answer; `[]` is a fact.** An empty list renders NOTHING — most
  npubs never made one, and a heading over "none" on every boost page is noise.
  A failed read renders the heading with RETRY and no count, so the page never
  claims the person made none. Nothing renders while the store is asked.
- **Muting the npub hides the rows and says so**, in the words the "Boosts sent"
  section uses, and keeps the count.
- **A row opens like `/playlists` opens one**: `selectPodcast`, then
  `setShowOrigin({ path: '/npub/<npub>', label: 'boosts' })`, then `/`. "boosts"
  is the label `<NoteCard>` gives this page, so both ways off it return with the
  same words. The rows pass `piUnasked`: Podcast Index was never asked about a
  playlist from our store, so a NOT IN PI stamp would be a guess.
- **The fold** is `bmb:sect_collapsed` with the value `npub:playlists`, beside
  `<FeedSection>`'s `npub:sent` and `npub:recv`.

`npm run e2e:npubplaylists` drives it against the local Postgres, with a `--off`
half against a server started without the switch (the script's header gives
both commands). Its late-answer check passes even with the component's own
counter removed, because Next mounts a new page for each npub; it pins what the
reader sees, not the counter.

## The read index (`services/nostr-index`)

A server-side cache of public Nostr events, deployed separately on Railway. It
exists because every Nostr read in this app happens in the browser, against
relays, on every page load — and one feed load is four serial stages with
nothing on screen until the last one resolves:

```
warmRelays (≤3s) → kind:1 collect (≤8s) → reply tree (≤8s × up to 6 depths) → profiles (3 stacked passes)
```

The index answers all of that in one request. `assembleFromBundle`
(`lib/nostr/discover.ts`) turns the response into the same `DiscoveredNote[]`
`assembleNotes` builds, sharing `buildTree` and `splitTopLevel` with it so the
two paths cannot disagree about how a thread is shaped.

**It is an accelerator and never a dependency.** Unset `NOSTR_INDEX_URL` and
every path falls back to relays exactly as before. That is also the rollback.

### The rules that are not derivable from reading the code

- **`null` from the index means "no answer", never "there are none".** Every
  function in `lib/nostr/index-client.ts` returns `null` for unconfigured,
  unreachable, timed out, refused, unparseable *and for an empty result*. The
  empty case is the surprising one and it is deliberate: an index that has not
  crawled a show yet is indistinguishable from a show with no notes, and letting
  the fast path assert the second would replace a slow-but-correct feed with a
  fast-and-wrong one. The proxy answers **503**, never an empty body, for the
  same reason. Any new index-backed surface inherits this.
  - **`indexSearchProfiles` is the ONE exception, and it is exempt for reasons
    the rule itself names.** A name search has neither property the rule rests
    on: nobody matching `zzq` is the complete and correct answer, and there is
    no relay pass behind it that might know better, because relays cannot do
    prefix search at all. So its two states ride on the HTTP status — `null` is
    still "no answer", `{ matches: [] }` is "answered, nobody by that name" —
    and `/profiles/search` answers **200 with an empty envelope**, never a 4xx.
    That is not leniency: `askIndex` returns null for any `!res.ok`, the proxy
    turns null into 503, and `ask` latches `indexOffUntil` (five minutes) for the whole tab,
    so one 400 on a one-character query would switch the index off for the
    global feed, every podcast feed, live streams and zaps until reload.
  - **It returns an OBJECT rather than an array, and that is load-bearing.**
    With `Event[] | null` both states are falsy, and the first call site to
    write `if (!result)` collapses them silently — which is the failure this
    whole rule exists to prevent. An object cannot be collapsed by accident.
    The caller must render the two differently: "nobody here by that name" is a
    claim about a corpus of people who have posted a boost, never about who
    exists on nostr, and it must not close the paste-an-npub path.

- **The three sources UNION, they do not replace.** `useNostrFeed` paints
  localStorage, then the index, then relays, merging by event id. The relay pass
  finishes many seconds after the index one and asks a *different* question —
  the index holds what it has seen since deploy, each relay holds whatever it
  kept — so a replace would make notes VANISH from a feed the user is already
  reading, seconds after they appeared, with nothing on screen explaining it.
  Notes are append-only and carry their own id, so a union is both correct and
  the only shape that cannot lose one. On a collision the newer pass wins: a
  note whose author profile resolved on the second pass must not revert to the
  anonymous version from the first.

- **The index pass runs ALONGSIDE the relay pass, never in front of it.**
  Awaiting the index first makes an index that is merely *slow* worse than no
  index at all, because the relay query would not have started yet.

- **A relay failure is only an error when nothing is on screen.** An index hit
  followed by a relay failure is a working feed, and saying otherwise is a claim
  the user cannot check. Same rule in the boost explorer's zaps panel, which
  keeps a populated list rather than blanking to `[]`.

- **Every event is verified client-side, chunked.** The index verified it all
  before storing it, so a failure here means that service or its database was
  tampered with — checking again is what stops a compromised index putting sat
  amounts under someone else's npub. It costs ~3ms per event, which the relay
  path also pays (nostr-tools verifies everything it receives) but spreads
  across an 8-second window. Arriving in one lump it would freeze the main
  thread, so `verifyAll` yields between chunks of 15.

- **Reply nesting is recomputed from NIP-10 on the client, not taken from the
  server's shape.** The index finds replies with a recursive walk over `e` tags,
  so a note carrying both a `root` and a `reply` marker is reachable from two
  parents. `getParentEventId` decides which is real, and it stays the only place
  that does. `assembleFromBundle` loops until nothing new attaches, because the
  bundle is not ordered by depth and one pass would silently drop everything
  below depth 1. A reply whose parent is outside the bundle is dropped, never
  promoted to top level — rendering a reply as a standalone boost is worse than
  not showing it.

### What it must never index

Enforced in `services/nostr-index/src/ingest.ts` (`FORBIDDEN_KINDS`) rather than
only in the subscription filters, because **a filter is a request and a relay
may send anything** — pinned by `verify/check-indexer.mjs`, which pushes a
kind:10333 down a subscription that never asked for one.

kind:10333 favorites, kind:10000 mutes, kind:3 follows, kind:30078 backups,
kind:4/1059 DMs, kind:10002 relay lists. The first four drive destructive
replaceable-event writes on the client or carry ciphertext; **a stale index read
of kind:10333 satisfies `mergeFavoritesList`'s removal test and deletes entries
another app wrote, on someone else's device, with no undo.** The favorites
speed-up comes entirely from the Podcast Index tables — the kind:10333 read
itself keeps coming from relays, always.

**A kind:5 is remembered, not only applied** (`deletion_requests`,
`005_deletion_requests.sql`). Relays serve history out of order and the kind:5
and its note reach the index through different subscriptions, so a deletion can
arrive first; it used to update the rows that existed and be forgotten, and the
note then landed live. The insert now reads the table, and an advisory lock per
event id serializes the two, because `take` is fire-and-forget and they can
commit at once — `check-indexer.mjs` races 40 pairs, and without the lock most
of them land live.

**No degraded-read decision is ever downstream of the index.**
`lib/nostr/read-trust.ts` stays the only authority, and the index never feeds it.

### `carried` — rendering a half you do not publish

`claimedByBaseline` used to answer two questions with one filter, and only one of the answers was right. It decides what may leave the inactive half for a **publish** — adopting more than the baseline claims turns another writer's private entry into a plaintext `i` tag, which relays index and which cannot be taken back. It was also deciding what reached the **screen**, and there it was hiding the user's own favorites from them.

Measured on a real account: **287 entries in the encrypted half, rendered as none**, with `favoritesSync` reporting `'ok'`. The device claimed nothing in that half, so the filter dropped all of it — and nothing anywhere said so. The format's own private-half note names this exact failure: filtering the half you do not write down to your own claims *"hides the user's own favorites from them, on the device they just made the choice on"*.

**So the store now renders both halves and publishes one.** Entries the filter excludes are marked `carried` (`lib/types.ts`) instead of dropped, and `localFavoriteEntries()` — the single funnel from store to wire — skips them. The publish is byte-for-byte unchanged by this; only the screen changed.

**A carried row gets no heart, and the absence is the answer rather than an omission.** This device does not publish the entry, so a toggle would edit the store, leave the wire untouched, and be undone by the next hydrate: a control that reports success and does nothing. `<CarriedNote>` says *saved in another app* on the row instead — on the row and not in a legend, because carried rows interleave with ordinary ones and there is no other way to tell why this one differs.

**The same holds at every other heart (2026-12-25): the album page, a track, a row menu, the player.** They showed a live control, and two presses rebuilt the row as this device's own: a public entry, of what another app keeps private. `HeartButton` draws `<ElsewhereMark>` ("♥ in favorites") for a `carried` entry instead, for all six hearts, and its label says that the change belongs in the other app. At sign-in a cached `carried` row wins over the same favorite made signed out.

**`carried` is set or CLEARED on every cycle, never left from last time.** An entry stops being carried the moment this device claims it, and a stale `true` would silently drop it from the next publish. An entry present in the ACTIVE half is never carried, whatever the inactive half says — a feed can be in both, and `joinPartitions` keeps only the first copy.

### The whole-list move (`WHOLE_LIST_PRIVACY_MOVE`, ON since 2026-09-02)

Spec vector 13: going private takes the whole list, ours and theirs. Without it a user gets *"97% private"* — a choice honoured for most of their list with nothing naming the part it did not reach. `syncFavorites` implements it, folding the public half into the private one with `foldHalves`.

**`foldHalves`, never a concatenation.** An entry can be a group in both halves at once, and concatenating emits one feed as TWO groups — double-counted by every reader, its items given two parents. That defect shipped in the format's reference implementation and in Project StableKraft, in opposite directions; it is spec vector 15, fixed in both. Folding rather than dropping the duplicate, because the incoming group may carry items the receiving one does not: this is a move, and those items are the user's too.

**Moved entries are deliberately NOT claimed in the baseline.** Nothing local backs them, so a claim would read as our own removal on the next cycle and delete them.

**The flag is ON, and the prerequisite was on this app.** The spec's sequencing is explicit: an app must be able to read AND render the other half before anything moves entries into it on that app's behalf, or the move is indistinguishable from a deletion on that app's screen. StableKraft turned its own move on in August citing this app's rendering — a citation that was true of the code and false of the behaviour until `carried` existed. Ship the rendering, confirm on a real account that a moved entry appears, then turn this on.

**The asymmetry does not depend on the flag and must survive its removal.** public → private may move another app's entries; private → public may not.

**A MOVE BETWEEN HALVES IS A MERGE, NOT A COPY, AND IT FOLDS ON THE READ SIDE.** Spec vectors 29 and 30, added by PC20-Nostr#38 and #40 on 2026-09-08. Two rules in one, and the second is the one that looks like a detail.

*Rule 3 runs on both halves.* An entry this device claims in the half being emptied and no longer holds is an unfavorite the user made here, and it must be dropped rather than ride the move across. There is no second chance at it: the baseline written beside the move cannot claim what the device does not hold, so no later cycle can remove it. One cycle showed a stale entry; two showed it was permanent.

*And the emptying half is merged against the REAL local state, with `append: false`.* `syncFavorites` splits one local list by the mode, which hands the inactive half `EMPTY_LOCAL`. That is right on an ordinary cycle and wrong here, because it does two things at once and only one of them is wanted. It turns the append pass off — wanted, since the receiving merge appends what we hold, once, and appending it here too opens a second `medium` run and the list never reaches a fixed point. But it takes the `held` set with it, and the removal test needs that set: without it every entry reads as unheld, the whole half is dropped, and the receiving merge re-adds what we hold from local state, **in local order**. Tag order is the data, and it was gone before `foldHalves` ever ran.

So `MergeInput.append` exists, and it gates pass 2 and only pass 2 — **`append` decides what is ADDED, never what is kept**. The spec's reference had an `adoptAll` flag here first and deleted it: row 2 of the merge already carries an entry this device neither holds nor claims, so the flag's only real effect was to suppress the removal row, on both move branches, silently.

**Two things that look gateable and are not.** The `localFed++` on a keep path stays outside the `append` gate — those count nodes kept because we hold them, which is what the `wholesale-delete` guard reads, and gating them makes every whole-list move report zero on both halves and get refused as a wipe. And `merged` / `privateMerged` are still computed the ordinary way, because `movingWholePublic` reads `privateMerged.nodes.length` and that count is the one that answers *is there anything left in there to disclose*.

**The emission order changes in the private → public direction too**, and the suite does not catch it: entries arriving from the emptied half take the wire positions and anything this device adds is appended after them. Vector 17 asserts membership there, so `check:favsync` pins the order instead.


## A server read of kind:10333 for Most favorited (`lib/most-favorited-server.ts`)

The `/api/most-favorited` count (docs/feeds.md) is the only server code that reads favorites. It reads them and keeps totals; it writes nothing and stores no pubkey.

- **Raw WebSockets, not `newPool()`.** nostr-tools 2.19.4 leaks a `MessagePort` per message in Node (below), and a count reads thousands of events, so `reqOnce` (`lib/relay-req.ts`) opens Node's global `WebSocket`, sends one REQ, and closes at EOSE, at the time cap or at a size cap. Each event is checked with `verifyEvent` from `nostr-tools/pure`, and for the kind it asked. `eose` is true only when the relay said so: a timeout, a CLOSED, a dropped socket or a cap is "did not answer", which is what lets a degraded count keep the last copy. `check:relayreq` drives the shipping function against a local relay that misbehaves on purpose (no EOSE, a flood, an oversized message, a forged event, another subscription, a CLOSED).
- **Fixed relays only.** The relay lists are constants; a relay named in an event is never opened.
- **relay.damus.io gets no User-Agent** (`NO_UA_RELAYS`): it refuses a WebSocket that sends one (measured 2026-11-29 for the Haven dashboard, again 2026-12-08). primal, purplepag.es, podtards and chadf.nostr1 accept `BRAND.userAgent`.
- **The read index cannot do this**: `services/nostr-index` forbids kind 10333 (`FORBIDDEN_KINDS`) on purpose. Do not lift that for this count.

## An nevent relay hint must go through `withExtraRelays`, not into the shared pool

`fetchSocialInteractThread` (`lib/nostr/discover.ts`) unioned up to four feed-supplied hint relays into the relay list it handed `withPool`. `withPool` returns the **long-lived shared pool** and deliberately never closes anything — that is its whole purpose, and `lib/nostr/pool.ts` says in place that one-off extras MUST be torn down or they accumulate sockets for the life of the tab.

These hints come out of the `nevent` in a feed's `<podcast:socialInteract>` tag, so **the feed author chooses the hosts**. `<EpisodeSocialThread>` calls this once per episode, so twenty episodes carrying the tag meant up to 80 permanent sockets to addresses somebody else picked, cleared only by a reload.

The two sibling call sites that take nevent hints already did this correctly; this one was the exception. The whole read stays inside the `withExtraRelays` scope — `assembleNotes` runs the reply, profile and quote passes, and closing the extras before those would leave them querying a relay set the anchor was not found on.

## The leaked relay socket, and why the fix is ours rather than a bump

`nostr-tools` 2.19.4 drops a WebSocket on every failed relay connect. `AbstractRelay.connect()`'s connection-timeout branch rejects, clears `connectionPromise`, calls the relay's `onclose` and closes every subscription — and never touches `this.ws`, which is still `CONNECTING`. The `onerror` branch routes to `handleHardClose`, which does not touch it either. Upstream is [nbd-wtf/nostr-tools#550](https://github.com/nbd-wtf/nostr-tools/issues/550), fixed in 2.25.2 by adding `this.ws?.close?.()` to both branches.

A socket in `CONNECTING` is not garbage the browser can collect. It is held until the handshake resolves, and it counts against the per-renderer WebSocket budget. In a tab left open for a day, every dead relay in every scan spends one more slot; past the cap new sockets are refused, which surfaces as feeds that hang and publishes that silently reach nobody — the same two-stage degradation `docs/wallets.md` records for the leaked NWC clients, and just as hard to read as a leak because a reload clears it.

**There is a second hole, it is not in the upstream issue, and it is the one that costs this app most.** 2.19.4's `close()` is guarded on `readyState === OPEN`:

```js
if (this.ws?.readyState === this._WebSocket.OPEN) this.ws?.close()
```

So an *explicit* close cannot reclaim a socket that never finished connecting. `withExtraRelays` (`lib/nostr/pool.ts`) exists precisely to close its one-off extras — the nevent hints the section above is about, hosts a feed author chose — and for a dead extra that `pool.close()` is a no-op. 2.15.0, the copy `@getalby/sdk` still carries, closed unconditionally; the `OPEN` guard arrived later, so this is a regression the pin froze us onto rather than a bug we inherited.

**The bump is not available.** `2.20.0+` added `limit: 0` to the NIP-46 subscription filters in `fromURI` and `setupSubscription`, which drops the remote signer's connect-ack on our relays and hangs `nostrconnect://` pairing — the reasoning is in [`signers.md`](signers.md), and 2.25.2 still carries it at both call sites. Trading a socket leak for a sign-in that never completes is the wrong direction: the leak degrades a long-lived tab, the pairing break stops Clave, Primal and Amber users getting in at all. So the pin stays and the upstream fix is applied from our own code, in `lib/nostr/relay-socket.ts`.

**The handle is `Object.getPrototypeOf(Relay.prototype)`, and it has to be.** `nostr-tools/lib/esm/index.js` is a bundle carrying its own copy of `AbstractRelay`; `nostr-tools/abstract-relay` is a second module with a second copy. `SimplePool` is imported from the root, so it instantiates the bundled class — patch the subpath's and everything type-checks, lints, builds and does nothing whatsoever. The root does not export `AbstractRelay` at all. `Relay` is exported and `extends` it, so its prototype's prototype is the object the pool's relays inherit from. `scripts/check-relay-socket.mjs` drives a real `SimplePool.ensureRelay` and asserts the socket goes from `CONNECTING` (measured *before* the patch is installed, in the same run) to `CLOSED`, because that is the only way the claim stays true across a future bump — 2.25.2 has already moved `connectionTimeout` out of the constructor and into a `connect(opts)` argument.

**Detaching the handlers before closing is not tidying.** Closing a `CONNECTING` socket fires its `onclose`, which re-enters `handleHardClose` → the relay's `onclose` → `SimplePool`'s map delete, on a relay that has already been torn down once. Nothing there is unsafe to run twice, but a second teardown is a second chance to be wrong, and 2.25.2 detaches in its own `close()` for the same reason. The already-closing case returns *before* detaching: a socket the library closed itself is still owed its `onclose`, and that one it is entitled to see.

**`newPool()` (`lib/nostr/pool.ts`) is the only way to build a pool.** The install is a prototype patch, so in principle one call anywhere covers the tab — routing all five construction sites through one door is what keeps that true when a sixth is added in a file nobody thought to check. The three short-lived NIP-46 pools in `bunker.ts` need it most: a `nostrconnect://` pairing waits out its whole 120-second window against a two-relay set a phone may never reach, and `docs/signers.md` already records that every app-switch used to stack another set of sockets against the per-host limit on the exact device the flow exists for.

**The `@getalby/sdk` copy at 2.15.0 is deliberately left alone.** It leaks on a failed connect the same way, but its `close()` is unconditional, and [`CLAUDE.md`](../CLAUDE.md) already requires every `client()` in `lib/v4v/nwc.ts` to be closed in a `finally` — which runs on a connect failure too. So that copy's sockets are reclaimed by the teardown this repo already mandates. Lifting it with an `overrides` entry would move a package we do not control across ten minor versions to fix a path that is already covered.

## The yielded MessagePort, and why the browser is a different question from Node

`AbstractRelay` pumps every incoming message through `handleNext()` and then `await yieldThread()`. In the pinned 2.19.4 that yield builds a fresh `MessageChannel` per message, calls `port1.start()`, and closes neither port (`node_modules/nostr-tools/lib/esm/index.js:593-613`, awaited from `runQueue` at `:820`, driven from `_onmessage` at `:1006`).

The service half of this is settled — [#312](https://github.com/ChadFarrow/boostmebitch/issues/312), `services/nostr-index/src/node-yield.ts`, measured at 2,375 B/message and pinned by `verify:yield`. The browser half is [#313](https://github.com/ChadFarrow/boostmebitch/issues/313), and it is **not the same question**, because the answer is per engine.

**Chrome retains the ports, structurally.** Blink decides collection with `MessagePort::HasPendingActivity() { return started_ && IsEntangled(); }`, beside the comment *"entangled message ports should always be treated as if they have a strong reference"*. nostr-tools starts port1 and closes nothing, so both conditions hold for the life of the page. **The `removeEventListener` inside the handler does not help** — Blink never consults listeners, which is the trap here: the library looks like it cleans up after itself.

**WebKit does not.** `virtualHasPendingActivity()` returns false once a port has no message listener, and the handler removes its own. So the pair becomes collectable and Safari — including the installed iOS home-screen app, which is where this app is tested most — does not pay it. **This is a Chrome and Android problem.** Do not generalize a measurement taken on one engine to the other.

### Measured, with a control

`npm run e2e:yield` drives the real app in real Chrome and compares two arms differing by exactly one thing: whether the ports a yield builds are closed after delivery. Over 60,000 yields, three runs:

```
  stock    100.0% of ports kept    ~20,000 msg/s
  closing    0.0% of ports kept     ~8,000 msg/s
  cost     ~4,100 B of renderer memory retained per relay message
```

Not one port is collected in the stock arm — the 100% is not a rounding artefact, it is every port the page ever built.

**Quote the RSS difference between the arms, never one arm's RSS.** Neither allocator returns pages eagerly, so each arm's figure is a high-water mark including the message churn both pay equally; the stock arm alone overstates the leak by roughly 2x. And **do not quote the V8 heap number** (`Runtime.getHeapUsage` reported ~130 B/yield): a Blink `MessagePort` is an Oilpan object holding a Mojo pipe, mostly off that heap, so it understates by more than an order of magnitude.

### Does it matter? On a homepage, less than it looks

`npm run e2e:yield -- --live` ran a signed-out homepage against the real relays for five minutes (gone since 2026-12-19: no test opens a public relay). Across two runs, **every yield landed in the first minute** (1,762 and 3,168) and the **last minute took zero**. So the cost is bounded per page load at roughly 8–13 MB, and it does **not** grow with session length on that surface — which is the opposite of the service, whose whole problem was that it ran for days.

That is the argument against rushing a fix, and it is why #313 stays open rather than becoming a patch. Two things it does not cover, and either could change the answer: `lib/nostr/live-chat.ts` holds a subscription open for the life of a live show and polls every 12s, and a long session of in-page navigation pays the cold-load burst again on each show it opens.

### If a fix is ever wanted, it needs no build-time patch

`yieldThread` is module-private, but **`runQueue` is an ordinary method on `AbstractRelay.prototype`**, and `queueRunning`/`handleNext` are `private` only in the `.d.ts` — no runtime privacy, the same situation `signers.md` records for `BunkerSigner.pool`. So the handle already used for the socket fix above, `Object.getPrototypeOf(Relay.prototype)` (`lib/nostr/relay-socket.ts:104`), reaches it. No `patch-package`, no webpack alias, no global touched.

**The shape is a pooled channel, not a per-message close.** The control arm closes both ports per message and runs ~2.7x slower for it. React's scheduler shows the right pattern: one `MessageChannel` at module scope, driven forever (`scheduler/cjs/scheduler.production.js:197`). A `runQueue` override awaiting a single pooled channel keeps the yield and drops the churn.

**Never fix it by deleting `globalThis.MessageChannel`**, the way the service does. Two reasons, and the one this repo used to give was wrong — it said the yield becomes a no-op, but 2.19.4's ladder has three rungs, so a page lands on `setTimeout(resolve, 0)`. The real reasons: that path is clamped to 4 ms past nesting depth 5, capping the drain at roughly 250 messages/second under exactly the burst the yield exists for; and **React's scheduler reads that global at module load**, so deleting it degrades React's own scheduling. Node had no such neighbour, which is what makes the delete acceptable there and nowhere else.

### Two traps in measuring this, both already paid for

**`bmb:relays` cannot point the app at a local relay.** `storage.relays` has exactly one reader, `resolvePublishRelays` (`lib/nostr/relays.ts:161`), so it governs publishes and the reads that go with them — favorites, mutes, backups. The feed, the live-stream strip and the profile ladder use `DEFAULT_RELAYS` / `LIVE_STREAM_RELAYS` / `PROFILE_RELAYS` directly and ignore it. The first version of `e2e-yield.mjs` set it and received **zero** REQ frames while the page happily drained the public network — a run that looks hermetic and is not. Redirection has to happen at name resolution instead (`--host-resolver-rules` onto a local TLS pump), which is what the script does now.

**A probe on `MessageChannel` must arm on `start()`, not on construction.** React's scheduler builds one and drives it with `onmessage`, never calling `start()`. Counting constructions folds it into the numbers, and a control that closes ports would close **React's scheduler channel** underneath the page.

## Rules CLAUDE.md states in one clause: the rest of the reasoning

- **`assertPublished`.** Put the assert in the feature's own publish wrapper, not at each call site: a call site is the place one gets forgotten, which is how the favorites baseline shipped without it.
- **`trustworthy`.** nostr-tools also synthesizes an EOSE on a timer, so a query that does not pass `syntheticEoseTimeoutFor(maxWait)` can report "nothing answered" as an answer.
