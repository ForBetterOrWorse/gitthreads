import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinkMenuChoice } from '../ipc/bindings/LinkMenuChoice';
import { usePreferencesStore } from '../store/preferences-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { ExternalButton, ExternalLinkButton, OpenOnGithubButton } from './external-button';
import { setAnnouncer } from './live-region/announce';
import { showPageLinkMenu } from './page-link';

const URL = 'https://github.com/acme/frontend/pull/1';

describe('controls that open a page', () => {
  beforeEach(() => usePreferencesStore.setState({ singleKeyShortcuts: false }));
  afterEach(() => setAnnouncer(null));

  it.each<[string, ReactElement, string]>([
    ['ExternalButton', <ExternalButton link={{ url: URL }}>Open on GitHub</ExternalButton>, 'Open on GitHub'],
    ['OpenOnGithubButton', <OpenOnGithubButton link={{ url: URL }} />, 'Open on GitHub'],
    ['ExternalLinkButton', <ExternalLinkButton link={{ url: URL }}>the release page</ExternalLinkButton>, 'the release page'],
  ])('should open the page on click and show the link menu on right-click with %s', async (_, element, name) => {
    const user = userEvent.setup();
    const showLinkMenu = vi.fn(() => null);
    const openLink = vi.fn();
    installTauriMocks({ show_link_menu: showLinkMenu, open_link: openLink });
    render(element);

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name }) });

    expect(showLinkMenu).toHaveBeenCalledOnce();
    expect(openLink).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name }));

    expect(openLink).toHaveBeenCalledWith({ url: URL });
    expect(showLinkMenu).toHaveBeenCalledOnce();
  });

  it.each<{ choice: LinkMenuChoice | null; opened: number; copied: number; announced: string[] }>([
    { choice: 'open', opened: 1, copied: 0, announced: [] },
    { choice: 'copy', opened: 0, copied: 1, announced: ['Link copied'] },
    { choice: null, opened: 0, copied: 0, announced: [] },
  ])('should run the choice made in the link menu: $choice', async ({ choice, opened, copied, announced }) => {
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const openLink = vi.fn();
    const copyLink = vi.fn();
    installTauriMocks({ show_link_menu: () => choice, open_link: openLink, copy_link: copyLink });

    await showPageLinkMenu({ url: URL });

    await vi.waitFor(() => expect(messages).toEqual(announced));
    expect(openLink.mock.calls).toEqual(Array(opened).fill([{ url: URL }]));
    expect(copyLink.mock.calls).toEqual(Array(copied).fill([{ url: URL }]));
  });
});
