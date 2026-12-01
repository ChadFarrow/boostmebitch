'use client';

import { useState } from 'react';
import { useApp } from '@/lib/store';
import { NoSignerError, SignTimeoutError, signedFetch } from '@/lib/community/client';
import type { DemuCheckGroup } from '@/lib/demu-admin';

const PATH = '/api/demu/admin';

type Load =
  | { s: 'idle' }
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; groups: DemuCheckGroup[] };

/**
 * /admin, second section: the albums on /demu whose generator text has no line
 * in lib/demu-generators.ts yet, grouped by that text, so Chad can choose the
 * lines to add (Chad, 2026-12-01). The public /demu page does not change.
 *
 * The read is a SECOND signed request, so it waits for a press (SHOW): opening
 * the page never asks the signer twice. Signed out, the section draws nothing:
 * the playlists section above already offers SIGN IN. No text input.
 */
export function AdminDemuGenerators() {
  const identity = useApp((s) => s.identity);
  const pubkey = identity?.pubkey ?? null;
  // The list belongs to ONE account: another pubkey starts again at SHOW.
  const [loaded, setLoaded] = useState<{ pubkey: string; load: Load } | null>(null);
  if (!pubkey) return null;
  const load: Load = loaded && loaded.pubkey === pubkey ? loaded.load : { s: 'idle' };

  async function show(pk: string) {
    setLoaded({ pubkey: pk, load: { s: 'loading' } });
    let next: Load;
    try {
      const r = await signedFetch(PATH, 'GET');
      if (r.status === 403) next = { s: 'forbidden' };
      else if (!r.ok) next = { s: 'error', why: 'Could not load the DeMu generators.' };
      else {
        const j = (await r.json()) as { answered?: unknown; groups?: unknown };
        next = j.answered === true && Array.isArray(j.groups)
          ? { s: 'ok', groups: j.groups as DemuCheckGroup[] }
          : { s: 'error', why: 'The DeMu list is not loaded yet.' };
      }
    } catch (e) {
      next = {
        s: 'error',
        why: e instanceof SignTimeoutError ? 'The signer did not answer.'
          : e instanceof NoSignerError ? 'No signer is connected.'
          : 'Could not load the DeMu generators.',
      };
    }
    setLoaded({ pubkey: pk, load: next });
  }

  const albumCount = load.s === 'ok' ? load.groups.reduce((n, g) => n + g.albums.length, 0) : 0;

  return (
    <section className="mt-12" aria-labelledby="admin-demu-head" data-testid="admin-demu">
      <h2 id="admin-demu-head" className="font-display text-xl">DeMu generators</h2>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-bone/80">
        The albums on /demu whose generator text has no line in <code className="break-words">lib/demu-generators.ts</code> yet,
        grouped by that text, most albums first. A line there marks a text as a tool or a platform.
      </p>

      {load.s === 'idle' && (
        <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>SHOW</button>
      )}
      {load.s === 'loading' && <p className="mt-3 text-sm text-muted" role="status">Loading…</p>}
      {load.s === 'forbidden' && <p className="mt-3 text-sm text-bone/80" role="status">This account is not an admin.</p>}
      {load.s === 'error' && (
        <>
          <p className="mt-3 text-sm text-bone/80" role="alert">{load.why}</p>
          <button type="button" className="btn-ghost btn-compact mt-4" onClick={() => void show(pubkey)}>TRY AGAIN</button>
        </>
      )}
      {load.s === 'ok' && (load.groups.length === 0 ? (
        <p className="mt-3 text-sm text-bone/80" role="status">Every album on /demu has a generator line.</p>
      ) : (
        <>
          <p className="mt-3 text-sm text-muted" role="status" data-testid="admin-demu-count">
            {albumCount} {albumCount === 1 ? 'album' : 'albums'}, {load.groups.length} {load.groups.length === 1 ? 'text' : 'texts'}.
          </p>
          <ul className="mt-3 flex flex-col gap-1">
            {load.groups.map((g) => (
              <li key={g.generator} data-testid="admin-demu-group">
                <details>
                  <summary className="min-h-[24px] cursor-pointer py-1.5 text-sm hover:text-bone">
                    <code className="break-words">{g.generator || '(blank generator)'}</code>
                    <span className="text-muted"> — {g.albums.length}</span>
                  </summary>
                  <ul className="mb-2 mt-1 flex flex-col gap-1 pl-4 text-sm">
                    {g.albums.map((a) => (
                      <li key={a.id} className="break-words">
                        <a
                          href={`https://podcastindex.org/podcast/${a.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-block py-0.5 underline decoration-muted underline-offset-2 hover:text-bone"
                        >
                          {a.title || `Feed ${a.id}`}
                        </a>
                        {a.author && <span className="text-muted"> · {a.author}</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </>
      ))}
    </section>
  );
}
