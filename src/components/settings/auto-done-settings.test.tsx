import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AUTO_DONE_RULE_DELETE_FAILED, AUTO_DONE_RULE_SAVE_FAILED, SETTING_SAVE_FAILED } from '../feedback/github-errors';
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

const sentence = (label: string) => `Label is ${label}, author is Any bot, and type is issue or pull request`;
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
      get_auto_done_choices: () => ({ labels: [], repositories: [], owners: [], authors: [] }),
      set_auto_done_rule_enabled: (args) => {
        if (failing) {
          throw new Error('disk full');
        }
        saved.push(args);
      },
      // The core stores a rule's conditions in its own order.
      save_auto_done_rule: ({ conditions }) => {
        if (failing) {
          throw new Error('disk full');
        }
        const savedRule = { id: Math.max(0, ...stored.map((rule) => rule.id)) + 1, enabled: true, conditions: { ...conditions, conditions: [...conditions.conditions].reverse() } };
        stored = [...stored, savedRule];
        return { kind: 'saved', rule: savedRule };
      },
      delete_auto_done_rule: ({ id }) => {
        if (failing) {
          throw new Error('disk full');
        }
        deleted.push(id);
        stored = stored.filter((rule) => rule.id !== id);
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

  async function openEmptyPage() {
    const user = userEvent.setup();
    render(<SettingsPage onBack={() => undefined} />);
    await screen.findByText('No rules yet.');
    return user;
  }

  const suggestion = (name: string) => screen.getByRole('button', { name: `Add suggested rule: ${name}` });

  async function edit(user: ReturnType<typeof userEvent.setup>, label: string) {
    await user.click(screen.getByRole('button', { name: moreName(label) }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Edit rule' })).toHaveFocus());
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

  it('should open no second form while one is open', async () => {
    const user = await openPage();
    await edit(user, 'two');
    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));

    expect(screen.queryByRole('button', { name: 'Add rule' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: moreName('one') }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    // The one form still holds the change made to it.
    expect(screen.getByRole('form', { name: 'Edit rule' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Label: two' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: moreName('one') })).toBeInTheDocument();
  });

  it('should add a suggestion in one press, focus its rule, and keep the other suggestions', async () => {
    stored = [];
    const user = await openEmptyPage();
    const added = 'Merged or closed pull requests authored by bots';
    await user.click(suggestion(added));

    await waitFor(() => expect(screen.getByRole('button', { name: 'More actions for Author is Any bot, type is pull request, and status is merged or closed' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: `Add suggested rule: ${added}` })).not.toBeInTheDocument();
    expect(suggestion('Merged or closed pull requests authored by other people')).toBeInTheDocument();
    expect(suggestion('Merged pull requests authored by you')).toBeInTheDocument();
  });

  it('should stop offering suggestions once a rule is saved from the form, even after it is deleted', async () => {
    stored = [];
    const user = await openEmptyPage();
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();
    // A new rule saves once its empty Label condition is gone and it covers only one type.
    await user.click(await screen.findByRole('button', { name: 'Remove label condition' }));
    await user.click(await screen.findByRole('button', { name: /^Type \(required\): / }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Issue' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Save rule' }));

    await user.click(await screen.findByRole('button', { name: /^More actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

    await screen.findByText('No rules yet.');
    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();
  });

  it('should keep the remaining suggestions but not offer an added one again after its rule is deleted', async () => {
    stored = [];
    const user = await openEmptyPage();
    const added = 'Merged pull requests authored by you';
    await user.click(suggestion(added));
    await user.click(await screen.findByRole('button', { name: 'More actions for Author is You, type is pull request, and status is merged' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

    await screen.findByText('No rules yet.');
    expect(screen.queryByRole('button', { name: `Add suggested rule: ${added}` })).not.toBeInTheDocument();
    expect(suggestion('Merged or closed pull requests authored by bots')).toBeInTheDocument();
    expect(suggestion('Merged or closed pull requests authored by other people')).toBeInTheDocument();
  });

  it('should dismiss the remaining suggestions when Add rule opens the manual form', async () => {
    stored = [];
    const user = await openEmptyPage();
    await user.click(suggestion('Merged or closed pull requests authored by bots'));
    await screen.findByRole('button', { name: 'More actions for Author is Any bot, type is pull request, and status is merged or closed' });

    await user.click(screen.getByRole('button', { name: 'Add rule' }));

    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();
  });

  it.each(['Edit', 'Duplicate'])('should hide the remaining suggestions while %s has the form open, and offer them again after Cancel', async (action) => {
    stored = [];
    const user = await openEmptyPage();
    await user.click(suggestion('Merged or closed pull requests authored by bots'));
    await user.click(await screen.findByRole('button', { name: 'More actions for Author is Any bot, type is pull request, and status is merged or closed' }));
    await user.click(await screen.findByRole('menuitem', { name: action }));

    await screen.findByRole('button', { name: 'Save rule' });
    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(suggestion('Merged or closed pull requests authored by other people')).toBeInTheDocument();
    expect(suggestion('Merged pull requests authored by you')).toBeInTheDocument();
  });

  it('should not offer suggestions again after leaving and returning to the page', async () => {
    stored = [];
    const user = await openEmptyPage();
    await user.click(suggestion('Merged or closed pull requests authored by bots'));
    await screen.findByRole('button', { name: 'More actions for Author is Any bot, type is pull request, and status is merged or closed' });

    await user.click(screen.getByRole('treeitem', { name: 'General' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add rule', hidden: true })).not.toBeInTheDocument());
    await user.click(screen.getByRole('treeitem', { name: 'Auto-done' }));

    await screen.findByRole('button', { name: 'More actions for Author is Any bot, type is pull request, and status is merged or closed' });
    expect(screen.queryByRole('button', { name: /^Add suggested rule/ })).not.toBeInTheDocument();
  });

  it('should keep a new rule last until the user leaves and returns, then sort it', async () => {
    stored = [rule(1, 'one'), rule(2, 'two')];
    const user = await openPage();
    const moreButtons = () => screen.getAllByRole('button', { name: /^More actions for/ }).map((button) => button.getAttribute('aria-label'));

    await user.click(screen.getByRole('button', { name: moreName('one') }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await user.click(await screen.findByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(moreButtons()).toEqual([moreName('one'), moreName('two'), moreName('one')]));

    await user.click(screen.getByRole('treeitem', { name: 'General' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add rule', hidden: true })).not.toBeInTheDocument());
    await user.click(screen.getByRole('treeitem', { name: 'Auto-done' }));

    await screen.findByRole('button', { name: 'Add rule' });
    expect(moreButtons()).toEqual([moreName('one'), moreName('one'), moreName('two')]);
  });

  it('should keep a suggestion that fails to save, say why, and add it on a later press', async () => {
    stored = [];
    failing = true;
    const user = await openEmptyPage();
    const add = suggestion('Merged pull requests authored by you');
    await user.click(add);

    await screen.findByText(AUTO_DONE_RULE_SAVE_FAILED);
    expect(add).toHaveAccessibleDescription(expect.stringContaining(AUTO_DONE_RULE_SAVE_FAILED));

    failing = false;
    await user.click(add);

    expect(await screen.findByRole('button', { name: 'Author is You, type is pull request, and status is merged' })).toBeInTheDocument();
    expect(screen.queryByText(AUTO_DONE_RULE_SAVE_FAILED)).not.toBeInTheDocument();
  });
});
