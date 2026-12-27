'use client';

import { useApp } from '@/lib/store';
import { MenuRowFrame, OnOffBox } from './menu-row';

/**
 * "New count on the tabs" — the switch, on Settings › General, for the number on
 * the Music and Podcasts tabs, and for the check that fills it when the app opens.
 *
 * Chad, 2026-12-05: "whenever someone opens the app, can we just check to see
 * what's new and then put a notification there? ... that notification bell
 * number also needs a way of turning it off." ON by default. Off does two
 * things, because the check on open exists only to feed the number: the tab
 * shows no count, and `<NewCheckOnOpen>` asks nothing. New still checks when it
 * opens, as it did before the check on open. Device-wide (`storage.newBadgeOff`),
 * like the theme and "Hide likely spam".
 *
 * On the settings page, which works signed out, as the tabs do.
 */
export function NewBadgeRow() {
  const newBadge = useApp((s) => s.newBadge);
  const setNewBadge = useApp((s) => s.setNewBadge);
  return (
    <MenuRowFrame
      id="new-badge"
      role="menuitemcheckbox"
      checked={newBadge}
      onClick={() => setNewBadge(!newBadge)}
      data={{ 'data-new-badge-setting': newBadge ? 'on' : 'off' }}
      glyph="●"
      glyphClass="text-bone"
      label="New count on the tabs"
      value={newBadge ? 'Checks for new episodes and albums when the app opens' : 'No count, and no check until you open a Following page'}
      trailing={<OnOffBox on={newBadge} tone="plain" />}
    />
  );
}
