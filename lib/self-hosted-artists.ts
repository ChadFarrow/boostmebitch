// The artists whose album on another host may take the place of their Wavlake copy in the
// lists, and where that copy stands. The rule that reads it is lib/self-hosted-first.ts.
//
// **StableKraft has the same list** (ChadFarrow/stablekraft-app,
// `lib/catalog/self-hosted-artists.ts`): change both, or the two sites show two answers.
//
// A hand-kept list, because a name and a title do not prove who published a feed: any
// person can publish one with the same artist and title, and would then get the boosts.
// Chad, 2026-12-21, for both sites: a new artist shows twice until an agent adds the
// artist. The 13 below were proven that day by audio (the same recording on both hosts) and by the
// payee (the address pays this artist only); stablekraft-app PR #380 has the table. To add
// an artist, prove the same two things first.
//
// IMPORT-FREE, not even `import type`: `npm run check:twocopies` loads this file under
// plain Node (`scripts/import-free.mjs`).

export interface SelfHostedArtist {
  /** As the feed writes it; case and outer spaces do not matter. */
  artist: string;
  /** The start of the feed's URL, with the slash at the end: the artist's own host, or their folder. */
  from: string;
  /**
   * Needed on a shared host (Fountain): the place does not name the artist there, and the
   * addresses do. The artist's own address first, then any other one the artist pays. A copy
   * that names an address outside this list, or pays the artist half or less, is not confirmed.
   */
  pays?: readonly string[];
}

const FOUNTAIN = 'https://feeds.fountain.fm/';
/** Fountain's own share, which it adds to every block. */
const FOUNTAIN_FEE = 'boostbot@fountain.fm';

export const SELF_HOSTED_ARTISTS: readonly SelfHostedArtist[] = [
  { artist: 'Angels Junk', from: 'https://angelsjunkmusic.com/' },
  { artist: 'Anxious Observers', from: 'https://hoverstone.com/PC2/' },
  { artist: 'Ben Kai', from: FOUNTAIN, pays: ['lorenzodemedici@fountain.fm', FOUNTAIN_FEE] },
  { artist: 'Haleen', from: FOUNTAIN, pays: ['haleen@fountain.fm', FOUNTAIN_FEE] },
  { artist: 'Let Em Riot', from: 'https://s3.us-east-1.amazonaws.com/rss.letemriot.com/' },
  { artist: 'Longy', from: 'https://headstarts.uk/msp/longy/' },
  { artist: 'Lucas Maddy', from: FOUNTAIN, pays: ['user18659677@fountain.fm', FOUNTAIN_FEE] },
  { artist: 'Perceptronik', from: FOUNTAIN, pays: ['user69955399@fountain.fm', FOUNTAIN_FEE] },
  { artist: 'Prosperous Soul', from: FOUNTAIN, pays: ['prosperous7soul@fountain.fm', 'phantompower@strike.me', FOUNTAIN_FEE] },
  { artist: 'Rampage Boys', from: FOUNTAIN, pays: ['rampageboys@fountain.fm', FOUNTAIN_FEE] },
  { artist: "Rock'n'Roll Breakheart", from: 'https://rocknrollbreakheart.com/' },
  { artist: "Rock'n'Roll Submarines", from: 'https://rocknrollbreakheart.com/' },
  { artist: 'Steered', from: FOUNTAIN, pays: ['user60552216@fountain.fm', FOUNTAIN_FEE] },
];
