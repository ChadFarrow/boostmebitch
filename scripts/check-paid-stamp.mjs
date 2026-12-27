// Pins lib/nostr/note-payment.ts: which payment a note may show as its own (the sats stamp
// on a card), and which events it quotes.
//
// Usage:
//   npm run check:paidstamp
//
// WHY THIS EARNS A CHECK SCRIPT. Until 2026-12-24 the reader took every `e` tag for a quote.
// An `e` tag is a place in a thread, so a note that only ANSWERED a zap receipt, or named
// one in a thread tag, was drawn as a paid boost with sats that nobody sent for it. The
// other failure is as bad: a rule that is too narrow takes the stamp off a real boost of
// another app. So the forms are the ones of 5,831 real notes, in scripts/paid-note-forms.mjs,
// and `naive` below is the old reader: it must agree on every honest form and be wrong on
// every false one. `e2e:paidnotes` and `e2e:paidstamp` hold the wiring and the cards.

import { readFileSync } from 'node:fs';
import { notePayment, parseQuoteRefs, savedStampHolds } from '../lib/nostr/note-payment.ts';
import { bolt11AmountMsat } from '../lib/v4v/bolt11.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';
import { paidForms } from './paid-note-forms.mjs';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg) => console.log(`  ok    ${msg}`);

/** The three sources of `zapReceiptAmountMsat`, in its order. */
const receiptMsat = (e) => {
  const amount = (tags) => Number(tags.find((t) => t[0] === 'amount')?.[1]) || null;
  const invoice = e.tags.find((t) => t[0] === 'bolt11')?.[1];
  return amount(e.tags) ?? (invoice ? bolt11AmountMsat(invoice) : null)
    ?? amount(JSON.parse(e.tags.find((t) => t[0] === 'description')[1]).tags);
};

const { forms, events } = paidForms();
const inHand = new Map(events.map((e) => [e.id, e]));

// The reader before 2026-12-24: the same, with every `e` tag read as a `q` tag, and no look
// at the kind of the note.
const asQuotes = (e) => ({ ...e, kind: 1, tags: e.tags.map((t) => (t[0] === 'e' ? ['q', ...t.slice(1)] : t)) });
// And the obvious reader for Hopp: any `⚡ N sats` in the text.
const anySats = (e) => { const sats = Number(/⚡ (100) sats/.exec(e.content)?.[1]); return sats ? { boost: true, sats } : null; };
const stamp = (e) => {
  const p = notePayment(e, inHand, receiptMsat);
  return { boost: p.isBoost, sats: p.amountMsat === null ? null : p.amountMsat / 1000 };
};

const HINT = 'wss://hint.example';
const id = (c) => c.repeat(64);
const bare = (tags, content = '') => ({ id: id('9'), pubkey: id('8'), kind: 1, created_at: 1, sig: '', content, tags });
const vectors = [
  ...forms.map((f) => ({ label: f.label, kind: 'stamp', args: [f.note], expect: f.expect, alsoNaive: !f.naive, was: f.naive })),
  // ── what a note quotes, and which relays that opens ──
  { label: 'quotes: a `q` tag, with its relay', kind: 'refs', args: [bare([['q', id('a'), HINT]])], expect: { ids: [id('a')], relayHints: [HINT] }, alsoNaive: true },
  { label: 'quotes: no `e` tag, whatever its marker, and no socket to its relay', kind: 'refs',
    args: [bare([['e', id('a'), HINT, 'root'], ['e', id('b'), HINT, 'reply'], ['e', id('c'), HINT, 'mention'], ['e', id('d'), HINT]])], expect: { ids: [], relayHints: [] } },
  { label: 'quotes: a `q` tag beside the thread tags', kind: 'refs',
    args: [bare([['e', id('a'), HINT, 'root'], ['q', id('b')]])], expect: { ids: [id('b')], relayHints: [] } },
  { label: 'quotes: a broken address and a short id are left out', kind: 'refs',
    args: [bare([['q', 'abc'], ['q']], 'nostr:nevent1qqqqqq nostr:note1zzz')], expect: { ids: [], relayHints: [] }, alsoNaive: true },
];
const call = (which, v) => {
  const e = which === 'real' ? v.args[0] : asQuotes(v.args[0]);
  try { return JSON.stringify(v.kind === 'refs' ? parseQuoteRefs(e) : (which === 'naive' && v.label.startsWith('Hopp') && anySats(e)) || stamp(e)); } catch (err) { return `threw ${(err && err.message) || err}`; }
};

console.log('note-payment — the shipping answer:');
for (const v of vectors) {
  const got = call('real', v);
  if (got !== JSON.stringify(v.expect)) fail(`"${v.label}" — expected ${JSON.stringify(v.expect)}, got ${got}`);
  else if (v.was && call('naive', v) !== JSON.stringify(v.was)) fail(`"${v.label}" — the old reader should say ${JSON.stringify(v.was)}, it says ${call('naive', v)}`);
  else ok(v.label);
}
{
  const honest = forms.filter((f) => !f.naive).length;
  const wrong = forms.filter((f) => f.naive?.boost).length;
  const gained = forms.filter((f) => f.naive && !f.naive.boost).length;
  (honest >= 18 && wrong >= 5 && gained >= 2 ? ok : fail)(`${honest} forms read as before, ${wrong} lose a stamp that was not theirs, ${gained} receipts get their own`);
}

console.log('\nHopp: the sats in its text (`hoppBoostMsat`):');
{
  const HOPP = [['i', 'podcast:item:guid:x'], ['client', 'Hopp']];
  const read = (text, tags = HOPP) => stamp(bare(tags, text)).sats;
  (read('⚡ 100 sats', [...HOPP, ['amount', '5000']]) === 5 ? ok : fail)('an `amount` tag comes first, if Hopp ever writes one');
  (read('Danke \n\n⚡ 100 sats\n\n🎧 A – B') === 100 && read('⚡ 999999999 sats') === 999999999 ? ok : fail)('nine figures, as its own box takes');
  (stamp({ ...bare([...HOPP, ['description', '{"tags":[["amount","7000"]]}']], '⚡ 100 sats'), kind: 9735 }).sats === 7 ? ok : fail)('a zap receipt is no note of Hopp: it shows its own figure');
  // A stranger writes as much as a relay takes, and a feed reads each note on the page's main thread.
  for (const part of ['\n\n⚡ 1 sats', '⚡ 1 sats\n\n🎧 ', '\n\n⚡ 1 sats\n\nnostr:nevent1q', '\n\n⚡ 1 sats\n\n🎧 a\nhttps://a', '\n', '🎧 a']) {
    const t0 = performance.now();
    read(`${part.repeat(Math.ceil(400000 / part.length))} x`);
    const ms = Math.round(performance.now() - t0);
    (ms < 300 ? ok : fail)(`400,000 characters of ${JSON.stringify(part)} are read in no time${ms < 300 ? '' : `, but it took ${ms} ms`}`);
  }
}

console.log('\nA quote that is not in hand yet (`quotesResolved`, the 💬 COMMENT stamp waits on it):');
{
  const none = new Map();
  const resolved = (e) => notePayment(e, none, receiptMsat).quotesResolved;
  const quoting = forms.find((f) => f.quotes).note;
  const answer = forms.find((f) => f.under && f.receipt && !f.quotes).note;
  (resolved(quoting) === false ? ok : fail)('a note that quotes an unread receipt is not settled');
  (resolved(answer) === true ? ok : fail)('an answer waits for nothing');
}

console.log('\nA copy that the feed cache kept (`savedStampHolds`): out only when the note cannot have its stamp:');
{
  const saved = (f) => savedStampHolds({ isBoost: true, rawEvent: f.note });
  const lost = forms.filter((f) => f.expect.boost && !saved(f)).map((f) => f.label);
  (lost.length ? fail : ok)(`every real boost stays${lost.length ? `, but not: ${lost.join('; ')}` : ''}`);
  const kept = forms.filter((f) => !f.expect.boost && !parseQuoteRefs(f.note).ids.length && saved(f)).map((f) => f.label);
  (kept.length ? fail : ok)(`a note saved with a stamp that is not its own goes${kept.length ? `, but not: ${kept.join('; ')}` : ''}`);
  const plain = forms.find((f) => !f.expect.boost).note;
  (savedStampHolds({ isBoost: false, rawEvent: plain }) && savedStampHolds({ isBoost: true }) ? ok : fail)('a comment, and a copy older than `rawEvent`, stay');
}

console.log('\nThe wiring (source scan):');
{
  const discover = readFileSync(new URL('../lib/nostr/discover.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const wired = [
    ['buildNote takes the stamp from notePayment', /\{ amountMsat, isBoost, quotesResolved \} = notePayment\(e, quoted, zapReceiptAmountMsat\)/.test(discover)],
    ['nothing else in discover.ts reads a receipt\'s amount', (discover.match(/zapReceiptAmountMsat\b/g) ?? []).length === 2],
    ['the feed cache is painted through savedStampHolds', /cached\.filter\(savedStampHolds\)/.test(readFileSync(new URL('../lib/nostr/use-feed.ts', import.meta.url), 'utf8'))],
    ['no second reader of quotes in discover.ts', !/t\[0\] === '[qe]'/.test(discover)],
  ];
  for (const [label, good] of wired) (good ? ok : fail)(label);
}

const leaf = new URL('../lib/nostr/note-payment.ts', import.meta.url).pathname;
const problems = importFreeProblems(leaf, { allowBare: true });
if (problems.length) { failures += 1; explainImportFree('lib/nostr/note-payment.ts', problems); } else ok('lib/nostr/note-payment.ts imports npm packages only');

console.log('');
replayVectors({ vectors, invoke: call, fail });

if (failures) { console.error(`\n${failures} failure(s).`); process.exit(1); }
console.log('\nAll paid-stamp checks pass.');
