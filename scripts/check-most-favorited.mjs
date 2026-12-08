// `npm run check:mostfav` — the rules of Podcasts › Most favorited and Music › Most
// favorited (lib/most-favorited.ts): which favorites count, whose, the medium split, the
// cut, and when a new count may replace the last one. The REAL module, so it must stay
// import-free.
//
// Chad's rules (relayed by bob, Telegram 403/408/418, 2026-12-08): count the public
// kind:10333 `i` tags, `podcast:guid:` only; count only accounts whose kind:0 has a
// name; Podcasts starts at 2 people and raises the minimum until 10 or fewer remain,
// dropping every tie at the cut; Music lists every album with 2 or more.
import {
  MOST_FAVORITED_COPY_VERSION, MOST_FAVORITED_STALE_MS, countFavorites, mostFavoritedRows, parseMostFavoritedCopy, favoriteGuids, mostFavoritedMayReplace, mostFavoritedSide,
  musicMostFavorited, newestPerAuthor, podcastsMostFavorited, profileHasName,
} from '../lib/most-favorited.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
// Key order is not part of a value: sort each object's keys before comparing.
const canon = (x) => JSON.stringify(x, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const same = (a, b) => canon(a) === canon(b);
const check = (msg, cond, got) => (cond ? ok(msg) : fail(msg, got));
const equal = (msg, got, want) => check(msg, same(got, want), got);

const problems = importFreeProblems('lib/most-favorited.ts');
if (problems.length) fail(explainImportFree('lib/most-favorited.ts', problems));
else ok('lib/most-favorited.ts is import-free');

// ── Each author's newest event is the only one that counts ───────────────────
{
  const ev = (pubkey, created_at, id) => ({ id, pubkey, created_at });
  const m = newestPerAuthor([ev('a', 10, 'x1'), ev('a', 20, 'x2'), ev('b', 5, 'y1'), ev('a', 15, 'x3')]);
  equal('the newest per author wins', [...m.entries()].map(([k, e]) => [k, e.id]).sort(), [['a', 'x2'], ['b', 'y1']]);
  const tie = newestPerAuthor([ev('a', 10, 'ff'), ev('a', 10, '0a')]);
  equal('the same created_at: the lower id wins (NIP-01)', tie.get('a').id, '0a');
  // The author cut keeps the first authors PLACED, and the server reads Chad's relays
  // first, so a newer copy from a later relay must not move its author to the back.
  equal('an author keeps the place where it was first seen', [...m.keys()], ['a', 'b']);
}

// ── Which tags are favorites of a show or album ──────────────────────────────
{
  const g = (tags) => [...favoriteGuids({ tags })].sort();
  equal('a podcast:guid: i tag counts, lower-cased', g([['i', 'podcast:guid:ABC-1']]), ['abc-1']);
  equal('an item guid, another prefix or another tag does not',
    g([['i', 'podcast:item:guid:xyz'], ['i', 'podcast:publisher:guid:p'], ['t', 'podcast:guid:t1'], ['i', 'https://example.com']]), []);
  equal('one author counts a guid once', g([['i', 'podcast:guid:a'], ['i', 'podcast:guid:A'], ['i', 'podcast:guid: a ']]), ['a']);
  equal('an empty, a spaced or a too-long guid does not count',
    g([['i', 'podcast:guid:'], ['i', 'podcast:guid:a b'], ['i', `podcast:guid:${'x'.repeat(101)}`]]), []);
  equal('tags that are not a list of lists do not throw', [g('nope'), g([null, 'i', ['i'], ['i', 7]])], [[], []]);
  // An entry is told apart BY LENGTH (lib/nostr/favorites-list.ts, `entryKind`): the
  // feed-first item tag's position 1 is byte for byte a feed favorite's. Counting it
  // made one saved track a vote for its album (review of #854).
  equal('a saved episode or track (feed-first item tag) is not a vote for its show or album',
    g([['i', 'podcast:guid:F', 'podcast:item:guid:X']]), []);
  equal('...nor the item-first layout, nor a legacy item under its feed entry',
    g([['i', 'podcast:item:guid:X', '', 'podcast:guid:F'], ['i', 'podcast:item:guid:Y']]), []);
  equal('a two-element feed entry still counts beside its own items',
    g([['i', 'podcast:guid:F'], ['i', 'podcast:guid:F', 'podcast:item:guid:X'], ['i', 'podcast:guid:G', 'podcast:item:guid:Y']]), ['f']);
  equal('a feed tag with anything after the guid is not a feed favorite (its kind is its LAST value)',
    g([['i', 'podcast:guid:H', ''], ['i', 'podcast:guid:K', 'wss://hint']]), []);
}

// ── Whose favorites count: an account with a name ────────────────────────────
{
  check('display_name counts', profileHasName(JSON.stringify({ display_name: 'Ann' })));
  check('name counts', profileHasName(JSON.stringify({ name: 'ann' })));
  check('a blank name does not', !profileHasName(JSON.stringify({ name: '   ', display_name: '' })));
  check('a name that is not a string does not', !profileHasName(JSON.stringify({ name: 7, display_name: ['x'] })));
  check('no name field does not', !profileHasName(JSON.stringify({ about: 'hi', picture: 'https://x' })));
  check('bad JSON, not a string, or JSON that is not an object does not',
    !profileHasName('{oops') && !profileHasName(undefined) && !profileHasName('"Ann"') && !profileHasName('null'));
  check('a huge profile is not parsed', !profileHasName(JSON.stringify({ name: 'Ann', about: 'x'.repeat(300_000) })));
}

// ── The count: distinct named authors per guid ───────────────────────────────
{
  const fav = (pubkey, ...guids) => ({ pubkey, tags: guids.map((x) => ['i', `podcast:guid:${x}`]) });
  const counts = countFavorites([fav('a', 's1', 's2'), fav('b', 's1'), fav('c', 's1', 's2'), fav('nameless', 's1', 's2')], new Set(['a', 'b', 'c']));
  equal('every named author counts once per guid; an unnamed one never', [...counts.entries()].sort(), [['s1', 3], ['s2', 2]]);
}

// ── The medium split ─────────────────────────────────────────────────────────
equal('music is Music; musicL and publisher are neither; anything else, and none, is Podcasts',
  ['music', 'MUSIC', 'musicL', 'publisher', 'podcast', 'video', 'audiobook', '', undefined, 7].map(mostFavoritedSide),
  ['music', 'music', null, null, 'podcasts', 'podcasts', 'podcasts', 'podcasts', 'podcasts', 'podcasts']);

// ── The Podcasts cut ─────────────────────────────────────────────────────────
{
  const rows = (...counts) => counts.map((count, i) => ({ count, title: `Show ${String(i).padStart(2, '0')}` }));
  const cut = (...counts) => podcastsMostFavorited(rows(...counts)).map((r) => r.count);
  equal('under 10 at 2 people: all of them, high to low; a show with 1 never', cut(2, 5, 1, 3), [5, 3, 2]);
  equal('exactly 10 at 2: all 10', cut(2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 1), [4, 4, 3, 3, 3, 2, 2, 2, 2, 2]);
  equal('11 at 2: the minimum goes to 3 and every 2 drops', cut(2, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4), [4, 4, 3, 3, 3]);
  equal('ties across the cut all drop: 3 at 5, then 9 at 4 is 12, so only the 5s stay', cut(5, 5, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4), [5, 5, 5]);
  equal('11 tied at 2: empty', cut(2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2), []);
  equal('none: empty', cut(), []);
  equal('a tie keeps title order', podcastsMostFavorited([{ count: 3, title: 'b' }, { count: 3, title: 'A' }, { count: 4, title: 'z' }]).map((r) => r.title), ['z', 'A', 'b']);
}

// ── The Music list ───────────────────────────────────────────────────────────
{
  const rows = (...counts) => counts.map((count, i) => ({ count, title: `Album ${String(i).padStart(3, '0')}` }));
  equal('every album with 2 or more, high to low; 1 never', musicMostFavorited(rows(1, 2, 7, 3, 2)).map((r) => r.count), [7, 3, 2, 2]);
  check('no cut at 10: 30 albums at 2 all list', musicMostFavorited(rows(...Array(30).fill(2))).length === 30);
}

// ── When a new count may replace the last one ────────────────────────────────
{
  const NOW = Date.UTC(2026, 11, 8, 18, 0, 0);
  const H = 60 * 60_000;
  const health = (o = {}) => ({ countedAt: NOW - H, authors: 22, named: 21, eventRelays: 4, profileRelays: 3, ...o });
  const next = (o = {}) => health({ countedAt: NOW, ...o });
  check('the first count replaces nothing and is kept', mostFavoritedMayReplace(null, next(), NOW));
  check('a count that no favorites relay answered is never kept', !mostFavoritedMayReplace(null, next({ eventRelays: 0 }), NOW));
  check('a count that no profile relay answered is never kept (no answer is not "no name")', !mostFavoritedMayReplace(health(), next({ profileRelays: 0, named: 0 }), NOW));
  check('fewer relays and fewer authors: a relay went quiet, so the last count stays', !mostFavoritedMayReplace(health(), next({ eventRelays: 2, authors: 9 }), NOW));
  check('fewer profile relays and fewer names: the last count stays', !mostFavoritedMayReplace(health(), next({ profileRelays: 1, named: 4 }), NOW));
  check('the same relays and fewer authors: people left, so it is kept', mostFavoritedMayReplace(health(), next({ authors: 15, named: 14 }), NOW));
  check('fewer relays but as many authors: kept', mostFavoritedMayReplace(health(), next({ eventRelays: 2 }), NOW));
  check('a last count older than 7 days gives way to a degraded one',
    mostFavoritedMayReplace(health({ countedAt: NOW - MOST_FAVORITED_STALE_MS - 1 }), next({ eventRelays: 1, authors: 3 }), NOW));
}

// ── A stored copy must prove its shape ───────────────────────────────────────
{
  const health = { countedAt: 1, authors: 22, named: 21, eventRelays: 3, profileRelays: 2 };
  const row = { guid: 'g1', id: 7, title: 'Show', author: 'A', image: 'https://i/x.png', medium: 'podcast', count: 3 };
  const copy = { v: MOST_FAVORITED_COPY_VERSION, countedAt: 1, health, podcasts: [row], music: [] };
  equal('a copy comes back as it was stored (through JSON)', parseMostFavoritedCopy(JSON.parse(JSON.stringify(copy))), copy);
  equal('another version, a missing list or bad health is no copy',
    [{ ...copy, v: 0 }, { ...copy, music: null }, { ...copy, health: { ...health, authors: -1 } }, null, 'x', []].map(parseMostFavoritedCopy),
    [null, null, null, null, null, null]);
  equal('a bad row drops and the rest stay; an unknown field is not carried',
    parseMostFavoritedCopy({ ...copy, podcasts: [row, { ...row, id: 0 }, { ...row, count: 1 }, { ...row, guid: '' }, { ...row, image: 7 }, { ...row, pubkey: 'npub1x' }] }).podcasts,
    [row, { ...row, image: undefined }, row].map((r) => JSON.parse(JSON.stringify(r))));
}

// ── What the page takes from the answer ──────────────────────────────────────
{
  const row = { guid: 'g1', id: 7, title: 'Show', count: 3 };
  equal('the page keeps good rows in order and drops the rest', mostFavoritedRows([row, { ...row, id: 'x' }, null, { ...row, guid: 'g2', count: 2 }]),
    [row, { ...row, guid: 'g2', count: 2 }]);
  equal('a list that is not a list is no rows', [mostFavoritedRows(undefined), mostFavoritedRows({ 0: row })], [[], []]);
}

console.log(failures ? `\n${failures} most-favorited check(s) FAILED` : '\nall most-favorited checks pass');
process.exit(failures ? 1 : 0);
