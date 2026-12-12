// The screenshots a review-gate UI job hands to reviewer-ui and reviewer-ux
// (vibe-kit skills/review-gate/SKILL.md, step 3). The reviewers open no
// browser, so these files ARE what they see. docs/testing.md ("Review gate
// screenshots") gives the whole recipe: the dev server, this script, cleanup.
//
//   node scripts/review-screens.mjs --url http://127.0.0.1:5123 \
//     --out <job>/round-<N>/screens \
//     'playlists|/playlists|One RSS tile right after SHARE on every row' \
//     ['home|/|...' ...] [--target '<css selector>'] [--light] [--seed <file.json>]
//
// Each page is `name|path|what changed` (the third part is required: the
// reviewers read it in notes.md). For each page it saves
//   <name>-phone.png    390 x 844, deviceScaleFactor 3, CDP
//                       Emulation.setDeviceMetricsOverride with mobile: true
//                       (never --window-size: global.md says why)
//   <name>-desktop.png  1280 x 800, mobile: false
// and with --light also <name>-phone-light.png and <name>-desktop-light.png
// (the app is dark unless `bmb:theme` is 'light'). `--target` scrolls the
// first match into view before each shot and measures every match.
// `--seed` names a JSON object of localStorage entries (a non-string value is
// stored as JSON) written before any page script on every load — local data
// for a page that is empty without it, such as /new. Use `:guest` keys: every
// shot is signed out.
//
// notes.md gets, per page and width: the URL, what changed, scrollWidth
// against clientWidth, the --target sizes, and every visible control smaller
// than 24 x 24 CSS px (WCAG 2.5.8; a link inside a sentence is exempt, so the
// list is for the reviewer to judge, not a verdict).
//
// Chrome comes from scripts/cdp.mjs: muted, on its own profile, with the
// bug-report dry-run guard, closed and deleted on exit. Signed out, no wallet:
// a page that needs either is not shot here.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exit, launchChrome, requireApp, wait } from './cdp.mjs';

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i >= 0) argv.splice(i, 1);
  return i >= 0;
};
const base = (opt('--url') ?? '').replace(/\/$/, '');
const out = opt('--out');
const target = opt('--target');
const light = flag('--light');
const seedFile = opt('--seed');
const seed = seedFile ? JSON.parse(readFileSync(seedFile, 'utf8')) : null;
const SEED_JS = seed
  ? `const s = ${JSON.stringify(seed)}; for (const [k, v] of Object.entries(s)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));`
  : '';
flag('--headed'); flag('--keep'); // read by launchChrome from process.argv
const pages = argv.map((a) => {
  const [name, path, ...why] = a.split('|');
  return { name, path, why: why.join('|').trim() };
});

const usage = 'usage: node scripts/review-screens.mjs --url <http://127.0.0.1:51xx> --out <job>/round-<N>/screens '
  + "'name|/path|what changed' [...] [--target '<css>'] [--light]";
if (!base || !out || !pages.length) { console.error(usage); process.exit(2); }
for (const p of pages) {
  if (!/^[a-z0-9-]+$/.test(p.name || '') || !p.path?.startsWith('/') || !p.why) {
    console.error(`bad page "${[p.name, p.path, p.why].join('|')}": name is [a-z0-9-], path starts with /, and "what changed" is required.\n${usage}`);
    process.exit(2);
  }
}
await requireApp(base, `Nothing is serving ${base}. Start the dev server first (docs/testing.md, "Review gate screenshots").`);
mkdirSync(out, { recursive: true });

const WIDTHS = [
  { key: 'phone', width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  { key: 'desktop', width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
];

// Measured in the page. Controls: what a finger or a pointer aims at.
const MEASURE = (sel) => `(() => {
  const d = document.documentElement;
  const box = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const label = (el) => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40);
  const controls = [...document.querySelectorAll('a[href], button, [role="button"], input:not([type="hidden"]), select, summary, [tabindex="0"]')]
    .filter(shown);
  const small = controls.map((el) => ({ el, ...box(el) })).filter((c) => c.w < 24 || c.h < 24)
    .map((c) => ({ text: label(c.el), w: c.w, h: c.h, tag: c.el.tagName.toLowerCase() }));
  const targets = ${sel ? `[...document.querySelectorAll(${JSON.stringify(sel)})].filter(shown).map((el) => ({ text: label(el), ...box(el) }))` : 'null'};
  return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, controls: controls.length, small, targets };
})()`;

// One `## <name>` section per page. A later run into the same folder (another
// --target, a re-shot page) replaces only the sections of the pages it shoots.
const sections = new Map();
let sec = [];
const chrome = await launchChrome({ name: 'review-screens' });
let failed = false;
try {
  for (const p of pages) {
    sec = [`## ${p.name}`, '', `- URL: ${base}${p.path}`, `- What changed: ${p.why}`,
      `- Shot signed out, ${light ? 'dark and light' : 'dark (the default theme)'}${target ? `, target \`${target}\`` : ''}${seed ? `, seeded: ${Object.keys(seed).join(', ')}` : ''}`];
    sections.set(p.name, sec);
    for (const theme of light ? ['dark', 'light'] : ['dark']) {
      for (const w of WIDTHS) {
        const tab = await chrome.openTab();
        await tab.send('Page.enable');
        await tab.send('Runtime.enable');
        // Before any page script: the theme the FOUC-blocker reads, and no
        // Next dev overlay over the page the reviewer judges.
        await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `
          try { ${theme === 'light' ? "localStorage.setItem('bmb:theme', 'light')" : "localStorage.removeItem('bmb:theme')"}; ${SEED_JS} } catch {}
          document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style');
            s.textContent = 'nextjs-portal { display: none !important; }'; document.head.appendChild(s); });` });
        const { key, ...metrics } = w;
        await tab.send('Emulation.setDeviceMetricsOverride', metrics);
        if (w.mobile) await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await tab.send('Page.navigate', { url: `${base}${p.path}` });
        await tab.until('document.readyState === "complete"', 60000);
        await wait(4000); // client fetches and fonts settle; a dev compile is slower than prod
        if (target) await tab.js(`document.querySelector(${JSON.stringify(target)})?.scrollIntoView({ block: 'center' })`);
        await wait(500);
        const m = await tab.js(MEASURE(target));
        const shot = await tab.send('Page.captureScreenshot', { format: 'png' });
        const file = `${p.name}-${key}${theme === 'light' ? '-light' : ''}.png`;
        if (!shot.result?.data || !m) {
          failed = true;
          sec.push(`- ${key}${theme === 'light' ? ' light' : ''}: NOT SHOT (${shot.error?.message ?? 'the page did not answer the measure'})`);
        } else {
          writeFileSync(join(out, file), Buffer.from(shot.result.data, 'base64'));
          const over = m.scrollWidth > m.clientWidth;
          sec.push(`- ${file}: scrollWidth ${m.scrollWidth} / clientWidth ${m.clientWidth}${over ? ' — OVERFLOWS' : ''}; ${m.controls} controls, ${m.small.length} under 24 x 24`);
          // One line per kind: a list row repeats the same chip on every row.
          const kinds = new Map();
          for (const s of m.small) {
            const k = `${s.tag} "${s.text}": ${s.w} x ${s.h}`;
            kinds.set(k, (kinds.get(k) ?? 0) + 1);
          }
          for (const [k, n] of [...kinds].slice(0, 15)) sec.push(`  - small ${k}${n > 1 ? ` (x${n})` : ''}`);
          if (kinds.size > 15) sec.push(`  - … and ${kinds.size - 15} more kinds`);
          if (m.targets) {
            if (!m.targets.length) sec.push(`  - target ${target}: no visible match`);
            for (const t of m.targets.slice(0, 15)) sec.push(`  - target "${t.text}": ${t.w} x ${t.h}`);
          }
          console.log(`saved ${join(out, file)}`);
        }
        await tab.close();
      }
    }
  }
} catch (e) {
  failed = true;
  console.error(e);
  sec.push(`- The run stopped: ${e.message}`);
}
const notesPath = join(out, 'notes.md');
const kept = new Map();
if (existsSync(notesPath)) {
  for (const part of readFileSync(notesPath, 'utf8').split(/^(?=## )/m).slice(1)) {
    const name = part.slice(3, part.indexOf('\n')).trim();
    if (!sections.has(name)) kept.set(name, part.trimEnd().split('\n'));
  }
}
const all = [...kept, ...sections].map(([, lines]) => lines.join('\n'));
writeFileSync(notesPath, `# Screens\n\nBase: ${base}. Shot by scripts/review-screens.mjs.\n\n${all.join('\n\n')}\n`);
console.log(`wrote ${notesPath}`);
await exit(failed ? 1 : 0);
