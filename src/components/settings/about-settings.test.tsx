import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { AboutSettings } from './about-settings';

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

describe('AboutSettings', () => {
  beforeEach(() => {
    installTauriMocks({});
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.2.0', ready: null } });
  });

  it('should show the release notes of the running version only', () => {
    render(<AboutSettings />);

    expect(screen.getByRole('heading', { name: "What's new in 0.2.0" })).toBeInTheDocument();
    expect(screen.getByText('Released December 20, 2026')).toBeInTheDocument();
    expect(screen.getByText('group threads by day')).toBeInTheDocument();
    expect(screen.queryByText('add a tray icon')).not.toBeInTheDocument();
  });

  it('should show the diagnostic log in a dialog and copy that text', async () => {
    const user = userEvent.setup();
    const log = 'GitThreads 0.2.0\nOS: macos 15.2\nArchitecture: aarch64\nMemory: app 36 MB, UI 128 MB\n\n2026-12-17T09:41:07Z INFO  app.started version=0.2.0';
    installTauriMocks({ get_diagnostic_log: () => log });
    render(
      <>
        <LiveRegion />
        <AboutSettings />
      </>
    );

    await user.click(screen.getByRole('button', { name: 'View diagnostic log' }));
    const region = await screen.findByRole('region', { name: 'Diagnostic log text' });
    expect(region).toHaveTextContent('Memory: app 36 MB, UI 128 MB');
    await user.click(screen.getByRole('button', { name: 'Copy' }));

    expect(await navigator.clipboard.readText()).toBe(log);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('should return focus to the button that opened the diagnostic log', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_diagnostic_log: () => 'GitThreads 0.2.0' });
    render(<AboutSettings />);

    // WebKit doesn't focus a button on click, so the press must not move focus here either.
    fireEvent.click(screen.getByRole('button', { name: 'View diagnostic log' }));
    await screen.findByRole('dialog', { name: 'Diagnostic log' });
    await user.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'View diagnostic log' })).toHaveFocus();
  });
});
