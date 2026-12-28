export interface NewsPost {
  title: string;
  link: string;
  guid: string;
  publishedAt: string;
  type: 'Release' | 'Improvement' | 'Announcement' | 'Retired';
  labels: string[];
  /** HTML. */
  body: string;
}

/**
 * Real posts from GitHub's changelog, newest first. The text is GitHub's, copied word for word from its feed. Never write a post by hand: a made-up one would show false news about GitHub.
 * A body is the start of the post, or a few passages from it. A new account loads only the first page, so the first ten cover every type, an image, and a video.
 */
export const NEWS_POSTS: NewsPost[] = [
  {
    title: 'Automations cron trigger and more in Copilot for JetBrains',
    link: 'https://blog.github.com/changelog/2026-12-24-automations-cron-trigger-and-more-in-copilot-for-jetbrains/',
    guid: 'https://github.blog/changelog/2026-12-24-automations-cron-trigger-and-more-in-copilot-for-jetbrains',
    publishedAt: '2026-12-24T19:35:18Z',
    type: 'Release',
    labels: ['Copilot'],
    body: '<p>This update brings inline chat handoff, more scheduling options for automations, and new ways to start remote sessions in GitHub Copilot for JetBrains. It also adds MCP elicitation support and lets you exclude internal hosts from the custom HTTP proxy.</p>',
  },
  {
    title: 'Email notification fixes on github.com',
    link: 'https://blog.github.com/changelog/2026-12-21-email-notification-fixes-on-github-com/',
    guid: 'https://github.blog/changelog/2026-12-21-email-notification-fixes-on-github-com',
    publishedAt: '2026-12-21T22:29:48Z',
    type: 'Improvement',
    labels: ['Community Engagement'],
    body: '<p>We’ve fixed several issues affecting notification emails on github.com, including updating email headers and the "Pull Request pushes" email setting.</p>',
  },
  {
    title: 'GitHub Apps now trust Actions workflows as credentials',
    link: 'https://blog.github.com/changelog/2026-12-18-github-apps-now-trust-actions-workflows-as-credentials/',
    guid: 'https://github.blog/changelog/2026-12-18-github-apps-now-trust-actions-workflows-as-credentials',
    publishedAt: '2026-12-18T19:13:01Z',
    type: 'Release',
    labels: ['Actions', 'Ecosystem and Accessibility', 'Application Security'],
    body: '<p>As part of our continued efforts to strengthen GitHub Actions security, GitHub Apps introduced workload federation support for GitHub Actions workflows, now in public preview. A trusted workflow can use its OpenID Connect (OIDC) token as a federated credential to authenticate as an app, reducing the need to store and rotate static GitHub credentials in Actions secrets.</p>',
  },
  {
    title: 'GitHub Copilot is now generally available in Xcode',
    link: 'https://blog.github.com/changelog/2026-12-16-github-copilot-in-xcode-now-in-stable-ga/',
    guid: 'https://github.blog/changelog/2026-12-16-github-copilot-in-xcode-now-in-stable-ga',
    publishedAt: '2026-12-17T01:09:56Z',
    type: 'Release',
    labels: ['Copilot'],
    body: `<p>With Xcode 27.3, you can use GitHub Copilot directly in Xcode's built-in coding assistant without installing a beta version of Xcode. This integration brings Copilot's agentic coding capabilities into your native Xcode workflow, helping you write code, explore your codebase, and make changes across files.</p>
<p><video src="https://blog.github.com/media/changelog/github-copilot-in-xcode-now-in-stable-ga/xcode-v3-copilot.mp4#t=0.001" aria-label="Selecting GitHub Copilot in Xcode and using it to add charts" controls muted loop playsinline preload="metadata" data-autoplay=""></video></p>`,
  },
  {
    title: 'Pull request artifacts are now in public preview',
    link: 'https://blog.github.com/changelog/2026-12-15-pull-request-artifacts-public-preview/',
    guid: 'https://github.blog/changelog/2026-12-15-pull-request-artifacts-public-preview',
    publishedAt: '2026-12-15T15:42:40Z',
    type: 'Release',
    labels: ['Collaboration Tools'],
    body: '<p>Pull requests now have an <strong>Artifacts</strong> tab, a dedicated place for people, apps, and agents to attach analysis, demos, and other kinds of interactive evidence about a change. Pull request artifacts are now available in public preview.</p>',
  },
  {
    title: 'npm to end direct publishing with bypass-2FA tokens',
    link: 'https://blog.github.com/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga/',
    guid: 'https://github.blog/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga',
    publishedAt: '2026-12-14T20:10:38Z',
    type: 'Retired',
    labels: ['Supply Chain Security'],
    body: `<p>npm is targeting <strong>February 28, 2027</strong>, to end direct publishing with granular access tokens (GATs) that bypass two-factor authentication (2FA). When the change takes effect, npm will automatically expire all bypass-2FA GATs with direct-publishing access.</p>
<p>If your workflow uses one of these tokens, switch to <a href="https://docs.npmjs.com/trusted-publishers">trusted publishing</a> to keep publishing directly from CI. Alternatively, your workflow can use a new bypass-2FA GAT for <a href="https://docs.npmjs.com/staged-publishing">staged publishing</a>, where a maintainer approves each release with 2FA. Direct publishing with 2FA remains available.</p>
<p>See the <a href="https://github.com/orgs/community/discussions/215216">npm migration roadmap in GitHub Community</a> for planned improvements to staged and trusted publishing and to share migration blockers.</p>`,
  },
  {
    title: 'Decision models in GitHub Copilot',
    link: 'https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/',
    guid: 'https://github.blog/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk',
    publishedAt: '2026-12-12T20:14:56Z',
    type: 'Release',
    labels: ['Copilot', 'CLI', 'Models'],
    body: `<p>You can now programmatically use decision models in public preview in the Copilot SDK and noninteractive GitHub Copilot CLI.</p>
<p>Agents and automation workflows often need fast classification or routing calls (e.g., checking whether an issue needs escalation, picking a tool or workflow, scoring an output) without spending a full chat turn. Decision models answer structured yes-no, multiple-choice, and scoring questions with probabilities for each answer in a single pass.</p>
<h2 id="how-to-use-decision-models" tabindex="-1"><span id="h-how-to-use-decision-models"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/#how-to-use-decision-models">How to use decision models<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>
<ul>
<li><strong>Copilot SDK:</strong> Use the <code>decisions.ask</code> RPC across any Copilot SDK to ask up to 32 structured questions over shared context in one request, and discover available decision models (including <code>gpt-6-luna-decisions</code> and <code>microsoft-decision-1-1</code>) with <code>models.list</code>.</li>
<li><strong>GitHub Copilot CLI (noninteractive):</strong> Invoke decision models headlessly through <code>copilot -p</code> using the <code>--decision</code> option (boolean or multiple-choice) with piped standard input as shared context, returning concise text or JSONL output for scripts, skills, and workflows.</li>
</ul>
<h2 id="availability" tabindex="-1"><span id="h-availability"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-12-decision-models-in-github-copilot-cli-and-sdk/#availability">Availability<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>
<p>Decision models are available in public preview across all GitHub Copilot plans in the Copilot SDK and noninteractive Copilot CLI. They are not available in interactive clients or model pickers.</p>
<p>Get started with the <a href="https://github.com/microsoft/copilot-sdk">Copilot SDK documentation</a>.</p>`,
  },
  {
    title: 'Programmatic tool calling in GitHub Copilot',
    link: 'https://blog.github.com/changelog/2026-12-10-programmatic-tool-calling-in-github-copilot/',
    guid: 'https://github.blog/changelog/2026-12-10-programmatic-tool-calling-in-github-copilot',
    publishedAt: '2026-12-10T19:34:24Z',
    type: 'Release',
    labels: ['Copilot', 'CLI'],
    body: `<p>You can now opt in to programmatic tool calling in GitHub Copilot CLI, the GitHub Copilot app, Visual Studio Code, and the Copilot SDK, available in public preview.</p>
<p>Instead of returning to the model after every individual tool call, the model can write a short JavaScript program that Copilot runs through the <code>run_program</code> tool to chain dependent calls, loop over items, filter large outputs, and return only the final result. Fewer model round trips mean faster multi-step tasks, less noise in your context window, and lower token spend on predictable workflows.</p>
<p><video src="https://blog.github.com/media/changelog/programmatic-tool-calling-in-github-copilot/programmatic-tool-calling.mp4" poster="https://blog.github.com/media/changelog/programmatic-tool-calling-in-github-copilot/programmatic-tool-calling-poster.png" aria-label="Narrated walkthrough of programmatic tool calling in GitHub Copilot" controls playsinline preload="metadata"></video></p>
<h2 id="how-it-works" tabindex="-1"><span id="h-how-it-works"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-10-programmatic-tool-calling-in-github-copilot/#how-it-works">How it works<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>
<p>Programs run locally in a restricted JavaScript environment built into the Copilot runtime, with no direct access to your filesystem, network, or shell outside Copilot's existing tools. Every program and every tool call it invokes still goes through your normal permission prompts, hooks, and sandbox settings.</p>
<h2 id="opt-in" tabindex="-1"><span id="h-opt-in"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-10-programmatic-tool-calling-in-github-copilot/#opt-in">Opt in<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>
<p>Programmatic tool calling is off by default during public preview:</p>
<ul>
<li><strong>GitHub Copilot CLI</strong> (v1.0.123+): Run <code>/settings programmaticToolCalling on</code> (or toggle <code>programmaticToolCalling</code> under <strong>Behavior</strong> in <code>/settings</code>), then restart Copilot CLI.</li>
<li><strong>GitHub Copilot app</strong> (v1.7.0+): Enable <strong>Programmatic tool calling</strong> under <strong>Settings</strong> → <strong>Experimental</strong> (applies to new sessions).</li>
<li><strong>Visual Studio Code</strong> (v1.150.0+): Enable <code>chat.copilot.programmaticToolCalling.enabled</code> in Settings (applies to new and resumed sessions).</li>
<li><strong>Copilot SDK</strong> (v2.0.11+): Set <code>tools.programmaticToolCalling.enabled</code> to <code>true</code> in your session options.</li>
</ul>
<h2 id="availability" tabindex="-1"><span id="h-availability"></span><a class="heading-link" href="https://blog.github.com/changelog/2026-12-10-programmatic-tool-calling-in-github-copilot/#availability">Availability<span class="heading-link-symbol" aria-hidden="true"></span></a></h2>
<p>Programmatic tool calling is available in public preview for all GitHub Copilot plans, off by default. On Copilot Business and Copilot Enterprise, access follows your organization's existing Copilot policies.</p>
<p>For more information, see <a href="https://docs.github.com/copilot/concepts/prompting-and-context/programmatic-tool-calling">Programmatic tool calling for GitHub Copilot</a>.</p>`,
  },
  {
    title: 'View and remove organization access to your npm packages',
    link: 'https://blog.github.com/changelog/2026-12-10-view-and-remove-organization-access-to-your-npm-packages/',
    guid: 'https://github.blog/changelog/2026-12-10-view-and-remove-organization-access-to-your-npm-packages',
    publishedAt: '2026-12-10T17:57:14Z',
    type: 'Improvement',
    labels: ['Supply Chain Security'],
    body: `<p>You can now view and remove organization access from a new Organizations section in your package settings on <a href="https://www.npmjs.com/">npmjs.com</a>. This section is available if you maintain an npm package and have access granted directly to your account, not only through an organization's teams.</p>
<p>You can share your package with multiple organizations, and those organizations can maintain it. Organization access remains in place even when an organization’s teams have no members. The new section makes these relationships visible and lets you remove organizations that should no longer have access.</p>
<p>As a direct package maintainer, you have equal control over access. Review your Organizations list regularly to keep your package’s access up to date.</p>
<p>Have feedback or questions? Join the conversation in the <a href="https://github.com/orgs/community/discussions/categories/npm">npm community discussions</a>.</p>
<p><img src="https://blog.github.com/media/changelog/view-and-remove-organization-access-to-your-npm-packages/image-1.jpg" alt="social"></p>`,
  },
  {
    title: 'Billing usage report API limited to the past 24 months',
    link: 'https://blog.github.com/changelog/2026-12-02-billing-usage-report-api-limited-to-the-past-24-months/',
    guid: 'https://github.blog/changelog/2026-12-02-billing-usage-report-api-limited-to-the-past-24-months',
    publishedAt: '2026-12-02T16:31:54Z',
    type: 'Announcement',
    labels: ['Account Management', 'Enterprise Management Tools'],
    body: '<p>Starting January 1, 2027, the <a href="https://docs.github.com/rest/billing/usage">Get billing usage report</a> REST API endpoints return only data from the past 24 months. This matches the retention of the other billing usage report endpoints, such as the AI credit and premium request usage reports.</p>',
  },
  {
    title: 'Targeted organization model rules are closing down',
    link: 'https://blog.github.com/changelog/2026-12-01-deprecation-of-org-model-targeting-rules-preview/',
    guid: 'https://github.blog/changelog/2026-12-01-deprecation-of-org-model-targeting-rules-preview',
    publishedAt: '2026-12-01T22:10:45Z',
    type: 'Retired',
    labels: ['Enterprise Management Tools', 'Copilot'],
    body: '<p>We are closing down the preview of targeted organization model rules for Copilot Business and Copilot Enterprise on github.com and GHE.com. Support for Copilot targeted model rules ends on January 12, 2027.</p>',
  },
  {
    title: 'The GitHub command palette, rebuilt',
    link: 'https://blog.github.com/changelog/2026-12-01-a-rebuilt-command-palette-is-now-generally-available/',
    guid: 'https://github.blog/changelog/2026-12-01-a-rebuilt-command-palette-is-now-generally-available',
    publishedAt: '2026-12-01T20:08:10Z',
    type: 'Release',
    labels: ['Ecosystem and Accessibility'],
    body: "<p>GitHub's command palette has been rebuilt from the ground up, and it's now generally available. After five years in feature preview, the rebuilt palette brings keyboard-first navigation and search to everyone, along with fixes for long-standing accessibility barriers.</p>",
  },
  {
    title: 'Deprecating redirect URI fragments for OAuth and GitHub Apps',
    link: 'https://blog.github.com/changelog/2026-11-30-deprecating-redirect-uri-fragments-for-oauth-and-github-apps/',
    guid: 'https://github.blog/changelog/2026-11-30-deprecating-redirect-uri-fragments-for-oauth-and-github-apps',
    publishedAt: '2026-11-30T23:04:03Z',
    type: 'Retired',
    labels: ['Application Security'],
    body: '<p>Starting February 1, 2027, GitHub will reject OAuth authorization requests that use a redirect URI containing a URL fragment. If your app’s callback URL includes a fragment, remove it now to avoid disruption.</p>',
  },
  {
    title: 'npm batch approval releases for staged packages',
    link: 'https://blog.github.com/changelog/2026-11-30-npm-batch-approval-releases-for-staged-packages/',
    guid: 'https://github.blog/changelog/2026-11-30-npm-batch-approval-releases-for-staged-packages',
    publishedAt: '2026-11-30T17:36:51Z',
    type: 'Release',
    labels: ['Supply Chain Security'],
    body: '<p>npm’s Staged Publishing Plans let package maintainers bundle multiple staged versions—up to one version per package—into a single grouped batch and release them together under one two-factor authentication (2FA) approval. Instead of approving each version separately, a multi-package monorepo release now requires just one approval, bound to the exact set of packages and versions shown at the time of approval.</p>',
  },
  {
    title: 'Issue statuses and repository boards are in public preview',
    link: 'https://blog.github.com/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview/',
    guid: 'https://github.blog/changelog/2026-11-23-issue-statuses-and-repository-boards-are-in-public-preview',
    publishedAt: '2026-11-23T20:37:11Z',
    type: 'Release',
    labels: ['Projects and Issues'],
    body: '<p>Open or closed doesn’t always tell you where an issue stands. You can now use more specific statuses to give your team and agents shared context about what’s in flight and what to work on next, then visualize your progress with repository boards.</p>',
  },
  {
    title: 'Red Hat Enterprise Linux runner images now generally available',
    link: 'https://blog.github.com/changelog/2026-11-19-red-hat-enterprise-linux-runner-images-now-generally-available/',
    guid: 'https://github.blog/changelog/2026-11-19-red-hat-enterprise-linux-runner-images-now-generally-available',
    publishedAt: '2026-11-19T18:48:46Z',
    type: 'Improvement',
    labels: ['Actions'],
    body: '<p>Red Hat Enterprise Linux (RHEL) 9 and RHEL 10 images for GitHub-hosted larger runners are now generally available. Originally introduced in <a href="https://github.blog/changelog/2026-06-24-red-hat-enterprise-linux-runner-images-are-now-in-public-preview/">public preview</a> in June 2026 in partnership with Red Hat, these images are now fully supported for production workflows in GitHub Actions.</p>',
  },
  {
    title: 'Wait for pull request events with GitHub CLI',
    link: 'https://blog.github.com/changelog/2026-11-18-wait-for-pull-request-events-with-github-cli/',
    guid: 'https://github.blog/changelog/2026-11-18-wait-for-pull-request-events-with-github-cli',
    publishedAt: '2026-11-19T00:00:13Z',
    type: 'Release',
    labels: ['Client Apps', 'Ecosystem and Accessibility'],
    body: '<p>GitHub CLI now supports <a href="https://github.blog/changelog/2026-11-17-github-event-streams-is-now-in-preview?utm_source=gh-cli-event-streams-changelog&#x26;utm_medium=changelog&#x26;utm_campaign=gh-cli-event-streams-nov-2026">GitHub Event Streams</a>. With <a href="https://github.com/cli/cli/releases/tag/v2.105.0"><code>gh</code> v2.105.0</a>, you and your agents can wait for a pull request to change with a single command instead of polling it in a loop.</p>',
  },
  {
    title: 'Customize GitHub Copilot for your team',
    link: 'https://blog.github.com/changelog/2026-11-18-customize-github-copilot-for-your-team/',
    guid: 'https://github.blog/changelog/2026-11-18-customize-github-copilot-for-your-team',
    publishedAt: '2026-11-18T16:00:13Z',
    type: 'Release',
    labels: ['Copilot'],
    body: '<p>You can now share the GitHub Copilot plugins your team relies on without asking every member to repeat the same setup. Team customizations are generally available for organization teams.</p>',
  },
  {
    title: 'GitHub Copilot app, Microsoft Ignite releases',
    link: 'https://blog.github.com/changelog/2026-11-17-github-copilot-app-microsoft-ignite-releases/',
    guid: 'https://github.blog/changelog/2026-11-17-github-copilot-app-microsoft-ignite-releases',
    publishedAt: '2026-11-17T18:03:42Z',
    type: 'Release',
    labels: ['Copilot'],
    body: '<p>Copilot is most useful when it can work where you do. The GitHub Copilot app now supports your Azure DevOps repositories, your GitHub Enterprise Server instance, and the browser you’re already signed in to.</p>',
  },
];
