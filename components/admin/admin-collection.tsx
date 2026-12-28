'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { FindRows } from '@/components/community/admin-collect';
import { COMMUNITY_PLAYLIST_SOURCES } from '@/lib/curated-playlists';
import { MUSICL_PUBLISHER_URL, loadCollection, loadCurated, type Collection } from '@/lib/playlist-collection';
import { curatedSourceFor } from '@/lib/util';
import type { CollectAdmin } from './use-collect-admin';

/** A heading of the collection, the same for each of its four parts. */
function Part({ id, title, note, children }: { id: string; title: string; note: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`admin-part-${id}`} data-admin-part={id} className="mt-10 border-t border-line pt-5">
      <h2 id={`admin-part-${id}`} className="font-display text-lg">{title}</h2>
      <p className="mt-1 max-w-xl text-sm text-muted">{note}</p>
      {children}
    </section>
  );
}

type Load = { s: 'loading' } | { s: 'error' } | { s: 'ok'; c: Collection };

/** One public list, read once when the section opens. Its rows show always: the list is in a feed or in the code. */
function PublicRows({ read, from }: { read: () => Promise<Collection | null>; from: (url: string | undefined) => string }) {
  const [load, setLoad] = useState<Load>({ s: 'loading' });
  const go = useCallback(() => {
    setLoad({ s: 'loading' });
    void read().then((c) => setLoad(c ? { s: 'ok', c } : { s: 'error' }));
  }, [read]);
  useEffect(go, [go]);
  if (load.s === 'loading') return <p className="mt-3 text-sm text-muted" role="status">Loading…</p>;
  if (load.s === 'error') {
    return (
      <>
        <p className="mt-3 text-sm text-bone/80" role="alert">Could not load this list.</p>
        <button type="button" className="btn-ghost btn-compact mt-3" onClick={go}>TRY AGAIN</button>
      </>
    );
  }
  const { feeds, listed } = load.c;
  return (
    <>
      <p className="mt-3 text-sm text-muted" role="status">
        {feeds.length < listed ? `${feeds.length} of ${listed} playlists. The others did not answer.` : `${listed} ${listed === 1 ? 'playlist' : 'playlists'}.`}
      </p>
      <ul className="mt-2 divide-y divide-line">
        {feeds.map((p) => (
          <li key={p.url ?? p.id} className="py-2" data-public-row={p.url}>
            <p className="break-words text-sm">{p.title}</p>
            <p className="break-all text-xs text-muted">{p.url}</p>
            <p className="text-xs text-muted">{from(p.url)} <span className="text-bone/80">Shown</span></p>
          </li>
        ))}
      </ul>
    </>
  );
}

const readPublisher = () => loadCollection(MUSICL_PUBLISHER_URL);
const fromApp = (url: string | undefined) => {
  const s = curatedSourceFor(url, COMMUNITY_PLAYLIST_SOURCES);
  return s ? `${s.text}.` : 'From another app.';
};
const fromChad = () => 'From your publisher feed.';

/**
 * The rest of the collection under /admin/playlists, below the playlists made here
 * (<AdminPlaylists>, with DELETE and BAN MAKER): Chad, 2026-12-18, "a way for me to manage
 * them". From other apps and Curated by you are shown always: the first is a list in the
 * code, the second is his publisher feed. Found has SHOW and HIDE.
 *
 * The found half is read only while a source is on: with every switch off it would cost
 * one more signature to say that nothing was searched, so it says it with none.
 */
export function AdminCollection({ collect, hasFound, collecting }: { collect: CollectAdmin; hasFound: boolean; collecting: boolean }) {
  return (
    <div data-testid="admin-collection">
      {hasFound && (
        <Part id="found" title="Found" note="Made in other apps, found by the search.">
          {collecting ? <FindRows collect={collect} /> : (
            <p className="mt-3 text-sm text-bone/80" data-testid="admin-collection-off">
              The search is off. Your earlier choices and the allowed sites are in{' '}
              <Link href="/admin/found" prefetch={false} className="inline-flex min-h-[24px] items-center underline underline-offset-2">Found playlists</Link>.
            </p>
          )}
        </Part>
      )}
      <Part id="apps" title="From other apps" note="Picked by hand. The list is in the code, so a change is a change to the code.">
        <PublicRows read={loadCurated} from={fromApp} />
      </Part>
      <Part id="curated" title="Curated by you" note="Your publisher feed. Change the feed and this list follows.">
        <PublicRows read={readPublisher} from={fromChad} />
      </Part>
    </div>
  );
}
