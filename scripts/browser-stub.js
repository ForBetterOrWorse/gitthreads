// A stubbed Rust backend with sample data, for opening the UI in a plain browser. It never changes app files.
// Load it by path with Playwright's `page.addInitScript({ path })`, then open the dev server's page.
// A browser keeps the version it loaded, so close it (`browser_close`) after editing this file.
// In the page afterward:
//   __stub.emit(event, payload)  sends a Tauri event, such as ('alert-clicked', { target: { kind: 'reminder', threadId: 'due' } })
//   __stub.state.threads         the rows Rust would return. Change them, then emit ('inbox-changed', { source: 'sync' })
//   __stub.state.hidden          stored Done rows that no other list shows, which only search_threads and list_done_threads return
//   __stub.state.posts           the stored news posts. Change them, then emit ('news-changed', { source: 'refresh' })
//   __stub.searchDelay           milliseconds before search_threads answers
//   __stub.doneDelay             milliseconds before list_done_threads answers
//   __stub.calls                 every command that changes something, with its arguments
//   __stub.fail                  a Set of command names that reject
//   __stub.protectedBranches     a Set of thread ids whose branch delete_merged_branches refuses to delete
//   __stub.overrides             answers by command name, used before the stub's own, such as { get_github_status: () => status }.
//                                Each gets the command's arguments. Set them in a script loaded after this one
//   __stub.focused               what the window reports as its focus when the page loads
// Single-key shortcuts are on. Use page.emulateMedia({ colorScheme }) for light and dark.
(() => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  const thread = (id, title, number, extra = {}) => ({
    id,
    rowKey: id,
    notificationIds: [id],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    repoFullName: 'acme/frontend',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'frontend',
    isPrivate: false,
    subjectType: 'PullRequest',
    title,
    number,
    advisoryId: null,
    deploymentRun: null,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    isFromViewerPr: false,
    ciOutcome: null,
    openedByBot: false,
    subjectState: 'open',
    isDraft: false,
    closeReason: null,
    unread: false,
    updatedAt: at(-2 * HOUR),
    activityAt: at(-2 * HOUR),
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: 'octo-dev',
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
    ...extra,
  });
  const issue = { subjectType: 'Issue', repoFullName: 'acme/api', repoName: 'api' };
  const recent = (minutes, extra) => ({ activityAt: at(-minutes * 60_000), ...extra });
  const threads = [
    thread('stack-open', 'Add the export endpoint', 123, recent(1)),
    thread('stack-quiet', 'Add the export settings page', 141, recent(2)),
    thread('stack-merged', 'Read the invoice totals from the new table', 132, recent(3, { subjectState: 'merged' })),
    thread('stack-branch', 'Create the invoice totals table', 131, recent(4, { subjectState: 'merged', branchDeletable: true })),
    thread('stack-closed', 'Export to a spreadsheet', 142, recent(5, { subjectState: 'closed' })),
    thread('stack-draft', 'Show unread counts in the menu', 152, recent(6, { isDraft: true, checkStatus: 'passing' })),
    thread('stack-draft-quiet', 'Add the menu', 151, recent(7, { isDraft: true })),
    thread('stack-blocked', 'Filter the audit log by person', 163, recent(8, { checkStatus: 'passing' })),
    thread('stack-blocked-quiet', 'Show the audit log', 162, recent(9)),
    thread('stack-auto-merge', 'Send the weekly digest', 172, recent(10, { checkStatus: 'running' })),
    thread('stack-above-auto-merge', 'Let people pause the digest', 173, recent(11, { checkStatus: 'passing' })),
    thread('auto-merge', 'Update the contributor guide', 181, recent(12)),
    thread('plain', 'Add keyboard support to the date picker', 101, { checkStatus: 'passing' }),
    thread('unread', 'Speed up the build cache', 102, { unread: true, activityAt: at(-HOUR), updates: ['commented'] }),
    thread('due', 'Fix the flaky sign-in test', 103, { reminder: { dueAt: at(-HOUR), isDue: true, leavesAt: null } }),
    thread('due-unread', 'Crash when the list is empty', 104, { ...issue, unread: true, updates: ['commented'], reminder: { dueAt: at(-2 * DAY), isDue: true, leavesAt: null } }),
    thread('soon', 'Support a second account', 105, { ...issue, reminder: { dueAt: at(5 * HOUR), isDue: false, leavesAt: null } }),
    thread('later', 'Move the settings page to the new layout and remove the old one', 106, { unread: true, reminder: { dueAt: at(20 * DAY), isDue: false, leavesAt: null } }),
    thread('seen', 'Update the release notes template', 107, { subjectState: 'merged', reminder: { dueAt: at(-3 * DAY), isDue: false, leavesAt: at(5 * DAY - HOUR) } }),
    thread('done-reminder', 'Rename the billing service', 108, { isDone: true, canUnsubscribe: false, reminder: { dueAt: at(2 * DAY), isDue: false, leavesAt: null } }),
    thread('done-bookmark', 'Draft the migration guide', 109, { ...issue, isDone: true, canUnsubscribe: false, bookmarked: true, activityAt: at(-4 * DAY) }),
    thread('no-sub', 'Weekly dependency report', 110, { canUnsubscribe: false, activityAt: at(-9 * DAY) }),
    thread('release', 'v3.2.0', null, { subjectType: 'Release', subjectState: null, authorLogin: null, activityAt: at(-DAY) }),
    thread('advisory', 'Path traversal in the static file handler', null, {
      subjectType: 'RepositoryAdvisory',
      subjectState: null,
      authorLogin: null,
      advisoryId: 'GHSA-xc3f-9p2m-q7wr',
      activityAt: at(-DAY),
      attention: [{ category: 'security-alert', events: [{ id: 'advisory-1', createdAt: at(-DAY) }], latestEventAt: at(-DAY), unread: false, teams: [] }],
    }),
    thread('deployment', 'Deploy to production: octo-dev requested your review', null, {
      subjectType: 'WorkflowRun',
      subjectState: null,
      authorLogin: null,
      reason: 'approval_requested',
      deploymentRun: 'Deploy website #48',
      activityAt: at(-DAY),
      attention: [{ category: 'approval-requested', events: [{ id: 'deployment-1', createdAt: at(-DAY) }], latestEventAt: at(-DAY), unread: false, teams: [] }],
    }),
    thread('long-name', 'Keep the header in view while scrolling', 111, {
      repoFullName: 'international-documentation-group/frontend-component-library-with-examples',
      orgLogin: 'international-documentation-group',
      repoName: 'frontend-component-library-with-examples',
      activityAt: at(-10 * DAY),
    }),
    thread('own-repo', 'Install script fails on a new laptop', 12, { ...issue, repoFullName: 'octo-dev/dotfiles', orgLogin: 'octo-dev', repoName: 'dotfiles', ownerType: 'user', unread: true, activityAt: at(-11 * DAY) }),
    thread('own-repo-2', 'Add a print stylesheet', 7, { repoFullName: 'octo-dev/recipes', orgLogin: 'octo-dev', repoName: 'recipes', ownerType: 'user', activityAt: at(-12 * DAY) }),
    thread('person-repo', 'Fix a broken link in the archive', 31, { repoFullName: 'mona-reads/blog', orgLogin: 'mona-reads', repoName: 'blog', ownerType: 'user', unread: true, activityAt: at(-13 * DAY) }),
  ];
  const state = {
    autoDoneRules: [],
    threads,
    hidden: [
      thread('hidden-pr', 'Bump the parser to version 9', 201, { isDone: true, canUnsubscribe: false, subjectState: 'merged', openedByBot: true, activityAt: at(-6 * DAY) }),
      thread('hidden-issue', 'Search results flicker while typing', 202, { ...issue, isDone: true, subjectState: 'closed', closeReason: 'completed', activityAt: at(-30 * DAY) }),
      thread('hidden-discussion', 'Which date library should we use for the new calendar, and how do we migrate the old one without breaking saved filters?', 203, {
        subjectType: 'Discussion',
        subjectState: null,
        isDone: true,
        activityAt: at(-40 * DAY),
      }),
      // Enough to scroll the Done list.
      ...Array.from({ length: 40 }, (_, index) => thread(`old-${index}`, `Routine update ${index + 1}`, 300 + index, { isDone: true, canUnsubscribe: false, subjectState: 'merged', activityAt: at(-(50 + index) * DAY) })),
    ],
    alertRules: ['bookmarked', 'need-attention', 'your-prs', 'your-issues', 'repositories', 'reminders'].map((key) => ({ scope: 'group', key, enabled: true })).concat([{ scope: 'category', key: 'mention', enabled: true }]),
  };
  const post = (guid, title, kind, age, extra = {}) => ({ guid, source: 'changelog', title, url: `https://github.blog/changelog/${guid}`, publishedAt: at(-age), kind, labels: ['Actions'], read: false, bookmarked: false, done: false, ...extra });
  // Real posts from GitHub's changelog and blog, with made-up ages. Never invent one, because it would show false news about GitHub.
  state.posts = [
    post('2026-11-19-red-hat-enterprise-linux-runner-images-now-generally-available', 'Red Hat Enterprise Linux runner images now generally available', 'Improvement', 3 * HOUR),
    post('2026-11-30-deprecating-redirect-uri-fragments-for-oauth-and-github-apps', 'Deprecating redirect URI fragments for OAuth and GitHub Apps', 'Retired', 5 * HOUR, { labels: ['Application Security'] }),
    post('2026-11-18-customize-github-copilot-for-your-team', 'Customize GitHub Copilot for your team', 'Release', DAY, { labels: ['Copilot'], read: true }),
    post('private-vulnerability-reporting', 'Private vulnerability reporting is reshaping open source security on GitHub', 'Security', 2 * DAY, {
      source: 'blog',
      url: 'https://blog.github.com/security/vulnerability-research/private-vulnerability-reporting-is-reshaping-open-source-security-on-github/',
      labels: [],
    }),
    post('2026-12-01-deprecation-of-org-model-targeting-rules-preview', 'Targeted organization model rules are closing down', 'Retired', 12 * DAY, { labels: ['Enterprise Management Tools', 'Copilot'], read: true }),
  ];
  const idle = { state: 'idle', lastUpdatedAt: at(-60_000), firstSyncLeft: null };
  const stub = { state, calls: [], fail: new Set(), protectedBranches: new Set(), overrides: {}, focused: true, searchDelay: 0, doneDelay: 0 };
  const change = (ids, patch) => {
    const stored = [...state.threads, ...state.hidden];
    const rows = stored.filter((row) => row.notificationIds.some((id) => ids.includes(id)));
    rows.forEach((row) => Object.assign(row, patch(row)));
    const kept = (row) => !row.isDone || row.bookmarked || row.reminder !== null;
    state.threads = stored.filter(kept);
    state.hidden = stored.filter((row) => !kept(row));
    return { threads: structuredClone(rows.filter(kept)), removedRowKeys: rows.filter((row) => !kept(row)).map((row) => row.rowKey) };
  };
  const changePosts = (guids, patch) => state.posts.filter((post) => guids.includes(post.guid)).forEach((post) => Object.assign(post, patch));
  const area = (name) => ({ name: `area: ${name}`, color: 'c5def5' });
  const bug = { name: 'bug', color: 'd73a4a' };
  const regression = { name: 'regression', color: 'b60205' };
  // Labels by thread id: a few, more than the header fits, and some beside a long repository name.
  const labels = {
    plain: [bug, { name: 'good first issue', color: '7057ff' }],
    soon: [
      bug,
      regression,
      { name: 'priority: high', color: '5319e7' },
      { name: 'needs design', color: 'ffffff' },
      { name: 'customer report', color: '0e8a16' },
      ...['billing', 'search', 'sign-in', 'dashboard', 'exports', 'onboarding', 'team settings', 'notification preferences', 'mobile layout', 'calendar', 'reports', 'file uploads', 'keyboard shortcuts', 'webhooks', 'audit log', 'localization'].map(
        area
      ),
    ],
    'long-name': [bug, regression, area('search'), area('dashboard')],
  };
  const entry = (number, title, headRefName, extra = {}) => ({
    number,
    title,
    url: `https://github.com/acme/frontend/pull/${number}`,
    headRefName,
    state: 'open',
    isDraft: false,
    checkStatus: null,
    isCurrent: false,
    blockedByDraft: false,
    autoMerge: false,
    ...extra,
  });
  const stack = (number, currentNumber, entries) => ({
    number,
    url: `https://github.com/acme/frontend/stack/${number}`,
    baseRefName: 'main',
    entries: entries.map((item) => ({ ...item, isCurrent: item.number === currentNumber })),
  });
  const exportStack = [
    entry(125, 'Show the export progress', 'export/progress', { isDraft: true, checkStatus: 'running' }),
    entry(124, 'Add the export button to every report, the dashboard, and the saved searches, and keep the chosen format', 'export/button-on-every-report-dashboard-and-saved-search', { checkStatus: 'failing' }),
    entry(123, 'Add the export endpoint', 'export/endpoint', { checkStatus: 'passing' }),
    entry(122, 'Add the export table', 'export/table', { state: 'merged' }),
  ];
  const invoiceStack = [entry(132, 'Read the invoice totals from the new table', 'invoices/read-totals', { state: 'merged' }), entry(131, 'Create the invoice totals table', 'invoices/totals-table', { state: 'merged' })];
  const settingsStack = [
    entry(142, 'Export to a spreadsheet', 'export/spreadsheet', { state: 'closed' }),
    entry(141, 'Add the export settings page', 'export/settings', { checkStatus: null }),
    entry(140, 'Store the export format', 'export/format', { state: 'merged' }),
  ];
  const menuStack = [entry(152, 'Show unread counts in the menu', 'menu/unread-counts', { isDraft: true, checkStatus: 'passing' }), entry(151, 'Add the menu', 'menu/base', { isDraft: true })];
  const auditStack = [
    entry(163, 'Filter the audit log by person', 'audit/filter', { checkStatus: 'passing', blockedByDraft: true }),
    entry(162, 'Show the audit log', 'audit/page', { blockedByDraft: true }),
    entry(161, 'Record every settings change', 'audit/record', { isDraft: true, checkStatus: 'passing' }),
  ];
  const digestStack = [
    entry(173, 'Let people pause the digest', 'digest/pause', { checkStatus: 'passing' }),
    entry(172, 'Send the weekly digest', 'digest/send', { checkStatus: 'running', autoMerge: true }),
    entry(171, 'Collect the week in one report', 'digest/report', { checkStatus: 'passing', autoMerge: true }),
    entry(170, 'Add the digest table', 'digest/table', { state: 'merged' }),
  ];
  const stacks = {
    'stack-open': stack(7, 123, exportStack),
    'stack-quiet': stack(9, 141, settingsStack),
    'stack-merged': stack(8, 132, invoiceStack),
    'stack-branch': stack(8, 131, invoiceStack),
    'stack-closed': stack(9, 142, settingsStack),
    'stack-draft': stack(10, 152, menuStack),
    'stack-draft-quiet': stack(10, 151, menuStack),
    'stack-blocked': stack(11, 163, auditStack),
    'stack-blocked-quiet': stack(11, 162, auditStack),
    'stack-auto-merge': stack(12, 172, digestStack),
    'stack-above-auto-merge': stack(12, 173, digestStack),
  };
  const run = (name, status, conclusion, isRequired = false) => ({
    name,
    workflowName: status === 'expected' ? null : 'CI',
    event: status === 'expected' ? null : 'pull_request',
    status,
    conclusion,
    startedAt: null,
    completedAt: null,
    url: null,
    isRequired,
  });
  const checkRuns = {
    plain: [run('lint', 'completed', 'success')],
    'stack-draft': [run('lint', 'completed', 'success')],
    'stack-blocked': [run('lint', 'completed', 'success')],
    'stack-open': [run('lint', 'completed', 'success'), run('security scan', 'expected', null, true)],
    'stack-auto-merge': [run('lint', 'completed', 'success'), run('security scan', 'expected', null, true)],
    'stack-above-auto-merge': [run('lint', 'completed', 'success')],
  };
  const branches = {
    seen: { name: 'release-notes', refId: 'ref-seen', repoNameWithOwner: 'acme/frontend' },
    'stack-branch': { name: 'invoices/totals-table', refId: 'ref-stack', repoNameWithOwner: 'acme/frontend' },
  };
  const description = (id) => ({
    type: 'comment',
    id: `${id}-comment`,
    author: null,
    createdAt: at(-3 * HOUR),
    bodyHtml: '<p>This is one step of a larger change.</p>',
    reviewState: null,
    onBehalfOf: [],
    path: null,
    diffHunk: null,
    previousReviewState: null,
    minimized: null,
    edited: null,
    truncated: false,
    children: [],
  });
  const conversation = (id) => {
    const row = [...state.threads, ...state.hidden].find((entry) => entry.id === id);
    const kind = row.subjectType === 'PullRequest' ? 'pullRequest' : row.subjectType === 'Issue' ? 'issue' : 'none';
    return {
      threadId: id,
      kind,
      title: row.title,
      number: row.number,
      state: row.subjectState,
      closeReason: null,
      htmlUrl: `https://github.com/${row.repoFullName}/pull/${row.number}`,
      labels: labels[id] ?? [],
      items: id in stacks ? [description(id)] : [],
      branch: branches[id] ?? null,
      ciRun: null,
      projectEvents: null,
      repliesMissing: false,
      fetchedForUpdatedAt: row.updatedAt,
    };
  };
  const person = (name, status, asCodeOwner = false) => ({ name, avatarUrl: '', status, asCodeOwner });
  const linked = (repo, path, number, title) => ({ state: 'open', isDraft: false, closeReason: null, title, number, url: `https://github.com/${repo}/${path}/${number}` });
  const project = (title, number, status) => ({ title, status, url: `https://github.com/orgs/acme/projects/${number}` });
  // Details by thread id. Every other thread has none.
  const details = {
    plain: {
      reviewers: [person('mona-reads', 'approved'), person('hubot', 'changesRequested'), person('monalisa', 'commented'), person('octocat', 'awaiting'), person('code-owner', 'awaiting', true), { ...person('frontend', 'awaiting'), avatarUrl: null }],
      linkedItems: [linked('acme/api', 'issues', 105, 'Support a second account')],
      branches: { base: 'main', head: 'date-picker/keyboard-support' },
    },
    soon: {
      assignees: [{ login: 'octo-dev', avatarUrl: '' }],
      projects: [project('Roadmap', 1, 'In Progress')],
      milestone: { title: 'v3.3', url: 'https://github.com/acme/api/milestone/4' },
      linkedItems: [linked('acme/frontend', 'pull', 101, 'Add keyboard support to the date picker')],
    },
  };
  const threadDetails = ({ threadId }) => {
    const found = { reviewers: [], assignees: [], projects: [], milestone: null, linkedItems: [], branches: null, ...details[threadId] };
    const setting = (stub.overrides.get_read_project_changes ?? reads.get_read_project_changes)();
    return structuredClone({ ...found, projects: setting.enabled ? found.projects : null });
  };
  const writes = {
    save_auto_done_rule: ({ conditions }) => {
      const rule = { id: state.autoDoneRules.length + 1, enabled: true, conditions };
      state.autoDoneRules.push(rule);
      return { kind: 'saved', rule: structuredClone(rule) };
    },
    delete_auto_done_rule: ({ id }) => {
      state.autoDoneRules = state.autoDoneRules.filter((rule) => rule.id !== id);
    },
    mark_read: ({ ids }) => change(ids, () => ({ unread: false, updates: [] })),
    mark_unread: ({ ids }) => change(ids, () => ({ unread: true })),
    mark_done: ({ ids }) => change(ids, () => ({ isDone: true, canUnsubscribe: false })),
    subscribe: ({ ids }) => change(ids, () => ({ unsubscribed: false })),
    unsubscribe: ({ ids }) => change(ids, () => ({ unsubscribed: true })),
    delete_merged_branches: ({ threadIds }) => {
      const refused = state.threads
        .filter((row) => threadIds.includes(row.id) && stub.protectedBranches.has(row.id))
        .map((row) => ({ threadId: row.id, owner: row.orgLogin, repo: row.repoName, branch: `fix/${row.id}`, reason: { kind: 'protected' } }));
      change(threadIds, () => ({ branchDeletable: false }));
      stub.emit('inbox-changed', { source: 'userAction' });
      return { deleted: threadIds.filter((id) => !stub.protectedBranches.has(id)), alreadyGone: [], refused, skipped: [], stopped: null, notTried: [] };
    },
    set_bookmarked: ({ ids, bookmarked }) => change(ids, () => ({ bookmarked })),
    set_reminder: ({ ids, dueAt }) => change(ids, () => ({ reminder: { dueAt, isDue: false, leavesAt: null } })),
    remove_reminder: ({ ids }) => change(ids, () => ({ reminder: null })),
    mark_reminder_seen: ({ ids }) => change(ids, (row) => (row.reminder?.isDue ? { reminder: { ...row.reminder, isDue: false, leavesAt: at(7 * DAY) } } : {})),
    set_alert_rules: ({ rules }) => {
      state.alertRules = state.alertRules.map((rule) => rules.find((next) => next.scope === rule.scope && next.key === rule.key) ?? rule);
    },
    set_news_read: ({ guids, read }) => changePosts(guids, { read }),
    set_news_bookmarked: ({ guids, bookmarked }) => changePosts(guids, { bookmarked }),
    mark_news_done: ({ guids }) => changePosts(guids, { done: true, read: true }),
    mark_news_seen: () => null,
    replace_webview: () => null,
    copy_github_link: () => null,
    copy_link: () => null,
    open_link: () => null,
    open_on_github: () => null,
  };
  // Follows the rules of src-tauri/src/db/thread_search.rs.
  const suggest = (stored, text, level) => {
    if (level?.repo || (!level && text === '')) {
      return [];
    }
    const slash = level ? -1 : text.indexOf('/');
    const owner = level?.owner ?? (slash === -1 ? null : text.slice(0, slash));
    const prefix = text.slice(slash + 1).toLowerCase();
    const named = new Map();
    for (const row of stored) {
      const [rowOwner, repo] = row.repoFullName.split('/');
      if (owner !== null && rowOwner.toLowerCase() !== owner.toLowerCase()) {
        continue;
      }
      named.set(row.repoFullName, { name: repo, level: { owner: rowOwner, repo } });
      if (owner === null) {
        named.set(rowOwner, { name: rowOwner, level: { owner: rowOwner, repo: null } });
      }
    }
    const found = [...named]
      .filter(([, entry]) => entry.name.toLowerCase().startsWith(prefix))
      .sort(([a, x], [b, y]) => (y.name.toLowerCase() === prefix) - (x.name.toLowerCase() === prefix) || a.localeCompare(b))
      .map(([, entry]) => entry.level);
    return level && text === '' ? found : found.slice(0, 3);
  };
  const search = ({ query, level }) => {
    const text = query.trim();
    const stored = [...state.threads, ...state.hidden];
    const link = text.match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)(?:#|\/(?:issues|pull|discussions)\/)(\d+)/);
    const inRepo = level?.repo ? text.match(/^#(\d+)$/) : null;
    const named = link ? [link[1], link[2]] : inRepo ? [`${level.owner}/${level.repo}`, inRepo[1]] : null;
    const words = text.toLowerCase().split(/\s+/);
    const inLevel = (row) => !level || row.repoFullName === `${level.owner}/${level.repo}` || (level.repo === null && row.repoFullName.startsWith(`${level.owner}/`));
    const matches = named
      ? (row) => row.repoFullName === named[0] && row.number === Number(named[1])
      : (row) => inLevel(row) && (text !== '' || Boolean(level?.repo)) && words.every((word) => row.title.toLowerCase().includes(word) || String(row.number) === word.replace(/^#/, ''));
    const threads = stored.filter(matches).sort((a, b) => a.isDone - b.isDone || (a.activityAt < b.activityAt ? 1 : -1));
    const qualifier = level ? (level.repo ? `repo:${level.owner}/${level.repo} ` : `user:${level.owner} `) : '';
    const github = named ? { url: `https://github.com/${named[0]}/issues/${named[1]}`, item: `${named[0]}#${named[1]}` } : { url: `https://github.com/search?type=issues&q=${encodeURIComponent((qualifier + text).trim())}`, item: null };
    const suggestions = named ? [] : suggest(stored, text, level);
    return new Promise((resolve) => setTimeout(() => resolve({ threads: structuredClone(threads.slice(0, 20)), github, suggestions }), stub.searchDelay));
  };
  const reads = {
    search_threads: search,
    list_done_threads: () => {
      const rows = [...state.threads, ...state.hidden].filter((row) => row.isDone).sort((a, b) => (a.activityAt < b.activityAt ? 1 : -1));
      return new Promise((resolve) => setTimeout(() => resolve(structuredClone(rows)), stub.doneDelay));
    },
    get_launch_state: () => 'ready',
    get_saved_view: () => null,
    get_session: () => ({ status: 'signedIn', account: { id: 1, login: 'octo-dev', name: 'Octo Dev', avatarUrl: '' }, authMethod: 'oauth', tokenExpiresAt: null, mockMode: true }),
    get_inbox: () => ({ threads: structuredClone(state.threads), sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }),
    get_news: () => ({ posts: structuredClone(state.posts.filter((post) => !post.done || post.bookmarked)), hasUnseen: false, lastCheck: null }),
    get_news_post_body: () => '<p>A sample post body.</p>',
    get_github_status: () => null,
    get_app_update: () => ({ currentVersion: '0.7.0', ready: null }),
    download_app_update: () => Promise.reject({ kind: 'noNewerVersion' }),
    get_alert_rules: () => structuredClone(state.alertRules),
    get_cached_conversation: () => null,
    fetch_conversation: ({ threadId }) => ({ kind: 'full', conversation: conversation(threadId) }),
    fetch_pr_checks: ({ threadId }) => {
      const checks = checkRuns[threadId] ?? [];
      return {
        state: checks.length > 0 ? 'success' : null,
        headRefOid: '0'.repeat(40),
        mergeConflicts: false,
        autoMerge: threadId === 'auto-merge' || threadId === 'stack-auto-merge',
        checks,
        totalCount: checks.length,
        checksUrl: '',
        conversationOutdated: false,
        stack: stacks[threadId] ?? null,
      };
    },
    fetch_thread_details: threadDetails,
    fetch_comment_revisions: () => ({ revisions: [], hasOriginal: false }),
    get_read_project_changes: () => ({ enabled: false, turnedOffByApp: false, scopeStatus: 'missing' }),
    get_auto_done_rules: () => structuredClone(state.autoDoneRules),
    get_auto_done_choices: () => ({ labels: [], repositories: [], owners: [], authors: [] }),
    queued_action_count: () => 0,
    set_zoom: () => undefined,
    count_auto_done_matches: () => 2,
    check_auto_done_overlaps: () => [],
  };
  const callbacks = new Map();
  const listeners = new Map();
  let nextId = 1;
  stub.emit = (event, payload) => (listeners.get(event) ?? []).forEach((id) => callbacks.get(id)?.({ event, id, payload }));
  window.__stub = stub;
  window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: 'macos', os_type: 'macos', family: 'unix', eol: '\n', version: '15.0', arch: 'aarch64', exe_extension: '' };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    convertFileSrc: (path) => path,
    transformCallback: (callback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (command, args) => {
      if (command === 'plugin:event|listen') {
        listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
        return args.handler;
      }
      if (command === 'plugin:event|unlisten') {
        listeners.set(
          args.event,
          (listeners.get(args.event) ?? []).filter((id) => id !== args.eventId)
        );
        return null;
      }
      if (command === 'plugin:window|is_focused' || command === 'plugin:window|is_visible') {
        return command === 'plugin:window|is_visible' || stub.focused;
      }
      if (stub.fail.has(command)) {
        throw new Error(`Stubbed failure of ${command}`);
      }
      if (command in stub.overrides) {
        return stub.overrides[command](args ?? {}) ?? null;
      }
      if (command in writes) {
        stub.calls.push({ command, args });
        return writes[command](args) ?? null;
      }
      return command in reads ? reads[command](args ?? {}) : null;
    },
  };
  try {
    localStorage.setItem('gitthreads:single-key-shortcuts', 'true');
  } catch {
    // The blank page before the first navigation has no storage.
  }
})();
