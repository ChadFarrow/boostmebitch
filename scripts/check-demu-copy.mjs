// `npm run check:democopy` — the saved copy of the /demu roster and of the New music list
// (lib/demu-copy.ts): what a stored value must prove before a visitor sees it, and when the
// roster needs a refresh. The REAL module, so it must stay import-free.
import {
  DEMU_COPY_MAX_AGE_MS, demuCopyIsBetter, demuCopyKey, demuCopyOf, demuListChanged, demuMaySave, demuMemoryAfterRebuild, demuRefreshDue, NEW_MUSIC_COPY, parseDemuCopy,
  rosterWithoutMemory, RUNTIME_CACHE_ITEM_MAX,
} from '../lib/demu-copy.ts';
import { NEW_MUSIC_MAX } from '../lib/demu.ts';
import { demuKnownIn, demuKnownOut } from '../lib/demu-new.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (msg, cond, got) => (cond ? ok(msg) : fail(msg, got));

const problems = importFreeProblems('lib/demu-copy.ts');
if (problems.length) fail(explainImportFree('lib/demu-copy.ts', problems));
else ok('lib/demu-copy.ts is import-free');

const NOW = Date.UTC(2026, 11, 2, 11, 0, 0);
const H = 60 * 60_000;
const album = (id, extra = {}) => ({ id, title: `Album ${id}`, medium: 'music', podcastGuid: `g-${id}`, ...extra });
const STATE = {
  albums: [album(1), album(2)],
  texts: new Map([[1, 'Sovereign Feeds'], [2, '']]),
  builtAt: NOW - H,
  checkedAt: NOW - 60_000,
  build: 'aaa',
  done: new Map([[9, NOW - H]]),
  tries: new Map([[8, 3]]),
  known: new Map([['g-1', { listed: 0, seen: 5, tracks: new Map([['g1', 7], ['a2', 7]]) }]]),
};
// A store keeps JSON, so every vector goes through it.
const stored = (patch = {}) => ({ ...JSON.parse(JSON.stringify(demuCopyOf(STATE, demuKnownOut))), ...patch });
const parse = (v) => parseDemuCopy(v, NOW, demuKnownIn);

// ── A copy comes back as it was saved ────────────────────────────────────────
{
  const got = parse(stored());
  check('a saved roster comes back whole: albums, texts, times, build', !!got
    && JSON.stringify(got.albums) === JSON.stringify(STATE.albums)
    && got.texts.get(1) === 'Sovereign Feeds' && got.texts.get(2) === ''
    && got.builtAt === STATE.builtAt && got.checkedAt === STATE.checkedAt && got.build === 'aaa', got);
  check('the new-feed check\'s memory comes back, so no feed is looked up twice',
    got?.done.get(9) === NOW - H && got?.tries.get(8) === 3, got);
  check('and what was seen of each album', same([...(got?.known.get('g-1')?.tracks ?? [])], [['g1', 7], ['a2', 7]]) && got.known.get('g-1').seen === 5, got);
  const before = parse(stored({ known: undefined }));
  check('a copy from before that memory is still shown, so the deploy that adds it makes nobody wait', before !== null && before.known.size === 0);
  const dated = parse(stored({ albums: [album(1, { seenAt: 1796292000, newTracks: 2 }), album(2)] }));
  check('the date of the newest thing comes back', dated?.albums[0].seenAt === 1796292000 && dated.albums[0].newTracks === 2 && !('seenAt' in dated.albums[1]), dated);
}

// ── What is refused. Each would show a wrong list as a true one ──────────────
for (const [why, v] of [
  ['nothing stored', null],
  ['undefined', undefined],
  ['text in place of an object', 'x'],
  ['another version', stored({ v: 2 })],
  ['no albums: "no DeMu music" is never a copy', stored({ albums: [] })],
  ['albums that are not a list', stored({ albums: {} })],
  ['one row with no id', stored({ albums: [album(1), { ...album(2), id: undefined }] })],
  ['one row with no title', stored({ albums: [album(1), { ...album(2), title: undefined }] })],
  ['a row that is not music (a heart would publish that medium)', stored({ albums: [album(1), album(2, { medium: 'podcast' })] })],
  ['an album with no generator text: a tag X could not hide it', stored({ texts: [[1, 'x']] })],
  ['a text that is not text', stored({ texts: [[1, 'x'], [2, null]] })],
  ['no texts', stored({ texts: undefined })],
  ['a broken memory', stored({ done: [['x', 1]] })],
  ['older than seven days', stored({ builtAt: NOW - DEMU_COPY_MAX_AGE_MS })],
  ['built in the future', stored({ builtAt: NOW + H })],
  ['checked in the future', stored({ checkedAt: NOW + H })],
  ['no build', stored({ build: undefined })],
  ['a guid that is not text: the hide list would throw on it', stored({ albums: [album(1), album(2, { podcastGuid: 7 })] })],
  ['an author that is not text', stored({ albums: [album(1), album(2, { author: {} })] })],
  ['a memory that is not whole', stored({ known: [['g-1', 0]] })],
  ['a date that is not a number: the page sorts by it', stored({ albums: [album(1), album(2, { seenAt: '2026' })] })],
  ['a date of zero', stored({ albums: [album(1), album(2, { seenAt: 0 })] })],
  ['a track count that is not a number', stored({ albums: [album(1), album(2, { newTracks: {} })] })],
  ['a feed address that is not text', stored({ albums: [album(1), album(2, { url: 7 })] })],
]) check(`refused: ${why}`, parse(v) === null, parse(v));
check('an album with no author and no guid is still an album', parse(stored({ albums: [album(1), { id: 2, title: 'x', medium: 'music' }] })) !== null);
check('six days old is still shown', parse(stored({ builtAt: NOW - 6 * 24 * H, checkedAt: NOW - 6 * 24 * H })) !== null);
check('the limit is the seven days #755 allows the CDN', DEMU_COPY_MAX_AGE_MS === 604_800_000);

// ── The check's memory goes with ITS list ────────────────────────────────────
{
  // 7 was added by a check (so it is in `done`); 9 was looked up and is not music.
  const prev = { ...STATE, albums: [album(1), album(7)], done: new Map([[7, NOW], [9, NOW]]), tries: new Map([[8, 3]]) };
  const keys = (m) => [...m.done.keys()];
  const kept = demuMemoryAfterRebuild(prev, new Set([1, 7]), 'aaa');
  check('a rebuild that saw every album keeps the memory', same(keys(kept), [7, 9]) && kept.tries.get(8) === 3, keys(kept));
  const lagged = demuMemoryAfterRebuild(prev, new Set([1]), 'aaa');
  check('an album the check added and PI\'s music list does not have yet is looked up again, or it is off for six hours',
    same(keys(lagged), [9]), keys(lagged));
  const deployed = demuMemoryAfterRebuild(prev, new Set([1, 7]), 'bbb');
  check('another deploy starts with no memory: its rules may say yes where the last one said no', keys(deployed).length === 0 && deployed.tries.size === 0);
  const first = demuMemoryAfterRebuild(null, new Set([1]), 'aaa');
  check('no list before: no memory', keys(first).length === 0 && first.tries.size === 0);
  check('the old list\'s own memory is not changed', prev.done.size === 2 && lagged.done !== prev.done);
}

// ── When a refresh is due ────────────────────────────────────────────────────
const due = (patch, build = 'aaa') => demuRefreshDue({ ...STATE, ...patch }, NOW, build, 6 * H, 5 * 60_000);
check('fresh: nothing to do', due({}) === null);
check('five minutes since the last check: a check', due({ checkedAt: NOW - 5 * 60_000 }) === 'check');
check('six hours since the rebuild: a rebuild', due({ builtAt: NOW - 6 * H }) === 'rebuild');
check('another deploy built it: a rebuild, whatever its age', due({}, 'bbb') === 'rebuild');
check('both due: the rebuild', due({ builtAt: NOW - 6 * H, checkedAt: NOW - H }) === 'rebuild');

// ── Which copy replaces the roster in hand ───────────────────────────────────
const at = (build, builtAt, checkedAt) => ({ build, builtAt, checkedAt });
const better = (copy, mine, build = 'new') => demuCopyIsBetter(copy, mine, build);
check('nothing in hand: any copy, also one from the last deploy', better(at('old', 1, 1), null));
check('an old deploy\'s copy never replaces this deploy\'s roster', !better(at('old', 9, 9), at('new', 1, 1)));
check('this deploy\'s copy replaces an old deploy\'s roster', better(at('new', 1, 1), at('old', 9, 9)));
check('same deploy, rebuilt later: yes', better(at('new', 2, 2), at('new', 1, 9)));
check('same rebuild, checked later: yes', better(at('new', 1, 5), at('new', 1, 4)));
check('the same copy: no', !better(at('new', 1, 4), at('new', 1, 4)));
check('older: no', !better(at('new', 1, 3), at('new', 1, 4)));

// ── When the CDN copy must go ────────────────────────────────────────────────
check('the same ids in another order: no change', !demuListChanged([album(1), album(2)], [album(2), album(1)]));
check('a new date on an album: no change', !demuListChanged([album(1)], [album(1, { newestItemPubdate: 5 })]));
check('an album added', demuListChanged([album(1)], [album(1), album(2)]));
check('an album gone', demuListChanged([album(1), album(2)], [album(1)]));
check('one swapped for another', demuListChanged([album(1)], [album(2)]));
check('a track came: the album goes to the top', demuListChanged([album(1, { seenAt: NOW / 1000 - 90_000 })], [album(1, { seenAt: NOW / 1000 })]));
check('an album got its first date', demuListChanged([album(1)], [album(1, { seenAt: NOW / 1000 })]));
check('a date that moved by minutes is the clock getting finer: no change', !demuListChanged([album(1, { seenAt: 1796292000 })], [album(1, { seenAt: 1796292000 + 1800 })]));
check('an earlier date puts nothing at the top: no change', !demuListChanged([album(1, { seenAt: 1796292000 })], [album(1, { seenAt: 1796000000 })]));

// ── Who may save ────────────────────────────────────────────────────────────
check('the live site, at its own domain, saves', demuMaySave('production', 'app-abc.vercel.app', 'www.boostmebitch.com'));
check('a replaced deploy, opened at its own address, never saves', !demuMaySave('production', 'app-abc.vercel.app', 'app-abc.vercel.app'));
check('its address in capitals is the same address', !demuMaySave('production', 'app-abc.vercel.app', 'APP-abc.vercel.app'));
check('production with no host does not save', !demuMaySave('production', 'app-abc.vercel.app', null));
check('a preview has no other address, so it saves', demuMaySave('preview', 'app-abc.vercel.app', 'app-abc.vercel.app'));
check('off Vercel there is nothing to protect', demuMaySave(undefined, undefined, 'localhost:3000'));

// ── The key ──────────────────────────────────────────────────────────────────
check('production and a preview never share a copy', demuCopyKey('production', 'main') !== demuCopyKey('preview', 'main'));
check('beta and another branch never share a copy', demuCopyKey('preview', 'beta') !== demuCopyKey('preview', 'x'));
check('no environment is its own key', demuCopyKey(undefined, undefined) === 'demu-roster:1:local:none', demuCopyKey(undefined, undefined));

// ── The New music list keeps its copy with the same code ─────────────────────
{
  const list = rosterWithoutMemory({ albums: STATE.albums, texts: STATE.texts, builtAt: NOW - H, build: 'aaa' });
  const saved = JSON.parse(JSON.stringify(demuCopyOf(list, demuKnownOut)));
  const got = parse(saved);
  check('New music: a saved list comes back whole, with the generator texts that a tag X reads', !!got
    && same(got.albums, STATE.albums) && same([...got.texts], [...STATE.texts]) && got.builtAt === NOW - H && got.build === 'aaa', got);
  check('New music: a copy with one album that has no text is refused', parse({ ...saved, texts: [[1, 'x']] }) === null);
  check('New music: a copy with no albums is refused', parse({ ...saved, albums: [] }) === null);
  const keys = [demuCopyKey('production', 'main', NEW_MUSIC_COPY), demuCopyKey('preview', 'main', NEW_MUSIC_COPY), demuCopyKey('preview', 'beta', NEW_MUSIC_COPY), demuCopyKey('production', 'main')];
  check('New music: its key is not DeMu\'s, and production, a preview and beta each have their own', new Set(keys).size === 4, keys);
  // The store keeps no item over 2 MB: the first visitor after each deploy would wait again.
  // A full list with every field about twice as long as the mean of the live one (2026-12-22).
  const long = Array.from({ length: NEW_MUSIC_MAX }, (_, i) => album(8_000_000 + i, {
    podcastGuid: 'bde2ecb1-c5c1-56b3-a42d-a82df7eb4d87', title: 'x'.repeat(50), author: 'x'.repeat(40), image: 'x'.repeat(200), url: 'x'.repeat(200),
    newestItemPubdate: 1797775740, episodeCount: 12, app: 'wavlake', seenAt: 1797775740, newTracks: 2,
  }));
  const big = rosterWithoutMemory({ albums: long, texts: new Map(long.map((a) => [a.id, 'x'.repeat(100)])), builtAt: NOW, build: 'aaa' });
  const bytes = Buffer.byteLength(JSON.stringify(demuCopyOf(big, demuKnownOut)));
  check(`New music: a full list of long rows is under half of the store's limit (${Math.round(bytes / 1000)} KB)`, bytes < RUNTIME_CACHE_ITEM_MAX / 2, bytes);
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall DeMu copy checks passed');
