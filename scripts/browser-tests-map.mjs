// What `npm run e2e` has to know about a browser test and cannot read from it. A test that is
// NOT named here runs as it is, on the plain build with a shared server. So a new test needs
// a line only when it asks for more than that. docs/testing.md, "The test runner".

/** The throwaway admin of the community tests (e2e-community-api.mjs derives its key from a fixed string). */
const TEST_ADMIN = 'npub1nzwqkakt2cuhrlwfhme3asrvx4s0xfyadm57tkpu2a39t9hqtahs7fsn89';

/** The port that the community builds carry in their feed address, so their server listens there. */
export const COMMUNITY_PORT = 4078;

const COMMUNITY = {
  NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_CLIPS: 'on',
  NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN: `http://localhost:${COMMUNITY_PORT}`,
};

/**
 * A profile is one build. `NEXT_PUBLIC_*` values are compiled in, so another value is another
 * build. `dev: true` starts `next dev` in place of a build: for values that one or two tests need.
 */
export const PROFILES = {
  plain: { env: {} },
  source: { dev: true, env: {} }, // the files alone: for a test that opens no app
  alpha: { env: { NEXT_PUBLIC_ALPHA: '1' } },
  community: { env: COMMUNITY },
  nostr: { env: { ...COMMUNITY, NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_CLIP_EVENTS: 'on', NEXT_PUBLIC_GOOGLE_CLIENT_ID: 'e2e' } },
  moderator: { dev: true, env: { NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST: '$(node scripts/e2e-nostr-playlist-mod.mjs --print-moderator)' } },
  pointer: { dev: true, env: { NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS: 'on' } },
  buddy: { dev: true, env: { ...COMMUNITY, NEXT_PUBLIC_BRAND: 'buddy' } },
  buddyfeeds: { dev: true, env: { ...COMMUNITY, NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN: 'https://www.boostmebuddy.com' } },
  irc: { dev: true, env: { NEXT_PUBLIC_IRC_GATEWAY_URL: 'ws://127.0.0.1:6790/' } },
};

const db = { db: true, server: { ADMIN_NPUBS: TEST_ADMIN } };

/**
 * One line per test that needs more. All of these are optional:
 *   profile   the build (default `plain`)
 *   args      arguments of the script
 *   env       values for the script. `$SITE_KEY` is a throwaway key made for this one run
 *   server    values for the app server: the test gets a server of its own
 *   db        an empty Postgres with scripts/community-schema.sql, and a server of its own
 *   needs     `ffmpeg`, `pi` (a Podcast Index key), `pgbin`: no such thing on this machine, no run
 *   minutes   its time limit (default 6)
 *   none      it opens no app server of the runner (it starts its own, or needs none)
 */
export const TESTS = {
  queuesync: { profile: 'alpha', minutes: 10 },
  nowsync: { profile: 'alpha' },
  favoldcopy: { profile: 'alpha' },

  communityapi: { profile: 'community', ...db },
  clipsapi: { profile: 'community', ...db },
  clips: { profile: 'community', ...db, needs: ['pi'] },
  clipspublic: { profile: 'community', ...db },
  clipsshow: { profile: 'community', ...db },
  clipsadmin: { profile: 'community', ...db },
  clipzap: { profile: 'community', ...db },
  clippage: { profile: 'community', ...db, needs: ['pi'] },
  cliphidename: { profile: 'community', ...db },
  communityui: { profile: 'community', ...db, needs: ['pi'] },
  guestplaylist: { profile: 'community', ...db, needs: ['pi'] },
  playlistopml: { profile: 'community', ...db },
  playlistarchive: { profile: 'community', ...db },
  npubplaylists: { profile: 'community', ...db },
  block: { profile: 'community', ...db },
  admin: { profile: 'community', ...db, server: { ADMIN_NPUBS: '$(node scripts/e2e-admin.mjs --admin-npub)' } },
  demuadmin: { profile: 'community', ...db, server: { ADMIN_NPUBS: TEST_ADMIN, BMB_FENCE_RELAY: 'ws://127.0.0.1:5138' } },
  savetoplaylist: { profile: 'community' },
  addalbum: { profile: 'community' },
  addsongsart: { profile: 'community' },
  coverpreview: { profile: 'community' },
  playlistzap: { profile: 'community' },
  playlisttrackids: { profile: 'community' },

  clipnostr: { profile: 'nostr', ...db },
  nostrplaylist: { profile: 'nostr' },
  nostrmaker: { profile: 'nostr', ...db, args: '--both' },
  nostrconsent: { profile: 'nostr', ...db, minutes: 12 },
  nostrmod: { profile: 'moderator' },
  nostrpointer: { profile: 'pointer', ...db },
  clipbrand: { profile: 'buddy', ...db, needs: ['pi'] },
  communitynote: { profile: 'buddyfeeds', ...db, minutes: 12 },

  sitestamp: {
    server: { SITE_NOSTR_SK: '$SITE_KEY', SITE_STAMP_LNADDRESS: 'stamp@127.0.0.1:3418', SITE_SIGN_REQUIRE_STAMP: 'on' },
    env: { E2E_SITE_SK: '$SITE_KEY', E2E_REQUIRE_STAMP: 'on', E2E_LOCAL_SHOW: '1' }, minutes: 12,
  },
  unconfirmed: { server: { SITE_NOSTR_SK: '$SITE_KEY' }, minutes: 14 },
  irc: { profile: 'irc', args: '--browser $APP_URL', minutes: 12 },

  fence: { none: true },
  playlistpicache: { none: true, needs: ['pi'] },
  renumbered: { none: true },
  livestations: { none: true },
  adminstations: { none: true, db: true },
  democopy: { none: true },
  newmusiccopy: { none: true },
  dbmove: { none: true, needs: ['pgbin'] },
  readtrust: { profile: 'source', none: true },
  vpsummary: { profile: 'source', none: true },
  boostreads: { profile: 'source', none: true },
  boostrelay: { profile: 'source', none: true },
  paidnotes: { profile: 'source', none: true },

  mainvideo: { needs: ['ffmpeg'], minutes: 14 },
  bgvideo: { needs: ['ffmpeg'], minutes: 10 },
  livestart: { needs: ['ffmpeg'], minutes: 10 },
  livecatchup: { needs: ['ffmpeg'], minutes: 10 },
  nativehls: { needs: ['ffmpeg'] },
  boosttrack: { needs: ['ffmpeg', 'pi'] },
  mutes: { minutes: 14 },
};

/** Scripts that measure or look, and fail on nothing. They are not in the full set. */
export const NOT_TESTS = {
  nostrperf: 'measures how long the feed takes, and asserts nothing',
  dlprobe: 'measures the memory of a download, and asserts nothing (Linux only)',
  dlmemory: 'measures the memory of a download, and asserts nothing (Linux only)',
};

/** Tests that the runner cannot run today, each with its reason. */
export const CANNOT = {
  beta: 'looks at a deployed site (beta or alpha), or at a build made for one of its three modes',
  playlistpings: 'needs its own stub process and six values at the server: the header of the script has the commands',
};

/** Tests that were red on `ui-batch` on their own when the runner was made. They still run, and still count as red. */
export const KNOWN_RED = {};
