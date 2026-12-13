// The analyzer behind `check:landing` (scripts/check-landing.mjs). It reads
// source for the two ways a press lands on the wrong page:
// - `analyzeSource`/`analyzeTree`: a press that NAVIGATES and, on the same path
//   through its handler, CLOSES an overlay that owns a browser-history entry;
// - `literalTargets` + `routeMatcher` (foot of the file): an address the source
//   spells out that no page answers.
// The check script holds the reasoning, the vectors and the allowlists; this
// file only reads source.
//
// Two overlays own an entry (docs/ui.md):
// - every `<ModalShell>` (components/use-modal-history.ts): its close steps
//   BACK off its entry one task later, and that step reaches Next.js as a
//   restore that discards a navigation still in flight;
// - the fullscreen player (components/player/use-player-history.ts): closing
//   it (`setPlayerExpanded(false)`) steps back the same way, and on a live page
//   a closing player sends the visitor home, a newer push that discards ours.
//
// What counts as a NAVIGATION: `<router>.push(…)` / `.replace(…)` on a name
// bound to `useRouter()` (and the name `router`), `location.assign/replace`, an
// assignment to `location.href` / `window.location`, and the implicit push of a
// `<Link>` whose `onClick` does not call `preventDefault()`.
// What counts as a CLOSE: `setPlayerExpanded(false)` anywhere; and, in a file
// that renders inside a `<ModalShell>` (the file renders one, or a modal
// renders a component the file exports), a call named like a close (`close`,
// `onClose`, `leave`, `onLeave`, `dismiss…`) or `set…Open(false)`.
//
// Paths: each function is walked statement by statement. An `if`/`switch`/
// `try` forks the path, a `return`/`throw` ends it, and a call to a function
// declared in the same file is inlined (depth 4), so `if (here) { leave();
// return; } router.push(x)` is two paths and `toMyClips` (#904's fix) passes.
// A nested function is NOT entered: a callback, an effect or a timer runs
// later, which is exactly what the fix does (close on arrival). Conditions
// inside one expression (`a && f()`, `c ? f() : g()`) do not fork: both halves
// count, which can only over-report.

import ts from 'typescript';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, sep } from 'node:path';

const MAX_PATHS = 256;
const MAX_INLINE = 4;
const CLOSE_NAME = /^(on)?(close|leave|dismiss)\w*$/i;
const OPEN_SETTER = /^set\w*(Open|Shown|Visible)$/;

const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

function calleeName(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

const isFalse = (n) => n?.kind === ts.SyntaxKind.FalseKeyword;

function isLocationTarget(n) {
  // window.location, location.href, window.location.href, document.location
  const t = n.getText();
  return /^(window\.|document\.)?location(\.href)?$/.test(t) && t !== 'location';
}

/** One file's analysis. `inModal`: the file renders inside a `<ModalShell>`. */
export function analyzeSource(text, { file = 'x.tsx', inModal = undefined } = {}) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const modal = inModal ?? rendersModalShell(sf);

  // Names bound to useRouter(): `const router = useRouter()`.
  const routers = new Set(['router']);
  (function scan(n) {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer)
      && calleeName(n.initializer.expression) === 'useRouter' && ts.isIdentifier(n.name)) routers.add(n.name.text);
    ts.forEachChild(n, scan);
  })(sf);

  // What this file's own `<ModalShell onClose={…}>` calls: `setConfirm(null)`
  // closes a modal whose setter has no close-like name. Kept with its arguments,
  // so `setConfirm(c)` — the same setter OPENING it — is not a close.
  const fileClosers = [];
  (function scan(n) {
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'ModalShell') {
      const a = n.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === 'onClose');
      const x = a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : null;
      if (x && (ts.isArrowFunction(x) || ts.isFunctionExpression(x))) {
        (function calls(c) {
          if (ts.isCallExpression(c)) {
            const nm = calleeName(c.expression);
            if (nm) fileClosers.push({ name: nm, args: c.arguments.map((g) => g.getText(sf)).join(',') });
          }
          ts.forEachChild(c, calls);
        })(x.body);
      } else if (x) {
        const nm = calleeName(x);
        if (nm) fileClosers.push({ name: nm, args: null });
      }
    }
    ts.forEachChild(n, scan);
  })(sf);

  /** Whether a call of `name` with these argument texts closes a modal. */
  const closesModal = (name, args) => modal && !!name && (
    CLOSE_NAME.test(name)
    || (OPEN_SETTER.test(name) && args[0] === 'false')
    || fileClosers.some((c) => c.name === name && (c.args === null || c.args === args.join(','))));

  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const ev = (kind, node, label) => ({ kind, pos: node.getStart(sf), line: line(node), text: label ?? node.getText(sf).replace(/\s+/g, ' ').slice(0, 80) });

  /** The function a call `name(...)` at `at` names, by lexical scope in this file. */
  function resolveLocal(name, at) {
    for (let n = at.parent; n; n = n.parent) {
      const stmts = ts.isBlock(n) || ts.isSourceFile(n) ? n.statements
        : (isFn(n) && n.body && ts.isBlock(n.body)) ? n.body.statements : null;
      if (!stmts) continue;
      for (const s of stmts) {
        if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s;
        if (ts.isVariableStatement(s)) {
          for (const d of s.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer
              && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) return d.initializer;
          }
        }
      }
    }
    return null;
  }

  // ---- path walk -------------------------------------------------------------
  // A path is { ev: Event[], done: boolean }. `seq(a, bs)` appends each of bs to a.
  const cap = (paths) => {
    if (paths.length <= MAX_PATHS) return paths;
    // Too many forks: merge into one path, which can only over-report.
    return [{ ev: paths.flatMap((p) => p.ev), done: paths.every((p) => p.done) }];
  };
  const then = (prefix, nexts) => cap(prefix.flatMap((p) => (p.done ? [p] : nexts.map((q) => ({ ev: [...p.ev, ...q.ev], done: q.done })))));
  const EMPTY = () => [{ ev: [], done: false }];

  function fnPaths(fn, depth, stack) {
    if (!fn.body) return EMPTY();
    if (ts.isBlock(fn.body)) return blockPaths(fn.body.statements, depth, stack).map((p) => ({ ev: p.ev, done: false }));
    return exprPaths(fn.body, depth, stack);
  }

  function blockPaths(stmts, depth, stack) {
    let paths = EMPTY();
    for (const s of stmts) paths = then(paths, stmtPaths(s, depth, stack));
    return paths;
  }

  function stmtPaths(s, depth, stack) {
    if (ts.isBlock(s)) return blockPaths(s.statements, depth, stack);
    if (ts.isIfStatement(s)) {
      const c = exprPaths(s.expression, depth, stack);
      const a = stmtPaths(s.thenStatement, depth, stack);
      const b = s.elseStatement ? stmtPaths(s.elseStatement, depth, stack) : EMPTY();
      return then(c, [...a, ...b]);
    }
    if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) {
      const e = s.expression ? exprPaths(s.expression, depth, stack) : EMPTY();
      return e.map((p) => ({ ev: p.ev, done: true }));
    }
    if (ts.isTryStatement(s)) {
      const t = blockPaths(s.tryBlock.statements, depth, stack);
      const c = s.catchClause ? blockPaths(s.catchClause.block.statements, depth, stack) : [];
      const body = [...t, ...c];
      return s.finallyBlock ? then(body.map((p) => ({ ...p, done: false })), blockPaths(s.finallyBlock.statements, depth, stack)) : body;
    }
    if (ts.isSwitchStatement(s)) {
      const c = exprPaths(s.expression, depth, stack);
      const arms = s.caseBlock.clauses.flatMap((cl) => blockPaths(cl.statements, depth, stack));
      return then(c, [...arms, ...EMPTY()]);
    }
    if (ts.isForStatement(s) || ts.isForOfStatement(s) || ts.isForInStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)) {
      // Zero or one pass; a `return` inside still ends the path.
      const head = EMPTY();
      const body = stmtPaths(s.statement, depth, stack);
      return then(head, [...body, ...EMPTY()]);
    }
    if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) return EMPTY();
    return exprPaths(s, depth, stack);
  }

  /** Events of an expression (or a simple statement), forked only by inlined calls. */
  function exprPaths(node, depth, stack) {
    let paths = EMPTY();
    const add = (e) => { paths = paths.map((p) => (p.done ? p : { ev: [...p.ev, e], done: false })); };
    (function walk(n) {
      if (n !== node && isFn(n)) return; // runs later, not in this press
      if (ts.isCallExpression(n)) {
        ts.forEachChild(n, walk);
        const name = calleeName(n.expression);
        const callee = n.expression;
        if (ts.isPropertyAccessExpression(callee) && (name === 'push' || name === 'replace')
          && ts.isIdentifier(callee.expression) && routers.has(callee.expression.text)) add(ev('nav', n));
        else if (ts.isPropertyAccessExpression(callee) && (name === 'assign' || name === 'replace')
          && /(^|\.)location$/.test(callee.expression.getText(sf))) add(ev('nav', n));
        else if (name === 'setPlayerExpanded' && isFalse(n.arguments[0])) add(ev('closePlayer', n));
        else if (name === 'preventDefault') add(ev('prevent', n));
        else {
          // A same-file function is walked; one whose walk finds nothing (it closes
          // through a store, say) still counts by its name.
          let inlined = false;
          if (ts.isIdentifier(callee) && depth < MAX_INLINE) {
            const fn = resolveLocal(name, n);
            if (fn && !stack.includes(fn)) {
              const inner = fnPaths(fn, depth + 1, [...stack, fn]);
              if (inner.some((p) => p.ev.length)) {
                paths = then(paths, inner.map((p) => ({ ev: p.ev, done: false })));
                inlined = true;
              }
            }
          }
          if (!inlined && closesModal(name, n.arguments.map((g) => g.getText(sf)))) add(ev('closeModal', n));
        }
        return;
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isLocationTarget(n.left)) {
        ts.forEachChild(n, walk);
        add(ev('nav', n));
        return;
      }
      ts.forEachChild(n, walk);
    })(node);
    return paths;
  }

  // ---- roots -----------------------------------------------------------------
  const findings = [];
  const seen = new Set();
  const report = (root, paths) => {
    for (const p of paths) {
      const navs = p.ev.filter((e) => e.kind === 'nav');
      const closes = p.ev.filter((e) => e.kind === 'closePlayer' || e.kind === 'closeModal');
      for (const nv of navs) {
        for (const cl of closes) {
          const key = `${nv.pos}:${cl.pos}`;
          if (seen.has(key)) continue;
          seen.add(key);
          findings.push({ file, line: nv.line, nav: nv.text, close: cl.text, closeLine: cl.line, closeKind: cl.kind, root });
        }
      }
    }
  };

  (function visit(n) {
    // A <Link onClick>: the handler's paths, then the Link's own push unless prevented.
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'Link') {
      const attr = n.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'onClick');
      const init = attr?.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : null;
      let fn = null;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) fn = init;
      else if (init && ts.isIdentifier(init)) fn = resolveLocal(init.text, init);
      const hrefAttr = n.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'href');
      const linkNav = ev('nav', n, `<Link href=${hrefAttr?.initializer ? hrefAttr.initializer.getText(sf) : '?'}>`);
      if (fn) {
        const paths = fnPaths(fn, 0, [fn]).map((p) => (p.ev.some((e) => e.kind === 'prevent') ? p : { ev: [...p.ev, linkNav], done: p.done }));
        report('Link onClick', paths);
      } else if (init && (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init)) && closesModal(calleeName(init), [])) {
        // `onClick={onClose}`: the press IS the close, and the Link pushes after it.
        report('Link onClick', [{ ev: [ev('closeModal', init), linkNav], done: false }]);
      }
    }
    if (isFn(n)) report(fnLabel(n), fnPaths(n, 0, [n]));
    ts.forEachChild(n, visit);
  })(sf);

  function fnLabel(fn) {
    if (fn.name) return fn.name.getText(sf);
    const p = fn.parent;
    if (p && ts.isVariableDeclaration(p)) return p.name.getText(sf);
    if (p && ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) return p.parent.name.getText(sf);
    return `function at line ${line(fn)}`;
  }

  return { modal, findings };
}

/** Whether the file's JSX holds a `<ModalShell>`. */
function rendersModalShell(sf) {
  let found = false;
  (function scan(n) {
    if (found) return;
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === 'ModalShell') found = true;
    else ts.forEachChild(n, scan);
  })(sf);
  return found;
}

// ---- the tree ------------------------------------------------------------------

function listSources(root) {
  const out = [];
  for (const top of ['app', 'components', 'lib']) {
    const dir = join(root, top);
    if (!existsSync(dir)) continue;
    (function walk(d) {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p); continue; }
        if (/\.(tsx|ts)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
      }
    })(dir);
  }
  return out;
}

function resolveImport(root, fromFile, spec) {
  let base;
  if (spec.startsWith('@/')) base = join(root, spec.slice(2));
  else if (spec.startsWith('.')) base = join(dirname(fromFile), spec);
  else return null;
  for (const ext of ['', '.tsx', '.ts', `${sep}index.tsx`, `${sep}index.ts`]) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

/**
 * Which files render inside a `<ModalShell>`: each file that renders one, and,
 * transitively, each file whose component such a file renders INSIDE the
 * `<ModalShell>` element (or anywhere, for a file that is itself inside one).
 */
export function modalScope(root, files) {
  const parsed = new Map(files.map((f) => [f, ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)]));
  const importsOf = (sf, f) => {
    const m = new Map();
    for (const s of sf.statements) {
      if (!ts.isImportDeclaration(s) || !s.importClause) continue;
      const to = resolveImport(root, f, s.moduleSpecifier.text);
      if (!to) continue;
      const c = s.importClause;
      if (c.name) m.set(c.name.text, to);
      if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) m.set(el.name.text, to);
    }
    return m;
  };
  const tagsIn = (sf, node) => {
    const tags = new Set();
    (function scan(n) {
      if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) tags.add(n.tagName.getText(sf).split('.')[0]);
      ts.forEachChild(n, scan);
    })(node);
    return tags;
  };
  const inModal = new Set();
  const queue = [];
  for (const [f, sf] of parsed) {
    if (!rendersModalShell(sf)) continue;
    inModal.add(f);
    const imps = importsOf(sf, f);
    (function scan(n) {
      if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === 'ModalShell') {
        for (const t of tagsIn(sf, n)) { const to = imps.get(t); if (to) queue.push(to); }
        return;
      }
      ts.forEachChild(n, scan);
    })(sf);
  }
  while (queue.length) {
    const f = queue.shift();
    if (inModal.has(f) || !parsed.has(f)) continue;
    inModal.add(f);
    const sf = parsed.get(f);
    const imps = importsOf(sf, f);
    for (const t of tagsIn(sf, sf)) { const to = imps.get(t); if (to && !inModal.has(to)) queue.push(to); }
  }
  return inModal;
}

/** Every finding in the tree under `root` (app/, components/, lib/). */
export function analyzeTree(root) {
  const files = listSources(root);
  const scope = modalScope(root, files);
  const findings = [];
  for (const f of files) {
    const rel = relative(root, f).split(sep).join('/');
    const { findings: fs } = analyzeSource(readFileSync(f, 'utf8'), { file: rel, inModal: scope.has(f) });
    findings.push(...fs);
  }
  return {
    files: files.length,
    sources: files.map((f) => relative(root, f).split(sep).join('/')),
    modalFiles: [...scope].map((f) => relative(root, f).split(sep).join('/')).sort(),
    findings,
  };
}

// ---- literal targets -------------------------------------------------------------

/** Stands for a `${…}` in a template target. */
export const HOLE = '\u0000';

/** The text of a string the source spells out, or a same-file `const X = '…'`. */
function literalText(sf, expr) {
  if (!expr) return null;
  if (ts.isJsxExpression(expr)) return literalText(sf, expr.expression);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  // `/clip/${id}`: each `${…}` becomes HOLE, which matches one segment.
  if (ts.isTemplateExpression(expr)) return expr.head.text + expr.templateSpans.map((s) => HOLE + s.literal.text).join('');
  if (ts.isIdentifier(expr)) {
    let found = null;
    (function scan(n) {
      if (found !== null) return;
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === expr.text && n.initializer
        && (ts.isStringLiteral(n.initializer) || ts.isNoSubstitutionTemplateLiteral(n.initializer))
        && n.parent && (n.parent.flags & ts.NodeFlags.Const)) found = n.initializer.text;
      else ts.forEachChild(n, scan);
    })(sf);
    return found;
  }
  return null;
}

/**
 * Every in-app address the source names literally: a `<Link href>` or `<a href>`,
 * a `router.push/replace(…)`, `location.assign/replace(…)` or `location.href = …`.
 * Returns `{ file, line, target, how }`; only targets that start with one `/`.
 */
export function literalTargets(text, file = 'x.tsx') {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const keep = (t, node, how) => { if (typeof t === 'string' && /^\/(?!\/)/.test(t)) out.push({ file, line: line(node), target: t, how }); };
  (function visit(n) {
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && ['Link', 'a'].includes(n.tagName.getText(sf))) {
      const h = n.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(sf) === 'href');
      if (h?.initializer) keep(literalText(sf, h.initializer), n, `<${n.tagName.getText(sf)} href>`);
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text;
      const obj = n.expression.expression.getText(sf);
      if ((m === 'push' || m === 'replace') && /(^|\.)router$/i.test(obj)) keep(literalText(sf, n.arguments[0]), n, `${obj}.${m}`);
      if ((m === 'assign' || m === 'replace') && /(^|\.)location$/.test(obj)) keep(literalText(sf, n.arguments[0]), n, `location.${m}`);
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && /^(window\.|document\.)?location(\.href)?$/.test(n.left.getText(sf)) && n.left.getText(sf) !== 'location') {
      keep(literalText(sf, n.right), n, 'location.href =');
    }
    ts.forEachChild(n, visit);
  })(sf);
  return out;
}

/**
 * The addresses the app answers: each `app/**​/page.tsx` and `route.ts` folder
 * (a `[x]` segment matches one segment, `[...x]`/`[[...x]]` the rest, a `(group)`
 * folder adds none), and each file in `public/`. Returns a matcher.
 */
export function routeMatcher(root) {
  const routes = [];
  const appDir = join(root, 'app');
  (function walk(d, segs) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        if (name.startsWith('_') || name.startsWith('@')) continue;
        walk(p, /^\(.*\)$/.test(name) ? segs : [...segs, name]);
      } else if (/^(page|route)\.(tsx|ts|jsx|js)$/.test(name)) routes.push(segs);
    }
  })(appDir, []);
  const publicFiles = new Set();
  const pub = join(root, 'public');
  if (existsSync(pub)) {
    (function walk(d, rel) {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p, `${rel}/${name}`);
        else publicFiles.add(`${rel}/${name}`);
      }
    })(pub, '');
  }
  return matcherFor(routes, publicFiles);
}

/** The matcher for a route list (`[['npub', '[npub]'], …]`) and public file paths. */
export function matcherFor(routes, publicFiles) {
  publicFiles = new Set(publicFiles);
  const matchSegs = (route, parts) => {
    for (let i = 0; i < route.length; i++) {
      const r = route[i];
      if (/^\[\[\.\.\..+\]\]$/.test(r)) return true;
      if (/^\[\.\.\..+\]$/.test(r)) return parts.length > i;
      if (i >= parts.length) return false;
      if (/^\[.+\]$/.test(r) || parts[i] === HOLE) continue;
      if (parts[i].includes(HOLE)) return false;
      if (decodeURIComponent(r) !== decodeURIComponent(parts[i])) return false;
    }
    return route.length === parts.length;
  };
  return {
    count: routes.length,
    matches(target) {
      const path = target.split(/[?#]/)[0];
      if (publicFiles.has(path)) return true;
      const parts = path.split('/').filter(Boolean);
      return routes.some((r) => matchSegs(r, parts));
    },
  };
}
