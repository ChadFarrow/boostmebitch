import { mostFavoritedAdminGET, mostFavoritedAdminPOST } from '@/lib/most-favorited-admin';

// The Top tab of /admin: every show and album Top lists now, and each one a red X
// hides, with how many people favorite it (a total, never who). An X is an album row
// of the DeMu list (`demu_hides`), so it is one spam list with the DeMu and New music
// tabs. lib/most-favorited-admin.ts has the guard order, the answers and the reasons.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A cold count reads 5 relays and 3 profile relays (8 s each at most) and Podcast Index.
export const maxDuration = 60;

export const GET = mostFavoritedAdminGET;
export const POST = mostFavoritedAdminPOST;
