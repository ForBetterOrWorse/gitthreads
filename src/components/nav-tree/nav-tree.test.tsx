import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import { useSessionStore } from '../../store/session-store';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import { NavTree } from './nav-tree';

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
    reason: 'mention',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    bookmarked: false,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    ...overrides,
  };
}

const threads: Thread[] = [
  thread({ id: '1', attention: [{ category: 'mention', events: [{ id: 'e1', createdAt: '2026-06-01T12:00:00Z' }], latestEventAt: '2026-06-01T12:00:00Z', unread: true }], bookmarked: true }),
  thread({ id: '2' }),
  thread({ id: '3' }),
  thread({ id: '4' }),
  thread({ id: '5', repoFullName: 'acme/backend', repoName: 'backend', unread: false }),
];

const authored: Thread[] = [
  thread({ id: 'p1', isAuthor: true, subjectState: 'merged' }),
  thread({ id: 'p2', isAuthor: true, subjectState: 'open' }),
  thread({ id: 'p3', isAuthor: true, unread: false }),
  thread({ id: 'i1', isAuthor: true, subjectType: 'Issue', subjectState: 'closed', closeReason: 'completed' }),
];

describe('NavTree', () => {
  beforeEach(() => {
    useInboxStore.setState({ threads, pending: new Map() });
    useSyncStore.setState({ syncStatus: null });
    useSessionStore.setState({ session: null });
    useViewStore.setState({ nav: { kind: 'inbox' }, expandedNavParents: new Set() });
  });

  it('should move focus between nodes with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<NavTree />);

    await user.tab();
    await user.tab();
    expect(screen.getByRole('treeitem', { name: 'Bookmarked, 1 unread' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');

    expect(screen.getByRole('treeitem', { name: 'Your PRs' })).toHaveFocus();
  });

  describe('Inbox', () => {
    it('should start on Inbox, alone in its own tree, counting every unread list item', () => {
      useViewStore.setState({ nav: useViewStore.getInitialState().nav });
      render(<NavTree />);

      const inbox = screen.getByRole('tree', { name: 'Inbox' });
      expect(within(inbox).getAllByRole('treeitem')).toHaveLength(1);
      expect(within(inbox).getByRole('treeitem', { name: 'Inbox, 5 unread' })).toHaveAttribute('aria-current', 'true');
    });

    it('should select Inbox when it is clicked', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ nav: { kind: 'bookmarked' } });
      render(<NavTree />);

      await user.click(screen.getByRole('treeitem', { name: 'Inbox, 5 unread' }));

      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    });
  });

  it('should include the unread count in the accessible name and omit it at zero', async () => {
    useInboxStore.setState({ threads: [...threads, thread({ id: '6', orgLogin: 'quiet', unread: false })] });
    render(<NavTree />);

    expect(screen.getByRole('treeitem', { name: 'acme, 4 unread' })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'quiet' })).not.toHaveTextContent(/\d/);
  });

  describe('owner groups', () => {
    const mixed: Thread[] = [thread({ id: 'o1', orgLogin: 'zeta' }), thread({ id: 'o2', orgLogin: 'Acme' }), thread({ id: 'p1', orgLogin: 'friend', ownerType: 'user' }), thread({ id: 'y1', orgLogin: 'mockuser', ownerType: 'user' })];

    beforeEach(() => {
      useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'mockuser', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
      useInboxStore.setState({ threads: mixed });
    });

    it('should render each group heading as plain text that is not a tree item', () => {
      render(<NavTree />);

      for (const title of ['Your repositories', 'Organizations', 'People']) {
        const heading = screen.getByRole('heading', { name: title });
        expect(heading).not.toHaveAttribute('tabindex');
        expect(screen.queryByRole('treeitem', { name: title })).not.toBeInTheDocument();
      }
    });

    it('should name each owner tree by its heading and list the owners A to Z', () => {
      render(<NavTree />);

      expect(
        within(screen.getByRole('tree', { name: 'Your repositories' }))
          .getAllByRole('treeitem')
          .map((item) => item.getAttribute('aria-label'))
      ).toEqual(['mockuser, 1 unread']);
      expect(
        within(screen.getByRole('tree', { name: 'Organizations' }))
          .getAllByRole('treeitem')
          .map((item) => item.getAttribute('aria-label'))
      ).toEqual(['Acme, 1 unread', 'zeta, 1 unread']);
      expect(within(screen.getByRole('tree', { name: 'People' })).getAllByRole('treeitem')).toHaveLength(1);
    });

    it('should hide a group with no owners', () => {
      useInboxStore.setState({ threads: [thread({ id: 'o1' })] });
      render(<NavTree />);

      expect(screen.getByRole('heading', { name: 'Organizations' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Your repositories' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
      expect(screen.getAllByRole('tree')).toHaveLength(3);
    });

    it('should expand an owner without changing the nav when it is clicked', async () => {
      const user = userEvent.setup();
      render(<NavTree />);
      const owner = screen.getByRole('treeitem', { name: 'friend, 1 unread' });
      expect(owner).toHaveAttribute('aria-expanded', 'false');

      await user.click(owner);

      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
      expect(owner).toHaveAttribute('aria-expanded', 'true');
      expect(owner).not.toHaveAttribute('aria-current');
    });

    it('should set the repo nav key and mark the repo current when a repo is selected', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'f1', orgLogin: 'friend', ownerType: 'user', repoFullName: 'friend/zine', repoName: 'zine' })] });
      render(<NavTree />);

      await user.click(screen.getByRole('treeitem', { name: 'friend, 1 unread' }));
      await user.click(screen.getByRole('treeitem', { name: 'zine, 1 unread' }));

      expect(useViewStore.getState().nav).toEqual({ kind: 'repo', repo: 'friend/zine' });
      expect(screen.getByRole('treeitem', { name: 'zine, 1 unread' })).toHaveAttribute('aria-current', 'true');
    });

    it('should expand an owner that is in expandedNavParents and update the store when its row is toggled', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({ threads: [thread({ id: 'a1' })] });
      useViewStore.setState({ expandedNavParents: new Set(['owner:acme']) });
      render(<NavTree />);
      const owner = screen.getByRole('treeitem', { name: 'acme, 1 unread' });
      expect(owner).toHaveAttribute('aria-expanded', 'true');

      await user.click(owner);

      expect(useViewStore.getState().expandedNavParents.has('owner:acme')).toBe(false);
      expect(owner).toHaveAttribute('aria-expanded', 'false');
    });

    it.each([
      { list: 'a Need attention category', parentId: 'attention', parent: /^Need attention/, nav: { kind: 'attention', category: 'mention' } as NavKey },
      { list: 'a repo', parentId: 'owner:acme', parent: /^acme/, nav: { kind: 'repo', repo: 'acme/frontend' } as NavKey },
    ])('should expand the parent of $list each time it is selected, after a manual collapse too', ({ parentId, parent, nav }) => {
      useInboxStore.setState({ threads });
      useViewStore.getState().setNav(nav);
      render(<NavTree />);
      const row = screen.getByRole('treeitem', { name: parent });
      expect(row).toHaveAttribute('aria-expanded', 'true');

      act(() => useViewStore.getState().setNavParentExpanded(parentId, false));
      expect(row).toHaveAttribute('aria-expanded', 'false');

      act(() => useViewStore.getState().setNav({ ...nav }));

      expect(row).toHaveAttribute('aria-expanded', 'true');
    });

    it('should list repos A to Z under an expanded owner and omit Done-only repos', async () => {
      const user = userEvent.setup();
      useInboxStore.setState({
        threads: [thread({ id: 'r1', repoFullName: 'acme/web', repoName: 'web' }), thread({ id: 'r2', repoFullName: 'acme/api', repoName: 'api' }), thread({ id: 'r3', repoFullName: 'acme/old', repoName: 'old', isDone: true })],
      });
      render(<NavTree />);

      await user.click(screen.getByRole('treeitem', { name: 'acme, 2 unread' }));

      const items = within(screen.getByRole('tree', { name: 'Organizations' })).getAllByRole('treeitem');
      expect(items.map((item) => item.getAttribute('aria-label'))).toEqual(['acme, 2 unread', 'api, 1 unread', 'web, 1 unread']);
    });

    it('should start owners collapsed and expand the owner of the current repo', () => {
      useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/web' } });
      useInboxStore.setState({ threads: [thread({ id: 'a1', repoFullName: 'acme/web', repoName: 'web' }), thread({ id: 'z1', orgLogin: 'zeta', repoFullName: 'zeta/lib', repoName: 'lib' })] });
      render(<NavTree />);

      expect(screen.getByRole('treeitem', { name: 'acme, 1 unread' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('treeitem', { name: 'web, 1 unread' })).toHaveAttribute('aria-current', 'true');
      expect(screen.getByRole('treeitem', { name: 'zeta, 1 unread' })).toHaveAttribute('aria-expanded', 'false');
    });
  });

  describe('Your PRs and Your issues', () => {
    beforeEach(() => {
      useInboxStore.setState({ threads: authored });
    });

    it('should name each row with its unread thread count', () => {
      render(<NavTree />);

      expect(screen.getByRole('treeitem', { name: 'Your PRs, 2 unread' })).toBeInTheDocument();
      expect(screen.getByRole('treeitem', { name: 'Your issues, 1 unread' })).toBeInTheDocument();
    });

    it('should hide the repo and owner whose threads all moved to Your PRs and Your issues', () => {
      render(<NavTree />);

      expect(screen.queryByRole('treeitem', { name: /^acme/ })).not.toBeInTheDocument();
    });
  });

  describe('org logo', () => {
    const LOGO = 'https://avatars.githubusercontent.com/u/2?v=4';

    function logo() {
      return within(screen.getByRole('treeitem', { name: 'acme, 1 unread' })).queryByRole('presentation', { hidden: true });
    }

    it('should show the org logo when the thread carries an avatar URL', () => {
      useInboxStore.setState({ threads: [thread({ orgAvatarUrl: LOGO })] });
      render(<NavTree />);

      expect(logo()).toHaveAttribute('src', LOGO);
    });

    it('should show no logo image when there is no avatar URL', () => {
      useInboxStore.setState({ threads: [thread({ orgAvatarUrl: '' })] });
      render(<NavTree />);

      expect(logo()).toBeNull();
    });

    it('should drop the logo image when it fails to load', () => {
      useInboxStore.setState({ threads: [thread({ orgAvatarUrl: LOGO })] });
      render(<NavTree />);

      fireEvent.error(logo()!);

      expect(logo()).toBeNull();
    });
  });

  it.each<{ name: string; threads: Thread[]; items: string[]; collapsed: string[] }>([
    { name: 'an empty inbox', threads: [], items: ['Need attention', 'Bookmarked'], collapsed: ['Need attention'] },
    { name: 'authored threads that are all read', threads: [thread({ id: 'p3', isAuthor: true, unread: false })], items: ['Your PRs'], collapsed: [] },
  ])('should show $items without a count for $name', ({ threads: rows, items, collapsed }) => {
    useInboxStore.setState({ threads: rows });
    render(<NavTree />);

    for (const name of items) {
      expect(screen.getByRole('treeitem', { name })).not.toHaveTextContent(/\d/);
    }
    for (const name of collapsed) {
      expect(screen.getByRole('treeitem', { name })).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it.each<{ label: string; name: string; expanded: string[]; key: NavKey; rows?: Thread[] }>([
    { label: 'Need attention', name: 'Need attention, 1 unread', expanded: [], key: { kind: 'attention' } },
    { label: 'an attention category', name: 'Mentioned you, 1 unread', expanded: ['Need attention, 1 unread'], key: { kind: 'attention', category: 'mention' } },
    { label: 'Bookmarked', name: 'Bookmarked, 1 unread', expanded: [], key: { kind: 'bookmarked' } },
    { label: 'a repo', name: 'frontend, 4 unread', expanded: ['acme, 4 unread'], key: { kind: 'repo', repo: 'acme/frontend' } },
    { label: 'Your PRs', name: 'Your PRs, 2 unread', expanded: [], key: { kind: 'authored', subject: 'pr' }, rows: authored },
    { label: 'Your issues', name: 'Your issues, 1 unread', expanded: [], key: { kind: 'authored', subject: 'issue' }, rows: authored },
  ])('should set the matching nav key when $label is selected', async ({ name, expanded, key, rows }) => {
    const user = userEvent.setup();
    if (rows) {
      useInboxStore.setState({ threads: rows });
    }
    render(<NavTree />);
    for (const parent of expanded) {
      act(() => screen.getByRole('treeitem', { name: parent }).focus());
      await user.keyboard('{ArrowRight}');
    }

    await user.click(screen.getByRole('treeitem', { name }));

    expect(useViewStore.getState().nav).toEqual(key);
    expect(screen.getByRole('treeitem', { name })).toHaveAttribute('aria-current', 'true');
  });

  it('should show skeleton rows only while the first sync has no threads', () => {
    useInboxStore.setState({ threads: [] });
    useSyncStore.setState({ syncStatus: { state: 'syncing', lastUpdatedAt: null } });
    render(<NavTree />);
    expect(screen.getByRole('status', { name: 'Loading inbox' })).toBeInTheDocument();

    act(() => useSyncStore.setState({ syncStatus: { state: 'syncing', lastUpdatedAt: '2026-06-01T12:00:00Z' } }));

    expect(screen.queryByRole('status', { name: 'Loading inbox' })).not.toBeInTheDocument();
  });
});
