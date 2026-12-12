import type { Metadata } from 'next';
import { HomePage } from '@/components/home-page';
import { showMetadata, showPreloadHref } from '@/lib/show-page-meta';

/**
 * A show, album, playlist or episode opened from a Podcasts page, under the Podcasts
 * tab (UI review finding 1; `DETAIL_PATHS` in lib/tabs.ts). The same
 * `<HomePage>` views and query params as `/`, with no home hero or search above
 * them; `tab` is what tells it so. The link card and the early request are
 * `/`'s own (lib/show-page-meta.ts).
 */
export async function generateMetadata(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
): Promise<Metadata> {
  return showMetadata(await searchParams);
}

export default async function Page(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const href = showPreloadHref(await searchParams);
  return (
    <>
      {href && <link rel="preload" as="fetch" href={href} crossOrigin="anonymous" />}
      <HomePage tab="podcasts" />
    </>
  );
}
