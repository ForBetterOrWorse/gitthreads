import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { arch, platform, version } from '@tauri-apps/plugin-os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openLink } from '../../ipc/commands';
import { NEW_ISSUE_URL } from '../../release-page';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { AboutHeading, AboutSettings } from './about-settings';

vi.mock('../../../CHANGELOG.md?raw', () => ({
  default: `# Changelog

## 0.2.0 (2026-12-20)

### Features

* group threads by day ([1a2b3c4](https://example.test/commit/1a2b3c4))

## 0.1.0 (2026-12-02)

### Features

* add a tray icon ([03f842e](https://example.test/commit/03f842e))
`,
}));

vi.mock('../../ipc/commands', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../ipc/commands')>()), openLink: vi.fn() }));

describe('AboutSettings', () => {
  beforeEach(() => {
    installTauriMocks({});
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.2.0', ready: null } });
  });

  it('should show the version under the About GitThreads heading', () => {
    render(<AboutHeading />);

    expect(screen.getByRole('heading', { level: 2, name: 'About GitThreads' })).toBeInTheDocument();
    expect(screen.getByText('Version 0.2.0')).toBeInTheDocument();
  });

  it('should show the release notes of the running version only', () => {
    render(<AboutSettings />);

    expect(screen.getByRole('heading', { name: "What's new in 0.2.0" })).toBeInTheDocument();
    expect(screen.getByText('Released December 20, 2026')).toBeInTheDocument();
    expect(screen.getByText('group threads by day')).toBeInTheDocument();
    expect(screen.queryByText('add a tray icon')).not.toBeInTheDocument();
  });

  it('should copy the version, operating system, and architecture', async () => {
    const user = userEvent.setup();
    vi.mocked(platform).mockReturnValue('macos');
    vi.mocked(version).mockReturnValue('15.2');
    vi.mocked(arch).mockReturnValue('aarch64');
    render(
      <>
        <LiveRegion />
        <AboutSettings />
      </>
    );

    await user.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    expect(await navigator.clipboard.readText()).toBe('GitThreads 0.2.0\nOS: macos 15.2\nArchitecture: aarch64');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('should show a link to copy when the bug report page does not open', async () => {
    const user = userEvent.setup();
    vi.mocked(openLink).mockRejectedValue('no browser');
    render(<AboutSettings />);

    await user.click(screen.getByRole('button', { name: 'Report a bug' }));

    expect(openLink).toHaveBeenCalledWith(NEW_ISSUE_URL);
    expect(await screen.findByTestId('fallback-link')).toHaveTextContent(NEW_ISSUE_URL);
  });
});
