// Sample data for the README screenshots. The people, owners, repositories, and threads are made up.
// Load it after `scripts/browser-stub.js`, with `page.addInitScript({ path })` for each.
// GitHub's status is all operational. `__stub.showIncident()` in the page switches to an open incident.
// The news posts and the incident text are GitHub's, copied word for word. Never write or reword one. A post keeps its publish date.
(() => {
  const stub = window.__stub;
  const { state, overrides } = stub;
  const NOW = Date.now();
  const HOUR = 60;
  const DAY = 24 * HOUR;
  const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
  const onDay = (days, hour) => {
    const date = new Date(NOW);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date.toISOString();
  };

  // Identicons from the mock server's generator, by login. The capture config puts them on the page.
  const avatar = (login) => window.__avatars[login];
  const person = (login) => ({ login, avatarUrl: avatar(login), isBot: false, association: 'member' });
  const me = person('rhale');
  const theo = person('theo-marsh');
  const ines = person('ines-calder');
  const jonah = person('jonah-pike');
  const lena = person('lena-orlo');
  const orgs = { larkmoor: avatar('larkmoor'), quillstone: avatar('quillstone') };
  const mention = (login) => `<a class="user-mention" href="https://github.com/${login}">@${login}</a>`;
  const teamMention = (org, team) => `<a class="user-mention team-mention" href="https://github.com/orgs/${org}/teams/${team}">@${org}/${team}</a>`;

  // Timeline items. Each takes how many minutes ago it happened, and gets its id from its thread.
  const entry = (type, minutes, author, bodyHtml, reviewState = null) => ({
    type,
    author,
    createdAt: ago(minutes),
    bodyHtml,
    reviewState,
    onBehalfOf: [],
    path: null,
    diffHunk: null,
    previousReviewState: null,
    minimized: null,
    edited: null,
    truncated: false,
    children: [],
  });
  const post = (minutes, author, html) => entry('post', minutes, author, html);
  const comment = (minutes, author, html) => entry('comment', minutes, author, html);
  const review = (minutes, author, reviewState, html) => entry('review', minutes, author, html, reviewState);
  const commit = (minutes, author, abbreviatedOid, headline) => ({
    type: 'commit',
    author,
    authorName: null,
    abbreviatedOid,
    headline,
    createdAt: ago(minutes),
    checkState: 'success',
  });
  const reviewRequested = (minutes, actor, subject) => ({ type: 'event', event: 'reviewRequested', actor: actor.login, actorAvatarUrl: actor.avatarUrl, createdAt: ago(minutes), subject });
  const assigned = (minutes, actor, subject) => ({ ...reviewRequested(minutes, actor, subject), event: 'assigned' });

  const merged = (minutes, actor) => ({ type: 'event', event: 'merged', actor: actor.login, actorAvatarUrl: actor.avatarUrl, createdAt: ago(minutes), commit: null, refName: 'main' });

  const check = (name, seconds, extra = {}) => ({
    name,
    workflowName: 'CI',
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    startedAt: ago(30),
    completedAt: ago(30 - seconds / 60),
    url: null,
    isRequired: false,
    ...extra,
  });
  const running = { status: 'inProgress', conclusion: null, completedAt: null };

  const label = (name, color) => ({ name, color });
  const enhancement = label('enhancement', 'a2eeef');
  const bug = label('bug', 'd73a4a');
  const frontend = label('frontend', '1d76db');

  const conversations = {};
  const checks = {};

  /** Builds a thread's row, conversation, and checks from one description, so they always agree. */
  const thread = (id, fullName, number, title, author, items, extra = {}) => {
    const { labels = [], runs = [], attention = [], subjectType = 'PullRequest', ...row } = extra;
    const [orgLogin, repoName] = fullName.split('/');
    const association = orgLogin in orgs ? author?.association : null;
    const timeline = items.map((item, index) => ({
      ...item,
      ...(item.author && !(orgLogin in orgs) && { author: { ...item.author, association: null } }),
      id: `${id}-${index}`,
      ...(item.type === 'commit' && { url: `https://github.com/${fullName}/commit/${item.abbreviatedOid}` }),
    }));
    const latest = timeline[timeline.length - 1].createdAt;
    const results = runs.map((run) => (run.status === 'completed' ? run.conclusion : 'pending'));
    const rollup = results.includes('failure') ? 'failure' : results.includes('pending') ? 'pending' : 'success';
    const isPullRequest = subjectType === 'PullRequest';
    const stored = {
      id,
      rowKey: id,
      notificationIds: [id],
      canUnsubscribe: true,
      failedWorkflows: [],
      workflowsNeedApproval: false,
      repoFullName: fullName,
      orgLogin,
      orgAvatarUrl: orgs[orgLogin] ?? me.avatarUrl,
      repoName,
      isPrivate: false,
      subjectType,
      title,
      number,
      advisoryId: null,
      deploymentRun: null,
      reason: 'subscribed',
      ownerType: orgLogin in orgs ? 'organization' : 'user',
      isAuthor: author === me,
      isFromViewerPr: false,
      ciOutcome: null,
      openedByBot: false,
      subjectState: isPullRequest || subjectType === 'Issue' ? 'open' : null,
      isDraft: false,
      closeReason: null,
      unread: false,
      updatedAt: latest,
      activityAt: latest,
      updates: [],
      bookmarked: false,
      reminder: null,
      unsubscribed: false,
      isDone: false,
      newSince: null,
      branchDeletable: false,
      authorLogin: author?.login ?? null,
      authorAvatarUrl: author?.avatarUrl ?? null,
      authorAssociation: association ?? null,
      checkStatus: null,
      ...row,
    };
    if (isPullRequest && stored.subjectState === 'open' && runs.length > 0) {
      stored.checkStatus = { success: 'passing', failure: 'failing', pending: 'running' }[rollup];
    }
    stored.attention = attention.map(({ category, at, teams = [] }) => {
      const events = at.map((index) => ({ id: timeline[index].id, createdAt: timeline[index].createdAt }));
      return { category, events, latestEventAt: events[events.length - 1].createdAt, unread: stored.unread, teams };
    });
    const kinds = { PullRequest: 'pullRequest', Issue: 'issue', Discussion: 'discussion', Release: 'release' };
    const path = isPullRequest ? 'pull' : subjectType === 'Discussion' ? 'discussions' : 'issues';
    conversations[id] = {
      threadId: id,
      kind: kinds[subjectType] ?? 'none',
      title,
      number,
      state: stored.isDraft ? 'draft' : stored.subjectState,
      closeReason: stored.closeReason,
      htmlUrl: `https://github.com/${fullName}/${path}/${number}`,
      labels,
      items: timeline,
      branch: null,
      ciRun: null,
      projectEvents: null,
      repliesMissing: false,
    };
    checks[id] = {
      state: runs.length > 0 ? rollup : null,
      headRefOid: '0'.repeat(40),
      mergeConflicts: false,
      autoMerge: false,
      checks: runs,
      totalCount: runs.length,
      checksUrl: '',
      conversationOutdated: false,
      stack: null,
    };
    return stored;
  };
  const issue = { subjectType: 'Issue' };
  const upcoming = (days, hour) => ({ dueAt: onDay(days, hour), isDue: false, leavesAt: null });

  state.threads = [
    thread(
      'upload-progress',
      'larkmoor/web-app',
      482,
      'Show upload progress',
      theo,
      [
        post(5 * HOUR, theo, '<p>Large uploads looked frozen until they finished. This adds a progress bar with the time left and a way to cancel.</p>'),
        review(52, ines, 'APPROVED', ''),
        comment(12, me, '<p>Nice work. I will merge this after the release branch is cut.</p>'),
      ],
      { labels: [enhancement, frontend], runs: [check('lint', 42), check('type check', 68), check('unit tests', 134, { isRequired: true }), check('build', 96, { isRequired: true })] }
    ),
    thread(
      'activity-feed',
      'larkmoor/web-app',
      476,
      'Paginate the activity feed',
      ines,
      [
        post(2 * DAY, ines, '<p>The feed loaded every event at once. It now loads 50 at a time and keeps the scroll position.</p>'),
        comment(26 * HOUR, jonah, '<p>Cursor pagination is the right call here. Page numbers would skip events that arrive while reading.</p>'),
        comment(3 * HOUR, theo, `<p>${mention('rhale')} can you check the empty state? A new workspace now shows the loading spinner for a moment before the welcome message.</p><p>I recorded the steps in the description of the linked issue.</p>`),
        comment(95, ines, '<p>I pushed a fix for the spinner. The empty state now renders from the first response.</p>'),
        comment(24, jonah, `<p>${mention('rhale')} this is ready for one more look when you have time. The page size is now a setting, so we can tune it without a release.</p>`),
      ],
      { unread: true, updates: ['commented'], attention: [{ category: 'mention', at: [2, 4] }], labels: [enhancement, frontend], runs: [check('unit tests', 121)] }
    ),
    thread(
      'export-limit',
      'larkmoor/api',
      318,
      'Rate limit the export API',
      jonah,
      [
        post(
          3 * DAY,
          jonah,
          '<p>One script can currently start hundreds of exports and slow the API for everyone. This limits each token to 10 exports per minute.</p><p>Requests over the limit get a <code>429</code> with a <code>Retry-After</code> header.</p>'
        ),
        commit(3 * DAY - 5, jonah, '4b1c9ae', 'Add a token bucket for the export route'),
        comment(2 * DAY, theo, '<p>Should the limit be per token or per account? A team that shares one token would hit it quickly.</p><p>We had that complaint with the search limit last spring, and it took a while to explain.</p>'),
        comment(2 * DAY - 40, jonah, '<p>Per token for now. The response names the limit, so a shared token is easy to spot in the logs.</p>'),
        commit(44 * HOUR, jonah, '9e07d52', 'Return Retry-After with the 429 response'),
        review(26 * HOUR, ines, 'COMMENTED', '<p>The header is correct. One thing to add before merging is a note in the API reference.</p>'),
        commit(7 * HOUR, jonah, 'c3a8f10', 'Count limits per account instead of per token'),
        comment(6 * HOUR, jonah, '<p>I changed my mind after looking at the logs. Most heavy users rotate several tokens, so the limit is now per account.</p>'),
        review(2 * HOUR, theo, 'APPROVED', '<p>Per account is much better. The tests cover the shared and rotating cases.</p>'),
        comment(41, ines, '<p>The API reference now lists the limit and the header. Ready from my side.</p>'),
      ],
      { unread: true, updates: ['commented', 'approved', 'pushed'], newSince: { time: ago(20 * HOUR), headOid: '9e07d52' }, labels: [enhancement, label('api', '5319e7')], runs: [check('lint', 38), check('unit tests', 142, { isRequired: true })] }
    ),
    thread(
      'email-dark-mode',
      'larkmoor/web-app',
      471,
      'Dark mode for email digests',
      me,
      [
        post(
          2 * DAY,
          me,
          '<p>The weekly digest was hard to read in dark mail clients. This change gives it a second set of colors.</p><ul><li>Text and links keep a contrast of at least 4.5 to 1.</li><li>The logo gets a light outline on dark backgrounds.</li><li>Clients without dark mode see no change.</li></ul>'
        ),
        commit(2 * DAY - 10, me, 'a51f3c8', 'Add dark colors to the digest template'),
        review(27 * HOUR, lena, 'CHANGES_REQUESTED', '<p>The footer links are still dark blue on a dark background. Could you use the link color from the header?</p>'),
        commit(5 * HOUR, me, 'd90b2e4', 'Use the header link color in the footer'),
        review(64, lena, 'APPROVED', '<p>Checked in three mail clients and it looks great. Thank you for the quick fix.</p>'),
      ],
      { labels: [enhancement, label('email', 'fbca04')], runs: [check('lint', 40), check('email previews', 88), check('unit tests', 127, { isRequired: true })] }
    ),
    thread('avatar-cache', 'quillstone/mobile', 214, 'Cache avatars on disk', lena, [post(5 * HOUR, lena, '<p>Avatars are now stored on the device, so lists no longer flicker after a restart.</p>'), reviewRequested(2 * HOUR, lena, 'rhale')], {
      unread: true,
      updates: ['review-requested'],
      attention: [{ category: 'review-requested', at: [1] }],
      runs: [check('unit tests', 110)],
    }),
    thread(
      'release-plan',
      'larkmoor/docs',
      57,
      'Planning the 2.0 release',
      theo,
      [post(2 * DAY, theo, '<p>Here is a draft of what goes into 2.0 and what can wait.</p>'), comment(3 * HOUR, theo, `<p>${teamMention('larkmoor', 'maintainers')} please add anything that must ship with this release before Friday.</p>`)],
      { subjectType: 'Discussion', unread: true, updates: ['commented'], attention: [{ category: 'team-mention', at: [1], teams: ['larkmoor/maintainers'] }] }
    ),
    thread('release', 'larkmoor/api', null, 'v2.4.0', null, [post(5 * HOUR, jonah, '<p>Adds bulk export, faster search, and fixes for time zones in reports.</p>')], { subjectType: 'Release' }),
    thread(
      'rotate-crash',
      'quillstone/mobile',
      209,
      'Crash on screen rotation',
      jonah,
      [post(3 * DAY, jonah, '<p>Rotating the phone on the photo editor closes the app. It happens every time on small screens.</p>'), assigned(7 * HOUR, jonah, 'rhale')],
      { ...issue, unread: true, updates: ['assigned'], attention: [{ category: 'assign', at: [1] }], labels: [bug], reminder: upcoming(3, 9) }
    ),
    thread(
      'docs-sidebar',
      'larkmoor/docs',
      61,
      'One sidebar for the docs',
      ines,
      [
        post(2 * DAY, ines, '<p>The guides and the API reference each had their own menu. This puts them in one sidebar with clear groups.</p>'),
        comment(26 * HOUR, theo, '<p>Much easier to find things. Could the tutorials stay at the top?</p>'),
        comment(20 * HOUR, ines, '<p>Done. Tutorials are now the first group, followed by guides and the reference.</p>'),
      ],
      { reminder: upcoming(1, 10), labels: [label('documentation', '0075ca')], runs: [check('link check', 54), check('build', 80)] }
    ),
    thread('color-tokens', 'quillstone/design-kit', 88, 'Refresh the color tokens', lena, [post(2 * DAY, lena, '<p>New color tokens with better contrast in both themes.</p>'), reviewRequested(55, lena, 'quillstone/design')], {
      attention: [{ category: 'team-review-requested', at: [1], teams: ['quillstone/design'] }],
      runs: [check('visual tests', 200, { conclusion: 'failure' })],
    }),
    thread('webhook-retry', 'larkmoor/api', 305, 'Retry failed webhooks', me, [post(3 * DAY, me, '<p>Failed deliveries are now retried with a growing delay.</p>'), review(30 * HOUR, jonah, 'APPROVED', '<p>Looks good.</p>'), merged(30, me)], {
      subjectState: 'merged',
    }),
    thread(
      'serving-scale',
      'rhale/recipe-box',
      23,
      'Scale recipes by guests',
      lena,
      [post(4 * DAY, lena, '<p>It would help to type the number of guests and have the amounts update.</p>'), comment(2 * DAY, lena, `<p>${mention('rhale')} would you accept a pull request for this?</p>`)],
      { ...issue, unread: true, updates: ['commented'], attention: [{ category: 'mention', at: [1] }], reminder: upcoming(8, 14) }
    ),
    thread(
      'offline-search',
      'larkmoor/docs',
      49,
      'Search the docs offline',
      jonah,
      [post(8 * DAY, jonah, '<p>Readers on trains and planes would like search to work without a connection.</p>'), comment(3 * DAY, ines, '<p>Shipped with the new site.</p>')],
      {
        ...issue,
        subjectState: 'closed',
        closeReason: 'completed',
      }
    ),
    thread('icon-blur', 'quillstone/design-kit', 79, 'Icons blur at small sizes', theo, [post(4 * DAY, theo, '<p>The 12 pixel icons look soft on standard screens.</p>')], {
      ...issue,
      labels: [bug],
      reminder: { dueAt: onDay(-1, 16), isDue: true, leavesAt: null },
    }),
    thread('accented-names', 'larkmoor/web-app', 455, 'Search ignores accents', me, [post(5 * DAY, me, '<p>Searching for a name without its accents returns nothing.</p>')], { ...issue, labels: [bug] }),
    thread('settings-redesign', 'larkmoor/web-app', 468, 'New settings layout', me, [post(6 * DAY, me, '<p>An early draft of the new settings layout.</p>')], { isDraft: true, runs: [check('build', 45, running)] }),
    thread('upload-path', 'larkmoor/api', null, 'Path traversal in uploads', null, [post(8 * DAY, jonah, '<p>A crafted file name can write outside the upload folder.</p>')], {
      subjectType: 'RepositoryAdvisory',
      advisoryId: 'GHSA-7q4m-2xvr-9c5h',
      attention: [{ category: 'security-alert', at: [0] }],
    }),
    thread('deploy', 'larkmoor/api', null, 'Deploy to production', null, [post(9 * DAY, theo, '<p>A deployment is waiting for your review.</p>')], {
      subjectType: 'WorkflowRun',
      reason: 'approval_requested',
      deploymentRun: 'Deploy #112',
      attention: [{ category: 'approval-requested', at: [0] }],
    }),
  ];
  state.hidden = [thread('docs-links', 'larkmoor/docs', 44, 'Fix broken links in the docs', me, [post(12 * DAY, me, '<p>Updates the links that moved with the new site.</p>')], { subjectState: 'merged', isDone: true, canUnsubscribe: false })];
  const rule = (id, enabled, ...conditions) => ({ id, enabled, conditions: { match: 'all', conditions } });
  const is = (field, ...values) => ({ field, op: 'any', values });
  state.autoDoneRules = [
    rule(1, true, is('author', { group: 'bots' }), is('type', 'pull-request'), is('status', 'merged', 'closed')),
    rule(2, true, is('author', { group: 'people' }), is('type', 'pull-request'), is('status', 'merged', 'closed')),
    rule(3, true, is('author', { group: 'you' }), is('type', 'pull-request'), is('status', 'merged')),
    rule(4, true, is('repository', { repo: 'larkmoor/docs' }), is('author', { group: 'people' }), is('type', 'issue'), is('status', 'closed')),
    rule(5, false, is('label', 'dependencies'), is('author', { group: 'bots' }), is('type', 'issue'), is('status', 'closed')),
  ];
  overrides.get_auto_done_choices = () => ({ labels: ['dependencies'], repositories: ['larkmoor/api', 'larkmoor/docs', 'larkmoor/web-app'], owners: [{ login: 'larkmoor', avatarUrl: avatar('larkmoor'), isOrganization: true }], authors: [] });
  const groups = ['bookmarked', 'need-attention', 'your-prs', 'your-issues', 'repositories', 'reminders'];
  const categories = ['mention', 'team-mention', 'review-requested', 'team-review-requested', 'assign', 'approval-requested', 'security-alert'];
  state.alertRules = [...groups.map((key) => ({ scope: 'group', key, enabled: true })), ...categories.map((key) => ({ scope: 'category', key, enabled: key !== 'team-review-requested' }))];

  const row = (id) => [...state.threads, ...state.hidden].find((item) => item.id === id);
  overrides.get_session = () => ({ status: 'signedIn', account: { id: 1, login: me.login, avatarUrl: me.avatarUrl }, authMethod: 'oauth', tokenExpiresAt: null, mockMode: false });
  overrides.fetch_conversation = ({ threadId }) => ({ kind: 'full', conversation: structuredClone({ ...conversations[threadId], fetchedForUpdatedAt: row(threadId).updatedAt }) });
  overrides.fetch_pr_checks = ({ threadId }) => structuredClone(checks[threadId]);
  overrides.set_attention_read = ({ threadId, category, read }) => {
    const target = row(threadId);
    target.attention = target.attention.map((item) => (item.category === category ? { ...item, unread: !read } : item));
    return { threads: [structuredClone(target)], removedRowKeys: [] };
  };

  // A changelog post's `url` is its link in the feed, and a blog post's `kind` is its section.
  const changelog = (date, read, kind, labels, title, guid, url, body) => ({ source: 'changelog', date, read, kind, labels, title, guid, url, body });
  const blog = (date, read, kind, title, guid, url, body) => ({ source: 'blog', date, read, kind, labels: [], title, guid, url, body });
  const news = [
    changelog(
      '2026-11-18',
      true,
      'Release',
      ['Copilot'],
      'Customize GitHub Copilot for your team',
      'https://github.blog/changelog/2026-11-18-customize-github-copilot-for-your-team',
      'https://blog.github.com/changelog/2026-11-18-customize-github-copilot-for-your-team/',
      '<p>You can now share the GitHub Copilot plugins your team relies on without asking every member to repeat the same setup. Team customizations are generally available for organization teams.</p>'
    ),
    changelog(
      '2026-12-12',
      false,
      'Release',
      ['Copilot', 'CLI', 'Models'],
      'Decision models in GitHub Copilot',
      'https://github.blog/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk',
      'https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/',
      '<p>You can now programmatically use decision models in public preview in the Copilot SDK and noninteractive GitHub Copilot CLI.</p>\n<p>Agents and automation workflows often need fast classification or routing calls (e.g., checking whether an issue needs escalation, picking a tool or workflow, scoring an output) without spending a full chat turn. Decision models answer structured yes-no, multiple-choice, and scoring questions with probabilities for each answer in a single pass.</p>\n<h2 id="how-to-use-decision-models" tabindex="-1"><span id="h-how-to-use-decision-models"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/#how-to-use-decision-models">How to use decision models<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>\n<ul>\n<li><strong>Copilot SDK:</strong> Use the <code>decisions.ask</code> RPC across any Copilot SDK to ask up to 32 structured questions over shared context in one request, and discover available decision models (including <code>gpt-6-luna-decisions</code> and <code>microsoft-decision-1-1</code>) with <code>models.list</code>.</li>\n<li><strong>GitHub Copilot CLI (noninteractive):</strong> Invoke decision models headlessly through <code>copilot -p</code> using the <code>--decision</code> option (boolean or multiple-choice) with piped standard input as shared context, returning concise text or JSONL output for scripts, skills, and workflows.</li>\n</ul>\n<h2 id="availability" tabindex="-1"><span id="h-availability"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/#availability">Availability<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>\n<p>Decision models are available in public preview across all GitHub Copilot plans in the Copilot SDK and noninteractive Copilot CLI. They are not available in interactive clients or model pickers.</p>\n<p>Get started with the <a href="https://github.com/microsoft/copilot-sdk">Copilot SDK documentation</a>.</p>'
    ),
    changelog(
      '2026-12-21',
      true,
      'Improvement',
      ['Community Engagement'],
      'Email notification fixes on github.com',
      'https://github.blog/changelog/2026-12-21-email-notification-fixes-on-github-com',
      'https://blog.github.com/changelog/2026-12-21-email-notification-fixes-on-github-com/',
      '<p>We’ve fixed several issues affecting notification emails on github.com, including updating email headers and the "Pull Request pushes" email setting.</p>'
    ),
    changelog(
      '2026-12-14',
      true,
      'Retired',
      ['Supply Chain Security'],
      'npm to end direct publishing with bypass-2FA tokens',
      'https://github.blog/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga',
      'https://blog.github.com/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga/',
      '<p>npm is targeting <strong>February 28, 2027</strong>, to end direct publishing with granular access tokens (GATs) that bypass two-factor authentication (2FA). When the change takes effect, npm will automatically expire all bypass-2FA GATs with direct-publishing access.</p>\n<p>If your workflow uses one of these tokens, switch to <a href="https://docs.npmjs.com/trusted-publishers">trusted publishing</a> to keep publishing directly from CI. Alternatively, your workflow can use a new bypass-2FA GAT for <a href="https://docs.npmjs.com/staged-publishing">staged publishing</a>, where a maintainer approves each release with 2FA. Direct publishing with 2FA remains available.</p>\n<p>See the <a href="https://github.com/orgs/community/discussions/215216">npm migration roadmap in GitHub Community</a> for planned improvements to staged and trusted publishing and to share migration blockers.</p>'
    ),
    changelog(
      '2026-12-02',
      true,
      'Announcement',
      ['Account Management', 'Enterprise Management Tools'],
      'Billing usage report API limited to the past 24 months',
      'https://github.blog/changelog/2026-12-02-billing-usage-report-api-limited-to-the-past-24-months',
      'https://blog.github.com/changelog/2026-12-02-billing-usage-report-api-limited-to-the-past-24-months/',
      '<p>Starting January 1, 2027, the <a href="https://docs.github.com/rest/billing/usage">Get billing usage report</a> REST API endpoints return only data from the past 24 months. This matches the retention of the other billing usage report endpoints, such as the AI credit and premium request usage reports.</p>'
    ),
    changelog(
      '2026-12-01',
      false,
      'Release',
      ['Ecosystem and Accessibility'],
      'The GitHub command palette, rebuilt',
      'https://github.blog/changelog/2026-12-01-a-rebuilt-command-palette-is-now-generally-available',
      'https://blog.github.com/changelog/2026-12-01-a-rebuilt-command-palette-is-now-generally-available/',
      "<p>GitHub's command palette has been rebuilt from the ground up, and it's now generally available. After five years in feature preview, the rebuilt palette brings keyboard-first navigation and search to everyone, along with fixes for long-standing accessibility barriers.</p>"
    ),
    blog(
      '2026-12-21',
      false,
      'Open Source',
      'Highlights from Git 2.98',
      'https://github.blog/highlights-from-git-2-98',
      'https://blog.github.com/open-source/git/highlights-from-git-2-98/',
      '<p>Git 2.98 speeds up pushes into large repositories and improves performance for repositories sharing objects through alternates, while the project prepares for Git 3.0.</p>\n<p><strong>Share a Git config across machines without sharing every setting.</strong> <code>includeIf</code> can now match the machine\'s hostname with a glob, so you can keep a shared <code>.gitconfig</code> and load extra settings only on particular machines:</p>\n<pre data-scroll-label="Code example"><code class="hljs language-ini"><span class="hljs-section">[includeIf "hostname:work-*"]</span>\n    <span class="hljs-attr">path</span> = ~/.gitconfig-work\n</code></pre>'
    ),
    blog(
      '2026-11-25',
      true,
      'News & insights',
      'Art of play in the age of AI',
      'https://github.blog/art-of-play-in-the-age-of-ai',
      'https://blog.github.com/news-insights/company-news/art-of-play-in-the-age-of-ai/',
      '<p>Now that code ships faster than ever, you have more time to spend on projects just for the fun of it. Here’s what we can learn through that process as developers.</p>'
    ),
  ];
  state.posts = news.sort((a, b) => b.date.localeCompare(a.date)).map(({ source, guid, title, url, kind, labels, read, date }) => ({ source, guid, title, url, kind, labels, read, publishedAt: `${date}T12:00:00Z`, bookmarked: false, done: false }));
  overrides.get_news_post_body = ({ guid }) => news.find((item) => item.guid === guid).body;

  const service = (id, name, description) => ({ id, name, description, state: 'operational' });
  const services = [
    service('git-operations', 'Git Operations', 'Performance of git clones, pulls, pushes, and associated operations'),
    service('webhooks', 'Webhooks', 'Real time HTTP callbacks of user-generated and system events'),
    service('brv1bkgrwx7q', 'API Requests', 'Requests for GitHub APIs'),
    service('kr09ddfgbfsf', 'Issues', 'Requests for Issues on GitHub.com'),
    service('hhtssxt0f5v2', 'Pull Requests', 'Requests for Pull Requests on GitHub.com'),
    service('actions', 'Actions', 'Workflows, Compute and Orchestration for GitHub Actions'),
    service('packages', 'Packages', 'API requests and webhook delivery for GitHub Packages'),
    service('pages', 'Pages', 'Frontend application and API servers for Pages builds'),
    service('copilot', 'Copilot', null),
    service('codespaces', 'Codespaces', 'Orchestration and Compute for GitHub Codespaces'),
    service('copilot-models', 'Copilot AI Model Providers', null),
  ];
  let status = { overall: 'operational', services, incidents: [], appOutage: [] };
  overrides.get_github_status = () => ({ status: structuredClone(status), checkedAt: new Date().toISOString(), stale: false });
  stub.showIncident = () => {
    const update = (minutes, body) => ({ stage: 'investigating', body, displayAt: ago(minutes) });
    status = {
      overall: 'degraded',
      services: services.map((item) => (item.name === 'Actions' ? { ...item, state: 'degraded' } : item)),
      incidents: [
        {
          id: 'lv4q3xm9r0rk',
          name: 'Delays in Actions runner group updates',
          stage: 'investigating',
          impact: 'degraded',
          updates: [
            update(6, 'We are continuing to investigate the reports of delays in Actions runner group updates.'),
            update(37, 'We are investigating reports of delays to Actions runner group updates.'),
            update(37, 'We are investigating reports of degraded performance for Actions'),
          ],
        },
      ],
      appOutage: [],
    };
    stub.emit('github-status-changed', null);
  };
})();
