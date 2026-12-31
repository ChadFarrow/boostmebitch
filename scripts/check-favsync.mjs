// Pins the cross-app favorites wire format and merge — kind 10333.
//
// Usage:
//   npm run check:favsync
//
// Run it after ANY edit to lib/nostr/favorites-list.ts.
//
// Why this earns a check script: the event is SHARED with other podcast apps
// and is REPLACEABLE, so every writer can destroy every other writer's data
// with one publish. There is no partial update and no undo. A bug here doesn't
// degrade the feature — it deletes favorites the user made in another app, on
// another device, silently, and the device that caused it shows nothing wrong.
//
// The format's whole difficulty is in one sentence: TAG ORDER IS THE DATA. An
// `i` tag is bare, so an item's parent feed is "the most recently opened feed
// group" and its medium is "the last ['medium', …] tag above it". Both are
// carried by position and by nothing on the entry. So the obvious
// implementation — parse into structs, merge the structs, rebuild the array —
// silently reattaches every item to the wrong feed and re-labels everything
// after a medium boundary. Nothing else in the format recovers the association,
// and nothing about it looks wrong on screen.
//
// FIXTURES ARE BUILT FROM LITERAL WIRE TAG ARRAYS, never from the struct they
// parse into. This is not style. The predecessor of this script shipped a
// vector literally named "lossless" that was green for the entire life of the
// feature while every publish truncated the tag it was meant to protect —
// because its input was constructed from the same fields it asserted on, so the
// comparison was vacuously true. A round trip whose input you built out of your
// own struct cannot fail. Every `parse(...)` below takes tags a relay could
// actually have sent.
//
// Several fixtures below are REAL, lifted verbatim from the live kind:10333
// event on relays (`npm run probe:favorites -- <npub> --dump f.json`). Real wire
// data is worth more than invented data precisely because it contains the
// shapes nobody thinks to invent — the non-UUID item guid
// `thenogs-donkey-01-porky-piggin-it` below is one, and a UUID-gated item parser
// would have looked correct forever without it.
//
// ON "A NEW VECTOR MUST BE SEEN TO FAIL FIRST": this replaced a different wire
// format outright, so running these against the predecessor proves nothing —
// the exports don't exist. The meaningful control is the OBVIOUS WRONG
// implementation, so `naive()` at the bottom is exactly that: parse to structs,
// merge by map, rebuild the array. The vectors marked (naive) are asserted to
// FAIL against it, which is what stops this file from being a set of assertions
// that were true the moment they were written.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the whole point: a reimplemented copy stays green while the shipping format
// drifts. favorites-list.ts is importable by plain Node because it has NO
// imports at all — keep it that way.

// FIRST: the size-line section signs a throwaway event with nostr-tools. It
// opens no socket, and this keeps it so (check:testfence).
import './no-public-relays.mjs';
import {
  mayReplaceCopies,
  claimsAfterOutage,
  claimsHeldHere,
  privateStillHere,
  splitKnownPrivate,
  splitTheirs,
  newlyPublic,
  unansweredPublic,
  withHeldPrivate,
  withReplacedPrivate,
  withTabMarks,
  withdrawalClaims,
  withPaintedPrivate,
  withoutPrivateClaims,
  EMPTY_BASELINE,
  EMPTY_LOCAL,
  EMPTY_PARSED,
  LIST_ALT,
  PRIVATE_PLAINTEXT_MAX,
  baselineForHalves,
  baselineFrom,
  baselineOfList,
  looseIdsWePublished,
  correctedModeFromWire,
  mayAdoptRefusedRead,
  baselineHalf,
  decodePrivateFavorites,
  encodePrivateFavorites,
  plaintextBytes,
  entriesFromList,
  entryKind,
  foldHalves,
  frameForCompare,
  groupLocalFavorites,
  identifierKind,
  itemClaim,
  itemId,
  mergeFavoritesList,
  parseFavoritesList,
  parseItemGuid,
  parseShowGuid,
  partitionList,
  claimedByBaseline,
  seedModeFromWire,
  mayAddUnasked,
  baselineIsTrustworthy,
  planFavoritesPublish,
  showId,
  tagsFromList,
  effectiveListMode,
  statedVisibility,
  withVisibility,
  VISIBILITY_TAG,
  favoritesReadRetryable,
  countRemoval,
  massRemoval,
  absenceConfirmed,
  MIN_ABSENCE_ANSWERS,
  baselineSawList,
  itemFirstPair,
  nextCreatedAt,
  missingPrivateEntries,
  PRIVATE_PLAINTEXT_WARN,
} from '../lib/nostr/favorites-list.ts';
import { nip46RequestBytes, NIP46_MAX_REQUEST_BYTES } from '../lib/nostr/nip46-errors.ts';
import { nip44 } from 'nostr-tools';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { registerHooks } from 'node:module';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

// `favorites-audit.ts` has one import, the module above, by its `@/` path. This maps
// that path and no other, so the check loads the shipping file and a second import fails.
const LIST_MODULE = new URL('../lib/nostr/favorites-list.ts', import.meta.url).href;
registerHooks({ resolve: (name, ctx, next) => next(name === '@/lib/nostr/favorites-list' ? LIST_MODULE : name, ctx) });
const { auditHalves } = await import('../lib/favorites-audit.ts');

let failures = 0;

function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok    ${label}`);
    return true;
  }
  failures += 1;
  console.error(`  FAIL  ${label}\n          expected ${e}\n          actual   ${a}`);
  return false;
}

function section(name) {
  console.log(`\n${name}`);
}

// Real guids from the live event, so the fixtures carry real shapes.
const F_MUSIC = 'fce40d63-ef30-5c85-af07-d99b3c759807';
const F_MUSIC2 = '5d5be024-321d-5342-838e-988d1653296b';
const F_UNKNOWN = '791338e2-77bc-579e-8c7c-4c996cf73305';
const F_POD = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a';
const I_A = 'fb279ed1-10ec-4060-967d-9af45c19505f';
const I_B = 'f4cc32b4-0e1e-45a1-a6fb-64e7f8d0e0a2';
const I_C = '19670162-a9cd-43f2-bc95-6354f218852a';
const I_ODD = 'thenogs-donkey-01-porky-piggin-it'; // real, and not a UUID
const I_URL = 'https://example.com/ep/42';

// The identifier an entry DECLARES: position 2 when there is one, position 1
// otherwise. Every assertion about an ITEM goes through this. Reading `t[1]`
// directly was right while an item entry was two elements; now position 1 is
// the FEED on an item entry, so a `t[1] === itemId(X)` test does not merely
// stop finding the item — it silently answers false, which makes every NEGATIVE
// assertion pass for the wrong reason.
const idOf = (t) => t[2] ?? t[1];
const NO_LOCAL = { groups: [], loose: [] };
const emit = (read, local = NO_LOCAL, baseline = EMPTY_BASELINE) =>
  tagsFromList(mergeFavoritesList({ read, local, baseline }));

// ---------------------------------------------------------------------------
section('Spec vector 1 — a foreign entry survives your republish');
// ---------------------------------------------------------------------------
{
  // Verbatim from the live event: the unknown-medium head group, then the music
  // block. Nothing local at all, so everything here is "foreign".
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['i', `podcast:item:guid:${I_B}`],
    ['i', `podcast:item:guid:${I_C}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  // A LEGACY LIST, so a republish is not byte-identical and must not be: the
  // items are rewritten to name their own feed, which is the one-time migration
  // (spec vector 27). Everything ELSE comes back untouched — the feed entries,
  // the medium blocks, the head run, the `k` tags — and each item takes the guid
  // of the group it was read under, never the last feed on the event.
  const upgraded = [
    ['alt', 'PC 2.0 Favorites'],
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['i', `podcast:guid:${F_UNKNOWN}`, `podcast:item:guid:${I_B}`],
    ['i', `podcast:guid:${F_UNKNOWN}`, `podcast:item:guid:${I_C}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['i', `podcast:guid:${F_MUSIC2}`, `podcast:item:guid:${I_A}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  check('a legacy list we contribute nothing to is upgraded, and nothing else moves',
    emit(parseFavoritesList(wire)), upgraded);

  // THE UPGRADE HAPPENS ONCE. A migration that is not idempotent republishes on
  // every load, forever, and two apps then rewrite the event at each other.
  check('...and reading the result back publishes nothing new',
    emit(parseFavoritesList(upgraded)), upgraded);

  // The foreign entries that are NOT items come back byte for byte, which is
  // what vector 1 is actually about.
  check('every foreign feed entry survives untouched',
    emit(parseFavoritesList(wire)).filter((t) => t[0] === 'i' && t.length === 2),
    wire.filter((t) => t[0] === 'i' && t[1].startsWith('podcast:guid:')));

  // The hard half, and the one that costs another app's data if you get it
  // wrong: the feed IS in our baseline (we opened the group) and we no longer
  // hold it, but a foreign item still sits under it. Dropping the group here
  // deletes the only thing naming that item's parent.
  const baseline = { feeds: [showId(F_MUSIC2)], items: [] };
  const kept = emit(parseFavoritesList(wire), NO_LOCAL, baseline);
  check('a group we published survives while a foreign item remains under it',
    kept.some((t) => t[1] === `podcast:guid:${F_MUSIC2}`), true);
  check('...and so does that item',
    kept.some((t) => idOf(t) === `podcast:item:guid:${I_A}`), true);

  // Same baseline, but now the group is empty — that IS a removal.
  const emptyWire = [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC2}`],
  ];
  check('a group we published with nothing left under it is dropped',
    emit(parseFavoritesList(emptyWire), NO_LOCAL, baseline),
    [['alt', LIST_ALT]]);
}

// ---------------------------------------------------------------------------
section('Spec vector 19 — the same feed twice on the wire loses no item');
// ---------------------------------------------------------------------------
{
  // Well-formed: a reader attaches each item to the group most recently opened
  // above it, and both groups name F_MUSIC. `mergeFavoritesList` used to
  // `continue` on the second one — dropping I_B, a real favorite named
  // nowhere else on the event, on the next publish, with nothing on screen.
  // Found by the spec's conformance suite (`npm run check:conformance`).
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_B}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  const folded = emit(parseFavoritesList(wire));
  check('both items survive a carry, under one group, in wire order',
    folded.filter((t) => t[0] === 'i').map(idOf),
    [`podcast:guid:${F_MUSIC}`, `podcast:item:guid:${I_A}`, `podcast:item:guid:${I_B}`]);

  // The same when this device holds the feed and adds an item of its own: the
  // duplicate's item is folded in ahead of ours, because it was READ.
  const local = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_A), feedRef: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_C), feedRef: showId(F_MUSIC), medium: 'music' },
  ]);
  const added = emit(parseFavoritesList(wire), local, { feeds: [showId(F_MUSIC)], items: [itemId(I_A)] });
  check('...and when we hold the feed, the duplicate\'s item is kept and ours appends',
    added.filter((t) => t[0] === 'i').map(idOf),
    [`podcast:guid:${F_MUSIC}`, `podcast:item:guid:${I_A}`, `podcast:item:guid:${I_B}`, `podcast:item:guid:${I_C}`]);

  // A removal of ours under the duplicate still propagates — folding is not
  // carrying blindly.
  const removed = emit(parseFavoritesList(wire), groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_A), feedRef: showId(F_MUSIC), medium: 'music' },
  ]), { feeds: [showId(F_MUSIC)], items: [itemId(I_A), itemId(I_B)] });
  check('...and an item we published under the duplicate and no longer hold is dropped',
    removed.some((t) => idOf(t) === `podcast:item:guid:${I_B}`), false);
}

// ---------------------------------------------------------------------------
section('Spec vector 2 — an empty list is distinguishable from a read that never happened');
// ---------------------------------------------------------------------------
{
  const merged = parseFavoritesList([['i', `podcast:guid:${F_POD}`]]);
  const local = groupLocalFavorites([{ id: showId(F_POD) }]);

  // The FLAG decides, never the emptiness of readTags. A refactor that
  // populated readTags from a cache would otherwise turn a degraded read into a
  // confident "the list is empty" and republish over it.
  check('a degraded read publishes nothing even with content in hand',
    planFavoritesPublish({ merged, readTags: [], exists: false, trustworthy: false, local }).reason,
    'degraded');
  check('a trustworthy read of a genuinely absent event publishes',
    planFavoritesPublish({ merged, readTags: [], exists: false, trustworthy: true, local }).publish,
    true);
  check('a signed-in user with no favorites does not mint an empty event',
    planFavoritesPublish({
      merged: parseFavoritesList([]), readTags: [], exists: false, trustworthy: true, local: NO_LOCAL,
    }).reason,
    'nothing-to-create');

  // The baseline must be recorded even when nothing is published, or the first
  // unfavorite on this device has nothing to diff against and never propagates.
  const unchanged = planFavoritesPublish({
    merged, readTags: tagsFromList(merged), exists: true, trustworthy: true, local,
  });
  check('an unchanged list still yields a baseline', unchanged.reason === 'unchanged'
    && unchanged.baseline.feeds.length > 0, true);
}

// ---------------------------------------------------------------------------
section('Spec vector 2b — an unhydrated store must not read as "remove everything"');
// ---------------------------------------------------------------------------
{
  // THE REGRESSION THIS SECTION EXISTS FOR. On 2026-08-21 a live account lost
  // 213 groups and 232 items in one publish. The read was healthy, so
  // `trustworthy` was true and the degraded branch never fired.
  //
  // Wire shape lifted from the live event: a group, its items, a second group.
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['i', `podcast:item:guid:${I_B}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
  ];
  const read = parseFavoritesList(wire);

  // The baseline says THIS device published every one of them, which is true —
  // it did, on a previous load. `local` is empty because the store is rebuilt
  // from scratch on every page load and has not hydrated yet.
  const baseline = {
    feeds: [showId(F_MUSIC), showId(F_MUSIC2)],
    items: [itemId(I_A), itemId(I_B)],
  };
  const merged = mergeFavoritesList({ read, local: NO_LOCAL, baseline });

  // The precondition, asserted rather than assumed: the merge really does come
  // out empty. `mergeFavoritesList` is not wrong here — "ours, and we no longer
  // hold it" is satisfied by every entry at once.
  check('an empty store against a full baseline merges to nothing',
    merged.nodes.length, 0);

  const plan = planFavoritesPublish({
    merged, readTags: wire, exists: true, trustworthy: true, local: NO_LOCAL,
  });
  check('...and that is REFUSED, not published', plan.publish, false);
  check('...with a reason that is not "degraded"', plan.reason, 'wholesale-delete');

  // Proof the vector is not vacuous. The implementation this replaced had no
  // such branch, so with `exists` true and the bytes differing it fell straight
  // through to `publish: true`. Assert those conditions hold, or the vector
  // above would pass against the broken code too.
  const wouldHavePublishedBefore =
    merged.nodes.length === 0
    && JSON.stringify(tagsFromList(merged)) !== JSON.stringify(wire);
  check('the pre-fix implementation would have published this', wouldHavePublishedBefore, true);

  // MUST STILL WORK — over-blocking here means unfavoriting stops propagating,
  // which is its own silent data bug.
  const oneLeft = groupLocalFavorites([{ id: showId(F_MUSIC2) }]);
  const partial = planFavoritesPublish({
    merged: mergeFavoritesList({ read, local: oneLeft, baseline }),
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: oneLeft,
  });
  // Removing 3 of 4 is MOST of the list, so since issue #600 it waits for the
  // user's answer rather than going straight to a signer — but it is HELD, not
  // refused: the answer below is what lets it through, so unfavoriting still
  // propagates.
  check('removing all but one is held for the user, not refused',
    [partial.publish, partial.reason, partial.removal], [false, 'mass-removal', { removed: 3, total: 4 }]);
  const partialOk = planFavoritesPublish({
    merged: mergeFavoritesList({ read, local: oneLeft, baseline }),
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: oneLeft,
    removalConfirmed: 3,
  });
  check('...and once the user says yes it still publishes', partialOk.publish, true);
  check('...as an ordinary publish', partialOk.reason, 'publish');

  // The guard keys on the RELAY holding real entries, so a list that never had
  // any is untouched by it — that case still belongs to `nothing-to-create`.
  check('an absent event with nothing local is still nothing-to-create',
    planFavoritesPublish({
      merged: parseFavoritesList([]), readTags: [], exists: false, trustworthy: true, local: NO_LOCAL,
    }).reason,
    'nothing-to-create');

  // An event carrying only its `alt` tag has nothing to lose, so refusing there
  // would strand a user whose list is legitimately empty.
  const altOnly = [['alt', 'PC 2.0 Favorites']];
  check('an alt-only event is not treated as a wholesale delete',
    planFavoritesPublish({
      merged: parseFavoritesList(altOnly), readTags: altOnly, exists: true, trustworthy: true, local: NO_LOCAL,
    }).reason !== 'wholesale-delete',
    true);
}

// ---------------------------------------------------------------------------
section('Spec vector 2c — a baseline the local cache cannot back is not believed');
// ---------------------------------------------------------------------------
{
  // The baseline and the favourites it speaks for are separate localStorage
  // keys of wildly different size — bare ids against hundreds of KB of titles
  // and artwork URLs. `safeSet` mirrors a write it cannot land into memory, and
  // that mirror does not survive a reload. So the small one persists and the
  // large one does not, and the next load reads a baseline naming everything
  // beside a cache holding nothing.
  check('a baseline claiming ids with nothing cached is NOT trusted',
    baselineIsTrustworthy({ feeds: [showId(F_MUSIC)], items: [itemId(I_A)] }, false), false);

  // MUST STILL WORK — all three of these are ordinary states, and refusing any
  // of them stops unfavouriting propagating, which is its own silent data bug.
  check('...but it is trusted the moment this device caches anything',
    baselineIsTrustworthy({ feeds: [showId(F_MUSIC)], items: [itemId(I_A)] }, true), true);
  check('an empty baseline on a device with favourites is fine (first sign-in)',
    baselineIsTrustworthy({ feeds: [], items: [] }, true), true);
  check('an empty baseline on an empty device is fine (fresh install)',
    baselineIsTrustworthy({ feeds: [], items: [] }, false), true);

  // Non-vacuity: the implementation this replaces read the baseline straight
  // off disk and believed it unconditionally.
  const alwaysTrust = () => true;
  check('the pre-fix implementation trusted the dangerous case',
    alwaysTrust() !== baselineIsTrustworthy({ feeds: [showId(F_MUSIC)], items: [] }, false), true);

  // And the point of refusing: with the baseline dropped, nothing on the wire
  // reads as our removal, so the list survives the cycle intact.
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
  ];
  const read = parseFavoritesList(wire);
  const fullBaseline = { feeds: [showId(F_MUSIC)], items: [itemId(I_A)] };
  check('believing it empties the list',
    mergeFavoritesList({ read, local: NO_LOCAL, baseline: fullBaseline }).nodes.length, 0);
  // Compared on the ENTRIES, not byte-for-byte: `tagsFromList` also appends the
  // `k` tags that declare which identifier kinds the list uses, and those are
  // emitter output rather than anything the merge decided.
  const keptTags = tagsFromList(mergeFavoritesList({ read, local: NO_LOCAL, baseline: EMPTY_BASELINE }));
  // Every entry survives. The item is rewritten to name its feed — the
  // migration, not a loss — so this compares what each entry IS, not the bytes
  // the legacy fixture arrived in.
  check('refusing it keeps every entry',
    keptTags.filter((t) => t[0] === 'i').map(idOf),
    wire.filter((t) => t[0] === 'i').map(idOf));
  check('...and their order and medium block with them',
    keptTags.slice(0, wire.length),
    [
      ['alt', 'PC 2.0 Favorites'],
      ['medium', 'music'],
      ['i', `podcast:guid:${F_MUSIC}`],
      ['i', `podcast:guid:${F_MUSIC}`, `podcast:item:guid:${I_A}`],
    ]);
}

// ---------------------------------------------------------------------------
section('Spec vector 2d — "I deleted them all" is not "the store never loaded"');
// ---------------------------------------------------------------------------
{
  // The two are the SAME BYTES — an empty local set beside a baseline that
  // claims ids — and two separate guards refused both, which made deleting a
  // whole list impossible: the removal never published, the cycle recorded an
  // empty baseline over the real one, and the next reload re-adopted every
  // entry off the relay. Reported from a real account, and reproduced with the
  // private half switched off entirely, so it predates it.
  //
  // Only the moment of the action can tell them apart. `storage.favCleared` is
  // written by the store's removers and by nothing else.
  const mine = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: showId(F_POD), medium: 'podcast' },
  ]);
  const wire = tagsFromList(mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: EMPTY_BASELINE }));
  const baseline = baselineForHalves(mine, EMPTY_LOCAL);

  // -- the baseline guard ---------------------------------------------------
  check('an unhydrated store must NOT be believed', baselineIsTrustworthy(baseline, false), false);
  check('...and a deliberate clear MUST be', baselineIsTrustworthy(baseline, false, true), true);
  check('a device that still holds entries is believed either way',
    [baselineIsTrustworthy(baseline, true), baselineIsTrustworthy(baseline, true, true)], [true, true]);
  check('an empty baseline needs no excuse', baselineIsTrustworthy(EMPTY_BASELINE, false), true);

  // -- the planner guard ----------------------------------------------------
  const emptied = mergeFavoritesList({
    read: parseFavoritesList(wire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public'),
  });
  check('the merge really does come out empty', emptied.nodes.length, 0);

  const plan = (intentional) => planFavoritesPublish({
    merged: emptied, readTags: wire, exists: true, trustworthy: true, local: EMPTY_LOCAL,
    privateMerged: EMPTY_PARSED, readPrivateTags: [], readContent: '', privateLocal: EMPTY_LOCAL,
    emptyIsIntentional: intentional,
  });
  check('(naive) with no record of intent the delete is refused', plan(false).reason, 'wholesale-delete');
  check('...which is what made "delete everything" impossible', plan(false).publish, false);
  check('with intent recorded it goes out', plan(true).reason, 'publish');
  check('...and the event it writes holds nothing of ours', plan(true).tags, [['alt', LIST_ALT]]);

  // MUST STILL WORK: intent is not a licence to delete another writer's
  // entries. Only what this device's baseline claims may go.
  const shared = [
    ['alt', LIST_ALT], ['medium', 'music'],
    ['i', showId(F_MUSIC)], ['i', showId(F_MUSIC2)],
    ['k', 'podcast:guid'],
  ];
  const onlyOurs = baselineForHalves(groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]), EMPTY_LOCAL);
  const after = tagsFromList(mergeFavoritesList({
    read: parseFavoritesList(shared), local: EMPTY_LOCAL, baseline: baselineHalf(onlyOurs, 'public'),
  }));
  check('ours goes', after.some((t) => t[1] === showId(F_MUSIC)), false);
  check('theirs stays', after.some((t) => t[1] === showId(F_MUSIC2)), true);
}

// ---------------------------------------------------------------------------
section('Spec vector 3 — idempotence');
// ---------------------------------------------------------------------------
{
  // Everything at once: unknown medium, two media blocks, an orphan, an
  // unrecognized identifier kind, a foreign `k`, and a foreign tag type. A
  // flip-flopping emitter is invisible to any single-pass assertion.
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['zzz', 'a tag type from a newer writer'],
    ['i', `podcast:item:guid:${I_ODD}`],
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['i', `podcast:item:guid:${I_B}`],
    ['medium', 'music'],
    ['i', 'podcast:publisher:guid:9b0f1c4e-1111-2222-3333-444455556666'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
    ['k', 'future:kind'],
  ];
  const once = emit(parseFavoritesList(wire));
  const twice = emit(parseFavoritesList(once));
  check('merge(parse(output)) === output', twice, once);

  // Stated as a fixed point, NOT as output === input. Where the read was
  // interleaved, contiguity legitimately rewrites the first pass; a vector
  // written the naive way fails correctly and gets "fixed" wrongly.
  const interleaved = [
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC2}`],
  ];
  const first = emit(parseFavoritesList(interleaved));
  check('an interleaved read is repaired into contiguous medium blocks', first, [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['k', 'podcast:guid'],
  ]);
  check('and the repair is itself a fixed point', emit(parseFavoritesList(first)), first);
}

// ---------------------------------------------------------------------------
section('Spec vector 4 — an unrecognized tag or identifier kind survives');
// ---------------------------------------------------------------------------
{
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['zzz', 'payload', 'second element'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', 'something:else:entirely', 'wss://relay.example'],
    ['i', `podcast:item:guid:${I_A}`],
    ['k', 'podcast:guid'],
    ['k', 'future:kind'],
  ];
  const out = emit(parseFavoritesList(wire));

  check('an unknown tag type survives, whole',
    out.some((t) => JSON.stringify(t) === JSON.stringify(['zzz', 'payload', 'second element'])), true);
  check('an unknown identifier kind survives with its third element',
    out.some((t) => JSON.stringify(t) === JSON.stringify(['i', 'something:else:entirely', 'wss://relay.example'])), true);
  check('a foreign k survives', out.some((t) => t[0] === 'k' && t[1] === 'future:kind'), true);

  // The one that matters most: an unrecognized `i` must not re-parent the
  // entries after it. The item below belongs to F_MUSIC, not to nothing.
  const parsed = parseFavoritesList(out);
  // Read off the ITEM's own tag now, because the publish above rewrote it with
  // the feed it resolved to. That is the assertion either way: the item belongs
  // to F_MUSIC, and the unreadable entry between them changed nothing.
  check('an unrecognized i between a feed and its item does not re-parent the item',
    partitionList(parsed).items.map((i) => [i.itemGuid, i.feedGuid]), [[I_A, F_MUSIC]]);
  check('...and it stays inside the music block, in position',
    out.findIndex((t) => t[1] === 'something:else:entirely')
      > out.findIndex((t) => t[0] === 'medium' && t[1] === 'music'), true);
}

// ---------------------------------------------------------------------------
section('Spec vector 5 — placement');
// ---------------------------------------------------------------------------
{
  const parsed = parseFavoritesList([
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['i', `podcast:item:guid:${I_A}`],
  ]);
  const groups = parsed.nodes.filter((n) => n.t === 'group').map((n) => n.group);
  check('an item attaches to the MOST RECENTLY opened group, not the first',
    groups.map((g) => g.itemGuids), [[], [], [I_A]]);
  check('a group before any medium tag reads as unknown', groups[0].medium, undefined);
  // Asserted explicitly rather than as `=== undefined` alone: defaulting to
  // podcast is wrong for exactly the half of the list the hint exists to
  // separate, and it is the mistake the spec calls out by name.
  check('...and specifically NOT podcast', groups[0].medium === 'podcast', false);
  check('the running medium applies to every entry after it',
    [groups[1].medium, groups[2].medium], ['music', 'music']);
}

// ---------------------------------------------------------------------------
section('Spec vector 6 — a URL-shaped item guid does not corrupt its k tag');
// ---------------------------------------------------------------------------
{
  // "Everything before the last colon" would yield `podcast:item:guid:https` —
  // a k value no relay filter matches, breaking #k discovery with nothing
  // visibly wrong.
  check('the kind comes from the table, not a colon scan',
    identifierKind(itemId(I_URL)), 'podcast:item:guid');
  const out = emit(parseFavoritesList([
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_URL}`],
  ]));
  check('and the emitted k set contains no scanned fragment',
    out.filter((t) => t[0] === 'k').map((t) => t[1]), ['podcast:guid', 'podcast:item:guid']);
  check('a non-UUID item guid is still an item', parseItemGuid(itemId(I_ODD)), I_ODD);
}

// ---------------------------------------------------------------------------
section('Spec vector 7 — both k layouts parse identically');
// ---------------------------------------------------------------------------
{
  const entries = [
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
  ];
  const paired = parseFavoritesList([
    ['alt', 'PC 2.0 Favorites'],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['k', 'podcast:guid'],
    ['i', `podcast:item:guid:${I_A}`],
    ['k', 'podcast:item:guid'],
  ]);
  const trailing = parseFavoritesList([['alt', 'PC 2.0 Favorites'], ...entries,
    ['k', 'podcast:guid'], ['k', 'podcast:item:guid']]);
  // A reader that walks i/k in pairs reads the current form as an EMPTY LIBRARY
  // rather than as an error, which is the worst failure the format allows.
  check('the paired and one-per-kind layouts describe the same list',
    JSON.stringify(paired), JSON.stringify(trailing));
}

// ---------------------------------------------------------------------------
section('Emission layout');
// ---------------------------------------------------------------------------
{
  const out = emit(parseFavoritesList([
    ['alt', 'Someone else’s label'],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['i', `podcast:guid:${F_UNKNOWN}`], // no medium above it? no — inherits podcast
  ]));
  check('alt is first and ours', out[0], ['alt', LIST_ALT]);
  check('alt appears exactly once', out.filter((t) => t[0] === 'alt').length, 1);

  const withUnknown = emit(parseFavoritesList([
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
  ]));
  check('unknown-medium groups are emitted BEFORE the first medium tag',
    withUnknown.findIndex((t) => t[1] === `podcast:guid:${F_UNKNOWN}`)
      < withUnknown.findIndex((t) => t[0] === 'medium'), true);
  check('no ["medium","unknown"] is ever invented',
    withUnknown.some((t) => t[0] === 'medium' && t[1] === 'unknown'), false);

  const ks = withUnknown.filter((t) => t[0] === 'k');
  check('k tags are trailing', withUnknown.slice(-ks.length).every((t) => t[0] === 'k'), true);
  check('k is one per distinct kind, not one per entry', ks.length, 1);
}

// ---------------------------------------------------------------------------
section('The baseline — foreign entry vs. one we removed');
// ---------------------------------------------------------------------------
{
  const wire = [
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['i', `podcast:item:guid:${I_B}`],
  ];

  // We published both items; we still hold I_A. I_B is a removal.
  const local = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' }]);
  const baseline = { feeds: [showId(F_MUSIC)], items: [itemId(I_A), itemId(I_B)] };
  const out = emit(parseFavoritesList(wire), local, baseline);
  check('an item we published and no longer hold is removed',
    out.some((t) => idOf(t) === `podcast:item:guid:${I_B}`), false);
  check('an item we still hold stays',
    out.some((t) => idOf(t) === `podcast:item:guid:${I_A}`), true);

  // An item we never published, sitting under a feed we hold, is another app's.
  const out2 = emit(parseFavoritesList(wire), local, { feeds: [showId(F_MUSIC)], items: [itemId(I_A)] });
  check('an item we never published is not ours to delete',
    out2.some((t) => idOf(t) === `podcast:item:guid:${I_B}`), true);

  // An empty baseline must delete nothing — a device that has never synced
  // holds no opinion about what anyone else added.
  check('an empty baseline deletes nothing',
    emit(parseFavoritesList(wire), NO_LOCAL, EMPTY_BASELINE), tagsFromList(parseFavoritesList(wire)));

  // The shape of a real deletion, kept here because the merge is only ever as
  // truthful as the baseline it is handed. An itemless group we never wrote
  // survives on an empty baseline and is DESTROYED by one that falsely names
  // it — which is what a baseline carried over from a different address is. The
  // rule the merge implements is right; the input was a lie. See
  // `storage.favBaseline`, which starts empty for exactly this reason.
  const foreignAlbum = [['medium', 'music'], ['i', `podcast:guid:${F_MUSIC}`]];
  check('an itemless group we never published survives',
    emit(parseFavoritesList(foreignAlbum), NO_LOCAL, EMPTY_BASELINE)
      .some((t) => t[1] === `podcast:guid:${F_MUSIC}`), true);
  check('...and a baseline that falsely claims it is what deletes it',
    emit(parseFavoritesList(foreignAlbum), NO_LOCAL, { feeds: [showId(F_MUSIC)], items: [] })
      .some((t) => t[1] === `podcast:guid:${F_MUSIC}`), false);

  // Removal must propagate even when the parent group is no longer ours.
  const orphanedRemoval = emit(parseFavoritesList(wire), NO_LOCAL,
    { feeds: [], items: [itemId(I_B)] });
  check('an item removal propagates under a group we do not hold',
    orphanedRemoval.some((t) => idOf(t) === `podcast:item:guid:${I_B}`), false);

  // A feed another writer removed must not come back just because we still
  // have a local row for it — that is the resurrection loop.
  const localOnly = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  check('a feed another app removed is not resurrected by this device',
    emit(parseFavoritesList([]), localOnly, { feeds: [showId(F_MUSIC)], items: [] }),
    [['alt', LIST_ALT]]);
  check('but a genuinely new local favorite IS published',
    emit(parseFavoritesList([]), localOnly, EMPTY_BASELINE).some((t) => t[1] === `podcast:guid:${F_MUSIC}`),
    true);

  // The case that "don't resurrect" gets wrong if it stops at the group: the
  // album is gone from the relay and we published it, but the user has since
  // favorited a track from it HERE. The track is new, so it must go up — and it
  // cannot be placed without reopening the group that names its parent.
  const newTrackUnderRemovedFeed = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' },
  ]);
  const revived = emit(parseFavoritesList([]), newTrackUnderRemovedFeed,
    { feeds: [showId(F_MUSIC)], items: [] });
  check('a new track under a feed another app removed is still published',
    revived.some((t) => idOf(t) === `podcast:item:guid:${I_A}`), true);
  check('...and its parent group is reopened to place it',
    revived.some((t) => t[1] === `podcast:guid:${F_MUSIC}`), true);
  // The group comes back ONLY to carry the track — it is not a revived feed
  // favorite, and an itemless revival would be exactly the resurrection loop.
  check('...but a removed feed with nothing new under it still stays gone',
    emit(parseFavoritesList([]), localOnly, { feeds: [showId(F_MUSIC)], items: [] })
      .some((t) => t[1] === `podcast:guid:${F_MUSIC}`), false);

  // The SAME rule one level in, and the half that shipped missing: an item
  // another writer removed, under a group that SURVIVED because other tracks
  // are still on it. The absent-group branch above filters these; the
  // present-group branch appended every local item it did not already see, so
  // whether a removal stuck depended on whether its album happened to have a
  // second track on the list. Two writers is enough to see it — a phone and a
  // laptop, or this app and StableKraft — and the loser is whoever pressed the
  // heart last: their unfavorite is undone silently, on someone else's device.
  const survivingGroup = [
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', itemId(I_C)],            // a sibling track keeps the group alive
  ];
  const stillHoldsRemoved = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' },   // published, then removed elsewhere
    { id: itemId(I_C), feedRef: F_MUSIC, medium: 'music' },
  ]);
  check('an item another app removed is not resurrected under a surviving group',
    emit(parseFavoritesList(survivingGroup), stillHoldsRemoved,
      { feeds: [showId(F_MUSIC)], items: [itemId(I_A), itemId(I_C)] })
      .some((t) => idOf(t) === itemId(I_A)), false);

  // The mirror, and the reason the test is the BASELINE and not mere absence
  // from the read: a track the user has just favorited here has never been
  // published, so it is not a removal and must go up.
  check('...but a genuinely new track under that group IS published',
    emit(parseFavoritesList(survivingGroup), stillHoldsRemoved,
      { feeds: [showId(F_MUSIC)], items: [itemId(I_C)] })
      .some((t) => idOf(t) === itemId(I_A)), true);
}

// ---------------------------------------------------------------------------
section('The baseline — a cycle that paints nothing claims only what is held here');
// ---------------------------------------------------------------------------
{
  // The tab is open with F_MUSIC. Another app adds F_POD, with an item. Two
  // heart presses follow, and no hydrate between them: the second one deleted
  // the other app's entries, because the first had claimed them.
  const pair = (feed, item) => `${showId(feed)}|${itemId(item)}`;
  const held = (feeds, items = []) => groupLocalFavorites([
    ...feeds.map((f) => ({ id: showId(f) })),
    ...items.map(([f, i]) => ({ id: itemId(i), feedRef: f })),
  ]);
  const press = (tags, local, baseline, mode = 'public', guard = true) => {
    const pub = mode === 'public';
    const merged = mergeFavoritesList({ read: parseFavoritesList(tags), local, baseline: pub
      ? { feeds: baseline.feeds, items: baseline.items }
      : { feeds: baseline.privateFeeds ?? [], items: baseline.privateItems ?? [] } });
    const plan = planFavoritesPublish({
      merged: pub ? merged : EMPTY_PARSED, readTags: pub ? tags : [['alt', LIST_ALT]],
      exists: true, trustworthy: true, local: pub ? local : NO_LOCAL, mode,
      privateMerged: pub ? EMPTY_PARSED : merged, readPrivateTags: pub ? [] : tags,
      readContent: pub ? '' : 'sealed', privateUnreadable: false,
      privateLocal: pub ? NO_LOCAL : local, held: local, previousBaseline: baseline,
    });
    return {
      tags: pub ? plan.tags : plan.privateTags,
      baseline: guard ? claimsHeldHere(plan.baseline, local, baseline) : plan.baseline,
    };
  };
  const theirs = [['i', showId(F_POD)], ['i', showId(F_UNKNOWN), itemId(I_C)]];
  const has = (tags) => theirs.map((t) => tags.some((x) => idOf(x) === idOf(t)));
  for (const mode of ['public', 'private']) {
    const before = mode === 'public'
      ? { feeds: [showId(F_MUSIC)], items: [] }
      : { feeds: [], items: [], privateFeeds: [showId(F_MUSIC)], privateItems: [] };
    const wire = [['alt', LIST_ALT], ['i', showId(F_MUSIC)], ...theirs];
    const one = press(wire, held([F_MUSIC], [[F_MUSIC2, I_A]]), before, mode);
    check(`${mode}: the first heart keeps the other app's show and song`, has(one.tags), [true, true]);
    const [feeds, items] = mode === 'public'
      ? [one.baseline.feeds, one.baseline.items] : [one.baseline.privateFeeds, one.baseline.privateItems];
    check(`${mode}: ...and claims neither`, [feeds.includes(showId(F_POD)), items.includes(pair(F_UNKNOWN, I_C))], [false, false]);
    check(`${mode}: ...but claims what is held here, the song with its feed`,
      [feeds, items], [[showId(F_MUSIC)], [pair(F_MUSIC2, I_A)]]);
    const two = press(one.tags, held([F_MUSIC]), one.baseline, mode);
    check(`${mode}: the second heart keeps them too`, has(two.tags), [true, true]);
    check(`${mode}: ...and still removes our own song`, two.tags.some((t) => idOf(t) === itemId(I_A)), false);
  }
  // What the guard is for: the planner's own baseline, recorded as it is.
  const bare = press([['alt', LIST_ALT], ['i', showId(F_MUSIC)], ...theirs], held([F_MUSIC], [[F_MUSIC2, I_A]]),
    { feeds: [showId(F_MUSIC)], items: [] }, 'public', false);
  check('without the guard the second heart deletes them',
    has(press(bare.tags, held([F_MUSIC]), bare.baseline, 'public', false).tags), [false, false]);

  // A half this cycle could not read keeps every claim it had.
  const sealed = { feeds: [], items: [], privateFeeds: [showId(F_POD)], privateItems: [pair(F_UNKNOWN, I_C)] };
  check('a claim from before is kept, held or not', claimsHeldHere(sealed, NO_LOCAL, sealed), sealed);
  check('a song held with no known feed keeps the claim of the pair',
    claimsHeldHere({ feeds: [], items: [pair(F_UNKNOWN, I_C)] }, { groups: [], loose: [{ tag: ['i', itemId(I_C)] }] }, EMPTY_BASELINE).items,
    [pair(F_UNKNOWN, I_C)]);
}

// ---------------------------------------------------------------------------
section('After an outage: the claims from before it, and the later ones that the list names');
// ---------------------------------------------------------------------------
{
  const list = (...ids) => parseFavoritesList([['alt', LIST_ALT], ...ids]);
  const feed = (g) => ['i', showId(g)];
  const song = (i, f) => ['i', itemId(i), '', showId(f)];
  const pair = (f, i) => itemClaim(itemId(i), f);
  const claims = (feeds, items = [], privateFeeds = [], privateItems = []) => ({ feeds: feeds.map(showId), items, privateFeeds: privateFeeds.map(showId), privateItems });
  const before = claims([F_MUSIC], [pair(F_MUSIC, I_A)]);
  const later = claims([F_MUSIC, F_POD], [pair(F_MUSIC, I_A), pair(F_MUSIC2, I_B)]);
  const none = list();
  check('a later version of this device names them all: all stay',
    claimsAfterOutage(before, later, list(feed(F_MUSIC), feed(F_POD), song(I_A, F_MUSIC), song(I_B, F_MUSIC2)), none), later);
  check('a list from elsewhere does not name the later ones: they go, so they are added to it',
    claimsAfterOutage(before, later, list(feed(F_MUSIC), feed(F_UNKNOWN), song(I_A, F_MUSIC)), none), before);
  check('what it names and nobody here claimed stays another writer\'s',
    claimsAfterOutage(before, before, list(feed(F_UNKNOWN), song(I_C, F_UNKNOWN)), none), before);
  check('taken off in the outage: the claim from before is there, so it is taken off that list too',
    claimsAfterOutage(before, claims([]), list(feed(F_MUSIC), song(I_A, F_MUSIC)), none), before);
  check('the same item guid in another show is no claim',
    claimsAfterOutage(claims([]), claims([], [pair(F_MUSIC2, I_B)]), list(song(I_B, F_UNKNOWN)), none).items, []);
  check('...and with no show on the list the guid alone counts',
    claimsAfterOutage(claims([]), claims([], [itemId(I_B)]), list(song(I_B, F_UNKNOWN)), none).items, [itemId(I_B)]);
  const sealedLater = claims([], [], [F_POD], [pair(F_POD, I_C)]);
  check('the encrypted half: by the same rule when it opened',
    claimsAfterOutage(claims([]), sealedLater, none, list(feed(F_POD))), claims([], [], [F_POD], []));
  check('...and all of its claims stay when it did not', claimsAfterOutage(claims([]), sealedLater, none, null), sealedLater);
  check('...as they are: the ones from before wait for the read that opens it',
    claimsAfterOutage(claims([], [], [F_MUSIC], [pair(F_MUSIC, I_A)]), sealedLater, none, null), sealedLater);
  check('taken off in the outage, and that list does not name it any more: nothing is left to take off',
    claimsAfterOutage(before, claims([]), list(feed(F_UNKNOWN)), none), claims([]));
}

// ---------------------------------------------------------------------------
section('Medium is sticky');
// ---------------------------------------------------------------------------
{
  const wire = [['medium', 'music'], ['i', `podcast:guid:${F_MUSIC}`]];
  const local = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'podcast' }]);
  const out = emit(parseFavoritesList(wire), local, EMPTY_BASELINE);
  // "Prefer my own resolved value" does not converge: two apps holding
  // different values rewrite the event at each other forever, each publish
  // locally reasonable, the only symptom being that it never stops.
  check('a local value never overwrites a medium another writer set',
    out.find((t) => t[0] === 'medium')[1], 'music');

  const gap = emit(parseFavoritesList([['i', `podcast:guid:${F_MUSIC}`]]), local, EMPTY_BASELINE);
  check('but it does fill a gap', gap.find((t) => t[0] === 'medium')[1], 'podcast');
}

// ---------------------------------------------------------------------------
section('Malformed and unplaceable entries');
// ---------------------------------------------------------------------------
{
  // Old versions of this app wrote feed IDs rather than guids. They are not
  // feeds we can open a group for, but "this app can't read it" is not the same
  // claim as "this is junk" — they are preserved, and removable only through
  // the explicit cleanup hook.
  const parsed = parseFavoritesList([['i', 'podcast:guid:920666']]);
  check('a malformed feed guid becomes a loose entry, not a group',
    parsed.nodes.map((n) => n.t), ['loose']);
  check('...and is carried through a republish',
    emit(parsed), [['alt', LIST_ALT], ['i', 'podcast:guid:920666'], ['k', 'podcast:guid']]);
  check('...and is reported as malformed', partitionList(parsed).malformed, ['podcast:guid:920666']);
  check('parseShowGuid rejects it outright', parseShowGuid('podcast:guid:920666'), null);

  // A favorited item whose parent we never learned rides as an orphan rather
  // than being dropped: losing a track because we can't name its album is a
  // worse trade than an unplaceable entry.
  const orphanLocal = groupLocalFavorites([{ id: itemId(I_A), medium: 'music' }]);
  check('an item with no parent is kept as an orphan, not dropped',
    orphanLocal.loose.map((l) => l.tag), [['i', `podcast:item:guid:${I_A}`]]);
  check('an item whose parent is not a UUID is also an orphan',
    groupLocalFavorites([{ id: itemId(I_A), feedRef: '920666' }]).groups.length, 0);

  // And it must be removable, or the user has a favorite they can never undo.
  const orphanWire = [['i', `podcast:item:guid:${I_A}`]];
  check('an orphan we published and no longer hold is removed',
    emit(parseFavoritesList(orphanWire), NO_LOCAL, { feeds: [], items: [itemId(I_A)] }),
    [['alt', LIST_ALT]]);
  check('an orphan we never published is not ours to delete',
    emit(parseFavoritesList(orphanWire), NO_LOCAL, EMPTY_BASELINE)
      .some((t) => idOf(t) === `podcast:item:guid:${I_A}`), true);
  check('baselineFrom records orphans, or the above could never fire',
    baselineFrom(orphanLocal).items, [`podcast:item:guid:${I_A}`]);
}

// ---------------------------------------------------------------------------
section('A feed group is not always a favorite');
// ---------------------------------------------------------------------------
{
  // Opening a group is the only way to name an item's parent, so a group
  // appears whether or not the feed was favorited. Reading every group as a
  // favorite manufactures albums the user never chose — measured at 159 of 197
  // groups on the live list this was built against.
  const p = partitionList(parseFavoritesList([
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
  ]));
  check('a group with items is not an unambiguous favorite',
    p.feeds.map((f) => [f.feedGuid, f.itemless]), [[F_MUSIC, false], [F_MUSIC2, true]]);
  check('an item takes its group medium — PC2.0 has no per-item medium',
    p.items, [{ itemGuid: I_A, feedGuid: F_MUSIC, medium: 'music' }]);
}

// ---------------------------------------------------------------------------
section('The store projection is a fixed point');
// ---------------------------------------------------------------------------
{
  // What we render is what we would republish. Without this, a rendering pass
  // can quietly change the wire on the next publish.
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['i', `podcast:item:guid:${I_B}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:item:guid:${I_A}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  const read = parseFavoritesList(wire);
  const local = groupLocalFavorites(entriesFromList(read));
  const once = tagsFromList(mergeFavoritesList({ read, local, baseline: baselineFrom(local) }));

  // The fixture is a LEGACY list, so the first pass upgrades its items and is
  // not expected to reproduce the input. Each item takes the guid of the group
  // it was read under — I_B from the head run, I_A from the music run — and
  // nothing else moves.
  // Each item takes the guid of the group it was read under — I_B from the head
  // run, I_A from the music run — and each run comes out in BAND order: albums
  // and podcasts first, then the tracks grouped by the feed they name. So
  // F_MUSIC2 moves ahead of I_A here, and that reordering moves no data,
  // because I_A carries its own feed guid.
  check('one pass upgrades the legacy items and bands each run', once, [
    ['alt', 'PC 2.0 Favorites'],
    ['i', `podcast:guid:${F_UNKNOWN}`],
    ['i', `podcast:guid:${F_UNKNOWN}`, `podcast:item:guid:${I_B}`],
    ['medium', 'music'],
    ['i', `podcast:guid:${F_MUSIC}`],
    ['i', `podcast:guid:${F_MUSIC2}`],
    ['i', `podcast:guid:${F_MUSIC}`, `podcast:item:guid:${I_A}`],
    ['medium', 'podcast'],
    ['i', `podcast:guid:${F_POD}`],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ]);

  // THE FIXED POINT, which is the property this section exists for: render the
  // upgraded list, regroup it out of the store, merge, and the wire comes back
  // unchanged. Without it a rendering pass can quietly rewrite the event on
  // every publish.
  const read2 = parseFavoritesList(once);
  const local2 = groupLocalFavorites(entriesFromList(read2));
  check('render → regroup → merge reproduces the wire',
    tagsFromList(mergeFavoritesList({ read: read2, local: local2, baseline: baselineFrom(local2) })),
    once);
}

// ---------------------------------------------------------------------------
section('Spec vector 4b — an opaque `content` survives a republish');
// ---------------------------------------------------------------------------
{
  // The spec's sibling to vector 4, and the reason the carry rule ships ahead
  // of the private half: rule 4 covers TAGS and says nothing about `content`,
  // so a writer following the document to the letter republishes the empty
  // string the format has specified from the start — and erases every private
  // entry another app wrote, silently, with no undo.
  const wire = [['alt', LIST_ALT], ['i', showId(F_MUSIC)]];
  const local = groupLocalFavorites([{ id: showId(F_POD) }]);
  const CIPHER = 'AkVn3xQ==someoneElsesPrivateFavorites';

  const p = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(wire), local, baseline: EMPTY_BASELINE }),
    readTags: wire,
    exists: true,
    trustworthy: true,
    local,
    readContent: CIPHER,
    privateMerged: null,
    privateUnreadable: true,
  });

  check('a public-half change still publishes over an unreadable private half', p.publish, true);
  check('...and the ciphertext is carried byte for byte', p.content, CIPHER);
  check('...and nothing is re-encrypted', p.encryptPrivate, false);

  // The control is the shipping behaviour of every writer that has never heard
  // of a private half — including this app until now.
  const naiveContent = () => '';
  check('(naive) blanking `content` on republish destroys it', naiveContent() !== p.content, true);

  // And a change we cannot express is refused rather than guessed at.
  const priv = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(wire), local, baseline: EMPTY_BASELINE }),
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateLocal: local,
    readContent: CIPHER,
    privateMerged: null,
    privateUnreadable: true,
  });
  check('a PRIVATE-half change over a blob we cannot read is refused', priv.publish, false);
  check('...and says so', priv.reason, 'private-unreadable');
}

// ---------------------------------------------------------------------------
section('The private half — idempotence is on the DECRYPTED array');
// ---------------------------------------------------------------------------
{
  // NIP-44 draws a fresh nonce per encryption, so the same entries produce
  // different bytes every time. Compare ciphertext and the byte test can never
  // report 'unchanged': every page load republishes and two apps rewrite the
  // event at each other forever, this time self-inflicted.
  const privLocal = groupLocalFavorites([
    { id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' },
  ]);
  // What this device would have written the first time.
  const onWire = tagsFromList(
    mergeFavoritesList({ read: EMPTY_PARSED, local: privLocal, baseline: EMPTY_BASELINE }),
  );
  const baseline = baselineForHalves(EMPTY_LOCAL, privLocal);
  const pubWire = [['alt', LIST_ALT]];

  const p = planFavoritesPublish({
    merged: mergeFavoritesList({
      read: parseFavoritesList(pubWire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public'),
    }),
    readTags: pubWire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: mergeFavoritesList({
      read: parseFavoritesList(onWire), local: privLocal, baseline: baselineHalf(baseline, 'private'),
    }),
    readPrivateTags: onWire,
    readContent: 'nip44:nonce-from-last-time:…',
    privateLocal: privLocal,
  });

  check('reading our own private half back publishes nothing', p.reason, 'unchanged');
  check('...and does not spend an encryption to find that out', p.encryptPrivate, false);
  check('...and leaves `content` exactly as it was', p.content, 'nip44:nonce-from-last-time:…');

  // The control: encrypt first, compare the result.
  const naiveEncrypt = (plaintext, nonce) => `nip44:${nonce}:${plaintext}`;
  const pt = encodePrivateFavorites(onWire);
  check(
    '(naive) comparing ciphertext republishes an unchanged list',
    naiveEncrypt(pt, 'a') !== naiveEncrypt(pt, 'b'),
    true,
  );
}

// ---------------------------------------------------------------------------
section('The private half — the SECOND publish is the one that breaks');
// ---------------------------------------------------------------------------
{
  // A regression pin for a real bug on this branch: `cycleOptionsFor` passed a
  // bare `purpose`, undefined on every background cycle, so `syncFavorites`
  // read with `decryptPrivate: false`. The FIRST private publish worked — an
  // empty `content` needs no decrypt — and every one after it silently refused,
  // because the planner (correctly) will not write over a blob it cannot read.
  //
  // Hearts fill, nothing propagates, one console warn. This is what that looks
  // like as a sequence, and it is why "did we decrypt" is not a performance
  // question in private mode.
  const one = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  const two = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: showId(F_POD), medium: 'podcast' },
  ]);
  const pubWire = [['alt', LIST_ALT]];

  // Publish 1: nothing encrypted yet, so there is nothing to decrypt.
  const first = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(pubWire), local: EMPTY_LOCAL, baseline: EMPTY_BASELINE }),
    readTags: pubWire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: mergeFavoritesList({ read: EMPTY_PARSED, local: one, baseline: EMPTY_BASELINE }),
    readPrivateTags: [],
    readContent: '',
    privateUnreadable: false,
    privateLocal: one,
  });
  check('the first private publish goes out', first.reason, 'publish');
  check('...and encrypts', first.encryptPrivate, true);

  const onWire = first.privateTags;
  const baseline = baselineForHalves(EMPTY_LOCAL, one);

  // Publish 2, THE BUG: `content` is now a ciphertext, and this cycle did not
  // decrypt it.
  const blind = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(pubWire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public') }),
    readTags: pubWire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: null,          // <- did not decrypt
    readPrivateTags: [],
    readContent: 'nip44:…',
    privateUnreadable: true,
    privateLocal: two,            // the user just favorited a second thing
  });
  check('a private cycle that did NOT decrypt refuses the second publish', blind.reason, 'private-unreadable');
  check('...so the new favorite never reaches a relay', blind.publish, false);

  // Publish 2, FIXED: the same cycle, having decrypted.
  const seeing = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(pubWire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public') }),
    readTags: pubWire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: mergeFavoritesList({
      read: parseFavoritesList(onWire), local: two, baseline: baselineHalf(baseline, 'private'),
    }),
    readPrivateTags: onWire,
    readContent: 'nip44:…',
    privateUnreadable: false,
    privateLocal: two,
  });
  check('having decrypted, the same cycle publishes', seeing.reason, 'publish');
  check('...and the new favorite is in the tags it will encrypt',
    seeing.privateTags.some((t) => t[1] === showId(F_POD)), true);
  check('...and the one already there survived',
    seeing.privateTags.some((t) => t[1] === showId(F_MUSIC)), true);
}

// ---------------------------------------------------------------------------
section('The private half — a move is a removal AND an addition');
// ---------------------------------------------------------------------------
{
  // This is the spec's "the baseline gains a job too". Against ONE shared
  // baseline the two steps of a move cancel destructively and the entry is
  // deleted outright, with every other guard satisfied.
  const mine = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  const wire = tagsFromList(
    mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: EMPTY_BASELINE }),
  );
  // We published it, publicly. Now the user switches to private.
  const split = baselineForHalves(mine, EMPTY_LOCAL);

  const movedOut = tagsFromList(mergeFavoritesList({
    read: parseFavoritesList(wire), local: EMPTY_LOCAL, baseline: baselineHalf(split, 'public'),
  }));
  const movedIn = tagsFromList(mergeFavoritesList({
    read: EMPTY_PARSED, local: mine, baseline: baselineHalf(split, 'private'),
  }));

  check('the public half drops it', movedOut, [['alt', LIST_ALT]]);
  check('the private half gains it', movedIn, [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid'],
  ]);

  // THE CONTROL. One baseline, no halves — which is what this app shipped
  // before, and what the spec warns costs the entry.
  const shared = baselineFrom(mine);
  const movedInShared = tagsFromList(mergeFavoritesList({
    read: EMPTY_PARSED, local: mine, baseline: shared,
  }));
  check('(naive) one shared baseline eats the entry it was moving', movedInShared, [['alt', LIST_ALT]]);

  // And the round trip survives a SECOND cycle: the new baseline names it on
  // the private side only, so the next read does not read it back as a removal.
  const after = baselineForHalves(EMPTY_LOCAL, mine);
  const second = tagsFromList(mergeFavoritesList({
    read: parseFavoritesList(movedIn), local: mine, baseline: baselineHalf(after, 'private'),
  }));
  check('...and the next cycle is a fixed point', second, movedIn);
}

// ---------------------------------------------------------------------------
section('The private half — an ADOPTED list must enter the baseline');
// ---------------------------------------------------------------------------
{
  // Reported from a real account, on a device seeing it for the first time:
  // switching to Private left all 12 favorites in the public tags AND wrote an
  // encrypted copy beside them. Both halves, at once — the opposite of what the
  // switch promises, and a leak rather than a display bug.
  //
  // The cause is a baseline that names nothing. `runHydrate` plans BEFORE it
  // paints (deliberately), so its `local` is what the device held on the way in
  // — nothing, on a fresh device. The list it then adopts off the relay was
  // recorded as "I published none of this".
  //
  // That is harmless with one half: an empty baseline yields no removals, so
  // the next publish is a pure union, and the spec says so outright. With two
  // halves it is a leak, because a MOVE is expressed as a removal from one half
  // plus an addition to the other, and a baseline naming nothing cannot remove.
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC)],
    ['i', showId(F_MUSIC2)],
    ['k', 'podcast:guid'],
  ];
  const read = parseFavoritesList(wire);
  // The device adopted the wire, so this is exactly what it now holds.
  const adopted = groupLocalFavorites(entriesFromList(read));
  check('the adopted list round-trips to the same wire', tagsFromList(
    mergeFavoritesList({ read: EMPTY_PARSED, local: adopted, baseline: EMPTY_BASELINE }),
  ), wire);

  const switchTo = (baseline) => ({
    pub: tagsFromList(mergeFavoritesList({
      read: parseFavoritesList(wire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public'),
    })),
    priv: tagsFromList(mergeFavoritesList({
      read: EMPTY_PARSED, local: adopted, baseline: baselineHalf(baseline, 'private'),
    })),
  });

  // THE BUG, stated as a vector: nothing recorded ⇒ the entries end up in BOTH.
  const blind = switchTo(EMPTY_BASELINE);
  check('(naive) an empty baseline leaves them in the public half', blind.pub.filter((t) => t[0] === 'i').length, 2);
  check('(naive) ...while also writing them into the private half', blind.priv.filter((t) => t[0] === 'i').length, 2);

  // THE FIX: record what the device adopted, then the switch is a move.
  const recorded = baselineForHalves(adopted, EMPTY_LOCAL);
  check('an adopted list names every entry it took on', recorded.feeds.length, 2);
  const moved = switchTo(recorded);
  check('the public half empties', moved.pub.filter((t) => t[0] === 'i').length, 0);
  check('...and the private half holds them', moved.priv.filter((t) => t[0] === 'i').length, 2);

  // MUST STILL WORK: adopting does not claim another writer's entries as ours
  // to delete — only what `entriesFromList` says this device can represent.
  const withForeign = parseFavoritesList([
    ...wire.slice(0, 3),
    ['i', 'something:else:entirely'],
    ['i', showId(F_MUSIC2)],
    ['k', 'podcast:guid'],
  ]);
  const adoptedForeign = groupLocalFavorites(entriesFromList(withForeign));
  const b2 = baselineForHalves(adoptedForeign, EMPTY_LOCAL);
  check('an unreadable entry is never entered into the baseline',
    b2.feeds.concat(b2.items).some((x) => x === 'something:else:entirely'), false);
  check('...and it survives the switch untouched',
    tagsFromList(mergeFavoritesList({
      read: withForeign, local: EMPTY_LOCAL, baseline: baselineHalf(b2, 'public'),
    })).some((t) => t[1] === 'something:else:entirely'), true);
}

// ---------------------------------------------------------------------------
section('The private half — an ambiguous wire is a QUESTION; an EMPTY one is not');
// ---------------------------------------------------------------------------
{
  // Found by a security review of this branch. `seedFavoritesMode` decides
  // which half an account keeps its favorites in when this device has no
  // recorded choice, and it tested the PUBLIC half first — which fails OPEN.
  //
  // kind:10333 is one shared, multi-writer event, so a single plaintext `i`
  // tag from any other writer sits happily beside an encrypted half. Nothing
  // makes them exclusive. A device seeded 'public' over a private account
  // paints the decrypted entries into its store (the app renders the union),
  // and the next publish emits every one of them as a plaintext `i` tag —
  // relay-indexed, reverse-searchable by `#i`, on a replaceable event that
  // keeps no history. No retraction, nothing on screen.
  check('only a private half ⇒ private', seedModeFromWire(false, true, true), 'private');
  check('only a public half ⇒ public', seedModeFromWire(true, false, false), 'public');
  check('BOTH ⇒ ask, never guess', seedModeFromWire(true, true, true), null);

  // AND A LIST WITH NOTHING IN IT ANSWERS 'public' — PC20-Nostr#47, vector 16.
  // This used to be a fourth refusal, on the reasoning that emptiness cannot
  // tell a new account from one somebody emptied. The spec answered it: nobody
  // has chosen anything and nothing can be disclosed, and the alternative is a
  // privacy dialog in front of a brand-new account's first ♡. The third
  // argument is what keeps that answer narrow.
  check('nothing at all ⇒ public', seedModeFromWire(false, false, false), 'public');
  check('...but bytes in `content` ⇒ ask', seedModeFromWire(false, false, true), null);

  // The third argument asks about BYTES, never about entries, and these two
  // are why. An opaque `content` reaches here as `hasPrivate` (that is what
  // `seedFavoritesMode` folds in), and a readable one that opens onto an empty
  // array reaches it as neither — somebody chose private and then took
  // everything back out, which is a choice, not an empty list.
  check('opaque `content` is a private half, not an empty list',
    seedModeFromWire(false, true, true), 'private');
  check('`content` that opens onto nothing still ⇒ ask',
    seedModeFromWire(false, false, true), null);

  // (naive) the ordering that shipped, and the one a reader will reach for
  // again because it looks like a harmless preference for the common case.
  const naivePublicFirst = (pub, priv) => (pub ? 'public' : priv ? 'private' : null);
  check('(naive) public-first hands a private account to plaintext',
    naivePublicFirst(true, true), 'public');
  check('...where the real rule refuses to answer', seedModeFromWire(true, true, true), null);

  // (naive) AND THE OTHER WAY THE DEFAULT GOES WRONG: reading the third
  // argument as "did `content` hold entries" rather than "are there bytes".
  // Both of these are shapes the empty-list default must not reach, and this
  // control answers 'public' for both.
  const naiveEntriesNotBytes = (pub, priv) => (pub ? 'public' : priv ? 'private' : 'public');
  check('(naive) defaults to public over ciphertext it could not open',
    naiveEntriesNotBytes(false, false), 'public');
  check('...where the real rule asks', seedModeFromWire(false, false, true), null);

  // AND NOT SIMPLY REVERSED. Private-first is safe against disclosure and
  // unsafe against a different thing: an account that is genuinely public,
  // beside another app's private half, would be moved INTO `content` — no
  // leak, but a real edit to a shared event that an app without NIP-44 then
  // reads as an empty list. Each half answers only for itself.
  const naivePrivateFirst = (pub, priv) => (priv ? 'private' : pub ? 'public' : null);
  check('(naive) private-first moves a public account into content',
    naivePrivateFirst(true, true), 'private');
}

// ---------------------------------------------------------------------------
section('`visibility` — the mode as a fact, not a guess from emptiness');
// ---------------------------------------------------------------------------
{
  // Emptiness answers for every list that HOLDS entries, and for one that holds
  // nothing at all it answers 'public' — nobody has chosen, and nothing can be
  // disclosed. What it cannot do is tell that apart from a list somebody
  // emptied, or from one whose owner chose Private in another app before
  // favoriting anything. So the event says, and the tag outranks the default in
  // both directions. Spec: PC20-Nostr, "A list is public or private. It is
  // never both, and never partly", and #47's "An empty, untagged list is
  // public".
  //
  // Recorded as CALLS so the replay below is total — a vector cannot be added
  // here without being proved against `naive()`.
  const VIS_VECTORS = [
    { args: [{ stored: 'private', stated: 'public' }],
      expect: { mode: 'public', stating: 'public' },
      why: 'a stated mode outranks this device\'s standing preference' },
    { args: [{ stored: 'public', stated: 'private' }],
      expect: { mode: 'private', stating: 'private' },
      why: '...in both directions, so neither app can overrule the other silently' },
    { args: [{ stored: 'private', stated: 'public', userChose: true }],
      expect: { mode: 'private', stating: 'private' },
      alsoNaive: true,
      why: 'a real choice DOES change it — that is what the control is for' },
    { args: [{ stored: 'public', stated: null }],
      expect: { mode: 'public', stating: null },
      alsoNaive: true,
      why: 'a legacy list is not stamped with a mode nobody picked' },
    { args: [{ stored: 'public', stated: null, userChose: true }],
      expect: { mode: 'public', stating: 'public' },
      alsoNaive: true,
      why: 'and a choice is what writes the tag for the first time' },
    { args: [{ stored: null, stated: 'private' }],
      expect: { mode: 'private', stating: 'private' },
      why: 'a device nobody has answered on follows the list' },
    { args: [{ stored: null, stated: null }],
      expect: { mode: null, stating: null },
      alsoNaive: true,
      why: 'and asks when the list cannot say either' },
    { args: [{ stored: 'public', stated: 'private', userChose: true, canReadPrivate: false }],
      expect: { mode: 'private', stating: 'private' },
      why: 'a writer that cannot read the other half may not restate the mode' },
    { args: [{
        stored: 'public', stated: 'private', userChose: true,
        canReadPrivate: false, privateIsEmpty: true,
      }],
      expect: { mode: 'public', stating: 'public' },
      alsoNaive: true,
      why: '...unless there is no other half to be blind to' },
    { args: [{ stored: 'off', stated: 'public' }],
      expect: { mode: 'off', stating: 'public' },
      why: "'off' is local and states nothing of its own, but carries what it read" },
  ];

  for (const v of VIS_VECTORS) {
    const got = effectiveListMode(...v.args);
    check(`effectiveListMode — ${v.why}`, { mode: got.mode, stating: got.stating }, v.expect);
  }

  // TOTAL naive replay. `naive` is the version somebody would actually write:
  // the stored setting wins and the tag is stamped from it. It is wrong about
  // the two things that cost real data — one app overruling another, and a
  // legacy list being stamped with a mode nobody chose.
  //
  // The `alsoNaive` rows are the must-still-work half, and they are exempt one
  // at a time rather than by default: they assert the stored setting DOES win
  // where it should, which is exactly what naive gets right. Over-blocking a
  // deliberate mode change is a regression too.
  const naive = (i) => ({ mode: i.stored ?? null, stating: i.stored === 'off' ? null : i.stored ?? null });
  let proved = 0, exempt = 0;
  for (const v of VIS_VECTORS) {
    if (v.alsoNaive) { exempt += 1; continue; }
    const n = naive(...v.args);
    if (JSON.stringify(n) === JSON.stringify(v.expect)) {
      failures += 1;
      console.error(`  FAIL  (naive) agrees on "${v.why}" — this vector proves nothing`);
    } else proved += 1;
  }
  console.log(`        ${proved} vector(s) proved against naive(), ${exempt} exempt as must-still-work`);

  // THE TAG GOES ON THE EVENT AND NOWHERE ELSE. `tagsFromList` builds BOTH
  // halves, and the private half is a tag array inside `content` — a mode
  // stated there is a claim about the list made where no reader may act on it.
  const evTags = withVisibility([['alt', LIST_ALT], ['i', showId(F_MUSIC)]], 'private');
  check('the tag sits right after `alt`', evTags[1], [VISIBILITY_TAG, 'private']);
  check('and nothing else moved', evTags.filter((t) => t[0] === 'i').length, 1);
  check('null states nothing', withVisibility([['alt', LIST_ALT]], null), [['alt', LIST_ALT]]);
  check('restating replaces rather than duplicating',
    withVisibility(evTags, 'public').filter((t) => t[0] === VISIBILITY_TAG).length, 1);

  // A round trip through the parser, because the tag has to survive one and
  // must NOT come back as a foreign tag — that would replay the copy we read
  // AND emit our own, so the event would state the mode twice with the stale
  // one second.
  const round = parseFavoritesList(evTags);
  check('parse reads it', round.visibility, 'private');
  check('and does not carry it as a foreign tag',
    round.foreignTags.some((t) => t[0] === VISIBILITY_TAG), false);
  check('so a rebuild states it exactly once',
    withVisibility(tagsFromList(round), round.visibility)
      .filter((t) => t[0] === VISIBILITY_TAG).length, 1);
  check('statedVisibility reads a raw array', statedVisibility(evTags), 'private');
  check('and answers null for a list that never said', statedVisibility([['alt', LIST_ALT]]), null);

  // An EMPTY list still has a mode, and the tag is the only thing that can say
  // it is PRIVATE. Emptiness answers 'public' there (PC20-Nostr#47) and that is
  // exactly the answer the tag has to be able to outrank — a user who chose
  // Private in another app and has not favorited anything yet.
  const emptyPriv = parseFavoritesList([['alt', LIST_ALT], [VISIBILITY_TAG, 'private']]);
  check('an empty list carries a mode', emptyPriv.visibility, 'private');
  check('...which emptiness alone would answer as public',
    seedModeFromWire(false, false, false), 'public');

  // OMITTING `stating` CARRIES WHAT THE READ SAID, and this is not a
  // convenience default. `tagsFromList` rebuilds the array from the model and
  // `visibility` is a managed tag, so a planner call that says nothing would
  // emit an event WITHOUT it — silently retracting a mode another app stated.
  // `<FavoritesHydrator>` plans its own cycle and is exactly such a caller;
  // omitting this turned every hydrate on a stated list into a
  // `wholesale-delete` refusal, with the degraded notice up, because the
  // rebuilt tags no longer matched the read. Found by `npm run e2e:favorites`,
  // not by any vector above.
  // Built through the emitter so the fixture is byte-stable — `tagsFromList`
  // regenerates `k` and the medium runs, and a hand-written array differs from
  // its own rebuild for reasons that have nothing to do with this rule.
  const statedRead = withVisibility(
    tagsFromList(parseFavoritesList([['alt', LIST_ALT], ['i', showId(F_MUSIC)]])),
    'private',
  );
  const carriedPlan = planFavoritesPublish({
    merged: parseFavoritesList(statedRead),
    readTags: statedRead,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
  });
  check('an omitted `stating` carries the mode the read stated',
    statedVisibility(carriedPlan.tags), 'private');
  check('...so a hydrate of a stated list still reads as unchanged',
    carriedPlan.reason, 'unchanged');

  // An explicit null is the deliberate "state nothing", and only a caller that
  // has decided that may pass it.
  const silentPlan = planFavoritesPublish({
    merged: parseFavoritesList(statedRead),
    readTags: statedRead,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    stating: null,
  });
  check('an explicit null retracts it', statedVisibility(silentPlan.tags), null);
}

// ---------------------------------------------------------------------------
section('The private half — the baseline describes BOTH halves, every cycle');
// ---------------------------------------------------------------------------
{
  // Reported as "I unfavorited 2 and they came back", off an event holding 9
  // public entries AND an encrypted copy. The baseline was one local list split
  // by mode — `baselineForHalves(local, privateLocal)` — which BLANKED the
  // claims on whichever half this device was not currently using. Unclaimed,
  // those entries read as another writer's and are carried forever, while the
  // app still renders them and offers a heart that does nothing.
  //
  // THE REPAIR IS TO CARRY THE INACTIVE HALF'S CLAIMS, NOT TO RECOMPUTE THEM
  // FROM ITS MERGE. The two look equivalent on one cycle and are not:
  // recomputing claims every entry in that half, a writer we are only carrying
  // for included, and `syncFavorites` hands that half `EMPTY_LOCAL` every
  // cycle — so the next one reads a claim it cannot back as a removal and
  // deletes the lot. That shipped, and it is pinned in "TWO CYCLES" below.
  // Carrying is what fixes the report, because the claims exist: this device
  // made them while that half WAS the active one.
  const pubWire = [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid'],
  ];
  const privWire = [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], ['k', 'podcast:guid'],
  ];
  const readPub = parseFavoritesList(pubWire);
  const readPriv = parseFavoritesList(privWire);
  // Public mode: this device owns the public half and merely carries the other.
  const mine = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  // This device wrote the encrypted copy while it was in private mode, so the
  // claim is on record. Switching to public must not throw it away.
  const before = { feeds: [], items: [], privateFeeds: [showId(F_MUSIC2)], privateItems: [] };
  const plan = planFavoritesPublish({
    merged: mergeFavoritesList({ read: readPub, local: mine, baseline: EMPTY_BASELINE }),
    readTags: pubWire, exists: true, trustworthy: true, local: mine,
    mode: 'public',
    privateMerged: mergeFavoritesList({ read: readPriv, local: EMPTY_LOCAL, baseline: EMPTY_BASELINE }),
    readPrivateTags: privWire, readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    previousBaseline: before,
  });
  check('the public half is claimed', plan.baseline.feeds, [showId(F_MUSIC)]);
  check('...and the private half KEEPS the claims we already made',
    plan.baseline.privateFeeds, [showId(F_MUSIC2)]);

  // (naive) the version that shipped: one local list split by mode.
  const naive = baselineForHalves(mine, EMPTY_LOCAL);
  check('(naive) splitting one local list by mode disowns the other half', naive.privateFeeds, []);
  // ...and disowned is unremovable: the merge carries what the baseline
  // does not claim, so the entry survives every republish.
  const stuck = tagsFromList(mergeFavoritesList({
    read: readPriv, local: EMPTY_LOCAL, baseline: baselineHalf(naive, 'private'),
  }));
  check('(naive) ...so it comes back on every cycle', stuck.some((t) => t[1] === showId(F_MUSIC2)), true);
  // With it claimed, dropping it locally actually removes it.
  const gone = tagsFromList(mergeFavoritesList({
    read: readPriv, local: EMPTY_LOCAL, baseline: baselineHalf(plan.baseline, 'private'),
  }));
  check('claimed, it can finally be removed', gone.some((t) => t[1] === showId(F_MUSIC2)), false);

  // MUST STILL WORK, AND IT IS THE OTHER HALF OF THE SAME RULE: a writer we are
  // only carrying for is never claimed. Claim it and the next cycle — with
  // `EMPTY_LOCAL` on this half again — reads our own claim back as a removal.
  const carrying = planFavoritesPublish({
    merged: mergeFavoritesList({ read: readPub, local: mine, baseline: EMPTY_BASELINE }),
    readTags: pubWire, exists: true, trustworthy: true, local: mine,
    mode: 'public',
    privateMerged: mergeFavoritesList({ read: readPriv, local: EMPTY_LOCAL, baseline: EMPTY_BASELINE }),
    readPrivateTags: privWire, readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    previousBaseline: EMPTY_BASELINE,
  });
  check('a half we have never claimed stays unclaimed', carrying.baseline.privateFeeds, []);

  // MUST STILL WORK: a half we could not READ keeps the claims we already had,
  // rather than disowning every entry in it.
  const kept = planFavoritesPublish({
    merged: mergeFavoritesList({ read: readPub, local: mine, baseline: EMPTY_BASELINE }),
    readTags: pubWire, exists: true, trustworthy: true, local: mine,
    mode: 'public', privateMerged: null, privateUnreadable: true,
    readPrivateTags: [], readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    previousBaseline: { feeds: [], items: [], privateFeeds: [showId(F_MUSIC2)], privateItems: [] },
  });
  check('an unreadable private half keeps its claims', kept.baseline.privateFeeds, [showId(F_MUSIC2)]);

  // MUST STILL WORK: what we cannot represent is never claimed.
  const foreign = parseFavoritesList([
    ['alt', LIST_ALT], ['i', 'something:else:entirely'], ['i', showId(F_POD)],
  ]);
  const b = baselineOfList(foreign);
  check('an unreadable identifier stays unclaimed',
    b.feeds.concat(b.items).includes('something:else:entirely'), false);
  check('...while the one beside it is claimed', b.feeds, [showId(F_POD)]);
}

// ---------------------------------------------------------------------------
section('The private half — wholesale-delete spans BOTH halves');
// ---------------------------------------------------------------------------
{
  const mine = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  const wire = tagsFromList(
    mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: EMPTY_BASELINE }),
  );
  const split = baselineForHalves(mine, EMPTY_LOCAL);

  const emptiedPublic = mergeFavoritesList({
    read: parseFavoritesList(wire), local: EMPTY_LOCAL, baseline: baselineHalf(split, 'public'),
  });
  const filledPrivate = mergeFavoritesList({
    read: EMPTY_PARSED, local: mine, baseline: baselineHalf(split, 'private'),
  });

  // MUST STILL WORK: a switch to private empties the public merge over a
  // non-empty read — the exact shape the guard refuses — and must go through,
  // because the entry moved rather than vanished.
  const move = planFavoritesPublish({
    merged: emptiedPublic,
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: filledPrivate,
    readPrivateTags: [],
    readContent: '',
    privateLocal: mine,
  });
  check('switching to private is not a wholesale delete', move.reason, 'publish');
  check('...and it does encrypt, because the private half genuinely changed', move.encryptPrivate, true);

  // The naive fix is a per-half test, and it refuses the feature it protects.
  const perHalf = emptiedPublic.nodes.length === 0 && wire.some((t) => t[0] === 'i');
  check('(naive) a per-half test refuses a legitimate switch', perHalf, true);

  // AND THE REAL THING IS STILL CAUGHT: an unhydrated store empties both halves
  // at once, because both are fed from one local list.
  const bothEmpty = planFavoritesPublish({
    merged: emptiedPublic,
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: mergeFavoritesList({
      read: EMPTY_PARSED, local: EMPTY_LOCAL, baseline: baselineHalf(split, 'private'),
    }),
    readPrivateTags: [],
    readContent: '',
    privateLocal: EMPTY_LOCAL,
  });
  check('both halves empty over a list that is not is still refused', bothEmpty.reason, 'wholesale-delete');
  check('...and publishes nothing', bothEmpty.publish, false);

  // ...unless the user asked for exactly that, in as many words.
  const withdrawn = planFavoritesPublish({
    merged: emptiedPublic,
    readTags: wire,
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    privateMerged: EMPTY_PARSED,
    readPrivateTags: [],
    readContent: '',
    privateLocal: EMPTY_LOCAL,
    emptyIsIntentional: true,
  });
  check('a confirmed withdrawal is allowed past it', withdrawn.reason, 'publish');
  check('...and records an empty baseline once it lands', withdrawn.baseline, {
    feeds: [], items: [], privateFeeds: [], privateItems: [],
  });
}

// ---------------------------------------------------------------------------
section('The private half — a withdrawal takes ONLY our own entries');
// ---------------------------------------------------------------------------
{
  // A group of ours with another app's track under it. Dropping the group takes
  // their track with it, because the group is the only thing naming its parent.
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC)],
    ['i', itemId(I_A)],   // ours
    ['i', itemId(I_ODD)], // theirs
    ['i', showId(F_POD)], // theirs entirely
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  const mine = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' }]);
  const split = baselineForHalves(mine, EMPTY_LOCAL);

  const after = tagsFromList(mergeFavoritesList({
    read: parseFavoritesList(wire), local: EMPTY_LOCAL, baseline: baselineHalf(split, 'public'),
  }));

  check('our track goes', after.some((t) => idOf(t) === itemId(I_A)), false);
  check('their track stays', after.some((t) => idOf(t) === itemId(I_ODD)), true);
  check('the group naming its parent stays with it', after.some((t) => t[1] === showId(F_MUSIC)), true);
  check('and their own feed is untouched', after.some((t) => t[1] === showId(F_POD)), true);
}

// ---------------------------------------------------------------------------
section('The private half — the plaintext survives an external signer');
// ---------------------------------------------------------------------------
{
  // Amber URL-decodes the WHOLE `nostrsigner:` URI and only then splits it on
  // `?`, so a plaintext carrying one is silently truncated there. Item guids
  // are routinely permalink URLs — which is why `parseItemGuid` is not
  // UUID-gated — so this payload is full of candidates.
  const tags = [
    ['alt', LIST_ALT],
    ['i', itemId('https://example.com/ep?id=42&utm=x')],
    ['i', itemId(I_URL)],
    ['k', 'podcast:item:guid'],
  ];
  const pt = encodePrivateFavorites(tags);

  check('no "?" reaches the signer', pt.includes('?'), false);
  check('and it is still JSON any app can read', decodePrivateFavorites(pt), tags);

  // The control is the obvious implementation.
  check('(naive) bare JSON.stringify hands Amber a "?"', JSON.stringify(tags).includes('?'), true);

  // MUST STILL WORK: nothing else is touched.
  const plain = [['i', showId(F_MUSIC)]];
  check('a payload with no "?" is unchanged', encodePrivateFavorites(plain), JSON.stringify(plain));

  // Not a tag array ⇒ null, so the caller parks the blob instead of rewriting
  // `content` from empty lists. This is the hole lib/nostr/mutes.ts still has.
  check('a decrypted non-array is refused', decodePrivateFavorites('{"a":1}'), null);
  check('a decrypted non-string element is refused', decodePrivateFavorites('[["i",7]]'), null);
  check('garbage is refused', decodePrivateFavorites('not json'), null);
}

// ---------------------------------------------------------------------------
section('The private half — the NIP-44 size cliff');
// ---------------------------------------------------------------------------
{
  // A payload past the older NIP-44 plaintext cap reads back as EMPTY on a
  // signer built to that text, not as an error. Refusing costs one favorite;
  // publishing costs the whole list on that device.
  const many = [];
  for (let i = 0; i < 1200; i += 1) {
    many.push({ id: itemId(`${I_A}-${i}-padded-out-to-a-realistic-permalink-length`), feedRef: F_MUSIC });
  }
  const huge = groupLocalFavorites(many);
  const hugeMerged = mergeFavoritesList({ read: EMPTY_PARSED, local: huge, baseline: EMPTY_BASELINE });
  check(
    'the fixture is genuinely over the ceiling',
    plaintextBytes(encodePrivateFavorites(tagsFromList(hugeMerged))) > PRIVATE_PLAINTEXT_MAX,
    true,
  );

  const over = planFavoritesPublish({
    merged: EMPTY_PARSED,
    readTags: [],
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: hugeMerged,
    readPrivateTags: [],
    readContent: '',
    privateLocal: huge,
  });
  check('an oversized private half is refused', over.reason, 'private-too-large');
  check('...and publishes nothing', over.publish, false);

  // MUST STILL WORK.
  const few = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC }]);
  const fewMerged = mergeFavoritesList({ read: EMPTY_PARSED, local: few, baseline: EMPTY_BASELINE });
  const under = planFavoritesPublish({
    merged: EMPTY_PARSED,
    readTags: [],
    exists: true,
    trustworthy: true,
    local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: fewMerged,
    readPrivateTags: [],
    readContent: '',
    privateLocal: few,
  });
  check('an ordinary private half is not', under.reason, 'publish');
}

// ---------------------------------------------------------------------------
section('The private half — TWO CYCLES, because one cycle cannot see this');
// ---------------------------------------------------------------------------
{
  // EVERY OTHER VECTOR IN THIS FILE IS SINGLE-CYCLE, AND THAT IS THE HOLE.
  //
  // A plan is judged on the bytes it emits, so a plan that emits the right
  // bytes passes — even when the BASELINE it records alongside them is a claim
  // this device cannot keep. The damage lands on the next cycle, when that
  // baseline comes back as an input and `mergeFavoritesList`'s removal test
  // (ours, and we no longer hold it) fires on entries we never owned.
  //
  // That shipped. `planFavoritesPublish` derived BOTH halves from their merges
  // — `baselineOfList(input.merged)` and `baselineOfList(input.privateMerged)`
  // — on the reasoning that this app renders the union of both halves and so
  // must claim what it renders. True of the ACTIVE half, whose merge is painted
  // into the store and returns as `local`. False of the other one:
  // `syncFavorites` hands it `EMPTY_LOCAL` on every cycle, so nothing backs the
  // claim next time round and the whole half is read as a removal.
  //
  // Measured both ways: a public-mode device published `content: ''` over a
  // foreign private half, and a private-mode device published `[]` over a
  // foreign public one. Cycle 1 need not even publish — the hydrator records a
  // baseline on 'unchanged' too.
  //
  // So these run the planner TWICE, feeding cycle 1's baseline back in.

  // One cycle of the real pipeline, in the shape `syncFavorites` builds it.
  const cycle = (mode, publicWire, privateWire, store, baseline) => {
    const all = groupLocalFavorites(store);
    const publicLocal = mode === 'private' ? EMPTY_LOCAL : all;
    const privateLocal = mode === 'private' ? all : EMPTY_LOCAL;
    const merged = mergeFavoritesList({
      read: parseFavoritesList(publicWire), local: publicLocal, baseline: baselineHalf(baseline, 'public'),
    });
    const privateMerged = mergeFavoritesList({
      read: parseFavoritesList(privateWire), local: privateLocal, baseline: baselineHalf(baseline, 'private'),
    });
    const plan = planFavoritesPublish({
      merged,
      readTags: publicWire,
      exists: true,
      trustworthy: true,
      local: publicLocal,
      mode,
      privateMerged,
      readPrivateTags: privateWire,
      readContent: privateWire.length > 0 ? 'nip44:…' : '',
      privateUnreadable: false,
      privateLocal,
      // The device's whole holdings, not the mode-split half. `syncFavorites`
      // passes this, so a cycle helper that leaves it out is not the shape the
      // real pipeline builds — and tells the next reader it is optional.
      held: all,
      previousBaseline: baseline,
    });
    // What the relay holds afterwards.
    const nextPublic = plan.publish ? plan.tags : publicWire;
    let nextPrivate = privateWire;
    if (plan.publish) {
      if (plan.encryptPrivate) nextPrivate = plan.privateTags;
      else if (plan.content === '') nextPrivate = [];
    }
    // What the hydrator paints: the active half whole, the inactive half
    // filtered to what this device's baseline claims.
    const pubPart = partitionList(merged);
    const privPart = partitionList(privateMerged);
    const painted = mode === 'private'
      ? [...claimedByBaseline(pubPart, plan.baseline, 'public').feeds, ...privPart.feeds]
      : [...pubPart.feeds, ...claimedByBaseline(privPart, plan.baseline, 'private').feeds];
    return {
      plan,
      publicWire: nextPublic,
      privateWire: nextPrivate,
      baseline: plan.baseline,
      store: painted.map((f) => ({ id: showId(f.feedGuid), medium: f.medium })),
    };
  };

  const entries = (tags) => tags.filter((t) => t[0] === 'i').map(idOf);
  const wireOf = (...guids) => tagsFromList(parseFavoritesList([
    ['alt', LIST_ALT], ...guids.map((g) => ['i', showId(g)]),
  ]));

  // -- public mode, another writer's PRIVATE half ---------------------------
  {
    const ours = [{ id: showId(F_MUSIC) }];
    let st = { publicWire: wireOf(F_MUSIC), privateWire: wireOf(F_UNKNOWN), store: ours, baseline: EMPTY_BASELINE };

    st = cycle('public', st.publicWire, st.privateWire, st.store, st.baseline);
    check(
      'public mode, cycle 1: the foreign private half is carried',
      entries(st.privateWire), [showId(F_UNKNOWN)],
    );
    check(
      'public mode, cycle 1: this device claims only its OWN half',
      st.baseline.privateFeeds, [],
    );

    st = cycle('public', st.publicWire, st.privateWire, st.store, st.baseline);
    check(
      'public mode, cycle 2: the foreign private half is STILL there',
      entries(st.privateWire), [showId(F_UNKNOWN)],
    );
    check(
      'public mode, cycle 2: and was not migrated into the indexed public half',
      entries(st.publicWire), [showId(F_MUSIC)],
    );
    check('public mode, cycle 2: nothing to say', st.plan.reason, 'unchanged');
  }

  // -- private mode, another writer's PUBLIC half ---------------------------
  {
    const ours = [{ id: showId(F_MUSIC) }];
    let st = { publicWire: wireOf(F_UNKNOWN), privateWire: wireOf(F_MUSIC), store: ours, baseline: EMPTY_BASELINE };

    st = cycle('private', st.publicWire, st.privateWire, st.store, st.baseline);
    check('private mode, cycle 1: the foreign public half is carried', entries(st.publicWire), [showId(F_UNKNOWN)]);
    check('private mode, cycle 1: this device claims only its OWN half', st.baseline.feeds, []);

    st = cycle('private', st.publicWire, st.privateWire, st.store, st.baseline);
    check('private mode, cycle 2: the foreign public half is STILL there', entries(st.publicWire), [showId(F_UNKNOWN)]);
    check('private mode, cycle 2: ours stays private', entries(st.privateWire), [showId(F_MUSIC)]);
  }

  // -- the property this must NOT cost: a switch still MOVES ----------------
  {
    // A fresh device adopts a public list off the relay, then switches. The
    // adopted entries have to enter the ACTIVE half's baseline or the switch
    // copies instead of moving — the bug the merge-derived baseline fixed, and
    // the one a naive "carry both halves" repair would bring straight back.
    let st = { publicWire: wireOf(F_MUSIC, F_MUSIC2), privateWire: [], store: [], baseline: EMPTY_BASELINE };

    st = cycle('public', st.publicWire, st.privateWire, st.store, st.baseline);
    check('a fresh device adopts the relay list', st.store.map((e) => e.id), [showId(F_MUSIC), showId(F_MUSIC2)]);
    check('...and claims it, so a later switch can remove it',
      st.baseline.feeds, [showId(F_MUSIC), showId(F_MUSIC2)]);

    st = cycle('private', st.publicWire, st.privateWire, st.store, st.baseline);
    check('the switch empties the public half', entries(st.publicWire), []);
    check('...and the private half gains exactly those entries',
      entries(st.privateWire), [showId(F_MUSIC), showId(F_MUSIC2)]);

    st = cycle('private', st.publicWire, st.privateWire, st.store, st.baseline);
    check('and it settles — no republish on the next cycle', st.plan.reason, 'unchanged');
  }

  // -- a withdrawal claims nothing afterwards -------------------------------
  {
    // Both halves get an empty local list, so neither may be recomputed from
    // its merge. Nor may the old claims be carried: a claim naming an entry
    // that is now gone makes `mergeFavoritesList`'s `fresh` filter suppress it
    // if the user ever favorites it again.
    const ours = groupLocalFavorites([{ id: showId(F_MUSIC) }]);
    const publicWire = wireOf(F_MUSIC, F_UNKNOWN);
    const baseline = baselineForHalves(ours, EMPTY_LOCAL);
    const plan = planFavoritesPublish({
      merged: mergeFavoritesList({
        read: parseFavoritesList(publicWire), local: EMPTY_LOCAL, baseline: baselineHalf(baseline, 'public'),
      }),
      readTags: publicWire,
      exists: true,
      trustworthy: true,
      local: EMPTY_LOCAL,
      mode: 'public',
      privateMerged: EMPTY_PARSED,
      readPrivateTags: [],
      readContent: '',
      privateUnreadable: false,
      privateLocal: EMPTY_LOCAL,
      emptyIsIntentional: true,
      withdraw: true,
      previousBaseline: baseline,
    });
    check('a withdrawal removes only our own entry', entries(plan.tags), [showId(F_UNKNOWN)]);
    check('...and claims nothing afterwards, in either half',
      [plan.baseline.feeds, plan.baseline.privateFeeds], [[], []]);
  }
}

// ---------------------------------------------------------------------------
section('Control — the obvious wrong implementation must fail these');
// ---------------------------------------------------------------------------
{
  // Parse to structs, merge by map, rebuild the array. This is what someone
  // writes when they have not been bitten yet, and it is the reason the vectors
  // above are not merely assertions that were true when written.
  const naive = (tags) => {
    const byGuid = new Map();
    let cur = null;
    for (const t of tags) {
      if (t[0] !== 'i' || !t[1]) continue;
      const f = parseShowGuid(t[1]);
      if (f !== null) { cur = { feedGuid: f, items: [] }; byGuid.set(f, cur); continue; }
      const i = parseItemGuid(t[1]);
      if (i !== null && cur) cur.items.push(i);
      // an unrecognized kind is dropped, and so is every non-i tag
    }
    const out = [['alt', LIST_ALT]];
    for (const g of [...byGuid.values()].sort((a, b) => a.feedGuid.localeCompare(b.feedGuid))) {
      out.push(['i', showId(g.feedGuid)]);
      for (const i of g.items) out.push(['i', itemId(i)]);
    }
    return out;
  };

  const mustFail = [
    ['it drops an unknown identifier kind',
      [['i', `podcast:guid:${F_MUSIC}`], ['i', 'something:else:entirely']]],
    ['it drops an unknown tag type',
      [['zzz', 'payload'], ['i', `podcast:guid:${F_MUSIC}`]]],
    ['it loses the medium entirely',
      [['medium', 'music'], ['i', `podcast:guid:${F_MUSIC}`]]],
    ['it reorders groups and re-labels the blocks',
      [['medium', 'music'], ['i', `podcast:guid:${F_POD}`], ['i', `podcast:guid:${F_MUSIC}`]]],
  ];

  for (const [label, wire] of mustFail) {
    const ours = emit(parseFavoritesList(wire));
    const theirs = naive(wire);
    const differs = JSON.stringify(ours) !== JSON.stringify(theirs);
    check(`(naive) ${label}`, differs, true);
  }
}

// ---------------------------------------------------------------------------
section('A CARRIED entry is not evidence that this device holds anything');
// ---------------------------------------------------------------------------
{
  // The third path to the 2026-08-21 wipe, and it hid inside the fix for the
  // first two. The guard asks "did both halves come out empty over a read that
  // was not?", and it asked it of `merged.nodes.length` — with a comment
  // justifying the union on the grounds that "both halves are fed from ONE
  // local list". That is false for the half that matters. `mergeFavoritesList`
  // ALSO carries another writer's entries through untouched, and those are fed
  // by no local state at all.
  //
  // So: an unhydrated store (empty local, exactly what a page load looks like
  // before hydration), a public half this device published, and ONE foreign
  // entry sitting in the private half. `privateMerged.nodes.length` is 1, the
  // union is not zero, the guard does not fire, and the public half publishes
  // as `[['alt', LIST_ALT]]` — every favorite gone, on every device, no undo.
  const pubWire = [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid'],
  ];
  // Never fed by this device: no baseline claim names it, so the merge carries it.
  const privWire = [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], ['k', 'podcast:guid'],
  ];
  const readPub = parseFavoritesList(pubWire);
  const readPriv = parseFavoritesList(privWire);
  const baselineNamesPublic = { feeds: [showId(F_MUSIC)], items: [], privateFeeds: [], privateItems: [] };

  const merged = mergeFavoritesList({
    read: readPub, local: EMPTY_LOCAL, baseline: baselineHalf(baselineNamesPublic, 'public'),
  });
  const privateMerged = mergeFavoritesList({
    read: readPriv, local: EMPTY_LOCAL, baseline: baselineHalf(baselineNamesPublic, 'private'),
  });

  // The shape that makes this dangerous, asserted so the vector cannot rot into
  // one where the guard would have fired anyway.
  check('the public merge really is empty', merged.nodes.length, 0);
  check('...while the private merge carries the foreign entry', privateMerged.nodes.length, 1);
  check('...and none of it came from local state', privateMerged.localFed, 0);

  const plan = planFavoritesPublish({
    merged, readTags: pubWire, exists: true, trustworthy: true, local: EMPTY_LOCAL,
    mode: 'public',
    privateMerged, readPrivateTags: privWire, readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    previousBaseline: baselineNamesPublic,
  });
  check('a foreign private entry does NOT license an empty public publish',
    plan.reason, 'wholesale-delete');
  check('...and nothing is published', plan.publish, false);

  // (naive) the version this replaced: count merged nodes, not provenance.
  const naiveUnion = merged.nodes.length + privateMerged.nodes.length;
  check('(naive) counting merged nodes sees a non-empty union', naiveUnion > 0, true);
  // ...which is the alt-only wipe, spelled out.
  check('(naive) ...and the tags it would have published are alt-only',
    tagsFromList(merged), [['alt', LIST_ALT]]);

  // MUST STILL WORK: a mode switch legitimately empties one half, and the guard
  // must not refuse it. Same empty public merge — but the entries are in the
  // private half BECAUSE THIS DEVICE PUT THEM THERE, so `localFed` is not zero.
  const movedLocal = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  const switchPlan = planFavoritesPublish({
    merged: mergeFavoritesList({
      read: readPub, local: EMPTY_LOCAL, baseline: baselineHalf(baselineNamesPublic, 'public'),
    }),
    readTags: pubWire, exists: true, trustworthy: true, local: EMPTY_LOCAL,
    mode: 'private',
    privateMerged: mergeFavoritesList({ read: EMPTY_PARSED, local: movedLocal, baseline: EMPTY_BASELINE }),
    readPrivateTags: [], readContent: '', privateLocal: movedLocal,
    previousBaseline: baselineNamesPublic,
  });
  check('a public→private switch is still allowed', switchPlan.reason === 'wholesale-delete', false);
}

// ---------------------------------------------------------------------------
section('A loose entry we published must be claimable, or it is unremovable');
// ---------------------------------------------------------------------------
{
  // `baselineOfList` walks `entriesFromList`, whose first line is
  // `if (node.t !== 'group') continue`. Every LOOSE node is skipped — and a
  // loose node is a favorite whose parent feed we never learned, published as a
  // bare `i` tag. Recorded nowhere, `mergeFavoritesList`'s loose-removal test
  // can never fire for it, so it is re-emitted on every republish and re-adopted
  // on every hydrate: the heart empties locally and the tag never leaves.
  //
  // The other half of the rule is that a CARRIED loose entry must stay
  // unclaimed, or this device gains permission to delete another app's. So the
  // ids come from the local list and the survivors from the merge.
  const ours = groupLocalFavorites([{ id: itemId(I_ODD), feedRef: '920666' }]);
  check('an item with a non-UUID parent lands loose', ours.loose.length, 1);

  const merged = mergeFavoritesList({ read: EMPTY_PARSED, local: ours, baseline: EMPTY_BASELINE });
  const plan = planFavoritesPublish({
    merged, readTags: [], exists: false, trustworthy: true, local: ours, mode: 'public',
    privateMerged: null, readPrivateTags: [], readContent: '', privateLocal: EMPTY_LOCAL,
    previousBaseline: EMPTY_BASELINE,
  });
  check('a loose entry we published IS claimed', plan.baseline.items, [itemId(I_ODD)]);

  // (naive) groups only — the shape that shipped.
  check('(naive) groups-only records nothing for it', baselineOfList(merged).items, []);

  // And claimed, the unfavorite finally sticks: local no longer holds it, the
  // baseline says we put it there, so the merge drops it.
  const after = mergeFavoritesList({
    read: parseFavoritesList(tagsFromList(merged)),
    local: EMPTY_LOCAL,
    baseline: baselineHalf(plan.baseline, 'public'),
  });
  check('claimed, unfavoriting it removes it', after.nodes.length, 0);
  // (naive) unclaimed, it survives forever.
  const stuck = mergeFavoritesList({
    read: parseFavoritesList(tagsFromList(merged)),
    local: EMPTY_LOCAL,
    baseline: baselineHalf(baselineOfList(merged), 'public'),
  });
  check('(naive) unclaimed, it comes back on every cycle', stuck.nodes.length, 1);

  // MUST STILL WORK: an identifier kind we cannot read belongs to another
  // writer and is never claimed, whichever list it appears in.
  const foreignWire = [['alt', LIST_ALT], ['i', 'something:else:entirely']];
  const foreignMerged = mergeFavoritesList({
    read: parseFavoritesList(foreignWire), local: EMPTY_LOCAL, baseline: EMPTY_BASELINE,
  });
  check('a carried loose entry stays unclaimed',
    looseIdsWePublished(foreignMerged, EMPTY_LOCAL), []);
}

// ---------------------------------------------------------------------------
section('A claim that has stopped being true is worse than no claim');
// ---------------------------------------------------------------------------
{
  // Carrying the inactive half's claims is what fixed "I unfavorited 2 and they
  // came back" (see above). Carrying them FOREVER is the mirror bug. A
  // private→public switch moves entries out of `content`, but the recorded
  // baseline kept naming them, and every later public-mode cycle copied the
  // claim again. When another app — or the user's second device — later
  // favorites one of those same ids privately, this device matches the stale
  // claim, reads it as ours-and-removed, and drops it. A cross-app deletion
  // with no undo, from an assertion that expired at the switch.
  const pubWire = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid']];
  const mine = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  // The switch has already happened: the private half is empty on the wire, and
  // the previous baseline still names what used to be in it.
  const staleClaim = { feeds: [], items: [], privateFeeds: [showId(F_MUSIC2)], privateItems: [] };
  const plan = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(pubWire), local: mine, baseline: EMPTY_BASELINE }),
    readTags: pubWire, exists: true, trustworthy: true, local: mine, mode: 'public',
    privateMerged: mergeFavoritesList({ read: EMPTY_PARSED, local: EMPTY_LOCAL, baseline: EMPTY_BASELINE }),
    readPrivateTags: [], readContent: '', privateLocal: EMPTY_LOCAL,
    previousBaseline: staleClaim,
  });
  check('a claim whose entry the switch moved out is retired',
    plan.baseline.privateFeeds, []);
  // (naive) carry verbatim — the shape that shipped.
  check('(naive) carrying verbatim keeps naming it',
    staleClaim.privateFeeds, [showId(F_MUSIC2)]);
  // ...and that is what deletes another writer's entry later.
  const laterPrivWire = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], ['k', 'podcast:guid']];
  const deleted = mergeFavoritesList({
    read: parseFavoritesList(laterPrivWire), local: EMPTY_LOCAL,
    baseline: baselineHalf(staleClaim, 'private'),
  });
  check('(naive) ...so a later foreign private entry is deleted', deleted.nodes.length, 0);
  const survives = mergeFavoritesList({
    read: parseFavoritesList(laterPrivWire), local: EMPTY_LOCAL,
    baseline: baselineHalf(plan.baseline, 'private'),
  });
  check('retired, that entry survives', survives.nodes.length, 1);

  // MUST STILL WORK: an UNREADABLE half is carried verbatim. Absence from a half
  // we could not open is not evidence of anything, and filtering on it would
  // disown every private entry at once — the bug the carry rule exists for.
  const keptPlan = planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList(pubWire), local: mine, baseline: EMPTY_BASELINE }),
    readTags: pubWire, exists: true, trustworthy: true, local: mine, mode: 'public',
    privateMerged: null, privateUnreadable: true,
    readPrivateTags: [], readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    previousBaseline: staleClaim,
  });
  check('an unreadable half keeps its claims verbatim',
    keptPlan.baseline.privateFeeds, [showId(F_MUSIC2)]);
}

// ---------------------------------------------------------------------------
section('a stale RECORDED mode the wire contradicts is corrected, one way only');
// ---------------------------------------------------------------------------
//
// `favPrivacy` rides in the kind:30078 settings backup, whose d-tag is
// unbranded on purpose — so one stale `'public'` is restored on every sign-in,
// on every device and both deploys. `seedFavoritesMode` short-circuited on a
// recorded mode and never asked the wire, and in public mode the private half
// is filtered by `claimedByBaseline`, which on a device with no baseline drops
// ALL of it. Measured on a real account: 0 public tags, 880 private, 218 feeds
// and 230 items rendering as an empty library with no error anywhere.
{
  const MODE_VECTORS = [
    // The measured bug.
    { args: ['public', false, true], expect: 'private', alsoNaive: true,
      why: 'a private-only wire corrects a stale recorded public' },

    // MUST NOT MOVE. One plaintext tag from any other writer means the account
    // may genuinely be public, and moving a real public list into `content` is
    // an edit every app without NIP-44 reads as an empty list.
    { args: ['public', true, true], expect: null,
      why: 'a MIXED wire is not evidence — leave it alone' },
    { args: ['public', true, false], expect: null, alsoNaive: true,
      why: 'a genuinely public account is untouched' },
    { args: ['public', false, false], expect: null, alsoNaive: true,
      why: 'an empty wire teaches nothing' },

    // MUST NOT REWRITE what is already right — a correction that returns the
    // value it was given still costs a write on every load.
    { args: ['private', false, true], expect: null,
      why: 'already private, nothing to correct' },

    // 'off' is a deliberate opt-out. The wire has no standing to overrule it,
    // and turning sync back on for someone who switched it off is the one
    // answer here that is never recoverable by reloading.
    { args: ['off', false, true], expect: null,
      why: 'a deliberate opt-out survives the wire' },

    // Never seeded here — that is `seedModeFromWire`'s job, and conflating them
    // would let this path invent a mode for an account that has never chosen.
    { args: [null, false, true], expect: null, alsoNaive: false,
      why: 'an unrecorded mode is seeding, not correcting' },
  ];

  for (const v of MODE_VECTORS) {
    check(`correctedModeFromWire(${JSON.stringify(v.args)}) — ${v.why}`,
      correctedModeFromWire(...v.args), v.expect);
  }

  // TOTAL naive replay. `naive` is the version somebody would write from the
  // symptom alone: "the wire has a private half, so this account is private".
  // It ignores what was RECORDED and whether the wire is mixed — so it moves a
  // genuinely mixed list, rewrites a mode that was already right, and overrules
  // a user who deliberately switched sync off.
  const naive = (_recorded, _hasPublic, hasPrivate) => (hasPrivate ? 'private' : null);
  let proved = 0, exempt = 0;
  for (const v of MODE_VECTORS) {
    if (v.alsoNaive) { exempt += 1; continue; }
    if (naive(...v.args) === v.expect) {
      failures += 1;
      console.error(`  FAIL  (naive) agrees on "${v.why}" — this vector proves nothing`);
    } else proved += 1;
  }
  console.log(`        ${proved} vector(s) proved against naive(), ${exempt} exempt as must-still-work`);
}

// ---------------------------------------------------------------------------
section('a refused read may still be PAINTED when the guard protects nothing');
// ---------------------------------------------------------------------------
//
// `wholesale-delete` means "do not publish this". It never meant "do not render
// this", and the two were the same branch — so the SAME ACCOUNT on a SECOND
// ORIGIN (this repo builds two deploys, and localStorage is per-origin) read
// 880 private entries off the relay and painted none of them. The planner was
// right to refuse the publish; the refusal was withholding the list from the
// user to protect a device holding nothing.
//
// Recorded as calls so the naive replay at the foot is total.
{
  const ADOPT_VECTORS = [
    // The bug this exists for: a new origin. Nothing cached, nothing ever
    // agreed here, and a full relay list carried through the merge.
    // Exempt one vector at a time, never by default: `naive` adopts here too,
    // and correctly. Its fault is the OTHER direction — it over-adopts — which
    // is what the two refusals below catch.
    { args: [{ cacheHasEntries: false, baselineClaimsEntries: false, carriedNodes: 880 }],
      expect: true, alsoNaive: true, why: 'a second origin adopts the list it can see' },

    // MUST KEEP REFUSING. A baseline naming ids beside a cache holding none is
    // the 2026-08-21 wipe's exact input — the device DID agree something here
    // once, so an empty local set is a removal claim, not a fresh start.
    { args: [{ cacheHasEntries: false, baselineClaimsEntries: true, carriedNodes: 880 }],
      expect: false, why: 'a baseline claiming ids over an empty cache is the wipe shape' },

    // MUST KEEP REFUSING. Painting nothing is the destructive case itself: it
    // writes through and destroys cached[feed.feedGuid].
    { args: [{ cacheHasEntries: false, baselineClaimsEntries: false, carriedNodes: 0 }],
      expect: false, why: 'there is nothing to adopt, so painting only destroys' },

    // MUST STILL WORK: the guard's original job. A device that holds favorites
    // keeps them; this branch must not touch that case at all.
    { args: [{ cacheHasEntries: true, baselineClaimsEntries: false, carriedNodes: 880 }],
      expect: false, alsoNaive: true, why: 'a device that holds favorites is unaffected' },
    { args: [{ cacheHasEntries: true, baselineClaimsEntries: true, carriedNodes: 0 }],
      expect: false, alsoNaive: true, why: 'the ordinary refusal is unchanged' },
  ];

  for (const v of ADOPT_VECTORS) {
    check(`mayAdoptRefusedRead — ${v.why}`, mayAdoptRefusedRead(...v.args), v.expect);
  }

  // TOTAL naive replay. `naive` is the version somebody would actually write:
  // "the cache is empty, so there is nothing to lose". It misses BOTH halves
  // that matter — the baseline claim, and the empty read.
  const naive = (i) => !i.cacheHasEntries;
  let proved = 0, exempt = 0;
  for (const v of ADOPT_VECTORS) {
    if (v.alsoNaive) { exempt += 1; continue; }
    const n = naive(...v.args);
    if (n === v.expect) {
      failures += 1;
      console.error(`  FAIL  (naive) agrees on "${v.why}" — this vector proves nothing`);
    } else proved += 1;
  }
  console.log(`        ${proved} vector(s) proved against naive(), ${exempt} exempt as must-still-work`);
}

// ---------------------------------------------------------------------------
section('Spec vector 27 — an item entry that names its own feed is carried WHOLE');
// ---------------------------------------------------------------------------
{
  // The three-element form, off the wire. This app does not write one yet
  // (stage 2), so every one of these belongs to another writer and the only
  // correct thing to do with it is put it back exactly as it arrived.
  //
  // `NEWER` sits at position 3, which nothing defines. That is precisely where
  // the next revision will put something, and a writer that rebuilds entries
  // from its own model drops it — along with position 2, which is the item's
  // feed guid and therefore half its address. An item guid is unique only inside
  // its feed, so that is not a lost label, it is a favorite nobody can ever look
  // up again.
  const NEWER = 'written-by-a-writer-newer-than-this-one';
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A), NEWER],
    ['i', showId(F_MUSIC2), itemId(I_B)],
    ['k', 'podcast:guid'],
    ['k', 'podcast:item:guid'],
  ];
  const parsed = parseFavoritesList(wire);

  check('a three-element item is its own node, not a group',
    parsed.nodes.map((n) => n.t), ['item', 'item']);
  check('...and its feed comes off ITS OWN position 1',
    parsed.nodes.map((n) => (n.t === 'item' ? n.item.feedGuid : null)), [F_MUSIC, F_MUSIC2]);
  check('...and the tag is kept whole, position 3 included',
    parsed.nodes[0].t === 'item' ? parsed.nodes[0].item.tag : null,
    ['i', showId(F_MUSIC), itemId(I_A), NEWER]);

  check('a republish returns both entries byte-identical',
    emit(parsed).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A), NEWER], ['i', showId(F_MUSIC2), itemId(I_B)]]);

  // The one that catches a rebuild: `['i', id]` type-checks and renders right.
  const naiveRebuild = parsed.nodes.map((n) => (n.t === 'item' ? ['i', itemId(n.item.itemGuid)] : n));
  check('(naive) rebuilding from the model would lose the feed guid AND position 3',
    JSON.stringify(naiveRebuild) === JSON.stringify(emit(parsed).filter((t) => t[0] === 'i')),
    false);

  check('idempotence — reading our own output changes nothing',
    emit(parseFavoritesList(emit(parsed))), emit(parsed));
}

// ---------------------------------------------------------------------------
section('Spec vector 4 — an unreadable position 2 is NOT a feed favorite');
// ---------------------------------------------------------------------------
{
  // Nothing but `podcast:item:guid:` is defined at position 2 today. An entry
  // carrying something else belongs to a writer newer than this one — and the
  // dangerous reading is not "drop it", it is "ignore what I don't understand",
  // because position 1 is a perfectly good feed guid and the entry then reads as
  // a followed show the user never chose.
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'podcast'],
    ['i', showId(F_POD), 'podcast:chapter:guid:12345'],
  ];
  const parsed = parseFavoritesList(wire);
  check('it is carried as loose, never as a group', parsed.nodes.map((n) => n.t), ['loose']);
  check('...so it yields no feed favorite at all', partitionList(parsed).feeds, []);
  check('...and it comes back whole',
    emit(parsed).filter((t) => t[0] === 'i'), [['i', showId(F_POD), 'podcast:chapter:guid:12345']]);

  // A three-element entry sits between a feed entry and a LEGACY item. Neither
  // the readable nor the unreadable one may end the legacy run, or that item is
  // stranded with no feed at all — which no other app can repair either.
  const run = parseFavoritesList([
    ['alt', LIST_ALT],
    ['medium', 'podcast'],
    ['i', showId(F_POD)],
    ['i', showId(F_MUSIC), itemId(I_C)],
    ['i', showId(F_POD), 'podcast:chapter:guid:12345'],
    ['i', itemId(I_A)],
  ]);
  const part = partitionList(run);
  check('a legacy item still finds the feed opened above the interlopers',
    part.items.find((i) => i.itemGuid === I_A)?.feedGuid, F_POD);
  check('...and the three-element entry keeps naming its own feed',
    part.items.find((i) => i.itemGuid === I_C)?.feedGuid, F_MUSIC);
}

// ---------------------------------------------------------------------------
section('Spec vector 6 — an entry declares the kind of its LAST identifier');
// ---------------------------------------------------------------------------
{
  check('a two-element feed entry is podcast:guid',
    entryKind(['i', showId(F_MUSIC)]), 'podcast:guid');
  check('a three-element entry is podcast:item:guid, not what position 1 says',
    entryKind(['i', showId(F_MUSIC), itemId(I_A)]), 'podcast:item:guid');
  check('a legacy two-element item is podcast:item:guid',
    entryKind(['i', itemId(I_A)]), 'podcast:item:guid');
  // A table lookup, never a string split. This is the value most likely to be
  // at position 2, and `podcast:item:guid:https` is a `k` no relay filter ever
  // matches — it breaks `#k` discovery without breaking anything visible.
  check('a URL-shaped item guid at position 2 does not corrupt the kind',
    entryKind(['i', showId(F_MUSIC), itemId(I_URL)]), 'podcast:item:guid');

  const tags = emit(parseFavoritesList([
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_URL)],
  ]));
  check('...and the emitted k tags say so',
    tags.filter((t) => t[0] === 'k'), [['k', 'podcast:item:guid']]);
  // THE BUG THIS PINS: deriving from position 1 keeps `podcast:item:guid` off
  // the event entirely, so `#k` discovery stops finding item favorites.
  check('(naive) deriving the kind from position 1 would emit podcast:guid',
    identifierKind(showId(F_MUSIC)) === 'podcast:item:guid', false);
}

// ---------------------------------------------------------------------------
section('An item already on the wire naming its feed is emitted ONCE');
// ---------------------------------------------------------------------------
{
  // This app's local state is a cache of the merge, so an entry it renders is
  // projected back into `local` on the next cycle. Without the carried-item
  // bookkeeping the merge emits our own two-element copy of it as well —
  // duplicating the favorite and downgrading it to a tag nobody can resolve.
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A)],
  ];
  const read = parseFavoritesList(wire);
  // What the hydrator holds after painting that read.
  const local = groupLocalFavorites(entriesFromList(read));
  check('the read is adopted as an item under its feed',
    local.groups.map((g) => [g.feedGuid, g.itemGuids, g.favorited]),
    [[F_MUSIC, [I_A], false]]);

  const out = emit(read, local);
  check('the entry is emitted once, in the form it arrived in',
    out.filter((t) => t[0] === 'i'), [['i', showId(F_MUSIC), itemId(I_A)]]);
  check('...and no placement feed entry is invented for it',
    out.some((t) => t[0] === 'i' && t.length === 2 && t[1] === showId(F_MUSIC)), false);

  // Unfavoriting it here must take it off the list. The claim is what licenses
  // that, and this app claims what it adopts — otherwise the heart empties
  // locally and the tag never leaves the relay, on any device, with no error.
  const baseline = baselineOfList(mergeFavoritesList({ read, local, baseline: EMPTY_BASELINE }));
  // THE PAIR, never the bare item guid — two feeds may hold one item guid.
  check('the adopted item enters the baseline as a PAIR',
    baseline.items, [itemClaim(itemId(I_A), F_MUSIC)]);
  check('...so unfavoriting it removes it',
    emit(read, NO_LOCAL, baseline).filter((t) => t[0] === 'i'), []);
  // The other direction, from the same fixture: with no claim it is another
  // writer's and must survive.
  check('...while an unclaimed one is carried, not deleted',
    emit(read, NO_LOCAL, EMPTY_BASELINE).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A)]]);

  // THE SAME QUESTION ON THE OTHER PATH, and it needs its own fixture. Above,
  // the feed appears on the wire only inside the item's own tag, so the group
  // arrives through the append pass. Here the wire ALSO carries a feed entry for
  // it, so the merge takes the held-group branch instead — a different filter,
  // and one a fixture without a feed entry never reaches.
  const withFeed = parseFavoritesList([
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC)],
    ['i', showId(F_MUSIC), itemId(I_A)],
  ]);
  const heldLocal = groupLocalFavorites(entriesFromList(withFeed));
  check('the feed favorite and the item are both adopted',
    heldLocal.groups.map((g) => [g.feedGuid, g.itemGuids, g.favorited]),
    [[F_MUSIC, [I_A], true]]);
  check('the held-group branch emits the item once, in the form it arrived in',
    emit(withFeed, heldLocal).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC)], ['i', showId(F_MUSIC), itemId(I_A)]]);

  // And the append pass, on a feed the read does not mention at all: the item is
  // carried in three-element form, so our own legacy copy must not join it.
  const elsewhere = groupLocalFavorites([
    ...entriesFromList(read),
    { id: showId(F_POD), medium: 'podcast' },
  ]);
  check('the append pass adds only the genuinely new entry',
    emit(read, elsewhere).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A)], ['i', showId(F_POD)]]);
}

// ---------------------------------------------------------------------------
section('A carried item entry does not claim its FEED (TWO cycles)');
// ---------------------------------------------------------------------------
{
  // `baseline.feeds` means "did I write this group", and it is what licenses
  // dropping a group whose last item is gone. An `item` node names its parent
  // feed, so regrouping the merged list through `entriesFromList` rebuilds a
  // group for that parent — and claiming it says we wrote a feed entry that was
  // never on the event.
  //
  // THE DAMAGE NEEDS TWO CYCLES, which is why the single-cycle checks above all
  // pass over it: cycle 1 emits perfectly correct bytes and only the baseline
  // recorded beside them is wrong.
  const read1 = parseFavoritesList([
    ['alt', LIST_ALT], ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A)],
  ]);
  const local1 = groupLocalFavorites(entriesFromList(read1));
  const merged1 = mergeFavoritesList({ read: read1, local: local1, baseline: EMPTY_BASELINE });
  check('cycle 1 emits the carried entry and nothing else',
    tagsFromList(merged1).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A)]]);

  const b1 = baselineOfList(merged1);
  check('cycle 1 claims the ITEM', b1.items, [itemClaim(itemId(I_A), F_MUSIC)]);
  check('cycle 1 claims NO feed — no feed entry was written', b1.feeds, []);

  // Cycle 2, fed that baseline: another app adds a feed favorite for the same
  // feed, and the user has unfavorited the track here so this device holds
  // nothing. A false claim reads their entry as ours-and-removed.
  const read2 = parseFavoritesList([
    ['alt', LIST_ALT], ['medium', 'music'],
    ['i', showId(F_MUSIC)],
  ]);
  check("cycle 2 leaves another app's feed favorite alone",
    tagsFromList(mergeFavoritesList({ read: read2, local: NO_LOCAL, baseline: b1 }))
      .filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC)]]);

  // (naive) The round trip this replaced, spelled out: it is the obvious
  // implementation and it claims the feed.
  check('(naive) regrouping through entriesFromList would claim the feed',
    baselineFrom(groupLocalFavorites(entriesFromList(merged1))).feeds,
    [showId(F_MUSIC)]);

  // MUST STILL WORK: a placement group we DO write is still claimed, or a
  // legacy item's group is carried forever and can never be dropped.
  const legacy = parseFavoritesList([
    ['alt', LIST_ALT], ['medium', 'music'],
    ['i', showId(F_MUSIC)],
    ['i', itemId(I_A)],
  ]);
  const legacyBase = baselineOfList(mergeFavoritesList({
    read: legacy,
    local: groupLocalFavorites(entriesFromList(legacy)),
    baseline: EMPTY_BASELINE,
  }));
  check('a group we emitted IS claimed, placement or not',
    [legacyBase.feeds, legacyBase.items], [[showId(F_MUSIC)], [itemClaim(itemId(I_A), F_MUSIC)]]);
}

// ---------------------------------------------------------------------------
section('Spec vector 7 — rule 5 compares the read REFRAMED, never as it arrived');
// ---------------------------------------------------------------------------
{
  // Two conforming events differ byte for byte. A reader MUST accept a `k`
  // beside every `i`; a writer MUST emit one `k` per distinct kind at the end.
  // Compare the read as it ARRIVED and a list nobody touched reports a change on
  // every load — and if the other app compares raw too, neither ever stops.
  const paired = [
    ['alt', 'someone else’s label'],
    ['medium', 'podcast'],
    ['i', showId(F_POD)],
    ['k', 'podcast:guid'],
    ['visibility', 'public'],
  ];
  const merged = mergeFavoritesList({
    read: parseFavoritesList(paired),
    local: groupLocalFavorites([{ id: showId(F_POD), medium: 'podcast' }]),
    baseline: EMPTY_BASELINE,
  });
  const plan = planFavoritesPublish({
    merged, readTags: paired, exists: true, trustworthy: true,
    local: groupLocalFavorites([{ id: showId(F_POD), medium: 'podcast' }]),
    previousBaseline: EMPTY_BASELINE,
  });
  check('a differently-framed read of the same list publishes nothing', plan.reason, 'unchanged');
  // Proof the vector is not vacuous: raw bytes really do differ.
  check('...even though the raw bytes differ',
    JSON.stringify(plan.tags) === JSON.stringify(paired), false);

  // `alt` is regenerated, `visibility` is restated in our position, `k` is
  // rebuilt from the entries present. `medium` is positional and is left alone.
  check('framing regenerates alt, restates visibility and rebuilds k',
    frameForCompare(paired, statedVisibility(paired)),
    [['alt', LIST_ALT], [VISIBILITY_TAG, 'public'], ['medium', 'podcast'],
      ['i', showId(F_POD)], ['k', 'podcast:guid']]);
  check('a k naming a kind we never emit is carried through the framing',
    frameForCompare([['i', showId(F_POD)], ['k', 'podcast:season:guid']], null)
      .filter((t) => t[0] === 'k'),
    [['k', 'podcast:guid'], ['k', 'podcast:season:guid']]);

  // FRAMED AS IT WAS, with its own visibility. Ours would make a list that
  // predates the tag differ from itself forever, republishing on every load.
  check('a read with no visibility tag does not grow one from the framing',
    frameForCompare([['i', showId(F_POD)]], null).some((t) => t[0] === VISIBILITY_TAG), false);

  // A real change still publishes. Without this the section proves only that
  // the comparison always says "same".
  const withMore = planFavoritesPublish({
    merged: mergeFavoritesList({
      read: parseFavoritesList(paired),
      local: groupLocalFavorites([
        { id: showId(F_POD), medium: 'podcast' },
        { id: showId(F_MUSIC), medium: 'music' },
      ]),
      baseline: EMPTY_BASELINE,
    }),
    readTags: paired, exists: true, trustworthy: true,
    local: groupLocalFavorites([
      { id: showId(F_POD), medium: 'podcast' },
      { id: showId(F_MUSIC), medium: 'music' },
    ]),
    previousBaseline: EMPTY_BASELINE,
  });
  check('a genuinely new favorite still publishes', withMore.publish, true);

  // "Unchanged" is a claim that the relay already holds these bytes. Framing an
  // empty read yields our `alt` tag, so an absent event would otherwise match
  // its own empty merge and be reported as unchanged — which tells the caller to
  // record a baseline for an event nobody ever wrote.
  check('an absent event is nothing-to-create, never unchanged',
    planFavoritesPublish({
      merged: parseFavoritesList([]), readTags: [], exists: false, trustworthy: true, local: NO_LOCAL,
    }).reason,
    'nothing-to-create');
}

// ---------------------------------------------------------------------------
section('Spec vector 27 — the legacy item migration, and it happens ONCE');
// ---------------------------------------------------------------------------
{
  // A legacy item takes its feed from the entry above it. A writer that touches
  // the list republishes it naming that feed — the WHOLE tag, with the
  // identifier MOVED to position 2, never a third element appended to it.
  const legacy = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC)],
    ['i', itemId(I_A)],
    ['i', showId(F_MUSIC2)],
    ['i', itemId(I_B)],
  ];
  const once = emit(parseFavoritesList(legacy));
  check('each item is rewritten under the feed it was READ under',
    once.filter((t) => t[0] === 'i'),
    [
      ['i', showId(F_MUSIC)],
      ['i', showId(F_MUSIC2)],
      ['i', showId(F_MUSIC), itemId(I_A)],
      ['i', showId(F_MUSIC2), itemId(I_B)],
    ]);
  // The trap the band order opens: with every feed entry moved above every
  // item, an item that did NOT take its feed with it resolves to the LAST feed
  // in band 2 — F_MUSIC2 for both. Worse than the nothing it had.
  check('...never to whichever feed ends up last in the band',
    once.filter((t) => t[0] === 'i' && t.length === 3).map((t) => t[1]),
    [showId(F_MUSIC), showId(F_MUSIC2)]);

  check('the upgrade is idempotent — a second pass publishes nothing new',
    emit(parseFavoritesList(once)), once);

  // An element past the pair belongs to a writer newer than us. It survives the
  // rewrite because such a tag is CARRIED, never rebuilt.
  const newer = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A), 'written-by-a-writer-newer-than-this-one'],
  ];
  check('an item already naming its feed keeps everything past the pair',
    emit(parseFavoritesList(newer)).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A), 'written-by-a-writer-newer-than-this-one']]);

  // An item whose feed nobody knows has no feed identifier to write, so it goes
  // back exactly as it arrived. A placeholder guid is an invented one, and a
  // wrong feed resolves to the wrong thing.
  const orphan = [['alt', LIST_ALT], ['medium', 'music'], ['i', itemId(I_ODD)]];
  check('an orphan is never given a feed guid',
    emit(parseFavoritesList(orphan)).filter((t) => t[0] === 'i'), [['i', itemId(I_ODD)]]);
}

// ---------------------------------------------------------------------------
section('A new local item names its feed, and needs no group above it');
// ---------------------------------------------------------------------------
{
  // The case the old format could not write. The user saves one track from an
  // album they never favorited: ONE tag, and no feed entry — the album is not
  // on the list, because they did not put it there.
  const local = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' }]);
  const out = emit(parseFavoritesList([]), local);
  check('one favorite, one tag, and no invented album favorite',
    out.filter((t) => t[0] === 'i'), [['i', showId(F_MUSIC), itemId(I_A)]]);
  check('...and its k tag says podcast:item:guid',
    out.filter((t) => t[0] === 'k'), [['k', 'podcast:item:guid']]);

  // Favorite the album as well and a SECOND tag appears, with the item
  // untouched. The two share position 1 byte for byte and differ only in
  // length, which is what a reader keyed on position 1 gets wrong.
  const both = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' },
  ]);
  const outBoth = emit(parseFavoritesList([]), both).filter((t) => t[0] === 'i');
  check('the feed favorite is stated separately',
    outBoth, [['i', showId(F_MUSIC)], ['i', showId(F_MUSIC), itemId(I_A)]]);
  check('...and both name the same feed at position 1',
    outBoth[0][1] === outBoth[1][1], true);

  // The mirror, from the same fixture: a feed favorite alone is one tag.
  check('a feed favorite alone is one tag and no item',
    emit(parseFavoritesList([]), groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]))
      .filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC)]]);

  // TWO FEEDS, ONE ITEM GUID. They are two different favorites; a baseline
  // keyed on the item guid alone folds them into one, so taking back one takes
  // the other with it.
  const shared = groupLocalFavorites([
    { id: itemId(I_A), feedRef: F_MUSIC, medium: 'music' },
    { id: itemId(I_A), feedRef: F_MUSIC2, medium: 'music' },
  ]);
  const sharedWire = emit(parseFavoritesList([]), shared);
  check('one item guid under two feeds is two entries',
    sharedWire.filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A)], ['i', showId(F_MUSIC2), itemId(I_A)]]);

  const claims = baselineOfList(mergeFavoritesList({
    read: parseFavoritesList([]), local: shared, baseline: EMPTY_BASELINE,
  }));
  check('...claimed as two distinct pairs',
    claims.items, [itemClaim(itemId(I_A), F_MUSIC), itemClaim(itemId(I_A), F_MUSIC2)]);

  // Take back only the one under F_MUSIC. The other must survive.
  const keepOne = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC2, medium: 'music' }]);
  check('taking one back leaves the other alone',
    emit(parseFavoritesList(sharedWire), keepOne, claims).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC2), itemId(I_A)]]);
  // (naive) A claim on the bare item guid cannot express that at all.
  check('(naive) a baseline keyed on the item guid alone folds the two into one',
    new Set([itemId(I_A), itemId(I_A)]).size, 1);
}

// ---------------------------------------------------------------------------
section('Spec vector 18 — each run comes out in band order');
// ---------------------------------------------------------------------------
{
  const ARTIST = 'podcast:publisher:guid:0e8f6a1b-2c3d-4e5f-8a9b-0c1d2e3f4a5b';
  // Interleaved on the wire, one of each level, plus an orphan that names no
  // feed. Bands: items with no feed, artists, feeds, then items by feed.
  // I_ODD is a GENUINE orphan only because no feed entry precedes it in its
  // run. Put it lower and the parser attaches it to whatever group is open, and
  // the publish rewrites it under that feed — correctly, and the vector then
  // proves nothing about band 0.
  const wire = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', itemId(I_ODD)],
    ['i', showId(F_MUSIC)],
    ['i', showId(F_MUSIC), itemId(I_A)],
    ['i', ARTIST],
    ['i', showId(F_MUSIC2)],
    ['i', showId(F_MUSIC), itemId(I_B)],
  ];
  check('bands, in order, with band 3 grouped by the feed each item names',
    emit(parseFavoritesList(wire)).filter((t) => t[0] === 'i'),
    [
      ['i', itemId(I_ODD)],
      ['i', ARTIST],
      ['i', showId(F_MUSIC)],
      ['i', showId(F_MUSIC2)],
      ['i', showId(F_MUSIC), itemId(I_A)],
      ['i', showId(F_MUSIC), itemId(I_B)],
    ]);

  // BAND 0 IS NOT COSMETIC. The orphan takes its feed from the entry above it,
  // so putting it after band 2 hands it whichever album ended up last.
  check('an orphan stays ahead of every feed entry in its run',
    emit(parseFavoritesList(wire)).findIndex((t) => t[0] === 'i' && t[1] === itemId(I_ODD))
      < emit(parseFavoritesList(wire)).findIndex((t) => t[0] === 'i' && t[1] === showId(F_MUSIC)),
    true);

  check('banding is a fixed point', emit(parseFavoritesList(emit(parseFavoritesList(wire)))),
    emit(parseFavoritesList(wire)));

  // BAND 3 GROUPS BY FEED, and only an INTERLEAVED fixture can prove it — with
  // one feed's items already adjacent, grouping and not grouping produce the
  // same bytes and the assertion passes against nothing.
  const interleaved = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A)],
    ['i', showId(F_MUSIC2), itemId(I_C)],
    ['i', showId(F_MUSIC), itemId(I_B)],
  ];
  check("an album's tracks are brought back together, albums in first-seen order",
    emit(parseFavoritesList(interleaved)).filter((t) => t[0] === 'i'),
    [
      ['i', showId(F_MUSIC), itemId(I_A)],
      ['i', showId(F_MUSIC), itemId(I_B)],
      ['i', showId(F_MUSIC2), itemId(I_C)],
    ]);
  // (naive) Left ungrouped, the run comes back in wire order — which is a
  // different byte sequence, so the two writers never converge on one.
  check('(naive) leaving band 3 in wire order is a different event',
    JSON.stringify(emit(parseFavoritesList(interleaved)).filter((t) => t[0] === 'i'))
      === JSON.stringify(interleaved.filter((t) => t[0] === 'i')),
    false);

  // A new entry joins the END of its own band, never the end of the event —
  // which would open a second run for a medium that already has one.
  const withNew = emit(parseFavoritesList(wire), groupLocalFavorites([
    { id: itemId(I_C), feedRef: F_MUSIC, medium: 'music' },
    { id: showId(F_POD), medium: 'podcast' },
  ]));
  check('a new item lands at the end of its feed group, inside its own run',
    withNew.filter((t) => t[0] === 'i' && t[1] === showId(F_MUSIC) && t.length === 3),
    [['i', showId(F_MUSIC), itemId(I_A)],
      ['i', showId(F_MUSIC), itemId(I_B)],
      ['i', showId(F_MUSIC), itemId(I_C)]]);
  check('...and a medium run is never split in two',
    withNew.filter((t) => t[0] === 'medium' && t[1] === 'music').length, 1);

  // A RUN HOLDING A TAG WE CANNOT CLASSIFY IS EMITTED AS READ. Inventing a
  // place for a carried tag is how it ends up somewhere that changes what it
  // means.
  const unreadable = [
    ['alt', LIST_ALT],
    ['medium', 'music'],
    ['i', showId(F_MUSIC), itemId(I_A)],
    ['i', 'something:else:entirely'],
    ['i', showId(F_MUSIC)],
  ];
  check('a run holding an unclassifiable entry keeps wire order',
    emit(parseFavoritesList(unreadable)).filter((t) => t[0] === 'i'),
    [['i', showId(F_MUSIC), itemId(I_A)],
      ['i', 'something:else:entirely'],
      ['i', showId(F_MUSIC)]]);
  // Proof the vector is not vacuous: banding that run WOULD move things, so the
  // wire order above is a real choice rather than a coincidence of the fixture.
  check('...and banding it would have moved the feed entry above the item',
    JSON.stringify(emit(parseFavoritesList(unreadable)).filter((t) => t[0] === 'i'))
      === JSON.stringify([['i', showId(F_MUSIC)],
        ['i', 'something:else:entirely'],
        ['i', showId(F_MUSIC), itemId(I_A)]]),
    false);
}

// ---------------------------------------------------------------------------
section('Spec vector 30 — a whole-list move merges the emptying half against LOCAL state');
// ---------------------------------------------------------------------------
{
  // `syncFavorites` splits ONE local list by the mode, so the half it is not in
  // gets EMPTY_LOCAL. On an ordinary cycle that is right. On a MOVE it is two
  // things at once and only one of them is wanted: it turns the append pass off
  // by taking the local state away, and the removal test needs that state.
  // Without it every entry in the emptying half reads as unheld, the whole half
  // is dropped, and the receiving merge re-adds what we hold from local state —
  // in LOCAL order. Tag order is the data, and it was gone before the fold ever
  // ran.
  const pubWire = [
    ['alt', LIST_ALT], ['medium', 'music'],
    ['i', showId(F_MUSIC2)], ['i', showId(F_MUSIC)],
    ['k', 'podcast:guid'],
  ];
  // DELIBERATELY THE OPPOSITE ORDER TO THE WIRE. That is the whole fixture:
  // only one of the two orders can be the one a move preserves, so an assertion
  // built where they agree cannot fail.
  const mine = groupLocalFavorites([
    { id: showId(F_MUSIC), medium: 'music' },
    { id: showId(F_MUSIC2), medium: 'music' },
  ]);
  const claimsBoth = { feeds: [showId(F_MUSIC), showId(F_MUSIC2)], items: [] };
  const ids = (list) => tagsFromList(list).filter((t) => t[0] === 'i').map(idOf);

  const moving = mergeFavoritesList({
    read: parseFavoritesList(pubWire), local: mine, baseline: claimsBoth, append: false,
  });
  const active = mergeFavoritesList({
    read: foldHalves(EMPTY_PARSED, moving), local: mine, baseline: EMPTY_BASELINE,
  });
  check("the emptying half's WIRE order is what the receiving half gets",
    ids(active), [showId(F_MUSIC2), showId(F_MUSIC)]);

  // (naive) THE SHAPE THAT SHIPPED: EMPTY_LOCAL on the moving merge, and the
  // fold applied to the two merged halves rather than to the receiving read.
  const naiveMoving = mergeFavoritesList({
    read: parseFavoritesList(pubWire), local: EMPTY_LOCAL, baseline: claimsBoth,
  });
  const naiveActive = foldHalves(
    mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: EMPTY_BASELINE }),
    naiveMoving,
  );
  check('(naive) splitting local by mode loses the wire order and re-adds in LOCAL order',
    ids(naiveActive), [showId(F_MUSIC), showId(F_MUSIC2)]);
  check('(naive) ...so the two writers reorder the event at each other, forever',
    JSON.stringify(ids(naiveActive)) === JSON.stringify(ids(active)), false);

  // AND THE WHOLESALE-DELETE GUARD READS `localFed`, so the provenance has to
  // survive the restructure. The entries now arrive as wire nodes the merge
  // KEEPS because we hold them, which is why the `localFed++` on that path is
  // outside the `append` gate: gate it and every move reports zero on both
  // halves and is refused as a wipe.
  check("the moving half's survivors are still counted as locally fed", moving.localFed > 0, true);
  check('(naive) EMPTY_LOCAL makes the same move read as a wipe', naiveMoving.localFed, 0);

  // `append` IS PASS 2, AND ONLY PASS 2. It decides what is ADDED, never what
  // is kept, and both halves of that need proving.
  const foreign = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_UNKNOWN)], ['k', 'podcast:guid']];
  check('append:false adds nothing this half\'s wire lacks',
    mergeFavoritesList({
      read: parseFavoritesList(foreign), local: mine, baseline: EMPTY_BASELINE, append: false,
    }).nodes.length, 1);
  check('(naive) append:true opens a second copy of what the receiving merge owns',
    mergeFavoritesList({
      read: parseFavoritesList(foreign), local: mine, baseline: EMPTY_BASELINE,
    }).nodes.length, 3);

  // MUST STILL WORK: all three rows of the removal test keep running.
  const ours = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid']];
  check('append:false still removes an entry we claim and no longer hold',
    mergeFavoritesList({
      read: parseFavoritesList(ours), local: EMPTY_LOCAL,
      baseline: { feeds: [showId(F_MUSIC)], items: [] }, append: false,
    }).nodes.length, 0);
  check('append:false still carries an entry nobody here claims',
    mergeFavoritesList({
      read: parseFavoritesList(foreign), local: EMPTY_LOCAL,
      baseline: EMPTY_BASELINE, append: false,
    }).nodes.length, 1);
  // (naive) the `adoptAll` exemption the spec's reference deleted — a merge
  // that does not consult the baseline at all, so the removal row never fires
  // and an unfavorite made here rides the move across. There is no second
  // chance at it: the baseline written beside the move cannot claim what this
  // device does not hold. Spec vector 29.
  check('(naive) a merge that suppresses the removal row carries the unfavorite across',
    mergeFavoritesList({
      read: parseFavoritesList(ours), local: EMPTY_LOCAL,
      baseline: EMPTY_BASELINE, append: false,
    }).nodes.length, 1);

  // THE OTHER DIRECTION, and its emission order changes with it: entries
  // arriving from the emptied half take the wire positions and anything this
  // device adds is appended after them. That is the order the spec's reference
  // emits, and the suite's vector 17 asserts MEMBERSHIP there — so this is
  // pinned here rather than left to chance.
  const back = mergeFavoritesList({
    read: parseFavoritesList(foreign), local: mine, baseline: EMPTY_BASELINE, append: false,
  });
  const disclosed = mergeFavoritesList({
    read: foldHalves(parseFavoritesList([['alt', LIST_ALT]]), back),
    local: mine, baseline: EMPTY_BASELINE,
  });
  check('the disclosed half emits the moved entries ahead of newly appended local ones',
    ids(disclosed), [showId(F_UNKNOWN), showId(F_MUSIC), showId(F_MUSIC2)]);
}

// ---------------------------------------------------------------------------
section('Spec vector 31 — a carried claim retires with its entry, and not before it');
// ---------------------------------------------------------------------------
{
  // Rule 2 says the inactive half's claims are CARRIED, never recomputed, and
  // that is what stops a writer claiming another app's entries. It does not
  // mean a claim outlives the entry it names. This writer edits the inactive
  // half too — a whole-list move empties it — and a claim left behind can never
  // be satisfied again. The one thing it can still do is fire the removal test,
  // so the next app to write that entry back into that half has it deleted.
  //
  // TWO CONDITIONS, and each is what stops the other from being wrong.
  const mine = groupLocalFavorites([{ id: showId(F_MUSIC), medium: 'music' }]);
  const feedsOf = (list) => {
    const out = new Set();
    for (const n of list.nodes) if (n.t === 'group') out.add(showId(n.group.feedGuid));
    return out;
  };

  // 1. WE STILL HOLD IT. Another app has removed F_MUSIC from the public half
  // and the private half is empty, so the claim is absent from both — but the
  // claim is also the resurrection guard, and retiring it is how what another
  // app removed comes back.
  const otherWire = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], ['k', 'podcast:guid']];
  const bothClaims = {
    feeds: [showId(F_MUSIC)], items: [],
    privateFeeds: [showId(F_MUSIC)], privateItems: [],
  };
  const guarded = planFavoritesPublish({
    merged: mergeFavoritesList({
      read: parseFavoritesList(otherWire), local: mine, baseline: baselineHalf(bothClaims, 'public'),
    }),
    readTags: otherWire, exists: true, trustworthy: true, local: mine, mode: 'public',
    privateMerged: EMPTY_PARSED,
    readPrivateTags: [], readContent: '', privateLocal: EMPTY_LOCAL,
    held: mine,
    previousBaseline: bothClaims,
  });
  check('a claim on an entry we STILL HOLD outlives its absence from that half',
    guarded.baseline.privateFeeds, [showId(F_MUSIC)]);

  // (naive) presence alone — the shape that shipped.
  const naivePresence = (idsIn, list) => idsIn.filter((id) => feedsOf(list).has(id));
  check('(naive) presence alone retires it',
    naivePresence(bothClaims.privateFeeds, EMPTY_PARSED), []);
  check('(naive) ...so the next private-mode cycle re-adds what another app removed',
    mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: { feeds: [], items: [] } })
      .nodes.length, 1);
  check('retained, the removal sticks',
    mergeFavoritesList({
      read: EMPTY_PARSED, local: mine, baseline: baselineHalf(guarded.baseline, 'private'),
    }).nodes.length, 0);

  // 2. AND IT MUST NOT BE CLAIMED IN THE ACTIVE HALF. A whole-list move empties
  // the half it leaves, so the entry is absent from it — and it is claimed
  // where it LANDED. A second copy of that claim on the half it left is the
  // stale claim, and "still held" alone would leave it there.
  const moved = planFavoritesPublish({
    merged: EMPTY_PARSED,
    readTags: [['alt', LIST_ALT]], exists: true, trustworthy: true,
    local: EMPTY_LOCAL, mode: 'private',
    privateMerged: mergeFavoritesList({ read: EMPTY_PARSED, local: mine, baseline: EMPTY_BASELINE }),
    readPrivateTags: [], readContent: '', privateLocal: mine,
    held: mine,
    previousBaseline: { feeds: [showId(F_MUSIC), showId(F_MUSIC2)], items: [] },
  });
  check('a claim the move carried into the OTHER half does not stay behind in this one',
    moved.baseline.feeds, []);

  // (naive) held-is-enough — the one-conjunct version, which is what makes the
  // fix above wrong on its own.
  const naiveHeldWins = (idsIn, list, held) => idsIn.filter((id) => feedsOf(list).has(id) || held.has(id));
  check('(naive) held-is-enough leaves a duplicate claim on the emptied half',
    naiveHeldWins([showId(F_MUSIC), showId(F_MUSIC2)], EMPTY_PARSED, new Set([showId(F_MUSIC)])),
    [showId(F_MUSIC)]);
  const writtenBack = [['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC)], ['k', 'podcast:guid']];
  check('(naive) ...which deletes the second app\'s entry the moment it writes it back',
    mergeFavoritesList({
      read: parseFavoritesList(writtenBack), local: EMPTY_LOCAL,
      baseline: { feeds: [showId(F_MUSIC)], items: [] },
    }).nodes.length, 0);
  check('retired, that entry survives',
    mergeFavoritesList({
      read: parseFavoritesList(writtenBack), local: EMPTY_LOCAL,
      baseline: baselineHalf(moved.baseline, 'public'),
    }).nodes.length, 1);

  // MUST STILL WORK, and this one is a DELIBERATE divergence from the spec's
  // reference. A half we could not read is a half we did not edit, so its
  // claims are carried verbatim — the active-claims test included. This app's
  // active baseline claims what it RENDERS, another writer's entries included,
  // so applying that test to bytes we cannot open would retire a private claim
  // because a stranger's public entry happens to share the identifier. That
  // removal can never be redone.
  const opaque = planFavoritesPublish({
    merged: mergeFavoritesList({
      read: parseFavoritesList(writtenBack), local: mine, baseline: EMPTY_BASELINE,
    }),
    readTags: writtenBack, exists: true, trustworthy: true, local: mine, mode: 'public',
    privateMerged: null, privateUnreadable: true,
    readPrivateTags: [], readContent: 'nip44:…', privateLocal: EMPTY_LOCAL,
    held: mine,
    previousBaseline: { feeds: [], items: [], privateFeeds: [showId(F_MUSIC)], privateItems: [] },
  });
  check('an unreadable half keeps a claim the ACTIVE half also names',
    opaque.baseline.privateFeeds, [showId(F_MUSIC)]);
}

// ---------------------------------------------------------------------------
section('Which degraded read this device may retry on its own');
// ---------------------------------------------------------------------------
{
  // The ladder that reads this runs on a TIMER with nobody watching, so the
  // answer decides two different harms: a 'yes' where a retry cannot change its
  // own answer is a loop, and a 'yes' on the private half is an Amber approval
  // sheet — showing somebody's plaintext — raised by a clock.
  check('nothing answered: the one failure a second read can clear',
    favoritesReadRetryable(null), true);
  check('...and the same when no reason was recorded at all',
    favoritesReadRetryable(undefined), true);
  check("...and for the status's own word", favoritesReadRetryable('degraded'), true);

  check('a withheld private half is a CHOICE, not a failure to retry',
    favoritesReadRetryable('private-withheld'), false);
  check('a decrypt that RAN and failed needs a press, not a timer',
    favoritesReadRetryable('private-unreadable'), false);
  check('a half too large to store cannot be retried into fitting',
    favoritesReadRetryable('private-too-large'), false);
  check('an ambiguous mode is waiting on the user, not on the relays',
    favoritesReadRetryable('mode-ambiguous'), false);
  // The relays ANSWERED here. This is the refusal standing between a wobble and
  // a wiped library, and re-reading changes nothing about it.
  check('a wholesale-delete refusal is never retried automatically',
    favoritesReadRetryable('wholesale-delete'), false);

  // (naive) the obvious version: the status is 'degraded', so retry. It is
  // right about the case that matters and wrong about all five others — and the
  // two it is most wrong about are the two that reach a signer.
  const naiveRetryable = () => true;
  check('(naive) "degraded means retry" spends prompts nobody asked for',
    ['private-withheld', 'private-unreadable', 'private-too-large', 'mode-ambiguous', 'wholesale-delete']
      .filter((r) => naiveRetryable(r) !== favoritesReadRetryable(r)).length,
    5);
}

// ---------------------------------------------------------------------------
section('Issue #600 — a sign-in replaced an 81-entry list with 2');
// ---------------------------------------------------------------------------
{
  // The WIRE shape of the list that was replaced (event 88e77504…, public on
  // relay.ditto.pub), cut to a few entries of each kind: `visibility` after
  // `alt`, three-element item entries ahead of the `medium` tag, feed entries
  // after it, one `k` per kind at the end. The guids are real.
  const R_F1 = 'a1077af6-602b-5daf-957b-68a65a03cad1';
  const R_F2 = 'b9c92d07-c0ab-5712-b8e1-05f5e4992e3e';
  const R_KEPT = '55b53584-4219-4fb0-b916-075ce23f714e'; // on both events
  const R_NEW = '636b509a-431d-53dd-a03a-9be92f255972'; // only on the 2-entry one
  const R_I1 = '8ec41aed-2072-4562-ad11-2ffa9169d3ab';
  const R_I2 = '8106e789-25e4-4b33-9c47-1ab5de6f7b77';
  const R_I3 = '5d580bab-8a4a-4cfd-8644-304238c94830';
  const R_FEEDS = [
    'c0be02f5-0e88-59a3-84cb-b76041a83264', '23cc891c-c425-50e8-ac99-c17e6f2582c8',
    'afbaa6da-4219-55dd-934a-96e0bc79c442', R_KEPT, 'e67106b4-08a8-5edb-a6fc-cb7e96af3ca7',
  ];
  const wire = [
    ['alt', 'PC 2.0 Favorites'],
    ['visibility', 'public'],
    ['i', `podcast:guid:${R_F1}`, `podcast:item:guid:${R_I1}`],
    ['i', `podcast:guid:${R_F1}`, `podcast:item:guid:${R_I2}`],
    ['i', `podcast:guid:${R_F2}`, `podcast:item:guid:${R_I3}`],
    ['medium', 'podcast'],
    ...R_FEEDS.map((g) => ['i', `podcast:guid:${g}`]),
    ['k', 'podcast:item:guid'],
    ['k', 'podcast:guid'],
  ];
  const read = parseFavoritesList(wire);
  const total = wire.filter((t) => t[0] === 'i').length; // 8
  // What the browser held: two shows, one of them already on the list.
  const twoShows = groupLocalFavorites([
    { id: showId(R_KEPT), medium: 'podcast' },
    { id: showId(R_NEW), medium: 'podcast' },
  ]);

  // ---- 1. The incident itself: the read found NO list --------------------
  //
  // The published event (535e897d…) is EXACTLY what this planner makes from
  // those two shows over an empty read — no `visibility`, `medium` ahead of the
  // `i` tags. That is the evidence the read came back empty, not stale.
  const fromNothing = mergeFavoritesList({ read: EMPTY_PARSED, local: twoShows, baseline: EMPTY_BASELINE });
  check('the 2-entry event is our writer over an EMPTY read, byte for byte',
    tagsFromList(fromNothing),
    [
      ['alt', 'PC 2.0 Favorites'],
      ['medium', 'podcast'],
      ['i', `podcast:guid:${R_KEPT}`],
      ['i', `podcast:guid:${R_NEW}`],
      ['k', 'podcast:guid'],
    ]);
  // Asked of eleven relays, as the incident's read was (the user's eight write
  // relays and the defaults).
  const create = (answered) => planFavoritesPublish({
    merged: fromNothing, readTags: [], exists: false, trustworthy: true, local: twoShows,
    absence: answered === null ? null : { answered, asked: 11 },
  });
  // (naive) the planner before #600 had no count to consult, which is what
  // `null` reproduces — and it created the list.
  check('(naive) with no count, one empty answer CREATES over the list', create(null).reason, 'publish');
  check(`one relay saying "no list" is not enough to create one (needs ${MIN_ABSENCE_ANSWERS})`,
    [create(1).publish, create(1).reason], [false, 'degraded']);
  check('nobody answering is not enough either', create(0).reason, 'degraded');
  // MUST STILL WORK: a brand-new account's first favorite still creates its list.
  check('two relays saying "no list" lets a new account create its list',
    [create(2).publish, create(2).reason], [true, 'publish']);
  // The rule is about CREATING. A read that found the list is untouched by it.
  check('the count is not consulted when the list exists',
    planFavoritesPublish({
      merged: mergeFavoritesList({ read, local: twoShows, baseline: EMPTY_BASELINE }),
      readTags: wire, exists: true, trustworthy: true, local: twoShows, absence: { answered: 0, asked: 11 },
    }).reason, 'publish');
  // A `bmb:relays` override naming ONE relay can only ever get one answer.
  check('one relay asked, one answer: that is all there is to ask',
    absenceConfirmed({ answered: 1, asked: 1 }), true);
  check('but one answer out of two asked is not', absenceConfirmed({ answered: 1, asked: 2 }), false);
  check('and nobody asked is never a confirmation', absenceConfirmed({ answered: 0, asked: 0 }), false);

  // ---- 1b. The same empty read on a device that SAW the list --------------
  //
  // Two relays said "none", so the absence rule lets it through — but this
  // device's baseline names the whole list. The merge reads every baselined
  // entry as "removed by another app" and drops it, so the create would hold
  // ONLY what is new: one show over eight. Chad, on #601: a device that saw a
  // list offers retry only — and a ♡ goes through this same planner.
  const sawBaseline = baselineOfList(read);
  const overMissedRead = mergeFavoritesList({ read: EMPTY_PARSED, local: twoShows, baseline: sawBaseline });
  const createSeen = (sawList) => planFavoritesPublish({
    merged: overMissedRead, readTags: [], exists: false, trustworthy: true, local: twoShows,
    absence: { answered: 2, asked: 11 }, sawList,
  });
  // (naive) without the flag — the planner as the first #601 commit left it.
  check('(naive) a device that saw the list CREATES one holding only the new show',
    [createSeen(undefined).reason, createSeen(undefined).tags.filter((t) => t[0] === 'i').length], ['publish', 1]);
  check('#600: a device that saw the list holds the create',
    [createSeen(true).publish, createSeen(true).reason], [false, 'create-held']);
  // MUST STILL WORK: the flag is about CREATING. A read that found the list is
  // the ordinary path, flag or no flag.
  check('#600: the flag is not consulted when the list exists',
    planFavoritesPublish({
      merged: mergeFavoritesList({ read, local: twoShows, baseline: EMPTY_BASELINE }),
      readTags: wire, exists: true, trustworthy: true, local: twoShows,
      absence: { answered: 2, asked: 11 }, sawList: true,
    }).reason, 'publish');
  check('#600: ...and a device that never saw one still creates on two answers', createSeen(false).reason, 'publish');

  // ---- 2. The other way to the same event: a full read, a stale store ----
  //
  // The baseline names the whole list and the store holds two shows: every
  // other entry is "ours, and we no longer hold it". Not empty, so the
  // wholesale-delete guard never fired.
  const fullBaseline = baselineOfList(read);
  const shrink = (removalConfirmed) => planFavoritesPublish({
    merged: mergeFavoritesList({ read, local: twoShows, baseline: fullBaseline }),
    readTags: wire, exists: true, trustworthy: true, local: twoShows,
    absence: { answered: 5, asked: 11 }, removalConfirmed,
  });
  check('a publish that removes 7 of 8 waits for the user',
    [shrink().publish, shrink().reason, shrink().removal], [false, 'mass-removal', { removed: total - 1, total }]);
  check('(naive) the guard before #600 let it through — it is not empty',
    shrink().tags.filter((t) => t[0] === 'i').length > 0, true);
  check('the user\'s yes lets exactly that removal through', shrink(total - 1).reason, 'publish');
  check('a yes for a SMALLER removal does not', shrink(total - 2).reason, 'mass-removal');
  check('a delete-all the user asked for is not asked again',
    planFavoritesPublish({
      merged: mergeFavoritesList({ read, local: twoShows, baseline: fullBaseline }),
      readTags: wire, exists: true, trustworthy: true, local: twoShows, absence: { answered: 5, asked: 11 },
      emptyIsIntentional: true,
    }).reason, 'publish');

  // ---- 3. What a correct publish over this list keeps ---------------------
  const union = planFavoritesPublish({
    merged: mergeFavoritesList({ read, local: twoShows, baseline: EMPTY_BASELINE }),
    readTags: wire, exists: true, trustworthy: true, local: twoShows, absence: { answered: 5, asked: 11 },
  });
  check('adopting the browser\'s two shows over the list removes nothing',
    [union.reason, union.removal], ['publish', { removed: 0, total }]);
  check('...keeps `visibility` right after `alt`', union.tags.slice(0, 2), [['alt', 'PC 2.0 Favorites'], ['visibility', 'public']]);
  check('...keeps a `k` for each kind on the list',
    union.tags.filter((t) => t[0] === 'k'), [['k', 'podcast:item:guid'], ['k', 'podcast:guid']]);
  check('...and adds the one new show', union.tags.filter((t) => t[0] === 'i').length, total + 1);
}

{
  // countRemoval / massRemoval on their own.
  const F = (g) => ['i', `podcast:guid:${g}`];
  const legacy = ['i', `podcast:item:guid:${I_A}`];
  const migrated = ['i', `podcast:guid:${F_POD}`, `podcast:item:guid:${I_A}`];
  check('a legacy item tag rewritten to three elements is not a removal',
    countRemoval([legacy], [], [migrated], []), { removed: 0, total: 1 });
  check('an entry that moved to the private half is not a removal',
    countRemoval([F(F_MUSIC), F(F_POD)], [], [F(F_POD)], [F(F_MUSIC)]), { removed: 0, total: 2 });
  check('an entry gone from both halves is', countRemoval([F(F_MUSIC), F(F_POD)], [], [F(F_POD)], []),
    { removed: 1, total: 2 });
  check('2 of 2 is an ordinary unfavorite, not a question', massRemoval({ removed: 2, total: 2 }), false);
  check('3 of 5 is most of the list', massRemoval({ removed: 3, total: 5 }), true);
  check('3 of 6 is not MOST of it', massRemoval({ removed: 3, total: 6 }), false);

  // ---- a device that SAW the list is never offered "save as new list" ------
  //
  // Chad, on #601: "if this device saw a list before, the notice offers only
  // retry". The baseline is that record — written only when this device and the
  // relays agreed on a list — so ANY entry in ANY of its four halves proves one
  // existed, and a later "no list" then means the read missed it.
  const seen = (b) => baselineSawList({ feeds: [], items: [], ...b });
  const R_KEPT = '55b53584-4219-4fb0-b916-075ce23f714e';
  check('#600: a baseline naming a show proves this device saw a list', seen({ feeds: [R_KEPT] }), true);
  check('#600: ...and one naming only an episode', seen({ items: ['podcast:item:guid:x'] }), true);
  check('#600: ...and a WHOLLY PRIVATE list is still a list', seen({ privateFeeds: [R_KEPT] }), true);
  check('#600: ...on its episode half too', seen({ privateItems: ['podcast:item:guid:x'] }), true);
  // must still work: a device with no history keeps the question, or nobody
  // could ever start a list.
  check('#600: an empty baseline proves nothing — the question stays', seen({}), false);
  check('#600: ...nor do empty private halves', seen({ privateFeeds: [], privateItems: [] }), false);
  // (naive) the public half only — the obvious reading of "the baseline", and
  // wrong for every account whose list is private.
  const naiveSeen = (b) => (b.feeds?.length ?? 0) + (b.items?.length ?? 0) > 0;
  check('(naive) "feeds or items" calls a private list unseen',
    naiveSeen({ privateFeeds: [R_KEPT] }) === seen({ privateFeeds: [R_KEPT] }), false);
  // A held create waits on the RELAYS, so the read retry re-reads it; the
  // question it replaced waits on the USER, so it does not.
  check('#600: a held create is retried when the relays come back', favoritesReadRetryable('create-held'), true);
  check('#600: the create QUESTION is not retried — it waits for an answer', favoritesReadRetryable('create-pending'), false);
  check('#600: nor is the removal question', favoritesReadRetryable('mass-removal'), false);
}

// ---------------------------------------------------------------------------
section('A publish that nobody pressed for adds only to a list that says where favorites go');
// ---------------------------------------------------------------------------
{
  const alt = ['alt', LIST_ALT];
  const entry = ['i', 'podcast:guid:55b53584-4219-4fb0-b916-075ce23f714e'];
  const may = (tags, mode, exists = true) => mayAddUnasked({ exists, tags, mode });
  // What an account with no list, that never chose, looks like after one page load:
  // the app itself has stored 'public'. This published a list for it (2026-12-26).
  check('no list, and the stored \'public\' is this app\'s own default', may([], seedModeFromWire(false, false, false), false), false);
  check('no list, never chosen', may([], null, false), false);
  check('no list, set to Private: a page load makes no list either (#600)', may([], 'private', false), false);
  check('an empty list with no stated mode', may([alt], 'public'), false);
  check('entries in both halves, so no mode is known', may([alt, entry], null), false);
  check('Not on Nostr', may([alt, entry], 'off'), false);
  // must still work
  check('a list that names an entry keeps its own visibility', may([alt, entry], 'public'), true);
  check('an empty list that STATES public', may([alt, [VISIBILITY_TAG, 'public']], 'public'), true);
  check('an account set to Private, whatever the open half holds', may([alt], 'private'), true);
  // (naive) "is a mode stored?", the test that shipped with the move.
  const naive = (mode) => !!mode;
  check('(naive) a stored mode says yes for the account that never chose',
    naive(seedModeFromWire(false, false, false)), true);
  check('the question about it waits for the user, not for a retry', favoritesReadRetryable('add-pending'), false);
}

// ---------------------------------------------------------------------------
section('Item first — the NIP-73 item layout the 2026-11-29 review proposes (finding 2)');
// ---------------------------------------------------------------------------
{
  // ['i', item, <url hint>, feed]. Relays index position 1 only, so this is the
  // layout under which `#i podcast:item:guid:X` finds a list. READ always,
  // NEVER WRITTEN by this app (finding 3; the relay tests are on PR #815).
  const FIRST = ['i', itemId(I_A), '', showId(F_MUSIC)];
  const FIRST_HINT = ['i', itemId(I_B), 'https://example.com/ep/b', showId(F_MUSIC)];
  const FEED_FIRST = ['i', showId(F_MUSIC), itemId(I_C)];

  const parsed = parseFavoritesList([['alt', LIST_ALT], ['medium', 'music'], FIRST, FIRST_HINT]);
  check('an item-first tag is READ as an item of the feed it names at position 3',
    parsed.nodes.map((n) => n.t === 'item' ? [n.item.feedGuid, n.item.itemGuid] : n.t),
    [[F_MUSIC, I_A], [F_MUSIC, I_B]]);
  // Proof the branch is not vacuous: without it the tag fell to `loose`, and
  // partitionList rendered it as an episode with NO show — the state the review
  // called "carried whole", which was true and not enough.
  check('...so the library row names its feed, and nothing is left loose',
    [partitionList(parsed).items.map((i) => i.feedGuid), partitionList(parsed).loose.length],
    [[F_MUSIC, F_MUSIC], 0]);
  check('itemFirstPair answers null for the feed-first layout', itemFirstPair(FEED_FIRST), null);

  // entryKind: `tag[2] ?? tag[1]` took the `''` URL hint as the identifier and
  // answered null — no `k` tag, and `bandOf` left the whole run unbanded.
  check('entryKind: item first with an empty hint is podcast:item:guid', entryKind(FIRST), 'podcast:item:guid');
  check('entryKind: ...and with a URL hint', entryKind(FIRST_HINT), 'podcast:item:guid');

  // Each layout, and a mix, is a FIXED POINT of read → merge → emit, or two
  // writers rewrite the event at each other forever.
  const fixed = (label, tags) => check(label, emit(parseFavoritesList(tags)), tags);
  fixed('feed-first list round-trips', [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], FEED_FIRST, ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
  ]);
  fixed('item-first list round-trips', [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], FIRST, FIRST_HINT, ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
  ]);
  fixed('a mixed list round-trips, one album\'s items grouped whichever layout each arrived in', [
    ['alt', LIST_ALT], ['medium', 'music'], ['i', showId(F_MUSIC2)], FIRST, FEED_FIRST, FIRST_HINT,
    ['k', 'podcast:guid'], ['k', 'podcast:item:guid'],
  ]);

  // Band 3 groups by the feed each item NAMES. It used to key on position 1,
  // which item-first is the ITEM — so every track became its own "feed" and
  // an album's tracks split apart.
  const banded = emit(parseFavoritesList([
    ['alt', LIST_ALT], ['medium', 'music'],
    FIRST, ['i', showId(F_MUSIC2), itemId(I_ODD)], FEED_FIRST, ['i', showId(F_POD)],
  ]));
  check('band order: the feed first, then items grouped by the feed they name',
    banded.filter((t) => t[0] === 'i'),
    [['i', showId(F_POD)], FIRST, FEED_FIRST, ['i', showId(F_MUSIC2), itemId(I_ODD)]]);

  // THE APP'S WRITER IS UNCHANGED: it originates feed-first, and carries an
  // item-first tag another writer put there byte for byte.
  const local = groupLocalFavorites([{ id: itemId(I_C), feedRef: F_MUSIC2, medium: 'music' }]);
  const appOut = emit(parseFavoritesList([['alt', LIST_ALT], ['medium', 'music'], FIRST]), local);
  check('the default writer carries an item-first tag whole beside a new item',
    appOut.filter((t) => t[0] === 'i'), [FIRST, ['i', showId(F_MUSIC2), itemId(I_C)]]);

  // ...and it never ORIGINATES one: a legacy two-element item is rewritten
  // FEED FIRST, the spec today, so no list this app touches gains a layout the
  // reference and onlyboosts misread (finding 3).
  const legacy = parseFavoritesList([['alt', LIST_ALT], ['i', showId(F_MUSIC)], ['i', itemId(I_A)]]);
  check('a legacy item is rewritten feed first, never item first',
    emit(legacy).filter((t) => t[0] === 'i'), [['i', showId(F_MUSIC)], ['i', showId(F_MUSIC), itemId(I_A)]]);

  // ONE FAVORITE IN TWO LAYOUTS is one favorite.
  const both = parseFavoritesList([['alt', LIST_ALT], FIRST, ['i', showId(F_MUSIC), itemId(I_A)]]);
  const holdA = groupLocalFavorites([{ id: itemId(I_A), feedRef: F_MUSIC }]);
  check('the device holding it adds no third copy',
    emit(both, holdA).filter((t) => t[0] === 'i').length, 2);
  check('one unfavorite takes both copies down',
    emit(both, NO_LOCAL, { feeds: [], items: [itemClaim(itemId(I_A), F_MUSIC)] }).filter((t) => t[0] === 'i'), []);
  check('...and rewriting one layout into the other removes nothing',
    countRemoval([['i', showId(F_MUSIC), itemId(I_A)]], [], [FIRST], []), { removed: 0, total: 1 });
  check('two items of one feed, item first, are two entries, not one keyed by the feed',
    countRemoval([FIRST, FIRST_HINT], [], [FIRST], []), { removed: 1, total: 2 });
  check('the baseline claims the pair', baselineOfList(both).items, [itemClaim(itemId(I_A), F_MUSIC)]);

  // REVIEW FINDING 3. The reference and onlyboosts read an item-first tag longer
  // than two elements as legacy and rewrite it under the album above it. This
  // app must not: legacy is EXACTLY two elements.
  const album = ['i', showId(F_MUSIC2)];
  const hintOnly = ['i', itemId(I_URL), 'https://example.com/ep/42'];
  const f3 = parseFavoritesList([['alt', LIST_ALT], ['medium', 'music'], album, hintOnly, FIRST]);
  const f3out = emit(f3, groupLocalFavorites([{ id: showId(F_POD), medium: 'music' }]));
  check('finding 3, row 1: an item with only a URL hint is carried whole, not filed under the album above',
    f3out.some((t) => JSON.stringify(t) === JSON.stringify(hintOnly)), true);
  check('...and it is not claimed as an item of that album',
    partitionList(f3).items.find((i) => i.itemGuid === I_URL)?.feedGuid, undefined);
  check('finding 3, row 2: an item-first tag keeps the feed it names, not the album above',
    partitionList(f3).items.find((i) => i.itemGuid === I_A)?.feedGuid, F_MUSIC);
  check('...and is emitted byte for byte', f3out.some((t) => JSON.stringify(t) === JSON.stringify(FIRST)), true);
}

// ---------------------------------------------------------------------------
section('An emptied private half does not delete what this device still holds');
// ---------------------------------------------------------------------------
{
  // THE SHAPE. This device keeps its favorites private and last agreed with the
  // relays on five of them in `content`. The list it reads now has `content: ''`
  // — another writer rewrote the event without carrying the encrypted half, or
  // the user removed them all in another app. Those two write the same bytes.
  //
  // The merge reads each of the five as "in the baseline, absent from the read:
  // another app removed it" and drops it. With nothing new on this device, the
  // empty-merge guards then refused the paint (safe, and stuck). With ONE new
  // favorite not yet published, they stood down — something was left — and the
  // hydrator painted 1 of 6 over this device's library and published it. The
  // device copy was the last copy.
  const held5 = [
    { id: showId(F_MUSIC), medium: 'music' },
    { id: showId(F_MUSIC2), medium: 'music' },
    { id: showId(F_UNKNOWN) },
    { id: itemId(I_A), feedRef: F_POD, medium: 'podcast' },
    { id: itemId(I_B), feedRef: F_POD, medium: 'podcast' },
  ];
  const claimed = baselineFrom(groupLocalFavorites(held5));
  const baseline = { feeds: [], items: [], privateFeeds: claimed.feeds, privateItems: claimed.items };
  // The WIRE another writer left: framing only, and an empty `content`.
  const emptied = [['alt', LIST_ALT], [VISIBILITY_TAG, 'private']];

  // The hydrator's own steps, from the wire: both halves merged, then planned.
  const cycle = ({ wire = emptied, privWire = null, content = '', held = held5, mode = 'private',
    base = baseline, unreadable = false, confirm, withdraw = false, exists = true, answered = 3, asked = 3, saw = true } = {}) => {
    const all = groupLocalFavorites(held);
    const pubLocal = mode === 'private' || withdraw ? EMPTY_LOCAL : all;
    const privLocal = mode === 'private' && !withdraw ? all : EMPTY_LOCAL;
    const readPrivTags = privWire ?? [];
    const merged = mergeFavoritesList({ read: parseFavoritesList(wire), local: pubLocal, baseline: baselineHalf(base, 'public') });
    const privateMerged = unreadable ? null : mergeFavoritesList({
      read: privWire ? parseFavoritesList(privWire) : EMPTY_PARSED, local: privLocal, baseline: baselineHalf(base, 'private'),
    });
    return {
      privateMerged,
      plan: planFavoritesPublish({
        merged, readTags: wire, exists, trustworthy: true, local: pubLocal, mode,
        privateMerged, readPrivateTags: readPrivTags, readContent: content, privateUnreadable: unreadable,
        privateLocal: privLocal, held: withdraw ? EMPTY_LOCAL : all, emptyIsIntentional: withdraw,
        withdraw, previousBaseline: base, absence: { answered, asked }, sawList: saw,
        removalConfirmed: confirm,
      }),
    };
  };

  // (naive) what the merge alone does with it: none of the five survive, which
  // is what a paint would write through to this device's storage.
  // A feed this device favorited after its last publish: in no baseline.
  const F_NEW = '3c8e2a51-7d4b-5f09-a1e2-6b7c8d9e0f12';
  const bare = cycle({ held: [...held5, { id: showId(F_NEW) }] });
  check('(naive) the merge alone keeps 1 of the 6 this device holds',
    partitionList(bare.privateMerged).feeds.length + partitionList(bare.privateMerged).items.length, 1);

  const a = cycle();
  check('content emptied, nothing new here: held as a question', a.plan.reason, 'private-missing');
  check('...naming the five', a.plan.removal, { removed: 5, total: 5 });
  check('...and publishing nothing', a.plan.publish, false);

  const b = cycle({ held: [...held5, { id: showId(F_NEW) }] });
  check('one new favorite here too (the shape that painted 1 of 6): still held', b.plan.reason, 'private-missing');

  const c = cycle({ wire: [['alt', LIST_ALT], ['i', showId('0f5b6c40-9a64-5e1e-9b5d-1f6f2c3d4e5f')]] });
  check('another app also added a public entry, and dropped the tag: still held', c.plan.reason, 'private-missing');

  // MUST STILL WORK. A move is not a loss: another device took the list public,
  // so the five are in the public tags.
  const moved = [['alt', LIST_ALT], [VISIBILITY_TAG, 'public'],
    ...tagsFromList(mergeFavoritesList({ read: EMPTY_PARSED, local: groupLocalFavorites(held5), baseline: EMPTY_BASELINE }))
      .filter((t) => t[0] === 'i')];
  check('the list moved to public elsewhere: nothing is missing',
    missingPrivateEntries({ readTags: moved, readPrivateTags: [], privateUnreadable: false, previousBaseline: baseline,
      held: groupLocalFavorites(held5), mode: 'public' }), 0);
  check('...and the cycle is not held', cycle({ wire: moved, mode: 'public' }).plan.reason !== 'private-missing', true);

  // A half that did not open says nothing about what is in it.
  check('an unreadable half is not counted',
    missingPrivateEntries({ readTags: emptied, readPrivateTags: [], privateUnreadable: true, previousBaseline: baseline,
      held: groupLocalFavorites(held5), mode: 'private' }), 0);
  check('...and the cycle keeps its own refusal', cycle({ unreadable: true, content: 'nip44:…' }).plan.reason,
    'private-unreadable');

  // There is no floor. One removal elsewhere can empty a small half, and then
  // this asks once too often; a floor of three dropped the last copy of one or
  // two private favorites instead (Chad, 2026-12-20: they must never be lost).
  const last = held5.slice(0, 1);
  const lastClaimed = baselineFrom(groupLocalFavorites(last));
  const lastBase = { feeds: [], items: [], privateFeeds: lastClaimed.feeds, privateItems: lastClaimed.items };
  check('ONE missing in a private list: held too', cycle({ held: last, base: lastBase }).plan.reason, 'private-missing');
  check('...and its answer lets the cycle through', cycle({ held: last, base: lastBase, confirm: 1 }).plan.reason, 'unchanged');

  // IN A PUBLIC LIST NO COUNT ANSWERS IT. The merge does not drop these entries
  // there, it adds them as new local favorites, so the publish below would
  // carry a private favorite as a plaintext tag. No count lets it through:
  // `removalConfirmed` is also the answer to 'mass-removal'.
  const rewritten = [['alt', LIST_ALT], [VISIBILITY_TAG, 'public']];
  const one = held5.slice(0, 1);
  const oneClaimed = baselineFrom(groupLocalFavorites(one));
  const oneBase = { feeds: [], items: [], privateFeeds: oneClaimed.feeds, privateItems: oneClaimed.items };
  const p1 = cycle({ wire: rewritten, mode: 'public', held: one, base: oneBase });
  check('rewritten as public, ONE private favorite here: held', p1.plan.reason, 'private-missing');
  check('...naming the one, and publishing nothing', [p1.plan.removal, p1.plan.publish], [{ removed: 1, total: 1 }, false]);
  check('...and an answer to another removal question does not let it through',
    cycle({ wire: rewritten, mode: 'public', held: one, base: oneBase, confirm: 99 }).plan.reason, 'private-missing');
  check('a favorite with no private claim still publishes in a public list',
    cycle({ wire: rewritten, mode: 'public', held: one, base: EMPTY_BASELINE }).plan.reason, 'publish');

  // A half that still holds an entry is a list somebody edited, not one that
  // was dropped: in a private list this rule is about the EMPTY half only. In a
  // public one the entries it lacks would go out as tags, so there they count.
  const kept = [['alt', LIST_ALT], ['i', showId(F_MUSIC)]];
  check('a private half with an entry left is not this case', cycle({ privWire: kept, content: 'nip44:…' }).plan.reason
    !== 'private-missing', true);
  const keptPub = cycle({ wire: rewritten, privWire: kept, content: 'nip44:…', mode: 'public' });
  check('...but in a public list the four it lacks are held', [keptPub.plan.reason, keptPub.plan.removal],
    ['private-missing', { removed: 4, total: 4 }]);

  // The answer. "Remove them here" approves the count shown; if more are
  // missing by then, it asks again.
  check('an answer for all five lets the cycle through', cycle({ confirm: 5 }).plan.reason, 'unchanged');
  check('an answer for fewer than are missing asks again', cycle({ confirm: 4 }).plan.reason, 'private-missing');

  // "Restore them": one cycle without the private claims, and the merge is a union.
  const all5 = groupLocalFavorites(held5);
  const restore = cycle({ base: withoutPrivateClaims(baseline, all5) });
  check('restore: the five go back into the private half', restore.plan.reason, 'publish');
  check('...encrypted', restore.plan.encryptPrivate, true);
  check('...all five of them', (restore.plan.privateTags ?? []).filter((t) => t[0] === 'i').length, 5);

  // Not this rule's business: a withdrawal removes this device's entries on
  // purpose, and a list that is not there at all is the create rule's.
  check('a withdrawal is not asked', cycle({ withdraw: true }).plan.reason !== 'private-missing', true);
  check('no event at all is left to the create rule', cycle({ exists: false }).plan.reason !== 'private-missing', true);

  // THE CLAIMS GO, THE ENTRIES STAY, AND THE MARK MAY NOT GO WITH THE CLAIMS.
  // "Not on Nostr" with nothing left to remove recorded an empty baseline over
  // five held private favorites, so nothing marked them as private any more.
  const none = { feeds: [], items: [], privateFeeds: [], privateItems: [] };
  const here = privateStillHere(baseline, none, all5);
  check('claims dropped, entries held: all five are still known as private', here.length, claimed.feeds.length + claimed.items.length);
  const after = { ...none, privateHere: here };
  const pub = cycle({ wire: rewritten, mode: 'public', base: after });
  check('...so a public list asks about the five', [pub.plan.reason, pub.plan.removal, pub.plan.publish],
    ['private-missing', { removed: 5, total: 5 }, false]);
  check('...also when its private half does not open', cycle({ wire: rewritten, mode: 'public', base: after, unreadable: true, content: 'nip44:…' }).plan.reason, 'private-missing');
  check('...also when there is no list yet', cycle({ exists: false, mode: 'public', base: after }).plan.reason, 'private-missing');
  check('...and without the mark they go out as tags', cycle({ wire: rewritten, mode: 'public', base: none }).plan.tags.filter((t) => t[0] === 'i').length > 0, true);
  const back = cycle({ base: after });
  check('...while a private list takes them back, encrypted',
    [back.plan.reason, (back.plan.privateTags ?? []).filter((t) => t[0] === 'i').length], ['publish', 5]);
  check('the mark survives a second record', privateStillHere(after, none, all5), here);
  check('...ends when a half claims the entry again', privateStillHere(after, baseline, all5), []);
  check('...in the public half too', privateStillHere(after, { feeds: claimed.feeds, items: claimed.items }, all5), []);
  check('...and when the entry is unfavorited', privateStillHere(after, none, EMPTY_LOCAL), []);
  check('...but an unknown holding forgets nothing', privateStillHere(after, none, null), here);
  // Another tab cleared the baseline on disk; this tab knew the marks and still holds the entries.
  const seen = [...(baseline.privateFeeds ?? []), ...(baseline.privateItems ?? [])];
  check('a mark that another tab cleared stays while this tab holds the entry', withTabMarks(none, seen, all5).privateHere, here);
  check('...not for what this tab no longer holds', withTabMarks(none, seen, EMPTY_LOCAL), none);
  check('...not for what a half claims now', withTabMarks({ feeds: claimed.feeds, items: claimed.items }, seen, all5).privateHere, undefined);
  check('...and it keeps the marks that are on disk, once', withTabMarks(after, seen, all5).privateHere, after.privateHere);
  check('...a legacy bare item claim ends with the pair',
    privateStillHere({ feeds: [], items: [], privateItems: [itemId(I_A)] }, { feeds: [], items: claimed.items }, all5), []);

  // The user's own answer "Public" covers what this device holds, so nothing is
  // left to ask; an entry unfavorited here keeps its claim, or it would return.
  const chose = withoutPrivateClaims({ ...after, privateFeeds: [showId(F_NEW)] }, all5);
  check('an answer in the dialog drops the mark and the claims of held entries only', chose,
    { feeds: [], items: [], privateFeeds: [showId(F_NEW)], privateItems: [] });
  check('...and then the list goes out', cycle({ wire: rewritten, mode: 'public', base: chose }).plan.reason, 'publish');

  // "Done, there is nothing to take down" is a claim about the relays. A read
  // that missed the list, or one relay with an old version of it, cannot make it:
  // the dialog then recorded "Not on Nostr" over entries still on the relays.
  const gone = (o) => cycle({ withdraw: true, wire: rewritten, mode: 'public', ...o }).plan.reason;
  check('withdraw, the list names none of ours: nothing there', gone({}), 'unchanged');
  check('...on one relay of three: not believed', gone({ answered: 1 }), 'degraded');
  check('...on the only relay there is: believed', gone({ answered: 1, asked: 1 }), 'unchanged');
  check('withdraw, NO list, on a device that saw one: refused', gone({ exists: false, wire: [] }), 'create-held');
  check('...on a device that never saw one: nothing to do', gone({ exists: false, wire: [], saw: false }), 'nothing-to-create');

  // THE LIST MOVED TO THE OTHER HALF on another device, and this one still claims
  // its entries where they were. "Remove my entries" is about the entries.
  const theirs = ['i', showId(F_NEW)];
  const movedWire = [...rewritten, theirs, ...moved.filter((t) => t[0] === 'i').slice(0, -1)];
  const ids = (tags) => (tags ?? []).filter((t) => t[0] === 'i');
  check('(naive) each half against its own claims: "nothing there", over four tags', gone({ wire: movedWire }), 'unchanged');
  const off1 = cycle({ withdraw: true, wire: movedWire, mode: 'public', base: withdrawalClaims(baseline) }).plan;
  check('withdraw, private claims, the list is public now: they come off', [off1.reason, ids(off1.tags)], ['publish', [theirs]]);
  check('...known by the mark alone too', ids(cycle({ withdraw: true, wire: movedWire, mode: 'public', base: withdrawalClaims(after) }).plan.tags), [theirs]);
  const pubClaims = { feeds: claimed.feeds, items: claimed.items };
  const off2 = cycle({ withdraw: true, wire: emptied, privWire: movedWire.filter((t) => t[0] !== VISIBILITY_TAG), content: 'nip44:…', base: withdrawalClaims(pubClaims) }).plan;
  check('...and the other way round', [off2.reason, off2.encryptPrivate, ids(off2.privateTags)], ['publish', true, [theirs]]);
  check('...and it claims nothing afterwards', off2.baseline, none);
  check('...a list that names none of them is still "nothing there"', gone({ base: withdrawalClaims(baseline) }), 'unchanged');

  // A public cycle nobody pressed for: what is known as private stays out of
  // the public half, whether the encrypted half names it, opened, or neither.
  const count = (l) => l.groups.reduce((n, g) => n + g.itemGuids.length + (g.favorited === false ? 0 : 1), 0) + l.loose.length;
  const split = (base, tags = [], entries = held5) => {
    const s = splitKnownPrivate(groupLocalFavorites(entries), base, tags);
    return [count(s.open), count(s.hidden)];
  };
  check('split: all five are known as private', split(baseline), [0, 5]);
  check('...by the mark alone too', split(after), [0, 5]);
  check('...a new favorite is not', split(baseline, [], [...held5, { id: showId(F_NEW) }]), [1, 5]);
  check('...nor one that the public half names already', split(baseline, [['i', itemId(I_A)], ['i', showId(F_MUSIC)]]), [2, 3]);
  check('...by the pair, when the tag names its show', split(baseline, [['i', showId(F_POD), itemId(I_A)]]), [1, 4]);
  check('...so the same item guid under another show does not name it', split(baseline, [['i', showId(F_MUSIC2), itemId(I_A)]]), [0, 5]);
  check('...nor in the older form, beneath another show', split(baseline, [['i', showId(F_NEW)], ['i', itemId(I_A)]]), [0, 5]);
  check('...and the question counts it the same way', missingPrivateEntries({ readTags: [['i', showId(F_MUSIC2), itemId(I_A)]], readPrivateTags: [],
    privateUnreadable: false, previousBaseline: baseline, held: all5, mode: 'public' }), 5);
  check('...and nothing is, with no private claim', split(none), [5, 0]);
  const mixed = splitKnownPrivate(groupLocalFavorites([...held5, { id: showId(F_POD) }]), baseline, [['i', showId(F_POD)]]).open;
  check('...a public show keeps its group, without the private episodes', mixed.groups.map((g) => [g.feedGuid, g.favorited, g.itemGuids.length]), [[F_POD, true, 0]]);

  // What ANOTHER writer keeps private: no baseline of this device names it, only the half does.
  {
    const theirs5 = (half, base = none, tags = [], entries = held5) => {
      const s = splitTheirs(groupLocalFavorites(entries), half && parseFavoritesList(half), base, tags);
      return [count(s.ours), count(s.theirs)];
    };
    const all = moved.filter((t) => t[0] === 'i');
    check('(naive) the baseline alone: all five would go out as new', split(none), [5, 0]);
    check('theirs: all five are in the half, and this device claims none', theirs5(all), [0, 5]);
    check('...one that the half does not name is ours', theirs5(all, none, [], [...held5, { id: showId(F_NEW) }]), [1, 5]);
    check('...one that the public half names already is no secret', theirs5(all, none, [['i', showId(F_MUSIC)]]), [1, 4]);
    check('...one that this device claims as private is not theirs: `splitKnownPrivate` has it', theirs5(all, baseline), [5, 0]);
    check('...the half did not open, or is empty: this rule says nothing', [theirs5(null), theirs5([])], [[5, 0], [5, 0]]);
    check('...the same item guid under another show is another entry', theirs5([['i', showId(F_NEW), itemId(I_A)]], none, [], [{ id: itemId(I_A), feedRef: F_POD }]), [1, 0]);
    check('...an artist that the other app wrote as `podcast:publisher:guid:`', theirs5([['i', `podcast:publisher:guid:${F_NEW}`]], none, [], [{ id: showId(F_NEW), medium: 'publisher' }]), [0, 1]);
    check('...a show whose guid it wrote in capitals', theirs5([['i', showId(F_NEW.toUpperCase())]], none, [], [{ id: showId(F_NEW) }]), [0, 1]);
    check('...a show whose guid is no UUID, spelled the same with a capital', theirs5([['i', showId('Not-A-Uuid')]], none, [], [{ id: showId('Not-A-Uuid') }]), [0, 1]);
    check('...an episode under a show guid in capitals', theirs5([['i', showId(F_POD.toUpperCase()), itemId(I_A)]], none, [], [{ id: itemId(I_A), feedRef: F_POD }]), [0, 1]);
    check('...but an item guid keeps its case: that is another episode', theirs5([['i', showId(F_POD), itemId(I_A.toUpperCase())]], none, [], [{ id: itemId(I_A), feedRef: F_POD }]), [1, 0]);
    // Two cycles: what the first one marked must not go out in the second.
    const added = (entries, half, tags) => newlyPublic(tagsFromList(mergeFavoritesList({ read: parseFavoritesList(tags),
      local: splitTheirs(groupLocalFavorites(entries), half && parseFavoritesList(half), none, tags).ours, baseline: none })), tags);
    const seen = [['i', showId(F_MUSIC2)]];
    check('a public cycle adds the new one and none of theirs', added([...held5, { id: showId(F_NEW) }], all, seen), [showId(F_NEW)]);
    check('...the next one, with that on the list, adds nothing', added([...held5, { id: showId(F_NEW) }], all, [...seen, ['i', showId(F_NEW)]]), []);
    check('new in public: each entry the list does not name', newlyPublic(all, []).length, 5);
    check('...less the ones that the user answered for', newlyPublic(all, [], newlyPublic(all, []).slice(1)).length, 1);
    check('...none when the list names them all', newlyPublic(all, all), []);
  }

  // The last look at the tags themselves, whatever rule let them through.
  const fiveTags = moved.filter((t) => t[0] === 'i');
  const known5 = [...claimed.feeds, ...claimed.items];
  const loud = (o) => unansweredPublic({ tags: fiveTags, readTags: [], known: known5, covered: [], ...o });
  check('last check: five known as private, in the tags with no answer', loud(), 5);
  check('...none is known as private', loud({ known: [] }), 0);
  check('...the relay names one already', loud({ readTags: [fiveTags[0]] }), 4);
  check('...the answer names four', loud({ covered: known5.slice(1) }), 1);
  check('...the answer names all', loud({ covered: known5 }), 0);
  check('...an episode in the older form, beneath its show', unansweredPublic({ tags: [['i', showId(F_POD)], ['i', itemId(I_A)]],
    readTags: [['i', showId(F_POD)]], known: [`${showId(F_POD)}|${itemId(I_A)}`], covered: [] }), 1);
  check('...the same item guid under another show is another entry', unansweredPublic({ tags: [['i', showId(F_NEW), itemId(I_A)]],
    readTags: [], known: [`${showId(F_POD)}|${itemId(I_A)}`], covered: [] }), 0);

  // The count of "check private favorites", which is what the move may publish.
  const halves = (pub, priv, holds) => {
    const a = auditHalves(parseFavoritesList(pub), parseFavoritesList(priv), holds);
    return [a.publicCount, a.inBoth, a.privateOnly, a.privateClaims];
  };
  const pairTag = (feed) => ['i', showId(feed), itemId(I_A)];
  const pairClaim = (feed) => itemClaim(itemId(I_A), feed);
  check('audit: an episode in both halves', halves([pairTag(F_POD)], [pairTag(F_POD)]), [1, 1, 0, [pairClaim(F_POD)]]);
  check('...the same item guid under another show is private only', halves([pairTag(F_POD)], [pairTag(F_NEW)]), [1, 0, 1, [pairClaim(F_NEW)]]);
  check('...a public one that names no show matches', halves([['i', itemId(I_A)]], [pairTag(F_POD)]), [1, 1, 0, [pairClaim(F_POD)]]);
  const older = [['i', showId(F_POD)], ['i', itemId(I_A)]];
  check('...the older form: the show is only the parent', halves([], older), [0, 0, 1, [pairClaim(F_POD)]]);
  check('...and a favorite when this device holds it as one', halves([], older, (f) => f === F_POD), [0, 0, 2, [showId(F_POD), pairClaim(F_POD)]]);
  check('...which the public half can name already', halves([['i', showId(F_POD)]], older, (f) => f === F_POD), [1, 1, 1, [showId(F_POD), pairClaim(F_POD)]]);

  // A row held with no show (`loose`): the claim, or the tag, can name one.
  const noShow = [{ id: itemId(I_A) }];
  const byPair = { ...none, privateItems: claimed.items.filter((c) => c.endsWith(itemId(I_A))) };
  check('split: a held episode with no known show matches the pair claim', split(byPair, [], noShow), [0, 1]);
  check('...and the question counts it', missingPrivateEntries({ readTags: rewritten, readPrivateTags: [], privateUnreadable: false,
    previousBaseline: byPair, held: groupLocalFavorites(noShow), mode: 'public' }), 1);
  check('...but not another episode', split(byPair, [], [{ id: itemId('another') }]), [1, 0]);

  // Favorited while the account is set to Private: known as private from the
  // press on, whether or not a publish of it ever landed.
  check('held in Private mode: all five are known as private', split(withHeldPrivate(none, all5)), [0, 5]);
  check('...what the public half claims is not', withHeldPrivate({ ...none, feeds: claimed.feeds, items: claimed.items }, all5).privateHere, []);
  check('...what the encrypted half claims needs no mark', withHeldPrivate(baseline, all5).privateHere, []);
  const child = { groups: [{ feedGuid: F_POD, itemGuids: [I_A], favorited: false }], loose: [] };
  check('...and a show that is only a parent gets none', withHeldPrivate(none, child).privateHere.length, 1);

  // REPLACE: a copy of a private favorite on another host is private too.
  const swap = [{ from: { id: showId(F_MUSIC) }, to: { id: showId(F_NEW) } }];
  check('replaced: the mark follows a private show', withReplacedPrivate(baseline, swap).privateHere, [showId(F_NEW)]);
  check('...and an episode, by its new show', withReplacedPrivate(byPair,
    [{ from: { id: itemId(I_A), feedRef: byPair.privateItems[0].split('|')[0] }, to: { id: itemId('n1'), feedRef: F_NEW } }]).privateHere, [`${showId(F_NEW)}|${itemId('n1')}`]);
  check('...a public one gets no mark', withReplacedPrivate({ ...none, feeds: claimed.feeds }, swap).privateHere ?? [], []);
  check('...nor one that both halves name', withReplacedPrivate({ ...baseline, feeds: claimed.feeds }, swap).privateHere ?? [], []);

  // A load painted the encrypted half, and the publish after it was denied.
  const half = parseFavoritesList(moved.filter((t) => t[0] === 'i'));
  const painted = withPaintedPrivate(none, half, all5);
  check('painted from the encrypted half: known as private', split(painted), [0, 5]);
  check('...and only what this device holds', withPaintedPrivate(none, half, groupLocalFavorites(one)), { ...none, privateFeeds: [showId(F_MUSIC)] });
  check('...and no claim it had is dropped', withPaintedPrivate({ ...none, privateFeeds: [showId(F_NEW)] }, half, all5).privateFeeds.includes(showId(F_NEW)), true);

  // The last public favorite is taken off, and the half with the rest did not
  // open. The device still holds that rest, so this is not an empty store.
  const lastPublic = (hidden) => planFavoritesPublish({
    merged: mergeFavoritesList({ read: parseFavoritesList([...rewritten, ['i', showId(F_NEW)]]), local: EMPTY_LOCAL, baseline: { feeds: [showId(F_NEW)], items: [] } }),
    readTags: [...rewritten, ['i', showId(F_NEW)]], exists: true, trustworthy: true, local: EMPTY_LOCAL, mode: 'public',
    privateMerged: null, readPrivateTags: [], readContent: 'nip44:…', privateUnreadable: true, privateLocal: hidden,
    held: hidden, emptyIsIntentional: false, previousBaseline: { ...baseline, feeds: [showId(F_NEW)] }, sawList: true,
  });
  const off = lastPublic(all5);
  check('the last public one off, the rest in an unopened half: it goes out', [off.reason, off.content], ['publish', 'nip44:…']);
  check('...but not from a store that holds nothing', lastPublic(EMPTY_LOCAL).reason, 'wholesale-delete');

  // An item guid may hold the separator of a pair claim.
  const odd = { groups: [], loose: [{ tag: ['i', itemId('a|b')] }] };
  check('a "|" in an item guid does not lose the mark',
    privateStillHere({ feeds: [], items: [], privateItems: [itemId('a|b')] }, none, odd), [itemId('a|b')]);

  // One count, one question: "remove them here" for the private entries does
  // not also approve a removal of public ones in the same pass.
  const pubFour = [F_POD, '11111111-7d4b-5f09-a1e2-6b7c8d9e0f12', '22222222-7d4b-5f09-a1e2-6b7c8d9e0f12', '33333333-7d4b-5f09-a1e2-6b7c8d9e0f12'].map(showId);
  check('...one count does not answer two questions',
    cycle({ held: [...held5, { id: showId(F_NEW) }], wire: [...emptied, ...pubFour.map((id) => ['i', id])],
      base: { ...baseline, feeds: pubFour }, confirm: 5 }).plan.reason, 'mass-removal');

  check('a held question is not retried by a timer', favoritesReadRetryable('private-missing'), false);
}

// ---------------------------------------------------------------------------
section('The size line — 40,960 bytes, measured with the real NIP-44');
// ---------------------------------------------------------------------------
{
  // PRIVATE_PLAINTEXT_WARN is not a round number someone liked. It is the last
  // plaintext NIP-44 pads to 40,960; one byte more pads to 49,152. Measured here
  // with nostr-tools' own nip44 v2 and the NIP-46 request builder the bunker
  // adapter measures with, so a change to either moves this check, not a user.
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const key = nip44.v2.utils.getConversationKey(sk, pk);
  const atSize = (n) => {
    // A tag array of exactly n bytes: the shape `encodePrivateFavorites` writes.
    const head = JSON.stringify([['i', showId(F_MUSIC), '']]);
    const pad = 'x'.repeat(n - head.length);
    const text = JSON.stringify([['i', showId(F_MUSIC), pad]]);
    if (plaintextBytes(text) !== n) throw new Error(`fixture is ${plaintextBytes(text)} bytes, wanted ${n}`);
    return text;
  };
  const templateFor = (n) => ({
    kind: 10333, created_at: 1_766_000_000,
    tags: [['alt', LIST_ALT], [VISIBILITY_TAG, 'private']],
    content: nip44.v2.encrypt(atSize(n), key),
  });
  const signBytes = (t) => nip46RequestBytes('sign_event', [JSON.stringify(t)]);
  const eventBytes = (t) => new TextEncoder().encode(JSON.stringify(finalizeEvent(t, sk))).length;

  const at = templateFor(PRIVATE_PLAINTEXT_WARN);
  const over = templateFor(PRIVATE_PLAINTEXT_WARN + 1);
  check('at the line, a bunker can be asked to sign it', signBytes(at) <= NIP46_MAX_REQUEST_BYTES, true);
  check('one byte past it, the signing request cannot be sent', signBytes(over) > NIP46_MAX_REQUEST_BYTES, true);
  check('at the line, the event fits a 65,536-byte relay', eventBytes(at) <= 65_536, true);
  check('one byte past it, it does not', eventBytes(over) > 65_536, true);

  // The planner holds that line for a remote signer, and only for one.
  // Grown one favorite at a time until it is past the line: about 45 KB.
  const many = [];
  let local = EMPTY_LOCAL;
  let merged = EMPTY_PARSED;
  let bytes = 0;
  while (bytes <= PRIVATE_PLAINTEXT_WARN + 4_000) {
    many.push({ id: itemId(`${I_A}-${many.length}`), feedRef: F_MUSIC });
    local = groupLocalFavorites(many);
    merged = mergeFavoritesList({ read: EMPTY_PARSED, local, baseline: EMPTY_BASELINE });
    bytes = plaintextBytes(encodePrivateFavorites(tagsFromList(merged)));
  }
  check('the fixture sits between the two limits',
    bytes > PRIVATE_PLAINTEXT_WARN && bytes <= PRIVATE_PLAINTEXT_MAX, true);
  const plan = (privateMax) => planFavoritesPublish({
    merged: EMPTY_PARSED, readTags: [], exists: true, trustworthy: true, local: EMPTY_LOCAL, mode: 'private',
    privateMerged: merged, readPrivateTags: [], readContent: '', privateLocal: local, privateMax,
  });
  check('a remote signer is refused before any prompt', plan(PRIVATE_PLAINTEXT_WARN).reason, 'private-too-large');
  check('(must still work) any other signer publishes it', plan(undefined).reason, 'publish');
}

// ---------------------------------------------------------------------------
section('created_at — a write is newer than the list it read (review finding 1)');
// ---------------------------------------------------------------------------
{
  check('no list read: now', nextCreatedAt(1_000, 0), 1_000);
  check('a list read from the past: now', nextCreatedAt(1_000, 900), 1_000);
  check('a list read from AHEAD of this clock: one second after it', nextCreatedAt(1_000, 1_060), 1_061);
  check('an equal time still moves forward', nextCreatedAt(1_000, 1_000), 1_001);
  check('fractions of a second are floored', nextCreatedAt(1_000.9, 0), 1_000);
}

// ---------------------------------------------------------------------------
section('An older copy on a relay — may the newest list go over it?');
// ---------------------------------------------------------------------------
{
  // Reed Bender's two cases on OnlyBoosts (2026-12-25), and the rule they gave the spec:
  // an older copy can be the last good list, so each one is compared with the newest on
  // the read that would overwrite it. One in doubt, and no relay gets anything.
  const n = (count, from = 0) => Array.from({ length: count },
    (_, i) => ['i', `podcast:guid:${String(from + i).padStart(8, '0')}-0000-4000-8000-000000000000`]);
  const pub = (tags) => ({ tags, privateTags: [] });
  const priv = (privateTags) => ({ tags: [], privateTags });
  const may = mayReplaceCopies;

  check('an entry added: yes', may(pub(n(6)), [pub(n(5))]), true);
  check('an ordinary removal: yes', may(pub(n(8)), [pub(n(10))]), true);
  check('every relay has the newest: yes, and `resend` finds nobody to send to', may(pub(n(5)), [pub(n(5))]), true);
  check('Reed 1, 20 entries and a newer wipe to 1: no', may(pub(n(1)), [pub(n(20))]), false);
  check('Reed 2, 81 then 2 then 3: no, the 2 included', may(pub(n(3)), [pub(n(81)), pub(n(2))]), false);
  check('...and the same three, all private', may(priv(n(3)), [priv(n(81)), priv(n(2))]), false);
  check('a list emptied, below the size of a "big removal": no', may(pub([]), [pub(n(2))]), false);
  check('a small list with nothing of the copy left: no', may(pub(n(2, 50)), [pub(n(2))]), false);
  check('more than half gone: no', may(pub(n(4)), [pub(n(10))]), false);
  // The two halves are counted together, and each alone.
  check('all of the private half gone, on a long public list: no',
    may(pub(n(100)), [{ tags: n(100), privateTags: n(2, 200) }]), false);
  check('most of the private half gone, on a long public list: no',
    may({ tags: n(100), privateTags: n(1, 200) }, [{ tags: n(100), privateTags: n(6, 200) }]), false);
  check('2 of 3 gone from each half, too few to count in one alone: no',
    may({ tags: n(1), privateTags: n(1, 200) }, [{ tags: n(3), privateTags: n(3, 200) }]), false);
  check('a move between the halves takes nothing away: yes',
    [may(priv(n(9)), [pub(n(9))]), may(pub(n(9)), [priv(n(9))])], [true, true]);
  check('the newest has an encrypted half that did not open: no',
    may({ tags: n(6), privateTags: null }, [pub(n(5))]), false);
  check('an older copy has one: no, also for the copies beside it',
    may(pub(n(6)), [pub(n(5)), { tags: n(5), privateTags: null }]), false);
}

// ---------------------------------------------------------------------------
console.log('\nfavorites-list.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  // The arrangement this whole script depends on: it imports the REAL module,
  // so the module must keep resolving under `node --experimental-strip-types`.
  // See scripts/import-free.mjs for why a type-only relative import counts.
  const problems = importFreeProblems('lib/nostr/favorites-list.ts');
  if (problems.length) { explainImportFree('lib/nostr/favorites-list.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/nostr/favorites-list.ts has no imports that plain Node cannot resolve');
}

if (failures) {
  console.error(`\n${failures} favorites check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll favorites checks passed.');
