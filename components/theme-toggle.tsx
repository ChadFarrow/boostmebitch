'use client';

import { useEffect, useState } from 'react';
import { storage, type ThemeMode } from '@/lib/storage';
import { applyTheme, subscribeTheme } from '@/lib/theme';
import { MoonIcon, SunIcon } from './icons';
import { MenuRowFrame, OnOffBox } from './menu-row';

/**
 * Shared by every form of the control below.
 *
 * It SUBSCRIBES rather than only seeding from storage, which is what the
 * pub/sub above was built for and had no caller for until the control gained a
 * second home. More than one can be mounted at once — the menu's row, the
 * settings page's row and the words of its list — and without the subscription
 * the one that was not pressed keeps the old state.
 *
 * `toggle` does not `setMode`: `applyTheme` fans out to the listeners and this
 * hook is one of them, so the state arrives the same way it would from any
 * other instance. One path in, no chance of the two disagreeing.
 */
export function useThemeMode() {
  const [mode, setMode] = useState<ThemeMode>('dark');

  // Read storage after mount so SSR markup matches the dark default; the
  // FOUC-blocker has already painted the right colors before this hydrates.
  useEffect(() => {
    setMode(storage.theme.get());
    return subscribeTheme(setMode);
  }, []);

  return {
    // The page is dark now, so a press goes to light.
    goingLight: mode !== 'light',
    toggle() {
      const next: ThemeMode = mode === 'light' ? 'dark' : 'light';
      storage.theme.set(next);
      applyTheme(next);
    },
  };
}

/**
 * "Light mode", ON or OFF: a switch like every other setting. Until 2026-12-27 the row named
 * the mode that a press would bring ("Light mode", then "Dark mode"), the only control in the
 * menu that said the next state and not the present one.
 *
 * In BOTH top right menus and on the settings page. It works signed out, like search and
 * playback, and it does NOT close the menu: a person wants to see the page change.
 */
export function ThemeRow() {
  const { goingLight, toggle } = useThemeMode();
  return (
    <MenuRowFrame
      id="theme"
      role="menuitemcheckbox"
      checked={!goingLight}
      onClick={toggle}
      glyph={goingLight ? <MoonIcon className="w-4 h-4" /> : <SunIcon className="w-4 h-4" />}
      glyphClass="text-bone"
      label="Light mode"
      trailing={<OnOffBox on={!goingLight} tone="plain" />}
    />
  );
}
