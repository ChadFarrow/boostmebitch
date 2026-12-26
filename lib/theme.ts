import type { ThemeMode } from './storage';

// Moved out of components/theme-toggle.tsx, so the synced settings can change the theme too.
const listeners = new Set<(m: ThemeMode) => void>();
export function subscribeTheme(fn: (m: ThemeMode) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// The FOUC-blocker in app/layout.tsx already sets data-theme on first paint.
// applyTheme runs every subsequent toggle: flip the attribute, sync the iOS
// status-bar tint via <meta name="theme-color">, fan out to listeners.
export function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === 'light') root.dataset.theme = 'light';
  else delete root.dataset.theme;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'light' ? '#fdfaf3' : '#0a0a08');

  listeners.forEach((fn) => fn(mode));
}
