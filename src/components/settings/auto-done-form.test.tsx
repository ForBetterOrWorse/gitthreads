import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AUTO_DONE_RULE_EXISTS, AUTO_DONE_RULE_SAVE_FAILED, AUTO_DONE_RULE_TOO_BROAD } from '../feedback/github-errors';
import { setAnnouncer } from '../live-region/announce';
import { SettingsPage } from './settings-page';

const STORED: AutoDoneFilter = {
  id: 7,
  enabled: true,
  conditions: {
    match: 'all',
    conditions: [
      { field: 'author', op: 'any', values: [{ group: 'bots' }] },
      { field: 'label', op: 'any', values: ['deps', 'stale'] },
      { field: 'type', op: 'any', values: ['issue', 'pull-request'] },
    ],
  },
};

const moreName = 'More actions for Type is issue or pull request, label is Deps or stale, and author is Any bot';

// Under Node, Primer's list announcer finds no `live-region` element class, so this stands in for the browser's.
customElements.define(
  'live-region',
  class extends HTMLElement {
    clear() {}
    announce() {
      return { cancel: () => undefined };
    }
  }
);

describe('the Auto-done rule form', () => {
  let stored: AutoDoneFilter[];
  let saves: { id: number | null; conditions: AutoDoneFilterConditions }[];
  let answer: 'saved' | 'alreadyExists' | 'failed';
  let lookups: string[];
  let lookUp: (login: string) => BotLookup | Promise<BotLookup>;

  beforeEach(() => {
    // jsdom lacks scrollTo, which Primer calls to keep the highlighted option in view.
    Element.prototype.scrollTo = () => {};
    stored = [STORED];
    saves = [];
    answer = 'saved';
    lookups = [];
    lookUp = () => ({ kind: 'notFound' });
    useViewStore.setState({ screen: 'settings', settingsSection: 'auto-done' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({
      get_auto_done_rules: () => stored,
      get_auto_done_choices: () => ({
        labels: ['bugfix', 'Deps', 'stale'],
        repositories: ['Acme/web'],
        authors: [
          { kind: 'bot', login: 'dependabot', avatarUrl: '' },
          { kind: 'person', login: 'Hubot', avatarUrl: '' },
        ],
      }),
      count_auto_done_matches: () => 2,
      save_auto_done_rule: (args) => {
        if (answer === 'failed') {
          throw new Error('disk full');
        }
        saves.push(args);
        return answer === 'alreadyExists' ? { kind: 'alreadyExists' } : { kind: 'saved', rule: { id: args.id ?? 8, enabled: args.id !== null, conditions: args.conditions } };
      },
      look_up_bot: ({ login }) => {
        lookups.push(login);
        return lookUp(login);
      },
    });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  async function openPage() {
    const user = userEvent.setup();
    render(<SettingsPage onBack={() => undefined} />);
    await screen.findByRole('button', { name: 'Add rule' });
    return user;
  }

  type User = Awaited<ReturnType<typeof openPage>>;

  async function addRule() {
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose labels' })).toHaveFocus());
    return user;
  }

  async function chooseFromMenu(user: User, item: 'Edit' | 'Duplicate') {
    await user.click(screen.getByRole('button', { name: moreName }));
    await user.click(await screen.findByRole('menuitem', { name: item }));
    // The form moves focus a frame after it opens, so wait for that before pressing anything in it.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose types' })).toHaveFocus());
  }

  async function search(user: User, button: string, text: string) {
    await user.click(screen.getByRole('button', { name: button }));
    const dialog = await screen.findByRole('dialog', { name: button });
    if (text !== '') {
      await user.type(within(dialog).getByRole('combobox'), text);
    }
    return dialog;
  }

  const save = (user: User) => user.click(screen.getByRole('button', { name: 'Save rule' }));
  const conditionsOf = (field: string) => saves[0].conditions.conditions.filter((condition) => condition.field === field);

  it.each([
    ['Label', 'Choose at least one label.', 'Choose labels'],
    ['Repository', 'Choose at least one repository.', 'Choose repositories'],
    ['Status', 'Choose at least one status.', 'Choose statuses'],
    ['Except author', 'Choose at least one author.', 'Choose excluded authors'],
  ])('should name an empty %s condition on Save and move focus to it', async (field, message, button) => {
    const user = await addRule();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Field for condition 3' }), field);
    await save(user);

    const choose = screen.getByRole('button', { name: button });
    expect(choose).toHaveFocus();
    expect(choose).toHaveAccessibleDescription(message);
    expect(saves).toEqual([]);
  });

  it('should require a type, and choose both for a new rule', async () => {
    const user = await addRule();
    await user.click(screen.getByRole('button', { name: 'Remove Issue' }));
    await user.click(screen.getByRole('button', { name: 'Remove Pull request' }));
    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    await save(user);

    const types = screen.getByRole('button', { name: 'Choose types' });
    expect(types).toHaveFocus();
    expect(types).toHaveAccessibleDescription('Choose at least one type.');
    expect(saves).toEqual([]);
  });

  it('should offer only the statuses an issue can have once Type is Issue alone, and drop the others', async () => {
    const user = await addRule();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Field for condition 3' }), 'Status');
    await user.click(screen.getByRole('button', { name: 'Choose statuses' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Merged' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Closed' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Remove Pull request' }));

    await user.click(screen.getByRole('button', { name: 'Choose statuses' }));
    expect((await screen.findAllByRole('menuitemcheckbox')).map((option) => option.textContent)).toEqual(['Newly opened', 'Open', 'Closed']);
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('type')).toEqual([{ field: 'type', op: 'any', values: ['issue'] }]);
    expect(conditionsOf('status')).toEqual([{ field: 'status', op: 'any', values: ['closed'] }]);
  });

  it('should name a missing author, then a rule that matches almost everything, as the draft changes', async () => {
    const user = await addRule();
    await user.click(screen.getByRole('button', { name: 'Remove Other people' }));
    await user.click(screen.getByRole('button', { name: 'Remove Any bot' }));
    await save(user);

    const authors = screen.getByRole('button', { name: 'Choose authors' });
    expect(authors).toHaveFocus();
    expect(authors).toHaveAccessibleDescription('Choose at least one author.');

    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    const dialog = await search(user, 'Choose authors', '');
    await user.click(within(dialog).getByRole('option', { name: 'Any bot' }));
    await user.keyboard('{Escape}');
    await save(user);

    const add = screen.getByRole('button', { name: 'Add condition' });
    expect(add).toHaveFocus();
    expect(add).toHaveAccessibleDescription(AUTO_DONE_RULE_TOO_BROAD);
    expect(saves).toEqual([]);
  });

  it('should save a typed label that is not listed, including one that begins a listed label', async () => {
    const user = await addRule();
    const dialog = await search(user, 'Choose labels', 'Bug');
    expect(within(dialog).getByRole('option', { name: 'bugfix' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('option', { name: "Use 'Bug'" }));
    await user.clear(within(dialog).getByRole('combobox'));
    await user.type(within(dialog).getByRole('combobox'), 'wip');
    await user.click(within(dialog).getByRole('option', { name: "Use 'wip'" }));
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('form', { name: 'Add rule' })).toBeInTheDocument();
    await save(user);

    expect(conditionsOf('label')).toEqual([{ field: 'label', op: 'any', values: ['bug', 'wip'] }]);
  });

  it.each<[string, BotLookup, string[]]>([
    ['finds the bot', { kind: 'found', login: 'renovate', avatarUrl: '' }, ['renovate']],
    ['finds no bot', { kind: 'notFound' }, ["Add 'renovate' as a bot", "Add 'renovate' as a person"]],
    ["can't be reached", { kind: 'unavailable' }, ["Add 'renovate' as a bot", "Add 'renovate' as a person"]],
  ])('should offer what fits when GitHub %s', async (_, result, offered) => {
    lookUp = () => result;
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', 'renovate');

    expect(within(dialog).getByRole('option', { name: 'Checking GitHub…' })).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(within(dialog).queryByRole('option', { name: 'Checking GitHub…' })).not.toBeInTheDocument(), { timeout: 2000 });
    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(offered);
    expect(lookups).toEqual(['renovate']);
  });

  it('should not show the answer for earlier text while the new text is being checked', async () => {
    lookUp = (login) => (login === 'ren' ? { kind: 'found', login: 'ren', avatarUrl: '' } : new Promise(() => undefined));
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', 'ren');
    await within(dialog).findByRole('option', { name: 'ren' }, { timeout: 2000 });
    await user.type(within(dialog).getByRole('combobox'), 'ovate');

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['Checking GitHub…']);
  });

  it('should drop an answer that arrives after the one for the typed text', async () => {
    let answerFirst: (result: BotLookup) => void = () => undefined;
    lookUp = (login) =>
      login === 'ren'
        ? new Promise((resolve) => {
            answerFirst = resolve;
          })
        : { kind: 'found', login: 'renovate', avatarUrl: '' };
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', 'ren');
    await waitFor(() => expect(lookups).toEqual(['ren']), { timeout: 2000 });
    await user.type(within(dialog).getByRole('combobox'), 'ovate');
    await within(dialog).findByRole('option', { name: 'renovate' }, { timeout: 2000 });
    await act(async () => answerFirst({ kind: 'found', login: 'ren', avatarUrl: '' }));

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['renovate']);
  });

  it('should offer only a person for a login with an underscore, without asking GitHub', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = await addRule();
      const dialog = await search(user, 'Choose authors', 'mona_corp');
      await vi.advanceTimersByTimeAsync(1000);

      expect(
        within(dialog)
          .getAllByRole('option')
          .map((option) => option.textContent)
      ).toEqual(["Add 'mona_corp' as a person"]);
      expect(lookups).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("should offer You for the user's own login", async () => {
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', 'octocat');

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['You']);
  });

  it('should find a listed bot typed with its "[bot]" suffix', async () => {
    const user = await addRule();
    // "[" starts a key name in user-event, so it is doubled.
    const dialog = await search(user, 'Choose authors', 'dependabot[[bot]');

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['dependabot']);
  });

  it('should choose a typed label with Enter without saving the rule', async () => {
    const user = await addRule();
    const dialog = await search(user, 'Choose labels', 'wip');
    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Remove wip' })).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    expect(saves).toEqual([]);
  });

  it('should choose with Enter the bot that replaces the checking line', async () => {
    lookUp = () => ({ kind: 'found', login: 'renovate', avatarUrl: '' });
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', 'renovate');
    await within(dialog).findByRole('option', { name: 'renovate' }, { timeout: 2000 });
    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Remove renovate' })).toBeInTheDocument();
  });

  it('should say a duplicate already exists, and drop the message once the draft changes', async () => {
    answer = 'alreadyExists';
    const user = await openPage();
    await chooseFromMenu(user, 'Duplicate');
    await screen.findByRole('form', { name: 'Add rule' });
    const spoken: string[] = [];
    setAnnouncer((message) => spoken.push(message));
    await save(user);

    expect(await screen.findByText(AUTO_DONE_RULE_EXISTS)).toBeInTheDocument();
    expect(spoken).toEqual([AUTO_DONE_RULE_EXISTS]);
    expect(screen.getByRole('button', { name: 'Save rule' })).toHaveFocus();
    expect(saves[0].id).toBeNull();
    expect(saves[0].conditions.conditions).toHaveLength(STORED.conditions.conditions.length);
    expect(saves[0].conditions.conditions).toEqual(expect.arrayContaining(STORED.conditions.conditions));

    await user.click(screen.getByRole('button', { name: 'Remove stale' }));
    expect(screen.queryByText(AUTO_DONE_RULE_EXISTS)).not.toBeInTheDocument();
  });

  it('should keep the draft when saving fails', async () => {
    answer = 'failed';
    const user = await openPage();
    await chooseFromMenu(user, 'Edit');
    await user.click(screen.getByRole('button', { name: 'Remove stale' }));
    await save(user);

    expect(await screen.findByText(AUTO_DONE_RULE_SAVE_FAILED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Deps' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove stale' })).not.toBeInTheDocument();
  });

  it('should save an edit under the same id, keep its switch, and return to its button', async () => {
    const user = await openPage();
    screen.getByRole('button', { name: moreName }).focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('menuitem', { name: 'Edit' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose types' })).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove stale' }));
    await save(user);

    const updated = 'Type is issue or pull request, label is Deps, and author is Any bot';
    await waitFor(() => expect(screen.getByRole('button', { name: `More actions for ${updated}` })).toHaveFocus());
    expect(saves).toEqual([expect.objectContaining({ id: 7 })]);
    expect(screen.getByRole('button', { name: updated })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: moreName })).not.toBeInTheDocument();
  });

  it.each([
    ['Add rule', 'Add rule'],
    ['Edit', moreName],
    ['Duplicate', moreName],
  ])('should return focus after Cancel to what %s opened from', async (way, returned) => {
    const user = await openPage();
    if (way === 'Add rule') {
      await user.click(screen.getByRole('button', { name: 'Add rule' }));
    } else {
      await chooseFromMenu(user, way as 'Edit' | 'Duplicate');
    }
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.getByRole('button', { name: returned })).toHaveFocus());
  });

  it('should open a suggestion, return to it after Cancel, and focus the rule it saves', async () => {
    stored = [];
    const user = await openPage();
    const use = () => screen.getByRole('button', { name: 'Use suggestion: Issue is closed, and author is Other people' });
    await user.click(use());
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(use()).toHaveFocus());

    await user.click(use());
    await screen.findByRole('form', { name: 'Add rule' });
    await save(user);

    await waitFor(() => expect(screen.getByRole('button', { name: 'More actions for Issue is closed, and author is Other people' })).toHaveFocus());
  });

  it('should move focus to the next token, then the previous one, then Choose', async () => {
    const user = await addRule();
    const dialog = await search(user, 'Choose authors', '');
    await user.click(within(dialog).getByRole('option', { name: 'You' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Remove Any bot' }));
    expect(screen.getByRole('button', { name: 'Remove You' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await chooseFromMenu(user, 'Edit');
    await user.click(screen.getByRole('button', { name: 'Remove Deps' }));
    expect(screen.getByRole('button', { name: 'Remove stale' })).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Choose labels' })).toHaveFocus();

    screen.getByRole('button', { name: 'Remove Any bot' }).focus();
    await user.keyboard('{Backspace}');
    expect(screen.getByRole('button', { name: 'Choose authors' })).toHaveFocus();
  });

  it('should move focus to a neighbor after a condition is added or removed', async () => {
    const user = await addRule();
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Field for condition 4' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Remove label condition 3' }));
    expect(screen.getByRole('combobox', { name: 'Field for condition 3' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    expect(screen.getByRole('button', { name: 'Choose authors' })).toHaveFocus();
  });

  it('should keep a short list open while choosing', async () => {
    const user = await addRule();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Field for condition 3' }), 'Status');
    await user.click(screen.getByRole('button', { name: 'Choose statuses' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Closed' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Merged' }));
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('status')).toEqual([{ field: 'status', op: 'any', values: ['merged', 'closed'] }]);
  });
});
