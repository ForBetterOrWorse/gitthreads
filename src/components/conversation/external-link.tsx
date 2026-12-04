import { Link } from '@primer/react';
import type { ReactNode } from 'react';
import { openLink } from '../../ipc/commands';
import { showOpenFailure } from './open-on-github';

/** Opens a github.com address in the system browser. A failure offers the address to copy. */
export function openExternal(url: string): void {
  openLink(url).catch(() => showOpenFailure(url));
}

/** A real link, so it reads as one, that opens in the system browser instead of navigating the webview. */
export function ExternalLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  return (
    <Link
      href={url}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        openExternal(url);
      }}
    >
      {children}
    </Link>
  );
}
