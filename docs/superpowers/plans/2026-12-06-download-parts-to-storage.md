# Plan: save each download piece to storage as it arrives

**Status:** draft, 2026-12-06. **No build until Chad approves this plan.**
**Base:** `ui-batch` (1ef4080). The download code this changes (#812, #813, #816) is only there.
**Asked by:** Chad on the Needs You page, 2026-12-06: *"Should Boost Me Bitch save each download
piece to storage as it arrives?"* → *"Yes, plan it"*. `docs/downloads.md` (end of "A slow proxied
download, in pieces") called this trade his decision, because it gives up the one atomic
`cache.put`. That answer takes the trade; section 3.2 names the guard that replaces it.

> **For agentic workers:** run this plan inline with `superpowers:executing-plans`, one PR at a
> time, in the order of section 5. Never subagent-driven (workspace rule 10).

---

## Summary (phone)

- **Today** a download holds the whole file in memory, then copies it once more to save it.
  A 222 MB episode needs about 450 MB. Two at once (the slow-host rule) need about 900 MB.
  iOS can close a tab that uses that much.
- **The fix:** write the file to IndexedDB in 8 MB parts while it arrives. A download then
  holds about 16 MB in memory, whatever the size of the file.
- **The finished file stays in its parts.** Playback joins the parts without a copy.
  Nothing is put together on disk or in memory.
- **A slow proxied download can continue** after a reload, a closed app or a crash, from its
  last saved part.
- **"No space" comes sooner:** at the part that does not fit, not after the whole file arrived.
- **Old downloads stay where they are** and play as before. Nothing moves.
- **Four PRs:** measure → reader → writer → resume. Each one can be reverted alone, in reverse
  order.

**Two questions for Chad**

1. **After a reload or a closed app, should a half-saved download wait for your tap on RESUME?**
   Recommended: **yes, wait for a tap.** The phone may be on cellular now, and DOWNLOAD + QUEUE
   ALL already waits for a second press after a reload.
2. **Can you connect the iPhone 11 to the Mac mini once (about 15 minutes) before the writer PR
   leaves `ui-batch`?** Recommended: **yes.** iOS closes tabs for memory, and no test in the
   sandbox can show that. Without it, the PR says "not measured on iOS".

**Defaults I chose** (say if you want another one):

- Every download writes parts, the direct ones too, because the memory problem is the same.
  Only a download through `/api/audio` can continue after a reload (section 3.4).
- CANCEL, STOP and ✕ delete the saved parts. A failure that a retry can continue keeps them.
- A paused download that nobody touched for 7 days is deleted when the app opens.
- Old downloads are not moved into the new store.

---

## 1. What happens today

Read from `ui-batch` @ 1ef4080. Nothing here was measured yet; PR 1 measures it.

- **`downloadBytes`** (`lib/downloads/downloads-cache.ts`) pushes every chunk into `chunks[]`
  for the whole file, then `new Blob(chunks)` copies them, then one `cache.put` into
  `bmb-downloads-v1` stores the Blob. The put is atomic: a failed or cancelled download leaves
  nothing. The peak is the file plus its copy, about 2× the file (#813's estimate). On WebKit the
  put also reads the body before it stores it, so the peak there may be higher.
- **Pieces (#813):** a proxied download is up to 64 answers of 270 s each. All of them stay in
  memory until the file is whole. EP 020 (222 MB at 94 KB/s) takes about 40 minutes, with the
  whole file growing in the tab. A reload starts again from byte 0.
- **The slow-host rule** (`DownloadSlots`) lets a second download start beside a slow one, so two
  files grow in memory at once.
- **Playback:** `getObjectUrl` does `cache.match(key)` → `res.blob()` → `URL.createObjectURL`.
- **Records:** `BmbDownloadsDB` v1, store `downloads`, one `DownloadRecord` per file. It is written
  after the bytes are stored, so a record means "the whole file is on the device".

## 2. Options considered

| Option | Memory while downloading | Resume after reload | Why not / why |
|---|---|---|---|
| A. `cache.put(key, new Response(stream))`, one streamed atomic put | Chrome and Firefox stream to disk. WebKit reads the whole body into memory before it stores it (not measured) | No | Fixes every platform except iOS, which is where tabs die. |
| B. Parts in the Cache API, then one `cache.put` of the joined Blob | Low while downloading | Possible | The final put reads the whole file again (WebKit), and the disk holds two copies while it joins. |
| C. OPFS file, appended | Low | Yes (file length) | `createWritable()` arrived in Safari only with Safari 26 (2025). Older iOS needs a dedicated worker with `createSyncAccessHandle`. Not checked in the iOS app's WKWebView. A third storage engine for one feature. |
| **D. Parts as Blobs in IndexedDB, kept as the final file** | **Low** | **Yes** | **Chosen.** The feature already uses IndexedDB. Chrome, Firefox and WebKit store a Blob value as its own file and read it back as a file-backed Blob. A Blob joined from such Blobs is a list of references, not a copy. |

Two WebKit faults hit option D, both fixed, both handled:

- **Bug 268037**: Safari 17.0–17.3 private browsing refused any Blob in IndexedDB ("Error
  preparing Blob/File data to be stored in objectStore"). Fixed in 17.4. Handled by the probe in
  3.2: that browser keeps today's path.
- **Bug 292142**: on iOS 18.4.x, reading a Blob from IndexedDB **through an index**, with the page
  open in a second tab, ended the Networking process. Fixed in WebKit in July 2025. Handled by
  design: the parts store has no index, and every read is a primary-key range (3.1).

## 3. Design

### 3.1 Where the parts are stored

A **new database, `BmbDownloadPartsDB`, version 1**, not a new store in `BmbDownloadsDB`.

- **Why a new database:** a `DB_VERSION` bump on `BmbDownloadsDB` is blocked while any tab still
  holds version 1 open, and today's code has no `onversionchange` handler. A tab open since before
  the deploy (an iPhone keeps them for days) would make the new tab fail its open and show
  "Couldn't read your downloads". A new database has nothing to upgrade.
- **Store `parts`:** `keyPath: ['key', 'run', 'index']`, value
  `{ key, run, index, start, bytes, blob, writtenAt }`. **No index**, on purpose (bug 292142).
  All parts of one file are one `getAll(IDBKeyRange.bound([key, run, 0], [key, run, Infinity]))`
  on the store itself.
- **Store `partials`** (PR 4 only): `keyPath: 'key'`, one row per download that is not finished
  (3.4).
- **`run`** is a new `randomId()` for each download run. Two tabs that download the same file
  write two runs, and their parts can never mix. The finished record names its run
  (`partsRun`). The other run's parts are an orphan, and the sweep (3.4) deletes them.
- **On-disk names:** `BmbDownloadPartsDB`, `parts` and `partials` join the list of names that may
  never be renamed (`docs/downloads.md`, "Four names").
- **Both** `openDb()` functions (this one and `downloads-db.ts`) get
  `db.onversionchange = () => db.close()`, so a later version bump is not blocked by these tabs.

### 3.2 Writing (PR 3)

`downloadBytes` keeps its network loop as it is: direct first, `/api/audio` on a throw, the
pieces, `pieceMatches`, `resumeVerdict`, every message. Only what it does with the bytes changes.

- **A buffer of at most `PART_BYTES` (8 MiB)** replaces `chunks[]`. The buffer is written as one
  part when it is full, at the end of every piece, and at the end of the file. A part is
  `new Blob(buffer)` put in its own transaction, awaited until the transaction **commits**
  (`oncomplete`, as `withStore` already does, because a quota failure arrives as the transaction's
  `abort`). Then the buffer is empty again.
- **The read waits during a write.** The network stream buffers in the browser meanwhile (TCP
  backpressure). A write of 8 MB is expected in the tens of milliseconds; PR 3 measures it.
- **Memory per download:** one buffer plus one Blob in transit, about 16 MiB. Two downloads at
  once, about 32 MiB. Today: about 450 MB and 900 MB for a 222 MB file.
- **`MAX_DOWNLOAD_BYTES` stays on the bytes received.** An endless source now fills 600 MB of disk
  instead of memory, then stops, and its parts are deleted.
- **The guard that replaces the atomic put.** The `DownloadRecord` is written only after
  `partsVerdict` (a new pure rule) says the parts are whole: indices `0..n-1`, the first starts at
  0, each starts where the one before ended, and the sum equals the stated total (or, with no
  stated length, the bytes of a body that ended cleanly, as today). A record still means "the
  whole file is here". Nothing reads a part without a record (3.3), so a half-written file is
  never a ✓ and never plays.
- **New record fields, all additive** (no `DB_VERSION` bump, per `downloads-db.ts`):
  `store: 'parts'`, `partsRun`, and `storedType` (the type that today travels on the cached
  Response's `content-type`; the same decision, moved into the record).
- **A record write that fails** deletes the run's parts (today it deletes the cached bytes).
- **In PR 3, every end that is not success deletes the run's parts.** PR 4 keeps the parts of an
  end that a retry can continue (3.4).
- **The probe.** The first download of a session stores and deletes a 1-byte Blob in `parts`. A
  failure that is not a quota error (old private mode, a blocked IndexedDB) sends this session to
  today's in-memory path and one `cache.put`. No browser loses downloads because of this change.

### 3.3 Reading and playback (PR 2)

- **`getObjectUrl(key, record)`**: a record with no `store` field reads `bmb-downloads-v1`, exactly
  as today. A record with `store: 'parts'` reads its run's parts with one primary-key range,
  checks them with `partsVerdict` against `sizeBytes`, and returns
  `URL.createObjectURL(new Blob(blobs, { type: storedType }))`.
- **No copy.** The joined Blob is a list of references to the part files, and the media element
  reads byte ranges from them. That is expected on Chrome; on WebKit it is to be measured (PR 1's
  WebKit run, and Q2).
- **A failed verdict or a missing part is an eviction**, the ordinary state of
  `docs/downloads.md` ("Eviction is expected"): `forgetEvicted`, delete the run's parts, stream.
- **The player gets one fallback.** A media error on a local source whose record has
  `store: 'parts'` attaches the enclosure URL once, and logs `src.localfail`. Today a local Blob
  that fails shows the audio error. This covers a joined Blob that WebKit will not seek, and a
  replay after "delete after playing" whose part files are gone. (`docs/downloads.md` measured that
  replay only after a `cache.delete`, in Chromium.)
- **Covers, chapters and transcripts do not change.** They are small and stay in the Cache API.

### 3.4 A half-saved file (PR 4)

**The row.** `partials` holds `{ key, run, record, sourceUrl, proxied, total, validator,
heldBytes, startedAt, updatedAt, state, error?, reason? }`. `record` holds the `DownloadRecord`
fields taken at the press, **`episodeId` included**: it is a money key (`downloadEpisodeId`), and a
RESUME from `/downloads` rebuilds the episode from it. The row is written with the first part and
updated in the same transaction as every later part.

**`heldBytes`** is the contiguous prefix of committed parts, never their sum. The bytes still in
the buffer are lost on a reload, at most 8 MiB.

**What can continue.** A download can resume only when its answer came through `/api/audio` with a
validator and a stated total: the same test as a piece today (`resumeVerdict`, `pieceMatches`). A
direct download (the host sends CORS) has no readable `ETag` or `Content-Range`, so after a reload
it starts again from 0, as today. Its parts still keep its memory low. The proxied downloads are
the slow ones (40 minutes for EP 020), so they are where a reload costs the most.

**What each end keeps** (`partialEndVerdict`, a new pure rule, pinned):

| End | Saved parts |
|---|---|
| CANCEL, STOP, ✕, DELETE | deleted |
| reload, closed tab, page discarded or crashed | kept, if it can continue |
| the connection broke after `PIECE_ATTEMPTS` | kept, if it can continue |
| no space (3.5) | kept, if it can continue |
| the host sent nothing (`no-progress`) | kept, if it can continue |
| the episode changed on its host | deleted |
| the host cannot continue, or no validator | deleted |
| `MAX_PIECES` reached ("Play it online") | deleted |
| over `MAX_DOWNLOAD_BYTES` | deleted |

**How it is shown.**

- At hydrate, a row in `partials` with no download running in this tab is **paused**. If another
  tab holds its Web Lock (below), it reads "Downloading in another tab" instead.
- **The row's control** gets a `paused` status. It stays outlined, puts the saved percent in the
  same fixed-width slot (so nothing in the cluster moves, `docs/downloads.md`), and its
  accessible name is "Resume download, 104 MB of 222 MB saved". A press resumes.
- **`/downloads`** gets a "Not finished" group above the list: the title, "104 MB of 222 MB
  saved", the failure's own sentence when there is one, RESUME and DELETE. DELETE ALL includes
  these rows. The Library total counts the saved bytes, which the browser already counts.
- **DOWNLOAD ALBUM and DOWNLOAD + QUEUE ALL** count a paused track as not on the device, at a cost
  of `total − heldBytes`. A second press resumes it. `albumPlan` and `newEpisodesBatchPlan` get
  vectors for this.

**How it resumes.**

1. Take the Web Lock `bmb-dl:<key>` with `ifAvailable` (Safari 15.4+, Chrome 69+, Firefox 96+).
   Not granted: another tab runs it. No Web Locks in this browser: start a new run from 0, never
   a second writer on one run.
2. Room check for `total − heldBytes` (3.5).
3. Ask `/api/audio?from=<heldBytes>`. `pieceMatches` against the stored total and validator.
   `changed`: delete the parts, and say "The episode changed on its host while it downloaded.
   Retry it." (the existing words). The next press starts from 0.
4. Go on with the same loop as 3.2.

**RETRY on a failure that can continue is a resume.** The messages that say "Retry it." become
true, and the comment on `brokeOffMessage` ("A retry starts from the beginning") changes.

**Cleanup at hydrate.**

- A paused row not updated for 7 days: delete it and its parts.
- A run that no record and no `partials` row names, and whose newest part is older than 1 hour:
  delete it. The hour protects a run that another tab is still writing (a slow host writes a part
  about every 90 s at 94 KB/s). In PR 3, before `partials` exists, the same sweep runs on the
  record and the hour alone.

### 3.5 Space and the "No space" path (#816)

- **Before the first byte:** `roomVerdict(estimate, expectedBytes)`, unchanged. On a resume:
  `total − heldBytes`, because the saved bytes are already in `usage`.
- **When the headers arrive:** the second check, unchanged.
- **New: in the middle of the file.** A part's transaction aborts with `QuotaExceededError`
  (`isQuotaError`). The download cancels the network read at once and throws
  `DownloadRefused(noSpaceMessage(estimate, total − heldBytes), 'no-space')`. `refuseWaiting`,
  the batch's `stop-no-room` and `<NoSpaceLink>` act on `reason: 'no-space'`, so they work with no
  change. The gain: the data stops at the part that did not fit. Today the whole file is
  downloaded first, then refused.
- **A store error that is not the space** keeps `storeFailedMessage(name)`, as today.
- **The saved parts of a no-space refusal:** deleted in PR 3; kept in PR 4 when the download can
  continue, and listed with their size and DELETE, so the listener decides what to free.
- **iOS 17 and later** give one site up to about 60% of the disk in Safari and in the Home Screen
  app, and up to about 15% in an app that embeds WebKit, which is the iOS app (Capacitor). So the
  iOS app says "No space" sooner. `estimate()` reports it, and the #816 sentence carries the
  numbers. **Before iOS 17** there is no estimate (`'unknown'`), so the refusal arrives at a part
  write: still earlier than today.

### 3.6 Platforms

- **iOS Safari, the Home Screen app and the iOS app** all run WebKit. A tab closed for memory is
  what 3.2 removes (to prove: Q2). A page iOS discards in the background (no `pagehide`,
  `docs/ui.md`) loses all progress today; after PR 4, a proxied download keeps its parts. Safari
  does not grant `persist()`. Eviction drops the whole origin, records and parts together, and
  3.3 already treats that as ordinary.
- **The Android app is a TWA**, so it runs Chrome (`docs/android.md`), not Capacitor. Chrome freezes
  a hidden page after about a minute (#793's log), and the download goes on when the app comes
  back: unchanged. A page Android kills for memory now keeps its proxied parts.
- **Desktop Firefox** (where EP 020 failed) stores IndexedDB Blobs as files, and its quota errors
  already pass `isQuotaError`.
- **The service worker** does not change. It deletes only `bmb-sw-*` caches and never touches
  IndexedDB.

### 3.7 Migration and rollback

- **No bytes move.** A record with no `store` field reads `bmb-downloads-v1` for as long as it
  exists. Rewriting hundreds of megabytes on a phone gives the listener nothing for a file that is
  already saved, and on WebKit the read of a whole cache entry is the memory peak this plan
  removes. DELETE and DELETE ALL clear both stores.
- **Rollback order.** The reader (PR 2) ships before the writer (PR 3). A revert of PR 3 then
  leaves every parts download playable. **Never revert PR 2 while PR 3 is live:** the old reader
  cannot see parts, so every parts download would read as evicted and its parts would stay on
  disk, unreachable. Revert PR 4, then PR 3, then PR 2.

## 4. Test plan

### Pure pins (`check:downloads`, `download-rules.ts`, import-free)

- `partsVerdict`: whole; a gap; an overlap; first start not 0; a duplicate index; out of order;
  sum not equal to the size; no parts. The naive "sum of `bytes` equals the size" accepts a gap
  plus an overlap of the same length: that pair is a vector.
- `heldBytes`: the contiguous prefix, never the sum.
- `partialEndVerdict`: every row of the table in 3.4.
- The resume room check charges `total − heldBytes`, never `total` (the naive one charges twice).
- `albumPlan` / `newEpisodesBatchPlan` with a paused track: counted, charged at the rest.
- `PART_BYTES` below `MAX_DOWNLOAD_BYTES`, and the part count it allows.

### Browser tests (`scripts/cdp.mjs`, Chrome started `--mute-audio`)

- **New `e2e:dlmemory` (PR 1).** Linux only. A host on 127.0.0.1 with CORS writes a generated
  300 MB body, at full speed and at 2 MB/s. The script reads `VmRSS` from `/proc/<pid>/status` of
  every process of this run's Chrome profile every 250 ms, and prints the peak rise of the
  renderer and of all processes for: one download; two at once; playing the stored file and
  seeking to 90%. PR 1 records today's numbers in `docs/downloads.md`. PR 3 must show a renderer
  rise of at most 64 MB and an all-process rise of at most 96 MB for the 300 MB download (proposed
  limits; PR 1's numbers set them). The direct path is the one measured: the proxied path runs the
  same buffering code, and `/api/audio` refuses a loopback host (`safeFetch`).
- **The same script on WebKit**, through Playwright WebKit installed in the sandbox
  (`WebKitWebProcess` plus `WebKitNetworkProcess`). It is not iOS: no jetsam, other limits. It
  answers three questions before PR 3: how big today's WebKit peak is, whether an IndexedDB Blob
  stays file-backed, and whether a joined Blob plays and seeks.
- **`e2e:audiopieces`** (PR 3, PR 4): parts grow in `BmbDownloadPartsDB` while no record exists;
  the stored file's SHA-256 equals the host's. PR 4: `Page.crash` mid-file leaves a paused row
  with its saved bytes; RESUME asks the route for exactly `from=<heldBytes>`; the SHA-256 matches;
  a validator that changed across the reload says "changed" and leaves 0 parts; CANCEL leaves 0
  parts.
- **`e2e:storagefull`** (PR 3, PR 4): `Storage.overrideQuotaForOrigin` so the store fills in the
  middle of a file. The refusal comes before the file's end (bytes asked for are fewer than the
  total), with the numbers and the link, and the downloads waiting behind it are refused
  unstarted. PR 4: a delete, then RETRY, resumes and the SHA-256 matches.
- **`e2e:downloads`** (PR 2, PR 3): a seeded old-format download plays (a `blob:` source the
  decoder read) and deletes; a parts download plays, seeks into its last part, and replays after
  "delete after playing"; DELETE ALL empties both stores; a parts record with a missing part
  streams and is forgotten.
- **`e2e:downloadsread`** (PR 2): `BmbDownloadPartsDB` that will not open does not hide the
  library; a parts record streams.
- **Unchanged and must pass:** `e2e:newbatch`, `e2e:album`, `e2e:slowdl`, `e2e:audioproxy`,
  `e2e:playsource`, `e2e:speed`. These read `bmb-downloads-v1` or `BmbDownloadsDB` to prove a file
  is stored whole; PR 3 moves that read into one helper (`scripts/dl-storage.mjs`) that reads
  either store. The fake backend that `e2e:downloads` injects (`DownloadsBackend`) grows the same
  functions.
- **PR 4 UI:** the paused row and the "Not finished" group at 390 and 1280 (`SHOTS=`), no sideways
  scroll at 390 × 844 with CDP device emulation, every target at least 24 × 24.

### What only a real device shows

- **iPhone 11 (Q2):** Web Inspector › Timelines › Memory during a 222 MB proxied download in
  Safari and in the iOS app; then play it and seek to 90%; a background discard mid-file, then
  RESUME. Without it, each PR body says "not measured on iOS".
- **Pixel 6 (TWA):** the Chrome engine, which emulation covers, except a real low-memory kill.
  Not asked for.

## 5. PR split

| PR | What | Risk | What guards it |
|---|---|---|---|
| **1. Measure** | `e2e:dlmemory`, today's numbers (Chrome, WebKit) in `docs/downloads.md`, its row in `docs/testing.md`. No app change. | None for listeners. A wrong method would mislead PR 3. | The method is written in the script header; the WebKit numbers decide whether PR 3 goes ahead as planned. |
| **2. Reader** | `lib/downloads/downloads-parts.ts`, `partsVerdict`, the `store: 'parts'` branch of `getObjectUrl`, parts in DELETE / DELETE ALL / the sweep, the player's local → network fallback, `onversionchange` on both databases. Nothing writes parts yet. | Low. The fallback touches every local play. | `e2e:downloads` plays an old-format download as before; seeded parts play. |
| **3. Writer** | Parts as they arrive, the probe and its fallback, "No space" in the middle of a file, `partsVerdict` before the record. | Medium to high: the bytes of every new download. | SHA-256 in the e2e, `partsVerdict` at the end and at play, the memory limits from PR 1. |
| **4. Resume** | `partials`, the paused state, RESUME and RETRY from the saved bytes, Web Locks, "Not finished" on `/downloads`, album and batch costs, the 7-day cleanup. | Medium: resume correctness, a new status in every surface that reads `DownloadState`. | `pieceMatches` on every resume, one run per writer, the reload e2e. |

- **Base:** `ui-batch` while #812, #813 and #816 are only there; `main` after Chad merges the
  batch. Every PR runs the review gate (`checks.sh`), and 2–4 touch UI, so they go to `ui-batch`
  in any case.
- **Rollback:** in reverse order only (3.7).
- **Other risks to watch:**
  - WebKit may load an IndexedDB Blob into memory when it reads it. Then playback memory stays
    as it is today (it is not made worse), and only the download peak improves. PR 1's WebKit run
    and Q2 tell.
  - iOS may not seek in a joined Blob. The player's fallback streams instead; PR 1's WebKit run
    and Q2 tell.
  - IndexedDB writes slower than the network on an old phone: the read waits; no byte is lost.
  - A new `paused` status reaches `albumTrackState`, the batch plan and the download control. The
    pins in section 4 cover each one.

## 6. Docs that change with the code

- `docs/downloads.md`: "The three modules" (add `downloads-parts.ts`); "Four names that may never
  be renamed" (add `BmbDownloadPartsDB`, `parts`, `partials`); "A slow proxied download, in
  pieces" (the memory bullet and "What it costs"); "One at a time" ("What it costs": two files in
  memory); "Eviction is expected"; "What is deliberately not here" (resuming across a reload).
- `docs/testing.md`: the `e2e:dlmemory` row.
- The header comments of `downloads-cache.ts` ("CACHE API, NOT INDEXEDDB … atomicity") and of
  `DownloadManager` (two files in memory), and `brokeOffMessage`'s comment.
- `CLAUDE.md`: no change expected. Its table already sends `lib/downloads/` to `docs/downloads.md`.

## 7. Not in this plan

- **Resuming a direct download after a reload.** It needs the host to expose `ETag` or
  `Content-Range` to the page, and most hosts do not. Later, if asked.
- **Downloading in the background.** Background Fetch is Chrome-only, and iOS has nothing like it.
- **Moving old downloads into parts** (3.7).
- **OPFS** (section 2).

## Sources read for this plan

- `CLAUDE.md`, `docs/downloads.md`, `lib/downloads/*`, `app/api/audio/route.ts`,
  `components/player.tsx` (the local-source branch), `lib/native/platform.ts`,
  `docs/android.md`, on `ui-batch` @ 1ef4080.
- Project notes: the roadmap has no download item. The research folder is not in the sandbox
  (it is git-ignored and lives on the Mac mini), so it was not read.
- WebKit: "Updates to Storage Policy" (https://webkit.org/?p=14403); bug 268037 and bug 292142
  (https://bugs.webkit.org/show_bug.cgi?id=268037, https://bugs.webkit.org/show_bug.cgi?id=292142);
  `createWritable()` in Safari 26 (WebKit bug 231706, MDN
  https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable).
