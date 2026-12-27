// Which browser tests (`e2e:*`) a change touches: the half of `npm run e2e -- changed` that
// decides. No list of tests is kept by hand. The source is read into its top-level pieces (a
// function, a component, one member of `storage`), the change is laid over them, and a test is
// linked to a piece by what both of them say at the moment of the run. So a new test is linked
// as soon as it exists:
//
//   changed      the test itself is in the change, or a helper in scripts/ that it imports
//   imports      a script that imports the piece, through lib/ too
//   names        the test's text names the file, or a piece by a name that only one file has
//   words        a label, a `data-` mark, a `bmb:` key or an /api path that is in both, when
//                few tests have it
//   opens        the test opens the page, or asks the route, that the file is
//   told         the piece, or a paragraph of docs/ about it, names the test (`e2e:x`)
//   history      an earlier commit changed the file and the test together
//   area         AREAS below: a shared file, or a file on a money path. A piece that lib/v4v/
//                uses is on a money path too, wherever it is
//
// A piece that none of this links is looked up through what uses it, one step at a time. When
// that finds nothing either, the answer says so and picks EVERY test: never fewer. A file whose
// code is the same without its comments and types changes nothing a test can see.
//
// `check:e2epick` replays real merged PRs against it, each on the tree and the history of
// before that PR. docs/testing.md, "The test runner".

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const git = (args, cwd, input) => execFileSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });

// ── The small written map ────────────────────────────────────────────────────
// `files` is matched against the path of a changed file, `tests` against the CODE of a test, its
// comments left out ('all' = every test). A new test joins its group by itself, by what it does.

/** What a test that pays, streams or offers a payment has in its code. */
export const MONEY_CODE = /webln|keysend|sendPayment|pay_invoice|nostr\+walletconnect|\binvoice|lnurl|bmb:(stream|nwc|boost)|bmb:spark/i;
const PLAYER_CODE = /MINI_BAR|data-mini-player|querySelector(All)?\(['"`](audio|video)|mediaSession|two-devices|data-fullscreen-player/;
const SIGN_IN_CODE = /window\.nostr\b|bmb:signer|bunker:\/\/|nostrconnect|two-devices/;
const STORE_CODE = /bmb:(favorites|favorite_|mutes|muted|queue|identity|npub)|two-devices/;

export const AREAS = [
  { name: 'the harness of every test', tests: 'all',
    files: /^scripts\/(cdp|no-public-relays|test-server|local-relay|pi-cache|page-clock)\.mjs$/ },
  { name: 'the build and the packages', tests: 'all',
    files: /^(package-lock\.json|next\.config\.mjs|middleware\.ts|tailwind\.config\.ts|postcss\.config\.mjs|tsconfig\.json|app\/layout\.tsx|app\/globals\.css)$/ },
  { name: 'a money path', tests: MONEY_CODE,
    // lib/feed-xml.ts and the feed route read the payee, and the money code gets it over HTTP. Not lib/pi.ts:
    // most changes there are to its lists (#1019), and the full run before a merge sees the others.
    files: /^(lib\/(v4v\/|feed-xml\.ts)|app\/api\/feed\/|components\/boost-modal\/|components\/(boost-all-modal|zap-dialog|rail-picker|streaming-settings|wallet-modal|wallet-balance|spark-backup-switch|splits[\w-]*|value-split[\w-]*|[\w-]+-wallet)\.tsx|components\/(lists|clips)\/[\w-]*zap\.tsx|components\/lists\/maker-read\.ts|app\/api\/(lightning|lnurl|item-value|value-splits|keysend)|app\/api\/nostr\/(site|zap)|lib\/(use-pay-arm|use-wallet-change|use-item-value|stream-[\w-]+|site-stamp[\w-]*|site-sign-template|stamp-address|spark-backup-tag)\.ts|lib\/nostr\/(value-playback[\w-]*|live-payees|spark-backup-state|zap[\w-]*)\.ts)/ },
  { name: 'the player', tests: PLAYER_CODE,
    files: /^components\/(player(\/.*|\.tsx)|fullscreen-player\.tsx|transport-controls\.tsx)/ },
  { name: 'the service worker', tests: /serviceWorker|sw\.js|offline|bmb-audio|caches\./i,
    files: /^(app\/sw\.js\/|components\/sw-register\.tsx|lib\/build-id\.ts)/ },
  { name: 'the store', tests: STORE_CODE, files: /^lib\/store\.ts$/ },
  { name: 'sign-in', tests: SIGN_IN_CODE,
    files: /^(components\/nostr-auth\/|components\/auth-control\.tsx|lib\/nostr\/(auth|signer|signer-log|quiet-signer|amber[\w-]*|bunker[\w-]*|nip46-[\w-]*|clave|local-signer|local-key-store|session-end|google-auth|drive-backup|backup-crypto|wallet-backup|settings-backup|relay-reach)\.ts)/ },
  // An account's lists: one event that replaces the last one, with no undo.
  { name: 'the favorites list', tests: /\b10333\b|bmb:favorites/,
    files: /^(lib\/nostr\/favorites[\w-]*\.ts|components\/(favorites-(sync-notice|privacy|settings)|fav-heart)\.tsx)/ },
  { name: 'mutes, follows and the profile', tests: /kinds?: ?\[?(0|3|10000)\b|kind === (0|3|10000)\b|kind:(0|3|10000)\b|bmb:(mut|follow)/,
    files: /^lib\/nostr\/(mute[\w-]*|follows|profile|profile-metadata|generated-profile)\.ts/ },
];

/** A change of these alone cannot change what a browser shows. */
const NO_BROWSER = /^(docs\/|\.github\/|\.claude\/|brand\/[^/]*\.md|android\/|services\/|[^/]+\.md$|LICENSE|zapstore|\.gitignore|\.env\.example|checks\.sh|vercel\.json|eslint\.config\.mjs|scripts\/(check|probe|publish|android|beta|review|shoot|conformance|run-checks|seed|replay|import-free|playlist-conformance|queue-conformance|browser-tests|fixtures\/browser-tests)[\w.-]*$)/;

// ── The tree ─────────────────────────────────────────────────────────────────

const WANTED = /^(app|components|lib|scripts|docs)\/.*\.(tsx?|mjs|md)$|^(middleware\.ts|package\.json)$/;

const blobs = new Map(); // for more than one commit in one process

/** Every file the picker reads, as `path -> text`: of the working tree, or of the commit `ref`. */
export function readTree(ref = null, cwd = process.cwd()) {
  const files = new Map();
  if (!ref) {
    for (const f of git(['ls-files', '-co', '--exclude-standard'], cwd).split('\n')) {
      if (WANTED.test(f) && existsSync(`${cwd}/${f}`)) files.set(f, readFileSync(`${cwd}/${f}`, 'utf8'));
    }
    return files;
  }
  const rows = git(['ls-tree', '-r', ref], cwd).split('\n').map((l) => /^\d+ blob (\w+)\t(.+)$/.exec(l)).filter((m) => m && WANTED.test(m[2]));
  const fresh = [...new Set(rows.map((m) => m[1]))].filter((id) => !blobs.has(id));
  if (fresh.length) {
    const out = execFileSync('git', ['cat-file', '--batch'], { cwd, input: fresh.join('\n'), maxBuffer: 512 * 1024 * 1024 });
    let at = 0;
    for (const id of fresh) {
      const nl = out.indexOf(10, at);
      const size = Number(out.toString('utf8', at, nl).split(' ')[2]);
      blobs.set(id, out.toString('utf8', nl + 1, nl + 1 + size));
      at = nl + 1 + size + 1;
    }
  }
  for (const m of rows) files.set(m[2], blobs.get(m[1]));
  return files;
}

/**
 * What differs between `base` and the working tree (or the commit `head`), new files too:
 * `{ from, changes: [{ path, before, added: [[a, b]], removed: [[a, b]] }] }`. `before` is the old
 * text or null; `added` are line ranges of the new file, `removed` of the old one.
 */
export function changesSince(base, head = null, cwd = process.cwd()) {
  const from = git(['merge-base', base, head ?? 'HEAD'], cwd).trim();
  const to = head ? [head] : [];
  const paths = git(['diff', '--name-only', '--no-renames', from, ...to], cwd).split('\n').filter(Boolean);
  const fresh = head ? [] : git(['ls-files', '-o', '--exclude-standard'], cwd).split('\n').filter(Boolean);
  const hunks = new Map(); let at = null;
  for (const l of git(['diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', from, ...to], cwd).split('\n')) {
    const f = /^diff --git a\/(.+) b\/\1$/.exec(l);
    if (f) { at = { added: [], removed: [] }; hunks.set(f[1], at); continue; }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!h || !at) continue;
    const [o, on, n, nn] = [Number(h[1]), Number(h[2] ?? 1), Number(h[3]), Number(h[4] ?? 1)];
    if (on) at.removed.push([o, o + on - 1]);
    if (nn) at.added.push([n, n + nn - 1]);
  }
  const old = (p) => { try { return git(['show', `${from}:${p}`], cwd); } catch { return null; } };
  return {
    from,
    changes: [...new Set([...paths, ...fresh])].sort().map((path) => ({
      path, before: WANTED.test(path) && !fresh.includes(path) ? old(path) : null, ...(hunks.get(path) ?? { added: [[1, 1e9]], removed: [] }),
    })),
  };
}

/** Commits of `ref`'s history that changed a source file and a test together: `path -> Set of scripts`. */
export function historyLinks(ref = 'HEAD', cwd = process.cwd()) {
  const links = new Map();
  const log = git(['log', '--no-merges', '--no-renames', '-n', '1500', '--name-only', '--format=%x00', ref, '--', 'app', 'components', 'lib', 'scripts', 'middleware.ts', 'public'], cwd);
  for (const c of log.split('\0')) {
    const files = c.split('\n').filter(Boolean);
    if (files.length > 45) continue; // a batch of many PRs in one commit says nothing about two files
    const tests = files.filter((f) => /^scripts\/e2e-.*\.mjs$/.test(f));
    if (!tests.length || tests.length > 8) continue; // the same: one edit across many tests
    for (const f of files) {
      if (/^scripts\/(e2e-|check-)/.test(f)) continue;
      const to = links.get(f) ?? links.set(f, new Set()).get(f);
      for (const t of tests) to.add(t);
    }
  }
  return links;
}

/** The code of a file without its comments and types, to tell a change of the words about it from a change of it. */
const bare = (path, text) => ts.transpileModule(text, { fileName: path, compilerOptions: { removeComments: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.Preserve, verbatimModuleSyntax: false } }).outputText;

// ── What a file says ─────────────────────────────────────────────────────────

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every string in one piece of code that a test could look for: labels, marks, keys, addresses. */
function wordIn(raw, out) {
  const s = raw.replace(/\s+/g, ' ').trim();
  for (const m of s.matchAll(/bmb:[a-z_]{3,}|\/api\/[a-z][\w/-]+|\bdata-[a-z][\w-]+/g)) out.add(m[0]);
  if (s.length < 6 || s.length > 70 || !/[a-z]{3}/i.test(s)) return;
  if (/^[^a-z0-9"'`.#/@[({<-]/.test(s) || / /.test(s)) if (!/(^| )[\w[\]/.%-]+:[\w-]|(^| )(text|bg|px|py|flex|w|h|mt|mb|gap|rounded|border|font)-/.test(s)) out.add(s);
}

/** One file as pieces: `{ pieces: Map name -> { refs, words, loads, spans, text }, imports, exports, stars, loads }`. */
const parses = new Map();
function parse(path, text) {
  const key = `${path}\0${text}`;
  return parses.get(key) ?? parses.set(key, path.startsWith('scripts/') ? parseScript(text) : parseSource(path, text)).get(key);
}

/** A script is one piece: only what it imports matters, and its words are searched as text. */
function parseScript(text) {
  const imports = new Map(); const loads = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*(?:\s+as\s+[\w$]+)?)?\s*from\s*['"]([^'"]+)['"]/gm)) {
    if (m[1]) imports.set(m[1], [m[3], 'default']);
    if (m[2]) for (const n of m[2].split(',')) { const [name] = n.trim().split(/\s+as\s+/); if (name) imports.set(`${m[3]} ${name}`, [m[3], name]); }
    if (!m[2] && !m[1]) imports.set(`${m[3]} *`, [m[3], '*']);
  }
  for (const m of text.matchAll(/import\(\s*(?:new URL\()?['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)) loads.push(m[1] ?? m[2]);
  const refs = new Set(imports.keys());
  const p = { refs, words: new Set(), loads, spans: [[1, 1e9]], text };
  return { pieces: new Map([['(module)', p]]), imports, exports: new Map(), stars: [], loads };
}

function parseSource(path, text) {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /x$/.test(path) ? ts.ScriptKind.TSX : /\.ts$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const pieces = new Map(); const imports = new Map(); const exports = new Map(); const stars = []; const loads = [];
  const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const read = (node, piece) => {
    const walk = (n) => {
      if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) { piece.refs.add(`${n.expression.text}.${n.name.text}`); return; }
      if (ts.isIdentifier(n)) piece.refs.add(n.text);
      else if (ts.isStringLiteralLike(n) || ts.isJsxText(n) || n.kind === ts.SyntaxKind.TemplateHead || n.kind === ts.SyntaxKind.TemplateMiddle || n.kind === ts.SyntaxKind.TemplateTail) wordIn(n.text, piece.words);
      else if (ts.isJsxAttribute(n)) wordIn(n.name.getText(sf), piece.words);
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) { piece.loads.push(n.arguments[0].text); loads.push(n.arguments[0].text); }
      ts.forEachChild(n, walk);
    };
    walk(node);
  };
  const piece = (name, node, outer = node) => {
    const p = pieces.get(name) ?? pieces.set(name, { refs: new Set(), words: new Set(), loads: [], spans: [], text: '' }).get(name);
    p.spans.push([line(outer.getFullStart() + (/^\s*/.exec(text.slice(outer.getFullStart(), outer.end))?.[0].length ?? 0)), line(outer.end)]);
    p.text += text.slice(outer.getFullStart(), outer.end);
    read(node, p);
    return p;
  };
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s)) {
      const c = s.importClause; if (c?.isTypeOnly) continue;
      const from = s.moduleSpecifier.text;
      if (!c) { loads.push(from); continue; }
      if (c.name) imports.set(c.name.text, [from, 'default']);
      const b = c.namedBindings;
      if (b && ts.isNamespaceImport(b)) imports.set(b.name.text, [from, '*']);
      else if (b) for (const e of b.elements) if (!e.isTypeOnly) imports.set(e.name.text, [from, (e.propertyName ?? e.name).text]);
      continue;
    }
    if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) continue;
    if (ts.isExportDeclaration(s)) {
      if (s.isTypeOnly) continue;
      const from = s.moduleSpecifier?.text;
      if (!s.exportClause) stars.push(from);
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) if (!e.isTypeOnly) exports.set(e.name.text, from ? [from, (e.propertyName ?? e.name).text] : [(e.propertyName ?? e.name).text]);
      continue;
    }
    const isExported = s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s))) {
      const name = s.name?.text ?? 'default';
      piece(name, s);
      if (isExported) exports.set(isDefault ? 'default' : name, [name]);
    } else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        const outer = s.declarationList.declarations.length === 1 ? s : d;
        const names = ts.isIdentifier(d.name) ? [d.name.text] : d.name.elements.filter((e) => e.name && ts.isIdentifier(e.name)).map((e) => e.name.text);
        let init = d.initializer; while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
        const props = init && ts.isObjectLiteralExpression(init) && names.length === 1 ? init.properties.filter((p) => p.name && ts.isIdentifier(p.name)) : [];
        for (const n of names) if (isExported) exports.set(n, [n]);
        if (props.length >= 8) { for (const p of props) piece(`${names[0]}.${p.name.text}`, p.initializer ?? p, p); continue; }
        for (const n of names) piece(n, d, outer);
      }
    } else if (ts.isExportAssignment(s)) { piece('default', s); exports.set('default', ['default']); } else piece('(module)', s);
  }
  return { pieces, imports, exports, stars, loads };
}

/** The address of a page or route file, as the start of what a test writes: `/music/view`. */
function addressOf(path) {
  const m = /^app\/(.+)\/(page\.tsx|route\.tsx?|layout\.tsx)$/.exec(path);
  if (!m) return null;
  const parts = m[1].split('/').filter((s) => !s.startsWith('('));
  const at = parts.findIndex((s) => s.startsWith('['));
  return `/${(at < 0 ? parts : parts.slice(0, at)).join('/')}`;
}

/** Every `e2e:*` test of package.json: `{ name, script }`. `e2e:server` is no test. */
export function testsOf(files) {
  const { scripts } = JSON.parse(files.get('package.json'));
  return Object.entries(scripts)
    .filter(([k]) => k.startsWith('e2e:') && k !== 'e2e:server')
    .map(([k, v]) => ({ name: k.slice(4), script: /scripts\/[\w.-]+\.mjs/.exec(v)?.[0] ?? '' }))
    .filter((t) => files.has(t.script));
}

const withoutComments = (t) => t.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
/** The tests that belong to `area` of AREAS. */
export const inArea = (area, tests, files) => tests.filter((t) => area.tests === 'all' || area.tests.test(withoutComments(files.get(t.script)))).map((t) => t.name);

/** The pieces of a tree, and who uses which. */
const graphs = new WeakMap();
function graphOf(files) {
  if (graphs.has(files)) return graphs.get(files);
  const parsed = new Map();
  const helper = /^scripts\/(?!check-|probe|publish|android|beta|shoot|review)/;
  for (const [p, t] of files) if (/\.(tsx?|mjs)$/.test(p) && (!p.startsWith('scripts/') || helper.test(p))) parsed.set(p, parse(p, t));
  const find = (path, spec) => {
    const p = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? new URL(spec, `file:///${path}`).pathname.slice(1) : null;
    return p && [p, `${p}.ts`, `${p}.tsx`, `${p}/index.ts`, `${p}/index.tsx`].find((c) => parsed.has(c));
  };
  const all = (path) => [...parsed.get(path).pieces.keys()].map((n) => `${path}#${n}`);
  /** The pieces that `name` of `path` stands for, through barrels. `*` is all of them. */
  const resolve = (path, name, depth = 0) => {
    const f = parsed.get(path); if (!f || depth > 8) return [];
    if (path.startsWith('scripts/')) return [`${path}#(module)`];
    const e = f.exports.get(name);
    if (name === '*') return [...all(path), ...[...f.exports.keys()].flatMap((n) => (f.exports.get(n).length === 2 ? resolve(path, n, depth + 1) : []))];
    if (e?.length === 2) { const q = find(path, e[0]); return q ? resolve(q, e[1], depth + 1) : []; }
    const own = e?.[0];
    if (own) return f.pieces.has(own) ? [`${path}#${own}`] : [...f.pieces.keys()].filter((n) => n.startsWith(`${own}.`)).map((n) => `${path}#${n}`);
    for (const s of f.stars) { const q = find(path, s); const r = q ? resolve(q, name, depth + 1) : []; if (r.length) return r; }
    return [];
  };
  const usedBy = new Map();
  const link = (to, from) => { if (to !== from) (usedBy.get(to) ?? usedBy.set(to, new Set()).get(to)).add(from); };
  for (const [path, f] of parsed) {
    const bound = new Map();
    for (const [local, [spec, name]] of f.imports) { const q = find(path, spec); if (q) bound.set(local, resolve(q, name)); }
    for (const [n, p] of f.pieces) {
      const me = `${path}#${n}`;
      for (const r of p.refs) {
        const [head, member] = path.startsWith('scripts/') ? [r] : r.split('.');
        const to = bound.get(head) ?? (f.pieces.has(head) ? [`${path}#${head}`] : [...f.pieces.keys()].filter((k) => k.startsWith(`${head}.`)).map((k) => `${path}#${k}`));
        const exact = member ? to.filter((x) => x.endsWith(`.${member}`)) : [];
        for (const x of exact.length ? exact : to) link(x, me);
      }
      for (const spec of p.loads) { const q = find(path, spec); if (q) for (const x of resolve(q, '*')) link(x, me); }
    }
    for (const spec of f.loads) { const q = find(path, spec); if (q && parsed.get(q).pieces.has('(module)')) link(`${q}#(module)`, `${path}#(module)`); }
  }
  const owners = new Map();
  for (const [path, f] of parsed) if (!path.startsWith('scripts/')) for (const n of f.pieces.keys()) owners.set(n, (owners.get(n) ?? 0) + 1);
  const docs = [...files].filter(([p]) => p.startsWith('docs/')).flatMap(([, t]) => t.split(/\n(?=\s*\n|\||[-*] |#)/)).filter((s) => /e2e:[a-z]/.test(s) && s.length < 6000);
  const g = { parsed, resolve, all, usedBy, owners, docs };
  graphs.set(files, g);
  return g;
}

// ── The answer ───────────────────────────────────────────────────────────────

/** A file with more pieces than this is a drawer of many things: only its changed pieces count, never the whole file. */
const DRAWER = 25;
/** A piece this long (the player, the header) shows a hundred things that a small part of it does not. */
const GIANT = 12_000;

/**
 * The tests that `changes` touch: `{ picked: Map name -> [reasons], unknown: [paths], quiet: [paths],
 * groups: [names], total }`. `unknown` are the files that nothing links (then every test is picked),
 * `quiet` the ones that no browser sees.
 */
export function pick({ files, changes, history = new Map() }) {
  const tests = testsOf(files);
  const text = new Map(tests.map((t) => [t.name, files.get(t.script)]));
  const names = new Set(tests.map((t) => t.name));
  const byScript = new Map(tests.map((t) => [t.script, t.name]));
  const FEW = Math.max(8, Math.round(tests.length * 0.08));
  const picked = new Map();
  const add = (name, why) => { const l = picked.get(name) ?? picked.set(name, []).get(name); if (!l.includes(why)) l.push(why); };

  const { parsed, resolve, all, usedBy, owners, docs } = graphOf(files);

  // ── What links one piece to a test ──
  const memo = new Map();
  const linksOf = (id) => {
    if (memo.has(id)) return memo.get(id);
    const out = new Map(); memo.set(id, out);
    const set = (name, why) => { if (names.has(name) && !out.has(name)) out.set(name, why); };
    const cut = id.indexOf('#'); const path = id.slice(0, cut); const name = id.slice(cut + 1);
    if (byScript.has(path)) { set(byScript.get(path), 'imports it'); return out; }
    if (path.startsWith('scripts/')) return out;
    const p = parsed.get(path).pieces.get(name);
    const drawer = parsed.get(path).pieces.size > DRAWER;
    const stem = path.replace(/\.(tsx?|mjs)$/, '').replace(/\/index$/, '');
    const fileRe = new RegExp(`(^|[^\\w/-])(@/)?${escape(stem)}(\\.(tsx?|mjs))?(?![\\w-])`);
    const own = name.length >= 6 && /[a-z][A-Z]|_|^[A-Z][a-z]+[A-Z]|\./.test(name) && owners.get(name) === 1 ? new RegExp(`\\b${escape(name)}\\b`) : null;
    for (const [test, t] of text) {
      if (!drawer && fileRe.test(t)) set(test, `names ${stem}`);
      if (own?.test(t)) set(test, `names ${name}`);
    }
    for (const w of p.words) {
      const hits = [...text].filter(([, t]) => t.includes(w));
      if (hits.length && hits.length <= FEW) for (const [test] of hits) set(test, `both say "${w}"`);
    }
    const address = addressOf(path);
    if (address) {
      const re = new RegExp(`${escape(address)}(?![\\w-])`);
      const hits = [...text].filter(([, t]) => re.test(t));
      // A route that many tests answer themselves (`Fetch.enable`) is not run by them.
      for (const [test, t] of hits) if (hits.length <= FEW || !address.startsWith('/api/') || /testServerEnv/.test(t) || !/Fetch\.enable/.test(t)) set(test, `opens ${address}`);
    }
    for (const m of (drawer ? p.text : files.get(path)).matchAll(/e2e:([a-z][\w-]*)/g)) set(m[1], 'the code names it');
    const about = new RegExp([...(drawer ? [] : [escape(path), `\`<?${escape(path.split('/').pop().replace(/\.(tsx?|mjs)$/, ''))}(\\.tsx?)?>?\``]), ...(own ? [`\`<?${escape(name)}\\b`] : [])].join('|') || '$^');
    for (const d of docs) if (about.test(d)) for (const m of d.matchAll(/e2e:([a-z][\w-]*)/g)) set(m[1], 'the docs name both');
    if (!drawer) for (const s of history.get(path) ?? []) if (byScript.has(s)) set(byScript.get(s), 'changed together before');
    return out;
  };

  // ── The change ──
  const unknown = []; const quiet = []; const groups = new Set();
  const members = new Map();
  const area = (a, why) => { groups.add(a.name); for (const n of members.get(a) ?? members.set(a, inArea(a, tests, files)).get(a)) add(n, `${a.name}: ${why}`); };
  const MONEY = AREAS.find((a) => a.name === 'a money path');
  for (const { path, before, added, removed } of changes) {
    if (path === 'package.json') {
      const rest = (t) => { const p = JSON.parse(t); delete p.scripts; return JSON.stringify(p); };
      const commands = (t) => (t === null ? {} : JSON.parse(t).scripts ?? {});
      for (const n of names) if (commands(before)[`e2e:${n}`] !== commands(files.get(path))[`e2e:${n}`]) add(n, 'its command changed');
      if (before !== null && rest(before) === rest(files.get(path))) quiet.push(path);
      else area(AREAS.find((a) => a.name === 'the build and the packages'), path);
      continue;
    }
    const now = files.get(path);
    if (NO_BROWSER.test(path) || (path.startsWith('public/screenshots/'))) { quiet.push(path); continue; }
    if (now !== undefined && before !== null && /\.(tsx?|mjs)$/.test(path) && bare(path, before) === bare(path, now)) { quiet.push(path); continue; }
    let found = false;
    if (byScript.has(path)) { add(byScript.get(path), 'the test itself changed'); found = true; }
    for (const a of AREAS) if (a.files.test(path)) { found = true; area(a, path); }

    // The pieces under the changed lines, then every piece of the same file that uses them.
    let start = [];
    if (parsed.has(path)) {
      const pieces = parsed.get(path).pieces;
      const under = (spans, list) => spans.some(([a, b]) => list.some(([c, d]) => c <= b && d >= a));
      const hit = new Set([...pieces].filter(([, p]) => under(p.spans, added)).map(([n]) => n));
      if (before !== null && removed.length) for (const [n, p] of parse(path, before).pieces) if (under(p.spans, removed)) { if (pieces.has(n)) hit.add(n); else hit.add('(gone)'); }
      start = hit.size === 1 && hit.has('(gone)') ? [] : [...hit].filter((n) => n !== '(gone)').map((n) => `${path}#${n}`);
      if (!start.length || hit.has('(module)')) start = all(path);
      // A barrel has no code of its own: what its changed lines name is what changed.
      if (!pieces.size) {
        const lines = now.split('\n'); const said = added.map(([a, b]) => lines.slice(a - 1, b).join('\n')).join('\n');
        start = [...parsed.get(path).exports.keys()].filter((n) => new RegExp(`\\b${escape(n)}\\b`).test(said)).flatMap((n) => resolve(path, n));
        if (!start.length) { quiet.push(path); continue; }
      }
    }
    const inFile = (ids) => { const seen = new Set(ids); const go = [...ids]; while (go.length) { const id = go.pop(); const at = id.slice(0, id.indexOf('#') + 1); for (const u of usedBy.get(id) ?? []) if (u.startsWith(at) && !seen.has(u)) { seen.add(u); go.push(u); } } return seen; };
    let layer = inFile(start); const seen = new Set(layer);
    const take = (ids, how) => { for (const id of ids) for (const [n, why] of linksOf(id)) { found = true; add(n, `${path}${how(id)}: ${why}`); } };
    take(layer, () => '');
    const direct = new Set([...layer].flatMap((id) => [...linksOf(id).keys()])).size;
    // A stylesheet, a picture, a file that was removed: only the history and its name can tell.
    if (!parsed.has(path)) {
      for (const s of history.get(path) ?? []) if (byScript.has(s)) { found = true; add(byScript.get(s), `${path}: changed together before`); }
      const base = path.split('/').pop();
      for (const [n, t] of text) if (t.includes(base)) { found = true; add(n, `${path}: names ${base}`); }
    }
    // Every script that imports a changed piece, however far away.
    const up = new Set(layer); const go = [...layer];
    while (go.length) for (const u of usedBy.get(go.pop()) ?? []) if (!up.has(u)) { up.add(u); go.push(u); }
    for (const id of up) if (byScript.has(id.slice(0, id.indexOf('#')))) { found = true; add(byScript.get(id.slice(0, id.indexOf('#'))), `${path}: imports it`); }
    // What moves money and uses the piece directly.
    if (!MONEY.files.test(path)) for (const id of layer) for (const u of usedBy.get(id) ?? []) if (/^(lib\/v4v|components\/boost-modal)\//.test(u)) { found = true; area(MONEY, `${u.split('#')[0]} uses ${id.split('#')[1]} of ${path}`); }
    // One step up: who shows the piece. Always when few do, further only while nothing was found.
    for (let step = 1; step <= 6; step++) {
      const users = new Set(); for (const id of layer) for (const u of usedBy.get(id) ?? []) if (!seen.has(u) && !u.startsWith('scripts/') && !u.startsWith('app/layout.tsx#')) users.add(u);
      const usersFiles = new Set([...users].map((u) => u.split('#')[0]));
      if (!users.size || (found && (step > 1 || usersFiles.size > 4))) break;
      if (direct >= 3) for (const u of [...users]) { const [f, n] = u.split('#'); if ((parsed.get(f)?.pieces.get(n)?.text.length ?? 0) > GIANT) users.delete(u); }
      take(users, (id) => ` is used by ${id.replace('#', ', ')}`);
      layer = inFile(users); for (const u of layer) seen.add(u);
    }
    if (found) continue;
    if (path.startsWith('scripts/')) quiet.push(path); else unknown.push(path);
  }
  if (unknown.length) for (const t of tests) add(t.name, `cannot tell what ${unknown[0]} touches`);
  return { picked, unknown, quiet, groups: [...groups], total: tests.length };
}
