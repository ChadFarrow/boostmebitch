// Run the PC20-Nostr favorites conformance suite against this app's merge.
//
//   npm run check:conformance
//
// The suite lives in the spec's repo, not here, on purpose: a copy would drift
// from the document the same way a reimplemented check drifts from shipping
// code. It is found at `../PC20-Nostr` beside this checkout, or wherever
// `PC20_NOSTR_DIR` points. The adapter it drives is
// `scripts/conformance-adapter.mjs`.
//
// FOUR VECTORS ARE RED ON PURPOSE, AND EACH FOR A DIFFERENT REASON.
//
// The spec moved an item's feed guid onto the item's own `i` tag (PC20-Nostr#34)
// and prescribed a band order for each `medium` run. This app ships stages 2 and
// 4 of `pc20-favorites-feed-guid-migration.md`: it reads and writes the
// three-element form, rewrites a legacy item once, claims the (feed, item) pair,
// and bands each run.
//
// It also ships what PC20-Nostr#38 and #40 added on 2026-09-08 — a move between
// halves is a merge and not a copy (29), an emptied half encodes to nothing
// (30), and a carried claim retires with the entry it names (31) — and #47's
// answer to the one question emptiness used to refuse: an empty, untagged list
// is PUBLIC (16). Those four are GREEN and are not on the list below; a red one
// is a regression, not a known divergence.
//
// 16 IS THE ONE THAT CHANGED THIS APP'S BEHAVIOUR RATHER THAN ITS CODE PATHS.
// `seedModeFromWire` used to refuse a wire with nothing on it, on the reasoning
// that emptiness cannot tell a new account from one somebody emptied — so a
// brand-new account's first ♡ raised the privacy dialog. The spec answered it:
// nobody has chosen anything and nothing can be disclosed. It publishes into the
// tags and states no mode, and the function's third argument is what keeps that
// answer off a `content` this writer cannot account for. Every ambiguous wire
// still asks.
//
// MEASURED AGAINST PC20-Nostr@0cf1822, the head of PC20-Nostr#59 (2026-12-25). It
// adds vectors 33 to 35, so a checkout without that PR runs 32: 29 green, and 25,
// 26 and 27 red. First measured at de7a5ce (2026-09-08, 31 vectors). Nothing here pins a spec
// revision — the suite is found by directory — so this count is a claim about a
// moving target. A different score against a different SHA is the spec moving,
// which is a PR there and then a commit here; a different score against THIS
// one is a regression.
//
// 31 of 35 pass. Vector 32 (legacy is exactly two elements, PC20-Nostr#56) is
// green: this app reads a longer `podcast:item:guid:` tag as an item of the feed
// it names, or carries it, and never files it under the album above. So are 33 (the
// newest copy is the list) and 35 (an older copy on a relay gets the newest event):
// the adapter hands them `supersedes`, `nextCreatedAt` and `resend`. 35 has the
// caller say which copies its own check cleared; that check is `mayReplaceCopies`,
// pinned by `check:favsync`, and only alpha sends. The four that do not pass:
//
//   25  Its LAST assertion only. The pair claim itself works — the merge removes
//       exactly the claimed copy and keeps the one under the other feed, pinned
//       in `check:favsync`. The refusal comes from this app's wholesale-delete
//       guard: the fixture holds NOTHING locally while its baseline claims an
//       entry, which is byte-for-byte what an unhydrated store looks like, and
//       publishing on that shape cost a live account 213 groups and 232 items on
//       2026-08-21. The guard is deliberately stricter than the suite.
//
//   26  STAGE 3, which is not shipped. A placement feed entry already on the
//       wire is carried rather than retracted. This app stops writing NEW ones —
//       an item names its own feed — but taking down one it wrote earlier is the
//       change that breaks a reader still on stage 0 hardest, and the spec says
//       to hold it back longest.
//
//   27  Its carry half and its migration half both pass. It fails on TWO
//       assertions — that a writer may not claim an entry it carries — which
//       this app's model reads differently: it paints the shared list into ONE
//       library and lets the user unfavorite any of it, so it has to claim what
//       it renders. Rule 2 allows exactly that ("you may claim an entry you have
//       adopted and will keep asserting; you may never claim one you are merely
//       carrying"), and its test is whether we will still be HOLDING them next
//       cycle rather than where the ids came from — which this app passes, since
//       the adapter's `holds` names every entry the baseline claims.
//       `conformance/adapter.d.ts` documents this app by name as that model and
//       says an adopted entry is "claimed in the baseline", so the contract file
//       and the vector disagree with each other. Filed as PC20-Nostr#44, still
//       OPEN as of 2026-09-08, with three resolutions proposed and none picked.
//       A question for the spec repo, not a defect here.
//
//       An earlier revision of this note also said vector 14 asserted the
//       opposite direction. It does not: in that fixture the entry is already
//       held AND already claimed going in, so nothing there is a carried entry
//       being claimed for the first time. Checked before opening the issue, and
//       left out of it.
//
//   34  Letter case. The spec compares a feed guid and a `medium` without it. This
//       app compares both as written, all the way: the merge, the claims, the rows
//       of the store and the look-up of a ♡ are keyed by the guid as it came. The
//       vector stops at its second assertion, a removal that the baseline claims in
//       capitals. No entry is lost by it: one feed in two spellings is two
//       favorites, and a removal can miss the other one. An item guid is compared
//       byte for byte, as the spec says. The fix goes through all four places
//       together, so it is a change of its own.
//
// So 31 pass / 4 fail is this branch's expected result. A NEW red is a
// regression; these four are not.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The revision the counts above were measured against, and how many vectors it
// has. A checkout older than this runs a DIFFERENT suite: on 2026-09-18 a
// sibling checkout still on a merged-and-deleted branch ran 28 vectors, one of
// them the pre-#47 version of 16, and reported 24/4 — which reads exactly like
// a regression here and was nothing of the kind.
//
// The commit is the one on main that #59 is built on: a squash merge gives #59 a new
// commit, and its own head would then be on no branch.
const MEASURED_AT = 'd5ab4a6';
const MEASURED_VECTORS = 35;

const dir = process.env.PC20_NOSTR_DIR ?? path.resolve('..', 'PC20-Nostr');
const suite = path.join(dir, 'conformance', 'vectors.test.mjs');

if (!existsSync(suite)) {
  console.error(
    `conformance: ${suite} not found.\n`
    + 'Clone github.com/ChadFarrow/PC20-Nostr beside this repo, or set PC20_NOSTR_DIR to a checkout.',
  );
  process.exit(2);
}

// Say WHICH spec ran, and say loudly when it is not the one the counts above
// describe. Nothing here pins a revision (the suite is found by directory), so
// this is the only place a stale checkout can be told apart from a regression.
const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
const head = git('rev-parse', '--short', 'HEAD').stdout?.trim() || 'unknown';
const branch = git('rev-parse', '--abbrev-ref', 'HEAD').stdout?.trim() || 'unknown';
const vectors = (readFileSync(suite, 'utf8').match(/^test\(/gm) ?? []).length;
const hasMeasured = git('merge-base', '--is-ancestor', MEASURED_AT, 'HEAD').status === 0;
const stale = vectors < MEASURED_VECTORS || !hasMeasured;
const warning = stale
  ? `conformance: WARNING spec checkout ${head} (${branch}) has ${vectors} vectors`
    + `${hasMeasured ? '' : ` and predates ${MEASURED_AT}`} — the expected 31/4 is measured against`
    + ` PC20-Nostr#59, ${MEASURED_VECTORS} vectors on top of ${MEASURED_AT}. Update ${dir} (git switch main && git pull; until #59 is merged, its branch favorites-spec-fixes) before`
    + ' reading a new red as a regression.'
  : null;
console.log(`conformance: spec ${head} (${branch}), ${vectors} vectors`);
if (warning) console.error(warning);

const r = spawnSync(process.execPath, ['--experimental-strip-types', '--test', suite], {
  stdio: 'inherit',
  env: { ...process.env, PC20_FAVORITES_ADAPTER: path.resolve('scripts/conformance-adapter.mjs') },
});
// Again at the end, where someone reading the tally will see it.
if (warning) console.error(`\n${warning}`);
process.exit(r.status ?? 1);
