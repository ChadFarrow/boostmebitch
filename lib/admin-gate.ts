// Server-only: where /admin and its routes exist, and which sections a deploy has.
//
// The playlists half of /admin (and every /api/community-playlists route) stays
// behind the playlists switch. The hide lists need only an admin: with the switch
// off and ADMIN_NPUBS set, the dashboard shows those alone. With the switch off
// and no admin named, /admin and /api/demu/admin are a 404. Both production
// deploys have the switch on and Chad's npub set since 2026-12-02.
//
// One expression for all of them, so a page and its route cannot disagree.
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { adminPubkeys } from '@/lib/community/auth';
import { CLIPS_ON } from '@/lib/clips-flag';
import { NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { anyCollectOn, collectSwitches, foundTabOn } from '@/lib/community/collect-rules';
import { IS_BETA } from '@/lib/beta';
import { adminSections, type AdminSection } from '@/lib/admin-sections';

export function adminPageOn(): boolean {
  return COMMUNITY_PLAYLISTS_ON || adminPubkeys().size > 0;
}

/** The dashboard sections this deploy has, in menu order. */
export function adminSectionsHere(): AdminSection[] {
  return adminSections({
    playlists: COMMUNITY_PLAYLISTS_ON,
    found: foundTabOn(collectSwitches(process.env), IS_BETA),
    nostr: NOSTR_PLAYLISTS_ON,
    clips: CLIPS_ON,
  });
}

/** A source of the playlist search is on: the dashboard then reads the found playlists beside the rest. */
export const adminCollecting = () => anyCollectOn(collectSwitches(process.env));
