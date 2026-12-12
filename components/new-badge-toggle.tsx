'use client';

import { useApp } from '@/lib/store';
import { MenuRowFrame, OnOffBox, type MenuLook } from './menu-row';

/**
 * "New count on the tab" — the top-right menu's switch for the number on the
 * New tab, and for the check that fills it when the app opens.
 *
 * Chad, 2026-12-05: "whenever someone opens the app, can we just check to see
 * what's new and then put a notification there? ... that notification bell
 * number also needs a way of turning it off." ON by default. Off does two
 * things, because the check on open exists only to feed the number: the tab
 * shows no count, and `<NewCheckOnOpen>` asks nothing. New still checks when it
 * opens, as it did before the check on open. Device-wide (`storage.newBadgeOff`),
 * like the theme and "Hide likely spam".
 *
 * In BOTH menus, for `<SpamMenuRow>`'s reason: the New tab works signed out, so
 * a control hosted only where an identity exists is out of reach of every
 * visitor without one. It does NOT close the menu: the tab behind it changes,
 * and a visitor wants to see it change.
 *
 * Geometry is `<SpamMenuRow>`'s, so its label starts at the same x.
 */
export function NewBadgeMenuRow({ look = 'dropdown' }: { look?: MenuLook } = {}) {
  const newBadge = useApp((s) => s.newBadge);
  const setNewBadge = useApp((s) => s.setNewBadge);
  if (look === 'account') {
    return (
      <MenuRowFrame
        id="new-badge"
        role="menuitemcheckbox"
        checked={newBadge}
        onClick={() => setNewBadge(!newBadge)}
        data={{ 'data-new-badge-setting': newBadge ? 'on' : 'off' }}
        glyph="●"
        label="New count on the tab"
        value={newBadge ? 'Checks for new episodes and albums when the app opens' : 'No count, and no check until you open Podcasts or For you'}
        trailing={<OnOffBox on={newBadge} />}
      />
    );
  }
  return (
    <button
      role="menuitemcheckbox"
      type="button"
      aria-checked={newBadge}
      onClick={() => setNewBadge(!newBadge)}
      data-new-badge-setting={newBadge ? 'on' : 'off'}
      className="w-full text-left px-3 py-2 rounded hover:bg-bone/5 transition flex items-start gap-2 text-sm"
    >
      <span aria-hidden className="text-bone w-4 shrink-0 text-center leading-5">●</span>
      <span className="flex flex-col min-w-0 flex-1">
        <span>New count on the tab</span>
        <span className="text-[11px] text-muted">
          {newBadge
            ? 'Checks for new episodes and albums when the app opens'
            : 'No count, and no check until you open Podcasts or For you'}
        </span>
      </span>
      <span
        aria-hidden
        className={`shrink-0 self-center text-[11px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded border ${
          newBadge ? 'border-bolt text-bolt' : 'border-bone/40 text-muted'
        }`}
      >
        {newBadge ? 'On' : 'Off'}
      </span>
    </button>
  );
}
