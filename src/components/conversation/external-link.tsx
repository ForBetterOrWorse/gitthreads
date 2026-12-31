import type { ReactNode } from 'react';
import { Link, type LinkVariant } from '../link';
import { pageLinkHandlers } from '../page-link';

/** A real link, so it reads as one, that opens in the system browser instead of navigating the webview, and shows the link menu on right-click. */
export function ExternalLink({ url, variant = 'standalone', className, children }: { url: string; variant?: LinkVariant; className?: string; children: ReactNode }) {
  const { onClick, onContextMenu } = pageLinkHandlers({ url });
  return (
    <Link
      variant={variant}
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
