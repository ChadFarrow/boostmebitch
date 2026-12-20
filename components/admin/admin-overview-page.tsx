'use client';

import Link from 'next/link';
import type { AdminOverview } from '@/lib/admin-overview';
import { adminHref, type AdminSection } from '@/lib/admin-sections';

export type OverviewLoad =
  | { s: 'loading' }
  | { s: 'forbidden' }
  | { s: 'error'; why: string }
  | { s: 'ok'; data: AdminOverview };

/**
 * The dashboard's first page: what waits for Chad, the totals, and the switches of THIS
 * site (a name and on or off, never a value). One signed read, made by <AdminShell>
 * when this page first opens; RELOAD asks again. Nothing polls, so the community
 * database can sleep.
 */
export function AdminOverviewPage({ load, sections, onReload }: { load: OverviewLoad; sections: AdminSection[]; onReload: () => void }) {
  if (load.s === 'loading') return <p className="text-sm text-muted" role="status">Loading…</p>;
  if (load.s === 'forbidden') return <p className="text-sm text-bone/80" role="status">This account is not an admin.</p>;
  if (load.s === 'error') {
    return (
      <>
        <p className="text-sm text-bone/80" role="alert">{load.why}</p>
        <button type="button" className="btn-ghost btn-compact mt-4" onClick={onReload}>TRY AGAIN</button>
      </>
    );
  }
  const { counts, switches } = load.data;
  const needs = counts.filter((c) => c.needsYou);
  const waits = needs.filter((c) => c.n === null || c.n > 0);
  const totals = counts.filter((c) => !c.needsYou);
  const labelOf = (id: string) => sections.find((s) => s.id === id)?.label ?? id;

  const row = (c: (typeof counts)[number]) => (
    <li key={`${c.section}-${c.what}`} data-admin-count={c.section} data-n={c.n ?? 'failed'}>
      <Link href={adminHref(c.section)} prefetch={false} className="flex min-h-11 items-baseline gap-3 py-2 hover:bg-bone/5 md:min-h-9">
        <span className={`w-12 shrink-0 text-right font-mono text-base ${c.needsYou && c.n ? 'text-bolt' : ''}`}>{c.n ?? '?'}</span>
        <span className="text-sm">{c.n === null ? `${c.what}: could not read` : c.what}</span>
        <span className="ml-auto text-xs text-muted">{labelOf(c.section)} →</span>
      </Link>
    </li>
  );

  return (
    <div data-testid="admin-overview" className="max-w-2xl">
      <section aria-labelledby="admin-needs">
        <h2 id="admin-needs" className="font-mono text-xs uppercase tracking-[0.14em] text-muted">Needs you</h2>
        {waits.length > 0
          ? <ul className="mt-1 divide-y divide-line border-y border-line">{waits.map(row)}</ul>
          : <p className="mt-2 text-sm text-bone/80">{needs.length ? 'Nothing waits for you.' : 'No counts on this site.'}</p>}
      </section>
      {totals.length > 0 && (
        <section aria-labelledby="admin-totals" className="mt-8">
          <h2 id="admin-totals" className="font-mono text-xs uppercase tracking-[0.14em] text-muted">On this site</h2>
          <ul className="mt-1 divide-y divide-line border-y border-line">{totals.map(row)}</ul>
        </section>
      )}
      <section aria-labelledby="admin-switches" className="mt-8">
        <h2 id="admin-switches" className="font-mono text-xs uppercase tracking-[0.14em] text-muted">Switches</h2>
        <ul className="mt-1 divide-y divide-line border-y border-line">
          {switches.map((s) => (
            <li key={`${s.name}-${s.what}`} className="flex items-baseline gap-3 py-2" data-admin-switch={s.name} data-on={s.on}>
              <span className={`w-12 shrink-0 text-right font-mono text-sm ${s.on ? 'text-bone' : 'text-muted'}`}>{s.on ? 'ON' : 'OFF'}</span>
              <span className="min-w-0">
                <span className="block text-sm">{s.what}</span>
                <span className="block break-all font-mono text-[11px] text-muted">{s.name}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">A switch is changed on the host, not here.</p>
      </section>
      <button type="button" className="btn-ghost btn-compact mt-6" onClick={onReload}>RELOAD</button>
    </div>
  );
}
