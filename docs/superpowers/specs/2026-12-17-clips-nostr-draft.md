# Clip notes on Nostr — draft

`draft` — 2026-12-17, plan only. No code, no event sent. Chad decides the open questions.

## Goal

A listener clip made in BMB goes out as a Nostr event that names the episode with NIP-73 ids,
carries the start and the end, and links back to `/clip/<id>`. OnlyBoosts and other apps can then
find clips by show or episode and show them, the way they show boost notes now.

## What exists now

**BMB boost note** (`lib/nostr/boost-notes.ts`, kind 1):
- `noteITag` (:192-194) writes `["i", id, hint]`, or `["i", id]` when the hint is over 512 chars.
  An id over 512 chars drops the tag (never cut short).
- Feed first (:655-663): `["i","podcast:guid:<feedGuid>","https://boostmebitch.com/?podcast=<feedGuid>"]`, then `["k","podcast:guid"]`.
- Item next (:664-668): `["i","podcast:item:guid:<itemGuid>","<episode page URL>"]`, then `["k","podcast:item:guid"]`.
- One `r` (:713): the BMB deep link. `client` from `clientTag()` (:768, `lib/brand.ts:308`), so
  `BoostMeBitch` or `BoostMeBuddy` per deploy. `["t","boostagram"]`, `["t","value4value"]` (:769-770), `amount`.
- Layout = PC20-Nostr `pc20-boost-notes.md` rules 13-16: one id per `i` tag, the URL hint at
  position 2, the item's own feed first. This is NOT the kind 10333 / 3369 layout, which puts the
  item guid at position 2 of the feed's tag.

**BMB readers** (`lib/nostr/discover.ts`): `{kinds:[1], '#i':[podcast:guid:…, podcast:item:guid:…]}`
(:340-345), `{kinds:[1], '#i':['podcast:item:guid:<guid>']}` (:369-372), and the global
`{kinds:[1], '#k':['podcast:guid','podcast:item:guid']}` (:473-476). So a kind 1 clip note also
shows in BMB's own episode notes. That is probably wanted; it can be filtered by `t=clip`.

**OnlyBoosts** (ChadFarrow/onlyboosts, `origin/main` a97d9609): the browser sends no REQ for
boosts. A Python collector does, and writes D1 and static JSON.
- `bots/global-boost-scan/scan.py:85-91`: `{"kinds":[1],"#k":["podcast:guid","podcast:item:guid"]}`,
  plus `{"kinds":[1],"#i":["podcast:guid:<g>",…]}` per known show and `{"kinds":[1],"authors":[…]}`.
- `classify.py:161-171`: reads `i` tags; the LAST `podcast:guid` and `podcast:item:guid` win.
- `classify.py:34, :217`: drops a note with no payment evidence (`t` in boostagram / value4value /
  boost, an `amount`, or a quoted kind 9735). So a kind 1 clip note is fetched today and dropped.
  Good: it is not miscounted as a boost. A clip note MUST NOT carry those tags.

**The clip row** (`lib/community/clip-rules.ts`): feedGuid, itemGuid, enclosureUrl, startSec,
endSec (1-300 s long, stored `numeric(10,2)`), title (required since #949), visibility
`public | link`, ownerPubkey (a Nostr account or the browser guest key), id = 10 chars `[0-9a-z]`.
The owner can edit start, end, title and visibility (`ClipPatch`). A delete keeps the row.

## Event kind: three options

1. **kind 1 note with clip tags.** Pro: every client shows it, with a link card of `/clip/<id>`;
   OnlyBoosts' scan already fetches it. Con: it cannot follow an edit (only delete with NIP-09 and post again).
2. **New addressable kind (3xxxx, `d` = clip id).** Pro: an edit replaces it, so the times stay
   true. Con: no client renders it; it needs an `alt`, a new collector filter, and a kind number
   that is free (placeholder; the kind registry was not checked).
3. **NIP-84 highlight (kind 9802).** Pro: an existing NIP for "a piece of a source", `r` = source.
   Con: clients draw it as quoted text; a clip of audio with a time range is not what they expect.

**Pick: option 1, kind 1.** Chad asked for "a link back to the site that made the clip", as
boost notes do. The page `/clip/<id>` is the source of truth, so a later edit shows there. The
tags keep the times of the moment of posting. Option 2 can come later, beside it, if apps want to play clips from tags.

## Tags

- `["i","podcast:guid:<feedGuid>","https://boostmebitch.com/?podcast=<feedGuid>"]` — the item's own feed, first.
- `["i","podcast:item:guid:<itemGuid>","<episode page URL>"]` — one pair only (OnlyBoosts takes the last).
- `["k","podcast:guid"]`, `["k","podcast:item:guid"]`.
- `["t","clip"]` — find all clips with `{"kinds":[1],"#t":["clip"]}`. Never `boostagram`, `value4value` or `amount`.
- `["start","754"]`, `["end","812"]` — seconds into the episode, decimal string (`"754.5"` is valid), end > start, at most 300 s apart.
  Plain tags, never a `#t=` fragment inside the `i` value: it breaks every exact `#i` match.
- `["r","https://boostmebitch.com/clip/<id>"]` — from `BRAND.origin`, never an alpha URL in a signed event.
- `["title","<clip title>"]` — folded to one line, max 100 chars (`CLIP_TITLE_MAX`).
- `["client","BoostMeBitch"]` — from `clientTag()`, per brand, never a literal.
- `["alt","Podcast clip: <title>, 12:34-13:32 of <episode>, <show>"]` — NIP-31.
- `["p","<show npub hex>"]` — MAY, from `<podcast:txt purpose="nostr">`, as boost notes do.

Rules: only a `public` clip that is not banned goes out. An item guid over 512 chars: no event
(a clip with no item is useless). Content prints the link with `https://`, so clients draw a card.

## Example event (placeholders, unsigned)

```json
{
  "kind": 1,
  "pubkey": "<64-hex maker pubkey>",
  "created_at": 1766000000,
  "content": "✂️ Clip ✂️\n\nThe part about clips\n\n12:34-13:32 of Episode 146 from Chad and Reed's Podcast via BoostMeBitch\n\nhttps://boostmebitch.com/clip/a1b2c3d4e5",
  "tags": [
    ["i", "podcast:guid:<feedGuid>", "https://boostmebitch.com/?podcast=<feedGuid>"],
    ["k", "podcast:guid"],
    ["i", "podcast:item:guid:<itemGuid>", "https://boostmebitch.com/?podcast=<feedGuid>&episode=<itemGuid>"],
    ["k", "podcast:item:guid"],
    ["t", "clip"],
    ["start", "754"],
    ["end", "812"],
    ["title", "The part about clips"],
    ["r", "https://boostmebitch.com/clip/a1b2c3d4e5"],
    ["client", "BoostMeBitch"],
    ["alt", "Podcast clip: The part about clips, 12:34-13:32 of Episode 146, Chad and Reed's Podcast"]
  ]
}
```

## What OnlyBoosts would read

- REQ: its `#k` shape already returns clip notes. Add `{"kinds":[1],"#t":["clip"]}` to
  `boost_filters()` for clips that carry no `k`.
- Classifier: a new branch in `classify.py`, before the payment check: `t=clip` with an item
  guid and valid `start`/`end` becomes a clip row, not a boost. Then a column or table in D1 and the data API.
- Render: the clip title, the time range, the maker (signer's profile), the episode and show (its
  own index, by guid), a "Play" link to the `r` URL, and the `client` label. A "Clips" section on
  `/episode/<item-guid>` and `/show/<guid>`.

## Open questions for Chad

1. **Kind.** (a) kind 1 only (pick above). (b) An addressable kind only. (c) Both: addressable for data, kind 1 to share.
2. **Guest clips** (the guest key never signs a Nostr event, `lib/community/guest-key.ts:9-12`).
   (a) Not posted; sign in to post. (b) The site key signs, as for an anonymous boost note — this
   needs a change to `lib/site-sign-template.ts`, which signs only kind 1 boost notes
   (:142, :199), so it is a security-area change. (c) Change the guest-key rule (not advised).
3. **When it posts.** (a) A POST TO NOSTR button on each clip. (b) A switch in the clip sheet, on by default. (c) Every public clip, automatically.
4. **Time tags.** (a) `["start","754"]` `["end","812"]`. (b) One tag, `["clip","754","812"]`.
   (c) Start and duration, as `<podcast:soundbite>` (`["soundbite","754","58"]`).

## Process

The format is a wire format other apps read, so it is a PR at PC20-Nostr first, as value-playback
and boost notes were: `pc20-clip-notes.md` (rules, a `draft` line), the reasons in
`notes/pc20-clip-notes-rationale.md`, prose vectors. BMB code comes after Chad approves the wording,
then a PR to OnlyBoosts. Clips are on alpha only: `main` has no `app/clip/`, so
`boostmebitch.com/clip/<id>` does not answer yet. Clips must reach `main` before BMB posts a link to it.
