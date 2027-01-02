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
  alphafull: { env: { NEXT_PUBLIC_ALPHA: '1', NEXT_PUBLIC_CLIPS: 'on', NEXT_PUBLIC_COMMUNITY_PLAYLISTS: 'on', NEXT_PUBLIC_NOSTR_PLAYLISTS: 'on', NEXT_PUBLIC_CLIP_EVENTS: 'on' } }, // every switch is on the screen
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
 *   needs     `ffmpeg`, `pi` (a Podcast Index key), `webkit` (scripts/webkit.mjs), `pgbin`: no such thing on this machine, no run
 *   minutes   its time limit (default 6)
 *   parts     a long script that can run some of its sections: one run per list, side by side. `by` is
 *             how it takes the list (a value, or a flag); `found` finds the sections in the
 *             script, and `check:e2epick` compares them with the lists
 *   also      more runs of the same script, each with what differs from the first one (with `parts`:
 *             beside the lists)
 *   feed      it reads a community feed at its address, so its server is at COMMUNITY_PORT
 *   chromes   how many browsers it has at the same time, when it is more than one; the runner
 *             measures the real need at the first run
 *   reads     it GETs a public host itself (a relay's page); it still posts nowhere
 *   none      it opens no app server of the runner (it starts its own, or needs none)
 */
export const TESTS = {
  settings: { profile: 'alphafull', minutes: 10 }, // the page with every switch that a build can have
  nostrposts: { profile: 'alphafull', also: [{ profile: 'switches', env: { TWO: '1', ONLY: 'first,top,table,keeps' } }] }, // with streamed sats, and without
  queuesync: { profile: 'alpha', minutes: 10 },
  nowsync: { profile: 'alphafull' },
  soundplace: { profile: 'alphafull' },
  bookmarksync: { profile: 'alphafull' },
  sitesettings: {
    profile: 'alphafull', minutes: 12,
    parts: { by: 'ONLY', found: /^ {4}async ([a-z]+)\(\) \{/gm, lists: ['asks,change,stream,day,no,accounts,closed,off,both,bad', 'there,here,press,shared,money,later,waits,answer,signin,queue', 'firstkey,firstboth,firstext,firstremote,firstamber'] },
    // The main site and Boost Me Buddy, which share one note.
    also: [
      { profile: 'switches', env: { SITE: 'www', ONLY: 'firstkey,firstboth,firstext,firstremote,firstamber,change,there,here,closed,stream,money,later,shared,off,accounts,signin' } },
      { profile: 'buddy', env: { SITE: 'www', ONLY: 'firstkey,firstboth,firstext,money' } },
    ],
  },
  // The row "My playlists" is only in a build with community playlists.
  accountmenu: { also: [{ profile: 'alphafull', env: { PLAYLISTS: '1' } }] },
  npmenu: { also: [{ profile: 'alphafull', env: { PLAYLISTS: '1' } }] },
  favoldcopy: { profile: 'alpha' },
  // The button "None" is on alpha only.
  streamname: { also: [{ profile: 'alpha', env: { ALPHA: '1', ONLY: '17,18,19' } }] },
  // The switch is on alpha only.
  streamrecord: { profile: 'alpha', parts: { by: 'ONLY', found: /^ {2}async (\w+)\(t\) \{/gm, lists: ['songs,pertrack,relays', 'onlyboosts,onlyboostsno', 'fails,hidden,closed', 'off,refused', 'anon,row'] } },
  // The route is on alpha only: the second run looks that no other build has it.
  recordsigner: { profile: 'alpha', none: true, also: [{ profile: 'plain', env: { ALPHA: '0' } }] },
  // Alpha syncs more settings, so there a boost has more to keep to itself. Its picker is one: no section 2.
  nostrchoice: { also: [{ profile: 'alpha', env: { ALPHA: '1', ONLY: '1,3,6' } }] },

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
  deadfeed: { profile: 'switches', needs: ['pi'] },
  playlistgone: { profile: 'switches', needs: ['pi'], feed: true, server: { BMB_FIXED_CURATED: '1' } },
  coverpreview: { profile: 'switches' },
  playlistzap: { profile: 'pointer' }, // its playlists have the default feed address
  playlisttrackids: { profile: 'switches' },

  clipnostr: { profile: 'switches', ...db, needs: ['pi'] },
  clipcard: { profile: 'switches', needs: ['pi'], also: [{ profile: 'plain', args: '--off' }] },
  clippost: { profile: 'switches', ...db, needs: ['pi', 'ffmpeg'], also: [{ profile: 'plain', db: false, args: '--off' }] },
  clipread: { profile: 'switches', ...db, needs: ['pi', 'ffmpeg', 'webkit'] }, // Playwright's WebKit, not Chrome
  clipsound: { profile: 'switches', ...db, needs: ['pi', 'ffmpeg', 'webkit'] },
  clipbookmarks: { // its last part is in WebKit, where there is one
    profile: 'switches', ...db, needs: ['pi', 'ffmpeg'], also: [{ profile: 'plain', db: false, args: '--off' }],
    parts: { by: 'ONLY', found: /^ {2}if \(runs\((\d+)\)/gm, lists: ['1,9', '2,8', '4', '6,7', '10'] },
  },
  askback: { profile: 'switches', needs: ['pi'] },
  headerpicturewebkit: { needs: ['webkit'] },
  ...Object.fromEntries(['streamfollow', 'streamfollowwebkit'].map((n) => [n, {
    ...(n.endsWith('webkit') ? { needs: ['webkit'] } : {}), parts: { by: 'ONLY', found: /^if \(runs\((\d+)\)/gm, lists: ['1,6', '2,4', '3', '5'] },
  }])),
  covertapwebkit: { needs: ['webkit'] },
  askbackwebkit: { profile: 'switches', needs: ['pi', 'webkit'] },
  livechannelwebkit: { needs: ['webkit'] },
  clipvideo: {
    profile: 'switches', ...db, needs: ['pi', 'ffmpeg'], also: [{ profile: 'plain', db: false, args: '--off' }],
    parts: { by: 'ONLY', found: /^ {2}if \(runs\((\d+)\)/gm, lists: ['1,2', '3,4', '5,8', '6', '7'] },
  },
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
    // The app's own relay is on alpha only. An address of its own: both runs can be at work at once.
    also: [{
      profile: 'alpha', server: { SITE_NOSTR_SK: '$SITE_KEY', SITE_STAMP_LNADDRESS: 'stamp@127.0.0.1:3419', SITE_SIGN_REQUIRE_STAMP: 'on' },
      env: { E2E_SITE_SK: '$SITE_KEY', E2E_REQUIRE_STAMP: 'on', E2E_LOCAL_SHOW: '1', E2E_STAMP_ADDRESS: 'stamp@127.0.0.1:3419', ALPHA: '1', ONLY: '2,3,8,9,11,12,16,17' },
    }],
  },
  unconfirmed: { server: { SITE_NOSTR_SK: '$SITE_KEY' }, minutes: 14, needs: ['pi'] },
  irc: { profile: 'irc', args: '--browser $APP_URL', minutes: 12 },

  pairing: { reads: true },
  liveurl: { args: '$APP_URL' },
  livefirst: { args: '$APP_URL' },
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
  ownlists: { profile: 'source', none: true },
  ownposts: { profile: 'source', none: true },
  payeeread: { profile: 'source', none: true },
  outage: { profile: 'alphafull', minutes: 8, also: [{ env: { BIG: 'silent', ONLY: 'boost,lists,first,signin' } }] }, // the big relays refuse, and then say nothing
  signerwait: { profile: 'alphafull', minutes: 10 }, // every press that signs: playlists and clips too
  ownrelay: { profile: 'source', none: true },
  paidnotes: { profile: 'source', none: true },

  mainvideo: {
    needs: ['ffmpeg'], minutes: 12,
    parts: { by: 'ONLY', found: /\bsection\((\d+),/g, lists: ['1,2,3,4,5,6,7', '8,9,10,11,12,13,14', '15,16,28', '17,18,19,20,21', '22,23,24,25,26,27'] },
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
  newplaylist: { needs: ['pi'] },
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
  streamboth: { // the clip maker is only in a build with the clips on
    minutes: 10, parts: { by: 'ONLY', found: /^ {2}async (?!maker)(\w+)\(t\) \{/gm, lists: ['show,nosongs,lastpart,skipped', 'reload,change,line,playlist', 'album,switches,before,oneshow,nopayee,channel,bits'] },
    also: [{ profile: 'alphafull', env: { ONLY: 'maker' } }],
  },
  // The list of what did not arrive is on alpha only.
  heldsats: { minutes: 10, also: [{ profile: 'alpha', env: { ALPHA: '1', ONLY: '22,23,24' } }], parts: { by: 'ONLY', found: /^section\((\d+),/gm, lists: ['1,2,3,4', '5,6,7,8', '9,10,17,11', '12,13,14,18', '19,20,15,16,21'] } },
  signalwait: { minutes: 8, parts: { by: 'ONLY', found: /\bsection\((\d+),/g, lists: ['1,2,3,4,5,6,7', '8,9,10,13', '11,12,14,15,16,17'] } },
};

/**
 * The tests of a payment change and of a sign-in change, by name (Chad, 2026-12-27). `npm run e2e -- set money`
 * runs one, `set money signin` both; when, is in docs/testing.md, "The test runner". Each guards who is paid, how
 * much, how often and from which wallet; or that a sign-in, a switch or a sign-out loses, leaks and signs nothing.
 * No real payment is in them. `check:e2epick` fails on a name that the runner cannot run.
 */
export const SETS = {
  money: ['boosttrack', 'boostunpaid', 'unconfirmed', 'heldsats', 'valuetotal', 'livepayees', 'payeeread', 'zappayee', 'boosttap', 'rsspay', 'renumbered', 'streamname', 'streamboth', 'weblnrail', 'walletfirst', 'nwcrelay', 'sitestamp', 'latesplits'],
  signin: ['signin-favorites', 'nostrconsent', 'lockedphone', 'sealedsecrets', 'keyatrest', 'accountswitch', 'claveentries', 'bunkerrestore', 'signoutsaving', 'sparkclose', 'favprivate', 'mutesafe'],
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

/** Tests that are red on `ui-batch` on their own, each with what is known of the cause. They still run, and still count as red. */
export const KNOWN_RED = {};

/** How the first red check of each of them begins. Another first line is another fault, and
 *  no known one. A list: it begins one way or the other. */
export const KNOWN_FIRST = {};
