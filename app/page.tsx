import type { Metadata } from 'next';
import { HomePage } from '@/components/home-page';
import { showMetadata, showPreloadHref } from '@/lib/show-page-meta';

// Per-show and per-episode Open Graph tags, and the deep link's first request
// started from the head: both live in lib/show-page-meta.ts, shared with the
// detail routes `/music/view` and `/podcasts/view`.
export async function generateMetadata(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
): Promise<Metadata> {
  return showMetadata(await searchParams);
}

export default async function Page(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  // Already a dynamic route — `generateMetadata` reads the same params — so
  // this awaits a value the server holds and costs no round trip.
  const href = showPreloadHref(await searchParams);
  return (
    <>
      {href && <link rel="preload" as="fetch" href={href} crossOrigin="anonymous" />}
      <HomePage />
    </>
  );
}
