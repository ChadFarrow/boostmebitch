import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { AppHeader } from '@/components/app-header';
import { ClipView, ClipGone, ClipsOff } from '@/components/clips/clip-view';
import { CLIPS_ON } from '@/lib/clips-flag';
import { BRAND } from '@/lib/brand';
import { clipPublicUrl } from '@/lib/clip-links';
import { CLIP_ID_RE, clipDisplayTitle, clipTimeLabel, publicClip, type StoredClip } from '@/lib/community/clip-rules';
import { communityStoreConfigured } from '@/lib/community/store';
import { getClip } from '@/lib/community/clip-store';

// `/clip/<id>`: the public page of one listener clip (docs/feeds.md, "Clips"). Anyone can
// open and play it, signed in or not (Chad, 2026-12-12: "if you share a link out and
// someone clicks it, it should just go right to a page on boost me bitch that they can
// just listen to it"). THE PATH IS A PERMANENT PUBLIC CONTRACT: every shared link names
// it, so it is never renamed and an id is never reused (a delete keeps the row).
//
// Server-rendered so a link preview (Nostr clients, Telegram, Mastodon, X) gets the clip's
// title and art. Alpha only: 404 unless NEXT_PUBLIC_CLIPS=on.

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

const load = cache(async (id: string): Promise<StoredClip | 'gone' | 'off' | null> => {
  if (!CLIPS_ON || !CLIP_ID_RE.test(id)) return null;
  if (!communityStoreConfigured()) return 'off';
  // A public page: the props reach the HTML, so a "hide my name" clip loses its name and
  // owner key HERE, before the metadata or the view sees it (publicClip).
  const c = await getClip(id, { hideBanned: true });
  return c && c !== 'gone' ? publicClip(c) : c;
});

/** The episode file at the clip's range, as a W3C media fragment. */
function audioAt(c: StoredClip): string {
  return `${c.enclosureUrl.split('#')[0]}#t=${c.startSec},${c.endSec}`;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const clip = await load(id);
  if (clip === null) return {};
  if (clip === 'gone' || clip === 'off') {
    return { title: `Clip — ${BRAND.displayName}`, robots: { index: false, follow: false } };
  }
  const title = clipDisplayTitle(clip);
  const { episodeTitle, showTitle, episodeArt, showArt } = clip.snapshot;
  const description = [episodeTitle, showTitle].filter(Boolean).join(' – ')
    + ` · ${clipTimeLabel(clip.startSec)}–${clipTimeLabel(clip.endSec)}`;
  const image = episodeArt ?? showArt;
  return {
    title: `${title} — ${BRAND.displayName}`,
    description,
    // A 'link' row (saved before every clip was public, 2026-12-12) stays out of search engines.
    ...(clip.visibility === 'link' ? { robots: { index: false, follow: false } } : {}),
    openGraph: {
      type: 'music.song',
      title,
      description,
      // The clip's PUBLIC address, on the Buddy origin from both sites (Chad's link rule,
      // 2026-12-17: clips are public-facing; lib/clip-links.ts). Never relative: a relative
      // URL resolves against `metadataBase` (BRAND.origin), the site that served the page.
      url: clipPublicUrl(clip.id),
      ...(image ? { images: [{ url: image }] } : {}),
      audio: [{ url: audioAt(clip) }],
    },
    twitter: { card: image ? 'summary_large_image' : 'summary', title, description, ...(image ? { images: [image] } : {}) },
  };
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  const clip = await load(id);
  if (clip === null) notFound();
  return (
    <>
      <AppHeader />
      <main className="max-w-2xl mx-auto px-safe pt-4 pb-8">
        {clip === 'gone' ? <ClipGone /> : clip === 'off' ? <ClipsOff /> : <ClipView clip={clip} />}
      </main>
    </>
  );
}
