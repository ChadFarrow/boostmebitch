// Pins "What I post to Nostr" (lib/nostr-posts.ts): one choice over a table of rows.
//
// Usage:
//   npm run check:nostrposts
//
// WHY. The choice on top is a yes for every kind at once, and a post cannot be taken back. So:
//   - it is READ from the rows and holds nothing: it is pressed only while every row does what it says;
//   - the text before the press names every kind that the press sets, in every state;
//   - a kind that somebody never answered for is on None, and one that is added later stays there,
//     also for somebody whose choice was My feed;
//   - what the text says goes out is what goes out, also while another setting says less.
//
// It imports the shipping module, which has no imports. The page is `e2e:nostrposts`.
import { POST_AS, notPicked, postsSay, postsWord, rowUnder, topOf } from '../lib/nostr-posts.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let failures = 0;
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
function check(label, actual, expected) {
  if (show(actual) === show(expected)) { console.log(`  ok   ${label}`); return; }
  failures += 1;
  console.error(`  FAIL ${label}\n       expected: ${show(expected)}\n       actual:   ${show(actual)}`);
}
{
  const problems = importFreeProblems('lib/nostr-posts.ts');
  if (problems.length) { explainImportFree('lib/nostr-posts.ts', problems); failures += problems.length; }
}

const ALL = ['self', 'site', 'none'];
const row = (kind, noun, can) => (as, more = {}) => ({ kind, noun, as, goes: as, picked: true, can, ...more });
const boosts = row('boosts', 'boosts', ALL);
const streamed = row('streamed', 'streamed sats', ALL);
const amber = row('streamed', 'streamed sats', ['site', 'none']);
const playlists = row('playlists', 'playlists', ['self', 'none']);
const later = row('later', 'later things', ALL);
const never = { picked: false };
const says = (rows) => { const s = postsSay(rows, 'Example App'); return `${s.lead} ${s.rest}`; };

console.log('\nThe top is read from the rows');
check('the three, in this order', POST_AS, ALL);
check('all on My feed', topOf([boosts('self'), streamed('self'), playlists('self')]), 'self');
check('a playlist cannot be anonymous: None there is what Anonymous means', topOf([boosts('site'), streamed('site'), playlists('none')]), 'site');
check('all on None', topOf([boosts('none'), streamed('none'), playlists('none')]), 'none');
check('My feed for all, but the playlists off: a mix', topOf([boosts('self'), streamed('self'), playlists('none')]), null);
check('Anonymous for all, but the playlists on: a mix', topOf([boosts('site'), streamed('site'), playlists('self')]), null);
check('Amber has no streamed sats in the name of the person: None there is what My feed means', topOf([boosts('self'), amber('none'), playlists('self')]), 'self');
check('no rows: nothing', topOf([]), null);
for (const top of ALL) {
  const rows = [boosts('none'), streamed('site'), playlists('self'), amber('site')];
  check(`a press on "${top}" sets every row, and the top is then that one`, topOf(rows.map((r) => ({ ...r, as: rowUnder(r, top) }))), top);
}
for (const top of ALL) {
  // Every mix of the rows: the top is pressed for exactly one of them.
  const mixes = ALL.flatMap((b) => ALL.flatMap((s) => ['self', 'none'].map((p) => [boosts(b), streamed(s), playlists(p)])));
  check(`of the ${mixes.length} mixes, one is "${top}"`, mixes.filter((rows) => topOf(rows) === top).length, 1);
}

console.log('\nNot picked yet');
check('boosts as always, the rest never answered', notPicked([boosts('self'), streamed('none', never), playlists('none', never)]), true);
check('the same with boosts on Anonymous', notPicked([boosts('site'), streamed('none', never), playlists('none', never)]), true);
check('each kind answered: a mix', notPicked([boosts('self'), streamed('none'), playlists('none')]), false);
check('something else goes out already: a mix', notPicked([boosts('self'), streamed('none', never), playlists('self')]), false);
check('boosts on None: None is what goes out, so it is pressed', [notPicked([boosts('none'), streamed('none', never)]), topOf([boosts('none'), streamed('none', never)])], [false, 'none']);
{
  const rows = [boosts('self'), streamed('self'), playlists('self'), later('none', never)];
  check('a kind that is added later: My feed is not pressed any more, and it is no "not picked"', [topOf(rows), notPicked(rows), postsWord(rows)], [null, false, 'your own mix']);
  check('...and its name stands in the text before the next press', says(rows).includes('later things'), true);
}

console.log('\nThe words');
check('My feed', says([boosts('self'), streamed('self'), playlists('self')]),
  'Posted by you, with your name. Boosts show in your feed, and in the chat of a live stream. Streamed sats and playlists are public too, but stay quiet.');
check('Anonymous', says([boosts('site'), streamed('site'), playlists('none')]),
  'Posted by Example App. Boosts and streamed sats are posted with no name and no key of yours. Playlists aren’t posted.');
check('None', says([boosts('none'), streamed('none'), playlists('none')]), 'Nothing is posted. Boosts, streamed sats and playlists stay off Nostr. The sats still go out.');
check('a mix', says([boosts('self'), streamed('site'), playlists('self')]), 'Your own mix. Pick one above to set boosts, streamed sats and playlists again.');
check('not picked', says([boosts('self'), streamed('none', never), playlists('none', never)]),
  'Not picked yet. Boosts go to your feed, nothing else is posted. A choice here also sets streamed sats and playlists.');
check('not picked, boosts anonymous', says([boosts('site'), streamed('none', never), playlists('none', never)]),
  'Not picked yet. Boosts go out as Anonymous, nothing else is posted. A choice here also sets streamed sats and playlists.');
check('My feed, with the streamed payments on Anonymous by their own setting', says([boosts('self'), streamed('self', { goes: 'site' }), playlists('self')]),
  'Posted by you, with your name. Boosts show in your feed, and in the chat of a live stream. Playlists are public too, but stay quiet. Streamed sats go out as Anonymous.');
check('My feed with Amber', says([boosts('self'), amber('none'), playlists('self')]),
  'Posted by you, with your name. Boosts show in your feed, and in the chat of a live stream. Playlists are public too, but stay quiet. Streamed sats aren’t posted.');
check('Anonymous, with no name on the streamed payments', says([boosts('site'), streamed('site', { goes: 'none' }), playlists('none')]),
  'Posted by Example App. Boosts are posted with no name and no key of yours. Streamed sats and playlists aren’t posted.');
{
  // Whatever the rows are, a press is a yes for each of them: each must have been named.
  const states = ALL.flatMap((b) => ALL.flatMap((s) => ['self', 'none'].flatMap((p) => [true, false].map((picked) =>
    [boosts(b), streamed(s, s === 'none' ? { picked } : {}), playlists(p, p === 'none' ? { picked } : {})]))));
  check('every state names every kind', states.filter((rows) => !rows.every((r) => says(rows).toLowerCase().includes(r.noun))).length, 0);
  check('two kinds, for a site with no streamed sats', states.map(([b, , p]) => [b, p]).filter((rows) => !rows.every((r) => says(rows).toLowerCase().includes(r.noun))).length, 0);
}
check('the short words', [
  [boosts('self'), playlists('self')], [boosts('site'), playlists('none')], [boosts('none'), playlists('none')],
  [boosts('self'), playlists('none', never)], [boosts('self'), playlists('none')],
].map(postsWord), ['my feed', 'anonymous', 'none', 'not picked yet', 'your own mix']);

if (failures) { console.error(`\n${failures} nostr-posts check(s) FAILED.`); process.exit(1); }
console.log('\nAll nostr-posts checks passed.');
