// `check:landing` — a press that goes to a page LANDS there. Three
// parts:
//
//   1. no press both NAVIGATES and CLOSES an overlay that owns a browser-history
//      entry (such a press lands on the wrong page);
//   2. every in-app address the source spells out (a `<Link>`/`<a>` href, a
//      `router.push/replace`, a `location` write; a `${…}` counts as one
//      segment) names a page or route the app has (`app/**/page.tsx`,
//      `route.ts`, a `public/` file) — else the press lands on the 404 page.
//
//   3. a redirect of next.config.mjs is one plain address that had no page, and its
//      destination has one (`/playlist` goes to `/playlists`).
//
//   npm run check:landing
//   node scripts/check-landing.mjs --root <dir>   # scan another tree (a `git archive`)
//
// THE FAILURE IT WAS WRITTEN AGAINST (twice):
//
// - #904 (2026-12-13, alpha): after a clip save, "See all my clips" is a
//   `<Link href="/podcasts/clips">` whose `onClick` closed the clip sheet and
//   the full player. The sheet is a `<ModalShell>`; its close steps BACK off its
//   history entry one task later (components/use-modal-history.ts, rule 3), and
//   Next.js takes that step as a restore that DISCARDS the push still in flight.
//   The press ended on the page under the player. The href was right, the page
//   existed, every check was green, and Chad found it on his phone.
// - 117cb8ad (2026-11-13): the account menu's "my boosts" closed the full player
//   and pushed `/npub/<npub>` in one handler; closing the player steps back off
//   ITS entry (components/player/use-player-history.ts), and on a live page a
//   closing player sends the visitor home — both discard the push.
//
// The fix both times: navigate first, close on ARRIVAL (an effect that sees the
// new pathname: `toMyClips`, `collapseOnArrival`). docs/ui.md ("Never close a
// modal and `router.push` in one handler") has the rule; this check is its pin.
// `e2e:links` is the browser half: it presses every link on the app's pages and
// reads where it lands.
//
// What the analyzer (scripts/nav-landing.mjs) reads: every function in app/,
// components/ and lib/, path by path (`if`/`return` fork and end a path, a
// same-file helper is inlined, a nested callback/effect/timer is NOT entered:
// it runs later). A path that holds a navigation (`router.push/replace`,
// `location.assign/replace/href =`, or a `<Link>`'s own push when its `onClick`
// does not `preventDefault()`) AND a close (`setPlayerExpanded(false)`
// anywhere; in a file that renders inside a `<ModalShell>`, a call named
// `close…`/`onClose…`/`leave…`/`onLeave…`/`dismiss…` or `set…Open(false)`) is a
// finding.
//
// The VECTORS below are real code: the two shipped bugs must be found, their two
// fixes must pass. A vector that fails means the analyzer changed — fix the
// analyzer, never the vector. `ALLOWED` names each finding that is not a bug,
// with its reason; an entry that no longer matches fails too, so the list cannot
// go stale and hide the next one.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOLE, analyzeSource, analyzeTree, literalTargets, matcherFor, routeMatcher } from './nav-landing.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 ? resolve(process.argv[rootArg + 1]) : REPO;

let failures = 0;
const fail = (what, detail) => {
  failures++;
  console.error(`  FAIL  ${what}${detail ? `\n          ${detail}` : ''}`);
};

// ---------------------------------------------------------------------------
// Vectors. `find`: the [nav, close] text pairs the analyzer must report, and
// nothing else (`[]` = must pass).
// ---------------------------------------------------------------------------

const VECTORS = [
  {
    name: '#904 as shipped (f264b69e^, components/clips/clip-sheet.tsx SavedView)',
    inModal: true,
    src: `
function SavedView({ url, onLeave }: { url: string; onLeave: () => void }) {
  return (
    <div>
      <Link
        href="/podcasts/clips"
        onClick={() => { onLeave(); useApp.getState().setPlayerExpanded(false); }}
        className="text-sm" data-clip-mine>
        See all my clips
      </Link>
    </div>
  );
}`,
    find: [
      ['<Link href="/podcasts/clips">', 'onLeave()'],
      ['<Link href="/podcasts/clips">', 'useApp.getState().setPlayerExpanded(false)'],
    ],
  },
  {
    name: '#904 as shipped, read as a file outside any modal: the player close alone still finds it',
    inModal: false,
    src: `
function SavedView({ onLeave }) {
  return <Link href="/podcasts/clips" onClick={() => { onLeave(); useApp.getState().setPlayerExpanded(false); }}>See all my clips</Link>;
}`,
    find: [['<Link href="/podcasts/clips">', 'useApp.getState().setPlayerExpanded(false)']],
  },
  {
    name: '#904 fixed (f264b69e, toMyClips): push first, close on arrival; the here-already branch returns',
    inModal: true,
    src: `
const MY_CLIPS = '/podcasts/clips';
function SavedView({ url, onLeave }: { url: string; onLeave: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const leaveOnArrival = useRef(false);
  const leave = () => { onLeave(); useApp.getState().setPlayerExpanded(false); };
  useEffect(() => {
    if (leaveOnArrival.current && pathname === MY_CLIPS) {
      leaveOnArrival.current = false;
      leave();
    }
  });
  const toMyClips = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (pathname === MY_CLIPS) { leave(); return; }
    leaveOnArrival.current = true;
    router.push(MY_CLIPS);
  };
  return <Link href={MY_CLIPS} onClick={toMyClips} data-clip-mine>See all my clips</Link>;
}`,
    find: [],
  },
  {
    name: '117cb8ad^ "my boosts" (components/nostr-auth/account-menu.tsx): player closed and pushed in one handler',
    inModal: false,
    src: `
function AccountMenu() {
  const router = useRouter();
  return (
    <button
      onClick={() => {
        setOpen(false);
        if (overlay) useApp.getState().setPlayerExpanded(false);
        router.push(\`/npub/\${identity.npub}\`);
      }}
    >my boosts</button>
  );
}`,
    find: [['router.push(`/npub/${identity.npub}`)', 'useApp.getState().setPlayerExpanded(false)']],
  },
  {
    name: '117cb8ad "my boosts" fixed: the menu (no history entry) closes at once, the player on arrival',
    inModal: false,
    src: `
function AccountMenu() {
  const router = useRouter();
  const pathname = usePathname();
  const collapseOnArrival = useRef(null);
  useEffect(() => {
    if (collapseOnArrival.current && pathname === collapseOnArrival.current) {
      collapseOnArrival.current = null;
      useApp.getState().setPlayerExpanded(false);
    }
  }, [pathname]);
  return (
    <button onClick={() => {
      setOpen(false);
      const to = \`/npub/\${identity.npub}\`;
      if (overlay) collapseOnArrival.current = to;
      router.push(to);
    }}>my boosts</button>
  );
}`,
    find: [],
  },
  {
    name: 'a modal close in a same-file helper, then a push (the helper is inlined)',
    inModal: true,
    src: `
function Sheet({ onClose }) {
  const router = useRouter();
  const done = () => { save(); onClose(); };
  return <button onClick={() => { done(); router.push('/favorites'); }}>Open favorites</button>;
}`,
    find: [["router.push('/favorites')", 'onClose()']],
  },
  {
    name: 'set…Open(false) and a full-page load in a modal',
    inModal: true,
    src: `
function Sheet() {
  function go() { setSheetOpen(false); window.location.href = '/downloads'; }
  return <button onClick={go}>Downloads</button>;
}`,
    find: [["window.location.href = '/downloads'", 'setSheetOpen(false)']],
  },
  {
    name: 'a <Link onClick={name}> that names a same-file handler',
    inModal: true,
    src: `
function Sheet({ onLeave }) {
  const away = () => onLeave();
  return <Link href="/playlists" onClick={away}>Playlists</Link>;
}`,
    find: [['<Link href="/playlists">', 'onLeave()']],
  },
  {
    name: 'the shortest #904: a <Link onClick={onClose}> that hands the press straight to a prop',
    inModal: true,
    src: `
function Sheet({ onClose }) {
  return <Link href="/podcasts/clips" onClick={onClose}>See all my clips</Link>;
}`,
    find: [['<Link href="/podcasts/clips">', 'onClose']],
  },
  {
    name: 'the same through props: <Link onClick={props.onLeave}>',
    inModal: true,
    src: `
function Sheet(props) {
  return <Link href="/favorites" onClick={props.onLeave}>Favorites</Link>;
}`,
    find: [['<Link href="/favorites">', 'props.onLeave']],
  },
  {
    name: "a closer with no close-like name: what the file's own <ModalShell onClose> calls (admin-clips, playlist-maker)",
    inModal: true,
    src: `
function Admin() {
  const router = useRouter();
  const [confirm, setConfirm] = useState(null);
  return (
    <>
      <button onClick={() => setConfirm(c)}>DELETE</button>
      {confirm && (
        <ModalShell onClose={() => setConfirm(null)} label="Delete this clip">
          <button onClick={() => { setConfirm(null); router.push('/podcasts/clips'); }}>Done</button>
        </ModalShell>
      )}
    </>
  );
}`,
    find: [["router.push('/podcasts/clips')", 'setConfirm(null)']],
  },
  {
    name: 'a local helper named close… whose body the analyzer cannot see into still counts by its name',
    inModal: true,
    src: `
function Sheet() {
  const router = useRouter();
  const closeSheet = () => { store.getState().sheet.hide(); };
  return <button onClick={() => { closeSheet(); router.push('/live'); }}>Live</button>;
}`,
    find: [["router.push('/live')", 'closeSheet()']],
  },
  {
    name: "must still pass: the ModalShell's setter OPENING it (another argument) is not its close",
    inModal: true,
    src: `
function Admin() {
  const router = useRouter();
  const [confirm, setConfirm] = useState(null);
  return (
    <>
      <button onClick={() => { setConfirm(c); router.push('/x'); }}>open</button>
      {confirm && <ModalShell onClose={() => setConfirm(null)} label="x">x</ModalShell>}
    </>
  );
}`,
    find: [],
  },
  {
    name: 'must still pass: the close runs later (a timer, a promise), not in the press',
    inModal: true,
    src: `
function Sheet({ onClose }) {
  const router = useRouter();
  return <button onClick={() => { router.push('/queue'); setTimeout(() => onClose(), 0); void p.then(() => onClose()); }}>Queue</button>;
}`,
    find: [],
  },
  {
    name: 'must still pass: a Link in a modal whose onClick closes nothing (clearShowSelection)',
    inModal: true,
    src: `
function Sheet() {
  return <Link href="/" onClick={clearShowSelection}>Go home</Link>;
}`,
    find: [],
  },
  {
    name: 'must still pass: a close-like name outside any modal (a dropdown with no history entry)',
    inModal: false,
    src: `
function Menu() {
  const router = useRouter();
  function goTo(to) { setOpen(false); router.push(to); }
  return <button onClick={() => goTo('/favorites')}>Favorites</button>;
}`,
    find: [],
  },
  {
    name: 'must still pass: close or push on two different branches',
    inModal: true,
    src: `
function Sheet({ onClose }) {
  const router = useRouter();
  return <button onClick={() => { if (here) onClose(); else router.push('/live'); }}>Live</button>;
}`,
    find: [],
  },
];

for (const v of VECTORS) {
  const { findings } = analyzeSource(v.src, { file: 'vector.tsx', inModal: v.inModal });
  const got = findings.map((f) => [f.nav, f.close]);
  const key = (p) => p.join(' <- ');
  const want = new Set(v.find.map(key));
  const have = new Set(got.map(key));
  const missing = [...want].filter((k) => !have.has(k));
  const extra = [...have].filter((k) => !want.has(k));
  if (missing.length || extra.length) {
    fail(v.name, [...missing.map((k) => `not found: ${k}`), ...extra.map((k) => `found, not expected: ${k}`)].join('\n          '));
  }
}

// ---------------------------------------------------------------------------
// The tree.
// ---------------------------------------------------------------------------

/**
 * Findings that are not bugs: `file`, the exact `nav` and `close` text, how many
 * times the pair occurs (more is a new site and fails), and why.
 */
const ALLOWED = [
  {
    file: 'components/nostr-auth/account-menu.tsx',
    nav: 'router.push(to)',
    close: 'useApp.getState().setPlayerExpanded(false)',
    count: 1,
    why: "the account menu's same-page branch (`if (pathname === to)`): the push names the page already "
      + 'shown, so there is no navigation for the step back to discard; every other branch closes the '
      + 'player on arrival (`collapseOnArrival`). Pinned by e2e:npmenu.',
  },
];

// The analyzer reads two names; a rename would silently empty the check.
for (const [file, name] of [['components/modal-shell.tsx', 'ModalShell'], ['lib/store.ts', 'setPlayerExpanded']]) {
  const p = join(ROOT, file);
  if (!existsSync(p) || !readFileSync(p, 'utf8').includes(name)) {
    fail(`${file} no longer defines ${name}`, 'scripts/nav-landing.mjs reads that name: update it, or this check finds nothing');
  }
}

const tree = analyzeTree(ROOT);
if (tree.files < 100) fail(`the scan read ${tree.files} files under ${ROOT}`, 'expected the app: app/, components/, lib/');
if (tree.modalFiles.length < 10) fail(`only ${tree.modalFiles.length} files render inside a <ModalShell>`, 'the modal scope broke');

const used = new Map();
for (const f of tree.findings) {
  const a = ALLOWED.find((x) => x.file === f.file && x.nav === f.nav && x.close === f.close);
  if (a) {
    used.set(a, (used.get(a) ?? 0) + 1);
    continue;
  }
  fail(`${f.file}:${f.line} navigates and closes ${f.closeKind === 'closePlayer' ? 'the full player' : 'a modal'} in one press`,
    `${f.nav}\n          with ${f.close} (line ${f.closeLine}), in ${f.root}\n`
    + '          The close steps back off its history entry and discards the navigation: the press lands on the\n'
    + '          wrong page (#904). Navigate first and close on arrival (docs/ui.md, "Never close a modal and\n'
    + '          `router.push` in one handler").');
}
for (const a of ALLOWED) {
  const n = used.get(a) ?? 0;
  if (n !== a.count) fail(`ALLOWED ${a.file} "${a.nav}" with "${a.close}" matched ${n} time(s), expected ${a.count}`,
    n ? 'a new site has the same text: read it, then fix it or raise the count with a reason' : 'remove the stale entry');
}

// ---------------------------------------------------------------------------
// 2. Targets: each literal address names a page the app has.
// ---------------------------------------------------------------------------

const routes = routeMatcher(ROOT);
if (routes.count < 20) fail(`only ${routes.count} pages and routes under ${ROOT}/app`, 'the route table broke');

// Read from the source, as the scan reads it, against a fixed table (the tree's
// own pages change; these vectors must not).
const FIXED = matcherFor(['', 'favorites', 'demu', 'demu/about', 'npub/[npub]', 'privacy', 'playlists/make']
  .map((r) => r.split('/').filter(Boolean)), ['/manifest.json']);
const T = (src) => literalTargets(`function X() { const router = useRouter(); return (<>${src}</>); }`).map((x) => x.target);
const TARGET_VECTORS = [
  { src: '<Link href="/favorites">Favorites</Link>', lands: true, why: 'a page' },
  { src: '<Link href="/favourites">Favorites</Link>', lands: false, why: 'a spelling the app does not have' },
  { src: '<Link href="/demu/about">How</Link>', lands: true, why: 'a nested page' },
  { src: '<Link href="/demu/abuot">How</Link>', lands: false, why: 'a typo one level down' },
  { src: '<Link href={`/npub/${npub}`}>me</Link>', lands: true, why: 'a ${…} fills a [npub] segment' },
  { src: '<Link href={`/npub/${npub}/boosts`}>me</Link>', lands: false, why: 'one segment past the page' },
  { src: '<a href="/privacy?from=menu">Privacy</a>', lands: true, why: 'the query is not the page' },
  { src: "<button onClick={() => router.push('/playlists/make')}>+</button>", lands: true, why: 'router.push' },
  { src: "<button onClick={() => router.push('/playlist/make')}>+</button>", lands: false, why: 'router.push to no page' },
  { src: '<Link href="/manifest.json">m</Link>', lands: true, why: 'a public/ file' },
];
for (const v of TARGET_VECTORS) {
  const ts = T(v.src);
  if (ts.length !== 1) { fail(`target vector read ${ts.length} targets: ${v.src}`); continue; }
  if (FIXED.matches(ts[0]) !== v.lands) fail(`target ${ts[0].replaceAll(HOLE, '${…}')} (${v.why})`, `expected ${v.lands ? 'a page' : 'no page'}`);
}

/** Literal targets with no page that are right anyway: `{ file, target, why }`. */
const ALLOWED_TARGETS = [];

let targets = 0;
for (const f of tree.sources) {
  for (const x of literalTargets(readFileSync(join(ROOT, f), 'utf8'), f)) {
    targets++;
    if (routes.matches(x.target) || ALLOWED_TARGETS.some((a) => a.file === x.file && a.target === x.target)) continue;
    fail(`${x.file}:${x.line} ${x.how} ${x.target.replaceAll(HOLE, '${…}')} names no page`,
      'no app/**/page.tsx, route.ts or public/ file answers it, so the press lands on the 404 page');
  }
}

// ---------------------------------------------------------------------------
// The redirects of next.config.mjs. Each comes before every page and route, so one that is a
// pattern can take an address that other apps read for good (`/feeds/…`).
// ---------------------------------------------------------------------------

const { redirects } = (await import(pathToFileURL(join(ROOT, 'next.config.mjs')).href)).default;
const moves = redirects ? await redirects() : [];
if (ROOT === REPO && !moves.some((r) => r.source === '/playlist' && r.destination === '/playlists' && r.permanent)) {
  fail('/playlist does not go to /playlists', 'next.config.mjs, redirects()');
}
for (const r of moves) {
  if (!/^(\/[\w-]+)+$/.test(r.source)) fail(`redirect ${r.source} is a pattern`, 'name each address');
  else if (routes.matches(r.source)) fail(`redirect ${r.source} hides a page or route`);
  if (!routes.matches(r.destination)) fail(`redirect ${r.source} goes to ${r.destination}, which names no page`);
}

if (failures) {
  console.error(`check:landing: ${failures} failure(s)`);
  process.exit(1);
}
console.log(`check:landing: ${VECTORS.length + TARGET_VECTORS.length} vectors, ${tree.files} files (${tree.modalFiles.length} inside a modal), `
  + `${tree.findings.length} allowed close finding(s), ${targets} literal targets on ${routes.count} pages and routes — ok`);
