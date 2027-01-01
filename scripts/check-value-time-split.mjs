#!/usr/bin/env node --experimental-strip-types --no-warnings
/**
 * Pins the pure functions that decide, for a boost pressed mid-episode, WHICH
 * artist is paid and HOW MUCH of the amount leaves the show.
 *
 *   splitAtPosition   — which <podcast:valueTimeSplit> window covers this second
 *   splitTrackAndHost — how the amount divides between the track and the show
 *   boostShares, payeeLine — the shares and the payees that the BOOST sheet's
 *                       header names when a live block mixes the song's payees
 *                       and the show's; the legs of such a block
 *   trackSharePct     — the track's percent that the splits row and the BOOST
 *                       sheet's header print, which must match those sats
 *   payableSplit      — who a leg can actually pay once it is that small
 *   mergeEpisodeContents — which rows of the one contents list may carry a heart
 *   streamAction      — 'auto' for a leg paying a song, 'stream' for the show
 *   boostNoteTrack    — what the public boost note says about the track it paid
 *   boostedFeedGuid   — which feed a boost names for the track it pays
 *   boostSentence     — the one sentence a boost note says: what, by whom, from where
 *   itemFeedGuid      — whether a row lives in another feed than the one listing it
 *   musicHoldSpans    — which stretches of an episode play at 1× under a set speed
 *   withFeedMediums   — the remote feed's medium, beside the host's declaration
 *
 * `streamAction` is the odd one out: it labels a payment rather than aiming or
 * sizing one, so breaking it costs a mislabel and not a sat. It is pinned here
 * anyway because the label is permanent in a receiver's own statistics, it is
 * carried by every leg of every unattended payment, and three separate obvious
 * implementations of it are wrong — each rejected by a vector below.
 *
 * All live in lib/util.ts and all are imported by more than one caller, which
 * is the entire reason they are pinned. `splitAtPosition` is shared by the boost
 * modal and lib/v4v/streaming.ts: if those two disagree about which window a
 * position falls in — by one second, at a boundary — a boost pays one artist
 * while streaming credits a different one, for the same moment of the same
 * episode, and nothing on screen says so. `splitTrackAndHost` is shared by the
 * single boost modal and BoostAllModal: two copies of "97% to the track, 3% to
 * the show" is how the same feed comes to be paid two different ways depending
 * on which button was pressed. `payableSplit` guards the seam between them:
 * `splitSats` honestly returns 0 for a recipient it cannot reach, and `payOne`
 * short-circuits `sats <= 0` to `ok: true` without contacting anyone — so a leg
 * small enough to strand a payee renders a ✓ and writes a boost-log entry for a
 * payment that never happened. Both facts are individually reasonable; together
 * they invent money.
 *
 * The window arithmetic is half-open on purpose — [start, start+duration) — and
 * that is not a style choice. Adjacent splits in a real music show abut exactly
 * (track 2 starts on the second track 1 ends), so an inclusive end puts one
 * second inside TWO windows; `splitAtPosition` returns the first match, so the
 * boundary second would silently pay the OUTGOING artist. See naive() at the
 * foot of this file: a vector that passes the moment it is written has proved
 * nothing, so every vector here is run against the obvious wrong implementation
 * first and the run fails if naive() survives them.
 *
 * The wire vectors are lifted verbatim from a live feed rather than invented —
 * Chad and Reeds Podcast ep. 002 "Idea Economy"
 * (feedGuid 7c6f7875-2b73-491e-b32c-e2c8d6e91d53), whose single split redirects
 * 97% to Matt Finlay's "Copenhagen Time" for the last 281 seconds of a 6135
 * second episode. That split is the reason this file exists: the boost button
 * ignored it and paid the show.
 */
import {
  inMusicHold, mergeEpisodeContents, musicHoldLeadSec, musicHoldSpans, payableLeg, payableSplit,
  redirectLegs, splitAtPosition, splitSats, splitTrackAndHost, streamAction, isProvenSong, noMusicIn, playsMusic, boostNoteTrack,
  withFeedMediums, boostSentence, itemFeedGuid, boostAllLines, noteNamesClient, splitsShownAt,
  trackSharePct, boostShares, payeeLine, payeeWeight, itemFavoriteMedium, trackFavoriteMedium, boostedFeedGuid,
} from '../lib/util.ts';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`  ✗ ${name}\n      expected ${e}\n      actual   ${a}`);
    failures++;
  } else {
    console.log(`  ✓ ${name}`);
  }
}

// ── Wire vectors ────────────────────────────────────────────────────────────
// The real split, in the shape `ValueTimeSplit` carries. Episode duration is 6135, so
// this window runs to the last second of the enclosure.
const COPENHAGEN = {
  startTime: 5854,
  duration: 281,
  remoteStartTime: 0,
  remotePercentage: 97,
  remoteItem: {
    feedGuid: 'e88a4a67-877c-5e03-b8fd-a70cebc821af',
    itemGuid: '9f515f93-eda1-4146-8637-7def160879b5',
  },
};

// Two abutting windows, the shape a music show actually authors: track B starts
// on the exact second track A's duration runs out. This is what makes the
// half-open interval load-bearing rather than cosmetic.
const TRACK_A = { startTime: 100, duration: 60, remotePercentage: 100, id: 'A' };
const TRACK_B = { startTime: 160, duration: 60, remotePercentage: 100, id: 'B' };

// A live block. lib/v4v/live-value.ts synthesises these with duration 0 because
// a live stream has no time base to anchor a window to — the target is resolved
// by polling the feed, not by position. It must never match a position lookup;
// allocationAt() handles live above this call, and a zero-length window matching
// anything would route a pre-recorded position to a live artist.
const LIVE = { startTime: 0, duration: 0, remotePercentage: 90, id: 'live' };

// ── splitAtPosition ─────────────────────────────────────────────────────────
console.log('splitAtPosition — which window covers this second');

const one = [COPENHAGEN];
check('one second before the window → no redirect', splitAtPosition(one, 5853), null);
check('first second of the window → the track', splitAtPosition(one, 5854)?.remoteItem.itemGuid,
  '9f515f93-eda1-4146-8637-7def160879b5');
check('mid-window → the track', splitAtPosition(one, 5990)?.remoteItem.itemGuid,
  '9f515f93-eda1-4146-8637-7def160879b5');
check('last second of the window → the track', splitAtPosition(one, 6134)?.remoteItem.itemGuid,
  '9f515f93-eda1-4146-8637-7def160879b5');
// 5854 + 281 = 6135, which is also the episode duration. Inclusive-end would
// hand the final second to the artist AND leave nothing for the show; more
// importantly it is the same off-by-one that double-covers abutting tracks.
check('the second the window ends → no redirect', splitAtPosition(one, 6135), null);
check('well past the window → no redirect', splitAtPosition(one, 6200), null);
check('start of the episode → no redirect', splitAtPosition(one, 0), null);

const two = [TRACK_A, TRACK_B];
check('inside A', splitAtPosition(two, 120)?.id, 'A');
check('A last second', splitAtPosition(two, 159)?.id, 'A');
// The vector this whole interval convention exists for: 160 belongs to B alone.
check('boundary second belongs to the INCOMING track', splitAtPosition(two, 160)?.id, 'B');
check('inside B', splitAtPosition(two, 200)?.id, 'B');
check('after B', splitAtPosition(two, 220), null);
check('before A', splitAtPosition(two, 99), null);

check('zero-duration live block never matches its own start', splitAtPosition([LIVE], 0), null);
check('zero-duration live block never matches anything', splitAtPosition([LIVE], 5), null);

// Feeds are third-party data; none of these may throw.
check('empty list', splitAtPosition([], 100), null);
check('undefined list', splitAtPosition(undefined, 100), null);
check('null list', splitAtPosition(null, 100), null);
check('negative duration never matches', splitAtPosition([{ startTime: 10, duration: -5 }], 10), null);
check('negative position', splitAtPosition(one, -1), null);
check('NaN position never matches', splitAtPosition(one, NaN), null);

// ── splitTrackAndHost ───────────────────────────────────────────────────────
console.log('\nsplitTrackAndHost — how much leaves the show');

const at = (totalSats, remotePercentage, hostRecipientCount) =>
  splitTrackAndHost({ totalSats, remotePercentage, hostRecipientCount });

// The live case, and the shape of the whole feature: 100 sats at 97% is 97 to
// Matt Finlay and 3 to the show. The show's block on that feed has FOUR
// recipients and 3 sats cannot give each of them one — that is `payableSplit`'s
// problem to solve (below), NOT a reason to redirect the money somewhere else.
// An earlier version folded the remainder back into the track, which fixed a
// display bug by changing where sats went and made a 100-sat boost pay the show
// nothing at all.
check('100 @ 97% with a 4-payee show → 97/3, small share still paid',
  at(100, 97, 4), { trackSats: 97, hostSats: 3 });
check('100 @ 97% with a 1-payee show → 97/3', at(100, 97, 1), { trackSats: 97, hostSats: 3 });
check('100 @ 97% with a 3-payee show → 97/3', at(100, 97, 3), { trackSats: 97, hostSats: 3 });
check('1000 @ 97% with a 4-payee show → 970/30', at(1000, 97, 4), { trackSats: 970, hostSats: 30 });

// Floor, never round: rounding up hands out a sat the user did not authorise
// and makes the two legs sum to more than the boost.
check('333 @ 97% floors the track share', at(333, 97, 1), { trackSats: 323, hostSats: 10 });
check('101 @ 50% floors', at(101, 50, 1), { trackSats: 50, hostSats: 51 });
// 350 × 97% is 339.5 exactly — the case where floor and round disagree, and so
// the only kind of vector that can tell them apart. Rounding would pay the
// track 340 and leave the show 10, i.e. hand out a sat from the show's share.
check('350 @ 97% floors rather than rounds up', at(350, 97, 1), { trackSats: 339, hostSats: 11 });

// Conservation, on every vector above and these: the two legs are the whole
// boost. A shortfall is sats the user was charged for and nobody received.
for (const [total, pct, hosts] of [
  [100, 97, 4], [100, 97, 1], [1000, 97, 4], [333, 97, 1], [101, 50, 1],
  [100, 100, 4], [100, 0, 2], [7, 90, 3], [100, 50, 0],
]) {
  const r = at(total, pct, hosts);
  check(`conservation ${total} @ ${pct}% / ${hosts} host payees`,
    r.trackSats + r.hostSats, total);
}

// remotePercentage is optional in the spec; absent means the whole redirect.
check('7 @ 90% with a 3-payee show → 6/1, not folded', at(7, 90, 3), { trackSats: 6, hostSats: 1 });
check('missing remotePercentage defaults to 100% to the track',
  at(100, undefined, 4), { trackSats: 100, hostSats: 0 });
check('100% leaves no host leg', at(100, 100, 1), { trackSats: 100, hostSats: 0 });
// A show with no value block of its own has nobody to pay the remainder to.
check('no host recipients → everything to the track', at(100, 50, 0), { trackSats: 100, hostSats: 0 });

// Malformed feeds. A negative or >100 percentage must clamp, not invert the
// split or produce a negative leg.
check('percentage above 100 clamps', at(100, 150, 1), { trackSats: 100, hostSats: 0 });
check('negative percentage clamps to 0', at(100, -20, 1), { trackSats: 0, hostSats: 100 });
check('zero percentage sends nothing to the track', at(100, 0, 1), { trackSats: 0, hostSats: 100 });
check('zero sats', at(0, 97, 1), { trackSats: 0, hostSats: 0 });
check('negative sats', at(-5, 97, 1), { trackSats: 0, hostSats: 0 });
check('NaN percentage falls back to the whole redirect', at(100, NaN, 2), { trackSats: 100, hostSats: 0 });

// ── payableSplit ────────────────────────────────────────────────────────────
// The rule that lets a 3-sat share exist without lying about who received it.
console.log('\npayableSplit — who a small leg can actually pay');

// The show's own block, lifted from the same feed: <podcast:valueRecipient>
// weights as authored, not the percentages the modal renders from them.
const SHOW = [
  { name: 'candr show', address: 'greyturkey26@primal.net', type: 'lnaddress', split: 33 },
  { name: 'ChadF', address: 'chadf@getalby.com', type: 'lnaddress', split: 32 },
  { name: 'Reed', address: 'reed@getalby.com', type: 'lnaddress', split: 32 },
  { name: 'Podcastindex.org', address: 'podcastindex@getalby.com', type: 'lnaddress', split: 1, fee: true },
];
const names = (r) => r.recipients.map((x) => x.name);

// 3 sats, 4 payees. splitSats alone returns [1,1,1,0] and payOne turns that
// last 0 into `ok: true` — a ✓ in the modal and a line in the boost log for a
// recipient who was never contacted. Drop them from the leg instead.
const three = payableSplit(3, SHOW);
check('3 sats over 4 payees → three legs, not four', three.splits.length, 3);
check('3 sats pays the three largest', names(three), ['candr show', 'ChadF', 'Reed']);
check('3 sats: one each', three.splits, [1, 1, 1]);
check('3 sats: nothing dropped on the floor', three.splits.reduce((a, b) => a + b, 0), 3);
// No zero survives, at any size. That is the whole postcondition.
for (const n of [1, 2, 3, 4, 5, 11, 30, 97, 1000]) {
  const r = payableSplit(n, SHOW);
  const bad = r.splits.filter((s) => s <= 0).length;
  check(`payableSplit(${n}) emits no zero-sat leg`, bad, 0);
  check(`payableSplit(${n}) spends the whole leg`, r.splits.reduce((a, b) => a + b, 0), n);
}
// Big enough for everyone: nobody is dropped, and the fee recipient keeps its
// place — trimming must not become a way to quietly stop paying the 1% payee.
const thirty = payableSplit(30, SHOW);
check('30 sats keeps all four', names(thirty),
  ['candr show', 'ChadF', 'Reed', 'Podcastindex.org']);
// Feed order, not display order — <SplitsPreview> renders through
// recipientOrder, so the screen lists these biggest-first while the array does
// not. Largest-remainder gives idx1/idx2 the two leftover sats, then the
// one-sat floor pulls Podcastindex's sat out of the largest allocation.
check('30 sats over all four', thirty.splits, [9, 10, 10, 1]);
// The 3% of a real 1,328-sat boost, as it actually went out.
check('10 sats reproduces the observed live host leg',
  payableSplit(10, SHOW).splits, [3, 3, 3, 1]);
// One sat, four payees: exactly one leg, the largest.
check('1 sat pays exactly one payee', names(payableSplit(1, SHOW)), ['candr show']);
// Degenerate inputs must not throw or invent legs.
check('0 sats pays nobody', payableSplit(0, SHOW).splits.every((s) => s === 0), true);
check('no recipients', payableSplit(10, []), { recipients: [], splits: [] });
// A feed's `split="1e400"` parses to Infinity. Clamping only at 0 let it make
// totalWeight Infinity and its own share NaN, and `payOne`'s `sats <= 0` is
// false for NaN, so the leg was ATTEMPTED. A non-finite weight is unreachable,
// exactly like a negative one: 0 sats, and the rest split among the finite.
const INF = { name: 'overflow', address: 'x@example.com', type: 'lnaddress', split: Infinity };
const withInf = splitSats(100, [...SHOW, INF]);
check('a non-finite weight gets 0 sats, never NaN', withInf[SHOW.length], 0);
check('a non-finite weight leaves every share finite', withInf.every(Number.isFinite), true);
check('a non-finite weight does not take the finite payees\' sats', withInf.reduce((a, b) => a + b, 0), 100);
// The old clamp, `Math.max(0, split || 0)`, reproduced to prove the vector bites.
const naiveInfShare = (100 * Math.max(0, INF.split || 0))
  / [...SHOW, INF].reduce((s, r) => s + Math.max(0, r.split || 0), 0);
check('naive() clamp: the Infinity payee\'s share is NaN (the bug this pins)', Number.isNaN(naiveInfShare), true);
// A zero-weight recipient can never be paid by largest-remainder, so it must
// not survive into the leg either.
check('zero-weight recipient is dropped, not paid 0',
  names(payableSplit(10, [...SHOW, { name: 'ghost', address: 'g@x.com', type: 'lnaddress', split: 0 }])),
  ['candr show', 'ChadF', 'Reed', 'Podcastindex.org']);

// ── splitTrackAndHost → payableSplit: the TRACK leg is derived too ─────────
// Why the old exemption — "the primary leg is the whole amount, gated by the
// 100-sat minimum" — was false, and why BOTH legs of a redirect go through
// payableSplit now. `remotePercentage` is authored by the HOST's feed, so the
// gate on the amount a user TYPES says nothing about the leg the redirect
// leaves for the artists. This composes the two functions in the order both
// modals call them; which leg each modal routes through payableSplit is React
// wiring and still unpinned.
//
// The artist block is the KEYSEND_MULTI row captured in check-playlist-db.mjs
// — a real value block off a playlist DB row, weights 5/1/5/1 as authored,
// summing to 12 rather than 100. Real wire data carries the shapes nobody
// thinks to invent: four payees behind a two-digit share is exactly the
// arrangement a small track leg cannot pay.
console.log('\nsplitTrackAndHost → payableSplit — the track leg is derived too');

const TRACK = [
  { fee: false, name: 'Music Side Project', type: 'node', split: 5, address: '030a58b8653d32b99200a2334cfe913e51dc7d155aa0116c176657a4f1722677a3' },
  { fee: false, name: 'Fountain Boostbot', type: 'node', split: 1, address: '03b6f613e88bd874177c28c6ad83b3baba43c4c656f56be1f8df84669556054b79' },
  { fee: false, name: 'IPFSPodcasting.net', type: 'node', split: 5, address: '028eb5be336f7fdf2a4e40c57ff55d3d5d71277bb4197ea14957f756bff249e623' },
  { fee: true, name: 'Podcastindex.org', type: 'lnaddress', split: 1, address: 'podcastindex@getalby.com' },
];

// The postcondition, across every share a feed can ask for: whatever the
// redirect leaves, no payee is carried at 0 and nothing is dropped on the floor.
for (const pct of [1, 2, 3, 5, 25, 50, 97, 99, 100]) {
  const { trackSats } = at(100, pct, SHOW.length);
  const leg = payableSplit(trackSats, TRACK);
  check(`100 sats @ ${pct}% → track leg emits no zero-sat leg`,
    leg.splits.filter((s) => s <= 0).length, 0);
  check(`100 sats @ ${pct}% → track leg spends its whole share`,
    leg.splits.reduce((a, b) => a + b, 0), trackSats);
}

// The case the exemption let through. The button allowed this boost — 100 sats
// is the minimum — and the window still reduced the artists' leg to 2 sats,
// which cannot be four payments. Two payees, not four carried at zero.
const twoPct = payableSplit(at(100, 2, SHOW.length).trackSats, TRACK);
check('a gated 100-sat boost at 2% pays two of four artists', twoPct.splits.length, 2);
check('a gated 100-sat boost at 2% still spends both sats', twoPct.splits, [1, 1]);
// And the show's remainder is the LARGER half there, which is the shape that
// makes the old reasoning read as safe: the leg it exempted was the small one.
check('at 2% the show takes 98 of the 100', at(100, 2, SHOW.length).hostSats, 98);
// A full redirect keeps every artist — trimming must not become a way to stop
// paying the 1% payees whenever a window is involved.
check('100% redirect keeps all four artists',
  payableSplit(at(100, 100, SHOW.length).trackSats, TRACK).recipients.length, 4);

// ── payableLeg ─ the send gate, and WHY a payee is missing ────────────────
// `payableSplit` answers "who can this amount pay", and two call sites read
// that answer wrong in ways no type catches. Both shipped.
//
// 1. THE SEND GATE IS NOT `sats > 0`. payableSplit's `payable.length === 0` arm
//    hands back EVERY recipient with an all-zero split — its honest answer for
//    "nobody here can be paid". A caller reading that array as "the payees"
//    sends a group of zero-sat legs, and payOne short-circuits `sats <= 0` to
//    ok:true WITHOUT contacting anyone: a ✓ per artist and a StoredBoost entry
//    for a payment nobody attempted. A `remotePercentage="0"` window is exactly
//    that leg, and the HOST's feed authors that number — the user never sees it
//    and the 100-sat minimum does not gate it.
// 2. THE TWO DROP REASONS ARE DIFFERENT ADVICE. A payee this leg is too small
//    to reach is included by a bigger boost. A payee the feed lists at
//    `split="0"` is reached by NO amount, so "boost more to include everyone"
//    is a sentence that cannot come true. The modal printed it at one.
console.log('\npayableLeg — the send gate and the two drop reasons');

const GHOST = { fee: false, name: 'ghost', type: 'node', split: 0, address: 'ghost' };

// (1) The zero-share window. Nothing is sent and nobody is reported.
const zeroShare = payableLeg(at(100, 0, SHOW.length).trackSats, TRACK);
check('a 0% window makes the track leg unpayable', zeroShare.payable, false);
check('an unpayable leg carries NO recipients to send', zeroShare.recipients.length, 0);
check('an unpayable leg carries no splits', zeroShare.splits, []);
check('an unpayable leg still reports what the feed listed', zeroShare.listed, 4);
// Neither drop reason applies: nothing was dropped FROM A LEG, the leg is off.
check('an unpayable leg claims nobody was dropped', [zeroShare.droppedTooSmall, zeroShare.droppedZeroWeight], [0, 0]);

// A block whose every payee is listed at zero weight, with real sats to spend.
// Same verdict, a different sentence on screen.
check('sats with no weighted payee is unpayable too',
  payableLeg(100, [GHOST, { ...GHOST, name: 'ghost2' }]).payable, false);
check('an empty recipient list is unpayable', payableLeg(100, []).payable, false);

// (2) The two reasons, told apart.
const tooSmall = payableLeg(at(100, 2, SHOW.length).trackSats, TRACK);
check('2 sat over four payees: two dropped as too small', tooSmall.droppedTooSmall, 2);
check('2 sat over four payees: none dropped for zero weight', tooSmall.droppedZeroWeight, 0);
check('2 sat over four payees: the leg is still sent', tooSmall.payable, true);

const zeroWeight = payableLeg(1000, [...SHOW, GHOST]);
check('a split="0" payee is dropped for ZERO WEIGHT, not for size', zeroWeight.droppedZeroWeight, 1);
check('a split="0" payee is not counted as too small', zeroWeight.droppedTooSmall, 0);
check('a split="0" payee does not stop the leg', zeroWeight.payable, true);
// And no amount changes that — which is the whole reason the two are separate.
check('a thousand times the boost still drops the split="0" payee',
  payableLeg(1_000_000, [...SHOW, GHOST]).droppedZeroWeight, 1);

// Both at once, on one leg.
const both = payableLeg(at(100, 2, SHOW.length).trackSats, [...TRACK, GHOST]);
check('one leg can carry both reasons at once',
  [both.droppedTooSmall, both.droppedZeroWeight], [2, 1]);
check('both reasons still account for every listed payee',
  both.recipients.length + both.droppedTooSmall + both.droppedZeroWeight, both.listed);

// ── redirectLegs ─ the composition both modals run ──────────────────────
// splitTrackAndHost composed with payableLeg, twice. It is pinned here because
// the composition used to be written out in two React components, and the
// halves drifted: one gated its track send on `trackSats > 0` and the other did
// not, so the same feed paid differently depending on which button was pressed.
console.log('\nredirectLegs — both halves of a redirect, one call');

const legs = (pct) => redirectLegs({
  totalSats: 100,
  remotePercentage: pct,
  trackRecipients: TRACK,
  hostRecipients: SHOW,
});

// The live case: 97 to Matt Finlay, 3 to a four-payee show block.
check('97%: the track takes 97', legs(97).track.sats, 97);
check('97%: the show takes 3', legs(97).host.sats, 3);
check('97%: the show pays three of its four', legs(97).host.recipients.length, 3);
check('97%: the show names the fourth as too small', legs(97).host.droppedTooSmall, 1);

// The bug this section exists for, end to end.
check('0%: the track leg is off', legs(0).track.payable, false);
check('0%: the show takes the whole 100', legs(0).host.sats, 100);
check('0%: the show leg is on', legs(0).host.payable, true);

// The postcondition across every share a feed can ask for — INCLUDING 0, which
// is the one value the earlier loop omitted and the one where it fails.
for (const pct of [0, 1, 2, 3, 5, 25, 50, 97, 99, 100]) {
  const { track, host } = legs(pct);
  check(`${pct}%: the two legs sum to the boost`, track.sats + host.sats, 100);
  for (const [who, leg] of [['track', track], ['show', host]]) {
    // A sent leg never carries a zero-sat payment, and spends its whole share.
    check(`${pct}%: the ${who} leg emits no zero-sat leg`,
      leg.payable ? leg.splits.filter((x) => x <= 0).length : 0, 0);
    check(`${pct}%: the ${who} leg spends its whole share`,
      leg.payable ? leg.splits.reduce((a, b) => a + b, 0) : 0, leg.payable ? leg.sats : 0);
    // An unsent leg hands over nobody, so a caller that forgets the gate sends
    // nothing rather than a group of false ✓.
    check(`${pct}%: an unsent ${who} leg hands over no recipients`,
      leg.payable ? -1 : leg.recipients.length, leg.payable ? -1 : 0);
  }
}

// ── The obvious wrong implementations ───────────────────────────────────────
// A vector that passes the moment it is written has proved nothing. When there
// is no prior implementation to run against, run against the version someone
// would plausibly write instead — if these survive the vectors above, the
// vectors are not testing what this file claims to test.
// ── mergeEpisodeContents ────────────────────────────────────────────────────
// The tracks a show played and its chapters render as ONE list. The merge is by
// timestamp and nothing else — a chapter is never mapped to a window — because
// the row built from a window is the row allowed to carry a <FavTrackHeart>, and
// a favorite is an irreversible write to a kind:10333 list other apps read.
//
// The wire arrays below are lifted verbatim from Homegrown Hits ep. 146 (feed
// 6611624, episode 59021623364): `valueTimeSplits` exactly as Podcast Index
// returns it, and the chapters JSON exactly as
// feed.homegrownhits.xyz/assets/chapters/ch-episode-146.json serves it. They are
// real for a reason invention would have missed — PI hands back INTEGER
// startTimes while the chapters file is fractional, so 13 of the 14 pairs that
// name the same moment differ by a fraction of a second and only ONE matches
// exactly. A hand-built fixture would have used round numbers and made
// exact-equality dedupe look correct forever.
console.log('\nmergeEpisodeContents — one list, and which rows may carry a heart');

const HGH_WINDOWS = [
  { startTime: 34, duration: 209, remotePercentage: 99, remoteItem: { feedGuid: '606dd394-6294-53cd-ba85-9ea5ca59407b', itemGuid: 'indiesats:npub13jml82yy69370amnfl0tfsreyg5hjqwxsmnttxv7g27usl8w5h5qnvtmat:b776fda162d2f3b4b000b2f0951acee134bdbabb0610dd0db495fb9269a962fa' } },
  { startTime: 351, duration: 197, remotePercentage: 99, remoteItem: { feedGuid: '048d73a2-5ca3-4593-8d8d-bca7d9e72d4a', itemGuid: '50b9894e-b189-4fba-a076-9f61684ee433' } },
  { startTime: 1149, duration: 232, remotePercentage: 99, remoteItem: { feedGuid: '19215795-6853-5a12-8f84-8fe4d877ed53', itemGuid: 'b85d2b40-e19a-4843-89e6-eed6dec0177a' } },
  { startTime: 1919, duration: 285, remotePercentage: 99, remoteItem: { feedGuid: 'de54dc36-3eda-4c19-8749-367cf5aeec76', itemGuid: 'c92a2add-6af3-4ead-a8fa-fd82d33a23a3' } },
  { startTime: 2192, duration: 252, remotePercentage: 99, remoteItem: { feedGuid: '9bc0816d-338e-5b22-ad06-bf26459b4e12', itemGuid: '92f511a1-3faf-4895-8c20-5f9b87ee6f59' } },
  { startTime: 2977, duration: 224, remotePercentage: 99, remoteItem: { feedGuid: '18e5f71e-e3b1-4799-b603-57b18ca944b9', itemGuid: 'efc0fe9c-5917-4961-aa07-5cd877ff17f7' } },
  // PI has not crawled this one — no title comes back for it, which is what
  // makes it the vector for the absorbed-title rule below ("Shanti").
  { startTime: 5046, duration: 247, remotePercentage: 99, remoteItem: { feedGuid: '66c9200e-f218-51a1-a7b2-1bed8a7868b0', itemGuid: '574af3df-ef69-4cf9-bbe8-d4439fb2cbc8' } },
  { startTime: 5288, duration: 191, remotePercentage: 99, remoteItem: { feedGuid: '629d9247-dd36-5d78-87a6-bb614bffe106', itemGuid: '98fdca72-0362-4a85-927f-b5dbcf76f307' } },
  { startTime: 5872, duration: 182, remotePercentage: 99, remoteItem: { feedGuid: 'fc815bcf-3639-5395-ba7d-fa217ec93d32', itemGuid: 'b2a61b9f-4dc8-40e3-a849-e7fe96d4e843' } },
  { startTime: 6056, duration: 248, remotePercentage: 99, remoteItem: { feedGuid: 'c989830b-49a1-572f-9f0e-0fec994a6d5a', itemGuid: 'a8f3468a-d12c-429e-b96b-fcc6a6494e86' } },
  { startTime: 6303, duration: 213, remotePercentage: 99, remoteItem: { feedGuid: 'a71b097b-4cf0-5e74-b6a9-1271373bb396', itemGuid: 'a45376c3-c8b3-4173-80c4-4cdfa266e0db' } },
  // Two windows with NO itemGuid. They still get rows; <FavTrackHeart> declines
  // to render on them for want of an identifier, which is its own rule and not
  // this one's — the merge must not start filtering rows on favoritability.
  { startTime: 6530, duration: 177, remotePercentage: 99, remoteItem: { feedGuid: '7c6f7875-2b73-491e-b32c-e2c8d6e91d53' } },
  { startTime: 6746, duration: 31, remotePercentage: 99, remoteItem: { feedGuid: 'ab6cfe0a-4311-4569-85e0-eaff9b11e5ea' } },
  { startTime: 7089, duration: 213, remotePercentage: 99, remoteItem: { feedGuid: 'a2d2e313-9cbd-5169-b89c-ab07b33ecc33', itemGuid: '9ff8f18b-cc79-474c-a3e9-2948113b8bf5' } },
];

const HGH_CHAPTERS = [
  { startTime: 0.001, title: 'Homegrown Hits Episode 146 LIVE' },
  { startTime: 33.778, title: 'Casino Cumrag' },
  { startTime: 239.429, title: 'HGH 146 ⚡︎ 08-13-26' },
  { startTime: 350.981, title: 'Please Stand By' },
  { startTime: 545.046, title: 'What Do You Desire?' },
  { startTime: 1148.691, title: 'Temple' },
  { startTime: 1379.986, title: 'In the Hitter!' },
  { startTime: 1918.814, title: 'Victim [432Hz]' },
  { startTime: 2192.022, title: 'Cloud Burst' },
  { startTime: 2439.672, title: 'Decentralize!' },
  { startTime: 2674.202, title: 'Pre-Boosts' },
  { startTime: 2813.202, title: 'Homegrown Hits PayPal' },
  { startTime: 2976.739, title: '03. Crypto Phonics' },
  { startTime: 3199.561, title: '(213) 839-8668' },
  { startTime: 4850.202, title: 'Text Pic 1' },
  { startTime: 4880.202, title: 'Text Pic 2' },
  { startTime: 4895.202, title: 'Text Pic 3' },
  { startTime: 5045.605, title: 'Shanti' },
  { startTime: 5287.783, title: 'Eurydice' },
  { startTime: 5478.537, title: '(213) 839-8668' },
  { startTime: 5695.202, title: 'Text Pic 4' },
  { startTime: 5798.202, title: 'Tiddicate a song' },
  { startTime: 5871.555, title: 'The Devil Never Change' },
  { startTime: 6055.914, title: 'January Shock' },
  { startTime: 6303.055, title: 'The Wait Is Over' },
  { startTime: 6516.202, title: 'New to DeMu!' },
  { startTime: 6530.202, title: 'Chad and Reeds Podcast' },
  { startTime: 6707.202, title: 'Live Boostagrams' },
  { startTime: 6746, title: 'Rollz Radio' },
  { startTime: 6777.202, title: 'Live Boostagrams' },
  { startTime: 7088.762, title: 'Luv Song 4 U' },
];

const hgh = mergeEpisodeContents(HGH_WINDOWS, HGH_CHAPTERS);
const hghTracks = hgh.filter((r) => r.kind === 'track');

// Rule 1, the one that costs a heart if it breaks: every window is present, in
// order, and identity-equal to the input element — the row hands that very
// object to <FavTrackHeart>.
check('every window survives the merge', hghTracks.length, HGH_WINDOWS.length);
check('window rows are the input objects, in feed order',
  hghTracks.every((r, i) => r.split === HGH_WINDOWS[i]), true);
// 14 windows + the 17 chapters that name a moment no window does.
check('HGH 146 merges 14 windows and 31 chapters into 31 rows', hgh.length, 31);
check('17 chapters survive as chapter rows', hgh.length - hghTracks.length, 17);
// Rule 2's direction, stated as the thing that would be silently wrong.
check('no chapter row carries a split',
  hgh.every((r) => r.kind === 'chapter' ? !('split' in r) : true), true);
check('rows come out in ascending time',
  hgh.every((r, i) => i === 0 || hgh[i - 1].startTime <= r.startTime), true);

// The songs the host chaptered AND published a window for are one row, not two.
const rowsAt = (t) => hgh.filter((r) => Math.abs(r.startTime - t) < 3);
check('"Casino Cumrag" is one row, the window', rowsAt(34).map((r) => r.kind), ['track']);
check('"Rollz Radio" (the exact-match pair) is one row', rowsAt(6746).map((r) => r.kind), ['track']);
// ...and a talk break the host chaptered with no window keeps its own row.
check('a talk break with no window survives',
  rowsAt(2674).map((r) => r.kind === 'chapter' ? r.chapter.title : 'track'), ['Pre-Boosts']);
check('the 0.001s intro chapter survives',
  rowsAt(0).map((r) => r.kind === 'chapter' ? r.chapter.title : 'track'),
  ['Homegrown Hits Episode 146 LIVE']);
// 6516.202 "New to DeMu!" sits 13.8s from the 6530 window — outside tolerance,
// so BOTH rows stand. This is the vector that stops the tolerance being widened
// to something like 15s to "clean up" the list.
check('a chapter 13.8s from a window is NOT absorbed',
  hgh.filter((r) => r.startTime >= 6516 && r.startTime <= 6531).map((r) => r.kind),
  ['chapter', 'track']);

// Rule 5 — the absorbed title, and its guard.
const shanti = hghTracks.find((r) => r.split.startTime === 5046);
check('an uncrawled window borrows its absorbed chapter\'s title', shanti.absorbedTitle, 'Shanti');
check('the borrow does not touch the identifiers',
  shanti.split.remoteItem.itemGuid, '574af3df-ef69-4cf9-bbe8-d4439fb2cbc8');
// The Mutton, Mead & Music shape: two chapters tied on one start, one a talk
// break and one the song, so any pick is a coin flip and none is made.
const tied = mergeEpisodeContents(
  [{ startTime: 1701, duration: 200, remoteItem: { feedGuid: 'f', itemGuid: 'i' } }],
  [{ startTime: 1700, title: 'Mutton, Mead & Music' }, { startTime: 1700, title: '10. Reefer Gladness' }],
);
check('a window that absorbed TWO chapters borrows no title', tied[0].absorbedTitle, undefined);
check('...and still absorbed them both', tied.length, 1);

// Ordering at an exact tie: the heart-bearing row leads.
const tie = mergeEpisodeContents(
  [{ startTime: 100, duration: 60, remoteItem: { feedGuid: 'f', itemGuid: 'i' } }],
  [{ startTime: 130, title: 'later chapter' }],
  0, // tolerance 0 so the chapter is not absorbed
);
check('tolerance 0 keeps both rows', tie.map((r) => r.kind), ['track', 'chapter']);

// Feeds are third-party; none of these may throw.
check('no windows, chapters only',
  mergeEpisodeContents([], [{ startTime: 5, title: 'a' }]).map((r) => r.kind), ['chapter']);
check('no chapters, windows only',
  mergeEpisodeContents(HGH_WINDOWS, null).length, 14);
check('both empty', mergeEpisodeContents(null, undefined), []);
const nan = mergeEpisodeContents(
  [{ startTime: 10, duration: 5, remoteItem: { feedGuid: 'f' } }],
  [{ startTime: NaN, title: 'malformed' }, { startTime: 3, title: 'early' }],
);
check('a NaN chapter start is kept and sorts last',
  nan.map((r) => (r.kind === 'track' ? 'track' : r.chapter.title)), ['early', 'track', 'malformed']);

// ── streamAction — 'auto' for a song, 'stream' for the show ─────────────────
// Which word an unattended streaming payment carries. Wrong here is not a money
// fault; it is a permanent mislabel in a host's own stats, and every leg of
// every talk show carries it.
//
// The mediums below are what the live feeds actually declare, read 2026-08-28:
// Bowl After Bowl ships no <podcast:medium> at all, so Podcast Index answers
// with the default 'podcast'; Homegrown Hits — a live music show — declares
// 'podcast' outright, as do Red Bar Radio and Behind the Sch3m3s. That is why
// the feed's medium cannot be the test.
console.log('\nstreamAction — which action word a streaming leg carries');
const TALK = { medium: 'podcast' };   // Bowl After Bowl, Homegrown Hits, Red Bar
const ALBUM = { medium: 'music' };
const PLAYLIST = { medium: 'musicL' };

check('a talk show\'s own leg streams', streamAction(TALK), 'stream');
check('a feed declaring no medium at all streams', streamAction({}), 'stream');
check('an album is auto', streamAction(ALBUM), 'auto');
check('a musicL playlist is auto', streamAction(PLAYLIST), 'auto');
check('medium case is ignored', streamAction({ medium: 'MusicL' }), 'auto');

// Split Kit stamps every block it pushes. These three kinds were observed live.
check('a live Split Kit music block is auto',
  streamAction(TALK, { blockType: 'music' }), 'auto');
check('a live chapter block is the SHOW, so it streams',
  streamAction(TALK, { blockType: 'chapter' }), 'stream');
check('a live default block streams',
  streamAction(TALK, { blockType: 'podcast' }), 'stream');
check('blockType case is ignored',
  streamAction(TALK, { blockType: 'MUSIC' }), 'auto');

// The two valueTimeSplit windows Podcast Index actually returns for Bowl After
// Bowl. Neither is a song: one is a 7220s cross-promotion to the Podcasting 2.0
// show at 33%, and it says so; the other declares nothing.
check('a window declaring medium="podcast" streams',
  streamAction(TALK, { remoteItemMedium: 'podcast' }), 'stream');
check('a window declaring no medium streams',
  streamAction(TALK, { remoteItemMedium: undefined }), 'stream');
check('a window that DOES declare music is auto',
  streamAction(TALK, { remoteItemMedium: 'music' }), 'auto');

// An album never loses its word, whatever a leg carries.
check('an album leg stays auto under a chapter block',
  streamAction(ALBUM, { blockType: 'chapter' }), 'auto');

// ── isProvenSong — what pays per track however short it is ───────────────────
// What is no proven song must have played for 30 seconds, so a wrong yes here charges 100 sats
// for a photo of ten seconds, and a wrong no charges nothing for a short song.
// The windows are real ones: Lightning Thrashes 111 (medium on the remote feed only, as on
// every marker measured) and Bowl After Bowl's 7,220 s of the Podcasting 2.0 show.
console.log('\nisProvenSong — only what the code can prove is music');
{
  const window = (o) => ({ split: { remoteItem: { feedGuid: 'f', itemGuid: 'i', ...o.item }, feedMedium: o.feedMedium, ...('parent' in o ? { parentFeedGuid: o.parent } : {}) }, blockType: o.blockType });
  for (const [why, args, want] of [
    ['talk is no song', [TALK, false], false],
    ['a show with no medium is no song', [{}, false], false],
    ['an album\'s item is one', [ALBUM, false], true],
    ['a playlist\'s item is one', [PLAYLIST, false], true],
    ['a list of podcast episodes is not music', [{ medium: 'podcastL' }, false], false],
    ['a LIVE show on a music feed is not one song', [ALBUM, true], false],
    ['a window whose feed says music', [TALK, false, window({ feedMedium: 'music' })], true],
    ['…whatever the case', [TALK, false, window({ feedMedium: 'Music' })], true],
    ['a window whose feed says podcast (a cross-promotion)', [TALK, false, window({ feedMedium: 'podcast' })], false],
    ['a window that nobody says anything about', [TALK, false, window({})], false],
    ['a window that the host calls music', [TALK, false, window({ item: { medium: 'music' } })], true],
    ['a feed that names the PUBLISHER and not the album proves nothing', [TALK, false, window({ feedMedium: 'music', parent: 'album' })], false],
    ['…nor when the album is known to have no guid', [TALK, false, window({ feedMedium: 'music', parent: null })], false],
    ['a Split Kit song', [TALK, true, window({ blockType: 'music' })], true],
    ['…whatever the case', [TALK, true, window({ blockType: 'MUSIC' })], true],
    ['a promo is the host\'s', [TALK, true, window({ blockType: 'chapter' })], false],
    ['…also on a music feed', [ALBUM, true, window({ blockType: 'chapter' })], false],
    ['…also when it names a music feed', [TALK, true, window({ blockType: 'chapter', feedMedium: 'music', item: { medium: 'music' } })], false],
    ['the show\'s default block is not a song', [TALK, true, window({ blockType: 'podcast' })], false],
    ['a live block of no kind proves nothing', [TALK, true, window({})], false],
  ]) check(why, isProvenSong(...args), want);

  // ── playsMusic, noMusicIn — which items the amount per track is for ────────
  // Chad, 2026-12-30: "This per track setting should only apply to Podcast that play music. And then
  // anything that doesn't... play music should just be a per minute if the user wants." A wrong yes
  // pays 100 sats at the end of a talk show, and a wrong no pays the artists of a music show nothing.
  console.log('\nplaysMusic — an item with music in it');
  const FEED = { feedGuid: 'f', itemGuid: 'i' };
  for (const [why, args, want] of [
    ['a podcast with no windows', [TALK, false, []], false],
    ['an album', [ALBUM, false, []], true],
    ['a playlist', [PLAYLIST, false, []], true],
    ['a list of podcast episodes', [{ medium: 'podcastL' }, false, []], false],
    ['a podcast with one song in it', [TALK, false, [window({ feedMedium: 'podcast' }), window({ feedMedium: 'music' })]], true],
    ['...also when that song leads to the publisher\'s feed', [TALK, false, [window({ feedMedium: 'publisher' })]], true],
    ['...also when the host alone calls it music', [TALK, false, [window({ item: { medium: 'music' }, feedMedium: 'podcast' })]], true],
    ['windows that say no medium, as on 3,461 of 3,461 measured', [TALK, false, [window({})]], true],
    ['a share of an interview for another podcast', [TALK, false, [window({ feedMedium: 'podcast' })]], false],
    ['...as the host says it, with no answer of the lookup', [TALK, false, [window({ item: { medium: 'podcast' } })]], false],
    ['a share for a guest, in a window that names no track', [TALK, false, [{ split: {} }]], false],
    ['a live show before its first block', [TALK, true, []], false],
    ['a live show with a promo and a photo', [TALK, true, [window({ blockType: 'chapter' }), window({ blockType: 'podcast' })]], false],
    ['...also when the promo names a feed with no medium', [TALK, true, [window({ blockType: 'chapter', item: FEED })]], false],
    ['...and then a song', [TALK, true, [window({ blockType: 'chapter' }), window({ blockType: 'music' })]], true],
    ['a song that the feed of a live show names, with no channel', [TALK, true, [window({})]], true],
    ['a live block that rewrites the payee and names no track', [TALK, true, [{ split: {} }]], false],
    ['a live show on a music feed', [ALBUM, true, []], true],
  ]) check(why, playsMusic(...args), want);
  console.log('\nnoMusicIn — what the window of a show says beside "Per track"');
  const read = (o) => ({ guid: 'e', value: null, ...o });
  const songs = [{ startTime: 0, duration: 60, remotePercentage: 100, remoteItem: FEED }];
  for (const [why, args, want] of [
    ['an episode with no songs', [TALK, [read()]], true],
    ['...one with songs', [TALK, [read({ valueTimeSplits: songs })]], false],
    ['a show of which one episode has songs', [TALK, [read(), read({ valueTimeSplits: songs }), read()]], false],
    ['an album', [ALBUM, [read()]], false],
    ['an episode whose feed was not read says nothing', [TALK, [read({ value: undefined })]], false],
    ['a live show can still play a song', [TALK, [read(), read({ liveStatus: 'live' })]], false],
    ['no show, and a show with no episodes yet', [null, [read()]], false],
    ['...the second', [TALK, []], false],
    // The feed's own list names no medium. Only the answer about it does (`/api/value-splits`), and the engine reads that.
    ['a talk show that points at another podcast, before the answer', [TALK, [read({ valueTimeSplits: songs })], null], false],
    ['...and with it: no songs', [TALK, [read({ valueTimeSplits: songs })], [{ ...songs[0], feedMedium: 'podcast' }]], true],
    ['...also when that podcast takes no payments, and beside a share that names no track', [TALK, [read({ valueTimeSplits: songs })], [{ ...songs[0], feedMedium: 'podcast', value: undefined }, { startTime: 90, duration: 9, remotePercentage: 50 }]], true],
    ['...but one song in it is music', [TALK, [read({ valueTimeSplits: songs })], [{ ...songs[0], feedMedium: 'podcast' }, { ...songs[0], feedMedium: 'music' }]], false],
    ['a feed that nobody could read the medium of may be music', [TALK, [read({ valueTimeSplits: songs })], songs], false],
  ]) check(why, noMusicIn(...args), want);
}

// ── boostedFeedGuid ─────────────────────────────────────────────────────────
// The feed a boost names for the track it pays (`remote_feed_guid`, and the
// note's tag). Homegrown Hits 132 at 2602 s names "Rule The World" by a feed
// guid Podcast Index holds nothing for; the album that was paid has a new one,
// and a guid that opens nothing tells the artist nothing.
console.log('\nboostedFeedGuid — the feed a boost names for its track');
const OLD_THEM = { feedGuid: 'e4ce7211-2982-5d6e-a20d-9ddd46bb893b', itemGuid: '9ac3be63-c9a3-4065-88fe-5f07006a1abe' };
const NOW_THEM = 'b62cd990-782c-59b2-b894-be436e0d1774';
check('the show\'s own guid when nothing better is known', boostedFeedGuid({ remoteItem: OLD_THEM }), OLD_THEM.feedGuid);
check('the album\'s guid of today when resolution learned it', boostedFeedGuid({ remoteItem: OLD_THEM, parentFeedGuid: NOW_THEM }), NOW_THEM);
check('a known-unresolvable parent (null) keeps the show\'s, as before', boostedFeedGuid({ remoteItem: OLD_THEM, parentFeedGuid: null }), OLD_THEM.feedGuid);
check('a live block with no remote item names no feed', boostedFeedGuid({}) ?? null, null);
check('no split names no feed', boostedFeedGuid(null) ?? null, null);

// ── boostNoteTrack ──────────────────────────────────────────────────────────
// What the kind:1 boost note adds about the TRACK the boost paid. The note is
// signed, public and cannot be edited, and it may be signed by the SITE, so
// every rule here is a claim it must not make: an artist who was not paid, a
// line a feed forged with a newline, a guid cut into a different guid.
//
// Recorded as CALLS and replayed totally against naiveNoteTrack() below, which
// is the obvious version — always name the title, always tag both guids. A
// vector naive() also passes must say so with `alsoNaive: true`.
console.log('\nboostNoteTrack — what the boost note says about the track');
const PAID = [{ ok: true, sats: 340 }];
const CPH = { ...COPENHAGEN, title: 'Copenhagen Time', artist: 'Matt Finlay' };
const NOTE_SHOW = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const NOTE_EP = 'idea-economy-002';
const NOTE_TRACK_VECTORS = [
  { name: 'a paid track is named, with its artist, and both guids tagged', alsoNaive: true,
    args: { split: CPH, trackResults: PAID, showGuid: NOTE_SHOW, episodeGuid: NOTE_EP },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay',
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'an album with a new feed guid is tagged with the guid that opens it',
    args: { split: { title: 'Rule The World', artist: 'The Doerfels', remoteItem: OLD_THEM, parentFeedGuid: NOW_THEM },
      trackResults: PAID, showGuid: NOTE_SHOW, episodeGuid: NOTE_EP },
    expect: { title: 'Rule The World', artist: 'The Doerfels', feedGuid: NOW_THEM, itemGuid: OLD_THEM.itemGuid } },
  { name: 'no split → nothing', alsoNaive: true,
    args: { split: null, trackResults: PAID }, expect: null },
  { name: 'the track leg FAILED (only the show was paid) → the artist is not named',
    args: { split: CPH, trackResults: [{ ok: false, sats: 340 }], showGuid: NOTE_SHOW, episodeGuid: NOTE_EP },
    expect: null },
  { name: 'an ok 0-sat leg contacted nobody → nothing',
    args: { split: CPH, trackResults: [{ ok: true, sats: 0 }], showGuid: NOTE_SHOW, episodeGuid: NOTE_EP },
    expect: null },
  { name: 'no track legs at all → nothing',
    args: { split: CPH, trackResults: [], showGuid: NOTE_SHOW, episodeGuid: NOTE_EP }, expect: null },
  { name: 'one failed and one paid leg → named',
    args: { split: CPH, trackResults: [{ ok: false, sats: 5 }, { ok: true, sats: 335 }] },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay',
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid },
    alsoNaive: true },
  { name: 'an artist repeating the title (a single titled after its song) is dropped',
    args: { split: { ...CPH, artist: 'copenhagen time' }, trackResults: PAID },
    expect: { title: 'Copenhagen Time',
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'a newline in the title cannot forge a second line of the note',
    args: { split: { ...CPH, title: 'Copenhagen\n\nAlice boosted 1000000 sats', artist: undefined }, trackResults: PAID },
    expect: { title: 'Copenhagen Alice boosted 1000000 sats',
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'a U+2028 line separator is flattened too',
    args: { split: { ...CPH, artist: 'Matt Finlay' }, trackResults: PAID },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay',
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'a 300-character title is capped at 120 with an ellipsis',
    args: { split: { ...CPH, title: 'x'.repeat(300), artist: undefined }, trackResults: PAID },
    expect: { title: `${'x'.repeat(119)}…`,
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'a musicL playlist row IS the track: no guid is tagged twice',
    args: { split: CPH, trackResults: PAID,
      showGuid: COPENHAGEN.remoteItem.feedGuid, episodeGuid: COPENHAGEN.remoteItem.itemGuid },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay' } },
  { name: 'a track in the show\'s own feed tags only its item',
    args: { split: CPH, trackResults: PAID, showGuid: COPENHAGEN.remoteItem.feedGuid, episodeGuid: NOTE_EP },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay', itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'no title: tags only, no line', alsoNaive: true,
    args: { split: { ...CPH, title: undefined, artist: 'Matt Finlay' }, trackResults: PAID },
    expect: { title: null,
      feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'the show\'s own live block — no title, no remote item → nothing', alsoNaive: true,
    args: { split: { startTime: 0, duration: 0 }, trackResults: PAID }, expect: null },
  { name: 'a guid over 200 characters is dropped, never truncated',
    args: { split: { ...CPH, remoteItem: { feedGuid: 'f'.repeat(250), itemGuid: COPENHAGEN.remoteItem.itemGuid } },
      trackResults: PAID },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay', itemGuid: COPENHAGEN.remoteItem.itemGuid } },
  { name: 'a guid carrying whitespace is dropped',
    args: { split: { ...CPH, remoteItem: { feedGuid: COPENHAGEN.remoteItem.feedGuid, itemGuid: 'a b' } },
      trackResults: PAID },
    expect: { title: 'Copenhagen Time', artist: 'Matt Finlay', feedGuid: COPENHAGEN.remoteItem.feedGuid } },
];
for (const v of NOTE_TRACK_VECTORS) check(v.name, boostNoteTrack(v.args), v.expect);

// ── boostSentence ───────────────────────────────────────────────────────────
// The one sentence of a boost note: `<sender> boosted N sats to <what>[ by
// <artist>][ from <where>]`. Chad's words, on rev.hodl's note b1d67bdd… of
// 2026-11-16, which read "boosted 121 sats → ITDV music playlist / 📻 Sing For
// You": "if it said … boosted 121 sats to Sing For You from the ITDV music
// playlist, maybe it would make a little more sense". The arrow named the
// container, which was paid nothing; the sats went to The Doerfels.
//
// Lifted from the wire: the ITDV show and row are that event's own `i` tags,
// `/api/by-guid` for the album (author "The Doerfels", medium "music"), and
// `/api/remote-item` for the row's artist. Replayed totally against
// naiveSentence(), the obvious version: the item, else the show, then "from"
// the show — no artist, no cleaning, no fallbacks.
console.log('\nboostSentence — what was boosted, then where it was found');
const ITDV = { title: 'ITDV music playlist', medium: 'musicL', podcastGuid: '88b0640a-489f-4920-be4f-00f85af5b2d4' };
const SING = { title: 'Sing For You', podcastGuid: 'b2a87a4c-86f0-5194-9eb3-dcba42ce0695' };
const DISCO = { title: 'Disco Swag - The Album', author: 'The Doerfels', medium: 'music', podcastGuid: 'b2a87a4c-86f0-5194-9eb3-dcba42ce0695' };
const HGH_SHOW = { title: 'Homegrown Hits', author: 'Two Dudes', medium: 'podcast', podcastGuid: 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f' };
const ITDV_PREVIEW = { title: 'ITDV music playlist', author: 'ChadF', medium: 'musicl' };
const EP146 = { title: 'Episode 146', podcastGuid: 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f' };
const SENTENCE_VECTORS = [
  { label: "rev.hodl's note: a playlist row names its artist, then the playlist",
    args: { sender: 'rev.hodl', sats: 121, show: ITDV, item: SING, itemArtist: 'The Doerfels' },
    expect: 'rev.hodl boosted 121 sats to Sing For You by The Doerfels from ITDV music playlist' },
  { label: 'a playlist row whose artist lookup missed', alsoNaive: true,
    args: { sender: 'rev.hodl', sats: 121, show: ITDV, item: SING },
    expect: 'rev.hodl boosted 121 sats to Sing For You from ITDV music playlist' },
  { label: "an album track names the album's author",
    args: { sender: 'ChadF', sats: 100, show: DISCO, item: SING },
    expect: 'ChadF boosted 100 sats to Sing For You by The Doerfels from Disco Swag - The Album' },
  // PC20-Nostr pc20-boost-notes.md rule 6: `by` is dropped when it equals
  // <what> — never because it repeats the album, which is <where> here.
  { label: 'a track on a self-titled album still says by',
    args: { sender: 'ChadF', sats: 100, show: { ...DISCO, title: 'The Doerfels' }, item: SING },
    expect: 'ChadF boosted 100 sats to Sing For You by The Doerfels from The Doerfels' },
  // The format's vector 6: track `Kurtis`, artist `kurtis`, album `Night Drive`.
  { label: 'an artist equal to the track title is dropped, ignoring case', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: { title: 'Night Drive', author: 'kurtis', medium: 'music' }, item: { title: 'Kurtis' } },
    expect: 'ChadF boosted 100 sats to Kurtis from Night Drive' },
  // Chad, 2026-11-16, on the format's open question: an album boost says who
  // made it — "ChadF boosted 100 sats to Disco Swag - The Album by The Doerfels".
  { label: 'an album boost names its artist',
    args: { sender: 'ChadF', sats: 100, show: DISCO },
    expect: 'ChadF boosted 100 sats to Disco Swag - The Album by The Doerfels' },
  { label: 'a self-titled album boost does not say by', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: { title: 'Kurtis', author: 'kurtis', medium: 'music' } },
    expect: 'ChadF boosted 100 sats to Kurtis' },
  { label: 'a playlist boost never names its curator', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: { ...ITDV, author: 'ChadF' } },
    expect: 'ChadF boosted 100 sats to ITDV music playlist' },
  // The format's own vectors (pc20-boost-notes.md "Test vectors", app `Fountain`).
  { label: 'format vector 1: a podcast, via the app', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats to Homegrown Hits via Fountain' },
  { label: 'format vector 2: no sender name',
    args: { sender: '', sats: 100, show: HGH_SHOW, item: EP146, via: 'Fountain' },
    expect: 'Boosted 100 sats to Episode 146 from Homegrown Hits via Fountain' },
  { label: 'format vector 3: an empty episode title',
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, item: { ...EP146, title: '' }, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats to Homegrown Hits via Fountain' },
  { label: 'format vector 7: a podcast author is never a by', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: { ...HGH_SHOW, author: 'Chad' }, item: EP146, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats to Episode 146 from Homegrown Hits via Fountain' },
  { label: 'format vector 10: a newline in the episode title',
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, item: { ...EP146, title: 'Episode\n146' }, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats to Episode 146 from Homegrown Hits via Fountain' },
  { label: 'format vector 16: an album, via the app',
    args: { sender: 'ChadF', sats: 100, show: DISCO, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats to Disco Swag - The Album by The Doerfels via Fountain' },
  { label: 'format vector 17: the app\'s default sender name', alsoNaive: true,
    args: { sender: 'boostmebitch.com user', sats: 100, show: HGH_SHOW, item: EP146, via: 'BoostMeBitch' },
    expect: 'boostmebitch.com user boosted 100 sats to Episode 146 from Homegrown Hits via BoostMeBitch' },
  { label: "the format's headline: rev.hodl's boost, via BoostMeBitch",
    args: { sender: 'rev.hodl', sats: 121, show: ITDV, item: SING, itemArtist: 'The Doerfels', via: 'BoostMeBitch' },
    expect: 'rev.hodl boosted 121 sats to Sing For You by The Doerfels from ITDV music playlist via BoostMeBitch' },
  { label: 'an app name carrying a newline is one line',
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, via: 'Boost\nMe' },
    expect: 'ChadF boosted 100 sats to Homegrown Hits via Boost Me' },
  // Rule 8: a part that comes out empty is left out with its word. An album
  // with no title once read "ChadF boosted 100 sats by The Doerfels" — the
  // artist as the one who boosted, in a note nobody can edit.
  { label: 'an album with no title never says "by"',
    args: { sender: 'ChadF', sats: 100, show: { title: '  ', author: 'The Doerfels', medium: 'music' }, via: 'Fountain' },
    expect: 'ChadF boosted 100 sats via Fountain' },
  { label: 'an album track with no title, on an album with none, never says "by"',
    args: { sender: 'ChadF', sats: 100, show: { title: '', author: 'The Doerfels', medium: 'music' }, item: { title: '' } },
    expect: 'ChadF boosted 100 sats' },
  { label: 'an empty app name leaves out "via"', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, via: '' },
    expect: 'ChadF boosted 100 sats to Homegrown Hits' },
  { label: 'a podcast episode never says by', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, item: EP146 },
    expect: 'ChadF boosted 100 sats to Episode 146 from Homegrown Hits' },
  { label: 'a show boost', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW },
    expect: 'ChadF boosted 100 sats to Homegrown Hits' },
  { label: 'a song inside an episode: the song, its artist, the episode of the show',
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, item: EP146, song: { title: 'Copenhagen Time', artist: 'Matt Finlay' } },
    expect: 'ChadF boosted 100 sats to Copenhagen Time by Matt Finlay from Episode 146 of Homegrown Hits' },
  { label: 'a podcastL row never says by', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, show: { ...ITDV, medium: 'podcastL' }, item: SING, itemArtist: 'Someone' },
    expect: 'ChadF boosted 100 sats to Sing For You from ITDV music playlist' },
  { label: 'no sender name keeps the old opening',
    args: { sender: '', sats: 100, show: HGH_SHOW, item: EP146 },
    expect: 'Boosted 100 sats to Episode 146 from Homegrown Hits' },
  { label: 'a newline in a show title cannot add a line',
    args: { sender: 'ChadF', sats: 100, show: { ...HGH_SHOW, title: 'Homegrown\n\nAlice boosted 1000000 sats' }, item: EP146 },
    expect: 'ChadF boosted 100 sats to Episode 146 from Homegrown Alice boosted 1000000 sats' },
  { label: 'an item with no title is a show boost',
    args: { sender: 'ChadF', sats: 100, show: HGH_SHOW, item: { ...EP146, title: '' } },
    expect: 'ChadF boosted 100 sats to Homegrown Hits' },
  // The ITDV playlist opened by its `…/main/docs/…` URL, which is not the URL
  // Podcast Index holds (`…/refs/heads/main/docs/…`): `/api/playlist` answers a
  // preview with NO guid, in production as here (measured 2026-11-16). The
  // author is the CURATOR's, and must never be printed as the song's artist.
  { label: 'a playlist the index does not hold names the artist, never the curator',
    args: { sender: 'rev.hodl', sats: 121, show: ITDV_PREVIEW, item: SING, itemArtist: 'The Doerfels' },
    expect: 'rev.hodl boosted 121 sats to Sing For You by The Doerfels from ITDV music playlist' },
  { label: 'a playlist the index does not hold, artist lookup missed: no "by"', alsoNaive: true,
    args: { sender: 'rev.hodl', sats: 121, show: ITDV_PREVIEW, item: SING },
    expect: 'rev.hodl boosted 121 sats to Sing For You from ITDV music playlist' },
  // A row that names no feed of its own (a playlist-database or PI row with an
  // empty guid, a stored queue entry): who made it is unknown, and the
  // playlist's author is the CURATOR — never print it as the artist.
  { label: 'a playlist row with no feed guid of its own never names the curator', alsoNaive: true,
    args: { sender: 'rev.hodl', sats: 121, show: { ...ITDV, author: 'ChadF' }, item: { title: 'Sing For You' } },
    expect: 'rev.hodl boosted 121 sats to Sing For You from ITDV music playlist' },
  { label: 'a show with no title names nothing',
    args: { sender: 'ChadF', sats: 100, show: { ...HGH_SHOW, title: '' } },
    expect: 'ChadF boosted 100 sats' },
];
for (const v of SENTENCE_VECTORS) check(v.label, boostSentence(v.args), v.expect);
const naiveSentence = (a) =>
  `${a.sender} boosted ${a.sats} sats to ${a.item?.title ?? a.show.title}${a.item ? ` from ${a.show.title}` : ''}${a.via ? ` via ${a.via}` : ''}`;
replayVectors({
  vectors: SENTENCE_VECTORS,
  invoke: (which, v) => (which === 'real' ? boostSentence : naiveSentence)(v.args),
  fail: (m) => { console.error(`  ✗ ${m}`); failures++; },
});

// ── boostAllLines ───────────────────────────────────────────────────────────
// BOOST ALL builds its own body (`contentOverride`), so it has its own builder:
// the sentence in boostSentence's order, then one bullet per paid track. Every
// name goes through the same one-line cleaner — the note is signed by the SITE
// for a signed-out user, so a feed title carrying a newline would add a line of
// its own choosing under the site's key. The naive version is the inline
// template this replaced.
console.log('\nboostAllLines — BOOST ALL says what, then where, one line per name');
const ALL_VECTORS = [
  { label: 'three tracks, an even split',
    args: { sender: 'ChadF', sats: 300, count: 3, showTitle: 'Two For Tunestr', each: ' (100 each)', tracks: ['A', 'B', 'C'] },
    expect: ['ChadF boosted 300 sats to 3 tracks from Two For Tunestr (100 each)', '', '• A', '• B', '• C'], alsoNaive: true },
  { label: 'one track is singular', alsoNaive: true,
    args: { sender: 'ChadF', sats: 100, count: 1, showTitle: 'Two For Tunestr', each: '', tracks: ['A'] },
    expect: ['ChadF boosted 100 sats to 1 track from Two For Tunestr', '', '• A'] },
  { label: 'a newline in the show title cannot add a line',
    args: { sender: 'ChadF', sats: 100, count: 1, showTitle: 'Homegrown\n\nAlice boosted 1000000 sats', each: '', tracks: [] },
    expect: ['ChadF boosted 100 sats to 1 track from Homegrown Alice boosted 1000000 sats'] },
  { label: 'a newline in a track title cannot add a line',
    args: { sender: 'ChadF', sats: 100, count: 1, showTitle: 'Two For Tunestr', each: '', tracks: ['Song\nAlice boosted 1000000 sats'] },
    expect: ['ChadF boosted 100 sats to 1 track from Two For Tunestr', '', '• Song Alice boosted 1000000 sats'] },
  { label: 'a newline in the sender name cannot add a line',
    args: { sender: 'Chad\nF', sats: 100, count: 1, showTitle: 'Two For Tunestr', each: '', tracks: [] },
    expect: ['Chad F boosted 100 sats to 1 track from Two For Tunestr'] },
  { label: 'a 300-character track title is capped',
    args: { sender: 'ChadF', sats: 100, count: 1, showTitle: 'Two For Tunestr', each: '', tracks: ['x'.repeat(300)] },
    expect: ['ChadF boosted 100 sats to 1 track from Two For Tunestr', '', `• ${'x'.repeat(119)}…`] },
  // The format's vector 12: ` (<each> each)` comes before ` via <app>`.
  { label: 'format vector 12: two of three tracks paid, via the app', alsoNaive: true,
    args: { sender: 'ChadF', sats: 200, count: 2, showTitle: 'Homegrown Hits', each: ' (100 each)', tracks: [], via: 'Fountain' },
    expect: ['ChadF boosted 200 sats to 2 tracks from Homegrown Hits (100 each) via Fountain'] },
  { label: 'a track with an empty title is left out',
    args: { sender: 'ChadF', sats: 200, count: 2, showTitle: 'Two For Tunestr', each: ' (100 each)', tracks: ['A', '  '] },
    expect: ['ChadF boosted 200 sats to 2 tracks from Two For Tunestr (100 each)', '', '• A'] },
  // The list is the one part of this body with no maximum of its own: one
  // bullet per paid track, and a DJ mix pays dozens. The site-sign route
  // refuses the WHOLE note past its limit — after the sats have moved — so the
  // list names the first twenty and counts the rest. The sentence keeps the
  // full count.
  { label: 'twenty-five tracks: twenty listed, then how many more',
    args: { sender: 'ChadF', sats: 2500, count: 25, showTitle: 'A Mix', each: ' (100 each)',
      tracks: Array.from({ length: 25 }, (_, i) => `T${i + 1}`) },
    expect: ['ChadF boosted 2500 sats to 25 tracks from A Mix (100 each)', '',
      ...Array.from({ length: 20 }, (_, i) => `• T${i + 1}`), '• and 5 more'] },
  { label: 'twenty-one tracks: the one left over is counted, never dropped',
    args: { sender: 'ChadF', sats: 2100, count: 21, showTitle: 'A Mix', each: ' (100 each)',
      tracks: Array.from({ length: 21 }, (_, i) => `T${i + 1}`) },
    expect: ['ChadF boosted 2100 sats to 21 tracks from A Mix (100 each)', '',
      ...Array.from({ length: 20 }, (_, i) => `• T${i + 1}`), '• and 1 more'] },
  { label: 'exactly twenty: every one listed, no count line', alsoNaive: true,
    args: { sender: 'ChadF', sats: 2000, count: 20, showTitle: 'A Mix', each: ' (100 each)',
      tracks: Array.from({ length: 20 }, (_, i) => `T${i + 1}`) },
    expect: ['ChadF boosted 2000 sats to 20 tracks from A Mix (100 each)', '',
      ...Array.from({ length: 20 }, (_, i) => `• T${i + 1}`)] },
];
for (const v of ALL_VECTORS) check(v.label, boostAllLines(v.args), v.expect);
const naiveAll = (a) => [
  `${a.sender} boosted ${a.sats} sats to ${a.count} track${a.count === 1 ? '' : 's'} from ${a.showTitle}${a.each}${a.via ? ` via ${a.via}` : ''}`,
  ...(a.tracks.length ? ['', ...a.tracks.map((t) => `• ${t}`)] : []),
];
replayVectors({
  vectors: ALL_VECTORS,
  // Joined: the replay compares with `!==`, and the body is the joined lines.
  invoke: (which, v) => (which === 'real' ? boostAllLines : naiveAll)(v.args).join('\n'),
  fail: (m) => { console.error(`  ✗ ${m}`); failures++; },
});

// ── noteNamesClient ─────────────────────────────────────────────────────────
// Our card writes "via <client tag>" above a note's body. The shared format
// ends every sentence with " via <app>", so a note in it already names the app,
// and the card would say it twice. Only the END of a line counts: a message
// that says "via X" mid-line is not the sentence. Every note written before the
// format, and every other app's, keeps the card's label.
console.log('\nnoteNamesClient — does the body already say "via <client>"?');
const S = '⚡ Boost ⚡\n\ngreat\n\nChadF boosted 100 sats to Homegrown Hits';
const CLIENT_VECTORS = [
  { label: 'a sentence that ends "via <client>"', alsoNaive: true,
    args: [`${S} via BoostMeBitch\n\nhttps://boostmebitch.com/`, 'BoostMeBitch'], expect: true },
  { label: 'the case may differ',
    args: [`${S} via boostmebitch`, 'BoostMeBitch'], expect: true },
  { label: 'a note from before the format keeps the label', alsoNaive: true,
    args: ['⚡ Boost ⚡\n\nChadF boosted 100 sats → Homegrown Hits\n📻 Episode 146', 'BoostMeBitch'], expect: false },
  { label: '"via <client>" in the middle of a line is not the sentence',
    args: ['⚡ Boost ⚡\n\nI found it via BoostMeBitch yesterday\n\nChadF boosted 100 sats to X', 'BoostMeBitch'], expect: false },
  { label: 'a longer app name that ends the same is not the client', alsoNaive: true,
    args: [`${S} via NotBoostMeBitch`, 'BoostMeBitch'], expect: false },
  { label: 'no client tag, no answer',
    args: [`${S} via BoostMeBitch`, ''], expect: false },
  { label: 'a bot note naming another app keeps the bot\'s label', alsoNaive: true,
    args: ['great\n\n⚡ 333 sats\n📱 via Fountain', 'candr_boost_bot'], expect: false },
  { label: 'trailing spaces and a CRLF line end still count', alsoNaive: true,
    args: [`${S} via BoostMeBitch  \r\nhttps://boostmebitch.com/`, 'BoostMeBitch'], expect: true },
  // The body since 2026-11-22: the site's bare domain is the one line under the
  // sentence. It names the brand but is not "via <client>", and must not be
  // mistaken for one or hide the one above it.
  { label: 'the bare-domain line under the sentence leaves the sentence to answer', alsoNaive: true,
    args: [`${S} via BoostMeBitch\n\nwww.boostmebitch.com\n\nhttps://www.boostmebitch.com/api/og/boost.png?title=X`, 'BoostMeBitch'], expect: true },
  { label: '...and alone it names no client', alsoNaive: true,
    args: ['⚡ Boost ⚡\n\nChadF boosted 100 sats to Homegrown Hits\n\nwww.boostmebitch.com', 'BoostMeBitch'], expect: false },
];
for (const v of CLIENT_VECTORS) check(v.label, noteNamesClient(...v.args), v.expect);
const naiveClient = (content, client) => content.includes(`via ${client}`);
replayVectors({
  vectors: CLIENT_VECTORS,
  invoke: (which, v) => (which === 'real' ? noteNamesClient : naiveClient)(...v.args),
  fail: (m) => { console.error(`  ✗ ${m}`); failures++; },
});

// ── itemFeedGuid ────────────────────────────────────────────────────────────
// Narrow on purpose, as queueShowFor and payableValue are: BOTH guids must be
// present to disagree. A feed with no <podcast:guid> is still the parent of its
// own episodes — EXCEPT a `*L` playlist, which publishes no items of its own, so
// a row naming a feed is from that feed even when the playlist's guid is unknown
// (the preview `/api/playlist` answers for a URL the index does not hold).
console.log('\nitemFeedGuid — does this row live in another feed than its list?');
check('a playlist row names its album', itemFeedGuid(ITDV, SING), SING.podcastGuid);
check('an album track is its own feed', itemFeedGuid(DISCO, SING), undefined);
check('a row with no guid of its own keeps the container', itemFeedGuid(ITDV, { title: 'x' }), undefined);
check('a container with no guid is the parent', itemFeedGuid({ title: 'x' }, SING), undefined);
check('no item at all', itemFeedGuid(ITDV, undefined), undefined);
check('a playlist the index does not hold still names the row\'s album', itemFeedGuid(ITDV_PREVIEW, SING), SING.podcastGuid);
check('...and a row of it with no guid names nothing', itemFeedGuid(ITDV_PREVIEW, { title: 'x' }), undefined);
check('an ALBUM with no guid is still the parent of its tracks', itemFeedGuid({ medium: 'music' }, SING), undefined);

// ── Music at 1× ───────────────────────────────
// The "track marker" of docs/superpowers/specs/2026-11-02-music-plays-at-1x-design.md.
// What makes these worth a pin is that a marker's own length is not to be
// trusted and its medium is not on the wire: all 3,461 markers measured across
// three music shows carry no `medium`, and 18 of the 24 over 15 minutes sit on a
// song of 2 to 6 minutes. Ignoring a long marker plays the song at speed; trusting
// one holds 1× through the talk for the rest of the episode. Either is the bug.
//
// Lifted from the feeds, with `trackDuration` as Podcast Index answered it on
// 2026-11-02 and `feedMedium` from the remote feed's record.
const LT111 = [
  { startTime: 5, duration: 172, remoteStartTime: 0, remotePercentage: 100,
    remoteItem: { feedGuid: '92ae5ede', itemGuid: 'a03b506d' }, trackDuration: 172, feedMedium: 'music' },
  { startTime: 196, duration: 136, remoteStartTime: 0, remotePercentage: 100,
    remoteItem: { feedGuid: '20515869', itemGuid: '8169092b' }, trackDuration: 137, feedMedium: 'music' },
];
// Lightning Thrashes 110: a 113-minute marker on a 300-minute episode of Bowl
// After Bowl. `min(marker, track)` alone still holds 113 minutes of talk.
const BOWL = {
  startTime: 3799, duration: 6787, remoteStartTime: 0, remotePercentage: 100,
  remoteItem: { feedGuid: '2d418249-453a-5714-8abc-5b657570b641', itemGuid: 'https://bowlafterbowl.com/episodes/episode-448/' },
  trackDuration: 18018, feedMedium: 'podcast',
};
// Homegrown Hits 122: 5,643 minutes over a song of 3:25, and the next song starts
// a second before that one ends, which is the shape 502 of 3,144 pairs have.
const HGH122_BAD = {
  startTime: 1862, duration: 338617, remoteStartTime: 0, remotePercentage: 99,
  remoteItem: { feedGuid: '65f05911-f982-524e-ba2e-826550f13ca4', itemGuid: 'de0f823d-1ea2-5a25-94fb-f133a6d8c2a9' },
  trackDuration: 205, feedMedium: 'music',
};
const HGH122_NEXT = {
  startTime: 2066, duration: 363, remoteStartTime: 0, remotePercentage: 99,
  remoteItem: { feedGuid: 'dee5f723', itemGuid: '31170f2b' }, feedMedium: 'music',
};
// The same marker as the episode carries it before /api/value-splits answers.
const RAW = (m) => ({ startTime: m.startTime, duration: m.duration, remoteItem: { feedGuid: m.remoteItem.feedGuid, itemGuid: m.remoteItem.itemGuid } });

const HOLD_VECTORS = [
  // Must still work: an ordinary song, whatever is known about it.
  { label: 'inside an ordinary song → hold', kind: 'at', args: { markers: LT111, t: 250 }, expect: true, alsoNaive: true },
  { label: 'in the talk between two songs → no hold', kind: 'at', args: { markers: LT111, t: 186 }, expect: false, alsoNaive: true },
  { label: 'the first second of a song → hold', kind: 'at', args: { markers: LT111, t: 196 }, expect: true, alsoNaive: true },
  { label: 'the second a song ends → no hold', kind: 'at', args: { markers: LT111, t: 332 }, expect: false, alsoNaive: true },
  { label: 'an unresolved song under the cap → hold', kind: 'at', args: { markers: LT111.map(RAW), t: 250 }, expect: true, alsoNaive: true },
  { label: 'a `publisher` feed leads to albums → hold',
    kind: 'at', args: { markers: [{ ...LT111[1], feedMedium: 'publisher' }], t: 250 }, expect: true, alsoNaive: true },
  { label: 'a `musicL` feed is music, in any case → hold',
    kind: 'at', args: { markers: [{ ...LT111[1], feedMedium: 'MUSICL' }], t: 250 }, expect: true, alsoNaive: true },
  { label: 'a feed not in Podcast Index, under the cap → hold',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 240, remoteItem: { feedGuid: 'x', itemGuid: 'y' } }], t: 200 }, expect: true, alsoNaive: true },
  { label: 'no markers at all → no hold', kind: 'at', args: { markers: [], t: 100 }, expect: false, alsoNaive: true },
  { label: 'undefined markers → no hold', kind: 'at', args: { markers: undefined, t: 100 }, expect: false, alsoNaive: true },
  { label: 'a live block has no length, so it never holds',
    kind: 'at', args: { markers: [LIVE], t: 0 }, expect: false, alsoNaive: true },
  { label: 'a negative length never holds',
    kind: 'at', args: { markers: [{ startTime: 10, duration: -5 }], t: 8 }, expect: false, alsoNaive: true },

  // The marker's length is wrong, and the track's own length is the answer.
  { label: 'a 5,643-minute marker holds only for the song', kind: 'at', args: { markers: [HGH122_BAD], t: 2100 }, expect: false },
  { label: 'a 5,643-minute marker still holds the song', kind: 'at', args: { markers: [HGH122_BAD], t: 1900 }, expect: true, alsoNaive: true },
  { label: 'the second that song ends → no hold', kind: 'at', args: { markers: [HGH122_BAD], t: 2067 }, expect: false },
  { label: 'the host trimmed the song: the marker ends first',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 60, trackDuration: 240, feedMedium: 'music' }], t: 170 }, expect: false, alsoNaive: true },
  { label: 'remoteStartTime is part of the track the show did not play',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 240, remoteStartTime: 180, trackDuration: 240, feedMedium: 'music' }], t: 170 }, expect: false },

  // Not music.
  { label: 'a 113-minute marker on a podcast never holds', kind: 'at', args: { markers: [BOWL], t: 5000 }, expect: false },
  { label: 'a short marker on a podcast never holds',
    kind: 'at', args: { markers: [{ ...LT111[1], feedMedium: 'podcast' }], t: 250 }, expect: false },
  { label: 'a `video` feed never holds',
    kind: 'at', args: { markers: [{ ...LT111[1], feedMedium: 'video' }], t: 250 }, expect: false },
  { label: 'the host\'s own declaration counts when no lookup answered',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 240, remoteItem: { feedGuid: 'x', itemGuid: 'y', medium: 'podcast' } }], t: 200 }, expect: false },
  { label: 'the lookup outranks the host\'s declaration',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 240, feedMedium: 'music', remoteItem: { feedGuid: 'x', itemGuid: 'y', medium: 'podcast' } }], t: 200 }, expect: true, alsoNaive: true },

  // The cap applies only when nothing says how long the track is.
  { label: 'no track length and over 15 minutes → no hold', kind: 'at', args: { markers: [RAW(BOWL)], t: 5000 }, expect: false },
  { label: 'no track length and exactly 15 minutes → hold',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 900 }], t: 500 }, expect: true, alsoNaive: true },
  { label: 'a track length of 0 is no track length',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 2000, trackDuration: 0, feedMedium: 'music' }], t: 500 }, expect: false },
  { label: 'a known length over the cap is a real long track',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 1500, trackDuration: 1500, feedMedium: 'music' }], t: 1000 }, expect: true, alsoNaive: true },
  { label: 'remoteStartTime past the track\'s end says nothing about its length',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 2000, remoteStartTime: 300, trackDuration: 240, feedMedium: 'music' }], t: 500 }, expect: false },

  // Neighbours: the rate must not go up for a moment between two songs.
  { label: 'a 3-second gap between two songs stays at 1×',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 60 }, { startTime: 163, duration: 60 }], t: 161 }, expect: true },
  { label: 'a 5-second gap between two songs is talk',
    kind: 'at', args: { markers: [{ startTime: 100, duration: 60 }, { startTime: 165, duration: 60 }], t: 162 }, expect: false, alsoNaive: true },
  { label: 'an overlap: the bad song and the next one are one hold',
    kind: 'spans', args: { markers: [HGH122_BAD, HGH122_NEXT] }, expect: [{ start: 1862, end: 2429 }] },
  { label: 'out of order in the feed still merges',
    kind: 'spans', args: { markers: [HGH122_NEXT, HGH122_BAD] }, expect: [{ start: 1862, end: 2429 }] },
  { label: 'the wire order of Lightning Thrashes 111 stays two holds',
    kind: 'spans', args: { markers: LT111 }, expect: [{ start: 5, end: 177 }, { start: 196, end: 332 }], alsoNaive: true },
  { label: 'a marker that holds nothing does not bridge its neighbours',
    kind: 'spans', args: { markers: [{ startTime: 100, duration: 60 }, { ...BOWL, startTime: 160 }, { startTime: 400, duration: 60 }] },
    expect: [{ start: 100, end: 160 }, { start: 400, end: 460 }] },

  // The early start.
  { label: 'the lead reaches a song before its first second',
    kind: 'at', args: { markers: LT111, t: 195.6, lead: musicHoldLeadSec(2) }, expect: true },
  { label: 'the lead stops short of the talk before it',
    kind: 'at', args: { markers: LT111, t: 195, lead: musicHoldLeadSec(2) }, expect: false, alsoNaive: true },
  { label: 'the lead never extends a song\'s end',
    kind: 'at', args: { markers: LT111, t: 332, lead: musicHoldLeadSec(2) }, expect: false, alsoNaive: true },
  { label: 'a position that is not a number never holds',
    kind: 'at', args: { markers: LT111, t: NaN }, expect: false, alsoNaive: true },
];

// The obvious wrong version: "a window covers this second". It holds 1× through
// the rest of Homegrown Hits 122 and through 113 minutes of another podcast.
const naiveHold = {
  at: ({ markers, t }) => splitAtPosition(markers, t) !== null,
  spans: ({ markers }) => [...markers]
    .sort((a, b) => a.startTime - b.startTime)
    .map((m) => ({ start: m.startTime, end: m.startTime + m.duration })),
};
const realHold = {
  at: ({ markers, t, lead }) => inMusicHold(musicHoldSpans(markers), t, lead),
  spans: ({ markers }) => musicHoldSpans(markers),
};
// Approach A of the design, the one Chad did not pick: throw a long marker away.
// It is right about the podcast and wrong about the song under a bad marker.
const dropLongMarkers = {
  at: ({ markers, t }) => splitAtPosition((markers ?? []).filter((m) => m.duration <= 900), t) !== null,
};
const runHold = (impl, v) => {
  try { return JSON.stringify(impl[v.kind](v.args)); } catch (e) { return `threw ${e.message}`; }
};

console.log('\nmusicHoldSpans — which stretches play at 1×');
for (const v of HOLD_VECTORS) check(v.label, JSON.parse(runHold(realHold, v)), v.expect);

// Which approach gets the song under a 5,643-minute marker right is the reason
// Chad picked B, so it is pinned by name rather than left to the replay below.
check('dropping long markers loses the song under a bad marker',
  dropLongMarkers.at({ markers: [HGH122_BAD], t: 1900 }), false);
check('the rule keeps it', realHold.at({ markers: [HGH122_BAD], t: 1900 }), true);

console.log('\nwithFeedMediums — the medium beside the declaration, never over it');
const FEEDS = {
  '2d418249-453a-5714-8abc-5b657570b641': { medium: 'podcast' },
  '65f05911-f982-524e-ba2e-826550f13ca4': { medium: 'music' },
  notinpi: null,
  nomedium: { title: 'A feed with no medium' },
};
const MEDIUM_VECTORS = [
  { label: 'a lookup that answered adds feedMedium', kind: 'one',
    args: { split: RAW(BOWL) },
    expect: { ...RAW(BOWL), feedMedium: 'podcast' } },
  { label: 'the host\'s declaration stays what the host wrote: streaming and public favorites read it', kind: 'one',
    args: { split: { ...RAW(BOWL), remoteItem: { ...RAW(BOWL).remoteItem, medium: 'music' } } },
    expect: { ...RAW(BOWL), remoteItem: { ...RAW(BOWL).remoteItem, medium: 'music' }, feedMedium: 'podcast' } },
  { label: 'an empty declaration stays empty', kind: 'empty-declaration',
    args: { split: RAW(BOWL) }, expect: true },
  { label: 'a feed Podcast Index does not hold says nothing', kind: 'one',
    args: { split: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'notinpi' } } },
    expect: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'notinpi' } } },
  { label: 'a feed we could not ask about says nothing', kind: 'one',
    args: { split: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'absent' } } },
    expect: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'absent' } } },
  { label: 'a record with no medium says nothing', kind: 'one',
    args: { split: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'nomedium' } } },
    expect: { startTime: 1, duration: 2, remoteItem: { feedGuid: 'nomedium' } } },
  { label: 'a marker with no remote item passes through', kind: 'one',
    args: { split: { startTime: 1, duration: 2 } }, expect: { startTime: 1, duration: 2 }, alsoNaive: true },
  // Positional: `splitAtPosition` walks this list to decide who a boost pays.
  { label: 'no entry is dropped and the order stands, or a boost pays someone else', kind: 'list',
    args: { splits: [RAW(HGH122_BAD), { startTime: 1, duration: 2, remoteItem: { feedGuid: 'notinpi' } }, RAW(BOWL)] },
    expect: [1862, 1, 3799] },
];
const realMedium = {
  one: ({ split }) => withFeedMediums([split], FEEDS)[0],
  'empty-declaration': ({ split }) => withFeedMediums([split], FEEDS)[0].remoteItem.medium === undefined,
  list: ({ splits }) => withFeedMediums(splits, FEEDS).map((s) => s.startTime),
};
// The obvious wrong version: `remoteItem.medium` is empty on every marker and it
// looks like the place. <FavTrackHeart> publishes it to a list other apps read
// and `actionFor` labels a payment with it. It also keeps only what resolved.
const naiveMedium = {
  one: ({ split }) => {
    const m = FEEDS[split.remoteItem?.feedGuid]?.medium;
    return split.remoteItem ? { ...split, remoteItem: { ...split.remoteItem, medium: m ?? 'podcast' } } : split;
  },
  'empty-declaration': ({ split }) => naiveMedium.one({ split }).remoteItem.medium === undefined,
  list: ({ splits }) => splits.filter((s) => FEEDS[s.remoteItem?.feedGuid]).map((s) => s.startTime),
};
const runMedium = (impl, v) => {
  try { return JSON.stringify(impl[v.kind](v.args)); } catch (e) { return `threw ${e.message}`; }
};
for (const v of MEDIUM_VECTORS) check(v.label, JSON.parse(runMedium(realMedium, v)), v.expect);

console.log('\nnaive() — the vectors must reject the obvious wrong versions');

function naiveSplitAt(splits, pos) {
  // Inclusive end: reads naturally, double-covers every boundary between
  // abutting tracks, and pays the outgoing artist for the incoming one's second.
  for (const s of splits ?? []) {
    if (pos >= s.startTime && pos <= s.startTime + s.duration) return s;
  }
  return null;
}

function naiveTrackAndHost({ totalSats, remotePercentage }) {
  // No clamp, no floor, no host-payability rule.
  const pct = remotePercentage ?? 100;
  const trackSats = Math.round((totalSats * pct) / 100);
  return { trackSats, hostSats: totalSats - trackSats };
}

// Dedupe the wrong way round: when a chapter and a window name the same moment,
// keep the CHAPTER. Reads just as naturally ("the chapter list, with hearts on
// it") and silently strips the heart off every song the host also chaptered.
function naiveChapterWins(splits, chapters, tol = 2) {
  const rows = (chapters ?? []).map((chapter) => ({ kind: 'chapter', startTime: chapter.startTime, chapter }));
  for (const split of splits ?? []) {
    if (!(chapters ?? []).some((c) => Math.abs(c.startTime - split.startTime) <= tol)) {
      rows.push({ kind: 'track', startTime: split.startTime, split });
    }
  }
  return rows.sort((a, b) => a.startTime - b.startTime);
}

// Dedupe on exact equality. Correct-looking, and on any hand-built fixture with
// round numbers it passes — which is exactly why the vectors above are the real
// integer-vs-fractional wire arrays.
function naiveExactDedupe(splits, chapters) {
  const starts = new Set((splits ?? []).map((s) => s.startTime));
  return [
    ...(splits ?? []).map((split) => ({ kind: 'track', startTime: split.startTime, split })),
    ...(chapters ?? []).filter((c) => !starts.has(c.startTime))
      .map((chapter) => ({ kind: 'chapter', startTime: chapter.startTime, chapter })),
  ].sort((a, b) => a.startTime - b.startTime);
}

// "The window covering this chapter's start" — the mapping docs/ui.md measured
// as wrong, and HGH 146 is more damning than the write-up there. The windows
// OVERLAP by a second or two (1919 + 285 = 2204, past the 2192 window's start),
// so the covering-window rule hands the "Cloud Burst" chapter the identifiers of
// "Victim [432Hz]" — despite Cloud Burst having a window of its own, right
// there, at its own start. It does the same to "Eurydice" (given Shanti's
// window) and "The Wait Is Over" (given January Shock's). Three named songs,
// one episode, each favoritable as the wrong track with nothing on screen
// saying so.
function naiveCoveringWindow(splits, chapters) {
  return (chapters ?? []).map((chapter) => ({
    kind: 'chapter',
    startTime: chapter.startTime,
    chapter,
    split: (splits ?? []).find(
      (s) => chapter.startTime >= s.startTime && chapter.startTime < s.startTime + s.duration,
    ),
  }));
}

// Three rejected designs for streamAction, in the order they were proposed.

// 1. "The feed says what it is." It does not: every V4V music show declares
//    <podcast:medium>podcast</podcast:medium>, so this streams the songs.
function naiveActionByMedium(podcast) {
  const m = podcast?.medium?.toLowerCase();
  return m === 'music' || m === 'musicl' ? 'auto' : 'stream';
}

// 2. "An open valueTimeSplit window means a song." A window means somebody
//    other than the show is paid, which is not the same claim.
function naiveActionByWindow(podcast, leg = {}) {
  if (naiveActionByMedium(podcast) === 'auto') return 'auto';
  return leg.remoteItemMedium !== undefined || leg.blockType ? 'auto' : 'stream';
}

// 3. "Split Kit is running, so it is a music show." On one 71-minute Homegrown
//    Hits broadcast 10 of 17 block changes were 'chapter' — the host's own
//    promos, photos and phone numbers.
function naiveActionBySplitKit(podcast, leg = {}) {
  if (naiveActionByMedium(podcast) === 'auto') return 'auto';
  return leg.blockType ? 'auto' : 'stream';
}

const naiveCaught = [
  ['chapter-wins dedupe strips the heart off a song the host also chaptered',
    naiveChapterWins(HGH_WINDOWS, HGH_CHAPTERS).filter((r) => r.kind === 'track').length
      < HGH_WINDOWS.length],
  ['exact-equality dedupe leaves 13 duplicate pairs standing',
    naiveExactDedupe(HGH_WINDOWS, HGH_CHAPTERS).length === 44],
  ['"the window covering this chapter" gives Cloud Burst the Victim [432Hz] window',
    naiveCoveringWindow(HGH_WINDOWS, HGH_CHAPTERS)
      .find((r) => r.chapter.startTime === 2192.022)?.split?.startTime === 1919],
  ['inclusive end lets the window match its own end second',
    naiveSplitAt(one, 6135) !== null],
  ['inclusive end gives the boundary second to the OUTGOING track',
    naiveSplitAt(two, 160)?.id === 'A'],
  ['zero-duration live block matches its start',
    naiveSplitAt([LIVE], 0) !== null],
  ['a bare splitSats leaves a zero-sat leg that payOne reports as paid',
    splitSats(3, SHOW).filter((s) => s <= 0).length > 0],
  ['exempting the TRACK leg strands two artists at 0 sats on a gated 100-sat boost',
    splitSats(at(100, 2, SHOW.length).trackSats, TRACK).filter((s) => s <= 0).length > 0],
  ['reading payableSplit\'s recipients as "the payees" sends four zero-sat legs on a 0% window',
    payableSplit(at(100, 0, SHOW.length).trackSats, TRACK).recipients.length === TRACK.length],
  ['gating the send on `sats > 0` is the same bug one level up, since 0 > 0 is the only case it catches',
    at(100, 0, SHOW.length).trackSats === 0
      && payableSplit(0, TRACK).splits.length === TRACK.length],
  ['counting the shortfall alone tells a split="0" payee\'s user to boost more, forever',
    payableSplit(1_000_000, [...SHOW, GHOST]).recipients.length < SHOW.length + 1],
  ['rounding hands the track a sat out of the show\'s share',
    naiveTrackAndHost({ totalSats: 350, remotePercentage: 97 }).trackSats === 340],
  ['no clamp lets a malformed percentage produce a negative host leg',
    naiveTrackAndHost({ totalSats: 100, remotePercentage: 150 }).hostSats < 0],
  ['medium alone streams a live Split Kit song, because Homegrown Hits declares "podcast"',
    naiveActionByMedium(TALK, { blockType: 'music' }) === 'stream'],
  ['"a window is a song" files the Podcasting 2.0 cross-promo as music',
    naiveActionByWindow(TALK, { remoteItemMedium: 'podcast' }) === 'auto'],
  ['"Split Kit is running" files the host\'s own promo block as music',
    naiveActionBySplitKit(TALK, { blockType: 'chapter' }) === 'auto'],
];
for (const [name, caught] of naiveCaught) {
  if (!caught) {
    console.error(`  ✗ naive() survived: ${name}`);
    failures++;
  } else {
    console.log(`  ✓ rejected: ${name}`);
  }
}

// The obvious boostNoteTrack: name whatever the split carries, tag both guids.
function naiveNoteTrack({ split }) {
  if (!split) return null;
  const title = split.title || null;
  const artist = title && split.artist ? split.artist : undefined;
  const feedGuid = split.remoteItem?.feedGuid;
  const itemGuid = split.remoteItem?.itemGuid;
  if (!title && !feedGuid && !itemGuid) return null;
  return {
    title, ...(artist ? { artist } : {}),
    ...(feedGuid ? { feedGuid } : {}), ...(itemGuid ? { itemGuid } : {}),
  };
}
// TOTAL replay: every vector, not a hand-picked list. Each must reject naive()
// unless it is marked as a must-still-work vector.
for (const v of NOTE_TRACK_VECTORS) {
  const same = JSON.stringify(naiveNoteTrack(v.args)) === JSON.stringify(v.expect);
  if (same && !v.alsoNaive) {
    console.error(`  ✗ naive() survived: boostNoteTrack — ${v.name}`);
    failures++;
  } else if (!same && v.alsoNaive) {
    console.error(`  ✗ naive() should agree on a must-still-work vector: ${v.name}`);
    failures++;
  } else {
    console.log(`  ✓ ${same ? 'agreed' : 'rejected'}: boostNoteTrack — ${v.name}`);
  }
}

// TOTAL replay for the music hold, through the one shared loop.
const failHold = (m) => { console.error(`  ✗ ${m}`); failures++; };
console.log('\nmusicHoldSpans — every vector replayed against "a window covers this second"');
replayVectors({
  vectors: HOLD_VECTORS,
  invoke: (which, v) => runHold(which === 'real' ? realHold : naiveHold, v),
  fail: failHold,
});
console.log('\nwithFeedMediums — every vector replayed against filling remoteItem.medium');
replayVectors({
  vectors: MEDIUM_VECTORS,
  invoke: (which, v) => runMedium(which === 'real' ? realMedium : naiveMedium, v),
  fail: failHold,
});

// ── trackFavoriteMedium / itemFavoriteMedium — the medium a NEW heart saves ──
// The bug (Chad, 2026-11-26, roadmap "Favorites with no medium"): a song
// hearted from a time-split track list saved no medium when the host wrote none
// on `remoteItem` (none of 3,461 measured markers has one), so it sat under
// MEDIUM UNKNOWN and SHUFFLE skipped it. The split already carries the remote
// feed's own medium (`feedMedium`, above). kind:10333 has no undo, so the other
// half matters as much: a medium that describes ANOTHER feed (a publisher, a
// playlist) must never be written onto a track.
console.log('\ntrackFavoriteMedium — the medium a new track heart saves');
const FAV_ALBUM = '33d1729a-d124-5880-8f99-5ac4df73de73';
const FAV_ITEM = 'aa047faf-4872-42a7-93cc-4e9b9712a25c';
const FAV_PUB = '11111111-2222-4333-8444-555555555555';
const FAV_MEDIUM_VECTORS = [
  { label: 'a publisher feed is never an item\'s parent', kind: 'item', args: 'publisher', expect: null },
  { label: 'a list feed is never an item\'s parent', kind: 'item', args: 'musicL', expect: null },
  { label: 'any case of a list medium', kind: 'item', args: 'PODCASTL', expect: null },
  { label: 'music stays music', kind: 'item', args: 'music', expect: 'music', alsoNaive: true },
  { label: 'podcast stays podcast', kind: 'item', args: 'podcast', expect: 'podcast', alsoNaive: true },
  { label: 'absent stays absent, never a default', kind: 'item', args: undefined, expect: null, alsoNaive: true },
  { label: 'no host medium: the remote feed\'s own medium is saved', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_ALBUM, itemGuid: FAV_ITEM }, feedMedium: 'music' }, expect: 'music' },
  { label: 'the same when resolution confirmed the same feed', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_ALBUM, itemGuid: FAV_ITEM }, feedMedium: 'music', parentFeedGuid: FAV_ALBUM }, expect: 'music' },
  { label: 'after a publisher walk the lookup describes the PUBLISHER: nothing is saved', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_PUB, itemGuid: FAV_ITEM }, feedMedium: 'publisher', parentFeedGuid: FAV_ALBUM }, expect: null, alsoNaive: true },
  { label: 'after a publisher walk even a non-publisher lookup is the wrong feed\'s', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_PUB, itemGuid: FAV_ITEM }, feedMedium: 'music', parentFeedGuid: FAV_ALBUM }, expect: null, alsoNaive: true },
  { label: 'a host that declared publisher on the track is not saved', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_PUB, itemGuid: FAV_ITEM, medium: 'publisher' }, parentFeedGuid: FAV_ALBUM }, expect: null },
  { label: 'an unresolvable parent (null) saves nothing', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_PUB, itemGuid: FAV_ITEM }, feedMedium: 'music', parentFeedGuid: null }, expect: null, alsoNaive: true },
  // Must still work: the host's declaration wins, exactly as before.
  { label: 'the host\'s declaration wins over the lookup', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_ALBUM, itemGuid: FAV_ITEM, medium: 'music' }, feedMedium: 'podcast' }, expect: 'music', alsoNaive: true },
  { label: 'no host medium and no lookup: unknown', kind: 'track',
    args: { remoteItem: { feedGuid: FAV_ALBUM, itemGuid: FAV_ITEM } }, expect: null, alsoNaive: true },
];
const realFavMedium = {
  item: (m) => itemFavoriteMedium(m) ?? null,
  track: (split) => trackFavoriteMedium(split) ?? null,
};
// What the hearts did before: copy the value as it came, and read the host's
// `remoteItem.medium` only.
const naiveFavMedium = {
  item: (m) => m || null,
  track: (split) => split.remoteItem?.medium ?? null,
};
const runFavMedium = (impl, v) => {
  try { return JSON.stringify(impl[v.kind](v.args)); } catch (e) { return `threw ${e.message}`; }
};
for (const v of FAV_MEDIUM_VECTORS) check(v.label, JSON.parse(runFavMedium(realFavMedium, v)), v.expect);
console.log('\ntrackFavoriteMedium — every vector replayed against the old hearts');
replayVectors({
  vectors: FAV_MEDIUM_VECTORS,
  invoke: (which, v) => runFavMedium(which === 'real' ? realFavMedium : naiveFavMedium, v),
  fail: failHold,
});

// ── splitsShownAt — the now-playing splits row ──────────────────────────────
// What the row under BOOST says this second. It must name whoever a boost
// pressed now pays, so it copies the boost modal's rule (`useActiveSplit` for
// the song, `splitTrackAndHost` for the shares) — and a row that disagrees with
// the payment is worse than no row.
//
// Wire vectors from The OnlyBoosts Social Hour, Ep. 003 (feedId 8125803,
// episode 64290191949), the episode Chad sent on 2026-12-07 at 34:41 inside
// "Under the Ice". RAW is `episode.valueTimeSplits` as `/api/feed` carries it;
// RES is the same window as `/api/value-splits` resolves it (`image` left out).
const OB3_CG_RAW = { startTime: 1904, duration: 141, remotePercentage: 99, remoteItem: { feedGuid: 'dfc51831-1d1b-4f06-80e3-2f7051dc4052', itemGuid: 'd8eb75d1-67fa-4179-9496-ad2957e146f2' }, value: null };
const OB3_UI_RAW = { startTime: 2047, duration: 210, remotePercentage: 99, remoteItem: { feedGuid: 'c75ecbc8-b61c-42f9-a178-5cb4f3419171', itemGuid: 'f0c37e23-ab1a-470c-b0bd-11716d0eeb3e' }, value: null };
const OB3_CG = { startTime: 1904, duration: 141, remotePercentage: 99, remoteItem: { feedGuid: 'dfc51831-1d1b-4f06-80e3-2f7051dc4052', itemGuid: 'd8eb75d1-67fa-4179-9496-ad2957e146f2' }, value: { type: 'lightning', method: 'lnaddress', recipients: [{ name: 'Strange Love', type: 'lnaddress', address: 'strangeloveofmusic@fountain.fm', split: 100, fee: false }, { name: 'MSP 2.0', type: 'lnaddress', address: 'musicsideproject@getalby.com', split: 1, fee: false }, { name: 'Podcastindex.org', type: 'lnaddress', address: 'podcastindex@getalby.com', split: 1, fee: false }] }, title: 'Country Gin', feedId: 7698614, feedTitle: 'Strange Love', episodeGuid: 'd8eb75d1-67fa-4179-9496-ad2957e146f2', trackDuration: 142, feedMedium: 'music' };
const OB3_UI = { startTime: 2047, duration: 210, remotePercentage: 99, remoteItem: { feedGuid: 'c75ecbc8-b61c-42f9-a178-5cb4f3419171', itemGuid: 'f0c37e23-ab1a-470c-b0bd-11716d0eeb3e' }, value: { type: 'lightning', method: 'lnaddress', recipients: [{ name: 'Sara Jade', type: 'lnaddress', address: 'sarajademusic@strike.me', split: 98, fee: false }, { name: 'MSP 2.0', type: 'lnaddress', address: 'musicsideproject@getalby.com', split: 1, fee: false }, { name: 'Podcastindex.org', type: 'lnaddress', address: 'podcastindex@getalby.com', split: 1, fee: false }] }, title: 'Under the Ice', feedId: 8136409, feedTitle: 'Under the Ice (Single)', episodeGuid: 'f0c37e23-ab1a-470c-b0bd-11716d0eeb3e', trackDuration: 211, feedMedium: 'music' };
const OB3_RAW = [OB3_CG_RAW, OB3_UI_RAW];
const OB3_RES = [OB3_CG, OB3_UI];
const OB3 = (over) => ({ windows: OB3_RAW, resolved: OB3_RES, hostHasRecipients: true, askable: true, ...over });
const ROW_SHOW = { kind: 'show' };
const UI_AT = (trackPct, hostPct, split = OB3_UI) => ({ kind: 'track', split, trackPct, hostPct });
const SHOWN_VECTORS = [
  { label: 'before the first window → the show', alsoNaive: true,
    args: OB3({ positionSec: 50 }), expect: ROW_SHOW },
  { label: 'Chad\'s screenshot, 34:41 inside Under the Ice → the song at 99%, the show at 1%', alsoNaive: true,
    args: OB3({ positionSec: 2081 }), expect: UI_AT(99, 1) },
  { label: 'the second Country Gin ends (half-open) → the show', alsoNaive: true,
    args: OB3({ positionSec: 2045 }), expect: ROW_SHOW },
  { label: 'the first second of Under the Ice → the song', alsoNaive: true,
    args: OB3({ positionSec: 2047 }), expect: UI_AT(99, 1) },
  { label: 'after the last window → the show', alsoNaive: true,
    args: OB3({ positionSec: 2257 }), expect: ROW_SHOW },
  { label: 'a NaN position → the show', alsoNaive: true,
    args: OB3({ positionSec: NaN }), expect: ROW_SHOW },
  // The read's three states. Inside a window, neither "not read yet" nor "could
  // not read" may list the show as the answer: a boost pressed then pays the
  // song once the list lands (the modal waits), or asks again on open.
  { label: 'inside a window, list not read yet → pending, never the show',
    args: OB3({ resolved: undefined, positionSec: 2081 }), expect: { kind: 'pending' } },
  { label: 'inside a window, list read failed → unread, never the show',
    args: OB3({ resolved: null, positionSec: 2081 }), expect: { kind: 'unread' } },
  // An episode with no `feedId` or no `id` is never asked: `useActiveSplit` goes
  // idle and the boost pays the show. The read hook answers `null` (the FAILED
  // state) there, so without `askable` the row promised a re-ask nothing makes.
  { label: 'inside a window, nothing to ask with (no feedId/id) → unresolved: the show is paid',
    args: OB3({ resolved: null, askable: false, positionSec: 2081 }), expect: { kind: 'unresolved' } },
  { label: 'nothing to ask with, but a list in hand → still unresolved (the modal never reads it)',
    args: OB3({ askable: false, positionSec: 2081 }), expect: { kind: 'unresolved' } },
  { label: 'nothing to ask with, outside a window → the show', alsoNaive: true,
    args: OB3({ resolved: null, askable: false, positionSec: 50 }), expect: ROW_SHOW },
  { label: 'outside a window, list not read yet → the show (nothing to wait for)', alsoNaive: true,
    args: OB3({ resolved: undefined, positionSec: 50 }), expect: ROW_SHOW },
  // The song is paid only when the RESOLVED window names someone; the modal
  // reads that as `'unresolved'` and pays the show.
  { label: 'a window the resolver could not name (value null) → unresolved: the show is paid',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, value: null }], positionSec: 2081 }), expect: { kind: 'unresolved' } },
  { label: 'a window whose block lists nobody → unresolved',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, value: { ...OB3_UI.value, recipients: [] } }], positionSec: 2081 }), expect: { kind: 'unresolved' } },
  { label: 'a read that answered with no windows → unresolved, not the show unexplained',
    args: OB3({ resolved: [], positionSec: 2081 }), expect: { kind: 'unresolved' } },
  // The raw windows decide whether a window covers this second — `useActiveSplit`
  // tests `episode.valueTimeSplits` first, then the resolved list.
  { label: 'no raw window covers this second → the show, whatever the resolved list says',
    args: OB3({ windows: [OB3_CG_RAW], positionSec: 2081 }), expect: ROW_SHOW },
  // `positionSec > 0` is "is this episode playing" (`useActiveSplit`).
  { label: 'position 0 under a window authored at 0 → the show',
    args: OB3({ windows: [{ ...OB3_UI_RAW, startTime: 0 }], resolved: [{ ...OB3_UI, startTime: 0 }], positionSec: 0 }), expect: ROW_SHOW },
  { label: 'a live item → the show (its song comes from the watcher, not a window)',
    args: OB3({ positionSec: 2081, live: true }), expect: ROW_SHOW },
  // The shares: `splitTrackAndHost`'s clamp and fold, as percentages.
  { label: 'no remotePercentage → the song takes the whole boost', alsoNaive: true,
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, remotePercentage: undefined }], positionSec: 2081 }),
    expect: UI_AT(100, 0, { ...OB3_UI, remotePercentage: undefined }) },
  { label: 'remotePercentage 150 → clamped to 100',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, remotePercentage: 150 }], positionSec: 2081 }),
    expect: UI_AT(100, 0, { ...OB3_UI, remotePercentage: 150 }) },
  { label: 'remotePercentage NaN → the whole boost, as splitTrackAndHost reads it',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, remotePercentage: NaN }], positionSec: 2081 }),
    expect: UI_AT(100, 0, { ...OB3_UI, remotePercentage: NaN }) },
  { label: 'remotePercentage 0 → the show only',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, remotePercentage: 0 }], positionSec: 2081 }), expect: ROW_SHOW },
  { label: 'remotePercentage -5 → clamped to 0 → the show only',
    args: OB3({ resolved: [OB3_CG, { ...OB3_UI, remotePercentage: -5 }], positionSec: 2081 }), expect: ROW_SHOW },
  { label: 'a show with no recipients → the song takes it all (nobody to take the rest)',
    args: OB3({ hostHasRecipients: false, positionSec: 2081 }), expect: UI_AT(100, 0) },
];
// The surface written the obvious way: the resolved window at this second, its
// percentage as written, and the show otherwise.
const naiveShown = (a) => {
  const split = splitAtPosition(a.resolved ?? [], a.positionSec);
  if (!split) return ROW_SHOW;
  const p = split.remotePercentage ?? 100;
  return { kind: 'track', split, trackPct: p, hostPct: 100 - p };
};
console.log('\nsplitsShownAt — the now-playing splits row names who a boost pays this second');
for (const v of SHOWN_VECTORS) check(v.label, splitsShownAt(v.args), v.expect);
replayVectors({
  vectors: SHOWN_VECTORS,
  invoke: (which, v) => JSON.stringify((which === 'real' ? splitsShownAt : naiveShown)(v.args)),
  fail: failHold,
});

// ── trackSharePct — the percent the boost sheet's header and the splits row print ──
// Both surfaces name the song a boost pays and its share BEFORE the press (the
// 2026-12-15 report: a live boost sent 909 of 999 sats to the song on air, and
// the listener thought they had boosted the show). They read one function, and
// it must agree with `splitTrackAndHost`, which sizes the legs. `remotePercentage`
// arrives as the feed wrote it, through `Number(...)`: Behind the SchƎmƎs S02E51
// (feed 150842) writes `remotePercentage="95"` on its 100.294 s window, The
// OnlyBoosts Social Hour Ep. 003 writes 99, and a value that is not a number
// parses to NaN.
const SHARE_VECTORS = [
  { label: 'BTS S02E51, 95 with show recipients → 95', alsoNaive: true, args: [95, true], expect: 95 },
  { label: 'OB3, 99 with show recipients → 99', alsoNaive: true, args: [99, true], expect: 99 },
  { label: 'no remotePercentage → the whole redirect, 100', alsoNaive: true, args: [undefined, true], expect: 100 },
  { label: '0 → 0: the show keeps it all', alsoNaive: true, args: [0, true], expect: 0 },
  { label: 'NaN (an unparsable attribute) → 100, never NaN%', args: [NaN, true], expect: 100 },
  { label: '150 → clamped to 100', args: [150, true], expect: 100 },
  { label: '-5 → clamped to 0', args: [-5, true], expect: 0 },
  { label: '95 but the show has no recipients → the track takes it all, 100', args: [95, false], expect: 100 },
];
const naiveShare = (p) => p ?? 100;
console.log('\ntrackSharePct — the share the header and the splits row print');
for (const v of SHARE_VECTORS) check(v.label, trackSharePct(...v.args), v.expect);
replayVectors({
  vectors: SHARE_VECTORS,
  invoke: (which, v) => String(which === 'real' ? trackSharePct(...v.args) : naiveShare(v.args[0])),
  fail: failHold,
});
// The printed share and the paid sats are one rule: for every vector, the track
// leg `splitTrackAndHost` sizes is the floor of that share of the amount.
for (const v of SHARE_VECTORS) {
  for (const total of [100, 999, 1000]) {
    const { trackSats } = splitTrackAndHost({ totalSats: total, remotePercentage: v.args[0], hostRecipientCount: v.args[1] ? 3 : 0 });
    check(`${v.label} — ${total} sats: the leg is the printed share`, trackSats, Math.floor((total * trackSharePct(...v.args)) / 100));
  }
}

// ── boostShares, payeeLine — a live block that mixes the song's payees and the show's ──
// Homegrown Hits 165, 2026-12-31, off the show's channel: no `settings.split`, and
// seven destinations, the show's own 50/49/1 at 1% and the song's four at 99%. The
// header said that the song got 100%. Names and weights are the block's; the
// addresses are stand-ins.
const payee = (name, split, n, extra = {}) => ({ name, type: 'node', address: `02${String(n).padStart(2, '0').repeat(32)}`, split, ...extra });
const MIX_SHOW = [payee('MaryKateUltra', 50, 11), payee('DuhLaurien', 49, 12), payee('BoostAfterBoost', 1, 13, { customKey: '696969', customValue: 'bab' })];
const MIX_BLOCK = [
  payee('MaryKateUltra', 0.5, 11), payee('DuhLaurien', 0.49, 12), payee('BoostAfterBoost', 0.01, 13, { customKey: 696969, customValue: 'bab' }),
  payee('longy', 77.22, 21), payee('nmnu', 19.8, 22), payee('MSP 2.0', 0.99, 23), payee('Podcastindex.org', 0.99, 24),
];
const SONG_ONLY = MIX_BLOCK.slice(3);
const MIX_VECTORS = [
  { label: 'the channel\'s block of HGH 165 → the song 99, the show\'s three inside', args: { block: MIX_BLOCK, host: MIX_SHOW, mixes: true }, expect: '99|3' },
  { label: '…also when it says 100 in words', args: { remotePercentage: 100, block: MIX_BLOCK, host: MIX_SHOW, mixes: true }, expect: '99|3' },
  { label: '…a block that names its share keeps it', alsoNaive: true, args: { remotePercentage: 91, block: MIX_BLOCK, host: MIX_SHOW, mixes: true }, expect: '91|0' },
  { label: '…a 0% block → the show, as before', alsoNaive: true, args: { remotePercentage: 0, block: MIX_BLOCK, host: MIX_SHOW, mixes: true }, expect: '0|0' },
  { label: 'a track\'s own block from its own feed, no share → the spec\'s 100', alsoNaive: true, args: { block: MIX_BLOCK, host: MIX_SHOW, mixes: false }, expect: '100|0' },
  { label: 'nobody of the show in the block, no share → not told', args: { block: SONG_ONLY, host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'nobody of the show in the block, and it says 100 → 100', alsoNaive: true, args: { remotePercentage: 100, block: SONG_ONLY, host: MIX_SHOW, mixes: true }, expect: '100|0' },
  { label: 'the show has no block of its own → not told', args: { block: MIX_BLOCK, host: [], mixes: true }, expect: 'null|0' },
  { label: 'only one of the show\'s payees in the block (an app\'s fee) → not told', args: { block: [MIX_BLOCK[2], ...SONG_ONLY], host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'one of the show\'s payees twice: for the show, and for the song → not told', args: { block: [...MIX_BLOCK, payee('MaryKateUltra', 5, 11)], host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'the same node with another sub-account is somebody else → not told', args: { block: MIX_BLOCK.map((r) => (r.customValue ? { ...r, customValue: 'other' } : r)), host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'the block is the show\'s own payees and nobody else → not told', args: { block: MIX_BLOCK.slice(0, 3), host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'a sub-account is told apart by capitals too → not told', args: { block: MIX_BLOCK.map((r) => (r.customValue ? { ...r, customValue: 'BAB' } : r)), host: MIX_SHOW, mixes: true }, expect: 'null|0' },
  { label: 'a weight that is no finite number counts as 0', args: { block: [...MIX_BLOCK, payee('endless', Infinity, 32)], host: MIX_SHOW, mixes: true }, expect: '99|3' },
  { label: 'a payee of the show at weight 0 need not be in the block', args: { block: MIX_BLOCK, host: [...MIX_SHOW, payee('Nobody', 0, 31)], mixes: true }, expect: '99|3' },
  { label: 'a Lightning address in other capitals is the same payee', args: { block: [{ ...payee('A', 10, 1), type: 'lnaddress', address: 'Show@Example.com' }, payee('B', 90, 2)], host: [{ ...payee('A', 100, 1), type: 'lnaddress', address: 'show@example.com' }], mixes: true }, expect: '90|1' },
];
const sharesText = ({ trackPct, hostInside }) => `${trackPct === null ? null : Number(trackPct.toFixed(2))}|${hostInside.length}`;
console.log('\npayeeWeight — the weight that splitSats counts, also for a text of digits');
{
  const weights = [90, '10', 0, -5, NaN, Infinity, undefined, 'x', ' 7 '];
  const block = weights.map((split, i) => ({ type: 'node', address: `a${i}`, split }));
  check('each kind of weight', JSON.stringify(block.map(payeeWeight)), '[90,10,0,0,0,0,0,0,7]');
  check('…and a payee has a weight exactly when it is paid', JSON.stringify(splitSats(10_700, block).map((n) => n / 100)), JSON.stringify(block.map(payeeWeight)));
}

console.log('\nboostShares — a block that mixes the song\'s payees and the show\'s');
for (const v of MIX_VECTORS) check(v.label, sharesText(boostShares(v.args)), v.expect);
replayVectors({
  vectors: MIX_VECTORS,
  invoke: (which, v) => (which === 'real'
    ? sharesText(boostShares(v.args))
    : `${trackSharePct(v.args.remotePercentage, v.args.host.length > 0)}|0`),
  fail: failHold,
});
const LINE_VECTORS = [
  { label: 'HGH 165, the show\'s three left out', args: [MIX_BLOCK, MIX_BLOCK.slice(0, 3)], expect: 'longy 77%, nmnu 20% and 2 more' },
  { label: 'HGH 165, the whole block', args: [MIX_BLOCK], expect: 'longy 77%, nmnu 20% and 5 more' },
  { label: 'feed order is not the order: the biggest first', args: [[payee('small', 10, 1), payee('big', 90, 2)]], expect: 'big 90% and small 10%' },
  { label: 'one payee: the name, and no 100%', args: [[payee('solo', 100, 1)]], expect: 'solo' },
  { label: 'a payee at weight 0 gets nothing, and is not counted', args: [[payee('solo', 100, 1), payee('none', 0, 2)]], expect: 'solo' },
  { label: 'two payees: nobody reads 100%, nobody reads 0%', args: [[payee('big', 99.8, 1), payee('tiny', 0.2, 2)]], expect: 'big 99% and tiny <1%' },
  { label: 'no name: the address, as the list shows it', args: [[payee(undefined, 60, 1), payee('  ', 40, 2)]], expect: '02010101…01010101 60% and 02020202…02020202 40%' },
  { label: 'nobody', args: [[]], expect: '' },
  { label: 'a name that turns the text after it around, and a name of 60 letters', args: [[payee('tur\u202en', 60, 1), payee('x'.repeat(60), 40, 2)]], expect: `turn 60% and ${'x'.repeat(39)}… 40%` },
  { label: 'a weight that is no finite number counts as 0, as in splitSats', args: [[payee('solo', 100, 1), payee('endless', Infinity, 2)]], expect: 'solo' },
];
console.log('\npayeeLine — who shares it, in one line');
for (const v of LINE_VECTORS) check(v.label, payeeLine(...v.args), v.expect);
// Words only. These legs were written down from the code before the header looked
// into a block: a mixed block is ONE leg, and no payee and no sat moves.
console.log('\nthe legs beside those words, as before them');
const LEG_VECTORS = [
  ['the mixed block, 100 sats', 100, undefined, MIX_BLOCK, '1,1,1,75,20,1,1 / '],
  ['the mixed block, 333 sats', 333, undefined, MIX_BLOCK, '2,2,1,256,66,3,3 / '],
  ['the mixed block, 1,000 sats', 1000, undefined, MIX_BLOCK, '5,5,1,771,198,10,10 / '],
  ['a block that says 91, 333 sats', 333, 91, SONG_ONLY, '236,61,3,3 / 14,15,1'],
  ['a song window of 95, 333 sats', 333, 95, SONG_ONLY, '247,63,3,3 / 8,8,1'],
];
for (const [label, totalSats, remotePercentage, block, expect] of LEG_VECTORS) {
  const { track, host } = redirectLegs({ totalSats, remotePercentage, trackRecipients: block, hostRecipients: MIX_SHOW });
  check(label, `${track.splits} / ${host.splits}`, expect);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nvalueTimeSplit targeting + track/host arithmetic OK');
