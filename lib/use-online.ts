'use client';

import { useEffect, useState } from 'react';

/**
 * `navigator.onLine`, kept current by the `online` / `offline` events. `true`
 * on the server and on the first render, so the markup matches the server's.
 *
 * A WEAK SIGNAL: it reports whether a network interface exists, so it is
 * `true` on a captive portal and on Wi-Fi with no route out
 * (docs/downloads.md). Use it to pick a better first guess — where the Music
 * and Podcasts tabs open (`tabHref`) — never to decide that something will work.
 */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const read = () => setOnline(navigator.onLine !== false);
    read();
    window.addEventListener('online', read);
    window.addEventListener('offline', read);
    return () => {
      window.removeEventListener('online', read);
      window.removeEventListener('offline', read);
    };
  }, []);
  return online;
}
