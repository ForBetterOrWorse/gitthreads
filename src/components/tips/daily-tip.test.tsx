import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { DailyTip } from './daily-tip';

const AUTO_DONE_TIP = /Auto-done can clear merged pull requests for you/;

beforeEach(() => {
  // A day whose tip is the Auto-done one while there are no rules. Only the date is faked, so queries can still wait.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 0, 5, 12));
});

afterEach(() => {
  vi.useRealTimers();
  act(() => useViewStore.getState().closeSettings());
});

it('should show no tip until the rules arrive', async () => {
  let answer: (rules: AutoDoneFilter[]) => void = () => {};
  installTauriMocks({ get_auto_done_rules: () => new Promise((resolve) => (answer = resolve)) });
  render(<DailyTip pane="conversation" />);

  expect(screen.queryByText('Tip:')).not.toBeInTheDocument();
  await act(async () => answer([]));
  expect(screen.getByText(AUTO_DONE_TIP)).toBeInTheDocument();
});

it('should drop the Auto-done tip after a rule, even one that is Off, is added in Settings', async () => {
  const rules: AutoDoneFilter[] = [];
  installTauriMocks({ get_auto_done_rules: () => [...rules] });
  render(<DailyTip pane="conversation" />);
  expect(await screen.findByText(AUTO_DONE_TIP)).toBeInTheDocument();

  act(() => useViewStore.getState().openSettings('auto-done'));
  rules.push({ id: 1, enabled: false, conditions: { match: 'all', conditions: [] } });
  act(() => useViewStore.getState().closeSettings());

  expect(await screen.findByText(/turning on the Done list/)).toBeInTheDocument();
  expect(screen.queryByText(AUTO_DONE_TIP)).not.toBeInTheDocument();
});

it('should show exactly one tip across both panes, whichever day it is', async () => {
  installTauriMocks({ get_auto_done_rules: () => [] });
  // More days than tips, so every tip has its turn.
  for (let day = 1; day <= 20; day++) {
    vi.setSystemTime(new Date(2027, 0, day, 12));
    const { unmount } = render(
      <>
        <DailyTip pane="list" />
        <DailyTip pane="conversation" />
      </>
    );
    await act(async () => {});
    expect(screen.getAllByText('Tip:')).toHaveLength(1);
    unmount();
  }
});
