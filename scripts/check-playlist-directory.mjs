// `check:playlistdir` — the addresses the playlist directory gives out
// (lib/playlist-directory-links.ts), on `/playlists`' last line and on
// `/playlists/directory` (components/playlist-directory.tsx). A source scan: the
// module imports lib/curated-playlists, so it does not load under plain Node.
//
// What it pins, each a way an app builder would copy a wrong address:
// - both OPML addresses are ABSOLUTE, on COMMUNITY_FEED_ORIGIN (the feed origin is
//   the only host that serves them; another host answers 301), with the routes' paths;
// - the Nostr filter is the kind the app writes (NOSTR_PLAYLIST_KIND);
// - the spec link is the spec's file on PC20-Nostr `main`, never a PR page;
// - both pages take every address from that module, never a second copy;
// - no count on the directory page is printed over a failure (the `/playlists` rule).
import { readFileSync, existsSync } from 'node:fs';

let failures = 0;
const check = (label, cond, detail = '') => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}`);
  if (!cond) { failures++; if (detail) console.log(`        ${detail}`); }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const links = read('lib/playlist-directory-links.ts');
check('list A is `${COMMUNITY_FEED_ORIGIN}/feeds/playlists.opml`',
  links.includes('export const PLAYLISTS_OPML_URL = `${COMMUNITY_FEED_ORIGIN}/feeds/playlists.opml`;'));
check('list B is `${COMMUNITY_FEED_ORIGIN}/feeds/directory.opml`',
  links.includes('export const DIRECTORY_OPML_URL = `${COMMUNITY_FEED_ORIGIN}/feeds/directory.opml`;'));
check('COMMUNITY_FEED_ORIGIN comes from lib/curated-playlists', /import \{ COMMUNITY_FEED_ORIGIN \} from '\.\/curated-playlists';/.test(links));

// When main is merged in, the routes are on this branch: their folders must match.
for (const path of ['/feeds/playlists.opml', '/feeds/directory.opml']) {
  const route = `app${path}/route.ts`;
  if (existsSync(new URL(`../${route}`, import.meta.url))) check(`the route of ${path} exists (${route})`, true);
  else console.log(`  info  ${route} is not on this branch yet (#942, #943 on main)`);
}

const kind = /export const NOSTR_PLAYLIST_KIND = (\d+);/.exec(read('lib/nostr/playlist-event.ts'))?.[1];
const filter = /export const PLAYLISTS_NOSTR_FILTER = '([^']+)';/.exec(links)?.[1];
check(`the Nostr filter is {"kinds":[NOSTR_PLAYLIST_KIND]} (${filter}, kind ${kind})`,
  !!kind && filter === JSON.stringify({ kinds: [Number(kind)] }));

const spec = /export const PLAYLISTS_SPEC_URL = '([^']+)';/.exec(links)?.[1] ?? '';
check(`the spec link is a file on PC20-Nostr main, not a PR (${spec})`,
  /^https:\/\/github\.com\/ChadFarrow\/PC20-Nostr\/blob\/main\/[\w-]+\.md$/.test(spec));

const page = read('components/playlists-page.tsx');
const line = page.slice(page.indexOf('data-playlist-directory-line'));
check('/playlists: the last line links both OPML files and the directory page from the module',
  /href=\{PLAYLISTS_OPML_URL\}/.test(line) && /href=\{DIRECTORY_OPML_URL\}/.test(line) && /href=\{PLAYLIST_DIRECTORY_PATH\}/.test(line));
check('/playlists: no OPML address is written out', !/\.opml/.test(page));

const dir = read('components/playlist-directory.tsx');
check('directory: the addresses come from the module', /href=\{PLAYLISTS_OPML_URL\}/.test(dir) && /href=\{DIRECTORY_OPML_URL\}/.test(dir)
  && /href=\{PLAYLISTS_SPEC_URL\}/.test(dir) && /\{PLAYLISTS_NOSTR_FILTER\}/.test(dir) && !/\.opml|30333\]|github\.com/.test(dir));
check('directory: a count is printed only in the done state', /count\.state === 'done' && /.test(dir)
  && !/count\.state === 'failed'[^\n]*count\.n/.test(dir));
check('directory: one source row per COMMUNITY_PLAYLIST_APPS entry', /COMMUNITY_PLAYLIST_APPS\.map\(/.test(dir));
check('directory: the Nostr row shows only with NOSTR_PLAYLISTS_ON', /\{NOSTR_PLAYLISTS_ON && row\('nostr'/.test(dir));
check('the route exists', existsSync(new URL('../app/playlists/directory/page.tsx', import.meta.url)));

if (failures) { console.log(`\n${failures} playlist directory check(s) failed.`); process.exit(1); }
console.log('\nAll playlist directory checks passed.');
