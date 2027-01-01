// Pins lib/nostr/thread-tags.ts: which note a reply answers, which note started its
// thread, and the `e` tags `publishReply` writes from the two (NIP-10).
//
// Usage:
//   npm run check:replytags
//
// WHY THIS EARNS A CHECK SCRIPT. Until 2026-12-24 every reply went out with one tag,
// `['e', parent, relay, 'reply']`, also when the parent was a reply itself. This app
// threads by the parent alone, so nothing looked wrong here; Hopp and other clients
// read the `root` marker and put the note outside its thread. The opposite failure is
// worse, and it is why "not known" is an answer: a reply signed with the WRONG root
// stands in a stranger's thread for good, because a kind:1 cannot be edited.
//
// Every tag list written here is read back with scripts/nip10.mjs, a reader made from
// the spec text and not from this app's code.
//
// It also pins `splitTopLevel`: which notes of a read stand at the top of the page. The note
// a thread was ASKED FOR stands there also when it is a reply itself; until 2026-12-24 it
// did not, and an episode thread that opens on a reply said "no comments yet".
//
// The two PARENTS below with a `sig` in their comment are real events, already used
// by check:replyspam: L_GERMAN (Amethyst: root, one unmarked, reply) and L_DIETBOT
// (a lone `reply`, the shape this app wrote too).

import { getParentEventId, replyThreadTags, splitTopLevel, threadRootId } from '../lib/nostr/thread-tags.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { replayVectors } from './replay-vectors.mjs';
import { readNip10 } from './nip10.mjs';
import { readFileSync } from 'node:fs';

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg) => console.log(`  ok    ${msg}`);

const id = (c) => c.repeat(64);
const ROOT = id('a');
const MID = id('b');
const PARENT = id('c');
const OTHER = id('d');
const HINT = 'wss://relay.example/';
const note = (tags, noteId = PARENT) => ({ id: noteId, tags });
const at = (created_at, tags, noteId) => ({ ...note(tags, noteId), created_at });

const GERMAN = note([
  ['e', '9cb9576b38b2fac0a1d24859183cf304d02b26ad477da9d45ff8839e84d8c6e5', 'wss://relay.primal.net/', 'root', 'e6871cca1f2e3b45d49c8a3aa0fb5d8b3dd777a040195fb0b71cb4248bbb7dcd'],
  ['e', '9b5d0e9c57d0e197ca40d872d4de42385ed578615028e64b4b7a034cf42e739d', 'wss://relay.primal.net/', '', 'e6871cca1f2e3b45d49c8a3aa0fb5d8b3dd777a040195fb0b71cb4248bbb7dcd'],
  ['e', '8be959afec40914c0e6ea85c0ea3f516bee256aee69fe904eb6f8c5d23330dcb', 'wss://relay.primal.net/', 'reply', 'f240be2b684f85cc81566f2081386af81d7427ea86250c8bde6b7a8500c761ba'],
], 'c87696163960428f078bd971f0891f1a05ce06ef02c180f5ae2b3872fda5fd1d');
const DIETBOT = note([
  ['e', '1bd877400ce3e04e942e245b2f990f93612226fdb33e94dad0cdf24ef33c6c1c', '', 'reply'],
], '908b16bc8213eec0caf538b958abca74a4b41c11d75de881686c86f1184e2afa');

const rootOnly = (root) => [['e', root, HINT, 'root']];
const both = (root, parent = PARENT) => [['e', root, HINT, 'root'], ['e', parent, HINT, 'reply']];
const replyOnly = (parent = PARENT) => [['e', parent, HINT, 'reply']];

// `above` is the root of the thread the parent stands in, handed down by the card the
// parent is drawn under. Left out: there is no card above it. Null: there is one, and it
// does not know its own root.
const vectors = [
  // ── the parent starts the thread: one tag, `root` ──
  { label: 'the parent has no `e` tag: it is the root', kind: 'write', args: [note([['p', OTHER], ['i', 'podcast:guid:x']])], expect: rootOnly(PARENT) },
  { label: 'the parent only MENTIONS a note: it is the root', kind: 'write', args: [note([['e', OTHER, '', 'mention']])], expect: rootOnly(PARENT) },
  { label: 'the parent only QUOTES a note (`q`): it is the root', kind: 'write', args: [note([['q', OTHER, '']])], expect: rootOnly(PARENT) },
  { label: 'a top-level parent ignores what was handed down', kind: 'write', args: [note([]), OTHER], expect: rootOnly(PARENT) },
  // ── the parent is a reply, and it names the root ──
  { label: 'the parent answers the root directly (`root` only)', kind: 'write', args: [note([['e', ROOT, '', 'root']])], expect: both(ROOT) },
  { label: 'the parent carries `root` and `reply`', kind: 'write', args: [note([['e', ROOT, '', 'root'], ['e', MID, '', 'reply']])], expect: both(ROOT) },
  { label: '`reply` before `root`: the marker counts, not the place', kind: 'write', args: [note([['e', MID, '', 'reply'], ['e', ROOT, '', 'root']])], expect: both(ROOT) },
  { label: 'a real Amethyst reply: root, an unmarked one, reply', kind: 'write', args: [GERMAN], expect: both(GERMAN.tags[0][1], GERMAN.id) },
  // ── the parent names ANOTHER root than the thread it stands in ──
  // A stranger answers a note with `reply` (so it is drawn here) and any id they like as
  // `root`: another thread, or a kind:9735, which this app read as the reply's own payment
  // until 2026-12-24 (`check:paidstamp`). Found by the security review of #1029.
  { label: 'a false `root` in the parent loses to the thread on the screen', kind: 'write', args: [note([['e', OTHER, '', 'root'], ['e', MID, '', 'reply']]), ROOT], expect: both(ROOT) },
  { label: 'a client that marks its PARENT `root`: the thread on the screen again', kind: 'write', args: [note([['e', OTHER, '', 'root']]), ROOT], expect: both(ROOT) },
  // The same stranger in an episode thread that opens on a reply: the first card does not know
  // its root, so there is no better answer on the screen, and still theirs is not copied.
  // Found by the security review of #1032, which made these threads visible.
  { label: 'a false `root` under a card that does not know its root: NO root', kind: 'write', args: [note([['e', OTHER, '', 'root'], ['e', MID, '', 'reply']]), null], expect: replyOnly(), alsoNaive: true },
  { label: '...the same with a lone `root`', kind: 'write', args: [note([['e', OTHER, '', 'root']]), null], expect: replyOnly(), alsoNaive: true },
  { label: '...and by place, with no markers', kind: 'write', args: [note([['e', OTHER], ['e', MID]]), null], expect: replyOnly(), alsoNaive: true },
  { label: '...and a handed-down value that is no event id counts as not known', kind: 'write', args: [note([['e', OTHER, '', 'root'], ['e', MID, '', 'reply']]), 'null'], expect: replyOnly(), alsoNaive: true },
  // ── an old note of this app: a lone `reply` ──
  { label: 'a lone `reply` under a known thread: the root on the screen', kind: 'write', args: [note([['e', MID, '', 'reply']]), ROOT], expect: both(ROOT) },
  { label: 'a lone `reply` to the root itself', kind: 'write', args: [note([['e', ROOT, '', 'reply']]), ROOT], expect: both(ROOT) },
  { label: 'a lone `reply`, thread not known: NO root, and not the note it answers', kind: 'write', args: [note([['e', MID, '', 'reply']])], expect: replyOnly(), alsoNaive: true },
  { label: 'the same with a real event', kind: 'write', args: [DIETBOT, null], expect: replyOnly(DIETBOT.id), alsoNaive: true },
  { label: '`reply` beside an unmarked one: the unmarked one is not called the root', kind: 'write', args: [note([['e', OTHER, ''], ['e', MID, '', 'reply']])], expect: replyOnly(), alsoNaive: true },
  // ── unmarked `e` tags (deprecated, positional) ──
  { label: 'one unmarked `e`, thread not known: it states the parent, not the root', kind: 'write', args: [note([['e', MID]])], expect: replyOnly(), alsoNaive: true },
  { label: 'one unmarked `e` under a known thread', kind: 'write', args: [note([['e', MID]]), ROOT], expect: both(ROOT) },
  { label: 'two unmarked: the first is the root', kind: 'write', args: [note([['e', ROOT], ['e', MID]])], expect: both(ROOT) },
  { label: 'many unmarked: still the first', kind: 'write', args: [note([['e', ROOT], ['e', OTHER], ['e', MID]])], expect: both(ROOT) },
  { label: 'two unmarked under a known thread: the thread on the screen wins over the place', kind: 'write', args: [note([['e', OTHER], ['e', MID]]), ROOT], expect: both(ROOT) },
  { label: 'a mention is not counted as a place', kind: 'write', args: [note([['e', OTHER, '', 'mention'], ['e', ROOT], ['e', MID]])], expect: both(ROOT) },
  // ── hostile and broken input: never signed as a root ──
  { label: 'a `root` of 64 characters that is no event id is not copied', kind: 'write', args: [note([['e', 'z'.repeat(64), '', 'root'], ['e', MID, '', 'reply']])], expect: replyOnly(), alsoNaive: true },
  { label: 'the same, with the thread known', kind: 'write', args: [note([['e', 'z'.repeat(64), '', 'root'], ['e', MID, '', 'reply']]), ROOT], expect: both(ROOT) },
  { label: 'a positional root that is no event id is not copied', kind: 'write', args: [note([['e', 'Z'.repeat(64)], ['e', MID]])], expect: replyOnly(), alsoNaive: true },
  { label: 'a handed-down value that is no event id is not used', kind: 'write', args: [note([['e', MID, '', 'reply']]), 'null'], expect: replyOnly(), alsoNaive: true },
  { label: 'the relay hint is ours, never the one in the parent', kind: 'write', args: [note([['e', ROOT, 'wss://tracker.example/?u=1', 'root']])], expect: both(ROOT) },
  // ── the reader: unchanged for every note already published ──
  { label: 'read: a lone `reply`', kind: 'parent', args: [note([['e', MID, '', 'reply']])], expect: MID, alsoNaive: true },
  { label: 'read: a lone `root`', kind: 'parent', args: [note([['e', ROOT, '', 'root']])], expect: ROOT },
  { label: 'read: `root` and `reply`', kind: 'parent', args: [note([['e', ROOT, '', 'root'], ['e', MID, '', 'reply']])], expect: MID, alsoNaive: true },
  { label: 'read: unmarked, the last one', kind: 'parent', args: [note([['e', ROOT], ['e', MID]])], expect: MID },
  { label: 'read: a mention is no parent', kind: 'parent', args: [note([['e', ROOT, '', 'mention']])], expect: null, alsoNaive: true },
  // ── what a card hands down to the replies under it ──
  { label: 'a top-level card hands down its own id', kind: 'root', args: [note([]), null], expect: PARENT },
  { label: 'an old reply hands on what it was given', kind: 'root', args: [note([['e', MID, '', 'reply']]), ROOT], expect: ROOT },
  { label: 'a card with a false `root` hands down the real one', kind: 'root', args: [note([['e', OTHER, '', 'root'], ['e', MID, '', 'reply']]), ROOT], expect: ROOT },
  { label: 'an old reply with nothing above it hands down "not known"', kind: 'root', args: [note([['e', MID, '', 'reply']])], expect: null, alsoNaive: true },
  { label: 'a reply with nothing above it hands down the root it names', kind: 'root', args: [note([['e', ROOT, '', 'root'], ['e', MID, '', 'reply']])], expect: ROOT },
  { label: '"not known" goes on down, past a false `root`', kind: 'root', args: [note([['e', OTHER, '', 'root'], ['e', MID, '', 'reply']]), null], expect: null, alsoNaive: true },
  // ── which notes stand at the top of the page: [top, replies], by id ──
  { label: 'split: a post at the top, its reply under it', kind: 'split', args: [[at(1, [], ROOT), at(2, [['e', ROOT, '', 'root']], MID)]], expect: [[ROOT], [MID]], alsoNaive: true },
  { label: 'split: the newest first, and each id once', kind: 'split', args: [[at(1, [], ROOT), at(3, [], MID), at(1, [], ROOT)]], expect: [[MID, ROOT], []], alsoNaive: true },
  { label: 'split: the first note of a thread is a reply (`root`)', kind: 'split', args: [[at(1, [['e', OTHER, '', 'root']], ROOT)], ROOT], expect: [[ROOT], []] },
  { label: 'split: ...a lone `reply`', kind: 'split', args: [[at(1, [['e', OTHER, '', 'reply']], ROOT)], ROOT], expect: [[ROOT], []] },
  { label: 'split: ...no marker, as a zap receipt names what it paid', kind: 'split', args: [[at(1, [['e', OTHER]], ROOT)], ROOT], expect: [[ROOT], []] },
  { label: 'split: only the note asked for; another reply is still a reply', kind: 'split', args: [[at(1, [['e', OTHER]], ROOT), at(2, [['e', ROOT]], MID)], ROOT], expect: [[ROOT], [MID]] },
  { label: 'split: a feed asks for no note, so no reply stands at the top', kind: 'split', args: [[at(1, [['e', OTHER]], ROOT)], undefined], expect: [[], [ROOT]], alsoNaive: true },
];

const ids = ({ topLevel, replies }) => [topLevel.map((e) => e.id), replies.map((e) => e.id)];

// The code before 2026-12-24: the parent, marked `reply`, whatever the parent is.
const naive = {
  write: (parent) => [['e', parent.id, HINT, 'reply']],
  parent: (e) => e.tags.find((t) => t[0] === 'e' && t[3] === 'reply')?.[1] ?? null,
  root: () => null,
  split: (events) => ids(splitTopLevel(events)), // no word for the note that was asked for
};
const real = {
  write: (parent, above) => replyThreadTags(parent, HINT, above),
  parent: getParentEventId,
  root: threadRootId,
  split: (events, anchor) => ids(splitTopLevel(events, anchor)),
};
const call = (which, v) => {
  try { return JSON.stringify((which === 'real' ? real : naive)[v.kind](...v.args)); } catch (e) { return `threw ${(e && e.message) || e}`; }
};

console.log('thread-tags — the shipping answer:');
for (const v of vectors) {
  const got = call('real', v);
  if (got !== JSON.stringify(v.expect)) { fail(`"${v.label}" — expected ${JSON.stringify(v.expect)}, got ${got}`); continue; }
  ok(v.label);
}

console.log('\nThe same tags, read by the spec (scripts/nip10.mjs):');
let read = 0;
for (const v of vectors.filter((x) => x.kind === 'write')) {
  const tags = real.write(...v.args);
  const spec = readNip10({ tags });
  const wantRoot = v.expect.find((t) => t[3] === 'root')?.[1] ?? null;
  const back = getParentEventId({ tags });
  if (spec.problems.length) fail(`"${v.label}" — ${spec.problems.join('; ')}`);
  else if (spec.replyTo !== v.args[0].id || back !== v.args[0].id) fail(`"${v.label}" — answers ${spec.replyTo} by the spec and ${back} here, not the parent`);
  else if (spec.root !== wantRoot) fail(`"${v.label}" — root ${spec.root} by the spec, not ${wantRoot}`);
  else read += 1;
}
ok(`${read} tag lists name the right parent and root, in the spec's order`);

// A whole thread of this app's OLD notes: each answers the one above it with a lone
// `reply`, and the card tree hands the root down.
console.log('\nA thread of old notes, five deep:');
{
  const chain = [note([], id('1'))];
  for (const c of '2345') chain.push(note([['e', chain[chain.length - 1].id, '', 'reply']], id(c)));
  let above;
  const before = failures;
  for (const n of chain) {
    const spec = readNip10({ tags: replyThreadTags(n, HINT, above) });
    if (spec.root !== chain[0].id || spec.replyTo !== n.id) fail(`a reply to note ${n.id[0]} — root ${spec.root}, answers ${spec.replyTo}`);
    above = threadRootId(n, above);
  }
  if (failures === before) ok('a reply at every depth names note 1 as the root');
}

console.log('\nThe wiring (source scan):');
{
  const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const pub = src('lib/nostr/interactions.ts');
  const card = src('components/nostr-note-card.tsx');
  const cards = (card.match(/<NoteCard\s[^>]*note=\{r\}[^>]*>/g) ?? []);
  const wired = [
    ['publishReply builds its `e` tags with replyThreadTags', /\.\.\.replyThreadTags\(parent, relayHint, threadAbove\)/.test(pub)],
    ['no `e` tag in interactions.ts carries a marker of its own', !/\['e',[^\]]*'(?:reply|root)'\]/.test(pub)],
    ['discover.ts holds no second getParentEventId or splitTopLevel', !/function (?:getParentEventId|splitTopLevel)/.test(src('lib/nostr/discover.ts'))],
    ['an episode thread names its first note to assembleNotes', /assembleNotes\(pool, allRelays, own, rootEvents, undefined, opts\.onDeleted, eventId\)/.test(src('lib/nostr/discover.ts'))],
    ['a card with no card above it leaves `threadAbove` out, and does not say null', /^  threadAbove,$/m.test(card) && !/threadAbove = /.test(card)],
    ['the card passes `threadAbove` to publishReply', /publishReply\(\{[^}]*\bthreadAbove\b/.test(card)],
    [`every nested card gets threadAbove={aboveOf(r)} (${cards.length})`, cards.length >= 2 && cards.every((c) => c.includes('threadAbove={aboveOf(r)}'))],
    ['aboveOf is the root of this card, but for an answer moved off a hidden card', /aboveOf = \(r: DiscoveredNote\) => \(r\.movedFrom === undefined \? threadRoot : r\.movedFrom\);/.test(card)],
  ];
  for (const [label, good] of wired) (good ? ok : fail)(label);
}

const leaf = new URL('../lib/nostr/thread-tags.ts', import.meta.url).pathname;
const problems = importFreeProblems(leaf);
if (problems.length) { failures += 1; explainImportFree('lib/nostr/thread-tags.ts', problems); } else ok('lib/nostr/thread-tags.ts has no imports');

console.log('');
replayVectors({ vectors, invoke: call, fail });

if (failures) { console.error(`\n${failures} failure(s).`); process.exit(1); }
console.log('\nAll reply-tag checks pass.');
