import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import type { PullRequestStack } from '../../ipc/bindings/PullRequestStack';
import type { StackEntry } from '../../ipc/bindings/StackEntry';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeConversation, makeThread } from './conversation-fixtures';
import { ConversationPane } from './conversation-pane';

function entry(number: number, title: string, overrides: Partial<StackEntry> = {}): StackEntry {
  return { number, title, url: `https://github.com/acme/frontend/pull/${number}`, headRefName: `branch-${number}`, state: 'open', isDraft: false, checkStatus: null, isCurrent: false, blockedByDraft: false, autoMerge: false, ...overrides };
}

const stack: PullRequestStack = {
  number: 7,
  url: 'https://github.com/acme/frontend/stack/7',
  baseRefName: 'main',
  entries: [entry(43, 'Top change'), entry(42, 'Middle change', { isCurrent: true, checkStatus: 'passing' }), entry(41, 'Bottom change', { state: 'merged' })],
};

const checks: PullRequestChecks = {
  state: 'success',
  headRefOid: 'abcdef0123456789abcdef0123456789abcdef01',
  mergeConflicts: false,
  autoMerge: false,
  checks: [{ name: 'scan', workflowName: null, event: null, status: 'expected', conclusion: null, startedAt: null, completedAt: null, url: null, isRequired: true }],
  totalCount: 1,
  checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
  conversationOutdated: false,
  stack,
};

const BRANCH = { name: 'branch-42', refId: 'ref-1', repoNameWithOwner: 'acme/frontend' };

function stackBox() {
  return screen.findByRole('region', { name: 'Stack #7' });
}

describe('StackBox', () => {
  beforeEach(() => {
    useInboxStore.setState({ threads: [makeThread()], pending: new Map(), openedThread: null });
    useViewStore.setState({ openId: 't1', nav: { kind: 'bookmarked' }, scope: 'view', query: '' });
  });

  it('should say the current pull request has checks running while the PR checks section lists an expected check', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: () => checks });
    render(<ConversationPane />);

    const current = within(await stackBox()).getByRole('listitem', { current: true });

    expect(within(current).getByRole('img', { name: 'Checks running' })).toBeVisible();
  });

  it('should list the stack top first, then the base branch, and link every pull request but the current one', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: () => checks });
    render(<ConversationPane />);

    const box = await stackBox();
    const rows = within(box).getAllByRole('listitem');

    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Top change'), expect.stringContaining('Middle change'), expect.stringContaining('Bottom change'), 'main']);
    expect(rows[1]).toHaveAttribute('aria-current', 'true');
    expect(
      within(box)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')])
    ).toEqual([
      ['Stack #7', 'https://github.com/acme/frontend/stack/7'],
      ['Top change', 'https://github.com/acme/frontend/pull/43'],
      ['Bottom change', 'https://github.com/acme/frontend/pull/41'],
    ]);
  });

  it('should say that a pull request without checks is blocked by a draft below it', async () => {
    const blockedStack = { ...stack, entries: [entry(42, 'Ready change', { isCurrent: true, blockedByDraft: true }), entry(41, 'Draft change', { isDraft: true })] };
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: () => ({ ...checks, state: null, checks: [], totalCount: 0, stack: blockedStack }) });
    render(<ConversationPane />);

    const current = within(await stackBox()).getByRole('listitem', { current: true });

    expect(within(current).getByText('Blocked downstack')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'PR checks' })).getByText('A pull request below it in the stack is still a draft.')).toBeVisible();
  });

  it('should count and mark only the pull requests that merge automatically with the current one', async () => {
    const autoMergeStack = { ...stack, entries: [entry(43, 'Top change'), entry(42, 'Middle change', { isCurrent: true, autoMerge: true }), entry(41, 'Bottom change', { autoMerge: true }), entry(40, 'Merged change', { state: 'merged' })] };
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: () => ({ ...checks, autoMerge: true, stack: autoMergeStack }) });
    render(<ConversationPane />);

    const rows = within(await stackBox()).getAllByRole('listitem');

    expect(rows.filter((row) => within(row).queryByRole('button', { name: 'Auto-merge is on' }) !== null)).toEqual([rows[1], rows[2]]);
    expect(screen.getByText('This pull request and 1 other in the stack will merge automatically when they all meet the merge requirements.')).toBeVisible();
  });

  it('should explain auto-merge from the clock of a pull request other than the current one', async () => {
    const autoMergeStack = { ...stack, entries: [entry(43, 'Top change', { autoMerge: true }), entry(42, 'Middle change', { autoMerge: true }), entry(41, 'Current change', { isCurrent: true, autoMerge: true })] };
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: () => ({ ...checks, autoMerge: true, stack: autoMergeStack }) });
    render(<ConversationPane />);
    const [topRow] = within(await stackBox()).getAllByRole('listitem');

    await userEvent.click(within(topRow).getByRole('button', { name: 'Auto-merge is on' }));

    expect(await screen.findByRole('dialog', { name: 'Auto-merge is on' })).toHaveAccessibleDescription('This pull request and 2 others in the stack will merge automatically when they all meet the merge requirements.');
  });

  // `findByRole` fails when the stack shows twice.
  it.each([
    { name: 'a merged pull request', state: 'merged', branch: null },
    { name: 'a merged pull request whose branch can still be deleted', state: 'merged', branch: BRANCH },
    { name: 'a closed pull request', state: 'closed', branch: null },
    { name: 'a closed pull request whose branch can still be deleted', state: 'closed', branch: BRANCH },
  ] as const)('should show once on $name', async ({ state, branch }) => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ state, branch }), fetch_pr_checks: () => checks });
    render(<ConversationPane />);

    expect(await stackBox()).toBeInTheDocument();
  });

  it('should disappear when a thread without a stack opens', async () => {
    useInboxStore.setState({ threads: [makeThread(), makeThread({ id: 't2' })] });
    installTauriMocks({
      get_cached_conversation: () => null,
      fetch_conversation: () => makeConversation(),
      fetch_pr_checks: (args) => ({ ...checks, stack: (args as { threadId: string }).threadId === 't1' ? stack : null }),
    });
    render(<ConversationPane />);
    await stackBox();

    act(() => useViewStore.setState({ openId: 't2' }));
    await screen.findByRole('button', { name: "Some checks haven't completed yet" });

    expect(screen.queryByRole('region', { name: 'Stack #7' })).not.toBeInTheDocument();
  });
});
