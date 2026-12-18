// Pins the public OPML list of hosted playlists: `buildPlaylistsOpml` (lib/opml.ts)
// and the route that serves it, `app/feeds/playlists.opml/route.ts` (list A).
//
// Usage:
//   npm run check:playlistopml
//
// WHY THIS EARNS A CHECK SCRIPT. The address is permanent (Chad, 2026-12-16:
// https://www.boostmebuddy.com/feeds/playlists.opml), and apps and Music Index read it
// to find every playlist this site hosts. Four failures are silent:
//
//  1. A FILE NO APP CAN READ. One `&` in a playlist title, unescaped, makes the whole
//     document invalid XML. Every vector is read back with `parseOpml`, the reader the
//     OPML import uses.
//  2. A SHORT LIST THAT LOOKS WHOLE. `listPlaylists` stops at 200 rows. A list built on
//     it drops the oldest playlists with no sign. The route must use the full read.
//  3. A LIST THAT OUTLIVES A DELETE. The CDN keeps the 200 for a day; only the
//     `community-feeds` tag, which every write drops, makes that safe.
//  4. A SECOND ADDRESS. Any host other than the feed origin must answer 301, as a feed does.
//
//  5. A FILE NOBODY CAN FIND, or a line that names a file that is gone. The routes under
//     app/feeds/, PUBLIC_OPML_LISTS (`/playlists`) and /llms.txt must name the same files.
//
// The route half is a source scan: the route imports Next and the store, which plain
// Node cannot load. The e2e half (a real server, the local Postgres) is
// `scripts/e2e-playlist-opml.mjs`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parseOpml } from '../lib/feed-xml.ts';
import { buildOpml, buildPlaylistsOpml, OPML_DOCS_PATH, PLAYLISTS_OPML_PATH, PUBLIC_OPML_LISTS } from '../lib/opml.ts';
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

// ── The head: what the file is, and where its docs are ───────────────────────
{
  const { xml } = buildPlaylistsOpml([{ feedUrl: feed(A), title: 'one' }], { siteName: 'A -- B -', created: CREATED, docs: DOCS });
  const head = xml.slice(xml.indexOf('<head>'), xml.indexOf('</head>'));
  check('head: <docs> names the address that explains the file', head.includes(`<docs>${DOCS}</docs>`), head);
  const comment = /<!--([\s\S]*?)-->/.exec(head)?.[1] ?? '';
  check('head: a comment says what the file is', /^ Every public music playlist/.test(comment), head);
  check('head: the comment holds no "--" and does not end in "-" (either one breaks the XML)', comment && !comment.includes('--') && !comment.endsWith('-'), comment);
  check('head: the file still reads back whole', parseOpml(xml)?.length === 1);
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
console.log('\nAll playlist OPML checks passed.');
