export interface BlogSection {
  name: string;
  /** The first path segment of the post's link. */
  path: string;
}

export const AI_AND_ML: BlogSection = { name: 'AI & ML', path: 'ai-and-ml' };
export const SECURITY: BlogSection = { name: 'Security', path: 'security' };
export const ENGINEERING: BlogSection = { name: 'Engineering', path: 'engineering' };
export const OPEN_SOURCE: BlogSection = { name: 'Open source', path: 'open-source' };
export const NEWS_AND_INSIGHTS: BlogSection = { name: 'News & insights', path: 'news-insights' };

export interface BlogPost {
  /** How many days before the request the post was published. */
  daysAgo: number;
  hour: number;
  section: BlogSection;
  slug: string;
  title: string;
  summary: string;
  /** The body after the summary paragraph. */
  body?: string;
}

const COMPARISON_TABLE = `<table>
<thead><tr><th>Model</th><th>Context window</th><th>Latency (p50)</th><th>Latency (p95)</th><th>Tokens per second</th><th>Best for</th></tr></thead>
<tbody>
<tr><td>Fast</td><td>128k</td><td>0.4 s</td><td>1.1 s</td><td>210</td><td>Completions and quick edits</td></tr>
<tr><td>Balanced</td><td>200k</td><td>0.9 s</td><td>2.4 s</td><td>120</td><td>Chat and code review</td></tr>
<tr><td>Deep</td><td>400k</td><td>2.8 s</td><td>7.5 s</td><td>60</td><td>Multi-file refactors and agents</td></tr>
</tbody></table>`;

const CODE_BLOCK = `<p>Start by adding a scheduled workflow. The <code>permissions</code> key keeps the token read-only:</p>
<pre><code>name: nightly-audit
on:
  schedule:
    - cron: '0 3 * * *'
permissions:
  contents: read
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm audit --audit-level=high</code></pre>
<p>Run <code>gh workflow run nightly-audit</code> to try it without waiting for the schedule.</p>`;

const YOUTUBE_EMBED = `<div class="wp-block-embed" data-embed-url="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" data-title="Copilot coding agent in 3 minutes"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" aria-label="Play video: Copilot coding agent in 3 minutes" data-video-play=""><img src="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" alt="Copilot coding agent in 3 minutes"></a></div>`;

/** Newest first. Two pages of ten, so paging can be tried. */
export const BLOG_POSTS: BlogPost[] = [
  {
    daysAgo: 0,
    hour: 15,
    section: AI_AND_ML,
    slug: 'choosing-a-model-for-your-agent',
    title: 'Choosing a model for your coding agent',
    summary: 'Faster models finish sooner, and deeper ones plan better. Here is how to pick.',
    body: COMPARISON_TABLE,
  },
  {
    daysAgo: 1,
    hour: 17,
    section: SECURITY,
    slug: 'audit-your-dependencies-every-night',
    title: 'Audit your dependencies every night with Actions',
    summary: 'A short scheduled workflow catches new advisories before they reach production.',
    body: CODE_BLOCK,
  },
  {
    daysAgo: 2,
    hour: 16,
    section: AI_AND_ML,
    slug: 'copilot-coding-agent-in-three-minutes',
    title: 'The Copilot coding agent in three minutes',
    summary: 'Assign an issue, review the pull request, and merge. A quick tour.',
    body: YOUTUBE_EMBED,
  },
  { daysAgo: 4, hour: 14, section: ENGINEERING, slug: 'how-we-scaled-merge-queue', title: 'How we scaled merge queue to thousands of pull requests a day', summary: 'The queue now batches compatible pull requests and tests them together.' },
  { daysAgo: 5, hour: 18, section: OPEN_SOURCE, slug: 'maintainer-month-recap', title: 'Maintainer Month recap', summary: 'What maintainers told us this year, and what we are changing because of it.' },
  { daysAgo: 6, hour: 13, section: SECURITY, slug: 'secret-scanning-push-protection-update', title: 'Push protection now covers more token types', summary: 'Secret scanning blocks pushes that include newly supported credentials.' },
  { daysAgo: 8, hour: 16, section: NEWS_AND_INSIGHTS, slug: 'the-state-of-open-source-this-year', title: 'The state of open source this year', summary: 'New repositories, new contributors, and where they are building.' },
  { daysAgo: 9, hour: 15, section: AI_AND_ML, slug: 'prompting-for-better-code-review', title: 'Prompting for better code review', summary: 'Three habits that make Copilot review comments more useful.' },
  { daysAgo: 11, hour: 19, section: ENGINEERING, slug: 'rebuilding-the-notifications-pipeline', title: 'Rebuilding the notifications pipeline', summary: 'Fewer duplicates, lower latency, and a simpler retry model.' },
  { daysAgo: 12, hour: 14, section: OPEN_SOURCE, slug: 'funding-open-source-sustainably', title: 'Funding open source sustainably', summary: 'What worked for projects that moved from donations to sponsorships.' },
  { daysAgo: 15, hour: 17, section: SECURITY, slug: 'supply-chain-security-checklist', title: 'A supply chain security checklist for small teams', summary: 'Pin actions, review lockfile changes, and turn on provenance.' },
  { daysAgo: 20, hour: 16, section: NEWS_AND_INSIGHTS, slug: 'github-universe-roundup', title: 'Everything we announced at Universe', summary: 'A roundup of the launches, with links to each one.' },
];
