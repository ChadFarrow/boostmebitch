// Pins the playlist header's RSS control (#717, 35c13aed) with no browser, so
// `npm run check` — and through it the review gate's checks.sh — fails if a
// playlist writes its raw feed address out again instead of one RSS tile.
//
// Chad, 2026-11-25 on beta and again 2026-11-28 on the live site of a Homegrown
// Hits playlist: "showing the RSS feed instead of it just being a copy RSS
// button", and "all the community playlists are that way". The header rendered
// `<FeedAddress>` (the address as a link, with its own COPY) under every
// playlist's title, and the RSS tile beside SHARE was gated BETA ONLY. It was
// fixed twice — #674 on beta, then #717 on main — so it is a CLAUDE.md hot spot.
// `e2e:playlistrss` pins the rendered page, but it needs a built server and
// Chrome, so no check ran it. This one reads the source instead.
//
// FOUR PARTS.
//
// 1. A SOURCE SCAN, as an ALLOWLIST of reads. Every read of a podcast's feed
//    URL (`<…>podcast.url`, `podcast?.url`) in the playlist header's folders is
//    listed below, line by line, with what it is for. A read that is not listed
//    fails: if it renders the address, it is the #717 bug; if it does not, add
//    its line to `LISTED_READS` with the reason. A denylist of names would pass
//    the same bug under a new name — the old `<FeedAddress>` read the URL as
//    `httpUrl(podcast.url)` and rendered an alias, so no pattern for
//    `{podcast.url}` would have seen it. A listed read that is gone fails too,
//    so the list cannot rot into a list of nothing.
//    Then the tile itself: `CopyRssButton` exists once, its ONLY gate is
//    `!isPlaylistMedium(podcast)` (the bug's gate was `IS_BETA`), its URL goes
//    through `httpUrl`, it wears the RSS mark, and it is rendered once, right
//    after SHARE, with nothing between them that could hide it.
//    LIMIT: a read through another name (`p.url` of a Podcast) is not seen.
//    The page-level guarantee stays `e2e:playlistrss`.
//
// 2. THE FAIL-BEFORE PROOF, inside the check. The scan runs on the pre-#717
//    bytes (`scripts/fixtures/pre-717-*.tsx.txt`, from
//    `git show 35c13aed^:components/lists/…`, verbatim; `.txt` so tsconfig's
//    `**/*.tsx` does not compile them) and MUST report the bug's two faults.
//    Then five mutations of the LIVE header — a renamed address component, the
//    beta gate back, a raw URL, the share mark, the tile off its place — must
//    each fail. A mutation whose anchor text is not found fails the check: a
//    vector that changes nothing proves nothing.
//
// 3. THE TILE RULE, as a pure function over the REAL `lib/util.ts`:
//    `isPlaylistMedium(podcast) ? httpUrl(podcast.url) : null` — the expression
//    half 1 holds `CopyRssButton` to, so this is not a copy that can drift. The
//    vectors are e2e:playlistrss's playlists. `naive()` is the tile production
//    showed before #717: none.
//
// 4. SHARE beside it, as a pure function over the REAL `showShareUrl`: a
//    playlist with no guid copies this site's `/?playlist=<feed url>`, and that
//    link reads back to its feed through the page's own `readPlaylistParam`
//    (Chad, 2026-12-04). Every one of `COMMUNITY_PLAYLIST_URLS` is a vector.
//    `e2e:playlistrss` copies the link from the rendered tile.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { httpUrl, isPlaylistMedium, readPlaylistParam, showShareUrl } from '../lib/util.ts';
import { COMMUNITY_PLAYLIST_URLS } from '../lib/curated-playlists.ts';
import { replayVectors } from './replay-vectors.mjs';

let failures = 0;
const fail = (msg) => { console.error('  ✗ ' + msg); failures++; };
const ok = (msg) => console.log('  ok    ' + msg);

const ROOT = new URL('..', import.meta.url).pathname;
const HEADER = 'components/lists/episode-list.tsx';
// The playlist header lives in components/lists; a playlist page could grow
// under app/playlists. components/community is the MAKER's flow, where
// playlist-published.tsx shows the maker the address of what they just
// published, on purpose (#717 kept it).
const SCAN_DIRS = ['components/lists', 'app/playlists'];

/** Every listed read: file, the trimmed line, how many reads it holds, why. */
const LISTED_READS = [
  [HEADER, 'url={httpUrl(podcast.url)}', 1, 'CopyRssButton: the address goes to the clipboard, never onto the page'],
  [HEADER, "feedUrl: podcast.url ?? '',", 1, 'a playlist page request'],
  [HEADER, "if (!episodes.length && d.podcast.url && d.podcast.medium !== 'publisher') {", 1, 'the first playlist page load, and the question whether a show with no episodes was deleted'],
  [HEADER, 'const p = await loadPlaylistPage({ feedUrl: d.podcast.url }).catch((e) => { if (isList) throw e; return null; });', 1, 'the first playlist page load'],
  [HEADER, '{data.podcast.isPreview && (isNostrPlaylistRef(data.podcast.url) ? (', 1, 'the NOSTR ONLY stamp: a prefix test, nothing of the URL is rendered'],
  ['components/lists/moved-offer.tsx', 'const host = hostLabel(c.podcast.url);', 1, 'a moved feed: the HOST only'],
  ['components/lists/moved-offer.tsx', '{c.podcast.title} — {c.podcast.author} · {hostLabel(c.podcast.url)}', 1, 'a moved feed: the HOST only'],
  ['components/lists/moved-offer.tsx', 'aria-label={`Replace with ${c.podcast.title} on ${hostLabel(c.podcast.url)}`}', 1, 'a moved feed: the HOST only'],
  // #674 (playlist-zap-maker) is held for Chad, who merges it himself, so no gate
  // runs on it: listed now, or its merge turns main red. A file that is not
  // there is skipped, so this line asks nothing of main until then.
  ['components/lists/playlist-zap.tsx', 'if (!COMMUNITY_PLAYLISTS_ON || !communityIdFromFeedUrl(podcast.url)) return null;', 1, 'the ZAP finds the maker from the community id; nothing of the URL is rendered'],
];

const READ = /\bpodcast\??\.url\b/g;

/** Comments out, line structure kept, so a line number still points home. */
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
  .replace(/(^|\s)\/\/.*$/gm, '$1');

/**
 * The scan, over `files` (path -> source). Returns `{ kind, msg }` problems:
 * `read` (an unlisted read), `gone` (a listed read missing), `tile` (no or two
 * `CopyRssButton`), `gate`, `raw-url`, `mark`, `place`.
 */
function scan(files) {
  const problems = [];
  const p = (kind, msg) => problems.push({ kind, msg });

  const listed = new Map(LISTED_READS.map(([f, line, n]) => [`${f}\n${line}`, n]));
  const seen = new Map();
  for (const [file, src] of files) {
    stripComments(src).split('\n').forEach((raw, i) => {
      const n = (raw.match(READ) ?? []).length;
      if (!n) return;
      const line = raw.trim();
      const key = `${file}\n${line}`;
      seen.set(key, (seen.get(key) ?? 0) + n);
      if (!listed.has(key)) {
        p('read', `${file}:${i + 1} reads a playlist's feed URL and is not in LISTED_READS: ${line}\n`
          + '          If it puts the address on the page, that is the #717 bug (docs/feeds.md, "A playlist\'s own RSS address").\n'
          + '          If it does not, add the line to LISTED_READS with what it is for.');
      }
    });
  }
  for (const [key, n] of listed) {
    const [file, line] = key.split('\n');
    if (!files.has(file)) continue;
    const got = seen.get(key) ?? 0;
    if (got !== n) p('gone', `${file}: the listed read \`${line}\` is there ${got} time(s), not ${n} — update LISTED_READS`);
  }

  const header = files.get(HEADER);
  if (header == null) { p('tile', `${HEADER} is missing`); return problems; }
  const code = stripComments(header);
  const defs = code.match(/function CopyRssButton\(/g) ?? [];
  if (defs.length !== 1) { p('tile', `${HEADER} defines CopyRssButton ${defs.length} times, not once`); return problems; }
  const body = code.slice(code.indexOf('function CopyRssButton(')).split(/\n}\n/)[0];
  const gates = [...body.matchAll(/if \(([^\n]*)\) return null;/g)].map((m) => m[1].trim());
  if (!gates.length) p('gate', 'CopyRssButton has no gate: an album or a podcast would get an RSS tile');
  for (const g of gates) {
    if (g !== '!isPlaylistMedium(podcast)') {
      p('gate', `CopyRssButton is gated on \`${g}\`. Its only gate is \`!isPlaylistMedium(podcast)\`: every playlist, any host, every deploy (#717; the bug was IS_BETA)`);
    }
  }
  if (!/url=\{httpUrl\(podcast\.url\)\}/.test(body)) p('raw-url', 'CopyRssButton does not pass `url={httpUrl(podcast.url)}`: a `?playlist=` link supplies that string, and a `javascript:` one must reach no clipboard');
  if (!/word="RSS"/.test(body) || !/icon=\{<RssIcon\b/.test(body)) p('mark', 'CopyRssButton must say RSS and wear `<RssIcon>`: with the share mark, it and SHARE read as two SHARE buttons');
  const renders = code.match(/<CopyRssButton\b/g) ?? [];
  if (renders.length !== 1) p('place', `${HEADER} renders <CopyRssButton> ${renders.length} times, not once`);
  else if (!/<ShareButton podcast=\{data\.podcast\} \/>\s*<CopyRssButton podcast=\{data\.podcast\} \/>/.test(code)) {
    p('place', '<CopyRssButton podcast={data.podcast} /> is not right after <ShareButton podcast={data.podcast} />, with nothing between them');
  }
  return problems;
}

const walk = (rel) => {
  let names;
  try { names = readdirSync(join(ROOT, rel)); } catch { return []; }
  return names.flatMap((n) => {
    const r = `${rel}/${n}`;
    if (statSync(join(ROOT, r)).isDirectory()) return walk(r);
    return /\.(ts|tsx)$/.test(n) ? [r] : [];
  });
};
const liveFiles = new Map(SCAN_DIRS.flatMap(walk).map((r) => [r, readFileSync(join(ROOT, r), 'utf8')]));

// ---------------------------------------------------------------------------
console.log('\nThe live playlist header writes no feed address and has one RSS tile');
// ---------------------------------------------------------------------------
{
  const problems = scan(liveFiles);
  for (const x of problems) fail(`[${x.kind}] ${x.msg}`);
  if (!problems.length) ok(`${liveFiles.size} files in ${SCAN_DIRS.join(', ')}: ${LISTED_READS.filter(([f]) => liveFiles.has(f)).length} listed reads, no other; CopyRssButton gated on the medium only, through httpUrl, after SHARE`);
}

// ---------------------------------------------------------------------------
console.log('\nThe scan fails on the code before #717 (35c13aed^)');
// ---------------------------------------------------------------------------
{
  const fx = (name) => readFileSync(join(ROOT, 'scripts/fixtures', name), 'utf8');
  const before = new Map([
    [HEADER, fx('pre-717-episode-list.tsx.txt')],
    ['components/lists/feed-address.tsx', fx('pre-717-feed-address.tsx.txt')],
  ]);
  const problems = scan(before);
  const has = (kind, re) => problems.some((x) => x.kind === kind && re.test(x.msg));
  if (has('read', /^components\/lists\/feed-address\.tsx:\d+ /)) ok('<FeedAddress> (feed-address.tsx) reads the feed URL and is caught');
  else fail(`the scan does not catch <FeedAddress> in the pre-#717 code: ${JSON.stringify(problems)}`);
  if (has('gate', /IS_BETA/)) ok('the BETA ONLY gate on CopyRssButton is caught');
  else fail(`the scan does not catch the IS_BETA gate in the pre-#717 code: ${JSON.stringify(problems)}`);
  if (has('raw-url', /./)) ok('the raw `url={podcast.url ?? null}` is caught');
  else fail(`the scan does not catch the raw URL in the pre-#717 code: ${JSON.stringify(problems)}`);
}

// ---------------------------------------------------------------------------
console.log('\nEach way of bringing the bug back into the LIVE header fails');
// ---------------------------------------------------------------------------
{
  const live = liveFiles.get(HEADER) ?? '';
  const mutations = [
    {
      label: 'an address component under a new name',
      from: 'function ShareButton(',
      to: 'function PlaylistAddress({ podcast }: { podcast: Podcast }) {\n  const href = httpUrl(podcast.url);\n  return href ? <a href={href}>{href}</a> : null;\n}\n\nfunction ShareButton(',
      kind: 'read',
    },
    { label: 'the beta gate back on the tile', from: 'if (!isPlaylistMedium(podcast)) return null;', to: 'if (!IS_BETA || !isPlaylistMedium(podcast)) return null;', kind: 'gate' },
    { label: 'the raw URL on the tile', from: 'url={httpUrl(podcast.url)}', to: 'url={podcast.url ?? null}', kind: 'raw-url' },
    { label: 'the share mark on the tile', from: 'icon={<RssIcon className="w-4 h-4" />}', to: '', kind: 'mark' },
    { label: 'the tile behind a condition', from: '<CopyRssButton podcast={data.podcast} />', to: '{IS_BETA && <CopyRssButton podcast={data.podcast} />}', kind: 'place' },
  ];
  for (const m of mutations) {
    const at = live.split(m.from).length - 1;
    if (at !== 1) { fail(`"${m.label}": its anchor \`${m.from}\` is in ${HEADER} ${at} times, not once — the vector proves nothing until it is updated`); continue; }
    const files = new Map(liveFiles);
    files.set(HEADER, live.replace(m.from, m.to));
    const problems = scan(files);
    if (problems.some((x) => x.kind === m.kind)) ok(`"${m.label}" is caught (${m.kind})`);
    else fail(`"${m.label}" passes the scan: ${JSON.stringify(problems)}`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nWhich playlists get an RSS tile, and what it copies');
// ---------------------------------------------------------------------------
{
  const real = (podcast) => (isPlaylistMedium(podcast) ? httpUrl(podcast.url) : null);
  const naive = () => null; // production before #717: the tile was BETA ONLY
  const GH = 'https://raw.githubusercontent.com/ChadFarrow/chadf-musicl-playlists/refs/heads/main/docs/HGH-hitsgiving-2026-playlist.xml';
  const HOSTED = 'https://www.boostmebitch.com/feeds/playlists/11111111-2222-4333-8444-555555555555.xml';
  const V4V = 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml';
  const vectors = [
    { label: 'a GitHub-hosted list, medium as PI spells it (musicl)', kind: 'tile', args: [{ medium: 'musicl', url: GH, podcastGuid: 'g1' }], expect: GH },
    { label: 'a list this site hosts (musicL)', kind: 'tile', args: [{ medium: 'musicL', url: HOSTED, podcastGuid: 'g2' }], expect: HOSTED },
    { label: 'a third-party list with no Podcast Index guid', kind: 'tile', args: [{ medium: 'musicL', url: V4V }], expect: V4V },
    { label: 'a podcastL list over http', kind: 'tile', args: [{ medium: 'podcastL', url: 'http://example.com/p.xml' }], expect: 'http://example.com/p.xml' },
    { label: 'a playlist with no feed URL', kind: 'tile', args: [{ medium: 'musicL' }], expect: null, alsoNaive: true },
    { label: 'a playlist whose URL is javascript:', kind: 'tile', args: [{ medium: 'musicL', url: 'javascript:alert(1)' }], expect: null, alsoNaive: true },
    { label: 'an album', kind: 'tile', args: [{ medium: 'music', url: 'https://example.com/album.xml' }], expect: null, alsoNaive: true },
    { label: 'a podcast', kind: 'tile', args: [{ medium: 'podcast', url: 'https://example.com/show.xml' }], expect: null, alsoNaive: true },
  ];
  for (const v of vectors) {
    const got = real(...v.args);
    if (got === v.expect) ok(`${v.label}: ${got === null ? 'no tile' : 'copies the feed URL'}`);
    else fail(`${v.label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(v.expect)}`);
  }
  const invoke = (which, v) => {
    try { return JSON.stringify((which === 'real' ? real : naive)(...v.args)); } catch (e) { return `throw ${e.message}`; }
  };
  replayVectors({ vectors, invoke, fail });
}

// ---------------------------------------------------------------------------
console.log('\nWhat SHARE copies on a playlist: this site\'s page, also with no guid');
// ---------------------------------------------------------------------------
// Chad, 2026-12-04, on "Nostr Gang" (a v4vmusic.com playlist Podcast Index does
// not hold, so its record has no guid): "these v4vmusic playlist need a share
// link for them on bmb with a bmb link". The header showed FAV and RSS only,
// because `showShareUrl` returned null without a guid. It now writes
// `/?playlist=<feed url>`, which `readPlaylistParam` reads back as that feed URL
// and `<HomePage>` restores through `/api/playlist`. The REAL `showShareUrl`, on
// a stubbed origin; every one of `COMMUNITY_PLAYLIST_URLS` (17 v4vmusic.com
// playlists on 2026-12-04, four of them on ericpp.github.io and cdn.kolomona.com) is a vector
// with no guid, and each link must round-trip to its own URL. `naive()` is the
// builder before this: no guid, no link.
{
  const ORIGIN = 'https://www.boostmebitch.com';
  const BUDDY = 'https://www.boostmebuddy.com';
  const withOrigin = (origin, fn) => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
    globalThis.window = { location: { origin } };
    try { return fn(); } finally {
      if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window;
    }
  };
  const real = (origin, show, episodeGuid, startSec) => withOrigin(origin, () => showShareUrl(show, episodeGuid, startSec));
  // Before 2026-12-04: the guid line alone.
  const naive = (origin, show, episodeGuid) => {
    if (!show?.podcastGuid) return null;
    const u = new URL('/', origin);
    u.searchParams.set(isPlaylistMedium(show) ? 'playlist' : 'podcast', show.podcastGuid);
    if (episodeGuid) u.searchParams.set('episode', episodeGuid);
    return u.toString();
  };
  const page = (origin, value) => `${origin}/?playlist=${encodeURIComponent(value).replace(/%20/g, '+')}`;
  const V4V = 'https://v4vmusic.com/playlist/508a029b-020f-4334-9704-e0a9a5f800fb.xml';
  const vectors = [
    ...COMMUNITY_PLAYLIST_URLS.map((u) => ({
      label: `no guid: ${new URL(u).host} …${new URL(u).pathname.slice(-28)}`,
      args: [ORIGIN, { medium: 'musicL', url: u, isPreview: true }], expect: page(ORIGIN, u), roundTrip: u,
    })),
    { label: 'no guid, on Buddy: Buddy\'s origin', args: [BUDDY, { medium: 'musicL', url: V4V }], expect: page(BUDDY, V4V), roundTrip: V4V },
    { label: 'no guid, medium as PI spells it (musicl)', args: [ORIGIN, { medium: 'musicl', url: V4V }], expect: page(ORIGIN, V4V), roundTrip: V4V },
    { label: 'no guid, a podcastL list', args: [ORIGIN, { medium: 'podcastL', url: 'https://example.com/p.xml' }], expect: page(ORIGIN, 'https://example.com/p.xml'), roundTrip: 'https://example.com/p.xml' },
    { label: 'no guid, an empty guid', args: [ORIGIN, { medium: 'musicL', url: V4V, podcastGuid: '' }], expect: page(ORIGIN, V4V), roundTrip: V4V },
    { label: 'no guid, spaces round the URL: written trimmed', args: [ORIGIN, { medium: 'musicL', url: `  ${V4V}\n` }], expect: page(ORIGIN, V4V), roundTrip: V4V },
    { label: 'no guid, a URL with ? & =: encoded, one parameter', args: [ORIGIN, { medium: 'musicL', url: 'https://example.com/p.xml?a=1&b=2' }], expect: page(ORIGIN, 'https://example.com/p.xml?a=1&b=2'), roundTrip: 'https://example.com/p.xml?a=1&b=2' },
    // A guid always wins: the link every other playlist has had since 2026-11-20.
    { label: 'a guid wins over the URL', args: [ORIGIN, { medium: 'musicL', url: V4V, podcastGuid: 'g-1' }], expect: `${ORIGIN}/?playlist=g-1`, alsoNaive: true },
    { label: 'a guid with an episode', args: [ORIGIN, { medium: 'musicL', url: V4V, podcastGuid: 'g-1' }, 'item-1'], expect: `${ORIGIN}/?playlist=g-1&episode=item-1`, alsoNaive: true },
    // No link where the restore would land somewhere else, or on nothing.
    { label: 'no guid, an episode: no link (the restore finds an episode by PI id)', args: [ORIGIN, { medium: 'musicL', url: V4V }, 'item-1'], expect: null, alsoNaive: true },
    { label: 'no guid, a moment: no link', args: [ORIGIN, { medium: 'musicL', url: V4V }, 'item-1', 90], expect: null, alsoNaive: true },
    { label: 'no guid, javascript: URL', args: [ORIGIN, { medium: 'musicL', url: 'javascript:alert(1)' }], expect: null, alsoNaive: true },
    { label: 'no guid, no URL', args: [ORIGIN, { medium: 'musicL' }], expect: null, alsoNaive: true },
    { label: 'no guid, an album (no restore by URL)', args: [ORIGIN, { medium: 'music', url: 'https://example.com/a.xml' }], expect: null, alsoNaive: true },
    { label: 'no guid, a podcast', args: [ORIGIN, { medium: 'podcast', url: 'https://example.com/s.xml' }], expect: null, alsoNaive: true },
    { label: 'no guid, no medium (the boost notes\' shape)', args: [ORIGIN, { url: V4V }], expect: null, alsoNaive: true },
    { label: 'no show', args: [ORIGIN, undefined], expect: null, alsoNaive: true },
  ];
  // The vectors come FROM the list, so a playlist added or removed there is
  // covered with no edit here. Only an empty import would prove nothing.
  if (!COMMUNITY_PLAYLIST_URLS.length) fail('COMMUNITY_PLAYLIST_URLS is empty: the no-guid vectors above test nothing');
  for (const v of vectors) {
    const got = real(...v.args);
    if (got !== v.expect) { fail(`${v.label}: got ${JSON.stringify(got)}, expected ${JSON.stringify(v.expect)}`); continue; }
    if (v.roundTrip) {
      // The page's own reader, on the link's own parameter.
      const back = readPlaylistParam(new URL(got).searchParams.get('playlist'));
      if (back?.feedUrl !== v.roundTrip || new URL(got).origin !== v.args[0]) {
        fail(`${v.label}: the link reads back as ${JSON.stringify(back)} on ${new URL(got).origin}, not the feed ${v.roundTrip}`);
        continue;
      }
    }
    ok(`${v.label}: ${got === null ? 'no link' : v.roundTrip ? 'the page, read back to its feed' : 'the guid link'}`);
  }
  const invoke = (which, v) => {
    try { return JSON.stringify((which === 'real' ? real : naive)(...v.args)); } catch (e) { return `throw ${e.message}`; }
  };
  replayVectors({ vectors, invoke, fail });
}

if (failures) {
  console.error(`\n${failures} playlist RSS check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll playlist RSS checks passed.');
