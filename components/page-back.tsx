import Link from 'next/link';
import type { ShowOrigin } from '@/lib/use-list-handoff';
import { BackBand } from './back-band';

/** "← back to …" over the artist pages, in the show page's own band and look. */
export function PageBack({ origin, onClick }: {
  origin: ShowOrigin;
  onClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <BackBand>
      <Link href={origin.path} onClick={onClick} className="btn-ghost hit-44 text-xs w-fit">
        ← back to {origin.label}
      </Link>
    </BackBand>
  );
}
