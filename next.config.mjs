import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * An id that changes once per deploy and not per request.
 *
 * Read by `lib/build-id.ts` and used for nothing but the service worker's cache
 * names, whose `activate` deletes every cache that is not the current build's.
 * `env` is inlined by Next at COMPILE time, so the value baked into the bundle
 * is the one this build computed — which is what makes it stable across every
 * request and every instance of one deploy.
 *
 * The Vercel commit SHA is preferred for exactly that reason: it is identical
 * for every instance. The timestamp covers a local `next build`, where each
 * build genuinely is a new one.
 */
const BUILD_ID =
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || `local-${Date.now().toString(36)}`;

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  // Pin the workspace root so Next doesn't pick up an unrelated lockfile elsewhere
  // on disk (the parent dir has a bun.lock that's nothing to do with this app).
  outputFileTracingRoot: __dirname,
  // NO `images.remotePatterns`. It held `{ protocol: 'https', hostname: '**' }`,
  // which turned `/_next/image` into an open image proxy for the entire web:
  // anyone could call `/_next/image?url=https://any-host/...` and have this
  // server fetch it, optimize it, and serve it back from this domain, cached on
  // our CDN and billed to us.
  //
  // Three reasons it had to go, and none of them cost anything:
  //   1. It's a server-side fetch to an attacker-chosen host that bypasses
  //      `safeFetch` entirely — the guard every other outbound fetch of a
  //      remote URL goes through, precisely to re-validate each redirect hop.
  //   2. It feeds attacker-supplied bytes into sharp/libvips, which has carried
  //      high-severity CVEs. Without the wildcard, the only thing the
  //      `/_next/image` pipeline ever decodes is our own `public/hero.jpg`.
  //      **That is a statement about THIS pipeline and nothing more — it is not
  //      a claim that sharp is unreachable from untrusted bytes.** It isn't:
  //      `app/api/art/route.ts` hands sharp a body fetched from a feed-supplied
  //      URL on every cover it resizes, which is the app's single busiest
  //      route. An earlier version of this comment said "the only thing that
  //      decoder ever sees is our own hero.jpg" full stop, which reads as
  //      exactly the licence to leave a sharp advisory unpatched that the art
  //      route makes unsafe. **Keep `sharp` current on its own merits.**
  //   3. It was never used. The app has exactly ONE <Image>, in app/layout.tsx,
  //      with `src="/hero.jpg"` — a local file. Local images under /public need
  //      no remotePatterns. Every REMOTE image in this app (podcast artwork,
  //      profile avatars, live-block covers) deliberately renders through a
  //      bare <img> because the host is arbitrary, which is exactly why the
  //      allowlist was empty of real consumers.
  //
  // If a remote host ever genuinely needs optimizing, add that ONE hostname
  // here. Never restore the `**` wildcard.
  //
  // The block below is deliberately format-only and carries NO `remotePatterns`
  // key, so everything above still holds: the only thing the sharp/libvips
  // decoder ever sees is our own public/hero.jpg.
  images: {
    // Next's default is `['image/webp']` — AVIF is NOT served unless it's named
    // here, even when the browser's Accept header offers it. The hero is the
    // LCP element on every route (app/layout.tsx renders it `fill priority` in
    // the ROOT layout), so this is the one image where the format matters.
    // Order is preference order: AVIF first, WebP for browsers that refuse it.
    //
    // Measured against a real production server (`next build && next start`),
    // public/hero.jpg at w=1920, bytes actually served:
    //
    //     q=75   webp 118,462   avif  97,008   → AVIF 18% smaller
    //     q=60   webp  97,686   avif  53,224   → AVIF 45% smaller
    //     q=40   webp  74,306   avif  24,565   → AVIF 66% smaller
    //
    // Combined with the hero's own `quality={40}`, the LCP element went from
    // 118,462 bytes (the pre-change default: webp at q=75) to 24,565 — a 79%
    // reduction. Browsers without AVIF get the 74,306-byte WebP, still 37%
    // better than before.
    //
    // MEASURE AGAINST A PRODUCTION SERVER, not against sharp directly. Encoding
    // this image with sharp's own default AVIF options suggested AVIF was 47%
    // LARGER than WebP at q=75 — the opposite of what Next actually ships,
    // because Next drives the encoder with its own effort/quality settings.
    // A local sharp benchmark is not evidence about this pipeline.
    formats: ['image/avif', 'image/webp'],
  },
  // Which user agents get the Open Graph tags in the `<head>`.
  //
  // Next 15 STREAMS metadata: `generateMetadata` runs while the shell is
  // already flushing, so for an ordinary user agent the `<meta>` tags land in
  // the BODY and the browser hoists them. Only a user agent matching Next's
  // built-in list gets a blocking render with the tags in the head. Measured on
  // the production deploy, same URL, one request each:
  //
  //     UA `Twitterbot/1.0`   og:title at byte  5761, </head> at 7398  → in head
  //     UA curl's default     og:title at byte 22251, </head> at 4024  → in body
  //
  // A link-preview fetcher reads the head and stops. So a boost note's
  // `?podcast=&episode=` deep link unfurled as a blank card with the hostname
  // for its title — in jumble, whose fetcher is `scout.jumble.social`; calling
  // that service directly returned `title: null, description: null, image:
  // null` beside our favicon, which is what "reached the site, read the wrong
  // part" looks like. Clients whose fetcher sends a listed UA were unaffected
  // the whole time, which is what made it look like one client's bug.
  //
  // The setting REPLACES Next's list rather than extending it, so the built-in
  // pattern is copied verbatim (from
  // `next/dist/shared/lib/router/utils/html-bots.js`, Next 15.5.20) and the
  // generic-fetcher words are appended. **Re-copy it when Next is upgraded** —
  // dropping a bot from this list costs a preview card nobody will report.
  //
  // The appended words are safe against a real browser: no Chrome, Safari,
  // Firefox or Edge UA contains any of them. The cost of a match is a blocking
  // render — slower first byte for that request, and nothing at all for a
  // browser, which matches none of them.
  htmlLimitedBots:
    /[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|SkypeUriPreview|Yeti|googleweblight|bot|crawler|spider|preview|unfurl|scout|curl|wget|axios|undici|node-fetch|got |okhttp|python-requests|aiohttp|go-http-client|java\/|libwww|httpx/i,
  // `/playlist` was a 404 (Chad, 2026-12-19: "let us add the S just to be safe"). Next keeps
  // the query. The source is this ONE address: never a pattern, which could catch
  // `/playlists/make` or a published feed under `/feeds`, that other apps read for good.
  async redirects() {
    return [{ source: '/playlist', destination: '/playlists', permanent: true }];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // HSTS. Vercel sets this automatically on *.vercel.app but NOT on a
          // custom apex, which is where this app actually serves from — so
          // without it the canonical domain had no HSTS at all. Two years,
          // subdomains included: no subdomain of ours should be reachable over
          // plain http either. No `preload` — that's a one-way door and belongs
          // in a deliberate submission, not a config edit.
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains',
          },
          // COOP, and it MUST be `same-origin-allow-popups`, not `same-origin`.
          // Google Sign-In runs through GIS's popup (`initTokenClient` in
          // lib/nostr/google-auth.ts), and the popup reports its result back
          // through the opener relationship. Plain `same-origin` severs that,
          // so sign-in would hang on a popup that never answers — Google's own
          // guidance says to use the allow-popups form for exactly this. The
          // variant still cuts off any window a THIRD party opens us in, which
          // is the part worth having.
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
          // Deliberately NO Cross-Origin-Resource-Policy. `.well-known/nostr.json`
          // exists to be read cross-origin (NIP-05 verification, by every Nostr
          // client) and sends `Access-Control-Allow-Origin: *` on purpose. CORP
          // is scoped to no-cors subresource loads so it shouldn't reach a CORS
          // fetch, but
          // the upside here is near zero (this app serves no sensitive
          // subresources to embed) and the downside is silently breaking a
          // verification path we can only observe from other people's clients.
          // Clipboard intentionally untouched: the Amber signer reads and the
          // Share button writes via same-origin JS, covered by the default
          // `self` allowlist.
          // Beyond the three sensors: on an origin that holds a spending
          // credential, the Payment Request API and the hardware bridges (USB,
          // serial, Bluetooth, MIDI) are surfaces injected script could reach
          // and nothing here uses — grep confirmed before each was added.
          // The camera is `self`: the sign-in sheet scans a bunker:// QR code
          // with it (docs/signers.md), after a tap, and no frame may.
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), midi=(), hid=()',
          },
          // The policy for every path that is NOT an HTML page of the app:
          // API routes, Next's files, feeds, /sw.js, .well-known. The pages
          // get theirs from middleware.ts, which sets the script-src (a nonce
          // per request, 'strict-dynamic') and repeats these four directives,
          // and its header replaces this one, so a page carries ONE policy
          // (`e2e:csp` reads the raw headers on `next start`; on Vercel, one
          // CSP line per page was read on the preview with curl). Keep the
          // four in step.
          //
          // `script-src 'none'` HERE IS LOAD-BEARING. A missing path that the
          // middleware skips (`/index.html`, `/x.png`, `/api/x`, `/feeds/x`)
          // still renders app/not-found.tsx inside the root layout — the
          // player, the dock, the wallet host — and its links are client
          // transitions. Without a script-src here, one crafted link loaded the
          // whole app with no script policy and kept the user in that document
          // while they signed in and opened the wallet. With 'none' that 404
          // runs no script, its links are plain navigations onto a page that
          // has a nonce, and nothing that is not an HTML page needs script:
          // JSON, images, RSS and RSC payloads ignore a document policy, and
          // /sw.js calls no importScripts (`e2e:csp` checks it still
          // registers). If the middleware's header ever stops replacing this
          // one on pages, this line blocks every page: read the raw headers.
          //
          // The four cost nothing and close real injection vectors: base-uri
          // stops a <base> tag from repointing every relative URL, object-src
          // kills plugin embeds, frame-ancestors backs up X-Frame-Options for
          // browsers that prefer CSP, and form-action stops an injected <form>
          // posting somewhere else — the one exfiltration route that needs no
          // script at all. This app has no cross-origin form submissions:
          // every write goes through fetch to our own routes. connect-src stays
          // open on purpose (relays, feed hosts and LNURL servers are arbitrary
          // by design), so the script-src is what keeps script that could read
          // the signing key and the NWC string from running at all.
          {
            key: 'Content-Security-Policy',
            value:
              "script-src 'none'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
          },
        ],
      },
    ];
  },
};
export default nextConfig;
