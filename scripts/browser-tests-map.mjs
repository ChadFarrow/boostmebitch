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
  // No Google client id: with one, each page fetches Google's script from the internet, and only
  // the tests of the Google sign-in need that (`switches`, `dev`).
  plain: { env: {} },
  source: { dev: true, env: {} }, // the files alone: for a test that opens no app
  alpha: { env: { NEXT_PUBLIC_ALPHA: '1' } },
  alphafull: { env: { NEXT_PUBLIC_ALPHA: '1', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on' } }, // every switch is on the screen
  // Community playlists, clips and Nostr playlists: their tests run on one build.
  switches: { env: { ...COMMUNITY, NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS: 'on', NEXT_PUBLIC_CLIP_EVENTS: 'on', NEXT_PUBLIC_GOOGLE_CLIENT_ID: 'e2e' } },
  moderator: { dev: true, env: { NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_PLAYLIST_MODERATORS_TEST: '$(node scripts/e2e-nostr-playlist-mod.mjs --print-moderator)' } },
  pointer: { dev: true, env: { NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS: 'on' } },
  dev: { dev: true, env: { NEXT_PUBLIC_GOOGLE_CLIENT_ID: 'e2e' } }, // a chunk keeps the name of its package
  copies: { dev: true, env: { ...COMMUNITY, NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on' } },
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
 *   parts     a long script that can run some of its sections: one run per list, side by side. `by` is
 *             how it takes the list (a value, or a flag); `found` finds the sections in the
 *             script, and `check:e2epick` compares them with the lists
 *   also      more runs of the same script, each with what differs from the first one
 *   feed      it reads a community feed at its address, so its server is at COMMUNITY_PORT
 *   chromes   how many browsers it has at the same time, when it is more than one; the runner
 *             measures the real need at the first run
 *   reads     it GETs a public host itself (a relay's page); it still posts nowhere
 *   none      it opens no app server of the runner (it starts its own, or needs none)
 */
export const TESTS = {
  queuesync: { profile: 'alpha', minutes: 10 },
  nowsync: { profile: 'alpha' },
  sitesettings: {
    profile: 'alphafull', minutes: 12,
    parts: { by: 'ONLY', found: /^ {4}async (?!notalpha)([a-z]+)\(\) \{/gm, lists: ['asks,change,stream,day,no,accounts,closed,off,both,bad', 'there,here,press,shared,money,later,waits,answer,signin,queue'] },
  },
  favoldcopy: { profile: 'alpha' },

  communityapi: { profile: 'switches', ...db, needs: ['pi'], feed: true },
  clipsapi: { profile: 'switches', ...db, needs: ['pi'] },
  clips: { profile: 'switches', ...db, needs: ['pi'] },
  clipspublic: { profile: 'switches', ...db, needs: ['pi'] },
  clipsshow: { profile: 'switches', ...db, needs: ['pi'] },
  collect: { profile: 'copies', ...db, needs: ['pi'], feed: true, reads: true, minutes: 12,
    server: { ADMIN_NPUBS: '$(node scripts/e2e-collect.mjs --admin-npub)', COMMUNITY_COLLECT_PODPING: 'on', PODPING_VIEWER_URL: 'http://127.0.0.1:3152' },
    also: [
      { args: '--sites', server: { ADMIN_NPUBS: '$(node scripts/e2e-collect.mjs --admin-npub)', COMMUNITY_COLLECT_LISTS: 'on' } },
      { args: '--off', server: { ADMIN_NPUBS: '$(node scripts/e2e-collect.mjs --admin-npub)' } },
    ] },
  clipsadmin: { profile: 'switches', ...db, needs: ['pi'] },
  clipzap: { profile: 'switches', ...db, needs: ['pi'] },
  clippage: { profile: 'switches', ...db, needs: ['pi'] },
  cliphidename: { profile: 'switches', ...db, needs: ['pi'] },
  communityui: { profile: 'switches', ...db, needs: ['pi'], feed: true },
  guestplaylist: { profile: 'switches', ...db, needs: ['pi'], feed: true },
  playlistopml: { profile: 'switches', ...db, feed: true },
  playlistarchive: { profile: 'switches', ...db, needs: ['pi'], feed: true },
  npubplaylists: { profile: 'switches', ...db },
  block: { profile: 'switches', ...db, needs: ['pi'], feed: true, minutes: 10 },
  admin: { profile: 'switches', ...db, server: { ADMIN_NPUBS: '$(node scripts/e2e-admin.mjs --admin-npub)' } },
  demuadmin: { profile: 'switches', ...db, needs: ['pi'], server: { ADMIN_NPUBS: TEST_ADMIN, BMB_FENCE_RELAY: 'ws://127.0.0.1:5138' } },
  savetoplaylist: { profile: 'switches', needs: ['pi'] },
  addalbum: { profile: 'switches' },
  addsongsart: { profile: 'switches', needs: ['pi'] },
  coverpreview: { profile: 'switches' },
  playlistzap: { profile: 'pointer' }, // its playlists have the default feed address
  playlisttrackids: { profile: 'switches' },

  clipnostr: { profile: 'switches', ...db, needs: ['pi'] },
  nostrplaylist: { profile: 'switches', needs: ['pi'] },
  nostrmaker: { profile: 'copies', needs: ['pi'], also: [{ ...db, args: '--both' }] },
  nostrconsent: {
    profile: 'switches', ...db, minutes: 10,
    parts: {
      by: '--only=', found: /^ {2}async (?!shots)([a-z]+)\(\) \{|^ {2}([a-z]+): \(\) => settingsThrough/gm,
      lists: ['settingsmerge,settingswait,loads,maker', 'clavesettings,ambersettings,settingsaccount', 'bunker,syncmutes,syncsettings,edit,refuse,delete,local', 'sparkbackup,away', 'googlesignup,lists,reading,boost'],
    },
  },
  nostrmod: { profile: 'moderator', needs: ['pi'] },
  nostrpointer: { profile: 'pointer', ...db, needs: ['pi'], reads: true }, // follows a redirect of a public host
  clipbrand: { profile: 'buddy', ...db, needs: ['pi'] },
  communitynote: { profile: 'buddyfeeds', ...db, minutes: 12, needs: ['pi'] },

  sitestamp: {
    server: { SITE_NOSTR_SK: '$SITE_KEY', SITE_STAMP_LNADDRESS: 'stamp@127.0.0.1:3418', SITE_SIGN_REQUIRE_STAMP: 'on' },
    env: { E2E_SITE_SK: '$SITE_KEY', E2E_REQUIRE_STAMP: 'on', E2E_LOCAL_SHOW: '1' }, minutes: 12,
  },
  unconfirmed: { server: { SITE_NOSTR_SK: '$SITE_KEY' }, minutes: 14, needs: ['pi'] },
  irc: { profile: 'irc', args: '--browser $APP_URL', minutes: 12 },

  pairing: { reads: true },
  liveurl: { args: '$APP_URL' },
  audiopieces: { reads: true }, // asks a public audio host itself whether it answers
  artgif: { reads: true },
  favprivate: {
    minutes: 8,
    parts: { by: '--only=', found: /^if \(runs\((\d+)\)/gm, lists: ['1,2,3,4,5,6,7,8', '9,10,11,12,13,14,15', '16,17,18,19,20,21'] },
  },
  bunkerscan: { chromes: 4 },
  csp: { profile: 'switches' }, // the two tests of the Google row
  signeradvice: { profile: 'switches' },
  iosapp: { profile: 'dev', minutes: 5 },
  extrecheck: { profile: 'dev' }, // it looks into the store through webpack's runtime
  lockedphone: { profile: 'dev' }, // section 5 finds the restore by the name of a function
  playlistcounts: { needs: ['pi'] },
  // Each opens a real show or album, and the app server gets that from Podcast Index.
  ...Object.fromEntries(`actionsmenu album artbytes artgate audioproxy boostclosed boostnote coverladder
    favitemfirst favnewmedium favparentmedium favsongart lyrics music-hold notewording opml playbacklog
    playsource queue receiptspaused recommended restorecheck resume seekhover slowdl speed speed-gaps
    stickyhover storagefull streamdialog streamusd typeicons valuetotal walletfirst whatsnew`.split(/\s+/).map((n) => [n, { needs: ['pi'] }])),

  fence: { none: true },
  playlistpicache: { none: true, needs: ['pi'], reads: true }, // its own servers read a feed at its public host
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

  mainvideo: {
    needs: ['ffmpeg'], minutes: 12,
    parts: { by: 'ONLY', found: /\bsection\((\d+),/g, lists: ['1,2,3,4,5,6,7', '8,9,10,11,12,13,14', '15,16', '17,18,19,20,21', '22,23,24,25,26,27'] },
  },
  bgvideo: {
    needs: ['ffmpeg'], minutes: 12,
    parts: { by: 'ONLY', found: /\bsection\('?(\d+\w?)'?,|^ {2}\['?(\d+\w?)'?, '/gm, lists: ['1,1b,1c,2,3,4,7,7b,8', '5,6,9,9b,9c,9d,10,11'] },
  },
  livestart: { needs: ['ffmpeg'], minutes: 10 },
  livecatchup: { needs: ['ffmpeg', 'pi'], minutes: 10 },
  nativehls: { needs: ['ffmpeg', 'pi'] },
  boosttrack: { needs: ['ffmpeg', 'pi'] },
  nwcrelay: { needs: ['pi'] }, // its BOOST is on a song of a real playlist
  sheetfit: { profile: 'switches', needs: ['pi'] }, // it looks for the Google row
  modalclose: { needs: ['pi'] },
  rsspay: { needs: ['pi'], minutes: 8 },
  history: { needs: ['pi'] },
  menuedge: { needs: ['pi'] },
  boostdraft: { needs: ['pi'] },
  feedbuttons: { needs: ['pi'] },
  earlier: { needs: ['pi'] },
  weblnrail: { needs: ['pi'] },
  weblnprompt: { needs: ['pi'] },
  splitsrow: { needs: ['pi'] },
  moved: { needs: ['pi'] },
  boosttap: { needs: ['pi'] },
  boostfooter: { needs: ['pi'] },
  boostdefault: { needs: ['pi'] },
  boostdraftsend: { needs: ['pi'] },
  mentionlinks: { needs: ['pi'] },
  mutes: { minutes: 14, parts: { by: '--only=', found: /\bsection\('(\w+)',/g, lists: ['1,2,2b,3,4,6,7', '5'] } },
  heldsats: { minutes: 10, parts: { by: 'ONLY', found: /^section\((\d+),/gm, lists: ['1,2,3,4', '5,6,7,8', '9,10,17,11', '12,13,14,18', '19,20,15,16'] } },
  signalwait: { minutes: 8, parts: { by: 'ONLY', found: /\bsection\((\d+),/g, lists: ['1,2,3,4,5,6,7', '8,9,10,13', '11,12,14,15,16,17'] } },
};

/** Scripts that measure or look, and fail on nothing. They are not in the full set. */
export const NOT_TESTS = {
  nostrperf: 'measures how long the feed takes, and asserts nothing',
  dlprobe: 'measures the memory of a download, and asserts nothing (Linux only)',
  dlmemory: 'measures the memory of a download, and asserts nothing (Linux only)',
};

/** Tests that the runner cannot run today, each with its reason. */
const SPARK = 'opens a real wallet on the Spark network, and the fence of the test Chrome lets nothing be sent there';
export const CANNOT = {
  beta: 'looks at a deployed site (beta or alpha), or at a build made for one of its three modes',
  spark: SPARK,
  sparkfailure: SPARK,
  sparkretired: SPARK,
  playlistpings: 'needs its own stub process and six values at the server: the header of the script has the commands',
};

/** Tests that were red on `ui-batch` on their own when the runner was made. They still run, and still count as red. */
export const KNOWN_RED = {
  irc: 'the live bar is 102 px high with TAP TO RESUME, not 77, and the chat 438 px, not 450; cause not known',
  playlist: 'a show link asks /api/by-guid twice: the page moves from / to /music/view, and that page puts in its own preload hint; one request too many, a fault of the app',
  history: 'back from a show does not reach the show view, and the check of the account menu finds no "Sign in with Nostr"',
  queuesync: 'on the Mac: with the switch off on the phone one read of the list comes; likely, not proven: the test counts the reads of both devices, and the computer is still on',
  communitynote: 'none of the songs of its real playlist comes with the title of its album, and the test starts from one that has it: it needs fixtures',
  splitsrow: 'while the splits are still being read, BOOST does not open in the check; cause not known',
  lyrics: 'its real album has 20 tracks now, not 19, and its playlist row has no lyrics any more: it needs fixtures',
  communityui: 'one song of its real playlist lost its cover, the artist line is not found, and an album search finds nothing; cause not known',
  favnewmedium: 'a real episode does not list its tracks with hearts; cause not known',
  playsource: 'the rows of a real show do not come (Homegrown Hits); cause not known',
  resume: 'a chapter tap plays from another second than the chapter, and the finish is not recorded; cause not known',
  'speed-gaps': 'after "next in queue" the speed is that of the other show; cause not known',
  playbacklog: 'the first play() is logged with an empty element (rs=0), the check wants a loaded one (rs=4); cause not known',
  storagefull: 'the first download is not on the device, and one that should wait is requested; cause not known',
  slowdl: 'after a broken download, RETRY is not found in the list again; cause not known',
  livecatchup: 'a gap of 12 s shows no delay in some runs; likely, not proven: since #814 the player collects about 10 s before it goes on, so the gap is too short',
  savetoplaylist: 'a letter typed into the title is not saved, and "Your playlists" does not list the stub; cause not known',
  nostrmaker: 'the run with both switches on: no "NOSTR COPY" stamp; cause not known',
};

/** How the first red check of each of them begins. Another first line is another fault, and
 *  no known one. A list: it begins one way or the other. */
export const KNOWN_FIRST = {
  irc: '…and tall (',
  playlist: '/api/by-guid was fetched TWICE',
  history: 'back → the show view',
  queuesync: 'it reads nothing, asks nothing, sends nothing',
  communitynote: 'twelve real songs to store',
  splitsrow: 'held: BOOST opens',
  lyrics: 'ONE strip in the tracks area',
  communityui: ['every song with a cover shows it through /api/art', 'store down: not folded into a count'],
  favnewmedium: 'the episode lists its tracks with hearts',
  playsource: 'the rewritten episode rows render',
  resume: 'playback started at the chapter',
  'speed-gaps': ['Next in queue (stepTo)', 'playlist row "Episode'],
  playbacklog: 'the press is logged as intent, then a play() call',
  storagefull: 'A is stored by its own button',
  slowdl: 'RETRY is pressed',
  livecatchup: 'after a 12 s gap: "N s behind"',
  savetoplaylist: 'and the edit landed',
  nostrmaker: 'desktop 1280: stamped NOSTR COPY',
};
