// Run after `next build`, by hand or by `npm run e2e:weakstart`: no server
// function may carry the build's own cache.
//
// `next build` reads each route's code to list the files its function needs. A
// `readFileSync` whose folder is a variable makes it list all of `.next`, the
// webpack cache too. The build is green, and then Vercel refuses the deploy:
// `/sw.js` was 4.79 GB, limit 250 MB, and alpha and beta stayed on the old build
// (#1021, 2026-12-22). A fresh build has only a few small files in
// `.next/cache`, so the SIZE looks right here: this looks at the NAMES.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('.next/server');
const lists = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.nft.json'));
const bad = lists.flatMap((f) => {
  const { files } = JSON.parse(readFileSync(path.join(root, f), 'utf8'));
  const cache = files.map((x) => path.relative('.', path.resolve(root, path.dirname(f), x))).filter((x) => x.startsWith('.next/cache/'));
  return cache.length ? [`${f}: ${cache.slice(0, 3).join(', ')}`] : [];
});
if (!lists.length || bad.length) {
  console.error(lists.length ? `These functions carry the build cache, and Vercel refuses the deploy:\n  ${bad.join('\n  ')}` : 'No .nft.json in .next/server: run `npm run build` first.');
  process.exit(1);
}
console.log(`${lists.length} server functions, none with the build cache.`);
