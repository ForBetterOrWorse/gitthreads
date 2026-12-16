export type ChangelogType = 'Release' | 'Improvement' | 'Announcement' | 'Retired';

export interface ChangelogPost {
  /** How many days before the request the post was published. */
  daysAgo: number;
  hour: number;
  type: ChangelogType;
  products: string[];
  slug: string;
  title: string;
  summary: string;
  media?: 'image' | 'video';
}

/** Newest first. The spread past 30 days lets the app's cutoff be reached. */
export const CHANGELOG_POSTS: ChangelogPost[] = [
  {
    daysAgo: 0,
    hour: 16,
    type: 'Release',
    products: ['Copilot'],
    slug: 'copilot-agent-mode-in-the-cli',
    title: 'Copilot agent mode is now available in the CLI',
    summary: 'Copilot can now plan and run multi-step tasks from your terminal.',
    media: 'video',
  },
  { daysAgo: 1, hour: 18, type: 'Improvement', products: ['Actions'], slug: 'actions-faster-cache-restores', title: 'Faster cache restores in GitHub Actions', summary: 'Cache restores for large dependency folders now finish up to twice as fast.' },
  {
    daysAgo: 2,
    hour: 15,
    type: 'Release',
    products: ['Supply Chain Security'],
    slug: 'dependabot-grouped-security-updates',
    title: 'Dependabot grouped security updates are generally available',
    summary: 'Dependabot can open a single pull request for several security fixes.',
    media: 'image',
  },
  { daysAgo: 3, hour: 20, type: 'Improvement', products: [], slug: 'pull-request-files-changed-polish', title: 'Small polish for the pull request files changed tab', summary: 'The file tree is easier to scan and keeps its scroll position.' },
  {
    daysAgo: 4,
    hour: 17,
    type: 'Release',
    products: ['Code Search', 'Copilot', 'VS Code'],
    slug: 'code-search-ask-copilot',
    title: 'Ask Copilot about your search results in Code Search',
    summary: 'Open a chat from any search result and ask follow-up questions about the code.',
  },
  {
    daysAgo: 5,
    hour: 16,
    type: 'Announcement',
    products: ['Copilot'],
    slug: 'copilot-premium-requests-billing',
    title: 'Upcoming changes to Copilot premium request billing',
    summary: 'Premium requests will be billed monthly per user starting next billing cycle.',
  },
  { daysAgo: 6, hour: 14, type: 'Retired', products: ['Actions'], slug: 'actions-ubuntu-20-04-runner-retired', title: 'The Ubuntu 20.04 runner image is retired', summary: 'Workflows that still use ubuntu-20.04 will no longer start.' },
  { daysAgo: 7, hour: 19, type: 'Release', products: ['CLI'], slug: 'github-cli-2-65-release', title: 'GitHub CLI 2.65 adds gh agent-task', summary: 'The new command lists and follows Copilot coding agent sessions.' },
  { daysAgo: 8, hour: 16, type: 'Improvement', products: ['Issues'], slug: 'issues-sub-issue-progress', title: 'Sub-issue progress now shows on project boards', summary: 'Board cards show how many sub-issues are done.', media: 'image' },
  {
    daysAgo: 10,
    hour: 15,
    type: 'Release',
    products: ['Supply Chain Security'],
    slug: 'secret-scanning-new-patterns',
    title: 'Secret scanning adds 40 new token patterns',
    summary: 'New partner patterns are scanned by default on public repositories.',
  },
  { daysAgo: 11, hour: 21, type: 'Retired', products: [], slug: 'legacy-webhook-secret-header-retired', title: 'The legacy webhook signature header is retired', summary: 'Use X-Hub-Signature-256 instead of X-Hub-Signature.' },
  {
    daysAgo: 12,
    hour: 18,
    type: 'Announcement',
    products: ['Packages'],
    slug: 'npm-access-token-lifetimes',
    title: 'npm access tokens will expire after 90 days',
    summary: 'New granular tokens get a 90-day maximum lifetime, and classic tokens stop working.',
    media: 'image',
  },
  {
    daysAgo: 13,
    hour: 14,
    type: 'Improvement',
    products: ['Copilot'],
    slug: 'copilot-code-review-faster',
    title: 'Copilot code review now returns results faster',
    summary: 'Reviews on pull requests under 500 lines typically finish in under a minute.',
  },
  {
    daysAgo: 14,
    hour: 18,
    type: 'Release',
    products: ['Actions', 'Packages'],
    slug: 'actions-artifact-attestations-ga',
    title: 'Artifact attestations for Actions and Packages are generally available',
    summary: 'Sign build provenance for your artifacts with one workflow step.',
  },
  { daysAgo: 16, hour: 17, type: 'Improvement', products: ['Codespaces'], slug: 'codespaces-prebuild-status', title: 'Prebuild status is visible in the Codespaces list', summary: 'See at a glance which branches have a ready prebuild.' },
  {
    daysAgo: 18,
    hour: 16,
    type: 'Release',
    products: ['Copilot'],
    slug: 'copilot-custom-instructions-per-folder',
    title: 'Copilot supports custom instructions per folder',
    summary: 'Add instruction files next to your code to guide Copilot in that folder.',
  },
  { daysAgo: 19, hour: 20, type: 'Retired', products: ['Packages'], slug: 'container-registry-docker-v1-retired', title: 'Docker image manifest v1 support is retired', summary: 'Push images with manifest v2 or OCI to keep using the registry.' },
  { daysAgo: 21, hour: 15, type: 'Improvement', products: ['Code Search'], slug: 'code-search-regex-highlighting', title: 'Regex matches are highlighted in Code Search', summary: 'Capture groups now show up in the result preview.' },
  { daysAgo: 22, hour: 19, type: 'Release', products: ['CLI'], slug: 'github-cli-2-64-release', title: 'GitHub CLI 2.64 is available', summary: 'This release adds attestation verification for local files.' },
  { daysAgo: 24, hour: 14, type: 'Release', products: ['Issues', 'Projects'], slug: 'projects-saved-views-sharing', title: 'Share saved views in Projects', summary: 'Copy a link to any saved view and teammates open it as you left it.' },
  { daysAgo: 26, hour: 18, type: 'Announcement', products: [], slug: 'notifications-bulk-actions', title: 'Bulk actions in the notifications inbox', summary: 'Select several notifications and mark them done in one step.' },
  { daysAgo: 28, hour: 16, type: 'Release', products: ['Supply Chain Security'], slug: 'dependency-graph-sbom-export', title: 'Export an SBOM for any repository', summary: 'Download an SPDX file from the dependency graph page.' },
  { daysAgo: 31, hour: 17, type: 'Improvement', products: ['Actions'], slug: 'actions-larger-runner-metrics', title: 'Usage metrics for larger runners', summary: 'See minutes and queue time for each runner group.' },
  { daysAgo: 33, hour: 15, type: 'Retired', products: ['Copilot'], slug: 'copilot-legacy-model-retired', title: 'An older Copilot chat model is retired', summary: 'Chats that used it switch to the default model.' },
  { daysAgo: 35, hour: 19, type: 'Release', products: ['Codespaces'], slug: 'codespaces-arm-machines', title: 'Arm machine types in Codespaces', summary: 'Pick an Arm machine when you create a codespace.' },
  { daysAgo: 37, hour: 14, type: 'Improvement', products: ['Pull Requests'], slug: 'merge-queue-batch-size', title: 'Choose the batch size for the merge queue', summary: 'Larger batches mean fewer CI runs for busy branches.' },
  { daysAgo: 40, hour: 16, type: 'Release', products: ['Actions'], slug: 'actions-reusable-workflow-depth', title: 'Reusable workflows can now nest ten levels deep', summary: 'The limit was raised from four to ten levels.' },
];
