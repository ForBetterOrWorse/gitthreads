import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AlertRule } from '../../ipc/bindings/AlertRule';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { SETTING_SAVE_FAILED } from '../feedback/github-errors';
import { installTauriMocks } from '../../test/tauri-mocks';
import { AlertSettings } from './alert-settings';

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
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: overrides.id ?? 't',
    notificationIds: [overrides.id ?? 't'],
    canUnsubscribe: true,
    failedWorkflows: [],
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    activityAt: '2026-06-01T12:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
    ...overrides,
  };
}

const CATEGORY_KEYS = ['mention', 'team-mention', 'review-requested', 'assign', 'approval-requested', 'security-alert'];

const STORED_RULES: AlertRule[] = [
  { scope: 'group', key: 'need-attention', enabled: true },
  { scope: 'group', key: 'your-prs', enabled: false },
  { scope: 'group', key: 'your-issues', enabled: true },
  { scope: 'group', key: 'bookmarked', enabled: false },
  { scope: 'group', key: 'viewer', enabled: false },
  { scope: 'group', key: 'organizations', enabled: true },
  { scope: 'group', key: 'people', enabled: false },
  ...CATEGORY_KEYS.map((key): AlertRule => ({ scope: 'category', key, enabled: true })),
  { scope: 'owner', key: 'Acme', enabled: false },
  { scope: 'repo', key: 'ACME/frontend', enabled: true },
];

describe('AlertSettings', () => {
  let saved: { scope: string; key: string; enabled: boolean }[];

  beforeEach(() => {
    saved = [];
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
    useInboxStore.setState({
      pending: new Map(),
      threads: [
        thread({ id: 'a', repoFullName: 'acme/frontend', repoName: 'frontend', orgLogin: 'acme' }),
        thread({ id: 'b', repoFullName: 'acme/api', repoName: 'api', orgLogin: 'acme' }),
        thread({ id: 'c', repoFullName: 'octocat/dotfiles', repoName: 'dotfiles', orgLogin: 'octocat', ownerType: 'user' }),
        thread({ id: 'd', repoFullName: 'torvalds/linux', repoName: 'linux', orgLogin: 'torvalds', ownerType: 'user', isDone: true }),
      ],
    });
    installTauriMocks({
      get_alert_rules: () => STORED_RULES,
      set_alert_rules: (args) => {
        saved.push(...args.rules);
      },
    });
  });

  it.each([
    { page: 'bookmarked' as const, names: ['Bookmarked'] },
    {
      page: 'priority' as const,
      names: ['Need attention', 'Mentioned you', 'Mentioned your team', 'Requested your review', 'Assigned you', 'Approval requests', 'Security alerts', 'Your PRs', 'Your issues'],
    },
    { page: 'viewer' as const, names: ['All your repositories'] },
    { page: 'organizations' as const, names: ['All organizations', 'acme'] },
    { page: 'people' as const, names: ['All people'] },
  ])('should list the $page rows in inbox sidebar order, under each switch that is on', async ({ page, names }) => {
    render(<AlertSettings page={page} />);

    await screen.findByRole('button', { name: names[0] });
    const toggles = screen.getAllByRole('button');

    expect(toggles).toHaveLength(names.length);
    names.forEach((name, index) => expect(toggles[index]).toHaveAccessibleName(name));
  });

  it('should show an empty state when a group is on and has no owners', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="people" />);

    await user.click(await screen.findByRole('button', { name: 'All people' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'No people yet' })).toBeInTheDocument();
  });

  it('should leave out the empty state when a group has owners', async () => {
    render(<AlertSettings page="organizations" />);

    await screen.findByRole('button', { name: 'acme' });
    expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('should show each stored value, with a missing owner or repo rule shown as on', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<AlertSettings page="priority" />);

    expect(await screen.findByRole('button', { name: 'Need attention' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Your PRs' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Your issues' })).toHaveAttribute('aria-pressed', 'true');
    unmount();

    const view = render(<AlertSettings page="bookmarked" />);
    expect(await screen.findByRole('button', { name: 'Bookmarked' })).toHaveAttribute('aria-pressed', 'false');
    view.unmount();

    render(<AlertSettings page="organizations" />);
    expect(await screen.findByRole('button', { name: 'acme' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'acme' }));

    expect(await screen.findByRole('button', { name: 'acme frontend' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'acme api' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('should save the new value with its scope and key, then show it', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="priority" />);

    const yourPrs = await screen.findByRole('button', { name: 'Your PRs' });
    await user.click(yourPrs);
    await waitFor(() => expect(yourPrs).toHaveAttribute('aria-pressed', 'true'));
    await user.click(screen.getByRole('button', { name: 'Security alerts' }));

    expect(saved).toEqual([
      { scope: 'group', key: 'your-prs', enabled: true },
      { scope: 'category', key: 'security-alert', enabled: false },
    ]);
  });

  it('should hide the rows under a switch that is turned off', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="priority" />);

    await user.click(await screen.findByRole('button', { name: 'Need attention' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mentioned you' })).not.toBeInTheDocument());
    expect(saved).toEqual([{ scope: 'group', key: 'need-attention', enabled: false }]);
  });

  it('should hide and restore nested rows when their group is turned off and on', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="organizations" />);

    await user.click(await screen.findByRole('button', { name: 'acme' }));
    expect(await screen.findByRole('button', { name: 'acme frontend' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All organizations' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'acme frontend' })).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'All organizations' }));
    expect(await screen.findByRole('button', { name: 'acme frontend' })).toBeInTheDocument();
  });

  it('should turn the parents off when their last row on is turned off', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="viewer" />);

    await user.click(await screen.findByRole('button', { name: 'All your repositories' }));
    await user.click(await screen.findByRole('button', { name: 'octocat' }));

    expect(saved).toEqual([
      { scope: 'group', key: 'viewer', enabled: true },
      { scope: 'owner', key: 'octocat', enabled: false },
      { scope: 'group', key: 'viewer', enabled: false },
    ]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'All your repositories' })).toHaveAttribute('aria-pressed', 'false'));
  });

  it('should keep the parent on while another row under it is on', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="priority" />);

    await user.click(await screen.findByRole('button', { name: 'Mentioned you' }));

    expect(saved).toEqual([{ scope: 'category', key: 'mention', enabled: false }]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Need attention' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('should turn every row back on when a parent with all rows off is turned on', async () => {
    const user = userEvent.setup();
    render(<AlertSettings page="priority" />);

    for (const name of ['Mentioned you', 'Mentioned your team', 'Requested your review', 'Assigned you', 'Approval requests']) {
      await user.click(await screen.findByRole('button', { name }));
      await waitFor(() => expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false'));
    }
    await user.click(screen.getByRole('button', { name: 'Security alerts' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Need attention' })).toHaveAttribute('aria-pressed', 'false'));
    await user.click(screen.getByRole('button', { name: 'Need attention' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Security alerts' })).toHaveAttribute('aria-pressed', 'true'));
    expect(saved.slice(7)).toEqual([{ scope: 'group', key: 'need-attention', enabled: true }, ...CATEGORY_KEYS.map((key) => ({ scope: 'category', key, enabled: true }))]);
  });

  it.each([
    { page: 'priority' as const, name: 'Need attention', description: 'Turning this off stops alerts for all Need attention groups.' },
    { page: 'viewer' as const, name: 'All your repositories', description: "Turning this off stops alerts for all your repositories. You'll still get alerts that match your other settings, such as Need attention." },
    { page: 'organizations' as const, name: 'All organizations', description: "Turning this off stops alerts for all organizations. You'll still get alerts that match your other settings, such as Need attention." },
    { page: 'people' as const, name: 'All people', description: "Turning this off stops alerts for all people's repositories. You'll still get alerts that match your other settings, such as Need attention." },
  ])('should describe the $name switch with what turning it off stops', async ({ page, name, description }) => {
    render(<AlertSettings page={page} />);

    const toggle = await screen.findByRole('button', { name });
    const descriptions = screen.getAllByText(description);

    // jsdom computes an empty description for a Primer ToggleSwitch, so check the reference itself.
    const describedBy = toggle.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(descriptions.some((element) => describedBy.includes(element.id))).toBe(true);
  });

  it('should show a message under a switch that fails to save, keep the switch as it was, and clear the message after a later save works', async () => {
    let failing = true;
    installTauriMocks({
      get_alert_rules: () => STORED_RULES,
      set_alert_rules: (args) => {
        if (failing) {
          throw new Error('disk full');
        }
        saved.push(...args.rules);
      },
    });
    const user = userEvent.setup();
    render(<AlertSettings page="priority" />);

    const toggle = await screen.findByRole('button', { name: 'Your PRs' });
    await user.click(toggle);

    const message = await screen.findByText(SETTING_SAVE_FAILED);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining(SETTING_SAVE_FAILED));
    expect(screen.getAllByText(SETTING_SAVE_FAILED)).toHaveLength(1);

    failing = false;
    await user.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(message).not.toBeInTheDocument();
    expect(saved).toEqual([{ scope: 'group', key: 'your-prs', enabled: true }]);
  });
});
