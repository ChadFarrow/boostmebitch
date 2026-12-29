'use client';
import { VideoIcon } from '@/components/icons';
import { PodcastCover } from '@/components/podcast-cover';
import { useApp } from '@/lib/store';

/** The mark of a video clip, after its title: an icon, and "Video clip" for a screen reader. */
export function VideoMark() {
  return (
    <span className="inline-block align-[-0.15em] ml-1.5 text-muted" title="Video clip" data-clip-video-mark>
      <VideoIcon className="w-4 h-4" />
      <span className="sr-only"> Video clip</span>
    </span>
  );
}

/** One function for each place, not one for each render: a new `ref` would take the <video> out
 *  of the page and put it back, and a browser pauses an element that is taken out. */
const BOX = {
  page: (el: HTMLElement | null) => useApp.getState().setPictureBox('page', el),
  sheet: (el: HTMLElement | null) => useApp.getState().setPictureBox('sheet', el),
};

/**
 * The place of the picture on a clip's page and in the clip maker (docs/ui.md, "Video clips").
 * It draws the ART, and `<Player>` puts its one <video> over that while it plays: a second
 * element would play over the first one, and loading one before a press would cost data. `on`
 * is when this place asks for the picture; the box has its full size before that too, so
 * nothing moves when it comes.
 */
export function ClipPicture({ place, on, image, artwork, title, seed, className, children }: {
  place: 'page' | 'sheet';
  on: boolean;
  image?: string;
  artwork?: string;
  title: string;
  seed?: string;
  className: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={`relative aspect-video overflow-hidden rounded border border-bone/10 bg-bone/5 ${className}`} data-clip-picture={place}>
      <PodcastCover image={image} artwork={artwork} title={title} seed={seed} fit="contain" className="absolute inset-0 w-full h-full text-4xl" />
      <div ref={on ? BOX[place] : undefined} className="absolute inset-0" />
      {children}
    </div>
  );
}
