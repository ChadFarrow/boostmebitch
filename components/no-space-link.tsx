import Link from 'next/link';

/**
 * The way out of a "No space" message: the listener's downloads, where each
 * one can be removed. Rendered from the TYPED reason (`DownloadState.reason`,
 * the batch's `no-room` stop), never from the message's words.
 *
 * Inline in the sentence it ends, so WCAG 2.5.8's 24 px floor does not apply
 * (a link inside a sentence is exempt); it is underlined so it reads as one.
 */
export function NoSpaceLink() {
  return (
    <Link href="/downloads" data-no-space-link className="underline underline-offset-2 whitespace-nowrap">
      Library › Downloaded
    </Link>
  );
}
