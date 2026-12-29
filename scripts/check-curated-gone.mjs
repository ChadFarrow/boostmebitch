// Pins lib/curated-gone.ts: when a playlist of the Community list counts as DELETED by its owner,
// and so leaves /playlists, the search, and the OPML directory.
//
// WHERE THE CASES COME FROM. Chad, 2026-12-29: "If a user deletes a playlist on v4vmusic.com we need
// to remove it from the BMB playlist." / "One was just deleted". "Silvie's Playlist" answered 404 at
// v4vmusic.com while Podcast Index still held a record of it with no title (feed 8138322), and
// www showed that record as a row with no name.
//
// Every answer here is faked, on 127.0.0.1 or as a number: the check never asks a real playlist.
// Four obvious versions are replayed, and each vector must beat at least one of them:
//   anyFailure  "it cannot be read, so it is gone": one bad minute of a host empties the list;
//   any404      "404 is gone": a host that lost a folder or a server takes all its playlists off;
//   only410     what the OPML directory did alone: v4vmusic.com answers 404, so nothing ever left;
//   hostForAll  the host must be well for a 410 too: an owner who deletes the last one keeps it.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { GONE_ASK_MS, PLAYLIST_GONE_TEXT, askFeedStatus, goneFeeds } from '../lib/curated-gone.ts';
import { groupCommunityRows, recordToShow } from '../lib/util.ts';
import { explainImportFree, importFreeProblems } from './import-free.mjs';

let fails = 0;
let count = 0;
const eq = (label, actual, expected) => {
  count++;
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== e) fails++;
  console.log(`  ${a === e ? 'ok  ' : 'FAIL'} ${label}${a === e ? '' : `\n         expected ${e}\n         actual   ${a}`}`);
};

const problems = importFreeProblems('lib/curated-gone.ts');
if (problems.length) { explainImportFree('lib/curated-gone.ts', problems); fails++; }

// ---- 1. the rule -------------------------------------------------------------------------------
console.log('Which answers prove a delete');
const naive = {
  anyFailure: (urls, st) => urls.filter((_, i) => !(st[i] >= 200 && st[i] < 300)),
  any404: (urls, st) => urls.filter((_, i) => st[i] === 404 || st[i] === 410),
  only410: (urls, st) => urls.filter((_, i) => st[i] === 410),
  hostForAll: (urls, st) => urls.filter((u, i) => (st[i] === 404 || st[i] === 410)
    && urls.some((v, k) => st[k] === 200 && new URL(v).host === new URL(u).host)),
};
const A = 'https://a.example/1.xml', B = 'https://a.example/2.xml', C = 'https://a.example/3.xml';
const X = 'https://x.example/1.xml', Y = 'https://x.example/2.xml', LONE = 'https://lone.example/only.xml';
const vectors = [
  ['404, and the host answers for another playlist: gone', { [A]: 404, [B]: 200 }, [A]],
  ['410, and the host answers for another playlist: gone', { [A]: 410, [B]: 200, [C]: 500 }, [A]],
  ['500 stays', { [A]: 500, [B]: 200 }, []],
  ['a timeout, DNS or TLS fault (no status) stays', { [A]: null, [B]: 200 }, []],
  ['403 and 429 stay', { [A]: 403, [B]: 429, [C]: 200 }, []],
  ['all of one host 404: the host is broken, all stay', { [A]: 404, [B]: 404, [C]: 404 }, []],
  ['...and another host is judged for itself', { [A]: 404, [B]: 404, [X]: 404, [Y]: 200 }, [X]],
  ['404 and no answer: the host is not well, so it stays', { [A]: 404, [B]: null }, []],
  ['404 and 500: the same', { [A]: 404, [B]: 500 }, []],
  ['a 410 beside it does not show that the host is well', { [A]: 404, [B]: 410 }, [B]],
  ['all of one host 410: each one is a word of its owner', { [A]: 410, [B]: 410 }, [A, B]],
  ['the only playlist of its host, 404: gone', { [LONE]: 404, [A]: 200 }, [LONE]],
  ['the only playlist of its host, no answer: stays', { [LONE]: null, [A]: 200 }, []],
  ['back again: the address answers, so nothing is gone', { [A]: 200, [B]: 200 }, [], 'all agree'],
];
for (const [label, answers, expected, same] of vectors) {
  const urls = Object.keys(answers), st = Object.values(answers);
  eq(label, [...goneFeeds(urls, st)], expected);
  const wrong = Object.keys(naive).filter((n) => JSON.stringify(naive[n](urls, st)) !== JSON.stringify(expected));
  eq(`  ${same ? 'must still work: every version agrees' : `wrong in: ${wrong.join(', ')}`}`, wrong.length > 0, !same);
}
for (const n of Object.keys(naive)) {
  eq(`${n} fails at least one of them`, vectors.some(([, a, e]) => JSON.stringify(naive[n](Object.keys(a), Object.values(a))) !== JSON.stringify(e)), true);
}
eq('an empty list', [...goneFeeds([], [])], []);

// ---- 2. one address, over HTTP ---------------------------------------------------------------------
console.log('\nHow one address is asked');
const asked = [];
const server = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  const [, head, get] = /^\/(\w+)-(\w+)$/.exec(req.url);
  const say = req.method === 'HEAD' ? head : get;
  if (say === 'hang') return;
  res.writeHead(Number(say)).end();
});
await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
const base = `http://127.0.0.1:${server.address().port}`;
const ask = async (path, ms = 2_000) => {
  asked.length = 0;
  const signal = AbortSignal.timeout(ms);
  const status = await askFeedStatus(`${base}/${path}`, (url, method) => fetch(url, { method, signal }).then((r) => r.status));
  return [status, asked.map((a) => a.split(' ')[0]).join('+')];
};
eq('alive: one HEAD', await ask('200-200'), [200, 'HEAD']);
eq('404: a GET confirms it', await ask('404-404'), [404, 'HEAD+GET']);
eq('410: a GET confirms it', await ask('410-410'), [410, 'HEAD+GET']);
eq('a host whose HEAD lies: the GET counts', await ask('404-200'), [200, 'HEAD+GET']);
eq('a host that knows no HEAD', await ask('405-404'), [404, 'HEAD+GET']);
eq('500 is not asked twice', await ask('500-200'), [500, 'HEAD']);
eq('429 is not asked twice', await ask('429-200'), [429, 'HEAD']);
eq('a host that hangs: no status', await ask('hang-hang', 150), [null, 'HEAD']);
eq('404, then it hangs: no status, so no proof', await ask('404-hang', 150), [null, 'HEAD+GET']);
server.closeAllConnections();
server.close();
eq('nobody listens: no status', (await ask('200-200'))[0], null);
eq('the limit of a whole read is short', GONE_ASK_MS <= 5_000, true);

// ---- 3. the page --------------------------------------------------------------------------------------
console.log('\nWhat the page counts, and a record with no name');
const app = { urls: [A, B, C] };
const row = (url) => ({ id: 1, title: url, url });
const listed = (rows, gone) => groupCommunityRows(rows, [app], () => false, gone).apps[0].listed;
eq('a deleted playlist is not "1 more couldn\'t be loaded"', listed([row(A), row(B)], [C]), 2);
eq('...and an unreadable one still is', listed([row(A), row(B)], []), 3);
eq('...matched by feedUrlKey', listed([row(A), row(B)], [`${C}/`]), 2);
eq('a Podcast Index record with an empty title makes no row', recordToShow({ id: 8138322, title: '', url: A }, null), null);
eq('...nor with a title of blanks', recordToShow({ id: 8138322, title: '  ', url: A }, null), null);
eq('the words name the owner', /owner deleted it/.test(PLAYLIST_GONE_TEXT), true);

// ---- 4. the readers, by source ------------------------------------------------------------------------
console.log('\nEvery reader of the list asks');
const src = (f) => readFileSync(f, 'utf8');
const route = src('app/api/curated-playlists/route.ts');
eq('/playlists: the question runs BESIDE the resolve, never after it', /Promise\.all\(\[resolveOrReadRss\(urls\), findGoneFeeds\(urls\)\]\)/.test(route), true);
eq('...a deleted one is not counted, and the page gets its name', /listed: urls\.length - gone\.size/.test(route) && /gone: \[\.\.\.gone\]/.test(route), true);
eq('...the page hands the names to the count', /groupCommunityRows\([^;]*state\.gone\)/.test(src('components/playlists-page.tsx')), true);
const roster = src('lib/curated-roster.ts');
eq('search: a fresh roster and the last one both lose it', /\|\| gone\.has\(feedUrlKey\(urls\[i\]\)\)/.test(roster) && /was\?\.filter\(\(f\) => !gone\.has/.test(roster), true);
eq('the OPML directory: before its groups', (() => {
  const d = src('lib/community/directory.ts');
  return d.indexOf('await findGoneFeeds(') > 0 && d.indexOf('await findGoneFeeds(') < d.indexOf('app.urls.filter((u) => !gone.has(u))');
})(), true);
// A publisher whose shows are all deleted now has no row at all, so its answer is a 502. Without `upstream` the page
// takes Podcast Index for down, and no show in that tab gets its data any more (#1109).
const failures = [...src('app/api/publisher/route.ts').matchAll(/NextResponse\.json\(\s*\{([^}]*)\},\s*\{ status: 502/g)].map((m) => m[1]);
eq("/api/publisher: each 502 says that the FEEDS failed", [failures.length, failures.every((b) => b.includes("upstream: 'feed'"))], [2, true]);
const half = src('lib/curated-gone-server.ts');
eq('every request: safeFetch, the time limit (its User-Agent: check:brand)', /safeFetch\(url, \{ method, headers: [^\n]*, signal \}, hops\)/.test(half) && /AbortSignal\.timeout\(GONE_ASK_MS\)/.test(half), true);
eq('...a 404 behind a redirect is another address', /hops\.length && !res\.ok \? null/.test(half), true);

console.log(fails ? `\n${fails} of ${count} curated-gone check(s) FAILED.` : `\nAll ${count} curated-gone checks passed.`);
process.exit(fails ? 1 : 0);
