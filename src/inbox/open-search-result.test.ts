import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeThread } from '../components/conversation/conversation-fixtures';
import { ConversationPane } from '../components/conversation/conversation-pane';
import type { Thread } from '../ipc/bindings/Thread';
import { useInboxStore } from '../store/inbox-store';
import { usePreferencesStore } from '../store/preferences-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../store/view-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { buildNavTree } from './build-nav-tree';
import { openSearchResult } from './open-search-result';
import { currentItems } from './run-triage-action';

const reminder = { dueAt: '2026-07-01T09:00:00Z', isDue: false, leavesAt: null };
const other = makeThread({ id: 'other', rowKey: 'other', title: 'Other' });
const thread = (overrides: Partial<Thread> = {}) => makeThread({ id: 'found', rowKey: 'found', title: 'Found', unread: false, ...overrides });

describe('openSearchResult', () => {
  beforeEach(() => {
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    usePreferencesStore.setState({ sidebarRows: {} });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => new Promise(() => undefined) });
  });

  it.each<{ name: string; listed: Partial<Thread>; nav: NavKey }>([
    { name: 'not Done', listed: {}, nav: { kind: 'inbox' } },
    { name: 'not Done with a reminder and a bookmark', listed: { reminder, bookmarked: true }, nav: { kind: 'inbox' } },
    { name: 'Done with a reminder', listed: { isDone: true, reminder, bookmarked: true }, nav: { kind: 'reminders' } },
    { name: 'Done with a bookmark', listed: { isDone: true, bookmarked: true }, nav: { kind: 'bookmarked' } },
  ])('should open a thread that is $name in its list', ({ listed, nav }) => {
    useInboxStore.setState({ threads: [other, thread(listed)] });
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/web' }, query: 'nothing' });

    openSearchResult(thread(listed), 'key');

    expect(useViewStore.getState()).toMatchObject({ screen: 'inbox', nav, query: '', openId: 'found', focusedId: 'found' });
    expect(currentItems().map((item) => item.key)).toContain('found');
  });

  it.each<{ name: string; listed: Partial<Thread>; nav: NavKey; key: string }>([
    { name: 'a repository', listed: {}, nav: { kind: 'repo', repo: 'acme/frontend' }, key: 'found' },
    { name: 'Bookmarked', listed: { bookmarked: true }, nav: { kind: 'bookmarked' }, key: 'found' },
    {
      name: 'Need attention',
      listed: { attention: [{ category: 'mention', events: [], latestEventAt: '2026-06-01T12:00:00Z', unread: false, teams: [] }] },
      nav: { kind: 'attention' },
      key: 'found:mention',
    },
  ])('should stay in $name when it holds the thread, showing the row a search hid', ({ listed, nav, key }) => {
    useInboxStore.setState({ threads: [other, thread(listed)] });
    useViewStore.setState({ nav, query: 'nothing' });

    openSearchResult(thread(listed), 'key');

    expect(useViewStore.getState()).toMatchObject({ nav, query: '', openId: key, focusedId: key });
    expect(currentItems().map((item) => item.key)).toContain(key);
  });

  it('should keep the search and filters of a list that already shows the thread', () => {
    const view = { nav: { kind: 'repo', repo: 'acme/frontend' } as const, query: 'fou', filters: { ...NO_FILTERS, types: ['pull-request' as const] } };
    useInboxStore.setState({ threads: [other, thread()] });
    useViewStore.setState(view);

    openSearchResult(thread(), 'key');

    expect(useViewStore.getState()).toMatchObject({ ...view, openId: 'found', focusedId: 'found' });
  });

  it('should show a Done thread no list shows in the pane alone, with the list left as it is', () => {
    const nav: NavKey = { kind: 'bookmarked' };
    const listed = { ...other, bookmarked: true };
    useInboxStore.setState({ threads: [listed] });
    useViewStore.setState({ nav, query: 'oth', focusedId: 'other' });

    openSearchResult(thread({ isDone: true }), 'key');
    render(createElement(ConversationPane));

    expect(screen.getByRole('heading', { name: /Found/ })).toBeInTheDocument();
    expect(useViewStore.getState()).toMatchObject({ nav, query: 'oth', focusedId: 'other', openId: 'found' });
    expect(currentItems().map((item) => item.key)).toEqual(['other']);
    const inbox = useInboxStore.getState();
    expect(inbox.visibleThreads()).toEqual([listed]);
    expect(buildNavTree(inbox.visibleThreads(), undefined)).toEqual(buildNavTree([listed], undefined));
  });

  it('should open a Done thread no other list shows in the Done list while its row is on', async () => {
    const result = thread({ isDone: true });
    installTauriMocks({ list_done_threads: () => [result] });
    usePreferencesStore.setState({ sidebarRows: { 'group:done': true } });
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/web' }, query: 'nothing' });

    openSearchResult(result, 'key');

    expect(useViewStore.getState()).toMatchObject({ nav: { kind: 'done' }, query: '', openId: 'found', focusedId: 'found' });
    await vi.waitFor(() => expect(currentItems().map((item) => item.key)).toEqual(['found']));
  });

  it('should drop the focus on a row the held changes removed', () => {
    useInboxStore.setState({ threads: [other, thread()], incoming: [other] });
    useViewStore.setState({ openId: 'found', focusedId: 'found' });

    openSearchResult(thread({ isDone: true }), 'key');

    expect(useViewStore.getState()).toMatchObject({ openId: 'found', focusedId: null });
    expect(useInboxStore.getState().openedThread).not.toBeNull();
  });

  it('should clear an Unread filter that would hide the opened row', () => {
    useInboxStore.setState({ threads: [other, thread()] });
    useViewStore.setState({ filters: { ...NO_FILTERS, readStates: ['unread'] } });

    openSearchResult(thread(), 'key');

    expect(currentItems().map((item) => item.key)).toContain('found');
  });

  it('should show the inbox with held changes loaded when picked on the news screen', () => {
    useInboxStore.setState({ threads: [other], incoming: [other, thread()] });
    useViewStore.setState({ screen: 'news' });

    openSearchResult(thread(), 'pointer');

    expect(useViewStore.getState()).toMatchObject({ screen: 'inbox', openId: 'found', focusedId: 'found' });
    expect(useInboxStore.getState().incoming).toBeNull();
    expect(useInboxStore.getState().openedThread).toBeNull();
  });
});
