import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Role tokens — values come from CSS variables defined in
        // app/globals.css (:root for dark, :root[data-theme="light"] for light).
        // `ink` = page bg, `bone` = primary fg; their values swap between
        // themes, so existing classes (bg-ink, text-bone, bg-ink/75 etc.)
        // keep working unchanged.
        ink: 'rgb(var(--ink) / <alpha-value>)',
        bone: 'rgb(var(--bone) / <alpha-value>)',
        bolt: 'rgb(var(--bolt) / <alpha-value>)',
        // Text on a bolt FILL (.btn-bolt, a badge): near black in both themes.
        'on-bolt': 'rgb(var(--on-bolt) / <alpha-value>)',
        nostr: 'rgb(var(--nostr) / <alpha-value>)',
        muted: 'rgb(var(--muted) / <alpha-value>)',
        line: 'rgb(var(--line) / <alpha-value>)',
        // The red X of /admin's DeMu list: hidden from /demu.
        stop: 'rgb(var(--stop) / <alpha-value>)',
        // The IRC chat's nick colors, `text-nick-0` … `text-nick-9` (lib/irc/protocol.ts `nickColor`).
        nick: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, `rgb(var(--nick-${i}) / <alpha-value>)`])),
      },
      // `text-bolt` reads the TEXT token, every other bolt utility (bg-,
      // border-, decoration-, the before: bars) the FILL. The light theme's
      // fill amber is 2.06:1 on cream, so text takes a darker amber there
      // (app/globals.css, `--bolt-fg`); in the dark theme the two are equal.
      textColor: {
        bolt: 'rgb(var(--bolt-fg) / <alpha-value>)',
      },
      // The families come from next/font (app/layout.tsx), which self-hosts
      // them and exposes each as a CSS variable on <html>. Naming the family
      // literally here would bypass next/font's generated size-adjusted
      // fallback — the thing that keeps the swap from shifting layout — so
      // these must stay var() references. Fallback stacks are unchanged.
      fontFamily: {
        display: ['var(--font-display)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      keyframes: {
        pulse_bolt: {
          '0%,100%': { opacity: '1' },
          '50%': { opacity: '0.4' },
        },
        pop: { from: { opacity: '0', transform: 'scale(0.94)' } },
      },
      animation: {
        bolt: 'pulse_bolt 1.4s ease-in-out infinite',
        pop: 'pop 180ms ease-out',
      },
    },
  },
  plugins: [],
};
export default config;
