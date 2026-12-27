import type { MouseEvent } from 'react';
import { copyLink, openLink, showLinkMenu } from '../ipc/commands';
import { copyItemLink, openItemOnGithub } from './conversation/open-on-github';
import { reportLinkCopy } from './copy-notice/copy-notice';

/** A page a control opens in the browser: a fixed address, or a list item's GitHub page, whose link Rust builds from the stored thread. */
export type PageLink = { url: string } | { itemKey: string };

export function openPage(link: PageLink): void {
  if ('url' in link) {
    void openLink(link.url);
  } else {
    openItemOnGithub(link.itemKey);
  }
}

function copyPageLink(link: PageLink): void {
  if ('url' in link) {
    reportLinkCopy(copyLink(link.url));
  } else {
    copyItemLink(link.itemKey);
  }
}

/** Shows the system menu that opens the page or copies its link. */
export async function showPageLinkMenu(link: PageLink): Promise<void> {
  const choice = await showLinkMenu();
  if (choice === 'open') {
    openPage(link);
  } else if (choice === 'copy') {
    copyPageLink(link);
  }
}

/** A click opens the page, and a right-click shows the link menu instead of the webview's own. */
export function pageLinkHandlers(link: PageLink) {
  return {
    onClick: () => openPage(link),
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      void showPageLinkMenu(link);
    },
  };
}
