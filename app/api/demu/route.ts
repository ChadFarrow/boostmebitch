import { NextResponse } from 'next/server';
import { getDemuRoster } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';

// Every self-hosted (DeMu) music album, for the /demu page — the slim rows
// `demuRosterRows` builds (lib/demu.ts), from the six-hour roster in lib/pi.ts.
// Design: docs/superpowers/specs/2026-11-15-demu-page-design.md.
//
// `answered: false` is "not loaded yet" (a cold roster past its bound, or a PI
// failure with no earlier roster), NEVER "there is no DeMu music": the page
// renders "Could not load the DeMu list" for it, and it goes out `no-store` so
// no CDN serves it after the roster loads.
//
// A loaded answer: the browser keeps it five minutes; the CDN keeps it fresh
// for an hour, then serves it STALE for up to seven days while it asks again in
// the background. The list rarely changes, so no visitor waits for a refresh
// (Chad, 2026-12-01: "since this list rarely changes can it be saved so the demu
// page loads faster?"). Before, the CDN kept it fresh for 30 minutes and stale
// for one hour more, so the first visit after 90 minutes with no visitor waited
// ~5.5 s for a cold refresh. A deploy empties the CDN, so the first visit after
// one still waits.
const DEMU_CACHE = { 'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=604800' };

export async function GET(req: Request) {
  const limited = rateLimit(req, 'demu', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    const roster = await getDemuRoster();
    return NextResponse.json(roster, { headers: roster.answered ? DEMU_CACHE : NO_STORE });
  }, 'demu roster failed');
}
