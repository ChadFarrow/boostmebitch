'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import type { DemuAdminList, DemuHideKind } from '@/lib/demu-admin';
import { SearchClear, SEARCH_CLEAR_PAD } from '@/components/search-clear';

/**
 * The two red X lists of /admin. Both save into the SAME X's (`demu_hides`), and
 * both pages apply every one, so an X on either tab hides the album on /demu AND
 * on /music (Chad, 2026-12-08: "Use the same spam list from the DeMu tab", then
 * "a New music list in /admin, so you can red X spam there too"). Only the list
 * the X is picked from differs.
 */
export type HidesList = 'demu' | 'new-music';

const LISTS: Record<HidesList, {
  path: string; name: string; page: string; testid: string; intro: string; removed: string;
}> = {
  demu: {
    path: '/api/demu/admin',
    name: 'DeMu',
    page: '/demu',
    testid: 'admin-demu',
    intro: 'Every generator tag on the /demu albums, most albums first.',
    removed: 'Always removed from /demu by code, so not listed here: Fountain, Wavlake, Podhome and Epoch Radio feeds, feeds with no value block, and older copies of an album.',
  },
  'new-music': {
    path: '/api/new-music/admin',
    name: 'New music',
    page: '/music',
    testid: 'admin-newmusic',
    intro: 'The albums of /music (New music, the 1,000 newest from every host), by generator tag, most albums first.',
    removed: 'Always removed from /music by code, so not listed here: feeds with no value block, dead feeds, and older copies of an album. A hosting platform (Wavlake, Fountain) has no tag box: X its albums one by one.',
  },
};

/** Where a tag X (and the code list) hides an album: both pages, whichever tab it was made on. */
const BOTH = '/demu and /music';
/**
 * Where an ALBUM X hides it: both pages, and Music › Top when the album is on it (the
 * Top tab saves into the same album X's). A tag X never reaches Top: a count has no
 * generator text.
 */
export const ALBUM_WHERE = '/demu, /music and Music › Top';

/** What `/api/demu/admin` and `/api/new-music/admin` answer, GET and POST alike. */
interface Answer extends DemuAdminList {
  code: { albums: { title: string; reason: string }[]; authors: string[] };
  /** A database is set: an X can be saved. */
  store: boolean;
}

type Load =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; list: Answer };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function readAnswer(j: unknown): Answer | null {
  const a = j as Partial<Answer> & { answered?: unknown } | null;
  if (!a || a.answered !== true || !Array.isArray(a.groups) || !Array.isArray(a.orphans) || !a.code) return null;
  return a as Answer;
}

export function signError(e: unknown, fallback: string): string {
  return e instanceof SignTimeoutError ? 'The signer did not answer.'
    : e instanceof NoSignerError ? 'No signer is connected.'
    : fallback;
}

/**
 * The red X box. `checked` = hidden from `where` (the DeMu lists: /demu, /music and
 * Music › Top). A box only draws an X the server saved.
 */
export function XBox({ checked, label, disabled, busy, locked, onToggle, where = BOTH }: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  busy?: boolean;
  locked?: boolean;
  onToggle?: () => void;
  where?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      // The name stays the same in both states (aria-checked carries the state);
      // the hover text says the state and what a click does.
      title={locked ? 'Always hidden (code)' : checked ? `Hidden from ${where}. Click to show it.` : `Shown. Click to hide it from ${where}.`}
      disabled={disabled || locked}
      onClick={onToggle}
      data-testid="demu-x"
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border-2 bg-ink ${
        checked ? 'border-stop' : 'border-muted'
      } ${locked ? 'cursor-not-allowed opacity-60' : 'disabled:opacity-50'} ${busy ? 'animate-pulse' : ''}`}
    >
      {checked && (
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className="text-stop">
          <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      )}
    </button>
  );
}

/**
 * /admin's DeMu and New music tabs: every generator tag on that list's albums, grouped, each
 * album under its tag, with Chad's red X's (Chad, 2026-12-01: "list all the
 * generators that you find and then I click a box, puts a red X in the box to
 * hide"). Default is SHOW: nothing X'd leaves /demu. A tag X hides every album in
 * its group; an album X hides one album. Each click is one signed request that
 * saves at once, and the page then draws the list the server read back, so an X
 * that did not save is never drawn. The logic is in lib/demu-admin.ts.
 *
 * The other tab's list redraws at its next load or save, not at once: an X made
 * here can stand unticked there until LOAD AGAIN (a second click saves it again,
 * which changes nothing).
 *
 * Each is a section of /admin (components/admin/admin-shell.tsx), which mounts it at
 * the tab's first opening, for a signed-in account only (Chad, 2026-12-01: "If
 * we're doing tabs, then just have it auto load"). So the list loads at once:
 * one signature per visit, and none on a return to the tab, because the tab
 * keeps it mounted.
 */
export function AdminHidesList({ list: which }: { list: HidesList }) {
  const L = LISTS[which];
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  // The list belongs to ONE account: another pubkey loads again.
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  // The one X being saved (`kind:key`); every box waits while it is out.
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The account whose first read went out. A ref, so the dev build's second
  // effect run (React StrictMode) does not sign a second time.
  const started = useRef<string | null>(null);

  const show = useCallback(async (pk: string) => {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setSaveError(null);
    let next: Load;
    try {
      const r = await signedFetch(L.path, 'GET');
      if (r.status === 403) next = { s: 'forbidden' };
      else if (!r.ok) next = { s: 'error', why: `Could not load the ${L.name} list.` };
      else {
        const list = readAnswer(await r.json());
        next = list ? { s: 'ok', list } : { s: 'error', why: `The ${L.name} list is not loaded yet.` };
      }
    } catch (e) {
      next = { s: 'error', why: signError(e, `Could not load the ${L.name} list.`) };
    }
    setLoaded({ pubkey: pk, load: next });
  }, [L]);

  useEffect(() => {
    if (!pubkey || started.current === pubkey) return;
    started.current = pubkey;
    void show(pubkey);
  }, [pubkey, show]);

  if (!pubkey) return null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };

  async function toggle(pk: string, kind: DemuHideKind, key: string, hidden: boolean) {
    setSaving(`${kind}:${key}`);
    setSaveError(null);
    try {
      const r = await signedFetch(L.path, 'POST', { kind, key, hidden });
      const j: unknown = r.ok ? await r.json() : null;
      const list = readAnswer(j);
      if (list) setLoaded({ pubkey: pk, load: { s: 'ok', list } });
      else if (r.status === 403) setLoaded({ pubkey: pk, load: { s: 'forbidden' } });
      else if (r.status === 404) setSaveError(`That is not on the ${L.name} list now. Press LOAD AGAIN.`);
      else if (r.status === 503) setSaveError('No database is set up here, so the X was not saved.');
      // The server says whether it saved: an X goes on only after the roster answers.
      else if (r.ok) {
        setSaveError((j as { saved?: unknown } | null)?.saved === true
          ? `Saved, but the ${L.name} list is not loaded yet. Press LOAD AGAIN.`
          : `The ${L.name} list is not loaded yet, so the X was not saved. Press LOAD AGAIN.`);
      }
      else setSaveError('Could not save the X. Nothing changed.');
    } catch (e) {
      setSaveError(signError(e, 'Could not save the X. Nothing changed.'));
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby={`${L.testid}-head`} data-testid={L.testid}>
      {/* The tab names the section; the heading stays for a screen reader's list of headings. */}
      <h2 id={`${L.testid}-head`} className="sr-only">{L.name} list</h2>
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        {L.intro} A red X hides from {BOTH}, whichever tab it is made on (one spam list):
        on a tag, every album with that tag, new versions too; on an album, that album, and
        from Music › Top too. A box with no X shows. Each click saves at once, and your
        signer asks each time. The pages follow within about ten minutes.
      </p>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">{L.removed}</p>

      {load.s === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading…</p>}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (
        <DemuList
          page={L.page}
          testid={L.testid}
          list={load.list}
          saving={saving}
          saveError={saveError}
          onToggle={(kind, key, hidden) => void toggle(pubkey, kind, key, hidden)}
          onReload={() => void show(pubkey)}
        />
      )}
    </section>
  );
}

function DemuList({ page, testid, list, saving, saveError, onToggle, onReload }: {
  page: string;
  testid: string;
  list: Answer;
  saving: string | null;
  saveError: string | null;
  onToggle: (kind: DemuHideKind, key: string, hidden: boolean) => void;
  onReload: () => void;
}) {
  const busy = (kind: DemuHideKind, key: string) => saving === `${kind}:${key}`;
  const off = saving !== null || !list.store;
  // A filter over this page's own list, in the browser: nothing typed here is
  // sent anywhere. The New music list holds 1,000 albums, 808 of them in one
  // group, so a spam album seen on /music is found by its title, not by scrolling.
  const [q, setQ] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const needle = q.trim().toLowerCase();
  const groups = useMemo(() => {
    if (!needle) return list.groups;
    const hit = (t: string | undefined) => !!t && t.toLowerCase().includes(needle);
    return list.groups
      .map((g) => (hit(g.label) ? g : { ...g, albums: g.albums.filter((a) => hit(a.title) || hit(a.author)) }))
      .filter((g) => g.albums.length > 0);
  }, [list.groups, needle]);
  const matches = groups.reduce((n, g) => n + g.albums.length, 0);
  return (
    <>
      <p className="mt-3 text-sm text-muted" role="status" data-testid={`${testid}-count`}>
        {plural(list.shown + list.hidden, 'album', 'albums')}: {list.shown} on {page}, {list.hidden} hidden by an X.
        {' '}{plural(list.groups.length, 'tag', 'tags')}.
      </p>
      {/* Not a <label> round the box, and not type="search": `<SearchClear>`
          is the one ×, and a label may hold only the control it names. */}
      <div className="relative mt-3 max-w-xl">
        <input
          ref={filterRef}
          type="text"
          enterKeyHint="search"
          className={`input w-full ${SEARCH_CLEAR_PAD}`}
          placeholder="filter by album, artist or tag"
          aria-label="Filter by album, artist or tag"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          data-testid={`${testid}-filter`}
        />
        <SearchClear value={q} onClear={() => setQ('')} inputRef={filterRef} label="Clear the filter" />
      </div>
      {needle && (
        <p className="mt-2 text-sm text-muted" role="status" data-testid={`${testid}-matches`}>
          {matches === 0 ? 'No album matches.' : `${plural(matches, 'album matches', 'albums match')}, opened below.`}
        </p>
      )}
      {!list.store && (
        <p className="mt-2 text-sm text-bone/80" role="status">No database is set up here, so an X cannot be saved.</p>
      )}
      {saveError && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-sm text-bone/80" role="alert">{saveError}</p>
          <button type="button" className="btn-ghost btn-compact" onClick={onReload}>LOAD AGAIN</button>
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-1">
        {groups.map((g) => {
          // The tag box names the WHOLE group, also while the filter shows part of it.
          const n = list.groups.find((x) => x.key === g.key)?.albums.length ?? g.albums.length;
          const name = g.label || '(no generator tag)';
          return (
            <li key={g.key || '(blank)'} className="flex items-start gap-2" data-testid={`${testid}-group`}>
              {/* A platform group has no tag box, unless an X stands on it: an X can always come off. */}
              {g.key && (!g.platform || g.hidden) ? (
                <XBox
                  checked={g.hidden}
                  label={`Hidden from ${BOTH}: the ${plural(n, 'album', 'albums')} with the tag ${name}`}
                  busy={busy('tag', g.key)}
                  disabled={off}
                  onToggle={() => onToggle('tag', g.key, !g.hidden)}
                />
              ) : (
                <span
                  className="h-7 w-7 shrink-0"
                  aria-hidden="true"
                  title={g.platform ? 'A hosting platform, not spam: X its albums one by one' : 'No tag: no box'}
                />
              )}
              {/* Open while the filter shows matches, so a match is on screen. */}
              <details className="min-w-0 flex-1" open={needle ? true : undefined}>
                <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
                  <code className="break-words">{name}</code>
                  <span className="text-muted">
                    {' '}— {needle && g.albums.length < n ? `${g.albums.length} of ${n} albums` : plural(n, 'album', 'albums')}
                    {g.platform ? ', a hosting platform: album X\'s only' : null}
                    {g.hidden ? <span className="text-stop">, hidden</span> : null}
                  </span>
                </summary>
                {g.texts.length > 1 && (
                  <p className="mt-1 break-words text-xs text-muted">
                    Texts: {g.texts.map((t) => `${t.text || '(none)'} (${t.count})`).join('; ')}
                  </p>
                )}
                <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
                  {g.albums.map((a) => (
                    <li key={a.id} className="flex items-start gap-2">
                      <XBox
                        checked={a.hidden}
                        where={ALBUM_WHERE}
                        label={`Hidden from ${ALBUM_WHERE}: the album ${a.title || `Feed ${a.id}`}`}
                        busy={busy('album', a.key)}
                        disabled={off}
                        onToggle={() => onToggle('album', a.key, !a.hidden)}
                      />
                      <span className="min-w-0 break-words">
                        <a
                          href={`https://podcastindex.org/podcast/${a.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[24px] min-w-[24px] items-center underline decoration-muted underline-offset-2 hover:text-bone"
                        >
                          {a.title || `Feed ${a.id}`}
                        </a>
                        {a.author && <span className="text-muted"> · {a.author}</span>}
                        {g.texts.length > 1 && a.text && <span className="text-muted"> · {a.text}</span>}
                        {!a.hidden && g.hidden && <span className="text-muted"> · hidden by its tag</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
        {!needle && list.orphans.length > 0 && (
          <li className="flex items-start gap-2" data-testid={`${testid}-orphans`}>
            <span className="h-7 w-7 shrink-0" aria-hidden="true" />
            <details className="min-w-0 flex-1">
              <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
                Saved X&apos;s not on this list
                <span className="text-muted"> — {list.orphans.length}</span>
              </summary>
              <p className="mt-1 text-xs text-muted">
                Made on another tab (Top&apos;s X&apos;s on shows too), or for an album that left this list.
                Each still hides its album wherever it shows.
              </p>
              <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
                {list.orphans.map((o) => (
                  <li key={`${o.kind}:${o.key}`} className="flex items-start gap-2">
                    <XBox
                      checked
                      where={o.kind === 'album' ? ALBUM_WHERE : BOTH}
                      label={`Hidden from ${o.kind === 'album' ? ALBUM_WHERE : BOTH}: the ${o.kind} ${o.label || o.key} (not on this list)`}
                      busy={busy(o.kind, o.key)}
                      disabled={off}
                      onToggle={() => onToggle(o.kind, o.key, false)}
                    />
                    <span className="min-w-0 break-words py-0.5">
                      {o.label || o.key}<span className="text-muted"> · {o.kind}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        )}
        {!needle && <li className="flex items-start gap-2" data-testid={`${testid}-code`}>
          <span className="h-7 w-7 shrink-0" aria-hidden="true" />
          <details className="min-w-0 flex-1">
            <summary className="min-h-[28px] cursor-pointer py-1 text-sm hover:text-bone">
              Hidden by code (<code>lib/demu-hide-list.ts</code>)
              <span className="text-muted"> — {plural(list.code.albums.length + list.code.authors.length, 'line', 'lines')}</span>
            </summary>
            <ul className="mb-2 mt-1 flex flex-col gap-1 text-sm">
              {list.code.albums.map((c, i) => (
                <li key={`a:${i}`} className="flex items-start gap-2">
                  <XBox checked locked label={`Hidden from ${BOTH} by code: the album ${c.title}`} />
                  <span className="min-w-0 break-words py-0.5">
                    {c.title}<span className="text-muted"> · {c.reason} · always hidden (code)</span>
                  </span>
                </li>
              ))}
              {list.code.authors.map((name) => (
                <li key={`p:${name}`} className="flex items-start gap-2">
                  <XBox checked locked label={`Hidden from ${BOTH} by code: every album by ${name}`} />
                  <span className="min-w-0 break-words py-0.5">
                    Every album by {name}<span className="text-muted"> · always hidden (code)</span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </li>}
      </ul>
    </>
  );
}
