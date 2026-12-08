#!/usr/bin/env node --experimental-strip-types --no-warnings
/**
 * Pins `episodeLinkInNote` (lib/util.ts) — which URL in a Nostr note's body is
 * the one that names the episode the note is tagged with.
 *
 * One function, two consequences, and they fail in opposite directions:
 *
 *   over-match  — a card unfurls under a note describing episode X while its
 *                 only outbound control goes somewhere else entirely. The card
 *                 carries PLAY, a favorite heart and BOOST, so "somewhere else"
 *                 is a link sitting inside a cluster of controls that spend
 *                 money on the thing the card NAMES. The two disagreeing is
 *                 invisible from the screen: both halves render perfectly.
 *   under-match — the note keeps a raw magenta URL and no card. Cosmetic, and
 *                 it is the safe direction, which is why the fallback tier below
 *                 refuses ambiguity rather than guessing at it.
 *
 * It also decides which URL is DELETED from the note body before render, so a
 * wrong answer here removes a link the author wrote and the card does not
 * replace.
 *
 * ── Why the vectors look like this ──────────────────────────────────────────
 *
 * Every tag array below is lifted verbatim from a real kind:1 pulled off
 * relay.damus.io / nos.lol / relay.fountain.fm on 2026-08-29 — 604 notes
 * matching the app's own global-feed filter (`#k: podcast:guid,
 * podcast:item:guid`). Building them from the parsed `DiscoveredNote` shape
 * instead would have been worthless: that shape drops the third slot of each
 * `i` tag, which is the entire input this function reads.
 *
 * What that sample actually contained, and why each number shaped a rule:
 *
 *   604  notes total
 *   353  carry at least one `i` tag URL hint
 *   291  carry a hint that also appears in the note's own body   → tier one
 *   370  carry a fountain.fm page URL in the body
 *    79  carry a fountain.fm page URL that NO hint matches       → tier two
 *
 * The 62-note gap between 353 and 291 is the thing that would not have been
 * invented: a hint is very often the RSS FEED URL rather than a web page —
 * `https://ableandthewolf.com/static/media/feed.xml`,
 * `https://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU`,
 * `https://serve.podhome.fm/rss/<uuid>`. Those are correct NIP-73 and useless
 * as a link: unfurling one puts a card over a raw XML document. Requiring the
 * hint to appear in the BODY excludes them for free, because a note that links
 * its own feed XML in its text is not a thing that happens.
 *
 * `feeds.fountain.fm` is the vector that decides the shape of the host test.
 * It is a fountain.fm SUBDOMAIN serving feed XML, so every loose spelling of
 * "is this a Fountain link" accepts it: `content.includes('fountain.fm')`,
 * `hostname.endsWith('fountain.fm')`, and `/fountain\.fm/.test(url)` all say
 * yes. That is why the real implementation holds an explicit host SET, and why
 * naive() at the foot of this file is written as the suffix test — the most
 * plausible wrong version, not a strawman. The same test is what lets
 * `fountain.fm.example.com` put a card of an attacker's choosing under
 * somebody else's note.
 *
 * Music is not an edge case here. Fountain spells episode and show as `track`
 * and `album` for a music feed, and this app's feed is full of them, so the
 * path allowlist carries both. `artist` is excluded on purpose: it is the
 * `podcast:publisher:guid:` target, which is neither the item nor its show, and
 * a note tagging all three (a real shape, below) must not resolve to it.
 */
import { episodeLinkInNote, landingLinksInNote, noteOwnItemGuid, notePageLine, noteSiteLine, withoutSiteDomainLine } from '../lib/util.ts';
import { BRANDS } from '../lib/brand.ts';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;

/** Every recorded call, replayed against the wrong implementation below. */
const vectors = [];

function compare(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
}

/** Record a call AND assert it. `alsoNaive` marks a must-still-work input. */
function check(label, tags, body, expected, { alsoNaive = false } = {}) {
  compare(label, episodeLinkInNote(tags, body), expected);
  vectors.push({ label, kind: 'episodeLink', args: [tags, body], alsoNaive });
}

/**
 * The same, for `landingLinksInNote`. A SECOND `kind` rather than a second
 * script, because both functions answer "which of this note's URLs is the card
 * already restating" and both feed `removeUrl` — split across two files they
 * drift, and the replay at the foot of this one walks every recorded call
 * whatever its kind, so a vector still cannot be added without being proved.
 */
function checkLanding(label, tags, body, expected, { alsoNaive = false } = {}) {
  compare(label, landingLinksInNote(tags, body), expected);
  vectors.push({ label, kind: 'landing', args: [tags, body], alsoNaive });
}

/**
 * The same, for `withoutSiteDomainLine`: the body our card prints for a boost
 * note we published, without the line naming our site by its host.
 */
function checkSiteLine(label, body, expected, { alsoNaive = false } = {}) {
  compare(label, withoutSiteDomainLine(body, OUR_DOMAINS), expected);
  vectors.push({ label, kind: 'siteLine', args: [body, OUR_DOMAINS], alsoNaive });
}
/**
 * The same, for `noteSiteLine`: the body's one link line, which the builder
 * writes and `withoutSiteDomainLine` takes back off on our own card. One kind
 * in one file, so the line one function writes is the line the other removes.
 */
function checkNoteLine(label, origin, playlistGuid, expected, { alsoNaive = false } = {}) {
  compare(label, noteSiteLine(origin, playlistGuid), expected);
  vectors.push({ label, kind: 'noteLine', args: [origin, playlistGuid], alsoNaive });
}
/**
 * The same, for `notePageLine`: the link line of a note NOT heard on a
 * playlist, since 2026-12-01 — the track's page with no scheme.
 */
function checkPageLine(label, origin, show, itemGuid, expected, { alsoNaive = false } = {}) {
  compare(label, notePageLine(origin, show, itemGuid), expected);
  vectors.push({ label, kind: 'pageLine', args: [origin, show, itemGuid], alsoNaive });
}
// As components/nostr-note-card.tsx builds it: each brand's origin host and
// its bare domain.
const OUR_DOMAINS = Object.values(BRANDS).flatMap((b) => [new URL(b.origin).host, b.domain]);

function section(name) {
  console.log(`\n${name}`);
}

// ---------------------------------------------------------------------------
// `noteOwnItemGuid` — the one item a note is about. Its failure is quieter than
// the link's: a note that names an episode loses its record, so its card offers
// no heart and no queue, with nothing on screen saying why.
function checkOwnItem(label, guids, tags, expected, { alsoNaive = false } = {}) {
  compare(label, noteOwnItemGuid(guids, tags), expected);
  vectors.push({ label, kind: 'ownItem', args: [guids, tags], alsoNaive });
}

section('noteOwnItemGuid — a track boost is one episode and its track');
{
  // Verbatim from kind:1 80179e8b… on relay.damus.io, 2026-11-05: a BoostMeBuddy
  // boost pressed inside a <podcast:valueTimeSplit> window. The show and the
  // episode come first, then the track's album and the track.
  const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a';
  const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b';
  const ALBUM = '6725424d-08a9-5fc2-a352-b8b2dd09a323';
  const TRACK = '08d15078-94b7-4fdd-b141-91ec4aef8db2';
  const site = 'https://www.boostmebuddy.com/';
  const trackBoost = [
    ['i', `podcast:guid:${SHOW}`, `${site}?podcast=${SHOW}`],
    ['k', 'podcast:guid'],
    ['i', `podcast:item:guid:${ITEM}`, `${site}?podcast=${SHOW}&episode=${ITEM}`],
    ['k', 'podcast:item:guid'],
    ['i', `podcast:guid:${ALBUM}`, `${site}?podcast=${ALBUM}`],
    ['i', `podcast:item:guid:${TRACK}`, `${site}?podcast=${ALBUM}&episode=${TRACK}`],
  ];
  checkOwnItem('a track boost names its episode, never the track', [ITEM, TRACK], trackBoost, ITEM);

  const one = [['i', `podcast:guid:${SHOW}`], ['i', `podcast:item:guid:${ITEM}`]];
  checkOwnItem('one item is that item', [ITEM], one, ITEM, { alsoNaive: true });
  checkOwnItem('no item is no answer', [], [['i', `podcast:guid:${SHOW}`]], null, { alsoNaive: true });
  checkOwnItem(
    'two items on ONE show are two tracks of an album, not one episode',
    [ITEM, TRACK],
    [['i', `podcast:guid:${SHOW}`], ['i', `podcast:item:guid:${ITEM}`], ['i', `podcast:item:guid:${TRACK}`]],
    null,
    { alsoNaive: true },
  );
  // Verbatim shape from MSP 2.0 on 2026-10-31. The one show is the track's ALBUM,
  // and the episode's own show is not tagged, so item one and that show are no pair.
  checkOwnItem(
    "another app's [episode, album, track] is no pair",
    ['homegrownhits-156', '56b31dbd-2943-4d8e-829f-0d900eb1b87f'],
    [
      ['i', 'podcast:item:guid:homegrownhits-156'],
      ['i', 'podcast:guid:e1b9c210-eec2-493a-b1ca-5615d55266e3'],
      ['i', 'podcast:item:guid:56b31dbd-2943-4d8e-829f-0d900eb1b87f'],
    ],
    null,
    { alsoNaive: true },
  );
  checkOwnItem(
    'a publisher guid is not a second show',
    [ITEM, TRACK],
    [
      ['i', `podcast:guid:${SHOW}`],
      ['i', `podcast:item:guid:${ITEM}`],
      ['i', `podcast:item:guid:${TRACK}`],
      ['i', `podcast:publisher:guid:${ALBUM}`],
    ],
    null,
    { alsoNaive: true },
  );
  checkOwnItem(
    'three items on three shows are about no one episode',
    [ITEM, TRACK, 'x'],
    [['i', `podcast:guid:${SHOW}`], ['i', `podcast:guid:${ALBUM}`], ['i', 'podcast:guid:z']],
    null,
    { alsoNaive: true },
  );
  checkOwnItem('a note cached with no tags keeps the old answer', [ITEM, TRACK], undefined, null, { alsoNaive: true });
}

// ---------------------------------------------------------------------------
section('tier one — the note names its own link (NIP-73 i-tag hint)');
// ---------------------------------------------------------------------------

// Verbatim: the note in the report that started this work. rev.hodl on MMO #233.
const MMO_TAGS = [
  ['k', 'podcast:item:guid'],
  ['i', 'podcast:item:guid:5a551d85-c109-587c-bd1e-1ca7d4f95909', 'https://fountain.fm/episode/uyCpkvctFMptzgFD59C3'],
  ['k', 'podcast:guid'],
  ['i', 'podcast:guid:31740861-81e8-5dda-8801-a2abb2634271', 'https://fountain.fm/show/5jyQ8aZgLKyz2l3QBBb6'],
];
check(
  'item hint present in the body wins',
  MMO_TAGS,
  'A few years ago there were all these stories of "hackers" holding businesses ransom.\n\nhttps://fountain.fm/episode/uyCpkvctFMptzgFD59C3',
  'https://fountain.fm/episode/uyCpkvctFMptzgFD59C3',
  { alsoNaive: true },
);

// The item hint is preferred over the show hint even when BOTH are in the body.
// The card describes the episode, so the episode's page is the honest target.
//
// The SHOW tag is deliberately first in this array. Preferring the item has to
// be a real preference and not an accident of the order a client happened to
// write its tags in — which is exactly what a walk-the-tags-in-order
// implementation gives you, and what naive() does below. Fountain writes the
// item first, so a vector using its ordering would pass either way and prove
// nothing.
check(
  'item hint beats show hint regardless of tag order',
  [
    ['i', 'podcast:guid:31740861-81e8-5dda-8801-a2abb2634271', 'https://fountain.fm/show/5jyQ8aZgLKyz2l3QBBb6'],
    ['i', 'podcast:item:guid:5a551d85-c109-587c-bd1e-1ca7d4f95909', 'https://fountain.fm/episode/uyCpkvctFMptzgFD59C3'],
  ],
  'both\nhttps://fountain.fm/show/5jyQ8aZgLKyz2l3QBBb6\nhttps://fountain.fm/episode/uyCpkvctFMptzgFD59C3',
  'https://fountain.fm/episode/uyCpkvctFMptzgFD59C3',
);

// Verbatim music note: Fountain writes /track/ and /album/, plus an /artist/
// page under podcast:publisher:guid: — which must never be the answer.
const MUSIC_TAGS = [
  ['i', 'podcast:item:guid:aa047faf-4872-42a7-93cc-4e9b9712a25c', 'https://fountain.fm/track/3nQSt6pDku7j6oqhEIlV'],
  ['i', 'podcast:guid:33d1729a-d124-5880-8f99-5ac4df73de73', 'https://fountain.fm/album/mFVQFD0HEislfOMNUHRW'],
  ['i', 'podcast:publisher:guid:64569161-a8f7-52e5-8aae-9e0385043149', 'https://fountain.fm/artist/o4G8mlecYblN9FSIxaiI'],
];
check(
  'music note resolves to the track, not the album or the artist',
  MUSIC_TAGS,
  'Song still in my mind\n\nhttps://fountain.fm/track/3nQSt6pDku7j6oqhEIlV',
  'https://fountain.fm/track/3nQSt6pDku7j6oqhEIlV',
  { alsoNaive: true },
);

// A publisher hint is the ONLY hint in the body. It still must not answer: an
// artist page is not the item the card describes, and podcast:publisher:guid:
// does not start with podcast:guid: — which is the whole reason that prefix
// test is written against the full string rather than a `includes('guid')`.
check(
  'a publisher hint alone in the body is not an answer',
  MUSIC_TAGS,
  'go follow them\n\nhttps://fountain.fm/artist/o4G8mlecYblN9FSIxaiI',
  null,
);

// Verbatim: show hint in the body, no item hint in the body.
check(
  'show hint answers when no item hint is in the body',
  [
    ['i', 'podcast:guid:10c64709-5e01-5ff6-acfe-a1311d677b3a', 'https://fountain.fm/album/tadRkHTTH1ct9i5NzApT'],
    ['i', 'podcast:publisher:guid:64569161-a8f7-52e5-8aae-9e0385043149', 'https://fountain.fm/artist/o4G8mlecYblN9FSIxaiI'],
  ],
  'https://fountain.fm/album/tadRkHTTH1ct9i5NzApT',
  'https://fountain.fm/album/tadRkHTTH1ct9i5NzApT',
  { alsoNaive: true },
);

// The hint and the body are two independently-typed copies of one link, so a
// raw `===` between them misses real matches. A host written with capitals is
// the everyday version of that — the URL is the same URL to every browser and
// every relay, and only string equality disagrees.
//
// TWO candidates in the body, so the app-page fallback cannot answer this by a
// different route: it refuses an ambiguous body outright. Only the normalized
// hint match can pick the second one, and naive() takes the first.
//
// This vector used to run on a non-Fountain host, chosen so the fallback would
// not mask it. That premise is gone: a hint on a host outside the allowlist is
// no longer an answer at all, because the note supplies both sides of the hint
// test. See the attack vector below.
check(
  'hint and body differ only by host case',
  [['i', 'podcast:item:guid:x', 'https://Fountain.FM/episode/BBBBBB']],
  'two of them: https://fountain.fm/episode/AAAAAA and https://fountain.fm/episode/BBBBBB',
  'https://fountain.fm/episode/BBBBBB',
);

// ── The reason every tier ends at the host allowlist ───────────────────────
// The `i` tag and the body are written by the same author, so a hostile one
// satisfies "the note pointed at this" by writing both halves. Without the
// allowlist this note unfurls a card under the REAL show's artwork and title,
// with PLAY / ♡ / BOOST beside a link of the author's choosing — and
// `removeUrl` deletes the raw URL from the body, so what a reader would have
// seen as a full magenta link becomes a small `host ↗` chip.
//
// NOT `alsoNaive`, and the reason it used to be was WRONG ABOUT `naive()`.
//
// The old note read: "naive() refuses it for the wrong reason: it can only ever
// return a URL containing 'fountain.fm', so it never had to make this choice."
// That describes only naive()'s LAST line. Its first branch walks the `i` tags
// and returns `t[2]` whenever that exact string appears in the body — and this
// note, being hostile, writes both halves. So naive() does not refuse this at
// all: it hands back `https://evil.example/phish`, which is the attacker's URL
// under the real show's artwork, exactly what the paragraph above describes.
//
// This is the most discriminating vector in the file and it was asserted against
// nothing. Found by making the shared replay test `differs` for an exempt vector
// (`scripts/replay-vectors.mjs`).
check(
  'a hint the note itself supplies is not a licence to link anywhere',
  [
    ['i', 'podcast:item:guid:baa182e9-d088-4cc1-a3f7-e4af48ff112a', 'https://evil.example/phish'],
    ['i', 'podcast:guid:acddbb03-064b-5098-87ca-9b146beb12e8', 'https://evil.example/phish'],
  ],
  'new episode out now https://evil.example/phish',
  null,
);

// The returned token is the BODY's spelling, because the caller deletes exactly
// this substring from the text. A closing bracket with nothing opening it
// inside the URL is sentence punctuation — `trimUrlTail`'s rule, which a
// `[.,;:!?]+$` strip does not have.
check(
  'an unbalanced closing bracket is punctuation, not part of the URL',
  MMO_TAGS,
  '(go listen to https://fountain.fm/episode/uyCpkvctFMptzgFD59C3)',
  'https://fountain.fm/episode/uyCpkvctFMptzgFD59C3',
);

// ---------------------------------------------------------------------------
section('a hint that is a FEED URL is not a link — the 62-note gap');
// ---------------------------------------------------------------------------

// Verbatim: every hint is the same feed XML, none of them in the body. The body
// links podcastindex.org, which is not a page this unfurls.
check(
  'feed XML hints, none in the body → nothing to unfurl',
  [
    ['i', 'podcast:item:guid:34162516757', 'https://ableandthewolf.com/static/media/feed.xml'],
    ['i', 'podcast:guid:4630863', 'https://ableandthewolf.com/static/media/feed.xml'],
    ['i', 'podcast:guid:acddbb03-064b-5098-87ca-9b146beb12e8', 'https://ableandthewolf.com/static/media/feed.xml'],
    ['i', 'podcast:item:guid:baa182e9-d088-4cc1-a3f7-e4af48ff112a', 'https://ableandthewolf.com/static/media/feed.xml'],
  ],
  '⚡ 100 sats\n📱 via BoostMeBitch\n\nhttps://podcastindex.org/podcast/4630863',
  null,
  { alsoNaive: true },
);

// Verbatim, and the single most important vector in this file. Every loose
// spelling of the host test accepts `feeds.fountain.fm`, which serves RSS.
check(
  'feeds.fountain.fm is a FEED host, not an app page',
  [
    ['i', 'podcast:item:guid:59551210068', 'https://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU'],
    ['i', 'podcast:guid:7683299', 'https://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU'],
  ],
  'HELIPAD!!!!!\n\n⚡ 333 sats\n📱 via BoostMeBitch\n\nhttps://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU',
  // NULL, and this vector used to assert the URL. The hint is in the body, so
  // tier one matched it and the function returned a raw RSS document as the
  // card's only outbound control — while docs/nostr.md says unfurling one
  // "puts a card over a raw XML document" and must not happen. Body membership
  // was carrying the whole feed-URL exclusion on the reasoning that a note
  // linking its own feed XML does not occur; this note, captured verbatim off
  // the relays, is that note. The host allowlist now excludes it by
  // construction rather than by luck.
  //
  // NOT `alsoNaive`, for the same reason as the phishing vector above: naive()'s
  // tag branch finds this URL in the body and returns it, so it hands back a raw
  // RSS document as the card's only outbound control. "The single most important
  // vector in this file" was exempt, and therefore compared against nothing.
  null,
);

check(
  'feeds.fountain.fm with NO hint naming it is not unfurled',
  [['i', 'podcast:item:guid:59551210068']],
  'HELIPAD!!!!!\n\nhttps://feeds.fountain.fm/uv4pyDVtNAiiCCx5emOU',
  null,
);

// ---------------------------------------------------------------------------
section('tier two — a recognised app page, when no hint matched (79 of 604)');
// ---------------------------------------------------------------------------

// Verbatim tag shape: hints omitted entirely, which is what 251 of the 604
// notes did. The body still carries a real Fountain page.
check(
  'no hints at all, one fountain page in the body',
  [
    ['i', 'podcast:guid:56fbb1aa-da79-5e4b-bebc-3b934ab8914c'],
    ['i', 'podcast:item:guid:ff4a13aa-ab1a-48a5-a467-6a7332402eae'],
  ],
  '💬 Great episode\n\nhttps://fountain.fm/episode/0bstRozFMaUnNjH975K4',
  'https://fountain.fm/episode/0bstRozFMaUnNjH975K4',
  { alsoNaive: true },
);

check(
  'play.fountain.fm serves the same ids under /app/',
  [['i', 'podcast:item:guid:ff4a13aa']],
  'https://play.fountain.fm/app/episode/uyCpkvctFMptzgFD59C3',
  'https://play.fountain.fm/app/episode/uyCpkvctFMptzgFD59C3',
  { alsoNaive: true },
);

// Two different episodes named in one body means the note is not about one of
// them. Picking either puts a link under a card describing the other, so the
// safe direction is to answer nothing and leave both as plain links.
check(
  'two different fountain episodes in one body → ambiguous, no card',
  [['i', 'podcast:item:guid:ff4a13aa']],
  'compare these\nhttps://fountain.fm/episode/aaaaaaaaaaaa\nhttps://fountain.fm/episode/bbbbbbbbbbbb',
  null,
);

check(
  'the SAME url twice is not ambiguous',
  [['i', 'podcast:item:guid:ff4a13aa']],
  'https://fountain.fm/episode/aaaaaaaaaaaa and again https://fountain.fm/episode/aaaaaaaaaaaa',
  'https://fountain.fm/episode/aaaaaaaaaaaa',
  { alsoNaive: true },
);

// ---------------------------------------------------------------------------
section('hostile and lookalike hosts');
// ---------------------------------------------------------------------------

check(
  'a subdomain-suffix lookalike is not fountain.fm',
  [['i', 'podcast:item:guid:x']],
  'https://fountain.fm.example.com/episode/uyCpkvctFMptzgFD59C3',
  null,
);

check(
  'a prefix lookalike is not fountain.fm',
  [['i', 'podcast:item:guid:x']],
  'https://notfountain.fm/episode/uyCpkvctFMptzgFD59C3',
  null,
);

check(
  'the string in a PATH on another host is not a link to fountain',
  [['i', 'podcast:item:guid:x']],
  'https://example.com/fountain.fm/episode/uyCpkvctFMptzgFD59C3',
  null,
);

check(
  'a fountain.fm URL that is not an episode/show/track page',
  [['i', 'podcast:item:guid:x']],
  'https://fountain.fm/settings/notifications',
  null,
);

// A hint is trusted about WHICH url, never about the scheme. `httpUrl` is the
// same allowlist `safeUrlAttr` uses, and this href is rendered as an anchor.
check(
  'a non-http hint is refused',
  [['i', 'podcast:item:guid:x', 'javascript:alert(1)']],
  'javascript:alert(1)',
  null,
  { alsoNaive: true },
);

// ---------------------------------------------------------------------------
section('must still work — inputs a correct implementation leaves alone');
// ---------------------------------------------------------------------------

// A boost note for a song played from a PLAYLIST: the banner (its `art` query
// carries the feed host, as the real banner does), the track's landing link, then
// `🎧 Heard on …` and the playlist's own link. Notes written before 2026-11-19
// carry that link (later ones keep it only in a tag), and it must never
// answer; the tag hint is spelled with a capital host so only the normalised
// match finds the track, and naive()'s first-"fountain.fm"-substring fallback
// lands on the banner instead.
check(
  'playlist note: the track link answers, not the banner or the playlist link',
  [
    ['i', 'podcast:item:guid:aa047faf-4872-42a7-93cc-4e9b9712a25c', 'https://FOUNTAIN.fm/track/3nQSt6pDku7j6oqhEIlV'],
    ['i', 'podcast:guid:33d1729a-d124-5880-8f99-5ac4df73de73', 'https://fountain.fm/album/mFVQFD0HEislfOMNUHRW'],
    ['r', 'https://www.boostmebuddy.com/?podcast=list-g'],
  ],
  'https://www.boostmebuddy.com/api/og/boost.png?art=https%3A%2F%2Ffeeds.fountain.fm%2Fa.jpg&title=Song\n\nSong boosted 100 sats\nhttps://fountain.fm/track/3nQSt6pDku7j6oqhEIlV\n\n🎧 Heard on Road Trip by nostr:npub1maker\nhttps://www.boostmebuddy.com/?podcast=list-g',
  'https://fountain.fm/track/3nQSt6pDku7j6oqhEIlV',
);
check('no tags, no body', [], '', null, { alsoNaive: true });
check('body with no URL at all', MMO_TAGS, 'just a sentence about a podcast', null, { alsoNaive: true });
check(
  'a note with only an image URL left in the body',
  [['i', 'podcast:item:guid:x']],
  'https://i.nostr.build/a6G5FkkfTlSyfJ7z.png',
  null,
  { alsoNaive: true },
);
check(
  'our own boost note — pod.link and boostmebitch.com are not unfurled here',
  [
    ['i', 'podcast:guid:acddbb03-064b-5098-87ca-9b146beb12e8'],
    ['i', 'podcast:item:guid:510f7879-071f-468b-91e1-d9766831bd9d'],
    ['r', 'https://pod.link/1'],
    ['r', 'https://www.boostmebitch.com/?podcast=acddbb03-064b-5098-87ca-9b146beb12e8&episode=510f7879-071f-468b-91e1-d9766831bd9d'],
  ],
  '⚡ Boost ⚡\n\nChadF boosted 100 sats → Stay Awhile\n\nhttps://pod.link/1\nhttps://www.boostmebitch.com/?podcast=acddbb03-064b-5098-87ca-9b146beb12e8&episode=510f7879-071f-468b-91e1-d9766831bd9d',
  null,
  { alsoNaive: true },
);
check(
  'a malformed tag array does not throw',
  [['i'], ['i', null], ['i', 'podcast:item:guid:x', 42], ['r'], []],
  'https://fountain.fm/episode/abc123',
  'https://fountain.fm/episode/abc123',
);

// ---------------------------------------------------------------------------
section('landingLinksInNote — the links a boost note we published wrote itself');
// ---------------------------------------------------------------------------

// Verbatim, off relay.damus.io / nos.lol / relay.primal.net on 2026-08-30, from
// the 148 notes on that pull carrying this app's own `client` tag. Every single
// one had the same shape: two `r` tags, both printed in the body, plus a third
// body URL — the boost banner — which is NOT r-tagged and which `extractImages`
// pulls out and draws. That asymmetry is the whole reason this reads tags
// instead of matching our own hostname: the banner lives on the same origin as
// the deep link, and a host test would hide the picture too.
const SALTY_R_TAGS = [
  ['r', 'https://podcastindex.org/podcast/7986910'],
  ['r', 'https://www.boostmebitch.com/?podcast=5d161187-b707-4699-b04f-012769e110be&episode=37e1c082-66b3-41dd-829d-68d5c829e327'],
];
const SALTY_BODY = '⚡ Boost ⚡\n\nTest boost with offensive message\n\nphifer boosted 420 sats → Salty Sessions\n📻 Salty Sessions with Salty Crayon\n\nhttps://podcastindex.org/podcast/7986910\nhttps://www.boostmebitch.com/?podcast=5d161187-b707-4699-b04f-012769e110be&episode=37e1c082-66b3-41dd-829d-68d5c829e327\n\nhttps://www.boostmebitch.com/api/og/boost.png?art=https%3A%2F%2Fassets.podhome.fm%2Fbeee04e1-5e83-489f-9834-08de8b7e7dd5%2F63923685862705643380s%2520day.gif&art2=https%3A%2F%2Fassets.podhome.fm%2Fbeee04e1-5e83-489f-9834-08de8b7e7dd5%2F639220423166827866Pirate%2520Rdio%2520Live.gif&title=Salty+Sessions&ep=Salty+Sessions+with+Salty+Crayon&sats=420';
checkLanding(
  'both landing links, and NOT the banner sharing their origin',
  SALTY_R_TAGS,
  SALTY_BODY,
  [
    'https://podcastindex.org/podcast/7986910',
    'https://www.boostmebitch.com/?podcast=5d161187-b707-4699-b04f-012769e110be&episode=37e1c082-66b3-41dd-829d-68d5c829e327',
  ],
  // Must-still-work, and honestly so: `formatContent` and
  // `buildBoostNoteTemplate` build the tag and the body line from the SAME
  // string, so on a real note they are byte-identical and the wrong version
  // agrees. That is exactly why the real vectors cannot carry this on their own
  // — the two below are the ones that separate the implementations, and this
  // one is here to prove the common case still works.
  { alsoNaive: true },
);

// Verbatim, same pull: a show-level boost. No `&episode=`, no 📻 line, and a
// trailing `nostr:` mention — which `stripNostrUris` removes upstream, so it is
// left here exactly as the relay served it to prove this function does not care.
checkLanding(
  'show-level boost, with a nostr: mention still in the body',
  [
    ['r', 'https://podcastindex.org/podcast/7968805'],
    ['r', 'https://www.boostmebitch.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53'],
  ],
  '⚡ Boost ⚡\n\nChadF and 33 others boosted 100 sats → Chad and Reeds Podcast\n\nhttps://podcastindex.org/podcast/7968805\nhttps://www.boostmebitch.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53\n\nhttps://www.boostmebitch.com/api/og/boost.png?art=https%3A%2F%2Fassets.podhome.fm%2F11708875-2ff3-4c2e-a00b-08dee99f0b15%2F639217942893260082e72b12f4-3295-40b6-abaa-9945ff051a09.jpg&title=Chad+and+Reeds+Podcast&sats=100\n\nnostr:npub1tjmdpxuwjp4p3p6jjete9lkx6tnu9ytgtjhagsk8df372kdz2trqtdjv95',
  [
    'https://podcastindex.org/podcast/7968805',
    'https://www.boostmebitch.com/?podcast=7c6f7875-2b73-491e-b32c-e2c8d6e91d53',
  ],
  { alsoNaive: true }, // same reason as above
);

// AN R TAG THE BODY NEVER PRINTED IS NOT AN ANSWER. `removeUrl` is an indexOf,
// so returning it is harmless the day you write it and wrong the day a caller
// counts them or shows "n links hidden". The real Salty tags, one body line
// deleted.
checkLanding(
  'an r tag absent from the body is not returned',
  SALTY_R_TAGS,
  '⚡ Boost ⚡\n\nphifer boosted 420 sats → Salty Sessions\n\nhttps://podcastindex.org/podcast/7986910',
  ['https://podcastindex.org/podcast/7986910'],
);

// THE BODY'S SPELLING, NEVER THE TAG'S — the one that decides the shape of the
// implementation. These two URLs are the same address to every browser and
// relay, and different strings to `indexOf`. Hand back the tag and the caller
// removes nothing, silently, forever.
checkLanding(
  'returns the body spelling when the tag differs by case and encoding',
  [['r', 'https://WWW.BoostMeBitch.com/?podcast=abc%2Ddef']],
  'boosted\n\nhttps://www.boostmebitch.com/?podcast=abc%2Ddef',
  ['https://www.boostmebitch.com/?podcast=abc%2Ddef'],
);

// Must still work: a note with no r tags at all keeps every URL it printed.
// Most of the feed is this, and the wrong version gets it right too.
checkLanding(
  'no r tags, nothing hidden',
  [['i', 'podcast:guid:31740861-81e8-5dda-8801-a2abb2634271']],
  'read this https://example.com/post',
  [],
  { alsoNaive: true },
);

// A malformed r tag is data, not a crash. Same hostile-input rule the tier-one
// vectors carry: a tag array is whatever its author put there.
checkLanding(
  'malformed r tags are skipped',
  [['r'], ['r', null], ['r', 42], ['r', 'not a url'], ['r', 'https://example.com/a']],
  'x https://example.com/a',
  ['https://example.com/a'],
);

// ---------------------------------------------------------------------------
section('withoutSiteDomainLine — the one link a boost note has written since 2026-11-22');
// ---------------------------------------------------------------------------

// Built by the SHIPPING builder (publishBoostNote, 2026-11-22) against a local
// relay: the body names the site by its host with no scheme, between the
// sentence and the banner. The same word is in the banner's URL below it and,
// for a signed-out boost, in the default sender name above it — so the whole
// line goes, never an indexOf (removeUrl), which cut the sentence or the URL.
const BANNER = 'https://www.boostmebitch.com/api/og/boost.png?art=https%3A%2F%2Fassets.podhome.fm%2Fa.jpg&title=Chad+and+Reeds+Podcast&sats=100';
const SIGNED_IN = `⚡ Boost ⚡\n\nChadF and 33 others boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch\n\nwww.boostmebitch.com\n\n${BANNER}`;
const SITE_DEFAULT = `⚡ Boost ⚡\n\ngreat show\n\nboostmebitch.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch\n\nwww.boostmebitch.com\n\n${BANNER}`;
const BUDDY_BANNER = BANNER.replace('boostmebitch', 'boostmebuddy');
const BUDDY = `⚡ Boost ⚡\n\nboostmebuddy.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBuddy\n\nwww.boostmebuddy.com\n\n${BUDDY_BANNER}`;
checkSiteLine('a signed-in note loses the host line, and only it', SIGNED_IN,
  `⚡ Boost ⚡\n\nChadF and 33 others boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch\n\n${BANNER}`);
checkSiteLine('a signed-out note keeps "boostmebitch.com user" whole', SITE_DEFAULT,
  `⚡ Boost ⚡\n\ngreat show\n\nboostmebitch.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch\n\n${BANNER}`);
checkSiteLine('a Buddy note loses its own host line', BUDDY,
  `⚡ Boost ⚡\n\nboostmebuddy.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBuddy\n\n${BUDDY_BANNER}`);
// A message that IS the host, typed by the sender: the builder writes its line
// after the message, so only the last one goes.
checkSiteLine('a message line that is the host stays; the builder\'s line goes',
  SITE_DEFAULT.replace('great show', 'www.boostmebitch.com'),
  `⚡ Boost ⚡\n\nwww.boostmebitch.com\n\nboostmebitch.com user boosted 100 sats to Chad and Reeds Podcast via BoostMeBitch\n\n${BANNER}`);
// A note from before 2026-11-22 (SALTY_BODY, verbatim off the relays) has no
// host line, and the host inside its deep link and its banner is not one.
checkSiteLine('an older note, with no host line, is left as it is', SALTY_BODY, SALTY_BODY);
checkSiteLine('a body with no link at all is left as it is', '⚡ Boost ⚡\n\nChadF boosted 100 sats to X', '⚡ Boost ⚡\n\nChadF boosted 100 sats to X', { alsoNaive: true });

// ---------------------------------------------------------------------------
section('noteSiteLine — a song heard on a playlist links the playlist page (Chad, 2026-11-29)');
// ---------------------------------------------------------------------------

// Chad, 2026-11-29, on his boost of Daddy Government from the Hitsgiving 2026
// playlist (note 8a1cf46d…): "could the link in the Nostr note go to the
// playlist page and not just the sites page?" He chose the form with NO
// scheme, so the 2026-11-22 rule still holds: no client draws a card for it.
// The value is `?playlist=<guid>`, the link the playlist page itself writes
// (`showLinkParam`).
const BMB = Object.values(BRANDS).find((b) => b.origin.includes('boostmebitch')).origin;
const BUDDY_ORIGIN = Object.values(BRANDS).find((b) => b.origin.includes('boostmebuddy')).origin;
const HITSGIVING_2026 = 'b645bff1-f51b-5703-80c7-3a846b2c644e';
checkNoteLine('no playlist: the host, as since 2026-11-22', BMB, null, 'www.boostmebitch.com', { alsoNaive: true });
checkNoteLine('a playlist with no guid: the host (its feed URL is no short link)', BMB, '', 'www.boostmebitch.com', { alsoNaive: true });
checkNoteLine('a playlist: the host and ?playlist=<guid>, no scheme', BMB, HITSGIVING_2026,
  `www.boostmebitch.com/?playlist=${HITSGIVING_2026}`, { alsoNaive: true });
checkNoteLine('a playlist BMB hosts: the Buddy origin', BUDDY_ORIGIN, HITSGIVING_2026,
  `www.boostmebuddy.com/?playlist=${HITSGIVING_2026}`, { alsoNaive: true });
checkNoteLine('a test origin keeps its port', 'http://localhost:3123', HITSGIVING_2026,
  `localhost:3123/?playlist=${HITSGIVING_2026}`, { alsoNaive: true });
// A podcast:guid is feed text. Unencoded, `&` starts a second parameter and
// `#` ends the link, in a note nobody can edit.
checkNoteLine('a guid with & and # is encoded', BMB, 'a&b#c',
  'www.boostmebitch.com/?playlist=a%26b%23c');
checkNoteLine('a guid with a space is encoded, so the link stays one word', BMB, 'a b',
  'www.boostmebitch.com/?playlist=a%20b');
// `readPlaylistParam` reads an http(s) value as a FEED URL, so a guid shaped
// like one would open the wrong thing — or nothing.
checkNoteLine('a guid shaped like a URL: the host', BMB, 'https://example.com/feed.xml', 'www.boostmebitch.com');
// The page TRIMS the value before that test (`readPlaylistParam`), so the
// builder reads the guid the same way: a space before a URL is still a URL
// (security review, PR #739), and a guid with spaces round it is written as
// the guid the page will look up.
checkNoteLine('a URL-shaped guid behind a space: the host', BMB, ' https://example.com/feed.xml', 'www.boostmebitch.com');
checkNoteLine('a guid with spaces round it is written trimmed', BMB, `  ${HITSGIVING_2026}\n`,
  `www.boostmebitch.com/?playlist=${HITSGIVING_2026}`);
checkNoteLine('a guid of spaces only: the host', BMB, '   ', 'www.boostmebitch.com');
// The line is the one part of the body with no shed step (`SHEDS`): a long
// guid goes to the host, never cut short.
checkNoteLine('a guid longer than 64 characters encoded: the host, never cut', BMB, 'x'.repeat(65), 'www.boostmebitch.com');
checkNoteLine('64 characters is still a link', BMB, 'x'.repeat(64), `www.boostmebitch.com/?playlist=${'x'.repeat(64)}`, { alsoNaive: true });

// The card takes the line back off. Body of note 8a1cf46d… verbatim off the
// relays (2026-11-29), with its host line written the new way: the same
// sentence, Heard-on block, banner and quoted receipt.
const HG_BANNER = 'https://www.boostmebitch.com/api/og/boost.png?art=https%3A%2F%2Fphafe.com%2Fwp-content%2Fuploads%2Frssfeed%2Fmusic%2Fmatt_finlay%2Fgovernment_approved_ep%2Fcover-150.jpg&title=Homegrown+Hits+-+Hitsgiving+2026+%28Episode+160%29&ep=Daddy+Government+-ft+Courage+Is+The+Cure+%5B432Hz%5D&sats=100';
const HG_HEAD = '⚡ Boost ⚡\n\nChadF and 33 others boosted 100 sats to Daddy Government -ft Courage Is The Cure [432Hz] by Matt Finlay from Homegrown Hits - Hitsgiving 2026 (Episode 160) via BoostMeBitch\n\n🎧 Heard on Homegrown Hits - Hitsgiving 2026 (Episode 160)';
const HG_TAIL = `${HG_BANNER}\n\nnostr:nevent1qvzqqqpxqupzqwpq7nlctpm5w5cv0l40u37pukfw8ns062ffknus0eq8zj7jdaqgqyt8wumn8ghj7un9d3shjtnswf5k6ctv9ehx2aqpzamhxue69uhhyetvv9ujuen0w4h8gctfdchxvmgqyz2ua9el4axslw8f5pdnqacyu5uapl9ght6ggwah5fzy06wv6rfgs04cva3`;
checkSiteLine('a playlist note loses its playlist line, and only it',
  `${HG_HEAD}\n\nwww.boostmebitch.com/?playlist=${HITSGIVING_2026}\n\n${HG_TAIL}`, `${HG_HEAD}\n\n${HG_TAIL}`);
checkSiteLine('...on Buddy too',
  `${HG_HEAD}\n\nwww.boostmebuddy.com/?playlist=${HITSGIVING_2026}\n\n${HG_TAIL}`, `${HG_HEAD}\n\n${HG_TAIL}`);
// The whole line, as for the host: a sentence that mentions the link is text.
checkSiteLine('a line that only starts with the playlist link stays',
  `${HG_HEAD}\n\nwww.boostmebitch.com/?playlist=${HITSGIVING_2026} is great\n\n${HG_TAIL}`,
  `${HG_HEAD}\n\nwww.boostmebitch.com/?playlist=${HITSGIVING_2026} is great\n\n${HG_TAIL}`);
// Another site's playlist link is not ours to hide.
checkSiteLine('another host\'s ?playlist= line stays',
  `${HG_HEAD}\n\nwww.example.com/?playlist=${HITSGIVING_2026}\n\n${HG_TAIL}`,
  `${HG_HEAD}\n\nwww.example.com/?playlist=${HITSGIVING_2026}\n\n${HG_TAIL}`);

// ---------------------------------------------------------------------------
section('notePageLine — any other note links the track\'s page (Chad, 2026-12-01)');
// ---------------------------------------------------------------------------

// Chad, 2026-12-01, on his boost to Sara Jade's "Under the Ice" (note
// 163cd371…), read in Nostur: the post "didn't have a link to the track, it
// just had a link to Boost Me Bitch dot com". He chose `link: plain` over
// `https://`: no client draws a card for it. The parameter is the one the page
// writes (`showLinkParam`): `?album=` for music, `?podcast=` for the rest.
const UNDER_THE_ICE = 'c75ecbc8-b61c-42f9-a178-5cb4f3419171';
const UNDER_THE_ICE_ITEM = 'f0c37e23-ab1a-470c-b0bd-11716d0eeb3e';
const MUSIC = { podcastGuid: UNDER_THE_ICE, medium: 'music' };
checkPageLine('Chad\'s note: the album and the track, no scheme', BMB, MUSIC, UNDER_THE_ICE_ITEM,
  `www.boostmebitch.com/?album=${UNDER_THE_ICE}&episode=${UNDER_THE_ICE_ITEM}`);
checkPageLine('a podcast episode says ?podcast=', BMB, { podcastGuid: UNDER_THE_ICE, medium: 'podcast' }, UNDER_THE_ICE_ITEM,
  `www.boostmebitch.com/?podcast=${UNDER_THE_ICE}&episode=${UNDER_THE_ICE_ITEM}`, { alsoNaive: true });
checkPageLine('no medium says ?podcast=', BMB, { podcastGuid: UNDER_THE_ICE }, UNDER_THE_ICE_ITEM,
  `www.boostmebitch.com/?podcast=${UNDER_THE_ICE}&episode=${UNDER_THE_ICE_ITEM}`, { alsoNaive: true });
checkPageLine('Buddy\'s origin on a Buddy note', BUDDY_ORIGIN, MUSIC, UNDER_THE_ICE_ITEM,
  `www.boostmebuddy.com/?album=${UNDER_THE_ICE}&episode=${UNDER_THE_ICE_ITEM}`);
checkPageLine('a show boost: the show\'s page', BMB, MUSIC, undefined, `www.boostmebitch.com/?album=${UNDER_THE_ICE}`);
checkPageLine('an empty item guid: the show\'s page', BMB, MUSIC, '', `www.boostmebitch.com/?album=${UNDER_THE_ICE}`);
checkPageLine('no feed guid: the host', BMB, { medium: 'music' }, UNDER_THE_ICE_ITEM, 'www.boostmebitch.com', { alsoNaive: true });
// Both guids are feed text; an item guid is often a URL.
checkPageLine('a URL item guid is encoded, so the link stays one word', BMB, MUSIC, 'https://example.com/ep 1?x=1#y',
  `www.boostmebitch.com/?album=${UNDER_THE_ICE}&episode=https%3A%2F%2Fexample.com%2Fep%201%3Fx%3D1%23y`);
checkPageLine('a feed guid with & is encoded', BMB, { podcastGuid: 'a&b', medium: 'music' }, 'i',
  'www.boostmebitch.com/?album=a%26b&episode=i');
// Never cut: past its cap a guid is left out, with the narrower page.
checkPageLine('an item guid of 128 encoded is printed', BMB, MUSIC, 'g'.repeat(128),
  `www.boostmebitch.com/?album=${UNDER_THE_ICE}&episode=${'g'.repeat(128)}`);
checkPageLine('an item guid past 128 encoded: the show\'s page, never cut', BMB, MUSIC, 'g'.repeat(129),
  `www.boostmebitch.com/?album=${UNDER_THE_ICE}`);
checkPageLine('a feed guid past 64 encoded: the host, never cut', BMB, { podcastGuid: 'f'.repeat(65), medium: 'music' }, 'i',
  'www.boostmebitch.com');
// A playlist boosted as a show: `?playlist=`, read back by `readPlaylistParam`,
// which takes an http(s) value as a feed URL.
checkPageLine('a playlist show: ?playlist=', BMB, { podcastGuid: HITSGIVING_2026, medium: 'musicL' }, undefined,
  `www.boostmebitch.com/?playlist=${HITSGIVING_2026}`);
checkPageLine('a playlist show whose guid is shaped like a URL: the host', BMB,
  { podcastGuid: 'https://example.com/feed.xml', medium: 'musicL' }, 'i', 'www.boostmebitch.com');

// The card takes it back off: the WHOLE line, our host, `/?`, one of the three
// show parameters, then one word. Chad's note's head, with the new line.
const ICE_HEAD = '⚡ Boost ⚡\n\nThanks for trying out my musicsideproject.com site.\n\nChadF and 33 others boosted 333 sats to Under the Ice by Sara Jade from Under the Ice (Single) via BoostMeBitch';
const ICE_LINE = `www.boostmebitch.com/?album=${UNDER_THE_ICE}&episode=${UNDER_THE_ICE_ITEM}`;
checkSiteLine('a track note loses its track line, and only it', `${ICE_HEAD}\n\n${ICE_LINE}\n\n${BANNER}`, `${ICE_HEAD}\n\n${BANNER}`);
checkSiteLine('...a podcast note too', `${ICE_HEAD}\n\n${ICE_LINE.replace('?album=', '?podcast=')}\n\n${BANNER}`, `${ICE_HEAD}\n\n${BANNER}`);
checkSiteLine('...on Buddy too', `${ICE_HEAD}\n\n${ICE_LINE.replace('boostmebitch', 'boostmebuddy')}\n\n${BANNER}`, `${ICE_HEAD}\n\n${BANNER}`);
checkSiteLine('a line that only starts with the track link stays',
  `${ICE_HEAD}\n\n${ICE_LINE} is great\n\n${BANNER}`, `${ICE_HEAD}\n\n${ICE_LINE} is great\n\n${BANNER}`);
checkSiteLine('another host\'s ?album= line stays',
  `${ICE_HEAD}\n\n${ICE_LINE.replace('www.boostmebitch.com', 'www.example.com')}\n\n${BANNER}`,
  `${ICE_HEAD}\n\n${ICE_LINE.replace('www.boostmebitch.com', 'www.example.com')}\n\n${BANNER}`);
checkSiteLine('our host with another parameter stays',
  `${ICE_HEAD}\n\nwww.boostmebitch.com/?feed=123\n\n${BANNER}`, `${ICE_HEAD}\n\nwww.boostmebitch.com/?feed=123\n\n${BANNER}`);

// ---------------------------------------------------------------------------
section('total replay against naive()');
// ---------------------------------------------------------------------------

/**
 * The obvious wrong implementation, and deliberately a plausible one rather
 * than a strawman: read the hint if there is one, otherwise take the first URL
 * whose text contains "fountain.fm". That is what this feature looks like when
 * written straight through, and it is wrong in four separate ways the vectors
 * above each catch — the feed-XML subdomain, both lookalike hosts, the
 * non-page path, the artist page, and the ambiguous pair.
 */
// The rule this replaced: anything but exactly one item is no answer.
function naiveOwnItem(guids) {
  return guids.length === 1 ? guids[0] : null;
}

function naive(tags, body) {
  const urls = (body.match(/https?:\/\/[^\s]+/g) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ''));
  for (const t of tags ?? []) {
    // `t[1].startsWith` and not `t[1]?.startsWith`, on purpose. Relay events are
    // arbitrary user-signed JSON and a tag array is whatever its author put
    // there — the optional chaining that makes this safe is the kind of thing
    // added after a crash report, so the wrong implementation does not have it.
    if (t[0] === 'i' && t[1].startsWith('podcast:')) {
      const hit = urls.find((u) => u === t[2]);
      if (hit) return hit;
    }
  }
  return urls.find((u) => u.includes('fountain.fm')) ?? null;
}

/**
 * The obvious wrong `landingLinksInNote`: hand back the `r` tag's own spelling
 * for every r tag, without asking whether that string is in the body.
 *
 * Plausible rather than a strawman — it is what "remove the links the note tags"
 * looks like written straight through, and it is wrong in the way that costs
 * nothing visible: the caller feeds each answer to `removeUrl`, an `indexOf`,
 * so a spelling the body does not contain removes NOTHING and the note renders
 * exactly as it did before. It also returns tags the body never printed.
 */
function naiveLanding(tags, body) {
  void body;
  return (tags ?? []).filter((t) => t[0] === 'r').map((t) => t[1]);
}

/**
 * The obvious wrong `withoutSiteDomainLine`: `removeUrl` (an indexOf) for each
 * of our domains — what the card did for every other link it hid.
 */
function naiveSiteLine(body, domains) {
  let text = body;
  for (const d of domains) {
    const at = text.indexOf(d);
    if (at >= 0) text = (text.slice(0, at) + text.slice(at + d.length)).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return text;
}

/**
 * The obvious wrong `noteSiteLine`: the guid written into the line as it came,
 * whenever there is one — no encoding, no length limit, no URL test.
 */
/**
 * The obvious wrong `notePageLine`: the `r` tag's spelling with its scheme cut
 * off — `?podcast=` for every show, both guids as they came, no length limit.
 */
function naivePageLine(origin, show, itemGuid) {
  const host = new URL(origin).host;
  if (!show.podcastGuid) return host;
  return `${host}/?podcast=${show.podcastGuid}${itemGuid ? `&episode=${itemGuid}` : ''}`;
}

function naiveNoteLine(origin, playlistGuid) {
  const host = new URL(origin).host;
  return playlistGuid ? `${host}/?playlist=${playlistGuid}` : host;
}

{
  const repr = (v) => {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  };
  const call = (which, v) => {
    try {
      const real = v.kind === 'ownItem' ? noteOwnItemGuid : v.kind === 'landing' ? landingLinksInNote
        : v.kind === 'siteLine' ? withoutSiteDomainLine : v.kind === 'noteLine' ? noteSiteLine
        : v.kind === 'pageLine' ? notePageLine : episodeLinkInNote;
      const wrong = v.kind === 'ownItem' ? naiveOwnItem : v.kind === 'landing' ? naiveLanding
        : v.kind === 'siteLine' ? naiveSiteLine : v.kind === 'noteLine' ? naiveNoteLine
        : v.kind === 'pageLine' ? naivePageLine : naive;
      return repr(which === 'real' ? real(...v.args) : wrong(...v.args));
    } catch (e) {
      // A wrong implementation is allowed to throw where the real one returns.
      // That still counts as differing — it is the loudest way to be wrong.
      return `threw ${(e && e.message) || e}`;
    }
  };

  // THE SHARED REPLAY. See `scripts/replay-vectors.mjs` — an
  // `{ alsoNaive: true }` vector used to have its `differs` result discarded, so
  // the exemption hid exactly what it was granted to protect.
  replayVectors({ vectors, invoke: call, fail: (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); } });
}

// lib/util.ts is deliberately NOT scanned by scripts/import-free.mjs — that
// scan is for modules with no imports at all, and util.ts has a type-only one
// (`import type { Podcast, ... } from './types'`). Type-only imports are erased
// by type stripping, so the module loads under plain Node, which is all this
// script needs. check:vts and check:art import it the same way.

if (failures) {
  console.error(`\n${failures} note-episode-link check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll note-episode-link checks passed.');
