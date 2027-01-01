import type { CiRun } from '../../ipc/bindings/CiRun';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { Thread } from '../../ipc/bindings/Thread';

export function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: 't1',
    repoFullName: 'acme/frontend',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'frontend',
    isPrivate: false,
    subjectType: 'PullRequest',
    title: 'Fix the flaky test',
    number: 42,
    reason: 'review_requested',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: overrides.id ?? 't1',
    notificationIds: [overrides.id ?? 't1'],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: false,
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

export function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    threadId: 't1',
    kind: 'pullRequest',
    title: 'Fix the flaky test',
    number: 42,
    state: 'open',
    closeReason: null,
    htmlUrl: 'https://github.com/acme/frontend/pull/42',
    labels: [],
    items: [],
    branch: null,
    ciRun: null,
    projectEvents: { kind: 'hidden', count: 0 },
    repliesMissing: false,
    fetchedForUpdatedAt: '2026-06-01T12:00:00Z',
    ...overrides,
  };
}

export function makeCiRun(overrides: Partial<CiRun> = {}): CiRun {
  return {
    workflowName: 'CI',
    branch: 'main',
    outcome: 'failure',
    runsUrl: 'https://github.com/acme/frontend/actions?query=branch%3Amain',
    result: { kind: 'noMatch' },
    ...overrides,
  };
}
