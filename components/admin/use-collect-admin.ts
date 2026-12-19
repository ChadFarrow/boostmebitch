'use client';

import { useCallback, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import type { CheckedSite } from '@/lib/community/collect-list-rules';
import type { CollectFind } from '@/lib/community/collect';
import type { AllowedSite } from '@/lib/community/collect-rules';

const PATH = '/api/community-playlists/collect';

/** What the collect admin route answers, GET and POST alike. */
export interface CollectAnswer {
  finds: CollectFind[];
  sites: AllowedSite[];
  /** The sites whose lists are read, with the last read of each. Empty while that source is off. */
  checked: CheckedSite[];
  /** A source or a read did not answer: the list may be short. */
  degraded: boolean;
  /** A database is set: a choice can be saved. */
  store: boolean;
  /** A source is on. False on beta while every switch is off: no source was asked. */
  collecting: boolean;
}

export type CollectLoad =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; list: CollectAnswer };

/** One choice of Chad's, as the route takes it. */
export type CollectWord =
  | { feedUrl: string; decision: 'yes' | 'no' }
  | { addSite: string; wholeHost?: true }
  | { removeSite: string }
  | { check: true };

function readAnswer(j: unknown): CollectAnswer | null {
  const a = j as Partial<CollectAnswer> | null;
  return a && Array.isArray(a.finds) && Array.isArray(a.sites) && typeof a.store === 'boolean' ? { ...(a as CollectAnswer), checked: Array.isArray(a.checked) ? a.checked : [] } : null;
}

function signError(e: unknown, fallback: string): string {
  return e instanceof SignTimeoutError ? 'The signer did not answer.'
    : e instanceof NoSignerError ? 'No signer is connected.'
    : fallback;
}

const NOT_SAVED = 'Could not save your choice. Nothing changed.';

/**
 * The found playlists and the allowed sites, for the two sections that show them (Found
 * playlists, and the whole collection under Playlists). ONE signed read for both, held
 * by the shell, so the sections never disagree. Each choice is one signed request that
 * saves at once; the answer is the list the server read back, so a choice that did not
 * save is never drawn.
 */
export function useCollectAdmin() {
  const pubkey = useApp((s) => s.identity?.pubkey ?? null);
  const [loaded, setLoaded] = useState<{ pubkey: string; load: CollectLoad } | null>(null);
  /** The row or site a save is out for (its address), or null. */
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const started = useRef<string | null>(null);

  const read = useCallback(async (pk: string) => {
    started.current = pk;
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    setSaveError(null);
    let load: CollectLoad;
    try {
      const r = await signedFetch(PATH, 'GET');
      const list = r.ok ? readAnswer(await r.json()) : null;
      load = r.status === 403 ? { s: 'forbidden' }
        : list ? { s: 'ok', list }
        : { s: 'error', why: 'Could not load the found playlists.' };
    } catch (e) {
      load = { s: 'error', why: signError(e, 'Could not load the found playlists.') };
    }
    setLoaded({ pubkey: pk, load });
  }, []);

  /** The first section that opens starts the read; the second finds it there. */
  const start = useCallback(() => {
    if (pubkey && started.current !== pubkey) void read(pubkey);
  }, [pubkey, read]);
  const reload = useCallback(() => { if (pubkey) void read(pubkey); }, [pubkey, read]);

  /** Saves one choice. True when the server saved it. */
  const save = useCallback(async (key: string, word: CollectWord): Promise<boolean> => {
    if (!pubkey) return false;
    setSaving(key);
    setSaveError(null);
    try {
      const r = await signedFetch(PATH, 'POST', word);
      const body = (await r.json().catch(() => null)) as { error?: unknown } | null;
      const list = r.ok ? readAnswer(body) : null;
      if (list) {
        setLoaded({ pubkey, load: { s: 'ok', list } });
        return true;
      }
      if (r.status === 403) setLoaded({ pubkey, load: { s: 'forbidden' } });
      else if (r.status === 503) setSaveError('No database is set up here, so your choice was not saved.');
      else if ((r.status === 404 || r.status === 400 || r.status === 409) && typeof body?.error === 'string') setSaveError(body.error);
      else setSaveError(NOT_SAVED);
    } catch (e) {
      setSaveError(signError(e, NOT_SAVED));
    } finally {
      setSaving(null);
    }
    return false;
  }, [pubkey]);

  const load: CollectLoad = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'loading' };
  return { load, saving, saveError, start, reload, save };
}

export type CollectAdmin = ReturnType<typeof useCollectAdmin>;
