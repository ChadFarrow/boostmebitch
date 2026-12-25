// Pins the decision that says whether an EMPTY relay read means "nobody has it"
// or "nothing answered".
//
// Usage:
//   npm run check:readtrust
//
// Run it after ANY edit to lib/nostr/read-trust.ts or the relay accounting in
// lib/nostr/event-queries.ts.
//
// Why this earns a check script: every guard in this app that refuses to write
// over data it couldn't read is downstream of this one boolean. Publish a
// favorites list, a kind:3 follow list or a kind:0 profile on top of a read that
// silently failed and you don't degrade anything — you DELETE it, on someone
// else's device, with no error and no undo. The failure has no symptom on the
// machine that caused it.
//
// And it is a boolean that looks right while being wrong. The obvious
// implementation — trust the relay library's aggregate EOSE — folds two
// non-answers into "the query completed", both measured in a shipping app:
//
//   - A SYNTHESIZED EOSE. nostr-tools fakes one on a timer (baseEoseTimeout,
//     4400 ms) when a relay never sends one, so with a longer query window a
//     relay that accepted the socket and then went silent is indistinguishable
//     from one that answered "I have none".
//   - A FAILED CONNECTION counted as an answer, so with nothing reachable the
//     aggregate fires immediately and vacuously — 19 ms with no network at all.
//     Being offline reads as a cleared library.
//
// The must-still-work half is the over-blocking direction, and it is a real
// regression too: requiring every LISTED relay to answer means one permanently
// dead entry in a default list leaves every read degraded forever, and dead
// entries in default relay lists are common and long-lived precisely because
// nothing surfaces them. So "a dead relay must not degrade the read" is pinned
// as hard as "offline must".
//
// What this CANNOT pin is the wiring — that `reached` actually increments when
// a socket opens. That needs a scripted local relay that hangs, refuses, and
// serves someone else's event; a correct relay will not do any of those on
// request, so it can't be reproduced against the real network. This covers the
// arithmetic and the predicate, which is the half that is pure. The wiring is
// `npm run e2e:readtrust` (scripts/e2e-read-trust.mjs), written 2026-11-26 when
// it turned out to be wrong: a relay that connected and stayed silent was
// dropped from `reached` by our own close at the deadline.
//
// `--experimental-strip-types` lets this .mjs import the real .ts module. That
// is the whole point: a reimplemented copy stays green while the shipping rule
// drifts. read-trust.ts is importable by plain Node because it has NO imports
// at all — keep it that way.

import {
  backupOverwriteVerdict,
  SYNTHETIC_EOSE_MARGIN_MS,
  acceptsEvent,
  readIsTrustworthy,
  resend,
  supersedes,
  syntheticEoseTimeoutFor,
} from '../lib/nostr/read-trust.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

// The two windows this app actually uses (lib/nostr/pool.ts) and the
// nostr-tools default the margin exists to clear.
const QUERY_MAX_WAIT_MS = 4000;
const FEED_QUERY_MAX_WAIT_MS = 8000;
const NOSTR_TOOLS_BASE_EOSE_TIMEOUT = 4400;

let failures = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const trust = (eventInHand, reached, answered) =>
  readIsTrustworthy({ eventInHand, reached, answered });

console.log('the same event back to a relay with an older copy (`resend`)');
{
  const ev = (id, created_at) => ({ id, created_at, sig: `sig-${id}` });
  const old = ev('0', 100);
  const best = ev('c', 500);
  const tie = ev('d', 500); // the same second, a higher id: the older copy (NIP-01)
  const rows = (cleared) => [
    { relay: 'old', event: old, cleared },
    { relay: 'current', event: best, cleared },
    { relay: 'tie', event: tie, cleared },
  ];
  const out = resend(rows(true));
  check('the read event itself, not a rebuilt one', out.event === best, true);
  check('only to the relays that hold another copy', out.relays, ['old', 'tie']);
  check('the order of arrival decides nothing', resend(rows(true).reverse()).relays, ['tie', 'old']);
  check('a copy that no check cleared gets nothing', resend(rows(false)).relays, []);
  check('no answer from the check is not a yes', resend(rows(undefined)).relays, []);
  check('no copy: nothing to send', resend([]), { event: null, relays: [] });
}

console.log('the empty read — is nothing an answer?');
{
  // THE bug. A failed connection ticks nostr-tools' aggregate, so with no
  // network it fired in 19ms and the app treated an empty list as real.
  check('offline — nothing reached — is NOT trustworthy', trust(false, 0, 0), false);

  // The must-still-work side of the same coin.
  check('every reached relay answered — trustworthy', trust(false, 5, 5), true);
  check('one reached relay answered — trustworthy', trust(false, 1, 1), true);

  // A relay that connected and then hung stays in the denominator: a genuine
  // unknown, and the read is degraded rather than silently short.
  check('one of five stayed silent — NOT trustworthy', trust(false, 5, 4), false);
  check('none of five answered — NOT trustworthy', trust(false, 5, 0), false);

  // An event in hand is its own proof the query worked, whatever else did.
  check('an event arrived, nothing else answered — trustworthy', trust(true, 5, 0), true);
  check('an event arrived with nothing reached — trustworthy', trust(true, 0, 0), true);
}

console.log('\nthe dead relay in the defaults — over-blocking is a regression too');
{
  // Never-connected relays are excluded from `reached` by the caller, so a
  // permanently dead default shows up here as a smaller denominator, NOT as an
  // unanswered one. Pinning this is what stops someone "tightening" the rule to
  // count listed relays and leaving every read degraded forever.
  check('4 of 5 listed connected and all answered — trustworthy', trust(false, 4, 4), true);
  check('1 of 5 listed connected and answered — trustworthy', trust(false, 1, 1), true);

  // Defensive: a miscount must fail OPEN on the arithmetic rather than wedge
  // the session at degraded, which is why the rule is >= and not ===.
  check('a double-counted answer does not wedge the read', trust(false, 2, 3), true);
}

console.log('\nthe synthetic EOSE — a timeout wearing an answer costume');
{
  // The margin's entire job: the library's fake EOSE must never fire INSIDE the
  // window we are counting in, for either window the app uses.
  check(
    'the 4s window clears nostr-tools 4400ms default',
    syntheticEoseTimeoutFor(QUERY_MAX_WAIT_MS) > NOSTR_TOOLS_BASE_EOSE_TIMEOUT,
    true,
  );
  check(
    'the 4s window outlives its own deadline',
    syntheticEoseTimeoutFor(QUERY_MAX_WAIT_MS) > QUERY_MAX_WAIT_MS,
    true,
  );
  // This is the one that was actually broken: 8000 > 4400, so every connected
  // relay on the feed path got a synthesized EOSE well inside the window and
  // `allEosed` reported "everyone answered" for relays that said nothing.
  check(
    'the 8s window outlives its own deadline',
    syntheticEoseTimeoutFor(FEED_QUERY_MAX_WAIT_MS) > FEED_QUERY_MAX_WAIT_MS,
    true,
  );

  // Kept SMALL deliberately: Subscription.close() does not clear the timer, so
  // it outlives the subscription. A big margin leaves it pending for longer.
  check('the margin stays under a second', SYNTHETIC_EOSE_MARGIN_MS <= 1000, true);
  check('the margin is not zero', SYNTHETIC_EOSE_MARGIN_MS > 0, true);
}

console.log('\nintake — reject at the door, never on the winner');
{
  const mine = { pubkey: 'aa11', kind: 30078, tags: [['d', 'podcast:favorites'], ['i', 'x']] };
  const theirs = { pubkey: 'bb22', kind: 30078, tags: [['d', 'podcast:favorites']] };
  const wrongList = { pubkey: 'aa11', kind: 30078, tags: [['d', 'podcast:favorites:items']] };
  const wrongKind = { pubkey: 'aa11', kind: 30003, tags: [['d', 'podcast:favorites']] };
  const expect = { pubkey: 'aa11', kinds: [30078], dTag: 'podcast:favorites' };

  check('my own event at the asked-for address', acceptsEvent(expect, mine), true);
  // Whatever lands is merged over and republished under the user's key, so a
  // foreign event is not merely wrong, it gets laundered into their favorites.
  check('another pubkey is rejected', acceptsEvent(expect, theirs), false);
  // The spec permits batching both d tags into one subscription, at which point
  // matchFilters accepts both and only this predicate can route them.
  check('the other list at the same kind is rejected', acceptsEvent(expect, wrongList), false);
  check('the legacy kind is rejected', acceptsEvent(expect, wrongKind), false);

  // An absent `d` must not read as a match for a named one.
  check(
    'an event with no d tag is rejected when one was asked for',
    acceptsEvent(expect, { pubkey: 'aa11', kind: 30078, tags: [] }),
    false,
  );
  check(
    'dTag: "" matches an event with no d tag',
    acceptsEvent({ dTag: '' }, { pubkey: 'aa11', kind: 10002, tags: [['r', 'wss://x']] }),
    true,
  );

  // An empty expectation accepts anything — callers pin only what they care
  // about, and `expect` is optional at the call site.
  check('an empty expectation accepts anything', acceptsEvent({}, theirs), true);
  check('a pubkey-only expectation ignores kind', acceptsEvent({ pubkey: 'aa11' }, wrongKind), true);
}

// ---------------------------------------------------------------------------
console.log('\nsupersedes — which copy of a replaceable event is THE event (NIP-01)');
// ---------------------------------------------------------------------------
{
  const ev = (created_at, id) => ({ created_at, id });
  check('anything beats no event', supersedes(ev(1, 'ff'), null), true);
  check('a newer created_at wins, whatever its id', supersedes(ev(2, 'ff'), ev(1, '00')), true);
  check('an older created_at loses, whatever its id', supersedes(ev(1, '00'), ev(2, 'ff')), false);
  // The half that was missing: the time alone kept whichever copy of a tie
  // arrived first, so two devices could disagree about which list is current.
  check('a tie: the LOWER id wins', supersedes(ev(5, '0a'), ev(5, '0b')), true);
  check('a tie: the higher id loses', supersedes(ev(5, '0b'), ev(5, '0a')), false);
  check('the same event does not replace itself', supersedes(ev(5, '0a'), ev(5, '0a')), false);
  // Arrival order must not matter: fold the same copies both ways.
  const copies = [ev(5, '0c'), ev(5, '0a'), ev(4, '00'), ev(5, '0b')];
  const fold = (list) => list.reduce((best, e) => (supersedes(e, best) ? e : best), null);
  check('the winner does not depend on arrival order',
    [fold(copies).id, fold([...copies].reverse()).id], ['0a', '0a']);
}

// ---------------------------------------------------------------------------
console.log('\nbackupOverwriteVerdict — may a Spark seed be published over the backup unasked?');
// ---------------------------------------------------------------------------
{
  // naive() is what the wallet panel did: `.catch(() => null)`, then "a null is
  // no backup". It warns only when a mnemonic was read.
  const naive = (read) => (read && read.mnemonic ? 'warn-present' : 'safe');
  const W = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
  const V = [
    ['the read threw (decrypt failed or timed out): unknown', [null], 'warn-unknown', false],
    ['empty and NOT trustworthy (relays stayed silent): unknown', [{ mnemonic: null, trustworthy: false }], 'warn-unknown', false],
    ['empty and trustworthy: nobody has a backup', [{ mnemonic: null, trustworthy: true }], 'safe', true],
    ['a different backup is present', [{ mnemonic: W, trustworthy: true }, 'zoo zoo zoo'], 'warn-present', true],
    ['a backup is present and no incoming seed is named', [{ mnemonic: W, trustworthy: true }], 'warn-present', true],
    ['the same seed, with other whitespace, overwrites itself', [{ mnemonic: W, trustworthy: true }, '  ' + W.replace(/ /g, '  ') + '\n'], 'safe', false],
  ];
  for (const [label, args, want, naiveAgrees] of V) {
    check(label, backupOverwriteVerdict(...args), want);
    const n = naive(args[0]);
    if (naiveAgrees ? n !== want : n === want) {
      failures += 1;
      console.log(`  FAIL naive() ${naiveAgrees ? 'disagrees' : 'agrees'} on "${label}" — ${naiveAgrees ? 'must-still-work is mislabelled' : 'this vector proves nothing'}`);
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\nread-trust.ts stays loadable under plain Node');
// ---------------------------------------------------------------------------
{
  // The arrangement this whole script depends on: it imports the REAL module,
  // so the module must keep resolving under `node --experimental-strip-types`.
  // See scripts/import-free.mjs for why a type-only relative import counts.
  const problems = importFreeProblems('lib/nostr/read-trust.ts');
  if (problems.length) { explainImportFree('lib/nostr/read-trust.ts', problems); failures += problems.length; }
  else console.log('  ok    lib/nostr/read-trust.ts has no imports that plain Node cannot resolve');
}

if (failures) {
  console.error(`\n${failures} read-trust check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll read-trust checks passed.');
