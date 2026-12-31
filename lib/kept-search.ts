/**
 * The words that a reader left in the search box of a page of their own things (/downloads, the
 * Library pages, `components/filter-box.tsx`) when they opened a show or a list from it. MODULE
 * STATE, never on disk: the page reads them once, when it is drawn again, so the way back finds
 * the same rows. A reload starts empty, and so does a press on the dock or on a page's strip
 * (`landAtTop`): that is a new visit, not the way back.
 */
/** The one open show, album or playlist. `<HomePage>` drops its words when another one opens. */
export const OPEN_LIST = 'open-list';

const kept = new Map<string, string>();

export function keepSearch(path: string, typed: string): void {
  if (typed) kept.set(path, typed);
  else kept.delete(path);
}

export function keptSearch(path: string): string {
  return kept.get(path) ?? '';
}

export function forgetSearches(): void {
  kept.clear();
}
