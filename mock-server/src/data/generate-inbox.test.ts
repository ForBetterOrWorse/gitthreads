import { MOCK_CASE_CI_BRANCH, MOCK_CASES_REPO, generateInbox, nextNumberIn, pullRequestsOf, subjectTypes, type GenerateInboxOptions, type MockPullRequestConversation, type MockInbox, type MockThread, showsCheckStatus } from './generate-inbox';
import { authorAssociationOf } from './repo-roles';

const classifyReasons = ['assign', 'review_requested', 'author', 'mention', 'team_mention', 'approval_requested', 'security_alert'];

function pullRequests(threads: MockThread[]): MockPullRequestConversation[] {
  return threads.flatMap(({ conversation }) => (conversation.kind === 'pullRequest' ? [conversation] : []));
}

/** The inbox of a fixed test user, so each test names only what it varies. */
function inboxFor(options: Partial<GenerateInboxOptions> = {}) {
  return generateInbox({ login: 'mainuser', userId: 1001, ...options });
}

describe('generateInbox', () => {
  it('should return deep-equal output for the same seed', () => {
    expect(inboxFor({ seed: 42, threadCount: 60 })).toEqual(inboxFor({ seed: 42, threadCount: 60 }));
  });

  it('should give the main user every author tag and check status a row can show', () => {
    const tags = new Set<string>();
    const statuses = new Set<string>();
    let openWithoutStatus = 0;
    for (const { notification, conversation } of inboxFor({ seed: 1, threadCount: 200, mockCases: true }).threads) {
      const repo = notification.repository.full_name;
      if (repo === MOCK_CASES_REPO || (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest' && conversation.kind !== 'discussion')) {
        continue;
      }
      tags.add(authorAssociationOf(repo, conversation.author));
      if (conversation.kind !== 'pullRequest' || conversation.state !== 'OPEN') {
        continue;
      }
      if (showsCheckStatus(conversation, repo, 'mainuser')) {
        statuses.add(conversation.checks?.state ?? 'no checks');
      } else {
        openWithoutStatus += 1;
      }
    }

    expect([...tags]).toEqual(expect.arrayContaining(['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']));
    expect([...statuses]).toEqual(expect.arrayContaining(['SUCCESS', 'FAILURE', 'PENDING', 'no checks']));
    expect(openWithoutStatus).toBeGreaterThan(0);
  });

  it('should give some unread threads a read time older than their newest activity', () => {
    const partlyRead = inboxFor({ seed: 1 }).threads.filter(({ notification }) => notification.unread && notification.last_read_at !== null);

    expect(partlyRead.length).toBeGreaterThan(0);
    for (const { notification } of partlyRead) {
      expect(Date.parse(notification.last_read_at as string)).toBeLessThan(Date.parse(notification.updated_at));
    }
  });

  describe('mock cases', () => {
    const THREAD_COUNT = 200;
    const withCases = inboxFor({ seed: 1, threadCount: THREAD_COUNT, mockCases: true });
    const errorThreads = withCases.threads.filter((thread) => thread.failure !== undefined || thread.branchChange !== undefined);

    it('should leave every generated thread, repository, and workflow run as the inbox without them', () => {
      const without = inboxFor({ seed: 1, threadCount: THREAD_COUNT });

      expect(withCases.threads.slice(0, without.threads.length)).toEqual(without.threads);
      expect(withCases.repos.slice(0, -1)).toEqual(without.repos);
      expect(withCases.workflowRuns).toEqual(without.workflowRuns);
      expect(withCases.workflowJobs).toEqual(without.workflowJobs);
    });

    it('should put every case in one public repository, read and below the newest generated threads', () => {
      const generatedTimes = withCases.threads.slice(0, THREAD_COUNT).map(({ notification }) => Date.parse(notification.updated_at));

      expect(errorThreads).toHaveLength(35);
      expect(new Set(withCases.threads.map(({ notification }) => notification.id)).size).toBe(withCases.threads.length);
      for (const { notification } of errorThreads) {
        expect(notification.repository).toMatchObject({ full_name: MOCK_CASES_REPO, private: false });
        expect(notification.unread).toBe(false);
        expect(generatedTimes.filter((time) => time > Date.parse(notification.updated_at)).length).toBeGreaterThanOrEqual(10);
      }
    });

    it('should give the CI run case a title in GitHub CI format that names its branch, so the app asks for its runs', () => {
      const ci = errorThreads.find(({ notification }) => notification.subject.type === 'CheckSuite');

      const parsed = /^(.+) workflow run(?:, Attempt #\d+)? (?:succeeded|failed at startup|failed|cancelled|skipped) for (\S+) branch$/.exec(ci?.notification.subject.title ?? '');

      expect(parsed?.[1]).toBe('Conversation: CI run not found');
      expect(parsed?.[2]).toBe(MOCK_CASE_CI_BRANCH);
    });

    it('should hold enough deletable merged pull requests by the user to watch a bulk run', () => {
      const deletable = withCases.threads.filter(({ notification }) => /^Delete branch: merged pull request \d+$/.test(notification.subject.title));

      expect(deletable.length).toBeGreaterThanOrEqual(8);
      for (const { conversation, notification } of deletable) {
        expect(conversation.kind === 'pullRequest' && conversation.merged && conversation.headRef !== null).toBe(true);
        expect(notification.reason).toBe('author');
      }
    });

    it('should make each Delete branch case a merged pull request by the user with a deletable head branch', () => {
      const deleteCases = errorThreads.filter(({ notification }) => notification.subject.title.startsWith('Delete branch:'));

      expect(deleteCases).toHaveLength(14);
      for (const { conversation, notification } of deleteCases) {
        if (conversation.kind !== 'pullRequest') {
          throw new Error(`${notification.subject.title} is not a pull request`);
        }
        expect(conversation.merged).toBe(true);
        expect(conversation.author.login).toBe('mainuser');
        expect(conversation.headRef?.target.oid).toBe(conversation.headRefOid);
        expect(conversation.headRef?.name).not.toBe(conversation.headRepository.defaultBranchRef.name);
      }
    });
  });

  it('should use only generated avatars, never a real account photo', () => {
    const avatarUrls = [...JSON.stringify(inboxFor({ seed: 1 })).matchAll(/"avatar_?[uU]rl":"([^"]*)"/g)].map(([, url]) => url);

    expect(avatarUrls.length).toBeGreaterThan(0);
    for (const url of avatarUrls) {
      expect(url).toMatch(/^data:image\/svg\+xml,/);
    }
  });

  it('should return the requested number of threads', () => {
    // The 1000 generated threads, plus the 5 bot threads, the CI-only notification, and the manual run appended to a non-empty inbox.
    expect(inboxFor({ threadCount: 1000 }).threads).toHaveLength(1007);
  });

  it('should give every thread a unique id used by exactly one notification', () => {
    const ids = inboxFor({ threadCount: 1000 }).threads.map(({ notification }) => notification.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('should list threads by most recent update first', () => {
    const updates = inboxFor().threads.map(({ notification }) => notification.updated_at);
    expect(updates).toEqual([...updates].sort().reverse());
  });

  it('should include every subject type at the default size', () => {
    const types = new Set(inboxFor().threads.map(({ notification }) => notification.subject.type));
    expect([...types].sort()).toEqual([...subjectTypes].sort());
  });

  it('should include a commented review in the seeded pull request mock data', () => {
    const inbox = inboxFor({ seed: 1, threadCount: 40 });
    const hasCommentedReview = pullRequests(inbox.threads).some((pullRequest) => pullRequest.timeline.some((item) => item.type === 'review' && item.state === 'COMMENTED'));

    expect(hasCommentedReview).toBe(true);
  });

  it.each([
    ['mainuser', { login: 'mainuser', userId: 1001, seed: 1 }],
    ['otheruser', { login: 'otheruser', userId: 1002, seed: 1001 }],
  ])('should give most pull requests a review, with every review state common, for %s', (_name, options) => {
    const reviewStates = pullRequests(inboxFor(options).threads).map(({ timeline }) => timeline.flatMap((item) => (item.type === 'review' ? [item.state] : [])));
    const shareWith = (matches: (states: string[]) => boolean) => reviewStates.filter(matches).length / reviewStates.length;

    expect(shareWith((states) => states.length > 0)).toBeGreaterThanOrEqual(0.7);
    for (const state of ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']) {
      expect(shareWith((states) => states.includes(state))).toBeGreaterThan(0.15);
    }
  });

  it.each(classifyReasons)('should include the %s reason at the default size', (reason) => {
    const reasons = inboxFor().threads.map(({ notification }) => notification.reason);
    expect(reasons).toContain(reason);
  });

  it('should cover every subject type and reason with a small thread count of 40', () => {
    const { threads } = inboxFor({ threadCount: 40 });
    expect(new Set(threads.map(({ notification }) => notification.subject.type)).size).toBe(subjectTypes.length);
    const reasons = threads.map(({ notification }) => notification.reason);
    classifyReasons.forEach((reason) => {
      expect(reasons).toContain(reason);
    });
  });

  it('should leave the subject url null for discussions and set it for linkable types', () => {
    const { threads } = inboxFor();
    const discussions = threads.filter(({ notification }) => notification.subject.type === 'Discussion');
    expect(discussions.length).toBeGreaterThan(0);
    discussions.forEach(({ notification }) => {
      expect(notification.subject.url).toBeNull();
    });
    threads
      .filter(({ notification }) => ['Issue', 'PullRequest', 'Commit', 'Release'].includes(notification.subject.type))
      .forEach(({ notification }) => {
        expect(notification.subject.url).toMatch(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/(issues|pulls|commits|releases)\/\w+$/);
      });
  });

  it('should include merged pull requests with and without a live head branch', () => {
    const merged = pullRequests(inboxFor().threads).filter((pr) => pr.merged);
    const deleted = merged.filter((pr) => pr.headRef === null);
    const live = merged.filter((pr) => pr.headRef !== null);
    expect(deleted.length).toBeGreaterThan(0);
    expect(live.length).toBeGreaterThan(0);
    deleted.forEach((pr) => {
      expect(pr.headRefName).toBeTruthy();
      expect(pr.headRefOid).toMatch(/^[0-9a-f]{40}$/);
    });
  });

  it("should keep the head branch on the signed-in user's merged pull requests except one seeded case", () => {
    const authored = inboxFor().threads.filter(({ notification }) => notification.reason === 'author');
    const merged = pullRequests(authored).filter((pr) => pr.merged);

    expect(merged.filter((pr) => pr.headRef === null)).toHaveLength(1);
    expect(merged.filter((pr) => pr.headRef !== null).length).toBeGreaterThan(1);
  });

  it('should spread repositories over 3 to 5 orgs including private repos', () => {
    const { threads } = inboxFor();
    const orgs = new Set(threads.flatMap(({ notification }) => (notification.repository.owner.type === 'Organization' ? [notification.repository.owner.login] : [])));
    expect(orgs.size).toBeGreaterThanOrEqual(3);
    expect(orgs.size).toBeLessThanOrEqual(5);
    expect(threads.some(({ notification }) => notification.repository.private)).toBe(true);
  });

  it('should include repositories owned by the signed-in user outside any organization', () => {
    const { repos } = inboxFor({ login: 'someone' });
    const owned = repos.filter((repo) => repo.owner.login === 'someone');
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.every((repo) => repo.owner.type === 'User')).toBe(true);
  });

  it("should put threads in the signed-in user's repositories and in other people's", () => {
    const { threads } = inboxFor();
    const userOwners = new Set(threads.flatMap(({ notification }) => (notification.repository.owner.type === 'User' ? [notification.repository.owner.login] : [])));

    expect(userOwners.has('mainuser')).toBe(true);
    expect([...userOwners].some((login) => login !== 'mainuser')).toBe(true);
  });

  it('should seed authored issues closed as completed, not planned, and duplicate, and authored pull requests that are open, merged, and closed', () => {
    const authored = inboxFor().threads.filter(({ notification }) => notification.reason === 'author');
    const issueReasons = authored.flatMap(({ conversation }) => (conversation.kind === 'issue' && conversation.state === 'CLOSED' ? [conversation.stateReason] : []));
    const prStates = authored.flatMap(({ conversation }) => (conversation.kind === 'pullRequest' ? [conversation.state] : []));

    expect(issueReasons).toEqual(expect.arrayContaining(['COMPLETED', 'NOT_PLANNED', 'DUPLICATE']));
    expect(prStates).toEqual(expect.arrayContaining(['OPEN', 'MERGED', 'CLOSED']));
    expect(authored.every(({ conversation }) => !('author' in conversation) || conversation.author.login === 'mainuser')).toBe(true);
  });

  it('should give every closed event a close reason, and every merged pull request a same-time closed event', () => {
    const { threads } = inboxFor();
    const events = threads.flatMap(({ conversation }) => (conversation.kind === 'issue' || conversation.kind === 'pullRequest' ? conversation.timeline.flatMap((item) => (item.type === 'event' ? [item] : [])) : []));

    expect(events.filter((event) => event.event === 'closed').every((event) => event.stateReason !== undefined)).toBe(true);
    expect(events.filter((event) => event.event !== 'closed').every((event) => event.stateReason === undefined)).toBe(true);
    for (const pr of pullRequests(threads).filter((candidate) => candidate.merged)) {
      const stateEvents = pr.timeline.flatMap((item) => (item.type === 'event' ? [item] : []));
      const merged = stateEvents.find((event) => event.event === 'merged');
      const closed = stateEvents.find((event) => event.event === 'closed');
      expect(closed).toMatchObject({ stateReason: 'COMPLETED', createdAt: merged?.createdAt });
    }
  });

  it('should give every review request and assignment thread an event naming the user or a team', () => {
    const { threads } = inboxFor();
    const events = (reason: string, type: 'review-requested' | 'assigned') =>
      threads.filter(({ notification }) => notification.reason === reason).map(({ conversation }) => ('timeline' in conversation ? conversation.timeline.filter((item) => item.type === type) : []));

    expect(events('review_requested', 'review-requested').every((found) => found.length > 0)).toBe(true);
    expect(events('assign', 'assigned').every((found) => found.length > 0)).toBe(true);
    const reviewers = events('review_requested', 'review-requested').map((found) => found.map((item) => (item.type === 'review-requested' ? item.reviewer.kind : '')).join('+'));
    expect(reviewers).toEqual(expect.arrayContaining(['user', 'team', 'team+user']));
  });

  it('should seed an unread mention thread read after the mention and before a newer plain comment', () => {
    const seeded = inboxFor().threads.find(({ notification, conversation }) => {
      if (notification.reason !== 'mention' || !notification.unread || notification.last_read_at === null || conversation.kind !== 'issue') {
        return false;
      }
      const readAt = Date.parse(notification.last_read_at);
      const comments = conversation.timeline.flatMap((item) => (item.type === 'comment' ? [item] : []));
      const newer = comments.filter((comment) => Date.parse(comment.createdAt) > readAt);
      const older = comments.filter((comment) => Date.parse(comment.createdAt) <= readAt);
      return newer.length > 0 && newer.every((comment) => !comment.body.includes('@mainuser')) && older.some((comment) => comment.body.includes('@mainuser'));
    });

    expect(seeded).toBeDefined();
  });

  it('should seed a pull request with two mentions of the user separated by other comments', () => {
    const { threads } = inboxFor();
    const found = threads.flatMap(({ conversation }) => {
      if (conversation.kind !== 'pullRequest') {
        return [];
      }
      const comments = conversation.timeline.filter((item) => item.type === 'comment' || item.type === 'review');
      const mentioned = comments.map((item) => item.body.includes('@mainuser'));
      const first = mentioned.indexOf(true);
      const last = mentioned.lastIndexOf(true);
      return last - first >= 2 && !mentioned[first + 1] ? [mentioned] : [];
    });

    expect(found.length).toBeGreaterThan(0);
  });

  it('should seed a pull request with a mention of the user and a review request naming the user', () => {
    const { threads } = inboxFor();
    const found = threads.filter(({ notification, conversation }) => {
      if (notification.reason !== 'mention' || conversation.kind !== 'pullRequest') {
        return false;
      }
      const mention = conversation.timeline.some((item) => item.type === 'comment' && item.body.includes('@mainuser'));
      const request = conversation.timeline.some((item) => item.type === 'review-requested' && item.reviewer.kind === 'user' && item.reviewer.login === 'mainuser');
      return mention && request;
    });

    expect(found.length).toBeGreaterThan(0);
  });

  it('should give every review request and assignment an id and an actor other than the user', () => {
    const events = inboxFor()
      .threads.flatMap(({ conversation }) => ('timeline' in conversation ? conversation.timeline : []))
      .filter((item) => item.type === 'review-requested' || item.type === 'assigned');

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.id).not.toBe('');
      expect(event.actor).not.toBe('mainuser');
    }
  });

  it.each([1, 2, 3])('should seed a failed CI run with seed %i', (seed) => {
    const { threads } = inboxFor({ seed });

    expect(threads.some(({ notification }) => notification.subject.type === 'CheckSuite' && notification.subject.title.includes('failed'))).toBe(true);
  });

  it.each([1, 2, 3])('should seed a comment that quotes the comment before it with seed %i', (seed) => {
    const quotesPrevious = inboxFor({ seed }).threads.some(({ conversation }) => {
      if (conversation.kind !== 'issue') {
        return false;
      }
      const comments = conversation.timeline.flatMap((item) => (item.type === 'comment' ? [item] : []));
      return comments.some((comment, index) => index > 0 && comment.body.startsWith(`> ${comments[index - 1].body.split('\n\n')[0]}`) && comment.bodyHtml.startsWith('<blockquote>'));
    });

    expect(quotesPrevious).toBe(true);
  });

  it('should seed a commit mention', () => {
    const { threads } = inboxFor();

    expect(threads.some(({ notification }) => notification.reason === 'mention' && notification.subject.type === 'Commit')).toBe(true);
  });

  it('should mention the user in mention threads and the team in team_mention threads', () => {
    const { threads } = inboxFor();
    const withMention = threads.filter(({ notification, conversation }) => notification.reason === 'mention' && conversation.kind === 'issue');
    expect(withMention.length).toBeGreaterThan(0);
    withMention.forEach(({ conversation }) => {
      const bodies = conversation.kind === 'issue' ? [conversation.body, ...conversation.timeline.flatMap((item) => (item.type === 'comment' ? [item.body] : []))] : [];
      expect(bodies.some((body) => body.includes('@mainuser'))).toBe(true);
    });
    const teamThreads = threads.filter(({ notification, conversation }) => notification.reason === 'team_mention' && conversation.kind === 'issue');
    teamThreads.forEach(({ conversation }) => {
      const bodies = conversation.kind === 'issue' ? conversation.timeline.flatMap((item) => (item.type === 'comment' ? [item.body] : [])) : [];
      expect(bodies.some((body) => /@mock-org\/(frontend|backend|platform)/.test(body))).toBe(true);
    });
  });

  it('should include mention threads whose latest comment lacks the mention', () => {
    const { threads } = inboxFor();
    const mentionThreads = threads.filter(({ notification }) => notification.reason === 'mention' && ['Issue', 'PullRequest', 'Discussion'].includes(notification.subject.type));
    expect(mentionThreads.some(({ latestCommentBody }) => latestCommentBody !== null && !latestCommentBody.includes('@mainuser'))).toBe(true);
    expect(mentionThreads.some(({ latestCommentBody }) => latestCommentBody?.includes('@mainuser'))).toBe(true);
  });

  it('should set latestCommentBody to the last comment for checkable types and null otherwise', () => {
    const pairs = inboxFor().threads.map(({ conversation, latestCommentBody }) => {
      let expected: string | null = null;
      if (conversation.kind === 'issue' || conversation.kind === 'pullRequest') {
        expected = conversation.timeline.flatMap((item) => (item.type === 'comment' || item.type === 'review' ? [item.body] : [])).at(-1) ?? null;
      } else if (conversation.kind === 'discussion') {
        expected = conversation.comments.flatMap((comment) => [comment.body, ...comment.replies.map((reply) => reply.body)]).at(-1) ?? null;
      }
      return { actual: latestCommentBody, expected };
    });
    pairs.forEach(({ actual, expected }) => {
      expect(actual).toBe(expected);
    });
  });

  describe('just-opened threads', () => {
    const opened = inboxFor().threads.flatMap((thread) => {
      const { notification, conversation } = thread;
      if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest' && conversation.kind !== 'discussion') {
        return [];
      }
      const comments = 'timeline' in conversation ? conversation.timeline.filter((item) => item.type === 'comment' || item.type === 'review') : conversation.comments;
      const settled = Date.parse(notification.updated_at) - Date.parse(conversation.createdAt) <= 5 * 60_000;
      return comments.length === 0 && settled ? [{ ...thread, conversation }] : [];
    });
    const find = (reason: string, kind: string) => opened.filter(({ notification, conversation }) => notification.reason === reason && conversation.kind === kind);

    it.each([
      ['subscribed', 'issue'],
      ['subscribed', 'pullRequest'],
      ['subscribed', 'discussion'],
      ['review_requested', 'pullRequest'],
      ['assign', 'issue'],
      ['mention', 'issue'],
      ['team_mention', 'pullRequest'],
    ])('should seed a %s %s opened at the notification time with only its post', (reason, kind) => {
      expect(find(reason, kind).length).toBeGreaterThan(0);
    });

    it('should leave every just-opened thread open, unread, and never read', () => {
      for (const { notification, conversation } of opened) {
        expect(notification.unread).toBe(true);
        expect(notification.last_read_at).toBeNull();
        expect('state' in conversation ? conversation.state : 'OPEN').toBe('OPEN');
        expect('closed' in conversation ? conversation.closed : false).toBe(false);
      }
    });

    it('should put the mention in the post of a just-opened mention thread', () => {
      const [issue] = find('mention', 'issue');
      const [pullRequest] = find('team_mention', 'pullRequest');

      expect(issue.conversation.body).toContain('@mainuser');
      expect(pullRequest.conversation.body).toMatch(/@mock-org\/(frontend|backend|platform)/);
    });

    it('should request review or assign within a minute of opening', () => {
      const [{ conversation: pullRequest }] = find('review_requested', 'pullRequest');
      const [{ conversation: issue }] = find('assign', 'issue');
      const event = (conversation: typeof pullRequest, type: string) => ('timeline' in conversation ? conversation.timeline.find((item) => item.type === type) : undefined);

      for (const [conversation, type] of [
        [pullRequest, 'review-requested'],
        [issue, 'assigned'],
      ] as const) {
        const found = event(conversation, type);
        expect(found).toBeDefined();
        expect(Date.parse(found?.createdAt ?? '') - Date.parse(conversation.createdAt)).toBeLessThanOrEqual(60_000);
      }
    });

    it('should point latest_comment_url at the subject of a just-opened issue or pull request', () => {
      for (const { notification } of opened.filter(({ conversation }) => conversation.kind !== 'discussion')) {
        expect(notification.subject.latest_comment_url).toBe(notification.subject.url);
      }
    });
  });

  it('should keep issue and pull request numbers unique within a repository', () => {
    const keys = inboxFor({ threadCount: 500 }).threads.flatMap(({ notification, conversation }) => ('number' in conversation ? [`${notification.repository.full_name}#${conversation.number}`] : []));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('should use the given login and teams in mentions', () => {
    const inbox = inboxFor({ login: 'someone', teams: ['acme/ui'], threadCount: 100 });
    const bodies = inbox.threads.flatMap(({ latestCommentBody }) => (latestCommentBody ? [latestCommentBody] : []));
    expect(inbox.user.login).toBe('someone');
    expect(inbox.teams).toEqual(['acme/ui']);
    expect(bodies.some((body) => body.includes('@someone'))).toBe(true);
    expect(bodies.some((body) => body.includes('@acme/ui'))).toBe(true);
    expect(bodies.some((body) => body.includes('@mainuser'))).toBe(false);
  });

  it.each([
    ['mainuser', { login: 'mainuser', userId: 1001, seed: 1 }],
    ['otheruser', { login: 'otheruser', userId: 1002, seed: 1001 }],
  ])('should minimize comments with a reason, comments with none, and a review for %s', (_name, options) => {
    const { threads } = inboxFor({ ...options, threadCount: 200 });
    const comments = threads.flatMap(({ conversation }) => {
      switch (conversation.kind) {
        case 'issue':
        case 'pullRequest':
          return conversation.timeline.flatMap((item) => (item.type === 'comment' || item.type === 'review' ? [item, ...(item.type === 'review' ? item.comments : [])] : []));
        case 'discussion':
          return conversation.comments.flatMap((comment) => [comment, ...comment.replies]);
        case 'commit':
          return conversation.comments;
        default:
          return [];
      }
    });
    const reviews = threads.flatMap(({ conversation }) => (conversation.kind === 'pullRequest' ? conversation.timeline.filter((item) => item.type === 'review') : []));

    expect(comments.filter((comment) => comment.minimized?.reason != null).length).toBeGreaterThan(0);
    expect(comments.filter((comment) => comment.minimized?.reason === null).length).toBeGreaterThan(0);
    expect(reviews.filter((review) => review.minimized !== undefined).length).toBeGreaterThan(0);
    expect(new Set(comments.flatMap((comment) => (comment.minimized?.reason ? [comment.minimized.reason] : []))).size).toBeGreaterThan(2);
    expect(comments.filter((comment) => comment.minimized === undefined).length).toBeGreaterThan(comments.length / 2);
  });
});

describe('nextNumberIn', () => {
  it('should number past a pull request that has no notification', () => {
    const inbox = inboxFor();
    const [{ repository, conversation }] = inbox.unlistedPullRequests;

    expect(nextNumberIn(inbox, repository.full_name)).toBeGreaterThan(conversation.number);
  });
});

describe('CI threads', () => {
  const MINUTE_MS = 60_000;

  const outcomeConclusions: Record<string, string> = { succeeded: 'success', failed: 'failure', 'failed at startup': 'startup_failure', cancelled: 'cancelled', skipped: 'skipped' };
  const titlePattern = /^(.+) workflow run(?:, Attempt #(\d+))? (succeeded|failed at startup|failed|cancelled|skipped) for (.+) branch$/;

  /** The runs the app keeps for a CheckSuite notification, with `skip` naming one filter to leave out. */
  function matchingRuns(inbox: MockInbox, thread: MockThread, skip?: 'name' | 'branch' | 'conclusion' | 'actor') {
    const { notification } = thread;
    const parsed = titlePattern.exec(notification.subject.title);
    if (!parsed) {
      throw new Error(`Title is not in GitHub's format: ${notification.subject.title}`);
    }
    const [, workflow, attemptText, outcome, branch] = parsed;
    const attempt = attemptText === undefined ? 1 : Number(attemptText);
    const notifiedMs = Date.parse(notification.updated_at);
    return inbox.workflowRuns.filter((run) => {
      const updatedMs = Date.parse(run.updated_at);
      return (
        run.repository.full_name === notification.repository.full_name &&
        run.status === 'completed' &&
        (skip === 'name' || run.name === workflow) &&
        (skip === 'branch' || run.head_branch === branch) &&
        (skip === 'conclusion' || run.conclusion === outcomeConclusions[outcome]) &&
        run.run_attempt === attempt &&
        (skip === 'actor' || run.triggering_actor?.login === inbox.user.login) &&
        updatedMs >= notifiedMs - 2 * MINUTE_MS &&
        updatedMs <= notifiedMs + MINUTE_MS
      );
    });
  }

  function checkSuites(inbox: MockInbox) {
    return inbox.threads.filter(({ notification }) => notification.subject.type === 'CheckSuite');
  }

  it.each([1, 2, 3])('should give every CheckSuite thread a real-format title and no subject URL with seed %i', (seed) => {
    const suites = checkSuites(inboxFor({ seed }));

    expect(suites.length).toBeGreaterThanOrEqual(3);
    for (const { notification } of suites) {
      expect(notification.subject.title).toMatch(titlePattern);
      expect(notification.subject.url).toBeNull();
      expect(notification.subject.latest_comment_url).toBeNull();
    }
  });

  it('should seed one Found, one Ambiguous, and one NoMatch thread, and one match for every other CheckSuite thread', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const inbox = inboxFor({ seed, threadCount: 300 });
      const counts = checkSuites(inbox).map((thread) => matchingRuns(inbox, thread).length);

      expect(counts.filter((count) => count === 0)).toHaveLength(1);
      expect(counts.filter((count) => count >= 2)).toHaveLength(1);
      expect(counts.filter((count) => count === 1).length).toBe(counts.length - 2);
    }
  });

  it('should seed every title form with exactly one matching run', () => {
    const inbox = inboxFor({ seed: 1 });
    const forms = [
      { title: / workflow run succeeded for /, conclusion: 'success', attempt: 1 },
      { title: / workflow run failed at startup for /, conclusion: 'startup_failure', attempt: 1 },
      { title: / workflow run cancelled for /, conclusion: 'cancelled', attempt: 1 },
      { title: / workflow run skipped for /, conclusion: 'skipped', attempt: 1 },
      { title: / workflow run, Attempt #2 failed for /, conclusion: 'failure', attempt: 2 },
    ];

    for (const form of forms) {
      const threads = checkSuites(inbox).filter(({ notification }) => form.title.test(notification.subject.title));
      expect(threads).toHaveLength(1);
      const runs = matchingRuns(inbox, threads[0]);
      expect(runs).toHaveLength(1);
      expect(runs[0].conclusion).toBe(form.conclusion);
      expect(runs[0].run_attempt).toBe(form.attempt);
    }
    expect(checkSuites(inbox).filter(({ notification }) => notification.subject.title.includes('Attempt #1'))).toHaveLength(0);
  });

  it('should give a run that failed at startup no jobs, and a skipped run only skipped jobs', () => {
    const inbox = inboxFor({ seed: 1 });
    const jobsOf = (conclusion: string) => inbox.workflowRuns.filter((run) => run.conclusion === conclusion).map((run) => inbox.workflowJobs.filter((job) => job.run_id === run.id));

    expect(jobsOf('startup_failure').length).toBeGreaterThan(0);
    for (const jobs of jobsOf('startup_failure')) {
      expect(jobs).toHaveLength(0);
    }
    for (const jobs of jobsOf('skipped')) {
      expect(jobs.length).toBeGreaterThan(0);
      expect(jobs.every((job) => job.conclusion === 'skipped')).toBe(true);
    }
    for (const jobs of jobsOf('cancelled')) {
      expect(jobs.map((job) => job.conclusion)).toEqual(['success', 'cancelled', 'skipped']);
    }
  });

  it('should give the Found thread a run that fails each single filter', () => {
    const inbox = inboxFor({ seed: 1 });
    const found = checkSuites(inbox).find((thread) => matchingRuns(inbox, thread).length === 1 && matchingRuns(inbox, thread, 'branch').length > 1);

    expect(found).toBeDefined();
    for (const skip of ['name', 'branch', 'conclusion', 'actor'] as const) {
      expect(matchingRuns(inbox, found as MockThread, skip).length).toBeGreaterThan(1);
    }
  });

  it('should seed an unread failure of a run started by hand, on a commit no pull request run shares', () => {
    const inbox = inboxFor({ seed: 1 });
    const manual = checkSuites(inbox).flatMap((thread) => matchingRuns(inbox, thread).flatMap((run) => (run.event === 'workflow_dispatch' ? [{ thread, run }] : [])));

    expect(manual).toHaveLength(1);
    const [{ thread, run }] = manual;
    expect(thread.notification.unread).toBe(true);
    expect(run.conclusion).toBe('failure');
    expect(pullRequestsOf(inbox).some(({ repository, conversation }) => repository.full_name === run.repository.full_name && conversation.headRefName === run.head_branch)).toBe(false);
    expect(inbox.workflowRuns.filter((other) => other.head_sha === run.head_sha)).toEqual([run]);
  });

  it('should name the signed-in user as the triggering actor of every matching run', () => {
    const inbox = generateInbox({ seed: 1, login: 'otheruser', userId: 1002 });

    for (const thread of checkSuites(inbox)) {
      for (const run of matchingRuns(inbox, thread)) {
        expect(run.triggering_actor?.login).toBe('otheruser');
      }
    }
    expect(checkSuites(inbox).some((thread) => matchingRuns(inbox, thread).length === 1)).toBe(true);
  });

  it('should give each failed run a successful, a failed, and a skipped job, and a failed step in the failed job', () => {
    const inbox = inboxFor({ seed: 1 });
    const failedRun = inbox.workflowRuns.find((run) => run.conclusion === 'failure');
    const jobs = inbox.workflowJobs.filter((job) => job.run_id === failedRun?.id);

    expect(jobs.map((job) => job.conclusion).sort()).toEqual(['failure', 'skipped', 'success']);
    expect(jobs.find((job) => job.conclusion === 'failure')?.steps.filter((step) => step.conclusion === 'failure')).toHaveLength(1);
    expect(failedRun?.html_url).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/);
    expect(failedRun?.head_sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('should seed an unread pull request whose checks are the only thing newer than its read time', () => {
    const matches = inboxFor({ seed: 1 }).threads.filter(({ notification, conversation }) => {
      if (conversation.kind !== 'pullRequest' || !notification.unread || notification.last_read_at === null || !conversation.checks) {
        return false;
      }
      const readAt = Date.parse(notification.last_read_at);
      const lastItem = Date.parse(conversation.timeline.at(-1)?.createdAt ?? conversation.createdAt);
      const checkStarts = conversation.checks.contexts.map((context) => Date.parse('startedAt' in context ? (context.startedAt ?? '') : context.createdAt));
      return lastItem <= readAt && checkStarts.some((start) => start > readAt) && readAt < Date.parse(notification.updated_at);
    });

    expect(matches.length).toBeGreaterThan(0);
  });
});
