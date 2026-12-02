import { NextResponse } from 'next/server';
import { DEMU_CDN_TAG, getDemuRoster } from '@/lib/pi';
import { withErrorHandling, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { applyDemuHides } from '@/lib/demu-admin';
import { demuTagGroupOf, readDemuHidesForPage } from '@/lib/demu-hides-store';

// Every self-hosted (DeMu) music album, for the /demu page — the slim rows
// `demuRosterRows` builds (lib/demu.ts), from the six-hour roster in lib/pi.ts, plus the new feeds its five-minute check finds.
// Design: docs/superpowers/specs/2026-11-15-demu-page-design.md.
//
// `answered: false` is "not loaded yet" (no list anywhere and no rebuild inside
// its bound), NEVER "there is no DeMu music": the page renders "Could not load
// the DeMu list" for it, and it goes out `no-store` so no CDN serves it after the
// roster loads.
//
// A loaded answer: the browser keeps it five minutes; the CDN keeps it fresh for
// FIVE minutes, then serves it STALE for up to seven days while it asks again in
// the background (Chad, 2026-12-01: "since this list rarely changes can it be
// saved so the demu page loads faster?"). Fresh is short because the roster looks
// for NEW feeds every five minutes (`getDemuRoster`, lib/pi.ts).
//
// A deploy empties the CDN and every instance. The first visit after one then
// waited 4.4 to 5.4 s for a rebuild (2026-12-02, on all three sites); now the
// saved copy answers it (lib/demu-copy.ts). The tag is how a refresh that adds or
// removes an album drops the CDN's copy.
const DEMU_CACHE = {
  'Cache-Control': 'public, max-age=300, s-maxage=300, stale-while-revalidate=604800',
  'Vercel-Cache-Tag': DEMU_CDN_TAG,
};

export async function GET(req: Request) {
  const limited = rateLimit(req, 'demu', 30);
  if (limited) return limited;
  return withErrorHandling(async () => {
    // Chad's red X's from /admin (lib/demu-admin.ts) apply HERE, on each answer,
    // never inside the six-hour roster: an X'd album stays in the roster, so
    // /admin still lists it and the X can come off. A tag X reads the albums'
    // generator texts, which come with the roster. X's not read (the database
    // failed, with no earlier copy on this instance): the list goes out WITHOUT
    // them and `no-store`, so no CDN keeps it.
    const [{ hides, known }, { texts, ...roster }] = await Promise.all([readDemuHidesForPage(), getDemuRoster()]);
    if (!roster.answered) return NextResponse.json(roster, { headers: NO_STORE });
    const tagOf = new Map<string, string>();
    const albums = applyDemuHides(roster.albums, hides, (id) => {
      const text = texts.get(id);
      if (text === undefined) return undefined;
      let key = tagOf.get(text);
      if (key === undefined) tagOf.set(text, (key = demuTagGroupOf(text).key));
      return key;
    });
    return NextResponse.json({ ...roster, albums }, { headers: known ? DEMU_CACHE : NO_STORE });
  }, 'demu roster failed');
}
