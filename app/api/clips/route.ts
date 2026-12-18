import { NextResponse } from 'next/server';
import { withErrorHandling, requireJsonBody, readCappedRequestJson, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { CLIPS_ON } from '@/lib/clips-flag';
import { clipProblemLine, publicClip, validateClipDraft, MAX_CLIP_BODY_BYTES, CLIP_GUID_MAX, type ClipDraft } from '@/lib/community/clip-rules';
import { getEpisodeByGuid, getPodcastByGuid } from '@/lib/pi';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { cleanText } from '@/lib/community/clean-text';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { communityStoreConfigured, isBanned } from '@/lib/community/store';
import { createClip, listClips } from '@/lib/community/clip-store';

// Listener clips (docs/feeds.md, "Clips"). Alpha only: every route answers 404 unless
// NEXT_PUBLIC_CLIPS=on (lib/clips-flag.ts). Writes are NIP-98 signed by a Nostr account or
// the browser's guest key, exactly as the playlist maker's.

export const runtime = 'nodejs';

const NOT_CONFIGURED = () => NextResponse.json({ error: 'clips are not configured' }, { status: 503 });
const BANNED = () => NextResponse.json({ error: 'This account cannot save clips.' }, { status: 403 });
/** A request that still asks for link-only (a tab from before every clip was public). 410 with the
 *  line in `error`, no `problems`: a tab that old has no line for 'link-gone' and shows nothing for
 *  it, but it shows the `error` of a 403 or 410 as it is (clipErrorLine). */
const LINK_GONE = () => NextResponse.json({ error: clipProblemLine('link-gone') }, { status: 410 });
/** A save with no title (Chad, 2026-12-16: "for clips in alpha require a title"). 403 with the
 *  line in `error` and no `problems`, as LINK_GONE: a tab opened before the rule has no line for
 *  'title-empty' and would show a blank error, but it shows a 403's `error` as it is. */
const TITLE_NEEDED = () => NextResponse.json({ error: clipProblemLine('title-empty') }, { status: 403 });

/**
 * An episode's and a show's lists are read on every episode page, show page and full player
 * that opens, and every uncached read wakes the community database, whose cost is counted in
 * WAKES (docs/ops.md, "The compute's monthly allowance": a reader per request is cached for
 * longer than the 5 minutes the compute stays up). So the CDN answers them for 15 minutes:
 * another listener's new clip, a delete or a ban reaches these lists up to ~16 minutes late
 * (15, plus at most 1 of `stale-while-revalidate`). Keep that tail SHORT: a long one let a
 * quiet show page serve a deleted clip's title and maker for over an hour (PR #950 review).
 * No write drops the copy; `/clip/<id>` itself answers 404/410 at once.
 * The tab that saved or deleted asks with `fresh` and sees its own change at once. The browser
 * keeps no copy (`max-age=0`), so it never holds a list past the CDN's. Only a 200 is cached.
 */
const LIST_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=900, stale-while-revalidate=60' } as const;

/** Home's "New clips" row: the five newest, CACHED as the episode and show lists
 *  (`LIST_CACHE`): Home is the page everyone opens. A new clip, a delete or a ban reaches it
 *  up to ~16 minutes late; the tab that made the change reads it with `&fresh=`. */
const HOME_CLIPS = 5;

/**
 * `?item=<item guid>` or `?feed=<feed guid>`: the public clips, newest first, CACHED
 * (`LIST_CACHE`); with `&fresh=<anything>`, not cached.
 * `?recent=1&home=1`: the five newest, CACHED (`LIST_CACHE`; `&fresh=` too), for Home's row.
 * `?recent=1`: every public clip, newest first (the Podcasts tab's "New clips"), never cached.
 * `?mine=1`: every clip of the account that SIGNED this GET (NIP-98), never cached.
 * Every list but `mine` goes through `publicClip`: a "hide my name" clip has no name and no owner key.
 */
export async function GET(req: Request) {
  const limited = rateLimit(req, 'clips:list', 60);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    if (!communityStoreConfigured()) return NextResponse.json({ clips: [], configured: false }, { headers: NO_STORE });
    const p = new URL(req.url).searchParams;
    if (p.get('mine') === '1') {
      const auth = await authenticate(req, null);
      if (!auth.ok) return auth.response;
      return NextResponse.json({ clips: await listClips({ owner: auth.pubkey, limit: 100 }) }, { headers: NO_STORE });
    }
    if (p.get('recent') === '1' && p.get('home') === '1') {
      return NextResponse.json({ clips: (await listClips({ recent: true, limit: HOME_CLIPS })).map(publicClip) }, { headers: p.has('fresh') ? NO_STORE : LIST_CACHE });
    }
    if (p.get('recent') === '1') {
      return NextResponse.json({ clips: (await listClips({ recent: true, limit: 50 })).map(publicClip) }, { headers: NO_STORE });
    }
    const item = p.get('item');
    const feed = p.get('feed');
    const guid = item ?? feed;
    if (!guid || guid.length > CLIP_GUID_MAX) return NextResponse.json({ error: 'item or feed required' }, { status: 400 });
    const clips = (await listClips(item ? { itemGuid: item } : { feedGuid: guid })).map(publicClip);
    // A `fresh` read (this tab just saved or deleted a clip: `fetchClips`) skips the copy.
    return NextResponse.json({ clips }, { headers: p.has('fresh') ? NO_STORE : LIST_CACHE });
  }, 'could not list clips');
}

/**
 * The draft as Podcast Index lists its episode: the enclosure, titles, art and date come from
 * the index, never from the request (the Podcast Index ids too), and no transcript text is kept. A guest key costs nothing
 * to make, so a client-written snapshot would let anyone publish a page on this origin that
 * names a real show, quotes words it never said and plays another feed (PR #892 review).
 * `'unlisted'` when the index does not list this feed guid + item guid pair; `'bad'` when what
 * it lists fails the rules (no title, no http(s) enclosure).
 */
async function asIndexed(raw: unknown, d: ClipDraft): Promise<ClipDraft | 'unlisted' | 'bad'> {
  const [episode, podcast] = await Promise.all([
    getEpisodeByGuid(d.feedGuid, d.itemGuid),
    getPodcastByGuid(d.feedGuid),
  ]);
  if (!episode) return 'unlisted';
  const v = validateClipDraft({
    ...(raw as object),
    enclosureUrl: episode.enclosureUrl,
    feedId: episode.feedId,
    itemId: episode.id,
    snapshot: {
      episodeTitle: episode.title,
      showTitle: podcast?.title ?? episode.feedTitle ?? '',
      episodeArt: episode.image,
      showArt: podcast?.image ?? episode.feedImage,
      pubDate: episode.datePublished,
    },
  }, textHoldsSecret);
  return v.ok ? v.draft : 'bad';
}

export async function POST(req: Request) {
  const limited = rateLimit(req, 'clips:write', 6);
  if (limited) return limited;
  if (!CLIPS_ON) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    if (!communityStoreConfigured()) return NOT_CONFIGURED();
    const parsed = await readCappedRequestJson(req, MAX_CLIP_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    if (await isBanned(auth.pubkey)) return BANNED();
    const raw = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { draft?: unknown };
    // A secret key in the title or name is refused here, before anything is stored.
    const v = validateClipDraft(raw.draft, textHoldsSecret);
    if (!v.ok && v.problems.includes('link-gone')) return LINK_GONE();
    if (!v.ok && v.problems.includes('title-empty')) return TITLE_NEEDED();
    if (!v.ok) return NextResponse.json({ error: 'not saved', problems: v.problems }, { status: 400 });
    // After the cheap checks, so a malformed draft never costs a Podcast Index call.
    const d = await asIndexed(raw.draft, v.draft);
    if (d === 'unlisted') return NextResponse.json({ error: 'not saved', problems: ['episode'] }, { status: 422 });
    if (d === 'bad') return NextResponse.json({ error: 'not saved', problems: ['snapshot'] }, { status: 422 });
    const row = await createClip(auth.pubkey, {
      ...d,
      title: cleanText(d.title),
      ownerName: cleanText(d.ownerName),
    });
    if (row === 'banned') return BANNED();
    return NextResponse.json({ id: row.id, url: `/clip/${row.id}`, clip: row }, { status: 201, headers: NO_STORE });
  }, 'could not save the clip');
}
