// The two addresses of a listener clip's page, `/clip/<id>`, in ONE place.
//
// THE LINK RULE (Chad, 2026-12-17: "we use buddy for playlist and clips since these are more
// public facing compared to just a share link or boost"): playlists and clips use the BUDDY
// origin, whichever site made them; a share link and a boost note stay on the site that made
// them. So the link that other people get, its "final listed link", is the Buddy
// address from both sites, as the community playlists' feeds are (`COMMUNITY_FEED_ORIGIN`,
// lib/curated-playlists.ts). The Buddy clip page then offers "Open in Boost Me Bitch"
// ("Clip link 1"), for a listener whose wallet and sign-in are on the other site. The
// one exception is what a clip sends to NOSTR, while clips are on alpha only (`CLIP_EVENT_ORIGIN`).
//
// Both origins come from `BRANDS` (lib/brand.ts), never a literal: the table is the one
// place a brand's origin is written, and its `www` form is the one that does not redirect.
// The button on both builds is pinned by `npm run e2e:clipbrand`.

import { BRAND, BRANDS, type Brand } from './brand';

/**
 * The origin of a clip's PUBLIC address, on either deploy: the clip page's `og:url`. Not
 * `BRAND.origin`: a clip made on boostmebitch.com is shared as a boostmebuddy.com address too.
 */
export const CLIP_LINK_ORIGIN: string = BRANDS.buddy.origin;

/** `<origin>/clip/<id>`. The path is a permanent public contract (app/clip/[id]/page.tsx). */
export function clipPageUrl(id: string, origin: string): string {
  return `${origin}/clip/${encodeURIComponent(id)}`;
}

/** A clip's public address: always on `CLIP_LINK_ORIGIN`. */
export function clipPublicUrl(id: string): string {
  return clipPageUrl(id, CLIP_LINK_ORIGIN);
}

/**
 * Where a clip's two EVENTS on Nostr link (kind 35333 and the note, kind 1): the alpha site,
 * the only one where clips are on (Chad, 2026-12-20). A constant, never `location.origin`: the same clip
 * must make the same event on every device.
 *
 * WHEN CLIPS GO LIVE: change this to `CLIP_LINK_ORIGIN` and make alpha's `/clip/<id>` redirect
 * to that address, in the same change. Only the maker can sign their event again, so an old
 * saved clip keeps the alpha link until they press SEND AGAIN on My clips (`clipEventIsCurrent`
 * reads a moved link as changed), and A NOTE KEEPS IT FOR GOOD. So the redirect must stay.
 */
export const CLIP_EVENT_ORIGIN = 'https://alpha.boostmebitch.com';

/** The link a clip event carries. */
export function clipEventUrl(id: string): string {
  return clipPageUrl(id, CLIP_EVENT_ORIGIN);
}

/** The public page of every clip (app/clips/page.tsx). A permanent public address. */
export const CLIPS_PAGE_PATH = '/clips';
export const CLIPS_PAGE_URL = `${CLIP_LINK_ORIGIN}${CLIPS_PAGE_PATH}`;

/** Every clip as one RSS feed (app/feeds/clips.xml/route.ts). A permanent public address. */
export const CLIPS_FEED_PATH = '/feeds/clips.xml';
export const CLIPS_FEED_URL = `${CLIP_LINK_ORIGIN}${CLIPS_FEED_PATH}`;

/**
 * "Open in Boost Me Bitch" on the clip page: the same clip on the original site, shown on
 * the Buddy build ONLY (on boostmebitch.com it would link to the page you are on). `null`
 * on every other build. `active` is a parameter, as in `noteBrandFor`.
 */
export function openInOtherBrand(id: string, active: Brand = BRAND): { href: string; name: string } | null {
  if (active.id !== 'buddy') return null;
  return { href: clipPageUrl(id, BRANDS.bmb.origin), name: BRANDS.bmb.displayName };
}
