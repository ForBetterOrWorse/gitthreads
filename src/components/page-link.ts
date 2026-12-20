import type { MouseEvent } from 'react';
import { copyLink, openLink } from '../ipc/commands';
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

export function copyPageLink(link: PageLink): void {
  if ('url' in link) {
    reportLinkCopy(copyLink(link.url));
  } else {
    copyItemLink(link.itemKey);
  }
}

/** A click opens the page, and a right-click copies its link instead of showing the webview's menu, as a right-click on a link offers in a browser. */
export function pageLinkHandlers(link: PageLink) {
  return {
    onClick: () => openPage(link),
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      copyPageLink(link);
    },
  };
}
