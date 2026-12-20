// `npm run check:liveread` — pins the one relay we READ live-stream
// announcements from and never write to: `wss://relay.wavlake.com`
// (`LIVE_ANNOUNCEMENT_ONLY_RELAYS` in lib/nostr/live-streams.ts).
//
// WHAT BREAKS IF THIS GOES WRONG, and nothing on screen says so:
//   - the relay moves into `LIVE_STREAM_RELAYS`: that set is also where a live
//     room's chat is PUBLISHED (`publishLiveChat`, the live-stream boost's
//     kind:1311), so every chat line goes to a relay Wavlake did not ask us to
//     write to — and the list still looks the same;
//   - a read asks it in ONE union with the other relays, or the list waits
//     for it: a relay that
//     connects and never answers then holds the /live list 2.5 s and every
//     `/live/<npub>` 8 s, also for hosts with no link to Wavlake (measured);
//   - one of the three kind:30311 reads stops asking it: a Wavlake stream is
//     gone from /live, or its `/live/<npub>` share link (built from the HOST,
//     `liveHostShareUrl`) says "isn't live right now";
//   - llms.txt or `e2e:yield`'s hermetic host list forgets it.
//
// A SOURCE SCAN, because live-streams.ts touches storage and the pool and does
// not load under strip-types. The behaviour was driven in a browser against
// local relays (PR body). `scan()` runs on the real files and then on mutants,
// so a scan that matches nothing cannot pass by accident.

import { readFileSync } from 'node:fs';

const RELAY = 'wss://relay.wavlake.com';
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ONLY = 'LIVE_ANNOUNCEMENT_ONLY_RELAYS';

/** Every problem with these sources, or [] when the split holds. */
function scan({ live, chat, llms, yieldE2e }) {
  const out = [];
  const block = (name) => new RegExp(`const ${name}[^=]*= sanitizeRelays\\(\\[([\\s\\S]*?)\\]\\)`).exec(live)?.[1]
    ?? new RegExp(`const ${name}[^=]*= \\[([\\s\\S]*?)\\]`).exec(live)?.[1];
  const fnBody = (fn) => new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n}\\n`).exec(live)?.[0] ?? '';

  const write = block('LIVE_STREAM_RELAYS');
  if (!write || !/wss:\/\//.test(write)) out.push('LIVE_STREAM_RELAYS not found');
  else if (write.includes('relay.wavlake.com') || write.includes(ONLY)) out.push('LIVE_STREAM_RELAYS holds the read-only relay');

  if (!block(ONLY)?.includes(`'${RELAY}'`)) out.push(`${ONLY} does not hold it`);
  if (new RegExp(`export const ${ONLY}`).test(live)) out.push('the read-only set is exported, so a publisher can import it');
  // No union of the two sets anywhere: the separation is the speed fix.
  if (new RegExp(`\\.\\.\\.LIVE_STREAM_RELAYS[\\s\\S]{0,40}\\.\\.\\.${ONLY}|\\.\\.\\.${ONLY}[\\s\\S]{0,40}\\.\\.\\.LIVE_STREAM_RELAYS`).test(live)) {
    out.push('a union of LIVE_STREAM_RELAYS and the read-only set');
  }

  const events = fnBody('fetchNostrLiveEvents');
  if (!new RegExp(`void collect\\(${ONLY}\\)`).test(events)) out.push('fetchNostrLiveEvents does not read the announcement-only relays beside the main read');
  if (!/const main = await collect\(LIVE_STREAM_RELAYS\)/.test(events)) out.push('fetchNostrLiveEvents has no main read of LIVE_STREAM_RELAYS');
  if (/Promise\.(all|allSettled|race)|await collect\(LIVE_ANNOUNCEMENT/.test(events)) out.push('fetchNostrLiveEvents waits for the announcement-only read');
  for (const fn of ['fetchLiveStreamByAddr', 'fetchLatestStreamByPubkey']) {
    const body = fnBody(fn);
    if (!/announcementOnlyBeside\(relays\)/.test(body)) out.push(`${fn} does not ask the read-only relays`);
    if (!/ANNOUNCEMENT_ONLY_WAIT_MS/.test(body)) out.push(`${fn} gives them the full window`);
  }

  if (!/relays: string\[\] = LIVE_STREAM_RELAYS/.test(chat)) out.push('publishLiveChat no longer defaults to LIVE_STREAM_RELAYS');
  if (!llms.includes(`'${RELAY}'`)) out.push('llms.txt does not name it');
  if (!yieldE2e.includes(`'relay.wavlake.com'`)) out.push('e2e:yield would dial it on the public network');
  return out;
}

const real = {
  live: src('lib/nostr/live-streams.ts'),
  chat: src('lib/nostr/live-chat.ts'),
  llms: src('app/llms.txt/route.ts'),
  yieldE2e: src('scripts/e2e-yield.mjs'),
};

let failures = 0;
const ok = (msg, cond) => {
  if (cond) console.log(`  ok    ${msg}`);
  else { failures += 1; console.error(`  FAIL  ${msg}`); }
};

const problems = scan(real);
for (const p of problems) console.error(`        ${p}`);
ok('the read-only relay is read by the three kind:30311 reads and written by nothing', problems.length === 0);

// The obvious "simplification": put it in LIVE_STREAM_RELAYS and use that.
const moved = {
  ...real,
  live: real.live.replace("'wss://nostr.wine',\n]);", `'wss://nostr.wine',\n  '${RELAY}',\n]);`),
};
ok('mutant: the relay in LIVE_STREAM_RELAYS is caught', moved.live !== real.live && scan(moved).some((p) => p.includes('holds the read-only relay')));

const unioned = {
  ...real,
  live: real.live.replace(
    'const relays = sanitizeRelays([...relayHints, ...LIVE_STREAM_RELAYS]).slice(0, 20);',
    `const relays = sanitizeRelays([...relayHints, ...LIVE_STREAM_RELAYS, ...${ONLY}]).slice(0, 20);`,
  ),
};
ok('mutant: one union again is caught', unioned.live !== real.live && scan(unioned).some((p) => p.includes('union')));

const awaited = {
  ...real,
  live: real.live.replace(
    'const main = await collect(LIVE_STREAM_RELAYS);',
    `const [main] = await Promise.all([collect(LIVE_STREAM_RELAYS), collect(${ONLY})]);`,
  ),
};
ok('mutant: the list waiting for the read-only relays is caught', awaited.live !== real.live && scan(awaited).some((p) => p.includes('waits for')));

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
