import { NextResponse, type NextRequest } from 'next/server';

// THE SCRIPT-SRC CSP, set per request because its nonce must be new each time
// (#877). This origin can hold a signing key, an NWC spending string and a
// Spark wallet seed, and every one of them is readable by script that runs
// here (lib/nostr/local-key-store.ts, "What is NOT covered"). So the one
// defence that matters is that no script runs here except the app's own:
//
//   'nonce-…'           Next reads it from the REQUEST header set below and
//                       puts it on every <script> it renders; app/layout.tsx
//                       reads `x-nonce` for the FOUC blocker, the one inline
//                       script of ours.
//   'strict-dynamic'    a script that carries the nonce may load others: the
//                       chunks Next loads on navigation, and Google Identity
//                       Services, which lib/nostr/google-auth.ts adds with
//                       createElement('script'). A parser-inserted script
//                       without the nonce — what an HTML injection writes —
//                       does not run, and neither does an inline handler
//                       (`onerror=`) or a `javascript:` URL.
//   'wasm-unsafe-eval'  the Spark SDK compiles WebAssembly. It allows
//                       WebAssembly only, never eval() or new Function().
//   'self' https://accounts.google.com
//                       read only by a browser that predates 'strict-dynamic'
//                       (CSP level 2); a CSP3 browser ignores both.
//   'unsafe-eval'       in `next dev` ONLY: React Refresh evaluates modules.
//                       A production build has none; `e2e:csp` proves it on
//                       `next start`.
//
// No 'unsafe-inline': no measured need. worker-src is set because a worker
// otherwise falls back to script-src, where 'strict-dynamic' ignores 'self':
// /sw.js is the service worker, and canvas-confetti and hls.js start workers
// from blob: URLs.
//
// The other four directives are the ones next.config.mjs sets for every path;
// they are repeated here so a page carries ONE policy, not two. Paths this
// middleware does not match (API routes, files, feeds, and any 404 among them)
// get next.config.mjs's header, whose `script-src 'none'` runs no script at
// all: a 404 there still renders the app shell, so it must never hydrate.
//
// What this does NOT do: connect-src stays open (the app talks to any relay,
// feed host and LNURL server by design), so script that does run can still
// send data out. This stops script from running; it does not cage it.
// docs/security.md, "Response headers and CSP".

const IS_DEV = process.env.NODE_ENV === 'development';

/** 128 random bits, base64: what Next's nonce parser accepts (`[A-Za-z0-9+/_-]+={0,2}`). */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function contentSecurityPolicy(nonce: string, dev = IS_DEV): string {
  const script = [
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    "'wasm-unsafe-eval'",
    "'self'",
    'https://accounts.google.com',
    ...(dev ? ["'unsafe-eval'"] : []),
  ].join(' ');
  return [
    `script-src ${script}`,
    "worker-src 'self' blob:",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
}

export function middleware(req: NextRequest) {
  const nonce = newNonce();
  const csp = contentSecurityPolicy(nonce);
  const requestHeaders = new Headers(req.headers);
  // Next finds the nonce here, in the request's CSP header.
  requestHeaders.set('content-security-policy', csp);
  requestHeaders.set('x-nonce', nonce);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = {
  matcher: [
    {
      // HTML pages only. Not: API routes, Next's own files, the feed files,
      // .well-known, and any path whose last segment has a dot (sw.js,
      // manifest.json, icons, robots.txt). Those get next.config.mjs's
      // header, whose `script-src 'none'` is what makes skipping them safe: a
      // 404 there renders the whole app, and with no script policy it ran.
      // The router's RSC prefetch is a payload, not a document, so it needs no
      // nonce. A document prefetch (`Purpose: prefetch`) is NOT skipped: a
      // browser that later shows that document would show it under
      // `script-src 'none'`, a page that never hydrates.
      source: '/((?!api/|_next/|feeds/|\\.well-known/|[^?]*\\.[^/?]+$).*)',
      missing: [{ type: 'header', key: 'next-router-prefetch' }],
    },
  ],
};
