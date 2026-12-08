// Pins `lib/brand.ts` — the table that decides which name this deploy wears.
//
// WHY THIS IS A CHECK AND NOT A CONSTANT SOMEBODY READS:
//
// The whole point of the second brand is that boostmebuddy.com is family
// friendly, so ONE leaked string from the other table is the feature failing —
// and it fails silently, on the deploy nobody is looking at. Every field here
// reaches somewhere a person or a recipient reads it: the page header, the
// `<title>`, a PWA icon label, the boostagram `app_name` an artist's aggregator
// prints, the `client` tag on a PUBLIC Nostr note, and the `sender_name`
// substituted onto an anonymous boost. A kind:1 cannot be edited and a
// boostagram cannot be recalled, so a wrong name is permanent per event.
//
// The other direction costs as much and is quieter still. `brandIdFrom` must
// fall back to `bmb` for anything it does not recognize: a deploy that forgets
// `NEXT_PUBLIC_BRAND`, or spells it wrong, has to keep behaving exactly as the
// original site did rather than serving a half-named page. There is no
// "unbranded" state to fall into, and a typo in a Vercel dashboard is not a
// build error.
//
// `naive()` at the foot is the implementation somebody would actually write —
// `raw === 'buddy' ? 'buddy' : 'bmb'`, with no trim and no case fold. It passes
// every ordinary vector and is the reason the replay is TOTAL: each vector is
// recorded as a call and asserted to fail against it, unless it is exempted one
// at a time with `alsoNaive: true` for a legitimate input the wrong version also
// handles.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { importFreeProblems, explainImportFree } from './import-free.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const MOD = 'lib/brand.ts';

const problems = importFreeProblems(MOD);
if (problems.length) {
  explainImportFree(MOD, problems);
  process.exit(1);
}

const { BRANDS, BRAND, APP_VERSION, brandIdFrom, siteTitle, DEFAULT_SENDER_NAME, resolveSenderName, clientTag, noteBrandFor } =
  await import('../lib/brand.ts');

let failures = 0;
const fail = (what, got, want) => {
  failures++;
  console.error(`  FAIL  ${what}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`);
};
const eq = (what, got, want) => {
  if (got === want) return true;
  fail(what, got, want);
  return false;
};
const ok = (what, cond, detail) => {
  if (cond) return true;
  failures++;
  console.error(`  FAIL  ${what}${detail ? `\n          ${detail}` : ''}`);
  return false;
};

// ---------------------------------------------------------------------------
// brandIdFrom — recorded as calls so the naive replay below is total.
// ---------------------------------------------------------------------------

const ID_VECTORS = [
  // The two values a deploy actually sets.
  { args: [undefined], expect: 'bmb', alsoNaive: true, why: 'unset falls back to the original site' },
  { args: ['buddy'], expect: 'buddy', alsoNaive: true, why: 'the buddy deploy' },
  { args: ['bmb'], expect: 'bmb', alsoNaive: true, why: 'the original, named explicitly' },

  // What a dashboard actually contains. Vercel keeps a trailing newline when a
  // value is pasted, and neither case nor whitespace is something a person
  // types reliably — each of these is a buddy deploy silently serving the other
  // brand's name in its header, its title and its boostagrams.
  { args: ['Buddy'], expect: 'buddy', why: 'capitalized in the dashboard' },
  { args: ['BUDDY'], expect: 'buddy', why: 'shouted' },
  { args: ['buddy\n'], expect: 'buddy', why: 'pasted with a trailing newline' },
  { args: ['  buddy  '], expect: 'buddy', why: 'pasted with padding' },

  // Fail CLOSED to the original site. An unrecognized value must never produce
  // a third state, and must never guess "buddy" from a partial match.
  { args: [''], expect: 'bmb', alsoNaive: true, why: 'empty is not a brand' },
  { args: ['   '], expect: 'bmb', alsoNaive: true, why: 'whitespace is not a brand' },
  { args: ['bud'], expect: 'bmb', alsoNaive: true, why: 'a prefix is not a match' },
  { args: ['buddies'], expect: 'bmb', alsoNaive: true, why: 'a longer word is not a match' },
  { args: ['notbuddy'], expect: 'bmb', alsoNaive: true, why: 'a suffix match must not count' },
  { args: ['true'], expect: 'bmb', alsoNaive: true, why: 'a boolean-ish value is not a brand' },
];

console.log('\n  brandIdFrom');
for (const v of ID_VECTORS) {
  eq(`brandIdFrom(${JSON.stringify(v.args[0])}) — ${v.why}`, brandIdFrom(...v.args), v.expect);
}

// ---------------------------------------------------------------------------
// The table itself.
// ---------------------------------------------------------------------------

// The fields that must not go MISSING. It is not the list anything is scanned
// with — every loop below walks `Object.keys(brand)` instead, so a field added
// to the `Brand` interface is scanned the day it is added rather than the day
// somebody remembers this array. A hand-written second list is how
// check-assetlinks.mjs came to have a whole section asserted against nothing.
const REQUIRED = [
  'id', 'displayName', 'shortName', 'wireName', 'domain', 'origin', 'siteNpub',
  'senderName', 'boostSound', 'manifest', 'iconDir', 'userAgent', 'description',
  'androidPackageId', 'androidAppUrl', 'gifSource',
];

/** Every file `app/layout.tsx`, `<AppHeader>`, the manifests, the TWA configs and `fireZapBolt` read out of `iconDir`. */
const ICON_FILES = [
  'icon.svg', 'favicon.svg', 'favicon-32.png', 'icon-192.png', 'icon-512.png',
  'icon-192-maskable.png', 'icon-512-maskable.png', 'apple-touch-icon.png',
  'header-mark.svg', 'zap-bolt.svg',
];

// ---------------------------------------------------------------------------
// The literal values, both brands.
//
// Everything else in this file tests a field's SHAPE. This is the only thing
// that pins its VALUE, and the value is the half a person reads: `wireName`
// goes into every boostagram an artist's aggregator prints, `origin` into the
// deep link and banner URL of a signed kind:1 that can never be edited, and
// `senderName` onto every anonymous boost. `wireName: 'BoostMebitch'` and an
// apex `origin` (which 307-redirects, so the note unfurls no card at all) each
// pass every shape test above and change what recipients see, silently and
// permanently.
//
// So the table is duplicated here on purpose: editing a brand string has to be
// a deliberate two-file change, and the diff on this file is the review.
// ---------------------------------------------------------------------------

const LITERALS = {
  bmb: {
    id: 'bmb',
    displayName: 'Boost Me Bitch',
    shortName: 'Boost Me',
    wireName: 'BoostMeBitch',
    domain: 'boostmebitch.com',
    origin: 'https://www.boostmebitch.com',
    siteNpub: 'npub18qs0flu9sa682vx8l6h7glq7tyhrec8a9y5mf7g8usr3f0fx7syq9kpq9l',
    senderName: 'boostmebitch.com user',
    boostSound: '/boost.mp3',
    manifest: '/manifest.json',
    iconDir: '/icons/bmb',
    userAgent: 'BoostMeBitch/0.1.0 (+https://www.boostmebitch.com)',
    description:
      'Search, listen, and boost Podcasting 2.0 shows over Lightning. Sign in with Nostr.',
    androidPackageId: 'com.boostmebitch',
    androidAppUrl: 'https://github.com/ChadFarrow/boostmebitch/releases',
    gifSource: 'nostrbuild',
  },
  buddy: {
    id: 'buddy',
    displayName: 'Boost Me Buddy',
    shortName: 'Boost Buddy',
    wireName: 'BoostMeBuddy',
    domain: 'boostmebuddy.com',
    origin: 'https://www.boostmebuddy.com',
    siteNpub: 'npub1payksynch9rkj3dt0ps093cqja8c0r8fhq244kyngcendqgh885qzjs08q',
    senderName: 'boostmebuddy.com user',
    boostSound: '/boost-buddy.mp3',
    manifest: '/manifest-buddy.json',
    iconDir: '/icons/buddy',
    userAgent: 'BoostMeBuddy/0.1.0 (+https://www.boostmebuddy.com)',
    description:
      'Search, listen, and boost Podcasting 2.0 shows over Lightning. Sign in with Nostr.',
    androidPackageId: 'com.boostmebuddy',
    androidAppUrl: 'https://zapstore.dev',
    gifSource: 'giphy',
  },
};

console.log('\n  literal values');
for (const [key, want] of Object.entries(LITERALS)) {
  const got = BRANDS[key];
  // Both directions. Missing a field is caught by REQUIRED below; an EXTRA
  // field is caught here, because a new field must be pinned before it ships.
  const extra = Object.keys(got ?? {}).filter((f) => !(f in want));
  ok(`${key} has no field this check does not pin`, extra.length === 0,
    `unpinned: ${JSON.stringify(extra)} — add them to LITERALS`);
  for (const [f, v] of Object.entries(want)) eq(`${key}.${f}`, got?.[f], v);
}

console.log('\n  the table');
const ids = Object.keys(BRANDS);
ok('both brands are present', ids.length === 2 && ids.includes('bmb') && ids.includes('buddy'),
  `got ${JSON.stringify(ids)}`);

for (const [key, b] of Object.entries(BRANDS)) {
  eq(`${key}.id matches its table key`, b.id, key);
  const fields = Object.keys(b);
  for (const f of REQUIRED) {
    ok(`${key}.${f} is still present`, fields.includes(f), `keys: ${JSON.stringify(fields)}`);
  }
  for (const f of fields) {
    ok(`${key}.${f} is a non-empty string`, typeof b[f] === 'string' && b[f].length > 0,
      `got ${JSON.stringify(b[f])}`);
  }
  // The `www` form is load-bearing: the apex 307-redirects to it, and this
  // origin is written into signed, immutable kind:1 notes. An unfollowed
  // redirect is a note with no card at all, forever.
  ok(`${key}.origin is https://www.<domain>`, b.origin === `https://www.${b.domain}`,
    `origin ${JSON.stringify(b.origin)} vs domain ${JSON.stringify(b.domain)}`);
  ok(`${key}.senderName is "<domain> user"`, b.senderName === `${b.domain} user`,
    `got ${JSON.stringify(b.senderName)}`);
  // CamelCase, no spaces — the Helipad-aggregator convention Fountain and
  // StableKraft follow. A space here is what a recipient's tooling splits on.
  ok(`${key}.wireName has no spaces`, !/\s/.test(b.wireName), `got ${JSON.stringify(b.wireName)}`);
  // The npub is the PUBLIC half of this deploy's SITE_NOSTR_SK, and the publish
  // script refuses a key that does not derive it. So a malformed value here does
  // not fail loudly — it makes the guard unsatisfiable, and the only tool that
  // writes the site's kind:0 stops working for that brand with no way to comply.
  // bech32 has no `b`, `i`, `o` or `1` in its data part, which is also why the
  // FORBIDDEN check below can never trip on an npub.
  ok(`${key}.siteNpub is a bech32 npub`, /^npub1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/.test(b.siteNpub),
    `got ${JSON.stringify(b.siteNpub)}`);
  ok(`${key}.boostSound is a root-relative asset`, b.boostSound.startsWith('/'),
    `got ${JSON.stringify(b.boostSound)}`);
  ok(`${key}.manifest is a root-relative asset`, b.manifest.startsWith('/'),
    `got ${JSON.stringify(b.manifest)}`);
  // Shape is not enough: BOTH deploys build from this one repo, so `public/`
  // has to hold BOTH assets and the table only chooses. A path naming a file
  // that isn't there fails silently at runtime in each case — `playBoostSound`
  // swallows the rejected `play()`, so a buddy boost is just quiet, and a
  // missing manifest is a PWA that will not install. `/boost-buddy.mp3` shipped
  // in this table while `public/` held only `boost.mp3`.
  for (const f of ['boostSound', 'manifest']) {
    ok(`${key}.${f} names a file that exists in public/`, existsSync(join(REPO, 'public', b[f])),
      `public${b[f]} is not in the repo`);
  }
  // Same reason, one folder: a missing icon is a blank tile on a home screen or
  // a broken image in Helipad, and nothing at runtime reports it.
  ok(`${key}.iconDir is a root-relative folder`, b.iconDir.startsWith('/') && !b.iconDir.endsWith('/'),
    `got ${JSON.stringify(b.iconDir)}`);
  for (const f of ICON_FILES) {
    ok(`${key}.iconDir holds ${f}`, existsSync(join(REPO, 'public', b.iconDir, f)),
      `public${b.iconDir}/${f} is not in the repo`);
  }
}
ok('the two brands name different icon folders', BRANDS.buddy.iconDir !== BRANDS.bmb.iconDir);

// ---------------------------------------------------------------------------
// The family-friendly property. This is the reason the second brand exists, so
// it is asserted rather than trusted: no user-visible or wire-visible field of
// the buddy brand may carry the original brand's word.
//
// The test is on the SUBSTRING, not on equality, because the leak that matters
// is a field built from the other brand's domain — a sender name, a
// User-Agent, an origin — not a field somebody pasted wholesale.
// ---------------------------------------------------------------------------

console.log('\n  buddy carries nothing from the other brand');
const FORBIDDEN = 'bitch';
// `Object.keys`, never REQUIRED: the field nobody remembered to list is exactly
// the field that ships the leak.
for (const f of Object.keys(BRANDS.buddy)) {
  const v = String(BRANDS.buddy[f]).toLowerCase();
  ok(`buddy.${f} does not contain ${JSON.stringify(FORBIDDEN)}`, !v.includes(FORBIDDEN),
    `got ${JSON.stringify(BRANDS.buddy[f])}`);
}
ok('buddy.displayName is not the original', BRANDS.buddy.displayName !== BRANDS.bmb.displayName);
ok('buddy.wireName is not the original', BRANDS.buddy.wireName !== BRANDS.bmb.wireName);
// Both deploys build from ONE repo, so both assets sit in `public/` and the
// table is the only thing choosing between them. Sharing a path would give the
// buddy site the other brand's ping with nothing on screen saying so.
ok('the two brands name different sound files', BRANDS.buddy.boostSound !== BRANDS.bmb.boostSound);
ok('the two brands name different manifests', BRANDS.buddy.manifest !== BRANDS.bmb.manifest);
// The whole reason the second identity exists. Sharing one key would sign every
// family-friendly site note with the original brand's npub, so a reader
// resolving the author gets the other brand's name, avatar and nip05 — on a
// kind:1 that cannot be edited afterwards.
ok('the two brands have different Nostr identities', BRANDS.buddy.siteNpub !== BRANDS.bmb.siteNpub);

// ---------------------------------------------------------------------------
// The buddy brand's FILES, not just its table row.
//
// `lib/brand.ts` is not the only place the family-friendly name is written
// down, and the table being clean says nothing about the files. Three of them
// are read by something outside this repo, which is what makes a leak here
// expensive and quiet:
//
//   public/manifest-buddy.json   the PWA install dialogue, and Bubblewrap on a
//                                re-`init` — a home-screen label is permanent
//                                until the user reinstalls.
//   android/twa-manifest-buddy.json  the Android app's launcher name and its
//                                package id. Zapstore keys a listing on the
//                                package id, so this is not editable after a
//                                first publish.
//   zapstore-buddy.yaml          the store listing itself.
//
// TWO EXCEPTIONS ARE LEGITIMATE AND BOTH ARE NARROW. `signingKey.alias` is a
// keystore-internal name for an entry inside a .jks that both apps share; it
// reaches no user and renaming it would orphan the key. `repository:` is the
// real GitHub URL, and the repo keeps the original name on purpose (CLAUDE.md
// says so) — a store listing that links to a repository that does not exist is
// worse than one that links to an honestly-named one. Everything else is a
// failure. They are exempted by exact path, never by a substring rule, so a
// third leak cannot arrive by resembling one of these.
// ---------------------------------------------------------------------------

console.log('\n  the buddy brand carries nothing from the other brand ON DISK');

/** JSON pointer-ish paths whose value may legitimately hold the other word. */
const ALLOWED = {
  'public/manifest-buddy.json': [],
  'android/twa-manifest-buddy.json': ['signingKey.alias'],
  'zapstore-buddy.yaml': ['repository'],
};

/** Every scalar in a parsed JSON doc, as [dottedPath, value]. */
function scalars(node, path = '') {
  if (node === null || typeof node !== 'object') return [[path, node]];
  if (Array.isArray(node)) return node.flatMap((v, i) => scalars(v, `${path}[${i}]`));
  return Object.entries(node).flatMap(([k, v]) => scalars(v, path ? `${path}.${k}` : k));
}

for (const [rel, allowed] of Object.entries(ALLOWED)) {
  const abs = join(REPO, rel);
  ok(`${rel} exists`, existsSync(abs), 'the buddy brand has no file at that path');
  if (!existsSync(abs)) continue;
  const text = readFileSync(abs, 'utf8');

  if (rel.endsWith('.json')) {
    let doc;
    try { doc = JSON.parse(text); } catch (e) {
      ok(`${rel} parses as JSON`, false, String(e && e.message));
      continue;
    }
    for (const [p, v] of scalars(doc)) {
      if (typeof v !== 'string') continue;
      if (!v.toLowerCase().includes(FORBIDDEN)) continue;
      ok(`${rel} → ${p} does not contain ${JSON.stringify(FORBIDDEN)}`,
        allowed.includes(p), `got ${JSON.stringify(v)}`);
    }
  } else {
    // The zapstore config is YAML and this script has no YAML parser, by the
    // same import-free rule everything else here follows. Scan it by LINE and
    // exempt by leading key, which is enough: every value that could carry a
    // name is a top-level scalar or a list item under one.
    let key = '';
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line || line.trimStart().startsWith('#')) continue;
      const m = /^([A-Za-z_][A-Za-z0-9_]*):/.exec(line);
      if (m) key = m[1];
      if (!line.toLowerCase().includes(FORBIDDEN)) continue;
      ok(`${rel} → ${key} does not contain ${JSON.stringify(FORBIDDEN)}`,
        allowed.includes(key), `got ${JSON.stringify(line.trim())}`);
    }
  }
}

// The two Android apps must not collide. One package id would make them the
// same app to Android and to Zapstore, so the second would overwrite the first
// — and a package id cannot be changed after a listing exists.
{
  const a = JSON.parse(readFileSync(join(REPO, 'android/twa-manifest.json'), 'utf8'));
  const b = JSON.parse(readFileSync(join(REPO, 'android/twa-manifest-buddy.json'), 'utf8'));
  ok('the two Android apps have different package ids', a.packageId !== b.packageId,
    `both are ${JSON.stringify(a.packageId)}`);
  // The brand table carries each deploy's package id so the browser can name a
  // fork of the APK (lib/launcher.ts). A second copy of the id is a copy that
  // drifts, so it is pinned to the manifest here rather than trusted.
  ok('BRANDS.bmb.androidPackageId matches android/twa-manifest.json', BRANDS.bmb.androidPackageId === a.packageId,
    `${JSON.stringify(BRANDS.bmb.androidPackageId)} vs ${JSON.stringify(a.packageId)}`);
  ok('BRANDS.buddy.androidPackageId matches android/twa-manifest-buddy.json', BRANDS.buddy.androidPackageId === b.packageId,
    `${JSON.stringify(BRANDS.buddy.androidPackageId)} vs ${JSON.stringify(b.packageId)}`);
  ok('the two Android apps wrap different origins', a.host !== b.host,
    `both are ${JSON.stringify(a.host)}`);
  // Same keystore on purpose: a shared certificate is normal for one
  // developer's apps, and the differing package ids are what separate them.
  ok('the two Android apps share one signing key',
    a.signingKey?.alias === b.signingKey?.alias,
    `${JSON.stringify(a.signingKey?.alias)} vs ${JSON.stringify(b.signingKey?.alias)}`);
}

// ---------------------------------------------------------------------------
// Derived values follow the ACTIVE brand.
// ---------------------------------------------------------------------------

console.log('\n  derived values');
// `BRAND` must be whatever `brandIdFrom` says, never a hard-coded member: the
// whole fallback argument above is worthless if the wiring reads `BRANDS.bmb`.
eq('BRAND follows brandIdFrom(NEXT_PUBLIC_BRAND)',
  BRAND, BRANDS[brandIdFrom(process.env.NEXT_PUBLIC_BRAND)]);
// NOT `eq(DEFAULT_SENDER_NAME, BRAND.senderName)`. That is how it is DEFINED,
// so the assertion is `x === x` and cannot fail. The vectors below carry the
// literal instead.
eq('DEFAULT_SENDER_NAME is the active brand\'s literal',
  DEFAULT_SENDER_NAME, LITERALS[BRAND.id].senderName);
eq('siteTitle() names the active brand', siteTitle(), `${BRAND.displayName} — Podcast Boost Station`);
eq('siteTitle(brand) names the brand it is given', siteTitle(BRANDS.buddy),
  `${BRANDS.buddy.displayName} — Podcast Boost Station`);

// clientTag: the NIP-89 tag four publishers share — boost notes, replies, quote
// reposts and live chat messages. The LITERAL rather than BRAND.wireName, for
// the reason DEFAULT_SENDER_NAME above uses one: comparing a value to its own
// definition is `x === x` and cannot fail. Stringified because `eq` is `===`.
eq('clientTag() carries the active brand\'s wire name',
  JSON.stringify(clientTag()), JSON.stringify(['client', LITERALS[BRAND.id].wireName]));
// A boostagram may name the app that built it, and that name wins — the tag
// says which client published the note, and for a boost that is what the
// boostagram already declares.
eq('clientTag(name) defers to a boostagram app_name',
  JSON.stringify(clientTag('Fountain')), JSON.stringify(['client', 'Fountain']));
// A DEFAULT PARAMETER APPLIES TO `undefined` ONLY, which is what makes this
// identical to the `?? BRAND.wireName` it replaced. An empty `app_name` is a
// deliberate empty tag, not a missing one, and must not be defaulted away.
eq('an EMPTY app_name is carried, never defaulted',
  JSON.stringify(clientTag('')), JSON.stringify(['client', '']));

// resolveSenderName: anonymity covers the PAYMENT, not just the note, so the
// typed name is discarded outright rather than trimmed.
eq('a typed name is used', resolveSenderName('  Alice  ', false), 'Alice');
eq('an empty name falls back', resolveSenderName('   ', false), DEFAULT_SENDER_NAME);
eq('anonymous DISCARDS the typed name', resolveSenderName('Alice', true), DEFAULT_SENDER_NAME);
eq('anonymous with no name', resolveSenderName('', true), DEFAULT_SENDER_NAME);
// The third argument names the brand, so a hosted-playlist note says "Boost Me Buddy"'s
// own word on a deploy whose BRAND is the other one. Default unchanged.
eq('buddy brand: anonymous', resolveSenderName('', true, BRANDS.buddy), 'boostmebuddy.com user');
eq('buddy brand: typed name kept', resolveSenderName('Chad', false, BRANDS.buddy), 'Chad');
eq('no third argument = the active brand', resolveSenderName('', true), DEFAULT_SENDER_NAME);

// noteBrandFor: which brand a boost NOTE wears. A note for a song from a playlist BMB
// hosts ON THE PRODUCTION BUDDY ORIGIN is Buddy's on EITHER deploy; every other note is
// the deploy's own. Both deploys are tested, because the wrong version that matters
// most — `hosted ? buddy : bmb` — is right on the bitch deploy and prints the other
// brand's words in a kind:1 on the family-friendly one, which no edit can take back.
// The feed origin is tested because the version before it — `hosted ? buddy : active` —
// sent a BETA playlist's site-signed note to Buddy's PRODUCTION key, beside a link to
// beta.boostmebitch.com (final review C1).
const BUDDY_FEEDS = BRANDS.buddy.origin;
const BETA_FEEDS = 'https://beta.boostmebitch.com';
const LOCAL_FEEDS = 'http://localhost:3123';
const NOTE_BRAND_VECTORS = [
  ['hosted on the Buddy origin, bitch deploy: Buddy', [true, BUDDY_FEEDS, BRANDS.bmb], BRANDS.buddy],
  ['hosted on the Buddy origin, buddy deploy: Buddy', [true, BUDDY_FEEDS, BRANDS.buddy], BRANDS.buddy],
  ['hosted on the beta test origin, bitch deploy: the deploy\'s own, never Buddy', [true, BETA_FEEDS, BRANDS.bmb], BRANDS.bmb, 'c1'],
  ['hosted on a local test origin, bitch deploy: the deploy\'s own', [true, LOCAL_FEEDS, BRANDS.bmb], BRANDS.bmb, 'c1'],
  ['hosted on a test origin, buddy deploy: the deploy\'s own (Buddy)', [true, BETA_FEEDS, BRANDS.buddy], BRANDS.buddy],
  ['a near miss of the Buddy origin (no www) is a test origin', [true, 'https://boostmebuddy.com', BRANDS.bmb], BRANDS.bmb, 'c1'],
  ['a near miss of the Buddy origin (trailing slash) is a test origin', [true, `${BUDDY_FEEDS}/`, BRANDS.bmb], BRANDS.bmb, 'c1'],
  ['not hosted, on the Buddy origin, bitch deploy: the deploy\'s own', [false, BUDDY_FEEDS, BRANDS.bmb], BRANDS.bmb],
  ['not hosted, buddy deploy: the deploy\'s own, never the bitch words', [false, BUDDY_FEEDS, BRANDS.buddy], BRANDS.buddy],
];
for (const [label, args, want] of NOTE_BRAND_VECTORS) eq(label, noteBrandFor(...args), want);
eq('no third argument = the active brand', noteBrandFor(false, BUDDY_FEEDS), BRAND);
// Can fail: the version before the feed origin, `hosted ? buddy : active`.
{
  const before = (hosted, _feedOrigin, active) => (hosted ? BRANDS.buddy : active);
  const c1 = NOTE_BRAND_VECTORS.filter((v) => v[3] === 'c1');
  ok(`all ${c1.length} test-origin vectors fail against \`hosted ? buddy : active\` (can fail)`,
    c1.length === 4 && c1.every(([, args, want]) => before(...args) !== want));
}

// The two modals: the NOTE takes `noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN)` and a
// sender name in that brand; every BOOSTAGRAM keeps the deploy's own `app_name` and
// sender name, because an artist's aggregator reads them to say which site paid (TLV
// 7629169 never changes). The note builder's default makes the same call.
ok('lib/nostr/boost-notes.ts defaults to noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN)',
  /args\.brand \?\? noteBrandFor\(ctx\.hosted, COMMUNITY_FEED_ORIGIN\)/.test(readFileSync(join(REPO, 'lib/nostr/boost-notes.ts'), 'utf8')));
for (const rel of ['components/boost-modal/index.tsx', 'components/boost-all-modal.tsx']) {
  const src = readFileSync(join(REPO, rel), 'utf8');
  ok(`${rel} picks the note's brand with noteBrandFor(ctx.hosted, COMMUNITY_FEED_ORIGIN)`,
    /noteBrandFor\(ctx\.hosted, COMMUNITY_FEED_ORIGIN\)/.test(src));
  ok(`${rel} names the note's sender in the note's brand`,
    /resolveSenderName\(name, anonymous, noteBrand\)/.test(src));
  ok(`${rel} keeps the boostagram's sender name in the deploy's brand`,
    /resolveSenderName\(name, anonymous\)/.test(src));
  const appNames = [...src.matchAll(/app_name:\s*([^,\n]+)/g)].map((m) => m[1].trim());
  ok(`${rel}: every boostagram app_name is BRAND.wireName`,
    appNames.length > 0 && appNames.every((v) => v === 'BRAND.wireName'), `got ${JSON.stringify(appNames)}`);
  // `senderName` is `resolveSenderName(name, anonymous)` — the deploy's own default.
  // `sender_name: noteSenderName` would print Buddy's default in a boostagram the
  // other deploy paid, which an artist's aggregator shows verbatim.
  const senderNames = [...src.matchAll(/sender_name:\s*([^,\n]+)/g)].map((m) => m[1].trim());
  ok(`${rel}: every boostagram sender_name is senderName`,
    senderNames.length > 0 && senderNames.every((v) => v === 'senderName'), `got ${JSON.stringify(senderNames)}`);
}

// ---------------------------------------------------------------------------
// TOTAL naive replay. Every ID_VECTORS entry must fail against the obvious
// implementation, unless exempted one at a time.
// ---------------------------------------------------------------------------

/** What somebody would actually write: no trim, no case fold. */
function naive(raw) {
  return raw === 'buddy' ? 'buddy' : 'bmb';
}

console.log('\n  naive replay (each vector must fail against the obvious version)');
let proved = 0;
let exempt = 0;
for (const v of ID_VECTORS) {
  const naiveGot = naive(...v.args);
  if (v.alsoNaive) {
    exempt++;
    if (naiveGot !== v.expect) {
      failures++;
      console.error(`  FAIL  ${JSON.stringify(v.args[0])} is marked alsoNaive but the naive version gets it WRONG`
        + `\n          drop the exemption — this vector does prove something`);
    }
    continue;
  }
  if (naiveGot === v.expect) {
    failures++;
    console.error(`  FAIL  ${JSON.stringify(v.args[0])} passes against naive() too — it proves nothing`
      + `\n          either the vector is redundant or naive() is not naive enough`);
  } else {
    proved++;
  }
}
console.log(`        ${proved} vector(s) proved, ${exempt} exempted as must-still-work`);
ok('the replay proved something', proved > 0);

// ---------------------------------------------------------------------------
// lib/cross-brand-cors.ts — which browser origins may read the Buddy deploy's
// two signing routes. The Bitch deploy opens nothing.
// ---------------------------------------------------------------------------

console.log('\n  cross-brand CORS');
{
  const CORS = 'lib/cross-brand-cors.ts';
  const cp = importFreeProblems(CORS);
  if (cp.length) {
    explainImportFree(CORS, cp);
    process.exit(1);
  }
  const { crossBrandOrigins, corsHeaders } = await import('../lib/cross-brand-cors.ts');
  const ALLOW = 'Access-Control-Allow-Origin';
  eq('buddy allows exactly the three Bitch origins',
    JSON.stringify(crossBrandOrigins('buddy')),
    JSON.stringify(['https://www.boostmebitch.com', 'https://beta.boostmebitch.com', 'https://alpha.boostmebitch.com']));
  eq('bmb allows no origin', JSON.stringify(crossBrandOrigins('bmb')), '[]');
  eq('buddy answers the Bitch origin with its own origin',
    corsHeaders('https://www.boostmebitch.com', 'buddy')[ALLOW], 'https://www.boostmebitch.com');
  eq('buddy answers the beta origin',
    corsHeaders('https://beta.boostmebitch.com', 'buddy')[ALLOW], 'https://beta.boostmebitch.com');
  eq('buddy answers the alpha origin',
    corsHeaders('https://alpha.boostmebitch.com', 'buddy')[ALLOW], 'https://alpha.boostmebitch.com');
  ok('an alpha look-alike (suffix) origin gets none', !(ALLOW in corsHeaders('https://alpha.boostmebitch.com.evil.example', 'buddy')));
  ok('the alpha origin opens nothing on the Bitch deploy', !(ALLOW in corsHeaders('https://alpha.boostmebitch.com', 'bmb')));
  eq('allowed answer carries the full header set',
    JSON.stringify(corsHeaders('https://www.boostmebitch.com', 'buddy')),
    JSON.stringify({
      'Access-Control-Allow-Origin': 'https://www.boostmebitch.com',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    }));
  ok('a stranger origin gets no allow-origin', !(ALLOW in corsHeaders('https://evil.example', 'buddy')));
  eq('a stranger origin still gets Vary', JSON.stringify(corsHeaders('https://evil.example', 'buddy')),
    JSON.stringify({ Vary: 'Origin' }));
  ok('no Origin header gets no allow-origin', !(ALLOW in corsHeaders(null, 'buddy')));
  ok('a look-alike (suffix) origin gets none', !(ALLOW in corsHeaders('https://www.boostmebitch.com.evil.example', 'buddy')));
  ok('http scheme gets none', !(ALLOW in corsHeaders('http://www.boostmebitch.com', 'buddy')));
  ok('the Bitch deploy opens nothing', !(ALLOW in corsHeaders('https://www.boostmebitch.com', 'bmb')));

  // The Bitch site's browser reaches THREE routes on the Buddy deploy: both
  // signing routes, and the stamp route a site note pays through before
  // site-sign will sign it. A route that answers without the headers is
  // unreadable cross-origin, and its stamp would never be asked for.
  for (const name of ['site-sign', 'zap-receipt-sign', 'site-stamp']) {
    const file = `app/api/nostr/${name}/route.ts`;
    let src = '';
    try { src = readFileSync(file, 'utf8'); } catch { /* reported below */ }
    ok(`${name}: the route exists`, src.length > 0);
    ok(`${name}: OPTIONS answers corsPreflight(req)`, /export\s+function\s+OPTIONS\s*\(\s*req[^)]*\)\s*\{\s*return\s+corsPreflight\(req\)/.test(src));
    ok(`${name}: POST wraps its answer in withCors(`, /export\s+async\s+function\s+POST[\s\S]*?withCors\(/.test(src));
  }
}


// ---------------------------------------------------------------------------
// The User-Agent every server request sends (Chad, 2026-11-27: "I wanna make
// sure all of my apps are sending proper user agents", the form with a link and
// no email).
//
// One form across his apps: `<AppName>/<version> (+<link>)`. The name is the
// brand's `wireName`, the version is `package.json`'s (`APP_VERSION` restates it,
// because `lib/brand.ts` may import nothing), and the link is the brand's own
// `origin`, which answers 200 (the apex redirects). No email, no browser name.
//
// It is not cosmetic: Buzzsprout's audio host answers 403 to Node's default
// `node` and 206 to this string (measured 2026-11-27), so `/api/audio` and
// `/api/audio-probe` got a 403 for every Buzzsprout enclosure until they sent it.
// ---------------------------------------------------------------------------

console.log('\n  the User-Agent');
const PKG_VERSION = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
eq('APP_VERSION is package.json\'s version', APP_VERSION, PKG_VERSION);

/** The form, as a verdict: null when it is right, else what is wrong. */
function userAgentProblem(ua, brand, version) {
  const m = /^([A-Za-z][A-Za-z0-9-]*)\/(\d+\.\d+\.\d+) \(\+(https:\/\/[^\s)]+)\)$/.exec(ua);
  if (!m) return 'not <AppName>/<version> (+<link>)';
  if (m[1] !== brand.wireName) return `name ${m[1]} is not the brand's wireName ${brand.wireName}`;
  if (m[2] !== version) return `version ${m[2]} is not package.json's ${version}`;
  if (m[3] !== brand.origin) return `link ${m[3]} is not the brand's origin ${brand.origin}`;
  if (/@|mozilla|applewebkit|chrome\/|safari\//i.test(ua)) return 'carries an email or a browser name';
  return null;
}
for (const id of Object.keys(BRANDS)) {
  const b = BRANDS[id];
  eq(`${id}.userAgent has the form`, userAgentProblem(b.userAgent, b, PKG_VERSION), null);
}
// Must-fail half: the strings this replaced, and the obvious wrong ones, are refused.
for (const [label, ua, brand] of [
  ['the old bare name', 'boostmebitch/0.1', BRANDS.bmb],
  ['the old buddy name', 'boostmebuddy/0.1', BRANDS.buddy],
  ['the other brand\'s name', BRANDS.bmb.userAgent, BRANDS.buddy],
  ['the apex link (it redirects)', `BoostMeBitch/${PKG_VERSION} (+https://boostmebitch.com)`, BRANDS.bmb],
  ['a stale version', 'BoostMeBitch/0.0.9 (+https://www.boostmebitch.com)', BRANDS.bmb],
  ['an email', `BoostMeBitch/${PKG_VERSION} (+https://www.boostmebitch.com; a@b.c)`, BRANDS.bmb],
  ['a browser imitation', 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', BRANDS.bmb],
  ['Node\'s default', 'node', BRANDS.bmb],
]) {
  ok(`the form refuses ${label}`, userAgentProblem(ua, brand, PKG_VERSION) !== null, ua);
}

// The Action that runs scripts/playlist-archive.mjs checks out `scripts/` only,
// so the script writes the string out. It must be the bmb brand's.
{
  const src = readFileSync(join(REPO, 'scripts/playlist-archive.mjs'), 'utf8');
  const m = /export const USER_AGENT = '([^']+)';/.exec(src);
  eq('scripts/playlist-archive.mjs USER_AGENT is BRANDS.bmb.userAgent', m?.[1], BRANDS.bmb.userAgent);
}

// No hard-coded User-Agent in server code: the value of every User-Agent
// header in app/, lib/ and scripts/ reads the shared constant. A string literal there is a
// second name that drifts (this repo had six before 2026-11-27).
{
  const ALLOWED = /^(serverUserAgent\(\)|BRAND\.userAgent|BRANDS\.(bmb|buddy)\.userAgent|userAgent\(\)|USER_AGENT)$/;
  const roots = ['app', 'lib', 'scripts'];
  const { readdirSync, statSync } = await import('node:fs');
  const walk = (dir, out) => {
    for (const name of readdirSync(join(REPO, dir))) {
      const rel = `${dir}/${name}`;
      if (statSync(join(REPO, rel)).isDirectory()) walk(rel, out);
      else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(rel);
    }
    return out;
  };
  const bad = [];
  for (const rel of roots.flatMap((r) => walk(r, []))) {
    const src = readFileSync(join(REPO, rel), 'utf8');
    for (const m of src.matchAll(/['"]User-Agent['"]\s*:\s*([^,}\n]+)/gi)) {
      if (!ALLOWED.test(m[1].trim())) bad.push(`${rel}: ${m[0].trim()}`);
    }
  }
  ok('every User-Agent header in app/, lib/ and scripts/ reads the shared constant', bad.length === 0, bad.join('\n          '));
}


if (failures) {
  console.error(`\n  ${failures} failure(s) in check:brand\n`);
  process.exit(1);
}
console.log('\n  check:brand OK\n');
