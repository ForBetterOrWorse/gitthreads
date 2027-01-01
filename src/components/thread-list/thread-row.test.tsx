import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ListItem } from '../../inbox/select-items';
import { usePreferencesStore } from '../../store/preferences-store';
import { makeThread } from '../conversation/conversation-fixtures';
import { teamLabel, ThreadRow } from './thread-row';

const attention = { category: 'review-requested' as const, events: [{ id: 'e1', createdAt: '2026-06-02T12:00:00Z' }], latestEventAt: '2026-06-02T12:00:00Z', unread: true, teams: [] };

function setupRow(item: ListItem, props: Partial<Parameters<typeof ThreadRow>[0]> = {}) {
  const handlers = { onToggleSelect: vi.fn(), registerRow: vi.fn(), onOpen: vi.fn(), onKeyDown: vi.fn(), onFocusRow: vi.fn(), onAction: vi.fn() };
  render(<ThreadRow item={item} index={0} offset={0} showRepoName open={false} tabbable selected={false} unavailableReason={null} {...handlers} {...props} />);
  return handlers;
}

describe('ThreadRow', () => {
  it('should show the category label of an attention item in the parent Need attention view', () => {
    const thread = makeThread({ id: 't1' });
    setupRow({ key: 't1:review-requested', thread, attention }, { showCategory: true });

    expect(screen.getByText('Requested your review')).toBeInTheDocument();
    expect(screen.getByRole('row').getAttribute('aria-label')).toContain('Requested your review');
  });

  it('should draw a thread item unread while one of its items is', () => {
    const thread = makeThread({
      id: 't1',
      unread: false,
      attention: [
        { ...attention, category: 'assign', unread: false },
        { ...attention, category: 'mention' },
      ],
    });
    setupRow({ key: 't1', thread, attention: null });

    expect(screen.getByRole('row')).toHaveAccessibleName(/^Unread, /);
  });

  it('should show the newest update kind with a count of the others, and name every kind to a screen reader', () => {
    const thread = makeThread({ id: 't1', unread: true, updates: ['commented', 'pushed'] });
    setupRow({ key: 't1', thread, attention: null });

    expect(screen.getByText('Commented +1')).toBeInTheDocument();
    expect(screen.getByRole('row')).toHaveAccessibleName(/Commented, Pushed$/);
  });

  it.each([
    ['alone on a read row', { unread: false }, 'Workflows need approval', /Workflows need approval$/],
    ['before the updates of an unread row', { unread: true, updates: ['commented', 'pushed'] }, 'Workflows need approval +2', /Workflows need approval, Commented, Pushed$/],
  ] satisfies [string, Parameters<typeof makeThread>[0], string, RegExp][])('should say that workflows need approval %s', (_, overrides, text, name) => {
    setupRow({ key: 't1', thread: makeThread({ id: 't1', workflowsNeedApproval: true, ...overrides }), attention: null });

    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('row')).toHaveAccessibleName(name);
  });

  it('should show no update on a read attention item while its thread has updates', () => {
    const thread = makeThread({ id: 't1', unread: true, updates: ['commented'] });
    setupRow({ key: 't1:review-requested', thread, attention: { ...attention, unread: false } });

    expect(screen.queryByText('Commented')).not.toBeInTheDocument();
  });

  it('should name the author, the author tag, and the check status to a screen reader', () => {
    const thread = makeThread({ id: 't1', repoFullName: 'acme/web', authorLogin: 'octocat', authorAvatarUrl: 'https://example.com/octocat.png', authorAssociation: 'member', checkStatus: 'failing' });
    setupRow({ key: 't1', thread, attention: null });

    expect(screen.getByRole('row')).toHaveAccessibleName(/acme\/web, Opened by octocat, Member, Checks failing, /);
  });

  it('should mark a bot author with the [bot] suffix, on screen and to a screen reader', () => {
    const thread = makeThread({ id: 't1', authorLogin: 'renovate', openedByBot: true });
    setupRow({ key: 't1', thread, attention: null });

    expect(screen.getByText('renovate[bot]')).toBeInTheDocument();
    expect(screen.getByRole('row')).toHaveAccessibleName(/Opened by renovate\[bot\], /);
  });

  it('should leave out the category label in a category view', () => {
    const thread = makeThread({ id: 't1' });
    setupRow({ key: 't1:review-requested', thread, attention });

    expect(screen.queryByText('Requested your review')).not.toBeInTheDocument();
  });

  it('should name every team of a team list item to a screen reader', () => {
    const thread = makeThread({ id: 't1', orgLogin: 'acme' });
    setupRow({ key: 't1:team-mention', thread, attention: { ...attention, category: 'team-mention', teams: ['acme/frontend', 'acme/platform'] } }, { showTeams: true });

    expect(screen.getByText('frontend +1')).toBeInTheDocument();
    expect(screen.getByRole('row').getAttribute('aria-label')).toContain('acme/frontend, acme/platform');
  });

  it('should take the unread state of an attention item, not of its thread', () => {
    const thread = makeThread({ id: 't1', unread: false });
    setupRow({ key: 't1:review-requested', thread, attention });

    expect(screen.getByRole('row')).toHaveAccessibleName(/^Unread, /);
  });

  it.each([
    ['say a due reminder is due, in place of Unread', { dueAt: '2026-06-01T09:00:00Z', isDue: true, leavesAt: null }, /^Reminder due, /],
    ['not call an unread thread with an upcoming reminder unread', { dueAt: '2026-06-09T09:00:00Z', isDue: false, leavesAt: null }, /^Reminder: /],
  ])('should %s in the Reminders list', (_, reminder, name) => {
    const thread = makeThread({ id: 't1', unread: true, reminder });
    setupRow({ key: 't1', thread, attention: null }, { reminderDay: new Date(2026, 5, 2).getTime() });

    expect(screen.getByRole('row')).toHaveAccessibleName(name);
    expect(screen.getByRole('row')).not.toHaveAccessibleName(/Unread/);
  });

  it('should run a More actions item without opening the thread', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    const handlers = setupRow({ key: 't1', thread: makeThread({ id: 't1', unsubscribed: false }), attention: null });

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Unsubscribe' }));

    expect(handlers.onAction).toHaveBeenCalledExactlyOnceWith('unsubscribe', 't1');
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });
});

describe('teamLabel', () => {
  it.each([
    ['no team', [], null],
    ["a team of the repository's org, by its slug", ['acme/frontend'], 'frontend'],
    ['a team of the org in another case', ['ACME/frontend'], 'frontend'],
    ['a team of another org, in full', ['other/frontend'], 'other/frontend'],
    ['several teams, counting the rest', ['acme/frontend', 'acme/platform', 'acme/design'], 'frontend +2'],
  ])('should show %s', (_, teams, expected) => {
    expect(teamLabel(teams, 'acme')).toBe(expected);
  });
});
