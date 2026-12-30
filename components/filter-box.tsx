'use client';

import { startTransition, useCallback, useDeferredValue, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';
import { keepSearch, keptSearch } from '@/lib/kept-search';
import { filterWords } from '@/lib/text-filter';

/**
 * The box that narrows a list of the reader's OWN things: /favorites, /downloads, and the
 * Library pages. One drawing and one rule (`lib/text-filter.ts`). It asks nobody anything:
 * the search of the whole index is `components/search-bar.tsx`.
 */
export function FilterBox({ value, onChange, inputRef, label, placeholder, clearLabel, finds = 'Finds a title, a show or an artist.', className = '' }: {
  value: string;
  onChange: (v: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The box's accessible name. */
  label: string;
  placeholder: string;
  clearLabel: string;
  /** What it looks at, for a screen reader. */
  finds?: string;
  className?: string;
}) {
  const findsId = useId();
  return (
    <div className={`relative ${className}`}>
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // The phone keyboard's own Search key puts the keyboard away: the list is
        // narrowed already, and the keyboard is what covers it.
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && window.matchMedia('(pointer: coarse)').matches) e.currentTarget.blur();
        }}
        placeholder={placeholder}
        aria-label={label}
        aria-describedby={findsId}
        enterKeyHint="search"
        // Names of songs and artists: a phone must not correct them.
        autoCorrect="off"
        spellCheck={false}
        className={`input h-11 ${SEARCH_CLEAR_PAD}`}
      />
      <span id={findsId} className="sr-only">{finds}</span>
      <SearchClear value={value} onClear={() => onChange('')} inputRef={inputRef} label={clearLabel} />
    </div>
  );
}

/** With this many things or fewer the whole list is a glance, and there is no box. */
export const FEW_THINGS = 8;

export interface LibrarySearch {
  /** What stands in the box. */
  typed: string;
  setTyped: (v: string) => void;
  /** Call it before a press opens a show or a list: the box has its words again on the way back. Stable. */
  keep: () => void;
  /** The words the list is narrowed by. They follow `typed` as fast as the phone can draw. */
  words: string;
  /** Words stand in the box or still narrow the list: no DELETE that takes more than what shows. */
  searching: boolean;
  /** Whether the page has the box. */
  offered: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  boxRef: RefObject<HTMLDivElement | null>;
}

/**
 * The state of one page's search box. `total`: how many things the page holds, unfiltered.
 * `rises`: the screens where the first letter takes the box to the top.
 */
export function useLibrarySearch(path: string, total: number, rises = '(pointer: coarse)'): LibrarySearch {
  const [typed, setTypedState] = useState(() => keptSearch(path));
  useEffect(() => { keepSearch(path, ''); }, [path]);
  // What stands in the box, not `words`: those are lower-case, and a draw behind.
  const inBox = useRef(typed);
  const keep = useCallback(() => keepSearch(path, inBox.current), [path]);
  // Once there, the box stays for the visit: deleting the ninth download must not take the box,
  // and the words in it, from under the reader.
  const [had, setHad] = useState(false);
  if (!had && total > FEW_THINGS) setHad(true);
  const offered = total > 0 && (had || total > FEW_THINGS || typed !== '');
  const now = offered ? filterWords(typed) : '';
  const words = useDeferredValue(now);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  function setTyped(v: string) {
    // The first letter on a phone: the box goes to the top, so the results stand between it and
    // the keyboard. The page keeps a screen's height meanwhile (`SEARCH_ROOM`).
    if (!typed && v && window.matchMedia(rises).matches) {
      requestAnimationFrame(() => boxRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' }));
    }
    inBox.current = v;
    setTypedState(v);
  }
  return { typed, setTyped, keep, words, searching: now !== '' || words !== '', offered, inputRef, boxRef };
}

/** On the results while a search is on: room to scroll the box to the top of a phone, however few are found. */
export const SEARCH_ROOM = 'min-h-[100dvh]';

/** The box of a page that holds one kind of thing: `what` is "library", "downloads", "albums". */
export function LibrarySearchBox({ search, what, label = `Search your ${what}`, finds, found, partial = false, clear = 'scroll-mt-[calc(var(--app-header-h)+3.75rem)]' }: {
  search: LibrarySearch;
  what: string;
  /** The box's name, where "your" is wrong: "Search this playlist". */
  label?: string;
  finds?: string;
  /** How many things show now: read out once the typing rests. */
  found: number;
  /** More of the list is still to come, so 0 found is no answer yet. */
  partial?: boolean;
  /** Where the box stops when it goes to the top: under all that is pinned there. */
  clear?: string;
}) {
  if (!search.offered) return null;
  return (
    // Clear of the header AND of the page's tab strip, which stays pinned under it: 52px and 8px of
    // air, as on /favorites, in rem because the strip grows with the text. With the header alone the strip covered the box.
    <div ref={search.boxRef} data-library-search className={clear}>
      <FilterBox
        value={search.typed}
        onChange={search.setTyped}
        inputRef={search.inputRef}
        label={label}
        placeholder={`${label.toLowerCase()}…`}
        finds={finds}
        clearLabel="Clear the search"
      />
      <FoundSaid words={search.words} found={found} partial={partial} />
    </div>
  );
}

/** Says the number found to a screen reader, when the typing rests: never on each letter. */
function FoundSaid({ words, found, partial }: { words: string; found: number; partial: boolean }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSaid(!words ? '' : found ? `${found} found.` : partial ? 'Nothing found yet.' : 'Nothing found.'), 800);
    return () => clearTimeout(t);
  }, [words, found, partial]);
  return <p role="status" data-search-said className="sr-only">{said}</p>;
}

/** Nothing matches. The library is NOT empty, and the line says so with the true number. */
export function NothingFound({ search, count, what }: {
  search: LibrarySearch;
  /** How many there are without the words. */
  count: number;
  /** "downloads". */
  what: string;
}) {
  return (
    <p data-search-nothing className="break-words py-4 text-sm text-muted">
      Nothing matches “{search.typed.trim()}”.{' '}
      <button
        type="button"
        onClick={() => {
          search.setTyped('');
          search.inputRef.current?.focus();
        }}
        className="btn-inline hover:text-bone"
      >
        Clear the search
      </button>{' '}
      to see {count === 1 ? 'the only one here' : `all ${count} ${what}`}.
    </p>
  );
}

/**
 * The box over ONE long list: a show's episodes, an album, a playlist, the EARLIER episodes. It
 * holds the typed text ITSELF and gives the list only the words to narrow by, in a transition: a
 * list of 800 rows is not drawn again for each letter.
 *
 * The list stays the owner of its rows. It narrows what it DRAWS and never what it plays: the
 * play queue, SHUFFLE and the downloads keep the whole list.
 */
export function ListSearch({ path, total, what, label, finds, words, onWords, keepRef, found, loading, clear, rises }: {
  /** What the words are kept under for the way back. A new list needs a new `key` too. */
  path: string;
  /** How many the whole list has, also what is still to load. */
  total: number;
  /** "tracks", "episodes". */
  what: string;
  label: string;
  finds: string;
  /** The words that the list is narrowed by now, and how many rows they leave. */
  words: string;
  found: number;
  onWords: (words: string) => void;
  /** Set to `LibrarySearch.keep`, for a press that leaves the list. */
  keepRef: RefObject<() => void>;
  /** The line for a list that is not whole yet. With it, "nothing found" is not said. */
  loading?: ReactNode;
  clear?: string;
  rises?: string;
}) {
  const search = useLibrarySearch(path, total, rises);
  const { words: next, keep } = search;
  useEffect(() => { startTransition(() => onWords(next)); }, [next, onWords]);
  useEffect(() => () => onWords(''), [onWords]);
  useEffect(() => { keepRef.current = keep; }, [keep, keepRef]);
  if (!search.offered) return null;
  return (
    <div className="pt-3">
      <LibrarySearchBox search={search} what={what} label={label} finds={finds} found={found} partial={!!loading} clear={clear} />
      {words && loading && <p role="status" data-search-loading className="mt-2 text-xs text-muted tabular-nums">{loading}</p>}
      {words && found === 0 && !loading && <NothingFound search={search} count={total} what={what} />}
    </div>
  );
}
