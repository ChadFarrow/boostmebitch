// Pins when the "What's new" note opens (lib/whats-new.ts `whatsNewDecision`),
// which routes it never opens on, and the shape of every entry.
//
// Usage:
//   npm run check:whatsnew
//
// The note shows ONCE per entry, to a RETURNING visitor (Chad, 2026-12-12). The
// two ways to get it wrong both look fine on the developer's own device, which
// always has a past:
//
// - A NEW visitor sees "what changed" on their very first load, about an app
//   they have never seen. `naive()` below is that version (absent key = show):
//   it must FAIL the first-visit vector, or the vectors stopped testing it.
// - An UNKNOWN stored id (a newer build's entry: beta runs ahead of production)
//   brings back an older note to somebody who already read a newer one.
//
// It imports lib/whats-new.ts directly via --experimental-strip-types, so this
// runs the shipping function rather than a copy, and lib/whats-new.ts must stay
// import-free (asserted at the bottom).
import { WHATS_NEW, whatsNewDecision, whatsNewSkipsRoute } from '../lib/whats-new.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) { console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  failures++;
};

const ENTRIES = [
  { id: 'c', title: 'C', lines: ['one', 'two'] },
  { id: 'b', title: 'B', lines: ['one', 'two'] },
  { id: 'a', title: 'A', lines: ['one', 'two'] },
];
const say = (d) => (d.kind === 'show' ? `show:${d.entry.id}` : d.kind === 'stamp' ? `stamp:${d.id}` : 'none');

// [stored id, has past use, expected, is this the first-visit vector?]
const VECTORS = [
  [null, false, 'stamp:c', true],  // a first visit: nothing to compare, store the newest silently
  [null, true, 'show:c', false],   // used the app before the note existed
  ['c', true, 'none', false],      // up to date
  ['c', false, 'none', false],
  ['b', true, 'show:c', false],    // one entry behind: the newest only
  ['a', true, 'show:c', false],    // two behind: still the newest only, never a stack
  ['a', false, 'show:c', false],   // a stored id IS a past, whatever else storage holds
  ['zzz', true, 'none', false],    // an id this build does not know: keep it, show nothing
  ['', true, 'none', false],       // an empty stored value is not "absent"
];

console.log('whatsNewDecision — when the note opens');
for (const [seen, past, want] of VECTORS) {
  const got = say(whatsNewDecision(seen, past, ENTRIES));
  check(`seen=${JSON.stringify(seen)} past=${past} -> ${want}`, got === want, `got ${got}`);
}
check('no entries -> none', say(whatsNewDecision(null, true, [])) === 'none');

// The naive rule: an absent key means "not seen yet", so show it.
const naive = (seen, _past, entries) =>
  seen === entries[0].id ? { kind: 'none' } : { kind: 'show', entry: entries[0] };
const naiveMisses = VECTORS.filter(([seen, past, want, firstVisit]) =>
  firstVisit && say(naive(seen, past, ENTRIES)) !== want).length;
check('the naive rule fails the first-visit vector (the vectors test the rule)', naiveMisses === 1);

console.log('whatsNewSkipsRoute — segment, not prefix');
for (const [path, want] of [
  ['/amber-callback', true], ['/amber-callback/x', true], ['/admin', true], ['/admin/top', true],
  ['/privacy', true], ['/', false], ['/music', false], ['/administrator', false], ['/privacyx', false],
]) check(`${path} -> ${want}`, whatsNewSkipsRoute(path) === want);

console.log('WHATS_NEW — every shipped entry');
const ids = new Set();
for (const e of WHATS_NEW) {
  check(`${e.id}: unique id`, !ids.has(e.id));
  ids.add(e.id);
  check(`${e.id}: a title`, typeof e.title === 'string' && e.title.trim().length > 0);
  check(`${e.id}: 2 to 4 lines`, e.lines.length >= 2 && e.lines.length <= 4, `has ${e.lines.length}`);
  // Both brands show the same words, so no entry may name either app.
  const text = [e.title, ...e.lines].join(' ');
  check(`${e.id}: names no brand`, !/boost\s*me\s*(bitch|buddy)/i.test(text));
}

console.log('lib/whats-new.ts stays import-free');
const problems = importFreeProblems('lib/whats-new.ts');
check('no imports plain Node cannot load', problems.length === 0, problems.join('; '));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall whats-new checks pass');
