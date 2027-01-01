import { beforeEach, describe, expect, it } from 'vitest';
import type { Thread } from '../ipc/bindings/Thread';
import { useInboxStore } from './inbox-store';
import { usePreferencesStore } from './preferences-store';
import { useSessionStore } from './session-store';
import { useViewStore, type NavKey } from './view-store';

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title: id,
    number: 1,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: id,
    notificationIds: [id],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-01-01T00:00:00Z',
    activityAt: '2026-01-01T00:00:00Z',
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

function open(nav: NavKey) {
  useViewStore.getState().setNav(nav);
}

describe('open view when a sidebar row turns Off', () => {
  beforeEach(() => {
    useInboxStore.setState({ ...useInboxStore.getInitialState(), threads: [makeThread('a')] });
    useViewStore.setState(useViewStore.getInitialState(), true);
    useSessionStore.setState({ session: null });
    usePreferencesStore.setState({ sidebarRows: {} });
  });

  it("should move to Inbox when the open view's row turns Off", () => {
    open({ kind: 'authored', subject: 'pr' });

    usePreferencesStore.getState().setSidebarRows([{ id: 'group:your-prs', on: false }]);

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
  });

  it('should leave the view alone when an unrelated row turns Off', () => {
    open({ kind: 'authored', subject: 'pr' });

    usePreferencesStore.getState().setSidebarRows([{ id: 'group:your-issues', on: false }]);

    expect(useViewStore.getState().nav).toEqual({ kind: 'authored', subject: 'pr' });
  });

  it('should move to Inbox when a parent of the open repo turns Off', () => {
    open({ kind: 'repo', repo: 'acme/web' });

    usePreferencesStore.getState().setSidebarRows([{ id: 'owner:acme', on: false }]);

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
  });

  it('should move to Inbox when Repositories turns Off under an open repo', () => {
    open({ kind: 'repo', repo: 'acme/web' });

    usePreferencesStore.getState().setSidebarRows([{ id: 'group:repositories', on: false }]);

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
  });

  it("should move to Inbox when a backup import turns the open view's row Off", () => {
    open({ kind: 'attention', category: 'mention' });

    usePreferencesStore.getState().replaceSidebarRows({ 'group:need-attention': false });

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
  });
});
