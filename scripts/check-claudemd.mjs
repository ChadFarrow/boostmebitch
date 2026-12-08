#!/usr/bin/env node
// Pins the size of CLAUDE.md, the file loaded into every session in this repo.
//
// Usage:
//   npm run check:claudemd
//   CHECK_CLAUDEMD_VERBOSE=1 npm run check:claudemd   # per-section table always
//
// Run it after ANY edit to CLAUDE.md.
//
// Why this earns a check script — and why it is NOT one of the others.
// Those pin a pure function whose silent breakage costs a user something
// irreversible. This one guards a document, and the thing it guards against is
// not a bug but a ratchet: of the 60 commits before this script existed, 59 grew
// CLAUDE.md and exactly 1 shrank it, by one word. It went 14,306 -> 26,250 words
// in five days. Nothing was wrong with any single commit; each added a real rule
// with its real reasoning, and the file still doubled.
//
// The admission test was already written at the top of CLAUDE.md and was already
// correct. It was not binding, because nothing measured the file — so the cost of
// adding 300 words was invisible at the moment somebody added them, and the
// reasoning went into `docs/` AND into CLAUDE.md ("in the two places it belongs",
// as one commit message put it). This script makes that cost visible exactly
// once: at the moment of the edit, to the person who can still choose the other
// file.
//
// It deliberately does NOT check content, headings, or where a rule "should" go.
// A budget that argues about placement is a budget nobody runs. It answers one
// question — is the always-loaded file still small enough to be worth loading —
// and leaves the judgement to the person reading the failure.

import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// Words, counted the way `wc -w` counts them, so the number in a failure message
// matches what anyone gets by running `wc -w CLAUDE.md` to check it.
const words = (s) => s.split(/\s+/).filter(Boolean).length

// Headroom, not a target. The file sits a little under this on purpose: enough
// for a handful of genuinely new rules, few enough that the next one after those
// has to displace something. Raising the budget to fit a new rule is the one move
// this script exists to make someone stop and think about first.
//
// It has been raised once, and the reason is the shape to copy. The trim landed at
// 12,545 against the CLAUDE.md of 990db86; rebasing onto a main 13 commits further
// on brought 13 genuinely new rules (playlists and `payableValue`, the mute cipher,
// `unattendedDecryptOk`, three new check scripts) that had to be folded in. The
// budget moved because the repo grew, not because the prose did — the ratio held at
// roughly half of what CLAUDE.md would otherwise have been, which is the number to
// keep an eye on. Raising it because an entry is hard to shorten is the other thing,
// and that is what this comment exists to make you say out loud.
//
// Raised a second time, 15,200 -> 15,300, for one row: `check:fanout`, the
// twenty-ninth check script. The table is an INDEX — it names the count in its
// own first line — so a script that exists and is not listed makes the file
// wrong rather than merely incomplete, and no other entry could pay for it
// without losing a measured fact. Trimming had already cost "twelve surfaces"
// off `check:art` and "for somebody else's song" off `check:musicl` before
// that was obvious; both are restored. So: the repo grew by a check script and
// the budget grew by a row, which is the ratio the note above says to watch.
// It is NOT licence for the next rule — that one displaces something.
//
// Raised a third time, 15,300 -> 15,400, and the reason is as much about the
// LAST raise as this change. 15,300 left the file at 15,299 — one word of
// headroom, which is not headroom. The note above says the file should sit "a
// little under this on purpose: enough for a handful of genuinely new rules";
// at one word it sits AT the ceiling, so the budget had stopped asking "is this
// rule worth displacing something?" and started asking "did you touch this file
// at all?". Two open PRs hit it within a day, neither adding a rule: this one
// adds three words to a table cell, and #292 hit it adding a check script.
// A limit that fires on every edit regardless of size is not a limit anyone can
// act on — it just gets raised in a hurry by whoever is unlucky, which is the
// opposite of the deliberate pause this script exists to create.
//
// What grew in the repo: `docs/ops.md` gained a whole subject it did not cover,
// the second Vercel project and the fact that it shares NONE of the first one's
// environment — measured against five BoostBox 401s on boostmebuddy, where every
// LNURL leg paid with no `rss::payment` descriptor. The table is an INDEX, so a
// doc that now answers "which Vercel project holds which variable" has to say so
// in its row or nobody reaches it from here. Nothing else in the row could pay:
// the file has no filler left to cut (checked), and each remaining clause names
// a measured fact.
//
// The +100 is deliberately more than the 3 words needed. Buying exactly enough
// is what produced the one-word ceiling, and the next contributor should not
// have to hold a budget argument to fix a typo. It is still NOT licence for the
// next rule — that one displaces something. If #292 lands after this, drop its
// own raise to 15,340 rather than lowering this number.
// Raised a fourth time, 15,400 -> 15,500, and the accounting matters more than
// the number. The last raise bought +100 as deliberate slack so nobody would
// have to argue a budget to fix a typo. That slack was gone in ONE DAY, and I
// consumed all of it: #311, #312 and #310 each landed a rule here, and the file
// came to rest at exactly 15,400 — back at the one-word ceiling the last raise
// existed to remove. So this raise is not "the rules grew", it is "the previous
// raise was consumed by the same session that wrote it", which is worth saying
// plainly rather than quietly ratcheting.
//
// What it buys, and both pay the (a)/(b)/(c) test the file states: a warning
// that the browser must NOT get `node-yield.ts`'s fix (the person who would try
// it is reading app code, not the service module; the reason that clause gives
// was corrected under #313), and one clause saying a `BadRecordMac` upload
// still leaves a deployment record — which the sentence beside it needs, since
// it tells you to read a build log that a phantom deployment does not have.
// Both were compressed twice before this raise was considered.
//
// THE NEXT RAISE SHOULD NOT HAPPEN. If this file needs one again, the answer is
// structural, not numeric: `services/nostr-index` now has enough rules here
// (deploy path, package name, yield fix, relay lists) to deserve its own
// `docs/` file, and moving them out is worth more than another +100. Raising a
// fifth time without doing that is the ratchet this script exists to prevent.
//
// LOWERED, 15,500 -> 14,700, and the structural move above is what paid for it.
// `docs/nostr-index.md` now exists and the service's detail lives there. The
// rest came from holding the file to the format it states for itself — "a rule
// plus one clause naming the consequence" and "The table indexes; it does not
// argue" — which the `check:*` table's third column and about forty bullets had
// stopped doing. 15,488 -> 14,573 words, and that is NET of four new rules the
// same pass added (the `href` allowlist, request-body caps, the read index's raw
// PI records, and count-vs-concurrency), so roughly 1,250 words of narrative
// came out.
//
// **Nothing was cut on judgement.** Every condensed passage was checked first by
// a script asserting that each distinctive token in it — every `code span`,
// every measured number — still appears in the docs/ file or the check script
// that now owns the reasoning. Passages that failed that test were left alone,
// or their orphan facts were moved first: `docs/ui.md`'s "Why each shared widget
// exists" section exists because three facts in the conventions table lived
// nowhere else. Two factual ERRORS surfaced on the way and were fixed rather
// than condensed ("four of five" NWC call sites is four of six; `/api/by-guid`
// is not the route left alone, `/api/episode-by-guid` is).
//
// The ~130 words of slack are deliberate and are NOT a budget for the next rule.
// A rule that earns its place here still displaces something — that is the whole
// mechanism, and this pass is evidence it works rather than licence to skip it.
//
// Raised again, 14,700 -> 14,800, and it is the `check:fanout` shape rather than
// the trim above: the repo grew by a check script and the budget grew by a row.
// `check:relaysocket` is the thirty-second, and the table names its own count in
// its first line, so a script that exists and is not listed makes the file wrong
// rather than merely incomplete. What is NOT paid for by that precedent is the
// clause it arrived with — `newPool()`, never `new SimplePool()` — so that one
// displaced its own prose: the row and the clause were both written twice and cut
// to the shortest form carrying every fact, which is what took 14,709 to 14,701.
// The remaining ~99 words are the row's raise and nothing else.
//
// Why the rule could not simply be a dependency bump, which is the version of
// this that would have cost no words at all: the leak is nostr-tools 2.19.4's
// (nbd-wtf/nostr-tools#550) and upstream fixed it in 2.25.2, but 2.25.2 still
// carries the `limit: 0` NIP-46 filters that hang `nostrconnect://` pairing. The
// pin stays, so the fix lives in this repo and needs a rule saying where.
//
// 14,800 → 14,820, and like the raise above it is table rows and nothing else.
// `check:livemerge` and `check:liveover` pin two functions that decide whether a
// live show is on the air: whether a publisher's RSS may DELETE a row Podcast
// Index reported, and whether a `status="live"` flag the host forgot to clear
// still means anything. Both shipped against measured production failures — a
// list that kept ended broadcasts forever, and a LIVE badge sitting over silence
// for five days — so both are pinned, and the table indexes every pinned
// function or it stops being the index it claims to be.
//
// The prose was cut first, which is the order that matters. Both rows were
// written and then reduced to the shortest form carrying the function, the
// question it answers and the cost of getting it wrong; that is what took the
// overage from 45 words to 19. What is left is the two rows themselves. If the
// next raise cannot say the same, cut prose instead.
//
// 14,820 → 14,870, table rows again: `check:feedscan` and `check:cappedbody`
// are the thirty-fifth and thirty-sixth scripts, and both pin functions whose
// silent breakage is measured rather than hypothetical — a 1 MB feed of `<!--`
// took a request 38.7 s under the regexes the scanner replaced, and the null-body
// branch of `readCappedBytes` returned an unmeasured buffer. The RULE that
// arrived with them ("walk a document with `findBlocks`, never a `[\s\S]*?`
// regex") displaced its own prose, as the precedent above requires: it was
// folded into the `readAttr` bullet, and the `readAttr` bullet, the proxied-body
// bullet and the dev-server paragraph were each cut to the shortest form that
// still names every fact, which is what paid for it. The ~10 words left are the
// rows' raise and nothing else.
//
// 14,870 → 15,010, and this one is a WIRE FORMAT rather than a table row. The
// spec moved an item's feed guid onto the item's own `i` tag (PC20-Nostr#34) and
// prescribed a band order for each `medium` run, so the event now carries four
// `i` shapes instead of two. Four rules had to reach a session before it opens
// the file, and each one destroys another app's data if broken: an entry is told
// apart by LENGTH, not by position 1, and its kind is its LAST identifier; the
// whole tag is carried, never rebuilt; a baseline claim on an item is the PAIR,
// and a paired claim OPENS with `podcast:guid:`, so anything sorting claims by
// prefix files every item claim under feeds; and a run is emitted in band order,
// with band 0 keeping an orphan above every feed entry.
//
// The fifth is the expensive one because it is invisible from the code and it
// expires: this app now WRITES the new form, so a StableKraft still on stage 0
// converts every saved episode it reads into a followed show. That is a
// deploy-order dependency, and a session that does not know it will merge in the
// wrong order.
//
// Prose was cut first, as the precedent requires — five bullets in the favorites
// block reduced to the shortest form still naming every fact — but that block
// had already been through this twice and it only paid ~20 words. When the
// migration finishes, the deploy-order paragraph goes and this raise should come
// back out with it.
//
// 15,010 -> 15,150, and the accounting is the point rather than the number.
// The file sat at 15,009 before this edit — ONE word of headroom, which the
// third raise's note above already called not-headroom, so anything true that
// landed after the last CLAUDE.md commit had nowhere to go.
//
// What it buys, and both pay the (a)/(c) test the file states:
//
// 1. The live-stream payee can now be DEGRADED, which it could not be before
//    (#382). `resolveStreamV4V` returned a bare `ValueBlock | null`, so "this
//    host publishes no Lightning address" and "no relay answered" were the same
//    value — and the no-address arm pays the event AUTHOR, which on a
//    platform-published broadcast is the platform's bot key (measured against a
//    zap.stream event authored by zap.stream itself). A boost aimed at an artist
//    we merely failed to reach could be routed to the platform. That is a money
//    rule, so it belongs beside the other boost invariants rather than only
//    behind a pointer.
// 2. The NIP-89 `client` tag has FOUR publishers now that live chat is one
//    (#383), a single definition in `clientTag` (`lib/brand.ts`), and one
//    deliberate abstainer: `sendZap`'s kind:9734, which the recipient's LNURL
//    server reads before any relay does. The failure mode of a second copy is a
//    MISSING tag rather than a wrong one — no type and no review catches it —
//    and the next publisher is written in a file nobody has opened yet.
//
// Prose was cut first, as every raise above requires, and it paid 67 of the 152
// words: the `lib/util.ts` type-only clause in the v4v section (stated twice more
// in that same section), two Read-before-you-edit parentheticals that have their
// own entries under Conventions (`lists.tsx` is a barrel, `--app-header-h`), the
// `.png`-in-the-path argument (verbatim in docs/nostr.md, and the prohibition it
// argues for stays), and both new rules written twice and reduced to the shortest
// form carrying every fact. Nothing was cut on judgement: every token removed is
// still in this repo, in the file that owns the reasoning.
//
// The ~56 words left over are headroom, NOT a budget for the next rule. That one
// displaces something.
//
// 15,150 -> 15,340, and the accounting splits in two because the two halves are
// paid for differently.
//
// 1. A TABLE ROW, on the precedent this file has set four times: `check:zapreceipt`
//    is the thirty-eighth script, the table names its own count in its first line,
//    and a script that exists and is not listed makes the file wrong rather than
//    merely incomplete. ~25 words, and the count in that line moved with it.
// 2. ONE BOOST INVARIANT, which is not paid for by that precedent, so it is
//    stated plainly instead. A qualifying lnaddress leg now pays as a real
//    NIP-57 zap so the boost note can quote its kind:9735 — the only thing
//    Fountain reads to render a sat amount, which is why our notes showed the
//    figure as prose and nothing else. It is a money rule (the leg changes rail,
//    and only `ZapNotAttemptedError` may retry over `payLnurl`) and a privacy
//    rule (the zap request is signed by the user's key and the receipt
//    republishes it as the payer, so the gate is `shareNostr && shareAs ===
//    'self'`, never `!anonymous` — the live-stream path shipped ungated and was
//    naming Anonymous senders on public relays). Both halves are reachable from
//    a file nobody has opened yet, which is the (a)/(c) test.
//
// The invariant was written and then cut twice, which took it from ~150 words to
// ~130: the `zapReceiptAccepts` clause came out (the new table row names that
// function and `docs/money-boosts.md` owns the reasoning) and two phrases were
// shortened. What was NOT done is a prose cut elsewhere to pay for it, and that
// is the honest part of this note rather than a claim of thrift — every passage
// read as a candidate still names a measured fact, and cutting one on judgement
// is the thing every raise above says not to do.
//
// The ~50 words left over are headroom, NOT a budget for the next rule. That one
// displaces something, and the structural move this file has not yet made is the
// boost invariants: at 1,681 words they are the third-largest section and they
// have their own `docs/money-boosts.md` already.
//
// LOWERED, 15,340 -> 15,000, and the reason this is a trim rather than a raise is
// the symptom that prompted it: the file had come to rest at 15,339 against a
// 15,340 budget, so EVERY edit failed the check regardless of size. That is the
// exact state the third raise above says a budget must not be in — "a limit that
// fires on every edit regardless of size is not a limit anyone can act on". It
// had reached it again, so the answer was the structural move, not a fifth raise.
//
// The structural move: `docs/testing.md` now exists and owns the local-testing
// material — the `.next` collision in both directions, the local relay and the
// two e2e harnesses, and the squash-merge branch fact. CLAUDE.md keeps the two
// rules that must be in mind before you know which file you are opening (do not
// build over a running dev server; a dev server on localhost still publishes to
// the public relays under the signed-in npub) plus a pointer. That is ~600 words
// out for ~135 back, and it is the same shape as the `docs/nostr-index.md` move.
//
// The rest came from holding ~20 bullets to the format the file states for
// itself — a rule plus one clause naming the consequence — where the narrative
// they carried is already owned by a docs/ file or a check-script header.
//
// **Nothing was cut on judgement.** Every distinctive token in the file before
// the pass — 1,108 of them, each `code span` and each measured number — was
// recorded first, and the pass was not accepted until every one still appeared
// in CLAUDE.md or in docs/, scripts/ or README.md. Passages whose facts lived
// nowhere else were left alone.
//
// The ~300 words of slack are deliberate, and they are NOT a budget for the next
// rule — that one still displaces something. They exist so that fixing a typo or
// adding a table row does not require a budget argument, which is what the
// one-word ceiling had made every edit into.
//
// The lever NOT spent, if this is needed again: the `check:*` table's third
// column is ~379 words of "cost of silent breakage", and every script's header
// already opens with its own "Why this earns a check script" paragraph saying
// the same thing. Dropping it would leave the table indexing rather than
// arguing, which is what the line above the table already claims it does.
//
// 15,000 -> 15,100 (2026-11-14), a table row again: `check:moved` pins which copy
// of a dead feed collects boosts with no press, so it belongs in the table. The
// slack above had been spent to the word before this change (14,999), and a
// row plus one index path is ~34 words. The structural lever above is still
// the one to pull when this is needed next; a sixth raise is not.
//
// 2026-11-19, held at 15,100: merging main into #579 (NEW MUSIC) put the file at
// 15,118 — `check:newmusic`'s row and its two index paths on top of a main that
// had grown to 15,097. The lever above paid for it, a little: four of the
// longest third-column cells (`check:queue`, `check:lnurl`, `check:keysend`,
// `check:downloads`) were cut to the shortest form carrying the same failure.
// None held a code span or a number, and each script's header still argues it.
// `check:newmusic`'s own cell was cut too. 15,097 after: slack, not a licence.
//
// LOWERED, 15,100 -> 12,400 (2026-11-19), and the reason is the symptom the third
// raise above names: the file sat at 15,099 against a 15,100 budget, so every
// useful edit failed regardless of size and was paid for by cutting something
// else in a hurry. The cure is the one this note has pointed at since the first
// trim, held to the format the file states for itself — a rule, one clause
// naming the consequence, and a pointer — in four section-by-section PRs
// (Commands and the table, the boost and streaming invariants, the security /
// money / signer / publishing rules, and favorites / reads / conventions).
//
// **Nothing was cut on judgement.** Every code span and measured number in the
// old file was recorded, and a PR was not accepted until each one still appeared
// in CLAUDE.md or in docs/, scripts/ or README.md; every removed sentence was
// scored against those files and the ones that scored low moved into docs/
// first (a section at the end of docs/money-boosts.md, one in docs/streaming.md,
// and a short "Rules CLAUDE.md states in one clause" at the end of security,
// signers, nostr and feeds). 15,099 -> 12,209. The ~190 words of slack are
// deliberate and are NOT a budget for the next rule: that one displaces
// something. The levers that remain, if this is hit again: the "Read before you
// edit" rows (each lists globs a session must see) and the boost invariants'
// sub-bullets, which are money rules and were cut least. A second pass is also
// worth doing once #538, #540, #576 and #612 merge: this one left the lines they
// edit (and their neighbours) alone so the PRs do not conflict.
//
// 12,440 since #646 (the IRC chat, 2026-11-24): main stood at 12,399, and
// #646 adds a docs/ file and a check script, whose two rows this script itself
// requires (36 words with its two nick tokens, cut to the minimum first). The
// rows are the reason, not new rules; a trim pass can win the 40 back.
//
// 12,740 since the review gate (2026-11-28): main stood at 12,439, one word
// under. The new "Review gate" section is 253 words, and ~160 of them are the
// globs of its `review-routes` block, which vibe-kit's route.mjs reads from
// CLAUDE.md on main and from nowhere else — so it cannot move to docs/. The
// prose around it is a rule and a pointer; the screenshot recipe went to
// docs/testing.md. Data the gate parses, not new rules. The slack is 48 words,
// one check:* table row (a row and its index paths ran 34-36 words above):
// the gate's first jobs add pins, and a row this script itself requires
// should not need a budget argument.
//
// LOWERED, 12,740 -> 6,500 words, and a CHARACTER ceiling added (2026-11-29).
// The reason is outside this repo: Claude Code warns when the instruction files
// of a session pass 150,000 characters, and a session here loads the global
// files (~84,800 characters on that day) before this one, which stood at 92,571.
// Every boostmebitch session was over the limit, on every turn. The budget is
// now set by what the platform loads, not only by what the prose is worth.
//
// The structural move: eight sections an agent needs in one area only — the
// check:* table and the rules for writing a check, the boost and streaming
// invariants, signers, publishing to relays, favorites, reads, and the
// conventions — moved WORD FOR WORD to docs/claude-reference/. Each one leaves
// its heading (docs and code comments cite "boost invariant 0.5" and
// "Conventions worth keeping" by name) and one line saying when to read it, and
// the "Read before you edit" rows name the file too. The rules other files cite
// as CLAUDE.md's, or that apply to any file, stayed: the nostr-tools pin, the
// `rateLimit` rule, "a guard that silently withholds must say so", `randomId()`
// and the issue forms. Nothing was rewritten: every non-blank line of the old
// file was checked to exist byte for byte in the new CLAUDE.md or in a
// reference file, and the only lines that differ are eight "Read before you
// edit" rows, each the old row plus a reference path. 92,571 -> 46,525
// characters, 12,740 -> 6,053 words, with three clauses a reviewer asked for.
//
// Two numbers now, because they fail for different reasons. CHAR_BUDGET is the
// platform's: 50,000 keeps a session near 135,000 with room for the global files
// to grow, and it is counted the way `wc -m` counts it. BUDGET stays the ratchet
// the notes above describe, matched to the ceiling at this file's ~7.7
// characters per word, so the slack is the same either way (~450 words). It is
// NOT a budget for the next rule: a new area rule goes in its reference file,
// and `check:*` rows go in docs/claude-reference/check-scripts.md, which the
// completeness test below now reads.
const BUDGET = 6500
const CHAR_BUDGET = 50000

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const path = join(root, 'CLAUDE.md')

const text = await readFile(path, 'utf8')
const total = words(text)
// Code points, which is what `wc -m` prints in a UTF-8 locale and what a person
// checking a failure will run. `text.length` counts UTF-16 units and would
// disagree on any character outside the Basic Multilingual Plane.
const chars = [...text].length

// Split on `## ` only. `### ` subsections roll up into their parent, because the
// parent is the unit anyone actually decides about.
const sections = []
let current = { name: '(preamble)', lines: [] }
for (const line of text.split('\n')) {
  if (line.startsWith('## ')) {
    sections.push(current)
    current = { name: line.slice(3).trim(), lines: [] }
  } else {
    current.lines.push(line)
  }
}
sections.push(current)

const sized = sections
  .map((s) => ({ name: s.name, words: words(s.lines.join('\n')) }))
  .filter((s) => s.words > 0)
  .sort((a, b) => b.words - a.words)

const table = (rows) =>
  rows.map((s) => `  ${String(s.words).padStart(5)}  ${s.name}`).join('\n')

// Completeness, which the size budget cannot see. The `check:*` table and the
// "Read before you edit" table are INDEXES, so a script or a docs/ file that exists
// and is not named makes the file wrong rather than merely incomplete. They had
// drifted by two scripts and two docs before this existed, with a hand-written
// count ("Fifty-five") that nothing kept true. A script is named when its
// `check:<name>` appears in the file; a doc when `docs/<file>.md` does.
//
// Since 2026-11-29 the `check:*` table lives in docs/claude-reference/check-scripts.md,
// so a script counts as named when it appears there or here. A file in
// docs/claude-reference/ holds rules moved out of this file, so CLAUDE.md must
// name each one: a reference file nothing here points to is a rule nobody reads.
const REF_DIR = join(root, 'docs', 'claude-reference')
const CHECK_TABLE = 'docs/claude-reference/check-scripts.md'
const checkTable = await readFile(join(root, CHECK_TABLE), 'utf8')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const unlisted = Object.keys(pkg.scripts)
  .filter((k) => k.startsWith('check:'))
  .filter((k) => !new RegExp(`${k}(?![a-z0-9])`).test(text + '\n' + checkTable))
const docFiles = (await readdir(join(root, 'docs'), { withFileTypes: true }))
  .filter((d) => d.isFile() && d.name.endsWith('.md'))
  .map((d) => d.name)
const unrouted = docFiles.filter((f) => !text.includes(`docs/${f}`))
const refFiles = (await readdir(REF_DIR, { withFileTypes: true }))
  .filter((d) => d.isFile() && d.name.endsWith('.md'))
  .map((d) => d.name)
const unpointed = refFiles.filter((f) => !text.includes(`docs/claude-reference/${f}`))
const incomplete = unlisted.length > 0 || unrouted.length > 0 || unpointed.length > 0

if (incomplete) {
  console.error('CLAUDE.md does not name everything its tables index:')
  for (const k of unlisted) console.error(`  - no table row for \`${k}\` (add a row to the check:* table in ${CHECK_TABLE})`)
  for (const f of unrouted) console.error(`  - docs/${f} is not in "Read before you edit"`)
  for (const f of unpointed) console.error(`  - docs/claude-reference/${f} has no line in CLAUDE.md that says when to read it`)
  console.error('')
}

if (total <= BUDGET && chars <= CHAR_BUDGET) {
  console.log(`CLAUDE.md: ${total} words, budget ${BUDGET} (${BUDGET - total} to spare); ${chars} characters, ceiling ${CHAR_BUDGET} (${CHAR_BUDGET - chars} to spare).`)
  if (process.env.CHECK_CLAUDEMD_VERBOSE) console.log(`\n${table(sized)}`)
  else console.log(`Largest section: ${sized[0].name} (${sized[0].words}).`)
  process.exit(incomplete ? 1 : 0)
}

console.error(`CLAUDE.md is ${total} words (budget ${BUDGET}) and ${chars} characters (ceiling ${CHAR_BUDGET}).
Claude Code warns when a session's instruction files pass 150,000 characters, and
the global files take ~85,000 of that before this one loads.

Largest sections:
${table(sized.slice(0, 5))}

A new rule goes in docs/ unless it:
  (a) can lose funds or leak a credential
  (b) governs where code may go
  (c) applies to files you haven't opened yet

If it is one of those, keep the rule here as one imperative sentence, one clause
naming the consequence, and a -> docs/ pointer, then trim an existing entry to pay
for it. If it is not, move it to the docs/ file that already covers the area — the
"Read before you edit" table already routes anyone to that file before they touch
the code, so the rule still gets read, just not by every session about every task.
A rule for an area that has a file in docs/claude-reference/ goes in that file.

Raising BUDGET in scripts/check-claudemd.mjs is a real option and it is not free:
this file is loaded before any work begins, on every task, whether or not it is
relevant. Raise it deliberately, not to get past this message. CHAR_BUDGET is not
this repo's to raise: it is what keeps a session under Claude Code's limit.`)
process.exit(1)
