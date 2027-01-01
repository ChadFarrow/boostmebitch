// Resolve hook so a Node test can import the SHIPPING browser modules.
//
// The app is bundled by webpack, which resolves extensionless specifiers and
// the `@/` alias. Node's ESM resolver does neither, which is exactly why
// scripts/import-free.mjs exists and why every check:* script is limited to
// import-free leaves. This hook is the narrow exception a wiring test needs: it
// ONLY appends an extension and expands `@/`, so the module graph it builds is
// the same one webpack builds. It resolves nothing webpack would not.
// It is for e2e ONLY. A check:* script must keep importing an import-free leaf
// under plain `node --experimental-strip-types`: that constraint is what stops
// a pinned module quietly acquiring dependencies, and a resolver that hides the
// problem would take the guarantee away from every one of them.
//
// Registered by the script that uses it:
//   import { register } from 'node:module';
//   register('./e2e-resolve-hook.mjs', import.meta.url);
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path, { dirname } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const EXTS = ['.ts', '.tsx', '.mjs', '.js', '/index.ts', '/index.tsx'];

export async function resolve(specifier, context, next) {
  // `./pool.ts?2` is a second copy of that module, as a second page load has.
  const [name, again] = specifier.split('?');
  const copy = (url) => (again ? `${url}?${again}` : url);
  let spec = name;
  if (spec.startsWith('@/')) spec = pathToFileURL(path.join(ROOT, spec.slice(2))).href;
  const isRel = spec.startsWith('./') || spec.startsWith('../');
  if (isRel || spec.startsWith('file:')) {
    const base = isRel
      ? path.resolve(path.dirname(fileURLToPath(context.parentURL)), spec)
      : fileURLToPath(spec);
    if (!statSync(base, { throwIfNoEntry: false })?.isFile()) { // a folder too: its index
      for (const ext of EXTS) {
        if (existsSync(base + ext)) return next(copy(pathToFileURL(base + ext).href), context);
      }
    }
    return next(copy(pathToFileURL(base).href), context);
  }
  // Next ships this entry with no `exports` map, so Node wants the file's own name.
  if (specifier === 'next/server') return next('next/server.js', context);
  return next(specifier, context);
}

/** Node strips types from a `.ts` file and knows no `.tsx`. `lib/nostr/discover.ts`
 *  reaches one (`lib/format.tsx`), so TypeScript transpiles those, as Next does. */
export async function load(url, context, next) {
  if (!url.endsWith('.tsx')) return next(url, context);
  const { default: ts } = await import('typescript');
  const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
