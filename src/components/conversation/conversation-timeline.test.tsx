import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionEventRef } from '../../ipc/bindings/AttentionEventRef';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { EventKind } from '../../ipc/bindings/EventKind';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeConversation } from './conversation-fixtures';
import { ConversationTimeline } from './conversation-timeline';
import { useAttentionExpansion } from './use-attention-expansion';

/** The timeline of one attention item, with its expansion kept the way the conversation pane keeps it. */
function CollapsedTimeline({ conversation, events }: { conversation: Conversation; events: AttentionEventRef[] }) {
  const { expanded, expand } = useAttentionExpansion('t1:mention', conversation.items, events);
  return <ConversationTimeline conversation={conversation} collapse={{ events, expanded, onExpand: expand }} />;
}

const author = { login: 'octocat', avatarUrl: 'https://avatars.githubusercontent.com/u/1', isBot: false, association: null };

function entry(overrides: Partial<ConversationEntry> = {}): ConversationEntry {
  return {
    type: 'comment',
    id: 'c1',
    author,
    createdAt: '2026-06-01T12:00:00Z',
    bodyHtml: '<p>Hello there</p>',
    reviewState: null,
    onBehalfOf: [],
    path: null,
    diffHunk: null,
    previousReviewState: null,
    minimized: null,
    edited: null,
    truncated: false,
    children: [],
    ...overrides,
  };
}

function event(kind: EventKind = merged, overrides: Partial<Pick<ConversationEvent, 'id' | 'actor' | 'actorAvatarUrl' | 'createdAt'>> = {}): ConversationEvent {
  return { type: 'event', id: 'e1', actor: 'hubot', actorAvatarUrl: null, actorIsBot: false, createdAt: '2026-06-02T12:00:00Z', ...kind, ...overrides };
}

function commit(overrides: Partial<ConversationCommit> = {}): ConversationCommit {
  return {
    type: 'commit',
    id: 'k1',
    author,
    authorName: 'Octo Cat',
    abbreviatedOid: '1a2b3c4',
    headline: 'Fix the flaky test',
    url: 'https://github.com/acme/frontend/commit/1a2b3c4',
    createdAt: '2026-06-01T13:00:00Z',
    checkState: null,
    ...overrides,
  };
}

const linkedIssue = { kind: 'issue', number: 7, title: 'Tests flake', repository: null, url: 'https://github.com/acme/frontend/issues/7' } as const;
const linkedPullRequest = { ...linkedIssue, kind: 'pullRequest' } as const;
const merged = { event: 'merged', commit: null, refName: null } as const;
const closed = { event: 'closed', closeReason: null, closer: null, duplicateOf: null } as const;
const linkedCommit = { repository: null, abbreviatedOid: '1a2b3c4', headline: 'Fix the bug', url: 'https://github.com/acme/frontend/commit/1a2b3c4' };
const roadmap = { title: 'Roadmap', url: 'https://github.com/orgs/acme/projects/1' };

describe('ConversationTimeline', () => {
  beforeEach(() => {
    useViewStore.setState({ failure: null });
  });

  it.each([
    ['post', entry({ type: 'post', bodyHtml: '<p>Opening text</p>' }), 'Opening text', 'octocat'],
    ['comment', entry({ bodyHtml: '<p>A comment</p>' }), 'A comment', 'octocat'],
    ['comment by a deleted account', entry({ author: null, bodyHtml: '<p>Orphan</p>' }), 'Orphan', 'ghost'],
  ])('should render a %s', (_name, item, body, label) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [item] })} />);

    expect(screen.getByText(body)).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it.each([
    ['APPROVED', 'approved these changes'],
    ['CHANGES_REQUESTED', 'requested changes'],
    ['COMMENTED', 'reviewed'],
  ])('should show a separate comment card for a %s review', (reviewState, activity) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', bodyHtml: '<p>Review details</p>', reviewState })] })} />);

    expect(screen.getByText(activity)).toBeInTheDocument();
    expect(screen.getByText('left a comment')).toBeInTheDocument();
    expect(screen.getByText('Review details')).toBeInTheDocument();
  });

  it('should show approval activity without an empty review comment', () => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', bodyHtml: '', reviewState: 'APPROVED' })] })} />);

    expect(screen.getByText('approved these changes')).toBeInTheDocument();
    expect(screen.queryByText('left a comment')).not.toBeInTheDocument();
  });

  it.each([
    { previousReviewState: 'CHANGES_REQUESTED', text: 'previously requested changes' },
    { previousReviewState: 'APPROVED', text: 'previously approved' },
    { previousReviewState: 'COMMENTED', text: 'previously commented' },
  ])('should say a dismissed review $text', ({ previousReviewState, text }) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', bodyHtml: '', reviewState: 'DISMISSED', previousReviewState })] })} />);

    expect(screen.getByText('Dismissed')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each([
    { name: 'a state GitHub adds later', previousReviewState: 'SOMETHING_NEW' },
    { name: 'a dismissal event outside the fetched timeline', previousReviewState: null },
  ])('should show only "Dismissed" for a dismissed review with $name', ({ previousReviewState }) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', bodyHtml: '', reviewState: 'DISMISSED', previousReviewState })] })} />);

    expect(screen.getByText('Dismissed')).toBeInTheDocument();
    expect(screen.queryByText(/previously/)).not.toBeInTheDocument();
  });

  it('should name the team a review was submitted on behalf of', () => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', bodyHtml: '', reviewState: 'APPROVED', onBehalfOf: ['acme/mobile'] })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith('approved these changes on behalf of acme/mobile') === true)).toBeInTheDocument();
  });

  it('should link a commit headline and short hash to the commit', () => {
    const item = commit();
    render(<ConversationTimeline conversation={makeConversation({ items: [item] })} />);

    expect(screen.getByRole('img', { name: 'octocat' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fix the flaky test' })).toHaveAttribute('href', item.url);
    expect(screen.getByRole('link', { name: '1a2b3c4' })).toHaveAttribute('href', item.url);
  });

  it.each([
    ['success', 'All checks have passed'],
    ['failure', 'Some checks were not successful'],
    ['error', 'Some checks were not successful'],
    ['pending', "Some checks haven't completed yet"],
    ['expected', "Some checks haven't completed yet"],
  ] as const)('should name the %s check result on a commit row', (checkState, label) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [commit({ checkState })] })} />);

    expect(screen.getByRole('img', { name: label })).toBeInTheDocument();
  });

  it('should show no check result on a commit with no checks', () => {
    render(<ConversationTimeline conversation={makeConversation({ items: [commit({ checkState: null })] })} />);

    expect(screen.queryByRole('img', { name: /checks/ })).not.toBeInTheDocument();
  });

  it('should show a default avatar named by the commit author line for an author with no GitHub account', () => {
    render(<ConversationTimeline conversation={makeConversation({ items: [commit({ author: null, authorName: 'Mona Lisa' })] })} />);

    expect(screen.getByRole('img', { name: 'Mona Lisa' })).toBeInTheDocument();
  });

  it.each([
    { name: 'in this repository', linked: linkedIssue, label: 'Tests flake #7' },
    { name: 'in another repository', linked: { ...linkedIssue, repository: 'acme/backend', url: 'https://github.com/acme/backend/issues/7' }, label: 'Tests flake acme/backend#7' },
  ])('should link the issue a link event names $name', ({ linked, label }) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: 'connected', linked })] })} />);

    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', linked.url);
  });

  it.each([
    { name: 'in this repository', repository: null, label: '1a2b3c4' },
    { name: 'in another repository', repository: 'acme/backend', label: 'acme/backend@1a2b3c4' },
  ])('should link the commit a reference event names $name', ({ repository, label }) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: 'referenced', commit: { ...linkedCommit, repository }, author: null, authorName: 'Ada' })] })} />);

    expect(screen.getByRole('link', { name: 'Fix the bug' })).toHaveAttribute('href', linkedCommit.url);
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', linkedCommit.url);
  });

  it('should draw a commit that references this as a commit row with its author, not as an event sentence', () => {
    const author = { login: 'ada', avatarUrl: 'https://avatars.githubusercontent.com/u/1', isBot: false, association: null };
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: 'referenced', commit: linkedCommit, author, authorName: 'Ada' })] })} />);

    expect(screen.getByRole('img', { name: 'ada' })).toBeInTheDocument();
    expect(screen.queryByText(/references this/)).not.toBeInTheDocument();
  });

  it('should show the avatar of the person who merged the pull request', () => {
    const item = event(merged, { actorAvatarUrl: 'https://avatars.githubusercontent.com/u/42' });
    render(<ConversationTimeline conversation={makeConversation({ items: [item] })} />);

    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'https://avatars.githubusercontent.com/u/42?s=80');
  });

  it('should link stacks in timeline events and open the page once per click', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(
      <ConversationTimeline
        conversation={makeConversation({
          htmlUrl: 'https://github.com/ForBetterOrWorse/gitthreads/pull/172',
          items: [event({ event: 'addedToStack', stackNumber: 172 }), event({ event: 'removedFromStack', stackNumber: 172 }, { id: 'e2' })],
        })}
      />
    );

    const links = screen.getAllByRole('link', { name: 'stack #172' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', 'https://github.com/ForBetterOrWorse/gitthreads/stack/172');
    }
    await userEvent.click(links[0]);
    expect(openLink).toHaveBeenCalledOnce();
  });

  it.each<[string, EventKind]>([
    ['hubot merged this', merged],
    ['hubot merged commit 1a2b3c4 into main', { ...merged, commit: linkedCommit, refName: 'main' }],
    ['hubot merged commit acme/backend@1a2b3c4', { ...merged, commit: { ...linkedCommit, repository: 'acme/backend' } }],
    ['hubot merged this into release/2.x', { ...merged, refName: 'release/2.x' }],
    ['hubot closed this', closed],
    ['hubot closed this as completed in #12', { ...closed, closeReason: 'completed', closer: { kind: 'pullRequest', pullRequest: { ...linkedIssue, kind: 'pullRequest', number: 12 } } }],
    ['hubot closed this in acme/backend#12', { ...closed, closer: { kind: 'pullRequest', pullRequest: { ...linkedIssue, kind: 'pullRequest', number: 12, repository: 'acme/backend' } } }],
    ['hubot closed this as completed in 1a2b3c4', { ...closed, closeReason: 'completed', closer: { kind: 'commit', commit: linkedCommit } }],
    ['hubot closed this as completed in acme/backend@1a2b3c4', { ...closed, closeReason: 'completed', closer: { kind: 'commit', commit: { ...linkedCommit, repository: 'acme/backend' } } }],
    ['hubot closed this as a duplicate of #34', { ...closed, closeReason: 'duplicate', duplicateOf: { ...linkedIssue, number: 34 } }],
    ['hubot closed this as a duplicate of acme/backend#34', { ...closed, closeReason: 'duplicate', duplicateOf: { ...linkedIssue, number: 34, repository: 'acme/backend' } }],
    ['hubot added this pull request to the merge queue', { event: 'addedToMergeQueue' }],
    ['hubot removed this pull request from the merge queue due to failed status checks', { event: 'removedFromMergeQueue', reason: 'failed status checks' }],
    ['hubot removed this pull request from the merge queue', { event: 'removedFromMergeQueue', reason: null }],
    ['hubot added this pull request to stack #12', { event: 'addedToStack', stackNumber: 12 }],
    ['hubot removed this pull request from a stack', { event: 'removedFromStack', stackNumber: null }],
    ['hubot deleted the release/1.0 base branch', { event: 'baseRefDeleted', refName: 'release/1.0' }],
    ['hubot force-pushed the main base branch from aaaaaaa to bbbbbbb', { event: 'baseRefForcePushed', refName: 'main', beforeOid: 'aaaaaaa', afterOid: 'bbbbbbb' }],
    ['hubot automatically changed the base branch from feature/a to main', { event: 'automaticBaseChangeSucceeded', oldBase: 'feature/a', newBase: 'main' }],
    ['hubot failed to automatically change the base branch from feature/a to main', { event: 'automaticBaseChangeFailed', oldBase: 'feature/a', newBase: 'main' }],
    ['hubot marked this as a duplicate of #34', { event: 'markedAsDuplicate', side: 'duplicate', other: { ...linkedIssue, number: 34 } }],
    ['hubot marked #12 as a duplicate of this', { event: 'markedAsDuplicate', side: 'canonical', other: { ...linkedIssue, number: 12 } }],
    ['hubot unmarked this as a duplicate of acme/backend#34', { event: 'unmarkedAsDuplicate', side: 'duplicate', other: { ...linkedIssue, number: 34, repository: 'acme/backend' } }],
    ['hubot unmarked #12 as a duplicate of this', { event: 'unmarkedAsDuplicate', side: 'canonical', other: { ...linkedIssue, number: 12 } }],
    ['hubot reopened this', { event: 'reopened' }],
    ['hubot requested a review from octocat', { event: 'reviewRequested', subject: 'octocat' }],
    ['hubot requested a review from acme/mobile', { event: 'reviewRequested', subject: 'acme/mobile' }],
    ['hubot requested a review from ghost', { event: 'reviewRequested', subject: null }],
    ['hubot assigned octocat', { event: 'assigned', subject: 'octocat' }],
    ['hubot self-assigned this', { event: 'assigned', subject: 'hubot' }],
    ['hubot force-pushed the fix-it branch from aaaaaaa to bbbbbbb', { event: 'headRefForcePushed', refName: 'fix-it', beforeOid: 'aaaaaaa', afterOid: 'bbbbbbb' }],
    ['hubot force-pushed the branch to bbbbbbb', { event: 'headRefForcePushed', refName: null, beforeOid: null, afterOid: 'bbbbbbb' }],
    ['hubot marked this pull request as ready for review', { event: 'readyForReview' }],
    ['hubot marked this pull request as draft', { event: 'convertToDraft' }],
    ['hubot linked an issue that may be closed by this pull request', { event: 'connected', linked: linkedIssue }],
    ['hubot linked a pull request that will close this issue', { event: 'connected', linked: { ...linkedIssue, kind: 'pullRequest' } }],
    ['hubot removed a link to an issue', { event: 'disconnected', linked: linkedIssue }],
    ['hubot deleted the feature/login branch', { event: 'headRefDeleted', refName: 'feature/login' }],
    ['hubot restored the feature/login branch', { event: 'headRefRestored', refName: 'feature/login' }],
    ['hubot locked as off-topic and limited conversation to collaborators', { event: 'locked', reason: 'offTopic' }],
    ['hubot locked as resolved and limited conversation to collaborators', { event: 'locked', reason: 'resolved' }],
    ['hubot locked as spam and limited conversation to collaborators', { event: 'locked', reason: 'spam' }],
    ['hubot locked as too heated and limited conversation to collaborators', { event: 'locked', reason: 'tooHeated' }],
    ['hubot locked and limited conversation to collaborators', { event: 'locked', reason: null }],
    ['hubot unlocked this conversation', { event: 'unlocked' }],
    ['hubot archived this pull request', { event: 'archived' }],
    ['hubot unarchived this pull request', { event: 'unarchived' }],
    ['hubot enabled auto-merge', { event: 'autoMergeEnabled', method: 'merge' }],
    ['hubot enabled auto-merge (squash)', { event: 'autoMergeEnabled', method: 'squash' }],
    ['hubot enabled auto-merge (rebase)', { event: 'autoMergeEnabled', method: 'rebase' }],
    ['hubot disabled auto-merge', { event: 'autoMergeDisabled', reason: null }],
    ['hubot disabled auto-merge: A new commit was pushed.', { event: 'autoMergeDisabled', reason: 'A new commit was pushed.' }],
    ['hubot transferred this issue from acme/old-home', { event: 'transferred', fromRepository: 'acme/old-home' }],
    ['hubot transferred this issue', { event: 'transferred', fromRepository: null }],
    ['hubot pinned this issue', { event: 'pinned' }],
    ['hubot unpinned this issue', { event: 'unpinned' }],
    ['hubot added this to Roadmap', { event: 'addedToProject', project: roadmap }],
    ['hubot removed this from Roadmap', { event: 'removedFromProject', project: roadmap }],
    ['hubot moved this from Todo to In Progress in Roadmap', { event: 'projectStatusChanged', project: roadmap, previousStatus: 'Todo', status: 'In Progress' }],
    ['hubot converted this from a draft in Roadmap', { event: 'convertedFromDraft', project: roadmap }],
    ['hubot added #7 as a parent issue', { event: 'parentIssueAdded', parent: linkedIssue }],
    ['hubot removed #7 as a parent issue', { event: 'parentIssueRemoved', parent: linkedIssue }],
    ['hubot added #7 as a sub-issue', { event: 'subIssueAdded', subIssue: linkedIssue }],
    ['hubot removed #7 as a sub-issue', { event: 'subIssueRemoved', subIssue: linkedIssue }],
    ['hubot marked this as blocked by #7', { event: 'blockedByAdded', blockingIssue: linkedIssue }],
    ['hubot unmarked this as blocked by acme/backend#7', { event: 'blockedByRemoved', blockingIssue: { ...linkedIssue, repository: 'acme/backend' } }],
    ['hubot marked this as blocking #7', { event: 'blockingAdded', blockedIssue: linkedIssue }],
    ['hubot unmarked this as blocking #7', { event: 'blockingRemoved', blockedIssue: linkedIssue }],
    ['hubot converted this issue into discussion #34', { event: 'convertedToDiscussion', discussion: { number: 34, title: 'Talk', url: 'https://github.com/acme/frontend/discussions/34' } }],
    ['hubot deleted a comment from octocat', { event: 'commentDeleted', author: 'octocat' }],
    ['hubot deleted a comment', { event: 'commentDeleted', author: null }],
    ['hubot blocked octocat for 1 day', { event: 'userBlocked', user: 'octocat', duration: 'oneDay' }],
    ['hubot blocked octocat for 3 days', { event: 'userBlocked', user: 'octocat', duration: 'threeDays' }],
    ['hubot blocked octocat for 1 week', { event: 'userBlocked', user: 'octocat', duration: 'oneWeek' }],
    ['hubot blocked octocat for 1 month', { event: 'userBlocked', user: 'octocat', duration: 'oneMonth' }],
    ['hubot blocked octocat', { event: 'userBlocked', user: 'octocat', duration: 'permanent' }],
    ['hubot deployed to Preview', { event: 'deployed', environment: 'Preview' }],
    ['hubot changed the deployment environment to Production', { event: 'deploymentEnvironmentChanged', environment: 'Production' }],
    ['hubot pinned a comment', { event: 'commentPinned', commentUrl: 'https://github.com/acme/frontend/issues/1#issuecomment-5' }],
    ['hubot unpinned a comment', { event: 'commentUnpinned', commentUrl: 'https://github.com/acme/frontend/issues/1#issuecomment-5' }],
    ['hubot added the Bug issue type', { event: 'issueTypeAdded', issueType: 'Bug' }],
    ['hubot removed the Bug issue type', { event: 'issueTypeRemoved', issueType: 'Bug' }],
    ['hubot changed the issue type from Bug to Feature', { event: 'issueTypeChanged', issueType: 'Feature', previousIssueType: 'Bug' }],
    ['hubot set Priority to High', { event: 'issueFieldAdded', field: 'Priority', value: 'High' }],
    ['hubot changed Priority from Low to High', { event: 'issueFieldChanged', field: 'Priority', previousValue: 'Low', value: 'High' }],
    ['hubot changed Estimate from none to 5', { event: 'issueFieldChanged', field: 'Estimate', previousValue: null, value: '5' }],
    ['hubot removed High from Priority', { event: 'issueFieldRemoved', field: 'Priority', value: 'High' }],
    ['hubot cleared Priority', { event: 'issueFieldRemoved', field: 'Priority', value: null }],
    ['hubot added the bug label', { event: 'labeled', label: { name: 'bug', color: 'd73a4a' } }],
    ['hubot removed the bug label', { event: 'unlabeled', label: { name: 'bug', color: 'd73a4a' } }],
    ['hubot added this to the v2 milestone', { event: 'milestoned', title: 'v2' }],
    ['hubot removed this from the v2 milestone', { event: 'demilestoned', title: 'v2' }],
    ['hubot changed the title', { event: 'renamedTitle', previousTitle: 'Old', currentTitle: 'New' }],
    ['hubot changed the base branch from main to next', { event: 'baseRefChanged', previousRef: 'main', currentRef: 'next' }],
    ['hubot unassigned octocat', { event: 'unassigned', subject: 'octocat' }],
    ['hubot removed the request for review from acme/mobile', { event: 'reviewRequestRemoved', subject: 'acme/mobile' }],
    ["hubot dismissed octocat's review: Stale", { event: 'reviewDismissed', reviewAuthor: 'octocat', reviewUrl: null, staleCommit: null, message: 'Stale' }],
    ['hubot dismissed a review', { event: 'reviewDismissed', reviewAuthor: null, reviewUrl: null, staleCommit: null, message: null }],
  ])('should render an event on one line as "%s"', (text, kind) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event(kind)] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true)).toBeInTheDocument();
  });

  it.each([
    { kind: 'pullRequest', source: linkedIssue, willCloseTarget: false, text: 'hubot mentioned this pull request' },
    { kind: 'issue', source: linkedPullRequest, willCloseTarget: false, text: 'hubot mentioned this issue' },
    { kind: 'issue', source: linkedPullRequest, willCloseTarget: true, text: 'hubot mentioned this issue in a pull request that will close it' },
  ] as const)('should name the kind of the open conversation in "$text"', ({ kind, source, willCloseTarget, text }) => {
    render(<ConversationTimeline conversation={makeConversation({ kind, items: [event({ event: 'crossReferenced', source, sourceState: null, sourceCloseReason: null, willCloseTarget })] })} />);

    // A time follows the words, so the words after the kind can't go unnoticed.
    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(`${text} `) === true)).toBeInTheDocument();
  });

  it('should link a stale review and the commit that made it stale', () => {
    const reviewUrl = 'https://github.com/acme/frontend/pull/1#pullrequestreview-5';
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: 'reviewDismissed', reviewAuthor: 'octocat', reviewUrl, staleCommit: linkedCommit, message: null })] })} />);

    expect(screen.getByRole('link', { name: 'stale review' })).toHaveAttribute('href', reviewUrl);
    expect(screen.getByRole('link', { name: '1a2b3c4' })).toHaveAttribute('href', linkedCommit.url);
    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith("hubot dismissed octocat's stale review via 1a2b3c4") === true)).toBeInTheDocument();
  });

  it.each([
    ['a permanent block', { event: 'userBlocked', user: 'octocat', duration: 'permanent' }, 'hubot blocked octocat'],
    ['a deleted comment with no known author', { event: 'commentDeleted', author: null }, 'hubot deleted a comment'],
  ] as const)('should not add words after %s', (_name, kind, text) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event(kind)] })} />);

    const line = screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true);
    expect(line.textContent?.slice(text.length).trim()).not.toMatch(/^(for|from)\b/);
  });

  it.each(['commentPinned', 'commentUnpinned'] as const)('should link %s to the comment', (kind) => {
    const commentUrl = 'https://github.com/acme/frontend/issues/1#issuecomment-5';
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: kind, commentUrl })] })} />);

    expect(screen.getByRole('link', { name: 'a comment' })).toHaveAttribute('href', commentUrl);
  });

  it('should not name the merge method when auto-merge uses a plain merge commit', () => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: 'autoMergeEnabled', method: 'merge' })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith('hubot enabled auto-merge') === true).textContent).not.toContain('(');
  });

  it.each([
    { name: 'a merged pull request', kind: 'pullRequest', event: 'merged', closeReason: null, text: 'hubot merged this' },
    { name: 'a pull request closed without merging', kind: 'pullRequest', event: 'closed', closeReason: null, text: 'hubot closed this' },
    { name: 'an issue closed as completed', kind: 'issue', event: 'closed', closeReason: 'completed', text: 'hubot closed this as completed' },
    { name: 'an issue closed as not planned', kind: 'issue', event: 'closed', closeReason: 'not-planned', text: 'hubot closed this as not planned' },
    { name: 'an issue closed as a duplicate', kind: 'issue', event: 'closed', closeReason: 'duplicate', text: 'hubot closed this as a duplicate' },
    { name: 'an issue closed with no reason', kind: 'issue', event: 'closed', closeReason: null, text: 'hubot closed this' },
    { name: 'a reopened issue', kind: 'issue', event: 'reopened', closeReason: null, text: 'hubot reopened this' },
  ] as const)('should describe $name as "$text"', ({ kind, event: eventKind, closeReason, text }) => {
    render(<ConversationTimeline conversation={makeConversation({ kind, items: [event(eventKind === 'closed' ? { ...closed, closeReason } : eventKind === 'merged' ? merged : { event: eventKind })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true)).toBeInTheDocument();
  });

  it('should tag the comments of whoever opened the thread as Author, but not the opening post', () => {
    const other = { ...author, login: 'hubot' };
    const items = [entry({ id: 'post', type: 'post', author }), entry({ id: 'theirs', author: other }), entry({ id: 'reply', author })];
    render(<ConversationTimeline conversation={makeConversation({ items })} />);
    expect(screen.getAllByText('Author')).toHaveLength(1);
  });

  it('should render review comments and their file path under the review', () => {
    const child = entry({ id: 'rc1', bodyHtml: '<p>Rename this</p>', path: 'src/app.ts' });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', id: 'r1', bodyHtml: '', reviewState: 'COMMENTED', children: [child] })] })} />);

    const comments = within(screen.getByRole('list', { name: 'Review comments' }));
    expect(comments.getByText('src/app.ts')).toBeInTheDocument();
    expect(comments.getByText('Rename this')).toBeInTheDocument();
  });

  it('should show a review comment diff as text, preserving changed lines and whitespace', () => {
    const hunk = '@@ -1,2 +1,2 @@\n-  old <img src=x>\n+  new <script>alert(1)</script>\n unchanged';
    const child = entry({ bodyHtml: '<p>Rename this</p>', path: 'src/app.ts', diffHunk: hunk });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', children: [child] })] })} />);

    const diff = within(screen.getByRole('list', { name: 'Review comments' })).getByRole('region', { name: 'Diff' });
    const code = diff.cloneNode(true) as HTMLElement;
    // The gutter is the only part that may differ from the hunk text, and Testing Library has no query for it.
    // eslint-disable-next-line testing-library/no-node-access
    code.querySelectorAll('[data-diff-gutter]').forEach((gutter) => gutter.remove());
    expect(code.textContent).toBe(`${hunk}\n`);
    expect(within(diff).queryByRole('img')).not.toBeInTheDocument();
  });

  it('should announce review diff line numbers as line labels', () => {
    const hunk = '@@ -8,3 +8,3 @@\n keep\n-old\n+new';
    const child = entry({ bodyHtml: '<p>Rename this</p>', path: 'src/app.ts', diffHunk: hunk });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', children: [child] })] })} />);

    const diff = within(screen.getByRole('list', { name: 'Review comments' })).getByRole('region', { name: 'Diff' });
    expect(within(diff).getByText('Line 8,')).toBeInTheDocument();
    expect(within(diff).getByText('Removed line 9,')).toBeInTheDocument();
    expect(within(diff).getByText('Added line 9,')).toBeInTheDocument();
  });

  it('should show a review comment and its replies in one thread box, outside the review comment box', () => {
    const reply = entry({ id: 'reply', author: { login: 'hubot', avatarUrl: 'https://avatars.githubusercontent.com/u/2', isBot: false, association: null }, bodyHtml: '<p>Fixed</p>' });
    const starter = entry({ id: 'rc1', bodyHtml: '<p>Rename this</p>', path: 'src/app.ts', diffHunk: '@@ -1 +1 @@\n-a\n+b', children: [reply] });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ type: 'review', id: 'r1', bodyHtml: '<p>Review summary</p>', reviewState: 'COMMENTED', children: [starter] })] })} />);

    const thread = within(screen.getByRole('list', { name: 'Thread' }));
    expect(thread.getByText('Rename this')).toBeInTheDocument();
    expect(thread.getByText('Fixed')).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'Diff' })).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: 'Review comments' })).queryByText('Review summary')).not.toBeInTheDocument();
    expect(screen.getByText('Review summary')).toBeInTheDocument();
  });

  it('should render discussion replies under their comment', () => {
    const reply = entry({ id: 'reply', bodyHtml: '<p>A reply</p>' });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ bodyHtml: '<p>Parent</p>', children: [reply] })] })} />);

    const replies = within(screen.getByRole('list', { name: 'Replies' }));
    expect(replies.getByText('A reply')).toBeInTheDocument();
    expect(replies.queryByText('Parent')).not.toBeInTheDocument();
  });

  describe("with an attention item's events", () => {
    const items = [
      entry({ id: 'post', bodyHtml: '<p>Opening</p>' }),
      entry({ id: 'a', bodyHtml: '<p>Middle one</p>' }),
      entry({ id: 'b', bodyHtml: '<p>Middle two</p>' }),
      entry({ id: 'm', bodyHtml: '<p>The mention</p>', createdAt: '2026-06-03T12:00:00Z' }),
    ];
    const events = [{ id: 'm', createdAt: '2026-06-03T12:00:00Z' }];

    it('should expand one hidden run in place on Load more and move focus to its first item', async () => {
      const user = userEvent.setup();
      const review = entry({ type: 'review', id: 'r', bodyHtml: '', reviewState: 'COMMENTED', children: [entry({ id: 'rc1', bodyHtml: '<p>Nested one</p>' }), entry({ id: 'rc2', bodyHtml: '<p>Nested two</p>' })] });
      render(<CollapsedTimeline conversation={makeConversation({ items: [...items, review] })} events={[...events, { id: 'rc2', createdAt: '2026-06-01T12:00:00Z' }]} />);

      expect(screen.getByText('The mention')).toBeInTheDocument();
      expect(screen.getByText('Nested two')).toBeInTheDocument();
      expect(screen.queryByText('Nested one')).not.toBeInTheDocument();
      expect(screen.getByText('3 hidden items')).toBeInTheDocument();

      await user.click(screen.getAllByRole('button', { name: 'Load more' })[0]);

      expect(screen.getByText('Opening')).toBeInTheDocument();
      expect(screen.getByText('Middle two')).toBeInTheDocument();
      expect(screen.queryByText('3 hidden items')).not.toBeInTheDocument();
      expect(screen.queryByText('Nested one')).not.toBeInTheDocument();
      // Focus lands on the revealed timeline item, which has no role to query by.
      // eslint-disable-next-line testing-library/no-node-access
      expect(document.activeElement).toContainElement(screen.getByText('Opening'));
    });

    it('should show an event missing from the conversation as an unavailable line among the others', () => {
      render(<CollapsedTimeline conversation={makeConversation({ items })} events={[...events, { id: 'gone', createdAt: '2026-06-04T12:00:00Z' }]} />);

      expect(screen.getByText('The mention')).toBeInTheDocument();
      expect(screen.getByText('This activity is no longer available.')).toBeInTheDocument();
    });
  });

  describe('new activity divider', () => {
    const since = '2026-06-01T18:00:00Z';
    const before = '2026-06-01T12:00:00Z';
    const after = '2026-06-02T12:00:00Z';
    const divider = () => screen.queryAllByRole('separator', { name: 'New since you last read' });

    function precedes(first: HTMLElement, second: HTMLElement): boolean {
      return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    }

    it.each([
      { name: 'comment', items: [entry({ id: 'old', createdAt: before, bodyHtml: '<p>Seen</p>' }), entry({ id: 'fresh', createdAt: after, bodyHtml: '<p>Unseen</p>' }), entry({ id: 'later', createdAt: '2026-06-03T12:00:00Z' })] },
      { name: 'reply under an older comment', items: [entry({ id: 'old', createdAt: before, bodyHtml: '<p>Seen</p>', children: [entry({ id: 'fresh', createdAt: after, bodyHtml: '<p>Unseen</p>' })] })] },
    ])('should show one divider right before the first new $name', ({ items }) => {
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: since, headOid: null }} />);

      expect(divider()).toHaveLength(1);
      expect(precedes(screen.getByText('Seen'), divider()[0])).toBe(true);
      expect(precedes(divider()[0], screen.getByText('Unseen'))).toBe(true);
    });

    it.each([
      { name: 'event', item: event(merged, { createdAt: after }) },
      { name: 'commit', item: commit({ createdAt: after }) },
    ])('should show the divider before a new $name', ({ item }) => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ createdAt: before }), item] })} newSince={{ time: since, headOid: null }} />);

      expect(divider()).toHaveLength(1);
    });

    it.each([
      { name: 'there is no read time', items: [entry({ createdAt: before }), entry({ id: 'c2', createdAt: after })], newSince: null },
      { name: 'nothing is newer than the read time', items: [entry({ createdAt: before }), event(merged, { createdAt: before })], newSince: { time: since, headOid: null } },
      { name: 'the first item is already new', items: [entry({ createdAt: after }), entry({ id: 'c2', createdAt: after })], newSince: { time: since, headOid: null } },
    ])('should show no divider when $name', ({ items, newSince }) => {
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={newSince} />);

      expect(divider()).toHaveLength(0);
    });

    describe("with the reader's own activity", () => {
      const me = { ...author, login: 'reader' };

      beforeEach(() => {
        useSessionStore.setState({
          session: { status: 'signedIn', account: { id: 1, login: 'reader', avatarUrl: author.avatarUrl }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true },
        });
        return () => useSessionStore.setState({ session: null });
      });

      it.each([
        { name: 'comment', own: entry({ id: 'own', author: me, createdAt: after }) },
        { name: 'merge', own: event(merged, { id: 'own', actor: 'reader', createdAt: after }) },
        { name: 'commit', own: commit({ id: 'own', author: me, createdAt: after }) },
      ])('should show no divider when the only later item is a $name by the reader', ({ own }) => {
        render(<ConversationTimeline conversation={makeConversation({ items: [entry({ createdAt: before }), own] })} newSince={{ time: since, headOid: null }} />);

        expect(divider()).toHaveLength(0);
      });

      it("should put the divider before someone else's reply to the reader's comment", () => {
        const reply = entry({ id: 'reply', createdAt: after, bodyHtml: '<p>Unseen reply</p>' });
        const own = entry({ id: 'own', author: me, createdAt: after, bodyHtml: '<p>My comment</p>', children: [reply] });
        render(<ConversationTimeline conversation={makeConversation({ items: [entry({ createdAt: before }), own] })} newSince={{ time: since, headOid: null }} />);

        expect(divider()).toHaveLength(1);
        expect(precedes(screen.getByText('My comment'), divider()[0])).toBe(true);
        expect(precedes(divider()[0], screen.getByText('Unseen reply'))).toBe(true);
      });
    });

    describe('with commits made before the read and pushed after it', () => {
      const seen = commit({ id: 'k1', abbreviatedOid: 'aaaaaaa', headline: 'Seen commit', createdAt: before });
      const late = commit({ id: 'k2', abbreviatedOid: 'bbbbbbb', headline: 'Late commit', createdAt: before });

      it('should put the divider right after the last commit the reader had seen', () => {
        const items = [entry({ createdAt: before }), seen, late, commit({ id: 'k3', abbreviatedOid: 'ccccccc', headline: 'New commit', createdAt: after })];
        render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: since, headOid: 'a'.repeat(40) }} />);

        expect(divider()).toHaveLength(1);
        expect(precedes(screen.getByText('Seen commit'), divider()[0])).toBe(true);
        expect(precedes(divider()[0], screen.getByText('Late commit'))).toBe(true);
      });

      it('should go by dates alone when a force push removed the seen commit', () => {
        const items = [entry({ createdAt: before }), late, entry({ id: 'c2', createdAt: after, bodyHtml: '<p>Unseen</p>' })];
        render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: since, headOid: 'a'.repeat(40) }} />);

        expect(divider()).toHaveLength(1);
        expect(precedes(screen.getByText('Late commit'), divider()[0])).toBe(true);
        expect(precedes(divider()[0], screen.getByText('Unseen'))).toBe(true);
      });
    });

    it('should put the divider above the heading when the first new commit starts a run', () => {
      const items = [entry({ createdAt: before }), commit({ id: 'k1', createdAt: after }), commit({ id: 'k2', createdAt: after })];
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: since, headOid: null }} />);

      expect(divider()).toHaveLength(1);
      expect(precedes(screen.getByText('Hello there'), divider()[0])).toBe(true);
      expect(precedes(divider()[0], screen.getByText('added 2 commits'))).toBe(true);
    });

    it('should split a run at the first new commit and put the divider between the two headings', () => {
      const items = [commit({ id: 'k1', createdAt: before }), commit({ id: 'k2', createdAt: before }), commit({ id: 'k3', createdAt: after }), commit({ id: 'k4', createdAt: after })];
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: since, headOid: null }} />);

      const headings = screen.getAllByText('added 2 commits');
      expect(headings).toHaveLength(2);
      expect(divider()).toHaveLength(1);
      expect(precedes(headings[0], divider()[0])).toBe(true);
      expect(precedes(divider()[0], headings[1])).toBe(true);
    });
  });

  it('should keep every item shown when comments arrive on an open thread', () => {
    const thread = (count: number) => makeConversation({ items: Array.from({ length: count }, (_, index) => entry({ id: `c${index}`, bodyHtml: `<p>Comment ${index}</p>` })) });
    const { rerender } = render(<ConversationTimeline conversation={thread(30)} />);

    rerender(<ConversationTimeline conversation={thread(32)} />);

    expect(screen.getByText('Comment 15')).toBeInTheDocument();
    expect(screen.getByText('Comment 16')).toBeInTheDocument();
    expect(screen.queryByText(/hidden item/)).not.toBeInTheDocument();
  });

  describe('commit runs', () => {
    it('should head a run of commits by one author with the author and the count', () => {
      const items = [commit({ id: 'k1' }), commit({ id: 'k2' }), commit({ id: 'k3' })];
      render(<ConversationTimeline conversation={makeConversation({ items })} />);

      expect(screen.getByText('added 3 commits')).toBeInTheDocument();
      expect(screen.getByText('octocat', { selector: 'span' })).toBeInTheDocument();
    });

    it('should give a single commit no heading', () => {
      render(<ConversationTimeline conversation={makeConversation({ items: [commit()] })} />);

      expect(screen.queryByText(/added \d+ commits?/)).not.toBeInTheDocument();
    });

    it('should join the commits Load more reveals to the shown commits next to them and focus the first revealed one', async () => {
      const user = userEvent.setup();
      const items = [commit({ id: 'k1', headline: 'First' }), commit({ id: 'k2', headline: 'Second' }), commit({ id: 'k3', headline: 'Third' }), commit({ id: 'k4', headline: 'Fourth' }), commit({ id: 'k5', headline: 'Fifth' })];
      const events = [
        { id: 'k1', createdAt: '2026-06-01T13:00:00Z' },
        { id: 'k2', createdAt: '2026-06-01T13:00:00Z' },
        { id: 'k5', createdAt: '2026-06-01T13:00:00Z' },
      ];
      render(<CollapsedTimeline conversation={makeConversation({ items })} events={events} />);

      expect(screen.getByText('added 2 commits')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Load more' }));

      expect(screen.getByText('added 5 commits')).toBeInTheDocument();
      expect(screen.queryByText('added 2 commits')).not.toBeInTheDocument();
      // Focus lands on the revealed timeline item, which has no role to query by.
      // eslint-disable-next-line testing-library/no-node-access
      const focused = document.activeElement;
      expect(focused).toHaveAttribute('data-item-id', 'k3');
      expect(focused).toContainElement(screen.getByText('Third'));
    });
  });

  it('should word several force pushes in a row as one line with the count and the last commits', () => {
    const push = (id: string, beforeOid: string, afterOid: string) => event({ event: 'headRefForcePushed', refName: 'fix-it', beforeOid, afterOid }, { id });
    render(<ConversationTimeline conversation={makeConversation({ items: [push('f1', 'aaaaaaa', 'bbbbbbb'), push('f2', 'bbbbbbb', 'ccccccc')] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith('hubot force-pushed the fix-it branch 2 times, most recently from bbbbbbb to ccccccc') === true)).toBeInTheDocument();
  });

  describe('label lines', () => {
    const labeled = (label: string, id: string, overrides: Partial<Pick<ConversationEvent, 'actor' | 'createdAt'>> = {}) => event({ event: 'labeled', label: { name: label, color: 'd73a4a' } }, { id, ...overrides });
    const unlabeled = (label: string, id: string, overrides: Partial<Pick<ConversationEvent, 'actor' | 'createdAt'>> = {}) => event({ event: 'unlabeled', label: { name: label, color: 'd73a4a' } }, { id, ...overrides });
    const lineStarting = (start: string) => screen.getByText((_content, element) => element?.tagName === 'SPAN' && (element.textContent ?? '').startsWith(start));

    it.each([
      { name: 'two added labels', items: [labeled('bug', 'l1'), labeled('docs', 'l2')], line: 'hubot added bug docs labels' },
      { name: 'three added labels', items: [labeled('bug', 'l1'), labeled('docs', 'l2'), labeled('lint', 'l3')], line: 'hubot added bug docs lint labels' },
      { name: 'removed labels', items: [unlabeled('bug', 'l1'), unlabeled('docs', 'l2')], line: 'hubot removed bug docs labels' },
      { name: 'added and removed labels', items: [unlabeled('stale', 'l1'), labeled('bug', 'l2'), labeled('docs', 'l3')], line: 'hubot added bug docs and removed stale labels' },
    ])('should merge $name by one actor into one line', ({ items, line }) => {
      render(<ConversationTimeline conversation={makeConversation({ items })} />);

      expect(lineStarting(line)).toBeInTheDocument();
      expect(screen.queryByText(/the .* label/)).not.toBeInTheDocument();
    });

    it('should show the divider before a merged line that starts at the first new label change', () => {
      const items = [labeled('bug', 'l1', { createdAt: '2026-06-02T12:00:00Z' }), labeled('docs', 'l2', { createdAt: '2026-06-02T12:00:05Z' }), labeled('lint', 'l3', { createdAt: '2026-06-02T12:00:06Z' })];
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={{ time: '2026-06-02T12:00:03Z', headOid: null }} />);

      const dividers = screen.getAllByRole('separator', { name: 'New since you last read' });
      expect(dividers).toHaveLength(1);
      expect(dividers[0].compareDocumentPosition(lineStarting('hubot added docs lint labels')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(lineStarting('hubot added the bug label').compareDocumentPosition(dividers[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('should keep the label changes Load more reveals out of the line above them and focus the first revealed one', async () => {
      const user = userEvent.setup();
      const items = [labeled('bug', 'l1'), labeled('docs', 'l2'), labeled('lint', 'l3'), labeled('perf', 'l4')];
      const events = [
        { id: 'l1', createdAt: '2026-06-02T12:00:00Z' },
        { id: 'l4', createdAt: '2026-06-02T12:00:00Z' },
      ];
      render(<CollapsedTimeline conversation={makeConversation({ items })} events={events} />);

      expect(screen.getByText('2 hidden items')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Load more' }));

      expect(lineStarting('hubot added the bug label')).toBeInTheDocument();
      expect(lineStarting('hubot added docs lint perf labels')).toBeInTheDocument();
      // eslint-disable-next-line testing-library/no-node-access
      const focused = document.activeElement;
      expect(focused).toHaveAttribute('data-item-id', 'l2');
      expect(focused).toContainElement(lineStarting('hubot added docs lint perf labels'));
    });
  });

  it('should open a clicked link in the browser without navigating', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ bodyHtml: '<p><a href="https://example.com/x"><code>inner</code></a></p>' })] })} />);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    screen.getByText('inner').dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(openLink).toHaveBeenCalledWith({ url: 'https://example.com/x' }));
  });

  it('should ignore a click that is not on a link', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry()] })} />);

    await userEvent.click(screen.getByText('Hello there'));

    expect(openLink).not.toHaveBeenCalled();
  });

  it('should render user and team mentions as plain text', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(
      <ConversationTimeline
        conversation={makeConversation({
          items: [
            entry({
              bodyHtml: '<p><a class="user-mention" href="https://github.com/alice">@alice</a> <a class="user-mention" href="https://github.com/orgs/acme/teams/web">@acme/web</a></p>',
            }),
          ],
        })}
      />
    );

    expect(screen.queryByRole('link', { name: '@alice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '@acme/web' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByText('@alice'));
    await userEvent.click(screen.getByText('@acme/web'));

    expect(openLink).not.toHaveBeenCalled();
  });

  it('should show More on GitHub only for truncated entries and open the conversation URL', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ id: 'a' }), entry({ id: 'b', truncated: true })] })} />);

    expect(screen.getAllByText('More on GitHub')).toHaveLength(1);
    await userEvent.click(screen.getByText('More on GitHub'));

    await vi.waitFor(() => expect(openLink).toHaveBeenCalledWith({ url: 'https://github.com/acme/frontend/pull/42' }));
  });

  it.each([
    { by: 'octocat', text: 'edited' },
    { by: null, text: 'edited' },
    { by: 'hubot', text: 'edited by hubot' },
  ])('should say "$text" on a comment last edited by $by', ({ by, text }) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ edited: { commentId: 'c1', at: '2026-06-01T13:00:00Z', by } })] })} />);

    expect(screen.getByRole('button', { name: text })).toBeInTheDocument();
  });

  describe('minimized entries', () => {
    it('should show the minimized line instead of the body, and show the body when asked', async () => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ bodyHtml: '<p>Spammy words</p>', minimized: { reason: 'off-topic' } })] })} />);

      expect(screen.getByText('This comment was marked as off-topic.')).toBeInTheDocument();
      expect(screen.queryByText('Spammy words')).not.toBeInTheDocument();
      expect(screen.queryByText('octocat')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Show comment' }));

      expect(screen.getByText('Spammy words')).toBeInTheDocument();
      expect(screen.getByText('octocat')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show comment' })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Hide comment' }));

      expect(screen.queryByText('Spammy words')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show comment' })).toBeInTheDocument();
    });

    it('should use the generic line when GitHub gives no reason', () => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ minimized: { reason: null } })] })} />);

      expect(screen.getByText('This comment has been minimized.')).toBeInTheDocument();
    });

    it.each([
      ['abuse', 'This comment was marked as abuse.'],
      ['off-topic', 'This comment was marked as off-topic.'],
      ['outdated', 'This comment was marked as outdated.'],
      ['resolved', 'This comment was marked as resolved.'],
      ['duplicate', 'This comment was marked as duplicate.'],
      ['spam', 'This comment was marked as spam.'],
      ['low-quality', 'This comment was marked as low quality.'],
      ['not-yet-invented', 'This comment was marked as not yet invented.'],
    ])('should word the reason %s as "%s"', (reason, line) => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ minimized: { reason } })] })} />);

      expect(screen.getByText(line)).toBeInTheDocument();
    });

    it('should leave a comment that is not minimized alone', () => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ bodyHtml: '<p>Plain</p>' })] })} />);

      expect(screen.getByText('Plain')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /comment/ })).not.toBeInTheDocument();
    });

    it('should collapse a minimized review while its review comment follows its own flag', async () => {
      const child = entry({ id: 'rc1', bodyHtml: '<p>Inline note</p>', path: 'src/a.ts' });
      const review = entry({ type: 'review', id: 'r1', bodyHtml: '<p>Review summary</p>', reviewState: 'COMMENTED', minimized: { reason: 'spam' }, children: [child] });
      render(<ConversationTimeline conversation={makeConversation({ items: [review] })} />);

      expect(screen.getByText('This comment was marked as spam.')).toBeInTheDocument();
      expect(screen.queryByText('Review summary')).not.toBeInTheDocument();
      expect(screen.getByText('Inline note')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Show comment' })).toHaveLength(1);

      await userEvent.click(screen.getByRole('button', { name: 'Show comment' }));

      expect(screen.getByText('Review summary')).toBeInTheDocument();
    });

    it('should collapse a minimized review comment without collapsing its review', () => {
      const child = entry({ id: 'rc1', bodyHtml: '<p>Inline note</p>', path: 'src/a.ts', minimized: { reason: 'resolved' } });
      const review = entry({ type: 'review', id: 'r1', bodyHtml: '<p>Review summary</p>', reviewState: 'COMMENTED', children: [child] });
      render(<ConversationTimeline conversation={makeConversation({ items: [review] })} />);

      expect(screen.getByText('Review summary')).toBeInTheDocument();
      expect(screen.getByText('This comment was marked as resolved.')).toBeInTheDocument();
      expect(screen.queryByText('Inline note')).not.toBeInTheDocument();
    });
  });
});
