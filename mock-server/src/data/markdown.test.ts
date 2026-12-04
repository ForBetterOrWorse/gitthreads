import { paragraphHtml, renderBody } from './markdown';

describe('renderBody', () => {
  it('should render each block as Markdown and as GitHub-style HTML', () => {
    const { body, bodyHtml } = renderBody([
      { kind: 'h3', text: 'Summary' },
      { kind: 'p', text: 'Use `fetch` & retry' },
      { kind: 'ol', items: ['One', 'Two'] },
      {
        kind: 'tasks',
        items: [
          [true, 'Done'],
          [false, 'Open'],
        ],
      },
      { kind: 'code', text: 'a < b' },
      { kind: 'quote', text: 'As @alice-dev said' },
    ]);

    expect(body).toBe('### Summary\n\nUse `fetch` & retry\n\n1. One\n2. Two\n\n- [x] Done\n- [ ] Open\n\n```\na < b\n```\n\n> As @alice-dev said');
    expect(bodyHtml).toBe(
      [
        '<h3>Summary</h3>',
        '<p>Use <code>fetch</code> &amp; retry</p>',
        '<ol><li>One</li><li>Two</li></ol>',
        '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked> Done</li><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> Open</li></ul>',
        '<pre><code>a &lt; b</code></pre>',
        '<blockquote>\n<p>As <a class="user-mention notranslate" href="https://github.com/alice-dev">@alice-dev</a> said</p>\n</blockquote>',
      ].join('\n')
    );
  });
});

describe('paragraphHtml', () => {
  it.each([
    ['Hey @mainuser', '<p>Hey <a class="user-mention notranslate" href="https://github.com/mainuser">@mainuser</a></p>'],
    ['@mock-org/frontend please look', '<p><a class="user-mention notranslate" href="https://github.com/orgs/mock-org/teams/frontend">@mock-org/frontend</a> please look</p>'],
  ])('should link the mention in %j', (text, html) => {
    expect(paragraphHtml(text)).toBe(html);
  });
});
