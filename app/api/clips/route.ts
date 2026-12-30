import { NextResponse } from 'next/server';
import { withErrorHandling, requireJsonBody, readCappedRequestJson, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { CLIPS_ON } from '@/lib/clips-flag';
import { clipProblemLine, publicClip, validateClipDraft, MAX_CLIP_BODY_BYTES, CLIP_GUID_MAX, CLIP_ID_RE, type ClipDraft } from '@/lib/community/clip-rules';
import { getEpisodeByGuid, getItemPaymentFromRss, getPodcastByGuid } from '@/lib/pi';
import { clipVideoFile } from '@/lib/util';
import type { Episode, Podcast } from '@/lib/types';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { cleanText } from '@/lib/community/clean-text';
import { authenticate, NOT_FOUND } from '@/lib/community/http';
import { communityStoreConfigured, isBanned } from '@/lib/community/store';
import { createClip, listClips } from '@/lib/community/clip-store';
import { CLIP_LIST_HEADERS, dropClipCopies } from '@/lib/community/clip-cdn';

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

/** Home's "New clips" row: the five newest, CACHED as the episode and show lists
 *  (`CLIP_LIST_HEADERS`): Home is the page everyone opens. */
const HOME_CLIPS = 5;
/** One page of `?recent=1`. */
const RECENT_PAGE = 50;

/**
 * `?item=<item guid>` or `?feed=<feed guid>`: the public clips, newest first, CACHED
 * (`CLIP_LIST_HEADERS`; every write drops the copy); with `&fresh=<anything>`, not cached.
 * `?recent=1&home=1`: the five newest, cached as above, for Home's row.
 * `?recent=1`: every public clip, newest first, a page at a time, cached as above: `/clips` and
 * the Podcasts tab. `more` says that a page follows; `&before=<last id>` asks for it.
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
      return NextResponse.json({ clips: (await listClips({ recent: true, limit: HOME_CLIPS })).map(publicClip) }, { headers: p.has('fresh') ? NO_STORE : CLIP_LIST_HEADERS });
    }
    if (p.get('recent') === '1') {
      const before = p.get('before') ?? undefined;
      if (before !== undefined && !CLIP_ID_RE.test(before)) return NextResponse.json({ error: 'invalid before' }, { status: 400 });
      // One row over the page says whether another page follows, with no count.
      const rows = await listClips({ recent: true, before, limit: RECENT_PAGE + 1 });
      return NextResponse.json(
        { clips: rows.slice(0, RECENT_PAGE).map(publicClip), more: rows.length > RECENT_PAGE },
        { headers: p.has('fresh') ? NO_STORE : CLIP_LIST_HEADERS },
      );
    }
    const item = p.get('item');
    const feed = p.get('feed');
    const guid = item ?? feed;
    if (!guid || guid.length > CLIP_GUID_MAX) return NextResponse.json({ error: 'item or feed required' }, { status: 400 });
    const clips = (await listClips(item ? { itemGuid: item } : { feedGuid: guid })).map(publicClip);
    // A `fresh` read (this tab just saved or deleted a clip: `fetchClips`) skips the copy.
    return NextResponse.json({ clips }, { headers: p.has('fresh') ? NO_STORE : CLIP_LIST_HEADERS });
  }, 'could not list clips');
}

/**
 * The file of a VIDEO clip (docs/feeds.md, "Video clips"). The request says only which one was on
 * the screen; the address is the one that Podcast Index or the show's own feed gives. Podcast
 * Index does not hold `<podcast:alternateEnclosure>`, so for that one the feed is read, at the
 * address that Podcast Index lists. No such file, or a feed that does not answer: undefined, and
 * the clip is saved as a sound clip, which the sheet then says.
 */
async function videoOf(d: ClipDraft, episode: Episode, podcast: Podcast | null) {
  if (!d.video) return undefined;
  let ep = episode;
  if (d.video === 'alternate') {
    const read = podcast?.url ? await getItemPaymentFromRss(podcast.url, d.itemGuid).catch(() => null) : null;
    ep = { ...episode, alternateEnclosures: read?.read ? read.alternateEnclosures : undefined };
  }
  const video = clipVideoFile(ep, d.video);
  return video && { file: d.video, url: video.source, type: video.type };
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
  const video = await videoOf(d, episode, podcast);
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
      feedUrl: podcast?.url,
      pubDate: episode.datePublished,
      video,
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
    await dropClipCopies();
    return NextResponse.json({ id: row.id, url: `/clip/${row.id}`, clip: row }, { status: 201, headers: NO_STORE });
  }, 'could not save the clip');
}
