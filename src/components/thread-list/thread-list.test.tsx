import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { ThreadList } from './thread-list';

function thread(overrides: Partial<Thread>): Thread {
  return {
    id: 't',
    repoFullName: 'acme/frontend',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'frontend',
    isPrivate: false,
    subjectType: 'PullRequest',
    title: 'A thread',
    number: 1,
    reason: 'review_requested',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    bookmarked: true,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    ...overrides,
  };
}

/** Threads sorted newest first: "Thread 0" is the newest. */
function makeThreads(count: number): Thread[] {
  return Array.from({ length: count }, (_, index) => thread({ id: `id-${index}`, title: `Thread ${index}`, updatedAt: new Date(Date.UTC(2026, 5, 1) - index * 60_000).toISOString() }));
}

const bookmarked: NavKey = { kind: 'bookmarked' };
const viewport = 600;

// jsdom has no layout, so the virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => viewport });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

function activeRow(): HTMLElement {
  const element = screen.getAllByRole('row').find((row) => row.matches(':focus'));
  expect(element).toBeDefined();
  return element as HTMLElement;
}

function focusFirstRow() {
  act(() => screen.getAllByRole('row')[0].focus());
}

describe('ThreadList', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useInboxStore.setState({ threads: [], pending: new Map() });
    useViewStore.setState({ failure: null });
    useSyncStore.setState({ syncStatus: null });
    useViewStore.setState({ nav: bookmarked, filters: NO_FILTERS, query: '', scope: 'view', selection: new Set(), focusedId: null, openId: null });
  });

  it('should name each row with its title with its number, unread state, repository, and relative time', () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Fix the flaky test', updatedAt: twoHoursAgo })] });
    render(<ThreadList />);

    expect(screen.getByRole('row', { name: 'Unread, Fix the flaky test #1, acme/frontend, 2 hours ago' })).toBeInTheDocument();
  });

  it.each<[string, Partial<Thread>, string]>([
    ['a draft pull request', { subjectType: 'PullRequest', subjectState: 'open', isDraft: true }, 'Draft'],
    ['a merged pull request', { subjectType: 'PullRequest', subjectState: 'merged' }, 'Merged'],
    ['a closed pull request', { subjectType: 'PullRequest', subjectState: 'closed' }, 'Closed'],
    ['a completed issue', { subjectType: 'Issue', subjectState: 'closed', closeReason: 'completed' }, 'Completed'],
    ['an issue closed without a reason', { subjectType: 'Issue', subjectState: 'closed', closeReason: null }, 'Closed'],
    ['an issue closed as not planned', { subjectType: 'Issue', subjectState: 'closed', closeReason: 'not-planned' }, 'Closed as not planned'],
    ['an issue closed as a duplicate', { subjectType: 'Issue', subjectState: 'closed', closeReason: 'duplicate' }, 'Closed as duplicate'],
  ])('should name the state of %s in its row', (_case, overrides, state) => {
    useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Ship it', ...overrides })] });
    render(<ThreadList />);

    expect(screen.getByRole('row', { name: new RegExp(`^Unread, ${state}, Ship it #1,`) })).toBeInTheDocument();
  });

  it('should leave the state out of the row name for an open pull request', () => {
    useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Ship it', subjectType: 'PullRequest', subjectState: 'open' })] });
    render(<ThreadList />);

    expect(screen.getByRole('row', { name: /^Unread, Ship it #1,/ })).toBeInTheDocument();
  });

  it('should show the number after the title, and leave it out for a thread without one', () => {
    useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Has a number', number: 42 }), thread({ id: 'b', title: 'No number', number: null })] });
    render(<ThreadList />);

    expect(screen.getByText('#42')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /^Unread, No number, / })).toBeInTheDocument();
    expect(screen.queryByText('#null')).not.toBeInTheDocument();
  });

  it('should convey unread by name and omit it for read threads', () => {
    useInboxStore.setState({ threads: [thread({ id: 'u', title: 'Unread one' }), thread({ id: 'r', title: 'Read one', unread: false, updatedAt: '2026-05-01T12:00:00Z' })] });
    render(<ThreadList />);
    const unread = screen.getByRole('row', { name: /^Unread, Unread one/ });
    const read = screen.getByRole('row', { name: /^Read one/ });

    expect(unread).toHaveAccessibleName(/^Unread, /);
    expect(read).not.toHaveAccessibleName(/Unread/);
  });

  it('should keep focus on a row while the arrow keys move down 25 rows of a 1,000-row list', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(1000) });
    render(<ThreadList />);

    focusFirstRow();
    expect(activeRow()).toHaveAccessibleName(/Thread 0 #1,/);
    for (let step = 0; step < 25; step += 1) {
      await user.keyboard('{ArrowDown}');
      activeRow();
    }
    expect(activeRow()).toHaveAccessibleName(/Thread 25 #1,/);
    await user.keyboard('{ArrowUp}');
    expect(activeRow()).toHaveAccessibleName(/Thread 24 #1,/);
    await user.keyboard('{ArrowUp}');
    expect(activeRow()).toHaveAccessibleName(/Thread 23 #1,/);
    expect(useViewStore.getState().openId).toBeNull();
    expect(within(screen.getByRole('grid')).getAllByRole('row').length).toBeLessThan(60);
  });

  it('should ask for a visible focus ring when an arrow key moves focus after a click', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(3) });
    render(<ThreadList />);
    await user.click(screen.getByRole('row', { name: /Thread 0 #1,/ }));
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');

    await user.keyboard('{ArrowDown}');

    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ focusVisible: true }));
    expect(activeRow()).toHaveAccessibleName(/Thread 1 #1,/);
    focus.mockRestore();
  });

  it('should leave focus on the row when j or k is pressed', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(5) });
    render(<ThreadList />);

    focusFirstRow();
    await user.keyboard('jk');

    expect(activeRow()).toHaveAccessibleName(/Thread 0 #1,/);
  });

  it('should set openId on Enter without changing focus', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(5) });
    render(<ThreadList />);

    focusFirstRow();
    await user.keyboard('{ArrowDown}{Enter}');

    expect(useViewStore.getState().openId).toBe('id-1');
    expect(activeRow()).toHaveAccessibleName(/Thread 1 #1,/);
  });

  it('should keep the open thread current after the pointer leaves and move current to the next opened thread', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(3) });
    render(<ThreadList />);

    const first = screen.getByRole('row', { name: /Thread 2 #1,/ });
    const second = screen.getByRole('row', { name: /Thread 1 #1,/ });
    await user.click(first);
    await user.unhover(first);

    expect(useViewStore.getState().openId).toBe('id-2');
    expect(first).toHaveAttribute('aria-current', 'true');

    await user.click(second);
    await user.unhover(second);

    expect(first).not.toHaveAttribute('aria-current');
    expect(second).toHaveAttribute('aria-current', 'true');
  });

  it('should keep one tab stop and move Tab into the focused row checkbox', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: makeThreads(3) });
    render(<ThreadList />);

    focusFirstRow();
    await user.keyboard('{ArrowDown}');
    await user.tab();

    expect(within(screen.getByRole('row', { name: /Thread 1 #1,/ })).getByRole('checkbox')).toHaveFocus();
    expect(screen.getAllByRole('row').filter((row) => row.tabIndex === 0)).toHaveLength(1);
  });

  it('should keep focus on the same thread when a newer thread arrives at the top', async () => {
    const user = userEvent.setup();
    const threads = makeThreads(30);
    useInboxStore.setState({ threads });
    render(<ThreadList />);
    focusFirstRow();
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    const before = activeRow();

    act(() => useInboxStore.setState({ threads: [thread({ id: 'fresh', title: 'Brand new', updatedAt: '2026-07-01T00:00:00Z' }), ...threads] }));

    expect(activeRow()).toBe(before);
    expect(useViewStore.getState().focusedId).toBe('id-3');
    expect(screen.getByRole('row', { name: /^Unread, Brand new/ })).toHaveAttribute('aria-rowindex', '1');
  });

  it('should move from the last row of one date section to the first row of the next with ArrowDown', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    useInboxStore.setState({
      threads: [thread({ id: 'today', title: 'Today thread', updatedAt: new Date(now).toISOString() }), thread({ id: 'old', title: 'Old thread', updatedAt: new Date(now - 60 * 86_400_000).toISOString() })],
    });
    render(<ThreadList />);

    focusFirstRow();
    await user.keyboard('{ArrowDown}');

    expect(activeRow()).toHaveAccessibleName(/^Unread, Old thread/);
    expect(activeRow()).toHaveAttribute('aria-rowindex', '2');
  });

  it('should keep the first visible row in place when a thread arrives in a new date section above it', () => {
    // makeThreads dates are months old, so they share one "Older" section: its header (32px) sits above row 0,
    // and row n starts at 32 + 56n. At 600px the first visible row is row 10 (592 to 648).
    useInboxStore.setState({ threads: makeThreads(30) });
    render(<ThreadList />);
    const scroller = screen.getByTestId('thread-list-scroller');
    // jsdom has no layout: the virtualizer clamps a scroll target to scrollHeight minus the viewport.
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 5000 });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo;
    act(() => {
      scroller.scrollTop = 600;
      scroller.dispatchEvent(new Event('scroll'));
    });

    act(() => useInboxStore.setState({ threads: [thread({ id: 'fresh', title: 'Brand new', updatedAt: new Date().toISOString() }), ...makeThreads(30)] }));

    // A "Today" header (32) and row (56) now sit above the "Older" header, so row 10 moved down 88px.
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ top: 688 }));
  });

  it.each<[string, NavKey, string]>([
    ['Inbox is empty', { kind: 'inbox' }, 'No items in Inbox'],
    ['Need attention is empty', { kind: 'attention' }, 'Nothing needs your attention'],
    ['Bookmarked is empty', bookmarked, 'No bookmarked threads'],
    ['a repo is empty', { kind: 'repo', repo: 'acme/web' }, 'No threads in acme/web'],
    ['Your PRs is empty', { kind: 'authored', subject: 'pr' }, 'No threads in Your PRs'],
    ['Your issues is empty', { kind: 'authored', subject: 'issue' }, 'No threads in Your issues'],
    ['an attention category is empty', { kind: 'attention', category: 'mention' }, 'No items in Mentioned you'],
  ])('should render the empty state when %s', (_name, nav, heading) => {
    useViewStore.setState({ nav });
    render(<ThreadList />);

    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
  });

  it('should offer Show all when the Unread filter hides every thread', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: [thread({ id: 'r', unread: false })] });
    useViewStore.setState({ filters: { ...NO_FILTERS, readStates: ['unread'] } });
    render(<ThreadList />);

    expect(screen.getByRole('heading', { name: 'No unread threads' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all' }));

    expect(useViewStore.getState().filters.readStates).toEqual([]);
    expect(screen.getByRole('row', { name: /A thread/ })).toBeInTheDocument();
  });

  it('should show only unread threads after picking Unread in the filter menu', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: [thread({ id: 'u', title: 'Unread one' }), thread({ id: 'r', title: 'Read one', unread: false })] });
    render(<ThreadList />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Unread' }));

    expect(screen.getAllByRole('row').map((row) => row.getAttribute('aria-label'))).toEqual([expect.stringContaining('Unread one')]);
  });

  it('should show skeleton rows during the first sync only while the inbox is empty', () => {
    useSyncStore.setState({ syncStatus: { state: 'syncing', lastUpdatedAt: null } });
    render(<ThreadList />);

    expect(screen.getByRole('status', { name: 'Loading threads' })).toBeInTheDocument();
    act(() => useInboxStore.setState({ threads: makeThreads(1) }));

    expect(screen.queryByRole('status', { name: 'Loading threads' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(1);
  });

  describe('search', () => {
    const search = () => screen.getByRole('textbox', { name: 'Search titles and numbers' });

    it('should filter the rows on each keystroke', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Fix login' }), thread({ id: 'b', title: 'Fix logout', updatedAt: '2026-05-01T12:00:00Z' }), thread({ id: 'c', title: 'Add docs', updatedAt: '2026-04-01T12:00:00Z' })] });
      render(<ThreadList />);

      await user.type(search(), 'fix');
      expect(screen.getAllByRole('row')).toHaveLength(2);

      await user.type(search(), ' logi');
      expect(screen.getAllByRole('row')).toHaveLength(1);
      expect(screen.getByRole('row', { name: /Fix login/ })).toBeInTheDocument();
    });

    it('should show repository names for All repositories', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Fix login', bookmarked: true }), thread({ id: 'b', title: 'Fix logout', orgLogin: 'beta', repoFullName: 'beta/api', bookmarked: false, updatedAt: '2026-05-01T12:00:00Z' })] });
      useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/frontend' } });
      render(<ThreadList />);

      await user.type(search(), 'fix');
      expect(screen.getAllByRole('row')).toHaveLength(1);
      expect(screen.queryByText('beta/api')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'All repositories' }));

      expect(screen.getAllByRole('row')).toHaveLength(2);
      expect(screen.getByText('beta/api')).toBeInTheDocument();
    });

    it('should not move list focus when j is typed in the field', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Jam one' }), thread({ id: 'b', title: 'Jam two', updatedAt: '2026-05-01T12:00:00Z' })] });
      render(<ThreadList />);
      focusFirstRow();
      await user.click(search());

      await user.keyboard('j');

      expect(search()).toHaveFocus();
      expect(search()).toHaveValue('j');
      expect(useViewStore.getState().focusedId).toBe('a');
    });

    it('should keep the query and focus the list row on Escape', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);

      await user.type(search(), 'Thread');
      await user.keyboard('{Escape}');

      expect(useViewStore.getState().query).toBe('Thread');
      expect(activeRow()).toHaveAccessibleName(/Thread 0 #1,/);
    });

    it('should offer Search all repositories when a query misses in this list and switch the scope', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Fix login' }), thread({ id: 'b', title: 'Rotate keys', repoFullName: 'acme/api', bookmarked: false })] });
      render(<ThreadList />);

      await user.type(search(), 'rotate');
      expect(screen.getByRole('heading', { name: 'No threads match "rotate" in this list' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Search all repositories' }));

      expect(useViewStore.getState().scope).toBe('all');
      expect(screen.getByRole('row', { name: /Rotate keys/ })).toBeInTheDocument();
    });

    it('should show no results without the scope action when a query misses in All repositories', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(2) });
      useViewStore.setState({ scope: 'all' });
      render(<ThreadList />);

      await user.type(search(), 'zzz');

      expect(screen.getByRole('heading', { name: 'No threads match "zzz" in all repositories' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Search all repositories' })).not.toBeInTheDocument();
    });
  });

  describe('selection', () => {
    const checkbox = (title: string) => screen.getByRole('checkbox', { name: `Select ${title}` });
    const selectAll = () => screen.getByRole('checkbox', { name: 'Select all threads' });
    const selected = () => [...useViewStore.getState().selection].sort();
    // jsdom applies no CSS, so `inert` on an ancestor is the observable signal that content left the tab order.
    // eslint-disable-next-line testing-library/no-node-access
    const isInert = (element: HTMLElement) => element.closest('[inert]') !== null;

    it('should toggle a thread without opening it when its checkbox is clicked', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);

      await user.click(checkbox('Thread 1'));
      expect(selected()).toEqual(['id-1']);
      expect(checkbox('Thread 1')).toBeChecked();
      await user.click(checkbox('Thread 1'));

      expect(selected()).toEqual([]);
      expect(useViewStore.getState().openId).toBeNull();
    });

    it('should select the range from the last clicked row on Shift+click, including rows not rendered', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(1000) });
      render(<ThreadList />);

      await user.click(checkbox('Thread 2'));
      await user.keyboard('{Shift>}');
      await user.click(checkbox('Thread 5'));
      await user.keyboard('{/Shift}');
      expect(selected()).toEqual(['id-2', 'id-3', 'id-4', 'id-5']);

      act(() => useViewStore.getState().setSelection(new Set()));
      await user.click(checkbox('Thread 0'));
      act(() => useViewStore.setState({ focusedId: 'id-40' }));
      await user.keyboard('{Shift>}');
      await user.click(checkbox('Thread 40'));
      await user.keyboard('{/Shift}');

      expect(useViewStore.getState().selection.size).toBe(41);
      expect(useViewStore.getState().selection.has('id-20')).toBe(true);
    });

    it('should extend the range upward from the anchor', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(10) });
      render(<ThreadList />);

      await user.click(checkbox('Thread 6'));
      await user.keyboard('{Shift>}');
      await user.click(checkbox('Thread 4'));
      await user.keyboard('{/Shift}');

      expect(selected()).toEqual(['id-4', 'id-5', 'id-6']);
    });

    it('should select all 1,000 threads in the view and clear them on the next click', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(1000) });
      render(<ThreadList />);

      await user.click(selectAll());
      expect(useViewStore.getState().selection.size).toBe(1000);
      expect(selectAll()).toBeChecked();
      expect(screen.getByText('1000 selected')).toBeInTheDocument();
      await user.click(selectAll());

      expect(useViewStore.getState().selection.size).toBe(0);
      expect(selectAll()).not.toBeChecked();
    });

    it('should show select-all as indeterminate while some threads are selected and select all from there', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);
      expect(selectAll()).not.toBePartiallyChecked();
      expect(selectAll()).not.toBeChecked();

      await user.click(checkbox('Thread 0'));
      expect(selectAll()).toBePartiallyChecked();
      await user.click(selectAll());

      expect(selectAll()).toBeChecked();
      expect(selected()).toEqual(['id-0', 'id-1', 'id-2']);
    });

    it('should announce the count on each change and say when the selection clears', async () => {
      const user = userEvent.setup();
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);

      await user.click(checkbox('Thread 0'));
      await user.click(checkbox('Thread 1'));
      await user.click(checkbox('Thread 0'));
      await user.click(checkbox('Thread 1'));
      setAnnouncer(null);

      expect(messages).toEqual(['1 selected', '2 selected', '1 selected', 'Selection cleared']);
    });

    it('should replace the thread count with the selected count and bulk bar while threads are selected', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);
      const bar = screen.getByRole('toolbar', { name: 'Bulk actions', hidden: true });
      const total = screen.getByText('3 threads');
      expect(isInert(bar)).toBe(true);
      expect(isInert(total)).toBe(false);

      await user.click(checkbox('Thread 0'));
      await user.click(checkbox('Thread 1'));

      expect(isInert(bar)).toBe(false);
      expect(isInert(total)).toBe(true);
      expect(screen.getByText('2 selected')).toBeInTheDocument();
    });

    it('should count only selected threads that the current filter shows', async () => {
      const user = userEvent.setup();
      const threads = makeThreads(3).map((item, index) => ({ ...item, unread: index !== 1 }));
      useInboxStore.setState({ threads });
      render(<ThreadList />);

      await user.click(checkbox('Thread 0'));
      await user.click(checkbox('Thread 1'));
      act(() => useViewStore.getState().setFilters({ ...NO_FILTERS, readStates: ['unread'] }));

      expect(screen.getByText('1 selected')).toBeInTheDocument();
    });

    it('should clear the selection when the view changes', () => {
      useInboxStore.setState({ threads: makeThreads(2) });
      useViewStore.setState({ selection: new Set(['id-0']) });
      render(<ThreadList />);

      act(() => useViewStore.getState().setNav({ kind: 'attention' }));

      expect(useViewStore.getState().selection.size).toBe(0);
    });

    it('should keep the checkbox in the row tab order only for the tabbable row', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: makeThreads(3) });
      render(<ThreadList />);

      expect(checkbox('Thread 0')).toHaveAttribute('tabindex', '0');
      expect(checkbox('Thread 1')).toHaveAttribute('tabindex', '-1');
      await user.click(checkbox('Thread 1'));

      expect(checkbox('Thread 1')).toHaveAttribute('tabindex', '0');
    });
  });

  describe('type and status filters', () => {
    const authoredPr = (id: string, subjectState: 'open' | 'merged' | 'closed', isDraft = false) => thread({ id, title: `PR ${id}`, isAuthor: true, subjectState, isDraft, bookmarked: false });
    const authoredIssue = (id: string, subjectState: 'open' | 'closed', closeReason: 'completed' | 'not-planned' | 'duplicate' | null = null) =>
      thread({ id, title: `Issue ${id}`, subjectType: 'Issue', isAuthor: true, subjectState, closeReason, bookmarked: false });
    const filterButton = () => screen.getByRole('button', { name: /^Filter/ });
    const groupOptions = (name: string) =>
      within(screen.getByRole('group', { name }))
        .getAllByRole('menuitemcheckbox')
        .map((option) => option.textContent);

    beforeEach(() => {
      useInboxStore.setState({
        threads: [
          authoredPr('o', 'open'),
          authoredPr('d', 'open', true),
          authoredPr('m', 'merged'),
          authoredPr('c', 'closed'),
          authoredIssue('open', 'open'),
          authoredIssue('done', 'closed', 'completed'),
          authoredIssue('np', 'closed', 'not-planned'),
          authoredIssue('dup', 'closed', 'duplicate'),
        ],
      });
    });

    it('should show the Shift + S hint in the menu only while keyboard shortcuts are on', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'inbox' } });
      usePreferencesStore.setState({ singleKeyShortcuts: false });
      const { unmount } = render(<ThreadList />);
      await user.click(filterButton());
      expect(screen.queryByText(/to open this menu/)).not.toBeInTheDocument();
      unmount();

      usePreferencesStore.setState({ singleKeyShortcuts: true });
      render(<ThreadList />);
      await user.click(filterButton());
      expect(screen.getByText(/to open this menu/)).toBeInTheDocument();
    });

    it('should toggle an option with its number, which stays the same in the authored views, and keep the menu open', async () => {
      const user = userEvent.setup();
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      useViewStore.setState({ nav: { kind: 'authored', subject: 'pr' } });
      useInboxStore.setState({ threads: [authoredPr('o', 'open'), { ...authoredPr('m', 'merged'), unread: false }] });
      render(<ThreadList />);

      await user.click(filterButton());
      await user.keyboard('6');
      await user.keyboard('0');

      expect(screen.getByRole('menuitemcheckbox', { name: /^Merged/ })).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('menuitemcheckbox', { name: /^Unread/ })).toHaveAttribute('aria-checked', 'true');
      expect(useViewStore.getState().filters).toEqual({ types: [], statuses: ['merged'], readStates: ['unread'] });
    });

    it('should leave number keys alone while keyboard shortcuts are off', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'inbox' } });
      render(<ThreadList />);

      await user.click(filterButton());
      await user.keyboard('4');

      expect(useViewStore.getState().filters).toEqual(NO_FILTERS);
    });

    it('should offer every type and status outside the authored views', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'inbox' } });
      render(<ThreadList />);

      await user.click(filterButton());

      expect(groupOptions('Type')).toEqual(['Pull requests', 'Issues', 'Other']);
      expect(groupOptions('Status')).toEqual(['Open', 'Draft', 'Merged', 'Completed', 'Closed']);
    });

    it.each<['pr' | 'issue', string[]]>([
      ['pr', ['Open', 'Draft', 'Merged', 'Closed']],
      ['issue', ['Open', 'Completed', 'Closed']],
    ])('should offer only the statuses of the type in the authored %s view', async (subject, statuses) => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'authored', subject } });
      render(<ThreadList />);

      await user.click(filterButton());

      expect(screen.queryByRole('group', { name: 'Type' })).not.toBeInTheDocument();
      expect(groupOptions('Status')).toEqual(statuses);
    });

    it('should keep the menu open while picking several statuses, show the count, and filter the rows', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'authored', subject: 'pr' } });
      render(<ThreadList />);
      expect(screen.getAllByRole('row')).toHaveLength(4);

      await user.click(filterButton());
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Open' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Draft' }));

      expect(screen.getByRole('menuitemcheckbox', { name: 'Draft' })).toHaveAttribute('aria-checked', 'true');
      await user.keyboard('{Escape}');
      expect(filterButton()).toHaveAccessibleName(expect.stringContaining('2'));
      expect(screen.getAllByRole('row').map((row) => row.getAttribute('aria-label'))).toEqual([expect.stringContaining('PR o'), expect.stringContaining('PR d')]);
    });

    it('should offer to clear the filters when they hide every row', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'authored', subject: 'issue' }, filters: { types: [], statuses: ['open'], readStates: [] } });
      useInboxStore.setState({ threads: [authoredIssue('np', 'closed', 'not-planned')] });
      render(<ThreadList />);

      expect(screen.getByRole('heading', { name: 'No threads match the filters' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear filters' }));

      expect(screen.getAllByRole('row')).toHaveLength(1);
    });

    it('should keep Unread on when Clear filters clears the type and status', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'authored', subject: 'issue' }, filters: { types: [], statuses: ['completed'], readStates: ['unread'] } });
      useInboxStore.setState({ threads: [authoredIssue('open', 'open'), { ...authoredIssue('np', 'closed', 'not-planned'), unread: false }] });
      render(<ThreadList />);

      await user.click(screen.getByRole('button', { name: 'Clear filters' }));

      expect(useViewStore.getState().filters).toEqual({ types: [], statuses: [], readStates: ['unread'] });
      expect(screen.getAllByRole('row').map((row) => row.getAttribute('aria-label'))).toEqual([expect.stringContaining('Issue open')]);
    });

    it('should offer to clear the filters when they, not the search, hide every match', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'inbox' }, filters: { types: ['issue'], statuses: [], readStates: [] } });
      useInboxStore.setState({ threads: [thread({ id: 'pr', title: 'Fix login', subjectType: 'PullRequest', bookmarked: false })] });
      render(<ThreadList />);

      await user.type(screen.getByRole('textbox', { name: 'Search titles and numbers' }), 'login');

      expect(screen.getByRole('heading', { name: 'No items match the filters' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(screen.getAllByRole('row')).toHaveLength(1);
    });
  });

  describe('Need attention views', () => {
    const item = (category: 'mention' | 'review-requested', unread: boolean, latestEventAt: string) => ({ category, events: [{ id: 'e', createdAt: latestEventAt }], latestEventAt, unread });
    const both = () => thread({ id: 'both', title: 'Both', bookmarked: false, attention: [item('mention', true, '2026-06-02T00:00:00Z'), item('review-requested', false, '2026-06-03T00:00:00Z')] });

    beforeEach(() => {
      useInboxStore.setState({ threads: [both()] });
    });

    it.each<{ surface: string; arrange: () => void; check: (user: ReturnType<typeof userEvent.setup>) => Promise<void> | void }>([
      {
        surface: 'the grid, the toolbar, and the empty states',
        arrange: () => {
          useViewStore.setState({ nav: { kind: 'attention' }, filters: { ...NO_FILTERS, readStates: ['unread'] } });
          useInboxStore.setState({ threads: [thread({ id: 'quiet', bookmarked: false, attention: [{ ...item('mention', false, '2026-06-02T00:00:00Z') }] })] });
        },
        check: () => {
          expect(screen.getByRole('heading', { name: 'No unread items' })).toBeInTheDocument();
          expect(screen.getByRole('checkbox', { name: 'Select all items' })).toBeInTheDocument();
        },
      },
      {
        surface: 'the grid name and the search miss',
        arrange: () => {
          useViewStore.setState({ nav: { kind: 'attention' } });
        },
        check: async (user) => {
          expect(screen.getByRole('grid', { name: 'Items' })).toBeInTheDocument();
          await user.type(screen.getByRole('textbox', { name: 'Search titles and numbers' }), 'zzz');

          expect(screen.getByRole('heading', { name: 'No items match "zzz" in this list' })).toBeInTheDocument();
        },
      },
      {
        surface: 'the loading state',
        arrange: () => {
          useInboxStore.setState({ threads: [] });
          useViewStore.setState({ nav: { kind: 'attention' } });
          useSyncStore.setState({ syncStatus: { state: 'syncing', lastUpdatedAt: null } });
        },
        check: () => {
          expect(screen.getByRole('status', { name: 'Loading items' })).toBeInTheDocument();
        },
      },
    ])('should call entries items in $surface', async ({ arrange, check }) => {
      arrange();
      render(<ThreadList />);

      await check(userEvent.setup());
    });

    it('should list a thread once per category in the parent view, each row naming its category', () => {
      useViewStore.setState({ nav: { kind: 'attention' } });
      render(<ThreadList />);

      const rows = screen.getAllByRole('row');
      expect(rows).toHaveLength(2);
      expect(rows[0].getAttribute('aria-label')).toContain('Requested your review');
      expect(rows[1].getAttribute('aria-label')).toContain('Mentioned you');
    });

    it('should list one row per thread in a category view, without the category label', () => {
      useViewStore.setState({ nav: { kind: 'attention', category: 'mention' } });
      render(<ThreadList />);

      expect(screen.getAllByRole('row')).toHaveLength(1);
      expect(screen.getByRole('row').getAttribute('aria-label')).not.toContain('Mentioned you');
    });

    it('should keep the thread in its repo after Done on an event item', async () => {
      const user = userEvent.setup();
      const clear = vi.fn(() => ({ threads: [thread({ id: 'both', title: 'Both', bookmarked: false, attention: [item('review-requested', false, '2026-06-03T00:00:00Z')] })], removedThreadIds: [] }));
      installTauriMocks({ clear_attention: clear });
      useViewStore.setState({ nav: { kind: 'attention' } });
      render(<ThreadList />);

      await user.click(within(screen.getAllByRole('row')[1]).getByRole('button', { name: 'Mark as done' }));

      expect(clear).toHaveBeenCalledWith({ threadId: 'both', category: 'mention', eventIds: ['e'] });
      await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(1));
      expect(screen.getByRole('row').getAttribute('aria-label')).toContain('Requested your review');
      expect(useInboxStore.getState().visibleThreads()[0].isDone).toBe(false);
    });
  });

  describe('triage actions', () => {
    const org: NavKey = { kind: 'repo', repo: 'acme/frontend' };
    const ok = { threads: [], removedThreadIds: [] };
    const sync = { state: 'idle', lastUpdatedAt: null } as const;
    // Threads that are not bookmarked, so Done removes them from the view.
    const plain = (count: number) => makeThreads(count).map((item) => ({ ...item, bookmarked: false }));
    const row = (title: string) => screen.getByRole('row', { name: new RegExp(`${title} #1,`) });
    const rowButton = (title: string, name: string) => within(row(title)).getByRole('button', { name });
    const bulkButton = (name: string) => within(screen.getByTestId('bulk-controls')).getByRole('button', { name });
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const settled = () => waitFor(() => expect(useInboxStore.getState().pending.size).toBe(0));

    beforeEach(() => {
      useViewStore.setState({ nav: org });
    });

    it('should remove the row before mark_done resolves', async () => {
      const user = userEvent.setup();
      const command = deferred<typeof ok>();
      installTauriMocks({ mark_done: () => command.promise, get_inbox: () => ({ threads: plain(3).slice(1), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: plain(3) });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as done'));

      expect(screen.queryByRole('row', { name: /Thread 0 #1,/ })).not.toBeInTheDocument();
      expect(screen.getAllByRole('row')).toHaveLength(2);
      command.resolve(ok);
      await settled();
    });

    it('should neither open nor select the row when one of its actions is chosen', async () => {
      const user = userEvent.setup();
      installTauriMocks({ set_bookmarked: () => ok, get_inbox: () => ({ threads: plain(2), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: plain(2) });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Bookmark'));

      expect(useViewStore.getState().openId).toBeNull();
      expect(useViewStore.getState().selection.size).toBe(0);
      await settled();
    });

    it('should restore the row, show the failure banner, and announce it when the command fails', async () => {
      const user = userEvent.setup();
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      installTauriMocks({
        mark_done: () => {
          throw new Error('GitHub said no');
        },
      });
      useInboxStore.setState({ threads: plain(2) });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as done'));

      expect(await screen.findByText("Couldn't mark threads as done. Try again later.")).toBeInTheDocument();
      expect(row('Thread 0')).toBeInTheDocument();
      expect(messages).toContain("Couldn't mark threads as done. Try again later.");
      setAnnouncer(null);
    });

    it('should announce a second failure with the same text again', async () => {
      const user = userEvent.setup();
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      installTauriMocks({
        mark_done: () => {
          throw new Error('GitHub said no');
        },
      });
      useInboxStore.setState({ threads: plain(2) });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as done'));
      await screen.findByText("Couldn't mark threads as done. Try again later.");
      await user.click(rowButton('Thread 1', 'Mark as done'));

      await vi.waitFor(() => expect(messages.filter((message) => message === "Couldn't mark threads as done. Try again later.")).toHaveLength(2));
      setAnnouncer(null);
    });

    it('should replace the failure banner text with the newest failure', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        mark_done: () => {
          throw new Error('GitHub said no');
        },
        mark_read: () => {
          throw new Error('GitHub said no');
        },
      });
      useInboxStore.setState({ threads: plain(2) });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as done'));
      await screen.findByText("Couldn't mark threads as done. Try again later.");
      await user.click(rowButton('Thread 1', 'Mark as read'));

      expect(await screen.findByText("Couldn't mark threads as read. Try again later.")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't mark threads as done. Try again later.")).not.toBeInTheDocument();
    });

    it('should clear the failure and return focus to the list when the banner is dismissed', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        mark_done: () => {
          throw new Error('GitHub said no');
        },
      });
      useInboxStore.setState({ threads: plain(2) });
      render(<ThreadList />);
      await user.click(rowButton('Thread 0', 'Mark as done'));

      await user.click(await screen.findByRole('button', { name: 'Dismiss banner' }));

      expect(useViewStore.getState().failure).toBeNull();
      expect(activeRow()).toBeInTheDocument();
    });

    it('should act in bulk only on selected threads that the current filter shows', async () => {
      const user = userEvent.setup();
      const markDone = vi.fn(() => ok);
      installTauriMocks({ mark_done: markDone, get_inbox: () => ({ threads: [], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      const threads = plain(3).map((item, index) => ({ ...item, unread: index !== 1 }));
      useInboxStore.setState({ threads });
      useViewStore.setState({ selection: new Set(['id-0', 'id-1']), filters: { ...NO_FILTERS, readStates: ['unread'] } });
      render(<ThreadList />);

      await user.click(bulkButton('Mark as done'));

      expect(markDone).toHaveBeenCalledExactlyOnceWith({ ids: ['id-0'] });
      await settled();
    });

    it.each([
      { name: 'the next row', done: 'Thread 1', focused: /Thread 2 #1,/ },
      { name: 'the previous row when the last row is done', done: 'Thread 2', focused: /Thread 1 #1,/ },
    ])('should move focus to $name after Mark as done', async ({ done, focused }) => {
      const user = userEvent.setup();
      installTauriMocks({ mark_done: () => ok, get_inbox: () => ({ threads: plain(3).filter((item) => item.title !== done), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: plain(3) });
      render(<ThreadList />);

      await user.click(rowButton(done, 'Mark as done'));

      expect(activeRow()).toHaveAccessibleName(focused);
      await settled();
    });

    it('should clear openId when the open thread is marked as done', async () => {
      const user = userEvent.setup();
      installTauriMocks({ mark_done: () => ok, get_inbox: () => ({ threads: plain(3).slice(1), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: plain(3) });
      useViewStore.setState({ openId: 'id-0' });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as done'));

      expect(useViewStore.getState().openId).toBeNull();
      await settled();
    });

    it('should keep openId when the open thread only leaves the Unread filter', async () => {
      const user = userEvent.setup();
      installTauriMocks({ mark_read: () => ok, get_inbox: () => ({ threads: plain(2), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: plain(2) });
      useViewStore.setState({ openId: 'id-0', filters: { ...NO_FILTERS, readStates: ['unread'] } });
      render(<ThreadList />);

      await user.click(rowButton('Thread 0', 'Mark as read'));

      expect(useViewStore.getState().openId).toBe('id-0');
      await settled();
    });

    it('should make row and bulk actions that need GitHub unavailable offline and run nothing', async () => {
      const user = userEvent.setup();
      const markDone = vi.fn(() => ok);
      installTauriMocks({ mark_done: markDone });
      useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null } });
      useInboxStore.setState({ threads: plain(2) });
      useViewStore.setState({ selection: new Set(['id-0']) });
      render(<ThreadList />);

      for (const button of [rowButton('Thread 0', 'Mark as done'), bulkButton('Mark as done')]) {
        await user.click(button);
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAccessibleDescription('Unavailable offline');
      }

      expect(markDone).not.toHaveBeenCalled();
      expect(row('Thread 0')).toBeInTheDocument();
    });
  });
});
