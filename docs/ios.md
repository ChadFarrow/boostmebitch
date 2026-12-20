# iOS — the Capacitor app (Boost Me Buddy)

Read before touching `capacitor.config.json`, `ios/`, `ios-web/` or `lib/native/`.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the plan and the reasoning. **Status: test build only.** Nothing here ships to the App Store yet.

## Why an iOS app at all

The PWA is the app on desktop, and the TWA is the app on Android ([`android.md`](android.md)). On iOS the installed PWA has two playback faults that no web code can fix:

1. **A paused episode drops off the lock screen after a while.** iOS suspends the web app's process, releases its audio session, and removes the Now Playing entry.
2. **Tapping the Dynamic Island opens the wrong web app.** Every home-screen PWA runs inside WebKit's web-app container, so iOS cannot connect the audio to *this* PWA and opens whichever one it finds first.

A native app has its own bundle id (`com.boostmebuddy.app`) and its own audio session, which is what both faults need.

## Why Capacitor, and why it loads the live origin

**One codebase is the requirement.** The web app keeps being developed exactly as it is; iOS is a shell around it, like the TWA is on Android. Expo/React Native and SwiftUI were both rejected because they mean writing the UI a second time.

**The shell loads `https://www.boostmebuddy.com` (`server.url`), not a bundled export.** `android.md` ("Why not a bundled native shell") already records why: the app cannot be statically exported, and thirteen `app/api/*` routes — the Podcast Index credentials and every payment-critical lookup — have to stay on the server. So the iOS app updates when Vercel deploys, the same as the TWA. `ios-web/index.html` is only the placeholder `webDir` the Capacitor CLI requires; nothing loads it.

**`www`, because the apex 307-redirects** ([`ops.md`](ops.md)). Pointing the shell at the apex costs a redirect on every cold start.

**Buddy only.** App Store review rejects profanity in an app name, so the iOS app is the family-friendly brand, the same decision Zapstore already made.

**What the WebView costs, from `android.md`'s Capacitor list:**
- **Google sign-in will not work inside WKWebView** (`disallowed_useragent`). Hide "Continue with Google" in the native app, or open it in `ASWebAuthenticationSession`.
- **Amber does not exist on iOS.** The native app signs with NIP-46 bunkers and the local key only. Hide the Amber and NIP-07 paths behind `isNativeIos()`.
- **Payments are NWC only.** No Spark, no WebLN. NWC needs no change: it is a WebSocket from the page. **Spark is done** (#637): `isNativeIos()` (`lib/native/platform.ts`) reads the `window.Capacitor` the bridge installs, and `sparkAvailable()` gates `sparkInitFromMnemonic`, the picker row and the page-load restore ([`wallets.md`](wallets.md)). WebLN needs nothing: its row shows only when an extension is detected, and WKWebView has none.

## Stage 1 — the shell (on this branch, ready to run)

What it is: `@capacitor/ios` 9, `capacitor.config.json`, the generated Xcode project in `ios/` (Swift Package Manager, no CocoaPods), and these native edits:

- `ios/App/App/Info.plist` — `UIBackgroundModes: [audio]`.
- `ios/App/App/AppDelegate.swift` — `AVAudioSession` category `.playback`, policy `.longFormAudio`, at launch; and the signer-handoff background task (below, "Background time around the Clave handoff").

**Capacitor 9 (2026-12-20, from 8.6.2).** It needs Xcode 27, iOS 16 and Node 24. Three things moved, all from `npx cap migrate`:
- **The entry point is SwiftUI.** `App.swift` (`@main`, `@UIApplicationDelegateAdaptor(AppDelegate.self)`) shows `CapacitorView.swift`, which wraps `CAPBridgeViewController`. `SceneDelegate` is empty on purpose: a scene delegate that implements `openURLContexts` takes URL delivery away from `.onOpenURL`. `Main.storyboard` and `debug.xcconfig` (`CAPACITOR_DEBUG`) are gone. **A scene-based app gets no `applicationDidEnterBackground`**: listen for `UIApplication.didEnterBackgroundNotification`.
- **Capacitor builds from `node_modules/@capacitor/ios`**, through the link `ios/App/CapApp-SPM/symlinks/capacitor-ios` that `cap sync` writes; the `capacitor-swift-pm` pin and both `Package.resolved` files are gone. So **`npm ci` must run before Xcode opens the project**, and the npm version is the native version.
- **`cap migrate` also writes an Android project** under `android/app/` and `android/capacitor-cordova-android-plugins/` (git-ignored, so `git status` does not show it), and it rewrites the whole `package-lock.json`. Delete the two folders, restore the lock, and install the Capacitor packages with `npm i` instead. `android/` is the TWA's folder ([`android.md`](android.md)).

The web player is unchanged: its `<audio>` element and `navigator.mediaSession` (`components/player/use-media-session.ts`) run inside WKWebView.

**What Stage 1 fixes, measured on the owner's iPhone 11 (iOS 27.2.1) on 2026-11-20:** fault 2 — a tap on the Now Playing entry opens Boost Me Buddy, because the audio now belongs to a real bundle id. **What no app can fix:** fault 1. After 30 minutes paused the lock screen shows no card, but Control Center still holds the entry and its ▶ plays; the app was still running. A native `AVPlayer` that never deactivates the session and never clears `nowPlayingInfo` did exactly the same (see Stage 2), so this is iOS hiding a paused app's card, not the entry being lost.

### Run it on a phone (Mac Mini)

1. Xcode 27.2 is on the external SSD: `/Volumes/VibeSSD/tools/Xcode.app`. **Do not run `xcode-select`**: `/usr/bin/git` follows it, so git would break for every agent while the SSD is unplugged. Put `DEVELOPER_DIR=/Volumes/VibeSSD/tools/Xcode.app/Contents/Developer` in front of each `npx cap`, `xcodebuild`, `xcrun` and `simctl` call, and open that Xcode by its path.
2. `git checkout ios-capacitor-shell && npm ci`
3. `npm run ios:sync`, then open `ios/App/App.xcodeproj` in that Xcode. Keep build output on the SSD: `xcodebuild … -derivedDataPath /Volumes/VibeSSD/build/boostmebitch-ios/DerivedData -clonedSourcePackagesDirPath /Volumes/VibeSSD/build/boostmebitch-ios/SourcePackages`.
4. Xcode → target **App** → **Signing & Capabilities** → **Team**: your Apple ID (Personal Team). Leave the bundle id as `com.boostmebuddy.app`; if Xcode says it is taken, change it to something unique for testing only.
5. iPhone: **Settings → Privacy & Security → Developer Mode** on (the phone restarts).
6. Connect by cable, select the phone, **Run**.
7. First launch: **Settings → General → VPN & Device Management** → trust the certificate.
8. Xcode's console (or Console.app, filter `audio-session`) must show `[audio-session] category set: playback / longFormAudio`. A `setCategory failed` line means background audio cannot work, so the test below measures nothing.

A free Personal Team build expires after 7 days; run it again from Xcode. TestFlight needs the paid program.

### The test

1. Play a podcast episode. Lock the phone. Confirm it keeps playing for 5 minutes.
2. Pause from the lock screen. Leave the phone locked for **30 minutes**.
3. Wake it. **Pass:** the entry is still there and ▶ resumes playback.
4. With another PWA installed and opened earlier, tap the Dynamic Island. **Pass:** it opens Boost Me Buddy.
5. Turn on streaming sats with a small budget. Play 30 minutes locked. **Pass:** settlements kept arriving (`bmb:streamed:<npub>`, or the wallet's history). The streaming timer is JS; iOS may throttle a WKWebView in the background even while audio plays.

Results on 2026-11-20: step 1 pass; step 3 fails as described above for ANY player (the entry survives in Control Center); step 4 pass; **step 5 not run yet**.

## Stage 2 — a native audio player: measured, then removed

**Do not rebuild it to fix fault 1 — it was measured and does not.** A native player plugin (`AVPlayer` + `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`, registered by a `CAPBridgeViewController` subclass) was written on this branch and started by hand on the iPhone: paused from the lock screen, it lost the lock-screen card after 30 minutes exactly as the web `<audio>` did, although its pause kept the audio session active and kept `nowPlayingInfo` (rate 0) — the two rules that were expected to fix it. Control Center kept its tile and ▶ played, as for the web player. Since the web player does everything the native one did, the plugin was removed (2026-11-20) rather than wired: wiring it would put a second player behind every rule in [`ui.md`](ui.md) for no measured gain.

**The one open reason to bring it back is test step 5** (streaming sats while locked): the streaming timer is JS, and iOS may throttle a WKWebView in the background. If step 5 fails, the removed code is in git: `git show 23fb0fe8:ios/App/App/NativeAudioPlugin.swift` and `git show 23fb0fe8:lib/native/native-audio.ts`. Wiring it is then a player change: `<Player>` drives the plugin on `isNativeIos()`, and **the streaming ledger's elapsed time must read the native position**, or `min(wall, position)` ([`streaming.md`](streaming.md)) bills nothing.

## Native work

Xcode 27.2 is on the external SSD since 2026-12-20 (Run it on a phone, step 1); the NAS's coding downloads are moving to the SSD (2026-12-20). The iOS Simulator runtime cannot move off the Mac's own disk (`/Library/Developer/CoreSimulator`, about 8 GB); the exported runtime is on the SSD beside Xcode, `/Volumes/VibeSSD/tools/iOS-27.2-24B8117-Simulator-runtime.exportedBundle`: `xcodebuild -importPlatform <that path>` installs it again. `xcodebuild -downloadPlatform iOS` also installs a second, device-specific 27.2 runtime (24B91016s, about 8 GB): delete it with `xcrun simctl runtime delete <id>`. Web changes need no build: the app loads the live site. Queue native work here:

- **Background time around the Clave handoff — built 2026-12-20, not measured.** `AppDelegate` calls `UIApplication.beginBackgroundTask` when the app goes to the background and ends it on return to the foreground or in its expiration handler, so the pairing's relay socket can still catch Clave's connect ack. It logs `[bg-task] signer-handoff begin` and `… end: foreground|expired`. Clave's own `docs/nip46-compatibility.md` recommends this to native partners: the partner's socket freezes 5–10 s after the switch, and kind:24133 is ephemeral. **Unmeasured:** whether a background task in the app process keeps WKWebView's separate WebContent and Networking processes from suspending. Measure it on the phone (pair Clave on a weak cell signal, where the owner sees the timeouts) and remove it if it does not help. The web side already covers most of the case: the sign-in window re-subscribes on return, `relay.powr.build` replays a missed ack for at least 60 s, and #641 replaced the failing pairing relay (`signers.md`, "The pairing relays").

## Before the App Store (not started)

- Paid Apple Developer Program. An individual account is enough **because the app holds no funds**: NWC connects a wallet the user already has. Guideline 3.1.5's organization requirement is for apps that store currency. Castamatic, Fountain, Podverse, Podcast Guru and Pod Monster all ship V4V boosts today.
- Boosts must never unlock content (guideline 3.1.1). They do not today; keep it that way.
- Guideline 4.2 ("minimum functionality") is the review risk for a shell around a live site. Native background audio, lock-screen controls and Keychain storage are the answer; point at them in the review notes, and give the reviewer a funded NWC test connection.
- Move the nsec and the NWC connection string into the Keychain (`@aparajita/capacitor-secure-storage`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`), behind `isNativeIos()`. Read [`signers.md`](signers.md) and [`storage.md`](storage.md) first: both are `bmb:*` keys today.
- Deep links: `lightning:`, `nostr+walletconnect:`, `nostr:` URL schemes and universal links for `www.boostmebuddy.com`, through `@capacitor/app`'s `appUrlOpen`.
- App icon and launch screen from `BRAND.iconDir` ([`../brand/README.md`](../brand/README.md)).
