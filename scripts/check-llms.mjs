// `check:llms` — /llms.txt names only addresses and link parameters the app
// still has.
//
//   npm run check:llms
//
// app/llms.txt/route.ts tells AI assistants how to use this site: its pages,
// its link forms (`/?podcast=<guid>`, `/npub/<npub>`, …) and its feed
// addresses. Nobody reads that file while they rename a route, so a stale line
// would send every assistant that trusts it to the 404 page, or to a parameter
// the home page no longer reads (Chad, 2026-12-17: "I guess we have to keep
// this updated going forward").
//
// Two halves, both read from the route's SOURCE, so the check needs no build:
//
//   1. every address written `${o}/…`, `${COMMUNITY_FEED_ORIGIN}/…` or
//      `${CLIP_LINK_ORIGIN}/…` names a
//      page or route under app/ (scripts/nav-landing.mjs's `routeMatcher`, the
//      one `check:landing` uses). A `<placeholder>` counts as one dynamic
//      segment, so `/npub/<npub>` needs `app/npub/[npub]/`;
//   2. every query parameter it names (`?podcast=`, `&episode=`, `&t=`, …) is
//      still read as `get('<name>')` by the code that restores a link:
//      lib/util.ts (`linkedShowGuid`) or components/home-page.tsx;
//   3. the two live-stream relays it copies by hand are still in
//      lib/nostr/live-streams.ts.
//
// What it does NOT check: the prose (the Nostr kinds and the agent rules). The
// other relays are imported from lib/nostr/relays.ts. The kinds and rules are
// covered by the CLAUDE.md rule that a change to them updates llms.txt in the
// same PR.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeMatcher, HOLE } from './nav-landing.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = 'app/llms.txt/route.ts';
const READERS = ['lib/util.ts', 'components/home-page.tsx'];

let failed = 0;
const ok = (label, cond) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`);
  if (!cond) failed++;
};

/** The addresses the route's text names, as paths with `<…>` turned into a hole. */
export function namedPaths(text) {
  const out = new Set();
  for (const m of text.matchAll(/\$\{(?:o|COMMUNITY_FEED_ORIGIN|CLIP_LINK_ORIGIN)\}(\/(?:<[^>]*>|[^\s`)'"\\<])*)/g)) {
    out.add(m[1].replace(/<[^>]*>/g, HOLE));
  }
  return [...out];
}

/** The query parameter names the route's text writes after `?` or `&`. */
export function namedParams(text) {
  return [...new Set([...text.matchAll(/[?&]([a-z]+)=/g)].map((m) => m[1]))];
}

const text = readFileSync(join(ROOT, SOURCE), 'utf8');
const matcher = routeMatcher(ROOT);
const show = (p) => p.replaceAll(HOLE, '<…>');

// The matcher itself, so a broken resolver cannot pass everything.
ok('the matcher refuses a page the app does not have', !matcher.matches('/no-such-page-llms'));
ok('the matcher refuses a placeholder under a missing route', !matcher.matches(`/no-such/${HOLE}`));

const paths = namedPaths(text);
// A regex that stops matching would find nothing and pass; the file names more.
ok(`found the addresses (${paths.length})`, paths.length >= 10);
for (const p of paths) ok(`${show(p)} names a page or route in app/`, matcher.matches(p));

const readers = READERS.map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n');
const params = namedParams(text);
ok(`found the link parameters (${params.join(', ')})`, params.length >= 6);
for (const name of params) {
  ok(`?${name}= is still read as get('${name}') (${READERS.join(' or ')})`, readers.includes(`get('${name}')`));
}

const liveSrc = readFileSync(join(ROOT, 'lib/nostr/live-streams.ts'), 'utf8');
const extra = /LIVE_EXTRA_RELAYS = \[([^\]]*)\]/.exec(text);
const extraRelays = extra ? [...extra[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
ok(`found LIVE_EXTRA_RELAYS (${extraRelays.length})`, extraRelays.length > 0);
for (const r of extraRelays) ok(`${r} is still a live-stream relay`, liveSrc.includes(`'${r}'`));

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
