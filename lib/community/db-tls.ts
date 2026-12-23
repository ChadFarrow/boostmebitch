// Import-free (scripts/check-community.mjs loads it). The TLS setting of the community
// database's pool (lib/community/store.ts).
//
// The database is a Railway Postgres behind a public TCP proxy, with a certificate from
// its own root CA (COMMUNITY_DB_CA). `pg` uses NO TLS when neither the options nor the URL
// ask for it, and Railway accepts that, so a deploy with the URL and a forgotten CA would
// send the password and every row in clear text, and work. Here it fails instead: any host
// but this machine gets full checking against the public CAs, which Railway's certificate
// does not pass. An `sslmode` in the URL is `pg`'s own (it replaces this setting).

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

export function communityDbSsl(url: string, caEnv: string | undefined): true | { ca: string; checkServerIdentity: () => undefined } | undefined {
  // A real PEM (Vercel) or one with escaped newlines, as lib/playlist-db.ts takes it. The
  // name is not checked: Railway's certificate says `localhost`, and the CA is its alone.
  const ca = caEnv?.replace(/\\n/g, '\n').trim();
  if (ca) return { ca, checkServerIdentity: () => undefined };
  try {
    const u = new URL(url);
    // `pg` connects to a `host` parameter in place of the host the URL names.
    return LOCAL.has(u.hostname) && !u.searchParams.has('host') && !u.searchParams.has('hostaddr') ? undefined : true;
  } catch {
    return true;
  }
}
