// Server-only: where /admin and /api/demu/admin exist.
//
// The playlists half of /admin (and every /api/community-playlists route) stays
// behind the playlists switch. The DeMu half needs only an admin: with the switch
// off and ADMIN_NPUBS set, the page shows its DeMu tab alone. With the switch off
// and no admin named, the page and the DeMu admin route are a 404. Both production
// deploys have the switch on and Chad's npub set since 2026-12-02.
//
// One expression for both, so the page and its route cannot disagree.
import { COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { adminPubkeys } from '@/lib/community/auth';

export function adminPageOn(): boolean {
  return COMMUNITY_PLAYLISTS_ON || adminPubkeys().size > 0;
}
