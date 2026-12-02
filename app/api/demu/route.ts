import { NextResponse } from 'next/server';
import { getDemuGeneratorTexts, getDemuRoster } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { applyDemuHides } from '@/lib/demu-admin';
import { demuTagGroupOf, readDemuHidesForPage } from '@/lib/demu-hides-store';

// Every self-hosted (DeMu) music album, for the /demu page — the slim rows
// `demuRosterRows` builds (lib/demu.ts), from the six-hour roster in lib/pi.ts, plus the new feeds its five-minute check finds.
// Design: docs/superpowers/specs/2026-11-15-demu-page-design.md.
//
// `answered: false` is "not loaded yet" (a cold roster past its bound, or a PI
// failure with no earlier roster), NEVER "there is no DeMu music": the page
// renders "Could not load the DeMu list" for it, and it goes out `no-store` so
// no CDN serves it after the roster loads.
//
// A loaded answer: the browser keeps it five minutes; the CDN keeps it fresh
// for FIVE minutes, then serves it STALE for up to seven days while it asks again
// in the background. The list rarely changes, so no visitor waits for a refresh
// (Chad, 2026-12-01: "since this list rarely changes can it be saved so the demu
// page loads faster?"); the stale window is what keeps that true, so the fresh
// time can be short. It was an hour until 2026-12-02: the roster looks for NEW
// feeds every five minutes now (`getDemuRoster`, lib/pi.ts), and an hour of CDN
// would have hidden them for an hour; a revalidation costs a cached roster and
// one database read. Before 2026-12-01 the CDN kept it fresh for 30 minutes and
// stale for one hour more, so the first visit after 90 minutes with no visitor
// waited ~5.5 s for a cold refresh. A deploy empties the CDN, so the first visit
// after one still waits.
const DEMU_CACHE = { 'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=604800' };

export async function GET(req: Request) {
  const limited = rateLimit(req, 'demu', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    // Chad's red X's from /admin (lib/demu-admin.ts) apply HERE, on each answer,
    // never inside the six-hour roster: an X'd album stays in the roster, so
    // /admin still lists it and the X can come off. A tag X needs the albums'
    // generator texts, read only when one is saved. X's not read (the database
    // failed, with no earlier copy on this instance) or a tag X that could not be
    // applied: the list goes out WITHOUT them and `no-store`, so no CDN keeps it.
    const hidesRead = readDemuHidesForPage();
    const rosterRead = getDemuRoster();
    const { hides, known } = await hidesRead;
    const [roster, texts] = await Promise.all([
      rosterRead,
      hides.tags.size ? getDemuGeneratorTexts().catch(() => null) : null,
    ]);
    if (!roster.answered) return NextResponse.json(roster, { headers: NO_STORE });
    const tagOf = new Map<string, string>();
    const albums = applyDemuHides(roster.albums, hides, (id) => {
      const text = texts?.get(id);
      if (text === undefined) return undefined;
      let key = tagOf.get(text);
      if (key === undefined) tagOf.set(text, (key = demuTagGroupOf(text).key));
      return key;
    });
    const complete = known && (!hides.tags.size || texts !== null);
    return NextResponse.json({ ...roster, albums }, { headers: complete ? DEMU_CACHE : NO_STORE });
  }, 'demu roster failed');
}
