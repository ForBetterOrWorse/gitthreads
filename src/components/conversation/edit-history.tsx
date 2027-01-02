import { Button, Dialog, Spinner, Stack } from '@primer/react';
import { createContext, use, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { useGithubFetch } from '../../hooks/use-github-fetch';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import type { CommentRevision } from '../../ipc/bindings/CommentRevision';
import type { CommentRevisions } from '../../ipc/bindings/CommentRevisions';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import { fetchCommentRevisions } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { formatDateTime } from '../app-shell/format-time';
import { ChoiceMenu } from '../choice-menu';
import { describeGithubError, type ActionId } from '../feedback/github-errors';
import type { MessageAction } from '../feedback/message';
import { MessageBanner } from '../feedback/message-banner';
import { ScrollContent } from '../scroll-content/scroll-content';
import { diffTexts } from './diff-hunk';
import { DiffView } from './diff-view';
import styles from './edit-history.module.css';

/** The conversation whose comments show an edited mark. */
export type EditedConversation = { threadId: string; kind: ConversationKind; htmlUrl: string };

export const EditHistoryContext = createContext<EditedConversation | null>(null);

/** The kinds of conversation whose text can carry an edit. */
const ITEM_TYPES: Partial<Record<ConversationKind, SubjectType>> = { issue: 'Issue', pullRequest: 'PullRequest', discussion: 'Discussion', commit: 'Commit' };

/** Says that a comment's text changed after it was posted, and who changed it when that wasn't its author. Opens the past versions. */
export function EditedMark({ entry }: { entry: ConversationEntry }) {
  const conversation = use(EditHistoryContext);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  if (entry.edited === null) {
    return null;
  }
  if (conversation === null) {
    throw new Error('An edited mark belongs to a conversation');
  }
  const { by, commentId } = entry.edited;
  return (
    <span className={styles.edited}>
      <span aria-hidden="true">•</span>
      <Button ref={buttonRef} variant="invisible" size="small" labelWrap className={styles.mark} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {by === null || by === entry.author?.login ? 'edited' : `edited by ${by}`}
      </Button>
      {open && <EditHistoryDialog conversation={conversation} commentId={commentId} returnFocusRef={buttonRef} onClose={() => setOpen(false)} />}
    </span>
  );
}

type EditHistoryDialogProps = {
  conversation: EditedConversation;
  commentId: string;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
};

function EditHistoryDialog({ conversation, commentId, returnFocusRef, onClose }: EditHistoryDialogProps) {
  const { data, error, autoRetryAt, retriesUsedUp, retry, retriedByReader } = useGithubFetch(commentId, (id) => fetchCommentRevisions(conversation.threadId, id), { fetchName: 'commentRevisions' });
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const rateLimitResumeAt = useShownRateLimit();
  const bodyRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLElement>(null);
  const itemType = ITEM_TYPES[conversation.kind];
  if (itemType === undefined) {
    throw new Error(`A ${conversation.kind} conversation has no edited text`);
  }

  const entry =
    error === null
      ? null
      : describeGithubError(
          error,
          { target: 'revisions', itemType },
          { authMethod, contentShown: data !== null, savedCopy: false, autoRetryAt, retriesUsedUp, canUseToken: false, statedAbove: rateLimitResumeAt === null ? [] : [{ kind: 'rateLimited', resumeAt: rateLimitResumeAt }] }
        );
  // After the reader's Try again the focus move says what happened, so only a failure the reader didn't ask for is announced.
  useAnnounceOnShow(entry && !retriedByReader ? [entry.title, entry.description].filter((text) => text !== null).join(' ') : null);
  useEffect(() => {
    if (error !== null && retriedByReader) {
      messageRef.current?.focus();
    }
  }, [error, retriedByReader]);

  function toAction(id: ActionId): MessageAction {
    switch (id) {
      case 'retry':
        return {
          label: 'Try again',
          onClick: () => {
            // The button goes away with its message, so focus moves somewhere that stays.
            bodyRef.current!.focus();
            retry();
          },
        };
      case 'openOnGithub':
        return { label: 'Open on GitHub', link: { url: conversation.htmlUrl } };
      case 'useToken':
        throw new Error('The edit history never offers Use a token.');
    }
  }

  return (
    <Dialog title="Edit history" width="xlarge" returnFocusRef={returnFocusRef} onClose={onClose}>
      <Dialog.Body ref={bodyRef} tabIndex={-1}>
        <ScrollContent contentKey={commentId}>
          <MessageBanner ref={messageRef} message={entry === null ? null : { ...entry, action: entry.action === null ? undefined : toAction(entry.action) }} />
          {data !== null ? (
            <Versions {...data} />
          ) : (
            error === null && (
              <Stack align="center" gap="none">
                <Spinner size="small" srText="Loading the edit history" />
              </Stack>
            )
          )}
        </ScrollContent>
      </Dialog.Body>
    </Dialog>
  );
}

function Versions({ revisions, hasOriginal }: CommentRevisions) {
  const [chosen, setChosen] = useState(0);
  // Without the original, what the oldest version changed is unknown. It serves only to compare the next one with.
  const shown = hasOriginal || revisions.length < 2 ? revisions : revisions.slice(0, -1);
  const label = ({ editor, editedAt }: CommentRevision, index: number) => `${hasOriginal && index === revisions.length - 1 ? 'Posted' : 'Edited'} by ${editor ?? 'ghost'}, ${formatDateTime(editedAt)}`;
  const text = revisions[chosen]?.text ?? null;
  const before = revisions[chosen + 1]?.text ?? null;
  const lines = useMemo(() => (text === null ? null : diffTexts(before ?? text, text)), [text, before]);

  if (revisions.length === 0) {
    return <p>GitHub has no past versions of this text.</p>;
  }
  return (
    <Stack gap="normal" align="start">
      <ChoiceMenu label="Version" value={String(chosen)} options={shown.map((revision, index) => ({ value: String(index), label: label(revision, index) }))} onChange={(value) => setChosen(Number(value))} />
      {lines === null ? (
        <p>This version was deleted on GitHub.</p>
      ) : (
        <div className={styles.text}>
          <DiffView lines={lines} />
        </div>
      )}
    </Stack>
  );
}
