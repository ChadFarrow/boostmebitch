# Signers — NIP-07, Amber, bunker, local key, Google onboarding

Read before touching `lib/nostr/signer.ts`, `amber.ts`, `amber-callback-url.ts`, `amber-safe-text.ts`, `bunker.ts`, `local-signer.ts`, `google-auth.ts`, `drive-backup.ts`, `backup-crypto.ts`, `local-key-store.ts`, or `components/nostr-auth/`.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the reasoning.

## Signers (NIP-07 + Amber NIP-55 + NIP-46 bunker + local key)

The whole codebase reads `window.nostr`. Four paths feed it, swapped by `lib/nostr/signer.ts`:

- **NIP-07 extension** (Alby, nos2x, Flamingo, nostash on iOS Safari). Already at `window.nostr`; we don't polyfill. Sign-out clears `bmb:npub` and leaves `window.nostr` alone.
- **Amber on Android, primary path: NIP-46 over a `nostrconnect://` link — since 2026-09-03, and this is how StableKraft's "Amber (Android)" button has always worked** (`components/Nostr/Nip46Connect.tsx` there: `window.location.href = nostrconnect://…` on Android, then the ordinary relay session). The modal's Android "Sign in with Amber" calls `loginWithNostrConnect` and opens the URI in Amber; Amber's installed build (the `free` flavor on Zapstore and F-Droid) registers `nostrconnect` as a BROWSABLE scheme on `SignerActivity`, and `getIntentData` routes a `nostrconnect:` intent BEFORE the `Browser.EXTRA_APPLICATION_ID` branch, so the Chromium change below never touches it. Nothing returns by URL: no callback tab, no clipboard, no reload, and every later signature rides the relay like any bunker — which also means it lands under `unattendedDecryptOk() === false` like Amber-as-bunker always has. The URI is opened ONCE per memoized URI (`amberNcOpened`); the visibility-return retry re-subscribes without re-launching Amber, because Android suspends the page's WebSocket while the user is in Amber and the ack can land on a dead subscription. The `offline` flavor registers only `nostrsigner`, which is why the NIP-55 path stays as a secondary button.
- **Amber on Android, fallback path** (NIP-55, `lib/nostr/amber.ts`). Polyfills `window.nostr` with an `AmberSigner` dispatching via the `nostrsigner:` URL scheme, inside an `intent:` URL ("The request" below), and reading results from the system clipboard: `<urlEncoded payload>?compressionType=none&returnType=event&type=<…>` (no callbackUrl, per spec) → user approves → first user gesture (`pointerdown`/`touchstart`/`keydown`) reads the clipboard with fresh transient activation. `restoreAmberSigner(pubkey)` is the synchronous page-load fast path.
- **Clave on iOS** (`lib/nostr/clave.ts`). NIP-46 and nothing else — no NIP-55 surface, no URL-scheme signing round trip, no `window.nostr` injection, and NIP-55 is titled "Android Signer Application" with no iOS section, so there is nothing else to build against. It is therefore a **bunker like any other**: `bmb:signer` stays `'bunker'`, the transport is `bunker.ts`, and `unattendedDecryptOk()` already excluded it. What is Clave-specific is three things and only three: the one-tap hand-off (a real `<a href>` to Clave's Universal Link, the bare `nostrconnect://` URI as the escape hatch, because Clave's App Store build ignores `clave://`), `wss://relay.powr.build` in the URI, and the queued-approval retry — all below.
- **Primal on iOS and Android** (`lib/nostr/primal.ts`). NIP-46 over the SAME `nostrconnect://` pairing every other method here builds — same client key, same relays, same `perms` — so it needs no new machinery and is a bunker like the rest. What is Primal-specific is one launch URL, and it differs by platform for a reason worth keeping straight. **iOS takes the bare scheme**, dispatched from a scripted click, which a custom scheme (unlike Clave's Universal Link) allows; StableKraft ship exactly that. **Android must name the package**: Amber already claims `nostrconnect://`, so a bare dispatch opens the OS chooser and the *Amber* row and the *Primal* row would do visibly the same thing one list apart — `intent:<connection>#Intent;scheme=nostrconnect;package=net.primal.android;end`, the shape Conduit's `androidSignerConnectUrl` ships. **The query is sliced, never re-encoded**: the URI already carries its own percent-encoded `?relay=…&secret=…&perms=…`, and a second pass through `URLSearchParams` is how a pairing reaches a signer mangled. `primalConnectUrl` returns `null` on a URI carrying a fragment, whitespace or a control character, and the caller then renders no button — safe here because nothing downstream reaches the network with it.
- **NIP-46 bunker** (`lib/nostr/bunker.ts`, wraps nostr-tools `BunkerSigner`). Paste a `bunker://` URI or generate a `nostrconnect://` one. Reconnect on reload is async (`restoreBunkerSigner()` rebuilds from `bmb:bunker:{uri}` plus the `clientSk` sealed in IndexedDB `bmb-keys` — `lib/nostr/bunker-keys.ts`, docs/storage.md); signing calls before it resolves throw, but nothing signs unprompted post-load. Works with Clave, nsec.app, Amber-as-bunker, Primal. **A bunker is NOT assumed to answer inside the browser** — see "An out-of-browser signer is two signers" below.
- **Local key** (`lib/nostr/local-signer.ts`). The only path where *we* hold the key. Two doors lead to it: Google onboarding, where the user starts with no Nostr identity, and **a pasted nsec inside the iOS app** ("Paste your nsec" below). Signs in-process via `finalizeEvent`, implements nip04 + nip44 directly. The restore on load (`startLocalRestore`) is **async** (IndexedDB read + decrypt), so it follows the bunker pattern, not Amber's. `startLocalRestore` reads it again when it did not open, and ends the session only on a proof ("A session ends on a press, or on a proof" below). `readLocalKey` **refuses a key whose pubkey doesn't match `bmb:npub`** — `putKey` swallows IndexedDB failures, so signing in as B on a device still holding A's ciphertext would run the session off the in-memory copy while disk keeps A, and after a reload sign everything as A while the UI says B.

> **`nostr-tools` is pinned to exact `2.19.4` — do NOT bump or relax the caret.** The `2.20.0+` NIP-46 rewrite added `limit: 0` to the `nostrconnect`/bunker subscription filters (`fromURI` + `setupSubscription`), which on our relays silently drops the remote signer's connect-ack, so **Primal's `nostrconnect://` login hangs and times out**. Latest (`2.25.2`) and `master` still carry it, at both call sites — so the pin also costs us the leaked-relay-socket fix that 2.25.2 shipped, which is applied from our own code instead (`lib/nostr/relay-socket.ts`, reasoning in [`nostr.md`](nostr.md)). `npm update` or a `^`/`~` range reintroduces the break. `NOSTRCONNECT_RELAYS` is a **two**-relay set, and the count is a decision rather than what was left over. **`wss://relay.powr.build` is not redundancy and must not be pruned as if it were.** It is Clave's own persistent proxy — the subscription that fires the APNs wake, which is how a closed Clave answers at all — and Clave's `docs/nip46-compatibility.md` states that a client without `switch_relays` (nostr-tools ~2.17, and we pin exactly 2.19.4) *"cannot successfully complete nostrconnect pairing unless the URI already embeds wss://relay.powr.build"*. **No trailing slash**, and that is not cosmetic: `createNostrConnectURI` writes the string into the URI verbatim, so these are the exact bytes the signer's side reads. It carried one while the flow was slow; Conduit — whose iOS Clave flow works — ship it bare. nostr-tools' `normalizeURL` strips it before opening a socket, so *our* pool never cared; the reader that matters is the other one. **The set used to hold five, and cutting damus, primal and nos.lol is the fix rather than a tidy-up.** The argument for a wide set was ack redundancy across an iOS app-switch. On iOS it buys the opposite. WebKit bug 302561: on affected builds iCloud Private Relay can allow only the **first** WebSocket to a given host and port — recorded by Conduit (github.com/Conduit-BTC) in their mobile-Safari QA baseline, which also insists the exact OS and Private Relay state be written down on every iPhone run. The bunker runs on its **own** `SimplePool`, separate from the app-wide pool by design, and all three of those share a host with `DEFAULT_RELAYS` — so on such a device their sockets are the *second* to their host and may never open: three relays the signer can reach and this page cannot, which presents as a pairing that is merely slow. `relay.nostrconnect.com` and `relay.powr.build` are the only two nothing else in this app connects to, which is what makes them the pair the handshake can rely on. **The second relay must also be UP, because Clave waits for it**: Clave connects to every relay in the URI (10 s timeout each) and publishes its connect ack only after all have settled, so a dead relay delays the ack by 10 s and an iPhone user who returns sooner gets Clave suspended before it sends. `relay.nsec.app` was that relay until it refused connections on 2026-09-25; a simulated Clave-order pairing measured the ack at 10,035 ms with it and 636 ms with `relay.nostrconnect.com`. **Conduit reach the same number from the other side**: `pairRemoteSignerFromNostrConnect` REJECTS a pairing with fewer than 2 or more than 3 relays. Two to three is the interoperable window — do not grow this list back without measuring what the extra relay answers on a phone. The set is unconditional rather than Clave-scoped because `startNostrConnect` memoizes ONE `{uri, clientSk, secret}` per session, shared by the iOS Clave button, the Android Amber button and the QR box — a second URI in one session would invalidate a QR the user had already scanned, which is the exact failure that memo exists to prevent. **And this is not the "adding a relay is a latency decision" rule from [`nostr.md`](nostr.md)**: that one is about broad scans, which resolve at *aggregate* EOSE and so pay a silent relay its full ceiling. A NIP-46 exchange resolves on the first matching kind:24133 response, so a slow or silent relay here costs nothing — the cost here is the socket, not the wait.

### Amber's round trip does not return by itself — measured, not assumed

`amber.ts`'s header describes the flow as: navigate to `nostrsigner:`, the user approves, "Amber writes the result to the clipboard **and returns focus**", the tab fires `visibilitychange`, we read the clipboard. **The last two steps did not happen on a real device.**

Measured 2026-08-21 on a Pixel 6 (Android 17, no Chrome installed at all — 298 packages, zero matching `chrome`; Brave is the default browser and the only Custom Tabs provider). Brave dispatches the `nostrsigner:` intent with `LAUNCH_SINGLE_TASK`, so Amber opens in **its own task**. Approving finishes that task, and Android returns to the **launcher** — not to the page. The tab never sees `visibilitychange`, the request never resolves, the caller retries, and the prompt comes straight back.

**This is not a Trusted Web Activity problem.** The first sighting was in the TWA, which made it look like packaging. Opening the identical site as an *ordinary Brave tab* reproduced it exactly: same prompt, same approval, same launcher. The TWA only removes the last escape hatch, because its task closes and there is no tab left to switch back to.

Read NIP-55 carefully and it never promised otherwise: with no `callbackUrl` the spec says only that the signer "will copy the result to the clipboard". Returning is the **user's** job. That is what the capture-phase `pointerdown`/`touchstart`/`keydown` listeners in `invokeAmber` are for, and they are the load-bearing half of that design — not a fallback.

**`callbackUrl` is not a drop-in replacement, and reaching for it as a quick fix is the trap.** Amber returns a `callbackUrl` by **navigating** to it. That reloads the page, which destroys the promise the caller is awaiting, so it needs the pending request to survive a load and the result to be matched back to a re-issued call. And it makes *every* signature a page reload — tolerable for a load-time decrypt, unacceptable during a boost, where `publishBoostNote` signs **after** the sats have already gone out (invariant 1 in [`../CLAUDE.md`](../CLAUDE.md)). Any design here has to answer that case before it answers the easy one.

**Which is why the first fix was to stop asking.** `hydrateMutes` ran on every page load and decrypted the private half of the kind:10000 mute list, so a signed-in Amber user was sent to another app **before touching anything**. It now passes `decryptPrivate: false` unless `unattendedDecryptOk()`, and the parked ciphertext still round-trips verbatim.

Two consequences to keep in mind, because neither is free:

- **On Amber the private mute list is never decrypted on a cold start** — `hydrateMutes` is its only caller. Private mutes come from this device's cache, so a *fresh* Amber device applies none of them until something decrypts. That was a silent withholding of the kind [`../CLAUDE.md`](../CLAUDE.md) says must be visible, and the "user-initiated load my private mutes" action this file used to list as the missing piece now exists: `<MutesSyncNotice>` (in the account menu, with a dot on the account button) renders when a private half is present and shut, and its button runs `hydrateMutes(identity, 'user-initiated')`. **The callbackUrl work did NOT close this**: `nip04_decrypt` is deliberately absent from both `RESUMABLE_TYPES` and `AMBER_PERSISTABLE_TYPES`, the second because a decrypt result is a plaintext and the records now reach disk.
- **Adopting the relays' list had a latent bug of its own**, independent of Amber: an undecryptable private section made `privatePubkeys` `[]`, and adopting the relay state wholesale overwrote the cached list — silently un-muting everyone the user had muted privately, with no error. It (`reconcileMutes` now) keeps the cached private entries and takes only the relay's public tags and its newer ciphertext.

### An out-of-browser signer is two signers, not one


### The lists opt out of it; the mnemonic never does

`listDecryptOnLoadOk(npub)` widens `unattendedDecryptOk()` for **the private half
of favorites and mutes, and nothing else**. It is the user's choice
(`storage.listUnlock.chosen`: `true` / `false`), else — never chosen — the signer's
default (`listDecryptDefault`): on for an extension, a key this app keeps and a
bunker, off for Amber. **The choice wins with every signer since 2026-12-21**: "Open
private lists without asking" on Settings › Account and key is a switch, and a stored `'0'`
used to do nothing for an extension. Amber gets a line there and no switch, because an
unattended decrypt is refused for it whatever is stored.

**A NIP-46 bunker opens both lists on load by default (Chad, 2026-12-06).**
Asked whether apps decrypt a private mute list at all (Jumble does, on load, and
keeps the plaintext per event id), he chose it for both lists: *"the user could
set permissions in their signer for this … the pop-up thing is kind of
annoying."* What keeps that at one request per new version of a list, not one per
load, is that both reads ask this device's copy BEFORE the signer: the mute
list's `alreadyOpened` (`knownPrivateContent`) and the favorites' `plainCache`
(`storage.favPrivatePlain`), each matched byte for byte against the `content` on
the wire. **Amber over NIP-55 keeps the press**: its decrypt leaves the page for
another app, and `decryptWithTimeout` refuses an `'unattended'` one outright.
Clave's own prompt behaviour (whether it asks once, or each time) was not
measured.

**The argument is that the measurement behind the gate was about a different
secret.** What was measured on the Pixel 6 is the wallet mnemonic: twelve BIP-39
words full-screen at launch, because Amber renders the decrypted plaintext on its
approval sheet. That call site — `components/nostr-auth` — still calls
`unattendedDecryptOk()` directly and must keep doing so. The two lists were swept
into the same predicate because it was one predicate for three call sites, not
because anyone weighed them. Their plaintext is a list of podcast ids and muted
pubkeys.

**And for the common configuration the gate was buying nothing.** A user who
picked "Approve basic actions" when connecting Amber has the decrypt
auto-approved: no sheet, no plaintext on screen. They were paying two notices
that read as errors, on every cold start, plus a tap, for a protection that in
their setup protects nothing. Reported exactly that way: *"if I just click the
button with the error and it goes away, what's the point?"* — and the answer was
that there wasn't one, because **tapping unlock remembered nothing**. It passed
`'user-initiated'` for that one call and the next load started over, so it was
not a one-time consent but a permanent tax.

`storage.listUnlock` is written **only** from a control the user pressed — the
`unlock` on `<FavoritesSyncNotice>` and the `load` on `<MutesSyncNotice>` write
`'1'`, the switch on Settings › Account and key writes `'0'` — and never
inferred. The switch put back at the signer's own default removes the key. `'0'` is
explicit rather than a removed key because an absent key now means "let the
signer kind decide", which is ON for a bunker. Both write it BEFORE the pass that spends it, because a success
flips the sync status and unmounts the notice mid-await.

**The risk this accepts, so it is not rediscovered as a bug:** a signer set to
approve *each* request manually now prompts on cold start instead of showing a
notice — for each half only when its ciphertext changed since this device last
opened or wrote it (the mutes read asks `alreadyOpened` and the favorites read
asks `plainCache` in place of the decrypt request; see "A half we have opened once" in
nostr.md). That is a worse trade for that user. The switch on Settings
› Account and key is the way back, and it always shows there: granting it removes both
notices, so the surface it was granted from is gone. Amber gets a line in place of a switch.

`unattendedDecryptOk()` (`lib/nostr/signer.ts`) is the one predicate for "may we
decrypt on a cycle nobody asked for". It used to exclude Amber alone, on the
reasoning that a NIP-46 bunker "answers inside the browser".

**That is false for a bunker hosted on the user's own phone**, which Clave,
Amber-as-bunker and nsec.app's mobile mode all are: the request leaves for
another app exactly as a NIP-55 intent does. Signing in with Clave on iOS
demanded four decrypts before the user had touched anything — the private mute
list, the Spark seed phrase, the NWC spending credential and settings — and the
first came back `nip04_decrypt failed: Invalid base64`.

Three call sites read it (`mutes-hydrator.ts`, `doLoadProfile`,
`favorites-hydrator.ts`) and the bunker was missing from all three because each
had re-derived the test. It is one function now.

**It reads the PERSISTED signer kind, not `window.nostr`, and is not
interchangeable with `canSignUnattended()`.** Both the bunker and the local
signer install their adapter asynchronously, so at cold start `window.nostr` may
not be there yet — `canSignUnattended()` would answer false for a
local-key/Google user and silently stop their wallet restoring. `bmb:signer` is
written before the adapter and is deterministic.

The cost is real and accepted: a bunker user's Spark/NWC wallet no longer
restores itself on load. `walletBackupWithheld` puts that on screen, and
"Restore from Nostr" is `'user-initiated'`, spends the prompt on purpose, and
already works.

### A bunker that answers after the read (2026-12-06)

**The page-load restore installs the bunker adapter only when the signer answers
`connect`, and the mute list is read as soon as the relays answer.** On a local
relay the restore always won, so `e2e:mutes` 5c passed; on an iPhone Clave
answers after a push wakes it, and the read got there first. Until the adapter
installed, `activeNostr()` fell back to `window.nostr`, so the decrypt went to
**a Safari extension** when one was installed (another signer, maybe another
key — and an *encrypt* there writes a backup the account cannot open), and with
none the half parked as *"⚠ Your signer couldn't open your private mute list"*
about a signer nobody had asked.

- **`activeNostr()` answers `undefined` while the session's own signer is missing**
  (`ownSignerMissing`: a `'bunker'` whose adapter is not installed, and since #1077 a
  `'local'` key that did not open). So do `getNip04()`, `getNip44()` and
  `canSignUnattended()`, and a boost's signer check says `'locked'`. A session never
  borrows the page's signer, for a cipher or for a signature.
- **`waitForListSigner()` is how a read waits**: true at once when the signer is
  there, true when the missing one installs, false when a bunker's restore settles without
  one or after `LIST_SIGNER_WAIT_MS` (20 s). It listens to `subscribeSigner` and
  `subscribeBunkerRestore`; it does not poll.
- **A half left shut that way is `'withheld'`, never `'private-unreadable'`**,
  and `hydrateMutes` opens it by itself when the adapter installs
  (`openWhenSignerReturns`, one read per time the signer comes back). It does
  this only when the decrypt was already allowed (`listDecryptOnLoadOk`).
- **The favorites half does the same** (2026-12-06, when a bunker started to
  decrypt on load): `readPrivateHalf` waits for the signer BEFORE its `plainCache` check (a saved
  plaintext stands in for the decrypt request, never for the signer), a half
  left shut that way is `'private-withheld'`, never `'private-unreadable'`, and
  `hydrateFavorites` reads again when the adapter installs
  (`openFavoritesWhenSignerReturns`). Without it every Clave cold start with a
  private favorites half said "couldn't open".
- **`publishMuteList` waits for it too, and publishes nothing if it does not
  come.** With no cipher it keeps the private entries on this device and leaves
  them out of the publish (the branch for a signer that lacks one), and the
  page's extension would still sign that. A load publishes by itself when a change waits on this device
  and the half is one it has opened, so this needs no press to reach.
- **Wait, then read the list** (`saveMuteList`). The debounce does
  not make runs take turns, so a change during the wait fires a second run that
  waits beside the first, and both sign when the adapter installs, in the same
  second. A run that read its state before the wait signed the list from before
  the change, and the relay could keep that one (the review gate found it; 5k D
  unmutes during the wait and was red until the read moved). Since 2026-12-21 the
  runs of one account take turns too (`scheduleMuteSave`).

Pinned by `e2e:mutes` 5k: an extension in the page and the bunker 5 s late; no
extension and the bunker 5 s late; a restore that ends `unreachable`, after
which the reconnect ladder brings the signer back and the half opens with no
press; and a load that publishes during the wait, whose lists must keep the
private mute encrypted and be signed by the bunker. **The favorites read is not changed and still has the race**: it does
not wait, so in that window `getNip44()` now answers `null` instead of the
extension, and its private half stays shut for that load — what it already did
on a phone with no extension — instead of asking another signer.

### A press waits for a signer that is on its way

**The page is on the screen seconds before a remote signer has answered.** Measured 2026-12-31 with
every relay there: LIKE can be pressed 0.6 s after the load, and a signer that needs 3 s (a phone that a
push must wake) is there at 3.2 s. A press in between said "No Nostr signer available", about a signer
that worked some seconds later. In an outage of the relays Chrome holds the socket back, and the same gap
was up to 8 s.

`lateSigner(signal)` (`lib/nostr/publish.ts`) is the one place that waits, for 10 s at most.
`signAndPublish` has it, so each like, comment, reply, repost, follow, favorite, playlist and clip has it;
`prepareZap`, `requestSigner` (`lib/community/client.ts`: a playlist or a clip saved on the site, a cover)
and `uploadVideo` call it too. **A new press that signs reads `activeNostr() ?? (await lateSigner(signal))`,
never `activeNostr()` alone, and in that form**: with a signer present nothing may stand before the
request, because `askSignerOnce` covers only what is called before the first `await`.

- **"On its way" is a fact, not a hope** (`signerOnItsWay`, `auth.ts`): a restore runs, or its next try is
  planned. No signer, a signer that said no, a ladder that is over: the press says so at once, as before.
  `waitForListSigner()` is not enough for it: between two tries no restore runs, and it answers no there.
  A key that this app holds and that did not open yet (a locked phone) counts too: a press waits for its
  next read, and says after 10 s that nothing signed.
- **A press belongs to the session that made it.** The wait ends when the person signs out, or when the
  account or the kind of signer changes. A sign-in installs its signer BEFORE `newSession()`, so the
  session number alone lets the next account's signer through: the key of the signer that came is compared
  too. That one is never asked, so no prompt comes up for a press of somebody else.
- **The wait is not in `trackPending`**, so a sign-out does not ask to stay for it. A follow, and a
  favorites or mute save that is scheduled, count from their press, as before.
- **Nothing is asked twice.** The button stays busy in the wait. The reply box did not: REPLY closed it and
  opened it again with SEND on, over a reply that was still with the signer. It stays as it is now until the
  answer. CANCEL there ends a reply that the signer has not answered.
- **A zap keeps the wallet of its press**: the wallet is read before the wait, and compared before the payment.
- A request that nobody pressed (`askSignerOnce`) waits for nothing here. Those look for the signer
  themselves, and a request after the wait would no longer be the "once" that they ask for.

Pinned by `npm run e2e:signerwait`; `e2e:outage` presses without a look for the signer, and
`e2e:lockedphone` (section 7) has the key that opens during the wait.

### A bunker that answers with an error is not a bunker that is gone

`trackBunkerCall` (`lib/nostr/bunker.ts`) flipped `bunkerStale` on **any**
rejection, so a signer that answered correctly that it could not read a payload
we had sent in the wrong cipher produced *"Signer disconnected — your iPhone may
have suspended the relay link."* That sent the user to reconnect a connection
that was working, and said nothing about the real fault.

An error RESPONSE is proof the round trip completed. The discriminator comes
from the pinned library: nostr-tools 2.19.4's `lib/esm/nip46.js` decrypts the
NIP-46 response, reads `{ id, result, error }`, and runs `handler.reject(error)`
— passing the signer's error **string** through unwrapped. Every other rejection
on that path is an `Error`: our own `withTimeout`, `sendRequest`'s "this signer
is not open anymore", and the `AggregateError` from
`Promise.any(pool.publish(...))`. So `!(e instanceof Error)` is an exact test for
"the signer answered", and it CLEARS the flag; an `Error` sets it, which fails
toward offering the reconnect.

**No `check:*` can pin this** — `bunker.ts` imports `nostr-tools` and touches
browser globals, so it will not load under `node --experimental-strip-types`. It
rests on the exact `2.19.4` pin above. If that ever moves, re-read `nip46.js` by
hand: a version that wraps `o.error` in an `Error` reverts this silently rather
than breaking loudly.

### A failed RESTORE is not a sign-out — and the sign-out took the wallet with it

Reported after an iOS PWA relaunch, in two halves that sounded like two bugs:
*"I was logged out of Nostr and the wallet disconnected."* They are one cause.

`abandonRestoredSession` (`components/nostr-auth/index.tsx`) was the only thing
the page-load restore could reach on failure, and it clears `bmb:npub`,
`bmb:signer`, the NWC URI, the Spark connection **and** `storage.bunker`. That
last one is the part with no way back. `<BunkerHealthBanner>`'s Reconnect button
calls `restoreBunkerSigner()`, which reads the pointer that was just deleted —
so the recovery path the app already ships was dead by the time the user could
press it, and the only route back was pairing Clave from scratch. Worse,
`clearBunkerSigner()` runs there without `revoke` (correctly — see below), so the
signer keeps its half of the pairing. **Clave caps a user at five connections.**
Every dropped WebSocket burned one.

The bug was that `restoreBunkerSigner` returned a `boolean`, and `false` meant
two incompatible things:

| What happened | Right answer |
| --- | --- |
| Nothing persisted, or the pointer does not parse | Sign out. The session is not recoverable. (Since 2026-12-26 only on a proof: next section.) |
| The pointer is intact and the signer did not answer | Keep everything. Say so. Offer the retry. |

For a remote signer on a phone the second is the **ordinary** case, not an
error: Clave, Amber-as-bunker and nsec.app's mobile mode all lose their relay
socket when the OS suspends them, and a restore spends 30 s
waiting before the app concludes anything. A network drop during a PWA relaunch
is enough. `restoreBunkerSigner` now returns `BunkerRestoreResult`, and only `'no-session'`
may sign the user out. (It has since grown a fourth outcome, `'refused'` — see
*"The reconnect said 'no answer' about a signer that answered"* below — which
does not sign the user out either.)

**The discriminator is `restoreBunkerFromStorage`'s own two exits**, and it is
safe to lean on for a reason worth writing down: it returns `gone` for the
storage fact and THROWS for the transport one, and a stored pointer is always
`bunker://` (`bunkerUriForRestore` converts a `nostrconnect://` one before
persisting). nostr-tools' `parseBunkerInput` matches that form with
`BUNKER_REGEX` and returns without a network call — only a NIP-05 input reaches
`queryBunkerProfile`. So an offline device **cannot** manufacture a
`'no-session'`, which is the property the whole split rests on. A future change
that persists a NIP-05 pointer breaks it silently.

`markBunkerStale()` is called inside `restoreBunkerSigner`, not at the call site,
so the page-load restore and the account menu's button cannot drift. That flag is
what renders the banner, and the banner is load-bearing rather than a courtesy:
`abandonRestoredSession`'s own header says it exists because *"the user looks
signed in while window.nostr is undefined, and the next thing that signs dies
with a generic error."* That objection is correct. Keeping the session without
the banner would trade a brutal failure for a silent one — CLAUDE.md's rule that
a guard which withholds must say so. The banner names the state and offers the
retry, and its error strings are different per outcome because each failure needs
a different act from the user: `'unreachable'` says open your signer and try
again, `'locked'` says unlock the device, `'refused'` quotes the signer
and says pair again. Telling the first user to sign out costs them a pairing for
nothing.

This is the same rule `clearBunkerSigner` already had one function away (never
revoke a pairing when the user asked for nothing), applied for the pairing and not
for the session or the wallet. **No `check:*` pins it**, for the same reason as the
section above: `bunker.ts` will not load under `node --experimental-strip-types`.

### A session ends on a press, or on a proof

- **Signed out of the installed iPhone app with no press** (#1077, 2026-12-26). The
  log: `signer.connect via=app res=ok`, and 25 minutes later, on a load with
  `vis=hidden` that nobody made, `res=nosess`. That load deleted the signer's
  address, its key and the wallet connection.
  **Cause:** iOS loads an installed web app in the background, on a locked phone too.
  WebKit keeps a stored `CryptoKey` wrapped under a master key in the Keychain, and
  an item of that kind opens only while the phone is unlocked. `IDBRequest.result` is
  then **`null` for the wrap key, with no error**; a record that does not exist gives
  `undefined`. `if (!key)` read the two as one, so "locked" became "gone for good".
  The log and the code prove the way (one read, a hidden page, a final answer); the
  locked Keychain is from WebKit's source, not seen on a phone.
  **Wrong belief it corrects:** "a read that FAILED is an `error`, so a slow disk
  cannot sign anyone out". This failure has no error to catch.

**The rule: one read that finds nothing is no proof, least of all on a hidden page.**
`proven` (`lib/nostr/local-key-store.ts`) is the one place that decides it, for every
sealed secret: the client key, a pending pairing, the nsec, the wallet string.

| Found | Answer |
| --- | --- |
| Nothing, twice, 0.5 s apart, on a page that a person sees both times | `absent`: proven |
| A record that does not decrypt, or a wrap key that stays shut while this browser opens a NEW key that it just stored (`readWrapKey`), seen and twice | `unreadable`: proven |
| Any of these on a hidden page, or once | `error`: keep everything, read again |
| `null` for the wrap key, and the browser cannot store or open a new key either | `error`: the phone is locked |
| An exception, a timeout, no IndexedDB answer | `error` |

**What reads again:** the client key, the revive (`startBunkerRevive`, on the return to
the app and on its ladder); the nsec, `startLocalRestore`; the wallet string and a
pending pairing, `onPageSeen`. The restore's own result for it is `'locked'`. **A key
that opens late loads the profile again** (`onLate`), after the load that ran without it:
the Spark wallet comes from that key.
**A wrap key that is there is never replaced** unless it is proven dead, by the same two
looks (`getOrCreateWrapKey`): a new key over a good one loses every sealed secret on the
device.

**Who ends it.** `endSession` (`auth.ts`) is the only way out that nobody pressed. It
writes one log line, `signer.end`, and tells the one listener in `<NostrAuth>`, which
writes down whose account it was (`bmb:session_ended`), tears the session and its
wallet down (`abandonRestoredSession`, still never the nsec) and shows
`<SignedOutNotice>`. It takes the number of the session that the read began in
(`lib/nostr/session-end.ts`), so an old read never ends a newer sign-in, and it does
nothing when another tab changed the account. A bunker restore that answers after the
session changed installs nothing, by the same number. The record goes when a session is
painted, not only in `completeSignIn`: an Amber sign-in that comes back by navigation
does not go through that. The ways:

| Signer | It can end by itself when |
| --- | --- |
| NIP-46 bunker | the client key is proven gone (`nokey`, `deadkey`), or its address is not stored or is no address (`nopointer`, `badpointer`) |
| A key this app holds | the key is proven gone, or it is of another account (`otherkey`) |
| Browser extension | it reports another account and then refuses it (`otherkey`; "Account-change detector" below) |
| Amber (NIP-55) | never |

**A full `localStorage` signs nobody out**: a write that fails leaves the old value on
disk, so a saved sign-in survives. Only a sign-in MADE while the store is full is in
memory alone, and the next load does not find it; the account menu says so at once.

**An error thrown in a restore ends nothing.** `<NostrAuth>` caught it with the
teardown until this change. It is `'unreachable'` now, and the ladder tries again.

Pinned by `check:sealedstore` (sections 10 and 11) and `npm run e2e:lockedphone`, which
fakes the phone in the page. A real locked iPhone is not tested by either.

### A pairing the page loses is one the signer thinks succeeded

Reported from an iPhone on Brave, and it is the failure that matters most
because **nothing on either screen says anything is wrong**: Clave listed
BoostMeBitch as a connected client, permission **Full**, last seen 34 s ago —
while the page sat on "Sign in".

The pairing had completed on Clave's side only. Handing the URI over navigated
the tab, so by the time the user came back the document had been replaced:
module state gone, subscription gone, and the signer's ack delivered to nobody.
kind:24133 is ephemeral, so nothing can replay it.

**And the reason it navigated is the part worth carrying, because the first
diagnosis of it was wrong.** This was measured in **Safari**, not a third-party
browser, so "WKWebView does not route universal links" — the explanation first
written here — cannot be it. The real rule: **a Universal Link opens the app
only for a genuine tap on a real anchor.** iOS does not hand a *programmatic*
navigation to an app, and `openAppLink` fires a synthesised `a.click()`. Apple
documents this; it holds in Safari; and it is why Conduit's identical URL works
while ours did not — **their control is an `<a href>` the user taps, ours was a
scripted click.** Same string, different mechanism.

**Two fixes, because one of them alone leaves the hole open.**

**1. Do not navigate.** `clave://` is the primary launcher again — see the
reversal below. It reaches the app from the scripted click our launcher has to
use, and a tab that survives the app switch keeps the subscription the ack is
addressed to, which is the whole game.

**2. Make the pairing survive a tab that dies anyway.** `storage.ncPending`
persists `{ uri, ts }` for ten minutes, with the `clientSk` sealed in IndexedDB
(`nc-sk`, `lib/nostr/bunker-keys.ts`, since 2026-12-15) and preloaded at module
load, and `ensureNostrConnectMemo`
restores it rather than minting a new pairing. It does **not** recover the
missed ack — it recovers the ability to *ask again*: the same client key means
the signer recognises an already-approved client and re-acks without a second
approval. The sign-in modal resumes such a pairing on open, `launch: false`, so
a user who comes back finds a live listener instead of a dead page.

Verified under an iPhone UA: the pairing persists while waiting, survives a
full reload byte-identically, and the modal picks the handshake back up on its
own without re-launching the app.

**Since the key is sealed, the URI and the key are two writes, and only the
first is synchronous (2026-12-15, after #919).** Three ways that broke a resume,
all on the reload path (an app closed or killed while the user is in Clave),
all now pinned by `e2e:claveentries` 7c:

- **A sheet opened before the sealed read lands minted a new pairing.** The
  key is read from IndexedDB after the page loads, so `pendingClientSk()` is
  `null` for that moment, and `ensureNostrConnectMemo` read `null` as "nothing
  to resume". Clave's approval was then for a key the page had dropped, and the
  sheet waited for an ack that could never come. A cold WebKit can take seconds
  to open IndexedDB. Every prepare that does not navigate now awaits
  `nostrConnectReady()` first, bounded at 8 s (the row reads "Preparing
  connection…" meanwhile). Primal's tap, which launches the app from script,
  does not wait, because it must keep its user activation. The Clave row's tap
  re-runs `prepareClave`, which waits like the rest, but its hand-off is the
  anchor's own `href`, which needs no script and so loses nothing by the wait.
- **A URI beside another pairing's key was resumed as one.** `localStorage`
  takes the new URI at once; the sealed put of its key may never land (the page
  died). The next load paired the new URI with the OLD key, handed Clave that
  URI and listened on the other pubkey, so every approval was lost for the
  record's whole ten minutes. `ensureNostrConnectMemo` now resumes only when
  `getPublicKey(key)` is the pubkey the URI names; otherwise it drops both and
  mints.
- **The ack that lands as the page dies lost the pairing AND the session.**
  Success cleared the pairing record from localStorage at once, and the session
  key's sealed put came later. A reload between them (measured in WebKit: an
  approval, then a reload within the same second) kept neither, so the user
  was signed out with nothing to resume. `finalizeBunkerLogin` now drops this
  pairing's record only once `saveBunkerSession`'s sealed write settles.

What still does not survive: an IndexedDB that fails or hangs for the whole
pairing. The key is then in memory only, so a reload in that state mints a new
pairing. Keeping a plaintext copy for that case is the owner's decision. Nor
does a sign-out whose sealed delete of `bunker-sk` dies with the page, when the
NEXT session's sealed put dies too: the restore then pairs the new session's
URI with the old session's key (the persisted `bunker://` URI names the signer,
not the client, so nothing can bind them), and the account reads "signer
disconnected" until a sign-out. `e2e:claveentries` 7c tripped on exactly this
between two of its own cases; its sign-out helper now waits for the key to
leave the disk.

**Closing the sheet keeps the key too (2026-11-29).** Clave saves its connection
row BEFORE it sends the ack (`runSingleConnect`) and stops re-sending after
~15 s, so a user who approved, came back to a page that missed the ack and
closed the sheet already has a row for this client key. `handleClose` used to
call a `clearPendingBunkerAttempts` that deleted `bmb:nc_pending`, so the next
try minted a stranger and Clave listed a second connection for one device —
one of the ways Chad's list reached 3–4 entries (`e2e:claveentries` 7). It now
PARKS the pairing: the next open offers the same key, Clave updates its row,
and an ack relay.powr.build still holds signs the user in with no second
approval (7b). A parked pairing keeps its TTL and is deleted once past it
(`sweepExpiredNostrConnect`, on each read and on page load), is discarded by any
sign-in and by sign-out, and does not count for `hasPendingNostrConnect`, so the
desktop sheet does not reopen on the QR screen after a deliberate close.

### The launcher, reversed three times — and the variable that was missing

`clave://` → Universal Link → `clave://` → Universal Link, as an anchor. Worth
writing down, because each change was driven by evidence that was correct about
the case it came from, and the last one is where the cases finally reconcile.

- **`clave://` first**, on the reasoning that a Universal Link ships the pairing
  URI to a third-party origin. That privacy argument was overstated, and it was
  never measured.
- **Universal Link**, after Conduit (github.com/Conduit-BTC) — who verify on a
  **physical iPhone, in Safari**, that it opens the app on the first tap with no
  confirmation sheet. True, and still true.
- **`clave://` again**, after a Safari field report: dispatched through
  `openAppLink`'s scripted click, a Universal Link cannot reach the app at all
  and silently loads clave.casa instead. Also true.
- **Universal Link, from a real `<a href>`.** A user compared the two flows on
  their own phone — "for conduit.market I click clave, it opens clave and I
  switch back and it just works" — which is the case both earlier measurements
  were about, and neither had explained.

**The resolution is not "one of the measurements was wrong".** It is that the
URL is only half the mechanism, and the other half is *how it is dispatched*. A
Universal Link needs a real anchor and a real tap; a custom scheme also works
from a scripted click. Conduit's control **is** an `<a href>`
(`packages/ui/src/components/ClaveConnectButton.tsx`, an `<a>` around
`clave.casa/connect/?uri=`); ours was a scripted click wearing the same URL.
Same string, different mechanism, opposite outcome.

**What had to change to render an anchor is the interesting part, and it is not
cosmetic.** An anchor's `href` must exist at render time, so the pairing cannot
be minted inside the click. That is exactly what our header row was doing, and
why the launcher had to be scripted in the first place: Safari gates an
app-scheme navigation on the click's transient activation, and the modal mounts
in a later task, so the row built the URI and navigated in one handler. The
whole constraint dissolves once the pairing is prepared when the sign-in panel
OPENS — which is what Conduit's `useSignerPairing` hook does on mount, and what
`<SignInModal>`'s prepare-on-open effect does now. The header row no longer
launches anything; it opens the modal on the Remote Signer tab and stops.

**That costs one tap and buys the mechanism.** The old shape saved a tap by
launching from the menu row, and paid for it twice over: a confirmation sheet on
the way out, and a hand-off that left before any subscription existed.

A custom scheme stays as the labelled escape, and it earns the place. A Universal
Link can be switched off by the user without their realising it — one tap on the
"clave.casa" breadcrumb in Safari's top-right and iOS opens the web page for
that domain from then on, permanently, with no UI to undo it and **nothing on
the page able to detect it**. The scheme is unaffected, which makes it the only
cure for the one failure the primary cannot report. Between them the two answer
both silences: the app is missing, or this browser will not route the link.

**The escape is the bare `nostrconnect://` URI, not `clave://connect?uri=`
(2026-12-16).** The escape was dead on Clave's App Store build and nobody saw
it, because the tester ran TestFlight until it expired. The App Store build is
still 1.0 (build 102, June 2026), and its `DeeplinkRouter` answers every
`clave://` URL with `.ignore`: "Reserved namespace — no handlers yet" (DocNR/clave
tag `v1.0.0`). `clave://connect?uri=` arrived in build 106 (DocNR/clave #93,
2026-09-03), on TestFlight only. So the button opened Clave and Clave showed
nothing. Every Clave build registers `nostrconnect` and routes it to the same
approval sheet as the Universal Link. The cost is that another iOS app can
claim `nostrconnect://` too (the Primal row dispatches exactly this), and iOS
picks one; Safari's "Open in …?" sheet names it, and any NIP-46 signer that
answers completes the same pairing. Go back to `clave://connect?uri=` once the
App Store build routes it — `claveOpenLink` is the one place.

### The approval sheet names the client, and we were sending it a hex string

Clave's *Approve Connection* screen headlines whatever the `nostrconnect://`
URI's **`url`** field says, with `name` under it as an unverified self-claim.
We sent `name` and nothing else, so ours read

> **b6ce606e…fc96** — wants to connect · calls itself "BoostMeBitch" · unverified

while Conduit's, from the same signer on the same phone, read
`shop.conduit.market`. Two screenshots side by side is how this was found; it is
not inferable from our own screen, which never shows that sheet.

`createNostrConnectURI` takes `url` and `image` and we now pass both. This is
the one field on that screen a user can check against their own address bar, so
omitting it made the flow's only trust decision harder for nothing.

**It is `window.location.origin`, NOT `BRAND.origin`.** A security prompt has to
describe where the request actually came from; printing the canonical domain
while the user is standing on a preview deploy would be the app asserting
something they cannot confirm — which is exactly what the signer's "unverified"
label is warning about. The cost is that a preview host earns its own entry in
the signer's connection list, and that is the honest outcome rather than a bug.
`BRAND.origin` is the non-browser fallback, and `lib/brand.ts` remains the only
place a brand *string* may come from — a runtime origin is not one.

`image` is the manifest's 192px PNG from that same origin, so the two always
agree. A signer with no icon falls back to initials in a coloured circle, which
is what ours had been showing.

### The pairing relays — a dead one stays out of the code, and a test asks the real ones

**`NOSTRCONNECT_RELAYS` (`lib/nostr/bunker.ts`) is `wss://offchain.pub` + `wss://relay.powr.build` since 2026-11-20.** Every `nostrconnect://` pairing writes them into its URI — Sign in with Clave, Primal and Show a QR code alike — and the signer acks on them. **Clave connects to every relay in the URI before it acks**, so a relay that is down delays the ack, and on an iPhone the switch back suspends Clave before it is sent. `relay.nsec.app` failed that way in September and `relay.nostrconnect.com` in November (8 of 9 connections refused, HTTP 500), the evening the owner's first Clave sign-in in the iOS app hung after the approval. The history and the two rules for this list (no host shared with `DEFAULT_RELAYS`; two to three relays) are in the comment above the constant.

- **`relay.powr.build` replays a missed ack.** It keeps kind:24133 and serves it to a fresh subscription for at least 60 s — to a `since` filter or one with no limit, never to `limit: 0` (measured 2026-11-20). nostr-tools 2.19.4's pairing filter carries no limit, so the re-subscribe on the way back from the signer can recover an ack that landed while the page was suspended. The `2.19.4` pin protects that too.
- **`npm run e2e:pairing` GETs the NIP-11 page of each shipped relay, and signs in through a local stand-in of each.** It reads the URI off the QR screen, then a stand-in signer acks and answers on EACH address alone; the app must sign in through each. A dead relay fails the GET, so run it before reading "Clave is slow" as a bug in this code. **It no longer proves that a relay takes kind:24133**: until 2026-12-19 it sent its events through the real ones, and no test may do that now (docs/testing.md).
- **A relay that does not answer is left out of the URI** (2026-12-24, #1042: offchain.pub was away for part of an evening, and it is the relay after two others that died the same way). `nostrConnectReady` connects to both relays before a NEW pairing gets its URI, and `relaysThatAnswer` (`lib/nostr/relay-reach.ts`) picks the ones to name.
  - **Clave's own relay always stays**: Clave cannot complete a pairing without it, so with `relay.powr.build` down its 10 s wait is still there. The other relay is left out only when it failed, or was still silent 1 s after `relay.powr.build` answered, or at 3 s in all (`relay.powr.build` itself took 1.3 to 2.5 s on 2026-12-24). With no answer from `relay.powr.build` in 3 s (a phone with no network) both stay.
  - **The connects are the pairing's own sockets, not a probe.** `startNostrConnect` takes the warmed pool. A probe beside the pairing would be the second socket to each host, which WebKit 302561 can refuse.
  - **What it costs:** the iPhone's Clave row and the QR code wait for the other relay to connect, a few hundred ms on a good network and 3 s at most. A session paired without the other relay has one relay for its life.
  - A tap that launches Amber does not wait, and names what is known by then.
- **Existing sessions keep the relays they paired on.** A stored `bunker://` pointer carries its URI's relays, so a session paired over `relay.nostrconnect.com` still has `relay.powr.build`, and runs on that.

### Coming back from the signer must never re-launch it — measured on a real iPhone

Reported from an iPhone running **Brave**: tap "Sign in with Clave", approve in
Clave, switch back to the page, and the browser throws

> **Cannot Open Page** — Brave cannot open the page because it has an invalid
> address.

over a modal still reading "WAITING FOR CLAVE…". The sign-in did not complete.

**The cause is a race no emulator reaches**, because it needs a connect that
actually succeeds. `startNostrConnect` clears `nostrconnectMemo` the moment
`getPublicKey()` resolves. The visibility listener fires on the way back — before
React has processed that resolution — so the retry found no memo, minted a
**brand-new pairing**, and navigated to it. Two faults at once:

- **The navigation had no user activation behind it.** iOS refuses an app-scheme
  navigation from a `visibilitychange` handler, and Brave reports that refusal as
  an invalid address. The per-URI guards (`amberNcOpened`, and a `claimClaveHandoff`
  record that no longer exists) could not help: the URI was genuinely new, so
  they passed it through.
- **The new pairing was one Clave had never seen.** Even had it opened, it could
  only time out — while the approval the user had just given belonged to the
  pairing we had abandoned.

**And the worse half was silent.** The retry bumps `claveAttempt`, so when the
original attempt resolved with the approved identity, its own `isCurrent()` check
threw it away. "Approve in Clave, switch back" signed in **nowhere at all**, and
the only thing on screen was a browser error about an address.

Two rules came out of it, and both are stated as invariants because neither can
be pinned by a `check:*`:

1. **Only a handler the user tapped may launch an app.** `onAmberConnect` takes
   `{ launch }`, default true, and every caller that is not an `onClick` — the
   visibility retry — passes `launch: false`. That makes it reviewable by
   reading the call sites rather than by reasoning about timing. A retry
   re-subscribes; it never navigates.

   **The Clave half of this is now structural rather than a flag.** Reaching
   Clave is an `<a href>` the user taps, and `prepareClave()` only subscribes —
   so there is no code path on that side that could navigate without a tap, with
   or without a flag to forget. That is a stronger guarantee than the rule, and
   it is why the flag is gone from the iOS branch rather than merely unused.
2. **A success from ANY attempt signs in.** The newest-attempt rule is right for
   reporting an *error* — an older attempt's timeout must not overwrite a live
   session — but applied to success it discards the very thing the user did.
   `claveSettled` / `amberNcSettled` latch the first success instead, which is
   all `isCurrent()` was buying on that path.

   **The "Show a QR code" screen carries both rules too (`genAttempt` /
   `genSettled`), and went without them until the full-code review of
   2026-11-19.** Its visibility retry re-runs `onGenerate`, `startPairing`
   abandons the earlier listener, and that listener's `ready` rejects: with no
   counter, the rejection wrote "Connection dropped — approve in your signer then
   tap Try again." and a TRY AGAIN button over the live attempt. `npm run
   e2e:qrretry` drives it offline — a page script routes the two pairing relays'
   sockets to a local relay — and fails 4 of 13 against the unguarded version.

A retry that finds the pairing replaced also stops rather than starting another
one silently: it reads `nostrConnectUri()` — which returns the memo **without
subscribing** — and says "that pairing is no longer live" instead of opening a
transport nothing will answer.

**What is and is not proven here.** A CDP run under an iPhone UA confirms that
returning to the page four times never produces a second navigation. It does
*not* reproduce the original race: that needs a connect that succeeds, and this
container cannot reach the public relays. The structural guarantee above is the
argument; the field report is the evidence that it was needed.

### "Subscription closed" never matched, so the reconnect never ran

nostr-tools 2.19.4 throws `new Error("Subscription closed before connection was
established.")` — **capital S**. Five places tested
`.includes('subscription closed')` in lower case, and none of them ever matched.

Two were functional. `connectBunkerFromUri` and `restoreBunkerFromStorage` each
wrap their first `attempt()` in a `catch` that is supposed to retry once at
`BUNKER_RECONNECT_TIMEOUT_MS`; the guard rethrew every time, so **that one-shot
reconnect had never fired since it was written**. The case it exists for is
exactly the one Clave and Amber hit — the OS suspends a backgrounded WebSocket
while the user is approving in the signer app — so the miss was invisible
precisely where it cost the most.

The other three (four counting the Clave box) are the sign-in modal's friendly
copy for a dropped handshake. Every one of them showed the raw library sentence
instead of the line telling the user what to do next. Fixed with one
case-insensitive predicate on each side: `isSubscriptionClosed` in `bunker.ts`,
`connectionDropped` in the modal. Both are `/…/i` tests rather than a second
lower-cased literal, because a literal is how this happened.

### The pairing URI asks for permissions, and leaving that off cost the whole flow

**`createNostrConnectURI` takes a `perms` field and we did not send one.** The
call in `ensureNostrConnectMemo` carried `clientPubkey`, `relays`, `secret`,
`name`, `url` and `image`, with a comment saying *"No `perms` field — bunker
prompts per call"* as though prompting per call were a safety property being
chosen. It is not a property this app gets to choose; it is what the signer does
when nobody asked it for anything.

What that produced on Clave: it prompts per call, so it answers `no permission`
to the handshake's own `get_public_key` **and to every signature afterwards**,
and the re-issue loop below then waits out an interval on each one. Sign-in, the
boost note, the favorites publish and the mute publish all paid it. Reported as
*"it works but it's slow to connect"*, which is exactly what a correct workaround
for a self-inflicted problem feels like.

> **CORRECTION (2026-11-01).** The `no permission` in that paragraph did not come
> from Clave. Clave's source (`Shared/LightSigner.swift`) has never sent that
> string; Amber sends it, verbatim, to any client it has no permission row for,
> and on the reporting user's other phone Amber held the same key and listened on
> the same relays. See "Two signer apps, one key" below. `perms` is still right
> to send — a signer that prompts per call does queue every request for a tap —
> but it was not what made those answers appear.

The comparison that settled it: Conduit's iOS flow — tap Clave, approve, switch
back, signed in, no pause — differs here and almost nowhere else.
`CONDUIT_NIP46_PERMISSIONS` (`packages/core/src/protocol/remote-signer.ts`) goes
straight into their `createNostrConnectURI`. nostr-tools 2.19.4 has supported the
field the whole time: `NostrConnectParams.perms?: string[]`, joined with commas
into the query.

`NOSTRCONNECT_PERMS` is Conduit's five plus `nip04_encrypt`, which is ours to
add — `adaptToWindowNostr` exposes it, and the mute list's private half must be
re-encrypted in the cipher it was **read** in, which is NIP-04 for some writers.

**What asking for the two decrypts does and does not change.** It stops the
signer prompting for a decrypt. It does **not** widen `unattendedDecryptOk()` —
that gate governs which decrypts *this app issues* before the user has touched
anything, and still answers `false` for a bunker, so nothing new is decrypted
unasked. What it fixes is the limitation recorded two sections down: on a signer
that queues, the private mute half, the private favorites half and "Restore from
Nostr" die at the 10 s `withDecryptTimeout` cap, because no human answers a
prompt inside ten seconds. Granted at pairing, they return on the first ask. The
conservative variant is to drop the two `*_decrypt` entries — sign-in and the
boost note are still fast and those three features stay exactly as they were.

**The re-issue loop below stays, and is now the fallback rather than the
mechanism.** The pairing approval itself is still a tap, and `perms` is a
request: a signer may ignore it, grant a subset, or expire it.

**Amber 7.3.0 (28 December 2026) grants none of them by itself on its Manual
policy.** The permissions that a client asks for start unticked there (Amber
commit `b6666ba4`; they were ticked before), and only the ticked ones are
granted. A new Amber account now starts on Manual (`0650652b`; it was Basic).
Basic still grants Amber's own list, and Full trust everything. So with a new
Amber account a decrypt or a signature after the pairing can wait for a tap, and
the two paragraphs above ("they return on the first ask") hold only for what the
person ticked. Read in Amber's source, not measured. Nothing here can change it,
and nothing here may count on it.

### A permission error from Clave is a queue receipt, not a refusal

The section above establishes that an error RESPONSE proves the round trip
completed. This is the second refinement of the same discriminator: **one class
of answer means *not yet*.**

Clave does not hold a request open while its user decides. It answers
immediately with `permission denied`, and delivers the real result on the SAME
request id once the user taps approve. nostr-tools 2.19.4 settles on the first
response, so the caller gets a rejection and the signature is delivered to a
handler that no longer exists — `lib/esm/nip46.js` runs `delete listeners[id]`
on the line after `handler.reject(error)`. Read in `node_modules`, not inferred.

**It IS a sign-in bug as well, and that sentence used to say otherwise.** The
first version of this reasoned that pairing succeeds and only later signatures
fail, and applied `withApprovalWait` to the adapter's methods alone — the
connect paths were excluded deliberately, on the argument that they own their
own timeouts and a retry underneath one would stall sign-in. Two screenshots
disproved it: the phone showed Clave holding a **Full Trust** connection to this
site with `get_public_key` ticked green twice in its Recent Activity, while the
sign-in modal rendered *"no permission"* in magenta. Clave answers the
handshake's `get_public_key` exactly as it answers a signature.

So **all three handshake `get_public_key` calls go through `withApprovalWait`**
— `startNostrConnect`, `connectBunkerFromUri` and `restoreBunkerFromStorage`.
Each attempt keeps `BUNKER_CALL_TIMEOUT_MS`, so the only added behaviour is the
re-issue, and only on an approval-pending answer; a terminal refusal still
throws on the first response. Without it, sign-in does not stall — it fails.

**The restore asks `get_public_key` only for a record that does not name the
user's key (2026-12-16).** A sign-in writes the pubkey the signer answered into
`bmb:bunker` beside the URI (`saveBunkerSession`), and `restoreBunkerFromStorage`
then sends `connect` alone: one answer from the signer, not two. On Clave each
request is a push the phone must wake for, and the reports that asked for this
(#922, #923) were restores that got no answer in 30 s. The key cannot change
under one session, and nothing ever compared the restore's answer with the
identity on the page (`bmb:npub` sets that), so the skip removes no check. A
record from an earlier build has no pubkey: its first restore asks, then writes
the answer back, only into the record it asked for, still as it was read, and
never over a plaintext `clientSk` an older tab wrote meanwhile (`set` would drop
it before the migration moves it). **The record's key counts only when it is the
`bmb:npub` key**: a mismatch (a second copy that drifted) is treated as no key,
so the restore asks, as `readLocalKey` refuses the same mismatch. The
adapter answers `window.nostr.getPublicKey()` from the same known key, so the
question does not come back on the first caller instead — which makes it **no
liveness check**: use `ping`. Pinned by `npm run e2e:bunkeroneanswer`: a
stand-in signer that never answers `get_public_key` signs in on a reload, and a
record naming another key asks.

The signatures afterwards fail too, and that half is unchanged: the boost note,
the favorites publish, the mute publish, each on the first approval, each
looking like a signer that refused.

> **CORRECTION (2026-11-01).** Those two screenshots were not Clave answering
> with an error first. Clave ticked the call green because Clave answered it with
> the key; the magenta `no permission` was **a second signer app holding the same
> key** — Amber, on another device — answering faster, and nostr-tools keeps
> whichever answer arrives first. See "Two signer apps, one key" below. The
> handshake still needs `withApprovalWait` (an error answer without it fails the
> sign-in), but the diagnosis above was wrong.

**`no permission` is a sixth phrasing, observed on a device rather than read out
of clave-casa's source**, and none of the five copied from that file matched it.
The lesson is about the list, not the string: a vendor's client is where this
starts, not where it ends. When a signer produces a phrasing that is missing,
add the observed phrase — never loosen an existing pattern into a token that
would have swept it up, because that is the over-match direction and it turns
another signer's terminal "no" into a ninety-second wait.

`withApprovalWait` (`lib/nostr/bunker.ts`) re-issues on a **new request id**,
because there is nothing left to listen with. The gate is `isApprovalPending`
in the import-free `lib/nostr/nip46-errors.ts`, pinned by `npm run
check:nip46error`, and it **fails closed on anything that is not a bare
string** — the same `!(e instanceof Error)` fact as above, so a timeout or a
dead transport is never approval-pending and the reconnect banner still fires.

**Re-issuing is safe because of a property of THIS repo, not of NIP-46.** Every
publisher stamps `created_at` into the template before calling `signAndPublish`,
so a re-signed template is a byte-identical event rather than a second one. A
caller that ever let the signer pick `created_at` would break that, and the
wrapper would have to come off `signEvent`. There is also never a first
signature to duplicate: we only re-issue after a rejection.

90 s budget; the gaps are a **schedule**, `BUNKER_APPROVAL_GAPS_MS` =
`[2.5 s, 4 s, 8 s]`, holding the last value. 90 is `BUNKER_CONNECT_TIMEOUT_MS`'
number on purpose — both answer "how long do we wait for a human in another
app", and two numbers for one question only invites the argument. The honest
worst case is 90 + 30 s, because the last attempt can start just under the
deadline and then time out.

**Dense first, then wide, because the first gap is the whole of the delay the
user feels.** A single 8 s interval was right about the long tail and wrong
about the first ask: the first two land while the user is demonstrably standing
at the signer, having just approved. The wide gap after that keeps the reason
the 8 s existed — each re-issue is a relay round trip *and*, on a signer that
did not queue the request, a fresh approval prompt, so a short interval spams
the screen being waited on.

**The wait ends on the first of three things, and a bare `setTimeout` is the
wrong trigger on iOS.** Coming back to the tab is the one signal that says "they
just approved" — the approval happens in another app, so the switch back is part
of the act — and Safari throttles and suspends timers in a backgrounded tab, so
the gap resumes on return with an arbitrary remainder still to run. Measured as
*"I approve in Clave, switch back, and it sits there"*. `waitBeforeReissue` ends
on the visibility wake, the timer (an approval given from Clave's notification
never leaves Safari, so no visibilitychange fires), or the approval generation
moving, which is what makes **Stop waiting** end the loop at once instead of
after the rest of the gap. **One wake per sleep** — the listener is removed as
it fires — so flapping between apps cannot become a burst of re-issues at the
signer. Conduit's `waitForVisibleDocument`
(`packages/core/src/protocol/interactive-signer.ts`) is the same primitive
reached from the other side: theirs gates a dispatch on the page being visible.

**The cancel is read BEFORE the banner is re-armed, and the order is the fix.**
"Stop waiting" can only land while an attempt is on the wire, and the generation
check used to sit *after* the sleep — so a cancelled wait re-armed the banner,
slept, and then left through a `finally` whose generation guard refused to clear
what the loop had just set: nothing waiting, notice still on screen, until some
later wait happened to end cleanly. Pressing it twice cleared it, which is why
it read as flaky. The `finally` now clears on `activeApprovalWaits.size === 0`
alone: **the set is the authority**, the banner is up if and only if something
is waiting, and a fresh wait that is waiting has its own token in the set.
**The money path argues for the larger budget, not the smaller**, which is the
opposite of the intuition: `publishBoostNote` signs AFTER the sats have moved,
so a long wait costs a spinner beside a payment already reported as successful,
while giving up early costs the note until the user acts — `<PublishStatus>`
renders "Note not posted" with RETRY NOTE (since 2026-11-15; there was no retry
control before), and nothing else re-attempts a kind:1.

**The two decrypts are deliberately NOT wrapped, and this is the inconsistency
someone will tidy away.** Both already run inside a 10 s cap this module cannot
see — `decryptWithTimeout` / `withDecryptTimeout` in `signer.ts`
(`NIP44_DECRYPT_TIMEOUT_MS`), and `mutes.ts` puts the NIP-04 half through the
same one. That cap is a `Promise.race`, which does not cancel what it outran, so
an approval loop underneath would be **unreachable** (the outer race rejects at
ten seconds with an `Error`) *and* would leave an orphaned loop firing
re-issued requests at the signer for another eighty, each potentially a fresh
prompt, with nobody left to consume the answer. Worse than not retrying. The
cost is on the record: on a signer that queues, a private mute half, a private
favorites half and "Restore from Nostr" still fail at ten seconds. Closing that
means teaching `withDecryptTimeout` about the bunker case **first**, in
`signer.ts`, and only then wrapping those two lines.

**The first half of that is done for the two list halves (2026-12-20), and the
wrapping is still not.** `decryptWithTimeout` and `nip04DecryptWithTimeout` take
`{ bunkerApproval: true }`, and on an active bunker that raises the outer cap to
`BUNKER_CALL_TIMEOUT_MS` (30 s), the bound the bunker's own call already has —
so the race no longer outruns a request that is still waiting for its user's
tap, and nothing re-issues (`DecryptWaitOptions`). Clave set to approve each
request holds the decrypt and answers on the same id after the tap, which the
10 s race had been dropping under "couldn't open". The private favorites half
and the private mute half pass it, and so do the app settings after a change;
"Restore from Nostr" and the cold-start settings, Spark and NWC reads do not, and
keep 10 s. The app settings also pass `{ amberTrip: true }`: on Amber that is
`AMBER_TIMEOUT_MS` (60 s), the bound of Amber's own request. `npm run e2e:favprivate` §4
holds a bunker's decrypt answer for 15 s and asserts both lists open.

**THE RISK THIS ACCEPTS, stated so it is not rediscovered as a bug.** NIP-46
standardises no error strings, so a signer REFUSING outright may phrase it
identically to one that is queueing — `permission denied` is a very plausible
"the user tapped Deny" from nsec.app. That user now waits the full budget
instead of failing fast. The answer is **not** a narrower pattern list, which
would risk missing the string this exists for; it is that the wait is visible
and one tap from over: `subscribeBunkerApproval` drives
`<BunkerApprovalNotice>`, which carries **Stop waiting**
(`cancelBunkerApprovalWait`). Rendered in the boost modal's `publishing` state,
where the wait actually bites, in `<AccountMenu>` so the control exists outside
that one surface, and — see the next section — anchored under the account button
while the menu is CLOSED, which is the only one of the three a page-load restore
can reach.

**The boost panel's own stop ends the re-issues too.** While a boost note is
signed, the `publishing` panel's stop control aborts the note (`unlessStopped`)
AND calls `cancelBunkerApprovalWait()`. Before 2026-12-20 it aborted only the
await: the panel moved on, but `withApprovalWait` kept re-issuing `sign_event`
behind it for the rest of its 90 s, so the signer showed new prompts for a note
the user had already given up. The zap dialog's close does the same
(`docs/money-boosts.md`). The payment is never touched: the boost has paid
before the note is signed (invariant: Lightning before Nostr).

**No `check:*` can pin the re-issue itself** — `bunker.ts` imports
`nostr-tools` and touches browser globals. `scripts/e2e-mutes.mjs` scenarios
**5d** and **5e** are the proof instead, against a real NIP-46 stub: 5d denies
one `sign_event` and asserts the call still resolves, over two requests, on two
different ids, with the template unaltered; 5e denies with different words and
asserts one request and a fast failure. Its `signEnabled` flag is off by
default because scenarios 1-5c were written against a stub that answered
`sign_event` with "unsupported", and teaching it to sign underneath them would
be editing the fixture to fit.

### `connect` is a method the signer can queue too, and nobody was watching the one handshake that runs itself

Two halves of one report: *"with Clave, when I release a new build I have to
reconnect it"*. A new build is a **cold load** of the iOS PWA — nothing else
about a deploy touches signer state, since `bmb:bunker` is `localStorage` and
`public/sw.js` caches nothing. So the report is about `restoreBunkerFromStorage`,
which is the only handshake in this app that **runs unprompted**, with no modal
in front of it and nobody waiting on a screen.

**First half: the approval wait was on `get_public_key` and not on `connect`.**
The section above establishes that a queueing signer answers `permission denied`
immediately and delivers the real result after the tap. That is a property of the
signer, not of the method — and `connect` is the FIRST method of every session,
so on such a signer the handshake never reaches the call the wait protects. Both
`attempt()` bodies (`connectBunkerFromUri` and `restoreBunkerFromStorage`) now
read `withApprovalWait(() => withTimeout(s.connect(), timeoutMs, …), …)`. This is
the **same omission this file has made twice**: the handshake's `get_public_key`
was excluded on the reasoning that the connect paths own their own timeouts, and
a field report put it back. `connect` was never revisited at that point.

The cost of getting it wrong is worse here than at sign-in, because of what the
caller does with the failure. `restoreBunkerSigner` maps a throw to
`'unreachable'` and the banner then says *"No answer from your signer"* — about a
signer that **did** answer, promptly, asking for a tap. Both halves of the
sentence the user reads are false.

**Second half: both signer signals lived inside the closed account menu.** The
approval wait and `<BunkerHealthBanner>` were rendered only in `<AccountMenu>`'s
open panel, so a restore that queued said nothing for up to 90 s, and one that
failed said nothing at all. On a cold load the account button is the only thing
on screen that knows the handshake is happening. This is CLAUDE.md's *"a guard
that silently withholds must say so"* reached from the signer side, and the
release that made a failed restore survivable is exactly the one that makes it
matter: the user is no longer signed out by it, so **nothing else tells them.**

**The two signals get different treatment, and the difference is their shape,
not their importance.**

| Signal | Rendered as | Why not the other one |
|---|---|---|
| Approval wait | The full notice, anchored under the button when the menu is closed | It is transient, it asks for an act in another app, and it carries **Stop waiting** — none of which a dot can say |
| Staleness | A dot on the account button | It is a state with no natural end. iOS suspends that socket whenever the app is backgrounded, so an undismissable box under the header would be on screen more often than not |

Three things about the markup are load-bearing:

- **The dot is an OVERLAY on the avatar, never its own column.** The header row
  has no width to give — at 390px the wordmark needs 142px of a 141.6px box —
  and `--app-header-h` is a hard-coded 71px that `<EpisodeList>` pins a sticky
  offset against on another route. Absolutely positioned over the avatar it
  costs zero layout at every width.
- **It is named in the button's `aria-label`, not a `title`.** A dot has no
  accessible name, and a hover tooltip does not exist on the phone this path is
  for.
- **The anchored notice renders only while the menu is CLOSED**, on the menu's
  own anchor and width. The open panel already draws it; two boxes saying one
  thing is how a reader learns to distrust both.

`stale` moved from `<BunkerHealthBanner>`'s own `useState` to a prop, because the
dot and the banner must not be able to disagree — a dot with no banner behind it
sends the user hunting through a menu for something that is not there.

**Both signals reach every route that can restore, and that is worth checking
rather than assuming.** `<AppHeader>` renders on `/`, `/live`, `/favorites` and
`/playlists` only — but it is not the only thing that mounts `<NostrAuth>`, which
is what owns the restore effect *and* draws `<AccountMenu>`. `/npub/[npub]`,
`/live/[npub]`, `/stream/[naddr]` and `/amber-callback` each mount it directly,
for exactly this reason. `/privacy` is the one page that mounts neither, and it
runs no restore either, so there is nothing there to report.

### The reconnect said "no answer" about a signer that answered, and rebuilt links that were not broken

Reported from an iPhone: the account menu showed *"Signer disconnected — your
iPhone may have suspended the relay link."*, RECONNECT was pressed, and it came
back with *"No answer from your signer. Open it, then try again."* Both halves
of that sentence can be false, and the act it asks for cannot fix either case.

**`restoreBunkerSigner` (`lib/nostr/auth.ts`) had a bare `catch` over two
different facts.** `restoreBunkerFromStorage` throws for a dead transport AND
for the signer refusing, and the second one is an answer that arrived over a
link that demonstrably works. Clave has three refusals on `connect` alone
(`Shared/LightSigner.swift`, DocNR/clave):

| Clave's answer | What it means | What the user has to do |
|---|---|---|
| `Invalid or missing bunker secret` | Its side of the pairing is gone, and the secret we replay is the spent `nostrconnect` one | Pair again |
| `Client not paired — send connect with valid bunker secret first` | Same, seen on `get_public_key` when `connect` was never accepted | Pair again |
| `Pairing limit reached. Unpair an existing client in Clave settings.` | Clave's cap of five connections | Free a slot in Clave, then pair again |

None of them is approval-pending, so each propagates on the first answer, and
each arrived at the user as *"No answer from your signer."* — advice that sends
them to open an app that had just replied. `markBunkerStale()` then pointed the
reconnect banner at a link that was never down. This is the *"a bunker that
answers with an error is not a bunker that is gone"* section above, reached one
level up: `trackBunkerCall` gets it right and CLEARS the flag on a signer's
answer, and this function set it again on the way out. Same discriminator
(`isRemoteSignerError`, now exported), same coupling to the exact `2.19.4` pin.

`BunkerRestoreResult` is therefore FOUR outcomes and an object rather than a
string union, because `refused` carries the signer's own words. They are QUOTED,
not paraphrased: *"Pairing limit reached"* and *"Client not paired"* want
different next moves and only the reader can pick between them. A refusal does
**not** sign the user out either — the pointer is dead, but it is the only thing
left that can say why, and `abandonRestoredSession` would replace that sentence
with a blank sign-in screen.

**A refusal DOES set `bunkerStale`, and getting that backwards nearly hid the
whole fault.** The flag is documented as "the transport looks dead", so the
first cut of this left it alone on a refusal — correct about the transport, and
catastrophic on screen: `trackBunkerCall` had already CLEARED it on the signer's
answer, so `<BunkerHealthBanner>` returned null and the message unmounted as it
was written. That flag is the only thing keeping the banner and its dot on
screen, and a refusal is exactly as unusable as a dead link. `trackBunkerCall`
is still right to clear it mid-session — an answer proves the link and that
session keeps working — and the restore is the one place where the link is fine
and the session is over. `markBunkerStale(reason?)` carries the words, and
`bunkerRefusal()` is what the banner seeds from, so a refusal that happened
during the PAGE-LOAD restore is already on screen the first time the menu opens
rather than needing a press against a signer that has already answered. Every
mutation of the flag goes through `markBunkerStale`/`clearBunkerStale` now, so a
later failure with nothing to quote cannot leave an older refusal describing it.

The banner's headline varies with it. Naming the iPhone and a suspended relay
link at someone whose signer just answered sends them to fix the one thing that
is working.

**The second half: the reconnect asked for nothing before rebuilding.** It went
straight to a fresh `SimplePool` and a fresh `BunkerSigner`, which is wrong in
both directions on a phone.

- **`bunkerStale` is not evidence the link is dead.** It is set by any local
  throw, including a `BUNKER_CALL_TIMEOUT_MS` timeout on a request the signer is
  holding open for its user — see the next section. A transport marked stale
  that way is working, and rebuilding it is the wrong act.
- **On iOS the rebuild competes with the corpse.** The suspended transport still
  owns its sockets, and a second socket to a host that already has one may never
  open at all (WebKit 302561 — the same hazard `NOSTRCONNECT_RELAYS` is sized
  against, reached from the other side, and the reason
  `NostrConnectAttempt.abandon` exists for the pairing path). The reconnect had
  no equivalent.

So it PINGS first (`pingBunkerAdapter`). `ping` is the one NIP-46 method whose
answer is a fact about the link and nothing else: Clave auto-allows it beside
`connect` and `get_public_key`, answers the literal `"pong"`, and the proxy
pushes the wake at `interruption-level: passive`, so the probe costs no banner
and no tap. A pong proves BOTH directions, clears the flag and returns `ok`
without opening anything. Only a failed probe rebuilds — and then
`closeStaleBunkerTransport()` hands the dead transport's sockets back FIRST, so
the replacement is not the second socket to its own host.

`closeStaleBunkerTransport` deliberately leaves `bunkerInstance` installed.
Clearing it would restore the extension's `window.nostr` mid-reconnect — and on
a phone there is no extension, so the app would read as signed out for the
length of the handshake. The closed adapter answers nostr-tools' "this signer is
not open anymore", an `Error`, which is the honest answer for a transport a
failed ping has just proved dead.

The probe's own budget is `BUNKER_PING_TIMEOUT_MS` (10 s), shorter than
`BUNKER_CALL_TIMEOUT_MS` on purpose: failing it costs one rebuild — the
behaviour the reconnect had before the probe existed — while waiting it out
delays the rebuild by the whole window on a transport that is genuinely gone.

### The reconnect was a button, and the user was pressing it for us

Reported as *"I have to reconnect Amber every time I use the app."*

**The transport is the signer.** Amber in bunker mode, Clave, Primal and
nsec.app's mobile mode all answer over a WebSocket this page holds, and **both**
mobile OSes suspend that socket the moment the browser is backgrounded. For this
app backgrounding is not an edge case, it is the flow: approving anything in the
signer app *is* leaving the browser, and so is every relaunch of a PWA that was
left open. So the session returns with a dead kind:24133 subscription, nothing
notices until the next thing that signs, `trackBunkerCall` marks it stale, and
the user meets `<BunkerHealthBanner>` and presses RECONNECT.

**That button calls `restoreBunkerSigner`, which is the same function a wake
signal could have called, at the same moment.** So the press was never carrying
information — it was carrying the timing, and the page already had the timing.
`startBunkerRevive` (`lib/nostr/auth.ts`) listens for `visibilitychange`,
`focus` and `online`, and `<NostrAuth>` mounts it for the length of a signed-in
session. **Every other socket-backed surface in this app was already doing
this** — the player's foreground nudge, live chat, `live-value.ts`,
`wallet-balance.tsx`, `use-live-status-poll.ts`. The signer's transport, whose
death is the one that stops the whole app being able to act, was the only one
that was not, which is why the symptom reads as the app forgetting the pairing
rather than as a socket.

**Nothing new is built to do it, and that is the point.** `runBunkerRestore`
already pings the live adapter first and rebuilds only on silence, so the common
case — the socket survived the app switch — is one relay round trip, no approval
prompt (Clave auto-allows `ping`), and no UI: `<BunkerRestoreNotice>` holds
itself back for five seconds, and a healthy revive is nowhere near that.

**Four guards, and the first is the one that could cost money.**

| Guard | The case it is for |
| --- | --- |
| `bunkerBusy()` | A failed probe runs `closeStaleBunkerTransport`, which takes a pending `sign_event` down with it — and `publishBoostNote` signs AFTER the sats have moved, with only the user's RETRY NOTE behind it |
| `reviveRefusedFor` | `refused` is the signer saying this client is not paired; only pairing again helps, so retrying on every foreground return asks a signer that has already answered |
| `restoreInFlight` | Belt to `restoreBunkerSigner`'s own coalescing, and what keeps the throttle honest when a restore outlives the gap |
| `visibilityState` / `navigator.onLine === false` | `focus` and `online` both fire for a document nobody is looking at; a known-down radio buys a 30 s connect for nothing |

**`bunkerBusy()` needs BOTH of its halves, and reading either alone leaves a
hole at exactly the wrong moment.** `callsInFlight` — counted in
`trackBunkerCall`, which every method of the adapter goes through — is **zero**
during `withApprovalWait`'s gap between re-issues: the request has settled, the
loop is sleeping, and the signer is still holding a prompt in front of the user.
That gap is precisely the foreground return this whole feature fires on, because
coming back from approving is what ends it (`waitBeforeReissue`). And
`activeApprovalWaits` is **empty** for the first attempt of every call, before
any signer has answered "not yet".

`BUNKER_REVIVE_MIN_GAP_MS` is 30 s, and it bounds what a user flipping between
apps costs the relays rather than protecting anything. Every report of this
begins with the app having been away long enough for the OS to suspend a socket,
which is far more than half a minute, so the return that matters is never the
one skipped. The gap is re-stamped when the restore SETTLES, not when it starts,
so a 30 s connect is not followed by a second attempt the instant it ends.

**A wake signal is not enough on Android, and this is the half the first cut of
this section missed.** The report came from the **Zapstore build**, which is a
TWA, and [`android.md`](android.md) row 7 records what that means: *"Every launch
is a full network page load."* So the case is not a tab coming back at all — it
is a **cold start**, where `<NostrAuth>`'s page-load restore is the first thing
to touch the network in a process the OS created moments ago. `s.connect()`
publishes over `Promise.any(pool.publish(...))`, so with the radio not yet up
every socket fails at once and `unreachable` comes back in **milliseconds**: the
banner is on screen before the first frame, about a signer nobody managed to
ask. And `visibilitychange` never fires, because the document has been visible
since it existed — so the revive above, on its own, would never run.

`BUNKER_RETRY_GAPS_MS` = `[2 s, 8 s, 20 s]` is the answer, armed off the
`subscribeBunkerHealth` transition into stale rather than wired through
`<NostrAuth>` — the restore it is about was started by a component this module
has no handle on, and the flag is the one thing both can see. `setBunkerStale`
notifies only on a CHANGE, so a failed rung cannot arm a second ladder through
the subscription; each rung re-arms itself.

**Only a FAST failure climbs, and that rule is what stops this being a reconnect
storm.** The two failures are nothing like each other in length, and both are
measured above: no network rejects in milliseconds, which is the cold-start race
and is exactly what fixes itself two seconds later; a relay that CONNECTS and
then answers nothing costs the whole 30 s. Repeating the second spends another
30 s on the same silence and opens a second socket to a host that already has
one — WebKit 302561 from the other side, and [`android.md`](android.md) row 2
records Alby's relay answering **28 dials in 83 s with a `429` and
`Retry-After: 600`**. Past `BUNKER_SLOW_ATTEMPT_MS` the ladder stops and the
banner stands, which is the honest answer for that fault.

**A wake JOINS a restore already running instead of skipping past it**, and the
case is the sequence the whole feature is about: press RECONNECT, walk to the
signer, open it, come back — the press is still on the wire, because a silent
relay holds it for the full 30 s. Returning early there leaves the failure it is
about to report with nothing behind it, which is the state the user would have
to press through a second time. Arming the ladder off its *answer* lands the
retry seconds after it settles, with the signer now awake. The wake also resets
the ladder's step count: three rungs is the budget for one cold start, and a
user coming back is new information it could not have had.

**So the banner stopped asking for the second half of its own instruction.** It
read *"No answer from your signer. Open it, then try again."* — two app switches
and a press, where the press carried only timing the page already has. It now
says the reconnect happens on the way back. Telling someone to do what the app
is about to do teaches them that it does not.

**What is still not covered, and it is the case the report may actually be.** A
signer the OS has killed outright answers nothing, and nothing on this side wakes
it: Clave has the APNs wake through `wss://relay.powr.build`, and **Android has
no equivalent for Amber**. For that user every rung times out and the banner is
still the answer. The obvious next move is a control that LAUNCHES Amber — the
app is on the same device and this repo already builds `intent:` URLs for it —
but `buildSignerIntentUrl`'s shapes are measured against Amber's parser and a
data of exactly `nostrsigner:` is one Amber swallows, so that is a device
measurement rather than a patch. Do not ship it from reasoning; this file records
two earlier attempts at that class of thing that were wrong.

**The banner stopped naming a device in the same change.** It read *"Signer
disconnected — your iPhone may have suspended the relay link"* for every signer
on every platform, so the largest group that sees it — Amber in bunker mode,
which is Android and nothing else — was told about hardware they do not own, on
the one screen whose job is to explain what went wrong. Android suspends a
backgrounded socket exactly as iOS does; the sentence is true for both the
moment it stops picking one.

**What this does NOT fix.** A signer app the OS has killed outright answers
nothing, and no amount of probing from this side wakes it — Clave has the APNs
wake through `wss://relay.powr.build`, and Android has no equivalent for Amber.
For that user the revive turns a manual RECONNECT into an automatic one that
also fails, and the banner is still the answer. What it removes is the far more
common case: a signer that is running fine and a socket that is not.

**No `check:*` pins it**, for the reason the rest of this file's bunker work is
unpinned: `auth.ts` and `bunker.ts` both import `nostr-tools` and touch browser
globals, so neither loads under `node --experimental-strip-types`. The guards are
readable at their call site instead, which is why they are four early returns in
one function rather than conditions spread across the listeners.

### The 90 s before the guard decides, and the second press that made it worse

*(Written when a silent relay held a restore for 90 s. Since #378 it is 30 s, and it stays 30: "A
sign-in with a pasted link waits 90 s again", below.)*

The section above gives the restore four honest outcomes. This one is about the
interval before it has any outcome at all.

`<BunkerHealthBanner>` renders off `bunkerStale`, and `restoreBunkerSigner` sets
that flag only once the attempt **settles**. The two ways it can fail are
nothing like each other in length:

| Failure | Time to the banner |
|---|---|
| No network at all (Airplane Mode, radio down) | Milliseconds. `s.connect()` publishes over `Promise.any(pool.publish(...))`, every socket fails, the aggregate rejects. |
| A relay that **connects and then answers nothing** | 90 s then, 30 s now (`BUNKER_CALL_TIMEOUT_MS`). |

The second one is the fault. For up to 90 s the app looks signed in,
`window.nostr` is not installed, anything the user touches that signs fails with
a generic error, and the banner that would have explained it has not rendered
yet. This is CLAUDE.md's *"a guard that withholds must say so"* one step earlier
than the rule is usually read: not a guard that decided quietly, a guard that has
not decided.

**The answer is a progress state, not a smaller number.** The 90 s is not
padding — the sections above record what it was measured against: a queueing
signer answers `permission denied` first, on an id `nip46.js` drops, and the
round trip includes an APNs wake of a closed app. Shortening it would fail the
case it exists for. (That holds for a signer that
answers "not yet", which still gets 90 s, and for a sign-in. A reopen that meets plain
silence does better when it asks again after 30.)

**`BunkerRestoreStage` is a fourth observable, for the same reason
`BunkerApprovalStage` is a third one.** The four say different things and a
surface that confuses two of them sends the user to the wrong act:

| Observable | Claim | Set when |
|---|---|---|
| `bunkerStale` | The transport looks dead, or the signer refused this session | The attempt settled badly |
| `BunkerApprovalStage` | The signer has the request and is waiting for a human | The signer answered `permission denied` |
| `BunkerRestoreStage` | We are asking, and we do not know yet | A restore is on the wire |
| — (none) | Everything is fine | — |

Reusing `bunkerStale` here would put *"Signer disconnected"* on screen about a
link whose state is still unknown, and the answer arriving a moment later would
contradict it.

**`phase` is carried because the two halves differ in what the user can still
do.** During `'probing'` the session's own adapter is still installed and still
signs — `pingBunkerAdapter` only asks it a question. `'connecting'` begins after
`closeStaleBunkerTransport`, so from there a signature has nothing to reach, and
a press waits for the new one, for 10 s at most (`lateSigner`): the notice says
*"waits a few seconds for it. If that fails, retry"*. It said "will fail until this
finishes" until #1157, beside a tile that said WAITING. **Never "press again"
there**: the same notice stands under a boost whose sats have moved. One setter,
`setBunkerRestorePhase(phase | null)`, so `restoring` cannot disagree with
`phase`.

**`startedAt` is a timestamp, not a tick count, and that is what makes the
notice right on a surface that appears part way through.** Opening the account
menu unmounts the anchored copy and mounts the panel's, and a component-local
clock there would restart the count at zero — re-arming the quiet period below
at the exact moment the user went looking for the wait.

**`<BunkerRestoreNotice>` holds itself back for five seconds, and renders
nothing while an approval wait is live.** A healthy handshake is a couple of
relay round trips and settles well inside five seconds, so a box on every cold
load would spend the user's attention on nothing and teach them to ignore the one
case it is for. The approval notice wins the overlap — both can be live at once,
since `withApprovalWait` wraps the restore's own `connect` — because it says
strictly more: the signer has answered, it names the act, and it carries **Stop
waiting**. Two boxes about one wait is how a reader learns to distrust both.

**It gets a box where staleness gets a dot, and the difference is the same one
the table in the section above draws.** Staleness is a state with no natural end,
so an undismissable panel would be on screen more often than not. A restore ends
on its own, inside a bounded window, while the user can do nothing else that
signs — which is exactly the shape that earns a box. It renders at the account
button's anchor while the menu is CLOSED, on the menu's own anchor and width, and
inside the panel when it is open: on a cold load nobody opens a menu to watch a
handshake they have not been told about.

**A wait wears the quiet border; only a fault wears magenta (2026-11-29).**
Chad's Clave report named "many red messages". `<BunkerApprovalNotice>`,
`<BunkerRestoreNotice>` and the boost note's "Publishing…" / "Waiting for your
signer" line are waits, and they now use `border-bone/15 bg-bone/5` and
`text-muted`; the reconnect banner, the red dot, a refusal and "Note not
posted" keep `nostr`, so the colour still means "something is wrong". The
auth-URL boxes in the sign-in sheet are a call to act and keep theirs.

**The restore notice names no limit.** It said "up to 90 seconds" after
`BUNKER_CONNECT_TIMEOUT_MS`; against a signer that never answers it ended at 30
(measured 2026-11-29 on a cold load: notice from 6 s to 30 s, red dot at 31 s).
The handshake's `connect` runs inside `withApprovalWait` with `handshake: true`,
and `runBunkerCall` throws a handshake at its first 30 s slice, before the 90 s
`withTimeout` around it fires. The timing is not changed here; the notice counts
the seconds itself, so a number in its sentence could only drift.

**A sign-in with a pasted link waits 90 s again (2026-12-27); a reopen still ends at 30.** #378 put
`connect` inside `withApprovalWait`, so inside `trackBunkerCall`, which has a limit of its own
(`BUNKER_CALL_TIMEOUT_MS`). The 90 s written at the call never came: a person who needed more than half
a minute to find the signer app, unlock it and approve came back to "Connection dropped". Now
`BunkerCallOpts.silenceMs` says how long a call with no `probe` may wait, and the sign-in passes
`BUNKER_CONNECT_TIMEOUT_MS`. A `withTimeout` INSIDE the call cannot say it: the outer limit wins. The
reopen (`restoreBunkerFromStorage`) keeps 30 s, because the ladder above was built on it (#428): its
first rung asks again 2 s after a failure, and that second question is what reaches a signer that slept
through the first. `e2e:bunkerrestore` 5 approves after 60 s, and pins that a link nobody approves ends
at 90; its part 6 lets the first question of a reopen get lost, and wants the session back before 45 s.

**The person who left is not signed in by a late approval (review of #1101).** The attempt behind a
pasted link used to go on after its window was closed, though the window says that closing cancels it.
An approval then stored and installed the link's account over whoever had signed in by then, with that
person's wallet and favorites still in the page. Now closing, Back, a change of the link and a new press
of Connect end every attempt that waits (`leavePaste`, an `AbortSignal` down to `connectBunkerFromUri`,
which asks the signer nothing more and closes the sockets), and `loginWithBunker` compares `sessionNow()`
before it stores anything, as the reopen does. With the signal switched off, that guard
alone still keeps the other account's page.
A return from the signer app is NOT leaving: it asks once more beside the question that waits, because
the OS may have killed that one's socket, and either answer signs in, once.
Only the newest attempt may show an error. `e2e:bunkerrestore` 7.

**Two library sentences are translated where every surface reads an error:
`getErrorMessage` (`lib/util.ts`, `plainSignerText`).** `Bunker <label> timed
out after <n>ms` becomes *"your signer did not answer in time"* (never "nothing
was signed": a late signature can still come), and nostr-tools' `this signer is
not open anymore, create a new one` becomes *"the link to your signer was reset
while this waited — try again"*. Both are anchored; a bare string — the signer's
own refusal — is never touched. The sign-in sheet's `connectionDropped` reads
the translated text and knows `SIGNER_NO_ANSWER_TEXT`. Pinned by
`check:nip46error`.

**It carries no escape hatch, and that is a decision rather than an omission.**
There is nothing useful to cancel: abandoning the connect leaves the session with
no signer and nothing that retries, which is strictly worse than the wait.

**The second press was making it worse, so `restoreBunkerSigner` now coalesces.**
Both entry points call it — the page-load effect in `<NostrAuth>`, and the
account menu's RECONNECT — and a user who pressed the button during the 90 s
window started a SECOND handshake, with its own pool and its own sockets, against
the relays the first one was still holding. On iOS that is WebKit 302561 again:
the second socket to a host may never open at all, so the press could lengthen
the wait rather than shorten it. A restore already in flight is now returned
instead, and the button reports its answer.

**Keyed on the stored pointer, never on "a restore is running".** An attempt
still in flight for a pairing the user has since replaced is about a different
signer, and joining it would report the old pairing's answer about the new one.
Only the owning attempt clears the progress state on its way out, so a superseded
one cannot take down the live one's notice. RECONNECT is disabled while any
restore is on the wire, including one the user did not start — a control that
silently does nothing is worse than one that says it is already happening.

**No `check:*` pins any of this**, for the reason the rest of this file gives:
`lib/nostr/bunker.ts` imports `nostr-tools` and touches browser globals, so it
will not load under `node --experimental-strip-types`. The fault is a SILENCE
besides, and nothing pure can observe "nothing rendered for ninety seconds".
`npm run e2e:bunkerrestore` drives the real app against a stub signer that
**subscribes and says nothing** — the exact shape, and not the same as an
unreachable relay, which rejects in milliseconds. It asserts the notice appears
with the menu CLOSED, that its count moves, that RECONNECT stays disabled across
a menu close while its restore is still on the wire, that the settled answer
takes the notice away and puts the banner up — and, as the must-still-work half,
that a HEALTHY restore raises none of it. Run against a version with the notice
stubbed out, four of those fail and the rest stay green.

### The boost note signed into a link that had gone deaf

Reported from an iPhone on Clave, 2026-11-15: *"i sent a boost in BMB but clave
needed to reconnect so it didnt go to nostr … i clicked the reconnect for it and
it reconnected just fine. Ive noticed this a lot with clave lately when its
signed it but needs a wake up on the connection."* The sats moved, the note
never posted, and RECONNECT fixed the link first time.

**"It signed it" is the clue, and the pinned nostr-tools explains it.** In
2.19.4 the pool forgets a relay whose socket closed, and `publish` dials it
afresh — but `BunkerSigner.sendRequest` subscribes again only once EVERY
relay's subscription has closed. So one of the two relays dropping leaves a new
socket that carries the request out and has no subscription on it, and a
suspended socket that never fires a close event leaves the other one deaf. The
request reaches Clave, Clave signs, and the answer has nowhere to land.

**A boost then lost its note three ways at once.**

- It signs TWICE after the sats move — the summary receipt's kind:9734, then the
  kind:1 — and each sat out `BUNKER_CALL_TIMEOUT_MS` and a ping before failing.
- The boost modal closed 1.5 s after the payment and let the note publish behind
  it, so the failure rendered into a modal that was gone.
- The ladder that should have reconnected by itself died on its first rung. The
  kind:9734's failure set `bunkerStale` and armed it; two seconds later the
  kind:1 was in flight, `bunkerBusy()` was true, `maybeReviveBunker` returned —
  and nothing re-armed it, because `setBunkerStale` notifies only on a change.
  Fixed in the follow-up; see the next section.

**The fix asks before it signs: `checkSignerLink` (`lib/nostr/auth.ts`).** It is
`restoreBunkerSigner` — the RECONNECT button's own function, which pings the live
adapter and rebuilds only on silence — run at the moment the button would have
been needed. Both modals START it at the tap and await it before the first
signature, so on a healthy link it has finished before the wallet has, and on a
dead one the 10 s probe runs while the sats move. That is safe only because no
payment rail touches the signer: `lib/v4v/boost.ts` imports nothing from
`lib/nostr`, so the rebuild's `closeStaleBunkerTransport` cannot reach a leg.
**Keep it that way** — a rail that signs would put a payment under the close.
One answer does reach the wallet: a session that the check PROVES dead ends at once,
and `abandonRestoredSession` disconnects its wallet. A leg that had not started is not
sent, and one that waits for its answer reads "unconfirmed", which no RETRY pays again.

| `checkSignerLink` answers | When | The boost does |
| --- | --- | --- |
| `ok` | Not a bunker (extension, Amber NIP-55, local key) — nothing to probe | Signs, as before |
| `ok` | `bunkerBusy()` — a probe that fails would close a pending request, maybe an earlier boost's note awaiting approval | Signs, as before |
| `ok` | Pong, or a rebuild that connected | Signs |
| `unreachable` / `refused` | Nothing answered, or the signer said no | Signs NOTHING; "Note not posted" with the reason and RETRY NOTE |
| `locked` | This device did not open the key (a local key, or the client key of a bunker) | The same |
| `ended` | Nobody is signed in any more: the check found the session dead, or it ended while the window was open | Signs NOTHING, and no RETRY NOTE: the window belongs to the account that is gone |

**Skipping the signature on a no is the point, not a shortcut.** After a failed
check the transport is closed, so a signature would fail at once with "this
signer is not open anymore" — or, during the probe, sit in the dead link for
another 40 s. A refusal is quoted, as `<BunkerHealthBanner>` quotes it.

**RETRY NOTE (`<PublishStatus>`) is the first retry control a note has had.** It
runs a FRESH check — the one that failed is the wrong answer to reuse — then
mints and posts. It reuses a summary receipt the failed attempt had already
published, because two receipts for one boost count its sats twice wherever
receipts are summed. It cannot duplicate the note: every error path is one where
nothing was published, since the event is published only after the signer's
answer arrives. One press per failure — a second tap before the re-render would
post twice.

**The single boost modal now closes only once the note is out.** On a failure it
stays open, which is the only way the reason and the button are seen. The cost
is the modal staying up for the length of a healthy note — about one signer
round trip. Boost-all never auto-closed.

**Pinned by `npm run e2e:boostnote`** — a real build, a stub signer that reads
every request and answers none until the page sends `connect` (the rebuild),
and a WebLN stand-in. Run against the code before this change it fails on the
field bug itself: a `sign_event` went into the dead link, the note never reached
the relay, and the modal had already closed. NOT covered there: the summary
receipt itself, because `mintSummaryReceipt` publishes only to `wss://` relays and
the test relay is `ws://`, so the receipt's reuse on a retry is read from the
code, not measured.

**The double close it surfaced.** `BunkerSigner.close()` is async in 2.19.4, so
`try { inner.close() } catch {}` caught nothing, and every reconnect after a
failed ping closes the stale adapter twice — `closeStaleBunkerTransport`, then
`activateBunkerSigner` over the same object. The second close read an ended
`subCloser` and threw an unhandled rejection on each reconnect.
`closeBunkerSigner` (`bunker.ts`) swallows it; the e2e's page-health check is
what saw it.

### The red dot that waited for a press

Reported from the same iPhone the same day: *"See the red little reconnect thing
pop up with [Clave] a lot, and usually I click that and it reconnects, or
sometimes I just hit my profile image up to the top menu and just open that menu
sometimes, reconnects it."*

**Opening the menu reconnects nothing.** On iOS the tap fires `focus`, which
`startBunkerRevive` listens for — so a dot that cleared on a menu tap was the
app's own revive, and a dot that needed RECONNECT was one the automatic paths
had given up on, or had raised after they had already succeeded. Two such paths,
both reproduced by `npm run e2e:bunkerrevive` on the code before the fix.

**1. A request on a replaced transport raised the dot over a rebuilt link.** A
request issued while a revive is still PROBING rides the old transport. The
ping fails, `closeStaleBunkerTransport` closes it, the rebuild connects and
clears the flag — and the request it closed under is never rejected
(`inner.close()` ends the subscription and leaves pending listeners alone). It
sat out `BUNKER_CALL_TIMEOUT_MS`, pinged its own CLOSED signer, got nothing, and
marked the session stale: measured at 32 s after the wake, over a link that
signs. **Fix:** `closeBunkerSigner` records every signer it closes in a
`WeakSet` (`isOpen` is private in 2.19.4), and `runBunkerCall` takes a
`superseded` check — a call whose transport was closed under it fails without
touching the flag. Only a reconnect or a sign-out closes a live signer, and each
owns the flag. The stranded request still FAILS; re-issuing it on the new
transport would mean a second approval prompt for a request the signer may
already have signed.

**2. The retry ladder died on a busy session.** `maybeReviveBunker` returned on
`bunkerBusy()`, and nothing armed the ladder again — the health subscription
fires only on a CHANGE, and the flag was already up. A failed request is what
raises the dot and the next one is often already queued behind it, so the first
rung commonly landed busy and the ladder was over. **Fix:** a rung that finds
the session busy re-arms at the SAME step — it made no attempt at the link, so
it spends none of the three. A wake is not re-armed; it is not part of the
ladder. While busy the rung re-checks every 2 s, which is a local test and no
network; busy is bounded by the approval budget (120 s).

**What is still not covered.** A signer the OS has killed answers nothing, and
the ladder still gives up after three fast failures or one slow one — the banner
is the honest answer there. And a revive throttled by `BUNKER_REVIVE_MIN_GAP_MS`
waits for the next wake.

### Clave stopped answering at prompt-time, and `withApprovalWait` is built around the answer it stopped sending

**FIXED 2026-09-13 for the banner and the wait; the decrypt half is still open —
see the end of this section.** Confirmed from a second field report first: an
iPhone on a `nostrconnect://` (auto-Clave) pairing, signed in fine, showed
*"Signer disconnected"*, reconnected successfully, and was thrown back to the
banner by the next action. That pairing shares `adaptToWindowNostr` with
`bunker://` — `startNostrConnect` ends at the same adapter — so the flow the user
paired with does not change any of what follows.

The section above — *"A permission error from Clave is a queue receipt, not a
refusal"* — describes Clave answering `permission denied` immediately and
delivering the real result later on the same id. Clave changed that in
`dc59364`, *"fix(nip46): hold low-trust sign requests open instead of erroring
at prompt-time"* (2026-06-14, build 75-ish), and the commit's own comment says
why: a populated `error` field is TERMINAL under NIP-46, so every compliant
client stops listening the instant it arrives. Clave now queues the request and
sends **nothing** until the user acts.

What that does to this app, on a current Clave build:

- `trackBunkerCall` bounds the call at `BUNKER_CALL_TIMEOUT_MS` (30 s) and the
  timeout is an `Error`, so `isApprovalPending` is false and the call fails.
- The user then has thirty seconds to find the notification and tap Approve. Past
  that the publish reports failure, `bunkerStale` is set, and the reconnect
  banner appears over a signer that is fine — which is how the screenshot that
  started the section above came to exist at all.
- The original request is still live on nostr-tools' side (no response means no
  `delete listeners[id]`), so the fix is NOT the re-issue `withApprovalWait`
  performs. Re-issuing on a new id queues a SECOND approval at the signer. The
  right move is to keep waiting on the request already in flight, gated on a
  `ping` that says the signer is still there.

`APPROVAL_PENDING_PATTERNS` must stay regardless: older Clave builds, and other
signers, still answer that way, and `check:nip46error` pins it.

**What was done.** Both halves live in `trackBunkerCall`, and both are gated on a
`probe` the adapter supplies — a `ping`, which Clave auto-allows, so it costs no
banner and no tap.

1. **A timeout asks before it accuses.** `withTimeout` now throws a tagged
   `BunkerTimeoutError` rather than a bare `Error`, because the message string
   was the only thing telling our own clock from any other failure and nothing
   may depend on a sentence. On that timeout the adapter pings: a pong proves
   both directions, so `bunkerStale` stays clear and the banner never appears.
   Only silence marks it stale. **This can only make the banner rarer, never more
   common** — with no `probe` (every handshake path) the old behaviour runs
   unchanged.
2. **It keeps waiting on the request already in flight.** `inFlight` is issued
   ONCE and awaited again each slice, so no second request reaches the signer and
   the user is never asked twice for one action. Each slice is still at most
   `BUNKER_CALL_TIMEOUT_MS`, so a genuinely dead link is noticed on the same
   schedule as before.

**The two budgets share one deadline.** `withApprovalWait` passes
`started + BUNKER_APPROVAL_BUDGET_MS` down, because the inner wait and the outer
re-issue answer the same question for different signer eras: an old Clave that
ANSWERS pending re-issues, a current one that says nothing waits. Giving the
inner wait its own budget would stack them — 90 s of re-issues then a further
90 s on the last attempt — doubling the 120 s ceiling recorded above.

**STILL OPEN: the two decrypts.** They get the probe, so a capped decrypt no
longer accuses a live signer — which is what made the banner appear on its own,
with nobody touching anything, for a user whose private favorites half and mute
list are decrypted on every load. They no longer fail at ten seconds on a signer
that HOLDS a request until the tap: both pass `{ bunkerApproval: true }`, which
on a bunker matches the outer cap to the 30 s bound of the call itself (see
"The two decrypts are deliberately NOT wrapped" above). A signer that answers
"not yet" for a decrypt still fails, because the decrypts are still not wrapped
in the approval loop.

### Two signer apps, one key: Amber's `no permission` beat Clave's answer, every time

**FIXED 2026-11-01.** Reported from an iPhone: a brand-new **Sign in with Clave**
pairing, then the account menu sat on *"Waiting for you to approve in your signer
(asked 5×) — Request: reading your public key"* until the budget ran out. The
same user had paired Amber with this app on an Android phone.

**A NIP-46 request is addressed to the user's PUBKEY, not to an app.** Every
signer app that holds that key and listens on the relay sees it and answers it.
Amber answers any client it has no permission row for with
`BunkerResponse(id, "", "no permission")` (`EventNotificationConsumer.kt`), on
the relay the request came in on — and it listens on `relay.nostrconnect.com` and
`relay.powr.build` because the user's Android pairing with THIS app put them in
its relay set. So every request from the iPhone got two answers from one key.

**Measured, not inferred.** Both relays keep kind:24133 for a short while, so the
session could be read back after the fact (read-only; nothing published). For the
iPhone pairing's client key, nearly every request had two answers from the
user's key:

| Answer | Relay | Size | Fits |
|---|---|---|---|
| Clave's | mostly `relay.powr.build` | 220 chars | a 65–96 byte plaintext: `{"id":…,"result":"<64-hex pubkey>"}` |
| Amber's | mostly `relay.nostrconnect.com` | 176 chars | a 33–64 byte plaintext: `{"id":…,"result":"","error":"no permission"}` |

The re-issues landed at +3 s, +5 s, +9 s, +9 s — `BUNKER_APPROVAL_GAPS_MS` — and
each needs a "not yet" answer first, while Clave answered each request within a
second. Clave's whole error vocabulary (`Pairing limit reached…`, `Invalid or
missing bunker secret`, `Client not paired…`, `user rejected`) contains nothing
`isApprovalPending` matches, and since `dc59364` it sends no "not yet" answer at
all.

**Why the faster app decided it.** nostr-tools 2.19.4's response handler runs
`if (error) reject; else if (result) resolve; delete listeners[id]` on the FIRST
answer for an id. Amber's service is always connected; Clave answers through the
APNs wake. Amber won, `isApprovalPending('no permission')` said "queued", and
`withApprovalWait` re-issued into the same race. The reconnect probe lost the same
way: `pingBunkerAdapter` counts any rejection as "not alive", so Amber's answer to
`ping` made the app rebuild a working Clave transport — which is why a restore
`connect` appeared seconds after a fresh pairing.

**The pairing itself survived, and that is why "it connects".** `fromURI` accepts
the ack only when `result === secret`, and only the paired signer knows the
secret, so Amber's error was ignored there. Every request after the ack goes
through the first-answer-wins handler.

**The fix: a result beats an error on the same id** (`holdErrorsForResult`,
`lib/nostr/nip46-errors.ts`, pinned by `check:nip46error`; installed on
`BunkerSigner.prototype.setupSubscription` in `bunker.ts`). It wraps the
library's `listeners` table rather than copying its handler:

- An error answer starts a `NIP46_ERROR_GRACE_MS` (5 s) timer and does not end
  the request. A result on the same id inside the window settles it.
- The table's `delete` is a no-op on an unsettled entry, so the library's
  delete-after-reject — and its delete after an answer with neither field — no
  longer drops the listener. Only a settle removes an entry.
- With several errors, a final answer replaces a "not yet" one, so a real
  refusal still fails FAST, in the refusing signer's words, instead of feeding the
  re-issue loop.

**Why it is safe:** every program that can author with this key produces the
SAME correct result — the same pubkey, a valid signature by the same key, the
same plaintext. Only an error describes the responder's own state, so only an
error can be wrong about this client.

**What it costs:** a real refusal from the only signer reaches the caller 5 s
later. The `e2e:mutes` timings that follow a denial (5e, 5g, 5h) carry the window
as `GRACE_MS`, held equal to the constant by `check:nip46error`.

**STILL OPEN, and it is narrow:** a request Clave QUEUES for a tap (a protected
kind on a low-trust connection) sends nothing until the tap, so with an imposter
answering, the window ends on the imposter's `no permission` and
`withApprovalWait` re-issues — which queues a second prompt in Clave. Holding a
"not yet" answer open for the whole call would close it, but it needs the
approval notice raised from the hold rather than from the re-issue loop, and it
takes the notice's Stop-waiting control out of the path until then.

**Proof:** `npm run e2e:twosigners` — one relay, two stub responders on one key,
the imposter answering `no permission` at once and the real signer 700 ms later.
On the code before the fix it fails at scenario 1: `connect` re-issued three
times in nine seconds, the approval notice up, no `window.nostr`.

**For a user, the workaround before the fix shipped** was to stop Amber on the
other phone while signing in with Clave. Nothing about the pairing is wrong on
either side.

### One dropped relay lost every answer

**FIXED 2026-11-29** (`lib/nostr/nip46-resubscribe.ts`, pinned by
`check:relaysocket`; field shape in `e2e:claveentries` 3b and 4b). Reported as
occasional Clave trouble on home Wi-Fi, with Clave's activity showing the
signatures.

nostr-tools 2.19.4 opens ONE subscription across a session's relays in
`setupSubscription`, and `sendRequest` builds a new one only when
`this.subCloser` is gone — which its `onclose` does only once EVERY relay of
that subscription has closed. When only one socket drops (an idle close, a Wi-Fi
blip, iOS suspending it), nothing subscribes there again. The next publish
reconnects that relay through `ensureRelay`, so the request still reaches the
signer; the answer comes back on a relay where the page no longer listens.
**Clave answers on relay.powr.build** — its proxy keeps the primary
subscription there and its notification extension answers on the relay where it
saw the request — so one powr.build drop lost every answer: the sign timed out
at 30 s and the dot came up over a signer that signed. With Amber holding the
same key on the other relay, its `no permission` was the only answer that
arrived, and the page showed **"Waiting for you to approve"** while Clave signed
with no tap.

The patch subscribes again, before each request, on exactly the relays whose
relay object is gone or replaced since the session subscription was made
(`SimplePool` deletes a relay from `pool.relays` on every close path), reusing
the library's own `onevent`. What each rejected shape cost is in the module
header: `enableReconnect` still loses the first request after a drop; closing
and rebuilding the whole subscription opens a gap on the relay that stayed up; a
"no open subscription" test stacks duplicates at session start, when the REQs
are still waiting for their connects.

### A "not yet" that outlasts the wait is not a refusal

**FIXED 2026-11-29** (`restoreRefusal`, `lib/nostr/nip46-errors.ts`, pinned by
`check:nip46error`; `e2e:claveentries` 9a). Clave asleep, Amber answering every
restore request `no permission`: `withApprovalWait` re-issued for its 90 s and
then threw that last answer, and `runBunkerRestore` read any bare string as a
refusal. The menu said *"Your signer refused this connection … Sign out and pair
it again"* — advice that adds a Clave entry beside one that still works — and a
refusal stops every automatic revive for that pointer, so the link did not come
back when Clave woke. A "not yet" at the end of the budget is now `unreachable`,
so the revive is no longer blocked: the ladder runs ONE more round (slow, so it
then stops — `BUNKER_SLOW_ATTEMPT_MS`), and every foreground return or
RECONNECT tries again; when Clave answers, the link comes back (9a asserts both
the stop and the return). A real refusal (Clave's `Pairing limit reached…`,
`Client not paired…`, `user rejected`) still lands in the signer's own words.

**Still open: Amber's error beats a Clave answer later than 5 s.**
`NIP46_ERROR_GRACE_MS` holds an error 5 s for a result on the same id. Clave on
Full Trust answers once, with no "not yet"; a reply that takes longer than the
window (an APNs wake plus the extension's relay fetch for a payload too large to
embed) loses to Amber, and the approval text shows. The field reply time is not
measured — the only numbers are ~1 s in the 2026-11-01 traffic and 1.2 s in
Clave's own probe — so the window was not widened on a guess.

### Signer lines in the bug report

**Why.** Chad's Clave report (2026-11-29) carried nothing about the signer, so
every cause was found by rebuilding Clave's side in a stub — and the one number
the stub cannot give is how long Clave's notification extension really takes
while Amber holds the same key. That number decides `NIP46_ERROR_GRACE_MS`.
Since 2026-11-29 the playback log (`lib/playback-log.ts`, the ring the bug
report prints, docs/ui.md) carries these signer lines:

| Line | Written by | Means |
|---|---|---|
| `signer.pair via=link\|code res= rel= up= ms=` | `logPair` (bunker.ts) | a NEW sign-in ended: from the signer's link (paste, scan) or from this app's code. `rel` relays named, `up` of them connected at the end; `norelay` = no relay took the request (#1042, which carried no line at all). `via=code res=timeout` alone is not a failed sign-in: the iPhone's sheet prepares a code when it opens, and this is what one that stood open for two minutes leaves |
| `signer.connect via= res= ms=` | `runBunkerRestore` (auth.ts) | a restore with no live link built one |
| `signer.reconnect via= res= ms=` | the same | a restore found the live link deaf to its ping and rebuilt it |
| `signer.timeout m= ping=pong\|dead` | `runBunkerCall` (bunker.ts) | a session call gave up; `pong` = the signer is there and held the request past its budget |
| `signer.notyet m= n= res=wait\|end` | `withApprovalWait` | a "not yet": the first of a wait, and the one that ended it |
| `signer.reply_held ms= held=` | the hold's `onReply` hook | a result beat a held error; `held` is the number the 5 s window is judged on |
| `signer.reply_late after=grace ms=` | the same | a result came after the window let the error through |
| `signer.reply_late after=timeout ms= m=` | `runBunkerCall` | a result came after the call had timed out |
| `signer.local res=nokey\|ok` | `startLocalRestore` (auth.ts) | the key this app holds did not open on this load; `ok` = a later read opened it. A load that opens it at once writes nothing |
| `signer.end via=bunker\|local\|ext way=` | `endSession` (auth.ts) | the APP ended the session, nobody pressed sign out. `way`: `nokey`, `deadkey`, `nopointer`, `badpointer`, `otherkey` ("A session ends on a press, or on a proof"). Never dropped as a repeat |

`via` is `app` (page load, RECONNECT), `wake`, `ladder` or `check` (a boost's
link check); `res` is `ok`, `unreach`, `refused`, `nosess`, `nokey` (the client key
did not open on this load; nothing was ended); `m` is the method
word of the call label, never the label (`sign_event kind:1` → `sign_event`:
the kind is request content).

**The line format is NOT the safety.** `formatPlaybackLogLine` FORCES any value
into its character set and cuts it at 32, so `wss___relay.powr.build`,
`Pairing_limit_reached` and the first 32 characters of an npub all pass
`isPlaybackLogLine`. Every value is therefore a member of a closed word set or
a bounded integer, chosen by the builders in `lib/nostr/signer-log.ts`
(import-free) from typed or `unknown` input, and `logSigner` (bunker.ts) writes
only a builder's line. `check:nip46error` feeds hostile input — `bunker://` and
`nostrconnect://` strings, an npub, a relay URL, a 64-hex key, Clave's own
refusal — through every slot, and replays the naive raw-text builder to prove
the test can fail (its lines pass the format and fail membership). Codes use
`_`: the format admits no `-` in a code and DROPS such a line without an error.

**It says a remote signer is in use, and that two signer apps hold one key.**
That is the class of fact the owner had removed from the snapshot on 2026-11-04
(the signer type). Accepted for these lines because without them a signer
report cannot be diagnosed; nothing in them names the signer app, the user or
a relay. A new field must keep to that.

**A small share of the ring.** It is shared with playback (150 lines). With
Amber and Clave on one key EVERY request is a held reply — each wake pings, at
most every 30 s, and each boost checks the link — so `reply_held` is written for
the first held reply of a page and then only from `SIGNER_HELD_NOTE_MS` (2 s), the
near misses. At most `SIGNER_LOG_BURST` (20) signer lines go in any 10 minutes,
a line equal to the last one is not repeated, and a live link's pong writes
nothing. A signer as slow as the window is re-asked every 8 to 13 s (the 5 s
window plus a 2.5–8 s gap) for 90 s, each late answer is a line, and twenty say it.

**The late watch.** With the hook, an entry whose error the window let through
stays in the listener table for `NIP46_LATE_WATCH_MS` (45 s) to see a result
after it. Only that result or the watch timer removes it: the library deletes
after EVERY dispatch, so a second error or an empty reply would otherwise take
the entry away first. Grace + watch stays under the 60 s settle of the hold
vectors, which still run with no hook, unchanged. A signature's timeout is its
90 s approval budget, not the 30 s slice: a slice that ends in a pong keeps
waiting, so `signer.timeout ping=pong` means the whole budget ran out.

**Proof:** `npm run e2e:twosigners` scenarios 5–8 write every code from the real
app (one local relay, throwaway keys) and scan the WHOLE ring for the key, the
npub, the relay and the signer's words.

**Not here yet: a relay-lost line.** It belongs with the re-subscribe patch
(`lib/nostr/nip46-resubscribe.ts`, PR #729), which is the code that knows a
relay of the session dropped.

### A follow list past 849 accounts cannot be signed by ANY remote signer

**FIXED 2026-09-13 for the misdiagnosis and the message; the limit itself is
NIP-44's and cannot be fixed here.** Reported from an iPhone with
**877 follows**: tapping **Follow** put *"Signer disconnected — your iPhone
may have suspended the relay link."* in the account menu, **on Clave and on
Primal**, on both pairing flows. Two different signers giving one symptom for
one action is the tell — the fault is on this side of the wire, and no signer
can change it.

**What actually happens.** nostr-tools 2.19.4 `sendRequest` builds the plaintext
`JSON.stringify({ id, method, params })` and hands it to NIP-44 `encrypt`. NIP-44
v2 writes the unpadded length as a big-endian **u16**, so 65535 bytes is the
largest plaintext that can be expressed at all, and `writeU16BE` throws
`Error("invalid plaintext size: must be between 1 and 65535 bytes")` above it —
**synchronously, inside `sendRequest`'s own `try`**, which rejects the call with
that `Error`. No kind:24133 is published. No relay is contacted. The signer is
never told anything.

`trackBunkerCall` then read that `Error` as "a local throw we did not author",
called `markBunkerStale()`, and `<BunkerHealthBanner>` accused a link that had
not been used. RECONNECT succeeded, because there was nothing wrong with it, and
the next tap put the banner straight back.

**Why only following.** Every other event this app signs is small — a boost note,
a favourites list, a mute list, a profile. A NIP-02 kind:3 is the user's *entire*
follow list in one event, and each followed pubkey costs **77 request-bytes**:
`["p","<64 hex>"]` is 74, and NIP-46 nests the event as a JSON **string** inside
the request, so every `"` is re-escaped as `\"`. Measured against the real
`nip44.encrypt`:

| follows | `content` | request bytes | `encrypt` |
|---:|---|---:|---|
| 849 | empty | 65,492 | ok |
| 850 | empty | 65,569 | **throws** |
| 836 | 1 KB legacy relay list | 65,491 | ok |
| 837 | 1 KB legacy relay list | 65,568 | **throws** |

So the ceiling is **849 follows**, less whatever `content` the user's kind:3
carries. Under it, following works. Over it, a remote signer cannot sign a kind:3
for that user **at all** — there is no retry, no reconnect and no re-pairing that
helps, and the reply would hit the same cap coming back even if the request did
not.

**What was done, and what deliberately was not.**

1. **`nip46RequestBytes` / `nip46RequestFits` measure the request before it is
   sent** (`lib/nostr/nip46-errors.ts`, pinned by `check:nip46error`). The
   adapter's three send paths — `sign_event`, `nip04_encrypt`, `nip44_encrypt` —
   go through `sizedBy`, which rejects with `BunkerRequestTooLargeError` naming
   both numbers. **Measure the REQUEST, never the event**: the double-JSON
   escaping makes the request ~5.6% larger than the document you would measure
   instead (62,033 → 65,484 at 849 follows), which is a real band of follow
   counts that looks fine and throws. `naiveSize` in the check script is exactly
   that mistake, replayed over every vector. **Bytes, never `.length`** — the cap
   is on encoded UTF-8.
2. **The `id` is measured as empty**, so the guard under-estimates by the 8-20
   bytes of `${idPrefix}-${serial}`. That direction is the safe one: the guard
   must never refuse a request that would have gone through, and anything inside
   the margin still reaches the library, throws, and is recognised post-hoc by
   `isRequestTooLarge`. Both paths end at the same error, so the margin is free.
3. **`trackBunkerCall` no longer accuses on a local throw without asking.** A
   too-large request leaves `bunkerStale` exactly as it was — setting it blames a
   working link, clearing it would erase a fault an earlier call recorded. Every
   other local throw now takes the same `probe` the timeout branch takes: a pong
   proves both directions, and only silence marks it stale. This can make the
   banner rarer, never more common.
4. **Nothing is trimmed to fit.** A kind:3 is the user's whole follow list;
   dropping entries to get under the cap would publish a list they never asked
   for, to a replaceable event with no history, on every device they own.
5. **`<FollowButton>` says so on screen**, with the count, and does not offer
   `↻ retry` for the one failure an immediate retry cannot clear. A `title` carried it
   before and a hover tooltip is not reachable on the phone the report came from.
6. **The limit is measured on the list just read, and the button stays pressable**
   (2026-12-25, `e2e:follows` h). A press reads the follow list again (docs/nostr.md,
   "Follows"), so a list made shorter in another app works at the next tap, with no
   reload. Until then the count was the one of the page load, and the button was
   disabled after the error. A tap on a list that is still too long asks the signer nothing.

**The limit is the spec's, so the remedy is not in this app.** Other clients that
can change a list that size either hold the key themselves or speak something
other than NIP-46. Chunking is not available to us: NIP-46 has no continuation
and a kind:3 has no partial update.

### Never make Amber render something the user did not ask to see

**Launching the app on a Pixel 6 put twelve BIP-39 words full-screen and unmasked, before the user had touched anything.** Found 2026-08-21 by opening the installed TWA and reading the Amber sheet that came up on its own; fixed in `778f3c7`.

Amber's approval sheet renders the **decrypted plaintext**, so the user can see what they are approving. That is reasonable of Amber. It is not reasonable of us to trigger it on page load, because of what `doLoadProfile` read on every cold start, unprompted:

| coordinate | what the sheet displays |
|---|---|
| `boostmebitch:wallet` | the Spark **seed phrase** |
| `boostmebitch:wallet:nwc` | an NWC URI — a budgeted **spending credential** |
| `boostmebitch:settings` | harmless in content, still an uninvited trip to another app |

A seed on screen at a moment the user did not choose is a shoulder, a screenshot or a screen recording away from being someone else's. **This is the same shape as the bug the mute-list fix above solved**, and it was left behind then because the cost read as "an extra prompt". It was not.

**The fix is three parts, and each covers a failure the others do not:**

1. **The callers stop asking.** `doLoadProfile` gates all three on `!isAmberActive()`. Not asking beats refusing later, because refusing inside the library would still query the relays and *then* throw — and the throw lands in an outer `.catch(() => {})` where nothing sees it.
2. **`decryptWithTimeout` takes a REQUIRED `purpose` and refuses `'unattended'` on Amber.** Required rather than defaulted, so a new caller has to decide instead of inheriting a permissive default. **Do not "simplify" it into an optional parameter** — that is the whole guarantee. A fourth cold-start decrypt added later by someone who never reads this then fails loudly instead of quietly showing a seed. It cannot be pinned by a `check:*` script (`signer.ts` pulls in `nostr-tools` and browser globals, so it will not load under `node --experimental-strip-types`); the type system is the enforcement.
3. **The withholding is visible.** `walletBackupWithheld` (`lib/store.ts`) drives a line in `<WalletModal>`. Refusing to read the backup is right; leaving an Amber user to wonder why their wallet did not come back on a new device is not — [`../CLAUDE.md`](../CLAUDE.md)'s rule that a guard which silently withholds must say so.

Amber only, and for the same reason as the mute list: an extension and a bunker answer inside the browser and the local signer is in-process, so none of them render anything, and refusing there would cost a fresh device its wallet for nothing.

**What is deliberately NOT changed:** `fetchEncryptedMnemonicDetailed`'s contract that a decrypt failure on an event that *exists* propagates rather than folding into `{ mnemonic: null, trustworthy: true }`. That input is precisely what would feed the backfill a false "no backup here" and overwrite a real one. Gating at the caller means the function is never entered on Amber, so the contract is untouched — and a future gate that lives *inside* it must preserve that, returning `trustworthy: false` rather than a comfortable-looking `true`.

**That half is now closed, and the way it was closed is the lesson.** `#214`: the readers took `purpose` from the CALL rather than hardcoding it, because `fetchEncryptedMnemonic` serves both the cold-start restore and the wallet modal's "Restore from Nostr" button, and a purpose fixed inside the function is necessarily wrong for one of them. It was wrong for the button — the user pressed a control, was expecting the prompt, and got `UnattendedDecryptRefused`. **A required parameter forces a decision only at the layer that has it; the layer above can still hardcode an answer and silently override every caller beneath.**

**The private mute list was the last case, and it is now closed in both halves.** `<MutesSyncNotice>` offers the decrypt on request — see line 34 above; this paragraph used to claim no such path existed, and had been stale since `#250` built one. The second half took longer to see: the button worked and could not *stick*, because nothing recorded which ciphertext it had opened, so the next cold start parked the identical bytes and said the half stayed shut again. `MuteListState.knownPrivateContent` plus `privateHalfAlreadyOpened` closes that; the reasoning is in [`nostr.md`](nostr.md) under "A half we have opened once is not asked again". **The pattern generalizes to any encrypted-to-self coordinate an out-of-browser signer is not asked about unprompted: offering the prompt is only half a fix if the answer is thrown away.**

### The callbackUrl round trip, as built — and what it still does not cover

Everything below was measured on a Pixel 6 (Android 17, Brave default, no Chrome), first against **Amber 6.3.0** and **re-measured unchanged against 6.5.2** on 2026-08-21. The request itself was measured again on 2026-12-28, in an emulator, against 6.6.6, 6.6.8, 7.1.1, 7.2.0 and 7.3.0. Where a claim is reasoned rather than observed it says so. **Re-measure on a version bump rather than assuming** — this section is a description of one app's parser, not of the NIP, and the two disagree in ways that cost this feature two failed attempts.

*Re-measurement procedure, because a wrong reading here is expensive.* Reading Amber's source is not enough: on 2026-12-28 a reading of it named the wrong release for one change, and only the app showed it. **Every release in `RELEASES` of `check:amber`, both kinds of browser, every request type:**

  1. An Android emulator with a Google Play image (it has Chrome), started with no way out: `-dns-server 127.0.0.1 -http-proxy http://127.0.0.1:9`, airplane mode, and a `ping` that must fail, before Amber starts for the first time. A throwaway key. Never a real phone's Amber: it holds a real key, and it is online.
  2. The APK from Amber's own GitHub release, its SHA-256 compared with the digest that GitHub shows.
  3. `adb shell am force-stop com.greenart7c3.nostrsigner` before every request. A **stale queued request renders as "Invalid request. Amber received a malformed nostrsigner request"**, which looked three separate times like a rejection of the request just sent.
  4. A current browser, which adds no mark: `am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE '<the intent: link>'`. `am` parses the link with `Intent.parseUri`, as Chromium does. An older browser, which adds one: a tap on the same link in Chrome 133.
  5. Approve, read the clipboard, and OPEN the answer: verify the signature, decrypt the ciphertext and compare the text. A ciphertext that came back proves nothing by itself.
  6. Write the results in `MEASURED` of `check:amber`, and change the model there until it predicts them all.

**The request is an `intent:` URL that carries the classic `nostrsigner:` URL and the mark of a browser, `S.com.android.browser.application_id=web` — since 2026-12-28.** Amber has two readers. The URL reader takes payload and parameters from the `nostrsigner:` URL and percent-decodes the payload. The extras reader takes the parameters from the intent's extras and the payload from the data. Which one runs, and what it decodes, changed under this app four times in five months:

  | When | What changed | What the user saw |
  | --- | --- | --- |
  | August 2026, Chromium (`DontClobberTabsWithChromeAppId`, Brave included) | It no longer stamps `Browser.EXTRA_APPLICATION_ID` on an intent that it fires for a page. Without it Amber up to 6.6.6 runs the extras reader, and a bare `nostrsigner:` URL has no extras. | "Unknown signer type: null", drawn as "Invalid request", at sign-in |
  | 5 October 2026, Amber 6.6.7 | An intent with no `type` extra from a browser runs the URL reader too. | nothing |
  | 14 December 2026, Amber 7.0.0 | The URL reader splits the URL first and decodes each part after it, with care for `?iv=`. | nothing (a `?` in a text is no longer cut there) |
  | 21 December 2026, Amber 7.2.0 (their #815) | The extras reader no longer percent-decodes the payload. | Our link of 2026-09-03 sent an encoded payload with `S.type`. `sign_event` was "Invalid request", a decrypt answered "Could not decrypt the message", and **an encrypt succeeded, on the percent-encoded text** |

  A page can only write a URL, so its payload is percent-encoded, so it needs the URL reader. The link therefore says itself what the browser no longer says. The value does not matter, Amber asks only if the extra is there, and an older Chromium writes its own package name over it. **Never add `S.type` to an encoded payload**: it picks the extras reader.

  **`nip04_decrypt` is the one exception**, because a NIP-04 ciphertext holds a `?` (`<base64>?iv=<base64>`), which the URL reader up to 6.6.9 cuts. It goes to the extras reader, not encoded, in a form that reads the same decoded or not; the header of `lib/nostr/amber-callback-url.ts` has each part. What no link can reach: a browser that still stamps the mark, with Amber up to 6.6.9. That pair has always answered "Invalid request", and a user there still has the main button (NIP-46).

  **Who this path serves.** The main button, "Sign in with Amber", is NIP-46 over `nostrconnect://` and builds no such link. The link belongs to "Amber without a relay (nostrsigner link)", and to a session that began there and is restored (`restoreAmberSigner`).

  **The silent encrypt could not reach a relay, and that is a rule to keep, not luck.** Every encrypt here (wallet backups, settings, mutes, favorites, the queue) becomes the content of an event that Amber signs next, nothing is stored before that signature, and that signature was refused. So `sign_event` and the encrypts must keep ONE link form: if a later Amber stops decoding it, the event, which begins with an encoded `{`, is refused as well. `check:amber` pins it ("a later Amber that stops decoding"). And because Amber up to 6.6.9 cuts a text at its first `?` and encrypts the rest, `buildSignerIntentUrl` throws for an encrypt that holds one; every plaintext of this app is written without it.

  **A decrypt sends only what is a ciphertext, because its text is somebody's event.** Up to 6.6.9 the URL reader decodes the whole data before it splits, so a `?callbackUrl=https://…` inside the text is a parameter like ours, and Amber opens that address with the plaintext behind it. The plaintext can be the wallet's seed. It needs an event under the user's own key, so an app that may sign for them but not decrypt is enough. The link of 2026-09-03 had this from a browser that marks its intents. `buildSignerIntentUrl` throws for a text that is not base64 (NIP-44) or `<base64>?iv=<base64>` (NIP-04); no real ciphertext is lost. Found in the review of #1111, read in Amber's source and in the model, not tried on a device.

**A `callbackUrl` is what makes Amber come back at all.** Without one the phone lands on the launcher. With one, Amber fires an `ACTION_VIEW` at the browser every time.

**The callback URL may contain no `?` and no `&`.** Amber up to 6.6.9 URL-decodes the WHOLE `nostrsigner:` URI and then splits it on `?` and on `&`, so either character truncates the callback there. (From 7.0.0 it splits first.) Measured: `…/cb?rid=SPIKE123#result=` came back as `…/cb<result>`. **This is why `9a9330f` could not have worked either** — its fix was to terminate with `&event=`, which is the literal example in the NIP-55 text and which Amber's parser eats the same way. Re-tested on 6.5.2 by dispatching that commit's exact callback shape: `…/amber-callback?id=X&event=` came back as `…/amber-callbackf7922a0a…`, truncated at the `?`, with the result welded onto the path. The first attempt at this feature failed for two reasons and only one was ever written down. `assertCallbackUrlSafe` (`lib/nostr/amber-callback-url.ts`) is that mistake turned into an assertion, pinned by `npm run check:amber`.

**The terminator is a FRAGMENT, and that is forced rather than preferred.** `…/amber-callback#r=<32 hex>;event=` survives byte-for-byte; the result comes back appended and percent-encoded (Amber uses Android's `Uri.encode`, so it can neither terminate the fragment nor forge a separator). The server sees a bare `GET /amber-callback` — no query, no fragment. So correctness and privacy point the same way, which is worth stating because the privacy half is not decorative: a `nip04_decrypt` result is the user's PLAINTEXT, and `Referrer-Policy: strict-origin-when-cross-origin` sends the full URL as `Referer` on same-origin requests, so a query-borne result would reach our own server twice over and sit in Vercel's access log.

**The callback lands in a DIFFERENT TAB.** Brave opens Amber's `ACTION_VIEW` in a new tab rather than reusing the one that dispatched — tab count went 15 to 16. That is why `bmb:amber_pending` and `bmb:amber_result` are **localStorage**: the first version used sessionStorage, which is per-tab, so the pending record was never there and every sign-in fell back to a manual paste. The tab lifetime was what made it safe to park a result at all, so the rule replacing it is enforced in `lib/storage.ts` rather than remembered: **neither key may ever hold a secret**, and `AMBER_PERSISTABLE_TYPES` refuses to write anything but a `get_public_key` result.

**From a home-screen app it lands in a browser tab EVERY time, and the window that asked must be the one that finishes.** Measured 2026-09-03 on boostmebuddy.com installed from Brave (the first sign-in the `intent:` form made possible): Amber approved, a new Brave tab opened on `/amber-callback`, navigated into the site and signed in there, and the installed window stayed on "Approve in Amber…". Android resolves an https `ACTION_VIEW` to the default browser; a Brave-installed PWA is not an app-link target, so nothing on this side can route the callback into the standalone window. Two halves fix it. The dispatcher records `standalone: isStandaloneDisplay()` on the pending record, subscribes to the `storage` event (`storage.amberResult.subscribe`, fired in every OTHER same-origin window when the callback tab writes `bmb:amber_result`) and re-checks the parked result on every return signal it already listens for — the re-check matters because a backgrounded window can be frozen while the event fires. And `/amber-callback`, seeing `standalone`, parks the answer, tries `window.close()`, and stays put with "switch back to the app" and a fallback button, instead of `location.replace`-ing that tab into a second copy of the site. The parked result stays single-use: whichever window takes it first signs in, and the other starts signed out, which is the honest state.

**Only `get_public_key` uses the callback path** (`RESUMABLE_TYPES` in `amber.ts`). A callback costs a page reload, and that request is the only one in this app with no page state attached to it. `sign_event` must never join it: `publishBoostNote` signs AFTER the sats have moved, and a reload destroys the per-leg results that are the user's only record of who was paid — and it is unmatchable on resume anyway, since `created_at` moves and a re-asked request is a different one. The decrypts ARE deterministic and are the obvious next step, but they must clear `AMBER_PERSISTABLE_TYPES` first, which is a separate, security-shaped decision.

**Two clocks, deliberately different.** `AMBER_TIMEOUT_MS` (60 s) is how long the in-memory promise waits; `AMBER_PENDING_TTL_MS` (5 min, in the import-free leaf so both sides share one window) is how long the record stays matchable. A failed callback request KEEPS its record: the promise giving up is not the same event as the request becoming unmatchable, and clearing it would send the user back to Amber for something they already approved.

**Still not covered, and none of it is hypothetical:**

- **Amber closes itself in the same moment as it opens the callback, and the browser's start can die with it.** Amber starts the browser in its own task and then removes that task (`finishAndRemoveTask`, in every release read). In the emulator of 2026-12-28 (Chrome 133) the log showed the start each time, and 23 ms later the close: the callback tab opened on the first try with 7.1.1, on the second with 7.2.0, and in none of 18 tries with 7.3.0. The link of 2026-09-03 did the same there, so it is not the request. Not seen on a phone, where the sign-in worked on 6.5.2, and not tried on a phone with 7.3.0. A report of "I approved, and nothing came back" at sign-in is a reason to look here; the main button (NIP-46) needs no callback.

- **Only sign-in uses the callback; everything else still returns by clipboard — and that is fine when the user is WAITING for it.** Measured 2026-08-21 in the installed TWA: "Restore from Nostr" is a `nip44_decrypt`, it came back on the clipboard path, and the wallet restored. So the clipboard path is not broken in a Trusted Web Activity, which an earlier reading of this file implied.

  The distinction that actually matters is **who asked**. NIP-55 without a `callbackUrl` makes returning the user's job, and a user who pressed a button comes back and taps, which is what fires `invokeAmber`'s gesture listener. A request they did not initiate has nobody to come back — which is why the cold-start decrypt landed them on the launcher, and why favorites and mutes, which debounce-publish a `sign_event` nobody asked for, are the ones still at risk. Do not "fix" the clipboard path for user-initiated requests; it works.
- **A rejection sends nothing back.** Measured: rejecting in Amber produced zero `ACTION_VIEW` intents and zero requests, five times over. The user is left in Amber with no signal to the page, which is why the callback page and the pending record both need an expiry state rather than only a promise timeout.
- **The NWC backup hit that same `?` bug STRUCTURALLY, not occasionally, and every attempt from an Android device failed — fixed 2026-08-22 by `lib/nostr/amber-safe-text.ts`.** `publishEncryptedNwc` handed `JSON.stringify({ uri })` to `nip44.encrypt`, and on Amber that plaintext travels inside the `nostrsigner:` URI. NIP-47 writes a connection string as `nostr+walletconnect://<pubkey>?relay=…&secret=…`, so the payload truncated at `?relay=` and Amber answered *"Invalid request. Amber received a malformed nostrsigner request."* — before showing any prompt. From the page it is 60 s of nothing and then "Amber did not respond", which is the same sentence a missing Amber produces.

  **The asymmetry in the report is the diagnostic, and it is worth carrying:** on the same device, in the same session, "Restore from Nostr" worked. A decrypt's payload is a NIP-44 ciphertext and standard base64 has no `?`; a backup's payload is a connection string and always has one. So "restore works, backup doesn't" is not a relay problem or a permissions problem — it is a payload-content problem, every time.

  The fix does not strip the character; it removes the whole class. `encodeAmberSafe` writes `bmb1.<base64url>`, whose every character is one `encodeURIComponent` leaves alone, so the encoded text is a **fixed point of percent-encoding** and no decode pass by anyone — ours, the browser's, Amber's — can produce a delimiter from it. `payloadSurvivesAmber` is the matching predicate, and it is deliberately a predicate rather than an assertion: `publishBoostNote` signs after the sats have moved, so refusing to dispatch would convert an Amber limitation into a boost the user paid for and cannot post. It steers `invokeAmber`'s timeout MESSAGE instead, which is the one place a user can act on it. `fetchEncryptedNwc` reads both formats; dropping the legacy branch orphans every backup written before this. Pinned by `npm run check:ambersafe`.

  **The encrypt step still SUCCEEDED on the truncated text, which is why a checked box proves nothing.** Amber splits the decoded URI on `?` and then on `&`, so `type=nip44_encrypt` and `pubkey=` — both of which sit after an `&` — still parse. Only the payload loses its tail. `sign_event` fails outright at that point because a truncated event is not parseable JSON; `nip44_encrypt` has no JSON to parse, so Amber prompts, encrypts a prefix like `{"uri":"nostr+walletconnect://<pubkey>`, and the publish that follows succeeds. The card then reads "backed up" against a blob no device can use, and the user meets it weeks later on a new phone. `fetchEncryptedNwcDetailed` reports that third state (`unreadable`) rather than folding it into "no backup found", and the card's **↻ Back up again** is the repair — a blind overwrite, because kind:30078 is replaceable and reading first would cost a third Amber approval to reach the same publish.

  **A second, unrelated way the checkbox lies, still open:** `doLoadProfile`'s same-tab fast path restores the NWC URI from `storage.nwcSessionUri` and then sets `bmb:nwc_backup:<npub>`, though that stash is sessionStorage and never went near a relay. Removing the set is NOT the fix — `disconnect` reads the same flag to decide whether a tombstone is owed, so under-setting it leaves a real credential live on relays after an explicit disconnect. The flag conflates "a backup exists" with "we owe a tombstone", and separating them needs a second key.

  Two things this same commit fixed because they were hiding behind it: `publishEncryptedNwc` and `deleteEncryptedNwc` had **no `assertPublished`**, so a publish that reached zero relays still set `bmb:nwc_backup:<npub>` and the card said "backed up"; and a backup on Amber costs **two** round trips (`nip44_encrypt`, then `sign_event`), which the toggle now says out loud — unannounced, the second prompt reads as the first one repeating, which is the failure people give up on rather than report.
- **The clipboard still holds the PREVIOUS answer when the next request's first tap reads it, so the read refuses a stale one (`clipboardAnswerIsStale`) and `signEvent` refuses a different event (`signedEventMatchesTemplate`) — NIP-55 fallback path only.** Found by code review 2026-11-19, not by a user report. nip04/nip44 answers have no shape, so `looksLikeAmberResult` accepted anything: a decrypt copies a Spark seed, and the next `nip44_encrypt` could resolve with that same plaintext, publishing the seed in the clear as kind:30078. A repeated `sign_event` could resolve with the earlier signed note, which passes `verifyEvent` and the pubkey check, so the new note never went out and nothing errored. `lastAccepted` keeps fingerprints of the answer and of the request, never the text. **A repeat of the SAME request (same type, peer and payload) may take the same answer** (`repeatOfLast`, never for `get_public_key`): the same ciphertext decrypted twice answers identically by construction, and the manual paste is in the sign-in modal ONLY, so refusing it left every later request to time out after 60 s. That is the ordinary CREATE NEW → cancel → RESTORE flow, because CREATE NEW decrypts the backup to warn before overwriting it. **The in-memory check forgets on a reload, so an ENCRYPT answer is also shape-checked (`couldBeCiphertext`)**: a NIP-44 payload is base64 of at least 132 characters and a NIP-04 one carries `?iv=`, so a seed (spaces), a JSON plaintext or an NWC string can never resolve an encrypt. Not device-tested: it needs Amber on Android over NIP-55.
- **A DECRYPT answer is wiped from the clipboard once it is read (`wipeClipboardAnswer`, security review 2026-12-15, M3).** "Restore from Nostr" decrypts an NWC connection string or a Spark seed, and the clipboard used to keep it for the next app to read. After an accepted `nip44_decrypt`/`nip04_decrypt` the page writes `' '` over it — **only while the clipboard still holds THAT answer**: Amber writes the next request's answer to the same clipboard, and a blind write landing after it would strand that request. Best effort: a keyboard's clipboard HISTORY keeps its own copy, so the restored-wallet notice tells an Amber user to clear it. Not measured on a phone.
- **A literal `?` anywhere in the event JSON breaks `sign_event` outright in Amber up to 6.6.9, on BOTH the clipboard path and the callback path — and it broke EVERY boost note, not the occasional one. Closed 2026-09-03 by `escapeJsonForAmber`.** Same split-on-`?` cause as the callback truncation: `"does this work. yes"` signs, `"does this work? yes"` returns *"Invalid request. Amber received a malformed nostrsigner request."* `&` is fine (`"Mutton & Mead - track 3"` prompts normally). **Confirmed still present on 6.5.2**, against a force-stopped Amber, so it is not a stale-queue artifact.

  This file used to call it an upstream bug that only hit typed text. That reading missed the two URLs `formatContent` writes into every note — `…/?podcast=<guid>` and `…/api/og/boost.png?art=…` — so on Android every self-signed boost note came back "Invalid request" on Amber's own screen, and a report of exactly that screenshot is what found it. **The fix is JSON's own escape, not `encodeAmberSafe`.** Amber's parser is `decoded.split("?").first()` and THEN `AmberEvent.fromJson(localData)` (IntentUtils.kt), so writing every `?` as `\u003f` gives the splitter nothing and the JSON parser the same string; the event Amber signs is byte-identical to the one it would have signed. `encodeAmberSafe` is the wrong tool for anything another app reads: a `bmb1.` prefix inside a kind:1 is a note no client can render. `AmberSigner.signEvent` applies it to every template; `publishMuteList` and `publishSettings` apply it to their JSON plaintexts, and `encodePrivateFavorites` already wrote the same escape by hand. Pinned by `npm run check:ambersafe`'s `escape*` vectors. Amber's `compressionType=gzip` is not an alternative — it compresses the RESPONSE only.

  What remains: a non-JSON plaintext handed to an encrypt (`encodeAmberSafe` is the answer there), and the fact that from the page the failure **still surfaces as "Amber didn't come back"** — indistinguishable from the bug this section describes fixing. Do not read a report of that symptom as evidence about the callback code.
- **The TWA case is measured now, and the old note here had it backwards.** It said the callback would resolve to the app, "a different storage partition, so no pending record matches". Both halves are wrong. Measured 2026-09-03, Pixel 6, `com.boostmebitch` installed with `www.boostmebitch.com` reported `verified` by `pm get-app-links`: an https `ACTION_VIEW` on `/amber-callback` resolved to `CustomTabActivity` — into the app — and that window reported `matchMedia('(display-mode: standalone)').matches === true` with `document.referrer` = `android-app://com.boostmebitch/`. Chrome hands a verified TWA **the same profile as the site**, which is the premise of the assetlinks rule in CLAUDE.md, so the pending record matches perfectly. The real hazard is the opposite one: the callback **replaces the very window that asked**, so a rule keyed on `standalone` alone parks an answer and waits for a second window that does not exist, while telling a user already inside the app to switch to it.

  **So the decision needs two bits, not one, and `storage.amberTab` is the second.** `standalone` (on the pending record, localStorage, readable by every window of the origin) says *the asker was an installed app*. `amberTab` (sessionStorage, so present only in the tab that wrote it, and it survives a same-origin navigation within that tab) says *this document is the asker*. Park and stay put only when `standalone && !replacedTheAsker`; otherwise navigate back, which is what already worked. The three shapes, all confirmed on one device:

  | Window that asked | Where the callback lands | `standalone` | `amberTab` matches | What happens |
  | --- | --- | --- | --- | --- |
  | Ordinary browser tab | a NEW browser tab | false | no | callback tab navigates back; `<NostrAuth>`'s mount read consumes the answer |
  | Installed home-screen app | a separate browser tab | true | no | callback tab parks and says "switch back"; the app window hears the `storage` event |
  | TWA | the SAME window, replacing it | true | **yes** | callback navigates back in place — the pre-existing path, which works |

  The installed-PWA split is not hypothetical either: on the same device, the Boost Me Buddy home-screen window reported `standalone: true` while a `/amber-callback` tab beside it reported `browser: true`.

- **The cross-window handoff is only as good as the write, so `amberResult.set` returns `safeSet`'s answer.** On a full or blocked store `safeSet` falls back to `memoryMirror`, which no other window can read and which fires no `storage` event. Returning a bare `true` there made `/amber-callback` say "Signed in — switch back to the app" while the window that asked waited out its 60 s and reported "Amber did not respond". The callback page already has the honest screen (`if (!parked)`), which keeps the raw value on screen for a manual paste; it just was not reachable.

- **Only a standalone window subscribes to the parked result.** `storage.amberResult.subscribe` used to arm for every callback request. In an ordinary browser tab that races the callback tab's own navigation for a single-use record, and the winner depends on whether Android had frozen the requesting tab — observed going both ways on one device. Nothing user-visible rides on it today, because sign-in state is localStorage and every tab of the origin reads it back, so the losing tab still renders as signed in. It is removed because it is free to remove and stops being harmless the day a second type joins `AMBER_PERSISTABLE_TYPES`.

- **Amber renders the app name from the `nostrconnect://` URI, and `URLSearchParams` writes a space as `+`.** `createNostrConnectURI` builds the query with `URLSearchParams`; Amber percent-decodes and leaves `+` alone. So `BRAND.displayName` reached Amber's approval screen as **"Boost+Me+Bitch"** — seen on a Pixel 6 running Amber 6.5.2, and reproduced against the pinned library (`name=Boost+Me+Bitch` on the wire). That screen is where someone decides whether to trust this app, so `startNostrConnect` passes `BRAND.wireName`, the brand's no-spaces form already used for the boostagram `app_name` and the note `client` tag. Any new field put in that URI inherits the same encoder.

- **The nostrconnect retry listener must yield to a NIP-55 request in flight, and only the newest attempt may report.** The visibility listener stays attached while `amberNcErr` is set, which is wanted — a relay ack can land on a subscription Android suspended. But the documented next move after a failure is the "Amber without a relay" button in the same box, and returning from *that* trip is a `visibilitychange` too: restarting nostrconnect on it disabled the fallback button under the user's own in-flight request. It now bails on `amberBusy`. Separately, `startNostrConnect` memoizes the URI and client key but builds a **fresh `ready`** on every call, so a retry runs alongside the first attempt rather than replacing it — two acks would call `finalizeBunkerLogin` twice, and the older attempt's 120 s timeout would write "Connection dropped" over a session that is still coming up. `amberNcAttempt` is a monotonic ref; a superseded attempt returns without touching state.

### `lib/nostr/signer.ts` — the swap point

One polyfill active at a time. `captureOriginal()` snapshots the underlying NIP-07 extension on first activation so deactivation restores it. `bmb:signer` holds `'amber' | 'bunker' | 'local' | absent` so the page-load fast path knows what to restore. Capability accessors live here: `getNip04()`/`getNip44()` (API or null), `requireNip44()` (throws). Use them instead of inlining `typeof window !== 'undefined' && window.nostr?.nipXX`.

**`signer.ts` publishes `localInstance.nostrApi`, never the `LocalSigner` instance.** `private sk` is a TypeScript annotation with no runtime effect, so assigning the instance exposes the raw secret key as **`window.nostr.sk`** to any script on the origin (Google's GIS script among them — we inject it and never remove it): any script that merely reads `window.nostr` would hold the identity *and* its derived Lightning wallet, permanently, without knowing anything about this app. **That narrows who gets the key for free; it is not what keeps the key safe** — a script written against this app can decrypt the stored key itself ("Key at rest" below). The bunker signer publishes a separate `nostrApi` for the same reason. Don't add a key-export method to `LocalSigner`; the one that existed had zero call sites and was deleted.

**That rule is about ambient reach, and the distinction is now load-bearing.** What makes `window.nostr.sk` a disaster is that *no one asked* — any script on the origin reads it, silently, forever. A user deliberately looking at their own key is a different act, and the app needs it: an identity the user cannot leave with is not theirs, and a `'local'` sign-out wipes both the ciphertext and the wrap key, so without an export the only copy lives behind a PIN. `<ExportKeySection>` (`components/nostr-auth/export-key.tsx`) reads through `getKey()` — already the sanctioned in-app path, used by `provision-spark.ts:44` — into component state, on an explicit click, cleared on unmount, gated on `storage.signer.get() === 'local'` (Amber and bunker sign remotely; a NIP-07 extension owns its own key, so there is nothing here to export).

So the boundary to hold when editing: **no signer instance on a global, no module-level accessor, no key reachable without a person having asked for it.** One reveal in one component is the whole exception. If you find yourself adding a second caller of `getKey()` that isn't user-initiated, that's the rule reasserting itself.

**`decryptWithTimeout(pubkey, ciphertext)` also lives here, and every background decrypt goes through it.** NIP-44 decrypt calls are handed to the user's signer — extension, Amber, or bunker — and on iOS the extension's background service worker can be killed *between* the relay query and the decrypt call, leaving the promise pending forever. There is no rejection and no timeout of its own: the restore simply never finishes, and a spinner that never resolves is indistinguishable from a slow relay. So every such call is capped (10 s) and rejects instead of hanging.

It sits in `signer.ts` because this module owns `requireNip44` — but it is shared rather than per-caller because it had been copied verbatim, same body and same constant, into `lib/nostr/wallet-backup.ts` and `lib/nostr/settings-backup.ts`. Those are the two encrypted-to-self restore paths, which is precisely where a hang is invisible: both run in the background during `loadProfile`, neither has a screen in front of it. Both already imported from this module, so sharing it added no import edge. **A new encrypted-to-self backup uses this rather than awaiting `requireNip44().decrypt` directly.**

**Its read-side relay set is `backupReadRelays` (`lib/nostr/relays.ts`), also shared, also formerly duplicated** — see [`nostr.md`](nostr.md) for why the union of publish relays and `DEFAULT_RELAYS` is the right set and what a narrowed one silently reports.

### Google onboarding — a key for users who have none

Ported from **Wisp** (github.com/barrydeen/wisp, `v1.1.0`). The central insight, because the obvious version is wrong: **Google is not an identity provider here — it's a zero-knowledge blob store.** The key is generated locally at random (`generateSecretKey()`); nothing derives from the Google account. Wisp shipped deterministic `sub`-derived nsecs once and reverted.

> **NEVER DERIVE THE NSEC FROM `sub` + PIN, AND KNOW THE ARGUMENT THAT WILL BRING IT BACK.** It arrives as a feature request, not as a crypto proposal: *"two deploys have their own Google projects, so let both derive the same key and the same wallet comes up on either site."* It does solve that — `appDataFolder` is per Cloud project, so a derived key is the one construction needing no shared storage at all. **It also destroys the identity outright.** The npub is PUBLIC — it is on every note the user signs — so an attacker enumerates the 10⁶ (or 10⁸) PINs, derives each candidate key, and compares pubkeys. One pass, no blob required, and the Argon2id cost buys nothing here because the attacker has an oracle: the answer is on the relays. The PIN stops being a secret protecting a stolen blob and becomes the ENTIRE key. And `sub` is not a secret either — every app the user signs into with Google receives the same value.
>
> The random key plus an encrypted blob is what makes the PIN merely the second of two layers; `backup-crypto.ts` names both, and app-private Drive storage is the first. Any scheme that removes the blob, or moves it somewhere a stranger can fetch (a relay at a `sub`-derived address, our own server), gives up that first layer and leaves a 6-digit secret alone in front of the identity. **The shared-wallet goal is answered in [`ops.md`](ops.md) — one Cloud project with a brand-neutral app name — and that answer costs a console field instead of the security model.**

**Not offered inside the iOS app — `isGoogleAuthConfigured()` answers false there (`isNativeIos()`, `lib/native/platform.ts`), and every Google surface already reads it.** Google refuses OAuth in an app's embedded web view (`disallowed_useragent`), and the GIS consent popup has no window to open in the Capacitor shell, so the button could only fail; the owner asked for it gone on 2026-11-20. The predicate now depends on `window.Capacitor`, which the server cannot see, so **`<AuthControl>` reads it after mount** (`mounted && …`) — it used to read it in render, safe only while it was a build-time constant. Not measured in the app: hidden on Google's documented policy. `npm run e2e:iosapp` steps 6–7 pin the header menu, the sign-in window, Google's script never being fetched, and no hydration error.

### Paste your nsec (iOS app only)

**The iOS app's sign-in window has a "Paste your nsec" row; a browser does not** (`nativeIos` in `sign-in-modal.tsx`, from `isNativeIos()`). With Google off in the app, every other way in was a remote signer, and each NIP-46 signature is a relay round trip to Clave and back; a local key signs at once. The owner asked for it on 2026-11-20, for burner keys first. **Browsers do not get it on purpose**: they have NIP-07 extensions and Amber, and a local key in a browser derives a Spark wallet and publishes its seed backup unasked (`deriveSparkFromLocalKey`), which `sparkAvailable()` stops only in the app. **The view and the Google panel each say that a signer app is safer for a larger balance** (#877; the nsec view names Clave, the only one the app offers; the Google panel names Sidecar, Clave and Amber): encryption at rest stops a storage scrape (no plain copy to pick up), not a script running here, a dumped profile or a device backup ("Key at rest"). Each name is a `<SignerLink>`, as in the method rows.

- **`loginWithNsec` (`lib/nostr/auth.ts`) is `loginWithLocalKey(nsecToHex(input))`** — the same store as the Google path: a non-extractable CryptoKey wraps the key in IndexedDB, and `startLocalRestore` brings it back on load. Nothing on this path touches the network.
- **`nsecToHex` takes `nsec1…` only.** A 64-character hex string is as often a PUBLIC key, and signing in as a key nobody holds is a silent dead end; an `npub1…` and an `ncryptsec1…` each get a message that says what to paste instead.
- **Its errors never quote the input.** `nip19.decode` puts the string it failed on into its own error message, so a one-character typo would print most of a real key on screen; `nsecToHex` replaces that error, never passes it on.
- **The field is `type="password"`** with autocorrect, capitalization and spell check off, so the keyboard neither shows nor learns the key, and the key leaves component state when the screen does (`goto`).
- **Signing out erases the key, so the warning names the way back in.** `useSignOut` and the storage-restricted banner in `account-menu.tsx` say "paste the same nsec" inside the app and "Google account and PIN" in a browser. That reads the platform, not where the key came from — inside the app the only local key is a pasted one.
- **The key is in the app's web storage, not the iPhone Keychain.** The iOS plan (`docs/ios.md` on #629's `ios-capacitor-shell` branch) moves it and the NWC connection string into the Keychain before the App Store.

`npm run e2e:iosapp` steps 8–10 pin no row in a browser; in the app, an npub and a typo refused on screen without echoing the input, a burner signing in and signing locally (under 1 s), no Spark, still signed in after a reload, **no request and no WebSocket frame carrying the nsec or its hex**, the sign-out warning, and signed out after a reload.

Construction (`lib/nostr/backup-crypto.ts`, mirroring Wisp's `BackupCrypto.kt`):

```
salt = HMAC-SHA256(key = "bmb-google-backup", msg = google `sub`)
key  = Argon2id(pin, salt, m=32MiB, t=3, p=1)         → 32 bytes  (~0.6s laptop)
blob = NIP-44 v2 over the hex nsec, with that key substituted for the
       usual ECDH conversation key
```

The Google `sub` is **salt, not a secret** — it makes the salt per-account without us storing one. **The PIN (6–8 digits) is the only secret**, so **raising `PIN_MIN_LENGTH` buys 10× per digit, more than any parameter change**. Use `argon2idAsync`, not the sync variant, or the KDF freezes the tab. Losing the PIN loses the account with no reset path — the setup screen must say so. (The first version used PBKDF2-SHA256/600k with a 4-digit floor and a comment claiming "weeks of compute per blob"; PBKDF2 is trivially GPU-parallel, so that was ~1 second of one consumer card. Argon2id is memory-hard, which is the part that hurts GPUs.)

**`lib/nostr/google-auth.ts`** — GIS token client for `openid` + `drive.appdata`, then `sub` from the userinfo endpoint.

- **Deliberately not One Tap.** `google.accounts.id.prompt()` can be silently suppressed (FedCM opt-out, prior dismissal, no Google session) and its callback then never fires, hanging the flow on a spinner with no error. The token client always presents UI.
- **The consent popup is started by `startGoogleSignIn()` inside the click handler, and by nothing else.** `<GoogleAuthPanel>` used to request it from its mount effect, on the premise that the effect still ran under the opening click's transient activation. It does not — React schedules effects in a later task — so on iOS Safari, the home-screen PWA included, the FIRST attempt was blocked every time and the panel opened on *"Your browser blocked the Google sign-in popup."* Retry then worked, which is what made it look like a flake rather than a certainty: Retry is a real click and GIS is loaded by then. The click parks the request in a module slot; `signInWithGoogle()` consumes it (taking it before anything can throw, so a failed attempt leaves no stale promise) and falls back to its own request when the slot is empty. **A new Google entry point calls `startGoogleSignIn()` as the first statement of its handler** — an `await`, a `setState` flush or an effect between the tap and the request is the whole bug.
- **Nothing may await the script and THEN ask for the popup — that await is the network, and the request lands with no activation left.** This is the same fault as the mount effect, one layer down, and it survived the first fix: `tapBegin` called `startGoogleSignIn()` and, when the script wasn't ready, *fell through* to `begin()` → `signInWithGoogle()` → `await loadGis()` → blocked. So a cold start still spent exactly one refused attempt before Retry worked — the original symptom, from a different line. The panel now holds on a **`preparing`** stage until `whenGisReady()` resolves and only then renders the tap, and `tapBegin` re-arms instead of falling through. **The button does not exist until a tap can succeed**, which is the invariant; `signInWithGoogle()`'s own `await loadGis()` path stays as a library fallback and is unreachable from the panel.
- **`preloadGis()` runs one gesture EARLIER than the tap it protects** — when the account menu opens, again when the sign-in modal opens — and `app/layout.tsx` carries a `preconnect` to `accounts.google.com`. The script stays lazy on purpose: a signed-out visitor who never taps Sign in should not pay for a third-party fetch. But that leaves only the menu-reading time to load it, and the TCP+TLS handshake is the slow half on a cold mobile connection, so the preconnect is what makes the fetch land inside that window. It sends no request and carries no cookie.
- **`popup_failed_to_open` covers two faults and the copy must not merge them.** A request with no gesture behind it is OURS, and telling that user to allow popups sends them into Settings after a setting that is not the problem. `gisErrorMessage` takes `clickStarted` so the blocked-after-a-real-tap case says so — which also makes a screenshot diagnostic.
- **`refreshAccessToken()` is silent-first (`prompt: ''`)** — it runs mid-flow after a Drive 401 with no activation left, where a popup would be blocked. On failure it throws `GoogleReauthRequiredError`, pointing at the panel's Retry (a real click).
- **`gisErrorMessage` maps `error_callback` by `type`, and `popup_closed` is THREE faults, not one.** The user closed the window; Google refused the origin (chooser, error page, closed window); or the popup died on a network fault mid-flow. GIS reports all three as `popup_closed`, so the copy may not name any of them — it said "cancelled", which told someone whose sign-in broke on its own that they had backed out of it. It now says what to DO and what an error page MEANS. `popup_failed_to_open` is still a separate type and still must not be merged with it. **The discriminator is not in the type but in the SHAPE: a refused origin fails every time, on every device, so an intermittent failure is the transport.** `logGisError` writes the origin and client id to the console because one repo builds two deploys and nothing on screen says which client a build used.

**`lib/nostr/drive-backup.ts`** — blobs live in Drive **`appDataFolder`** (app-private, invisible in the user's Drive UI) as `bmb_bk_<uuid>.bin`. **"App" there means the Google Cloud PROJECT, so changing a deploy's `NEXT_PUBLIC_GOOGLE_CLIENT_ID` to a client in a different project hands it an EMPTY appdata and orphans every existing backup** — silently, and straight into `setupPin`'s new-account path. The cost and the ordering are in [`ops.md`](ops.md).

- **Fresh UUID per upload, never an overwrite** — a create can't lose a race the way a read-modify-write can, and restore tries every file anyway.
- **No identifying metadata** — the npub exists only inside the ciphertext, so Google can't link a Google account to a Nostr identity.
- **A 401 throws `DriveAuthExpiredError`** so the caller re-requests a token. An expired token must never read as "no backups" — that walks a returning user into creating a second identity and orphaning their real one.
- **`listBackups` paginates.** `nextPageToken` must be named in the `fields` mask or every response looks like the last page. `orderBy: createdTime desc` + 10-page cap, so a truncated walk drops the least-wanted blobs rather than an arbitrary slice.
- **No delete path, deliberately** — `decryptNsec` fails identically for "different PIN" and "PIN the user forgot", so any prune risks destroying a recoverable identity.

**Restore** downloads every blob and tries the PIN against each; a failure isn't an error, just a blob belonging to a different PIN (shared Google account). Successes dedupe by npub into a picker.

**The orphan rule (`google-auth-panel.tsx`).** `setupPin` is reachable **only** from `files.length === 0`, or an explicit click while every listed blob downloaded. Files-listed-but-none-downloaded is a **hard-stop error**, not "new user" — falling through there is how a returning user mints a second identity.

- On *partial* failure (`missed > 0`) the create path becomes "Retry downloads", and a zero-match PIN can't claim "Incorrect PIN" (the matching blob may be one that failed).
- Every Drive call goes through **`withDrive`** — refreshes once on a 401, and **single-flight**, or parallel downloads all 401ing would each ask GIS for a token and open N popups.
- `createAccount` tracks an `uploaded` flag: upload-succeeded-then-sign-in-failed leaves a real account in Drive, so that error points at Retry-then-enter-your-PIN rather than letting the user create a second key.

**`drive.appdata` is NON-sensitive**, so `openid` + `drive.appdata` needs only brand verification — no demo video, no CASA assessment. (Earlier notes and PR #141 called it sensitive; that was wrong and inflated the launch cost.) The unverified-app screen and 100-user cap come from the consent screen being in Testing, not the scope. `NEXT_PUBLIC_GOOGLE_CLIENT_ID` absent ⇒ the entry point doesn't render. **Console state lives in [`ops.md`](ops.md) — don't duplicate it here.**

**Key at rest (`lib/nostr/local-key-store.ts`).** Wisp gets Android Keystore; the browser has no equivalent, and plaintext `localStorage` would mean anything reading storage walks away with the identity forever. Instead: an **AES-GCM `CryptoKey` with `extractable: false`**, persisted in IndexedDB (structured clone stores the handle; `localStorage` holds strings only), with the nsec encrypted under it and `{ iv, ct }` in the same store. **There is no `bmb:*` key for the nsec, by design.** Since 2026-12-15 the store also seals the NWC string and the NIP-46 client keys under the same key (docs/storage.md), so **`clearKey()` deletes the wrap key only when no other record remains** — a connection made while signed out must survive the sign-out of a local key.

Be precise about what that buys: `extractable: false` is enforced by **WebCrypto, not on disk** — structured-cloning a `CryptoKey` into IndexedDB serializes the raw AES bytes into the record, so an attacker holding the profile directory decrypts offline. What it stops is a storage scrape (no plaintext in `localStorage`) and a call to `exportKey()` or `wrapKey()` on the handle — MDN: the property "indicates whether or not the key may be extracted using SubtleCrypto.exportKey() or SubtleCrypto.wrapKey()", and says nothing about use. **It does NOT stop a script running on this origin** (an XSS, or a browser extension with page access): that script can open `bmb-keys`, read the handle and `{ iv, ct }`, call `crypto.subtle.decrypt` with the handle, and keep the nsec — and with it the derived Spark wallet (`lib/v4v/spark-derive.ts`) and every backup the key can decrypt. That is walking off with the key, not only using it while the tab is open. No change to the wrap key's usages can close it, because any key the app can decrypt with, injected script can decrypt with too; only a secret the user types each session (NIP-49 style) would. `e2e:keyatrest` measures it on the store the real sign-in writes (`exportKey` and `wrapKey` refused, `decrypt` with the stored handle returns the nsec); [`feeds.md`](feeds.md) says the same of the guest playlist key, and `e2e:guestplaylist` measures it there. **So a person who holds a real balance should not keep the key here**: a NIP-07 extension (Sidecar on desktop) or a NIP-46 bunker (Clave on iOS, Amber on Android) keeps the key off this origin, and a script on it can then only ask the signer, which the person sees. The defence for the local key is keeping script off the origin (a `script-src` CSP). Private-mode fallback is memory-only for the session (`isKeyEphemeral()`) — **never silently downgrade to a persistent plaintext copy**. `clearKey()` drops the wrap key too, not just the ciphertext.

**`isKeyEphemeral()` is surfaced in two places** — the panel's `ephemeral` stage and a soft-hint banner in `<AccountMenu>` (`EphemeralSignInBanner`; a hint, not a modal; it also speaks for any signer whose sign-in did not reach a full `localStorage`, `storage.npub.isEphemeral()`). Both live **within the session that created the key**, since `memoryOnlyKey` is module state. That's not a gap to plug: in a storage-restricted browser the reload signs the user out anyway, so there's no session left to warn about — don't wire up a subscription to "fix" it. Neither warning is fatal; the Drive blob still exists, so Google + PIN gets the user back.

**Sign-out asks "Still saving" first when a save is on its way** (`useSavingCheck`, `components/nostr-auth/saving-dialog.tsx`; with nothing pending it asks nothing) → [`docs/nostr.md`](docs/nostr.md) ("A sign-out while a save is on its way asks first"). **After that, sign-out is confirmed for `'local'` only** (`confirm` in `signout()` — `useSignOut`, `components/nostr-auth/use-sign-out.tsx`, the one body both account menus call — the repo's pattern for irreversible actions). It's the one signer kind where signing out *destroys* something: `clearLocalSigner()` wipes ciphertext **and** wrap key, and the only way back is the same Google account plus the PIN. The gate reads `storage.signer.get()` before `storage.signer.clear()`.

**A `script-src` CSP keeps script off the origin** (`middleware.ts`, #877): a nonce per request and `'strict-dynamic'`, so injected markup (an inline handler, a `javascript:` URL, a parser-inserted `<script>`) does not run, and `eval()` is refused. That is the defence for the key at rest, since any script that does run here can decrypt it. `connect-src` stays open (relays, feed hosts and LNURL servers are arbitrary by design), so it stops script from running, not script that runs from sending data out. Reasoning and what it does not cover: `docs/security.md`, "Response headers and CSP"; measured by `e2e:csp`.

### Spark provisioning from a local key

**A local-signer account skips the slow half of the Spark restore.** `deriveSparkFromLocalKey` (`components/nostr-auth/provision-spark.ts`) runs *before* `fetchEncryptedMnemonic` in `doLoadProfile` — we hold the key, so the seed derives in microseconds instead of after an 8 s-capped relay query plus a decrypt. Returns null for every other signer kind.

**It also sits above `doLoadProfile`'s `await Promise.all([profilePromise, relayListPromise])`, not below.** The derive touches no network: it needs the IndexedDB key plus `npub`/`pubkey`, which are identical on the bare `id` and the `enriched` identity (enriching only adds `profile` and `writeRelays`), so below the `Promise.all` the fast path was gated on a 4 s round trip it had no dependency on. Three knock-ons:

- `!hasSpark()` is captured **once** into `shouldRestoreSpark` — after a successful derive `hasSpark()` flips true, so re-evaluating below would skip the backup check that exists to notice a user's own pasted seed.
- The promise re-checks `storage.npub.get()` before initializing: a failed signer restore runs `sparkDisconnect()`, and a wallet landing after it would outlive its session. `sparkInitFromMnemonic` asks the same itself since 2026-12-31 ([`wallets.md`](wallets.md), "The Spark wallet closes at once").
- Because the derive sits above the `bmb:npub` guard, **Spark can come up for a session whose profile/settings hydration bailed** — that combination is a debugging signal, not a coincidence.

The backup stays authoritative: the relay read continues and **re-inits only when the stored mnemonic differs from the derived one** (the pasted-own-seed case). Mirrors Wisp, where the derived wallet is the *default*, reachable from the nsec alone with no relay backup.

**And when that read comes back empty, it publishes.** Being derivable from the nsec is what let a missing kind:30078 go unnoticed indefinitely — the wallet works either way, so nothing surfaces it, while the seed stays reachable only through a derivation label no other client implements. The backfill reads via `fetchEncryptedMnemonicDetailed` and requires a **trustworthy** absence plus three more guards before writing to a replaceable coordinate; the reasoning lives in [`wallets.md`](wallets.md) because the fund-loss shape is a wallet concern. What belongs here: it fires for local signers only (`derived` is null otherwise), so Amber, bunker and NIP-07 are untouched.

**A new account gets a Spark wallet for free.** `sparkMnemonicFromKey(skHex)` derives a 12-word BIP-39 phrase from `HMAC-SHA256("bmb-spark-wallet", sk)`. **Treat that label as v1 and never edit it in place — changing it silently moves every user to a different, empty wallet.** Deterministic, so the wallet survives losing the kind:30078 backup; the HMAC domain-separates it so the wallet seed can't be walked back to the signing key. It returns an ordinary mnemonic, so the init/publish/seed-display paths are untouched.

Two guards, both needed: `hasSpark()` before the SDK init, and **`sparkSeedIsActive(mnemonic)` before `publishEncryptedMnemonic`** — provisioning is fire-and-forget across seconds of handshake, and a user pasting their own seed in that window would otherwise have their real backup overwritten by the derived one (replaceable event, permanent loss). `hasSpark()` can't be the second guard: after our own init it's unconditionally true. Runs **only on the new-account branch** (on restore, `loadProfile`'s silent restore owns that path and a derived wallet could stomp the real one), best-effort, and `console.warn`s rather than swallowing — a silent rejection is indistinguishable from "still initializing".

**And it throws when the publish reached no relays** — via `assertPublished` inside `publishEncryptedMnemonic`, which covers all four writers rather than this one. `signAndPublish` resolves once every relay has settled, accepted or not, so a total failure returned an empty `acceptedRelays` and awaited exactly like success. This is the worst place for that: a brand-new npub has no kind:10002 yet, so the publish only ever targets `DEFAULT_RELAYS`, and one bad moment during signup left the account with no backup and nothing anywhere saying so. Throwing routes it into the caller's existing `console.warn` — **the message, never the error object**, because this rejection can come from `SparkWallet.initialize({ mnemonicOrSeed })` and SDKs routinely echo their options back in validation errors, which would put the seed in the console. Recovery is the login backfill above, which waits for this publish (`signUpBackupSent`): beside it, it sent the same backup a second time.

**It lives in `lib/v4v/spark-derive.ts`, not `spark.ts`.** `spark.ts` is `'use client'` and statically imports `'../pubsub'` extensionless, so plain Node can't load it — leaving the one function whose silent change costs users their funds with no regression pin. `spark-derive.ts` has no directive and no static imports (crypto stays dynamically imported inside the function, keeping `@noble`/`@scure` out of the initial browser chunk), so `npm run check:spark` runs the *real* function against a frozen vector. It pins `deriveBackupKey` the same way — change the label, the Argon2 params or the salt construction and every user is locked out of their Drive blob. `spark.ts` re-exports, so call sites still import from `@/lib/v4v/spark`.

**`provisionSparkFromKey` doesn't consult `bmb:spark:opted_out`, and writes its `'0'` before its first `await`.** A key generated seconds ago has no opinion recorded, so there's nothing to honor — that's what scoping the flag per-npub bought. The write ordering is the load-bearing half: provisioning runs fire-and-forget while the caller races to `completeSignIn` → `loadProfile` → `deriveSparkFromLocalKey`, which *does* read the flag. Historically `storage.sparkOptOut.get` fell back to the legacy global key when an npub had no scoped value, so on any device where an earlier identity turned Spark off, a brand-new account inherited that opt-out; **that fallback has since been removed** (`lib/storage.ts` reads the scoped key only, and the bare key is dead — see [`storage.md`](storage.md)). Writing `'0'` first therefore now earns its keep on the second half alone: it makes a failed init retryable next login instead of permanent. *(The same stale legacy-fallback claim is repeated in the comment at `components/nostr-auth/provision-spark.ts`.)* The **restore** path does honor the flag (gated on `storage.sparkOptOut.get(identity.npub)`) — there the npub has a history. See [`storage.md`](storage.md) for the tri-state and the dead global key. **Spark is the user's wallet until they connect a different one.**

**A new account also gets a generated kind:0, when the box "Post a starter Nostr profile" is ticked** (it is at first; Chad, 2026-12-21). Not ticked: nothing goes to Nostr at the sign-up, and "Spark wallet backup" is off for that account on that device, written before the key upload ([`wallets.md`](wallets.md), "The backup switch"). `lib/nostr/generated-profile.ts` derives a display name (adjective + noun word lists) and a 5×5 mirrored identicon from the **pubkey** — never from the Google account, which would need the `profile` scope and would publicly link the npub to a real-world identity. The avatar is an inline `data:image/svg+xml;base64` URI, so it depends on no hosting. Published by `provision-profile.ts` to `resolvePublishRelays(identity) ∪ PROFILE_RELAYS` — **the union matters**: purplepag.es is the profile outbox Damus and Amethyst read. **New-account branch only** (kind:0 is replaceable; publishing on restore would overwrite a profile set in another client).

**Two callers write a user's kind:0, and both go through `publishProfile` (`lib/nostr/profile.ts`)** — this one, and `<ProfileEditor>` (`components/profile-editor.tsx`). They share that function so the relay union and the post-publish cache reseed can't drift apart; what they must NOT share is the merge. Onboarding publishes a generated profile outright, which is safe by construction — a key generated seconds ago can't already have a kind:0 to preserve. The editor is the opposite case and carries the two rules below.

### A relay that is down: say which (`lib/nostr/relay-reach.ts`)

#1042 (Chad, 2026-12-24): he scanned his Bunker46's code and the sheet said "bunker connect failed". The link had one relay, `offchain.pub`, and it was down.

- **Why the words said nothing.** nostr-tools publishes the first request with `Promise.any`, so a link whose relays all fail rejects with an `AggregateError`. In WebKit that error's `message` is EMPTY (JavaScriptCore passes `String()`), and `getErrorMessage` fell back. V8 writes "All promises were rejected", so no Chrome test shows the fault as the phone did; `e2e:bunkerrelays` empties the message to match.
- **`noRelayText` names them**, from `AggregateError.errors`: the relays that gave no answer, and apart from them the ones that refused. Hosts only (a path or a query can hold a token), three at most, never a relay's own words.
- **Every other failure keeps its text**: a signer's refusal, a time-out.
- **One dead relay among others costs a pasted link nothing**: `Promise.any` goes on with the first relay that takes the request.

### Scan a bunker:// link (`components/nostr-auth/bunker-scanner.tsx`)

Chad, 2026-12-24: Bunker46 on his Start9 shows its `bunker://` link as text and as a QR code on the computer, and *"Boost Me Bitch doesn't have the option to scan a bunker URL"*. The *Bunker URI* screen now has **Scan** beside Paste. It opens the camera inside the sheet, reads the code and connects.

**Two directions, two verbs.** The app SHOWS a `nostrconnect://` code that a signer scans, and it SCANS a `bunker://` code that a signer shows. The row for the first was called "Scan a QR code", which now names the wrong one, so it is "Show a QR code". "Scan" belongs to this button alone.

- **Phones and tablets only** (`canScan`: not `desktop`; Chad: *"that's not a desktop feature we need"*). Not in the iOS shell of #629 either: its `Info.plist` has no `NSCameraUsageDescription`, and iOS ends an app that asks for the camera without one. Add that text there first, then drop `!nativeIos`.
- **A scan is a paste that nobody typed.** `connectLink` puts the link in the field and calls `onPasteSubmit`, for the clipboard and the camera alike, so the auth URL, the timeouts, the errors and the retry with the same client key are one code path.
- **It takes less than a paste does.** `scannedBunkerLink` (`lib/nostr/bunker-scan.ts`, `check:bunkerscan`) wants `bunker://` and 64 hex characters. A paste may also be `name@example.com`, which sends the name to `example.com`; a camera reads what is in front of it, a business card too. **No message repeats a code**, and nothing logs, stores or sends a wrong one: a good code holds a one-time secret and a wrong one can be an nsec.
- **One code, one attempt.** The code stays in view, ten frames a second, and a bunker link works once: a second `connect` gets "used secret" and can win the race against the first. `stop()` runs before `onLink`, in the same tick. (A person who leaves the tab during a connect and comes back tries the same link again, with the same client key, as after a paste.)
- **Mounted is on, unmounted is off.** `<Camera>` exists only while `scanning` is true, and its cleanup stops the track, so Back, ×, Cancel and a sign-in by another path need no code of their own. A page that goes to the background ends the scan, and says so. Two exceptions, both on purpose: a permission prompt can hide the page, so nothing ends before the camera runs; and the picture chooser hides it too, so `<BunkerScanner>` itself stays mounted with its `<input>`.
- **The line under the camera is old once a connect starts**, from either door: the paste field is the way on from a refused camera, and *"No camera access"* came back under the error of the link that was pasted.
- **`audio: false`, always.** An audio track moves iOS to its recording session, which stops the show that plays. The `<video>` is `muted` and `playsInline`, or iOS opens its own full-screen player.
- **A picture works too** ("Choose a picture", for a screenshot of the code): the same reader, one shot, sides capped at 2400 px because iOS refuses a canvas over 16 megapixels. The read holds the page for up to two seconds, so "Reading the picture…" shows first. `turn` drops an answer that comes after Back, a new scan, another picture or a connect.
- **What the browser needs:** a secure page, and `camera=(self)` in `Permissions-Policy` ([`security.md`](security.md)). The CSP needs nothing.

**The reader is `qr` 0.7.2** (paulmillr/qr, MIT or Apache-2.0, no dependencies, exact pin), because Safari has no `BarcodeDetector`. It is plain JavaScript, 17 kB gzipped, in a chunk of its own that loads with the first scan. Every browser uses it, so a test in Chrome runs what an iPhone runs. Measured on 2026-12-24 against `jsqr` 1.4.0 (46 kB, last release 2021) on simulated camera pictures of Bunker46's code, turned, tilted, out of focus and noisy, 12 for each of six sizes: a link with one relay 50 of 72 against 37, a link with three relays 49 of 72 against 38, 5 to 13 ms a picture against 49 to 85, no wrong read from either. A miss costs one frame of ten a second.

`npm run e2e:bunkerscan` drives it with a clip as Chrome's camera. A real iPhone camera, its focus on a screen, and the Home Screen app are only testable on the phone.

### Sign-in UI — `<SignInModal>` (`components/nostr-auth/sign-in-modal.tsx`)

The entry point lives in the combined **`<AuthControl>`** header control, not a standalone button — signed out, `<NostrAuth>` renders **only** the modal (its hydration effects and `completeSignIn` still run). Opening it flips `signInOpen`; the modal is a portal'd overlay (same pattern as `wallet-modal.tsx`) carrying **one `view`**, `'menu' | 'qr' | 'bunker' | 'primal' | 'google'`: a list of named methods, each opening a screen with `← Back`.

- **The menu** lists only what can work on THIS device. The platform's own signer is INLINE and one tap — the Clave anchor on iOS, the Amber button on Android — and everything else is a row that drills down: *Show a QR code* (`loginWithNostrConnect`), *Bunker URI* (`loginWithBunker`), and *Browser Extension* (`loginWithExtension`), which is always shown on a desktop (disabled, with a hint, when `window.nostr` is absent) and only when present on a phone.
- **`'primal'`, `'qr'` and `'bunker'`** are the detail screens. Each prepares its own pairing on the way IN — subscribing only. **`'google'` is the fourth and prepares NONE**, because it is not a signer: it mints a key for somebody who owns none, and what its row starts instead is a parked consent request, inside the click. It is a view rather than a flag beside one precisely so `goto` governs it like the rest — see the Google row below. Reaching a screen is the choice to use that method; tapping its button is the choice to LEAVE for the app, and those are not the same decision, which is why `onPrimalConnect` carries the same `launch` flag `onAmberConnect` does. The visibility retry passes `launch: false`: the socket may have died while the user was in the app, but the app already holds the pairing, and sending them back with no user activation for a request it is already showing is the defect that flag exists for.
- **The Primal row is phones-only.** A desktop pairs Primal by scanning, which the QR row already is; a launch link there would open nothing, because the app is on the other device.
- **The signer names in a row's subtitle are links** (`<SignerLink>`: Sidecar, Clave, Amber, each to its GitHub page, new tab; Chad, 2026-12-10), so a new user can get the signer the row names. **A link must never sit inside a row's `<button>`**: that is invalid HTML, a screen reader drops it (a button's children are presentational), and a disabled button swallows the tap, which is exactly the desktop *"No extension detected. Install … Sidecar"* row. So `<MethodRow>`'s button holds the title only, its `::after` covers the row (the row still taps as one, and the focus ring is drawn on that overlay), and the subtitle is a sibling whose links sit above it with `relative z-10`. The e2e scripts find a row by its button's text, which still starts with the title. **A disabled row is dimmed part by part, never with `opacity` on the row**: a child cannot undo its parent's opacity, and the review gate found the Sidecar link in the disabled extension row at about 1.8:1, looking dead. The icon and title take `opacity-40`, the border and plain subtitle text an alpha colour, and `<SignerLink>` its own full `text-muted`.

**IT WAS A TWO-TAB STRIP — *Browser Extension | Remote Signer* — WITH *Option 1* AND *Option 2* INSIDE THE SECOND, and every part of that was wrong in a different way.** A tab HID half the surface: a desktop user with an extension landed on that tab and never learned a bunker was possible, and in the other direction, opening on the wrong tab meant every return-from-the-signer effect bailed and the relay ack had nothing listening for it. The strip labelled the choice by MECHANISM, which is not how anyone thinks — "I have Amber" is. And what it led to was NUMBERED rather than named, so the two things a user might actually own had no visible names.

The shape is StableKraft's (`ChadFarrow/stablekraft-app`, `components/Nostr/LoginModal.tsx`), which carries one `'menu' | 'bunker' | 'primal' | 'amber' | 'nip05'` and renders a flat named list, each row opening a detail view whose Back does `cleanupAmberConnection()` before `setView('menu')`. **Two deliberate divergences.** Ours FILTERS by platform — theirs gates only the extension row on `hasExtension` and offers *Amber (Android)* on a desktop and on an iPhone, and a row that cannot work is worse than no row. And ours keeps the phone's own signer INLINE rather than a drill-down, because Clave cannot afford two taps and should not want to: a Universal Link opens the app only from a genuine tap on a real anchor with a live `href`, so that control has to BE the anchor, which means its pairing is prepared before the row renders.

**`goto(next)` IS A TEARDOWN, not a render change.** Each screen owns a pairing listener, and an abandoned one keeps its own `SimplePool` for the rest of the 120 s window — against the per-host socket limit [`clave.ts`](../lib/nostr/clave.ts) records. It also **bumps every attempt counter**, because abandoning makes the in-flight `ready` REJECT and each flow's catch would otherwise write an error onto the screen the user has just left, which they would meet on the way back as if their own navigation had failed. And it resets `clavePrepared` / `qrPrepared` so returning to a screen subscribes again rather than showing a control nothing is listening behind.

**THE MUTUAL VISIBILITY GUARDS ARE GONE AND THAT IS THE POINT.** The generate effect carried `if (claveBusy) return` and the Clave effect `if (genBusy || pasteBusy) return`, because all three boxes were on ONE tab: two effects firing on one return resolved two subscriptions on one pairing — two live transports, `finalizeBunkerLogin` twice, `onSuccess`/`onClose` on an unmounted modal. They are separate screens now, so at most one pairing listener is ever attached and the guards would guard a state that cannot occur. **The Amber one stays** (`if (amberBusy) return`): NIP-55 and NIP-46 Amber share the same inline block, so that collision is still real.

**Preparing the pairing follows the CHOICE.** `'qr'` generates on entry — reaching that screen *is* the choice, and asking for a *Generate* press after picking "Show a QR code" is the second tap "Option 1" used to charge for the first. This is not a walk-back of the desktop revert, it is the other half of it: the objection was a pairing before any choice, which put a QR plus a ~400-character URI on screen and pushed the paste box off the viewport entirely (measured at 954x906), besides opening two relay sockets and writing `bmb:nc_pending` for someone who may only have come to paste a `bunker://`. **The QR screen also stays signer-NEUTRAL** — heading it "Scan with Clave" was tried and names one signer on the one platform where the code genuinely is neutral. **Do not add a Clave-branded screen with its own QR either**: one pairing per session means it would draw the identical code twice.

  **The iOS Clave box is a button and a status line, and nothing else.** It grew its own pair — *1. Open Clave* (`clave://`) and *2. Paste from Clave* (clipboard → `loginWithBunker`) — under a divider, which is the bunker screen rebuilt inside one signer's panel. The modal then offered the same flow twice and the phone box was three controls deep. The convenience was real, so it MOVED rather than went: the clipboard read is the Bunker URI screen's **Paste** button now, so nsec.app and Amber-in-server-mode get it too (`onPasteFromClipboard`; it must be a real click — `readText()` needs transient activation and iOS renders its own Paste confirmation on top). What did NOT move is the custom-scheme escape inside the slow and error blocks: that is not a duplicate of anything, it is the only cure for a Universal Link a user has switched off by tapping the clave.casa breadcrumb, which no page can detect. **Clave's docs call a pasted `bunker://` the reliable same-device iOS path**, so the Clave box's own copy names the **Bunker URI** row in both the stall and the error case — one sentence away is reachable, a second copy of the section is not.

**The iOS box mirrors the Android one and sits in the same slot** — first on the method list, because on the phone displaying a QR the QR is not the way in. `isLikelyIOS()` gates it; that helper had been written and exported with zero call sites since the Amber work, and this is the first. Structurally it does NOT mirror it, and that is the point: the Android box's button dispatches, while `<ClaveConnectLink>` is an `<a href>` the user taps and `prepareClave()` only ever subscribes. There is no `launch` flag on the iOS side and nothing left for JavaScript to navigate.

**`prepareClave` is called from three places, none of them a navigation**: the prepare-on-open effect, the anchor's own click (so a dead attempt gets a live subscription in the same gesture that leaves for the app — guarded on `claveBusy`, since re-subscribing over a live attempt just opens a second socket on one pairing), and the visibility retry on the way back. `claveAttempt` still means only the newest attempt may report an error, and `claveSettled` still means a success from ANY attempt signs in.

**`claveBusy` is not "the user is waiting" any more, and `claveSent` is.** The pairing is prepared when the box opens, so busy is true before anyone has touched anything; only `claveSent` may say *"approve in Clave, then come back"*, relabel the control *"Open Clave again"*, or arm the nothing-happened timer. Reading the wrong one puts a *"Clave may not be installed"* hint under a button nobody has pressed.

**`openAppLink` (`lib/app-link.ts`) is now the Amber button and the Clave scheme escape** — the header row no longer calls it, and neither does anything else.

**A fourth `visibilitychange` retry effect, and it introduces a collision the Android box never had.** The Clave button and the QR box both call `loginWithNostrConnect`, whose memo returns the SAME URI but builds a **fresh `ready`** — so if both effects fire on one return, two subscriptions resolve on one pairing and `finalizeBunkerLogin` runs twice: two live transports, `onSuccess`/`onClose` on an unmounted modal. `claveAttempt` guards only within its own branch. Reachable in two taps: tap *Sign in with Clave*, watch nothing happen because Clave is not installed, tap *Generate QR Code*. So the guards are mutual — the Clave effect bails on `genBusy || pasteBusy` (the same reason the Amber one bails on `amberBusy`: its documented next moves are in the same tab, and returning from *those* is a `visibilitychange` too), and the generate effect gains `claveBusy`.

**A missing app produces no signal at all**, which is why there is a timer. An unregistered custom scheme on iOS is a silent no-op — no error, no navigation event, nothing observable — so after ~6 s of waiting the box says *"Nothing happened? Clave may not be installed"* with an App Store link. **Do not replace that with install-detection**: the usual `document.hidden` race reports "not installed" for any slow app switch, which is the ordinary case for a signer being cold-launched. Its copy points at the **Bunker URI** row rather than carrying a copy of it, because Clave's own doc recommends the bunker flow for same-device iOS pairing — that flow keeps this page in the foreground, so Safari never suspends the socket the handshake rides on. We lead with the deep link because it is one tap and the memoized re-subscribe already exists, but the vendor-recommended path has to stay one sentence away and named.

**Which of the two links is the primary has been reversed three times; the argument is in "The launcher, reversed three times" above and is not repeated here.** As shipped: the Universal Link is `<ClaveConnectLink>`, a real `<a href>`, and the bare `nostrconnect://` URI is `<ClaveSchemeButton>`, the labelled escape, which may go through `openAppLink` because a custom scheme IS dispatched from a scripted click. Routing the **Universal Link** through `openAppLink` is the one thing that must never happen — a scripted click cannot reach the app, so it navigates the tab to clave.casa and takes the waiting subscription with it.

**Each link has a silence the other covers, and neither is detectable from the page** — see the launcher section above for both. That is why the timed hint offers the scheme escape and an App Store link rather than guessing between two nothings that look identical, and why a timer is the only signal either produces.

**WHICH TAB THE MODAL OPENS ON IS A CORRECTNESS QUESTION, NOT A PREFERENCE**, and **every return-from-the-signer effect bails on `tab !== 'remote'`** — so on the wrong tab the ack arriving on the way back from the signer has nothing listening for it and the handshake fails where nobody can see it. `hasExt` answers it for a phone on its own: an iPhone has no extension, so Remote Signer is already the default and the Clave box is the first thing in it. `hasPendingNostrConnect()` is the case `hasExt` cannot answer — a pairing this tab LOST is resumed by an effect below whatever tab is showing, so the tab showing has to be the one that can report it. **There was a `signInIntent === 'clave'` and a "Sign in with Clave" row in `<AuthControl>`'s dropdown, and both are gone.** The row's stated job was to open this modal on the right tab; measured on an iPhone, "Sign in with Nostr" opens on that tab anyway. It was a second door into the same room, and the price of it was a menu listing the same sign-in twice. The signer is named in the Nostr row's SUBTITLE instead — *"Already have a key — Clave, Primal or an extension"* on iOS, Amber on Android — which does the one thing the row actually did: tell someone who owns Clave that this is their way in. Do not re-add it as a peer of "Sign in with Nostr"; Google's row is a peer because it mints a key for someone who has none, which is a different path, not a shortcut into the same one. **That sentence is the whole argument for where the Google row goes, two paragraphs down — read it as licence for that one, never as licence to delete it.**

Nothing is behind a tab any more, so a desktop extension user sees the remote-signer methods without looking for them. The modal owns its per-method busy/error state and the **iOS visibility-retry** that re-attempts the nostrconnect handshake when Safari suspends the relay WebSocket on app-switch. On success it calls `index.tsx:completeSignIn(id, kind)`. `login-methods.tsx` now holds only the shared `<AmberCompletion>` clipboard-recovery helper.

**`<GoogleAuthPanel>` IS A SCREEN OF THIS MODAL — `view === 'google'` — AND THE METHOD LIST CARRIES A ROW INTO IT.** It was a boolean, `googleOpen`, seeded once from `signInIntent` with **no setter**, and that made the panel reachable from exactly one control in the app: `<AuthControl>`'s header dropdown, which renders in `<AppHeader>`, which is four routes. Everywhere else — the fullscreen player's Sign in button, the live chat's *"sign in to join the chat"* — opens this modal with the default intent, so **on `/live/<npub>` a listener with no Nostr key was offered three ways to use the key they do not have**, and the way out was to leave the page. Reported from a live show. The row is **last and under a rule**: every method above it says *"I already have a key"*, and this one mints one — the same argument that lets it be a peer in the header dropdown, one level down. Its handler calls **`startGoogleSignIn()` first and synchronously** (the click is the only moment a consent popup may open; a `false` return is not a failure, it means the script has not landed and the panel will ask for one more tap), and **`preloadGis()` now runs when the MODAL opens** rather than when it opens *on the panel*, so that tap has the script. While the panel is open the method list is hidden, and it carries its own **back affordance** on every non-destructive stage: `confirmPin` → `setupPin`, a PIN screen reached from the picker → the picker, otherwise `onCancel()`. The `working` stage is excluded — an upload may be in flight, and abandoning it is how you get a blob in Drive with no local key.

**The modal can also open straight onto that panel via `signInIntent`.** `<AuthControl>`'s dropdown lists "Continue with Google" as a peer of the other logins and calls `setSignInOpen(true, 'google')`; the modal seeds **`view`** from that intent with a **lazy `useState` initializer — read once, never subscribed**, since a late store write would otherwise yank someone out of a half-entered PIN. **The intent outranks the pending-pairing resume** in that initializer, because it is an explicit request for a different path and the `ncPending` memo survives either way. The header entry exists because burying this flow inside "Sign in with Nostr" hid it from exactly the people it was built for; the row exists because the header is not on every route.

**`onCancel` LANDS ON THE METHOD LIST, and that is an inversion.** It was the modal's own close handler, on the argument that backing out should not drop the user into signer tabs they never asked for — but there are no tabs any more, the list is one flat set of named methods with Google's own row on it, and the panel's back control has said **"← Other sign-in options"** the whole time. **The one control promising the other methods was the control that threw them away.** It goes through **`goto('menu')`, never `setView`**, because that is the teardown every screen exits through and one line of it is load-bearing here: `if (next === 'menu') clavePrepared.current = false` re-arms the iOS prepare-on-open effect, so the Clave anchor comes back with a live subscription behind it. The `error` stage's own button takes the same label for the same reason — a label may not name one destination while the handler goes to another.

**Modal open-state lives in the store** (`signInOpen`/`setSignInOpen`), so other surfaces (the fullscreen player header — `<AuthControl overlay />` since it gained one, see [`ui.md`](ui.md) — and the live-chat composer) can open the one modal `<NostrAuth>` owns — don't mount a second `<NostrAuth>`, it would double the profile-load and focus-listener effects. Portal'd at `z-[60]` so it clears the fullscreen player (`z-50`).

### Account-change detector

One `window.focus` listener in `components/nostr-auth/index.tsx`, active only while signed in via NIP-07 (`bmb:signer` absent). Re-calls `getPublicKey()` (throttled 30 s); on a change, drives `loginWithExtension` + `completeSignIn`. When that second answer fails, the account is signed out with no press (`endSession`, `via=ext`), and the app says so: the extension signs with another key now, and what this account publishes would go out under it. Multi-identity Alby/nos2x users are first-class. Extension presence is otherwise read at modal-open time.

**It acts only for the account it started for.** Both answers are awaited, and the effect's cleanup sets `cancelled` only when React commits a new account. A refusal that landed between the store's change and that commit signed out the account that had just become active (review gate, PR #787). So a store subscription in the effect also sets `cancelled` the moment the store holds another pubkey; a new profile on the same pubkey does not. Right after it subscribes, the effect also compares the store's pubkey once: a change between React's commit and the effect is not an event the subscription sees, so the check is then stale from the start. Pinned by `npm run e2e:extrecheck`: case 3 sets the store's account in the same microtask run as the refusal (through the dev build's webpack runtime), and without the subscription it signs that account out at K = 0.

### Lifecycle observables

- **`subscribeAmberStage(fn)`** — `'idle' | 'awaiting' | 'returned'`. `<AmberCompletion>` flips its hint copy in lockstep with `invokeAmber`. While in flight it always shows a "◆ Read clipboard manually" button + paste textarea, because `visibilitychange` is unreliable on standalone-PWA returns.
- **`subscribeBunkerHealth(fn)`** — boolean (stale or not); adapter calls run through `trackBunkerCall` with a 30 s timeout. `<BunkerHealthBanner>` in `<AccountMenu>` offers "Signer disconnected — Reconnect". Targets the iOS-PWA-suspended-WebSocket case.
  - **The flag lives exactly as long as the bunker SESSION it describes** (full-code review 2026-11-19). It is module state and `<AccountMenu>` renders off it alone, without asking which signer the session uses, so two things used to leave it up for a session it did not describe: sign-out never cleared it (an extension sign-in after a stale or refused bunker opened onto *"— signer disconnected"*, with a RECONNECT that had no pointer left), and a sign-in's own handshake set it (a pasted `bunker://` that acked and then went quiet marked a session that did not exist yet). Now `clearBunkerSigner` clears it, and the two pre-session handshakes — `connectBunkerFromUri`'s `connect`/`get_public_key` and `startNostrConnect`'s `get_public_key` — pass `handshake: true`, which never SETS it (an answered handshake still clears it, like every answered call). The restore is not a handshake: it is the session's health. Pinned by `npm run e2e:bunkerstale`, which signs in again **in the same document** — a reload resets module state, and the first draft of that test passed against the bug for exactly that reason.
- **`subscribeBunkerApproval(fn)`** — `{ waiting, label, attempt }`, driven by `withApprovalWait`. A **third** observable rather than a second meaning for the health flag, because the two say opposite things: stale means the transport looks dead, this means it demonstrably is not. `<BunkerApprovalNotice>` renders it, carries **Stop waiting** (`cancelBunkerApprovalWait`), and returns null when idle so a surface can mount it unconditionally.
  - **It names the request** ("Request: signing your favorites list (kind 10333)"), via `approvalRequestText`. The adapter's `signEvent` label is `sign_event kind:<n>` for this, not a bare `sign_event`: reported as *"I have it set to fully approve, so why do I keep seeing this"*, and the notice could not say which of six methods — or which of a dozen publishers — the signer was refusing. Full Trust does not settle it (`no permission` on a Full Trust Clave connection turned out to be ANOTHER app holding the same key — "Two signer apps, one key", above), so the request is the only fact a user or a bug report can act on. The label is display text only; nothing compares it. Pinned by `e2e:mutes` 5h.
  - **The anchored copy under the account button sits in a `bg-ink` wrapper.** The notice tints with `bg-bone/5`, which is translucent, and floating over the page the search box and the episode title read straight through the sentence. Inside the menu and the boost modal it already sits on an opaque card.



## A bunker transport must be CLOSED, not merely dropped

`BunkerSigner.fromBunker` subscribes the moment it is called — it builds a `SimplePool` and opens a kind:24133 subscription to the bunker relays inside the constructor path, before `connect()` is awaited. Three things followed from that, and all three were live:

- **A failed handshake abandoned a running transport.** Both `attempt` helpers (in `connectBunker` and in the restore path) created the signer and then `await`ed `connect()` and `getPublicKey()` with no teardown on the throw. The "subscription closed" retry made it two per call.
- **`activateBunkerSigner` overwrote `bunkerInstance` without closing it**, and `restoreBunkerSigner` goes through it. The control that reaches that path is **RECONNECT in the account menu** — the button an iOS user presses over and over, because iOS suspends the relay socket. Each press added a subscription and up to four sockets. Relays cap connections per client, so a long enough session ends with the reconnect refused by the relay it needs, which presents as the button simply not working.
- **`activateAmberSigner` and `activateLocalSigner` null the field too.** Those were latent only because the sign-out paths happen to close first.

`closeBunkerTransport()` in `lib/nostr/signer.ts` is the single funnel, and every path that stops pointing at an adapter calls it.

**`inner.close()` alone is not enough, and this is the part that is easy to get wrong.** It sets `isOpen = false` and closes the subscription — which does genuinely stop the signer, since `sendRequest` throws on `!isOpen` and re-subscription only happens from there — but it never touches the sockets, because the pool is a separate object. nostr-tools has no auto-close when a relay's last subscription ends (`abstract-relay.js` tracks `openSubs` and does nothing on empty). And `BunkerSigner.pool` is `private` in the type declarations, so the pool it builds for itself is unreachable.

So **this module passes its own pool in** (`params.pool` is public) and `BunkerAdapter` carries it. `closeBunkerTransport` then does both halves in order: `inner.close()` to end the subscription, `pool.destroy()` to return the sockets. Destroying outright is safe *only* because that pool belongs to one connection — **never hand it the shared pool from `lib/nostr/pool.ts`**, which would take every other query's connections with it.

The `nostrconnect://` path owns its pool for the same reason and needs it more: it waits up to `NOSTRCONNECT_TIMEOUT_MS` for a signer that may never scan the QR at all, so the abandoned-transport case is the expected one there rather than the exception.

**`activeNostr()` IS THE SIGNER SURFACE — do not read `window.nostr` for it.** Publishing the polyfill to the global is a COMPATIBILITY gesture so anything reading the standard property sees the active signer. Our own code reading it back made the global load-bearing, and then an extension that owns that property took the app down with it.

Measured: **Sidecar defines `window.nostr` non-configurable**, so neither an assignment nor `defineProperty` can replace it. Reported from a desktop — the Clave QR was scanned, **the pairing succeeded**, the ack came back and `get_public_key` answered, and the sign-in still failed on the last line of `activateBunkerSigner` with the raw words *"nostr" is read-only*. Everything that mattered had already worked, which is what made it read as a pairing failure. It was never Clave-specific: every signer this module installs ended in that same assignment, so on such a browser **no remote or local sign-in could complete at all**.

Two halves to the fix. `setWindowNostr` still tries the assignment, checks it took (a sloppy-mode no-op does not throw) and falls back to `defineProperty` — which wins the *common* lock shape, `writable:false` with `configurable:true`. And `activeNostr()` makes the global optional: the polyfill lives in this module, so a lock that cannot be beaten is merely a global we did not get to write. **Publishing is allowed to fail; it logs once and carries on.**

`getNip04`, `getNip44` and `canSignUnattended` go through it too — those are how the mute list, the favorites private half and the wallet backup reach a cipher, so leaving them on the global would have left every one of them unreachable on a locked page while sign-in appeared to work.

**`extensionNostr()` is the other question and must not be conflated.** `activeNostr()` answers "who signs for this app"; this answers "what did the browser bring", and they diverge the moment a polyfill installs. `loginWithExtension` and the extension-account-switch watcher ask this one, or they end up talking to our own adapter about itself.

Pinned by `e2e-mutes` **5j**, which injects the lock with `Page.addScriptToEvaluateOnNewDocument` — it must exist before any app script runs, which a `Runtime.evaluate` after load cannot reproduce — and runs **both lock shapes**, because they have different correct outcomes: configurable, the polyfill takes the global; non-configurable, the extension keeps it and the app works anyway. **Only the last assertion of each pass discriminates**: the relay handshake is independent of the polyfill and `bmb:signer` is just a string, so the test unlocks the private mute half and requires a decrypt to actually reach the bunker. Replayed against the pre-accessor build: the configurable pass is green and the **non-configurable pass fails** on both the session and the decrypt, exactly reproducing the report.

**SIGNING OUT REVOKES THE PAIRING AT THE SIGNER, and closing the socket is not that.** A NIP-46 pairing is state on the signer's side: end the session here and the app goes on listing this site as connected forever. **Clave caps a user at five connections**, so every sign-in/sign-out cycle that does not revoke burns one of five slots the user can only reclaim by hand, in another app. `logout` is the method for it (nips#2373, Amber #460); Clave lists it in `describe`, answers `"ack"`, and runs `performLogoutTeardown` **only once that ack has been published**, so a failed round trip leaves the session intact rather than losing it. It is auto-allowed there, so it costs no prompt.

`sendBunkerLogout` (`bunker.ts`) sends it with **`sendRequest('logout', [])`, not a library method, and that is a version fact**: nostr-tools **2.19.4 has no `logout()`** — the pinned build exposes `close()` and the generic `sendRequest` and nothing else. A later version added the wrapper and [CLAUDE.md](../CLAUDE.md) forbids the bump for an unrelated reason, so the method name is written out. It is **best-effort always** — timeout, swallowed rejection, no `trackBunkerCall` (a stale-transport flag is meaningless for a transport being destroyed) and no `withApprovalWait` (a ninety-second approval loop on the way out is absurd). A signer that does not implement it must never stand between the user and being signed out.

**`revokeBunkerSession` (`signer.ts`) inverts the teardown order, and the order IS the function.** The adapter reference is dropped and `window.nostr` restored FIRST and synchronously, so nothing can sign with a session the user has just ended — but the socket and subscription stay up until the `logout` settles, because closing them first leaves nothing to publish the request on. Every other path correctly does the opposite (`closeBunkerTransport`), which is exactly why this one is easy to "fix" into silence: sign-out succeeds either way, and the leftover connection is only visible inside the signer app.

**`revoke` is opt-in and only `signout()` opts in.** `abandonRestoredSession` must not: nobody pressed anything, and the user asked to disconnect nothing. Revoking there burns a working pairing over a transient fault. Pinned by `e2e-mutes` scenario **5i**, which signs out through the account menu and asserts the request reached the stub; the stub answers `unsupported: logout` on purpose, because the assertion is about the request going out, never about the answer.

**One pairing, many listeners, ONE live at a time — `NostrConnectAttempt.abandon`.** A pairing outlives its listener. The URI, client key and secret are memoized and reused; the *subscription* behind them is replaced whenever the page comes back from the signer app and cannot trust the socket it left with. Re-subscribing is right — iOS suspends a backgrounded WebSocket, and an ack delivered to a dead subscription is unrecoverable because kind:24133 is ephemeral. Doing it **additively** is what was wrong: all three boxes in the modal call `loginWithNostrConnect`, each returning the same URI and a fresh subscription, and the replaced listener kept its own `SimplePool` running for the rest of the 120 s window. Every app-switch stacked another set of sockets — against the per-host limit above, on the exact device the flow exists for, so the replacement's sockets could be the ones that never open.

`startNostrConnect` therefore returns `abandon` beside `ready`, `loginWithNostrConnect` passes it through, and the modal routes all three call sites through one `startPairing` helper that closes the previous listener first (and `handleClose` closes the last one, which `clearPendingBunkerAttempts` never did — it forgets the memo, not the transport).

Two rules on it, each a way to make things worse:

- **`close()`, never `logout()`.** `close()` ends this listener's subscription; `logout()` is a NIP-46 method telling the signer to forget the client — and the client key is *shared* with the replacement, because keeping the approval the user already gave is the entire point. Conduit put the same warning in the same place: *"Never logout a superseded listener: its key may now belong to the winning listener for this same pairing."*
- **A winning attempt cannot be abandoned.** Once `ready` resolves, that pool and that subscription **are** the app's live signer — `finalizeBunkerLogin` installed them as `window.nostr`. A caller cannot reasonably know this: the modal abandons an attempt whenever it starts another or the user dismisses it, and the winner is holding the handle at exactly that moment. So the guard lives in `abandon` itself, not at the call sites.

Conduit run the same rule as a `while` loop rather than a ref, with `tests/nostrconnect-return-recovery.test.ts` asserting that a foreground return leaves the URI and the client key unchanged (`uris.length === 1`, `keyCount() === 1`) while the superseded sockets close.

## Rules CLAUDE.md states in one clause: the rest of the reasoning

- **"Is this signer inside the browser?"** `unattendedDecryptOk()` once excluded a NIP-46 bunker on the ground that it answers "inside the browser". That is false for a bunker on the user's OWN PHONE, which Clave, Amber-as-bunker and nsec.app's mobile mode all are, so a wallet restore that needed the answer silently never ran.
- **A rejection from a bunker.** Reading an error RESPONSE as a dead transport sent users to reconnect connections that were working. The signer answered; the answer was "no" or "not yet".
- **A `?` in a request to Amber.** `AmberSigner.signEvent` writes `?` as `\u003f`, and a request that bypasses `signEvent` reintroduces the `?` Amber splits on. Every plaintext that is not event JSON goes through `encodeAmberSafe`.
- **`nostrApi`.** `<ExportKeySection>` is the only place the key may be shown, and only to the user who pressed the button: the prohibition is on ambient reach, not on a user seeing their own key.
