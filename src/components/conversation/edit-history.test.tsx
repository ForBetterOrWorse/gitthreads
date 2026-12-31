import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CommentRevision } from '../../ipc/bindings/CommentRevision';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeConversation } from './conversation-fixtures';
import { ConversationTimeline } from './conversation-timeline';

const revision = (editor: string, text: string | null): CommentRevision => ({ editor, text, editedAt: '2026-06-01T13:00:00Z' });

async function openHistory(hasOriginal: boolean, revisions: CommentRevision[]) {
  const fetchRevisions = vi.fn(() => ({ hasOriginal, revisions }));
  installTauriMocks({ fetch_comment_revisions: fetchRevisions });
  const author = { login: 'octocat', avatarUrl: '', isBot: false, association: null };
  const comment = {
    type: 'comment',
    id: 'c1',
    author,
    createdAt: '2026-06-01T12:00:00Z',
    bodyHtml: '<p>Hi</p>',
    reviewState: null,
    onBehalfOf: [],
    path: null,
    diffHunk: null,
    previousReviewState: null,
    minimized: null,
    truncated: false,
    children: [],
  } as const;
  render(<ConversationTimeline conversation={makeConversation({ items: [{ ...comment, onBehalfOf: [], children: [], edited: { commentId: 'node-1', at: '2026-06-01T13:00:00Z', by: 'octocat' } }] })} />);
  expect(fetchRevisions).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'edited' }));
}

describe('EditedMark', () => {
  it('should show what the newest version changed, then the version the reader picks', async () => {
    await openHistory(true, [revision('hubot', 'third'), revision('octocat', 'second'), revision('octocat', 'first')]);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit history' }));

    expect(await dialog.findByText('Removed line 1,')).toBeInTheDocument();
    expect(dialog.getByRole('region', { name: 'Diff' })).toHaveTextContent(/second.*third/);

    await userEvent.click(dialog.getByRole('button', { name: /^Version: Edited by hubot/ }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^Posted by octocat/ }));

    expect(dialog.getByRole('region', { name: 'Diff' })).toHaveTextContent('first');
    expect(dialog.queryByText('Added line 1,')).not.toBeInTheDocument();
  });

  it('should not offer the oldest version when what it changed is unknown', async () => {
    await openHistory(false, [revision('hubot', 'third'), revision('octocat', 'second')]);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit history' }));

    await userEvent.click(await dialog.findByRole('button', { name: /^Version:/ }));

    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
  });

  it('should say when a version was deleted', async () => {
    await openHistory(true, [revision('hubot', null), revision('octocat', 'first')]);
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit history' }));

    expect(await dialog.findByText('This version was deleted on GitHub.')).toBeInTheDocument();
  });
});
