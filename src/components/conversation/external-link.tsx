import { Link } from '@primer/react';
import type { ReactNode } from 'react';
import { pageLinkHandlers } from '../page-link';

/** A real link, so it reads as one, that opens in the system browser instead of navigating the webview, and shows the link menu on right-click. */
export function ExternalLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  const { onClick, onContextMenu } = pageLinkHandlers({ url });
  return (
    <Link
      href={url}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
      onContextMenu={onContextMenu}
    >
      {children}
    </Link>
  );
}
