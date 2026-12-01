import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeConversation } from './conversation-fixtures';
import { ConversationTimeline } from './conversation-timeline';

const author = { login: 'octocat', avatarUrl: 'https://avatars.githubusercontent.com/u/1' };

function entry(overrides: Partial<ConversationEntry> = {}): ConversationEntry {
  return { type: 'comment', id: 'c1', author, createdAt: '2026-06-01T12:00:00Z', bodyHtml: '<p>Hello there</p>', reviewState: null, path: null, diffHunk: null, truncated: false, children: [], ...overrides };
}

function event(overrides: Partial<ConversationEvent> = {}): ConversationEvent {
  return { type: 'event', id: 'e1', event: 'merged', actor: 'hubot', subject: null, closeReason: null, createdAt: '2026-06-02T12:00:00Z', ...overrides };
}

describe('ConversationTimeline', () => {
  beforeEach(() => {
    useViewStore.setState({ linkFailure: null, failure: null });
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
    ['merged', 'hubot merged this'],
    ['closed', 'hubot closed this'],
    ['reopened', 'hubot reopened this'],
    ['reviewRequested', 'hubot requested a review from octocat', 'octocat'],
    ['reviewRequested', 'hubot requested a review from ghost', null],
    ['assigned', 'hubot assigned octocat', 'octocat'],
    ['assigned', 'hubot self-assigned this', 'hubot'],
  ] as const)('should render a %s event on one line as "%s"', (kind, text, subject = null) => {
    render(<ConversationTimeline conversation={makeConversation({ items: [event({ event: kind, subject })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true)).toBeInTheDocument();
  });

  it.each([
    ['completed', 'hubot closed this as completed'],
    ['not-planned', 'hubot closed this as not planned'],
    ['duplicate', 'hubot closed this as a duplicate'],
  ] as const)('should name the %s close reason as "%s"', (closeReason, text) => {
    render(<ConversationTimeline conversation={makeConversation({ kind: 'issue', items: [event({ event: 'closed', closeReason })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true)).toBeInTheDocument();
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
    render(<ConversationTimeline conversation={makeConversation({ kind, items: [event({ event: eventKind, closeReason })] })} />);

    expect(screen.getByText((_content, node) => node?.tagName === 'SPAN' && node.textContent?.startsWith(text) === true)).toBeInTheDocument();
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
    const reply = entry({ id: 'reply', author: { login: 'hubot', avatarUrl: 'https://avatars.githubusercontent.com/u/2' }, bodyHtml: '<p>Fixed</p>' });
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
      render(<ConversationTimeline conversation={makeConversation({ items: [...items, review] })} events={[...events, { id: 'rc2', createdAt: '2026-06-01T12:00:00Z' }]} />);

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
      render(<ConversationTimeline conversation={makeConversation({ items })} events={[...events, { id: 'gone', createdAt: '2026-06-04T12:00:00Z' }]} />);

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
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={since} />);

      expect(divider()).toHaveLength(1);
      expect(precedes(screen.getByText('Seen'), divider()[0])).toBe(true);
      expect(precedes(divider()[0], screen.getByText('Unseen'))).toBe(true);
    });

    it('should show the divider before a new event', () => {
      render(<ConversationTimeline conversation={makeConversation({ items: [entry({ createdAt: before }), event({ createdAt: after })] })} newSince={since} />);

      expect(divider()).toHaveLength(1);
    });

    it.each([
      { name: 'there is no read time', items: [entry({ createdAt: before }), entry({ id: 'c2', createdAt: after })], newSince: null },
      { name: 'nothing is newer than the read time', items: [entry({ createdAt: before }), event({ createdAt: before })], newSince: since },
      { name: 'the first item is already new', items: [entry({ createdAt: after }), entry({ id: 'c2', createdAt: after })], newSince: since },
    ])('should show no divider when $name', ({ items, newSince }) => {
      render(<ConversationTimeline conversation={makeConversation({ items })} newSince={newSince} />);

      expect(divider()).toHaveLength(0);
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

  it('should offer the link to copy when it cannot open', async () => {
    installTauriMocks({ open_link: () => Promise.reject('blocked') });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ bodyHtml: '<a href="https://example.com">go</a>' })] })} />);

    await userEvent.click(screen.getByText('go'));

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: 'https://example.com' }));
  });

  it('should show More on GitHub only for truncated entries and open the conversation URL', async () => {
    const openLink = vi.fn(() => undefined);
    installTauriMocks({ open_link: openLink });
    render(<ConversationTimeline conversation={makeConversation({ items: [entry({ id: 'a' }), entry({ id: 'b', truncated: true })] })} />);

    expect(screen.getAllByText('More on GitHub')).toHaveLength(1);
    await userEvent.click(screen.getByText('More on GitHub'));

    await vi.waitFor(() => expect(openLink).toHaveBeenCalledWith({ url: 'https://github.com/acme/frontend/pull/42' }));
  });
});
