import type { MouseEvent, ReactNode, Ref } from 'react';
import { openLink } from '../ipc/commands';

type LinkDelegationProps = {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
};

/** Wraps rendered HTML so a click on any of its links opens the system browser. The webview never navigates. */
export function LinkDelegation({ children, ref }: LinkDelegationProps) {
  function handleClick(event: MouseEvent<HTMLDivElement>) {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (!href) {
      return;
    }
    event.preventDefault();
    void openLink(href);
  }

  return (
    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions -- delegates clicks that bubble from real links
    <div ref={ref} onClick={handleClick}>
      {children}
    </div>
  );
}
