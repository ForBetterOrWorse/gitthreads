import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../store/preferences-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { ExternalButton, ExternalLinkButton, OpenOnGithubButton } from './external-button';
import { setAnnouncer } from './live-region/announce';

const URL = 'https://github.com/acme/frontend/pull/1';

describe('controls that open a page', () => {
  beforeEach(() => usePreferencesStore.setState({ singleKeyShortcuts: false }));
  afterEach(() => setAnnouncer(null));

  it.each<[string, ReactElement, string]>([
    ['ExternalButton', <ExternalButton link={{ url: URL }}>Open on GitHub</ExternalButton>, 'Open on GitHub'],
    ['OpenOnGithubButton', <OpenOnGithubButton link={{ url: URL }} />, 'Open on GitHub'],
    ['ExternalLinkButton', <ExternalLinkButton link={{ url: URL }}>the release page</ExternalLinkButton>, 'the release page'],
  ])('should copy the link on right-click and open the page on click with %s', async (_, element, name) => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const copyLink = vi.fn();
    const openLink = vi.fn();
    installTauriMocks({ copy_link: copyLink, open_link: openLink });
    render(element);

    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name }) });

    expect(copyLink).toHaveBeenCalledWith({ url: URL });
    expect(openLink).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(messages).toEqual(['Link copied']));

    await user.click(screen.getByRole('button', { name }));

    expect(openLink).toHaveBeenCalledWith({ url: URL });
  });
});
