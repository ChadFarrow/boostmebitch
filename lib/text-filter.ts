/**
 * How a list of the reader's own things is narrowed by the words they typed: ONE rule for
 * /favorites, /downloads, Music › Library and Podcasts › Library. The words may stand anywhere
 * in a row's texts, in any case, spaces at the ends dropped.
 *
 * An import-free leaf but for types, so `check:downloads` loads the rule that ships.
 */
import type { FavoriteEpisode, FavoritePodcast } from './types';

/** One case, and one kind of quote: an iPhone types “don’t” where most titles have "don't". */
function plain(s: string): string {
  return s.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
}

/** What was typed, as the rule below compares it. `''` means "no filter". */
export function filterWords(typed: string): string {
  return plain(typed.trim());
}

/** Whether a row with these texts stays. The texts are read as one line, so words that run
 *  from a title into its show ("intro tinderbox") find the row too. */
export function filterFinds(words: string, ...texts: (string | null | undefined)[]): boolean {
  return !words || plain(texts.map((t) => t ?? '').join(' ')).includes(words);
}

/**
 * A row's guid, where it may be what the reader looks for.
 *
 * An `<UnresolvedFavoriteRow>` has no title and prints its identifier — it is
 * the row a user is most likely to be hunting for, because it is the one they
 * might want to clean up. Matching only on titles would make every placeholder
 * vanish the moment anyone typed. A row WITH a title does not print it, so there only the whole
 * guid counts: an item guid is often an address, and "music" then found every song whose
 * host has that word in its name.
 */
function guidText(words: string, title: string | undefined, guid: string): string | undefined {
  return !title || guid.toLowerCase() === words ? guid : undefined;
}

export function feedFinds(words: string, r: Pick<FavoritePodcast, 'title' | 'author' | 'podcastGuid'>): boolean {
  return filterFinds(words, r.title, r.author, guidText(words, r.title, r.podcastGuid));
}

/** `artist`: the parent feed's author, where the page knows it from this device. */
export function itemFinds(
  words: string,
  r: Pick<FavoriteEpisode, 'title' | 'podcastTitle' | 'itemGuid'>,
  artist?: string,
): boolean {
  return filterFinds(words, r.title, r.podcastTitle, artist, guidText(words, r.title, r.itemGuid));
}
