import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AUTO_DONE_RULE_EXISTS, AUTO_DONE_RULE_SAVE_FAILED, AUTO_DONE_RULE_TOO_BROAD, describeAutoDoneCovered, describeAutoDoneOverlap } from '../feedback/github-errors';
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

const storedSentence = 'Label is Deps or stale, author is Any bot, and type is issue or pull request';
const moreName = `More actions for ${storedSentence}`;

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
  let answer: 'saved' | 'alreadyExists' | 'coveredBy' | 'failed';
  let overlaps: number[];
  let lookups: string[];
  let lookUp: (login: string) => BotLookup | Promise<BotLookup>;

  beforeEach(() => {
    // jsdom lacks scrollTo, which Primer calls to keep the highlighted option in view.
    Element.prototype.scrollTo = () => {};
    stored = [STORED];
    saves = [];
    answer = 'saved';
    overlaps = [];
    lookups = [];
    lookUp = () => ({ kind: 'notFound' });
    useViewStore.setState({ screen: 'settings', settingsSection: 'auto-done' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({
      get_auto_done_rules: () => stored,
      get_auto_done_choices: () => ({
        labels: ['bugfix', 'Deps', 'stale'],
        repositories: ['Acme/web'],
        owners: [],
        authors: [
          { kind: 'bot', login: 'dependabot', avatarUrl: '' },
          { kind: 'person', login: 'Hubot', avatarUrl: '' },
        ],
      }),
      count_auto_done_matches: () => 2,
      check_auto_done_overlaps: () => overlaps,
      set_auto_done_rule_enabled: () => undefined,
      save_auto_done_rule: (args) => {
        if (answer === 'failed') {
          throw new Error('disk full');
        }
        saves.push(args);
        if (answer === 'coveredBy') {
          return { kind: 'coveredBy', ruleId: STORED.id };
        }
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
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Add rule' })).toHaveFocus());
    return user;
  }

  async function chooseFromMenu(user: User, item: 'Edit' | 'Duplicate') {
    await user.click(screen.getByRole('button', { name: moreName }));
    await user.click(await screen.findByRole('menuitem', { name: item }));
    // The form moves focus a frame after it opens, so wait for that before pressing anything in it.
    await waitFor(() => expect(screen.getByRole('heading', { name: item === 'Edit' ? 'Edit rule' : 'Add rule' })).toHaveFocus());
  }

  const picker = (field: string) => screen.getByRole('button', { name: new RegExp(`^${field}( \\(required\\))?: `) });

  const TITLES = { Author: 'Choose authors', Label: 'Choose labels' };

  async function search(user: User, field: keyof typeof TITLES, text: string) {
    await user.click(picker(field));
    const dialog = await screen.findByRole('dialog', { name: TITLES[field] });
    if (text !== '') {
      await user.type(within(dialog).getByRole('combobox'), text);
    }
    return dialog;
  }

  async function chooseField(user: User, position: number, field: string) {
    await user.click(screen.getByRole('button', { name: new RegExp(`^Field for condition ${position}: `) }));
    await user.click(await screen.findByRole('menuitemradio', { name: field }));
  }

  /** Checks or unchecks values in a condition's list, then closes it. */
  async function toggle(user: User, field: string, values: string[]) {
    await user.click(picker(field));
    for (const name of values) {
      await user.click(await screen.findByRole(['Type', 'Status', 'Activity'].includes(field) ? 'menuitemcheckbox' : 'option', { name }));
    }
    await user.keyboard('{Escape}');
  }

  const save = (user: User) => user.click(screen.getByRole('button', { name: 'Save rule' }));
  const conditionsOf = (field: string) => saves[0].conditions.conditions.filter((condition) => condition.field === field);

  it.each([
    ['Label', 'Choose at least one label.', 'Label: Choose labels'],
    ['Repository', 'Choose at least one repository.', 'Repository: Choose repositories'],
    ['Status', 'Choose at least one status.', 'Status: Choose statuses'],
    ['Author', 'Choose at least one author.', 'Author, condition 3: Choose authors'],
  ])('should name an empty %s condition on Save and move focus to it', async (field, message, button) => {
    const user = await addRule();
    await chooseField(user, 3, field);
    await save(user);

    const choose = screen.getByRole('button', { name: button });
    expect(choose).toHaveFocus();
    expect(choose).toHaveAccessibleDescription(message);
    expect(saves).toEqual([]);
  });

  it('should require a type, and choose both for a new rule', async () => {
    const user = await addRule();
    await toggle(user, 'Type', ['Issue', 'Pull request']);
    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    await save(user);

    const types = screen.getByRole('button', { name: 'Type (required): Choose types' });
    expect(types).toHaveFocus();
    expect(types).toHaveAccessibleDescription('Choose at least one type.');
    expect(saves).toEqual([]);
  });

  it('should offer only the statuses an issue can have once Type is Issue alone, and drop the others', async () => {
    const user = await addRule();
    await chooseField(user, 3, 'Status');
    await toggle(user, 'Status', ['Merged', 'Closed']);
    await toggle(user, 'Type', ['Pull request']);

    await user.click(picker('Status'));
    expect(await screen.findAllByRole('menuitemcheckbox')).toHaveLength(4);
    for (const name of ['Newly opened', 'Opened with responses', 'Draft', 'Closed']) {
      expect(screen.getByRole('menuitemcheckbox', { name })).toBeInTheDocument();
    }
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('type')).toEqual([{ field: 'type', op: 'any', values: ['issue'] }]);
    expect(conditionsOf('status')).toEqual([{ field: 'status', op: 'any', values: ['closed'] }]);
  });

  it('should offer no team review request once Type is Issue alone, and drop a chosen one', async () => {
    const user = await addRule();
    await chooseField(user, 3, 'Activity');
    await toggle(user, 'Activity', ['Requested team review', 'Mentioned your team']);
    await toggle(user, 'Type', ['Pull request']);

    await user.click(picker('Activity'));
    expect(await screen.findAllByRole('menuitemcheckbox')).toHaveLength(1);
    expect(screen.getByRole('menuitemcheckbox', { name: 'Mentioned your team' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('activity')).toEqual([{ field: 'activity', op: 'any', values: ['team-mention'] }]);
  });

  it('should exclude the people and bots chosen in a second Author condition, and offer it no groups', async () => {
    const user = await addRule();
    await toggle(user, 'Label', ['Deps']);
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    await chooseField(user, 4, 'Author');
    expect(within(within(screen.getByRole('form', { name: 'Add rule' })).getAllByRole('listitem')[3]).getByText('is none of')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Author, condition 4: Choose authors' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose authors' });
    expect(within(dialog).queryByRole('option', { name: 'Any bot' })).not.toBeInTheDocument();
    await user.type(within(dialog).getByRole('combobox'), 'mona_corp');
    await user.click(await within(dialog).findByRole('option', { name: "Add 'mona_corp' as a person" }));
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('author')).toEqual([
      { field: 'author', op: 'any', values: [{ group: 'people' }, { group: 'bots' }] },
      { field: 'author', op: 'none', values: [{ person: 'mona_corp' }] },
    ]);
  });

  it('should name a missing author, then a rule that matches almost everything, as the draft changes', async () => {
    const user = await addRule();
    await toggle(user, 'Author', ['Other people', 'Any bot']);
    await save(user);

    const authors = screen.getByRole('button', { name: 'Author (required): Choose authors' });
    expect(authors).toHaveFocus();
    expect(authors).toHaveAccessibleDescription('Choose at least one author.');

    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    await toggle(user, 'Author', ['Any bot']);
    await save(user);

    const add = screen.getByRole('button', { name: 'Add condition' });
    expect(add).toHaveFocus();
    expect(add).toHaveAccessibleDescription(AUTO_DONE_RULE_TOO_BROAD);
    expect(saves).toEqual([]);
  });

  it('should save a typed label that is not listed, including one that begins a listed label', async () => {
    const user = await addRule();
    const dialog = await search(user, 'Label', 'Bug');
    expect(within(dialog).getByRole('option', { name: 'bugfix' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('option', { name: "Add 'Bug'" }));
    await user.clear(within(dialog).getByRole('combobox'));
    await user.type(within(dialog).getByRole('combobox'), 'wip');
    await user.click(within(dialog).getByRole('option', { name: "Add 'wip'" }));
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('form', { name: 'Add rule' })).toBeInTheDocument();
    await save(user);

    expect(conditionsOf('label')).toEqual([{ field: 'label', op: 'any', values: ['bug', 'wip'] }]);
  });

  it.each<[string, BotLookup, string[]]>([
    ['finds the bot', { kind: 'found', login: 'renovate', avatarUrl: '' }, ['renovateBot']],
    ['finds no bot', { kind: 'notFound' }, ["Add 'renovate' as a bot", "Add 'renovate' as a person"]],
    ["can't be reached", { kind: 'unavailable' }, ["Add 'renovate' as a bot", "Add 'renovate' as a person"]],
  ])('should offer what fits when GitHub %s', async (_, result, offered) => {
    lookUp = () => result;
    const user = await addRule();
    const dialog = await search(user, 'Author', 'renovate');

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
    const dialog = await search(user, 'Author', 'ren');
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
    const dialog = await search(user, 'Author', 'ren');
    await waitFor(() => expect(lookups).toEqual(['ren']), { timeout: 2000 });
    await user.type(within(dialog).getByRole('combobox'), 'ovate');
    await within(dialog).findByRole('option', { name: 'renovate' }, { timeout: 2000 });
    await act(async () => answerFirst({ kind: 'found', login: 'ren', avatarUrl: '' }));

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['renovateBot']);
  });

  it('should offer only a person for a login with an underscore, without asking GitHub', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = await addRule();
      const dialog = await search(user, 'Author', 'mona_corp');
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
    const dialog = await search(user, 'Author', 'octocat');

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['You']);
  });

  it('should find a listed bot typed with its "[bot]" suffix', async () => {
    const user = await addRule();
    // "[" starts a key name in user-event, so it is doubled.
    const dialog = await search(user, 'Author', 'dependabot[[bot]');

    expect(
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['dependabotBot']);
  });

  it('should choose a typed label with Enter without saving the rule', async () => {
    const user = await addRule();
    const dialog = await search(user, 'Label', 'wip');
    await user.keyboard('{Enter}');

    expect(dialog).toBeInTheDocument();
    expect(saves).toEqual([]);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Label: wip' })).toHaveFocus();
  });

  it('should choose with Enter the bot that replaces the checking line', async () => {
    lookUp = () => ({ kind: 'found', login: 'renovate', avatarUrl: '' });
    const user = await addRule();
    const dialog = await search(user, 'Author', 'renovate');
    await within(dialog).findByRole('option', { name: 'renovate' }, { timeout: 2000 });
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Author (required): Other people, Any bot, renovate' })).toBeInTheDocument();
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

    await toggle(user, 'Label', ['stale']);
    expect(screen.queryByText(AUTO_DONE_RULE_EXISTS)).not.toBeInTheDocument();
  });

  /** The rule named under the banner with this title. */
  const bannerNaming = async (title: string) => within(await screen.findByRole('list', { name: title })).getByRole('listitem');

  it('should keep the form open for a covered rule, name the rule that covers it, and drop the message once that rule is off', async () => {
    answer = 'coveredBy';
    const user = await addRule();
    await toggle(user, 'Label', ['Deps']);
    const spoken: string[] = [];
    setAnnouncer((message) => spoken.push(message));
    await save(user);

    const { title, next } = describeAutoDoneCovered(false);
    expect(await bannerNaming(title)).toHaveTextContent(storedSentence);
    expect(spoken).toEqual([`${title}. ${storedSentence}. ${next}`]);
    expect(screen.getByRole('button', { name: 'Label: Deps' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: storedSentence }));
    await waitFor(() => expect(screen.queryByText(title)).not.toBeInTheDocument());
  });

  it('should warn about an overlapping rule before Save, and still save', async () => {
    overlaps = [STORED.id];
    const user = await addRule();
    await toggle(user, 'Label', ['Deps']);

    expect(await bannerNaming(describeAutoDoneOverlap(false, 1, 'issues and pull requests').title)).toHaveTextContent(storedSentence);
    await save(user);
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(saves).toHaveLength(1);
  });

  it('should keep the draft when saving fails', async () => {
    answer = 'failed';
    const user = await openPage();
    await chooseFromMenu(user, 'Edit');
    await toggle(user, 'Label', ['stale']);
    await save(user);

    expect(await screen.findByText(AUTO_DONE_RULE_SAVE_FAILED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Label: Deps' })).toBeInTheDocument();
  });

  it('should save an edit under the same id, keep its switch, and return to its button', async () => {
    const user = await openPage();
    screen.getByRole('button', { name: moreName }).focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('menuitem', { name: 'Edit' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Edit rule' })).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await toggle(user, 'Label', ['stale']);
    await save(user);

    const updated = 'Label is Deps, author is Any bot, and type is issue or pull request';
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

  it('should list the chosen values first, and not reorder them while the list is open', async () => {
    const user = await openPage();
    await chooseFromMenu(user, 'Edit');
    const dialog = await search(user, 'Label', '');
    const labels = () =>
      within(dialog)
        .getAllByRole('option')
        .map((option) => option.textContent);
    expect(labels()).toEqual(['Deps', 'stale', 'bugfix']);

    await user.click(within(dialog).getByRole('option', { name: 'Deps' }));
    expect(labels()).toEqual(['Deps', 'stale', 'bugfix']);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Label: stale' })).toHaveFocus();
  });

  it('should move focus to a neighbor after a condition is added or removed', async () => {
    const user = await addRule();
    await user.click(screen.getByRole('button', { name: 'Add condition' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Field for condition 4: Label' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Remove label condition 3' }));
    expect(screen.getByRole('button', { name: 'Field for condition 3: Label' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Remove label condition' }));
    expect(picker('Author')).toHaveFocus();
  });

  it('should keep a short list open while choosing', async () => {
    const user = await addRule();
    await chooseField(user, 3, 'Status');
    await user.click(picker('Status'));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Closed' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Merged' }));
    await user.keyboard('{Escape}');
    await save(user);

    expect(conditionsOf('status')).toEqual([{ field: 'status', op: 'any', values: ['merged', 'closed'] }]);
  });
});
