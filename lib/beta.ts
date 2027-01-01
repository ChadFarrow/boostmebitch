// Whether this build is the beta site, `beta.boostmebitch.com`, or the alpha
// site, `alpha.boostmebitch.com`.
//
// The three stages (Chad, 2026-12-06): alpha is what Chad is testing now, beta
// is the public release of new things, the main site is what is good enough.
//
// A build flag and not a brand. `lib/brand.ts` names what a deploy IS on the
// wire and on other people's screens: `BRAND.domain` reaches a NIP-05, the
// keysend route and every boost note, and beta and alpha must say exactly what
// the main site says there. So this flag changes three things a tester sees,
// and nothing a recipient reads: the tag in `app/layout.tsx`, `noindex`, and
// the bug report. Each stage also keeps its own note of the person's settings
// (`SETTINGS_SITE` below). Alpha does more: a page load sends the person's own favorites
// list, unchanged, to relays with an older copy (`resendList`), and two switches,
// off until the person turns them on, send the place and the queue to their other
// devices (docs/nostr.md).
// A third switch, off too, makes a public record of each streamed payment (docs/value-playback.md).
// Alpha also sends to and reads from the app's own relay (`OWN_RELAY` below).
// One button of alpha does reach a recipient: "None" for the name on streamed sats, which
// leaves the name out of the payment (docs/streaming.md). Every build obeys a stored one.
//
// `process.env.NEXT_PUBLIC_BETA` and `process.env.NEXT_PUBLIC_ALPHA` ARE WRITTEN
// OUT LITERALLY, ONCE EACH, for the reason `lib/brand.ts` gives: Next.js inlines
// the exact member expression at build time and cannot follow a variable. Only
// the exact value `1` turns one on, so a stray value in a dashboard leaves the
// main behaviour in place.
//
// See docs/ops.md, "The beta site" and "The alpha site".

export const IS_BETA: boolean = process.env.NEXT_PUBLIC_BETA === '1';
export const IS_ALPHA: boolean = process.env.NEXT_PUBLIC_ALPHA === '1';

export type SiteStage = 'alpha' | 'beta';

/**
 * The stage this build is, or `null` for the main site. Alpha wins when a
 * build has both flags: it is the less finished one, and a tag that says less
 * than the truth is the mistake that costs a tester something.
 */
export const SITE_STAGE: SiteStage | null = IS_ALPHA ? 'alpha' : IS_BETA ? 'beta' : null;

/**
 * The bug report's `site` value. `BRAND.domain` alone makes a report from beta
 * or alpha read as a report from the main site, and the issue is all the owner
 * gets.
 */
export function reportSite(domain: string, stage: SiteStage | null = SITE_STAGE): string {
  return stage ? `${stage}.${domain}` : domain;
}

/**
 * The sites whose app settings are the same on every device of one account, each in a note of
 * its own (docs/nostr.md, "The settings of a site"): every site since 2027-01-01. THIS LIST IS THE
 * ONE SWITCH: a name taken out turns it off there. Boost Me Buddy, which has no stage, is `'www'`
 * too, so one person who uses both has one note for the two.
 */
const SYNCED_SITES: readonly string[] = ['alpha', 'beta', 'www'];
const SITE = SITE_STAGE ?? 'www';
/** This site's name in its settings note, or null: then nothing of it runs and nothing shows. */
export const SETTINGS_SITE: string | null = SYNCED_SITES.includes(SITE) ? SITE : null;

/**
 * "Keep my place on my other devices": the note, its switch on Settings › Nostr and the card that
 * asks (docs/nostr.md, "Now playing on another device"). THIS LIST IS THE ONE SWITCH. ALPHA ONLY
 * for now: `'beta'` or `'www'` here turns it on there, and Boost Me Buddy, which has no stage, is
 * `'www'` too. Off the list nothing of it shows, reads, writes or signs.
 */
const PLACE_SYNC_SITES: readonly string[] = ['alpha'];
export const PLACE_SYNC: boolean = PLACE_SYNC_SITES.includes(SITE);

/**
 * The app's own Nostr relay, or null on a site that does not use it: then nothing is sent there,
 * nothing is read from there, and the privacy page and /llms.txt do not name it (docs/nostr.md,
 * "The app's own relay"). THIS LIST IS THE ONE SWITCH. ALPHA ONLY for now: `'beta'` or `'www'`
 * here turns it on there, and Boost Me Buddy, which has no stage, is `'www'` too.
 *
 * Beta and www get the lists of a person only after the outage test passed on alpha (Chad,
 * 2026-12-31). NEVER in `DEFAULT_RELAYS`: it takes podcast posts of this app only, so it stands
 * beside that list (`lib/nostr/own-relay.ts`).
 */
const OWN_RELAY_SITES: readonly string[] = ['alpha'];
export const OWN_RELAY: string | null = OWN_RELAY_SITES.includes(SITE) ? 'wss://relay.boostmebitch.com' : null;
