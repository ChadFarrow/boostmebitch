'use client';

import { useDeferredValue, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';
import { filterWords } from '@/lib/text-filter';

/**
 * The box that narrows a list of the reader's OWN things: /favorites, /downloads, and the
 * Library pages. One drawing and one rule (`lib/text-filter.ts`). It asks nobody anything:
 * the search of the whole index is `components/search-bar.tsx`.
 */
export function FilterBox({ value, onChange, inputRef, label, placeholder, clearLabel, className = '' }: {
  value: string;
  onChange: (v: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The box's accessible name. */
  label: string;
  placeholder: string;
  clearLabel: string;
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
        className={`input h-11 ${SEARCH_CLEAR_PAD}`}
      />
      <span id={findsId} className="sr-only">Finds a title, a show or an artist.</span>
      <SearchClear value={value} onClear={() => onChange('')} inputRef={inputRef} label={clearLabel} />
    </div>
  );
}

/** With this many things or fewer the whole list is a glance, and there is no box. */
export const FEW_THINGS = 8;

/**
 * The words a reader left on a page when they opened a show or a list from it: MODULE STATE, as
 * `listScroll` is. The page reads them once, when it is drawn again, so Back finds the
 * same rows; a reload, and any other new visit, starts empty.
 */
const kept = new Map<string, string>();
export function keepSearch(path: string, typed: string): void {
  if (typed) kept.set(path, typed);
  else kept.delete(path);
}

export interface LibrarySearch {
  path: string;
  /** What stands in the box. */
  typed: string;
  setTyped: (v: string) => void;
  /** The words the list is narrowed by. They follow `typed` as fast as the phone can draw. */
  words: string;
  /** Words stand in the box or still narrow the list: no DELETE that takes more than what shows. */
  searching: boolean;
  /** Whether the page has the box. */
  offered: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  boxRef: RefObject<HTMLDivElement | null>;
}

/** The state of one page's search box. `total`: how many things the page holds, unfiltered. */
export function useLibrarySearch(path: string, total: number): LibrarySearch {
  const [typed, setTypedState] = useState(() => kept.get(path) ?? '');
  useEffect(() => { kept.delete(path); }, [path]);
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
    if (!typed && v && window.matchMedia('(pointer: coarse)').matches) {
      requestAnimationFrame(() => boxRef.current?.scrollIntoView({ block: 'start', behavior: 'instant' }));
    }
    setTypedState(v);
  }
  return { path, typed, setTyped, words, searching: now !== '' || words !== '', offered, inputRef, boxRef };
}

/** On the results while a search is on: room to scroll the box to the top of a phone, however few are found. */
export const SEARCH_ROOM = 'min-h-[100dvh]';

/** The box of a page that holds one kind of thing: `what` is "library", "downloads", "albums". */
export function LibrarySearchBox({ search, what, found }: {
  search: LibrarySearch;
  what: string;
  /** How many things show now: read out once the typing rests. */
  found: number;
}) {
  if (!search.offered) return null;
  return (
    // Clear of the header AND of the page's tab strip, which stays pinned under it: 52px and 8px of
    // air, as on /favorites. With the header alone the strip covered the box.
    <div ref={search.boxRef} data-library-search className="scroll-mt-[calc(var(--app-header-h)+60px)]">
      <FilterBox
        value={search.typed}
        onChange={search.setTyped}
        inputRef={search.inputRef}
        label={`Search your ${what}`}
        placeholder={`search your ${what}…`}
        clearLabel="Clear the search"
      />
      <FoundSaid words={search.words} found={found} />
    </div>
  );
}

/** Says the number found to a screen reader, when the typing rests: never on each letter. */
function FoundSaid({ words, found }: { words: string; found: number }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSaid(!words ? '' : found ? `${found} found.` : 'Nothing found.'), 800);
    return () => clearTimeout(t);
  }, [words, found]);
  return <p role="status" data-search-said className="sr-only">{said}</p>;
}

/** Nothing matches. The library is NOT empty, and the line says so with the true number. */
export function NothingFound({ search, all }: {
  search: LibrarySearch;
  /** "170 downloads", "all" there is without the words. */
  all: string;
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
      to see all {all}.
    </p>
  );
}
