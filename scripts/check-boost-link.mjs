// Pins the two addresses in a BoostBox record (the metadata of a payment to a Lightning address):
// `url` is the show's RSS feed, and `boost_link` is this app's own page of what was boosted.
//
// Usage:
//   npm run check:boostlink
//
// WHAT IT GUARDS (bLIP-10 names both fields; docs/money-boosts.md, "A BoostBox record"):
//   1. Until 2027-01-02 `boost_link` held the feed address and there was no `url`. Both fields have readers:
//      the C&R bot finds the show by `url`, and a page that shows a boost opens `boost_link`.
//   2. The record is public and stays. A feed that was opened by its own address can be private (a members'
//      feed), so nothing of it goes into a link, and an item that is not surely in Podcast Index gets none.
//   3. The link names the site that took the boost (`BRAND.origin`), also where there is no window.
//   4. BoostBox's reader falls back to `boost_link` for the FEED when a record has no `url`, and remembers that
//      address for the show. So a record with no `url` has no `boost_link`.
//   5. The keysend TLV has no `boost_link`: its bytes ride in the onion (BOOSTAGRAM_MAX).
//   6. Until 2027-01-02 the address of a feed that was opened by its own address went to each payee, in
//      the TLV and in the BoostBox record. For a members' feed that address is the key (Chad, 2027-01-02:
//      "leave it out"). A feed with no title was called by its address, and the title is in both records too.
//   7. Until 2027-01-02 an id that this app made itself went out as `feedID` or `itemID`. It names
//      nothing at Podcast Index: one bot made a dead link of it, and another asked Podcast Index for it.
//
// The real modules run here, and `fetch` is a stand-in that keeps the record: nothing is sent. Each caller of
// `sendBoost` must answer `boostLink` (the type asks), and `e2e:valuetotal` reads the records of a real press.
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
// The feed that `lib/pi.ts` reads in section 4. Its own fetch asks DNS first, so a made-up host never answers.
globalThis.feedXml = '';
const FETCH = 'data:text/javascript,export const safeFetch = async () => new Response(globalThis.feedXml);';
registerHooks({ resolve(name, ctx, go) {
  if (name === './safe-fetch' && ctx.parentURL?.endsWith('/lib/pi.ts')) return { url: FETCH, format: 'module', shortCircuit: true };
  if (name === 'next/server') return go('next/server.js', ctx);
  const base = name.startsWith('@/') ? new URL(name.slice(2), ROOT) : /^\.\.?\//.test(name) && ctx.parentURL?.startsWith('file:') ? new URL(name, ctx.parentURL) : null;
  if (base && !base.pathname.includes('/node_modules/')) {
    for (const end of ['', '.ts', '/index.ts', '.tsx']) {
      const url = base.href + end;
      if (/\.[mc]?[jt]sx?$/.test(url) && existsSync(fileURLToPath(url))) return go(url, ctx);
    }
  }
  return go(name, ctx);
} });
const { storeBoostMetadata } = await import(new URL('lib/v4v/boostbox.ts', ROOT).href);
const { boostFeedId, boostItemId, boostPageUrl, boostagramFeedUrl, playlistRowId, showShareUrl } = await import(new URL('lib/util.ts', ROOT).href);
const { getFeedFromRss } = await import(new URL('lib/pi.ts', ROOT).href);
const { deviceFavoritePodcast } = await import(new URL('lib/device-favorites.ts', ROOT).href);

let fails = 0;
let count = 0;
const eq = (label, got, want) => {
  count++;
  const [g, w] = [got, want].map((v) => (v === undefined ? 'undefined' : JSON.stringify(v)));
  if (g === w) { console.log(`  ok    ${label}`); return; }
  fails++;
  console.log(`  FAIL  ${label}\n          got  ${g}\n          want ${w}`);
};

const SITE = 'https://www.app.example';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const P = '33333333-3333-4333-8333-333333333333';
const SHOW = { id: 7, podcastGuid: A, title: 'Show', url: 'https://feeds.example/show.xml' };
const EP = { id: 70, guid: 'https://show.example/?p=1&x=2', feedId: 7, podcastGuid: A, title: 'Episode 1' };
const EP_LINK = `${SITE}/?podcast=${A}&episode=https%3A%2F%2Fshow.example%2F%3Fp%3D1%26x%3D2`;
const at = (podcast, episode, sec = 0, origin = SITE) => boostPageUrl(origin, podcast, episode, sec);
const HOSTED = 'https://lists.example/feeds/playlists/';
const feedUrl = (podcast) => boostagramFeedUrl(podcast, HOSTED);

/** The record that leaves for BoostBox when `podcast` (and `episode`) is boosted at `sec`. */
async function recordOf(podcast, episode, sec = 0, more = {}) {
  let sent = null;
  globalThis.fetch = async (_url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: 'x', desc: 'd', url: 'https://box.example/boost/x' }), { status: 200 }); };
  await storeBoostMetadata({
    boostagram: { action: 'boost', podcast: podcast.title, url: feedUrl(podcast), ts: sec, episode: episode?.title, episode_guid: episode?.guid, ...more },
    recipient: { name: 'Ada', type: 'lnaddress', address: 'ada@pay.example', split: 1 },
    splitWeight: 1, legMsat: 1000, feedGuid: episode?.podcastGuid ?? podcast.podcastGuid,
    boostLink: at(podcast, episode, sec),
  });
  return sent;
}
const both = (r) => [r.url, r.boost_link];

console.log('\n1. The record: the feed in `url`, the page in `boost_link`');
eq('an episode: its page, at the second of the boost', both(await recordOf(SHOW, EP, 620)), [SHOW.url, `${EP_LINK}&t=620`]);
eq('a show: the show\'s page', both(await recordOf(SHOW, undefined)), [SHOW.url, `${SITE}/?podcast=${A}`]);
{
  const r = await recordOf(SHOW, EP, 620, { remote_feed_guid: B, remote_item_guid: 'song-1' });
  eq('a song inside a show: the episode that the listener played, at that second', both(r), [SHOW.url, `${EP_LINK}&t=620`]);
  eq('...the same feed and item as feed_guid and item_guid', [r.feed_guid, r.item_guid], [A, EP.guid]);
  eq('...and the song stays in remote_*', [r.remote_feed_guid, r.remote_item_guid], [B, 'song-1']);
}
{
  const r = await recordOf({ ...SHOW, podcastGuid: undefined }, { ...EP, podcastGuid: undefined }, 620);
  eq('no page: the feed stays, and there is no boost_link at all', [r.url, 'boost_link' in r], [SHOW.url, false]);
}
{
  // BoostBox's reader takes `boost_link` for the FEED when there is no `url`, and remembers it under the feed's guid.
  const noFeed = { ...SHOW, url: undefined }; // a song of a playlist that waited in the queue (`ownShowOf`)
  eq('a show whose feed address is not known: no boost_link either, though it has a page', [both(await recordOf(noFeed, EP, 620)), at(noFeed, EP, 620)], [[undefined, undefined], `${EP_LINK}&t=620`]);
  eq('...also on a playlist that lives on Nostr only, whose address is no feed', both(await recordOf({ id: 9, podcastGuid: P, title: 'List', medium: 'musicL', url: 'naddr1qqxnzd3exgersv3exymrzvfe' }, EP)), [undefined, undefined]);
}

console.log('\n2. The page');
eq('at the start there is no time in it', at(SHOW, EP, 0), EP_LINK);
eq('whole seconds', at(SHOW, EP, 620.9), `${EP_LINK}&t=620`);
eq('a time that is none', [at(SHOW, EP, NaN), at(SHOW, EP, -3)], [EP_LINK, EP_LINK]);
eq('a live item has no second to link to', at(SHOW, { ...EP, liveStatus: 'live' }, 620), EP_LINK);
eq('a song on an album: the album\'s own link form', at({ ...SHOW, medium: 'music' }, { ...EP, guid: 's' }, 12), `${SITE}/?album=${A}&episode=s&t=12`);
eq('a playlist as a whole', at({ id: 9, podcastGuid: P, title: 'List', medium: 'musicL' }, undefined), `${SITE}/?playlist=${P}`);
{
  const list = { id: 9, podcastGuid: P, title: 'List', medium: 'musicL', url: 'https://feeds.example/list.xml' };
  const song = { id: 90, guid: 's', feedId: 3, podcastGuid: B, title: 'Song' };
  const SONG = `${SITE}/?podcast=${B}&episode=s`;
  eq('a song on a playlist: the song in its own feed, because the playlist\'s feed does not hold it', at(list, song, 5), `${SONG}&t=5`);
  eq('...also on a playlist that was opened by its own address', at({ ...list, id: -9, isPreview: true }, song), SONG);
  eq('...also a row of the playlist database, which has no feed id', at(list, { ...song, id: playlistRowId(B, 's'), feedId: 0 }), SONG);
  eq('...but not a row that Podcast Index does not hold, or did not answer for', ['not-found', 'could-not-ask'].map((unresolved) => at(list, { ...song, id: playlistRowId(B, 's'), feedId: 0, unresolved })), [undefined, undefined]);
  eq('...and never the playlist\'s guid for a row that names no feed', at(list, { ...song, podcastGuid: undefined }), undefined);
}
eq('the other site names itself', at(SHOW, EP, 0, 'https://buddy.example'), EP_LINK.replace(SITE, 'https://buddy.example'));

console.log('\n3. No good page: no link');
eq('no guid of the feed', [at({ ...SHOW, podcastGuid: undefined }, undefined), at({ ...SHOW, podcastGuid: undefined }, { ...EP, podcastGuid: undefined })], [undefined, undefined]);
eq('no guid of the episode: not the show\'s page in its place', at(SHOW, { ...EP, guid: undefined }, 620), undefined);
eq('a live stream that is on Nostr only', at({ id: 0, title: 'Stream' }, { id: 1, feedId: 0, guid: '30311:ab:cd', liveStatus: 'live', title: 'Stream' }), undefined);
{
  // Opened by its own address: a negative id, and the guid can be the public show's.
  const KEY = 'members-key-1234';
  const secret = { ...SHOW, id: -7, isPreview: true, url: `https://feeds.example/p/${KEY}.xml` };
  const secretEp = { ...EP, feedId: -7 };
  eq('a feed opened by its own address', [at(secret, undefined), at(secret, secretEp, 620)], [undefined, undefined]);
  eq('...also when only one of its marks is there', [at(secret, EP), at(SHOW, secretEp), at({ ...secret, isPreview: undefined }, undefined), at({ ...secret, id: 7 }, undefined), at({ ...secret, id: 7 }, EP)], Array(5).fill(undefined));
  eq('...also as a playlist with no guid, whose share link is its address', at({ ...secret, podcastGuid: undefined, medium: 'musicL' }, undefined), undefined);
  eq('a copy that forgot where it came from (a download, a favorite): feed id 0', [at(SHOW, { ...EP, feedId: 0 }), at({ ...SHOW, id: 0 }, { ...EP, feedId: 0 }), at({ ...SHOW, id: 0 }, undefined)], [undefined, undefined, undefined]);

  console.log('\n4. The address of a feed that can be private is in no payment record');
  const record = await recordOf(secret, secretEp, 620);
  eq('a feed opened by its own address: not in the boostagram, which is the keysend TLV', feedUrl(secret), undefined);
  eq('...and nowhere in the BoostBox record', [JSON.stringify(record).includes(KEY), ...both(record)], [false, undefined, undefined]);
  eq('...which still says what was boosted', [record.feed_title, record.item_title, record.item_guid], [secret.title, EP.title, EP.guid]);
  eq('...also when only one of its marks is there (a record on the disk keeps the id alone)', [feedUrl({ ...secret, isPreview: undefined }), feedUrl({ ...secret, id: 7 })], [undefined, undefined]);
  eq('...also as a playlist', feedUrl({ ...secret, medium: 'musicL' }), undefined);
  eq('a copy that forgot where it came from: feed id 0', feedUrl({ ...secret, id: 0, isPreview: undefined }), undefined);
  const own = { id: -9, isPreview: true, title: 'List', medium: 'musicL', podcastGuid: P, url: `${HOSTED}44444444-4444-4444-8444-444444444444.xml` };
  eq('a playlist that this app serves has a negative id too, and its address is public', feedUrl(own), own.url);
  eq('...but not an address that only has ours in it', feedUrl({ ...own, url: `https://feeds.example/?u=${own.url}&key=${KEY}` }), undefined);
  eq('a feed that Podcast Index holds keeps its address', feedUrl(SHOW), SHOW.url);

  // The title goes into both records, and into a boost note.
  const read = async (title) => {
    globalThis.feedXml = `<rss><channel>${title}<item><title>One</title><guid>one</guid></item></channel></rss>`;
    return (await getFeedFromRss(`https://user:${KEY}@feeds.example/p/${KEY}-${title.length}.xml?auth=${KEY}`))?.podcast.title;
  };
  eq('a feed with a title keeps it', await read('<title>Members</title>'), 'Members');
  eq('a feed with no title is called by its host, not by its address', [await read(''), await read('<title></title>')], ['feeds.example', 'feeds.example']);
  eq('...also as a favorite of this device', deviceFavoritePodcast({ feedUrl: secret.url, title: '' }).title, 'feeds.example');
}

console.log('\n5. `feedID` and `itemID` are ids of Podcast Index, or absent');
{
  const ids = (podcast, episode) => [boostFeedId(podcast, episode), boostItemId(episode)];
  const none = [undefined, undefined];
  eq('a feed and an episode that Podcast Index holds keep theirs', ids(SHOW, EP), [7, 70]);
  // A number below 0 is made in this app, and names nothing at a receiver.
  eq('a feed opened by its own address, and its episode', ids({ ...SHOW, id: -7, isPreview: true }, { ...EP, id: -70, feedId: -7 }), none);
  eq('...also when the copy on the disk keeps the id alone', ids({ ...SHOW, id: -7 }, { ...EP, id: -70, feedId: -7 }), none);
  eq('a new episode of a show that Podcast Index holds, read from RSS', ids(SHOW, { ...EP, id: -70 }), [7, undefined]);
  eq('a playlist that this app serves, and a song on it', ids({ id: -9, isPreview: true, title: 'List', medium: 'musicL', podcastGuid: P }, { ...EP, id: playlistRowId(A, 'song'), feedId: -9 }), none);
  // `streamToEpisode` (lib/nostr/live-streams.ts): its made id is above 0.
  eq('a live stream that is on Nostr only', ids({ id: 0, title: 'Stream' }, { id: 7, feedId: 0, guid: '30311:ab:cd', liveHostPubkey: 'ab', title: 'Stream' }), none);
  eq('no id, and ids that are no ids', [ids({ ...SHOW, id: 0 }, { ...EP, id: 0 }), ids({ ...SHOW, id: NaN }, { ...EP, id: NaN })], [none, none]);
  eq('a boost of a show names no episode', ids(SHOW, undefined), [7, undefined]);
}

console.log('\n6. The share links did not change');
eq('with no window and no origin: no link', showShareUrl(SHOW, EP.guid, 620), null);
globalThis.window = { location: { origin: 'https://here.example' } };
eq('with none given: the page\'s own origin', showShareUrl(SHOW), `https://here.example/?podcast=${A}`);
eq('the record never takes the page\'s own origin (a preview, a phone on the home network)', at(SHOW, EP), EP_LINK);

console.log(fails ? `\n${fails} of ${count} failed` : `\nAll ${count} passed`);
process.exit(fails ? 1 : 0);
