# Downloads

Read this before editing anything under `lib/downloads/`, the download button, or
the `/downloads` page.

Downloads are **supplementary, for low bandwidth**. The listener presses a button
while they have signal, keeps listening to something else, and plays that episode
later from local bytes. This is not an offline-first app and the feature is not
trying to become one.

---

## The measurement that shaped the whole design: most hosts send CORS, and some do not

> **Corrected 2026-09-20.** This section used to end "five of five, so hosts send it".
> The sample was five **commercial** hosts and a CORS-enabled redirect chain, and it
> generalised to a population it did not cover. An iPhone found the gap.

`<audio src="https://host/ep.mp3">` needs no CORS header. `fetch()` of the same URL
does. The obvious fear is therefore that most podcast hosts would refuse a download,
and that the app would need a server-side audio proxy the way StableKraft does
(`/api/proxy-audio`, plus a hand-maintained domain allowlist deciding proxy-first
versus direct-first per host).

Five real enclosures were tested on **2026-09-09**, with
`Origin: https://boostmebitch.com`:

| Host | `Access-Control-Allow-Origin` | `Accept-Ranges` |
| --- | --- | --- |
| Homegrown Hits (self-hosted) | `*` | bytes |
| Megaphone behind `www.podtrac.com` | `*` | bytes |
| Simplecast behind `dts.podtrac.com` + two more redirects | echoed our origin | bytes |
| archive.org | `*` | bytes |
| Fountain (a `musicL` album track, 53 MB `.wav`) | `*` | bytes |

### What the iPhone found

Reported 2026-09-20: *"Can[']t download the latest Mutton, Mead & Music episode"*,
with a screenshot of the `⋯` menu showing **"Could not reach mmmusic.show to download
this episode."** — beside a transport happily playing that very episode. The same
report added *"Chad and reeds podcast and OBDM just fine"*, which is the shape of the
answer: it is per-host, not per-app.

Re-measured that day, same `Origin` header:

| Host | `Access-Control-Allow-Origin` | Download |
| --- | --- | --- |
| `op3.dev` (the OP3 prefix) | `*` | works |
| libsyn, megaphone, transistor, buzzsprout | sent | works |
| **`mmmusic.show`** (Apache, 90 MB `audio/mpeg`) | **absent** | **fails** |
| `anchor.fm` | absent | fails |
| `mp3s.nashownotes.com` (the origin *behind* op3.dev) | absent | fails |

That last row is the whole lesson in one line: **the same audio downloads through the
OP3 prefix and not from its own origin.** The 2026-09-09 sample happened to reach
every file through a commercial host or a CORS-enabled redirect, so it measured the
prefixes rather than the publishers. Self-hosted shows are the gap, and V4V podcasts
are disproportionately self-hosted.

**The feed offers no way out for this case.** `mmmusic.show`'s feed carries no
`<podcast:alternateEnclosure>` — zero occurrences — so there is no second source to
fall back to, and using the OP3 prefix ourselves would forge somebody else's
analytics.

### The proxy was refused on three grounds, and then the minority showed up

The original argument said: *"If that minority ever turns out to matter, adding a
proxy is a real option; adding one before it matters is paying all three costs for
nothing."* **It turned out to matter on 2026-09-20**, so the option was taken. The
three costs, and what each one actually came to:

| Objection | Answer |
| --- | --- |
| **SSRF surface** — a feed-supplied URL fetched server-side | `safeFetch` is what this repo already points at that shape, for `/api/transcript`, `/api/chapters` and `/api/art`. It re-validates every redirect hop and re-resolves each hostname. |
| **Audio bytes through our host** — 90 MB an episode | Real, and the only genuine cost. Bounded three ways: **the direct path still takes every host that allows it**, so op3.dev, libsyn, megaphone, transistor and buzzsprout never touch the route; `MAX_DOWNLOAD_BYTES` caps one file; a client may take 6 whole files' worth of stated bytes a minute, in at most 60 requests (`lib/downloads/audio-limit.ts`; until 2026-12-08 it was 6 requests a minute, which refused an album). **An answer that states no length, or has any `Content-Encoding`, is charged a whole file**: `fetch` decodes an encoding, so its stated length is the compressed size (the rule `proxyBodyLength` applies to the length the route promises; `check:audiolimit` holds the two in agreement). It is paid **once per download** — playback is from the blob and never returns to the network. |
| **An allowlist that drifts** — StableKraft's two lists went out of sync at 16 entries versus 14 | **There is no allowlist.** The trigger is the browser's own refusal, so there is nothing to maintain and nothing to drift. |

**The shape is `lnurlFetch`'s, not a new one.** `lib/v4v/lnurl-fetch.ts` tries the
provider directly and falls back to `/api/lnurl` only when the browser *throws* —
on the money path, with CLAUDE.md's blessing. `downloadBytes` now does exactly that
with `/api/audio`, and the direct `mode: 'cors'` fetch is untouched.

**Every direct failure is retried through us, and the probe is NOT a gate.** The
first version retried only a host whose `no-cors` HEAD resolved, to keep an
offline device off our server. That protected nothing — an offline device cannot
reach our server either, so its retry fails locally for free — and it cost real
downloads. Reported 2026-09-28 from Android: *"No connection — this device could
not reach dts.podtrac.com."* on LINUX Unplugged, over a transport playing that
episode, and "a lot". The HEAD rejects on hosts that are up: one that refuses HEAD
(`op3.dev` does), a redirect hop to `http:` (a blocked mixed-content fetch, while
`<audio>` is auto-upgraded), a redirect chain slower than the probe's 6 s. Each
was a download the proxy would have saved, refused with a sentence that sent the
listener to check a signal that was fine. The probe now runs only after
`/api/audio` ALSO throws, and only to choose between "No connection" and "Could
not reach this app's server".

### Why not the service worker

The alternative was `mode: 'no-cors'` plus a worker serving the opaque response. It
costs no server bandwidth, and it is very likely broken on the one platform this
fix is for: **iOS Safari plays media with byte-range requests and expects `206
Partial Content`, and an opaque response can never produce one** — its body is
unreadable by definition, which is the same reason
`URL.createObjectURL(await res.blob())` cannot consume it (see `storeArt`'s note).

Taking the readable route keeps everything downstream unchanged:

| | `no-cors` + worker | `/api/audio` |
| --- | --- | --- |
| Progress bar | gone — size unreadable | works |
| Room pre-check | gone | works |
| `MAX_DOWNLOAD_BYTES` | unenforceable | works |
| A cached 404 page | indistinguishable from audio | caught — the route answers 404 |
| iOS playback | range requests, unproven | the blob URL it already uses |
| Safari quota | pads opaque entries | true size |

**Measured in a real browser on 2026-09-20, 8/8**, against the episode from the
report: the direct `cors` fetch throws, the `no-cors` HEAD resolves, `/api/audio`
answers `200` declaring `90,022,193` bytes, the body reads, the first three bytes
are `ID3` rather than an error page, and it becomes a `blob:` URL.

**Re-measure before you conclude a host is broken.** `curl -sIL -H 'Origin: …'` on
the enclosure answers this in one command.

### Four rules for `/api/audio`

- **The catch LOGS the message and returns a constant.** `assertSafeFetchUrl` names
  the host it rejected, so reflecting it would turn the route into an oracle
  answering "is this address internal?" for any URL a caller cares to test. This is
  CLAUDE.md's rule about a route's 500, and the first draft of this route broke it —
  caught by driving `169.254.169.254` and `127.0.0.1` through it and reading the
  body.
- **`Content-Type` is `application/octet-stream`, never the upstream's.** The client
  only ever makes a Blob of it, and reflecting a hostile host's `text/html` would
  let it execute in *our* origin, which holds the NWC credential and the nsec. Same
  reasoning `/api/transcript` states for its `text/plain`.
- **`maxDuration = 300`, and a slow file comes in PIECES.** A download used to be one
  long streamed response, and 90 MB at 300 KB/s is 300 s — but the largest episodes
  here are 200 MB and more, so a host under about 700 KB/s never fitted. **It was hit
  on 2026-12-05** (Chad, Firefox): a 222 MB episode from a host with no CORS, at about
  94 KB/s, went red at 28 MB, and the runtime log of the `ui-batch` deploy held four
  "Task timed out after 300 seconds" lines. The fix is the one this bullet always
  named, range-chunked requests from the client, and Chad accepted its cost ("do the
  Vercel pieces for slow episodes"): see "A slow proxied download, in pieces" below.
  `PROXY_TIME_LIMIT_MS` mirrors this export; `check:downloads` compares the two.

### A slow proxied download, in pieces

The route ends its own answer at `PROXY_PIECE_MS` (270 s from the request's arrival,
30 s under the limit), and the client asks for the rest with `?from=<bytes it
holds>`. The rules are in `download-rules.ts` ("A slow proxied download, in pieces"),
pinned by `check:downloads`, `check:audiowire` and `e2e:audiopieces`:

- **The route's own end is a TIMER** (`endPieceAt`), not a clock check per chunk: a
  stalled host sends no chunk, and the check would never run.
- **It ends CLEANLY only when the answer stated a length.** The client counts a short
  body and continues. With no stated length a clean end would read as a whole file
  and be stored cut, so the stream ERRORS instead, as `capBytes` does.
- **The host is asked for `Range: bytes=N-` built from the parsed number**
  (`parseResumeFrom`: digits only, no leading zero, under `MAX_DOWNLOAD_BYTES`), and
  with `Accept-Encoding: identity` on every request: a range counts ENCODED bytes and
  `fetch` decodes. Only a `206` whose `Content-Range` starts at exactly `N`, with a
  known total and no `Content-Encoding`, is passed on (`pieceVerdict`); anything else
  is answered `416`, which the client reads as "this host cannot continue". The `413`
  test reads the WHOLE file's total, not the piece's length.
- **A piece joins only the file it belongs to.** Every answer carries
  `X-Range-Start`, `X-Total-Length` and `X-Source-Validator` (a strong `ETag`, else
  an HTTP-date `Last-Modified`, short and printable, `sourceValidator`). The client
  takes the total and the validator from the FIRST answer and refuses a piece whose
  start, total or validator differs (`pieceMatches`): "The episode changed on its
  host while it downloaded." **No validator, no resume**: a length alone cannot tell
  an edited episode from the same one. **The bytes are counted against the total
  both ways**: a host whose 206 sends more than its `Content-Range` says ran past
  the file, and the same words refuse it (`endedLong`). Nothing else would: Next
  strips `Content-Length`, so the browser does not count a body, and the first
  version caught only a SHORT file and stored a longer one as whole (#813's
  security review).
- **A short end and a broken read continue the same way.** A piece request that meets
  our own 429 (the 6/min limit is shared with every proxied download) or a failed
  fetch waits `PIECE_RETRY_MS` and asks again, `PIECE_ATTEMPTS` times in all, so what
  is held is not thrown away on the first refusal. `MAX_EMPTY_PIECES` pieces in a row
  with no byte, or `MAX_PIECES` in all, end it (`resumeVerdict`).
- **What it says when it cannot go on** (`stoppedShortMessage`): a host that cannot
  continue, after a whole piece, is "too slow to download through our server, and it
  cannot continue a download. Play it online." A younger short end keeps "Retry it."
  An answer with NO stated length that the route ended at the piece limit arrives
  as a broken read, not a short one, and says the same "too slow" words
  (`brokenReadMessage`): with no total there is no next piece, and "The
  connection broke… Retry it." would send the listener round the same loop.
- **Each piece goes to disk as it arrives** (since PR 3 of #821: "A download
  stored as parts"); a piece ends on a part's edge. Nothing partial is ever a
  download: the record is written after the last part. A download the page
  lost goes on from the byte its parts reach at the next open ("A download that
  outlives its page"); a failure deletes its run unless that end keeps it.

**What it costs.** One function run of up to 270 s per piece, and the file's bytes
once: EP 020 (222 MB at 94 KB/s) is about 9 runs. A host fast enough for one run
still takes one. **And memory**: such a file used to die at 28 MB; then the whole of
it was held in the tab for as long as it took (about 40 minutes for EP 020), beside a
second download if the overlap started one, before the `Blob` and the `put` copied
it. Chad approved the plan that writes it to storage as it arrives instead (#821),
and its third PR does: the tab now holds at most one 8 MiB part per download.
Whether iOS Safari keeps a tab alive through either was NOT tested.

- **The length travels on `X-Expected-Length`, never on `Content-Length` alone.**
  Next 15.5.29 drops `content-length`, `content-encoding` and `transfer-encoding`
  from every route handler's response (`FORBIDDEN_HEADERS` in
  `next/dist/server/send-response.js`, its fix for GHSA-pc58-hwjq-p385), and
  16.4.5, 16.4.6 and the 16.5 canary do too — so pinning 15.5.28 only waits for
  the next security release. From #662 (2026-11-22) production answered this route
  with no length: no progress bar, no second room check. Measured on a local
  `next build && next start` that day: 15.5.28 sent `content-length: 8945229`,
  15.5.29 sent `Transfer-Encoding: chunked` and nothing else, and every other route
  answered the same on both. `audioProxyHeaders` (`download-rules.ts`) sets both
  headers; `statedDownloadBytes` reads ours first. **The client also COUNTS**
  (`endedShort`): with `Content-Length` on the wire the browser refused a body
  that ended short by itself, and with chunked framing a clean early end is a whole
  body to it. A body that ERRORS mid-stream still fails at the socket (Next
  destroys it, measured on both versions). `check:audiowire` drives Next's real
  `sendResponse` over a socket and fails when the length stops reaching the client.

---

## The three modules, and which one may hold a rule

```
download-rules.ts    pure decisions, IMPORT-FREE, pinned by check:downloads
downloads-cache.ts   bytes      → the network, then parts; or Cache API (one entry per file)
downloads-parts.ts   bytes      → IndexedDB BmbDownloadPartsDB (one Blob per part)
downloads-db.ts      metadata   → IndexedDB BmbDownloadsDB
download-manager.ts  orchestration only
```

A record's `store` says which of the two byte modules holds its file: `'parts'`,
or absent for the Cache API (see "A download stored as parts"). `downloadBytes`
(`downloads-cache.ts`) is the one writer of both.

`download-rules.ts` is import-free because `scripts/check-downloads.mjs` loads the
**shipping** module under `node --experimental-strip-types`. Nothing else here can
be loaded that way — `download-manager.ts` imports `../util`, which plain Node
cannot resolve without an extension — so **anything in the manager that starts to
look like a rule belongs down in the leaf**, or it becomes unpinnable at the moment
it starts to matter.

That import-free constraint costs exactly one thing, deliberately: `isDownloadable`
carries its own copy of the HLS test rather than calling `isHlsUrl` (`lib/util.ts`),
which is the app's one answer everywhere else. A second copy drifts, so
`check:downloads` has a section asserting the two agree about a list of URLs
including the near-misses (`notes-about-m3u8-files.mp3`,
`ep.mp3?next=stream.m3u8`). **If that section fails, `isHlsUrl` moved and this file
follows it — never the other way round.**

### Five names that may never be renamed

`BmbDownloadsDB` (+ its `downloads` store), `BmbDownloadPartsDB` (+ its `parts`
and `partials` stores), `bmb-downloads-v1`, `bmb-downloads-art-v1` and
`bmb-downloads-doc-v1`. These are on-disk identifiers. Renaming one migrates nothing: it points the app at storage nothing
ever wrote, so every existing download reads back as never having existed while
its bytes stay on disk, unreachable and uncountable. Guard comments sit at all
five declaration sites. The doc bucket was the one this section forgot, and it
is the easiest to forget: it arrived a phase later than the other two and it is
the only one keyed by THIS app's own request URLs rather than by a download key.

`DB_VERSION` may only be raised with an **additive** `onupgradeneeded`; never
`deleteObjectStore`. Adding a field to `DownloadRecord` needs no bump at all,
because IndexedDB stores whole objects.

---

## `downloadKey` must be idempotent, and that is the whole feature

`downloadKey(downloadKey(u)) === downloadKey(u)` for every input. The play-side call
is sometimes handed a URL that has already been through here, so a key that changes
on re-derivation produces a download that **exists on disk and can never be found** —
with no error anywhere, because both halves believe they are correct. The listener
paid for the file, and pays again on the connection they downloaded it to avoid.

Every normalization changes **no bytes on the wire**: the URL it returns fetches
exactly what the input would have. That is the admission test for adding another one.

- `http:` → `https:` — the app is https-only, so the http form would fail anyway,
  and a feed that switched mid-life does not orphan what it already wrote.
- The fragment is dropped — never sent to the server, so two URLs differing only by
  one name the same resource and must not download twice.
- A literal space is encoded, because `fetch()` encodes it too. Disagree here and
  the save key and the play key differ.
- **An analytics redirect is NOT unwrapped.** `podtrac.com/pts/redirect.mp3/…` and
  `op3.dev/e/…` are part of the URL the host will serve, and a signed CDN URL
  underneath one is not ours to rewrite. StableKraft unwraps `op3`; this does not,
  and the difference is that StableKraft keys music tracks that appear under both
  forms while this app keys episodes that do not.

Anything that is not an absolute http(s) URL returns `null`. The scheme test is an
**allowlist**, never a denylist of bad schemes — the same rule `safeUrlAttr` is
under, for the same reason.

---

## A video is downloaded as its audio file

An item whose main file is a VIDEO is saved as its audio `<podcast:alternateEnclosure>` when it has
one (`episodeSound`, `lib/util.ts`; docs/ui.md, "An item whose MAIN file is a video"). Homegrown
Hits 164 is a 7.5 GB mp4 beside a 235 MB MP3, and nobody presses DOWNLOAD for the first. With no
audio file the video itself is saved, as before, and its picture plays from the device.

- **The key, the size on the button, the room check and the request are all of that one file**
  (`keyFor`, `sizeHint`, `recordBase`), pinned by `check:mainvideo`. The button's name says "the audio
  of", and the row on `/downloads` "audio only": the picture is not on the device.
- **A button can hold an episode that names another file than its download.** Podcast Index's episode
  says "video", and the press saves the MP3 that the feed names. `storedKeyFor` therefore also finds a
  download that waits, runs or failed by the item guid (`unfinishedKey`, with the feed check of
  `recordFor`). The first version looked by the file only, and the button of a 235 MB download stayed
  idle: no percent, no cancel, no error (review of #1034).
- **A press goes on with another file's unfinished row in two cases only:** the video's own saved bytes,
  or the MP3 of that video while its feed is not read. Else it takes the file that the episode names
  now. `goesOnWith` is the one answer, for the press, the button, the cost and STOP: with the rule in
  `download()` alone, STOP of DOWNLOAD + QUEUE ALL stopped the old row and the new download went on (`e2e:newbatch` 12b). Going on with any row that the
  guid found asked a feed that had moved its file for the old, dead address at every press (same
  review; `e2e:mainvideo` section 15). The row must be of the same feed: two feeds can list one video.
- **A press that takes another file removes the item's stopped rows with no bytes to go on with**
  (`dropReplaced`). Such a row starts again at the next open, and the 7.5 GB video came after its MP3.
  It asks the disk inside the file's lock first: another tab may have finished that file, and nobody pressed DELETE.
- **A copy of a video item that the element refuses streams once, from any store** (`localFailedKey`),
  as a parts download does. Before that a broken copy marked the MP3 on the host as gone and played nothing.
- **The record keeps the episode's own enclosure in `mainFile`** (a new optional field, so no
  `DB_VERSION`), and `dbRowToEpisode` puts it back with the MP3 as its audio alternate. Without it a
  row on `/downloads` came back as another item: no 📺 Video, and a clip made there would name the MP3.
- **`holdsSound` says that the copy here is the sound.** The item then starts with the sound, not with
  the picture, which would stream gigabytes over a download made to avoid that. A video downloaded
  BEFORE this rule is still a video: it starts with its picture, and 🎧 Audio plays its own sound.
- **An episode that Podcast Index built says only "video"**, so `download()` asks its feed first
  (`withSoundFile`, the read the player makes), one feed at a time, and reads as queued meanwhile.
  A read that is cancelled, or takes over 10 s, does not hold back the next one (`ASK_TURN_MS`).
  Before the press its button names the size of the video.
  DOWNLOAD + QUEUE ALL adds up the same sizes before it starts, so it can say "no room" for such a row.

---

## A live item is never downloadable, whatever its status

`isDownloadable` refuses **every** `<podcast:liveItem>`, not just `status="live"`,
and this rule was written against a real feed rather than a hypothesis.

Measured 2026-09-09: Homegrown Hits episode 150 sat at `status="pending"` with
the enclosure `https://stream.bowlafterbowl.com/listen/bowlafterbowl/stream.mp3`
— an **endless icecast stream**. It ends in `.mp3` and answers 200, so nothing
about the URL says "not a file". Refusing only `'live'` let the download button
offer it, and the browser test happily started pulling it.

The consequence is worse than a wasted download. An endless source sends no
`Content-Length`, so neither the feed hint nor the response header can size it,
and `downloadBytes` accumulates chunks in an **in-memory array** until it can
write them — so it takes the tab down rather than merely filling the disk.
`MAX_DOWNLOAD_BYTES` (600 MB, enforced on bytes **received**, never on bytes
declared) is the backstop; refusing the item is the fix. Same rule as
`lib/capped-body.ts`, pointed at audio.

`'ended'` is refused too, and that is the deliberate direction to be wrong in. A
publisher who keeps the recording republishes it as an ordinary `<item>`, which
carries no `liveStatus` and is accepted; an ended `liveItem` usually still names
the dead stream. Refusing one costs a single episode. Allowing one costs a
download that never finishes, on the connection this feature exists to spare.

## Say the size before the press, and never say "0 MB"

Episodes are big — 160–190 MB each on Homegrown Hits, and one Fountain music
track measured 53 MB as a `.wav`. Somebody deciding whether to spend that needs
the number *before* they press, so `Episode.enclosureLength` is parsed from RSS's
`<enclosure length>` and from Podcast Index's mirror of it, and the button puts it
in its accessible name at every size.

Both sources lie in the same two ways: the attribute is routinely absent or
`"0"`, and PI mirrors the zero. `numOrUndef` (`lib/pi.ts`) and `fmtBytes`
(`lib/format.tsx`) both answer *nothing* rather than a number in that case —
"0 MB" beside a 160 MB file is worse than silence. It is a **hint**, never a
fact: the length the response states (`statedDownloadBytes`: `X-Expected-Length`
through `/api/audio`, `Content-Length` from a host) is what the second room check uses.

The visible size shares ONE FIXED-WIDTH SLOT with the download percentage, and
that is a layout rule rather than a space saving. `<FavHeart>` documents why: this
control is the last item in a right-aligned cluster, so anything that changes
width shoves BOOST and the heart sideways. "162 MB" and "47%" are both about six
characters, so reserving the width once means no state change can move anything.
`.tile` is excluded — 52 px cannot hold a third line — and keeps the size in its
accessible name only.

**A saved episode is a FILLED control** (`bg-bone text-ink`), at every size. The
first version marked it with a brighter border and ✓ only, which next to the idle
`bone/40` border read as the same control — a listener could not tell at a glance
what was on the device. It is an inversion, not a hue: magenta is the heart's ON
colour in the same cluster and yellow is BOOST, and `bone`/`ink` swap with the
theme. Queued and downloading stay outlined, because the progress fill draws
`bg-bone/20` inside the box and would vanish on a filled one.

**The slot is `5.5ch`, and that does NOT hold six tracked characters** — so on
`'sm'` and `'md'` a size such as "267 MB" wraps onto two lines. On the desktop
list chip that is load-bearing rather than cosmetic: `'sm'` has no `py`, so the
second line IS its 26px height, and a slot wide enough for one line would take the
chip to 14px, under WCAG 2.5.8's floor. A fourth size, `'header'`, existed for one
afternoon while DOWNLOAD was a chip in the fullscreen player's top bar; it took a
`6.5ch` slot to hold six characters on one line. DOWNLOAD is a `'tile'` in that
player's `⋯` menu now (`docs/ui.md`), so the size is gone — but the `5.5ch`
measurement above is why it existed, and a new inline size will meet it again.

**`'icon'` is the glyph alone in a 36 px square**, for the favorites page's
new-episodes row, where the title needs the width (reported from an iPhone: the
row showed a third of each title). The size and the meaning stay in the
accessible name, as on `'tile'`.

**A surface holding Podcast Index's record passes `resolve`, and the press
downloads what it returns.** A download keeps the `Episode` it was handed, and
PI's record has no value block and is not listed under the feed's `id` — the
same reason `<NoteQueueButton>` round-trips through `loadEpisodeFromFeed`. The
state is still read from the record, which is safe because the key is the
enclosure URL. While the feed loads the control shows `⋯`; a failed load shows
`!` with its own message, and a press tries again.

## `roomVerdict` has a blast radius outside this feature

The obvious version — `usage + bytes <= quota` — is wrong twice, and both are
measured behaviours rather than hypotheticals.

**It fills the origin to the brim.** Downloads share one quota with this origin's
`localStorage`, which holds the NWC spending credential, the Spark mnemonic and the
favorites baseline. A full store on iOS Safari makes every subsequent write fail —
down to a one-byte `bmb:stream_on` — while reads keep working, so nothing else looks
wrong and a fresh profile never reproduces it. See `docs/storage.md`. So
`roomVerdict` reserves `max(64 MB, 5% of quota)`, and it needs **both** bounds: the
flat floor alone refuses every download on a small quota, and the fraction alone
leaves a few hundred kilobytes on one.

**It answers `'no'` when the browser simply cannot estimate.** `navigator.storage
.estimate()` is absent on older iOS — the platform this app is mostly listened on —
so that is a dead button with no explanation, indistinguishable from a broken one.
`'unknown'` **allows** the download and lets a real `QuotaExceededError` be the
answer instead.

**`'no'` is never an instruction to evict.** A download is something the listener
chose to keep. Deleting one to make room for another is a decision they did not ask
for, and they may be about to get on a plane.

### The estimate's quota is a LIMIT, not free space

Chad, 2026-12-05, in Firefox on a Mac: a download stopped, and `/downloads` read
*"699 MB of 123 GB used"*, so space looked plentiful. The 123 GB is the browser's
limit for this site (Firefox and Chrome take a share of the disk's size), not the
free space on the disk, and **no web API reports free disk space**. So a device can
be full with the limit far away, and then `roomVerdict` says yes and the store
refuses the bytes. Three rules follow:

- **The Library line names the number for what it is**: "X stored by this site.
  This browser lets it keep up to Y; the device can fill up first." Never "of Y
  used", which reads as a meter with Y − X left.
- **"No space" is said only when the browser said so** (`isQuotaError`:
  `QuotaExceededError`, and old Firefox's `NS_ERROR_DOM_QUOTA_REACHED`), and with
  the numbers that tell which full it is (`noSpaceMessage`): over the limit says
  *remove a download*; under it says *the device itself may be full, free some
  space*; no estimate says both. Any other store failure names its error
  (`storeFailedMessage`) and says nothing about space: the old catch called EVERY
  failed put "Not enough space", so a blocked store sent the listener deleting
  downloads for nothing.
- **The way out is a link, rendered from the TYPED reason** (`DownloadState.reason
  === 'no-space'`, the batch's `no-room` stop), never from the message's words:
  `<NoSpaceLink>` to Downloads (`/downloads`; it said "Library › Downloaded"
  until the Library tab went, 2026-12-08). Every surface that refuses for space
  says the one sentence and shows the link: a row's ↓, DOWNLOAD + QUEUE ALL, and
  DOWNLOAD ALBUM (its refusal says "these tracks need", `NoSpaceSubject`, and its
  "N tracks could not download" line links when the first failure's reason is
  `no-space`). The album kept the old "Not enough space" sentence until the #816
  review found it: a new refusal surface takes `noSpaceText`, never its own words.

**A refusal stops what would be refused next.** A store that refused one file
refuses the next one too, after spending its download. So a `no-space` refusal
refuses every download still WAITING in the manager without fetching it ("Not
started: no space for downloads…", `refuseWaiting`), and DOWNLOAD + QUEUE ALL stops
at that row (`batchStep`: `downloadTried` + `noSpace` is `stop-no-room`, the same
stop as the estimate's). It pauses by the STEP that failed, not by an error's
name: a network break still leaves its row and goes on. A download already
running beside it is left to finish: it may be smaller and fit.

**An IndexedDB write resolves when its TRANSACTION commits, not its request.** A
put's `onsuccess` fires before the commit, and a quota failure arrives later as
the transaction's `abort` (`tx.error`). `withStore` resolved on the request, so a
record that never reached disk read as saved. Every non-read `withStore` now waits
for `oncomplete` and rejects on `onabort`.

**`persist()` stays as it is**: asked once, lazily, after the first stored
download (`requestPersistence`). Firefox shows the listener a prompt for it; Chrome
decides by itself; Safari does not grant it. Asking up front would put a browser
prompt in front of a press the listener has not made yet, and persistence does not
make room: it only protects what is stored from eviction.

**Proof:** `npm run e2e:storagefull`. EARLY: `estimate()` stubbed to a 5.0 GB limit
with 4.7 GB used refuses the press and a row's own ↓ before one request, with the
numbers and the link. LATE: CDP `Storage.overrideQuotaForOrigin` gives the origin
5 MB while `estimate()` still reports the real limit (Chad's case): the run stores
the first file (2 MB, which fits twice: Chrome can count a new file twice), the store refuses the
second (4 MB), the run stops, the third is never
requested; downloads waiting behind a refused one are refused unstarted; the link
opens `/downloads`, a delete makes room, and RETRY stores the file. Section 4 does
both on DOWNLOAD ALBUM (`/?feed=<id>`, every other app route answered 404 so
nothing reaches Podcast Index): early, "these tracks need 120 MB" with the link
and zero requests; late, "2 tracks could not download: No space: …" with the
link, the first track stored, the third never requested.

### Delete after playing is the listener's rule, never ours

Asked for in issue #460 by a listener who downloads everything in their queue:
*"can you add a setting that deletes a download after i finish playing it"*.
`storage.deleteAfterPlay` (`bmb:dl_delete_played`), a switch in the Podcasts
section of `/downloads`, **off by default**. It does not contradict the rule above: that rule forbids the
APP from deciding to delete; this is the listener deciding, once, in advance.

- **The trigger is the `<audio>` element's `ended`, and nothing else.** It is
  the one signal that the episode was heard to the end. A skip out of the
  outro (which the resume writer already counts as finished) does NOT delete:
  a wrong delete costs the data the download was made to save, and a missed
  one costs a DELETE press. The check runs before `handlePlaybackEnded`,
  because that moves `current` to the next item.
- **Podcast episodes only, and the RECORD says which.** An album is
  downloaded to be played again; deleting each track as it ends would empty
  a DOWNLOAD ALBUM in one listen. The player's own show cannot answer this:
  `/downloads` rebuilds it with `dbRowToPodcast`, which has no medium, so an
  album track played from there looks like a podcast episode. So the record
  carries `feedMedium` — the parent feed's medium at save time, `''` when it
  declared none — and `deletesAfterPlay` (`lib/util.ts`, pinned by
  `check:downloads`) **keeps a file whose medium is absent**: every record
  written before the field, and a playlist track whose container is not its
  parent (the container's medium is not the track's, the rule `parentFeed`
  is under). `downloadManager.deletableAfterPlay` asks it; `<Player>` also
  skips anything `playsAsTracks` while it is playing. **The per-show speed key
  asks the same record** — `downloadManager.feedMediumFor`, read by
  `speedKeyFor` (`lib/store.ts`) — so an album track played from `/downloads`
  saves no speed for its album. `isMusicItem` asks it too, so that track plays
  at 1× with no speed control (see [`ui.md`](ui.md), "Music plays at 1×").
- **The bytes go; the playing element does not notice.** `<Player>` holds a
  blob URL for the file and revokes it only when the next source attaches, so
  a replay of the episode that just ended still plays. Measured in Chromium
  2026-10-01: after `cache.delete`, the same element replays to `ended`, a new
  element loads the URL, and a `fetch` of it returns every byte. **Not yet
  measured on iOS Safari** — if a replay there fails, the player shows its
  ordinary audio error, and the next play of the episode streams.
- **Measured for a download stored as parts too** (Chromium 2026-12-06,
  `e2e:downloads` section 16): delete after playing removed the record and every
  part, and the element that had played them replayed from 0. Not measured on
  iOS.
- It goes through `downloadManager.remove(key)`, the same path as a row's
  DELETE, so the record, the cover and the cached documents go with it.

---

## The container feed is not the item's parent

`DownloadRecord.feedGuid` is the **item's own** parent feed, never the guid of
whatever feed listed it. A `musicL` playlist lists tracks living in hundreds of other
feeds, so the container's guid is a fact about the playlist, not about the track —
and this field is what a boost from `/downloads` resolves its payee against.

Same rule and same reasoning as `<FavEpisodeHeart>`; read its comment in
`components/fav-heart.tsx` before touching `parentFeedGuid`. It refuses **narrowly**:
the item's own `podcastGuid` wins when present, and the container's is used only when
the item states none.

**"Only when the item states none" was itself the leak on a playlist** (found
2026-12-10 by the agent that built DOWNLOAD PLAYLIST, #882). A row's own DOWNLOAD —
the `⋯` menu's tile, the fullscreen player's — hands `download()` the list's show, and
on a `musicL` page that is the PLAYLIST. A track that named no `podcastGuid` took the
playlist's guid, and with the guids then agreeing, its title, cover and `musicl` too.
`/downloads` filed it under the playlist, and its BOOST asked `/api/item-value` under
the playlist's guid — which production answers `{ read: true, value: null }`, because
a list feed's channel block is the curator's and never stands in — so the ARTIST could
not be paid from `/downloads`. The curator was not paid either; the server's refusal
held. **The rule is `downloadParentFeed` (`lib/util.ts`, `check:downloads`): a list
medium is never the parent**, the same two signals as `payableValue`. Such a track now
keeps no guid, and `/downloads` asks by the row's own `feedId`. It sits in `lib/util.ts`
rather than in the manager, which plain Node cannot load. DOWNLOAD PLAYLIST passes no
show at all, which the rule answers the same way.

On the wire this case is rare: on 2026-12-10 all 67 playable rows of three live
playlists named their album's guid. What the wire did carry was the playlist's own id
as `feedId` on 66 of them — the playlist database's rows and the placeholders
(`/api/playlist` handed in its own id) — so SHOW on `/downloads` opened the playlist,
and a boost from `/downloads` or from the queue named the playlist in `feedID` beside
the album's guid and title.
`npm run e2e:rowdlparent` drives all three paths: the `⋯` tile and the fullscreen tile
on a guid-less track, the `⋯` tile on a database-shaped row that names its album, then
`/downloads` and the boost modal (no wallet, SEND never pressed). Against the old rule
it fails 14 of 44 checks.

**A list feed's id is never the id of what it lists** (fixed 2026-12-10). The route no
longer stamps its id on a row it builds itself: `dbRowToEpisode` and the placeholder
set `feedId: 0` ("not known"; StableKraft's `Feed` table has no Podcast Index id). The
download writes `ownFeedId(episode, podcast)`, absent when not known. **A record saved
before the fix still holds the playlist's id, and is never migrated**: `/downloads`
reads every record through `downloadFeedId`, which drops the id of a row the playlist
route built (its `episodeId` is `playlistRowId(feedGuid, itemGuid)`, an id nothing
else makes; every record has `episodeId` since #421). With no id, SHOW opens the show
by guid (`resolvePodcastByGuid`, as `/favorites` does), and the boostagram omits
`feedID` (`boostFeedId`). `check:downloads`, `check:playlistdb` and `check:queue` pin
the rules; `npm run e2e:playlisttrackids` drives the download, SHOW, the boost from
`/downloads` and from the queue, each also on a record or queue entry rewritten as the
old code saved it. Against the old code it fails 16 of 60 checks. **Read a stored
`feedId` through `ownFeedId` / `downloadFeedId`, never bare**: #883's own e2e asserted
the record kept "the id the row was listed under", which was the playlist's — a test
that copies what the producer stamped pins the bug with it.

**StableKraft stores no value block at all**, so a track played from its Downloads
page has no recipients and cannot be boosted correctly. This app stores `value` and
`valueTimeSplits` with the record specifically to avoid that. The stored block is a
**cache** and never outranks a live read.

**The record keeps the id the episode was LISTED under (`episodeId`), because `id`
is a money key, not a React key.** `/api/value-splits` and the streaming split cache
look an episode up by it, and a boostagram carries it as `itemID` when Podcast Index gave it. The first
version rebuilt `id` from the FEED id on the belief that only React read it.
Measured on Homegrown Hits 149, which has twelve value time splits: the route
answered all twelve for the real id and 404 for the feed id — and the 404 is cached
as "no splits", so every song window of a downloaded episode streamed to the host,
while each boostagram named the feed as the item. `downloadEpisodeId` (`lib/util.ts`,
pinned by `check:downloads`) is the one decision: the stored id, or `-fnvHash(guid)`
for a record written before the field existed — the id the RSS path already gives an
episode Podcast Index has not indexed. Those records are upgraded by guid once per
load, and only when PI answers for the SAME feed.

---

## The `/downloads` page, and the two handoffs it must get right

**Playing a row does not navigate.** `<Player>` is mounted in the root layout, so
`play()` from here starts the audio in place and the mini-player appears over the
list. Verified: `location.pathname` stays `/downloads` while `audio.src` is a
`blob:` URL the decoder has read.

**Opening the SHOW is the one thing that needs a handoff**, and it is the one
`<FavoritesPage>` documents: set the store, then `router.push('/')` — never
`router.push('/?podcast=…')`. `<HomePage>`'s restore effect early-returns whenever
a selection is already set, and the store is module-level, so a visitor who opened
any show earlier in the session would have their param silently ignored and land
back on that show. `setShowOrigin` goes **after** `selectPodcast`, which clears it.
And the page's own `<Link href="/">` calls `clearShowSelection()`, because the
handoff works precisely *because* the store outlives the route change.

**Delete is by key.** A download whose feed moved its enclosure URL and which
carries no item guid is genuinely orphaned — nothing can match it to an episode
any more — so a row's DELETE is the only way those bytes ever come back.

**The empty state is a claim.** "Nothing downloaded yet" may only be shown once
`downloadManager.ready()` is true. `<FavoritesPage>` shipped saying "Nothing saved
yet." over a full library because it had no in-flight state, and it self-corrected
a moment later, which is what made it worse. A surface that the SERVER draws asks
`useDownloadsReady()` instead, which is false until React has taken the markup over
(docs/ui.md, the Library pages).

**A read that FAILED is not an empty library — `downloadManager.readError()`** (full-code
review 2026-11-19). `hydrate()` used to catch a failed IndexedDB read and call the
library hydrated and empty for the life of the tab: "Nothing downloaded yet" over
downloads on the device, the player streaming what it had stored, and no second read
until a reload. Now `ready()` still flips (nothing hangs; `localKeyFor` answers `null`,
so the player streams), but `readError()` is true: `/downloads` says *"Couldn't read
your downloads"* with **↻ TRY AGAIN** (`retryRead`) and hides DELETE ALL (it would
include downloads nobody can see), and `canDownload` answers false, because the file may
already be on disk and a store that refuses a read is unlikely to take a write. The
manager reads again 2 s, 10 s and 30 s after the failure (`READ_RETRY_MS`), then when the
next surface subscribes; a read MERGES into memory, so a download finished meanwhile
stays. Pinned by `npm run e2e:downloadsread` (8 of 15 fail on the old manager).

**DELETE ALL is a two-press confirm, not `window.confirm`.** In the installed PWA a
native dialog is a system sheet over the app.

### Podcasts and music are two sections

Asked for by Chad, 2026-12-06: *"I want my podcast and my music to be separate"*,
and the DELETE ALL *"should be for podcast or music or all … if you download
[music], you want to keep it longer than you would, say, a podcast."* The page
lists the finished downloads in a **Podcasts** section, then a **Music** section,
each with its count, size and its own DELETE. The "Not finished" list stays one
list above them, and the top DELETE ALL still takes everything.

- **The section is the switch's own boundary.** `downloadSection(feedMedium)`
  (`lib/util.ts`, pinned by `check:downloads`) is defined FROM
  `deletesAfterPlay`, so a row under Podcasts is one "delete after playing" may
  remove and a row under Music one it never does. A record with no medium (one
  from before `feedMedium`, a playlist's track — see "Delete after playing")
  is therefore listed under **Music**, the side that keeps. The obvious rule,
  "`music` is music, the rest are podcasts", puts those beside a switch that
  will not touch them; that is a vector.
- **The switch sits in Podcasts**, and its sentence says music is never
  removed. Podcasts always renders, because a listener sets the switch before
  anything is downloaded; Music renders only with rows. Podcasts says *"No
  podcast episodes downloaded."* only beside music: an empty library is said
  once, by the page's own line, and never while the read failed.
- **A section's DELETE asks first**, in the shape of a show group's: a sentence
  with the count and the size, an answer that names the count (`DELETE 9`), and
  CANCEL. It takes that section's FINISHED downloads only, each by key. It is
  hidden while the read failed, as DELETE ALL is.

`npm run e2e:dlsections` seeds five records (two podcast episodes, two album
tracks, one with no medium) and checks all of the above, including that DELETE
in Podcasts leaves the three music records on disk. With `SHOTS=<dir>` it saves
the review gate's screenshots: `review-screens.mjs` seeds localStorage only, and
this page is empty without IndexedDB records.

### The search box, and the one danger in it

Asked for by Chad, 2026-12-30, with 169 songs on his iPhone: *"A search in download would be
nice"*, then of Music › Library: *"Maybe search here too"*. One box (`components/filter-box.tsx`)
and one rule for text (`lib/text-filter.ts`) serve `/favorites`, `/downloads`, both Library pages and
their whole lists. It narrows what is on the device and asks nobody anything.

- **No DELETE takes what the search hides.** With words in the box, DELETE ALL and a section's DELETE are
  not drawn. An album found by some of its songs holds THOSE songs only (`findDownloads`,
  `download-rules.ts`, pinned by `check:downloads`), so its DELETE says "Delete 1 of 14
  downloads?" and takes one. Found by its name or its artist it hides nothing: whole, closed and
  with the true number, as without a search. A question that was open goes away when the words or the
  songs change.
- **Group first, narrow after.** The other way round, the one found song of an album is a group of
  one: a plain row that lost its album.
- **An album found only by a song opens by itself.** The reader can close it; other words open it again.
- **The artist is on the record since that day** (`DownloadRecord.feedAuthor`, from the parent feed at the
  press; never a playlist's author). For an older download `downloadArtist` looks in the favorites
  and in the kept Podcast Index records, and asks no server, so an album that neither holds is
  found by its name and its songs only. An entry found by its artist says "by …".
- **Nothing found is not an empty library:** *Nothing matches "zebra". Clear the search to see all 170
  downloads.*
- **No box for 8 downloads or fewer** (`FEW_THINGS`; files, not entries: a closed album hides its songs).
  Once drawn it stays for the visit.
- **The words wait for the way back** from a show or a list, as they were typed (`lib/kept-search.ts`, module
  state). A reload starts empty, and so does a press on the dock or on a page's strip (`landAtTop`).
- **An album's row wraps** (`data-group-head`): at 150% text the name was gone and "1 of 4 found" ran under
  SHOW, so SHOW and DELETE take a line of their own there, and on a 320px phone.
- On a phone the first letter scrolls the box to the top, and the page keeps a screen's height, so the
  results stand between the box and the keyboard.

The same box over one long list (a show, an album, a playlist, EARLIER) is in docs/ui.md, "The search box in a list".

`npm run e2e:libsearch` drives all of this and the Library pages; `SHOTS=<dir>` saves the screenshots.

### A show with two or more downloads is ONE entry that opens

Asked for from an iPhone right after the first DOWNLOAD ALBUM: *"In downloads can
the album be a single item that expands?"* — fourteen rows, each reading
"Tinderbox", had pushed every other download off the screen. `groupDownloads`
(`download-rules.ts`, pinned by `check:downloads`) decides the entries and both
orders; `<ShowGroup>` in `components/downloads-page.tsx` only renders them.

- **Any show, not only an album.** The rule needs nothing a record on a phone does
  not already carry, so the fourteen tracks that prompted it grouped the moment
  it shipped. A podcast with two downloads groups the same way; a show with one
  stays a plain row.
- **The show is the item's OWN parent feed** — `feedGuid`, else a positive
  `feedId` — so a `musicL` playlist's tracks group under their real albums, for
  the reason `DownloadRecord.feedGuid` documents. **A record that names no show
  is never grouped.** The obvious version, bucketing on `r.feedGuid`, lumps every
  such record into one nameless entry keyed `undefined`; that is a vector.
- **Two orders.** Entries are newest first by their NEWEST download, so the page
  still opens on what was just saved. Inside, downloads are in the order they
  were TAKEN — DOWNLOAD ALBUM queues in the album page's order, so a whole album
  reads as the album. An album taken one track at a time, out of order, reads in
  that order: the record holds no track number to do better, and the ones already
  on phones never will. Every tie falls to the key, so nothing reorders between
  renders.
- **It starts closed, and the state is not kept.** Closing is the request; every
  visit opens on one line per show.
- **SHOW once, on the group.** The rows inside drop SHOW and the show's name,
  which the group carries once, and the titles get that width back.
- **The group's DELETE asks**, in a sentence with the count and the size, because
  one press removes an album; a row's DELETE removes one file and does not. The
  answer reads **`DELETE 14`**, not `DELETE`: with the question open, three
  buttons on screen would otherwise say DELETE — the answer, the group's own, and
  the next row's — and the e2e found that out by pressing the lone row's instead,
  deleting a download it had not been asked about. Each row inside keeps its own
  DELETE, which stays the only way an orphaned download is ever removed.
- **The border marks the group holding what is playing**, so a closed group still
  says where the current track is.
- **The count line wraps rather than truncates**, the episode row's rule: at 390px
  a truncate ate the size, which is the number someone reads before deleting a
  whole album. The disclosure arrow leads the name, the way a `<details>` summary
  draws it, rather than taking a column of its own.

`npm run e2e:album` section 5 opens `/downloads` on the fourteen tracks the album
sections actually downloaded, plus one lone episode written the way the app writes
one, and checks all of the above — including that the open group lists the tracks
in the order the album page listed them, captured from that page earlier in the
run.

The dock is now five tabs. Measured at 390 px under CDP device emulation: 78 × 56
each, so height is still the binding dimension at 56 > 44. `<TabBar>`'s own comment
gives the number to check against — the floor is not threatened until **seven**.

## Chapters and the transcript are cached by THIS APP'S request URL

Not by the third-party document URL, and not as parsed content inside the
record. `useChapters` and `useTranscript` take a **URL and no episode**, so
keying the cache by the exact request they were about to make lets them try it
first without being handed an episode they have no other use for. It also means
the stored bytes are same-origin and therefore readable — a cross-origin fetch of
the raw document would be opaque.

`chaptersRequestUrl` and `transcriptRequestUrl` live in the import-free leaf and
are pinned, because **the key IS the string**: the loader builds this URL to
fetch and the download builds it to cache, so the two agreeing character for
character is the whole feature. A copy on each side is the shape that broke
StableKraft's downloads — its proxy-first and direct-first domain lists were
hand-mirrored and drifted to 16 entries against 14. Here the symptom would be
quieter still: every download silently re-fetching its chapters. The transcript's
`type` is part of the key because it is part of the request.

A **non-ok response is never cached.** A 404 or a 502 outlives the outage that
produced it, and the loader would then render an empty transcript as though the
feed had none.

The documents are fetched **after** the audio is stored and the record written,
so a failure there cannot turn a successful download into a failed one. The
record names what it cached in `docKeys`, which is what lets `remove()` delete
them; that is deliberately **not** ref-counted, because two episodes sharing a
chapters URL is not a thing feeds do and the cost of being wrong is one re-fetch
of a few kilobytes.

## Cover art is a ladder, and it is allowed to fail

`downloadImage` tries **every** proxied `/api/art` candidate in order, for the
same reason `<PodcastCover>` has a four-deep `onError` chain: Podcast Index's
`image` and `artwork` routinely disagree and either can be broken. Measured
2026-09-09 on Homegrown Hits, the episode's own cover is a **19 MB GIF** that
`/api/art` answers 502 for — so taking only the first candidate meant no art at
all, with the feed-level PNG sitting right behind it.

It is still allowed to fail, and `check`ing that it succeeded would be wrong. The
invariant the e2e pins is the honest one: **a cover that could not be fetched
leaves the download, its record and its documents intact.** That is the rule the
artwork proxy is under everywhere in this app — a failing route costs appearance
and nothing else.

`/downloads` renders those stored bytes as its only source, because it is the
one page that has to paint with no connection. The now-playing surfaces take
them too, through the store's `nowPlayingCover`: both in-app covers as the LAST
rung of their ladder, and the OS lock screen as its one entry while the browser
is offline (`docs/ui.md`, "The lock screen is the third surface").

`/downloads` passes the blob **alone**, with no `artwork` beside it: it is the one
surface that has to paint with no connection, so nothing on the network stands
behind the stored bytes.

## The service worker is network-first, which is not precaching

`public/sw.js` used to be a deliberate passthrough, and its comment gave the
reason: Next emits hashed bundle URLs that change every build, so a stale cache
would silently break the app for installed users. **That argument is against
precaching.** Three rules make the failure it describes impossible:

1. **A document is network-first.** Fetch it and serve it; use the cache only
   when the fetch rejects, or, for the saved pages (`SAVED_PATHS`, app/sw.js/route.ts) alone, when the network
   is too slow ("A slow network" below). A page enters the cache only WITH every
   file it needs, so a saved page can never ask for a dead chunk.
2. **`/_next/static/*` is cache-first, and that is safe by construction.** Those
   URLs are content-hashed — a given URL's bytes never change — so a cached copy
   cannot go stale. This is what makes rule 1 work offline: the last document's
   chunks are still there.
3. **The cache names carry the build id** (`bmb-sw-static-<id>`,
   `bmb-sw-pages-<id>`), and `activate` deletes every `bmb-sw-*` cache but those
   of the current build and of the one before it.

**THIRTEEN documents are precached, and the exception is what makes rule 1 usable.**
`install` precaches `/`, `/downloads`, (since layout E) `/favorites`, (since
the Saved pages, 2026-12-08) `/music`, `/podcasts`, `/music/saved` and
`/podcasts/saved`, (since the tab detail routes, the same day) `/music/view`
and `/podcasts/view`, (since 2026-12-25) `/music/for-you`, `/music/artists`
and `/music/artist`, and (since 2026-12-27) `/settings`, which also answers for
every `/settings/<group>` with no network. Without it the worker had no offline shell at
all after a fresh install: the FIRST document of a visit is fetched before the
worker controls the page, so it never passes through the fetch handler and never
enters `PAGES`. Somebody who installed the app and lost signal without loading a
second time got nothing — measured on an iPhone, in airplane mode, and it did
not degrade. It produced *"FetchEvent.respondWith received an error: TypeError:
Load failed"*.

`/downloads` is the second for its own reason, not for symmetry: it is the one
route whose entire purpose is to work without a network. A dock tab is a Next
`<Link>`, so tapping it is a client-side route change that fetches an RSC
payload rather than a document; when that fetch fails the router falls back to a
real navigation, and that navigation has to land on the route's OWN document.
Without this it landed on the shell, which is the home page's HTML under a
`/downloads` URL. Reported from an iPhone — the tab did not open in airplane
mode and was fine on wifi. **It does not reproduce in headless Chrome**, which
prefetches every dock `<Link>` on the first load and so always has what the tap
needs; that is recorded in the e2e beside the check rather than left for the
next person to rediscover.

`/favorites` is the third since layout E (2026-12-05), for the same reason one
step removed. Downloads left the dock for the Library tab, which pointed at
`/favorites` and, offline, at `/downloads`. "Offline" there is
`navigator.onLine === false`, which a captive portal never says, so the tap
could still go to `/favorites` with no route out. Without its own document that
landed on the home shell, where the Library switch (`<LibraryNav>`) that leads
to Downloaded does not exist. With it, Downloaded is one more tap.

The four Music and Podcasts documents are there since the Library tab went
(mockup B, 2026-12-08), for the same two reasons. Offline, the Music and
Podcasts tabs open `/music/saved` and `/podcasts/saved` (`tabHref` in
`lib/tabs.ts`, `check:tabs`), whose DOWNLOADED section comes first and plays
from the device. On a captive portal the tabs still point at `/music` and
`/podcasts`, so those documents are kept too, and Saved is one more tap on
their switch. `/favorites` stays: a Saved page's footer and unknown-type line link to it. A Saved page's `ALL N →` opens a list on the Saved page itself (`?list=`), so offline it is the same precached document, found by its path (below); DOWNLOADED's list there draws this side's `DownloadSectionBlock`, with DELETE AFTER PLAYING on Podcasts.
The two detail documents are there because a show opened from a Music or a Podcasts page opens on its tab's detail route (`detailPathFor`, docs/ui.md): offline, a reload of a show, or a link to one such as `/music/view?album=…`, loads that route as a document, and without its own document it landed on the home shell, hero and search above the show and Home lit. A TAP on a list row or a Saved tile does not come here: the hand-off is a router push of the bare path with the show in the store, and offline it opens the show only through the router's prefetch (`useListHandoff`, docs/ui.md); without one, the router falls back to a document load of the bare path, with an empty store, which goes to the tab's first page. The bare path is the same shell for every visitor and reads its query in the browser, so the path step below serves it.
`e2e:layout` §8 drives every path on a production build.

**CDP's offline emulation on the PAGE does not reach the worker's own
`fetch()`** — measured while writing §8 (2026-12-05). The worker still read the
live server, so a direct load of `/favorites` passed with `/favorites` dropped
from the precache list. A worker target is no handle either: an idle worker
stops, and the one that starts again is a new target with no emulation. So §8
reaches the app through a proxy in the test and cuts it, and proves the cut with
a request the worker never cached. **`e2e:downloads` §11 still emulates on the
page only**, so its offline checks may be answered by the live server; it was
not changed here.

It does not weaken network-first. Each is still fetched fresh on every load, and
the saved copy opens only when that fetch rejects or is too slow.

### A slow network: 3 s, then the saved page (2026-12-22)

Chad, on his iPhone: *"I can't easily pick items back up, the app just closes"*,
*"Or having a poor cell connection?"*, *"With the pwa mainly"*. A weak signal does
not reject a request, it lets it hang, and the saved page opened only on a
rejection. Measured on a production build, from the open to a usable player bar:

| First byte after | Before | After | Before, new deploy | After, new deploy |
| --- | --- | --- | --- | --- |
| good network | 0.1 s | 0.1 s | 0.2 s | 0.2 s |
| 3 s | 3.1 s | 3.1 s | 42 s | 3.1 s |
| 10 s | 10.1 s | 3.1 s | not in 75 s | 3.1 s |
| 30 s | 30.1 s | 3.1 s | not measured | 3.1 s |
| no answer | not in 75 s | 3.1 s | not in 75 s | 3.1 s |
| no network | 0.1 s | 0.1 s | 0.1 s | 0.1 s |

`openPage` in `app/sw.js/route.ts` is the whole of it:

- **One clock of 3 s (`LIMIT_MS`) runs from the start and covers the page AND its
  files.** On a good network the live sites answer in 0.16–0.27 s, in 0.9–1.8 s
  when the server function is cold (which the first start after a deploy meets),
  and the files take 0.3 s more. 3 s is above the slowest sum, so a good network
  always wins and the newest version opens, as before.
- **The answer that comes too late is saved** for the next start, for up to 60 s
  (`LATE_MS`). The end is needed: a `waitUntil` that never settles holds back the
  next worker's activation. **The worker asks again at the limit and saves the answer
  that comes first**, its own or the navigation preload's. Its own, because WebKit drops
  the preload once a saved page has opened, and its promise never settles: nothing was
  saved, and an update waited 60 s. The preload's, because Chrome keeps it. When its
  own request fails, the wait ends too, for the same WebKit reason. Test a change here in
  Playwright's WebKit too.
- **That second request needs `cache: 'no-store'`** (2026-12-25). Chrome's HTTP cache
  holds a request behind another one for the same address, for up to 20 s. At 10 s to the
  first byte it left after 12 s and the page was saved after 22 s; at 30 s, after 23 s and
  53 s. Who closed the app before that kept the older page. Now the page is saved when the
  first answer is here.
- **A page is saved only whole: files first, document last.** "Whole" includes the
  parts that `import()` loads later, an episode's page or the BOOST window, which
  no page names. The route reads them from `react-loadable-manifest.json` (`PARTS`,
  42 files, 179 kB compressed; the Spark SDK and hls.js are left out). A worker with no
  `PARTS` opens a saved page only with no network. Without them
  the saved page starts well and then breaks at a tap: Vercel's skew protection
  still had a deploy's files after 9 h, and not after 16 h.
- **A worker saves only pages of its own build** (`NEXT_BUILD`), because it knows
  only its own parts. The new build's worker saves the new pages as it installs.
- **File names come only from real `<script>` and `<link>` tags, and only this
  origin's.** The server writes the query into a page's inline scripts, so a link can
  put any text there. Read from the text, a name on another origin was fetched and
  kept as the app's own chunk (security review of #1021). `e2e:weakstart` tries it.
- **`activate` keeps the build before this one**, and the newest one that has a saved
  page: a page of it can be open, and it is the way back when the new worker lost the
  signal during its install.
- **After 7 days (`SAVED_MAX_AGE_MS`) a saved page opens only with no network.** The
  cost of a saved page is an older build that can pay and publish on a weak signal,
  until the new worker's install gets through. The new worker is asked for on each
  start, so a phone that can load it does not wait for the 7 days.
- **Only the paths of `SAVED_PATHS`.** Every other page waits for the network, as before:
  `/amber-callback` must never open as the home page, or the signer's answer is lost.
- **A file's cache key is its path, without `?dpl=`.** Vercel puts the deploy's id on
  every file, so each deploy downloaded all 37 files again and not the 8 that changed.

The page's `load` line in the playback log says `from=saved|network` and `ms=`, the
time to the first byte; the worker marks a saved page with `data-from-cache` on
`<html>`. A tap on a tab in a saved page still waits for the network's answer to
that tap, as before. A Library page with `?list=` gets the bare page's copy: its first
render draws that copy, then the list (`drawnForAddress`, components/saved-page.tsx).
Without that, React threw the page away and drew it again (#418).

`npm run e2e:weakstart` drives all of it through a slow proxy
(`scripts/weak-net.mjs`), with a new deploy in each case.

**Three traps of that test** (2026-12-25: 5 of its 167 checks failed on a slower machine,
since the day it was written, and only the one above was the app):
- **One tab at a time has the front** (`turn`, `inFront`), a new tab too. Chrome loads no
  sound in a tab that nobody has looked at, so a play hung when another phone's tab came up.
- **A new worker answers only when its install ends**, and until then the one before it opens
  its own page. `ready` waits for the takeover; a wait of 700 ms after the first saved page
  was too short. A signal lost during an install opens the page of either deploy, whole.
- **A made-up deploy needs a build id of its own.** The proxy wrote the deploy's number over
  the id's last character, and an id that ended in `1` made deploy 1 the build itself.

**A document takes the NAVIGATION PRELOAD, and no cache write sits in front of a
response** (2026-12-13, a slow launch of the installed app on alpha and beta).
`activate` enables `registration.navigationPreload`, so the browser starts a
document's request at the same time as it boots the worker, and the fetch
handler takes `event.preloadResponse` for a navigation; a browser without it
gives `undefined`, and the handler fetches as before. A rejected preload is a
failed fetch: the catch and its fallbacks below are unchanged. The cache write
(`keep`) runs in `event.waitUntil` beside the response: awaiting it made the
page wait for `Cache.put` to read a whole copy of the body. **`keep` takes its
tests and its `clone()` synchronously, before the response goes to the page**:
a clone taken after the page starts to read throws, the write's catch swallows
it, and nothing is cached again, silently. It clones only a response it will
write: an unread copy holds the whole body in memory. Documents and RSC payloads
carry `no-store` since the nonce (#880), so they are never written; the cache
that matters is `/_next/static/`.

**Navigation preload is a setting of the REGISTRATION, and it outlives the code
that turned it on.** Every installed copy keeps it after a later worker stops
reading `preloadResponse` — a revert of this change included — and from then on
the browser sends each navigation twice: the preload, and the worker's own
fetch. **A worker that drops the preload must call
`self.registration.navigationPreload.disable()` in its `activate`**, for as long
as an old install can still update to it. A navigation the worker does not
cache (`/api/*`) takes the preload too, so it is not asked for twice either.

**A NAVIGATION MAY NEVER REJECT INSIDE `respondWith`.** This is the rule that
error screen taught, and it is worth stating separately from the fix. Rejecting
does not hand the navigation back to the browser's own offline page — it
REPLACES that page with a service-worker error, which is a worse screen than
having no worker installed at all. So a navigation with no network
opens the saved page of its PATH, with no query, then the shell, and then to a
minimal inline document; it never throws. The app reads its own deep-link
parameters off `window.location` on mount, so `/?podcast=…` served from the
shell still lands where the reader meant, and so does `/music/saved?list=music&split=feeds`
(a Saved page's ALL link) served from the precached `/music/saved`, and
`/favorites?tab=~unknown` from `/favorites`: before the path step a query got the
home shell, with no such page on it (code review of #852; `e2e:layout` section 8,
`--offline`, taps DOWNLOADED's ALL and loads an ALL list directly). The path step looks the pathname up
as its own key and never uses `ignoreSearch`: the pages cache also holds RSC
payloads (`?_rsc=`), and one of those is not a document.

A **subresource** is the opposite and still rejects, deliberately: that is
exactly what happens with no worker installed, and it is what the app's own
`catch` blocks are written against. Synthesising a `Response` there would turn a
network failure into a non-ok *answer*, and `fetchDoc` reads the difference — it
falls back to a downloaded copy only on a rejection.

That prefix is narrow **on purpose**: the download buckets are `bmb-downloads-*`
and are the user's own files. A sweep that took them would delete a library
somebody saved deliberately, on a deploy they never asked for.

Four things never enter a cache, and each would be a real bug: anything under
`/api/*` (a cached `/api/feed` serves a stale episode list; `/api/live-status`
would report a finished show as live), any non-GET, any cross-origin request
(enclosure audio and relay traffic are not ours to hold), and any response that
is not `ok` (a cached 404 outlives the outage that produced it).

### It is served from a route, and `public/sw.js` had to go

A file in `public/` is static bytes and cannot know which build it belongs to, so
it could never clean up after an older deploy. `app/sw.js/route.ts` interpolates
`BUILD_ID`; the path stays `/sw.js` because that is what every installed device
already has registered, and a worker's scope is its own directory, so `/sw.js`
scopes to `/` with no `Service-Worker-Allowed` header. **`public/sw.js` was
deleted rather than left alongside** — a file in `public/` wins over a route at
the same path, so leaving it would have made the route dead code that looked
live.

`BUILD_ID` must never be a runtime value. A per-request id would make every
request a different cache name, so the caches would grow without bound and
`activate` would delete the set it had just written.

### The check that matters is the deploy, not the airplane

Measured 2026-09-09 across a real rebuild, one Chrome profile kept between the
two halves so the worker and its caches persisted as an installed app's would:
the build id changed, **every cache from the old build was gone, the new one was
present, React still mounted and nothing threw.** That is the regression the old
comment warned about, and it is the check to repeat — an offline launch that
works proves nothing about whether a deploy is taken. `e2e:weakstart` now does it
in every run. (Until 2026-12-22 the static cache was empty after a deploy, so an
offline start before the next load got the document and not its chunks. The
install saves the files too now.)

## Running the e2e

`npm run e2e:downloads` runs against `npm run build && npm start` — the worker is
registered only in a production build — and it goes through `scripts/cdp.mjs`
like every other suite (docs/testing.md): a free debug port and a fresh profile
per run, closed on any exit. That retired this file's old busy-port guard. A
Chrome left over from an earlier run used to keep the fixed port and the
profile, so the new one exited and the harness quietly attached to the **old**
browser, and every assertion ran against storage it was never told about — the
failure read as *"the app wrote a record but no bytes"*, a shipping bug that was
not there. Nothing can attach to a port this run did not choose.

**The full run (`E2E_DOWNLOADS_FULL=1`) reaches DOWNLOAD through each row's ⋯
menu**, and reads "downloaded" off the row's date line (`<DownloadMark>`). Since
#461 the tile renders only while that menu is open, and a row is an `<li>` with
a Play button, no longer one with an `<h3>`. Sections 5–7, 9 and 10 still
looked for an `<h3>` row with a `Download` button until 2026-10-31, found
neither, and failed 13 checks without a download ever starting — which read as
a broken feature, not a stale test. **Section 10's offline play must first move
`current` to ANOTHER episode**: section 9 played the downloaded one, so the
reload reveals it on its network source, and its row's ↺ Resume restarts that
element instead of re-sourcing it from the download. The step used to press row
0, which stopped moving `current` once row 0 was a PENDING item.

Section 12 plays two downloads of one show back to back, from two WAVs it
generates in the page, with the second one's local read delayed: the resume
writer must never save the first episode's time under the second (docs/ui.md,
Resume position).

`npm run e2e:album` drives DOWNLOAD ALBUM on a real album with the audio
answered by CDP — see "Downloading an album" below.

## Failure is a sentence, not a ✗

Every refusal is rendered in words. A guard that silently withholds is
indistinguishable from a broken one — the rule `<FavoritesSyncNotice>` exists for.

| Cause | What the listener reads |
| --- | --- |
| The host sends no CORS header, and `/api/audio` got it | *nothing — the download succeeds* |
| The host sends no CORS header, and `/api/audio` could not read it either, while the HEAD probe resolves | "`<host>` does not let other apps save its audio. You can still play and boost this episode." |
| Neither the host nor our route could be fetched, and the HEAD probe rejects — or the route answered 502 and the probe rejects (a host that is down) | "No connection — this device could not reach `<host>`." |
| Our own route is unreachable while the host is up | "Could not reach this app's server to fetch the episode." |
| The host no longer has the file (route answered 404) | "`<host>` no longer has this episode." |
| The route's own limit (route answered 429): more than 60 requests, or 6 whole files' worth of stated bytes, in a minute (a file with no stated length or with an encoding counts whole). An album from a host that states its lengths no longer reaches it (`check:audiolimit`); one from a host that states none still stops at its 7th track | "Too many downloads through this app in one minute — wait a minute, then retry." |
| `roomVerdict` said `'no'` | "Not enough space — remove a download to make room." |
| HLS, a live item, or no URL | The button does not render at all. |
| Anything else | The thrown message, or "Download failed — tap to retry." |

**The first two rows used to be ONE row**, reading "Could not reach `<host>` to
download this episode" for both — and the case that actually happens is the one it
described wrongly. `mmmusic.show` was up, serving the same 90 MB file to the `<audio>`
element two inches below the message.

`downloadFailureMessage` (`download-rules.ts`, pinned by `check:downloads`) picks
between them, and `hostAnswers` supplies the discriminator — **after** `/api/audio`
has also thrown, never before it (see "Every direct failure is retried through
us" above): a **`no-cors` HEAD** to the same URL, which the browser resolves for *any* reply the server made — 200, 405,
500 — and rejects only when the request never completed. Driven in a real browser on
2026-09-20, 5/5:

| Case | `cors` GET | `no-cors` HEAD | Message |
| --- | --- | --- | --- |
| `mmmusic.show` | threw | **resolved** | the host's policy |
| `op3.dev` | succeeded | — (never runs) | download proceeds |
| Chrome `Network.emulateNetworkConditions offline` | threw | **threw** | "No connection" |

Three things about that probe are deliberate:

- **`navigator.onLine` cannot do this job.** It reports whether an interface exists,
  so it is `true` on a captive portal and on wifi with no route out — the two
  situations where the answer matters most.
- **HEAD, not GET.** `no-cors` permits it, and a GET would pull the whole enclosure
  again to answer a yes/no question.
- **It fails towards "offline".** `op3.dev` itself rejects a HEAD, so a host that
  blocks CORS *and* refuses HEAD is reported as a connection problem. That is the
  safer wrong answer: sending someone to check their signal is harmless, while
  asserting that a working server blocks downloads is a claim about a third party
  that the listener cannot check.
- **Neither message says "try again".** A CORS policy does not change on a retry, and
  a button that invites a repeat of something that cannot work is how a one-off
  refusal becomes a habit of distrusting it.

Both `AbortSignal.timeout` and `AbortSignal.any` are feature-detected. The first
landed in Safari 16 and the second only in 17.4, and a `TypeError` thrown inside the
error path would replace a wrong-but-readable message with a blank failure — strictly
worse than the bug being fixed.

**Still open: making these hosts downloadable at all.** It needs `mode: 'no-cors'`
plus service-worker playback, because `URL.createObjectURL(await res.blob())` cannot
consume an opaque response. That costs the progress bar, the pre-flight room check,
the `MAX_DOWNLOAD_BYTES` guard and any way to notice a cached error page, and Safari
pads opaque cache entries against the quota. It is its own PR, with its own iPhone
pass.

`DownloadRefused` is a distinct class from a failure on purpose: nothing was
attempted and nothing was spent.

---

## Eviction is expected, and `null` is not an error

iOS drops an origin's storage under pressure without telling anyone.
`requestPersistence()` asks not to be, once, lazily, after the first successful
download — and Safari does not grant it. So `getObjectUrl` returning `null` for a
record that exists is an **ordinary state**: the manager forgets the record and the
player streams instead, which is what the listener had before they pressed download.

A `null` target must never be read as "the download never happened."

**A download stored as parts is evicted the same way, by a different test.**
iOS can drop some of an origin's IndexedDB Blobs and not others, so its record
plays only when `partsVerdict` (`download-rules.ts`) says the run's parts are
exactly the file: indices 0, 1, 2, … with none missing, each part starting where
the one before ended, joined to the record's `sizeBytes`, and each Blob the
length its row states. Anything else forgets the record AND deletes what is left
of the parts, because nothing can ever play them. **A parts database that will
not OPEN is not an eviction**: the episode streams and the record stays, for the
next play (`e2e:downloadsread` section 5). **So is a part that cannot be read**: a
Blob states its size also when its file is gone, so each open reads one byte of each
part and writes `dl.read` to the playback log.

---

## Two lookups, because a URL can move

`resolveSource` tries the URL-derived key first and the `itemGuid` index second.
`<Player>`'s src effect documents the case in its own comment: an episode object can
be **enriched in place** and arrive with a new `enclosureUrl` on the same id — a feed
moving CDN, or gaining an analytics wrapper. A URL-derived key alone reads that as a
different episode and re-downloads it.

A download whose URL moved and which has no item guid is genuinely orphaned. The
`/downloads` page must therefore always allow deleting a row **by key**, so those
bytes are recoverable.

---

## Downloading an album

**A `music` album offers DOWNLOAD ALBUM, and nothing else does.** Asked for from
an iPhone on Tinderbox by Nate Johnivan — 14 tracks, 43,051,087 bytes: *"There
should be an option to download an entire album."* Bulk download was on the
"deliberately not here" list below, and the reason it gave — it "spends the
listener's data without a screen in front of them" — is what the design answers
rather than overrides:

- **The total is on the control before the first press**: `↓ DOWNLOAD ALBUM
  43 MB`, with the track count in its accessible name.
- **The first press spends nothing.** It asks — *"Download 14 tracks (43 MB)?"*
  — and only DOWNLOAD queues. A mis-tap on a phone costs a sentence.
- **CANCEL and STOP are different words for different things.** CANCEL answers
  the question, and nothing has been spent. STOP halts a running album and
  **keeps what finished**: deleting a downloaded track is its own decision, with
  its own control on every row.

### One plan feeds the number and the press

`albumPlan` (`download-rules.ts`, pinned by `check:downloads`) decides which
tracks a press fetches and what that costs, and `DownloadManager.planAlbum` is
its only caller — the control renders it, and `downloadAlbum` asks it AGAIN at
the moment of the press, so a track that finished while the question was on
screen is not queued twice. It is the boost modal's rule pointed at bytes: a
total the surface computed and a list the engine computed can disagree, and then
the listener agreed to one spend and got another.

The obvious version — every row, and the sum of every `<enclosure length>` — is
wrong four ways, each a vector proved against that `naive()`:

| The naive version… | …and why that is wrong |
|---|---|
| charges a track already on the device | the second press on a half-downloaded album states a spend it will not make |
| counts one URL listed twice as two files | `download()` refuses a second copy by key, so it is charged twice and fetched once |
| includes a live item or an HLS manifest | `isDownloadable` is the one answer, so a row and its album cannot disagree |
| treats an absent or `0` size as zero | understates the spend by exactly the tracks nobody measured; the control shows `+` instead |

After STOP, or after a partial failure, the control reads `DOWNLOAD 11 MORE
34 MB` — the count, because a half-downloaded album is exactly when the listener
needs it — and its question names *"the 11 tracks not on this device"*.

### It is not a new download path

Each track goes through `download()` exactly as a press on its own row would, so
the queue still runs **one at a time** (two while the one running is slow — see
"One at a time"), every per-track refusal still applies,
and a failure lands on the record the row's own control reads. The album adds
two things and no more:

- **One room check for the whole album, before anything is queued.** Each
  `download()` checks its own file, and that alone lets an album that cannot fit
  download seven tracks of twelve and then refuse — spending the data and
  leaving no album. `'unknown'` still allows, for the reason on `roomVerdict`.
  The refusal is a sentence: *"Not enough space for this album (43 MB) — remove
  a download to make room."*
- **Failures are counted and said**: *"2 tracks could not download: <the first
  track's own message>"*, and the same control retries them.

### Why albums, and not a whole podcast

- **A podcast feed can be hundreds of episodes** at ~160 MB each, where
  "download everything" is a way to fill a phone.
- **An album of one track gets no control** — its row already has one.
- A `musicL` playlist was on this list because it is paged and its tracks live
  in other feeds. It has its own control now, built around both facts: see
  "Downloading a playlist" below.

The control waits for `downloadManager.ready()`: before the IndexedDB read lands,
every track reads as not downloaded, so it would offer the whole album's size
over an album already on the device and then correct itself. It sits in the
list's own row beside the order toggle, not among the header's tiles — that row
is the show's actions and is measured tight at 390px (docs/ui.md).

### Proof

`npm run e2e:album` drives Tinderbox in a real browser at 390px. Podcast Index,
the feed and the engine are real; the enclosure requests are paused by CDP
`Fetch` and answered with 4 KB after 400 ms, so a run costs 52 KB instead of
38 MB and a parallel queue would show as more than one request in flight (13
tracks since 2026-11-22; the 14th was a replaced copy that Podcast Index keeps,
see feeds.md, "A show lists what its feed lists"). It
checks: a 90 MB quota refuses the album before one request (every track fits
alone, the album does not — so only the album-wide check can refuse there); the
first press spends nothing; STOP keeps the finished tracks and requests nothing
more; the rest fetches only what was missing, never more than one at a time,
and ends with 13 records in `BmbDownloadsDB`. Against one build with no
album-wide room check, no question, and a pool in place of the queue, it fails
14 of its 22 checks, those three directly.

## Downloading a playlist

**A `musicL` playlist offers DOWNLOAD PLAYLIST** (Chad, 2026-12-10: *"I should
be able to download playlist also on boost me bitch"*). It is DOWNLOAD ALBUM's
control with the album's guards unchanged: the count and the size before
anything is spent, a first press that only asks, STOP that keeps what finished,
one room check for the whole spend, and each track through the same
`download()` and its gate (one at a time, two while the one running is slow) as
its own row's ↓. It sits in the playlist's
action row after ⤮ and ↻, because those play and this only stores. Two facts
make a playlist different, and the control is built around both.

### It is paged, so the press reads the rest first

`/api/playlist` answers in pages. Since 2026-12-10 the list on screen loads
every page by itself (docs/ui.md, "The listener must not run out of PAGE"), so
by the press it usually holds them all and the control reads nothing; the read
below is for a press in the first seconds, while the list still loads. Until the list holds every page, the button states the
server's track count (`↓ DOWNLOAD PLAYLIST 160`), because the size is not known
yet. The press then reads the pages the list has not loaded
(`lib/downloads/playlist-pages.ts`), one every 3 s — the shuffle's gap, under
the route's 30 a minute per IP — with *"Reading the playlist: 100 of 160
tracks…"* and CANCEL on screen. **Nothing downloads during the read.** When the
list is known, the question opens by itself. A page that fails says so (*"Could
not read the whole playlist (100 of 160 tracks). Nothing was downloaded."*), and
TRY AGAIN goes on from that page.

The read is **module level**, like the download engine: leaving the page does
not stop it, and a control that mounts again finds the list for its count and
its STOP. It holds at most 4 playlists, never dropping one whose downloads still
run (its STOP would go with it), and a list read more than 10 minutes ago
is read again on the next press (its curator may have changed it), unless its
downloads still run. When the list on screen already holds every page, the
control uses those rows and reads nothing; when it loads its last page during a
read, the read stops.

### Its tracks live in many feeds, and some cannot download

`playlistPlan` (`download-rules.ts`, pinned by `check:downloads`) takes its cost
from `albumPlan`, so the album's four rules hold by the same code. It leaves out
two kinds of row an album does not have, and **counts each**, so the question
says what the press will not get:

| The naive version… | …and why that is wrong |
|---|---|
| fetches every row the page returned | an unresolved row (`Episode.unresolved`: Podcast Index has no record, or could not be asked) has no file to fetch |
| fetches and charges a video track | a video file is many times the song's size, and this feature stores audio for listening |

A video track is told by the type Podcast Index states (`audio/…` or
`video/…`); with no type, by the file name (`isVideoEnclosure`). One whose audio
file is known is that file, and is fetched ("A video is downloaded as its audio file"). A live item or
an HLS stream is left out by `isDownloadable`, as everywhere, and counted too.
The question reads, for example: *"Download 152 tracks (480 MB+)? Podcast Index
gives no size for 3 tracks. 8 tracks are left out: 5 not in Podcast Index, 3 video. Keep the app open
until it is done."* The last sentence is NEW EPISODES' reason (a hidden page
freezes; see "The background" below).

**The playlist is the container, never the parent.** `downloadPlaylist` hands
`download()` NO show. With the playlist as the show, `parentFeed` would fall back
to its guid for a track that states none, and record the playlist's guid, title,
art and medium as facts about that track (the review of #882 found it). So each
record carries the track's own `feedGuid` (or none), no playlist title or art,
and no medium; `/downloads` shows each track under its own album, and a boost
from there pays that album.

### Proof

`npm run check:downloads` replays the `playlistPlan` vectors against the naive
version. `npm run e2e:playlistdl` drives a 9-row playlist in three pages, with
every `/api/*` answer canned and every enclosure answered by CDP with a 4 KB
silent WAV after 400 ms, so it needs no Podcast Index key. It checks: the button
states the whole count before the press, and nothing is fetched; a failed page
says so and TRY AGAIN asks only that page; the press reads the pages in order
with the 3 s gap and then asks; the question states the count, the size, the
unsized track and the three left out (not found, not asked, video); CANCEL
spends nothing; a 90 MB quota refuses the 100 MB playlist before one request,
with the shared no-space sentence;
STOP keeps what finished and requests nothing more; the rest fetches only what
is not stored, never two at once (the fake host is not slow), never the video; 6 records, each with its own
album's guid (none for the track that states none, never the playlist's) and
no medium; `/downloads` lists them under their albums; no
overflow at 390 px or 1280 px; the question also opens inside the iOS app (the
`window.Capacitor` stub of `e2e:iosapp`).

## Download + queue all (NEW EPISODES)

**New › Episodes (Favorites › NEW EPISODES until layout E) offers one press for the whole list: download each
episode, add it to the queue, then take its row off the list** (#793, from the
installed Buddy app on Android: *"click a button that would automate the
download, add to queue, and remove from list in that order for each episode"*).
It is an exception to "bulk download" below, approved by Chad on
2026-12-05, and it carries the album's two guards unchanged:

**It is on Podcasts only, and takes only the rows that page paints.** The new
tracks of saved albums are Music › Following's; they are still rows of the one
`bmb:newmarks` list, split at paint time by `splitNewEpisodeRows`
(`lib/tabs.ts`), so QUEUE ALL never queues a track. The music page had this
control too from PR 3b until 2026-12-25, when Chad's layout A made it one list
of albums and tracks with no bulk control (`ui.md`, "Music › Following").
`e2e:newbatch` section 13c pins it.

- **The count and the size are on the control before the press**: `↓ DOWNLOAD +
  QUEUE ALL · 4 · 640 MB`. The cost is `albumPlan`'s (through
  `newEpisodesBatchPlan`), so the four rules in the table above hold here by the
  same code: an episode on the device costs nothing, a URL listed twice is one
  file, a live item is left out, an HLS manifest is never fetched or charged,
  an unknown size shows `+`.
- **The first press spends nothing.** It asks — *"Download 4 episodes (640 MB)
  and add them to the queue?"* — and says the two things true of this press
  only: each row leaves the list when it is in the queue, and the app must stay
  open. No cellular warning (Chad's choice): the question with the total is the
  guard, as it is for an album.

The control sits at the **top** of the list (Chad's choice): the listener presses
it after removing what they do not want with ✕, and on a list longer than a
screen a control at the bottom is out of sight. It waits for
`downloadManager.ready()` for the album's reason, and hides on a failed read.

**It works on the whole list, because the whole list is on screen.** Until
2026-12-05 the list showed 12 at a time behind SHOW MORE and the press took only
those 12. Chad, after a sign-in showed 35: *"it might as well just load the
whole list since that's on one page now."* Every row renders (at most
`FAV_NEW_CAP`, 250); each cover is `loading="lazy"`, so a row below the fold
costs markup, not artwork bytes. The reader still trims with ✕ before the
press, and the question names the count and the size.

**The press takes the rows the listen queue has room for, and no more.** The
run stops before the download that would not fit in the queue
(`LISTEN_QUEUE_CAP`, 50), so `newEpisodesBatchPlan(rows, room)` stops at the
same row: the first one the queue cannot take (a row already in the queue
takes no place). The count on the button, the size in the question and the
room check before the press are for those rows only. A plan over the whole
list charged downloads that can never happen, so a 250-row list could be
refused for space the run would not use (review of #800). The question names
what stays (*"The queue has room for 5 more, so 3 stay on this list."*). A
queue already full shows no button, only a line that says why
(`data-batch="full"`); a run that ends with rows left out for room says *"The
queue is full (50)."*, as a run that reaches a full queue does.

**A stream is queued, not downloaded** (Chad, 2026-12-05, on "Jorfest 2026" from
Pixel Palace, an `<item>` whose enclosure is a Cloudflare Stream HLS manifest:
the button said 34 over a list of 35 — *"you can queue it, but you can't
download"*). `enclosureKind` (`download-rules.ts`) tells a `'file'` from a
`'stream'` (an `.m3u8`), a `'live'` item and `'none'`; `isDownloadable` is its
`'file'`. The plan takes a stream like any row — it takes a place in the queue,
so the 50-room rule counts it — and lists it in `plan.streams`; `albumPlan`
neither fetches nor charges it. `batchStep` sends a stream (`streamOnly`,
read off the FEED's episode, which is what the queue will play) straight to
`'enqueue'`, then `'remove'`: no download step and no space check. With a
stream in the list the button says both counts — `↓ QUEUE ALL 35 · DOWNLOAD 34
· 1.1 GB` — and the closing sentence counts the streams apart (*"35 episodes
added to the queue: 34 downloaded, 1 stream with nothing to download."*). A
list of streams only says `QUEUE ALL 1`, asks *"Add 1 episode to the queue?
There is nothing to download."* and answers ADD TO QUEUE.

**Every row the press leaves on the list is named, so the count never
disagrees with the list unexplained.** `plan.left` holds each row it does not
take and why — `'live'`, `'unplayable'` (no guid or no URL) or `'same-file'`
(the same file as an earlier row) — in list order; a row cut for queue room
is `overRoom`, never `left`. The line under the button (`data-batch="notes"`)
says what the streams do and names what stays: one row by title (*"“Live
from the studio” stays on this list: it is live."*), more by reason (*"3 stay on this
list: 2 are live, 1 cannot be loaded from its feed."*). It is not shown over
the question, and it stays when no button is left. `npm run e2e:newbatch`
section 13 pins it.

### A row leaves only when its episode is on the device AND in the queue

`batchStep` (`download-rules.ts`, pinned by `check:downloads`) decides each
row's next step from its facts, and `lib/new-episodes-batch.ts` is the async
shell around it that holds no rule of its own. The row is the listener's to-do
list and its mark has already moved past it, so a row removed early is an
episode that is neither downloaded nor queued and that nothing will show again.
The obvious version — run the three steps, remove at the end — is wrong three
ways, each a vector:

| The naive version… | …and why that is wrong |
|---|---|
| removes the row after a failed download | the episode is gone from the list and was never saved |
| downloads before it asks whether the queue is full | spends the data on an episode the queue then refuses (`LISTEN_QUEUE_CAP`, 50) |
| goes on after the device says no room | fails every remaining row one by one instead of stopping once |

The rows are worked **in list order, newest first** (Chad's choice), **one at a
time** — the engine's queue runs one download anyway, and the run waits for each
before it starts the next, so the progress line names one episode.

**Except a SLOW row** (Chad, 2026-12-05: 14 of 34 rows went fine, then one
self-hosted show at 94 KB/s held the other twenty behind its 222 MB file —
*"let's apply that fix where we just start moving on to the next one also"*).
The run races each row's download against `downloadManager.whenSlowBeside`: once
that download has been slow for a whole window and the engine would start one
more beside it, the run goes on to the next row, and the slow row finishes by
itself through the same `batchStep` — downloaded, queued, removed. What follows
from that, each on purpose:

- **The slow episode joins the listen queue when its download ends**, after rows
  that were below it on the list. Queueing it before its bytes are stored would
  break the rule below.
- **Its place in the queue is held** while it downloads (`queueFullFor`): a later
  row cannot take the last place and leave 222 MB spent on an episode the queue
  then refuses.
- **Its bytes count in the next row's room check** (`bytesBehind`): they are not
  on disk yet, so `roomFor` cannot see them.
- **STOP cancels every download the run started**, the slow one too, and still
  never one the listener started with a row's own ↓.
- **The run ends when the last row it started ends.** The card names the row it
  works on, and the slow one under it (*"Slow host, still downloading: …"*); when
  only the slow one is left, the card is that row's again.

**The feed's own episode, never the row.** The rows are Podcast Index records,
which carry no value block, so the row's own QUEUE and ↓ each load the feed's
episode first (`loadEpisodeFromFeed`). The run does the same, once per row, and
hands that one episode to both the download and the queue. A row with no `guid`
cannot be loaded that way, so it is not counted, not charged and not worked on;
the line under the button names it (`plan.left`, `'unplayable'`).

### What stops it, and what each stop keeps

- **STOP** cancels the download the run started and keeps what finished. It
  never cancels a download the listener started with a row's own ↓: the run
  only waits on that one, and STOP ends the wait at once (`stopped`) while the
  download goes on. **STOP ends the run at once also while a row loads its
  feed**, and that row stops at its next check through the run's OWN flag
  (`over`, set when the run ends). `stopAsked` is the press's flag and the next
  press resets it, so a row still loading its feed went on inside the next run:
  its title on that card, and the row downloaded and queued after the listener
  had stopped the run and removed it (#812's approver; `e2e:newbatch` 13b).
  Waiting for the row instead held STOP for as long as the feed took.
- **A full queue** stops the run *before* the next download.
- **No room** for the whole spend refuses the press before anything starts
  (the album's check); no room for one episode stops the run once — and so does
  a download the STORE refused for space after the estimate said yes (see "The
  estimate's quota is a LIMIT, not free space"). Both say it with the browser's
  numbers and link to Downloads.
- **An account switch** stops it: the list and the queue belong to the account
  the press was made in.
- **A failure** — a feed that did not answer, a download that did not finish,
  an add the queue refused — leaves that row on the list, and the run goes on.
  The closing sentence counts them and quotes the first one's own message.
- **✕ or CLEAR during a run** takes those rows out of it
  (`skipNewEpisodesBatchRows`): a row the listener just removed is not
  downloaded or queued.

In every case the rows not yet done stay on the list, so a second press finishes
them — and one whose download did finish is queued with no new download.

### The run is a module, and the section must not paint its rows back

The run lives in `lib/new-episodes-batch.ts`, at module level like the download
engine, because a press can run for minutes and leaving `/favorites` is not a
request to stop. It removes a row from DISK (`removeNewEpisodeRow`, the same
write ✕ makes) as each one reaches the queue. Two things in
`favorites-new-episodes.tsx` keep that true on screen:

- the section takes the run's `removed` keys into its `dismissed` set and off
  its rows;
- a check pass **re-reads `dismissed` from disk before it writes the list
  back**. It copies the rows when it starts, so without that re-read a pass
  that was running while the run removed rows wrote them back. NEW MUSIC does
  the same at the end of its pass.

### A second `download()` of the same file waits for the first

`DownloadManager.download` answered `true` at once for a file already queued or
downloading. Every caller before this one discarded the answer (`void`), but the
run awaits it and then asks `isStored` — so a row whose own ↓ was pressed first
would have moved on with its bytes still arriving. It now returns the promise of
the download in flight (`inflight`), so it resolves when the bytes are stored or
the download fails. It still never starts a second fetch.

**A cancelled download leaves the line at once** (`acquire`). A download waiting
for the one slot used to see its abort only when the slot came, so a cancel
behind a long download did nothing for minutes: the row read "queued", a second
↓ was told a download was on its way, and STOP waited for somebody else's
episode. Only a download that got the slot gives it back (`acquired` in
`fetchInto`) — a release from one that never had it would start two at once.

### The background

A web app cannot download in the background. Chrome on Android freezes a hidden
page after about a minute (the #793 report's own playback log shows
`vis state=hidden`, then `freeze` sixty seconds later), and the run freezes with
it and goes on when the app comes back. A download the freeze breaks fails like
any other: its row stays, with its error. That is why the question says *"Keep
the app open until it is done."*

### Proof

`npm run check:downloads` replays the `newEpisodesBatchPlan` and `batchStep`
vectors against the naive versions above, and `DownloadSlots` against six wrong
gates (see "One at a time"). `npm run e2e:slowdl` drives a slow row against
throttled local hosts (see the same section). `npm run e2e:newbatch` drives the
section at 390px with mobile emulation, signed out, with the list seeded on disk
and every route and enclosure answered by CDP (a 4 KB silent WAV after 400 ms —
real audio, because adding to an idle queue selects its head and the player
drains a file it cannot decode). It checks: the count and size on the button; the
first press requests nothing; one request at a time in list order; a row still on
the list while its download runs and gone, with its episode queued, when the next
starts; the FEED's episode in the queue; a 404 row stays with its message; STOP
keeps what finished and requests nothing more; a full queue stops before the next
download, and the button and the question count only the rows the queue has
room for; a queue already full shows no button and requests nothing; a row
whose own ↓ runs is fetched once; ✕ mid-run skips that row; a
reload mid-run keeps every unfinished row; a client navigation away does not stop
the run, and a check pass that was held across it does not write the rows back;
STOP while the run waits behind another download ends it within 3 s; STOP while
a row loads its feed ends the run within 3 s, and that row never runs inside the
next press (13b); STOP on a
row whose own ↓ runs ends the run and lets that download finish; every row is
on the page (no SHOW MORE) and the press counts all of them; a failed row keeps
its title wide, with its
message on a line below; a stream is queued and never requested by the press
(the queue gets a head first, so the PLAYER's own load of its head is not
mistaken for a download), with both counts on the button, the line under it
naming the stream and a row with no guid, and the closing sentence counting
the stream apart; no overflow at 390px. Four of its checks were proved by
mutation: without the end-of-pass disk re-read, section 9 fails; with the old
`acquire`, section 10 fails; with STOP cancelling a joined download, section 12
fails; with the old stacked error, the failed-row check in section 3 fails.

**A finished run's sentence is forgotten when the section unmounts**
(`forgetNewEpisodesBatchResult`), so it never sits over a list a later check
refilled. **A run that ends while no section is on screen forgets it at once**:
`viewNewEpisodesBatch` counts the sections on screen, and the run's `finally`
forgets the sentence when the count is 0. Forgetting only on unmount kept the
sentence in a production build (`e2e:newbatch` §9) and passed in `next dev`,
where React's double mount ran the forget a second time after the run.

## One at a time

The queue runs a single download. StableKraft runs three, and three is right for a
music app on wifi. Here it is wrong: the feature exists for a connection too thin to
stream on, and on that connection three parallel downloads starve the episode the
listener is playing right now — turning the fix into the symptom.

### Unless the one running is slow — then two, never three

A queue that waits for a slow HOST waits for nothing it can change. Chad,
2026-12-05: DOWNLOAD + QUEUE ALL took 14 of 34 episodes, then sat for many minutes
at 10-15% of one self-hosted 222 MB episode at about 94 KB/s, with twenty behind
it. So `DownloadSlots` (`download-rules.ts`, the engine's gate) lets the next
waiter start beside a download that has brought in less than
`SLOW_DOWNLOAD_BYTES_PER_SEC` (200 KB/s, 1000-based) over the last
`SLOW_DOWNLOAD_WINDOW_MS` (30 s), and never lets more than
`MAX_DOWNLOADS_AT_ONCE` (2) run.

| The obvious version… | …and why it is wrong |
|---|---|
| a pool of two, always | two downloads on every connection, slow or not — the rule above, half broken |
| bytes over time since the start | a download that ran fast for ten minutes and then stalled has a high average and holds the queue now |
| judged at the first tick | a host that takes 4 s to its first byte reads as dead |
| a third when both are slow | two slow hosts are two ends of the same thin link as often as not; the cap is the cap |
| slow once, slow for good | a download that speeds up keeps letting others in |
| a long gap between ticks means a freeze | a hidden tab's timers run once a minute, so switching tabs would turn the rule off; only the page's `resume` event restarts the windows |

`check:downloads` drives the real class with a fake clock, a fake host at 94 KB/s
and fake fast ones, and replays each run against each of those versions.
`npm run e2e:slowdl` (`next dev`, about four minutes, the real constants) drives
DOWNLOAD + QUEUE ALL against a local server that writes each file at its row's
rate: the second row starts beside a slow one after 30 s and never a third
beside two slow ones; every file is requested once and stored whole; the slow
episodes join the queue last; a fast first download that runs longer than a
window keeps the queue one at a time; a connection broken mid-file leaves its
row with "The connection broke after 1.0 MB of 2.0 MB." and a RETRY that
downloads the feed's episode; a hidden tab keeps receiving bytes, and a client
navigation to Home and back stops nothing; the episode page's DOWNLOAD tile shows
the same error with RETRY under it. With the line set to 0 it fails 7 checks.
`SHOTS=<dir>` saves the slow line, the failed row and the tile at 390 and 1280. The
slow download is never stopped or restarted: the gate can only let one more
begin. What starts beside it is judged on its own window, so when the slow one
ends or speeds up the queue is one at a time again.

**The gate alone does nothing for DOWNLOAD + QUEUE ALL.** That run awaits each
row's download before it starts the next row, so the engine never holds more than
one of its downloads to choose from. The run has to move on by itself
(`whenSlowBeside`, in "Download + queue all" above); a change to the engine's
concurrency that leaves the run as it was changes nothing for that button.

**What it costs.** On a link that is itself below 200 KB/s every download is
slow, so after 30 s two run at once — one more than the rule above, never three.
That is the price of the fix Chad approved; nothing tries to tell a slow host
from a slow link. Two files used to sit in memory at once until each was stored:
two 300 MB files raised Chrome's page by 829 MB. Written as parts, the same pair
raises it by 40 MB at 2 MB/s ("What a download costs in memory", below). Large
pairs on an iPhone are untested.

**The meter.** `downloadBytes` reports the running byte count on every chunk
(`onBytes`), which only moves a number; `onProgress` fires on 5% buckets and not
at all without a length, so it cannot be the meter. The engine asks the gate
again every `DOWNLOAD_GATE_TICK_MS` (2 s) while anything runs, because a stalled
download delivers no chunk to ask with.

`AbortController` is created **before** the queue slot is acquired, so cancelling
something still waiting is honoured and never issues a fetch.

## What a download costs in memory

**Before PR 3 of the plan, a download cost about one and a half times the file
in the page, and two at once cost twice that.** `downloadBytes` kept every chunk
(`chunks`), copied them into one Blob, and stored that with one `cache.put`, so
the whole file was in memory twice before it was saved. iOS can close a tab that
does that with a 222 MB episode (#813), and the slow-host rule lets two run at
once. The plan to write each 8 MiB part to IndexedDB as it arrives is in
https://github.com/ChadFarrow/boostmebitch/pull/821 (a plan PR that stays open);
the tables below are the numbers it had to move, measured first, and then the
numbers after its writer.

Measured 2026-12-06 in the Ubuntu sandbox (Linux, 8 GB), one file of 300 MB
(1 MB = 1,000,000 bytes), PSS in MB. "Page" is the renderer (WebKit: the web
process); "all" is every process of the browser. Rise = highest sample during
the case minus the mean before it.

**The app** (`e2e:dlmemory`, Chrome, a production build), DOWNLOAD + QUEUE ALL:

| Case | Page rise | All rise |
|---|---|---|
| One download, full speed | 468 | 653 |
| Two at once (one slow for 32 s, then both at 20 MB/s) | 829 | 1,218 |
| Play the stored file from `/downloads`, seek to 90% | 0 | 24 |

**After the writer (PR 3)** — the same machine, the same cases, `e2e:dlmemory`
with `RATE_MBPS=2` and with the host at full speed:

| Case | 2 MB/s: page / all | Full speed: page / all |
|---|---|---|
| One download | 24 / 43 | 152 / 282 |
| Two at once | 40 / 74 | 144 / 311 |
| Play the stored file, seek to 90% | −1 / 27 | −9 / 19 |

**PR 3 is judged at 2 MB/s, a network's rate, and passes the plan's limits
there (page 64 MB, all 96 MB).** At full speed (75 MB/s from loopback) Chrome's
network service reads ahead of a page that is busy writing, as the probe
predicted below; that is still 3 to 6 times less in the page than before. Every
case also checks that each file is 36 parts of 8 MiB that join to its size, with
no part left over.

**The two storage paths with no app** (`e2e:dlprobe`; "today" is the path
above, "parts" the planned writer: exact 8 MiB Blobs, each `put` awaited to its
commit; play = a blob: URL in a fresh `<audio>`, seek to 90%):

| Path | Chrome, full speed | Chrome, 2 MB/s | WebKit, full speed | WebKit, 2 MB/s |
|---|---|---|---|---|
| today: write | 420 / 631 | 452 / 612 | 1,666 / 1,966 | 1,760 / 2,302 |
| today: play | 10 / 44 | 10 / 33 | 964 / 1,977 | 959 / 1,474 |
| parts: write | 71 / 144 | 40 / 72 | 297 / 407 | 116 / 150 |
| parts: play (one Blob of 36 parts) | −13 / −4 | 11 / 35 | 844 / 1,332 | 661 / 804 |

Each cell is page rise / all rise. Each WebKit path ran in a fresh browser
(`ONLY=`), because WebKit lets no script force a GC.

What the numbers say, and what each one does not:

- **Parts cut the page's cost of a write 6 to 11 times in Chrome and 6 to 15
  times in WebKit** (full speed to 2 MB/s). That is the whole case for the plan,
  and it holds in both engines. Today's cost does not fall with the rate: the
  whole file is held either way, only for longer.
- **The plan's first limits for PR 3 (page 64 MB, all 96 MB) hold at 2 MB/s (40
  / 72) and not at full speed (71 / 144).** At full speed Chrome's network
  service reads ahead of a page that is busy writing parts. So PR 3 checks its
  limits at 2 MB/s, a network's rate, or sets them from the full-speed row with
  room for that read-ahead, and says which.
- **Playing a stored file costs almost nothing in Chrome, from either path**:
  the media element reads the Blob in ranges. **WPE on Linux used two to three
  times the file's size to play it, from either path.** iOS plays through
  AVFoundation, not GStreamer, so this row says nothing about an iPhone; it does
  say the planned reader does not make playback worse than today's.
- **WebKit's stream gave chunks of about 16.7 MB, Chrome's of 64 KB.** A writer
  that flushes "when the buffer passes 8 MiB" made 18 parts of 16.7 MB in
  WebKit, so the planned writer cuts EXACT parts out of a chunk, as the probe
  does.
- **A private WebKit context refused a Blob in IndexedDB** ("Error preparing
  Blob/File data to be stored in object store"), in Playwright's WPE build of
  2026-12-06, long after Safari 17.4's fix of bug 268037. The plan's probe and
  its fall-back to the in-memory path are needed, not a precaution.
  `PRIVATE=1 BROWSER=webkit npm run e2e:dlprobe` shows it.
- **WPE answered `MEDIA_ERR_SRC_NOT_SUPPORTED` (4) now and then for a Blob that
  played on the next try** — today's Cache path as often as joined parts. The
  probe plays in a fresh element and tries twice, and says so; two failures in a
  row are real.
- **None of this is an iPhone.** No number here is a jetsam limit, and the
  iPhone 11 was not connected (Chad, 2026-12-06). Each PR of the plan says "not
  measured on iOS".

**Running them.** Linux only (they read `/proc`); docs/testing.md has the
harness notes.

```bash
npm run build && npm run e2e:server -- start -p 4041 -H 127.0.0.1      # another terminal
APP_URL=http://127.0.0.1:4041 HOST_PORT=4042 npm run e2e:dlmemory
APP_URL=http://127.0.0.1:4041 RATE_MBPS=2 MAX_RENDERER_MB=64 MAX_TOTAL_MB=96 npm run e2e:dlmemory
HOST_PORT=4043 npm run e2e:dlprobe                         # Chrome
BROWSER=webkit ONLY=today HOST_PORT=4043 npm run e2e:dlprobe
BROWSER=webkit ONLY=parts RATE_MBPS=2 HOST_PORT=4043 npm run e2e:dlprobe
```

`SIZE_MB` sets the file (default 300), `MEM_OUT=<file>` writes the results as
JSON, and `MAX_RENDERER_MB` / `MAX_TOTAL_MB` make `e2e:dlmemory` fail above a
rise. Both scripts serve the file from a local host with
`Access-Control-Allow-Origin: *`, so the app takes the DIRECT path: the proxied
path (`/api/audio`) runs the same buffering code, and the route refuses a
loopback host (`safeFetch`). `e2e:dlmemory` takes about 2 minutes,
`e2e:dlprobe` under a minute at full speed and about 6 at 2 MB/s.

---

## A download stored as parts

**Every download writes its bytes to IndexedDB as they arrive, 8 MiB at a
time.** The plan in https://github.com/ChadFarrow/boostmebitch/pull/821 lands in
four PRs: measure (#822), reader (#823), writer (#824), start again on open (PR 4). The
reader came before the writer so that a revert of the writer leaves every file it
wrote playable. **Never revert the reader while the writer is live**: the old
reader cannot see parts, so every parts download would read as evicted and its
Blobs would stay on disk with nothing to reach them. Roll back writer first, then
reader.

**The writer** (`downloadBytes`, `downloads-cache.ts`):

- **Exact parts of `PART_BYTES` (8 MiB)**, cut out of whatever chunks the network
  gives: WebKit's are about 16.7 MB, Chrome's 64 KB. Each part is its own
  transaction, awaited to its COMMIT (`putPart`), while the read waits — the
  network buffers meanwhile, so the page holds one part, not the file.
- **A part is also written at the end of every proxied piece, at the end of the
  file, and after `PART_MAX_AGE_MS` (10 minutes) of holding bytes.** The last
  keeps a live run younger than the sweep's hour on any link, however slow;
  `check:downloads` holds the one well under the other.
- **A refused part stops the download THERE.** A quota refusal says "No space"
  with the numbers at the part that did not fit, not after the whole file came
  in (`e2e:storagefull` section 5: a 40 MB file stopped with the host still
  sending). Any other refusal names itself (`storeFailedMessage`).
- **Every end that is not success deletes the run, unless `partialEndVerdict`
  keeps it**: a cancel, a changed file, a host that cannot continue, a record
  write that fails always delete it; a broken connection, no space and a host
  that sends nothing keep it only when the download can go on from it
  (`canContinue`: proxied, with a validator and a stated total). A delete that
  fails leaves an orphan, which the sweep takes.
- **The record is written last, and only after `partsVerdict` says the parts
  are the file.** It carries `storedType`: the host's `content-type` (none
  through `/api/audio`, which answers octet-stream on purpose), else the feed's
  `<enclosure type>`, else `audio/mpeg` — and only ever an `audio/…` or
  `video/…` type (`blobMediaType`). The Blob URL is this origin's, so a host's
  `text/html` there would be a page of ours. The reader filters it again, so a
  record written by anything else is filtered at play time too. The Cache path
  takes the same rule both ways: it used to store a direct download under the
  host's raw `content-type`, so `getObjectUrl` re-types an entry from before
  (a Blob wrapped in a Blob, no copy), and `e2e:downloads` section 16 seeds one
  as `text/html`.
- **The probe.** The first download of a page stores and deletes one byte under
  a key no download has (`partsStoreMode`). A browser that refuses it — a
  PRIVATE WebKit context ("Error preparing Blob/File data to be stored in object
  store", measured 2026-12-06) — downloads the old way for the rest of the page:
  the whole file in memory and one `cache.put` (`e2e:slowdl` section 5). A QUOTA
  refusal of that byte is "No space" before the request, and is asked again next
  time.
- **An empty body is refused** ("The host sent an empty file."): the Cache path
  once stored a 0-byte file, which played nothing.

- **A database of its own, `BmbDownloadPartsDB` v1**, not a store in
  `BmbDownloadsDB`. A version bump there is blocked while any tab still holds
  version 1 open, and an iPhone keeps tabs for days: the new tab would fail its
  open and say "Couldn't read your downloads". Both stores are made in v1 —
  `parts` (key path `[key, run, index]`) and `partials` (key path `key`, for the
  restart on open) — so neither PR that follows needs an upgrade. Both download
  databases close themselves on `versionchange`.
- **No index.** Every read is a primary-key range on the store itself. WebKit bug
  292142 (iOS 18.4.x) ended the Networking process when a second tab read an
  IndexedDB Blob through an index.
- **A record names its run** (`store: 'parts'`, `partsRun`, `storedType`). A run
  is one download attempt (`randomId()`); its record is written only after its
  last part. So a record still means "the whole file is here", and that is what
  the Cache API's single atomic `put` used to guarantee. `partsVerdict` is the
  check at read time (see "Eviction is expected").
- **Playback joins the parts without a copy**: `new Blob(blobs, { type:
  storedType })` is a list of references, and the element reads byte ranges
  from them. The type is kept on the record because there is no cached
  `Response` to carry a `content-type`.
- **The sweep.** Once per page load, 15 s after the first GOOD library read,
  the manager deletes every run that no record and no `partials` row names and
  whose newest part is an hour old (`orphanRuns`). It reads both again, from
  disk, first: a
  download another tab finished is named only by a record this tab has not seen,
  and a run another tab is still writing has no record at all — the age test is
  what spares it. After a failed read nothing runs.
- **A parts file the element refuses streams instead, once.** `<Player>` parks
  the element inside its `error` event (the native-HLS hand-off's reason), marks
  the episode, logs `src.localfail`, and attaches the enclosure. The record is
  KEPT: WPE refused Blobs now and then and played them on the next try ("What a
  download costs in memory"). The next play of the episode tries its file again.
  A file stored the old way shows the error as before. The refused file's
  pending `play()` calls must not pause the stream: `pauseIfStillCurrent`
  ignores a `NotSupportedError` for a call made on an empty element (see
  [`ui.md`](ui.md), "the track after a dead one must PLAY").
- **Every delete takes the parts**: DELETE, DELETE ALL (both stores, `partials`
  too) and delete after playing take every run of the file. **An eviction takes
  only the record's OWN run** (`deleteRun`): another tab may be writing a new run
  of the same file at that moment, and the sweep takes any run nobody finishes.
  The sweep also skips a file this tab is downloading now.

`e2e:downloads` section 16 seeds parts by NAME, as every other section seeds the
Cache API, and waits for the APP to create the database first. **Every e2e that
reads what the app stored goes through `scripts/dl-storage.mjs`** (`storedFiles`,
`RESET_DOWNLOADS`): it reads both stores by name, so a test of a stored file does
not pass or fail on which store holds it, and a reset does not leave parts to
fill the next case's quota.

---

## A download that outlives its page

**A download that was waiting or running when the page went away starts again by
itself at the next open** — Chad, 2026-12-06: *"A reload, a reloaded app. When open
backup should pick back up these downloads."* PR 4 of #821. A proxied one goes on
from the byte its saved parts reach; a direct one starts again from 0.

**The `partials` row is the download's promise, and it has ONE writer per moment.**
One row per file key, in `BmbDownloadPartsDB`:

- **Written when the download is QUEUED** (`queuePartial`, one transaction: an
  existing row that has not failed is kept as it is; a failed one is queued again),
  before the lock and before the first byte — so a reload while it waits brings it
  back.
- **Updated with every part, in the SAME transaction as the part** (`putPart(part,
  row)`): `heldBytes` can never name a part that did not commit, or miss one that
  did. A run's saved bytes are re-read at the restart anyway, and only the
  contiguous prefix counts (`heldPrefix`).
- **Deleted when the record is written** (the record names the parts now), on
  CANCEL, DELETE and DELETE ALL, and at the end of a download whose end keeps
  nothing.
- **Every other end is `partialEndVerdict`'s**, one table for the writer (its run)
  and the manager (the row):

  | End | Saved parts | Row | Starts again on open |
  |---|---|---|---|
  | cancel | deleted | deleted | no |
  | page gone, broken connection | kept if it can go on | kept | yes |
  | no space, host sent nothing | kept if it can go on | kept if it can go on | no: RETRY |
  | changed file, host cannot continue, too many pieces, too large, other | deleted | deleted | no |

  **A no-space refusal never starts again by itself**: it would spend the same
  bytes to be refused the same way on every open. It waits for RETRY, which
  continues from the saved bytes.

**Only a proxied download can go on from saved bytes** (`canContinue`: proxied, a
non-empty validator, a stated total, and 0 < saved < total). A direct download's
host sends no validator the page can read, and its `Content-Range` is unreadable
cross-origin unless the host exposes it, so a direct one restarts from byte 0 —
its row is kept so that it STARTS, not so that it continues. A resume asks
`/api/audio?from=<saved>` and checks the answer with `pieceMatches` against the
row's total and validator; a mismatch is `changed`, and keeps nothing.

**The restart (`reopen`) runs once per page load, after a GOOD library read.** It
lists the rows, drops one whose file now has a record (the page went away between
the record and the row's delete), one `openVerdict` calls expired, and one whose
URL `isDownloadable` refuses (disk is a second parse site: RETRY's rule applies
here too), shows a failed one as its sentence with RETRY, and queues the rest
(`dueOnOpen`) **in the order they were pressed, through `enqueue`** — the same
queue, slot gate, room check and refusals as a press. Nothing restarts in a loop: a
restart that fails on the connection waits for the NEXT open.

**At most `MAX_RESTARTS` (3) opens in a row start one download by itself.** `reopen`
counts each restart on the row (`restarts`) before it starts; at the limit the row
waits for a tap — paused ("Press CONTINUE"), or its failure with RETRY. A press (↓,
RETRY, CONTINUE) sets the count to 0 (`queuePartial`). Without it, a host that
always breaks late cost the file's size on every open, for ever, and a direct
download starts from byte 0 each time (both review lenses of #825). A row that does
not start again goes after `PARTIAL_KEEP_MS` (7 days) untouched, with its parts.

**Two tabs never download one file at once: the Web Lock `bmb-dl:<key>`.**
**The place in line comes first, before any await** (`fetchInto` asks for its slot
synchronously): the row's write, the lock and two reads do not finish in the order
they began, and when the slot was asked after them, three downloads restarted on
open began A, C, B (`e2e:dlrestart` section 1, once in five runs). With its slot, a
download asks for the lock `ifAvailable` (`inTurn`), as the plan in #821 said. It
is free in all but one case. Held, another tab is downloading this file, so this
tab **gives its slot back** — the next download goes — and does not skip the file
either: it WAITS for the lock, shown queued, then asks for a slot again and — inside
the lock — reads the record from disk, finds the first tab's file, and fetches
nothing. (Skipping, the plan's version, would show nothing at all for a file the
first tab is fetching.) **A download's own ends, and DELETE of one download,
delete inside its lock**, so a tab never deletes the run another tab is writing: a
cancel or a no-space refusal while waiting for the slot takes the lock if it is free
(`settleIfFree`); a cancel while another tab holds it deletes nothing on disk; and
DELETE (`remove`) WAITS for the lock (`underLock`) — this tab's own download gives it
back once it has settled, another tab's once it ends, and then that file goes too.
Before the #825 review DELETE ran outside it: a DELETE of a "Not finished" row while
another tab wrote that file was LOST — the writer wrote its row and its record
anyway, and the whole file stayed (`e2e:dlrestart` 3b fails so on that code,
measured 2026-12-06); on a file of more than one part, the parts written before the
DELETE go from under the record (the reviewers' case, not driven). Four deletes take no lock, each safe without it: DELETE ALL (it
clears every store, and a file another tab was writing then reads as evicted, so no
wrong byte plays); the eviction self-heal (`forgetEvicted`, only the run its own
record names); the sweep (`orphanRuns`, only runs no record, no row and no tab
names); and `reopen`'s cleanups (a row whose record exists, or one nobody touched
for 7 days — neither is a download any tab is running).

**A browser with no Web Locks starts nothing by itself** (`openVerdict`'s
`paused`): two tabs could both restart the file. The row shows `paused` — outlined,
its fill standing still at the saved share, its saved percent where the size goes,
"Continue the download of …" — and a press runs it without a lock, which is no
worse than before. The still fill is the only mark at the `icon` size (/new's
rows), which has no size slot. Safari has had Web Locks since 15.4, so this is for
old browsers — **and for any page over plain `http://`**: `navigator.locks` exists
only in a secure context, so a phone testing the app at `http://<LAN-IP>` sees
`paused` where production restarts by itself.

**Where it shows.**

- The ↓ control: a download that came back is `queued` with its fill at the saved
  share; a failure with saved bytes names them in its label ("… failed, 104 MB of
  222 MB saved. Press to try again.").
- **"Not finished" on `/downloads`**, above the library: every row, with its saved
  bytes on a line of their own (on the show's line a phone cut them to "4.5 MB
  of…"), its state or failure, and CANCEL, or RETRY (CONTINUE when paused) and
  DELETE. DELETE ALL takes them too. The header counts them, and the size counts
  their saved bytes, because the browser does.
- DOWNLOAD ALBUM and DOWNLOAD + QUEUE ALL charge a track with saved bytes only the
  rest (`albumPlan`'s `held`): the press continues from them.
- **A DOWNLOAD + QUEUE ALL run does not come back after a reload; its downloads
  do.** The run is a module of the page. The download it was running goes on by
  itself and is stored, but nothing queues it or takes its row off: the next
  press counts it as on the device (`e2e:newbatch` section 8).

**Proof.** `check:downloads` pins every rule above against its obvious wrong
version. `e2e:dlrestart` (a local host, every download direct): the order pressed
and one at a time after a reload, a broken connection that goes on at the next
open, two tabs that fetch a file once, no Web Locks → paused → CONTINUE, CANCEL,
and a seeded failure with saved bytes that the open leaves alone and DELETE
removes. `e2e:audiopieces` sections 7–10 (the real `/api/audio`, a real host): a
page closed mid-file goes on from exactly the saved half and joins the host's exact
bytes (SHA-256); a file that changed while the page was closed is refused with
nothing kept; no Web Locks waits, then CONTINUE goes on from the half; CANCEL keeps
nothing. **Not measured on iOS** (Chad could not connect the iPhone on 2026-12-06).

---

## What is deliberately not here

- **Offline boosting and an offline payment queue.** The value block is stored so a
  boost works once the network is back; nothing is queued while it is not.
- **Auto-download, and bulk download of anything but an album, a playlist or
  the NEW EPISODES list.** Both spend the listener's data without a screen in
  front of them. DOWNLOAD ALBUM, DOWNLOAD PLAYLIST and DOWNLOAD + QUEUE ALL are
  the three exceptions, and they are because they put that screen back: the
  total before the press, and a question before the spend (above). A fourth
  needs both guards and Chad's yes.
- **Continuing a DIRECT download from its saved bytes.** (Not the playback
  position, which docs/ui.md calls "resume".) A direct download that the page lost
  starts again from 0 ("A download that outlives its page"): a host's own
  `Content-Range` and validator are unreadable cross-origin unless it exposes them.
- **Downloading while the app is closed.** The restart needs the page open; a
  Background Fetch would need a worker that owns the bytes, which this app's
  network-first worker does not (below).
- **A precaching service worker.** The section above is the argument: a
  network-first worker is not precaching. The exceptions are the documents of
  `SAVED_PATHS` (app/sw.js/route.ts), saved with their files because a first visit otherwise leaves nothing
  to open offline with — and served only when the network fails or is too slow.
