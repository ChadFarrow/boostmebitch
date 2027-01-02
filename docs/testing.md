# Testing this app without breaking production

Read this before you test a change that touches favorites, mutes, follows or the
profile, and before you run `npm run build` on a machine that has a dev server up.

CLAUDE.md carries the two rules; the reasoning is here, because none of it is
reconstructible from reading the source.

## The dev server and `.next` collide in BOTH directions

**Stop the dev server before `npm run build`.** The build rewrites `.next` and the
running server then serves a mismatched chunk manifest.

**And `rm -rf .next` before starting `dev` again**, because the collision runs the
other way too. A dev server started on a `.next` that a production build wrote
inherits production manifests — `prerender-manifest.json` sitting beside
`static/development` — and serves a mismatched chunk graph. It surfaces as:

```
undefined is not an object (evaluating 'originalFactory.call')
```

That is a React Refresh error, and it reads as an application bug, which is why
this costs a session every time it happens rather than a minute.

**A phone or a second browser keeps serving those chunks from its own cache**, and
a plain reload does not evict them. Retest in a private tab, or you will debug a
fix that already landed.

## The test runner: `npm run e2e`

One command runs the browser tests (`e2e:*`), several at a time. Do not run them one after
another by hand: 28 agents of four days in December 2026 waited about 25 hours for tests and builds.

**How much a change is tested goes by its size** (Chad, 2026-12-27: "depending on how big the change is, how much testing
it gets"). Once, on the final code, before the merge:

| The change | Its browser tests |
| --- | --- |
| Small: the look, the words, a small feature | 1 or 2 tests of that part (and the quick checks, as always) |
| A bigger feature | its own new test, and the tests of its part |
| It goes right to the main site, not tried on alpha first, also when it is small | the same as a bigger feature |
| Payment (boosts, streaming, wallets, splits), any size | `npm run e2e -- set money`, and the tests of the changed part that are not in it |
| Sign-in or keys, any size | `npm run e2e -- set signin`, and the tests of the changed part that are not in it |
| A batch that goes to the main site | `npm run e2e -- set money signin`, on the final code of the batch |

- **The two video tests, `mainvideo` and `bgvideo`, run only when video code changes.** They take half an hour of test time.
- **A test that somebody sees red gets a repair or a task of its own at once.** It never just stays red.
- **No merge and no release needs a full run, and there is no night run,** not for alpha, beta or the main site. A full run took up to two hours, and
  agents waited for each other's.

`npm run e2e -- only queue,mutes` runs tests by name; `npm run e2e -- changed --list` helps to find them: it names what
the change touches, and why (`--base <commit>`: only what differs from that commit). It is a help, not a must. **A handful can miss a
test that nothing in the text links**, so read the list for a group that you did not think of. Name the tests that you ran,
and the reason, in `notes.md` of the review job. The reviews, `checks.sh`, the approver and the GitHub checks are as before.

**The two sets stand in one place, `SETS` in `scripts/browser-tests-map.mjs`.** `check:e2epick` fails when a set names a
test that does not exist or cannot run, and a run of a set with a test left out, for any reason, is not green. Measured on 2026-12-27 on the Mac mini, 2 tests at a time, all green, with no wait for the
lock counted: `money` (16 tests) 18 minutes, `signin` (12 tests) 15 minutes.

`npm run lint:fast` is the lint with a cache, for your own runs. The gate runs `npm run lint`, without it.

`npm run e2e -- clean` deletes its copies and builds (`.e2e/` in the worktree, about 30 MB a build). Do
that when the work is merged. The output of each test is in `.e2e/logs/<test>.log`. **A log stays there until its test runs
again, also after a checkout of another branch**: before you quote one as the result of a branch, compare
its time with the start of that run (on 2026-12-30 an old log of a PR stood in as proof for its base).

**Another disk for the builds.** With `VIBE_TEMP_DIR` set to a folder that is there and can be written, all
that is `.e2e/` in this section is `$VIBE_TEMP_DIR/e2e/<worktree>-<mark of its path>.noindex/`, and
`clean` deletes both. macOS does not index a folder with that end of its name; without it Spotlight read
49,945 script files of three builds, while the load stood above 40 (2026-12-26). There, and only there, Next's
build cache (760 MB a build) stays for the next build of changed code: 15 s in place of 23 s. The machine
that sets the variable cleans that folder. Not set, or the disk is away: `.e2e/` in the worktree. The runner
says which one it uses. The whole copy goes there, never a link to `.next` alone: Next looks for
`node_modules` from the real path of the build. A dev server's copy stays in `.e2e/`: `next dev` cuts the
long file names that it makes from there, and `iosapp` no longer knew the file of the Spark SDK.

**Exit code.** 0: all green. 1: something is red, or did not run. 3: nothing stayed red, but a
test was red first and then green alone; that is a state of its own, not a pass. 2: no run. The
last lines name each test that was skipped, red, or not run.

**No Podcast Index key.** A new worktree has none. On the Mac: `ln -s ~/Vibe/boostmebitch/.env.local .env.local`,
and take the link away after the work (`[ -L .env.local ] && rm .env.local`), because that file holds more than this key.
`all` does not start, exit code 2: 82 tests need the key, and a run without them looked like a full one and cost
25 minutes (2026-12-27). `all --no-key` runs the others on purpose, and writes no proof file. `changed`,
`only` and `set` run what they can, name the tests that they left out for the key, and end with 1. The runner only
looks if the file is there; it does not read it.

A test on the list "Red before the runner"
gets no second try when it is red at the check that `KNOWN_FIRST` names. Red at another check, the
report marks it NEW, and it gets its second try.

**The record of a full run.** `all` on a clean commit that goes to its end writes
`~/.local/state/vibe-kit/e2e/boostmebitch/<commit>.json` with what passed, was red, was red and
then green, and was skipped. `newRed` names the red tests that are not a known fault. With a changed file in the checkout, or after a stop, it writes none.

**How `changed` picks** (`scripts/browser-tests-pick.mjs`, whose header has the list): it lays the
change over the pieces of a file (a function, a component, one member of `storage`) and looks for
what a test says about them: an import, a name, a label, an address, a note in these docs, a
commit that changed both. There is no list of tests to keep by hand. The small written map is
`AREAS` in that file: the harness, the packages, the Next config and the global styles pick every
test; the player, the store and sign-in pick their whole group; **a file on a money path picks
every money test**, and so does a helper that `lib/v4v/` uses. When nothing links a file it says
`CANNOT TELL` and picks every test. A change of comments, types or docs alone picks none.
`check:e2epick` replays ten real merged PRs against it.

**One build for many tests.** Each state of the code is built once per profile, in a copy under
`.e2e/`, so your own `.next` and dev server are not touched and an edit during the run changes
nothing. Three builds serve nearly all tests: `plain`, `switches` (community playlists, clips and Nostr
playlists on) and `alpha`. `scripts/browser-tests-map.mjs` holds what the runner cannot read from a test: a
build, a database, a server value, a time limit. **A new test needs a line there only when it
asks for more than the plain build and `APP_URL`.** The servers are fenced as in `e2e:server`.

**How many at a time, and where.** `atOnce()` decides it once, at the start of a run. During the run
the number only falls (Chad comes back to the Mac), it never grows.

| Machine | At a time |
| --- | --- |
| The Mac mini, no key and no mouse for 60 minutes, on any day | 3 |
| The Mac mini, while Chad is there | 2, behind his apps (the kit's `give-way.sh`) |
| The Mac mini, Wednesday 16:00 to Thursday 01:00 (New York) | none, and it says why |
| The laptop's closed-off space (6 threads, 15 GB) | 3 |
| The Ubuntu sandbox (3 CPUs, 9 GB) | 1 |

**Run on the Mac first**, and on the laptop or in the sandbox when the Mac runs none (Chad, 2026-12-26).
A new test starts on the Mac with 35% of the memory free and load 10 or less, one start at a time. The free
memory alone was not enough: with six tests here and two other agents at work, 11.8 GB were swapped out and
macOS stopped other jobs (2026-12-26). So from 8 GB of swap in use a new test needs 50% of the memory free
and less than 100 MB swapped out in the last 30 seconds. (macOS gives swap back slowly: the number stood at
8.7 to 9.0 GB for two minutes in which 83 MB went out.) **When the Mac stays full** nothing new starts, and
the servers that no test uses end at once. Below 20% free or from 11 GB of swap the newest running test
ends too, one every 10 seconds, and runs again when there is room. After 30 minutes with no test running
the run ends red and names the tests that did not run. Above
load 10 it still starts when 30% of the processor was free for the last 10 seconds and Chad is away: one
spike put the load at 71 with 65 to 71% of the processor free, and it stayed above 10 for minutes. On Linux
a new test needs 1.5 GB of free memory and room for its processes and threads.

**`streamusd` red with `price: undefined` in the first line of its log is the machine's line, not the app.** Node gives
each address 250 ms to connect, and the laptop once needed 255 ms to the price service (2026-12-30), while `curl` got the
price. Run it again with `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=3000`.

**A test space limits the processes and threads of its user** (1,650 on the laptop), and each Chrome
takes about 170. At that limit Chrome does not fail: it opens, offers a tab, and the tab never
answers, so a test waited until its time limit and was called slow or flaky (2026-12-26: of 8
browsers started in the same second, 4 hung). `launchChrome` now asks the tab for an answer first
and starts the browser again, and prints `no more processes or threads` when the limit was the
cause. The runner measures what each test takes and keeps that room free. **Do not start a second
set of browser tests beside a run, also not a small one.**

**One run per machine, and nobody waits long.** A run holds the machine's lock:
`/private/tmp/mac-full-suite.lock` on the Mac (the lock of the other repos' heavy tests too),
`~/.sandbox-heavy.lock` on Linux. A second run waits as one sleeping process. **A run with less than 10
minutes of work goes before a long one:** the long run stops starting tests after 2 minutes, a test
that still runs 2 minutes later is put back (once per test), and then the short run has the lock. **That is
for 20 minutes in all: then the long run keeps the lock to its end, whoever waits.** Before, it knew no end, and with
short runs that kept coming a full run got 23 of 236 parts done in 2 hours (2026-12-27). The lock goes on in the
order of arrival, so a long run that steps back waits for all that stand in the line then: it can be more than
20 minutes by the runs that already stood there. (When an older long run is one of them, its whole turn counts.) A run that waits for one that keeps the lock says so in one
line, with the parts and the minutes left (an estimate from the last times): take another machine then. **A
long run never gives it to another long one:** the one that began first goes to its end. Two of them took
turns of 10 minutes on 2026-12-26, stopped each other's tests, and both were slow. Finished tests stay finished. A small process
beside the run holds the lock, and when the run ends in any way (also by `kill -9`) it stops every Chrome,
server and database of the run, deletes their folders, and only then lets the lock go. A tool that kills
the whole tree of processes by force kills that one too, so the next run on the machine stops what
carries the mark of a dead run and deletes its `/tmp/be-*` folder.

**Podcast Index.** The tests that load a real show say so in the map (`needs: ['pi']`), and three of
them run at a time. Cloudflare in front of Podcast Index refuses a machine that asks much (429,
"retry after 121 s", 2026-12-26), so also the tests of the other agents on it. The servers of a run
therefore keep its answers for 3 hours in `~/.cache/boostmebitch-e2e-pi/`, for 10 minutes what is live or recent, and ask
one question at a time (`scripts/pi-cache.mjs`). After a 429 they ask nothing, and none of these
tests starts, until the time in the refusal has passed. The refused test runs again at the end, twice
at most. Every other test gets a server without the key: when it is red, the report says so.

**Invented shows (`scripts/fixed-feeds.mjs`).** A test that needs "a show", "an album with lyrics" or "a
playlist" takes one of these, on `*.fixed.e2e.example`, and reads its expected values from the same object.
The test server's preload answers their feeds, and what Podcast Index and the read index say about them;
the app's own routes still read, merge and answer. The browser gets the sound and the covers from
`fixedMedia()`, a small host in the test itself (`launchChrome({ args: media.args })`). **Never pin a fact
of a real show**: on 2026-12-27 ten tests were red because an album got a track, a show published ten
more episodes with a chapter of the same name, or a playlist was made new. No fault of the app was in
them, and nobody looked at them any more. A test whose subject IS a real answer (`rsspay`) keeps
its real show. **A test on an invented show can need the key too**: `lib/pi.ts` signs the request before it
asks, and throws with no key, so the stand-in never sees the question. Keep `needs: ['pi']` for it.

**Known red tests.** `KNOWN_RED` in `scripts/browser-tests-map.mjs` names a test that is red on `ui-batch` on
its own, with what it says, and `KNOWN_FIRST` there says how its first red check begins. It still runs and still
counts as red, and the report marks it. With the fix, take the name off both. **Both are empty since 2026-12-27.**
The 18 of the first day (2026-12-26): in 15 the test was out of date or looked too early, in three it showed a
fault of the app. So a name on this list is work for the next days, not a place to keep it.

## No test reaches a public relay, BoostBox, podping or a webhook

Chad, 2026-12-19, for every project: also not with a throwaway key. Test notes were counted as
real ones. `scripts/no-public-relays.mjs` is the one fence, with three sides:

- **The page.** `launchChrome` puts `pageFence` in every tab first. An outside socket goes to an
  empty relay on this machine that answers and stores, which is what a throwaway key finds on a
  public one; an outside POST, PUT or beacon fails as a dead network does. A script's own
  stand-in wraps it and still works. A test of a SILENT relay brings its own.
- **The script.** `cdp.mjs` imports it, so its Node `WebSocket`, `fetch` and `http(s).request`
  refuse the same things.
- **The server. Start the app for a test with `npm run e2e:server -- dev -p <port>`** or, after a
  build, `npm run e2e:server -- start -p <port>`, with the same environment variables that the
  script's header names. A header that still says `npm run dev` or `next start` means this. It
  empties the values that send or sign (`SENDING_ENV`) unless you give them on the command line,
  and preloads the fence into `next`. **Empty values alone are not enough**: with no
  `BOOSTBOX_URL`, the BoostBox route falls back to the PUBLIC BoostBox. A route that reads
  relays finds them dead, unless `BMB_FENCE_RELAY=ws://127.0.0.1:<port>` names a script's own
  relay (`e2e-demu-admin.mjs`).

Every navigation asks the server whether it is fenced, and a run on a plain `next` ends with
exit 2. So does a run on a live site, unless `LIVE_READERS` names the script with its reason; that
script still has the page's fence, so it reads and cannot send. **The HTTP method does not tell a
read from a write here** (`sendRefused`): `hub/pubnotify` and the podping pusher are GETs that
write for good, and Podcast Index's batch lookups are POSTs that only read.

Each run ends with a line `fence: N outside socket(s) and M outside send(s) refused`.
`npm run e2e:fence` is the proof: one boost, with the note on a local relay, the server's POST to
a BoostBox outside refused (an address that resolves nowhere, so a broken fence sends nothing
either), and Chrome's own list of opened sockets. `check:testfence` pins the rules and names any
script that starts a browser or an app server, or signs an event, around the fence.

## "Testing locally" and "testing against local data" are DIFFERENT THINGS

A dev server on localhost still publishes to damus.io / primal.net / nos.lol under
whatever npub is signed in — including the shared kind:10333 event that another
app reads. A replaceable event keeps no history, so **a bug found that way is found
in production, on someone else's device too.**

A session touching favorites, mutes, follows or the profile uses these rather than
a real account. A build with no stage flag is `www`, so `npm run dev` or a preview that is signed in to one writes the
live settings note of the main site and of Boost Me Buddy by itself, some seconds after a change.

| Command | What it is |
| --- | --- |
| `npm run relay` | ~40 lines of NIP-01 on `ws://127.0.0.1:7447`, in-memory, WITH replaceable-event semantics — the behaviour under test. Point the app at it with `localStorage.setItem('bmb:relays', …)`; that key replaces only the PUBLISH set. Feed reads and `PROFILE_RELAYS` still reach the public network, so this is **not** a hermetic offline mode. |
| `npm run seed:relay -- <npub>` | Copies that account's real kind:10333 into it, strictly read-only against the public relays. An empty relay is the EASY state; the ones that have cost this repo data need a list with history in it. |
| `npm run e2e:playlisttrackids` | A playlist track is known by its OWN feed (docs/downloads.md, "A list feed's id is never the id of what it lists"), at 390 x 844 `mobile: true`, every `/api/*` answered at the browser, a throwaway key on a local relay, a WebLN stand-in that records each keysend's TLV and pays nothing. Pins: a track that names no feed has no heart and no + PLAYLIST and nothing is published for it; a playlist-database row's heart names its album and stores no playlist id; its download stores no playlist id, and SHOW opens the album by guid (also on a record rewritten as the old code saved it); a boost from `/downloads` and from the queue omits `feedID` rather than naming the playlist (also on a legacy queue entry); a boost on the playlist page still names the playlist as context. Needs `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` for + PLAYLIST. **Fixture feed guids must be UUID-shaped**: favorites file an item under its feed only when the guid parses (`bareFeedGuid`), so a made-up `e2e-album` publishes an orphan tag that names no feed. |
| `npm run e2e:deadfeed` | A feed that cannot be read, through the app's own routes on invented shows: a pasted podcastindex.org show link in the playlist editor, whose record has an empty title (the feed's name, or no row), and a publisher whose shows are all gone (Podcast Index is not taken for down, another show still opens in the tab; a real 500 still counts). |
| `npm run e2e:receiptspaused` | The PAUSED value-playback receipts (docs/value-playback.md, `STREAM_RECEIPTS_OFFERED`): signed in through a CDP signer behind `window.nostr` (it records each kind it is asked to sign), posting as myself, `bmb:stream_receipts` and `bmb:stream_summaries` stored as `'1'`, streaming at 100 sats a minute on a WebLN stand-in that records each keysend's TLV and pays nothing, the enclosure answered with silent audio. ~25 s of Two For Tunestr's "Open Range" before its first song window, then Pause, which pays nobody, and Play: the settle pays the show's nodes with action `stream`, and no kind:3369 is signed or stored. Then streaming OFF in the wallet — **a pause keeps the listen open; only the release queues the kind:33369** — and after the ~30 s flush still nothing. The stored opt-ins are kept, and on `main` the wallet's receipts switch reads OFF. **`RECEIPTS=1` is the positive control**, against a build with `NEXT_PUBLIC_STREAM_RECEIPTS=1` (`rm -rf .next` between the two builds): the same payments, one kind:3369 for the settle's msat and action, then a kind:33369. A local relay only; Chrome resolves only loopback and the app's host. |
| `npm run e2e:ownrelay` | **The app's own relay** ([`nostr.md`](nostr.md), "The app's own relay"): boost notes and receipts, sent and read, as a build of the main site, beta, alpha and Boost Me Buddy, in this process with no server and no browser. The order (receipt, its OK, note); what sends nothing there; the relay refuses, is silent, never opens or is gone; every other relay is down; the feeds. `OWN_RELAY_URL=ws://127.0.0.1:4071` runs it against the relay's real rules (the header says how to start that one). About 15 s. |
| `npm run e2e:ownlists` | **A person's lists on the app's own relay** ([`nostr.md`](nostr.md)): favorites, settings, the site's settings, place, bookmarks and queue, through the app's own sync code, in this process with no server and no browser. For each list: the own relay is behind, has none, is ahead, is silent, refuses, answers late or slowly, holds an old copy; the others are down, or say "no list"; an outage in which a new device saves over an old copy, and a favorite that is taken back in it: the newer list of the others keeps everything; a favorite of the outage that is taken off after it; a removal of the favorites or a switch to Private from an old copy, refused; a heart of the outage in a Private list whose signer opens nothing at first, and one that is taken off in the outage and set again after it; a list that was removed or made shorter on another site goes from here too; removed, and a removal that the others did not take, pressed again. No wallet backup goes there. All of it again as beta and www, with the lists that these have. `ONLY=<list>,<case>` runs a part, `VERBOSE=1` names each check, `OWN_RELAY_URL=ws://127.0.0.1:4071` asks the relay's real rules. About 2 minutes, 20 s with the lists side by side. |
| `npm run e2e:ownposts` | **A person's posts on the app's own relay** ([`nostr.md`](nostr.md)): comment, reply, quote, like, playlist, clip and the record of streamed sats, through the app's own code, in this process with no server and no browser. For each: it goes there and to the list; the own relay refuses, is silent or is gone; every other relay is gone, and then back; removed, in an outage too, and on another site. Also: what never goes there, a stranger's playlist, the moderator's list, the names from the read index. All of it but the record again as beta and www. `ONLY=<post>,<case>` runs a part (`ONLY=rest` the last group), `VERBOSE=1` prints what was signed. About 60 s, 30 s with the posts side by side. |
| `npm run e2e:outage` | **The app with Primal, Damus, nos.lol and Fountain gone** ([`nostr.md`](nostr.md)), in a browser, against a build of alpha with clips on Nostr, and a part of it on the plain build: a show plays; a boost is paid, posted and seen by somebody else; a reply and a like; favorites and settings, bookmarks and the queue, the place, a playlist and a clip, each saved on one device and shown on a second one; the first favorite of a new person, which waits; a sign-in with its name from the read index. Every socket goes to this machine. It runs in real time, because Chrome delays a new socket after many failed ones, in its own time. `BIG=silent`: the big relays connect and say nothing (with the page clock). `OWN=gone`: the own relay is gone too, and then each section but `play` must fail. `ONLY=<section>`, `SHOTS=<dir>`, `OWN_RELAY_URL=ws://127.0.0.1:4071` for the relay's real rules. |
| `npm run e2e:favorites` | The whole loop with no account involved: a throwaway key reached from the page over a CDP binding, so `window.nostr` is indistinguishable from an extension and the NIP-44 is real. `--headed` to watch it. |
| `npm run e2e:favitemfirst` | The app reads a list holding an ITEM-FIRST tag (`['i', item, '', feed]`, the review's NIP-73 layout) from a local relay: the episode shows under its own album, the load publishes nothing, and an unfavorite beside it republishes the tag byte for byte, dated one second after a list from a device 60 s fast (`nextCreatedAt`). Throwaway key, local relay only. `SHOTS=<dir>` saves a screenshot. |
| `npm run e2e:favoldcopy` | An older copy of the favorites list on one relay (docs/nostr.md, "An older copy on a relay"), against a server with `NEXT_PUBLIC_ALPHA=1`: a page load sends that relay the newest signed event, byte for byte, once, with nothing signed. Then the cases that must send NOTHING: Reed's two (20 entries behind a relay that the first read missed; 81, 2 and 3 entries, private and public), an emptied list, a list that shrank, a silent relay, a private list that the signer refuses or that was not opened, a sign-out and an account switch in the middle of the read. Another device that publishes in between wins. `EXPECT=off` runs all of it against a build without the flag, or with `NEXT_PUBLIC_BETA=1`: nothing may be sent. Throwaway keys, three local relays and a browser space for each case, seven at a time; `ONLY=<word>` runs some. |
| `npm run e2e:devfavs` | The device-only playlist favorite (`bmb:devfavs`, `lib/device-favorites.ts`), with the `/playlists` rows STUBBED over CDP `Fetch` so neither Podcast Index nor a feed host is asked: a guid-less playlist row has a heart that saves by feed URL and never into `bmb:favorites`; a not-in-PI feed that is no playlist has none; `/favorites` lists, counts, filters and removes it; a device entry moves to the real favorites (with its first `addedAt`) once the row renders a PI record; a guid-less row that is already a real favorite by URL shows filled and a press removes that favorite. Signed in against the local relay with a throwaway key: a device press publishes no kind:10333; the move adds the PI guid to a list that says where favorites go; with no list, an empty one that states no mode, or a "public" that only came with the settings, it waits over two loads, and also when the setting changes while the page loads, and the next heart makes the list; no question opens on a page load. A waiting playlist stays with its account over a sign-out and the sign-in of another account, and a favorite made while signed out still joins the account that signs in. At 390 (CDP phone emulation) and 1280. |
| `npm run e2e:nostrplaylist` | A Nostr-only playlist (kind 32333) opened by `/?playlist=naddr1…` (docs/feeds.md, "Nostr-only playlists"), at 1280 x 800 and 390 x 844 `mobile: true`, against a dev server with `NEXT_PUBLIC_NOSTR_PLAYLISTS=on`. Throwaway keys on a local relay; every page WebSocket is redirected there by a page script. Pins: the newest version's title (an older one sits on the same relay), twelve rows from both song tag forms resolved through the batch route, the URL kept, no RSS address, two rows play; a tombstone and a kind 5 say "deleted"; an nsec in the title and an unknown address say "not found"; a relay that never answers says the relays did not answer, with RETRY. `-- --off` against a server without the switch: no title, no line, no REQ for the kind. Needs the network (real songs from Podcast Index). |
| `npm run e2e:nostrmaker` | The maker's Nostr half (docs/feeds.md, "Nostr-only playlists"), at 1280 x 800 and 390 x 844 `mobile: true`, a fake NIP-07 signer over a CDP binding with a throwaway key, every page WebSocket sent to a local relay. Default, against `NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on`: signed out shows no PUBLISH AS choice; signed in on this no-store server there is no choice either, the note says PUBLISH sends it to Nostr only, and PUBLISH writes one kind 32333 (show-first `i` tags, our `client`, no `r`); OPEN plays it; SAVE writes a later version; a version written behind the form refuses SAVE, names it and keeps the edits, then a second SAVE replaces it; silent relays refuse SAVE with nothing signed; DELETE sends a tombstone and a kind 5, and the maker's own page for that link says it was deleted on the relays (no "feed address"). `-- --both` on the local Postgres (env as in "The community-playlist e2e scripts", plus the switch): "RSS feed" is picked first, "Also send to Nostr" starts off and the run ticks it, and no saving-off note shows; PUBLISH stores the row and one kind 32333 at `d` = its id with `r` = its feed; SAVE replaces the copy; DELETE deletes both; a guest-key playlist sends no copy. `-- --off` on that server without the switch: no choice, no kind 32333 signed. `SHOTS=<dir>` saves pictures. Its songs are invented (`TWELVE`, `scripts/fixed-feeds.mjs`); it still needs the Podcast Index key ("Invented shows" above). |
| `npm run e2e:nostrpointer` | The POINTER form of kind 32333 (docs/feeds.md, "The pointer form"), at 1280 x 800 and 390 x 844 `mobile: true`, a fake NIP-07 signer with two throwaway keys, every page WebSocket on a local relay, the LOCAL Postgres of the community e2e scripts. The feed origin stays the DEFAULT https one (a pointer's `r` must be https; the app reads its own origin's feed from the store, so no public feed is fetched). Default, against `COMMUNITY_DB_URL=<local> NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on`: "Also send to Nostr" starts off and the run ticks it (its line says PUBLISH tells Nostr apps); PUBLISH sends one pointer at `d` = the row id (https `r`, the stored guid, no song tag); an unchanged SAVE signs nothing; a changed SAVE sends a later version, also after one ahead of the clock; the trust route says trusted, refused (another key, another GUID, the GUID claimed by another feed), 400 for http, unreadable for loopback, private and a missing row; the naddr opens 12 rows; another key's pointer to the same feed is not shown; DELETE sends a tombstone and a kind 5 with `k`; a pointer to the deleted feed reads as deleted. `-- --pointers-only` without `NEXT_PUBLIC_NOSTR_PLAYLISTS`: no choice, the box, the pointer, DELETE. `-- --off` without the pointer switch: the trust route is 404. `-- --network` against a server with the pointer switch and NO `COMMUNITY_DB_URL`: one live playlist from www's list (GETs only) is read through the trust route's own `safeFetch`, trusted for its maker's key and refused for a throwaway key or another GUID. Every mode asserts a private and a link-local feed answer unreadable in well under the 8 s timeout (the guard, not the timeout); the default and `--network` runs also import the shipping `lib/playlist-trust.ts` (through `e2e-resolve-hook.mjs`) with `fetch` stubbed, and assert that a redirect to plain http makes a trusted feed unreadable (DNS lookups only); the default run also asserts, in a child process on a dead `COMMUNITY_DB_URL`, that a store that does not answer makes a trusted feed unreadable (the GUID claim fails closed). The 27235 request signature is not counted as a sign. `SHOTS=<dir>` saves pictures. Needs the network (real songs from Podcast Index). |
| `npm run e2e:nostrconsent` | **What is signed, and who asked** (docs/nostr.md, "What this app signs, and who asked"), at 390 x 844 `mobile: true`, against the local Postgres and `COMMUNITY_DB_URL=<local> NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS=on NEXT_PUBLIC_CLIPS=on`. A fake signer LOGS each call and can REFUSE one kind; every page WebSocket goes to a local relay; a WebLN stand-in moves nothing. Parts (`-- --only=a,b`, `--log` prints each press's calls; one part is about 10 to 60 s, so run them in groups): `loads` (six pages sign nothing that reaches a relay; the clips page's login token only), `maker` ("Also send to Nostr" off for a new account, kept after a reload, the same value as its row on Settings › Nostr, off signs the login only), `edit` (an entry on Nostr is named; SAVE with the box off keeps it and says so; UPDATE IT, REMOVE IT FROM NOSTR with its dialog, the playlist stays), `delete` (DELETE removes the entry with the box off; a playlist never sent on a silent relay signs nothing and says it could not check), `refuse` (a refused login stores nothing; a refused entry saves all the same, is asked once, no site key; RETRY), `boost` (a refused boost note: asked once, no site key, RETRY NOTE; "Don't post" asks nothing; the settings wait for SYNC NOW), `lists` (a mute this device holds and no relay does: asked once per load, encrypted), `syncmutes`, `syncsettings`, `settingsmerge` (what goes out after a silent relay, a refused decrypt, or a later copy of another device), `settingswait` (a refused send and a silent relay: the change waits, survives a reload and an account change, and goes out), `settingsaccount` (another account signs in on the same page while a change of the first one waits), `clavesettings`, `ambersettings` (a favorites choice through a NIP-46 stub and through a stand-in that answers Amber's intents: the copy is read first, the number of requests, a "no", an approval of 12 s, a second change while the first one's request is held, other text on Amber's clipboard), `reading` (each switch of "Nostr settings": off = no read, no request to the signer and no event of that kind, on again = one event that keeps every name; REMOVE FROM NOSTR; a second account and a second device; RESET sends nothing), `bunker` (a NIP-46 stub on the local relay: one request per signature, a refusal asked once), `local` (the key this app keeps, through the iOS paste sign-in: nothing on a relay with the box off), `away` (signed out and the browser's own key: no box). Every part checks for sideways scroll. Needs no Podcast Index key: the songs are made up. |
| `npm run e2e:nostrmod` | `/playlists`' Nostr rows and their moderation (docs/feeds.md, "Nostr-only playlists"), with a fake NIP-07 signer and every page WebSocket on a local relay. The moderator is a throwaway key derived from a fixed string: `node scripts/e2e-nostr-playlist-mod.mjs --print-moderator` prints it for `NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST` on the dev server (`NEXT_PUBLIC_NOSTR_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on`). Default, at 1280 x 800 and 390 x 844 `mobile: true`: Featured, Everyone minus the hidden playlist and the copy, the find box, a pasted naddr, the hidden link's message, a copy's naddr link asking for its feed (and never playing the copy's own songs), BMB ignoring Buddy's own hide, Yours with EDIT by naddr, People you follow (a seeded kind 3); on `/admin#nostr` a non-moderator sees no controls, BAN MAKER publishes a newer list that keeps the hide and the feature, the maker leaves `/playlists` (People you follow too, once the list is read), UNBAN, with the relay silent HIDE says nothing was changed and publishes nothing, and with the relay killed (`kill()`: `close()` leaves open sockets alive) the same. `-- --shipped` (no test moderator): only the shipped moderator (Chad's key) is read, so the test moderator's hide and feature count for nothing, Everyone lists all four, the test-hidden link opens, and the moderation REQ names Chad's key alone (the no-moderator state is pinned in `check:nostrplaylist` section 16). `-- --buddy` (plus `NEXT_PUBLIC_BRAND=buddy`): the row and the player mask a rude title, Buddy's own `d` hides a playlist, the edit form keeps the title raw. `SHOTS=<dir>` saves pictures. Needs the network (real songs). |
| `npm run e2e:favprivate` | The PRIVATE half of the favorites list, on a throwaway key, a CDP-bound signer and `scripts/local-relay.mjs`: §1 a private half emptied by another writer is a question (nothing painted over, nothing published), "restore them" puts the entries back into the encrypted half and "remove them here" drops them here only; §2 one unlock press whose decrypt fails sends one decrypt request; §3 the size warning past 40,960 bytes; §4 a real NIP-46 bunker that answers each decrypt 15 s late still opens the favorites AND the mute half, one decrypt per list; §5 Amber with `list_unlock` set: the unattended decrypt is refused before dispatch for both lists and both notices say "wasn't opened on load"; §6 a list rewritten as `visibility: public`: no "restore them", and "remove them here" empties the device with no tag for those entries published; §7 one entry, in a private list and in a public one, is still a question; §8 the switch to Private puts them back encrypted, and a denied signature changes nothing; §9 an entry another app adds while the tab is open is still in the list after two heart presses (private and public) and after a switch to Private; §10 "Not on Nostr" while the question is up ends there, publishes nothing, and a public setting from another device asks again, while the user's own Public in the dialog publishes, and with no list on any relay that press changes nothing and says so; §11 a sign-out while the signer holds the read paints nothing into the signed-out app; §12 a mode that turns public with no press here moves nothing out of an encrypted half that still holds the entries, opened or not, and a press on Private while it does not open (denied, or no NIP-44) is refused with a message; §13 "Also remove my entries" when the list moved to the other half takes them off, both ways, and a load whose publish is denied still knows the painted entries as private, and the one favorited here in Private mode; §14 "Private" as the first answer over a half that does not open publishes nothing, a stated public list keeps the setting on Public load after load, and "move them into my public list" publishes what its confirmation counts; §15 "Private" and "Just stop syncing", pressed while a page load's read waits for the signer, both hold; §16 the move publishes none that it did not count, and a later "Not on Nostr" stops it, also while the signer holds the signature; §17 an answer in another tab leaves the marks of this one, also over a reload and in a tab opened with "Not on Nostr", "Also remove my entries" on a device that lost its rows removes nothing, keeps its offer and works after a reload, and a sign-out ends a running cycle after its read; §18 an entry that another app keeps private has a mark and no control on the album page, in a row menu, on the track's page and in the fullscreen player, and never gets a tag, also one held here before the first read or added while the page is open, while a new favorite still goes out; §19 with a half that does not open (denied, no answer) a new favorite waits behind a notice, "unlock" and "add it as public" both end it, and a known mark stays; §20 no request that the user turned off, nothing goes out before "public or private?", which a heart opens and a page load does not, and a browser that holds only another app's entries paints them; §21 a bunker that comes back late settles what waited. `--only=1,4` runs some sections. Start the app with `npm run e2e:server -- dev -p <port> -H 127.0.0.1` and pass `APP_URL`. |
| `npm run e2e:favrefusal` | The privacy switch when the relay REFUSES the move, on the same throwaway-key harness and a fixture relay whose `refuse` hook answers EVENTs with `OK false` while REQs still answer: a refused switch to Private stays open with the reason while the relay keeps the public list, Switch again moves the entries once the relay accepts, and the first-favorite prompt (an ambiguous two-half list leaves the mode unchosen) holds its error instead of closing itself. Chrome resolves only loopback (and the app's host), and every WebSocket that connected is checked to be local. `MOBILE=1` runs it under 390 x 844 emulation and checks for sideways overflow. Needs an `http://` app (`BMB_APP`): production's CSP refuses the local `ws://` relay. |
| `npm run e2e:moved` | A favorite whose feed host closed (RSS Blue), on the same throwaway-key harness: the same-guid copy is followed, a new-guid copy is offered, REPLACE publishes the swap and moves the matched track, the closed rows sit in one section at the top, an album with no copy says so and REMOVE takes it off the list, a stale cached dead row switches after one load, and the offer fits at 390px. **It reads LIVE Podcast Index data through the dev server**, so it fails when an artist moves again, and under a PI rate limit on the local key (every lookup answers 429 — read the dev log before suspecting the code). |
| `npm run e2e:renumbered` | A song in an old show whose album has a new feed guid (`RENUMBERED_ALBUMS`). Starts its own `next start` (needs only `npm run build`) with a preload that answers for Podcast Index and every feed, and throws for any other host. Asserts who each window pays, with the hostile cases staged: another artist under the new guid, the song gone from the feed, a stranger's feed under the old guid, Podcast Index down. Then a WebLN stand-in records what BOOST, BOOST ALL and streaming ask it to pay, and the boost note is read at `/api/nostr/*` and refused there. `ONLY=api` or `ONLY=browser` runs one half; about 30 s in all. |
| `npm run e2e:fence` | The test fence, proved by one boost ("No test reaches a public relay" above). Starts its own fenced `next start` on a free port: needs only `npm run build`. Each side must first refuse and count an outside address; then a WebLN stand-in pays one LNURL leg, the note lands on the local relay once, the server's POST to an outside BoostBox is refused, and every socket Chrome opened is on this machine. |
| `npm run e2e:hydration` | **No page is drawn twice (React #418)** ([`ui.md`](ui.md), "The page in the layout sits in a keyed Fragment"), on a production build: the data of 32 addresses names no child of a host element that waits for a script file; the file of `app/error.tsx` held back to each of 14 steps of React on three pages; and each page with a full storage, signed in and not, on a phone and a computer, in Tokyo and in German. About 45 s. |
| `npm run e2e:weakstart` | The start of the app on a weak signal, on a production build (needs `npm run build` and `npm run e2e:server -- start`): the time to a usable player bar at 3 s, 10 s, 30 s, no answer and no network, each with and without a new deploy; that a saved page has every file it can ask for after the server dropped them; the late answer, two tabs, a rollback, a half install, a sign-in return and a deep link. `scripts/weak-net.mjs` is the proxy that slows the signal and plays the deploys. About 70 s |
| `npm run e2e:layout` | The dock of layout B at 390px, signed out and on throwaway keys behind a relay that holds every read (nothing leaves the machine): the six tabs and their pages, the lit tab on every route (a bare prefix fails on `/musical` and `/newsletter`), `/new` and `/new?view=music` landing on `/podcasts` and `/music/for-you`, each tab's badge cleared by its own list only (Podcasts leaves the Music number), through ✕ and CLEAR with no reload and per account, the way back to `/podcasts` and `/music/for-you` from a row opened there, both lists empty and with the read held, `<MusicNav>` on the five Music pages, `<PodcastsNav>` on the two Podcasts pages and `<LibraryNav>` on `/favorites` and `/downloads`, Home without the playlist and DeMu links, overflow, 24×24 targets and 44px tabs at 320px, and (§10) Music › Saved and Podcasts › Saved: each favorite on its side, every `ALL N →` opening its section's whole list on the same Saved page (`?list=`) with the same N drawn and visible, the Library link lit, "← library" and no `/favorites` control, 14 albums shown 4 on the page and 14 on the list, the scroll kept on the way back from a show, an unknown, foreign or over-long `?list=` (never written on the page), the sync notice on a list whose read went degraded, a tile's way to its show and back (from a list too), the `+N` artist chip, the empty states, the Podcasts badge kept, and no second drawing by React on a slow phone, and (§12) the Music and Podcasts switches pinned under the header, a dock or switch press opening its page at the top from a scroll under the header's height, and Back keeping its place. `-- --offline` on `npm start` adds the offline Music and Podcasts tabs opening Saved with DOWNLOADED first, DOWNLOADED's ALL and a direct load of an ALL list offline, each precached document, a detail link (`/podcasts/view?podcast=`) on its own document and not the home shell, and a captive portal; `--sections=3,8` runs a subset. |
| `npm run e2e:mainvideo` | An item whose MAIN file is a video (docs/ui.md), with media made by ffmpeg and every `/api/*` answered in the browser: it starts with the picture, Audio and Video keep the place and pay once, the cover before the first frame, a square picture, a "video" with only sound, a broken file, an album that goes on with the page hidden, a `<video>` that may not start, the background and the return, Play on the lock screen after a pause (and that the place never falls to 0 on the way), a download with no signal, a reload. Sections 12 to 15 are a video with an MP3 beside it (20 s of silence in the video, the MP3 10 s shorter): Audio plays the MP3 at the same place, the last seconds, the lock screen, each file dead, an episode Podcast Index built, and a download of the MP3 alone. Sections 16 to 19 slow Chrome's own network: a video that does not start or stops again and again gives way to the MP3, a press on Video wins, no signal is not slowness, the data saver, and a YouTube page as the "video". Section 20 fakes the empty `audioTracks` of an iPhone that cannot play a video's sound; section 21 fakes its `canPlayType` too, and `/api/video-sound` is answered by the server's own reader over MP3-in-MP4 files (index at the front and at the end), AAC, no sound track, no MP4, a host with no Range support and a slow one. Sections 22 to 27 are the version he picked: Audio on a main-file video and Video on an extra one, a reload and a return, a list, a live item, an old saved episode, broken or refused storage, an extra video shorter than the place, a picture that failed, and copies on the device. Section 28 is a scrub before the first second has played (a host that stops after the first frame, and `played` kept empty as WebKit does): it reads the pixels, so never the cover and a frame together. `SIZE=desktop`, `ONLY=<sections>`, `SHOTS=<folder>`, `MEDIA_PORT` for two runs side by side |
| `npm run e2e:bgvideo` | A playing video when the app leaves the screen and comes back (docs/ui.md), with media made by ffmpeg and every `/api/*` answered in the browser: the same `<video>` that plays on and the ways it can fail, the cover that may not show, the hand-over in both directions, quick turns, the lock screen's ⏭, a live HLS item, a paused one, a desktop browser. Section 5 MEASURES the silence, two sounds at once and jumps, on a host that is `SLOW` ms (2000) late with each answer; 6 to 8 are quick turns, pause/seek/Audio while the picture loads, and a video that never comes. `ONLY=5,6` runs those sections, `PLOG=1` prints the playback log. The hide is synthetic: no iPhone is tested. |
| `npm run e2e:coldstart` | The first press on ▶ after the phone closed the app (docs/ui.md, "A cold start: the first press"), at 390 x 844 `mobile: true`, every `/api/*` answered in the script and the audio on its own local host, which answers late: `Page.crash`, `/` again on a slow link, then the presses and the seconds to the sound. An episode (pressed at once, after 6 s, a very slow host, a first load that failed), a downloaded one with no network, a playlist, a shuffle, a live show (on air, over, feed unreadable, another item after it), an ended item, a pause from outside, a page that slept, and the log. The script gives the browser WebKit's rule on the first `play()`. `ONLY=1,4` runs those sections. |
| `npm run e2e:sitesettings` | **The settings of a site on two devices of one account** ([`nostr.md`](nostr.md), "The settings of a site"), on the harness of `e2e:nowsync` (`scripts/two-devices.mjs`). `SITE=alpha` (the default) wants a build with `NEXT_PUBLIC_ALPHA=1`, `SITE=www` one with no stage (the main site, Boost Me Buddy); the runner runs all three. A change there and here, both at once, the first day of a site with each kind of signer and the number of its requests (`firstkey`, `firstext`, `firstremote`, `firstamber`), the first meeting with each answer and on a device that streams, an amount that arrives later, what waits for the engine and what is no choice (`waits`), signers that ask, refuse or are silent, the switch, two accounts, a sign-out and a sign-in on one page, the shared note, the requests of a day, and of one with "Sync my queue" on too (`queue`). `ONLY=<a>,<b>` runs those sections, `SHOTS=<dir>` writes pictures |
| `npm run e2e:bookmarksync` | **The clip bookmarks on two devices of one account** ([`nostr.md`](nostr.md), "Clip bookmarks on your other devices"), on the harness of `e2e:nowsync` with one shared time (`worldTime`). Needs a build with `NEXT_PUBLIC_ALPHA=1` and `NEXT_PUBLIC_CLIPS=on`. The switch on and off, one added here while one is removed there, UNDO, relays that do not answer, a signer that says no or is silent, Amber, a sign-out and another account, a private show, a later note, a clock a day ahead, MAKE A CLIP from a synced one. It counts the requests to the signer |
| `npm run e2e:soundplace` | **Where the SOUND starts, not what the bar says** ([`ui.md`](ui.md), "A JUMP IS DONE WHEN THE ELEMENT SAYS `seeked`"), with an `<audio>` that loses jumps and lies about it, as an iPhone did. Needs a build with `NEXT_PUBLIC_ALPHA=1`. PICK UP of the same item and of another one, streamed and downloaded, played before and not; ▶ after a reload; a move of the bar while paused; two lost jumps; none that works (silence, a line that says so, no sat); a host without ranges. `cold*` = the two iPhone logs of #1171 and #1172 (a source that loaded while paused), `falseend*` and `wronglength` = an `ended` in the middle of the file, with "Delete after playing" on, `resumebutton` = RESUME in the full player, `misplaced` = a file that answers the jump at another place, `videolost` = the next video is heard after one whose jumps were lost (the silence of a source ends with it). `LOG=1` prints the playback log of a red section. Its iPhone also ends a sound that starts muted (`usermute`: the listener's own mute) |
| `npm run e2e:nowsync` | **Two devices of one account** ([`nostr.md`](nostr.md), "Now playing on another device"): a phone (390 px) and a computer (1280 px) in two browser contexts, one throwaway key behind a NIP-46 signer and a relay in the script. Any build: every site has it. The pop-up asks, and nothing moves before the answer; PICK UP plays at the place, both ways; CANCEL, Esc and a press beside it, also after a reload; no pop-up on the same device or with nothing to choose; a device that plays; a signer that says no, waits, is silent or is away; `unlock` and `refused`, a phone that was locked and lost its link to the signer; no network; `older`, a place from before that comes back too late; off; accounts; songs; notes nobody can follow; streamed sats that wait. `card` is its layout (also at 375 x 667, on its side and at 200% text), the focus and what a screen reader hears, `waits` when it may open, `webkit` the sound of the tap in Playwright's WebKit (it prints LEFT OUT on a machine that has none). It counts the requests to the signer. `APP_URL_2=<another build>` puts the computer on another site or an older version. `SHOTS=<dir>` writes pictures |
| `npm run e2e:queuerows` | **The rows of Up Next with hard titles** ([`ui.md`](ui.md), "The listen queue"), at 320, 390, 414 and 1280 px: the width of a title, the size of each control, the length under the show or at the right, the `⋯` by touch and by keyboard, a phone turned sideways, a row that did not load. 35 of its first 65 checks fail on the row from before. `ONLY=390` one width, `SHOTS=<dir>` writes pictures |
| `npm run e2e:queueorder` | **What plays is first in Up Next, and "Play next" / "Move to top"** (#1064, [`ui.md`](ui.md), "What plays is first"), at 390 and at 1280 px, on a plain or an alpha build. A queue from before keeps its order; a press in the middle, ▶ on an item that waits there, the end of an item, a jump, something else that plays, a reload. And that no move, arrow or delete gives one event of the audio element. The order on the other device is `e2e:queuesync`, `top` |
| `npm run e2e:queuesync` | **Up Next on two devices of one account** ([`nostr.md`](nostr.md), "The queue on your other devices"), on the harness of `e2e:nowsync` (`scripts/two-devices.mjs`: contexts, signers, audio host). Needs a build with `NEXT_PUBLIC_ALPHA=1`; `ONLY=notalpha` needs one without. The switch and the first join; add, move, delete, clear; both at the same moment; no network; no relay, one that refuses, one that lost the list; a signer that says no, is silent or asks each time; an old queue of 60; two people, a sign-out; rows that stay or do not load; two tabs; the sound; the requests of a day. `ONLY=<a>,<b>` runs those sections, `SHOTS=<dir>` writes pictures. About 5 minutes in all: some sections wait for a minute that the format asks for |
| `npm run e2e:latesplits` | A podcaster corrects the song windows and the chapters after the episode is out ([`feeds.md`](feeds.md), "A late correction"): how soon the page follows, and whom a boost, BOOST ALL and a streamed sat pay. A production build behind a stand-in for Vercel's CDN, on a clock that the script moves, with every host answered in the script and a WebLN stand-in that pays nothing. Open and reloaded at 390 and 1280 px, windows added and all taken away, paused for two hours, saved sats whose payments stand in line while it lands, a page that slept while another one paid them, the boost window open while the song changes or goes, a downloaded episode, the hosts down, one hour of play to count the reads, and BOOST in the header of the show, whose window has no episode (`showboost`: with an empty player and with a song in it). About 1 minute; `ONLY=late,down` runs those |
| `npm run e2e:heldsats` | No streamed sat leaves while the player is paused, and each goes out once at the press ([`streaming.md`](streaming.md)), on a production build, every `/api/*` answered in the script, with a WebLN stand-in that counts each payment, its amount and its receivers and pays nothing. A pause while listening; a cold start with the payout clock due, the page coming to the front, songs that load late and a live show whose next song comes on air; the app closed again before the press; another item played; a balance of 25 h and of 23 h; two tabs; an answer that never came and a refusal; a payment under way and one in line at the pause; the end of the last item; streaming turned off; a wallet that comes back late; an app killed while it played; another account's balance; a record of an older version; a wallet that refuses, from item to item; a link that plays another show; a page that slept while another page sent its sats; a payment that one receiver missed, or gave no answer to: what the log and the meter say. `ALPHA=1 ONLY=22,23,24` on an alpha build: the list of what did not arrive and its one button, with two wallets that are gone and two addresses that are silent, pressed twice, in two tabs, offline, with no wallet, and with a new payee in the feed. Four sections at a time in one browser, each in its own storage (`SIDE=1` for one by one, `ONLY=1,3`) |
| `npm run e2e:streamname` | Whose name a streamed payment carries ([`streaming.md`](streaming.md)), on a production build (`npm run e2e:server -- start`), read from the boostagram that a WebLN stand-in gets: name and key, or neither. An update from each old boost choice, a later change of the boost choice, a reload, sats that wait at a change, a record of an older build, a refused payment, another tab, a store too full for the new key, an old settings backup and "Reset to defaults", signed out, per track (Anonymous before and after the song earned its amount), a boost while streaming is Anonymous, None (no name, no key, `nostr: false`: sats that wait, a refusal, a record of an older build, per track, a full store, another tab, the control at 390 and 320 px), the line in the boost window, in BOOST ALL and on "Nostr settings" that streamed sats have their own choice (and when it must not show), a first visit, and the control in both places at 390 px. Every `/api/*` is answered in the script and the relay is local. `ONLY=1,4` runs those sections, `SHOTS=<dir>` writes pictures, `BRAND=boostmebuddy` is for a Buddy build, `RECEIPTS=1` for one with `NEXT_PUBLIC_STREAM_RECEIPTS=1` (no kind:3369 for a payment without a name, or with either refusal of the boost modal), and `ALPHA=1 ONLY=17,18,19` for an alpha build, the only one that offers None. About 90 s. |
| `npm run e2e:streamrecord` | The public record of each streamed payment ([`value-playback.md`](value-playback.md)), on an ALPHA build, with a page clock and two relays in the test: one kind 3369 for each payment that the wallet made, with its sats, song, place and time, for a show with two songs, an album and a playlist, and per track for a part of the talk, which names the show and the episode only; none for a refused, a half-refused (only what arrived) or an unanswered payment; none with nothing chosen, None, a private feed or a feed in no directory; an Anonymous one signed by the site, with no name, key or time of the listener in it or in the request, on none of the listener's own relays, also signed out; the word `nostr` of the payment beside it; a change of the choice with records that wait; a hidden tab, a closed app, another account, a sign-out, a "no", a silent signer, a relay that refuses the kind and one with a fault; relay.onlyboosts.social beside the list, with its limit, a block, a silence, and alone; the row at 375 px |
| `npm run e2e:streamboth` | The two amounts, per minute OR per track ([`streaming.md`](streaming.md), "Two amounts, one at a time"): the exact sats per receiver of a talk show with two songs and another podcast in it, heard to its end, each way; a podcast without a song, which pays nothing per track, says so in the player and in its window, and streams per minute after one press there; an episode whose windows only send shares to other podcasts, which has no songs either, in the player, in the window that it opens and in the one of the episode page; a live show without a song and one whose feed names a song; the last part of a show; a song and a talk that are skipped, and a drag to an end; a song that names nobody to pay; a reload in the middle of a song; a change of the amount in the middle of a song, with Chad's own case of 2026-12-30; an album to its last song, a playlist (also on a hidden iPhone page, which moves on before the end), a device with one of the old settings (`both` among them), and the two rows in Settings and in one show's window at 375 and 320 px: ON turns the other row off and a screen reader hears it, and no row says ON while streaming is off, or that it pays nothing while one show is on by itself. In a song that names nobody, and on a live show whose push channel cannot connect, the player names no payment. The sound follows the page's clock, so eight minutes of a show take some seconds. No payment: a WebLN stand-in. `ONLY=show,reload`, `SHOTS=<dir>` (dark and light, phone and desktop). About 4 minutes. `ONLY=maker`, on a build with the clips on, is an item that ends in the clip maker. |
| `npm run e2e:streamfollow` | **The window of ONE show** ([`streaming.md`](streaming.md), "One show"), at 390 x 844, in Chrome and (`e2e:streamfollowwebkit`) in Playwright's WebKit with taps, on two invented shows with a WebLN stand-in: in the middle of an episode, per track by default, one press on "Per minute" and the engine pays per minute, for that show only; a number typed at once, and "Use default amounts" also over one that is only typed; streaming off, where no pick and no number pays anything until the show's own switch; streaming that goes off in Settings; six devices with values from before; 320 and 390 px. `SHOTS=<folder>` takes the pictures, `ONLY=1,3` runs those sections |
| `npm run e2e:recordsigner` | The route that signs an Anonymous record ([`security.md`](security.md)), on an ALPHA build that it starts itself with a stand-in for Podcast Index and a throwaway site key: the words are Podcast Index's and never the caller's, a feed it does not hold gets no signature, each wrong field is refused before anybody is asked, the limit, a server with no key. `ALPHA=0` on any other build: 404. No browser, no relay |
| `npm run e2e:nostrchoice` | The person's choice about posting in the payment record ([`money-boosts.md`](money-boosts.md)), and that a boost with "Don't post" sends nothing to Nostr: each question to the signer, each EVENT on any socket and each POST to `/api/nostr/*` is counted until 9 s after the boost. The boost window and BOOST ALL with the three choices, a picker that changes while the splits are paid, a refused split sent again, signed out, streamed sats, keysend and BoostBox records, and the wallet and the "From" name, which wait for SYNC NOW. Section 7: the reply address in the record is the one that the relays have, and SEND never waits for it. Every `/api/*` is answered in the script and the relay is local. The runner runs it on the plain build and, with `ALPHA=1`, on alpha, whose settings have a note of their own. `ONLY=1,3` runs those sections |
| `npm run e2e:backband` | The pinned "← back to …" (`<BackBand>`) at 393x852 with an iPhone's safe areas, 393x667 and 1280x900, signed out, no public host: a playlist, an album, a podcast, an episode and a discussion open (list, link, Back, Forward) with their content clear of the band, and `elementFromPoint` answers with the control over ALL of it at every scroll position. `--only=phone`, `short` or `desktop` runs one size; `SHOTS=<dir>` writes pictures |
| `npm run e2e:tabdetail` | The tab detail routes (UI review finding 1) at 390px and 1440px, signed out, with no public host (30 stubbed shows and 30 albums): a show from Podcasts › Top opens on `/podcasts/view` and an album from Music › Top on `/music/view`, the tab lit, no hero, search or Nostr feed, the back control at about 95px, one sr-only h1, an episode on the same route; Back, and "← back to most favorited", return to the list at the reader's place (`lib/list-place.ts`), also after an episode and its Back, and after a window or the fullscreen player that opened and closed on the list; Home and the wordmark from an album, then Back, give the album again with one history entry; a press on the lit tab opens its first page at the top; a reload keeps the album, the tab and a back control that names the tab; a bare `/music/view` and an unresolved detail link replace themselves with the tab's page; an old `/?podcast=` link lands on `/podcasts/view` and `/?album=…&episode=` on `/music/view` by a replace (no extra history entry), a `/?podcast=` link to an album ends on `/music/view?album=`, `/?publisher=` stays on `/`, and a show opened from Home's search (`/api/search` stubbed) stays on `/` after a reload. |
| `npm run e2e:earlier` | EARLIER on Podcasts › Following, signed out, every answer a fixture: 0, 1, 40 and 150 shows, CLEAR and ✕ move a row, queue, download, cover play and resume from the feed's episode, a daily beside a monthly show, a silent show and an outage, offline, an old `bmb:newmarks`, a full localStorage, Back, 390/320/1280 px, both themes, 200 % text. `ONLY=1,2` runs some sections, `SHOTS=<folder>` saves pictures. Not driven: a real Podcast Index answer |
| `npm run e2e:newplaylist` | A favorited podcast playlist on Podcasts › Following, signed out, on invented feeds through the app's own routes: the route's three answers, a favorite saved as `podcast`, one row at the first check, a reference added at the end, a feed that does not answer, a reference that Podcast Index does not hold yet, the queue's payee, CLEAR to EARLIER, the cover, one row beside the followed show, 200 references at once, the playlist unfavorited. `SHOTS=<folder>` saves pictures. Not driven: a real feed host |
| `npm run e2e:newopen` | The New checks when the app OPENS (`<NewCheckOnOpen>`) and the "New count on the tab" switch (Settings › General), signed out, with `/api/new-episodes` and `/api/publisher` answered by the script: both passes run on a route that is not a New list, not in the first 2.5 s; a reload inside the throttle asks nothing; `visibilitychange` runs a due pass; the switch off hides the number and stops the check on open, on brings both back; offline, no pass until online; on Podcasts, one held pass is asked for once; a TAP on Podcasts while the app's pass runs shows it as checking and starts no second one, and leaves the Music number; signed in (local relay, CDP signer, held relay read, held Podcast Index batch, held TRACK resolution), no pass until the shows resolve, then at once one that asks about every show while the tracks are still held, and Settings › General carries the switch at 390px; a sign-in through the menu after the app opened, at 1280 and 390, runs the pass 3 s after the sign-in with no visit to a New list and the tab shows the number; a signed-in reload inside the throttle asks nothing; an empty list asks nothing and shows no number. RED first on a build without the shows signal: the pass asked about the two cached shows 3 s after the read; then on a build that waited for the whole cycle: no pass while the tracks were held. |
| `npm run e2e:picturechapters` | Picture-only chapters (`"toc": false`, docs/ui.md, "Chapters") at 1280 and at a 390px phone, every `/api/*` answered in the script: the tab's count, the rows, the ticks, the hover tip, the chapter line and ⏮/⏭ use the normal chapters, the two covers and the lock screen show the picture-only one's picture; a picture-only chapter at 0:00, a file of nothing else, a file with no `toc`, and a downloaded episode whose chapters come from the stored copy. `ONLY=desktop\|phone\|download` runs one part; all three at once take about 20 s. |
| `npm run e2e:whatsnew` | The "What's new" note (`<WhatsNew>`, docs/ui.md) at 390 x 844 `mobile: true` and 1280 x 800, signed out, no host but this machine: no note on a first visit (the newest id stored silently) nor on its next load; a returning visitor (`bmb:volume` set) gets it inside the screen with a 44 px Got it, again after a reload while open, and never after closing; Escape and Back close it and store the id; it waits out another open dialog; never on `/privacy`, `/admin`, `/amber-callback`; an unknown stored id shows nothing and stays; a device that closed the entry before the newest gets the newest once; the light theme, 200% text, a 59/34 safe-area inset; an old `/?podcast=` landing. `SHOTS=<dir>` saves screenshots. |
| `npm run e2e:topblur` | The top of the screen: `<AppHeader>` solid (`rgb(10, 10, 8)`, no backdrop filter) at 390 and 1280, the two other pinned bars solid in the source, and `<TopBlurGuard>` with `navigator.standalone` forced on, in four media states (reduced transparency and reduced motion, each `reduce` and `no-preference`): open, empty, zero-size, `inert`, `aria-hidden`, `pointer-events: none`; the screen pixel-identical with it open and closed; real presses open the SIGN IN menu and open and close a `<ModalShell>`; Tab never lands on it; a later top-layer `<dialog>` is above it; a `fullscreenchange` opens it again. Every `/api/` request is answered 404, so nothing reaches Podcast Index. Headless Chrome refuses the Fullscreen API ("not granted"), and a popover's `::backdrop` takes no tap with or without our rules: the UA style of both engines is `pointer-events: none !important` (WebKit: `Source/WebCore/css/popover.css`). The iOS blur itself stays untested. |
| `npm run e2e:newmusic` | Music › Following, `/music/artists` and `/music/artist`, signed out (nothing reaches a relay), with `/api/publisher`, `/api/new-episodes`, `/api/new-music`, `/api/feed` and `/api/art` answered by fixtures. The check: a first look shows each artist's latest album only, publisher reads go out one at a time, the throttle asks nothing, a later look shows what was added, a first look whose dates answer 429 is retried. The pages: new and earlier across visits, gone after 90 days, storage as the build before 2026-12-25 wrote it (no follow lost, nothing old called new), 1 to 40 artists, search, an unfollow that keeps its row, a dead feed, the old `/?publisher=` link, 390px and 320px with 44×44 controls. ♡ ARTIST: a follow is known by the feed's address, so an album that names a followed artist's guid with another address takes nothing away (§16). An album leads to its artist and back with the sound going on, by a press and by the keyboard, at 390px and 1440px; an artist's own guid opens the artist page (§17, `-- --parts=5`). `-- --parts=2` runs one of five parts that share nothing, so they can run side by side |
| `npm run e2e:iosapp` | What the iOS app hides and adds — no Spark (docs/wallets.md), no Google sign-in, and a pasted nsec (docs/signers.md): a `window.Capacitor` stub plays the app, a NIP-07 stand-in over a CDP binding signs in, and a Spark seed backup sits on a local relay. Pins no Spark row signed out or in, no request for the Spark SDK from the page-load restore (blocked for the whole run, so nothing reaches Spark), the wallet window opening straight on the NWC form when NWC is its only row (no picker, no Back, no "Switch wallet", Disconnect back to the form) with the withheld-backup note on the form and no backup read until its button is tapped, no sideways scroll at 390 x 844, and no "Continue with Google" in the header menu or the sign-in window, no request for Google's sign-in script and no hydration error, then a generated burner nsec: refused as an npub or with a typo, signed in and signing locally, no Spark, kept across a reload, never in any request or WebSocket frame, and erased by sign-out; its browser half proves every one of them still happens there, and that a browser has no nsec row. Publishes nothing. |
| `npm run e2e:spark` | The Spark wallet against Spark's REAL mainnet operators — the test to run after every `@buildonspark/spark-sdk` bump (docs/spark-sdk-swap.md, "SDK updates"): a throwaway key behind a NIP-07 stand-in, the seed backups on a local relay. Create new shows a seed whose backup on the local relay decrypts to it, the wallet connects with a balance of 0 and makes a 21-sat mainnet BOLT11; at 390 x 844 a reload restores it with no click, the card and a zero-amount invoice's QR code fit, and every control is 24 x 24 px or more; a pasted BIP-39 test-vector seed sends the identity key `check:spark` pins to the operators, and the new wallet did not. Spends nothing. Fails on any EVENT frame to a relay that is not on this machine. Needs the network, and an `http://` app (`npm run dev` or `npm start`): an https deployment cannot open the local `ws://` relay, so it refuses one. |
| `npm run e2e:walletscreens` | The wallet window's connected view (docs/wallets.md): one first screen, two rows, and the Backup and disconnect screen. Eight states — NWC signed out with streaming on, NWC signed in with no backup, the backup this connection, a newer connection, a backup this device did not make, the flag on with no backup now, WebLN, the iOS app — each against `EXPECTED`, the control list of the view of 2026-12-05 (`BASELINE=1` prints it): no control may go missing from the window and Settings › Wallet and payments together. The row opens its screen with the focus on "← Wallet" and goes back to the row; a hidden half is computed `display: none` and its Disconnect has no box; a Top up typed on the first screen survives a visit to that screen (the card is mounted once); its row says "backed up ✓" only beside the ✓ status line; the Payment settings row for per-track streaming and "off · 2 shows on"; a Disconnect and a new connection open on the first screen. A stub NIP-47 wallet and the backups on a local relay, a NIP-07 stand-in, every other host unresolved; nothing is paid or published. `MOBILE=1` adds 390 x 844 overflow, 44px rows, and every row value fitting at 320 x 568; `SHOTS=<dir>` saves each screen; `ONLY=<text>` runs some states. The receipts switches are parked (2026-12-06): no screen may show them; `RECEIPTS=1` expects them, against a build with `NEXT_PUBLIC_STREAM_RECEIPTS=1`. |
| `npm run e2e:wallettabs` | A tab change asks the wallet nothing ([`wallets.md`](wallets.md)): two stand-in NWC wallets on a local relay, `get_balance` counted. A wallet not known to push its payments is asked at each tab; one that pushes is asked at a payment, at a return to the app and after 60 s, and 5 tab changes ask nothing; another wallet after it shows its own number; and the wallet box is in each frame of the header |
| `npm run e2e:sparkretired` | The Spark backup's `["status","retired"]` tag at sign-in (#736, docs/wallets.md), on throwaway keys, a NIP-07 stub that records every decrypt, and a local relay seeded with signed backups: a retired backup stays down with no decrypt, is adopted, and the form says so (desktop and phone); "Restore from Nostr" still opens it and a reload keeps it; a timed opt-out loses to a newer untagged backup, but not while NWC is connected; a LOCAL signer's derived wallet comes up and is taken down. After each sign-in phase the backup is the same event (id and tags) and no backup was signed, which proves a "no" never reached the backfill publish. The write half (phases 6-14): Disconnect and a Spark replaced with WebLN (a stub) republish the same content with the retired tag from one signature, Restore clears it; a backup replaced by another wallet is left alone; a SLOW relay (`createRelay({ reqDelay })`) holding a newer foreign backup beside a fast one proves the restamp reads with no grace exit; a relay that never answers leaves the backup untouched and puts the "this device only" notes on screen; a signer that answers for another account, or a mark changed by a later press, while the slow relay holds the read open writes nothing (phases 12-13); a signer that signs another template (the status tag dropped) is refused (phase 14); a refused signature puts the "this device only" note on screen (12, 14). The app's public relay hosts resolve to nothing (`--host-resolver-rules`: CDP's `Network.setBlockedURLs` does not stop a WebSocket), and the run proves it. `E2E_SHOTS=<dir>` saves the review gate's screenshots. Starts wallets on Spark's mainnet operators; spends nothing. With `SPARK_STAND_IN=1` on a production build (`scripts/spark-stand-in.mjs`) it reaches no Spark operator. |
| `npm run e2e:nostrconsent -- --only=sparkbackup,googlesignup` | **The switch "Spark wallet backup" and the box "Post a starter Nostr profile"** ([`wallets.md`](wallets.md), "The backup switch"): off only after the 12 words, REMOVE BACKUP FROM NOSTR, on again over an empty, a silent, a refused and another wallet's backup, Create and Paste while the switch changes, Restore of the key's wallet, and the Google sign-up both ways. **Only on a production build with `NEXT_PUBLIC_GOOGLE_CLIENT_ID=e2e`**: the stand-in for the Spark SDK (`scripts/spark-stand-in.mjs`) patches a production chunk, so a dev server would start the real SDK. `--only=shotspark` with `SHOTS=<dir>` saves the pictures, with dots in place of the words. |
| `npm run e2e:pairing` | The relays every `nostrconnect://` pairing names (`NOSTRCONNECT_RELAYS`; docs/signers.md, "The pairing relays"): the QR screen's URI names exactly the shipped pair and no retired relay, each of the two answers a GET of its NIP-11 page, and a stand-in signer that acks and answers on EACH address alone signs the app in. Needs the network for the GET. Publishes nothing outside: since 2026-12-19 each address has its own relay on this machine. |
| `npm run e2e:nwcrelay` | A stub NIP-47 wallet on a local relay, behind a gate that can drop every socket and answer an upgrade with `429`. Pins that a refused dial recovers with no re-paste, that notifications follow the new client, that nothing redials on a timer, and that a payment is never retried. **A signed-out boost shares a site-signed PUBLIC note by default**, so it seeds `bmb:share_nostr` off and blocks both signing routes; run the server with `SITE_NOSTR_SK=` empty too. See docs/wallets.md, "One failed dial kills the client". |
| `npm run e2e:playlistzap` | ⚡ ZAP on a community playlist (docs/money-boosts.md, "A playlist maker's ZAP") at 390 x 844, mobile: true. `/api/playlist` is answered by CDP Fetch interception with stub playlists, every relay socket is redirected to a local relay that holds the makers' kind:0s, the LNURL endpoints are a `.test` host answered the same way, `/api/lnurl` is answered with a pay document and counted (the /npub page asks there once for the key of the zap receipts, a zap never does), and the wallet is a stub `window.webln`: **no sats move and no event reaches a public relay.** The maker's Lightning address is LONG on purpose: its LNURL is past bech32's 90-character default, like every real address. Pins the header (ZAP beside the `⋯`, the `⋯` still when ZAP arrives, the `⋯` beside the title when there is no tile), the signed kind:9734 (viewer's key, one `p`, the `lnurl` past 90 characters, the NIP-73 playlist ref and its Buddy hint, no `e`, no `client`), a provider without `allowsNostr` refused before any invoice, no tile for no address, no kind:0, this browser's guest key, a third-party feed or two keys, the maker's OWN playlist (the tile lights, the box names the settled address and never a cached one, ZAP OFF with no address, "could not read" with the relays down, and Tab and Enter with a saved amount ask for 0 invoices and 0 wallet calls), the sign-in sheet signed out, a degraded read that never claims "no address", and a note card's ⚡ zap through the same dialog. On both, a press on Send in the first frame it exists must meet a disabled Send and request no invoice (the tap guard, docs/money-boosts.md, "One tap may open a pay sheet"), and every deliberate press waits for Send to arm. Server: `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` (`NEXT_PUBLIC_BETA=1` changes nothing in the header: it is ZAP and the `⋯`, the menu holds FAV / SHARE / RSS / MUTE MAKER on both, and no RSS address is written out under the title); `--off` against a server without the switch. `SHOTS=<dir>` saves screenshots, the own-playlist ones in both themes. |
| `npm run e2e:signerwait` | **A press that signs, before the remote signer is there** (docs/signers.md): like, comment, reply, repost, follow, zap, favorite, a playlist on Nostr and on the site, a clip. Each waits and goes through with one signature. Two presses are one like and one reply; a comment keeps the replies that load in the wait, and the player's next episode does not touch it; CANCEL, a sign-out and another account end the wait, and the next signer is asked nothing; a first try that failed; a signer that never comes (10 s), one that said no and none at all (at once). A NIP-46 signer on this machine that answers when the test says so: no proof about a real phone. `ONLY=late,zap` runs those, `SHOTS=<dir>` saves the waiting states. |
| `npm run e2e:lockedphone` | A session ends on a press, or on a proof (docs/signers.md): the installed iPhone app loaded in the background on a LOCKED phone (`null` for a stored `CryptoKey`, no new one stored, a hidden page) keeps the account, the signer link and the wallet, and all work again when the page is seen, with no press; each proven dead session ends with a sentence that names the account and one `signer.end` log line; a dead one on a hidden page waits for the person; an error thrown in the restore and a full `localStorage` sign nobody out. While the key did not open, another signer in the page is asked for nothing; a key that opens late loads the profile again; a sign-in by navigation clears the old sentence; a signer that answers after a new sign-in installs nothing; a session that ends while a boost window is open signs no note, at SEND and on RETRY NOTE; the wallet card says that the key did not open. The PHONE is a script in the page, so this is no proof about a real iPhone. A digit runs one section (`-- 1 3`), `SHOT=<path>` saves a picture of each red one, `SHOTS=<dir>` the review-gate pictures. |
| `npm run e2e:extrecheck` | The browser extension's account check (the focus check in `<NostrAuth>`) acts only for the account it started for. Throwaway keys behind one `window.nostr` whose answers the test sets, a relay on this machine, no other host resolves: another account refused signs out, with a sentence on screen and one log line; another account given switches to it; and the store's account changing while the refusal is on its way (set through the dev build's webpack runtime, K = 0..4 microtasks after the app's own reaction) leaves that new account signed in. Before the fix, K = 0 signed it out. `APP_URL` picks the server. |
| `npm run e2e:accountmenu` | The top right menu (docs/ui.md, "The top right menu"), signed in with a CDP signer behind `window.nostr` and a local relay: its rows in order (with community playlists, "My playlists" too, and the section of /playlists that it opens; that build has clips, so "My bookmarks" too: the number of the list, and the landing on its heading), one row look (one label x, a glyph on every row, 44px or more), the theme in place, the hover gate (`(hover: none)` comes from `Emulation.setTouchEmulationEnabled`: this Chrome ignores `setEmulatedMedia`'s hover feature, measured 2026-12-06), All favorites (no count at 0, then the `N saved` of `/favorites`), the keyboard, signed out with and without a wallet, at 320×568 and 390×844 the last row in reach above the dock, and "Streaming sats" (only with a wallet, one switch with the settings page, its words, what a screen reader gets, and at 375×667 the whole menu with no scroll). `SHOTS=<dir>` saves pictures. Its harness is `scripts/signed-in-page.mjs`, shared with `e2e:settings`. |
| `npm run e2e:nostrposts` | "What I post to Nostr" and its table ([`nostr.md`](nostr.md), "One choice for all posts"), on a build with every kind and on one with no streamed sats (`TWO=1`): nobody chose yet, a press on top in the keys that the code that posts reads, each row as a radio group with Tab and the arrows, a mix, RESET, choices from before, another tab, the name on streamed payments, Amber, signed out, a full store; and 320 to 1280, 200% text, both themes: overflow, the 60 by 44 cells, contrast. `SHOTS=<dir>` saves pictures. |
| `npm run e2e:settings` | The settings page (docs/ui.md, "The settings page"): the steps and the focus on a phone (list, group, Back to the row, Back out) and on a desktop (one Back leaves, after three groups); Nostr (the choice for all posts writes `bmb:share_nostr`/`_as`, no parked receipts switch and a stored opt-in kept, the Spark backup switch, "Copies on Nostr", never "Block"); Favorites (the three parts, Escape at the mode's question changes nothing); General (mutes of a seeded kind:10000: count, list, unmute); Wallet signed in and out, with and without WebLN, and the wallet window's way in and out; Account (the key, the private lists switch, a sign-out that stays); signed out; a person with other saved choices finds each of them, and no key is written again; and every group at 320, 390 and 1280, at 200% text and between safe areas: no sideways overflow, no text under 11px, controls of 44px (24 on a desktop). `ONLY=nostr,layout` runs those sections, `SHOTS=<dir>` saves every group in dark and light. Another script reaches a group with `scripts/settings-nav.mjs`. |
| `npm run e2e:sparkclose` | The Spark wallet closes at once (docs/wallets.md), through the app's own buttons, with two throwaway accounts behind one extension, their backups on a local relay and a stand-in for the SDK (production build): a cleanup that never ends, a wallet that is still opening at the sign-out, and an extension that answers for the Spark and NWC backups after it. The next account gets the "Connect wallet" button and the picker each time; the first account's wallet comes back at its next sign-in. Nothing is paid. |
| `npm run e2e:accountswitch` | Switching accounts while the first account's mute list is still loading or still waiting to be published (#785). Two throwaway keys and a relay on this machine, no other host resolves, every switch through the app's own buttons: A's late read (and late failure) changes nothing on B's screen, an unmute followed by a switch inside 1.5 s is signed by nobody and published at A's next sign-in (extension, NIP-46, pasted key), and a signature from another key is never published. A mute list and a Spark backup that B encrypts and A signs are not published either (3e, 3f). Each case gets a NEW Chrome: after about 60 failed sockets Chrome delays a page's WebSockets past the app's 4 s read limit. `APP_URL` picks the server. Case 4: with **Mute list** off for A, B on the same device keeps its own switch, still on, and nothing is sent for A. |
| `npm run e2e:signoutsaving` | Sign-out while a save is still on its way asks "Still saving" first. A throwaway key, a relay on this machine, the album answered at the browser, no other host resolves: nothing pending is one press with no question; "Wait" publishes a pending mute and a pending favorite under the account's own key before the sign-out; "Sign out anyway" signs out at once; × stays signed in; a signer that never answers (the 10 s message, the sign-out by itself at 30 s, and a next sign-out that asks nothing); the now-playing menu; an account change while the question is open (it closes; B is never signed out by A's old sign-out); the extension changing account and refusing the second key (the focus check signs out at once, no question); the now-playing screen's × under "Wait" (the question ends as ×; no sign-out later). `SHOTS=<folder>` saves the card at phone and desktop width. `ONLY=2,5` runs those cases. `APP_URL` picks the server. Case 11: with **Mute list** off, an unmute is not a pending save, so sign-out asks nothing; on again, the unmute goes out. |
| `npm run e2e:replyspam` | The spam-reply fold and the viewer's `word` mutes on the HOME PAGE (docs/nostr.md, "Spam replies"). The read index answers with `scripts/fixtures/reply-spam-bundle.json` (three real threads, 9 spam replies of 20); the public relays still answer, signed out. Pins the fold, SHOW and HIDE, no open reply linking a spam host, and a 390 x 844 `mobile: true` layout. Then a throwaway key on a local relay mutes one word, with every `wss://` URL blocked in the tab and any EVENT frame to a public relay a failure. `APP_URL` picks the server. |
| `npm run e2e:block` | MUTE on every surface that shows what another person wrote (docs/nostr.md, "Muting a person"), at 390 x 844 (mobile: true) and 1280 x 800 signed out, and signed in with a throwaway key: one block hides the person everywhere and after a reload, their own pages say so and play nothing, a block with no account is never published. Relays are one local relay; the playlists and clips are rows in a LOCAL Postgres (`COMMUNITY_DB_URL`, the start line is in the script). `--part=phone`, `desktop` or `in` runs one of its three parts, so they can run at the same time |
| `npm run e2e:nostrperf` | What the Nostr layer COSTS, as numbers: it asserts nothing. One local relay takes every outside socket of the page (the fence's `outsideRelay`), and the app is NOT pointed at it with `bmb:relays`, so a filter fanned out to five relays arrives five times, which is the cost on the wire. A WebSocket wrapper behind the fence counts sockets, REQs (and how long each stays open), CLOSEs, events, bytes and publishes; the script also counts signer calls, long tasks, heap and CPU time. `--as=new` or `--as=heavy` (a throwaway account with 200 favorite shows and 200 items, 150 muted people, 300 follows, 6 playlists and a settings backup, behind a NIP-07 stand-in); with no `--pages`, a cold home load, a tour of `/live`, `/music` and back to `/`, and `--minutes` of idle; `--pages=/favorites,/npub/@me,/stream/@stream --each=<s>` loads each page cold. The relay answers at once, so a time is a floor, never a phone's number. |
| `npm run e2e:feedpause` | A return to Home within a minute shows the feed it has and reads nothing (docs/nostr.md, "Feed loading"), and everything that must still read at once: REFRESH, a reload, a return after one's own reply, 61 s, a clock set back, and a feed that came back empty. One local relay, a throwaway key, about half a minute. |
| `npm run e2e:zapsigner` | A sum of zaps counts only what the payee's own Lightning server signed (docs/nostr.md, "A sum of zaps"), on `/npub` and in a live chat, at 390 x 844 (mobile: true) and 1280 x 800: two real receipts, one from an earlier server, one invented, one that pays somebody else with the stream's `a` tag; then a pay document that cannot be read (no total, no mark). `/api/lnurl` is answered at the browser, and no request may go to the address's own host. |
| `npm run e2e:livechatresync` | The live chat's re-sync backstop (docs/nostr.md, `nextResyncDelay`): on a quiet room three re-syncs in 92 s with each wait longer than the last (the fixed 12 s made seven); a message stored WITHOUT the relay's live push — a stale subscription — shows within the 60 s cap, and the next re-sync comes 12 s later; `visibilitychange` + `focus` together make one re-sync, not two; after every socket drops, a new line comes by push again, with no wait for a re-sync; `online` re-syncs at once. The page's 12 to 60 s timers run six times faster and are recorded, so it takes about a minute. |
| `npm run e2e:mutes` | The same harness over the kind:10000 private half — which cipher each payload routes to, that a NIP-44 list is republished as NIP-44, and that an unreadable blob is carried and said so on screen. Step 5l seeds a private favorites half too and pins the bunker default: both halves open on load with no press, a second load of the same lists sends the bunker NO decrypt, and the switch off stores `'0'` and brings the press back (steps 5 and 5j set that `'0'` to test the press path). Step 5k holds a stub bunker's `connect` answer: the read waits for the bunker, never asks the page's `window.nostr`, and a half left shut opens by itself when the signer comes back, the favorites half too; its E holds `connect` over a favorites list this device already holds the plaintext of, with a favorite added here, and requires that nothing is published until the bunker is back, and that the bunker encrypts and signs it (step 5 alone takes ~7 minutes; `-- --only=1,2,2b,3,4` and `-- --only=6` take under a minute each). Step 6 signs with a NIP-07 signer that has no cipher (`e2e:no-cipher`): a private mute stays on this device and out of the tags, also after a reload that finds the newer relay copy (an empty and a plaintext private half), the relays' private half goes out byte for byte or nothing is published, the account menu says so, and a signer with a cipher clears the line. Step 7 and the end of 5l turn **Mute list** off and on: off asks the signer nothing and leaves the list as it is, on reads first and then adds. |
| `npm run e2e:mutesafe` | The block list is published only over a list the app has read. Two local relays, a throwaway key, a real press on MUTE and UNMUTE; each case asks the relay afterwards if everybody another app put there is still there: a load that no relay answers, a press before the list has loaded, a list another app changed since the load, the newest list on a slow relay, a first device whose one relay with the list is down, a signer that says no, a relay that refuses, a private half that another app rewrote and the signer does not open, a return to the page while the signer has the list, a relay that cannot be reached at first, private words kept here. The message in the account menu, its RETRY and the dot too. `-- --only=a,c` runs those. Part l is the **Mute list** switch while something is in flight: off while the signer holds the signature, off while the list is read, on while no relay answers. |
| `npm run e2e:follows` | A follow or an unfollow goes into the follow list the relays hold at the press (docs/nostr.md, "Follows"). Twelve cases side by side, each with its own browser space, throwaway key and two local relays: a list another app made shorter, a clock ahead, a silent relay with the newest list (also after a reload), a relay that never answers, an older list on one relay, a press the list already satisfies, 900 accounts made 800 on a local remote signer, a signer that says no, a first list, the button in show notes, a sign-out during a press. About a minute; `-- --only=a,c` runs those. |
| `npm run e2e:coverpreview` | The playlist maker's cover preview, signed out on the `:guest` draft slot, with every `/api/*` answered by the script, against a dev server with `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on`. Pins which picture stands in which place (a repeat, no picture, a closed host, one, two and three pictures, none) and that the maker's own picture wins. The rules are `check:coverpick` |
| `npm run e2e:twosigners` | Two stub NIP-46 responders on ONE key over a local relay: one answers `no permission` at once (Amber, for a client it never paired), the other answers correctly 700 ms later (Clave). Pins that the paired signer's result wins, that a real refusal still lands, and that the approval notice still appears when only the imposter answers. See docs/signers.md, "Two signer apps, one key". |
| `npm run e2e:boostfooter` | The single boost sheet's footer in every state (idle, under the minimum, 100000 sats, sending, cancelling, Retry N unsent, retrying) at 320, 360, 390, 414 and 430 px, mobile: true: the footer holds BUTTONS ONLY (no balance, no "min N sats"; the field's hint turns magenta under the minimum). Then the sheet opened again with a 13,784-, 1,319,800- and 123,456,789-sat balance (WebLN shows none before its first press, so the first open has none): the balance is on the "Amount to send" line and nowhere in the footer, on one line inside the sheet, beside the label from 360 px, and the amount field is exactly where it was with NO balance — at SEND 100 and 100000 SAT and while sending; from 360 px CANCEL and SEND share one line. Pins no sideways scroll in the sheet or the page, and every footer control inside the footer, on one line, 24 x 24 or more. The wallet is a WebLN stand-in whose keysend never answers until the script fails it; the episode's payees are all nodes, `/api/nostr/site-*` is answered 503 and Chrome resolves no host but this one: **nothing is paid or published.** Needs a server: `APP_URL=http://127.0.0.1:<port> npm run e2e:boostfooter`. See docs/money-boosts.md, "HIDE and CANCEL". |
| `npm run e2e:boostunpaid` | A boost that did not pay everyone (docs/money-boosts.md, "A boost that did not pay everyone"), on an NWC stub and a show whose every answer the script writes, so it reads no Podcast Index: everyone paid closes itself; a leg failed for good, retryable, unanswered, or all of them keep the window open with the line at the top (in view at 390 and 320 px from both ends of the sheet); confetti and chime only from half of the sats; the "no keysend" line before the press; BOOST ALL; RETRY after a sign-out with the window open (10); a sign-out while the first payment is on its way (11). Fails on the code before it. Run `ONLY=4` and `ONLY=9` (an unanswered leg: the SDK waits 60 s) beside `ONLY=1,2,3,5,6,7,8,10,11`: about two minutes. `SHOTS=<dir>` saves the review pictures |
| `npm run e2e:payeeread` | Where the address of a live show's payee comes from (docs/nostr.md, "V4V"), through the app's own code, in this process with no server and no browser: the relays, the read index and the device have different versions of a profile, for each index read that brings profiles; relays that do not agree, or do not answer; a newest profile with no address; one person alone (`readOnePayee`, `readAuthor`), with a `lud16`, a `lud06` or both; a list in one question per relay, relays that cut a long answer, a show that names 30 silent relays, and one on the air with 30 people who name a relay each. About 11 s |
| `npm run e2e:livepayees` | Who a boost on a Nostr live stream pays (docs/nostr.md, "Who a boost pays"), by BOOST and SEND on real pages: the splits of an event the host signed or put their proof on, the host alone otherwise, BOOST closed for a host with no address, the host of the link when an event has two, which broadcast `/live/<npub>` opens, and the `/live` list, also when the payees change while it is open, the address of the newest profile when the read index and the device have an earlier one, a press on a card before its BOOST is there, a boost window that stays when its show leaves the list, and one window for two presses. One local relay, Lightning addresses the script answers, a WebLN stand-in that moves nothing; a platform's event cannot be made here, so `check:livepayees` holds those. Needs a built server; `ONLY=1,4` runs those sections, `SHOTS=<dir>` saves the review pictures |
| `npm run e2e:livefirst` | The first RSS rows of `/live` (docs/feeds.md, "The first rows come from the CDN"), with a made-up `/api/live-shows` and its `Age`: rows before the favorites answer, the favorite on top after it with the scrolled card still, an old copy and the list behind it, PLAY closed on an old payee and BOOST on the new one, no new list and RETRY, a poll whose second request fails, rows that got old on screen. About a minute on `$APP_URL` |
| `npm run e2e:livestations` | The 24-hour stations of `/live` (docs/feeds.md, "24-hour stations"), on the real route and page with a made-up Podcast Index: who each station pays, no demo, a station that PI does not list, the order with and without a favorite, the numbers on the tabs, a station with no feed in both players, a dead stream, and the boost of a station whose stream another show is live on. Needs `npm run build`; it starts its own server (`E2E_PORT`, 5191). `ONLY=api\|desktop\|phone` runs one part |
| `npm run e2e:liverecord` | What the live check remembers of a show (docs/feeds.md), on the real routes and page with a made-up Podcast Index that counts its calls and a server clock that the script moves: a show goes live, changes its payee, ends and moves its feed, Podcast Index refuses, and `/api/live-value` still asks each time. `ONLY=load` measures the calls for 30 listeners. Needs a build, starts its own server |
| `npm run e2e:adminstations` | `/admin/stations` on a production build with a LOCAL Postgres and a made-up Podcast Index: the guard of both routes, every refused address, each change read back from the database and from `/api/live-shows`, a payee that comes from the feed whatever the request says, a second server that has only the shared copy, and the section at both sizes. It drops `live_stations` at its start and its end |
| `npm run e2e:boosttap` | One tap may open a pay sheet and never also pay it (docs/money-boosts.md, "One tap may open a pay sheet"). Real touch input (`Input.synthesizeTapGesture`, never `el.click()`) and a 4x slower CPU, at 390 x 844 and 414 x 896: an album row's BOOST scrolled under SEND (the script fails if it is not under it, unless fixed chrome covers SEND's spot — ui-batch's dock does — and then it names it), then the episode page's, the mini bar's and the fullscreen player's BOOST at 390. Each gets a double tap 150 ms apart at the opener and a tap ON SEND the moment SEND exists: nothing reaches the wallet or the server. The tap on SEND does not depend on where the opener is, so an unguarded SEND fails it in every layout (ui-batch without the guard: 29/34). A deliberate tap on the armed SEND must pay, so a dead SEND fails too. Then BOOST ALL from the album's ⋯ menu (it opens payable with no default at all): a tap on BOOST N TRACKS the moment it exists pays nothing, a deliberate one armed pays. The zap dialog's guard is in `e2e:playlistzap`. The wallet is a WebLN stand-in that never answers until the script fails it; `/api/lnurl`, `/api/lightning/*` and `/api/nostr/site-*` are answered 503 and counted, and Chrome resolves no host but this one: **nothing is paid or published.** Needs a server: `APP_URL=http://127.0.0.1:<port> npm run e2e:boosttap` (about 3 min on a dev server). |
| `npm run e2e:boostnote` | A real boost against a stub NIP-46 signer that reads every request and answers none until the page reconnects (`connect`), a WebLN stand-in, and Chrome resolving no host but this one. Pins that the boost pays at once, the link is checked and rebuilt BEFORE anything is signed, a signer that never answers leaves the modal open with RETRY NOTE, and that a healthy link costs one ping and an extension none. Needs a built server: `APP_URL=http://127.0.0.1:<port> npm run e2e:boostnote`. See docs/signers.md, "The boost note signed into a link that had gone deaf". |
| `npm run e2e:zappayee` | ⚡ zap on a card that is itself a zap receipt (docs/nostr.md, "Whom the card of a zap receipt names and pays"), at 390 x 844 (mobile: true) and 1280 x 800 side by side, with a relay and an LNURL server in the test process on 127.0.0.1. The server that signed every receipt has a profile with a Lightning address, so a wrong card finds one and pays it: the script prints which address got the invoice request, and what the kind:9734 names. Also: an answer, a quote and a comment (`p`), a sender with no address, an anonymous zap, a false description, one key on both halves, a thread saved by an older version, a normal note as the control, and the signed-out card. **Where the address comes from**: the relay and the device have different versions of a profile, the newest one has no address, or no relay answers. And a dialog that stays when its note leaves the page while the wallet pays. Needs `npm run build`; no sats move and nothing leaves the machine. The receipts are `scripts/zap-sender-forms.mjs`, shared with `check:zapreceipt` |
| `npm run e2e:notezap` | ⚡ zap on a Nostr note card (docs/money-boosts.md, "The `lnurl` of a zap request has NO length limit"), up to the invoice, at 390 x 844, mobile: true. Two authors on a local relay, one with a long `lud16` and one with only a long upper-case `lud06`, each LNURL past bech32's 90-character default (the script asserts it: a short stub address passes on the broken code). The LNURL endpoints are a `.test` host answered by CDP Fetch interception, `/api/lnurl` is answered with a pay document and counted (the /npub page asks there once for the key of the zap receipts, a zap never does), the viewer signs through a NIP-07 stand-in with favorites `off`, and the wallet is a stub `window.webln` that records the invoice: **no sats move and no event reaches a public relay.** Pins one invoice request per zap, the kind:9734 signed by the viewer with `e` the note and `p` the author, its `lnurl` tag equal to the callback's `lnurl` parameter and to a value computed in the script, and the invoice handed to the wallet. Needs a dev server: `APP_URL=http://127.0.0.1:<port> npm run e2e:notezap`. |
| `npm run e2e:mentionlinks` | A real boost whose message holds a Castopod link (`/@handle/episodes/…`) and a mention picked from the real `@` list under the same name, with a NIP-07 stand-in over a CDP binding, a WebLN stand-in, a cached kind:0 for the person, and Chrome resolving no host but this one. Pins that the link reaches the note whole, the typed `@handle` becomes the URI in place, a name left only in the link goes to the trailing run, and the boostagram keeps the text as typed. Needs a built server: `APP_URL=http://127.0.0.1:<port> npm run e2e:mentionlinks`. See docs/nostr.md, "Only where the name STANDS ALONE". |
| `npm run e2e:bunkerrelays` | A relay that is DOWN during a remote-signer sign-in; stand-ins here for a hung host, a host that resets each connection, a relay that refuses and a slow one. Pins that a pasted link whose relays are all down names them in a few seconds with no secret in the text (`Promise.any` rejects with an empty message, as in WebKit); that one live relay of three signs in with no wait; that the iPhone's Clave row leaves the dead relay out of its code and never Clave's own, against a signer that waits for every relay; that no host gets two sockets at a time, and × closes them. See docs/signers.md, "A relay that is down". |
| `npm run e2e:bunkerscan` | **Scan** on the Bunker URI screen, at phone sizes, against a stand-in bunker on a local relay; Chrome plays a clip of Bunker46's code as its camera. Pins scan → signed in with ONE `connect` while the code stays in view, the camera off before that connect, no audio track and a sound that goes on, a wrong code that keeps the camera on and is nowhere in the page, storage, console or requests, that Stop, Back, ×, a hidden page and a lost camera each stop the track, a picture of the code, a refused and a missing camera, and no Scan on a computer. `SHOT_DIR=<folder>` writes pictures. See docs/signers.md, "Scan a bunker:// link". |
| `npm run e2e:bunkerrevive` | The red reconnect dot that waited for a press, on a stub NIP-46 signer and a local relay, loading `/listen` (no Podcast Index). Pins that a request stranded on a transport a revive replaced does not raise the dot over the rebuilt link, that a dot raised while the session is busy still clears with no tap or press, and that a healthy wake pings and goes no further. See docs/signers.md, "The red dot that waited for a press". |
| `npm run e2e:irc` | The IRC chat (docs/irc.md) against `scripts/irc-fake-server.mjs`, a local IRC server over WebSocket that stands where the gateway stands; no ZeroNode, no network. The Node half drives `lib/irc/client.ts`: one socket, a taken nick fixed on it, a drop closes once with no reconnect, a server that never welcomes is given up; and with the fake playing the hold service (`hold`), a drop resumes by `HOLD RESUME` with no new NICK/USER, lines said while away and lines lost in a half-open socket come back by `seq`, a takeover (4001) and `HOLD GONE` are never retried, and a network that stays down is given up when the hold runs out, and a new client started with `resume` (a refreshed page) takes the session over with no NICK/USER while a saved hold the service no longer has ends with GONE. `-- --browser [url]` drives the panel in the real app over CDP, against a dev server started with `NEXT_PUBLIC_IRC_GATEWAY_URL=ws://127.0.0.1:6790/ npx next dev -p 3047 -H 127.0.0.1` (`/api/live-shows` and `/api/live-status` answered by fixtures, `wss://` blocked): a nsec nick and message refused, a refused JOIN frees its connection, TRY on the same one, a paste stays one PRIVMSG, a `javascript:` link stays text, 250 lines keep 200 rows, a 404 is shown, a kick and a refused JOIN AGAIN, a services rename not stored, a drop with no reconnect, QUIT on another show, names 14px and bold with one color per person and your own in the text color, the layout at 390 x 844 and 1280 x 800 (the chat at least 394px tall there, beside the splits row of a show that can be paid), and against a hold: "Reconnecting…" with the draft kept, the lines said while away, a hold that ended shown with JOIN, a `Page.reload` that brings back the full-screen player on the same live item with no press, playing again by itself from the live edge as ONE stream, with the rows and the same IRC session (no NICK/USER, no QUIT, the line said during the reload shown, the saved hold and live item in sessionStorage only); a reload whose `play()` is refused (`NotAllowedError` until a click, patched in by `Page.addScriptToEvaluateOnNewDocument`) shows TAP TO RESUME in both players, the mini-bar one measured at 390 px (24 x 24, clear of ▶, no sideways scroll, the bar's height kept), and one press plays; paused before a reload stays paused; closed before a reload comes back in the mini-bar, playing; a live item whose feed (`/api/feed`, a fixture) says it ended is not brought back; another show still quits and forgets it, and a page left sends no QUIT (the fake is read, not the CDP frame log, which misses a frame sent in `pagehide`). Reading before JOIN (`lib/irc/watch.ts`): the fake's `watch` is the reader; the messages show with no IRC session opened, at 1280 x 800, 393 x 852, 320 x 568 and 844 x 390, a line with HTML stays text, and no line shows twice over a JOIN, a drop or an ended chat (`--part read` runs only that, `--part chat` only the rest). Publishes nothing. |
| `npm run e2e:playlistcounts` | The track count under every row of `/playlists` (docs/feeds.md, "The track count under each row"), against the REAL collections: it needs the network and the Podcast Index key. First the route: a 400 past `PLAYLIST_COUNT_MAX` and for a `javascript:` URL, an ABSENT key (never 0) and `no-store` for a feed it cannot read, a public cache on a complete answer. Then at 390 x 844 (mobile: true) and 1280 x 900: more than 12 playlist rows and every one prints a count (a store-hosted test row aside on a server with no store), six of them equal to the opened list's own `total`, no count request to `/api/playlist`, a few sorted `/api/playlist-counts` batches, no overflow, every row 24 x 24 or more and no count hidden by the ellipsis. Then two reloads and a tap still open a playlist with its tracks, and a batch stubbed to 429 leaves its rows with no count (never `0 tracks`) while the other section keeps its own. GETs only; publishes nothing. Needs a built server: `APP_URL=http://127.0.0.1:<port> npm run e2e:playlistcounts`. |
| `npm run e2e:communityapi` | The community-playlist routes (`/api/playlists`, the `.xml` feeds) over HTTP against the real local Postgres: create, list, edit, delete, refusals, the 6-writes-a-minute limit. |
| `npm run e2e:clipsapi` | The clip routes (`/api/clips*`) over HTTP against a LOCAL Postgres and a dev server with `NEXT_PUBLIC_CLIPS=on` and `ADMIN_NPUBS` set to the script's admin key: signed and unsigned writes, the nsec, time and empty-title refusals (POST and PUT), the public, recent (paged) and `mine` lists, the RSS feed of every clip (a hidden name, a ban and a delete leave it), the drop route, owner and admin edits and deletes, `410` for a deleted clip and its page's "deleted" text. `--off` against a server WITHOUT the switch: every route and `/clip/<id>` is 404. |
| `npm run e2e:clips` | The clip sheet, a guest save, `/clip/<id>`, the episode's Clips tab and Podcasts › Clips, at 390 x 844 (docs/ui.md, "Clips"), against the same server. And the phone's transcript view on candr 017 (7d): its measured height at 390 x 844 and 375 x 667, a finger's scroll while the audio plays, START and END from two lines, SAVE. Needs the network (Bowl After Bowl 456 through Podcast Index). It saves two clips and deletes them again. |
| `npm run e2e:clipvideo` | Video clips (docs/feeds.md and docs/ui.md, "Video clips") on a production build with a local Postgres, an invented show and small videos made by ffmpeg: the picture in the clip maker at eight sizes, what plays after the clip, the tag for the main file, the extra video, the sound and a stream, the clip page before and after ▶, the end, the lists and the mark, the listener's own Audio or Video, a video that is gone or slow, another cut, and the RSS feed. `-- --off` on a build without the switch. `ONLY=2,3` runs those sections; each makes the clips it needs, so the runner runs four parts side by side. `SHOTS_DIR=<dir>` saves pictures. Not driven: a real iPhone |
| `npm run e2e:clipspublic` | `/clips`, the public page of every clip (docs/ui.md, "Clips"), at 390 x 844 (mobile: true) and 1280 x 800, signed out, against the `e2e:clips` server. It needs `COMMUNITY_DB_URL` (the same LOCAL Postgres, with no public clip in it) for itself too: it writes 53 rows and deletes them. Pins: 50 rows, then SHOW MORE adds the rest in order with none twice or missing (two clips of one millisecond sit on the page edge); show, episode and maker in a row; no call to the signer; the feed link in the head and on the page, parsed by a browser's XML parser with every clip; ▶ plays from START on the page; a failed read says so and keeps the rows; Podcasts › Clips has the same list. |
| `npm run e2e:clipsshow` | Clips where people listen (docs/ui.md, "Clips") at 390 x 844 and 1280 x 800, against the `e2e:clips` server (local Postgres, `NEXT_PUBLIC_CLIPS=on`). Saves six clips on candr 017 with a throwaway key (NIP-98) and deletes them at the end. Pins: the show page's Clips section, newest first, five rows and SHOW 1 MORE, each row naming its episode; one "✂ 6" mark on the 017 row, no control; ▶ on a show row plays that clip from START and pauses at END; ▶ on a Podcasts › Clips row looks the episode up and plays it; a music album sends no `/api/clips?feed=` and shows no section; 44 x 44 targets; no sideways scroll; nothing throws. `SHOTS_DIR=<dir>` saves pictures. |
| `npm run e2e:clipzap` | ⚡ ZAP on a clip page (docs/money-boosts.md, "A clip maker's ZAP") at 390 x 844 and 1280 x 800, against the `e2e:clips` server (local Postgres, `NEXT_PUBLIC_CLIPS=on`, no `NEXT_PUBLIC_BRAND`). Its clips are real rows, saved by a NIP-98 `POST` signed with each maker's key and deleted at the end; a local relay holds the kind:0s, the LNURL host is a stubbed `.test`, the wallet a stub WebLN: no sats move. Pins the kind:9734 (viewer-signed, `p` the clip owner, the episode's NIP-73 pairs with `www` hints, no `e`/`client`), one invoice paid once, the `allowsNostr` refusal, a re-read of the kind:0 at each press, no ZAP for a typed name, an unnamed or address-less kind:0 or the viewer's own clip, sign-in when signed out, and a cached address that never pays. Every press on Send waits for it to arm (the tap guard; a press inside its 0.7 s pays nothing, so a script that presses at once fails here). `SHOTS_DIR=<dir>` saves pictures. |
| `npm run e2e:clipbrand` | OPEN IN BOOST ME BITCH on a clip page (docs/ui.md, "Clips") at 390 x 844 (mobile: true) and 1280 x 800, against a dev server with local Postgres, `NEXT_PUBLIC_CLIPS=on` and `NEXT_PUBLIC_BRAND=buddy`. Saves one clip on candr 017 with a throwaway key (NIP-98) and deletes it at the end; every relay socket goes to a closed local port. Pins: the link reads "Open in Boost Me Bitch", its href is exactly `https://www.boostmebitch.com/clip/<id>`, same tab, 44 high on a phone (24 at 1280), alone in a small row under the words, never in the button row (⚡ ZAP stays the row's last button), the button row on one line at 1280, no sideways scroll. `-- --bmb` against a server WITHOUT `NEXT_PUBLIC_BRAND`: no such link. On both builds, `og:url` is `https://www.boostmebuddy.com/clip/<id>` and there is no canonical tag. `SHOTS_DIR=<dir>` saves pictures. |
| `npm run e2e:clippage` | The clip page's words and hearts (docs/ui.md, "Clips") at 390 x 844 (mobile: true) and 1280 x 800, against a dev server with local Postgres and `NEXT_PUBLIC_CLIPS=on`. Saves a copy of alpha's `taiv5hbhec` (186 s, past 2,000 characters) with a throwaway key and deletes it; needs the network (Podcast Index, the transcript, the audio, muted Chrome). Pins: lines, no search box, the whole range (more than 2,000 characters), a box that scrolls; ▶ PLAY CLIP marks a line that moves on, stays inside the box, and the page does not scroll. Signed out: ♡ EPISODE and ♡ SHOW at the top (under the names, above the button row) with their words on a phone, a press survives a reload and shows on /favorites. Signed in (fake NIP-07, local relay with a seeded kind:10333 of two songs): each heart publishes the old entries unchanged and in order plus its own, and nothing but kind:10333 is published. `SHOTS_DIR=<dir>` saves pictures. |
| `npm run e2e:cliphidename` | "Hide my name" on a clip (docs/feeds.md, "Clips"). **Run it on `npm run build && npm start`** with local Postgres and `NEXT_PUBLIC_CLIPS=on`: the dev RSC payload carries the DB row. Throwaway keys, a local relay, saves and deletes its clips. Pins on the RAW bytes: no hidden key, npub, name or flag in `GET /api/clips/<id>`, the four public lists and the `/clip/<id>` HTML, while a shown maker's key and name ARE there (the control); `?mine=1` keeps them. A stranger's `PUT` is 403; a full SAVE keeps the flag; the owner switches it off and on; a string `hideName` is refused. A stranger's browser (390, mobile): no credit, no ZAP, no relay frame with the key. My clips' switch (44 px) and the sheet's switch under "Clipped by" (signed in only). `SHOTS_DIR=<dir>` saves phone + desktop pictures. |
| `npm run e2e:covertap` | A press on the big cover of the full-screen player is ▶ / ❚❚ ([`ui.md`](ui.md), "A press on the big cover"), at 390 x 844 with a finger and at 1280 x 800 with a mouse, every `/api/*` answered in the page: play and pause, once each, and nothing moves; the sign on hover, after a tap, and with reduced motion; a swipe, a scroll, a long hold, a drag and the press that closes a menu do nothing; one "Play" for the Tab key, and a real button for a Nostr live stream as sound. `npm run e2e:covertapwebkit` is the same in Playwright's WebKit, less the moving fingers, the hover and the reduced motion |
| `npm run e2e:headerpicture` | The account picture in the header while the reader changes tabs ([`ui.md`](ui.md), "The picture in the account button"), at 390 x 844, in Chrome and (`e2e:headerpicturewebkit`) in **Playwright's WebKit**: in each frame of a round through the dock the button has its loaded picture and not a lazy one, and the picture's host (this process: a normal cache header, and `no-cache`) is asked once; in Chrome also on each picture of the screen. A picture that fails gives the drawn avatar, a new one then shows, and sign out leaves none. **The fault itself shows in neither browser**, only in Safari of iOS 27, so the lazy picture is the pin |
| `npm run e2e:livechannel` | The channel of a live show after other audio took the sound and the app was away (docs/streaming.md, "PLAY, and the app that comes back"), with a stand-in for the show's socket.io server: a connection that died and nobody spoke of, new connections that hang, an app that comes and goes with two presses on PLAY (one new connection, never two at a time), a good connection that stays, a show with no channel, and the channel's lines in the playback log. `npm run e2e:livechannelwebkit` is the same in Playwright's WebKit (left out on a machine that has none). A real phone is not in it. |
| `npm run e2e:askback` | A window that asks before it closes, and Back (docs/ui.md, "An open modal is a history entry"), on the clip maker over the full player at 390 x 844, on an invented episode with a transcript, with the browser's own Back: one question for each Back, "Keep editing" brings no second one and keeps what was typed, the place of the page and the focus in the sheet; Back while the question is open; Cancel, Escape and a press beside the sheet; the transcript view; Discard after a Back. `npm run e2e:askbackwebkit` is the same in Playwright's WebKit (left out on a machine that has none). |
| `npm run e2e:clipread` | How much the video of a clip reads, in **Playwright's WebKit** (`scripts/webkit.mjs`; left out on a machine that has none) with the app's real service worker: a clip at minute 50 of an hour, behind a redirect to another origin. It counts what the HOST SENT: the video is made with little more than it needs, the first address is asked once, an end address that runs out, a host with no parts, one that hides Content-Range, the sound alone, and the show's cover in the picture when its first address says nothing. Its first lines pin the fault of WebKit itself (docs/ui.md, "Clips") |
| `npm run e2e:clipsound` | The sound looks of a video clip read the sound and not the picture (docs/ui.md, "Clips"), in Chrome and in **Playwright's WebKit** with the app's service worker, behind a redirect. The sound of the invented episode is another tone every ten seconds, so the made video says which seconds it holds. It counts what the HOST SENT, and pins the data line, a line that breaks, a host that gives no small parts (read as before), and STOP |
| `npm run e2e:clipbookmarks` | Bookmarks for a clip ([`ui.md`](ui.md), "Bookmarks for a clip"), signed out, on invented shows with a local Postgres, in five parts side by side; the last one is the short way in Playwright's WebKit, `--off` runs on the plain build. Pins: the button's place in the top bar at five sizes and signed in with a big balance, its 44 px target apart from that of ⋯; one tap with no network, the sound that goes on, the spoken line, UNDO; the list after a reload; MAKE A CLIP with its times, nothing that plays, and the player, the kept places and Up Next as before when it closes; saved = gone, closed = still there; an episode that is gone, unread or changed; a full list and a full disk |
| `npm run e2e:clippost` | The video of a clip on its page (docs/ui.md, "Clips"; needs a local Postgres): an MP4 of a small invented episode made in the page, each look's size, a sound clip that must have the right ten seconds and read under 1 MB of 19, a stream list and a host that refuses the browser; and POST TO NOSTR, with a stand-in signer, a local relay and three stand-in upload servers. The library loads on the press only; nothing is signed or sent before POST; a refused, silent or wrong signer; a server that refuses and one that does not serve the file; no relay, then the same event again with no new upload; the exact words and tags, for a visitor and for the maker, and no second note from My clips or from the page; STOP in each step (reading, making, preparing, the upload, the signer with each event) leaves no kind 1 and no kind 35333; a host that is away for 6 seconds in the read, and one that stays away: nothing posts by itself, and the link alone is a button that says so. `--off` (plain build): a 404, and no script holds the library. The podcast host and the upload servers are one local server, by a stand-in for the page's `fetch` and XMLHttpRequest. |
| `npm run e2e:clipnostr` | A maker's own clips on Nostr (docs/feeds.md, "Clips on Nostr") at 390 x 844 (mobile: true), against a dev server with local Postgres, `NEXT_PUBLIC_CLIPS=on` and `NEXT_PUBLIC_CLIP_EVENTS=on`; `--off` against the same server without the second one. Four relays in the maker's list: one that takes all, one that refuses the kind, one that is not there, and OnlyBoosts' (redirected to this machine, and sent nothing). Pins: nothing signed or sent by itself; the clip's video made and uploaded first (a local stand-in for the MP3's host and for the upload server); the exact tags of the saved clip and of its ONE note, with the alpha link and the file; nothing at all after a host or an upload server that refuses, a lost connection, a STOP or a refused upload signature, and the link with no video only by a press that says so; a line per relay that refused; only one of the two out (the signer, a relay), in words, and the next press sends only the missing one; SEND AGAIN posts no second note; the state read back from the relays after an empty storage; changed, SEND AGAIN, one event at the address; a silent relay is "could not be checked"; Hide name and DELETE send a tombstone and a kind 5 for a sent clip and sign NOTHING for one that was never sent; a clip hidden in another tab is not sent; a signer that says no leaves "Deleted here, still on Nostr"; the sheet has no box, SAVE sends nothing also with the old yes in the browser, and the "Clip saved" window makes one video, posts it and saves it with no second making; a guest and a hidden name have no post. Throwaway keys; needs the network for Podcast Index and the audio. |
| `npm run e2e:clipcard` | The card of a clip note in an episode's comments (docs/ui.md, "Clips on Nostr") at 390 x 844 (mobile: true) and 320 wide, on an invented show, signed out, with a local relay. The runner drives it twice: with the clip switches, and `--off` on the plain build. Pins: title, times and ▶ of our note and of a Hopp note; ▶ plays the stretch and stops at its end; a range past the end stops with the file and Up Next does not start; a start past the end says so; two `clip` tags, `1e2`, a length of 0 and no show are ordinary comments; a link is no title; seven accounts with one link host all show; a boost with a `clip` tag stays a boost; `--off`: a comment with its text and link, no card. |
| `npm run e2e:clipsadmin` | `/admin` › Clips (docs/feeds.md, "Clips") at 390 x 844, against the `e2e:clipsapi` server (local Postgres, `ADMIN_NPUBS` = its admin key, `NEXT_PUBLIC_CLIPS=on`). A fake NIP-07 signer over a CDP binding; the page's `WebSocket` points every non-local address at a closed local port, so no throwaway key reaches a public relay. Pins: a non-admin reads "not an admin"; the tab after Playlists; rows newest first with OPEN and no LINK ONLY mark (every clip is public); DELETE behind a confirm (CANCEL keeps it); BAN AND DELETE ALL; BAN ONLY marks MAKER BANNED and UNBAN MAKER clears it. **The admin route allows 30 a minute per address**, so the browser sends a new `x-real-ip` each run: without it the third run in a minute fails as "It may not have worked." `--off` against a server without the switch: no Clips tab. `SHOTS_DIR=<dir>` saves pictures. |
| `npm run e2e:communitynote` | The boost NOTE for a song played from a playlist, through the real modal. **Two runs, two server feed origins** (see below). With `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=https://www.boostmebuddy.com`: a playlist stored on the dev server (Buddy's words, the album as the show, the Heard-on line and link, the maker's `p` tag, the receipt's URL hints on Buddy), the same as Anonymous while Buddy's routes cannot be read (the note fails, never this deploy's key), Anonymous signed by a LOCAL Buddy server with a throwaway key (that key is the author; a receipt from a key other than Buddy's own is not quoted), and a community feed that somebody hosts elsewhere (an invented playlist of `scripts/fixed-feeds.mjs`; BoostMeBitch words, the Heard-on line). Asserts the boostagram still carries `BoostMeBitch`. It starts the Buddy server itself; see below. With the localhost origin, `-- --test-origin`: a test store's playlist (as on beta) keeps BoostMeBitch words and its Heard-on link on the test origin, and neither "My feed" nor Anonymous asks Buddy's routes (final review C1). |
| `npm run e2e:communityui` | The maker, the Published view (with its one Podcast Index status line: waiting, or the PI page; no add form), `/admin`'s "Not in Podcast Index" list, `/playlists`, edit and delete, in headless Chrome at 390 x 844 (`scrollWidth <= clientWidth`, every control at least 24 x 24). Uses a LOCAL relay and a fake NIP-07 signer. |
| `npm run e2e:addalbum` | A whole album into a playlist, at 390 x 844 and 1280 x 800, against a dev server with `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` and no database: every `/api/*` answer comes from the script (CDP `Fetch`), because no live feed is sure to have a song with no guid, a dead file, 510 songs or a closed host, and no WebSocket but the dev server's opens. Album order (also with the page reversed), ONE draft write per add, songs already there, no room, a refused write (disk and memory), songs that cannot go in, the maker open on the same draft in another tab, the sheet closed mid-check, a guest's published playlist, a signed-in account, and the NEW and DEMU tabs (order, filter, a single in one press, the place kept per tab, a list that fails and TRY AGAIN, an album that does not open). Every non-GET request must be zero. `E2E_SHOTS=<folder>` saves pictures. |
| `npm run e2e:savetoplaylist` | "+ PLAYLIST" against the maker with THE SAME DRAFT open, in headless Chrome at 390 x 844, signed out, against a dev server with `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on` (no database: the store's two reads are stubbed by CDP `Fetch`). An add from the fullscreen player in the same tab, from a second tab, and written behind the maker with no event at all must survive the maker's next edit; a song removed in the maker stays removed; the maker open on `?id=` keeps the version it LOADED when the sheet seeded the slot from a newer copy (the 409); "Your playlists" lists a published playlist first on `/playlists`; two fast taps on + ADD read ✓ ADDED; a PUBLISH whose POST the stub HOLDS (it never reaches the server) until a second tab's add lands keeps that add as the new playlist's unsaved changes and leaves the guest key's default draft untouched. Every non-GET request of the run but that one stubbed POST must be zero (an add sends nothing). Its first two sections failed 7 of 18 before the maker followed the slot. |
| `npm run e2e:playlistpings` | The pings a playlist write sends after it lands, against ONE STUB playing GitHub, Podcast Index and the podping pusher (`--stub <port>`; nothing reaches any of them, and the podping token is the test value `test-podping-token`): the GitHub copy request (`lib/community/archive-notify.ts`, one `workflow_dispatch` in GitHub's exact form, no playlist data) and the Podcast Index notice (`lib/community/pi-notify.ts`: on a publish or edit, two keyless `hub/pubnotify` with NO key header, then the read-key lookups `podcasts/byguid` and `podcasts/byfeedurl` until an id is stored; `hub/pubnotify` alone on a delete, one per feed a ban with `deleteAll` removed; never `add/byfeedurl`). The rules of `piNoticeAllowed`: a SAVE inside 10 minutes sends none, the owner cap (5) and the global cap (30) stop a FIRST notice and not the SAVE of a feed told before, and two SAVEs at once send one notice. The main run needs the server's local `COMMUNITY_DB_URL` (it moves notice times back and adds deleted rows to fill the caps) and a server with `PI_NOTIFY_SETTLE_MS=1000`. The admin GET's `pi` state, and its stored PI id. The podping (`lib/community/podping-notify.ts`, on its own switch `COMMUNITY_PODPING` and its own `podping_*` state: one `GET` with medium `musicL`, reason `update`, the Bearer token, at every moment the PI ping goes; a pusher 401, a duplicate, a redirect that is not followed and a hang all leave the save at 200). None after a refusal. A PI 500 and a PI that hangs past the 8 s timeout leave the save at 200, the response unhurried and both pings sent. `--browser` presses PUBLISH, SAVE and DELETE in the maker at 1280 x 900 and 390 x 844. `--quiet-server` proves non-loopback overrides send nothing; `--pi-switch-off` runs the podping alone, as every deploy does, from a table with no podping columns (the first podping makes them) (a server without `COMMUNITY_PI_NOTIFY`, with `COMMUNITY_PODPING=on`; needs the local `COMMUNITY_DB_URL`): a publish sends the podping and no PI call, a second SAVE inside 10 minutes sends no podping, a SAVE past the window sends one, a delete sends one, and only the `podping_*` columns move; in the main run a delete sends a podping only for a feed that had one (the owner-capped and global-capped playlists' deletes send none); `--no-podping` proves a server without `COMMUNITY_PODPING` sends Podcast Index calls and no podping. Setup in the script's header. `--late` (the server of `--pi-switch-off` with `CRON_SECRET` empty): two SAVEs inside the 10 minutes send one podping when they end, with the newest feed; `/api/cron/live-feeds` sends one that the server lost, once for two crons at once; none for a banned maker, too few songs, a deleted playlist, or one that never had a podping. |
| `npm run e2e:playlistopml` | Lists A and B. List A, `/feeds/playlists.opml`, against a dev server and the local Postgres (rows written straight to the store, so both targets must be local): 205 live rows all listed (past `listPlaylists`' 200), newest first, a deleted row left out, a delete after a read gone from the next read, a title with `&`, quotes and `<` read back by `parseOpml`, the OPML type and `max-age=0, must-revalidate`, and a 301 from another host (`x-forwarded-host`) and from any query to the bare path on the feed origin. List B, `/feeds/directory.opml`: one folder per source in order (Made on Boost Me Buddy, one per `COMMUNITY_PLAYLIST_APPS` entry, Curated music playlists), the store's rows in the first, each app feed under its own group by its channel title, the publisher feed's playlists (never the publisher feed itself), and the same 301s. List B READS the real curated feeds (GETs only); the 410 rule is pinned by `check:playlistopml`. Same server as the community-playlist scripts below; `APP_URL` for another local port. |
| `npm run e2e:playlistgone` | A Community playlist that its owner deleted, through the real routes with invented answers (`BMB_FIXED_CURATED`): no row and no count on `/playlists`, not in the search or `directory.opml`, a host that lost everything stays, a shared link and a saved favorite say it in words, and the favorite is kept |
| `npm run e2e:playlistarchive` | The GitHub copy of the community playlists, end to end: `scripts/playlist-archive.mjs` and `scripts/playlist-archive-git.sh` run as the workflow runs them, against a dev server's real feeds, with a LOCAL bare git repo in place of GitHub (`ARCHIVE_REMOTE`; no token). Pins that a playlist deleted by the admin action and by its owner keeps its last copy, byte for byte, in `playlists/removed/` (git records a rename), that `index.json` lists it under `removed` with the time, and that the next runs commit nothing, also with no list. Given the server's `COMMUNITY_DB_URL` too, it restores a row by hand and checks the copy moves back. The dev server is the one `scripts/e2e-community-api.mjs` describes. See docs/feeds.md, "The GitHub copy". |
| `npm run e2e:playlistrss` | The playlist header's RSS control (docs/feeds.md, "A playlist's own RSS address"), every `/api/*` answered at the browser, the clipboard a stub that records the string. At 390 x 844 (mobile: true) and 1280 x 900: no playlist writes its feed address out (no `[data-feed-address]`, no link to it, not as text); ONE RSS tile, right after SHARE, on a GitHub-hosted list, a list this site hosts, and a third-party list with no guid (where it follows the device-only FAV, its only other tile); it copies exactly the feed URL, says COPIED and wears the RSS mark; no tile and no empty cell for a playlist with no feed URL or a `javascript:` one, and none on an album; no overflow, every tile 24 x 24 or more and the row on one line, also with a value block and a funding link. Needs a built server: `APP_URL=http://127.0.0.1:<port> npm run e2e:playlistrss`. `check:playlistrss` pins the same rule in the source, with no server, inside `npm run check`. |
| `npm run e2e:dbmove` | The move of the community database (docs/ops.md, "Where the database is"), against two Postgres 17 servers it starts itself (`PG_BIN`, `openssl`), with a fake Keychain, Railway CLI and Vercel CLI: every refusal leaves nothing behind, the copy is equal by Postgres' own text (arrays, jsonb, microseconds, NaN, emoji), writes on both sides merge, an error rolls back, alpha failing leaves the other sites alone, the way back, Neon stopped, the copy never changes a password (a refused connection stops it), the tool's schema, backup and password, and no secret or row in any output. |

**A CDP tap on the show page must check its target at the moment of the press** (2026-12-17, `e2e:clipsshow`). The page keeps growing under the episode list (covers, the deferred boosts), so a point measured, then pressed after a short wait, landed on a neighbouring link and navigated away (one run in two). Scroll, wait, measure, test `document.elementFromPoint` against the element, then press (`tap` in `scripts/e2e-clips-show.mjs`).

### The community-playlist e2e scripts

All three need the local Postgres on port 54329 (`bmb-community-pg`, schema from `COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres npm run community:schema`: with the variable unset, that command is for the LIVE database)
and a dev server started with its env on the command line, never in `.env.local`:

    COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres ADMIN_NPUBS=<any npub> \
    NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3123 \
    npm run e2e:server -- dev -p 3123

- **This machine only, enforced (2026-11-22).** Beta sends every playlist it publishes, saves or
  deletes to Podcast Index and Hive, and neither can take it back, so a playlist test runs against a
  local server and the local Postgres, never against beta. Each script that writes playlists reads
  `APP_URL` through `localAppUrl` and `COMMUNITY_DB_URL` through `localDbUrl`
  (`scripts/local-target.mjs`, pinned by `check:community`): a host other than `localhost`,
  `127.0.0.1` or `[::1]` (a DNS name that resolves there too), or a database URL with a `host` or
  `hostaddr` parameter, ends the run with exit 2 before the first request. A new script that writes
  playlists uses the same two helpers.
- **No-database half.** Restart the server without `COMMUNITY_DB_URL` (the switch still on), then run
  `node scripts/e2e-community-ui.mjs --nodb`: the maker and `/playlists` say saving is off, and
  PUBLISH signs and sends nothing. It is how alpha runs until its database is set (docs/ops.md).
- **Switch-off half.** Restart the server without `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on`, then run
  `node scripts/e2e-community-api.mjs --off` and `node scripts/e2e-community-ui.mjs --off`.
- **Network.** The UI script's 12 songs are invented ("Invented shows" above). It still needs the
  internet: it asks the real Podcast Index whether the playlist it published is listed.
- **Write limit.** The server allows 6 writes a minute per address. Each run sends its own random
  `x-real-ip`, so repeated runs never wait.
- **No public relay for events.** No EVENT reaches a public relay (checked by the assertion 'no event of any kind went to a public relay'). Feed reads and profile reads still reach the public network.
- **`e2e:communitynote` needs the 3123 server's feed origin to fit the run.** Only a playlist on
  the PRODUCTION Buddy origin gets Buddy's words (`noteBrandFor`), so the Buddy run needs the
  server restarted with `NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=https://www.boostmebuddy.com`: the store
  then mints addresses there and the server reads them from its own store, never over HTTP (it
  may ask that host for a cover, which answers 404). `--test-origin` needs the localhost origin.
  Each run checks the origin and stops with the command to use.
- **`e2e:communitynote` runs TWO dev servers, and starts the second one itself.** You start the
  3123 server above. The script starts the Buddy deploy as
  `NEXT_PUBLIC_BRAND=buddy SITE_NOSTR_SK=<a key generated per run> next dev -p <free port>`, in a
  COPY of the working tree under `$TMPDIR` (git's tracked and untracked files; never `.env*`,
  `.next` or `node_modules`, which is a link). Two `next dev` in one folder share one `.next` and
  compile two different `NEXT_PUBLIC_BRAND`s into the same files, and a copy with no env file can
  sign with no key but the throwaway one. The script stops the server and deletes the copy on
  every exit, a Ctrl-C included: it installs its SIGINT/SIGTERM handlers before the copy, since
  `cdp.mjs` installs its own only once Chrome starts. The `--test-origin` run starts no Buddy server. **No production signing key is ever used**: the page's requests to Buddy's routes
  go to this script over a CDP binding, and it POSTs them to the local Buddy server (`localhost`
  is not an origin PR 4 allows, so the page cannot ask even a local Buddy itself).
- **`e2e:communitynote` sends no money and no public event, and checks both.** The wallet is a
  stub NIP-47 service on the local relay, and `/api/item-value` answers one keysend stub node.
  Every page WebSocket except the dev server's own is REDIRECTED to the local relay, because
  `publishBoostNoteViaSite` publishes to the hard-coded `DEFAULT_RELAYS`, `BOOST_NOTE_RELAY` and `OWNER_RELAY`. The second guard is
  `--host-resolver-rules`: every `wss://` host named in `lib/`, `components/` or `app/`, and the
  production hosts of both brands, resolve to NOTFOUND, and section 0 proves an unredirected
  socket to each cannot open. It asks from a WORKER: the page's own `WebSocket` is the fence, which
  sends each of them to a relay on this machine, so from the page every one of them "opened".
  **`Network.setBlockedURLs` does NOT block a WebSocket** (measured
  against the local relay), so it is set for HTTP only. The 3123 server's own signing routes are
  refused in the page, because `.env.local` holds the real site key. The script closes Chrome
  with CDP `Browser.close` before `cdp.mjs`'s SIGTERM. An orphan `chrome_crashpad_handler`
  (parent PID 1) still outlived one of two runs that did so, and two of three that did not, so
  look for one with `ps` after any `e2e:*` run.

### Two things about the harness that look like detail and are not

**`local-relay.mjs` live-pushes new events to open subscriptions, and that is not
decoration.** NIP-01 requires it, and without it the fixture only answers what it
held when the REQ arrived — fatal to anything request/response, because the reply
is published *after* the requester subscribed. NIP-46 is entirely that shape, so a
bunker session could not complete one call, and the symptom was a connect that
never resolved.

**`scripts/e2e-favorites.mjs` imports `createRelay` from `local-relay.mjs` — do not
give it its own.** It had one, and the copy had already drifted into replacing a
NEWER event with an older one, in the file whose job is to prove replacement works.

**`e2e:mutes` scenario 5 stands up a real NIP-46 bunker**, because writing
`bmb:signer = 'bunker'` alone signs the app out inside a second. Seed timestamps
must be in the PAST, or the app's own republish is the older event and the relay
rejects it.

**A script that publishes from NODE imports `scripts/no-public-relays.mjs` FIRST,
and proves it with `expectRefusal` before it publishes anything.** The guard
replaces the global `WebSocket` with one that opens to 127.0.0.1 only and ends
the run on any other URL. It has to come before nostr-tools loads, which reads
the global once; imported later it guards nothing and records nothing, which is
what a guard with nothing to block also does — hence the proof. `e2e:mentions`
is the reference. It used to PROBE the public relays and skip the one section it
believed published to them; another section called the same function, and nine
runs on 2026-11-17 put 117 test notes on the public relays under one-time keys,
where nobody can ever delete them (docs/nostr.md, "Test notes a script leaked").
A Chrome-driven script has the page's side of it from `launchChrome`;
`e2e:boostnote` and `e2e:mentionlinks` also start Chrome resolving no host but
this one.

## A long run hits Chrome's 50-entry history cap: a click that pushes needs `userGesture: true`

Chrome keeps 50 session-history entries, and when full it drops the oldest *skippable* entry first: one that added another entry with no user activation. `js('….click()')` (`Runtime.evaluate`) carries none, so late in a long run the list page behind a hand-off vanished from history, and "← back to podcasts" stepped back to `/privacy` (`e2e:layout` §4, measured 2026-12-08: it failed only with §1–3 before it). A click whose test then walks history back goes through `send('Runtime.evaluate', { userGesture: true, … })`, as a tap does. **It came back on 2026-12-10**: a HIG check reused one tab for 14 scripts with `el.click()` and reported "two stacked sheets close a page too far" as an app bug; the wallet modal's second push had pruned the show's entry. So it is a check now: `scripts/cdp.mjs` gives every tab `tap(expr)` (the gesture click) and `historyRoom()`, and `e2e:walletfirst` §8 fails in a tab with no room instead of measuring the cap.

## Two things that the step before leaves for the next one (2026-12-25)

- **A script that walks history or measures a page seeds `SEEN_WHATS_NEW`** (`scripts/cdp.mjs`), after each `localStorage.clear()` too. The What's new note opens 1.5 s after a load, holds the scroll and takes the next Back. `e2e:layout` and `e2e:bunkerstale` did not: "Back loses the place" and "the switch is not pinned" were the note.
- **To reset the storage, leave the app first**: open `/llms.txt`, the same origin with no app code. A page of the app still writes: the settings record of the step before reached the relay 0.5 s after the page started, after the reset on a busy machine (`e2e:favprivate` section 17).

## Two traps in a canned playlist (2026-12-10)

- **A canned row needs an ABSOLUTE `https://` `enclosureUrl`.** With a relative
  `/api/…` path the download plan counts no downloadable track, and DOWNLOAD
  PLAYLIST renders nothing, with no error (`e2e:playlistall` lost a run to it).
- **Wait for the ROW (`ul.divide-y > li`), never for body text.** After a reload
  the mini player restores the last track's title before the list renders, so a
  `body.innerText.includes('Track 2')` wait passes early and the row click finds
  nothing (`e2e:playlistretry`, sections 3 and 4).
- **A list's own pages are `limit=100`, a DOWNLOAD read's are `limit=50`.** Since
  the list loads every page by itself, a script that tests the read holds the
  `limit=100` requests unanswered (`e2e:playlistdl`).

## Every `e2e:*` script drives Chrome through `scripts/cdp.mjs` — never a copy

Eleven scripts each carried their own Chrome-and-CDP boilerplate, and the copies
had drifted in exactly the places that cost something. The harness now owns
those, and a new script imports it rather than pasting a twelfth copy:

- **Always muted.** `e2e-playlist` turned on autoplay without `--mute-audio` and
  played `public/boost.mp3` out loud; an earlier throwaway driver played a live
  stream through the speakers from tabs a previous run had left behind.
- **A browser with no `--mute-audio` — Playwright's WebKit, the one way to drive
  Safari's engine on this Mac — mutes every media element itself, before the
  page's code runs.** On 2026-12-05 a WebKit driver for the live start depth
  played a zap.stream broadcast on the owner's speakers. Give the context an
  init script (`context.addInitScript`) that replaces `HTMLMediaElement`'s
  `muted` and `volume` setters (they can only mute and set 0), mutes in `play()`
  before the real call, and mutes again on `loadstart`/`play`/`playing`/
  `volumechange` in the capture phase; then poll the page and close the browser
  the moment any element plays with `muted` false or `volume` above 0. Check the
  guard on a page of SILENT audio first: set `muted = false` and `volume = 1`,
  play, and read both back. This app uses no Web Audio; a page that does needs
  its `AudioContext` handled too.
- **Port 0, never a fixed port.** `launchChrome` passes
  `--remote-debugging-port=0` and reads the port Chrome bound from
  `<profile>/DevToolsActivePort`. With fixed ports two scripts shared 9224, and a
  leftover Chrome on a fixed port answers `/json/list` for the NEXT run — which
  then drives the wrong browser and kills a process that owns nothing. The
  relays the e2e scripts start are on port 0 for the same reason
  (`createRelay` returns `ready`, a promise of the bound port); `npm run relay`
  keeps 7447 for a human.
- **Always `exit(code)` at the end.** A script holding a relay or a socket open
  does not return on its own, and only a GREEN run hangs, because the failure
  path already exited. `exit` closes every browser first; the `exit`, SIGINT and
  SIGTERM hooks close them on any other way out, and `close()` sweeps `ps` for
  anything still holding the profile before deleting it.
- **No code-sign copy.** On macOS every Chrome start clones the app (1.4 GB in
  `du`) under `$TMPDIR/../X/com.google.Chrome.code_sign_clone/`, and only CDP
  `Browser.close` removes the clone — the SIGTERM and SIGKILL that `close()`
  sends leave it (measured 2026-11-11, when 357 had piled up on the Mac mini).
  `launchChrome` passes `--disable-features=MacAppCodeSignClone`, so no clone is
  made. Chrome keeps only the LAST `--disable-features`, so a script that needs
  another feature off must add it to that list, not pass a second switch in
  `args`.
- **Every bug report is a dry run.** `attach` installs `BUG_REPORT_DRY_RUN` in
  each tab before any page loads: a `window.fetch` wrapper that adds
  `X-Bug-Report-Dry-Run: 1` to `/api/bug-report` and to nothing else, and the
  route answers that with 200 `{ dryRun: true }` after every check, filing
  nothing. `e2e:playbacklog` sends real reports to the real route and assumed
  the server had no `GITHUB_BUG_TOKEN`; one run against a server that had it
  filed public issue #527 under the owner's name. It is not CDP `Fetch`, because
  `Fetch.enable` REPLACES the pattern list and five scripts call it, and not
  `Network.setExtraHTTPHeaders`, because a custom header on every request makes
  each cross-origin feed fetch a CORS preflight. **A script that wraps `fetch`
  for that route must call through to the `fetch` it finds**; `openTab(url)`
  opens blank and navigates after `attach` for the same reason.
- **The mini-player bar is `MINI_BAR`** (`[data-mini-player]`), never a label.
  Five scripts spelled it `[aria-label="Open fullscreen player"]`; #443 took
  that label off the bar with its `role="button"` (docs/ui.md), and all five
  went red together, reading as five unrelated app faults.
- **A press goes to a button with a box (`getClientRects().length > 0`).** A JS
  `el.click()` also fires on a button inside a `hidden` half of the wallet card
  (#806), which no person can press: `e2e:sparkretired` pressed Disconnect on
  the first screen for a week before it opened "Wallet settings" first (#743).

**Two scripts measure memory, and they run on Linux only.** `e2e:dlmemory`
(the app, Chrome) and `e2e:dlprobe` (the two storage paths with no app, Chrome
or WebKit) read each browser process's PSS from `/proc/<pid>/smaps_rollup`
through `scripts/proc-memory.mjs`, and sum a process TREE: Chrome's renderers,
GPU and utility processes, WebKit's `WPEWebProcess` and `WPENetworkProcess`. A
macOS run exits 2. `e2e:dlprobe` is the one script here that drives WebKit
(Playwright through `scripts/playwright-global.mjs`, with the mute script
above); **give it a normal profile, never `browser.newContext()`**, which is a
PRIVATE context, and WebKit there refused a Blob in IndexedDB with "Error
preparing Blob/File data to be stored in object store" — a run read as "parts
cannot work on WebKit" until the context was the cause (2026-12-06).
docs/downloads.md, "What a download costs in memory", has the numbers.
**`e2e:dlmemory` judges its limits at `RATE_MBPS=2`**: from loopback at full
speed Chrome's network service reads ahead of a page that is busy writing parts,
and the rise measures that, not the writer.

**A test of what a download STORED reads it through `scripts/dl-storage.mjs`**
(`storedFiles`, `RESET_DOWNLOADS`), never the Cache API bucket alone: since the
parts writer a new download is in `BmbDownloadPartsDB`, so a bucket-only read
finds nothing, and a reset that skips that database leaves parts to fill the next
case's quota. **A quota set with `Storage.overrideQuotaForOrigin` is set ABOVE
what the origin already uses** (`e2e:storagefull`'s `roomAbove`): a production
build's service worker keeps about 8 MB of its own caches and `npm run dev`
none, so a flat 5 MB passed on dev and refused everything on a build
(2026-12-06). **And only from a figure that is today's**: Chrome releases a
deleted database's or deleted Blob's space seconds late, and a deleted cache's
10 s or more late, so the reset keeps the service worker's caches
(`resetDownloads({ keepServiceWorker: true })`) and the quota and every RETRY
after a DELETE wait for `idbDrained()` first. Without them one run in three gave
a case more room than it meant, or less. **And a quota set within about 30 s of a
write that Chrome LET THROUGH is not in force yet**: Chrome checks an IndexedDB
write against the free-space figure it read then (`SPACE_FIGURE_MS`). Since every
press writes its `partials` row, section 1's refused press is such a write; section
2's quota came 6 s later and all three files were stored (2026-12-06), so that one
call waits it out (`roomAbove(…, { afterWrite: true })`). Not every call: the same
wait before section 3 made its RETRY after a delete refused on PR 3's code too, so
the other cases keep the timing they were written with.

**A download that outlives its page is tested by closing the page under it**
(`e2e:dlrestart`, `e2e:audiopieces` sections 7–10): a `Page.navigate` to the same
page with NO reset is the reopened app, and `scripts/dl-storage.mjs`' `partials`
is the row it comes back from. A browser with no Web Locks is a
`Page.addScriptToEvaluateOnNewDocument` that makes `Navigator.prototype.locks`
`undefined` (remove it after the case); a second tab is `openTab()` with its own
`Fetch` wiring; `/downloads` is reached with `window.next.router.push`, so the
page's downloads and their states stay. **Find a row's download control by a
label that says "download"**: a NEW EPISODES row also has a queue button whose
label names the episode, and the first run of `e2e:dlrestart` matched the title
alone, pressed the queue button, and failed 31 checks that read as a broken
restart (2026-12-06). **And every app page now restarts what an earlier section
left unfinished**: a script that keeps the downloads between sections
(`e2e:newbatch`) finds a file a later case needs absent already stored, so that
case deletes the downloads first from `/manifest.json`, a page of the origin that
runs no app code (`open(…, { freshDownloads: true })`).

`checker()` keeps both assertion shapes the scripts already used —
`equal(label, actual, expected)` and `ok(label, cond, detail)` — so a migrated
assertion keeps its meaning, and every result line starts `ok` or `FAIL`.

**A change to a control's class, label or parent element breaks the scripts that
find it by them, and no `check:*` sees it.** Before such a change, grep `scripts/`
for the old class, the old `aria-label` AND every `parentElement` walk from that
control. The UI review fixes of 2026-12-08 (#864) moved the row BOOST from `.btn-bolt`
to `.btn-bolt-soft` and the player's close into the bar's left cluster: two
scripts were updated, and the gate found five more (`e2e:rsspay`, `e2e:nwcrelay`,
`e2e:communitynote` on the row class; `e2e:npmenu`, `e2e:signoutsaving` on the
bar, found as the close button's `parentElement`).

**Find an episode row's ▶ by `button[data-row-play]` plus the verb, never by the
verb alone.** Since the HIG check of 2026-12-10 its name is `Play <title>`, and the
first rewrite, `li button[aria-label^="Play "]`, also matches `Play stream` (the live
strip) and `Play album` (album results). The
exact word `"Play"` now means the transport (mini bar, fullscreen) only. And a
script that counts sheets skips the open fullscreen player, which is a dialog too:
`[role="dialog"]:not([data-fullscreen-player])`.

## Skip a wait: `page.skip(ms)` in place of `wait(ms)`

Most of the time of a slow `e2e:*` script is `wait(20000)` while the APP's own timers run
out. `launchChrome({ clock: true })` gives every tab a clock the script can move
(`scripts/page-clock.mjs`): `await page.skip(20_000)` fires every page timer of those 20 s,
in order, in about 1 to 2 s. `page.skipUntil(test, ms)` skips until `test` is true and returns
the PAGE's ms that took, for a check such as "the wait ends after about 45 s". Between
skips the clock runs at the real speed, so turning it on changes no other step.

A skip holds while the page loads, a fetch is out (2 s at most), a socket opens or a socket
just spoke, so a local relay that answers in 5 ms still beats the app's 4 s timeout. Every
tick and every try still comes, so a count of requests keeps its meaning (`check:pageclock`).

**Where the app loads a sound file again and again in that time, skip evenly:**
`page.skip(ms, { rate: 10 })`. The media element needs real time to answer, and a plain skip
gives it none: `e2e:signalwait` section 15 failed under one, because the app loaded the file
again and its cached bytes played. At an even 10 times the speed it passes (`quiet`).

**Keep `wait` when the time is not the page's:**

- **The script's process delays something** with a Node `setTimeout`, or measures with its own
  `Date.now()`. Hold the answer with `await page.hold(ms)` instead: that counts on the page's
  clock, so a signer that answers "15 s late" is skipped too, and still comes in its place.
- **Audio or video must sound in that time.** Media runs at the real speed. For the end of a
  song, seek (`a.currentTime = a.duration - 0.3`); do not raise `playbackRate`, which the
  app owns and streaming sats counts with.
- **Two real events race.** The app then sees 0.1 s between a pause and a start as 1 s.
  `e2e:outsidepause` tests limits of 1 to 2 s between such events, so it stays in real time.
- **The server counts the time**, or Chrome does (`SPACE_FIGURE_MS`). Our own rate limit counts per
  address: `e2e:audiopieces` gives each case an `x-real-ip` of its own and waits for no window.
- **The script dates its own events.** After a skip the page is ahead, so an event with
  `created_at` from the script's clock is older than one of the page. Add `page.ahead()`.
- **More than one tab must agree on the time.** A skip moves one tab; the others get the
  new time at their next load. Two devices of one person take `worldTime()`
  (`scripts/two-devices.mjs`): its `wait` and `till` move both together, and its `now` dates
  what the script sends. `e2e:queuesync` and `e2e:sitesettings` do so; `e2e:nowsync` does not,
  because it measures how far a song played. `e2e:claveentries` has two browsers that never compare
  their times, so there only the signer's dates follow the clock that is ahead (`nowSec`).
- **A payment.** The sats sections of `e2e:signalwait` (8 and 13) count in real time. `e2e:boostunpaid`
  skips 55 of the 60 s that the app gives a silent wallet, and only when nothing else is on its way.
- **A signer, a relay or another stand-in answers in between.** It needs real time, so skip with
  `{ rate: 10 }`. A local relay that holds a read (`createRelay({ reqDelay })`) counts on the page's
  clock with `sleep: (ms) => page.hold(ms)`.

**Before a check that something did NOT happen, end the skip with `REST_MS` of real time**
(`scripts/page-clock.mjs`; the `pause` of `e2e:newopen`): a wrong signature or request that is on its way
needs it. Not in a loop that waits for a sign: there it only makes the limit longer.

**A skip over one of the app's own limits checks both sides of it**: still waiting shortly before, ended
after (`e2e:bunkerrestore`: 28 s and 95 s). One look after the limit passes for a timer that ends at once.

A script that moves to `skip` runs before and after, and the two lists of `ok` lines must be
the same. Then plant a real fault in the app: the faster test must still go red.
Run it more than once: a skip also shows races of the TEST that slow sleeps hid. Two in
`e2e:queuesync` (2026-12-26): a tap before the rows were there, and a page left while the app
still read a feed. Wait for the sign, do not put the sleep back.

**A script is faster than a person, and a busy Mac is slower than the script thinks.** What five tests
needed that were red, or red now and then, with no fault in the app (2026-12-27):

- **A page that you crash is gone when `Inspector.targetCrashed` says so** (`Inspector.enable` first).
  After a fixed second the next command went to the page that was going, and no answer ever came
  (`e2e:heldsats`).
- **A menu takes the focus a frame after it is drawn** (`useMenuKeys`). A press on a row of it before
  that opens the sheet first; the focus then goes to the menu behind the sheet, and Escape is lost
  (`e2e:savetoplaylist`). Wait until the focus is in the menu.
- **What was heard while the engine slept is owed too.** Compare sats with `currentTime` before and
  after, not with a number of your own (`e2e:latesplits`).
- **Under a quota that you set, Chrome counts a new file twice.** It reads the usage at the write, when the
  file is on the disk already, unless something asked for the usage before (`e2e:storagefull`: 3 MB with 5 MB
  of room, refused 12 of 12 times, and stored 12 of 12 times on a page that asks). A file that must fit fits twice.
- **Measure what the browser says before you write a check on it.** A late place in a paused `<audio>`:
  Chrome says it when the pause came with the jump (0 to 1 ms), and says 0 when it came 20 ms after. Two
  versions of the check were green on the app that had the fault (`e2e:signalwait` 14).

**NOT CDP virtual time** (`Emulation.setVirtualTimePolicy`): it does not know the relay, the
signer and the audio host in the script's process, which run on the real clock.

**Seed the storage on `/robots.txt`, not on a page of the app.** It has the same origin and runs no
code, so nothing writes over the seed, and the test needs no wait and no second seed.

**Files that a script makes with ffmpeg and that each part of a test needs are made once per run**:
`madeOnce(name, make)` in `scripts/made-once.mjs`. The first part makes them and the others wait for it.

**Where every second must be real, run the cases side by side, not faster.** `e2e:livestart` plays a
live stream, so its cases run in two lanes in ONE Chrome, each in a storage of its own
(`browser.openSpace()`). Each lane collects its lines and prints them at its end; a throw in a lane is
a red check. Cases that share a stream or a page stay in one lane, in order.

**A page load ends at its sign, not after a sleep** (`loaded()` in `e2e:downloads`). The check after
it stays, so a sign that never comes is still red. Keep the sleep where the check is that something
does NOT happen.

## Chad's iPhone is not a stock iPhone: test UI with the accessibility settings on AND off

Chad's iPhone runs Reduce Transparency and Reduce Motion, so what he sees can differ from what
stock users see; test UI in both modes. Reduce Transparency removes iOS's own blurs: the iOS 27
blur over the top of a Home Screen app never showed on his iPhone 17 (iOS 27.2.1), while a user
with stock settings sent a screenshot of it (2026-12-05, `components/top-blur-guard.tsx`). The
first diagnosis blamed our CSS alone, because "Chad never saw it" read as "our page does it". In
CDP, `Emulation.setEmulatedMedia` with `prefers-reduced-transparency` and `prefers-reduced-motion`
(`reduce` and `no-preference`) covers the page's half, as `e2e:topblur` does. It cannot show an
iOS system effect: that needs a phone with the settings off.

## Sound on the simulated iPhone: `npm run ios:start`

**A pass in Chrome, or in WebKit on a computer, proves nothing for the START of sound on an iPhone.** #1169 was green in
both, and every start at a saved place stopped on Chad's phone. So a change to how sound starts, is muted or jumps
(`components/player/mute.ts`, `start-seek.ts`, the source effect of `<Player>`) also runs `npm run ios:start`: the real app in
the WebKit of iOS, in a browser view with no window (`scripts/ios-sim.mjs`), on silent MP3 files. About 5 minutes.

- It needs a Mac with Xcode and an iOS runtime. Another place than the selected Xcode: `DEVELOPER_DIR=<Xcode.app>/Contents/Developer`.
  `xcrun simctl runtime list` shows the runtimes; `xcodebuild -importPlatform <file>` adds one from a download. A runtime takes
  about 8 GB: `xcrun simctl runtime delete <id>` when you finish.
- The server may run on another machine: `ssh -N -L 4010:127.0.0.1:4010 <machine>`, and the app is `http://127.0.0.1:4010` here.
- The script makes its phone, waits until the computer is calm (a new phone is busy with itself for some minutes), and deletes it.
  For more than one run, keep one phone: `simctl create` and `simctl bootstatus <udid> -b`, then `PHONE=<udid>` on each run. The page reaches this machine only, and no test sound is heard.
- `ONLY=unlock` is "Keep my place": the app is behind, another device plays, and the app comes back, also with a dead link to the signer.
- `hide()` of the phone really puts another app in front; the lock screen's ▶ is the page's own `mediaSession` handler.
- **Only a real iPhone shows** a jump that never ends on a source that loaded while paused (#1171): the simulator ends it.

## An Android phone or emulator: `npm run android:advance`, never an `e2e:*` script

`scripts/android-advance.mjs` launches nothing: it attaches to the browser already
running on an adb device (`adb forward tcp:0 localabstract:chrome_devtools_remote`),
which is why it is not an `e2e:*` script and does not use `scripts/cdp.mjs`.

- **`watch`** (the default) is safe on a real phone. It adds its own event log
  (`__advlog`) and prints it live beside the OS's view — screen, Doze state, the
  media session, started audio players, and whether the browser's media service is
  a FOREGROUND service — while the listener does the steps. At the end it prints
  the app's own `bmb:plog:device`.
- **`repro`** queues two episodes, plays to the end, locks the screen, optionally
  forces Doze (`--doze deep`) or sends a lock-screen ⏭ (`--next-at 4`), unlocks and
  reports. **It clears the origin's `localStorage`** — on a phone, the listener's
  queue, settings, signer and wallet connection — so it refuses any serial that
  does not start with `emulator-`.

Nine `repro` runs on the Android 16 emulator (2026-10-30) — Chrome tab, Chrome TWA,
Brave 1.98 TWA; streamed and downloaded; locked 12 s and 7 min; deep Doze;
lock-screen ⏭; delete-after-play — all advanced, so the listener's report of the
next queue item not playing with the screen locked is still open. The traps that
cost those runs time are in the script's header.

## Red in the Linux sandbox, green on the Mac mini (2026-12-10)

The sandbox sweep of `main` (`c08ccad9`, 2026-12-10) left eight scripts red
"with no Podcast Index error". Each one below ran on the Mac mini the same day,
against `next start` with `.env.local` (or the dev server its header names),
and passed. So a red run of one of these in the sandbox is NOT evidence about
the app; rerun it on the Mac before you debug it. The sandbox cause is not
confirmed for any of them.

| Script | Sandbox | Mac mini |
| --- | --- | --- |
| `e2e:gifgrid` | `FAIL a tap on + Add a GIF opens the picker` (touch tap only; click and Enter pass), 3 of 3 runs | 108/108 |
| `e2e:demuplay` | `FAIL A: a mouse hover shows the overlay…` (`shown:false`), 3 of 3 | 63/63 |
| `e2e:opml` | the lookup never finishes, then the 300 s limit | 114/114 |
| `e2e:boosttrack` | `FAIL the playlist rows render` (no PI key there), then a crash; the script now stops with that cause | 94/94 |
| `e2e:playlistzap` | `FAIL the ZAP slot is in the row as soon as SHARE paints`, 3 of 3, also on the community dev server | 126/126 on `NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on next dev` |
| `e2e:livestart` | stopped by a 300 s limit inside its 100 s slow-link step | 50/50; it needs more than 300 s |

Two were NOT sandbox-only, and were fixed: `e2e:keyboard` (the check was
stale: an empty `/favorites` and `/listen` are honestly taller than 844 px)
and `e2e:minibar` (the buffering readout was cut at 640 px on the Mac too).

## A branch "N commits ahead of `main`" is NOT unfinished work

A squash merge changes the patch id, so `git log main..`, `git cherry` and
`git branch -d` all call a merged branch unmerged. Ask `gh pr list --state merged`
instead.

A stale `.claude/worktrees/` entry keeps its branch alive and reads the same way —
check `git worktree list`.

## Review gate screenshots

A review-gate job (vibe-kit skill `review-gate`, step 3) with `UI: yes` needs a
phone and a desktop screenshot of every changed page in `<job>/round-<N>/screens/`
**before** the reviewers run: `reviewer-ui` and `reviewer-ux` open no browser, and a
changed page with no screenshot is a `VERDICT: CHANGES` from both. In order, from the
worktree root:

1. **Pick a free port in 5100–5199** (the Mac; in the Linux sandbox, where `hostname`
   is `sandbox`, 4000–4099): `lsof -nP -iTCP:5123 -sTCP:LISTEN` prints nothing for a
   free one.
2. **Pages that read Podcast Index need the key.** A worktree has no `.env.local`;
   on the Mac, `ln -s ~/Vibe/boostmebitch/.env.local .env.local` (git ignores it).
   The sandbox has no secrets: shoot a page whose `/api/*` the script can do
   without, or answer it at the browser as `e2e:playlistrss` does. Every page is
   shot **signed out, with no wallet** — the "testing against local data" rule
   above holds here too.
3. **Start the dev server** in the background: `npm run e2e:server -- dev -p 5123 -H 127.0.0.1`
   (step 4 refuses a plain `next dev`; no `npm run build` while it runs — the `.next` collision above).
4. **Shoot:** `node scripts/review-screens.mjs --url http://127.0.0.1:5123 --out <job>/round-<N>/screens 'playlists|/playlists|One RSS tile after SHARE'`,
   one `name|path|what changed` per changed page. It saves `<name>-phone.png`
   (390 × 844, scale 3, CDP `Emulation.setDeviceMetricsOverride` with `mobile: true`)
   and `<name>-desktop.png` (1280 × 800), and writes `notes.md` with each URL, what
   changed, `scrollWidth` against `clientWidth`, and every visible control under
   24 × 24. Add `--target '<css>'` to scroll to the changed control and measure it,
   `--light` for the light theme when the change touches colour, and `--seed <file.json>`
   (localStorage entries, `:guest` keys) for a page that is empty without local data. Chrome is the
   muted one from `scripts/cdp.mjs`, closed and deleted on exit.
5. **Read the images and `notes.md` yourself** before the reviewers do: a page that
   was still loading, or an overflow you did not mean, is a fix now, not a round.
6. **Stop what you started:** `kill $(lsof -nP -t -iTCP:5123 -sTCP:LISTEN)` — by port
   and listener only, never `pkill next` (another session's server dies too) — then
   `[ -L .env.local ] && rm .env.local` (only the link you made: in the main checkout
   it is the real file, and its site key cannot be read back from Vercel) and `rm -rf .next`. The `.next` goes because `tsconfig.json`
   includes `.next/types/**`: a `.next` left from an older commit can fail the next
   round's typecheck on a route that no longer exists. A typecheck error that names
   `.next/types/` is that, not your code.

## Where a press lands: `check:landing` and `e2e:links`

A link or button that goes to a page must END on that page — not on `/`, not on
the 404 page, not back where it started. #904 shipped a "See all my clips" that
ended on the page under the player: its `<Link>` closed the clip sheet in the same
press, and the sheet's step back off its history entry discarded the push. The
href was right and every check was green (the account menu's "my boosts" had
shipped the same fault, 117cb8ad). Two pins, one per half:

- **`npm run check:landing`** — part of `npm run check`, so `checks.sh` and the
  review gate run it (under 1 s, no network). It reads the source for two
  causes: a navigation and a close of a `<ModalShell>` or the full player on one
  path through a handler (navigate first, close on arrival: docs/ui.md), and a
  literal target (`href`, `router.push`, `location`; a `${…}` is one segment)
  that no `app/**/page.tsx`, `route.ts` or `public/` file answers. A finding that
  is not a bug goes in its `ALLOWED` or `ALLOWED_TARGETS` list with the reason.
  It cannot see a target built at run time, or a close it cannot name.
- **`npm run e2e:links`** — any cause. It starts at `/`, follows the pages two
  levels deep, and presses every visible same-origin `a[href]` (a real touch on a
  390 × 844 phone; `--desktop` for 1280 × 800), each from a fresh load, then
  waits for the address to stop changing and checks the pathname, the href's
  query and "not the 404 page". It presses links only, never a button (a button
  can pay, publish, delete or sign out), and fails a press that sends anything
  but a GET. It writes nothing, so it can run against alpha or beta:
  `APP_URL=https://alpha.boostmebitch.com npm run e2e:links` (27 presses, about
  2 minutes, on 2026-12-13). Rule 10's test for a change that adds or moves a
  link.

**A control the crawl cannot reach** — it exists only after a flow (a saved
clip, a signed-in menu, the full player) or it is a button — **gets a step in
that flow's own e2e that presses it and reads `location.pathname`**, as
`e2e:npmenu` does for "Downloads" (and `e2e:clips` 6, on `ui-batch`, for "See all
my clips"). A new
control that navigates is not tested until something has pressed it and read
the address.
