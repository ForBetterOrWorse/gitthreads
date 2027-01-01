import type { RenderedBody } from './markdown';

// `bodyHtml` follows what GitHub's Markdown API returns for `body`, less the attributes the app doesn't read.
const REPO_URL = 'https://github.com/mock-org/mock-cases';
const issueLink = `<a class="issue-link js-issue-link" href="${REPO_URL}/pull/12">#12</a>`;

/** A link in a sentence, a bare address, an issue reference, a link around code, in a heading, in a list, and in a highlighted code block. */
export const linkPost: RenderedBody = {
  body: [
    'A plain link to [the setup guide](https://docs.github.com/get-started), and a bare address: https://github.com/cli/cli',
    '',
    'This repeats #12. A link around code: [`gh pr status`](https://cli.github.com/manual/gh_pr_status).',
    '',
    '### Notes on [the release](https://github.com/cli/cli/releases)',
    '',
    '- A [link in a list](https://docs.github.com)',
    '',
    '```md',
    '[docs]: https://docs.github.com',
    '```',
  ].join('\n'),
  bodyHtml: [
    '<p>A plain link to <a href="https://docs.github.com/get-started">the setup guide</a>, and a bare address: <a href="https://github.com/cli/cli">https://github.com/cli/cli</a></p>',
    `<p>This repeats ${issueLink}. A link around code: <a href="https://cli.github.com/manual/gh_pr_status"><code class="notranslate">gh pr status</code></a>.</p>`,
    '<h3>Notes on <a href="https://github.com/cli/cli/releases">the release</a></h3>',
    '<ul>\n<li>A <a href="https://docs.github.com">link in a list</a></li>\n</ul>',
    '<div class="highlight highlight-text-md"><pre class="notranslate"><span class="pl-s">[</span><span class="pl-en">docs</span><span class="pl-s">]</span>: <span class="pl-corl">https://docs.github.com</span></pre></div>',
  ].join('\n'),
};

/** A mention, a link, an issue reference, and a link in a quote. */
export const linkComment: RenderedBody = {
  body: ['@mainuser I followed [the troubleshooting steps](https://docs.github.com/authentication) from #12.', '', '> The quoted [reply has a link](https://github.com) too.'].join('\n'),
  bodyHtml: [
    `<p><a class="user-mention notranslate" href="https://github.com/mainuser">@mainuser</a> I followed <a href="https://docs.github.com/authentication">the troubleshooting steps</a> from ${issueLink}.</p>`,
    '<blockquote>\n<p>The quoted <a href="https://github.com">reply has a link</a> too.</p>\n</blockquote>',
  ].join('\n'),
};
