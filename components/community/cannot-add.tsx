'use client';

import type { CannotAdd } from './song-check';

/** Titles shown before "and N more": a 40-song album must not push the playlists off the screen. */
const SHOWN = 3;

/**
 * What to say when NO song of an album can go in, and which songs to list under it.
 * One reason for all of them is said once, in the line, and nothing is listed.
 */
export function allRefused(items: CannotAdd[]): { text: string; list: CannotAdd[] } {
  if (!items.length) return { text: 'This album has no songs.', list: [] };
  const text = 'No song of this album can go in a playlist.';
  const one = items.every((c) => c.why === items[0].why);
  return one ? { text: `${text} Reason: ${items[0].why}`, list: [] } : { text, list: items };
}

/** Which songs of an album cannot go in, and why. Nothing for an empty list. */
export function CannotAddList({ items }: { items: CannotAdd[] }) {
  if (!items.length) return null;
  const rest = items.length - SHOWN;
  return (
    <div className="mt-2 text-xs text-bone/70" data-cannot-add={items.length}>
      <p>{items.length === 1 ? '1 song cannot go in a playlist:' : `${items.length} songs cannot go in a playlist:`}</p>
      <ul className="mt-1 list-disc pl-4">
        {items.slice(0, SHOWN).map((c, i) => (
          <li key={i} className="break-words">{c.title}: {c.why}</li>
        ))}
        {rest > 0 && <li>and {rest} more</li>}
      </ul>
    </div>
  );
}
