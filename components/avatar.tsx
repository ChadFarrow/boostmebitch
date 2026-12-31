'use client';
import { useState } from 'react';
import { DefaultAvatar } from './default-avatar';

// Picture-with-fallback: renders the user's `<img>` when present, swaps to
// DefaultAvatar on load failure (broken URL, blocked host, expired CDN link)
// or when no picture is provided at all. Pass the same className you'd give
// either branch — sizing / rounded / border classes are shared, and this
// component adds `object-cover` for the img path and flex-centering for the
// fallback path internally.
export function Avatar({
  pubkey,
  picture,
  name,
  className,
  own = false,
}: {
  pubkey: string;
  picture?: string | null;
  name?: string | null;
  className?: string;
  /**
   * The signed-in person's own picture, in the account button and on Settings. NOT lazy: each page brings its own
   * <AppHeader>, so each tab of the dock makes this <img> again, and Safari of iOS 27 does not take a lazy picture
   * from the one that is on the screen. It loads it again, so the picture blinked at each tab (Chad, 2026-12-31),
   * and a host that says `no-cache` was asked each time. Eager and `sync`, it stands in the first frame.
   * docs/ui.md, "The picture in the account button".
   */
  own?: boolean;
}) {
  // WHICH picture failed, not that one did: a new picture is tried also after one that did not load.
  const [failed, setFailed] = useState<string | null>(null);
  if (picture && failed !== picture) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={picture}
        alt=""
        // Same reasoning as <PodcastCover>: feed surfaces render one of these
        // per note and per chat message, all pointing at arbitrary third-party
        // hosts. Eager loading meant a long thread issued a request per author
        // before the reader had scrolled to any of them. Fixed-size tiles, so
        // deferring them shifts no layout.
        loading={own ? 'eager' : 'lazy'}
        decoding={own ? 'sync' : 'async'}
        className={`${className ?? ''} object-cover`}
        onError={() => setFailed(picture)}
      />
    );
  }
  return <DefaultAvatar pubkey={pubkey} name={name} className={className} />;
}
