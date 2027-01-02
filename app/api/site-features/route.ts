import { BUILD_ID } from '@/lib/build-id';
import { SITE, SITE_FEATURES } from '@/lib/site-features';

/**
 * Which switched features this site has: public, no input, the same for everybody
 * (docs/ops.md, "What is on where"). `build` is the one that a bug report names.
 *
 * `force-static`: every switch is fixed at build time, so the body is made once per build and no
 * request reaches a function. So it needs no `rateLimit`, as /llms.txt.
 */
export const dynamic = 'force-static';

export function GET(): Response {
  return Response.json({ site: SITE, build: BUILD_ID, features: SITE_FEATURES }, { headers: { 'Cache-Control': 'public, max-age=60' } });
}
