// "Keep my place on my other devices" (alpha only): which device listened last, what goes
// out, and when. `lib/now-sync.ts` holds those rules, and this runs that file.
//
// Usage:
//   npm run check:nowsync
//
// WHAT IT GUARDS. Two devices share one replaceable event, so a wrong answer here is silent:
//   - an OLDER place that wins moves somebody back an hour, or sends their old place over the
//     new one, and there is no history to get it back from;
//   - "further on wins" looks right and is wrong: a person who went back on purpose would be
//     moved on again (docs/ui.md tells of the listener who lost an hour to a silent jump);
//   - a clock that is a day ahead would win every time;
//   - a pace that slips asks a remote signer hundreds of times an hour;
//   - a card that asks when there is nothing to choose, or that moves something before the tap.
// The wiring (reads, the signer, the player) is `npm run e2e:nowsync`.
import { readFileSync } from 'node:fs';
import {
  CLOCK_AHEAD_SEC, MAX_STRIKES, NEW_ITEM_SEC, PACE_SEC, REST_SEC, START_SEC, TAIL_SEC,
  decide, heardNow, maySend, noteDate, noteText, readNote, saysMore, sendDue, startOf, worthAsking, worthOpening,
} from '../lib/now-sync.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok   ' : 'FAIL '} ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

const NOW = 1_790_000_000;
const ME = 'npub1me';
const heard = (item, t, at, x = {}) => ({ feed: 'feed-1', item, t, d: 3600, at, ...x });
const here = (item, t, at, x = {}) => ({ ...heard(item, t, at), by: ME, ...x });

console.log('\n1. Which device wins');
eq('nothing here, a note there', decide(null, ME, heard('a', 900, NOW - 50), NOW), 'take');
eq('nothing here, no note', decide(null, ME, null, NOW), 'keep');
eq('the later listening wins', decide(here('a', 100, NOW - 500), ME, heard('b', 900, NOW - 50), NOW), 'take');
eq('...also when its place is EARLIER in the same item', decide(here('a', 3000, NOW - 500), ME, heard('a', 200, NOW - 50), NOW), 'take');
eq('an older note never replaces a later listening', decide(here('a', 100, NOW - 50), ME, heard('a', 3000, NOW - 500), NOW), 'send');
eq('the same time: this device keeps its own', decide(here('a', 100, NOW - 50), ME, heard('b', 3000, NOW - 50), NOW), 'keep');
eq('no note yet: this device sends', decide(here('a', 100, NOW - 50), ME, null, NOW), 'send');

console.log('\n2. A device that was offline');
eq('it listened later than the note', decide(here('a', 1800, NOW - 60), ME, heard('a', 900, NOW - 4000), NOW), 'send');
eq('it listened, but the other device listened after that', decide(here('a', 1800, NOW - 4000), ME, heard('b', 60, NOW - 60), NOW), 'take');
eq('only the date is known (not opened), and it is older', decide(here('a', 1800, NOW - 60), ME, heard('', 0, NOW - 4000, { feed: '' }), NOW), 'send');
eq('a listening that says nothing new is not sent', decide(here('a', 905, NOW - 60), ME, heard('a', 900, NOW - 65), NOW), 'keep');

console.log('\n3. Clocks');
eq('a note from a day ahead is ignored', decide(here('a', 100, NOW - 50), ME, heard('b', 900, NOW + 86400), NOW), 'send');
eq('...and with nothing here, nothing is taken', decide(null, ME, heard('b', 900, NOW + 86400), NOW), 'keep');
eq('some minutes ahead is a normal clock', decide(here('a', 100, NOW - 50), ME, heard('b', 900, NOW + CLOCK_AHEAD_SEC), NOW), 'take');
eq('our own time from a day ahead (the clock was put right) does not block the note', decide(here('a', 100, NOW + 86400), ME, heard('b', 900, NOW - 50), NOW), 'take');
eq('a clock behind the other device still comes after it', heardNow(NOW, NOW + 300), NOW + 301);
eq('...but not after a time from a wrong clock', heardNow(NOW, NOW + 86400), NOW);
eq('a normal clock', heardNow(NOW, NOW - 300), NOW);
eq('the date of the event is the listening', noteDate(NOW - 40, NOW - 900), NOW - 40);
eq('...and always after the event it replaces', noteDate(NOW - 40, NOW - 40), NOW - 39);
eq('no send over an event from a wrong clock', maySend(NOW, NOW + 86400, NOW), false);
eq('no send over newer listening', maySend(NOW - 10, NOW - 5, NOW), false);
eq('a send over older listening', maySend(NOW - 5, NOW - 10, NOW), true);

console.log('\n4. Whose listening');
eq('another account: its item is not sent', decide(here('a', 100, NOW - 50, { by: 'npub1other' }), ME, null, NOW), 'keep');
eq('another account: it does not block the note', decide(here('a', 100, NOW - 50, { by: 'npub1other' }), ME, heard('b', 9, NOW - 500), NOW), 'take');
eq('signed out: not sent', decide(here('a', 100, NOW - 50, { by: null }), ME, null, NOW), 'keep');
eq('signed out: but it stays in the player', decide(here('a', 100, NOW - 50, { by: null }), ME, heard('b', 9, NOW - 500), NOW), 'keep');

console.log('\n5. What is not synced');
eq('a live show here is not sent', decide(here('', 0, NOW - 50), ME, null, NOW), 'keep');
eq('...and an older note does not push it out', decide(here('', 0, NOW - 50), ME, heard('b', 9, NOW - 500), NOW), 'keep');
eq('a newer note that names nothing changes nothing', decide(here('a', 9, NOW - 500), ME, heard('', 0, NOW - 50), NOW), 'keep');

console.log('\n6. The signer is not asked to open a note that cannot win');
eq('newer', worthOpening(NOW - 10, here('a', 1, NOW - 50), ME, NOW), true);
eq('older', worthOpening(NOW - 90, here('a', 1, NOW - 50), ME, NOW), false);
eq('from a wrong clock', worthOpening(NOW + 86400, null, ME, NOW), false);

console.log('\n7. A finished item');
eq('finished: the place is the start', startOf(heard('a', 3600, NOW, { end: true }), false), 0);
eq('in the last seconds too', startOf(heard('a', 3600 - TAIL_SEC, NOW), false), 0);
eq('just before them it is a place', startOf(heard('a', 3600 - TAIL_SEC - 1, NOW), false), 3569);
eq('the first seconds are the start', startOf(heard('a', START_SEC - 1, NOW), false), 0);
eq('no length known', startOf(heard('a', 900, NOW, { d: 0 }), false), 900);
eq('a song starts at 0:00, as after a reload', startOf(heard('a', 90, NOW), true), 0);
eq('the end is news', saysMore(heard('a', 3595, NOW, { end: true }), heard('a', 3590, NOW - 5)), true);

console.log('\n7b. Is there something to choose, so that the card asks');
const holds = (item, t) => ({ feed: 'feed-1', item, t });
eq('another item', worthAsking(heard('b', 900, NOW), holds('a', 900), false), true);
eq('an empty player', worthAsking(heard('b', 900, NOW), null, false), true);
eq('the same guid in another feed is another item', worthAsking(heard('a', 900, NOW), { ...holds('a', 900), feed: 'feed-2' }, false), true);
eq('the same item, 15 s apart', worthAsking(heard('a', 900, NOW), holds('a', 900 - START_SEC), false), true);
eq('...also when the other place is EARLIER', worthAsking(heard('a', 300, NOW), holds('a', 900), false), true);
eq('the same item at nearly the same place', worthAsking(heard('a', 900, NOW), holds('a', 901 - START_SEC), false), false);
eq('both in the first seconds', worthAsking(heard('a', 14, NOW), holds('a', 0), false), false);
eq('the same song: it starts at 0:00 on each device', worthAsking(heard('a', 90, NOW), holds('a', 40), true), false);
eq('another song', worthAsking(heard('b', 90, NOW), holds('a', 40), true), true);
eq('it ended there, with nothing after it', [holds('a', 900), holds('b', 900), null].map((h) => worthAsking(heard('b', 3600, NOW, { end: true }), h, false)), [false, false, false]);

console.log('\n8. When a note goes out');
const due = (x) => sendDue({ stopped: false, mine: here('a', 900, NOW), last: heard('a', 600, NOW - 300), now: NOW, lastTry: NOW - PACE_SEC, resting: false, ...x });
eq('at the pace', due({}), true);
eq('not before it', due({ lastTry: NOW - PACE_SEC + 1 }), false);
eq('a pause does not wait', due({ stopped: true, lastTry: NOW - 5 }), true);
eq('...but a pause that says nothing new is not sent', due({ stopped: true, last: heard('a', 895, NOW - 5) }), false);
eq('a new item is told sooner', due({ last: heard('b', 600, NOW - 300), lastTry: NOW - NEW_ITEM_SEC }), true);
eq('...and not at each skip', due({ last: heard('b', 600, NOW - 300), lastTry: NOW - NEW_ITEM_SEC + 1 }), false);
eq('the first note of all', due({ last: null, lastTry: 0 }), true);
eq('a signer that did not answer gets a rest', due({ resting: true }), false);
eq('...of ten minutes', due({ resting: true, lastTry: NOW - REST_SEC }), true);
{
  // An hour of listening with a place every 10 s, as `useResumePosition` writes it.
  let sent = 0; let lastTry = 0; let last = null;
  for (let s = 10; s <= 3600; s += 10) {
    const mine = here('a', s, NOW + s);
    if (sendDue({ stopped: false, mine, last, now: NOW + s, lastTry, resting: false })) { sent += 1; lastTry = NOW + s; last = mine; }
  }
  eq('one hour of listening: 30 notes, so 60 requests to the signer', [sent, sent * 2], [30, 60]);
}
eq('two failures in a row stop the switch', MAX_STRIKES, 2);

console.log('\n9. The text of the note');
const text = noteText(heard('a', 900.7, NOW), 'App');
eq('the ids, the place, the length, the time and the app: nothing else', JSON.parse(text), { v: 1, feed: 'feed-1', item: 'a', t: 900, d: 3600, at: NOW, app: 'App' });
eq('it comes back', readNote(text, NOW), heard('a', 900, NOW));
eq('the end comes back', readNote(noteText(heard('a', 3600, NOW, { end: true }), 'App'), NOW).end, true);
eq('a time later than its own event is cut to it', readNote(noteText(heard('a', 9, NOW + 500), 'App'), NOW).at, NOW);
const nothing = { feed: '', item: '', t: 0, d: 0, at: NOW };
const say = (o) => JSON.stringify({ v: 1, feed: 'f', item: 'i', t: 1, d: 2, at: NOW, ...o });
for (const [name, bad] of [
  ['no JSON', '{'], ['an empty note (removed)', ''], ['null', 'null'], ['a list', '[]'], ['a newer version', say({ v: 2 })],
  ['no feed', say({ feed: '' })], ['a feed that is no text', say({ feed: { a: 1 } })], ['no item', say({ item: undefined })],
  ['an item of a megabyte', say({ item: 'x'.repeat(1e6) })], ['a place before 0', say({ t: -5 })], ['a place as text', say({ t: '90' })],
  ['a place without end', '{"v":1,"feed":"f","item":"i","t":1e999,"d":0,"at":1}'], ['no time', say({ at: 0 })],
]) eq(`${name} names nothing`, readNote(bad, NOW), nothing);
eq('a payee or an address in the note is not read', Object.keys(readNote(say({ value: { address: 'x' }, enclosureUrl: 'https://x' }), NOW)), ['feed', 'item', 't', 'd', 'at']);

console.log('\n10. By source');
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const resume = src('lib/resume-position.ts');
eq('the start and the tail are those of lib/resume-position.ts',
  [Number(/RESUME_MIN_SEC = (\d+)/.exec(resume)?.[1]), Number(/TAIL_SEC = (\d+)/.exec(resume)?.[1])], [START_SEC, TAIL_SEC]);
const run = src('lib/now-sync-run.ts');
const fn = (name) => run.slice(run.indexOf(`function ${name}(`)).split('\n}\n')[0];
eq('on every site, by one list', /PLACE_SYNC_SITES: readonly string\[\] = \['alpha', 'beta', 'www'\];\nexport const PLACE_SYNC: boolean = PLACE_SYNC_SITES\.includes\(SITE\);/.test(src('lib/beta.ts')), true);
eq('off that list the player is not watched', /if \(!PLACE_SYNC\) return;/.test(fn('startNowSync')), true);
eq('...and nothing is written', /if \(!PLACE_SYNC \|\| !listening\) return;/.test(fn('noteHeard')), true);
eq('off it no switch reads as on', /if \(!PLACE_SYNC \|\| kind === 'amber'\) return 'cannot';/.test(src('lib/nostr/now-playing.ts')), true);
const MOVES = /setPlaying|togglePlay|\.play\(|isPlaying: true|takePosition\(|revealTaken|requestSeek|heard\.set\(/;
eq('before the tap nothing moves: the look only asks', ['look', 'ask', 'keepMine'].map((n) => MOVES.test(fn(n))), [false, false, false]);
eq('only the tap starts sound', [/setPlaying\(true\)/.test(fn('pickUp')), (run.match(/setPlaying|togglePlay|\.play\(|isPlaying: true/g) ?? []).length], [true, 1]);
eq('...after the place of a held item is rendered, as a jump that waits for that play: an iPhone can lose any other', /flushSync\(\(\) => app\.requestSeek\(t, true\)\);[\s\S]*setPlaying\(true\)/.test(fn('pickUp')), true);
eq('...in its own task, or an iPhone refuses it', run.includes('async function pickUp') || /await|\.then\(|setTimeout/.test(fn('pickUp')), false);
eq('...and there is no pop-up', [/if \(!PLACE_SYNC \|\| !shown\) return null;/.test(src('components/other-device-card.tsx')), /\{PLACE_SYNC && <ErrorBoundary label="OtherDeviceCard">/.test(src('app/layout.tsx'))], [true, true]);
eq('...and never touches the payment code', /v4v/.test(run + src('lib/nostr/now-playing.ts') + src('lib/nostr/quiet-signer.ts')), false);
const problems = importFreeProblems('lib/now-sync.ts');
if (problems.length) { failures += 1; console.error(explainImportFree('lib/now-sync.ts', problems)); } else console.log('  ok    lib/now-sync.ts imports nothing');

if (failures) { console.error(`\n${failures} now-playing check(s) FAILED.`); process.exit(1); }
console.log('\nAll now-playing checks passed.');
