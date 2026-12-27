import type { MouseEvent, ReactNode, Ref } from 'react';
import { openPage, showPageLinkMenu } from './page-link';

type LinkDelegationProps = {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

function linkAddress(event: MouseEvent<HTMLDivElement>): string | null {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  return link?.getAttribute('href') || null;
}

/** Wraps rendered HTML so a click on any of its links opens the system browser, and a right-click shows the link menu. The webview never navigates. */
export function LinkDelegation({ children, ref }: LinkDelegationProps) {
  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const url = linkAddress(event);
    if (url === null) {
      return;
    }
    event.preventDefault();
    openPage({ url });
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    const url = linkAddress(event);
    if (url === null) {
      return;
    }
    event.preventDefault();
    void showPageLinkMenu({ url });
  }

  return (
    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- delegates clicks that bubble from real links
    <div ref={ref} onClick={handleClick} onContextMenu={handleContextMenu}>
      {children}
    </div>
  );
}
