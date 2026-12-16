import { NextResponse } from 'next/server';
import { withErrorHandling, requireJsonBody, readCappedRequestJson, NO_STORE } from '@/lib/api-handler';
import { rateLimit } from '@/lib/rate-limit';
import { COMMUNITY_PLAYLISTS_ON, communityFeedUrl } from '@/lib/curated-playlists';
import {
  cleanMakerLn, validatePlaylistDraft, withIndexFeedUrls, MAX_PLAYLIST_BODY_BYTES, type DraftProblem, type ArtRefusal,
} from '@/lib/community/rules';
import { textHoldsSecret } from '@/lib/nostr/npub-input';
import { cleanText } from '@/lib/community/clean-text';
import { checkArt, verifySongs } from '@/lib/community/checks';
import { authenticate, summaryOf, NOT_FOUND, NOT_CONFIGURED, BANNED } from '@/lib/community/http';
import { notifyPodcastIndexAfter } from '@/lib/community/pi-notify';
import { requestPlaylistArchiveAfter } from '@/lib/community/archive-notify';
import { dropCommunityFeedCopies } from '@/lib/community/feed-cdn';
import { communityStoreConfigured, createPlaylist, isBanned, listPlaylists, setMakerLn } from '@/lib/community/store';

export const runtime = 'nodejs';
// The Podcast Index notice runs in `after()` and waits for its second pubnotify
// (lib/community/pi-notify.ts): the whole path is sized to finish inside this.
export const maxDuration = 60;

type Problem =
  | DraftProblem
  | { kind: 'art'; reason: ArtRefusal }
  | { kind: 'song-not-found'; itemGuid: string }
  | { kind: 'not-music'; itemGuid: string }
  | { kind: 'song-gone'; itemGuid: string; service: string };

const HEX64 = /^[0-9a-f]{64}$/;

export async function GET(req: Request) {
  const limited = rateLimit(req, 'community-playlists:list', 60);
  if (limited) return limited;
  if (!COMMUNITY_PLAYLISTS_ON) return NOT_FOUND();
  return withErrorHandling(async () => {
    // `configured: false` is the server's word that this deploy has NO store (no
    // `COMMUNITY_DB_URL`: alpha until Chad sets it), so the maker and /playlists
    // say saving is off instead of showing "0 playlists" or failing a save.
    // Only this answer carries it; a store that answers carries nothing.
    if (!communityStoreConfigured()) return NextResponse.json({ playlists: [], configured: false }, { headers: NO_STORE });
    const owner = new URL(req.url).searchParams.get('owner');
    if (owner !== null && !HEX64.test(owner)) {
      return NextResponse.json({ error: 'invalid owner' }, { status: 400 });
    }
    const rows = await listPlaylists({ limit: 200, ...(owner ? { owner } : {}) });
    // Never cached, with or without an owner: both are read back right after a
    // write. The "playlist deleted" screen links straight to /playlists, and an
    // edge copy (`s-maxage=30, stale-while-revalidate=300`) showed the deleted
    // playlist there for up to five and a half minutes, because the first visit
    // after the 30 s gets the stale copy while the CDN refreshes it (beta,
    // 2026-11-20). A new playlist and an admin delete waited the same way.
    // docs/feeds.md, "Community playlists".
    return NextResponse.json({ playlists: rows.map(summaryOf) }, { headers: NO_STORE });
  }, 'could not list playlists');
}

export async function POST(req: Request) {
  const limited = rateLimit(req, 'community-playlists:write', 6);
  if (limited) return limited;
  if (!COMMUNITY_PLAYLISTS_ON) return NOT_FOUND();
  const notJson = requireJsonBody(req);
  if (notJson) return notJson;
  return withErrorHandling(async () => {
    if (!communityStoreConfigured()) {
      return NOT_CONFIGURED();
    }
    const parsed = await readCappedRequestJson(req, MAX_PLAYLIST_BODY_BYTES);
    if (!parsed.ok) return parsed.response;
    const auth = await authenticate(req, parsed.body);
    if (!auth.ok) return auth.response;
    if (await isBanned(auth.pubkey)) {
      return BANNED();
    }
    const raw = (parsed.body && typeof parsed.body === 'object' ? parsed.body : {}) as { draft?: unknown; makerLn?: unknown };
    // A secret key in the title or description is refused here (`{ kind: 'secret' }`,
    // the text never echoed) before anything is stored or sent to Podcast Index.
    const v = validatePlaylistDraft(raw.draft, textHoldsSecret);
    if (!v.ok) return NextResponse.json({ error: 'not publishable', problems: v.problems }, { status: 400 });

    const [art, songs] = await Promise.all([
      v.draft.artUrl ? checkArt(v.draft.artUrl) : Promise.resolve({ ok: true as const }),
      verifySongs(v.draft.songs),
    ]);
    const problems: Problem[] = [];
    if (!art.ok) problems.push({ kind: 'art', reason: art.reason });
    for (const itemGuid of songs.notFound) problems.push({ kind: 'song-not-found', itemGuid });
    for (const itemGuid of songs.notMusic) problems.push({ kind: 'not-music', itemGuid });
    for (const g of songs.gone) problems.push({ kind: 'song-gone', itemGuid: g.itemGuid, service: g.service });
    if (problems.length) return NextResponse.json({ error: 'not publishable', problems }, { status: 400 });

    const row = await createPlaylist(auth.pubkey, {
      ...v.draft,
      // Each feedUrl is the one Podcast Index holds, never the client's (rules.ts).
      songs: withIndexFeedUrls(v.draft.songs, (s) => songs.feedUrls.get(s.feedGuid)),
      title: cleanText(v.draft.title),
      description: cleanText(v.draft.description),
      ownerName: cleanText(v.draft.ownerName),
    });
    // A ban that landed after the isBanned read above is caught inside the INSERT.
    if (row === 'banned') return BANNED();
    // The ZAP tile's hint (rules.ts, `cleanMakerLn`). Stored after the row, and a
    // failed write (no column, or any other error) only loses the hint: `setMakerLn`
    // never throws, so a saved playlist never answers 500 (store.ts).
    const makerLn = cleanMakerLn(raw.makerLn, textHoldsSecret);
    if (makerLn !== undefined) await setMakerLn(row.id, makerLn);
    // The feed origin drops its CDN copy BEFORE anything announces this write
    // (lib/community/feed-cdn.ts): the readers a ping wakes must get the new feed.
    await dropCommunityFeedCopies();
    notifyPodcastIndexAfter(row.id, 'publish');
    requestPlaylistArchiveAfter();
    return NextResponse.json({ id: row.id, feedUrl: communityFeedUrl(row.id) }, { status: 201, headers: NO_STORE });
  }, 'could not publish the playlist');
}
