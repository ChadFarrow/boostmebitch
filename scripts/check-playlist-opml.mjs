// Pins the two public OPML lists of playlists and the routes that serve them:
// list A, `buildPlaylistsOpml` and `app/feeds/playlists.opml/route.ts` (every hosted
// playlist), and list B, `buildDirectoryOpml`, `directoryEntry`,
// `lib/community/directory.ts` and `app/feeds/directory.opml/route.ts` (every playlist
// `/playlists` shows, one group per source).
//
// Usage:
//   npm run check:playlistopml
//
// WHY THIS EARNS A CHECK SCRIPT. The address is permanent (Chad, 2026-12-16:
// https://www.boostmebuddy.com/feeds/playlists.opml), and apps and Music Index read it
// to find every playlist this site hosts. Six failures are silent:
//
//  1. A FILE NO APP CAN READ. One `&` in a playlist title, unescaped, makes the whole
//     document invalid XML. Every vector is read back with `parseOpml`, the reader the
//     OPML import uses.
//  2. A SHORT LIST THAT LOOKS WHOLE. `listPlaylists` stops at 200 rows. A list built on
//     it drops the oldest playlists with no sign. The route must use the full read.
//  3. A LIST THAT OUTLIVES A DELETE. The CDN keeps the 200 for a day; only the
//     `community-feeds` tag, which every write drops, makes that safe.
//  4. A SECOND ADDRESS. Any host other than the feed origin must answer 301, as a feed does.
//  5. A PLAYLIST DROPPED FOR ONE BAD MINUTE. In list B only a 410 removes a curated feed
//     (Chad, 2026-12-16). A timeout or a 5xx keeps it, and makes the file short-lived.
//  6. A FILE NOBODY CAN FIND, or a line that names a file that is gone. The routes under
//     app/feeds/, PUBLIC_OPML_LISTS and /llms.txt must name the same files.
//
// The route half is a source scan: the route imports Next and the store, which plain
// Node cannot load. The e2e half (a real server, the local Postgres) is
// `scripts/e2e-playlist-opml.mjs`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parseOpml } from '../lib/feed-xml.ts';
import {
  buildDirectoryOpml, buildOpml, buildPlaylistsOpml, CURATED_GROUP_TITLE, DIRECTORY_OPML_PATH, DIRECTORY_TITLE_MAX, directoryEntry,
  dnsMayPass, madeOnGroupTitle, OPML_DOCS_PATH, PLAYLISTS_OPML_PATH, PUBLIC_OPML_LISTS,
} from '../lib/opml.ts';
import { COMMUNITY_PLAYLIST_APPS } from '../lib/curated-playlists.ts';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg) => console.log(`  ok    ${msg}`);
const check = (name, pass, detail = '') => (pass ? ok(name) : fail(detail ? `${name}: ${detail}` : name));

const ORIGIN = 'https://www.boostmebuddy.com';
const feed = (id) => `${ORIGIN}/feeds/playlists/${id}.xml`;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const DOCS = `${ORIGIN}${OPML_DOCS_PATH}`;
const CREATED = new Date('2026-12-16T12:00:00Z');

// ── The builder: every row, in order, read back by parseOpml ──────────────────
{
  const rows = [
    { feedUrl: feed(A), title: 'Rock & Roll "Live" <2026>' },
    { feedUrl: feed(B), title: '  Two\n lines\tand  tabs ' },
    { feedUrl: feed(C), title: '' },
  ];
  const { xml, written } = buildPlaylistsOpml(rows, { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS });
  const back = parseOpml(xml);
  check('builder: the file parses as OPML', Array.isArray(back), 'parseOpml answered null');
  check('builder: one outline per playlist', written === 3 && back?.length === 3, `written ${written}, read ${back?.length}`);
  check('builder: order kept (the route gives newest first)',
    JSON.stringify(back?.map((o) => o.xmlUrl)) === JSON.stringify([feed(A), feed(B), feed(C)]));
  check('builder: a title with & " < > reads back as written', back?.[0]?.title === 'Rock & Roll "Live" <2026>', back?.[0]?.title);
  check('builder: white space folds to one line', back?.[1]?.title === 'Two lines and tabs', back?.[1]?.title);
  check('builder: a playlist with no title is named by its address', back?.[2]?.title === feed(C), back?.[2]?.title);
  check('builder: head title names the site', xml.includes('<title>Boost Me Buddy playlists</title>'));
  check('builder: every outline is type="rss"', (xml.match(/<outline /g) ?? []).length === 3
    && (xml.match(/<outline type="rss" /g) ?? []).length === 3);
  check('builder: OPML 2.0 with a dateCreated', xml.includes('<opml version="2.0">')
    && xml.includes(`<dateCreated>${CREATED.toUTCString()}</dateCreated>`));
}

// ── The builder: the feed GUID ────────────────────────────────────────────────
{
  const G = '5d2f8b61-0c7a-5e93-b4d1-8a6e2f0c9b37';
  const head = { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS };
  const { xml } = buildPlaylistsOpml([
    { feedUrl: feed(A), title: 'one', guid: G.toUpperCase() },
    { feedUrl: feed(B), title: 'two' },
    { feedUrl: feed(C), title: 'three', guid: 'not a "guid"' },
  ], head);
  check('guid: written as podcast:guid, in lower case', xml.includes(`xmlUrl="${feed(A)}" podcast:guid="${G}"/>`), xml);
  check('guid: an entry with none, or with junk, has no attribute', (xml.match(/podcast:guid=/g) ?? []).length === 1
    && xml.includes(`xmlUrl="${feed(B)}"/>`) && xml.includes(`xmlUrl="${feed(C)}"/>`));
  check('guid: its namespace is declared (an undeclared prefix is not well-formed XML)',
    xml.includes('<opml version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0">'));
  check('guid: the file still reads back whole', parseOpml(xml)?.length === 3);
  check('guid: a file with none declares no namespace (the favorites export)',
    buildPlaylistsOpml([{ feedUrl: feed(A), title: 'one' }], head).xml.includes('<opml version="2.0">'));
}

// ── The builder: no store, no list is still a valid file ──────────────────────
{
  const { xml, written } = buildPlaylistsOpml([], { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS });
  const back = parseOpml(xml);
  check('builder: an empty store gives a valid file with no outline', written === 0 && Array.isArray(back) && back.length === 0);
}

// ── The builder: a repeat and a non-web address are dropped ───────────────────
{
  const { xml, written } = buildPlaylistsOpml([
    { feedUrl: feed(A), title: 'one' },
    { feedUrl: feed(A), title: 'one again' },
    { feedUrl: 'javascript:alert(1)', title: 'bad' },
  ], { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS });
  check('builder: a repeated address is written once', written === 1 && !xml.includes('one again'));
  check('builder: a non-web address is never written', !xml.includes('javascript:'));
}

// ── The route: a source scan ──────────────────────────────────────────────────
{
  const routePath = `app${PLAYLISTS_OPML_PATH}/route.ts`;
  let src = '';
  try {
    src = readFileSync(routePath, 'utf8');
  } catch {
    fail(`no route at ${routePath}: PLAYLISTS_OPML_PATH and the route folder must agree`);
  }
  if (src) {
    ok(`route: ${routePath} serves PLAYLISTS_OPML_PATH`);
    const body = src.slice(src.indexOf('export async function GET'));
    const at = (needle) => body.indexOf(needle);
    check('route: rateLimit is the first line of GET, before the switch',
      at('rateLimit(') > 0 && at('rateLimit(') < at('COMMUNITY_FEEDS_ON'));
    check('route: any other host answers 301 to the feed origin, before the store is read',
      /NextResponse\.redirect\(`\$\{COMMUNITY_FEED_ORIGIN\}/.test(body) && /,\s*301\)/.test(body)
      && at('301') < at('listPlaylistFeedRows('));
    check('route: any query answers 301 to the bare path (a query would skip the CDN copy)',
      /new URL\(req\.url\)\.search !== ''/.test(body)
      && /NextResponse\.redirect\(`\$\{COMMUNITY_FEED_ORIGIN\}\$\{here\.pathname\}`, 301\)/.test(body));
    check('route: the list is the FULL read, never listPlaylists (200 rows)',
      body.includes('listPlaylistFeedRows(') && !/listPlaylists\(/.test(src));
    check('route: a 200 carries COMMUNITY_OPML_HEADERS (the CDN copy every write drops)',
      body.includes('headers: COMMUNITY_OPML_HEADERS'));
    check("route: each entry carries the row's STORED feed GUID", body.includes('guid: p.podcastGuid'));
    check('route: built with buildPlaylistsOpml', body.includes('buildPlaylistsOpml('));
  }
}

// ── The store read: every live row, no limit, no songs ───────────────────────
{
  const src = readFileSync('lib/community/store.ts', 'utf8');
  const start = src.indexOf('export async function listPlaylistFeedRows');
  const fn = start < 0 ? '' : src.slice(start, src.indexOf('\n}\n', start));
  check('store: listPlaylistFeedRows exists', !!fn);
  check('store: it reads live rows only', /deleted_at is null/.test(fn));
  check('store: it has no limit', !/\blimit\b/i.test(fn), 'a cap drops the oldest playlists from the file');
  check('store: it never selects songs', !/songs/.test(fn));
}

// ── The headers: the OPML type and the feeds' CDN tag ─────────────────────────
{
  const src = readFileSync('lib/community/feed-cdn.ts', 'utf8');
  const start = src.indexOf('export const COMMUNITY_OPML_HEADERS');
  const block = start < 0 ? '' : src.slice(start, src.indexOf('as const;', start));
  check('headers: COMMUNITY_OPML_HEADERS exists', !!block);
  check('headers: it spreads COMMUNITY_FEED_HEADERS (the cache rules and the tag)', block.includes('...COMMUNITY_FEED_HEADERS'));
  check("headers: content-type is 'text/x-opml'", /'content-type': 'text\/x-opml; charset=utf-8'/.test(block));
  check("headers: the tag every write drops is 'community-feeds'",
    /COMMUNITY_FEEDS_CDN_TAG = 'community-feeds'/.test(src) && /'Vercel-Cache-Tag': COMMUNITY_FEEDS_CDN_TAG/.test(src));
}

// ── List B: the grouped builder ───────────────────────────────────────────────
{
  const groups = [
    { title: madeOnGroupTitle('Boost Me Buddy'), entries: [{ feedUrl: feed(A), title: 'Ours & yours' }] },
    { title: madeOnGroupTitle('v4vmusic.com'), entries: [{ feedUrl: 'https://v4vmusic.com/playlist/x.xml?a=1&b=2', title: 'V "4" V' }] },
    { title: 'Empty <source>', entries: [] },
    { title: CURATED_GROUP_TITLE, entries: [{ feedUrl: feed(B), title: 'Curated' }, { feedUrl: feed(A), title: 'repeat of A' }] },
  ];
  const { xml, written } = buildDirectoryOpml(groups, { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS });
  const back = parseOpml(xml);
  check('directory: the file parses as OPML', Array.isArray(back));
  check('directory: every feed once, a repeat in a later group left out', written === 3 && back?.length === 3
    && !xml.includes('repeat of A'), `written ${written}`);
  check('directory: an address with & reads back whole', back?.[1]?.xmlUrl === 'https://v4vmusic.com/playlist/x.xml?a=1&b=2');
  const folders = [...xml.matchAll(/<outline text="([^"]*)" title="[^"]*"\/?>/g)].map((m) => m[1]);
  check('directory: one folder per group, in order, also an empty one',
    JSON.stringify(folders) === JSON.stringify(['Made on Boost Me Buddy', 'Made on v4vmusic.com', 'Empty &lt;source&gt;', 'Curated music playlists']),
    folders.join(' | '));
  check('directory: each feed sits inside its folder',
    /<outline text="Made on v4vmusic.com" title="Made on v4vmusic.com">\n {6}<outline type="rss" text="V &quot;4&quot; V"/.test(xml));
  check('directory: head title', xml.includes('<title>Boost Me Buddy playlist directory</title>'));
  check("directory: the curated group is 'Curated music playlists' (#913's name)", CURATED_GROUP_TITLE === 'Curated music playlists');
}

// ── List B: what one curated feed's read does (`directoryEntry`) ──────────────
{
  const U = 'https://example.com/p.xml';
  const vec = [
    ['a 410 drops out', { status: 410 }, null, false],
    ['a 200 is listed under its channel title', { status: 200, title: '  The\n Title ' }, 'The Title', false],
    ['a 200 with no title is listed under its address', { status: 200 }, U, false],
    ['no answer at all keeps it, degraded', null, U, true],
    ['a 500 keeps it, degraded', { status: 500 }, U, true],
    ['a 503 keeps it, degraded', { status: 503 }, U, true],
    ['a 429 keeps it, degraded', { status: 429 }, U, true],
    ['a 408 keeps it, degraded', { status: 408 }, U, true],
    ['a 404 keeps it, not degraded (only a 410 drops a feed)', { status: 404 }, U, false],
    // A refused address never reads: degraded would rebuild the file every minute, for good.
    ['an address safeFetch refuses keeps it, not degraded', { refused: true }, U, false],
    ['a title is cut at DIRECTORY_TITLE_MAX characters', { status: 200, title: 'ü'.repeat(DIRECTORY_TITLE_MAX * 50) }, 'ü'.repeat(DIRECTORY_TITLE_MAX), false],
  ];
  for (const [name, read, title, degraded] of vec) {
    const r = directoryEntry(U, read);
    const got = r.entry ? r.entry.title : null;
    check(`entry: ${name}`, got === title && r.degraded === degraded && (!r.entry || r.entry.feedUrl === U),
      `title ${JSON.stringify(got)}, degraded ${r.degraded}`);
  }
}

// ── List B: the feed GUID, and a DNS server that did not answer ───────────────
{
  const U = 'https://example.com/p.xml';
  const G = '5d2f8b61-0c7a-5e93-b4d1-8a6e2f0c9b37';
  const e = directoryEntry(U, { status: 200, title: 'T', guid: G.toUpperCase() }).entry;
  const { xml } = buildDirectoryOpml([{ title: 'Made on X', entries: [e] }], { siteName: 'Boost Me Buddy', created: CREATED, docs: DOCS });
  check("directory: an entry carries its feed's GUID, lower case, with the namespace declared",
    xml.includes(`xmlUrl="${U}" podcast:guid="${G}"/>`) && xml.includes('xmlns:podcast='), xml);
  const title = directoryEntry(U, { status: 200, title: 'x" podcast:guid="y' }).entry;
  const trick = buildDirectoryOpml([{ title: 'Made on X', entries: [title] }], { siteName: 'B', created: CREATED, docs: DOCS }).xml;
  check('directory: a title cannot write the attribute', !trick.includes(' podcast:guid="') && !trick.includes('xmlns:podcast='));
  const codes = ['EAI_AGAIN', 'ETIMEOUT', 'ESERVFAIL', 'ENOTFOUND', 'ENODATA'].map((code) => dnsMayPass(Object.assign(new Error('dns'), { code })));
  check('dns: a server that did not answer may pass; "no such name" may not',
    JSON.stringify(codes) === JSON.stringify([true, true, true, false, false]), JSON.stringify(codes));
  check('dns: a refusal with no DNS cause (a private host) may not pass', !dnsMayPass(undefined) && !dnsMayPass(new Error('x')));
  const guard = readFileSync('lib/safe-fetch.ts', 'utf8');
  check('dns: safeFetch keeps the DNS error as the cause of its refusal',
    /\(unresolvable host\): \$\{host\}`, \{ cause: e \}\)/.test(guard));
}

// ── List B: the route and the outside reads, a source scan ────────────────────
{
  const routePath = `app${DIRECTORY_OPML_PATH}/route.ts`;
  let src = '';
  try {
    src = readFileSync(routePath, 'utf8');
  } catch {
    fail(`no route at ${routePath}: DIRECTORY_OPML_PATH and the route folder must agree`);
  }
  if (src) {
    const body = src.slice(src.indexOf('export async function GET'));
    const at = (needle) => body.indexOf(needle);
    check('directory route: rateLimit is the first line of GET, before the switch',
      at('rateLimit(') > 0 && at('rateLimit(') < at('COMMUNITY_FEEDS_ON'));
    check('directory route: another host answers 301 before any read',
      /,\s*301\)/.test(body) && at('301') < at('listPlaylistFeedRows(') && at('301') < at('outsideDirectory('));
    check('directory route: any query answers 301 to the bare path',
      /new URL\(req\.url\)\.search !== ''/.test(body)
      && /NextResponse\.redirect\(`\$\{COMMUNITY_FEED_ORIGIN\}\$\{here\.pathname\}`, 301\)/.test(body));
    check("directory route: each hosted entry carries the row's stored GUID", body.includes('guid: p.podcastGuid'));
    check('directory route: the store is read AFTER the outside feeds (a delete during a slow build must not come back)',
      at('await outsideDirectory(') > 0 && at('await outsideDirectory(') < at('await listPlaylistFeedRows(') && !body.includes('Promise.all'));
    check("directory route: the store half is list A's full read", body.includes('listPlaylistFeedRows(') && !/listPlaylists\(/.test(src));
    check('directory route: the hosted group comes first, then the outside groups',
      at('madeOnGroupTitle(BRANDS.buddy.displayName)') > 0 && at('madeOnGroupTitle(BRANDS.buddy.displayName)') < at('...outside.groups'));
    check('directory route: a 200 carries communityDirectoryHeaders, of the outside half and the found half',
      body.includes('headers: communityDirectoryHeaders(outside.degraded, found.keepSeconds)'));
    check('directory route: the found playlists go between the apps and the curated group, by the rule of /playlists',
      body.includes('groupFound(') && body.includes('[hosted, ...outside.groups.slice(0, -1), ...foundGroups, ...outside.groups.slice(-1)]')
      && readFileSync('components/playlists-page.tsx', 'utf8').includes('groupFound('));
    check('directory route: the found half is asked before the store is read', at('foundDirectory()') > 0 && at('await finding') < at('await listPlaylistFeedRows('));
  }
  const dir = readFileSync('lib/community/directory.ts', 'utf8');
  check('outside: one group per COMMUNITY_PLAYLIST_APPS entry, then the curated group',
    /for \(const app of COMMUNITY_PLAYLIST_APPS\)/.test(dir) && dir.includes('madeOnGroupTitle(app.name)')
    && dir.indexOf('COMMUNITY_PLAYLIST_APPS)') < dir.indexOf('title: CURATED_GROUP_TITLE'));
  const foundFn = dir.slice(dir.indexOf('export async function foundDirectory'));
  check('found: with every switch off it answers before it asks anything',
    /^export async function foundDirectory\(\): Promise<FoundDirectory> \{\n  if \(!anyCollectOn\(collectSwitches\(process\.env\)\)\) return \{ rows: \[\], keepSeconds: null \};/.test(foundFn));
  check('found: it reads publicCollection, never the collector itself', foundFn.includes('publicCollection()') && !/collectedPlaylists|collectAdminList|from '\.\/collect'/.test(dir));
  check('outside: every read goes through safeFetch, never a bare fetch', /safeFetch\(/.test(dir) && !/(^|[^.\w])fetch\(/m.test(dir));
  check('outside: every body is read capped (a feed by its head only)',
    /readBytesUpTo\(res, FEED_HEAD_BYTES\)/.test(dir) && /readCappedText\(res, PUBLISHER_MAX_BYTES\)/.test(dir)
    && !/\.text\(\)|\.json\(\)|\.arrayBuffer\(\)/.test(dir));
  check('outside: the publisher feed adds at most MAX_CURATED_ENTRIES', /findTags\([^)]*\{ max: MAX_CURATED_ENTRIES \}\)/.test(dir));
  check('outside: an entry is kept or dropped only by directoryEntry', /directoryEntry\(/.test(dir));
  const budget = Number(/const BUILD_BUDGET_MS = ([\d_]+);/.exec(dir)?.[1]?.replace(/_/g, ''));
  const maxDur = Number(/export const maxDuration = (\d+);/.exec(src)?.[1]) * 1000;
  check(`outside: one build has a budget (${budget} ms) well under the route's maxDuration (${maxDur} ms)`,
    budget > 0 && maxDur > 0 && budget + 10_000 <= maxDur);
  check('outside: every read takes its timeout from the budget', (dir.match(/readTimeout\(deadline\)/g) ?? []).length === 2
    && !/AbortSignal\.timeout\(FEED_READ_MS\)/.test(dir));
  check('outside: a DNS failure that may pass is not a refusal', /startsWith\('unsafe fetch url'\) && !dnsMayPass\(e\.cause\)/.test(dir));
  check("outside: the GUID is the feed's own, read off its channel", dir.includes("guid: extractText(channel, 'podcast:guid')"));
  check('outside: a safeFetch refusal is `refused`, not a failed read', /isRefusal\(e\) \? \{ refused: true \} : null/.test(dir));
  check('the apps the file groups are the ones /playlists groups', COMMUNITY_PLAYLIST_APPS.length >= 2
    && COMMUNITY_PLAYLIST_APPS.every((a) => madeOnGroupTitle(a.name) === `Made on ${a.name}`));
  const cdn = readFileSync('lib/community/feed-cdn.ts', 'utf8');
  const start = cdn.indexOf('export function communityDirectoryHeaders');
  const fn = start < 0 ? '' : cdn.slice(start, cdn.indexOf('\n}\n', start));
  check('directory headers: the OPML headers (type and tag), an hour on the CDN, a minute when degraded',
    fn.includes('...COMMUNITY_OPML_HEADERS') && /degraded \? 'max-age=60' : 'max-age=3600'/.test(fn));
}

// ── The head: what the file is, and where its docs are ───────────────────────
{
  const { xml } = buildPlaylistsOpml([{ feedUrl: feed(A), title: 'one' }], { siteName: 'A -- B -', created: CREATED, docs: DOCS });
  const head = xml.slice(xml.indexOf('<head>'), xml.indexOf('</head>'));
  check('head: <docs> names the address that explains the file', head.includes(`<docs>${DOCS}</docs>`), head);
  const comment = /<!--([\s\S]*?)-->/.exec(head)?.[1] ?? '';
  check('head: a comment says what the file is', /^ Every public music playlist/.test(comment), head);
  check('head: the comment holds no "--" and does not end in "-" (either one breaks the XML)', comment && !comment.includes('--') && !comment.endsWith('-'), comment);
  check('head: the file still reads back whole', parseOpml(xml)?.length === 1);
  const dir = buildDirectoryOpml([{ title: 'Made on X', entries: [{ feedUrl: feed(A), title: 'one' }] }], { siteName: 'B', created: CREATED, docs: DOCS }).xml;
  check('head: the directory has both too', dir.includes(`<docs>${DOCS}</docs>`) && /<!-- Every music playlist [^>]*-->/.test(dir), dir);
  const own = buildOpml([{ url: feed(A), title: 'one' }], { title: 'favorites', created: CREATED }).xml;
  check('head: a favorites export has neither', !own.includes('<docs>') && !own.includes('<!--'));
}

// ── Every place that names the files names the same ones ─────────────────────
{
  const routes = readdirSync('app/feeds').filter((d) => d.endsWith('.opml') && existsSync(`app/feeds/${d}/route.ts`))
    .map((d) => `/feeds/${d}`).sort();
  const same = (list) => JSON.stringify([...new Set(list)].sort()) === JSON.stringify(routes);
  check(`discovery: found the OPML routes (${routes.join(', ')})`, routes.length > 0);
  check('discovery: PUBLIC_OPML_LISTS names every OPML route, and no other', same(PUBLIC_OPML_LISTS.map((l) => l.path)));
  const llms = readFileSync('app/llms.txt/route.ts', 'utf8');
  const named = [...llms.matchAll(/\$\{COMMUNITY_FEED_ORIGIN\}(\/feeds\/[a-z-]+\.opml)/g)].map((m) => m[1]);
  check('discovery: /llms.txt names every OPML route on the feed origin, and no other', same(named), named.join(', ') || '(none)');
  check('discovery: /llms.txt says to start from the first of PUBLIC_OPML_LISTS',
    llms.split('\n').some((l) => l.includes(PUBLIC_OPML_LISTS[0].path) && l.includes('Start from this file')));
  for (const word of ['xmlUrl', 'podcast:guid', 'type="rss"']) check(`discovery: /llms.txt explains ${word}`, llms.includes(word));
  check('discovery: OPML_DOCS_PATH is a route', existsSync(`app${OPML_DOCS_PATH}/route.ts`));
  const page = readFileSync('app/playlists/page.tsx', 'utf8');
  check('discovery: /playlists writes PUBLIC_OPML_LISTS as <link rel="alternate" type="text/x-opml">',
    page.includes('PUBLIC_OPML_LISTS') && /OPML_LISTS\.map\(\(l\) => \(\s*<link [^>]*rel="alternate" type="text\/x-opml"/.test(page));
}

// ── The module must stay loadable under plain Node ─────────────────────────
{
  const path = 'lib/opml.ts';
  const problems = importFreeProblems(path);
  if (problems.length) { failures += 1; explainImportFree(path, problems); }
  else ok(`${path} has no imports`);
}

if (failures) {
  console.error(`\n${failures} playlist OPML check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll playlist OPML checks passed (lists A and B).');
