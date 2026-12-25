// A weak signal, and a new deploy, in front of ONE production build: a proxy on this
// machine that `e2e:weakstart` opens the app through. It is a proxy and not CDP's network
// emulation because that never reaches the service worker's own requests (docs/downloads.md).
//
// THE SIGNAL. `net.signal` is what every request meets: `'good'`, `'cut'` (each connection
// drops at once), `'never'` (taken, never answered) or a number of ms to the first byte.
// A change of signal drops the requests that still hang, as a phone's radio does.
// `net.block` is a RegExp: a path it matches drops on any signal.
//
// THE DEPLOY. `net.deploy(n)` answers as another deploy of the app would, with no second
// build: each file under `/_next/static/` gets another address, `/sw.js` another version and
// the payloads another build id, and the addresses of the deploy before answer 404. The
// names keep their LENGTH, so nothing that counts bytes in a payload breaks. A `dpl`
// deploy is Vercel's usual one: the files are the same, only `?dpl=` in the page changes.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { FENCE_PATH } from './no-public-relays.mjs';

const TEXT = /^(text\/|application\/javascript|application\/json)/;

export async function weakNet(app, { sw = null } = {}) {
  const origin = new URL(app).origin;
  const buildId = readFileSync(new URL('../.next/BUILD_ID', import.meta.url), 'utf8').trim();
  // Never the build's own last character: with it, one deploy had the id of the build
  // itself, and the worker took its pages for its own (a build id that ends in 1 or 2).
  const ids = [...'0123456789'].filter((c) => c !== buildId.at(-1)).map((c) => buildId.slice(0, -1) + c);
  let n = 0;
  let dpl = false;
  let signal = 'good';
  let block = null;
  /** Requests that wait for their first byte. A change of signal drops them. */
  const waiting = new Set();
  const log = [];

  const name = (kind) => (n && !dpl ? kind.slice(0, -1) + n : kind);
  /** The page's or a file's text, as deploy `n` would have written it. */
  const asDeploy = (text) => {
    if (!n) return text;
    if (dpl) return text.replace(/((?:src|href)="\/_next\/static\/[^"?]+)"/g, `$1?dpl=dpl_${n}"`);
    return text
      .replace(/static\/(chunks|css|media)\//g, (_, k) => `static/${name(k)}/`)
      .replaceAll(buildId, ids[n]);
  };
  /** The address on the server of an address of this deploy, or null: not a file of it. */
  const upstream = (path) => {
    const m = /^\/_next\/static\/([^/]+)\/(.*)$/.exec(path);
    if (!m) return path;
    const kind = ['chunks', 'css', 'media'].find((k) => name(k) === m[1]);
    return kind ? `/_next/static/${kind}/${m[2]}` : null;
  };

  const answer = (req, res) => {
    // Origin-form paths only, and only to the app: anything else is an open proxy.
    const path = req.url?.startsWith('/') && !req.url.startsWith('//') ? upstream(req.url) : undefined;
    if (path === undefined) { req.socket.destroy(); return; }
    if (path === null) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not in this deploy'); return; }
    const headers = { ...req.headers, 'accept-encoding': 'identity' };
    const up = http.request(origin + path, { method: req.method, headers }, (r) => {
      const h = { ...r.headers };
      const type = String(h['content-type'] ?? '');
      const isSw = path === '/sw.js';
      if (!TEXT.test(type) || (!n && !(isSw && sw))) { res.writeHead(r.statusCode, h); r.pipe(res); return; }
      const parts = [];
      r.on('data', (d) => parts.push(d));
      r.on('end', () => {
        let body = asDeploy(Buffer.concat(parts).toString('utf8'));
        if (isSw) {
          const version = /const VERSION = "([^"]+)"/.exec(body)?.[1];
          if (sw) body = asDeploy(sw).replace(/const VERSION = "[^"]+"/, `const VERSION = "${version}"`);
          if (n) body = body.replaceAll(`"${version}"`, `"${version}-d${n}"`);
        }
        if (h.link) h.link = asDeploy(String(h.link));
        delete h['content-length'];
        res.writeHead(r.statusCode, h);
        res.end(body);
      });
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  };

  const server = http.createServer((req, res) => {
    if (req.url === FENCE_PATH) { answer(req, res); return; }
    log.push({ at: Date.now(), path: req.url, dest: req.headers['sec-fetch-dest'] ?? '', signal });
    if (signal === 'cut' || block?.test(req.url)) { req.socket.destroy(); return; }
    if (signal === 'good') { answer(req, res); return; }
    const w = { socket: req.socket, timer: null };
    waiting.add(w);
    const done = () => { clearTimeout(w.timer); waiting.delete(w); };
    res.on('close', done);
    if (typeof signal === 'number') w.timer = setTimeout(() => { waiting.delete(w); answer(req, res); }, signal);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    get signal() { return signal; },
    set signal(v) {
      signal = v;
      for (const w of [...waiting]) { clearTimeout(w.timer); w.socket.destroy(); }
      waiting.clear();
      if (v === 'cut') server.closeAllConnections();
    },
    set block(re) { block = re; },
    deploy(next, opts = {}) { n = next; dpl = !!opts.dpl; },
    close() { server.closeAllConnections(); server.close(); },
  };
}
