'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { signedFetch } from '@/lib/community/client';
import { ALBUM_WHERE, XBox, signError } from '@/components/admin-demu-generators';

/**
 * /admin's Top tab: Chad's red X's on Podcasts › Top and Music › Top (Q40, 2026-12-08:
 * "the red-X hide list (like DeMu /admin) comes in a later PR"). Every row Top shows
 * now and every one an X hides, with how many people favorite it (a total, never who).
 *
 * ONE spam list with the DeMu and New music tabs: an X here is an album X of
 * `demu_hides` (lib/most-favorited-admin.ts), so an album X'd here also leaves /demu
 * and /music, and one X'd there is drawn here too. A show X'd here lets the next show
 * up, because Podcasts › Top is cut after the X's (`mostFavoritedListed`).
 *
 * The same pattern as `<AdminHidesList>`: it loads when its tab first opens (one
 * signature per visit), each click is one signed request that saves at once, and the
 * page draws the list the server read back, so an X that did not save is never drawn.
 */

interface Row {
  key: string;
  hidden: boolean;
  /** Top lists it now. */
  listed: boolean;
  id: number;
  title: string;
  author?: string;
  count: number;
}

interface Answer {
  countedAt: number;
  podcasts: Row[];
  music: Row[];
  shown: { podcasts: number; music: number };
  hidden: { podcasts: number; music: number };
  /** A database is set: an X can be saved. */
  store: boolean;
}

type Load =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; list: Answer };

const PATH = '/api/most-favorited/admin';
const TOP = 'Top';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function readAnswer(j: unknown): Answer | null {
  const a = j as Partial<Answer> & { answered?: unknown } | null;
  if (!a || a.answered !== true || !Array.isArray(a.podcasts) || !Array.isArray(a.music) || !a.shown || !a.hidden) return null;
  return a as Answer;
}

export function AdminTopHides() {
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  // The list belongs to ONE account: another pubkey loads again.
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  // The one X being saved (its key); every box waits while it is out.
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // A ref, so the dev build's second effect run (StrictMode) does not sign twice.
  const started = useRef<string | null>(null);

  const show = useCallback(async (pk: string) => {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setSaveError(null);
    let next: Load;
    try {
      const r = await signedFetch(PATH, 'GET');
      if (r.status === 403) next = { s: 'forbidden' };
      else if (!r.ok) next = { s: 'error', why: 'Could not load the Top list.' };
      else {
        const list = readAnswer(await r.json());
        next = list ? { s: 'ok', list } : { s: 'error', why: 'Top is not counted yet.' };
      }
    } catch (e) {
      next = { s: 'error', why: signError(e, 'Could not load the Top list.') };
    }
    setLoaded({ pubkey: pk, load: next });
  }, []);

  useEffect(() => {
    if (!pubkey || started.current === pubkey) return;
    started.current = pubkey;
    void show(pubkey);
  }, [pubkey, show]);

  if (!pubkey) return null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };

  async function toggle(pk: string, key: string, hidden: boolean) {
    setSaving(key);
    setSaveError(null);
    try {
      const r = await signedFetch(PATH, 'POST', { key, hidden });
      const j: unknown = r.ok ? await r.json() : null;
      const list = readAnswer(j);
      if (list) setLoaded({ pubkey: pk, load: { s: 'ok', list } });
      else if (r.status === 403) setLoaded({ pubkey: pk, load: { s: 'forbidden' } });
      else if (r.status === 404) setSaveError('That is not on the Top list now. Press LOAD AGAIN.');
      else if (r.status === 503) setSaveError('No database is set up here, so the X was not saved.');
      else if (r.ok) {
        setSaveError((j as { saved?: unknown } | null)?.saved === true
          ? 'Saved, but Top is not counted yet. Press LOAD AGAIN.'
          : 'Top is not counted yet, so the X was not saved. Press LOAD AGAIN.');
      }
      else setSaveError('Could not save the X. Nothing changed.');
    } catch (e) {
      setSaveError(signError(e, 'Could not save the X. Nothing changed.'));
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby="admin-top-head" data-testid="admin-top">
      <h2 id="admin-top-head" className="sr-only">Top list</h2>
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        The shows of Podcasts › Top and the albums of Music › Top, most people first. A red X
        hides one from Top. An album X is the DeMu list&apos;s X, so it also hides the album
        from /demu and /music, and an album X&apos;d on those tabs shows here. A box with no X
        shows. Each click saves at once, and your signer asks each time. Top follows within
        about ten minutes.
      </p>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
        Podcasts › Top lists 10 shows or fewer, so a show you hide lets the next one up.
        A show below that cut, or in a tie that is too big to list, says &quot;not on
        Top&quot;: X it, and the shows under it can move up. An X stays when its show or album drops below 2 people; it then waits under
        &quot;Saved X&apos;s not on this list&quot; on the DeMu and New music tabs, where it
        can come off.
      </p>

      {load.s === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading…</p>}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (
        <TopLists
          list={load.list}
          saving={saving}
          saveError={saveError}
          onToggle={(key, hidden) => void toggle(pubkey, key, hidden)}
          onReload={() => void show(pubkey)}
        />
      )}
    </section>
  );
}

function TopLists({ list, saving, saveError, onToggle, onReload }: {
  list: Answer;
  saving: string | null;
  saveError: string | null;
  onToggle: (key: string, hidden: boolean) => void;
  onReload: () => void;
}) {
  const off = saving !== null || !list.store;
  const counted = new Date(list.countedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <>
      <p className="mt-3 text-sm text-muted" role="status" data-testid="admin-top-count">
        Counted {counted}. Podcasts: {list.shown.podcasts} on Top, {list.hidden.podcasts} hidden by an X.
        {' '}Music: {list.shown.music} on Top, {list.hidden.music} hidden by an X.
      </p>
      {!list.store && (
        <p className="mt-2 text-sm text-bone/80" role="status">No database is set up here, so an X cannot be saved.</p>
      )}
      {saveError && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-sm text-bone/80" role="alert">{saveError}</p>
          <button type="button" className="btn-ghost btn-compact" onClick={onReload}>LOAD AGAIN</button>
        </div>
      )}
      <TopList
        title="Podcasts › Top"
        testid="admin-top-podcasts"
        rows={list.podcasts}
        what="show"
        where={TOP}
        empty="No show has 2 or more people."
        saving={saving}
        off={off}
        onToggle={onToggle}
      />
      <TopList
        title="Music › Top"
        testid="admin-top-music"
        rows={list.music}
        what="album"
        where={ALBUM_WHERE}
        empty="No album has 2 or more people."
        saving={saving}
        off={off}
        onToggle={onToggle}
      />
    </>
  );
}

function TopList({ title, testid, rows, what, where, empty, saving, off, onToggle }: {
  title: string;
  testid: string;
  rows: Row[];
  what: 'show' | 'album';
  where: string;
  empty: string;
  saving: string | null;
  off: boolean;
  onToggle: (key: string, hidden: boolean) => void;
}) {
  return (
    <>
      <h3 className="mt-5 text-sm font-semibold text-bone">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid={testid}>
          {rows.map((r) => (
            <li key={r.key} className="flex items-start gap-2" data-testid="admin-top-row">
              <XBox
                checked={r.hidden}
                where={where}
                label={`Hidden from ${where}: the ${what} ${r.title || `Feed ${r.id}`}`}
                busy={saving === r.key}
                disabled={off}
                onToggle={() => onToggle(r.key, !r.hidden)}
              />
              <span className="min-w-0 break-words">
                <a
                  href={`https://podcastindex.org/podcast/${r.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[24px] min-w-[24px] items-center underline decoration-muted underline-offset-2 hover:text-bone"
                >
                  {r.title || `Feed ${r.id}`}
                </a>
                <span className="text-muted">
                  {r.author ? ` · ${r.author}` : ''} · {plural(r.count, 'person', 'people')}{r.hidden ? ' · hidden' : r.listed ? '' : ' · not on Top'}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
