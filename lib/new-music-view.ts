/**
 * Where the New music page was when an album took the reader away (`/music`):
 * the search, how many rows were revealed, and the scroll. Module state, as
 * `demuView`: the page unmounts on the way to the album and mounts again on
 * "← back to new music", and a remount must land where the reader left.
 */
export const newMusicView: { query: string; shown: number; scrollY: number } = {
  query: '',
  shown: 0,
  scrollY: 0,
};
