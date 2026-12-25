import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AUTO_DONE_RULE_DELETE_FAILED, SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { setAnnouncer } from '../live-region/announce';
import { useViewStore } from '../../store/view-store';
import { useSessionStore } from '../../store/session-store';
import { SettingsPage } from './settings-page';

function rule(id: number, label: string): AutoDoneFilter {
  return {
    id,
    enabled: false,
    conditions: {
      match: 'all',
      conditions: [
        { field: 'author', op: 'any', values: [{ group: 'bots' }] },
        { field: 'label', op: 'any', values: [label] },
        { field: 'type', op: 'any', values: ['issue', 'pull-request'] },
      ],
    },
  };
}

const sentence = (label: string) => `Type is issue or pull request, label is ${label}, and author is Any bot`;
const moreName = (label: string) => `More actions for ${sentence(label)}`;

describe('AutoDoneSettings', () => {
  let stored: AutoDoneFilter[];
  let saved: { id: number; enabled: boolean }[];
  let deleted: number[];
  let failing: boolean;

  beforeEach(() => {
    stored = [rule(1, 'one'), rule(2, 'two'), rule(3, 'three')];
    saved = [];
    deleted = [];
    failing = false;
    useViewStore.setState({ screen: 'settings', settingsSection: 'auto-done' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({
      get_auto_done_rules: () => stored,
      get_auto_done_choices: () => ({ labels: [], repositories: [], authors: [] }),
      set_auto_done_rule_enabled: (args) => {
        if (failing) {
          throw new Error('disk full');
        }
        saved.push(args);
      },
      delete_auto_done_rule: ({ id }) => {
        if (failing) {
          throw new Error('disk full');
        }
        deleted.push(id);
      },
    });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  async function openPage() {
    const user = userEvent.setup();
    render(<SettingsPage onBack={() => undefined} />);
    await screen.findByRole('button', { name: sentence('one') });
    return user;
  }

  async function chooseDelete(user: ReturnType<typeof userEvent.setup>, label: string) {
    await user.click(screen.getByRole('button', { name: moreName(label) }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    return screen.findByRole('alertdialog', { name: 'Delete this rule?' });
  }

  async function confirmDelete(user: ReturnType<typeof userEvent.setup>, label: string) {
    const dialog = await chooseDelete(user, label);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  }

  it('should save a switch and then show it on', async () => {
    const user = await openPage();
    const toggle = screen.getByRole('button', { name: sentence('two') });
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(saved).toEqual([{ id: 2, enabled: true }]);
  });

  it('should keep a switch that fails to save, say why, and clear the message after a later save works', async () => {
    failing = true;
    const user = await openPage();
    const toggle = screen.getByRole('button', { name: sentence('two') });
    await user.click(toggle);

    const message = await screen.findByText(SETTING_SAVE_FAILED);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining(SETTING_SAVE_FAILED));

    failing = false;
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(message).not.toBeInTheDocument();
  });

  it('should ask before deleting, then remove the rule', async () => {
    const user = await openPage();
    const dialog = await chooseDelete(user, 'two');

    expect(dialog).toHaveTextContent(`${sentence('two')}.`);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    expect(deleted).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: sentence('two') })).not.toBeInTheDocument());
    expect(deleted).toEqual([2]);
  });

  it.each(['Cancel', 'Escape'])('should keep the rule and return to its button after %s', async (way) => {
    const user = await openPage();
    const dialog = await chooseDelete(user, 'two');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());

    if (way === 'Escape') {
      await user.keyboard('{Escape}');
    } else {
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    }

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: moreName('two') })).toHaveFocus());
    expect(screen.getByRole('button', { name: sentence('two') })).toBeInTheDocument();
    expect(deleted).toEqual([]);
  });

  it('should keep a rule that fails to delete, say why under it, and announce each failure', async () => {
    failing = true;
    const spoken: string[] = [];
    const user = await openPage();
    setAnnouncer((message) => spoken.push(message));

    await confirmDelete(user, 'two');

    expect(await screen.findByText(AUTO_DONE_RULE_DELETE_FAILED)).toBeInTheDocument();
    const more = screen.getByRole('button', { name: moreName('two') });
    await waitFor(() => expect(more).toHaveFocus());
    expect(more).toHaveAccessibleDescription(expect.stringContaining(AUTO_DONE_RULE_DELETE_FAILED));
    expect(screen.getByRole('button', { name: sentence('two') })).toBeInTheDocument();

    await confirmDelete(user, 'two');

    await waitFor(() => expect(spoken).toEqual([AUTO_DONE_RULE_DELETE_FAILED, AUTO_DONE_RULE_DELETE_FAILED]));
  });

  it.each([
    ['the next rule', 'two', 'three'],
    ['the previous rule when there is no next', 'three', 'two'],
  ])('should move focus to %s after a delete', async (_, removed, focused) => {
    const user = await openPage();

    await confirmDelete(user, removed);

    await waitFor(() => expect(screen.queryByRole('button', { name: sentence(removed) })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: moreName(focused) })).toHaveFocus());
  });

  it('should move focus to the page heading after the last rule is deleted', async () => {
    stored = [rule(1, 'one')];
    const user = await openPage();

    await confirmDelete(user, 'one');

    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Auto-done' })).toHaveFocus());
  });
});
