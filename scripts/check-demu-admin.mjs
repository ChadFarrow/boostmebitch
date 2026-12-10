// `npm run check:demuadmin` — the DeMu section of /admin and Chad's red X's
// (lib/demu-admin.ts): how generator tags group, which albums an X hides from
// /demu, and what the admin list shows. It runs the REAL module with the REAL
// code lists (lib/demu-generators.ts) under plain Node, so both must stay
// import-free. It also holds the table text in lib/demu-hides-store.ts equal to
// the copy in scripts/community-schema.sql.
//
// Until 2026-12-01 (#756) this pinned `demuCheckGroups`, a list of only the texts
// no code line named. Chad then asked for every tag, each with a box that hides
// (Chad, 2026-12-01: "list all the generators that you find and then I click a
// box, puts a red X in the box to hide"), so those vectors went with it.
import { readFileSync } from 'node:fs';
import {
  applyDemuHides, demuAdminList, demuAlbumKey, demuPlainText, demuPlatformGroups, demuTagGroup, withoutTrailingVersion, DEMU_PLATFORM_APPS, DEMU_TEXT_MAX,
} from '../lib/demu-admin.ts';
import { DEMU_PLATFORM_GENERATORS, DEMU_TOOL_GENERATORS, generatorMatches } from '../lib/demu-generators.ts';
import { demuAppOf, demuPlatformOf } from '../lib/demu.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg, got) => {
  failures++;
  console.log(`  FAIL ${msg}${got === undefined ? '' : `\n       got: ${JSON.stringify(got)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const LINES = [...DEMU_TOOL_GENERATORS, ...DEMU_PLATFORM_GENERATORS];
const groupOf = (g) => demuTagGroup(g, LINES, generatorMatches);
const NONE = { tags: new Set(), albums: new Set() };

// ── Grouping: every tag on the 2026-12-01 DeMu read, and the versions ───────
// The 26 texts of agent-dispatcher/handoffs/2026-12-01-demu-generators.csv.
{
  const vectors = [
    ['Music Side Project Studio', 'music side project', 'Music Side Project'],
    ['MSP 2.0 - Music Side Project Studio', 'music side project', 'Music Side Project'],
    ['Sovereign Feeds', 'sovereign feeds', 'Sovereign Feeds'],
    ['Podhome (https://www.podhome.fm)', 'podhome', 'Podhome'],
    ['Handcrafted by Christian Leuenberg from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted from Demu Open Source Template v0.1.1 by The Ohm', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted by Tjunta from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted by Brrreadfan from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted by Peter Horvath from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted by Miško Námorník from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted from Demu Open Source Template v0.1.1 by Briz', 'demu open source template', 'Demu Open Source Template'],
    ['Handcrafted by Rollz McGuyver from Demu Open Source Template v0.1.1', 'demu open source template', 'Demu Open Source Template'],
    ["Modified by Robert Willey from Sir Spencer's Demu Open Source Template v0.1.1", 'demu open source template', 'Demu Open Source Template'],
    ['Sunami', 'sunami', 'Sunami'],
    // Not "Sovereign Feeds": no line names it, and the words differ.
    ['sovereign-music-feed-generator', 'sovereign-music-feed-generator', 'sovereign-music-feed-generator'],
    ['Sats and Steel - Sir Libre', 'sats and steel - sir libre', 'Sats and Steel - Sir Libre'],
    ['Bobcat Feeder v1.00', 'bobcat feeder', 'Bobcat Feeder'],
    ['Them', 'them', 'Them'],
    ['Music Index Studio 0.1.0-rc.32', 'music index studio', 'Music Index Studio'],
    ['IndieSats', 'indiesats', 'IndieSats'],
    ['Castopod - https://castopod.org/', 'castopod - https://castopod.org/', 'Castopod - https://castopod.org/'],
    ['v4vmusic-com', 'v4vmusic-com', 'v4vmusic-com'],
    ['Blubrry Account Management: https://www.blubrry.com/', 'blubrry account management', 'Blubrry Account Management'],
    ['Dave Jones (by hand)', 'dave jones (by hand)', 'Dave Jones (by hand)'],
    ['', '', ''],
    // Versions of one tool are one group, so an X hides the next version too.
    ['Bobcat Feeder v2.0', 'bobcat feeder', 'Bobcat Feeder'],
    ['bobcat feeder V1.01', 'bobcat feeder', 'bobcat feeder'],
    ['Blubrry PowerPress/11.9.2', 'blubrry powerpress', 'Blubrry PowerPress'],
    ['Blubrry PowerPress/11.9.5', 'blubrry powerpress', 'Blubrry PowerPress'],
    ['Some Tool (v1.2.3)', 'some tool', 'Some Tool'],
    ['Some Tool 1.2.3-beta.4', 'some tool', 'Some Tool'],
    ['Music Index Studio 0.2.0', 'music index studio', 'Music Index Studio'],
    // A plain number is not a version; a text that is only a version stays itself.
    ['Studio 2', 'studio 2', 'Studio 2'],
    ['1.0', '1.0', '1.0'],
    // "MSP" is a whole word: MSPodcaster is not MSP.
    ['MSPodcaster 1.0', 'mspodcaster', 'MSPodcaster'],
    // Capitals and spaces do not split a group.
    ['  SUNAMI  ', 'sunami', 'SUNAMI'],
    ['   ', '', ''],
  ];
  let bad = 0;
  for (const [text, key, label] of vectors) {
    const got = groupOf(text);
    if (got.key !== key || got.label !== label) {
      bad++;
      fail(`group of ${JSON.stringify(text)}: want ${JSON.stringify({ key, label })}`, got);
    }
  }
  if (!bad) ok(`${vectors.length} tags group as listed (code lines first, then the text without its trailing version)`);
}

// ── A feed author's text is plain text: no control or bidi characters, capped ─
{
  const evil = demuPlainText('Tool‮evil\u0000\nname⁦x');
  if (evil === 'Tool evil name x') ok('control and bidi characters become one space');
  else fail('control and bidi characters', evil);
  const long = demuPlainText('x'.repeat(5000));
  if (long.length === DEMU_TEXT_MAX) ok(`a text is cut at ${DEMU_TEXT_MAX}`);
  else fail('the length cap', long.length);
  if (demuPlainText(undefined) === '' && demuPlainText(42) === '') ok('a missing or non-text value is ""');
  else fail('a non-text value');
  const html = groupOf('<img src=x onerror=alert(1)>');
  if (html.label === '<img src=x onerror=alert(1)>') ok('markup stays as text (React escapes it; nothing parses it)');
  else fail('markup is kept as text', html);
  if (withoutTrailingVersion('  v1.0  ') === 'v1.0') ok('a text that is only a version stays itself');
  else fail('only a version', withoutTrailingVersion('  v1.0  '));
  const hidden = demuPlainText('a\u061cb\u200bc\u2028d\u2029e\u2060f\ufeffg\u200eh');
  if (hidden === 'a b c d e f g h') ok('the Arabic letter mark, zero-width, separator and BOM characters become one space');
  else fail('invisible characters', JSON.stringify(hidden));
  if (demuPlainText('👨\u200d👩\u200d👧') === '👨\u200d👩\u200d👧') ok('a zero-width joiner stays (emoji sequences need it)');
  else fail('the zero-width joiner');
  // A cut between the halves of a pair, or a lone half, would make Postgres store
  // U+FFFD in its place: the saved key would never match, and the X never applies.
  const emoji = demuPlainText('x'.repeat(DEMU_TEXT_MAX - 1) + '😀');
  if (emoji === 'x'.repeat(DEMU_TEXT_MAX - 1)) ok('the cap never splits a surrogate pair (the emoji goes whole)');
  else fail('the cap split a pair', emoji.length, JSON.stringify(emoji.slice(-2)));
  const lone = demuPlainText('a\ud800b\udc00c😀');
  if (lone === 'a\ufffdb\ufffdc😀') ok('a lone surrogate becomes U+FFFD, a pair stays');
  else fail('lone surrogates', JSON.stringify(lone));
  const tagKey = groupOf('y'.repeat(DEMU_TEXT_MAX - 1) + '😀').key;
  if (tagKey === 'y'.repeat(DEMU_TEXT_MAX - 1)) ok('a tag key never ends in half a pair');
  else fail('tag key split a pair', tagKey.length);
}

// ── Album keys: the guid in lower case, else the PI id ───────────────────────
{
  const a = demuAlbumKey({ id: 1, podcastGuid: 'AC746D09-7C3B-5BCD-B28A-F12D6456CA8F' });
  const b = demuAlbumKey({ id: 2 });
  const c = demuAlbumKey({ id: 3, podcastGuid: '  ' });
  if (a === 'ac746d09-7c3b-5bcd-b28a-f12d6456ca8f' && b === 'id:2' && c === 'id:3') ok('album key: lower-case guid, else id:<n>');
  else fail('album keys', [a, b, c]);
  const d = demuAlbumKey({ id: 4, podcastGuid: 'G'.repeat(DEMU_TEXT_MAX - 1) + '😀' });
  const e = demuAlbumKey({ id: 5, podcastGuid: 'g\ud800' });
  if (d === 'g'.repeat(DEMU_TEXT_MAX - 1) && e === 'g\ufffd') ok('album key: never half a pair, a lone half is U+FFFD (Postgres stores the same)');
  else fail('album key surrogates', d.length, JSON.stringify(e));
  const decoy = demuAlbumKey({ id: 9, podcastGuid: 'ID:2' });
  if (decoy === 'id:9' && decoy !== b) ok('a guid written as "id:<n>" keys by its own id, so it never shares another album\'s key');
  else fail('the id: decoy', decoy);
}

// ── Which albums /demu serves ────────────────────────────────────────────────
const ALBUMS = [
  { id: 1, title: 'MSP One', podcastGuid: 'G-1' },
  { id: 2, title: 'MSP Two', podcastGuid: 'g-2' },
  { id: 3, title: 'Bobcat Old', podcastGuid: 'g-3' },
  { id: 4, title: 'Bobcat New', podcastGuid: 'g-4' },
  { id: 5, title: 'No Tag', podcastGuid: 'g-5' },
  { id: 6, title: 'No Guid' },
  { id: 7, title: 'Not In Read', podcastGuid: 'g-7' },
  { id: 8, title: 'Sunami', podcastGuid: 'g-8', author: 'S' },
];
const TEXTS = new Map([
  [1, 'Music Side Project Studio'],
  [2, 'MSP 2.0 - Music Side Project Studio'],
  [3, 'Bobcat Feeder v1.00'],
  [4, 'Bobcat Feeder v2.0'],
  [5, ''],
  [6, 'Sunami'],
  [8, 'Sunami'],
]);
const tagKeyOf = (id) => {
  const t = TEXTS.get(id);
  return t === undefined ? undefined : groupOf(t).key;
};
const ids = (list) => list.map((a) => a.id);
{
  if (applyDemuHides(ALBUMS, NONE, tagKeyOf) === ALBUMS) ok('no X: the roster goes out as it is');
  else fail('no X changes nothing');

  const tag = applyDemuHides(ALBUMS, { tags: new Set(['bobcat feeder']), albums: new Set() }, tagKeyOf);
  if (same(ids(tag), [1, 2, 5, 6, 7, 8])) ok('a tag X hides every version of the tool (v1.00 and v2.0)');
  else fail('a tag X', ids(tag));

  const album = applyDemuHides(ALBUMS, { tags: new Set(), albums: new Set(['g-1', 'id:6']) }, tagKeyOf);
  if (same(ids(album), [2, 3, 4, 5, 7, 8])) ok('an album X hides by its lower-case guid ("G-1"), or by id:<n> with no guid');
  else fail('an album X', ids(album));

  const blank = applyDemuHides(ALBUMS, { tags: new Set(['']), albums: new Set() }, tagKeyOf);
  if (same(ids(blank), ids(ALBUMS))) ok('no tag X can hide a blank or unread tag');
  else fail('a blank tag key hides nothing', ids(blank));

  const both = applyDemuHides(ALBUMS, { tags: new Set(['music side project', 'sunami']), albums: new Set(['g-5']) }, tagKeyOf);
  if (same(ids(both), [3, 4, 7])) ok('tag and album X\'s together; "MSP 2.0 - …" is in the Music Side Project group');
  else fail('tag and album X\'s', ids(both));
}

// ── The admin list ───────────────────────────────────────────────────────────
{
  const hides = { tags: new Set(['bobcat feeder']), albums: new Set(['g-8', 'g-3']) };
  const saved = [
    { kind: 'tag', key: 'bobcat feeder', label: 'Bobcat Feeder' },
    { kind: 'album', key: 'g-8', label: 'Sunami' },
    { kind: 'album', key: 'g-3', label: 'Bobcat Old' },
    { kind: 'tag', key: 'gone tool', label: 'Gone Tool' },
    { kind: 'album', key: 'g-99', label: 'Gone Album' },
  ];
  const list = demuAdminList([...ALBUMS, ALBUMS[0]], TEXTS, hides, groupOf, saved);
  const shape = list.groups.map((g) => `${g.key}|${g.label}|${g.hidden}|${g.albums.map((a) => `${a.id}${a.hidden ? 'x' : ''}`).join(',')}`);
  const want = [
    '||false|5,7',
    'bobcat feeder|Bobcat Feeder|true|4,3x',
    'music side project|Music Side Project|false|1,2',
    'sunami|Sunami|false|6,8x',
  ];
  if (same(shape, want)) ok('every tag is listed (approved ones too); blank and unread texts are one group ""; most albums first, then label; albums by title; a repeated album counts once');
  else fail('the admin groups', shape);

  const served = applyDemuHides(ALBUMS, hides, tagKeyOf);
  if (list.shown === served.length && list.shown + list.hidden === ALBUMS.length) ok(`shown (${list.shown}) equals what /api/demu serves; shown + hidden = every album`);
  else fail('the counts', { shown: list.shown, hidden: list.hidden, served: served.length });

  const msp = list.groups.find((g) => g.key === 'music side project');
  if (same(msp.texts, [{ text: 'MSP 2.0 - Music Side Project Studio', count: 1 }, { text: 'Music Side Project Studio', count: 1 }])) ok('a group names each exact text with its count');
  else fail('the texts of a group', msp.texts);

  if (same(list.orphans.map((o) => o.key), ['gone tool', 'g-99'])) ok('a saved X that names no tag or album on the list is an orphan, so its X can still come off');
  else fail('the orphans', list.orphans);

  const author = list.groups.find((g) => g.key === 'sunami').albums.find((a) => a.id === 8);
  if (author.author === 'S' && !('author' in list.groups[0].albums[0])) ok('an author is carried only when there is one');
  else fail('the author field', author);
}

// ── The table text is the same in the code and in community-schema.sql ──────
{
  const norm = (s) => s.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  const src = readFileSync(new URL('../lib/demu-hides-store.ts', import.meta.url), 'utf8');
  const sql = readFileSync(new URL('./community-schema.sql', import.meta.url), 'utf8');
  const m = src.match(/export const DEMU_HIDES_SCHEMA = `([\s\S]*?)`;/);
  if (!m) fail('lib/demu-hides-store.ts has no DEMU_HIDES_SCHEMA literal');
  else if (!norm(sql).includes(norm(m[1]))) fail('scripts/community-schema.sql does not carry DEMU_HIDES_SCHEMA word for word');
  else ok('DEMU_HIDES_SCHEMA and scripts/community-schema.sql are the same text');
}

// ── The modules must stay loadable under plain Node ─────────────────────────
for (const path of ['lib/demu-admin.ts', 'lib/demu-generators.ts']) {
  const problems = importFreeProblems(path);
  if (problems.length) {
    explainImportFree(path, problems);
    failures++;
  } else ok(`${path} is import-free`);
}

// ── A hosting platform's tag group gets no tag box (New music tab) ───────────
// The New music list keeps every host: on 2026-12-08 its Wavlake group held 808
// of 1,000 albums, so one tag X there would hide most of /music. Album X's only.
{
  const groups = [
    { key: 'wavlake', albums: [{ id: 1 }, { id: 2 }] },
    { key: 'fountain', albums: [{ id: 3 }] },
    { key: 'music side project', albums: [{ id: 4 }] },
    { key: 'mixed', albums: [{ id: 5 }, { id: 6 }] },
    { key: '', albums: [{ id: 7 }] },
    { key: 'empty', albums: [] },
    { key: 'epoch', albums: [{ id: 8 }] },
    { key: 'unknown app', albums: [{ id: 9 }] },
  ];
  const appOf = new Map([[1, 'wavlake'], [2, 'wavlake'], [3, 'fountain'], [4, 'msp'], [5, 'wavlake'], [6, undefined], [7, 'podhome'], [8, 'epoch']]);
  const got = [...demuPlatformGroups(groups, appOf)].sort();
  if (same(got, ['epoch', 'fountain', 'wavlake'])) ok('platform groups: every album on Wavlake, Fountain, Podhome or Epoch; a mixed, blank, empty or unknown group keeps its box');
  else fail('platform groups', got);

  // DEMU_PLATFORM_APPS is the `app` side of lib/demu.ts's platform rule
  // (`demuPlatformOf`): a feed that rule calls a platform must wear an app in the
  // set, and a tool's feed must not. A new platform there fails here first.
  const rows = [
    { generator: 'Wavlake', url: 'https://wavlake.com/feed/music/x' },
    { generator: 'Fountain', url: 'https://feeds.fountain.fm/x' },
    { generator: 'Podhome', url: 'https://serve.podhome.fm/rss/x' },
    { generator: '', url: 'https://epochradio.com/feeds/x.xml' },
    { generator: 'Music Side Project Studio', url: 'https://example.com/x.xml' },
    { generator: 'Sovereign Feeds', url: 'https://example.com/y.xml' },
  ];
  const drift = rows.filter((r) => (demuPlatformOf(r) !== null) !== DEMU_PLATFORM_APPS.has(demuAppOf(r.generator, r.url)))
    .map((r) => [r.generator, demuPlatformOf(r), demuAppOf(r.generator, r.url)]);
  if (drift.length === 0) ok('DEMU_PLATFORM_APPS agrees with demuPlatformOf: the 4 platforms in, the tools out');
  else fail('DEMU_PLATFORM_APPS and demuPlatformOf disagree', drift);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall ok');
