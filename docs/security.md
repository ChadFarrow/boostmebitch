# Security — SSRF guard and show-notes sanitizer

Read before touching `lib/safe-fetch.ts`, `lib/safe-url-attr.ts`, `sanitizeShowNotes` in `lib/pi.ts`, `app/api/transcript`, `app/api/nostr/site-sign`, `app/api/nostr/site-stamp`, `lib/site-stamp*.ts`, `lib/site-sign-template.ts`, `lib/stamp-address.ts`, or `next.config.mjs`.

Core rules live in [`../CLAUDE.md`](../CLAUDE.md); this file holds the reasoning.

### SSRF guard (`lib/safe-fetch.ts`)

Every server-side fetch of a feed/chapter/transcript URL goes through **`safeFetch(url, init)`**, never a bare `fetch`. **Two layers**, and it takes both:

1. `assertSafeFetchUrl` — sync and pure, pinned by `check:ssrf`. Scheme, private hostnames, private IP *literals*.
2. `assertResolvedHostSafe` — resolves the hostname and re-runs the IP checks on **every address DNS returns** (any, not the first — we do not pick which one the dialer uses).

Then it **follows redirects manually, re-validating every hop** with both layers — a guard that only checks the initial URL lets a public host 302 to `http://169.254.169.254/…`, and one that only checks literals lets it 302 to a *name* that resolves there.

**The optional third argument, `hops`, only RECORDS** (#708): each redirect the call followed, `{ status, to }`, pushed when the 3xx is read. The target is checked on the next pass like every hop, so a caller reads `hops` only after the call returned (every hop passed both layers). It changes no decision and adds no request; `lib/pi.ts` reads it to tell a feed that moved with a 301/308 from one a host serves through a 302 ([`feeds.md`](feeds.md), *A feed that moved with a 301*). Its type is a local structural one, not an import, because `check:ssrf` loads this file under plain Node.

- **Layer 2 exists because layer 1 alone was bypassed by a plain DNS record, needing no attacker infrastructure at all.** `nip.io` and `localtest.me` are public wildcard resolvers, so `http://127.0.0.1.nip.io/` is an ordinary public hostname that passed every literal check and resolved to loopback. `/api/transcript` returns the body verbatim, which made that a **read** primitive, not a blind one. The old module header called DNS "out of scope"; that was true of *rebinding*, not of this.
- **Both layers share one exported `isPrivateIp`.** A denylist maintained in two places is a denylist with a hole in it.
- **IPv6 needs more than loopback/ULA/link-local.** `::7f00:1` (IPv4-compatible), `64:ff9b::a9fe:a9fe` (NAT64 → cloud metadata), `2002:7f00:1::` (6to4), `fec0::1` (site-local) and Teredo all reach somewhere private without matching those. Each **whole prefix** is refused rather than decoding its embedded IPv4 — a second address parser is a second place to get it wrong. All are deprecated or special-purpose, so nothing legitimate is lost.
- **IETF special-use IPv4 is blocked too** — `192.0.0.0/24`, the three TEST-NETs, `198.18.0.0/15`, `192.88.99.0/24`. None is routable, so none can be a real podcast host.
- **STILL OPEN: TOCTOU rebinding.** This is resolve-then-fetch, and undici resolves again when it dials, so a resolver that answers the two differently gets through. Closing it needs a custom dialer/agent pinning the validated address. Do not let the two layers read as "SSRF is solved".

- **The trailing dot is stripped before any comparison.** DNS treats `metadata.google.internal.` as identical to `metadata.google.internal`, but `.endsWith('.internal')` is **false** for it — one extra character walks past every hostname check, including the cloud-metadata one. Same for `localhost.` and `nas.local.`. Don't "simplify" the `.replace(/\.+$/, '')`.
- **Decimal/octal/hex host forms are already safe** — the WHATWG URL parser normalizes `http://2130706433/` to `127.0.0.1` before the regexes see it. Same for `0x7f000001`, `0177.0.0.1`, `127.1`, `0`, fullwidth digits, circled digits, `user:pass@` and a trailing dot. All re-verified against the shipping guard. Test before adding rules for them.
- **100.64.0.0/10 is blocked on purpose** — RFC 6598 CGNAT *and* the Tailscale range. Without it, a self-hoster running this beside a tailnet exposes every node through the feed/chapter proxies.
- Pinned by `npm run check:ssrf`. Its **ALLOWED half is as load-bearing as the BLOCKED half** — it holds boundary addresses just outside each blocked range (`100.63.255.255`, `172.32.0.1`, `223.255.255.255`) so a bypass fix can't start rejecting real podcast hosts.

**Rate-limit key:** `rateLimit` buckets on the platform-trusted `x-real-ip` / **rightmost** `x-forwarded-for` hop, never the spoofable leftmost entry. Both are still request headers, so the value is length-clamped and the bucket map has a hard ceiling with oldest-first eviction — otherwise a caller rotating that header grows a `Map` this process holds for a minute. The clamp bounds key size; it does not make a spoofed value trustworthy and is not meant to.

**And a second bucket, keyed by ROUTE alone, because the first can be walked around.** A route handler never sees the socket's peer address, so behind a bare `next start` with no proxy the header IS the identity, and rotating it lands every request in a fresh per-IP bucket. That was the only control on `/api/nostr/site-sign`, an unauthenticated signing oracle. The route bucket caps the instance's total at `limit × GLOBAL_MULTIPLIER` (20) a minute whoever is asking — 1,200 for `/api/feed`, 600 for site-sign — so rotation buys a bounded amount, not an unbounded one. The trade-off is that a flooded instance 429s honest clients too; `lib/podcast-meta.ts` files a 429 under `COULD_NOT_ASK` (uncached null, no breaker trip), so the client degrades for a minute rather than poisoning its caches. No env var and no trusted-proxy list: the ceiling holds on every deployment shape without configuration.

**`q` is in the allowlist now, under a rule of its own.** A site-published boost note quotes its summary receipt — a kind:9735 this same key signed through the second oracle below — so the note carries one `q` tag. At most ONE, and only one whose author field is the site's own pubkey: bound that way, it cannot be what the `e` refusal exists to prevent, a signed instruction from a verified identity to render some stranger's note beneath the site's words. The check is on the author field, the only thing this oracle can see; a reader that fetches the event checks the signature.

### The receipt oracle (`app/api/nostr/zap-receipt-sign`)

The second signing oracle for the site's key, and it is narrower than the first. It signs one shape, a kind:9735 summary receipt, and it never signs caller-supplied tags: it takes a kind:9734 the SENDER signed (or, for a site-published note, three bounded facts — amount, relays, refs — from which it builds and signs the 9734 itself), validates it with `validateSummaryRequest` (`lib/nostr/zap-request.ts`, pinned by `check:zapreceipt`), proves the signature with `verifyEvent`, and derives the receipt. So a caller can make the site attest a payment from their own key, or an anonymous one from the site's — the same claims a boost note already lets them make — and nothing else. The rules: `p` the site and once, `e` refused, `client` refused, `content` empty, amount whole sats at most 1,000,000, relays `wss://` at most eight, NIP-73 refs in the podcast namespace with an `i` needing its `k` and a hint needing `http(s)`, `created_at` within ±5 minutes. Same rate limit, content-type check, capped body read and 503-when-unconfigured as site-sign. What the receipt claims and does not claim is in [`money-boosts.md`](money-boosts.md).

### Response size caps (`readCappedText` / `readCappedJson` / `readCappedBytes`, in `lib/capped-body.ts`)

**The readers live in `lib/capped-body.ts`, an import-free leaf, and not beside the SSRF guard — because the browser needs them too.** They sat in `lib/safe-fetch.ts`, which imports `node:dns/promises`, so no client module could reach them, and the one third-party body the BROWSER reads — the direct LNURL fetch in `lib/v4v/lnurl-fetch.ts`, in the origin that holds the NWC spending credential — went through a bare `res.text()` while every server read was metered. It is capped at the same 256 KB `/api/lnurl` enforces now, and the Drive/Google reads in `lib/nostr/` are capped with the same helper. `safe-fetch.ts` deliberately does NOT re-export them: `check:ssrf` loads that file under plain Node, which cannot resolve an extensionless relative import. Pinned by `check:cappedbody`, including the one path that had no cap at all — a response with no stream (`res.body === null`) was buffered whole and returned unmeasured; it is now measured after the buffer and refused past the limit, the best a bodyless response allows.

**`AbortSignal.timeout(...)` caps how LONG a fetch runs, not how many bytes it returns**, and every proxied URL here comes from feed data — eight seconds of a fast upstream is hundreds of megabytes. Every drain site goes through `readCappedText`/`readCappedJson`, which stream and abort past the cap. `Content-Length` is a fast path only; it is absent on chunked responses and trivially lied about, so the running byte count is what enforces the limit. Bytes are joined *before* decoding so a multi-byte character split across chunks survives.

**`readBytesUpTo` is the third shape, and the difference from the other two is the whole point: it stops instead of refusing.** `readCappedText`/`readCappedBytes` throw past the cap, which is right when a partial body is worthless — half a feed is not a feed. A prefix is exactly what `/api/og/boost.png` wants from an animated cover: frame one sits at the front of the file, measured at 606 KB inside a 19 MB episode artwork, so it reads the prefix, **cancels the reader** (without that the rest of the body keeps arriving on a socket nobody reads) and cuts the GIF. It reports `truncated` because "the whole file, which is small" and "as much as you allowed" need different handling and a byte count cannot tell them apart. Use it only where a prefix is genuinely meaningful; everywhere else the throw is the correct behaviour.

**`readPrefixThenScan` is the fourth, and it is still capped.** It keeps `keepBytes` and reads on to `maxBytes` WITHOUT keeping the rest, to prove that a named tag (`podcast:liveItem`) appears nowhere past the cut; past `maxBytes` it throws like `readCappedBytes`. So the heap holds the prefix plus one chunk, and the ceiling bounds bytes on the wire and time. The live reads in `lib/pi.ts` use it at 8 MB kept and 32 MB in all, because a real feed reached 11.9 MB (docs/feeds.md, `/api/live-shows`). The scan is ASCII case-insensitive and carries `needle.length - 1` bytes across each seam, the cut included; a false alarm in CDATA only costs the read. Pinned by `check:livescan`.

**`readCappedBytes` is that same loop without the decode, and it is where a binary body goes.** `/api/og/boost.png` fetches a feed's cover art to draw into the boost banner, and `TextDecoder` over a PNG returns replacement characters — so the text reader is not an option there, and the tempting fallback, `res.arrayBuffer()`, buffers the whole body first and measures after, which is the exact behaviour this section exists to prevent. `readCappedText` now delegates to it: one cap, two shapes. That route pairs it with a 2 MB ceiling (real covers are 50–500 KB) and a `Content-Type` allowlist of what the rasterizer can actually decode. **An earlier version of this paragraph then claimed the bytes are "never proxied back", so an internal response that got past `safeFetch` could not be read out of it. That was wrong.** The bytes are base64'd into a data URI and drawn as an `<img>` inside the returned `ImageResponse`, so a caller can read them back as pixels. The `RASTERIZABLE` allowlist (`image/png`, `image/jpeg`, `image/jpg`, `image/gif`) narrows it to four types — it is not a text-read oracle — but it is a read primitive, not a blind write. **So there are THREE reads behind `safeFetch`, not one**: `/api/transcript` returns the body verbatim, `/api/art` returns it re-encoded, and this route returns it rendered. Nothing here is reachable while `safeFetch` holds; the point is what a successful rebind buys, and the open TOCTOU item above should be read with that in mind rather than as "blind SSRF at worst". **A fourth caller, `/api/audio-probe` (2026-11-13), returns no body at all** — it requests one byte, cancels the stream unread, and answers only the upstream status code, so what a successful rebind would buy there is a status oracle, not a read.

**A refusal BEFORE the read loop cancels the body too (`refuse`).** A declared `Content-Length` over the cap, and `readPrefixThenScan`'s empty or non-ASCII needle, used to throw with the body untouched (full-code review 2026-11-19). An unread body is not a finished one: undici keeps that connection half-open while the bytes keep arriving, so a burst of oversized answers under load held one socket each. Each early throw now goes through `refuse(res, message)`, which calls `res.body?.cancel()` first; the loop's own throw already cancelled in its `finally`. `check:cappedbody` replays six early refusals against an endless stream that records its cancel (all six fail on the old module).

**The caches were the amplifier.** `rssXmlCache` (`lib/pi.ts`) and `feedCache` (`lib/musicl-resolver.ts`) are keyed by feed-supplied URL and hold whole RSS bodies, and neither evicted — entries past TTL stopped being *served* but were never *deleted*, so distinct URLs pinned one body each for the life of the instance. Both now expire first and evict oldest-first at a ceiling, with **delete-then-set** so a refreshed entry moves to the back of the queue; re-setting an existing key keeps its original insertion position, which would put the eviction order exactly backwards.

**Fan-out caps belong on any list that came from a feed** — `lib/musicl-resolver.ts`'s publisher walk and `lib/pi.ts`'s `resolveValueTimeSplits` both lacked one. The splits cap bounds the **work**, never the array: callers read that list positionally and `splitAtPosition` walks it to decide which window covers a second, so slicing the result would move which artist a boost pays. Entries past the cap pass through unresolved instead.

**And a cap on the ITEM COUNT is not a cap on the FAN-OUT. Both of those walks shipped believing it was, and they NEST.** Capping the list decides how many entries are resolved; `Promise.all` still starts every one of them at once. `resolveValueTimeSplits` resolves up to 200 splits and each one can reach `resolveRemoteItemFromRss`, which searched up to 100 album feeds — so a single `/api/value-splits` request could open **200 × 100 concurrent `safeFetch` calls**, each admitting the 8 MB `readCappedText` ceiling. The comment at both sites said "CAP THE FAN-OUT"; both capped the list. `mapLimit` is the missing half, at `PI_FANOUT` (6) where the upstream being protected is Podcast Index, and at `FEED_FANOUT` (8) where the cost is our own memory. **The two constants answer different questions and should not be merged** — one is a courtesy to somebody else's rate limiter, the other is a bound on our own heap, and the second is deliberately looser because that walk is latency-visible: it decides which artist a boost pays, with the modal's send button disabled until it answers.

`/api/publisher` carried the same hole twice, and the two halves fail differently. Its PI half fired up to 99 concurrent `getPodcastByFeedUrl` calls with a `.catch(() => null)` on each — PI rate-limits the burst, and a swallowed 429 then reads as "PI does not hold this feed", so real children vanish from the page. That is exactly the failure `probeThenBatch` was written against. Its RSS half is a memory lever instead: every child PI missed gets an 8 MB allowance, so an unbounded pass put **~800 MB of feed text in flight from one request**. The bounded-cache ceiling limits what is *retained* and says nothing about the peak while they are all in hand. It stays hand-rolled rather than calling `probeThenBatch` for one reason worth keeping: that helper swallows a probe throw and returns, and this route needs the throw so its 429/408 branch can set `couldNotAskPi`.

### Request body caps (`readCappedRequestText` in `lib/api-handler.ts`)

**Everything above is about bodies we READ from upstream. Nothing capped the bodies callers send US.** Four routes used `await req.json()` or `await req.text()`, which buffer the whole thing and measure after — the precise behaviour `readCappedText` exists to prevent, pointed the other way. The App Router applies no limit of its own: `bodyParser.sizeLimit` is a Pages-API setting and does nothing here. On Vercel the platform refuses a body over 4.5 MB, so the practical ceiling there is 4.5 MB per request; under a self-hosted `next start`, which this repo supports, there was none at all.

`/api/lightning/boostbox` showed the shape most clearly: it read the body in full and *then* refused it over 10 KB, twelve lines above its own correct note that measuring a string you have already allocated is not a cap. `/api/nostr/site-sign` is the sharpest target — unauthenticated, 30 requests per minute per IP.

`readCappedText` now accepts a `Request` as well as a `Response` (`CappableBody` is the three members the loop actually touches), so there is **one capping loop for both directions** rather than a second copy of it. `readCappedRequestText` wraps it and returns **`null` rather than throwing**, so each route answers with its own literal 400 — the deliberate-message path `withErrorHandling` never sees. A stream that errors mid-read is also `null`: either way the honest answer is that the body was not usable.

**Every JSON route reads through `readCappedRequestJson`**, which is `readCappedRequestText` plus the parse, and returns `{ ok: true, body }` or `{ ok: false, response }` with the 400 to send — `payload too large` or `invalid JSON`. The five POST routes had written that block out five times, with five spellings of the two messages; no client reads the text, so they are now one. It never throws either, so each route still answers these with its own 400 at the point it always read the body.

### Feed-supplied URLs rendered as `href`

**`safeUrlAttr` guards show-notes HTML. It does not guard a URL a component passes to `href={...}` directly, and three of those had no guard at all.** React does **not** block a `javascript:` href — it only warns in dev — and this origin's `localStorage` holds the NWC spending credential and the nsec. So a feed that writes `<podcast:funding url="javascript:…">` got a live script link under the SUPPORT button, and one press ran the feed author's code against the user's wallet.

Three sources, all third-party, all fixed at the **parse boundary** rather than at the render site, so a fourth surface inherits the guard instead of re-deciding it:

- **`<podcast:funding url>`** — `parseFunding` took the raw attribute, and `fundingFromPi` took PI's mirror of it. Podcast Index carries the feed author's string verbatim; it is not a filter. Two render sites: `episode-detail-view.tsx`, `lists/episode-list.tsx`. The episode page re-runs `httpUrl` at render, because a queued or history episode — which now carries its own `funding` — comes back from disk.
- **A chapters JSON `url`** — attacker-chosen bytes at a URL the feed names, rendered as the ↗ control in `<EpisodeContents>`. Its sibling `img` deliberately stays unfiltered: it is only ever an `<img src>`, where no scheme executes, and narrowing it would drop the `data:` covers some feeds legitimately inline.
- **BoostBox's `url`** — a third-party service response that is also **persisted into `StoredBoost.legs`**, so an unchecked value outlives the request and sits in the user's own boost history until that entry is evicted.

The allowlist is `httpUrl` (`lib/util.ts`), which is what `parseLiveValue` already used for the same reason on the live-value socket URI. It fails closed: an unparseable or non-http(s) value drops the entry, which renders no control rather than a dead one. **Any new surface that renders a feed-supplied or third-party URL as an `href` inherits this**, and note that `extractImages`' `LINK_RE` is already `https?://`-anchored, which is why note bodies were never exposed.

### Error messages (`lib/api-handler.ts`)

**`withErrorHandling` returns the `fallback`, never the exception's message.** That is the *unhandled* path, so by definition nobody decided what an anonymous caller should learn from it, and the messages that reached there said more than they looked like: `PiHttpError` is `PI <status>: <body>` (Podcast Index raw body, reflected out of our 500), and `assertSafeFetchUrl` names the host it rejected while "fetch failed" (refused) reads differently from "aborted due to timeout" (open but hanging) — a pair that turns the SSRF guard into an oracle for mapping internal addresses. Detail goes to the server log. Routes own deliberate messages are unaffected: they are 400/502 `return`s that never reach this catch.

### The site-signing oracle (`app/api/nostr/site-sign`)

The `⚡ Boost ⚡` content prefix constrains **ten characters**. It was commented as stopping the oracle signing arbitrary free-text as the site NIP-05-verified identity; it does not, and **it cannot** — a boost note legitimately carries the user typed message, so arbitrary text is the feature.

What *is* bounded is the amplifier. Tags are **allowlisted** to the exact vocabulary `buildBoostNoteTemplate` emits (`i`, `k`, `r`, `p`, `amount`, `client`, `t`, `imeta`), which is provably non-regressive because that vocabulary is enumerable, and `p` tags are capped at 8. The two tags that carry a URL are bound to their real shape too: at most two `r` tags, each an http(s) URL under `httpUrl` (this site's own deep link; a note built before 2026-11-22 also carries the episode's listen link, so the route still takes two), and one `imeta` that is exactly the banner's shape — `url` on this deploy's own `/api/og/boost.png?` with no whitespace, then `m image/png`, then `dim 1200x300`, and nothing else (`bannerImetaOk`). A note naming another host is not one this app built. **The whole tag, not its first entry**: NIP-92 makes every element a `<key> <value>` pair a client reads, so until 2026-11-26 an `imeta` whose `url` was the banner could still carry `fallback`, a second `url` or a `thumb` on any host as elements 2 to 7, and the site key signed it (full-code review, 2026-11-19). The check is `httpUrl(v) !== null`, not `=== v`, because `bmbLandingUrl` does not encode the guid it embeds. Every POST route also refuses a body without `Content-Type: application/json` (`requireJsonBody`, 415): a cross-origin `<form enctype="text/plain">` reaches a route without a preflight, and while no cookie makes that worth anything today, forcing the preflight is one line. The allowlist closes the vector actually worth attacking: an `e` tag. A boost note never has one, and with one a signed event from the site key appears to **reply** to any note in the world. **If `buildBoostNoteTemplate` gains a tag, add it here in the same change** or site-signed notes start failing.

**The body is capped at 4800 characters, just above the largest REAL boost note** (about 4,234, and BOOST ALL about 4,280, measured by `e2e:mentions` with every part at its maximum, three long user relay hints in the receipt included; the builder keeps the same number as `SITE_SIGN_MAX_CONTENT`). The prefix rule cannot stop a caller writing their own text, so this number is the bound on how much of it the site's verified identity signs per note, at 30 a minute per IP and 600 per route. It was 5500 from then until 2026-11-22, when the body stopped printing two links of up to 512 characters each (a listen link and the site's deep link; it then printed the site's host, and since 2026-12-01 the track's page with no scheme, at most about 250 characters, `docs/nostr.md`) and the largest real note fell from about 5,030 to about 4,025; a note an old open tab builds still fits unless every part is near its maximum. It was 2000 until 2026-11-17, when a real boost — a summary receipt, a 250-character message, four feed npubs, two typed mentions — measured 2032 and was refused, RETRY NOTE with it (Chad: a real boost must never fail on it). **Keep it just above the real maximum, not far above it**: the check fails when the limit drifts 1,000 past the measured note. A body part with no maximum is a bug against this rule — BOOST ALL's track list was one, now capped at 20 names. The rules live in `lib/site-sign-template.ts` (`validateBoostTemplate`), so the stamp route below refuses exactly what site-sign refuses, before anyone pays for it.

**The stamp: the site signs only a note somebody paid it for (`lib/site-stamp.ts`, `app/api/nostr/site-stamp`, 2026-11-17).** Everything above bounds what one signature can say; nothing bounded who may ask for one, so anyone with `curl` could put 5,500 characters a request under the site's NIP-05-verified name, and a spammer who gets that key flagged by relays costs every real anonymous boost its note. A boost cannot prove itself to the site — a keysend preimage is drawn by the SENDER, an LNURL "proof" can be minted by anyone who owns a feed and an address, and Spark returns no preimage — so the one payment the site can check is **a payment to itself**:

1. `POST /api/nostr/site-stamp { template }` validates the template with the same `validateBoostTemplate`, computes the NIP-01 id the site key will give it, gets an invoice for **1% of the boost the note states** — `stampDue`: 1% of its ONE `amount` tag, rounded up, at least 1 sat, no maximum — from the deploy's own Lightning address (`SITE_STAMP_LNADDRESS`, `lib/stamp-address.ts`: LUD-16 → LUD-06 callback with `amount=1000`), and answers `{ invoice, stamp }`. The stamp is `base64url({ v, id, vu, exp }) "." HMAC-SHA256`, where `vu` is the invoice's **LUD-21 verify link**, keyed by an HMAC of `SITE_NOSTR_SK` under the label `boostmebitch:site-stamp:v1`, so it needs no store and no second secret. `exp` is 24 h.
2. The browser pays the invoice (`docs/money-boosts.md`, "The site-note stamp").
3. `POST /api/nostr/site-sign { template, stamp }` checks the MAC **before** it parses the payload (constant-time compare), checks `exp`, checks that the template it was handed hashes to the stamp's `id`, then GETs `vu` — and signs only on `settled: true`.

What it proves: somebody paid this deploy 1% of the boost the note claims, for **exactly this event**. A changed byte is a different id (400 "for a different note"), a MAC over another payload is 400, and asking again with the paid stamp signs the same event again — idempotent, which is what RETRY NOTE needs. What it does not prove: that a boost happened. A spammer can still pay; that is the point — every note now costs 1% of the boost it claims, paid to the site, so a fake LARGE boost costs in proportion (Chad, 2026-11-17: 1% "would also cost people if they try to spoof a larger amount, which I like").

- **The price is read from the note, so the sentence must agree with the tag** (`stampDue`, both routes' caller and the ladder). The `amount` tag is what an app reads and the sentence is what a person reads; pricing the tag alone lets a script pay 1% of a 100-sat tag under "boosted 1000000 sats". So every `boosted N sats` in the body — read over NFKC, separators allowed, by a scan that must stay LINEAR because the route has no login (`check:sitestamp` times 50,000 spaces) — must state the tag's number, and the tag must be ONE whole number of sats. A message that says it in other words is the writer's own text, as on any Nostr note. A real user meets this only by typing "boosted N sats" into the message: the page then asks for no stamp and posts one-time, saying why (`'amount'`). **Rewording `boostSentence`'s "boosted N sats" is a stamp change** — `check:sitestamp` builds its notes with the real builder and goes red first.
- **The receipt a site note quotes may not claim more than the note** (`quotedReceiptFits`; Chad, 2026-11-17: "Add that fix"). Fountain draws the ⚡ figure from the quoted kind:9735, not from the note, and the receipt oracle below signs a site receipt for any amount up to 1,000,000 sats with no payment — so before this, a 1-sat stamp on a "boosted 100 sats" note could quote a free 1,000,000-sat receipt and show ⚡1,000,000 under the site's name. A note with a `q` tag now sends the receipt with the stamp request; site-stamp checks that it is the event the `q` names, a kind:9735 by the site's key, with ONE whole-sats `amount` **not more than** the note's (it states what SETTLED, which is less when a leg failed — invariant 7, so never "equal"), then `verifyEvent`, inside a `try` because it hashes outside its own and throws on a malformed object. The stamp binds the note id, which includes the `q`, so site-sign needs no second check. The page runs the same function first (author = the `q` tag's, no signature) and posts one-time with `'receipt'`, asking nothing. **The body limit is site-sign's 32 KB plus the largest receipt** (7,425 bytes): 40 KB, pinned by `check:sitestamp`. A receipt quoted by a note from the USER's own key is not checked, and needs no stamp: that note is under the user's name, and Chad's rule exempts it.
- **Why a Lightning address and not a wallet API (Chad, 2026-11-17: "Remove the lnbits part").** It was an LNbits invoice/read key on Vercel; an address needs no key at all — it can be paid and asked, never spent from — and no server of the site's own. The cost is a requirement on the provider: **LUD-21 `verify`**, which `hello@getalby.com` answered on 2026-11-17 (`check:sitestamp` replays those answers).
- **The callback and the verify link must be on the configured address's OWN ORIGIN** (`readPayRequest`, `readCallbackAnswer`). The address is operator config, so no third party's answer can aim a server fetch anywhere else — which is why these fetches are plain `fetch` (`redirect: 'error'`, 64 KB), not `safeFetch`. **The mint's two calls share ONE 8 s deadline**: each with its own ran 13 s on a slow pay request, past the page's 15 s wait at worst (`e2e:sitestamp`). A provider that hosts either elsewhere is refused: its notes post one-time and the Vercel log says why. `https` only; plain `http` on a loopback host, which only the e2e's fake is.
- **The invoice must be for exactly the price, checked on the server** (`bolt11AmountMsat`) before the page sees it — and again by the client, against the price it read from its OWN note, before any wallet does. One verify link names one invoice, so binding the event id to `vu` is as tight as binding it to a payment hash; the preimage is not checked, because the provider is trusted by configuration and it would add no proof the link does not give.
- **"Could not ask" is not "unpaid".** Only a literal `settled: false` is a 402 `the note stamp is not paid`; an error, a timeout or any other shape is a 502 `could not confirm the stamp` (`readVerifyAnswer` → `unknown`). The client re-asks only the first, and its screen tells them apart. Every failure throws one fixed message and logs one fixed `[site-stamp]` line, so nothing the address says reaches a caller.
- **A stamped template skips the ±5-minute `created_at` check**; a bare one keeps it. The stamp binds the id, `created_at` included, so freshness is already decided — and RETRY NOTE, or a payment that settled slowly, must be able to sign the same event later.
- **`e.message` is reflected by TWO routes now** — site-sign and site-stamp, from the same `validateBoostTemplate` call, safe only while every throw inside it is a literal written there.
- **Two phases (`SITE_SIGN_REQUIRE_STAMP`).** Phase 1: site-sign still signs a bare template while the switch is not `on`, because a page loaded before the deploy, and beta's hosted-playlist path through PR #540, send bare templates and have no fallback. Phase 2: Chad sets it to `on` on both projects once both productions and beta run the stamping client; from then a bare template is 402 `a note stamp is required`. Reversible in a minute; `docs/ops.md` has the order.
- **Every failure still posts the note** — from a one-time key, over the same template, and the modal says so. A real boost never loses its note to this (`signSiteNote`, pinned by `check:sitestamp`).

**`safeFetch` is not the only way this server makes an outbound request, and the exception was the framework's.** `next.config.mjs` carried `images.remotePatterns: [{ protocol: 'https', hostname: '**' }]`, which makes `/_next/image?url=…` an open image proxy: any caller could have this server fetch an arbitrary https URL, optimize it, and serve it back from our own domain and CDN. That is a server-side fetch to an attacker-chosen host that never touches `assertSafeFetchUrl` or the redirect re-validation above — the guard's whole point — and it also fed attacker-chosen bytes into `sharp`/libvips, which carries unpatched high-severity CVEs (transitive under `next`, so patching means bumping Next, which `CLAUDE.md` warns has previously dragged a `nostr-tools` upgrade that breaks `nostrconnect://` login).

The wildcard had **no consumers**: the app contains exactly one `<Image>`, `src="/hero.jpg"` in `app/layout.tsx`, and local files under `/public` need no `remotePatterns`. Every *remote* image here — podcast artwork, avatars, live-block covers — renders through a bare `<img>` precisely because the host is arbitrary. Removing it returns 400 `"url" parameter is not allowed` for any external host while the hero still optimizes.

**If a remote host ever genuinely needs optimizing, add that one hostname. Never restore the `**` wildcard** — and note the general lesson: when auditing outbound requests, grep the framework config, not just `fetch(`.

**Cross-brand CORS on the two signing routes and the stamp route (`lib/cross-brand-cors.ts`, pinned by `check:brand`).** The Boost Me Bitch site (`https://www.boostmebitch.com`, `https://beta.boostmebitch.com` and, since 2026-12-08, the `alpha` test stage `https://alpha.boostmebitch.com`) posts boost notes for songs from BMB-hosted playlists in Buddy's wording, signed by Buddy's site key, so its browser POSTs to `/api/nostr/site-sign` and `/api/nostr/zap-receipt-sign` on the **Buddy deploy** (`NEXT_PUBLIC_BRAND=buddy`). Those routes — and `/api/nostr/site-stamp`, because a note signed by Buddy's key pays BUDDY's stamp — answer `OPTIONS` with 204 and put the CORS headers on **every** answer, errors included, for exactly those three origins (exact string match, never `*`, never a suffix test). The Bitch deploy (`bmb`) opens nothing. This adds no new capability: both routes were already public, unauthenticated, rate-limited and validated, and a non-browser caller never needed CORS. It only lets a page on one of those origins read the reply. `requireJsonBody`, `rateLimit`, every validation and the 503 are unchanged, and the preflight is not rate-limited because it signs nothing.

### Response headers and CSP (`next.config.mjs`)

`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=63072000; includeSubDomains` (Vercel sets HSTS on `*.vercel.app` only, and the app serves from a custom apex), `Cross-Origin-Opener-Policy: same-origin-allow-popups` (Google Sign-In's popup reports back through the opener; plain `same-origin` severs that), `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), midi=()` (the last five because an origin holding a spending credential should not expose the Payment Request API or a hardware bridge to injected script, and nothing here uses them), and a deliberately partial CSP: `base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'` — `form-action` because an injected `<form>` is the one exfiltration route that needs no script, and `connect-src` cannot be constrained.

**The missing `script-src` is a decision, not an omission** — the reasoning is inline in the config and worth not re-litigating: the FOUC blocker in `app/layout.tsx` is an inline `<script>` that must run before first paint (so `script-src` needs nonce plumbing through the App Router, and `'unsafe-inline'` would defeat the point), and `connect-src` cannot be constrained because the app connects to arbitrary user-supplied relays, arbitrary feed/chapter/transcript hosts, and arbitrary LNURL servers by design. With no `connect-src` allowlist, injected script can still exfiltrate — so a `script-src` alone would read as more protection than it delivers. Clipboard is intentionally left at the default `self` allowlist: the Amber signer reads it and Share writes it, both same-origin.

This matters more than it used to: since Google onboarding shipped, this origin can hold a **signing key** (`lib/nostr/local-key-store.ts`) alongside the NWC spending credential.


### Show notes (`sanitizeShowNotes` in `lib/pi.ts`)

→ `Episode.contentEncoded`, rendered via `dangerouslySetInnerHTML`. Three real-world quirks. The first two are safe because the allowlist pass runs after them; the two linkify passes run *after* the allowlist, so **anything they emit has no allowlist pass behind it**. `linkifyNostrRefs` is safe because bech32 is `[0-9a-z]` only, so its href and label need no escaping. `linkifyBareUrls` emits a **feed-derived** URL, so it is the case that warning is about: its href goes through the same `safeUrlAttr` → `escapeHtmlAttr` pair the tag pass uses, and its label is the matched text verbatim (it came out of the sanitized stream, so it is already correctly encoded for a text context, and the match regex excludes `<`).

- **Source:** prefer `<content:encoded>`; **fall back to the item `<description>`** when absent (some feeds, including Podcasting 2.0's own, put the full HTML there). PI's `description` is the same field but truncated ~3000 chars mid-word and tag-stripped, so the RSS version is strictly better.
- **Escaped markup:** some feeds HTML-escape their emphasis (`&lt;b&gt;`) or their whole notes, which would render as literal tag text. `looksEscapedHtml` detects fully-escaped notes and decodes; a smaller pass un-escapes stray inline emphasis (`b/i/em/strong/u/s/br`).
- **npub links:** `linkifyNostrRefs` wraps bare/`nostr:`-prefixed identifiers in `https://njump.me/<bech32>` links. Person refs also get `data-npub` so the client can attach a follow button.
- **Bare URLs:** feeds routinely end their notes with a plain-text "Links:" block, which rendered as text a phone user could only select and paste. `linkifyBareUrls` wraps them. **Order matters: bare URLs run BEFORE nostr refs** — a plain-text `https://njump.me/npub1…` becomes one anchor and the nostr pass then skips it, where the other order wraps the npub in the *middle* of a text URL and mangles both.
- **Both passes go through `mapNotesText`, which skips `<a>…</a>` blocks AND tags.** Skipping anchors stops a feed's own link being double-wrapped. Skipping tags is the half `linkifyNostrRefs` was missing: it split on anchor blocks only, so a match inside an attribute — an npub or a URL sitting in an `<img src>` that no anchor wrapped — would have spliced an `<a>` into the middle of the tag.
- **The client half is `<LinkedText>` (`components/linked-text.tsx`), and the split rule is SHARED (`splitOnBareUrls` in `lib/util.ts`).** Two surfaces render a `stripHtml`'d plain `description` instead of this HTML — the fullscreen player's About pane and the episode page's no-`contentEncoded` fallback — so a second copy of "what counts as a URL" means the same link is clickable on one screen and dead text on the other. `<LinkedText>` renders React elements, never `dangerouslySetInnerHTML`, and still runs each href through `httpUrl` because **React does not block a `javascript:` href** — it only warns in dev.

**`href`/`src` go through `safeUrlAttr` (`lib/safe-url-attr.ts`) — a scheme ALLOWLIST, and it must stay one.** This is the app's highest-consequence sanitizer: notes come from arbitrary feeds, render via `dangerouslySetInnerHTML`, and this origin's `localStorage` holds `bmb:nwc_uri` (a budgeted spending credential) and the bunker `clientSk`. Script execution here is theft, not defacement.

**The direction is the whole point.** It shipped as a **denylist** (`/^\s*(javascript|data|vbscript):/i`) tested against the *raw* attribute, then re-emitted verbatim — and six vectors reached the DOM as live `javascript:`, each needing only a click, because a browser does two things to an `href` that a regex over source text cannot see: **entities decode during parsing** (`java&#115;cript:`) and **URL parsing discards tab/CR/LF anywhere in the string, including inside the scheme** (`java<TAB>script:`). `safeUrlAttr` instead resolves what the browser will actually see and requires the result to *match* http/https (plus protocol-relative, and `mailto:` for links). An allowlist **fails closed** — obfuscation the decoder doesn't understand leaves a string that simply isn't `https://…` — while a denylist fails open. Don't "improve" it by enumerating more bad schemes; that's an arms race against every entity form and browser quirk.

Two supporting details: the **validated string is the emitted one**, so no second decode pass can reintroduce a scheme; and it's written back through `escapeHtmlAttr`, which escapes `&` as well as `"`/`<`/`>` — necessary *because* we emit decoded values, or a legitimate `?a=1&amp;b=2` would double-decode. The tag pass strips every other attribute, so these two are the entire URL surface.

It lives in its own module with no static imports so `npm run check:sanitizer` exercises production code, not a copy; all six original bypasses are frozen there, and the script's BENIGN half guards the opposite failure, an allowlist so strict it eats ordinary links. Deliberately **not DOMPurify** — this runs server-side inside `lib/pi.ts`, so it would mean jsdom, a very large tree for a repo that ships 15 dependencies.



### Known advisories, and why they are deferred

`npm audit` (dev included) reports **0** on 2026-12-10, after the deps-security-patch PR. Before it, `--omit=dev` reported five highs. Two are fixed by `package.json` `overrides`, never by a major:

- **`next > postcss: "$postcss"`.** `next@15.5.29` (the newest 15.x) pins `postcss@8.4.31` exactly under its own `node_modules`; the fix (8.5.18) exists in Next itself only from 16. The override gives Next the top-level `postcss` (8.5.x) and keeps Next 15. The `next build` CSS was byte-identical with and without it (same hash, compared on 2026-12-10). Remove the override when the Next 16 branch lands. It does NOT bump Next, so the `nostr-tools` warning in `CLAUDE.md` is not involved.
- **`engine.io-client > ws: "$ws"`.** `socket.io-client` (the live-value socket, `lib/v4v/live-block.ts`) reaches `ws` through `engine.io-client`, and every 6.6.x up to 6.6.8 pins `ws ~8.21.0`, below the fix for `GHSA-37g9-w4hg-h9qr` (8.23.0). The override gives it the top-level `ws` devDependency (`^8.23.0`). In the browser `engine.io-client` uses the native `WebSocket`; in this app `ws` runs only in Node: the Spark SDK's Node path, the `e2e:*` and `probe:*` scripts, `scripts/local-relay.mjs` and `scripts/irc-fake-server.mjs`. Remove it when an `engine.io-client` release allows `ws >= 8.23`. **`services/nostr-index` is not covered by it**: it has its own `package-lock.json`, so `npm audit` at the root never sees it. On 2026-12-10 it held `ws` 8.21.3, `fastify` 5.12.1 (GHSA-p68q-wchp-6fh7, an auth bypass through malformed URLs, among five) and `fast-uri` 4.1.3; `npm update ws fastify fast-uri` inside it fixed all three with no `package.json` change. Run `npm audit --package-lock-only` in `services/nostr-index` too, and remember that a merge does not deploy it: the fix is live only after a `railway up` (CLAUDE.md, "Server vs client boundary").

`@grpc/grpc-js` (only `@buildonspark/spark-sdk` pulls it in, through `nice-grpc`) went 1.14.4 → 1.14.7 with plain `npm audit fix`, inside the SDK's range; the SDK itself stayed at 0.16.0 and `check:spark` passed. **An override does not replace a nested copy the lockfile already holds**: the first `npm install` left `node_modules/next/node_modules/postcss@8.4.31` in place, reported `invalid`. Delete that `packages` entry from `package-lock.json` and the folder, then run `npm install` again. Re-run the audit when editing this section; the count here goes stale.

**Patch releases inside 15.x are NOT deferred.** 15.5.29 (2026-11-22) closed a critical (`GHSA-2464-fhr4-w9xw`, RCE through the image pipeline's librsvg), a high (`GHSA-p3m5-59mp-jv5r`, Server Actions DoS) and five moderates, with `sharp` 0.35.5 for `GHSA-wq5f-xc86-pv6w` (librsvg 2.63.2). A patch bump on the same line stays a priority PR of its own, with no major version in it.

Reachability, which is what actually matters here:

- **`postcss` — build-time only.** The advisories are `sourceMappingURL`-driven arbitrary `.map` reads while processing CSS. This repo's CSS is its own; no untrusted stylesheet is ever compiled.
- **`sharp` / libvips is NOT unreachable, and this section used to say it was.** `/_next/image` sees only `public/hero.jpg` (the `images` block carries `formats` and no `remotePatterns`, which is why the wildcard must never return) — but `app/api/art` hands sharp a body fetched from a feed-supplied URL on every cover it resizes, the app's busiest route. Keep `sharp` current on its own merits; the art route's own guards (12 MB cap, `limitInputPixels`, a 3 s `.timeout`, a `Content-Type` allowlist) are the ones that matter. **The `Content-Type` allowlist does not keep SVG away from libvips**: `artTypeVerdict` refuses an `image/svg+xml` LABEL, but a body labelled `image/png` or `application/octet-stream` reaches the decoder, which picks its loader from the magic bytes — so a librsvg advisory in `sharp` is reachable from a feed-supplied URL on Vercel's glibc Linux, and was for `GHSA-wq5f-xc86-pv6w`.
- **`GHSA-68g3-v927-f742` (cache confusion of response bodies for requests with bodies) — worth a second look on the Next 16 branch.** These routes set `s-maxage` on 200s, so a caching bug in the framework is the one advisory here with a plausible path to our behaviour. The one route taking a body (`/api/lightning/boostbox`) is `POST` and uncached.
- **`GHSA-p9j2-gv94-2wf4` (SSRF in rewrites via attacker-controlled destination hostname)** — `vercel.json` has no rewrite since 2026-11-17 (the one it had went to a hardcoded host, with the user-supplied segment only in the path), and `next.config.mjs` defines none.

Re-check this list when the Next 16 branch lands; do not let it rot into a reason to ignore `npm audit`.

### Feed XML and show notes are SCANNED, never regexed with a `[\s\S]*?` or `[^>]*` body

`/api/feed?url=` (and search, by-guid, publisher, playlist) fetches a caller-chosen URL, caps it at 8 MB, and then parses it. Every parser used to walk the document with regexes of the shape `<item\b[^>]*>([\s\S]*?)<\/item>`, and every one of those is **O(n²) on a document of repeated open tags with no close tag**: a regex retries from each candidate start, and each attempt scans to the end and fails. Measured: 800 KB of `<!--` took **38.7 s** in the sanitizer's comment strip, 720 KB of `<script >` 10.8 s, 420 KB of `<item >` 6.3 s — and the 8 MB cap extrapolates to tens of minutes of pinned CPU for one unauthenticated request, cache-bustable by varying the query string. The whole "Response size caps" section above is about MEMORY; nothing bounded parse COST, and the byte cap was precisely what made it exploitable. The `[^>]*` family has the same shape with the `>` missing instead of the close tag.

**The fix is a forward scanner, not a better regex** — `findTags`, `firstTag`, `findBlocks`, `firstBlock`, `stripBlocks`, `stripComments`, `splitAnchors` in `lib/feed-xml.ts`, and every parser in `lib/pi.ts`, `lib/feed-xml.ts` and `lib/musicl-resolver.ts` goes through them. A scan cannot retry: it finds the next open tag with `indexOf`, walks the attributes once (quote-aware, so `feedGuid="a>b"` reads correctly, which the regexes got wrong), finds the close with `indexOf`, and resumes AFTER the hit. Two rules make it linear and both fail closed: an open tag with no `>` STOPS the scan, and a block with no close tag STOPS the scan — nothing later could complete either, so the answer is fewer tags, never a wrong one. A malformed feed loses its tail instead of costing a request its lifetime. **Comments and CDATA are not markup**: `findTags`/`findBlocks` scan a copy with those spans blanked (`maskInert`, length-preserving, quote-aware so a `<!--` inside an attribute value opens nothing), because a `<podcast:value>` inside `<!-- -->` or CDATA show notes was found first and paid the stale or example recipient. `inner` stays the raw text. `readAttr` is a quote-aware walk for the same reason: `name="Bob address='03EVIL'" address="03REAL"` returned the decoy under a regex.

Three more things ride on it. **`escapeDanglingLt`**: the sanitizer keeps two greedy `[^>]*` regexes (the allowlist tag pass and `mapNotesText`'s tag split), and they are linear only when every `<` has a `>` somewhere after it, so every `<` after the document's LAST `>` becomes `&lt;` first — and again inside `mapNotesText`, because the tag pass can delete that last `>`. **`MAX_SHOW_NOTES_CHARS`** (512 KB) truncates the notes before any pass; PI itself caps a description near 3 KB, so nothing real is lost. **`MAX_RSS_ITEMS`** (5000) bounds how many `<item>` blocks are walked — 5000 rather than `PI_EPISODE_MAX`, because an oldest-first feed longer than PI's cap would otherwise lose enrichment for its newest episodes.

Pinned by `npm run check:feedscan`: parity vectors (the scanner and the old regexes agree on ordinary feeds), bite vectors (the regexes were wrong — `<item-decoy>`, a `>` in a quoted attribute, `</item >`, an unclosed `<script>`), and timing vectors (1 MB of `<!--` under 250 ms, with the regexes deliberately NOT run on them). **Never add a `[\s\S]*?` or `<tag\b[^>]*>` regex over feed data or show-notes HTML**; if a new tag needs reading, it goes through the scanner.

### A secret key must be refused at the input, not by a parser returning `null`

`components/search-bar.tsx` invites a key. Its placeholder used to read "search
podcasts…" and then read "search podcasts, or paste an npub…" — before that
change, nobody had a reason to paste key material into it. That is the setup.

**The content-type selector did not make this smaller, and reading it that way
is the trap.** `ALL`'s placeholder no longer mentions a key, because only the
NPUB mode looks one up now — but NPUB's placeholder asks for one outright
("paste a Nostr public key (npub, nprofile or hex)…"), so the box still invites exactly the
paste this guard exists for, and now does so in the most direct words it has
ever used. `looksLikeSecretKey` therefore runs in **all five modes**,
unconditionally, before the fetch. It is not downstream of `parseNpubInput` and
must never become so: the parse is now scoped to one mode, and a refusal that
inherited that scope would send an `nsec` typed under `PODCASTS` straight to
Podcast Index.

The trap is that `parseNpubInput` **does** reject an `nsec`: `nip19.decode`
returns type `nsec`, which isn't `npub` or `nprofile`, so the function returns
`null`. But `null` is the same answer it gives for "bowl after bowl", and the
call site read:

```ts
if (!q.trim() || npubHit) { onResults([], ''); return; }   // ← nsec falls through
const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
```

So a rejected secret key went to `/api/search`, into this origin's server logs,
and on to Podcast Index — a third party — in a URL. Silently. Confirmed by
reading `app/api/search/route.ts`, which passes the query to `searchPodcasts`.

**A key that has been sent to a third party is burnt.** There is no un-sending
it, no rotation for a Nostr identity that already has a follow graph and a
signed history, and no log to check. The failure is also self-repeating: with no
message on screen, the user assumes the box is broken and pastes again.

`looksLikeSecretKey` (`lib/nostr/npub-input.ts`) is the guard, and its shape is
deliberate:

- **A prefix test, not a decode.** `nsec1` / `ncryptsec1`, lowercased, after a
  `nostr:` strip. A truncated or half-typed `nsec1qq…` is still key material and
  must not be sent anywhere either, and a decode-based test would let exactly
  those through. It also means the function never holds the key it protects.
- **Checked before the fetch**, in the same expression that already suppresses
  the search for a valid npub.
- **Rendered as a refusal**, never a silent drop, for the reason above — the same
  "a guard that withholds must say so" rule the favorites notice exists for.

Verified by driving a real browser over CDP and recording every request the page
issued while an `nsec` sat in the box: **zero requests carrying the key, zero
calls to `/api/search`**, warning shown, suggestion row absent.

**Text that is PUBLISHED is scanned word by word: `textHoldsSecret`** (same
file). A community playlist's title and description go into a public RSS feed,
so the maker refuses a key or an NWC string in them on screen (PUBLISH/SAVE off,
with the reason) and both write routes refuse it again (`{ kind: 'secret',
field }`, never echoing the text). It runs `looksLikeSecretKey` on every run of
letters and digits rather than on whitespace-separated tokens, because a bech32
key is one such run and `key=nsec1…` is one token to a whitespace split.
`validatePlaylistDraft` takes it as a required parameter, so no caller forgets it.

The general rule, which is in `CLAUDE.md` because it reaches files this doc
doesn't name: **a parser's `null` is a "no" about parsing, not a decision about
safety.** Any input accepting a Nostr identifier — npub, nprofile, hex pubkey —
needs the explicit secret-key refusal before whatever the miss falls through to.

### A private feed address in an OPML file is a credential (`looksPrivate`, `lib/opml.ts`)

An OPML export from the user's current app lists paid and members-only feeds
beside the public ones, and their **address is the key** — Patreon's `?auth=`,
Supercast and Supporting Cast in the path. The import looks each address up by
sending it to our server, which passes it to the read index (which STORES every
`url:` key in `pi_podcasts`) and to Podcast Index. So `planOpmlImport` keeps a
private-looking address back **before anything is sent**, and the panel names it
by its host only — the rest of it is the key, and the screen is no place for it.

Nothing is lost by keeping one back: Podcast Index does not list a private feed,
and a favorite needs the `podcast:guid` it would have answered with. So the
heuristic leans towards keeping back — userinfo, a credential-shaped query
parameter, a known paid-feed host, a `private` path segment — and a public feed
that trips it is listed as "looks private, not looked up", which search fixes.
`auth` and `key` match whole names only, because as substrings they catch
`author` and `monkey`.

Pinned by `check:opml` (`naivePlan()` sends every `xmlUrl` as written) and by
`e2e:opml`, which records every request the page makes over CDP and finds none
carrying the fixture's Patreon key. Verified that the e2e FAILS with the filter
disabled: five assertions go red, the request check among them.

**A pasted OPML link gets the same test, and it is the link itself that is sent.**
`opmlLinkVerdict` keeps a private-looking link on the device, and refuses anything
that is not a whole http(s) address, which is where a secret key pasted by mistake
stops. `/api/opml` asks again for a caller that is not this page. An address with
its key in the path is not caught, and the heuristic above has the same gap. So
the route is POST and `no-store`: a query string lands in platform logs and keys a
shared cache, and a body does neither.

**That route is a fourth read behind `safeFetch`, and the narrowest.** It returns
only the `xmlUrl` and title of each outline, so a document that is not OPML comes
back as a 422 with nothing of it. A list that names private feeds passes through
our server when somebody pastes a link to it, but nothing there stores it, and
the browser still keeps those feeds back from the lookup. A link's list is at an
address its owner chose to publish, which a file is not.

**`/api/podrolls` (Podcasts › Recommended, 2026-12-08) is a fifth read, and it
takes no URL at all.** The caller sends feed GUIDs; Podcast Index gives the feed
address on the server, so a caller can aim it only at an address a feed in Podcast
Index already names. What a successful rebind would buy is narrow: whether the
body's head looks like RSS (`<rss` or `<channel`), and the GUIDs and http(s)
addresses of a `<podcast:podroll>` block in it (`cleanPodroll`: UUIDs only, 50 at
most). It reads at most 512 KB, stops at the first `<item`, and gives up at 8 s.

## Rules CLAUDE.md states in one clause: the rest of the reasoning

- **An `nsec` in a box whose text leaves the device.** The refusal is rendered, never silent, because the retype is as dangerous as the first paste. The boxes that send text to a third party are the search box (`parseNpubInput` returns `null` for a secret key and for junk, so `fetch('/api/search?q=<nsec>')` reached our server logs and then Podcast Index) and the GIF search (GIPHY, nostr.build).
- **A feed-supplied `href`.** Funding arrived unguarded from RSS and from PI, which mirrors the author's string verbatim; a chapters JSON `url` and BoostBox's `url` arrived unguarded too, and BoostBox's is persisted into `StoredBoost.legs`, so an entry stored before the guard outlives it (`coerceStoredBoost` is the second parse site).
- **A route's unhandled 500.** The deliberate 400/502 messages a route writes itself never reach the catch that returns `fallback`, so they may still name what failed. Only `e.message` from an unknown throw is withheld.
