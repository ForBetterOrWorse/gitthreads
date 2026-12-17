import { describe, expect, it } from 'vitest';
import { makeThread } from '../components/conversation/conversation-fixtures';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import { UI_RULES_FIXTURE } from '../test/ui-rules-fixture';
import { homeNav, homeOf, isWholeThread } from './home-of';

function item(category: AttentionCategory): ThreadAttention {
  return { category, events: [{ id: 'e1', createdAt: '2026-06-01T12:00:00Z' }], latestEventAt: '2026-06-01T12:00:00Z', unread: true, teams: [] };
}

describe('homeOf', () => {
  it('should put a thread with an approval request in Need attention', () => {
    expect(homeOf(makeThread({ attention: [item('approval-requested')] }))).toBe('attention');
  });

  it('should put a thread with a security alert in Need attention, even when the user authored it', () => {
    expect(homeOf(makeThread({ isAuthor: true, attention: [item('security-alert')] }))).toBe('attention');
  });

  it('should keep a thread with only event items in its home list', () => {
    expect(homeOf(makeThread({ attention: [item('mention')] }))).toBe('repo');
    expect(homeOf(makeThread({ isAuthor: true, attention: [item('review-requested')] }))).toBe('your-prs');
  });

  it('should put an authored pull request in Your PRs and an authored issue in Your issues', () => {
    expect(homeOf(makeThread({ isAuthor: true, subjectType: 'PullRequest' }))).toBe('your-prs');
    expect(homeOf(makeThread({ isAuthor: true, subjectType: 'Issue' }))).toBe('your-issues');
  });

  it('should keep an authored discussion in its repo', () => {
    expect(homeOf(makeThread({ isAuthor: true, subjectType: 'Discussion' }))).toBe('repo');
  });

  it('should put every other thread in its repo', () => {
    expect(homeOf(makeThread())).toBe('repo');
  });
});

describe('homeNav', () => {
  it('should name the list that holds the thread', () => {
    expect(homeNav(makeThread({ attention: [item('approval-requested')] }))).toEqual({ kind: 'attention' });
    expect(homeNav(makeThread({ isAuthor: true, subjectType: 'PullRequest' }))).toEqual({ kind: 'authored', subject: 'pr' });
    expect(homeNav(makeThread({ isAuthor: true, subjectType: 'Issue' }))).toEqual({ kind: 'authored', subject: 'issue' });
    expect(homeNav(makeThread())).toEqual({ kind: 'repo', repo: 'acme/frontend' });
  });
});

describe('isWholeThread', () => {
  it('should be true for approval requests and security alerts only', () => {
    expect(['mention', 'team-mention', 'review-requested', 'team-review-requested', 'assign', 'approval-requested', 'security-alert'].filter((category) => isWholeThread(category as AttentionCategory))).toEqual([
      'approval-requested',
      'security-alert',
    ]);
  });
});

describe('homeOf against Rust', () => {
  const notDone = UI_RULES_FIXTURE.threads.filter((thread) => !thread.isDone);

  it('should cover every thread that is not Done', () => {
    expect(Object.keys(UI_RULES_FIXTURE.homes).sort()).toEqual(notDone.map((thread) => thread.id).sort());
  });

  it.each(notDone.map((thread) => [thread.id, thread] as const))('should put %s in the list Rust alerts it as', (id, thread) => {
    expect(homeOf(thread)).toBe(UI_RULES_FIXTURE.homes[id]);
  });
});
