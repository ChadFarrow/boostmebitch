// lib/admin-sections.ts: the sections of the admin dashboard, which a deploy has, and
// what an address or an old `/admin#<tab>` link opens (docs/ui.md, "Admin dashboard").
// Pins too that the list and the player's chrome agree on what an admin path is: a
// listener page that counted as one would lose its player and its tab bar.
import { readFileSync } from 'node:fs';
import { adminHref, adminSections, isAdminPath, sectionOfHash, sectionOfPath } from '../lib/admin-sections.ts';
import { importFreeProblems } from './import-free.mjs';

let fails = 0, n = 0;
const eq = (name, got, want) => {
  n++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
eq('the leaf imports nothing', importFreeProblems('lib/admin-sections.ts'), []);

const all = adminSections({ playlists: true, nostr: true, found: true, clips: true });
const ids = (f) => adminSections(f).map((s) => s.id);
eq('every switch on: every section', ids({ playlists: true, nostr: true, found: true, clips: true }), ['playlists', 'found', 'not-in-pi', 'nostr', 'banned', 'demu', 'new-music', 'top', 'clips', 'stations']);
eq('the playlists switch off: the hide lists and the stations alone', ids({ playlists: false, nostr: true, found: false, clips: false }), ['demu', 'new-music', 'top', 'stations']);
eq('www: no Nostr playlists, no clips', ids({ playlists: true, nostr: false, found: false, clips: false }), ['playlists', 'not-in-pi', 'banned', 'demu', 'new-music', 'top', 'stations']);

// Every hash of the old one-page admin finds its section.
for (const h of ['playlists', 'demu', 'new-music', 'top', 'banned', 'not-in-pi', 'clips', 'nostr', 'found', 'stations']) {
  eq(`old link /admin#${h}`, sectionOfHash(`#${h}`, all)?.id, h);
  eq(`/admin/${h}`, sectionOfPath(adminHref(h), all)?.id, h);
}
eq('no hash, an unknown one, and one this deploy lacks: the overview', [sectionOfHash('', all), sectionOfHash('#x', all), sectionOfHash('#clips', adminSections({ playlists: true, nostr: false, found: false, clips: false }))], [null, null, null]);
eq('an address past a section is none', [sectionOfPath('/admin', all), sectionOfPath('/admin/demu/x', all), sectionOfPath('/demu', all), sectionOfPath(null, all)], [null, null, null, null]);
eq('a trailing slash is the same section', sectionOfPath('/admin/demu/', all)?.id, 'demu');

eq('admin paths', ['/admin', '/admin/demu', '/admin/x'].map(isAdminPath), [true, true, true]);
eq('listener paths keep their player', ['/', '/administer', '/demu', '/playlists', '/api/admin', null].map(isAdminPath), [false, false, false, false, false, false]);

// The player and the tab bar are KEPT (hidden), never unmounted, on an admin path.
const layout = readFileSync(new URL('../app/layout.tsx', import.meta.url), 'utf8');
const kept = /<ListenerChrome keep>([\s\S]*?)<\/ListenerChrome>/.exec(layout)?.[1] ?? '';
eq('app/layout.tsx keeps <Player> and <TabBar> mounted on /admin', [kept.includes('<Player />'), kept.includes('<TabBar />')], [true, true]);

console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
