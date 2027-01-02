// `npm run check:ownrelay` — the app's own relay (`OWN_RELAY`, lib/beta.ts): which sites use it,
// and which code may.
//
// WHAT BREAKS IF THIS GOES WRONG, and nothing on screen says so:
//   - a site uses it and its privacy page does not say so, or says what is not true there;
//   - its address gets into a list of relays: then each event of the app goes there, wallet
//     backups too, and each one that it refuses counts as a relay that failed;
//   - a kind goes there that nobody looked at. So the files that may use it are named here.
//
// A SOURCE SCAN, because the code that publishes touches `window`. The behaviour is
// `npm run e2e:ownrelay`. Each rule of the scan also runs on a source with the fault in it.

import './no-public-relays.mjs'; // first; nothing here opens a socket
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importFreeProblems, explainImportFree } from './import-free.mjs';

const ROOT = new URL('../', import.meta.url);
let failures = 0;
const ok = (msg, cond, more = '') => {
  if (cond) { console.log(`  ok    ${msg}`); return; }
  failures += 1;
  console.error(`  FAIL  ${msg}${more ? `\n        ${more}` : ''}`);
};

// ── Which sites use it ───────────────────────────────────────────────────────
const problems = importFreeProblems('lib/beta.ts');
if (problems.length) { explainImportFree('lib/beta.ts', problems); process.exit(1); }
const ADDRESS = 'wss://relay.boostmebitch.com';
for (const [site, flags, want] of [
  ['alpha', { NEXT_PUBLIC_ALPHA: '1' }, ADDRESS],
  ['alpha, with the flag of beta too', { NEXT_PUBLIC_ALPHA: '1', NEXT_PUBLIC_BETA: '1' }, ADDRESS],
  ['beta', { NEXT_PUBLIC_BETA: '1' }, ADDRESS],
  ['the main site', {}, ADDRESS],
  ['Boost Me Buddy', { NEXT_PUBLIC_BRAND: 'buddy' }, ADDRESS],
]) {
  for (const name of ['NEXT_PUBLIC_ALPHA', 'NEXT_PUBLIC_BETA', 'NEXT_PUBLIC_BRAND']) delete process.env[name];
  Object.assign(process.env, flags);
  const { OWN_RELAY } = await import(`../lib/beta.ts?${encodeURIComponent(site)}`);
  ok(`${site}: ${want ? 'uses it' : 'does not'}`, OWN_RELAY === want, String(OWN_RELAY));
}

// ── Which code uses it ───────────────────────────────────────────────────────
/** A file that names `OWN_RELAY` or imports lib/nostr/own-relay.ts or own-list.ts, and what for. */
const MAY = {
  'lib/beta.ts': 'the switch',
  'lib/nostr/own-relay.ts': 'the send and the read',
  'lib/nostr/publish.ts': 'the result of a send, when no other relay took the event',
  'lib/nostr/relays.ts': "keeps it out of a person's own list",
  'lib/nostr/pool.ts': 'opens its socket first, and keeps it open',
  'lib/nostr/boost-notes.ts': 'kind 1, a boost note',
  'lib/nostr/zap-summary-receipt.ts': 'kind 9735, the receipt of a boost note',
  'lib/nostr/discover.ts': 'the reads of boost notes and of what they quote',
  'lib/nostr/own-list.ts': 'the read, the send and the repair of a list',
  'lib/nostr/index.ts': 'hands `sendRemovals` to the page load',
  'lib/nostr/favorites.ts': 'kind 10333, the favorites',
  'lib/nostr/favorites-hydrator.ts': 'the repair of older copies of the favorites',
  'lib/nostr/settings-backup.ts': "kind 30078, `boostmebitch:settings`, and the removal of the site's own",
  'lib/nostr/site-settings-note.ts': 'kind 30078, `boostmebitch:settings:<site>`',
  'lib/nostr/bookmark-list.ts': 'kind 30078, `boostmebitch:bookmarks`',
  'lib/nostr/now-playing.ts': 'kind 30078, `boostmebitch:now-playing`',
  'lib/nostr/queue-list.ts': 'kind 32334, Up Next',
  'lib/nostr/interactions.ts': 'kind 1, a comment, a reply or a quote about a podcast',
  'lib/nostr/likes.ts': 'kinds 17 and 5, the like of an episode and its removal',
  'lib/nostr/playlists.ts': 'kinds 32333 and 5, a playlist, and 30078, the list of the moderator',
  'lib/nostr/clips.ts': 'kinds 35333, 1 and 5, a clip',
  'lib/nostr/quiet-record-run.ts': 'kind 3369, the record of streamed sats',
  'lib/nostr/profile.ts': 'the names in an outage come from the read index',
  'app/privacy/page.tsx': 'says it',
  'app/llms.txt/route.ts': 'says it',
  'lib/site-features.ts': 'says whether a site has it, not its address',
};
const files = {};
for (const dir of ['app', 'components', 'lib', 'services/nostr-index/src']) {
  for (const e of readdirSync(new URL(`${dir}/`, ROOT), { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.(ts|tsx|mjs|js)$/.test(e.name)) continue;
    const at = join(e.parentPath, e.name);
    files[relative(fileURLToPath(ROOT), at)] = readFileSync(at, 'utf8');
  }
}
const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:'"`])\/\/.*$/gm, '$1');
const code = Object.fromEntries(Object.entries(files).map(([f, text]) => [f, noComments(text)]));
const uses = (text) => /\bOWN_RELAY\b|from '[^']*\/own-(?:relay|list)'|import\('[^']*\/own-(?:relay|list)'\)/.test(text);

/** Everything that is wrong with this set of sources, as one line each. */
function faults(src) {
  const out = [];
  for (const [f, text] of Object.entries(src)) {
    if (f !== 'lib/beta.ts' && /relay\.boostmebitch\.com/i.test(text)) out.push(`${f} writes the address out`);
    if (uses(text) && !MAY[f]) out.push(`${f} uses it and is not on the list of this check`);
  }
  for (const f of Object.keys(MAY)) if (!uses(src[f] ?? '')) out.push(`${f} is on the list and does not use it`);
  for (const [f, name] of [['lib/nostr/relays.ts', 'DEFAULT_RELAYS'], ['lib/nostr/relays.ts', 'PROFILE_RELAYS'], ['lib/nostr/live-streams.ts', 'LIVE_STREAM_RELAYS']]) {
    const block = new RegExp(`const ${name}[^=]*= ([\\s\\S]*?\\])`).exec(src[f])?.[1];
    if (!/wss:\/\//.test(block ?? '')) out.push(`${name} not found`);
    else if (/OWN_RELAY/.test(block)) out.push(`${name} holds it`);
  }
  const says = [['app/privacy/page.tsx', /\{OWN_RELAY && \(\s+<li>\s+<strong>The app&apos;s own Nostr relay[\s\S]*?keeps it only in memory, for a day at most, to stop\s+floods, and never writes it to a disk or a log\.[\s\S]*?your\s+favorites and your settings[\s\S]*?wallet\s+backups do not go\s+there/], ['app/llms.txt/route.ts', /\$\{OWN_RELAY \? `[^`]*this app's own relay/]];
  says.push(['app/privacy/page.tsx', /\{!OWN_RELAY && 'None of it is sent to us\. '\}[\s\S]{0,200}\{OWN_RELAY && \(\s+<p>\s+When you are signed in, the app&apos;s own Nostr relay also keeps/]);
  // Where a site uses it, no page may deny it: the short version, and the address of the other brand.
  says.push(['app/privacy/page.tsx', /\{!OWN_RELAY && 'There is no database of users[\s\S]{0,300}\{OWN_RELAY && \(\s+<p>\s+If you sign in with Nostr, our own Nostr relay keeps/]);
  says.push(['app/privacy/page.tsx', /BRAND\.id === 'buddy'\s+\? 'The address has the name of our other site, because the same people run both sites\./]);
  says.push(['app/privacy/page.tsx', /the relay itself asks a few other Nostr relays for newer versions\s+of the lists it keeps, and for deletions\./]);
  says.push(['app/privacy/page.tsx', /When too few relays answer, your browser asks our server for the public\s+profiles/]);
  if (/this app's own relay(?:(?!` : ''\}\n)[\s\S])*On this test site only/.test(src['app/llms.txt/route.ts'])) out.push('/llms.txt says that only a test site uses it');
  // The place goes there on every site that has it (`PLACE_SYNC`), so no page may keep that for alpha.
  for (const f of ['app/privacy/page.tsx', 'app/llms.txt/route.ts']) {
    if (/IS_ALPHA (?:&&|\?) '[^']*place in an episode/.test(src[f]) || !/PLACE_SYNC (?:&&|\?) '[^']*place in an episode/.test(src[f])) out.push(`${f} does not say that the place goes there, by PLACE_SYNC`);
  }
  for (const [f, words] of says) if (!words.test(src[f])) out.push(`${f} does not say it, or says it on every site`);
  // In an outage a name comes from the read index, so its key goes to our server. A mute can be private.
  if (!/fetchProfilesFor\(unresolved, undefined, \{ index: false \}\)/.test(src['components/nostr-auth/muted-accounts.tsx'])) out.push('the names of muted people are asked of the read index');
  // A caller that names its relays gets those and no other, so each publish passes that on.
  const notes = src['lib/nostr/boost-notes.ts'];
  if (!/ownSend\(exact, receipt\)/.test(notes)) out.push("a person's note does not wait for its receipt");
  if (!/signer === 'site' \? ownSend\(!!opts\.relays\) : null/.test(notes)) out.push('a note of a one-time key goes there');
  // A list: a new version goes there only over a version that the device knows (`sendOverOwn`), and
  // REMOVE FROM NOSTR counts only when another relay took it too (`assertRemoved`).
  for (const [f, sends, removes] of [
    ['lib/nostr/settings-backup.ts', 1, 1], ['lib/nostr/site-settings-note.ts', 1, 0], ['lib/nostr/bookmark-list.ts', 1, 1],
    ['lib/nostr/queue-list.ts', 1, 1], ['lib/nostr/favorites.ts', 1, 1],
  ]) {
    const count = (word) => (src[f].match(new RegExp(`\\b${word}\\(`, 'g')) ?? []).length;
    if (count('sendOverOwn') < sends) out.push(`${f} sends a new version without a look at the one that is there`);
    if (count('ownSend') > removes) out.push(`${f} sends there with no look, and that is for a removal only`);
    if (removes && f !== 'lib/nostr/queue-list.ts' && !count('assertRemoved')) out.push(`${f} says "removed" when the other relays still have the list`);
  }
  return out;
}
ok('the code uses it as the list says', faults(code).length === 0, faults(code).join('\n        '));

/** The faults this check is for. Each must be found, or the scan proves nothing. */
const edit = (f, from, to) => {
  if (!code[f].includes(from)) throw new Error(`the fault for ${f} does not fit its source any more: ${from}`);
  return { ...code, [f]: code[f].replace(from, to) };
};
for (const [what, src] of [
  ['it is in DEFAULT_RELAYS', edit('lib/nostr/relays.ts', 'const DEFAULT_RELAYS = [', 'const DEFAULT_RELAYS = [OWN_RELAY!, ')],
  ['its address is in PROFILE_RELAYS', edit('lib/nostr/relays.ts', 'const PROFILE_RELAYS = [', "const PROFILE_RELAYS = ['wss://relay.boostmebitch.com', ")],
  ['the wallet backup sends there', { ...code, 'lib/nostr/wallet-backup.ts': `import { ownSend } from './own-relay';\n${code['lib/nostr/wallet-backup.ts']}` }],
  ['the wallet backup reads there', { ...code, 'lib/nostr/wallet-backup.ts': `import { readList } from './own-list';\n${code['lib/nostr/wallet-backup.ts']}` }],
  ['the bookmarks go over what is there', edit('lib/nostr/bookmark-list.ts', 'sendOverOwn(', 'ownSend(')],
  ['"removed" with the own relay alone', edit('lib/nostr/bookmark-list.ts', 'return assertRemoved(', 'return assertPublished(')],
  ['the privacy page says it on every site', edit('app/privacy/page.tsx', '{OWN_RELAY && (\n            <li>', '{true && (\n            <li>')],
  ['the privacy page names the place on alpha only', edit('app/privacy/page.tsx', "{PLACE_SYNC && ', and, if you turned it on, your place", "{IS_ALPHA && ', and, if you turned it on, your place")],
  ['...and /llms.txt too', edit('app/llms.txt/route.ts', "PLACE_SYNC ? ' and place", "IS_ALPHA ? ' and place")],
  ['the privacy page says "None of it is sent to us" beside it', edit('app/privacy/page.tsx', "{!OWN_RELAY && 'None", "{'None")],
  ['the short version says "no database of users" beside it', edit('app/privacy/page.tsx', "{!OWN_RELAY && 'There is no database", "{'There is no database")],
  ['Boost Me Buddy does not say why the address has another name', edit('app/privacy/page.tsx', "BRAND.id === 'buddy'", "BRAND.id === 'bmb'")],
  ['the privacy page does not say that the relay also fetches', edit('app/privacy/page.tsx', 'the relay itself asks', 'nobody asks')],
  ['...or that our server is asked for profiles in an outage', edit('app/privacy/page.tsx', 'relays answer, your browser asks our server', 'relays answer, nobody asks')],
  ['/llms.txt says "on this test site only"', edit('app/llms.txt/route.ts', 'do not send it anything else.`', 'do not send it anything else. On this test site only.`')],
  ['...or not what happens with an IP address', edit('app/privacy/page.tsx', 'It keeps it only in memory, for a day at most, to stop', 'It keeps it to stop')],
  ['/llms.txt says it on every site', edit('app/llms.txt/route.ts', '${OWN_RELAY ? `', '${true ? `')],
  ['a one-time key sends there', edit('lib/nostr/boost-notes.ts', "state.signer === 'site' ? ownSend(!!opts.relays) : null", 'ownSend(!!opts.relays)')],
  ['the note does not wait for its receipt', edit('lib/nostr/boost-notes.ts', 'ownSend(exact, receipt)', 'ownSend(exact)')],
  ['the names of muted people come from the read index', edit('components/nostr-auth/muted-accounts.tsx', ', undefined, { index: false }', '')],
]) ok(`...and it finds this fault: ${what}`, faults(src).length > 0);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
