'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import type { CollectFind } from '@/lib/community/collect';

const PATH = '/api/community-playlists/collect';

/** What the collect admin route answers, GET and POST alike. */
interface Answer {
  finds: CollectFind[];
  /** A source or a read did not answer: the list may be short. */
  degraded: boolean;
  /** A database is set: a word can be saved. */
  store: boolean;
  /** A source is on. False on beta while every switch is off: no source was asked. */
  collecting: boolean;
}

type Load =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; list: Answer };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function readAnswer(j: unknown): Answer | null {
  const a = j as Partial<Answer> | null;
  return a && Array.isArray(a.finds) && typeof a.store === 'boolean' ? (a as Answer) : null;
}

function signError(e: unknown, fallback: string): string {
  return e instanceof SignTimeoutError ? 'The signer did not answer.'
    : e instanceof NoSignerError ? 'No signer is connected.'
    : fallback;
}

const SOURCE_NAME: Record<CollectFind['source'], string> = {
  list: 'an app list',
  pointer: 'a Nostr pointer',
  podping: 'a podping',
};

const STATE_TEXT: Partial<Record<CollectFind['state'], string>> = {
  show: 'Shown',
  pending: 'Waits for you',
  contested: 'Another feed claims its GUID: SHOW picks this one',
  declined: 'Hidden by you',
};

/** "3 playlists found: 1 shown, 1 waiting for you, 1 hidden." Rows no source names now are counted apart. */
function countLine(finds: readonly CollectFind[]): string {
  const live = finds.filter((f) => !f.orphan);
  const n = (p: (f: CollectFind) => boolean) => live.filter(p).length;
  const orphans = finds.length - live.length;
  return `${plural(live.length, 'playlist', 'playlists')} found: ${n((f) => f.state === 'show')} shown, `
    + `${n((f) => NEEDS_YOU.has(f.state))} waiting for you, ${n((f) => f.state === 'declined')} hidden.`
    + (orphans ? ` ${plural(orphans, 'hidden feed', 'hidden feeds')} no source names now.` : '');
}

const stateText = (f: CollectFind) => (f.orphan ? 'No source names it now. Hidden by you' : STATE_TEXT[f.state]);
const NEEDS_YOU: ReadonlySet<CollectFind['state']> = new Set(['pending', 'contested']);

/**
 * /admin, Found tab: the playlists that the collector found (lib/community/collect.ts),
 * with Chad's word on each. A podping find shows only after SHOW; HIDE takes a find of
 * any source off. Each click is one signed request that saves at once, and the tab then
 * draws the list the server read back, so a word that did not save is never drawn.
 * Mounted at the tab's first opening, for a signed-in account only, as the DeMu tab.
 */
export function AdminCollect() {
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const started = useRef<string | null>(null);

  const show = useCallback(async (pk: string) => {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setSaveError(null);
    let next: Load;
    try {
      const r = await signedFetch(PATH, 'GET');
      const list = r.ok ? readAnswer(await r.json()) : null;
      next = r.status === 403 ? { s: 'forbidden' }
        : list ? { s: 'ok', list }
        : { s: 'error', why: 'Could not load the found playlists.' };
    } catch (e) {
      next = { s: 'error', why: signError(e, 'Could not load the found playlists.') };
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

  async function word(pk: string, feedUrl: string, decision: 'yes' | 'no') {
    setSaving(feedUrl);
    setSaveError(null);
    try {
      const r = await signedFetch(PATH, 'POST', { feedUrl, decision });
      const list = r.ok ? readAnswer(await r.json()) : null;
      if (list) setLoaded({ pubkey: pk, load: { s: 'ok', list } });
      else if (r.status === 403) setLoaded({ pubkey: pk, load: { s: 'forbidden' } });
      else if (r.status === 404) setSaveError('That feed is not on the found list now. Press LOAD AGAIN.');
      else if (r.status === 503) setSaveError('No database is set up here, so your choice was not saved.');
      else setSaveError('Could not save your choice. Nothing changed.');
    } catch (e) {
      setSaveError(signError(e, 'Could not save your choice. Nothing changed.'));
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby="admin-collect-head" data-testid="admin-collect">
      <h2 id="admin-collect-head" className="sr-only">Found playlists</h2>
      <p className="max-w-xl text-sm leading-relaxed text-bone/80">
        Playlists that other apps make, found in app lists, Nostr pointers and podpings. A
        podping find shows only after you press SHOW, and so does a feed whose GUID another
        feed also claims. HIDE takes any find off. Each click saves at once, and your signer
        asks each time.
      </p>

      {load.s === 'loading' && (
        <p className="mt-3 text-sm text-muted" role="status">Loading… The first look reads every source and can take up to a minute.</p>
      )}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (
        <>
          {!load.list.collecting && (
            <p className="mt-3 text-sm text-bone/80" role="status" data-testid="admin-collect-off">
              The search for other apps&apos; playlists is off, so there is nothing new to approve.
            </p>
          )}
          {(load.list.collecting || load.list.finds.length > 0) && (
            <p className="mt-3 text-sm text-muted" role="status" data-testid="admin-collect-count">
              {countLine(load.list.finds)}
            </p>
          )}
          {load.list.degraded && (
            <p className="mt-2 text-sm text-bone/80" role="status">A source did not answer, so this list may be short.</p>
          )}
          {!load.list.store && (
            <p className="mt-2 text-sm text-bone/80" role="status">No database is set up here, so a choice cannot be saved.</p>
          )}
          {saving !== null && (
            <p className="mt-2 text-sm text-muted" role="status" data-testid="admin-collect-saving">Saving… Your signer may ask first.</p>
          )}
          {saveError && (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <p className="text-sm text-bone/80" role="alert">{saveError}</p>
              <button type="button" className="btn-ghost btn-compact" onClick={() => void show(pubkey)}>LOAD AGAIN</button>
            </div>
          )}
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {load.list.finds.map((f) => {
              const off = saving !== null || !load.list.store;
              const name = f.title || f.feedUrl;
              return (
                <li key={f.feedUrl} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2" data-collect-row={f.feedUrl} data-state={f.state}>
                  <div className="min-w-0 flex-1 basis-60">
                    {/* A find with no title (most podping finds) shows its URL once. */}
                    {f.title ? (
                      <>
                        <p className="break-words text-sm">{f.title}</p>
                        <p className="break-all text-xs text-muted">{f.feedUrl}</p>
                      </>
                    ) : (
                      <p className="break-all text-sm">{f.feedUrl}</p>
                    )}
                    <p className="text-xs text-muted">
                      From {SOURCE_NAME[f.source]}{f.source === 'podping' || f.orphan ? '' : ` (${f.sourceApp})`}, found {f.foundAt.slice(0, 10)}.{' '}
                      <span className={NEEDS_YOU.has(f.state) ? 'text-bolt' : f.state === 'declined' ? 'text-stop' : 'text-bone/80'}>
                        {stateText(f)}
                      </span>
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {f.state !== 'show' && (
                      <button type="button" className="btn-ghost btn-compact" disabled={off} aria-busy={saving === f.feedUrl || undefined}
                        aria-label={`Show ${name}`} data-collect-show onClick={() => void word(pubkey, f.feedUrl, 'yes')}>SHOW</button>
                    )}
                    {f.state !== 'declined' && (
                      <button type="button" className="btn-ghost btn-compact" disabled={off} aria-busy={saving === f.feedUrl || undefined}
                        aria-label={`Hide ${name}`} data-collect-hide onClick={() => void word(pubkey, f.feedUrl, 'no')}>HIDE</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {load.list.collecting && !load.list.finds.length && <p className="mt-3 text-sm text-muted">Nothing found yet.</p>}
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)} disabled={saving !== null}>LOAD AGAIN</button>
        </>
      )}
    </section>
  );
}
