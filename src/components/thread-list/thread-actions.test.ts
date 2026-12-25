import { describe, expect, it } from 'vitest';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import { makeThread } from '../conversation/conversation-fixtures';
import { splitActions, threadActions, type ThreadAction } from './thread-actions';

const name = (action: ThreadAction) => (action.type === 'triage' ? action.kind : action.type);

describe('splitActions of threadActions', () => {
  const readItem: ThreadAttention = { category: 'mention', events: [], latestEventAt: '2026-06-01T10:00:00Z', unread: false, teams: [] };

  it.each([
    { case: 'an ordinary thread', thread: makeThread({ unread: true }), attention: null, buttons: ['done', 'read', 'openOnGithub'], menu: ['reminder', 'bookmark', 'unsubscribe', 'copyLink'] },
    { case: 'a Done thread', thread: makeThread({ isDone: true, bookmarked: true }), attention: null, buttons: ['openOnGithub', 'reminder', 'unbookmark', 'copyLink'], menu: [] },
    { case: 'a thread with no subscription', thread: makeThread({ unread: true, canUnsubscribe: false }), attention: null, buttons: ['done', 'read', 'openOnGithub'], menu: ['reminder', 'bookmark', 'copyLink'] },
    { case: 'a read attention item on an unread thread', thread: makeThread({ unread: true }), attention: readItem, buttons: ['done', 'unread', 'openOnGithub'], menu: ['reminder', 'bookmark', 'unsubscribe', 'copyLink'] },
  ])('should order and split the actions of $case', ({ thread, attention, buttons, menu }) => {
    const split = splitActions(threadActions(thread, attention), 4);

    expect(split.buttons.map(name)).toEqual(buttons);
    expect(split.menu.map(name)).toEqual(menu);
  });
});

describe('threadActions', () => {
  it.each([
    { state: 'upcoming', reminder: { dueAt: '2026-06-09T09:00:00Z', isDue: false, leavesAt: null }, label: 'Change reminder' },
    { state: 'due', reminder: { dueAt: '2026-06-01T09:00:00Z', isDue: true, leavesAt: null }, label: 'Set reminder' },
    { state: 'opened', reminder: { dueAt: '2026-06-01T09:00:00Z', isDue: false, leavesAt: '2026-06-08T09:00:00Z' }, label: 'Set reminder' },
  ])('should offer "$label" for a reminder that is $state', ({ reminder, label }) => {
    expect(threadActions(makeThread({ reminder })).find((action) => action.type === 'reminder')).toMatchObject({ label });
  });
});
