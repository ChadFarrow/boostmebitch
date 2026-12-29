'use client';

import { ARTIST_PATH, artistHref, usePageStep } from '@/lib/page-step';
import type { ShowOrigin } from '@/lib/use-list-handoff';

/** The album page the press leaves. Read AT the press: `<HomePage>` writes the
 *  album into the address only after the first render. */
const FROM: ShowOrigin = {
  label: 'album',
  get path() { return `${window.location.pathname}${window.location.search}`; },
};

/**
 * The artist's name on an album page, as the way to the artist's page
 * (`/music/artist`; Chad, 2026-12-28: an album did not lead there, only a
 * follow did). `feedUrl` is the artist feed the album names (`publisherFeed`).
 *
 * The underline says it can be pressed. The padding makes the target 24px or
 * more and the negative margin takes it back out of the layout, so the header
 * keeps its height. Not `.hit-44`: ♡ ARTIST sits 6px under the name, and 44px
 * would take a strip of it.
 */
export function ArtistNameLink({ feedUrl, name, className = '' }: { feedUrl: string; name: string; className?: string }) {
  const step = usePageStep(FROM, ARTIST_PATH);
  const href = artistHref(feedUrl);
  return (
    <a
      href={href}
      onClick={(e) => step(e, href)}
      aria-label={`${name}, artist page`}
      data-artist-link
      className={`btn-inline min-w-6 max-w-full break-words [@media(hover:hover)]:hover:text-bolt ${className}`}
    >
      {name}
    </a>
  );
}
