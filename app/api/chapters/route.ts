import { NextResponse } from 'next/server';
import { parseChaptersJson } from '@/lib/chapters-json';
import { proxyFeedDocument } from '@/lib/feed-document-proxy';
import { LATE_FIX_CACHE } from '@/lib/util';

// Server-side proxy for Podcasting 2.0 chapters JSON. Many chapter hosts
// (e.g. feeds.fountain.fm) serve the file without an Access-Control-Allow-Origin
// header, so a direct browser fetch is CORS-blocked. Proxying it makes the
// client request same-origin. The fetch half is shared with /api/transcript in
// lib/feed-document-proxy.ts; what is done with the body is below.
export async function GET(req: Request) {
  return proxyFeedDocument(req, 'chapters', 'chapters fetch failed', (text) => {
    // Read TEXT and parse here rather than `readCappedJson`, because a strict
    // parse is not the last word on a chapters file. A real feed (V4V Music
    // Spotlight 005) serves 25 valid chapters with an orphan `0` before every
    // `"title"` key, which `JSON.parse` rejects outright — so this route
    // answered 500 and the app rendered "no chapters", which reads exactly like
    // an episode that published none. `parseChaptersJson` tries strict first
    // and only then a narrow, string-aware repair; a well-formed document never
    // reaches it. See `lib/chapters-json.ts`. A document neither parse accepts
    // throws, and the shared handler answers 500 with the fallback message.
    const data = parseChaptersJson(text);
    return NextResponse.json(data, {
      // MINUTES, NOT AN HOUR. A podcaster corrects this file after the episode is
      // out, and its address does not change (docs/feeds.md, "A late correction").
      // An hour here, and a day of `stale-while-revalidate` after it, showed the
      // old chapters to people for up to a day. `stale-if-error` keeps the old
      // copy for a day only while the file's host does not answer.
      headers: { 'Cache-Control': `${LATE_FIX_CACHE}, stale-if-error=86400` },
    });
  });
}
