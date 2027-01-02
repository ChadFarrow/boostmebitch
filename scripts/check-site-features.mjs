// `npm run check:sitefeatures` — `/api/site-features` (lib/site-features.ts) names every feature
// that stands behind a switch.
//
// WHAT BREAKS IF THIS GOES WRONG, and nothing on screen says so: the list says what alpha and beta
// have and the main site has not. A feature that is missing there goes to the main site unseen, or
// waits on alpha for good.
//
// A SOURCE SCAN, because the switches are read at build time. Three ways to switch a feature, and
// each has its table here: a `NEXT_PUBLIC_` variable, a value of lib/beta.ts, and "only on this
// site" (`IS_ALPHA` and its kind) in a file. It cannot see a second feature behind `IS_ALPHA` in a
// file that is in the table already.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const LIST = 'lib/site-features.ts';
let failures = 0;
const ok = (msg, cond, more = '') => {
  if (cond) { console.log(`  ok    ${msg}`); return; }
  failures += 1;
  console.error(`  FAIL  ${msg}${more ? `\n        ${more}` : ''}`);
};

/** `on`: the value that the list asks for it. `no`: it is no feature, and why. */
const VARIABLES = {
  NEXT_PUBLIC_CLIPS: { on: 'CLIPS_ON' },
  NEXT_PUBLIC_CLIP_EVENTS: { on: 'CLIP_EVENTS_ON' },
  NEXT_PUBLIC_COMMUNITY_PLAYLISTS: { on: 'COMMUNITY_PLAYLISTS_ON' },
  NEXT_PUBLIC_NOSTR_PLAYLISTS: { on: 'NOSTR_PLAYLISTS_ON' },
  NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS: { on: 'NOSTR_PLAYLIST_POINTERS_ON' },
  NEXT_PUBLIC_IRC_GATEWAY_URL: { on: 'IRC_GATEWAY_URL' },
  NEXT_PUBLIC_STREAM_RECEIPTS: { on: 'STREAM_RECEIPTS_OFFERED' },
  NEXT_PUBLIC_ALPHA: { no: 'the name of the site' },
  NEXT_PUBLIC_BETA: { no: 'the name of the site' },
  NEXT_PUBLIC_BRAND: { no: 'which of the two apps this is' },
  NEXT_PUBLIC_BUILD_ID: { no: 'the name of the build' },
  NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN: { no: 'an address, the same feature on each site' },
  NEXT_PUBLIC_GOOGLE_CLIENT_ID: { no: 'an account at Google that a site has or has not; the sign-in window shows it' },
  NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST: { no: 'for a test on a local relay' },
};

/** The values of lib/beta.ts that the code can import. `each`: every file that uses it is in FILES. */
const SITE_VALUES = {
  OWN_RELAY: { on: 'OWN_RELAY' },
  PLACE_SYNC: { on: 'PLACE_SYNC' },
  SETTINGS_SITE: { on: 'SETTINGS_SITE' },
  IS_ALPHA: { each: true },
  IS_BETA: { each: true },
  SITE_STAGE: { each: true },
  reportSite: { no: 'the name of the site in a bug report' },
  SiteStage: { no: 'a type' },
};

/** A file that asks which site this is, and for which features (ids of the list) or what else. */
const FILES = {
  'app/api/community-playlists/collect/route.ts': { for: ['found-playlists'] },
  'app/api/nostr/stream-record-sign/route.ts': { for: ['streamed-record'] },
  'components/clips/clip-bookmarks.tsx': { for: ['bookmark-sync'] },
  'components/nostr-auth/nostr-settings.tsx': { for: ['queue-sync', 'bookmark-sync', 'streamed-record'] },
  'components/nostr-auth/site-settings.tsx': { for: ['stream-no-name'] },
  'components/settings/settings-page.tsx': { for: ['streamed-record'] },
  'components/settings/wallet-group.tsx': { for: ['did-not-arrive'] },
  'components/streaming-settings.tsx': { for: ['stream-no-name'] },
  'lib/admin-gate.ts': { for: ['found-playlists'] },
  'lib/bookmark-sync-run.ts': { for: ['bookmark-sync'] },
  'lib/clip-bookmarks.ts': { for: ['bookmark-sync'] },
  'lib/nostr-send.ts': { for: ['nostr-choice'] },
  'lib/nostr/bookmark-list.ts': { for: ['bookmark-sync'] },
  'lib/nostr/favorites-hydrator.ts': { for: ['favorites-repair'] },
  'lib/nostr/queue-list.ts': { for: ['queue-sync'] },
  'lib/nostr/quiet-record-run.ts': { for: ['streamed-record'] },
  'lib/queue-log.ts': { for: ['queue-sync'] },
  'lib/queue-sync-run.ts': { for: ['queue-sync'] },
  'lib/use-nostr-posts.ts': { for: ['streamed-record'] },
  'lib/v4v/streaming.ts': { for: ['did-not-arrive', 'streamed-record'] },
  'app/layout.tsx': { no: 'the tag with the name of the site, and no search engines there' },
  'app/llms.txt/route.ts': { no: 'a text that says what the features send' },
  'app/privacy/page.tsx': { no: 'a text that says what the features send' },
  'components/admin/admin-shell.tsx': { no: 'the name of the site beside the title' },
};

const files = {};
for (const e of ['app', 'components', 'lib'].flatMap((dir) => readdirSync(new URL(`${dir}/`, ROOT), { recursive: true, withFileTypes: true }))) {
  if (!e.isFile() || !/\.(ts|tsx|mjs|js)$/.test(e.name)) continue;
  const at = join(e.parentPath, e.name);
  files[relative(fileURLToPath(ROOT), at)] = readFileSync(at, 'utf8');
}
for (const f of ['middleware.ts', 'next.config.mjs']) files[f] = readFileSync(new URL(f, ROOT), 'utf8');
const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`])\/\/.*$/gm, '$1');
const code = Object.fromEntries(Object.entries(files).map(([f, text]) => [f, noComments(text)]));
const word = (w) => new RegExp(`\\b${w}\\b`);

/** Everything that is wrong with this set of sources, as one line each. */
function faults(src) {
  const out = [];
  const rows = [...src[LIST].matchAll(/\{ id: '([^']+)', name: '[^']+', on: (.+?) \},/g)].map(([, id, on]) => ({ id, on }));
  const ids = rows.map((r) => r.id);
  if (rows.length !== (src[LIST].match(/\bid: '/g) ?? []).length || !rows.length) out.push(`${LIST}: a line of another form, which this check cannot read`);
  if (new Set(ids).size !== ids.length) out.push(`${LIST}: an id stands there twice`);
  for (const { id, on } of rows) if (/\b(true|false)\b|process\.env/.test(on)) out.push(`${id}: its "on" is written out, and not the switch of the code`);
  const asked = (name) => rows.some((r) => word(name).test(r.on));
  const listed = (what, entry) => {
    if (!entry) out.push(`${what} is new: give its feature a line in ${LIST}, and name it in this check`);
    else if (entry.on && !asked(entry.on)) out.push(`${what}: no line of ${LIST} asks ${entry.on}`);
  };

  // With the comments too: `noComments` takes the /* of 'image/*' for the start of one, and hides code.
  const used = new Set([...Object.values(files), ...Object.values(src)].flatMap((text) => text.match(/\bNEXT_PUBLIC_[A-Z0-9_]+/g) ?? []));
  for (const name of used) listed(name, VARIABLES[name]);
  for (const name of Object.keys(VARIABLES)) if (!used.has(name)) out.push(`${name} is in this check and no code reads it`);

  const values = [...src['lib/beta.ts'].matchAll(/^export (?:const|function|type) (\w+)/gm)].map((m) => m[1]);
  for (const name of values) listed(`${name} (lib/beta.ts)`, SITE_VALUES[name]);
  const site = word(`(?:${Object.keys(SITE_VALUES).filter((n) => SITE_VALUES[n].each).join('|')})`);
  for (const [f, text] of Object.entries(src)) {
    if (f === 'lib/beta.ts' || f === LIST) continue;
    if (/import \* as \w+ from '[^']*\/beta'/.test(text)) out.push(`${f} imports all of lib/beta.ts, so this check cannot see what it uses`);
    if (site.test(text) && !FILES[f]) out.push(`${f} asks which site this is: give its feature a line in ${LIST}, and name the file in this check`);
  }
  for (const [f, entry] of Object.entries(FILES)) {
    if (!site.test(src[f] ?? '')) out.push(`${f} is in this check and does not ask which site this is`);
    for (const id of entry.for ?? []) if (!ids.includes(id)) out.push(`${f}: "${id}" is not in ${LIST}`);
  }

  // A route gets a stand-in for a value of a 'use client' file, and it is always true.
  for (const [, from] of src[LIST].matchAll(/from '(?:@\/)?([^']+)'/g)) {
    const text = src[`${from}.ts`]; // a relative path finds no file: refused too
    if (text === undefined || /^\s*['"]use client['"]/.test(text)) out.push(`${LIST} imports ${from}, which a route cannot read`);
  }
  return out;
}
ok('every switch has its line', faults(code).length === 0, faults(code).join('\n        '));

/** The faults this check is for. Each must be found, by its own words, or the scan proves nothing. */
const edit = (f, from, to) => {
  if (!code[f].includes(from)) throw new Error(`the fault for ${f} does not fit its source any more: ${from}`);
  return { ...code, [f]: code[f].replace(from, to) };
};
const more = (f, text) => ({ ...code, [f]: `${code[f] ?? ''}\n${text}` });
for (const [what, src, says] of [
  ['IS_ALPHA in a new file', more('lib/zz-new.ts', "import { IS_ALPHA } from './beta';\nexport const NEW = IS_ALPHA;"), /zz-new\.ts asks which site/],
  ['a new NEXT_PUBLIC_ switch', more('lib/zz-new.ts', "export const NEW = process.env.NEXT_PUBLIC_NEW_THING === 'on';"), /NEXT_PUBLIC_NEW_THING is new/],
  ['a new value in lib/beta.ts', more('lib/beta.ts', "export const NEW_SYNC: boolean = ['alpha'].includes(SITE);"), /NEW_SYNC \(lib\/beta\.ts\) is new/],
  ['a feature that left the list', edit(LIST, "on: PLACE_SYNC }", 'on: IS_ALPHA }'), /PLACE_SYNC.*no line/],
  ['an id with another name', edit(LIST, "id: 'queue-sync'", "id: 'queue'"), /"queue-sync" is not in/],
  ['a yes that is written out', edit(LIST, "on: CLIP_EVENTS_ON }", 'on: true }'), /clips-nostr: its "on" is written out/],
  ['...by a relative path', edit(LIST, "'@/lib/stream-receipts-flag'", "'./storage'"), /imports \.\/storage, which a route cannot read/],
  ["a switch from a 'use client' file", edit(LIST, "'@/lib/stream-receipts-flag'", "'@/lib/storage'"), /imports lib\/storage, which a route cannot read/],
]) ok(`...and it finds this fault: ${what}`, faults(src).some((line) => says.test(line)), faults(src).join(' | '));

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
