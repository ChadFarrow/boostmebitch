// `npm run check:demuadmin` — the DeMu section of /admin (lib/demu-admin.ts):
// which albums it lists and in what order. It runs the REAL module and the REAL
// mark (lib/demu-generators.ts) under plain Node, so both must stay import-free.
import { demuCheckGroups } from '../lib/demu-admin.ts';
import { demuGenMark } from '../lib/demu-generators.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── Which albums: only the `check` mark, read from the text ─────────────────
{
  const albums = [
    { id: 1, title: 'Tool Album', author: 'A' },
    { id: 2, title: 'Platform Album' },
    { id: 3, title: 'Check Album', author: 'C' },
    { id: 4, title: 'Not In The Read' },
    { id: 5, title: 'Blank Text' },
    { id: 6, title: 'No Text' },
  ];
  const texts = new Map([
    [1, 'Sovereign Feeds'],
    [2, 'Podhome'],
    [3, 'Blubrry PowerPress/11.9.5'],
    [5, '   '],
    [6, ''],
  ]);
  const got = demuCheckGroups(albums, texts, demuGenMark);
  const want = [
    { generator: '', albums: [{ id: 5, title: 'Blank Text' }, { id: 6, title: 'No Text' }] },
    { generator: 'Blubrry PowerPress/11.9.5', albums: [{ id: 3, title: 'Check Album', author: 'C' }] },
  ];
  if (same(got, want)) ok('a tool or platform text is not listed; a blank text is the group ""; a feed the read does not name is left out');
  else fail('the check albums', got);
}

// ── The mark comes from the text, not from the stored genMark ───────────────
{
  const albums = [{ id: 7, title: 'Stale Mark', genMark: 'check' }];
  const got = demuCheckGroups(albums, new Map([[7, 'Music Side Project v2']]), demuGenMark);
  if (same(got, [])) ok('an album whose text now matches a tool line is not listed, whatever its stored mark says');
  else fail('the mark is read from the text', got);
}

// ── Order: most albums first, then text; albums by title, then id ───────────
{
  const albums = [
    { id: 30, title: 'beta' },
    { id: 10, title: 'Alpha' },
    { id: 20, title: 'alpha' },
    { id: 40, title: 'Zed' },
    { id: 50, title: 'Only' },
    { id: 60, title: 'Other' },
    { id: 10, title: 'Alpha' },
  ];
  const texts = new Map([
    [30, 'Gen X'], [10, 'Gen X'], [20, 'Gen X'],
    [40, 'Gen B'],
    [50, 'Gen A'], [60, 'Gen A'],
  ]);
  const got = demuCheckGroups(albums, texts, demuGenMark);
  const order = got.map((g) => `${g.generator}:${g.albums.map((a) => a.id).join(',')}`);
  const want = ['Gen X:10,20,30', 'Gen A:50,60', 'Gen B:40'];
  if (same(order, want)) ok('groups by count then text; albums by title (any case), then id; a repeated album counts once');
  else fail('the order', order);
}

// ── The text is trimmed before it groups and before the mark ────────────────
{
  const got = demuCheckGroups(
    [{ id: 1, title: 'A' }, { id: 2, title: 'B' }],
    new Map([[1, 'Gen Q '], [2, ' Gen Q']]),
    demuGenMark,
  );
  if (same(got, [{ generator: 'Gen Q', albums: [{ id: 1, title: 'A' }, { id: 2, title: 'B' }] }])) {
    ok('" Gen Q" and "Gen Q " are one group');
  } else fail('the text is trimmed', got);
}

// ── The modules must stay loadable under plain Node ─────────────────────────
for (const path of ['lib/demu-admin.ts', 'lib/demu-generators.ts']) {
  const problems = importFreeProblems(path);
  if (problems.length) {
    explainImportFree(path, problems);
    failures++;
  } else ok(`${path} is import-free`);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
