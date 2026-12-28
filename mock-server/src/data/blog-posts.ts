export interface BlogPost {
  title: string;
  link: string;
  guid: string;
  publishedAt: string;
  /** The section comes first, then loose tags. */
  categories: string[];
  /** HTML. */
  body: string;
}

/**
 * Real posts from GitHub's blog, newest first. The text is GitHub's, copied word for word from its feed. Never write a post by hand: a made-up one would show false news about GitHub.
 * A body is the start of the post, or a few passages from it. A new account loads only the first page, so the first ten include a table, a code block, and a video.
 */
export const BLOG_POSTS: BlogPost[] = [
  {
    title: 'What if your data analytics agent can learn in between requests?',
    link: 'https://blog.github.com/ai-and-ml/github-copilot/qubot-season-two-how-githubs-in-house-analytics-agent-learned-to-dream/',
    guid: 'https://github.blog/qubot-season-two-how-githubs-in-house-analytics-agent-learned-to-dream',
    publishedAt: '2026-12-22T16:00:00Z',
    categories: ['AI & ML', 'GitHub Copilot'],
    body: '<p>This is a first step toward a self-improving analytics agent.</p>',
  },
  {
    title: 'Highlights from Git 2.98',
    link: 'https://blog.github.com/open-source/git/highlights-from-git-2-98/',
    guid: 'https://github.blog/highlights-from-git-2-98',
    publishedAt: '2026-12-21T17:30:16Z',
    categories: ['Open Source', 'Git'],
    body: `<p>Git 2.98 speeds up pushes into large repositories and improves performance for repositories sharing objects through alternates, while the project prepares for Git 3.0.</p>
<p><strong>Share a Git config across machines without sharing every setting.</strong> <code>includeIf</code> can now match the machine's hostname with a glob, so you can keep a shared <code>.gitconfig</code> and load extra settings only on particular machines:</p>
<pre data-scroll-label="Code example"><code class="hljs language-ini"><span class="hljs-section">[includeIf "hostname:work-*"]</span>
    <span class="hljs-attr">path</span> = ~/.gitconfig-work
</code></pre>`,
  },
  {
    title: 'These are the Copilot skills GitHub employees use every day',
    link: 'https://blog.github.com/ai-and-ml/github-copilot/these-are-the-copilot-skills-github-employees-use-every-day/',
    guid: 'https://github.blog/these-are-the-copilot-skills-github-employees-use-every-day',
    publishedAt: '2026-12-21T16:00:00Z',
    categories: ['AI & ML', 'GitHub Copilot'],
    body: '<p>Five GitHub employees share how they work, what they automate, and how you can build a skill of your own.</p>',
  },
  {
    title: 'Adding custom CodeQL queries to Code Scanning',
    link: 'https://blog.github.com/security/adding-custom-codeql-queries-to-code-scanning/',
    guid: 'https://github.blog/adding-custom-codeql-queries-to-code-scanning',
    publishedAt: '2026-12-18T16:00:00Z',
    categories: ['Security', 'GitHub Security Lab', 'CodeQL'],
    body: '<p>Learn how to configure options in the advanced setup and add custom CodeQL queries.</p>',
  },
  {
    title: 'How GitHub Copilot Fusion can save energy on coding agent tasks',
    link: 'https://blog.github.com/ai-and-ml/github-copilot/how-github-copilot-fusion-can-save-energy-on-coding-agent-tasks/',
    guid: 'https://github.blog/how-github-copilot-fusion-can-save-energy-on-coding-agent-tasks',
    publishedAt: '2026-12-15T16:00:00Z',
    categories: ['AI & ML', 'GitHub Copilot', 'sustainability'],
    body: "<p>In a new analysis with Microsoft's AI for Good Lab, Copilot Fusion used an estimated 41% less energy per attempt than the runner-up on Terminal-Bench 4.1.</p>",
  },
  {
    title: 'GitHub availability report: November 2026',
    link: 'https://blog.github.com/news-insights/company-news/github-availability-report-november-2026/',
    guid: 'https://github.blog/github-availability-report-november-2026',
    publishedAt: '2026-12-10T01:36:41Z',
    categories: ['News & insights', 'Company news'],
    body: '<p>In November, we experienced five incidents that resulted in degraded performance across GitHub services.</p>',
  },
  {
    title: 'Creative coding from algoraves to quantum computing',
    link: 'https://blog.github.com/ai-and-ml/generative-ai/podcast-from-algoraves-to-quantum-computing/',
    guid: 'https://github.blog/podcast-from-algoraves-to-quantum-computing',
    publishedAt: '2026-12-09T18:29:37Z',
    categories: ['AI & ML', 'Generative AI', 'GitHub Podcast'],
    body: `<p>We sat down with computational artist and developer Char Stiles to discuss what it means to keep learning without limiting yourself.</p>
<p><a href="https://github.com/cassidoo">Cassidy Williams</a> and I sat down with Char on the <a href="https://gh.io/podcast">GitHub Podcast</a>. We talked about creative coding, how she uses AI, and what it means to keep learning without limiting yourself to one thing.</p>
<div class="youtube-embed" data-video-visual="" data-embed-url="https://www.youtube-nocookie.com/embed/L9YOFAglB04?autoplay=1&#x26;rel=0&#x26;playsinline=1" data-title="From algoraves to quantum computing: creative coding with Char Stiles"><a href="https://www.youtube.com/watch?v=L9YOFAglB04" aria-label="Play video: From algoraves to quantum computing: creative coding with Char Stiles" data-video-play=""><img src="https://i.ytimg.com/vi/L9YOFAglB04/hqdefault.jpg" alt="From algoraves to quantum computing: creative coding with Char Stiles" loading="lazy" decoding="async"><span class="youtube-embed-badge" aria-hidden="true"><svg version="1.1" width="24" height="24" viewBox="0 0 24 24" class="octicon octicon-play" aria-hidden="true" data-component="Octicon"><path d="M9.5 15.584V8.416a.5.5 0 0 1 .77-.42l5.576 3.583a.5.5 0 0 1 0 .842l-5.576 3.584a.5.5 0 0 1-.77-.42Z"></path><path d="M1 12C1 5.925 5.925 1 12 1s11 4.925 11 11-4.925 11-11 11S1 18.075 1 12Zm11-9.5A9.5 9.5 0 0 0 2.5 12a9.5 9.5 0 0 0 9.5 9.5 9.5 9.5 0 0 0 9.5-9.5A9.5 9.5 0 0 0 12 2.5Z"></path></svg></span></a></div>`,
  },
  {
    title: 'Secure your repository in two minutes with gh secure',
    link: 'https://blog.github.com/security/secure-your-repository-in-two-minutes-gh-secure/',
    guid: 'https://github.blog/secure-your-repository-in-two-minutes-gh-secure',
    publishedAt: '2026-12-08T20:06:26Z',
    categories: ['Security', 'GitHub Security Lab'],
    body: '<p>Meet gh secure, a free command line extension that turns on the core security settings for a public repository in one pass.</p>',
  },
  {
    title: 'Copilot Fusion: #1 among coding agents, at one-third the cost',
    link: 'https://blog.github.com/ai-and-ml/copilot-fusion-1-among-coding-agents-at-one-third-the-cost/',
    guid: 'https://github.blog/copilot-fusion-1-among-coding-agents-at-one-third-the-cost',
    publishedAt: '2026-12-07T16:54:29Z',
    categories: ['AI & ML'],
    body: `<p>Copilot Fusion chooses the models, workflow, and reasoning effort for every turn of an agentic coding task. Here's how we built it, and how it ranked first on the Artificial Analysis Coding Agent Index.</p>
<p>Copilot Fusion Max ranks first of 17 agents with a score of 60, at the lowest cost per task of the top five.</p>
<div class="table-scroll" data-scroll-labelledby="the-independent-numbers"><table aria-labelledby="the-independent-numbers"><thead><tr><th scope="col">Agent</th><th scope="col">Index</th><th scope="col">Cost per task</th><th scope="col">Tokens per task</th><th scope="col">Time per task</th></tr></thead><tbody><tr><td>GitHub Copilot Fusion Max</td><td>60</td><td>$4.13</td><td>7.7M</td><td>30 min</td></tr><tr><td>Antigravity CLI, Gemini 4 Neon (xhigh)</td><td>59</td><td>$6.86</td><td>13.8M</td><td>31 min</td></tr><tr><td>Claude Code, Claude Fable 5.2 (xhigh)</td><td>58</td><td>$15.47</td><td>9.8M</td><td>53 min</td></tr><tr><td>Devin Fusion, Claude Opus 5.5 (max) + GPT-6 Luna (high)</td><td>58</td><td>$8.75</td><td>12.4M</td><td>55 min</td></tr><tr><td>Claude Code, Claude Opus 5.5 (max)</td><td>58</td><td>$12.61</td><td>15.9M</td><td>66 min</td></tr></tbody></table></div>
<p><em>Table 1. Top five agents on the Artificial Analysis Coding Agent Index v2.1. Source: Artificial Analysis, December 4, 2026.</em></p>`,
  },
  {
    title: 'How do you build securely when AI is writing more of the code?',
    link: 'https://blog.github.com/security/application-security/how-do-you-build-securely-when-ai-is-writing-more-of-the-code/',
    guid: 'https://github.blog/how-do-you-build-securely-when-ai-is-writing-more-of-the-code',
    publishedAt: '2026-12-02T18:30:34Z',
    categories: ['Security', 'Application security', 'application security'],
    body: '<p>AI writes more code, faster, but security still needs your judgment. See how GitHub combines static and AI-powered security analysis, right where you work.</p>',
  },
  {
    title: 'More agents, fewer blind spots: Inside GitHub Copilot code review',
    link: 'https://blog.github.com/ai-and-ml/github-copilot/more-agents-fewer-blind-spots-inside-github-copilot-code-review/',
    guid: 'https://github.blog/more-agents-fewer-blind-spots-inside-github-copilot-code-review',
    publishedAt: '2026-11-30T17:30:00Z',
    categories: ['AI & ML', 'GitHub Copilot', 'GitHub Copilot code review'],
    body: '<p>How Copilot code review combines independent AI reviewers to find more bugs with less noise.</p>',
  },
  {
    title: 'Private vulnerability reporting is reshaping open source security on GitHub',
    link: 'https://blog.github.com/security/vulnerability-research/private-vulnerability-reporting-is-reshaping-open-source-security-on-github/',
    guid: 'https://github.blog/private-vulnerability-reporting-is-reshaping-open-source-security-on-github',
    publishedAt: '2026-11-30T16:00:00Z',
    categories: ['Security', 'Vulnerability research', 'GitHub Security Lab', 'open source security', 'private vulnerability reporting', 'repository security advisories', 'security research', 'supply chain security', 'vulnerability disclosure'],
    body: '<p>More repositories are opening a private channel for vulnerability reports—and researchers are using it at record scale. Here’s what the data tells us about adoption, response times, advisory metadata, and the work ahead.</p>',
  },
  {
    title: 'Art of play in the age of AI',
    link: 'https://blog.github.com/news-insights/company-news/art-of-play-in-the-age-of-ai/',
    guid: 'https://github.blog/art-of-play-in-the-age-of-ai',
    publishedAt: '2026-11-25T16:00:00Z',
    categories: ['News & insights', 'Company news', 'GitHub Shop'],
    body: '<p>Now that code ships faster than ever, you have more time to spend on projects just for the fun of it. Here’s what we can learn through that process as developers.</p>',
  },
  {
    title: 'How to choose the next safe step in application modernization',
    link: 'https://blog.github.com/ai-and-ml/github-copilot/how-to-choose-the-next-safe-step-in-application-modernization/',
    guid: 'https://github.blog/how-to-choose-the-next-safe-step-in-application-modernization',
    publishedAt: '2026-11-25T15:00:00Z',
    categories: ['AI & ML', 'GitHub Copilot', 'application modernization'],
    body: '<p>Learn how to assess a legacy application, choose a bounded modernization step, and reuse the method with a GitHub Copilot agent skill.</p>',
  },
  {
    title: 'The best things in open source are built together',
    link: 'https://blog.github.com/open-source/maintainers/the-best-things-in-open-source-are-built-together/',
    guid: 'https://github.blog/the-best-things-in-open-source-are-built-together',
    publishedAt: '2026-11-19T16:00:00Z',
    categories: ['Open Source', 'Maintainers', 'accessibility', 'Collaboration', 'community', 'open source', 'open source community'],
    body: '<p>Introducing Replica and the Open Source Accessibility Framework, new open source projects for collaboration and inclusion.</p>',
  },
];
