import { act, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationPane } from '../components/conversation/conversation-pane';
import { installTauriMocks } from '../test/tauri-mocks';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import { useInboxStore } from '../store/inbox-store';
import { usePreferencesStore } from '../store/preferences-store';
import { useViewStore } from '../store/view-store';
import { useWindowFocusStore } from '../store/window-focus-store';
import { handleAlertClick } from './handle-alert-click';

function attentionItem(category: AttentionCategory): Thread['attention'][number] {
  return { category, events: [{ id: 'e', createdAt: '2026-01-02T00:00:00Z' }], latestEventAt: '2026-01-02T00:00:00Z', unread: true, teams: [] };
}

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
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

describe('handleAlertClick', () => {
  beforeEach(() => {
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    usePreferencesStore.setState({ sidebarRows: {} });
    useWindowFocusStore.setState({ focused: true });
  });

  it('should open Need attention Mentioned you with the item open and the query cleared when a mention desktop alert is clicked', () => {
    useInboxStore.setState({ threads: [thread('t1', { attention: [attentionItem('mention')] })] });
    useViewStore.setState({ query: 'fix', nav: { kind: 'bookmarked' } });

    handleAlertClick({ target: { kind: 'thread', threadId: 't1', category: 'mention' } });

    const view = useViewStore.getState();
    expect(view.nav).toEqual({ kind: 'attention', category: 'mention' });
    expect(view.openId).toBe('t1:mention');
    expect(view.focusedId).toBe('t1:mention');
    expect(view.query).toBe('');
  });

  it.each([
    ['its category', { 'category:mention': false }],
    ['Need attention', { 'group:need-attention': false }],
  ])('should open the whole thread in Inbox when the alert is for a mention and %s is Off', (_, sidebarRows) => {
    usePreferencesStore.setState({ sidebarRows });
    useInboxStore.setState({ threads: [thread('t1', { attention: [attentionItem('mention')] })] });

    handleAlertClick({ target: { kind: 'thread', threadId: 't1', category: 'mention' } });

    const view = useViewStore.getState();
    expect(view.nav).toEqual({ kind: 'inbox' });
    expect(view.openId).toBe('t1');
    expect(view.focusedId).toBe('t1');
  });

  it('should open the repo list when a repo thread desktop alert is clicked', () => {
    useInboxStore.setState({ threads: [thread('t1')] });

    handleAlertClick({ target: { kind: 'thread', threadId: 't1', category: null } });

    const view = useViewStore.getState();
    expect(view.nav).toEqual({ kind: 'repo', repo: 'acme/web' });
    expect(view.openId).toBe('t1');
    expect(view.focusedId).toBe('t1');
  });

  it('should open the row of the pull request when the alert of one of its workflow runs is clicked', () => {
    useInboxStore.setState({ threads: [thread('own', { rowKey: 'acme/web#1', notificationIds: ['own', 'run'] })] });

    handleAlertClick({ target: { kind: 'thread', threadId: 'run', category: null } });

    expect(useViewStore.getState().openId).toBe('acme/web#1');
    expect(useViewStore.getState().focusedId).toBe('acme/web#1');
  });

  it('should show Inbox when the thread of the desktop alert is unknown', () => {
    useViewStore.setState({ nav: { kind: 'bookmarked' } });

    handleAlertClick({ target: { kind: 'thread', threadId: 'gone', category: null } });

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    expect(useViewStore.getState().openId).toBeNull();
  });

  it('should show Inbox when a summary desktop alert is clicked', () => {
    useViewStore.setState({ nav: { kind: 'bookmarked' } });

    handleAlertClick({ target: { kind: 'summary' } });

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
  });

  it('should return to the inbox screen when a desktop alert is clicked while Settings is open', () => {
    useViewStore.getState().openSettings('data');

    handleAlertClick({ target: { kind: 'summary' } });

    expect(useViewStore.getState().screen).toBe('inbox');
  });

  it('should open the inbox when an alert is clicked in Settings opened from news', () => {
    useViewStore.setState({ screen: 'news' });
    useViewStore.getState().openSettings();

    handleAlertClick({ target: { kind: 'summary' } });

    expect(useViewStore.getState().screen).toBe('inbox');
  });

  it('should find a held thread when its desktop alert is clicked', () => {
    useInboxStore.setState({ threads: [], incoming: [thread('held')] });

    handleAlertClick({ target: { kind: 'thread', threadId: 'held', category: null } });

    expect(useInboxStore.getState().incoming).toBeNull();
    expect(useViewStore.getState().nav).toEqual({ kind: 'repo', repo: 'acme/web' });
    expect(useViewStore.getState().openId).toBe('held');
  });

  it('should show Inbox when the attention item of the desktop alert no longer exists', () => {
    useInboxStore.setState({ threads: [thread('t1')] });
    useViewStore.setState({ nav: { kind: 'bookmarked' } });

    handleAlertClick({ target: { kind: 'thread', threadId: 't1', category: 'mention' } });

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    expect(useViewStore.getState().openId).toBeNull();
  });

  it("should focus the opened thread's body when a desktop alert is clicked", async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => new Promise(() => undefined) });
    useInboxStore.setState({ threads: [thread('t1', { title: 'Fix the build', number: 7 })] });
    render(createElement('section', { 'data-pane': 'content', tabIndex: -1 }, createElement(ConversationPane)));

    act(() => handleAlertClick({ target: { kind: 'thread', threadId: 't1', category: null } }));
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    expect(screen.getByRole('region', { name: 'Fix the build #7' })).toHaveFocus();
  });

  describe('a reminder alert', () => {
    const reminder = { dueAt: '2026-02-01T09:00:00Z', isDue: true, leavesAt: null };

    it('should open the thread in Reminders, a Done one too, and mark its reminder seen', () => {
      const seen = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ mark_reminder_seen: seen });
      useInboxStore.setState({ threads: [thread('t1', { isDone: true, reminder })] });

      handleAlertClick({ target: { kind: 'reminder', threadId: 't1' } });

      const view = useViewStore.getState();
      expect(view.nav).toEqual({ kind: 'reminders' });
      expect(view.openId).toBe('t1');
      expect(view.focusedId).toBe('t1');
      expect(seen).toHaveBeenCalledOnce();
    });

    it('should show Reminders with the query cleared for a summary of several', () => {
      useInboxStore.setState({ threads: [thread('t1', { reminder }), thread('t2', { reminder })] });
      useViewStore.setState({ query: 'fix' });

      handleAlertClick({ target: { kind: 'reminder', threadId: null } });

      expect(useViewStore.getState().nav).toEqual({ kind: 'reminders' });
      expect(useViewStore.getState().query).toBe('');
    });

    it('should show Inbox for a summary when no reminder is left', () => {
      useInboxStore.setState({ threads: [thread('t1')] });
      useViewStore.setState({ nav: { kind: 'bookmarked' } });

      handleAlertClick({ target: { kind: 'reminder', threadId: null } });

      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    });

    it('should open the thread in its usual list when its reminder is gone', () => {
      useInboxStore.setState({ threads: [thread('t1')] });

      handleAlertClick({ target: { kind: 'reminder', threadId: 't1' } });

      expect(useViewStore.getState().nav).toEqual({ kind: 'repo', repo: 'acme/web' });
      expect(useViewStore.getState().openId).toBe('t1');
    });
  });
});
