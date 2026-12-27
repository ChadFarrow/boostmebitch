// Which playlists of the Community collection answer no more?
//
//   npm run probe:playlists
//   npm run probe:playlists -- <feed address> …     these in place of the list, before you add one
//
// It asks each feed of `COMMUNITY_PLAYLIST_URLS` (lib/curated-playlists.ts) ONCE, with the app's User-Agent, and
// prints the dead ones with the reason. Exit code: 0 all answer, 1 at least one is dead. A feed that is slow
// or away for a minute counts as dead too: run it again before you take one off the list.
//
// WHY. Nothing told us: `/playlists` leaves out a feed that it cannot read, and two feeds that their owners
// deleted stayed on the list from 2026-12-25 to 2026-12-27 at the least (#1105).
//
// "Answers" means a feed of a playlist. A v4vmusic.com page answers 200 with HTML, so the status alone says nothing.
//
// Read-only: one GET for each address. No key, no server, nothing is written.
import { readCappedText } from '../lib/capped-body.ts';
import { BRAND } from '../lib/brand.ts';
import { COMMUNITY_PLAYLIST_URLS } from '../lib/curated-playlists.ts';
import { playlistFeedFacts } from '../lib/feed-xml.ts';
import { safeFetch } from '../lib/safe-fetch.ts';
import { isPlaylistMedium, mapLimit } from '../lib/util.ts';

/** '' for a playlist that answers, else why it is dead. */
async function whyDead(url) {
  try {
    const res = await safeFetch(url, { headers: { 'User-Agent': BRAND.userAgent }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { await res.body?.cancel(); return `HTTP ${res.status}`; }
    const facts = playlistFeedFacts(await readCappedText(res));
    return isPlaylistMedium({ medium: facts?.medium ?? undefined }) ? '' : 'answers, but not with the feed of a playlist';
  } catch (e) {
    return e?.name === 'TimeoutError' ? 'no answer in 20 s' : `no answer (${e?.cause?.code ?? e?.message ?? e})`;
  }
}

const given = process.argv.slice(2);
const urls = [...new Set(given.length ? given : COMMUNITY_PLAYLIST_URLS)];
const reasons = await mapLimit(urls, 4, whyDead);
const dead = urls.map((url, i) => ({ url, why: reasons[i] })).filter((x) => x.why);
for (const { url, why } of dead) console.log(`DEAD  ${url}   ${why}`);
console.log(`${urls.length - dead.length} of ${urls.length} ${given.length ? 'addresses' : 'Community playlists'} answer.`);
process.exitCode = dead.length ? 1 : 0;
