# Clips: design (draft, 2026-12-12)

> [!note] Draft. Chad's request of 2026-12-12 (Telegram, by voice). Chad said "fine to just start
> building the clip stuff in Alpha", so this doc is the plan the build follows. Each item under
> "Open decisions" has a default the build uses until Chad answers it.

## What Chad asked for

A listener presses a clip button in the player. A clip sheet opens that starts at the time
playing when it was pressed. The listener sets a start and an end — by playing and tapping, and
with the episode's transcript when it has one — previews, names it and saves it. The clip lives on
BMB for now (Nostr maybe later). Clips show on the episode (a tab, like the chapters and the
transcript), maybe on the show, and can be searched like boosts. **A shared clip link opens a
BMB page that anyone can just listen to, in any browser, and in the app when it is installed**
(Chad, 10:12: "if you share a link out and someone clicks it, it should just go right to a page on
boost me bitch that they can just listen to it"). Clips are on **alpha only** for now.

Prior art Chad named:

- **Podverse mobile** (his screenshots, 2026-12-12). A scissors button in the full player's top
  bar opens "Make Clip": a title field, a Public / link-only choice, two boxes **Start time** and
  **End time**. A tap on a box sets it to the current play position, so you play, stop where it
  starts, tap Start, play on, tap End (Chad: "you don't have to type in the times which is really
  nice"). Each box has a ▶ that previews from there. "Remove end time" clears the end. Under them:
  the scrubber and −10 / −1 / ▶ / +1 / +30, the speed, How To and FAQ.
- **A live-show clipper that lets you edit clips later** ("so bought.Dave" in the dictation).
  It is isobot.dev (Chad, 2026-12-12: "yes it was isobot"): cottongin's IRC bot that saves
  short moments of a live show with a transcript and a direct mp3 link. A "later" item here.

## What the research found

Code was read for behavior only and none is copied (Podverse is AGPL-3.0; its ORM is GPL-3.0).

**Podverse** (v4 repos `podverse-rn`, `podverse-web`, `podverse-orm`; v5 monorepo `podverse/podverse`):

- A clip is a **reference**, not an audio file: episode, `startTime`, optional `endTime`, title,
  owner, visibility (v5: Public / Unlisted / Private). v5 keeps a snapshot of the episode and show
  titles so a clip page still renders after the episode leaves the feed.
- The start defaults to the current position. Start preview plays start → end; End preview plays
  the last 3 s. Validation: start < end, end clamped to the duration.
- No transcript help in the editor.
- Lists: the episode's clips, the show's clips, a global Clips list (recent / top), My Clips.
  Feed `<podcast:soundbite>` rows show as "Official clips".
- Share: `/clip/<id>`. OG title = clip title (or "(Clip) <episode>"), image = episode art, then
  show art. No generated card image.
- Playback loads the whole episode, seeks to the start, pauses at the end; the next Play goes on
  with the episode.
- No clips for live items, music, or episodes not in their index. Their How To warns that dynamic
  ad insertion can shift a clip's times.

**Fountain:** Clip in the player, a wheel with ±1 s and transcript help, preview, title, post;
share as a link or a video/audiogram.

**Standards:**

- `<podcast:soundbite startTime duration>title</podcast:soundbite>` (item level, many allowed,
  15–120 s recommended) is the CREATOR's tag. Nothing in the namespace covers listener clips.
- Nostr has no podcast-clip NIP. NIP-73 gives the ids a clip event would carry
  (`["i","podcast:item:guid:<guid>"]`, `["i","podcast:guid:<guid>"]`). zap.stream uses kind 1313
  for live-stream clips (a cut mp4). NIP-84 highlights (kind 9802) allow non-text media. The open
  NIP-74 PR (transmit.fm) mirrors soundbite as a tag. PC20-Nostr has no clip draft.
- Podcast Index: `GET /recent/soundbites`; no clip-creation endpoint. PI Robot's `make_clip` is a
  reference with a `#t=start,end` media fragment, capped at 5 minutes.

## Goals, non-goals, anti-goals

**Goals (first build):**

1. A clip button in the player's ⋯ menu opens the clip sheet at the current time.
2. Set start and end by tap-to-capture (the Podverse flow), with ±1 s nudges, and by a tap on a
   transcript line when the episode has a transcript. Preview. Title. Save.
3. Clips are stored on BMB's community database.
4. A permanent public clip page, `/clip/<id>`, that plays the clip in any browser with no sign-in,
   with link-preview tags for Nostr clients, Telegram, Mastodon and X.
5. A CLIPS tab on the episode page and in the player's info panel.
6. My clips: edit, delete.
7. A Clips page in the Podcasts tab: new clips by everyone and My clips (Chad, 2026-12-12: "saved
   in the Podcast tab so you can see yours and others that people have made").

**Next (second build):** a Clips lane in the search bar; clips on the show page; a "newest clips"
list; the feed's own `<podcast:soundbite>` rows as "From the show" clips; a generated share card
with the show art.

**Built 2026-12-17 (PR "clips on the show page"):** clips on the show page, the episode rows' ✂ marks, and ▶ on every clip list row (docs/ui.md, "Clips").

**Later:** publish a clip to Nostr (draft: `2026-12-17-clips-nostr-draft.md`); clip a live show and edit the clip when the episode is out.

**Non-goals now:** cut audio or video files, audiograms, clips of music tracks, clips of a live
stream, any change to payments.

**Anti-goals (a failure even if it works):**

- A clip link that needs a sign-in or the app to play.
- A clip that silently plays the wrong part of the audio (an ad shifted the times) with no hint.
- A clip tied to the wrong feed or episode (the container rule below).
- A clip play that moves the listener's saved position in the episode.
- Clips reaching beta or www before Chad says so.

## Approaches

**Where the clip is kept and what it is:**

| | A. Reference on BMB (chosen) | B. Cut audio file on BMB | C. Nostr event only |
|---|---|---|---|
| What is stored | feed GUID, item GUID, enclosure URL, start, end, title, owner | an mp3 cut on the server | a signed event with the same fields |
| Plays where | the BMB clip page and the BMB player | anywhere an mp3 link plays, inline in some clients | only in apps that know the event |
| Cost | one DB row | ffmpeg on the server (Vercel functions are short and small), storage, bandwidth | none |
| Risk | dynamic ads shift the times | BMB hosts other people's audio (takedowns, the family-friendly deploy, the origin that holds the NWC credential); the same reason playlist covers go to Blossom | no search, no list without an indexer; guest users have no key |

**Pick A**: it is what Podverse, Fountain and PI Robot do, it needs no new service, and it maps
one-to-one onto a Nostr event later (C) with NIP-73 ids. Its two costs and how the plan meets them:

- **Ad shifts:** the row keeps the enclosure URL, the duration and the transcript text of the
  range at save time. When the episode's duration now differs by more than 2 s, the clip page and
  the player say "This episode changed since the clip was made; the clip may start in the wrong
  place." (Measured fix-ups by transcript match are a later step.)
- **Inline play:** the clip page's OG tags carry `og:audio` (the enclosure with
  `#t=<start>,<end>`) and a Twitter `player` card that points at `/clip/<id>/embed`, so clients
  that support an inline player get one. Everywhere else the card opens the BMB page.

**Chad chose A (2026-12-12): "The clips are played from the actual episode and not a separate
thing that we host."**

**Where the clip sheet lives:** a full-height sheet over the fullscreen player (`<ModalShell>`)
that drives the ONE `<audio>` element `<Player>` already owns (chosen), or a second audio element
inside the sheet. Two elements would play over each other and fight the lock screen and the media
session; one element keeps the lock screen, the speed and the download source as they are.

## How it looks and works

### 1. The clip button

In the player's ⋯ menu (`secondaryTiles` in `components/fullscreen-player.tsx`), a tile
**✂ CLIP**, after SHARE. From `lg:` it joins the shorter row under BOOST, as the other tiles do.
It renders nothing when the item cannot be clipped (see "What can be clipped").

### 2. The clip sheet (phone)

```
┌──────────────────────────────────────────┐
│ Cancel          Make a clip         Save │  ← top bar; Save = the task verb
├──────────────────────────────────────────┤
│ Episode title · Show                     │
│ ┌──────────────────────────────────────┐ │
│ │ Clip title                           │ │  ← 16px field, one line, ≤ 100 chars
│ └──────────────────────────────────────┘ │
│ [ Public ▾ ]        Anyone can find it   │  ← Public | Link only
│                                          │
│ ┌ START ─────────┐ ┌ END ───────────────┐│
│ │ 12:04      ▶   │ │ 12:58          ▶   ││  ← tap the box = set to now
│ │  −1s     +1s   │ │  −1s     +1s       ││
│ └────────────────┘ └────────────────────┘│
│ Length 0:54                              │
│ ── TRANSCRIPT ─────────────────────────  │  ← only when the episode has one
│ 12:01 so the thing about podping is…     │
│ 12:04 ▌it tells every app at once…  [S]  │  ← tap a line: SET START / SET END
│ 12:09 and that's why the feed…           │
│ …                                        │  ← the only scroller in the sheet
├──────────────────────────────────────────┤
│ ━━━━━━━━[████]━━━━━━━━━━━━━━━━━━━━━━━━━  │  ← scrubber, clip range shaded
│ 12:31                           1:42:10  │
│   −10    −1    ( ▶ )    +1    +30   1×   │
└──────────────────────────────────────────┘
```

- **It opens at the current time.** START = the position when ✂ was pressed (whole seconds);
  END = START + 30 s (Open decision: default length). Playback keeps going; nothing jumps.
- **Tap a box to set it to now**, the Podverse flow Chad likes. The box flashes its new value.
  −1s / +1s nudge it (removed 2026-12-12, Chad: "It takes up too much room"; a box is now the label, the
  time and ▶, and the sheet's −1 / +1 skip, then a tap, fine-tunes). ▶ on START plays START → END and stops; ▶ on END plays the last 3 s and stops.
- **Transcript:** the lines follow playback like the Transcript tab (`TranscriptPanel`). A tap
  on a line selects it and shows two buttons on it, SET START and SET END; SET END uses the
  line's end time. Lines inside the clip are shaded. A search box over the transcript is a second
  step (the `.search` row of Chad's pc20-clips workbench is the model).
- **No transcript:** the transcript block is absent and the boxes and the scrubber do the work.
- **Rules:** END > START; length ≤ 5 minutes (Open decision); END ≤ the duration. A rule that
  fails shows its line under the boxes, and Save opens nothing until it passes (never a disabled
  Save with no reason, the playlist maker's rule).
- **Who saves:** a signed-in Nostr account, or the browser's guest key with the same start choice
  as the playlist maker (`components/community/start-choice.tsx`). Open decision 3.
- **Cancel with changes** asks "Discard this clip?" (Discard / Keep editing), on every close path.
- **After Save:** the sheet shows the result in place: "Clip saved", the link, COPY LINK, SHARE
  (the system share sheet), DONE. It never closes on a timer.

### 3. The clip page `/clip/<id>`

```
┌──────────────────────────────────────────┐
│ [show art]                               │
│ "Clip title"                             │
│ Episode title · Show                     │
│ 12:04 – 12:58 · 0:54 · made by <name>    │
│      [ ▶ PLAY CLIP ]                     │  ← no autoplay
│  ┄┄ transcript of the range ┄┄           │
│  [ PLAY FULL EPISODE ] [ BOOST ] [SHARE] │
└──────────────────────────────────────────┘
```

- Server-rendered metadata: `og:title` = clip title, `og:description` = "Episode – Show",
  `og:image` = episode art, then show art (through `/api/art`), `og:audio`, Twitter `player`
  card. The generated card with the show art comes in the second build (`/api/og/clip.png`).
- **The URL is a permanent public contract**, like `/api/og/boost.png`: `/clip/<id>` with a
  10-character random id. Never renamed, never reused. A deleted clip answers 410 with a plain
  "This clip was deleted" page; a clip whose episode is gone still renders from its snapshot.
- PLAY CLIP plays through the normal player with a clip target (below). PLAY FULL EPISODE opens
  the episode at START.
- Android: the TWA already verifies the origin, so the link opens in the installed app. iOS: the
  page in Safari (the Capacitor app's universal links are a later step).

### 4. Playing a clip

A clip target in the store (`{ clipId, start, end }`) beside `current`. `<Player>` seeks to
start, plays, and pauses at end. A bar over the transport shows "✂ Clip title · 0:54" and KEEP
LISTENING, which drops the target and plays on.

- **The resume position and play history are not written while a clip target is set.** KEEP
  LISTENING starts writing from that moment.
- Streaming sats and BOOST behave as on the episode at that position (a clip is the episode's
  audio; the payee rules do not change). No new money path.

### 5. The CLIPS tab

On the episode page (`components/episode-detail-view.tsx`, after Transcript) and in the player's
`EpisodeInfoPanel`. One row per clip: title, range, length, maker; tap = play the clip; a ⋯ with
COPY LINK, SHARE, and EDIT / DELETE for its owner. Newest first.

- **The tab shows only when the episode has a clip** (the repo's empty-tab rule). The first clip
  starts from ✂ CLIP in the player.
- **My clips:** a row in the account menu opens `/clips/mine` with every clip of this account
  (and of this browser's guest key), with EDIT and DELETE.

### 6. Search (second build)

A **Clips** type in the search bar's content-type selector (`search-bar.tsx`, `select-menu.tsx`):
matches the clip title, the show and episode titles and the transcript snapshot. A `/clips` page
lists the newest public clips. Link-only clips never appear in lists or search.

## Data and routes

**Table `community_clips`** in the community database (`scripts/community-schema.sql`):

| column | |
|---|---|
| `id` | text, 10 random chars, primary key |
| `owner_pubkey` | text: the Nostr account or the guest key |
| `owner_name` | text, the maker's typed name (as the playlist maker) |
| `feed_guid`, `item_guid` | the item's OWN `podcast:guid` and item guid |
| `feed_id`, `item_id` | Podcast Index ids when known (lookups only, never identity) |
| `enclosure_url`, `duration_sec` | at save time, for the ad-shift check |
| `start_sec`, `end_sec` | numeric(10,2) |
| `title` | text, one line, ≤ 100 chars, may be empty ("(Clip) <episode>") |
| `visibility` | `public` or `link` |
| `snapshot` | jsonb: episode title, show title, art URLs, pub date, transcript text of the range |
| `created_at`, `updated_at`, `deleted_at`, `deleted_by` | as `community_playlists` |

Indexes: `(item_guid, created_at desc) where deleted_at is null and visibility = 'public'`,
`(feed_guid, …)`, `(owner_pubkey)`.

**Routes:**

- `POST /api/clips`, `PUT /api/clips/<id>`, `DELETE /api/clips/<id>`: NIP-98 (`verifyNip98`), owner
  only (or an admin npub for DELETE), `rateLimit`, `readCappedRequestJson`, the ban list,
  `validateClipDraft` (pure, `lib/community/clip-rules.ts`, pinned by a new `check:clips`).
- `GET /api/clips?item=<guid>` / `?feed=<guid>` / `?owner=<npub>`: `no-store`, as the playlist list.
- `GET /clip/<id>` (page) and `GET /clip/<id>/embed` (bare player for the Twitter card).
- `/admin`: a Clips tab with DELETE and BAN, reusing `community_bans`.

**Input rules:** the title is plain text, folded to one line (`clean-text.ts`), rendered as text
never HTML, refused with `looksLikeSecretKey` (an nsec in a title is burnt the moment it is
public). The search box gets the same refusal.

## What can be clipped

- An item with its OWN `podcastGuid` and item guid. **A clip never takes the container's ids**
  (CLAUDE.md, "A container feed is not always the parent"): read them through `ownFeedId` and the
  `containerIsParent` guard inside the component.
- Podcasts only. **Not** music tracks (`musicItem`), **not** a live item or an HLS stream, **not**
  an item with no guid. ✂ CLIP renders nothing for these (Podverse hides them too).
- A downloaded episode clips the same way: the times are the episode's.

## Alpha only

Clips must not reach beta or `www`. `alpha` holds the tree of ONE branch (`ui-batch`), and
beta = `main` + `ui-batch`. **Chad chose a switch (2026-12-12: "switch")**:
`NEXT_PUBLIC_CLIPS=on` is set on Vercel for the branch `alpha` only (Preview, gitBranch `alpha`).
The work merges into `ui-batch` through the gate like any UI change and is dormant on beta and
www: with the switch off, ✂ CLIP, the CLIPS tab and My clips render nothing, and every
`/api/clips` route and `/clip/<id>` answer 404 (the `NEXT_PUBLIC_COMMUNITY_PLAYLISTS` pattern).
The rejected way was a `clips` branch that alpha follows: it changes the alpha step every agent
runs, and one agent on the old step drops clips from alpha with no error.

**Storage on alpha:** `COMMUNITY_DB_URL` is not on alpha yet (Chad's To do). It is the ONE real
database, so a clip saved on alpha is real data. Development and tests use the local Postgres
(`npm run relay`, `docs/testing.md`). The new table needs `npm run community:schema` against
Neon, which only Chad can run.

## Open decisions (one at a time to Chad; the build uses the default)

1. ~~Was "so bought.Dave" isobot.dev?~~ Yes (Chad, 2026-12-12).
2. ~~Reference or cut file?~~ Reference, played from the episode (Chad, 2026-12-12).
3. ~~Who may save a clip?~~ Guest ok: a Nostr account or the browser's guest key (Chad, 2026-12-12:
   "Guest ok. Anyone that's on the site can make them.").
4. ~~Do clips show on boostmebuddy.com?~~ Not now; yes when clips reach `main` (Chad, 2026-12-12:
   "Keep this on boost me bitch for now, but the clips will be a boost me, buddy feature when it
   makes it to the main site"). During alpha the switch is set only on the `boostmebitch` project,
   so Buddy has none. **When clips go to `main`, set `NEXT_PUBLIC_CLIPS=on` on BOTH Vercel projects**
   (`boostmebitch` and `boostmebuddy`), and check the Buddy words then: clip titles are user-written
   text on the family site, so decide with Chad whether Buddy needs a word filter or its own list.
5. Longest clip — default 5 minutes; default length when the sheet opens — 30 s.
6. ~~Visibility choices — default Public and Link only (no Private).~~ Public only (Chad, 2026-12-12:
   "remove the selector from public / link only. Just remove that whole thing. Any clip that's made
   is saved to the site"). The sheet has no choice, and the server stores every clip as public.

## Builder notes

- Read first: `docs/ui.md` (player, `<ModalShell>`, tabs), `docs/feeds.md` (community playlists,
  the guest key), `docs/security.md` (NIP-98, capped bodies, the nsec refusal),
  `docs/storage.md` for any `bmb:*` key, `docs/testing.md` (local Postgres).
- Tests: `check:clips` for the pure rules; an `e2e:clips` on a dev server with the local Postgres:
  open the player, ✂ CLIP, set start/end by tap and by transcript, save, open `/clip/<id>` signed
  out, play, it stops at END, the resume position did not move. Phone layout with CDP device
  emulation; 44×44 targets (apple-hig).
