import { MarkGithubIcon } from '@primer/octicons-react';
import { Banner, Stack, VisuallyHidden } from '@primer/react';
import { Blankslate, SkeletonText } from '@primer/react/experimental';
import { useEffect, useMemo, useRef } from 'react';
import { isNotificationEvent, isWholeThread } from '../../inbox/home-of';
import { runTriageAction } from '../../inbox/run-triage-action';
import { itemKey, listNoun, resolveItem } from '../../inbox/select-items';
import type { AuthMethod } from '../../ipc/bindings/AuthMethod';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { formatTime } from '../app-shell/format-time';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { AttentionPrompt } from './attention-prompt';
import { CiRunView } from './ci-run-view';
import { ConversationHeader } from './conversation-header';
import styles from './conversation-pane.module.css';
import { ConversationTimeline } from './conversation-timeline';
import { DeleteBranchBanner } from './delete-branch-banner';
import { NewUpdatesBanner } from './new-updates-banner';
import { LinkFailureBanner } from './link-failure-banner';
import { openItemOnGithub } from './open-on-github';
import { PrChecks } from './pr-checks';
import { useAttentionExpansion } from './use-attention-expansion';
import { type LoadError, useConversation } from './use-conversation';

type ShownError = Exclude<LoadError, { kind: 'offline' | 'restricted' }>;

/** GitThreads checks a token's scopes only at sign-in, and a classic token's scopes can be edited on GitHub later, so a token user hears both causes. A GitHub sign-in always holds the scopes GitThreads asked for. */
function forbiddenReason(authMethod: AuthMethod | null): string {
  const tokenStep = authMethod === 'pat' ? 'Check that your token can read this repository, or ask' : 'Ask';
  return `GitHub denied access to this conversation. ${tokenStep} an owner of the repository or its organization for access.`;
}

/** While an automatic retry is scheduled, the line gives its time; afterwards it gives GitHub's time and the reader retries. */
function rateLimitReason(resumeAt: string, autoRetryAt: string | null): string {
  return autoRetryAt === null ? `GitHub rate limit reached. Try again after ${formatTime(resumeAt)}.` : `GitHub rate limit reached. GitThreads will try again at ${formatTime(autoRetryAt)}.`;
}

function errorReason(error: ShownError, authMethod: AuthMethod | null, autoRetryAt: string | null): string {
  switch (error.kind) {
    case 'notFound':
      return 'It may have been deleted or you lost access.';
    case 'forbidden':
      return forbiddenReason(authMethod);
    case 'rateLimited':
      return rateLimitReason(error.resumeAt, autoRetryAt);
    case 'other':
      return error.message;
  }
}

const LOAD_FAILED_TITLE = "Couldn't load this conversation.";

function restrictedReason(org: string | null): string {
  return `${org ?? 'This organization'} hasn't approved GitThreads. Ask an owner of the organization to approve it.`;
}

type ConversationPaneProps = {
  /** Opens the personal access token panel. Without it, the "Use a token" action does not render. Receives the button so focus can return to it. */
  onUseToken?: (trigger: HTMLElement) => void;
};

export function ConversationPane({ onUseToken }: ConversationPaneProps) {
  const openId = useViewStore((state) => state.openId);
  const noun = useViewStore((state) => listNoun(state.nav, state.scope, state.query));
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const item = useMemo(() => (openId === null ? null : resolveItem(applyPending(threads, pending), openId)), [threads, pending, openId]);
  const thread = item?.thread ?? null;
  const threadId = thread?.id ?? null;
  // An item of an event category shows only its events. A whole-thread item, an item whose events only the notification shows
  // (a mention on a commit or release has no entry in the conversation), and a thread item show the whole conversation.
  const attention = item?.attention ?? null;
  const eventCategory = attention !== null && !isWholeThread(attention.category) && !attention.events.every(isNotificationEvent) ? attention.category : null;
  const { conversation, error, loading, autoRetryAt, retry, stopAutoRetry } = useConversation(threadId, thread?.updatedAt ?? null);
  const hasNewUpdates = useInboxStore((state) => threadId !== null && state.hasNewUpdates(threadId));
  const loadedItems = conversation === null || conversation.kind === 'none' ? null : conversation.items;
  const expansion = useAttentionExpansion(item?.key ?? null, eventCategory === null ? null : loadedItems, eventCategory === null ? null : (attention?.events ?? null));
  // An event item shows the whole thread once every hidden run is expanded, or when its events leave nothing hidden.
  const showsWholeThread = eventCategory === null || expansion.view === 'expanded' || expansion.view === 'nothing-hidden';
  const markedFor = useRef<{ key: string; wholeThread: boolean } | null>(null);
  const capturedWhileHeld = useRef(false);
  const dividerSince = useViewStore((state) => state.dividerSince);
  const setDividerSince = useViewStore((state) => state.setDividerSince);

  // The load error banner shows while the thread has no conversation, so it is announced from the same text.
  // Stopping automatic retries keeps focus on the same banner button while its label and the reason change, so the new reason is announced too.
  const shownError = conversation === null && error !== null && error.kind !== 'offline' ? error : null;
  useAnnounceOnShow(shownError ? `${LOAD_FAILED_TITLE} ${shownError.kind === 'restricted' ? restrictedReason(shownError.org) : errorReason(shownError, authMethod, autoRetryAt)}` : null, { key: autoRetryAt ?? shownError });

  // Captured once per opened thread, before the mark-read effect below changes the thread. Declared first so it runs first.
  // A thread opened with new updates is not marked read, so loading them captures again from the loaded thread.
  useEffect(() => {
    if (threadId === null) {
      setDividerSince(null);
    } else if (useViewStore.getState().dividerSince?.threadId !== threadId || capturedWhileHeld.current) {
      setDividerSince({ threadId, since: thread?.unread ? thread.newSince : null });
    }
    capturedWhileHeld.current = hasNewUpdates;
  }, [threadId, thread, hasNewUpdates, setDividerSince]);

  // The ref outlives StrictMode's simulated remount, so each open marks read once. An event item that shows only its events marks
  // only them read; anything that shows the whole thread marks the thread read, which marks all its events read too. An event item
  // that comes to show the whole thread marks the thread read then, and collapsing it again marks nothing.
  // The reader asked to see it, so marking it read is a side effect and is not announced.
  // While the thread has new updates, marking it read would mark activity the reader has not seen, so loading them
  // counts as a new open, even for a thread already marked read when it opened.
  useEffect(() => {
    if (item === null || hasNewUpdates) {
      markedFor.current = null;
      return;
    }
    const marked = markedFor.current;
    if (marked?.key === item.key && (marked.wholeThread || !showsWholeThread)) {
      return;
    }
    markedFor.current = { key: item.key, wholeThread: showsWholeThread };
    if (!showsWholeThread) {
      if (attention?.unread) {
        runTriageAction('read', [item.key], { announce: false });
      }
    } else if ((item.thread.unread || attention?.unread) && !item.thread.isDone) {
      runTriageAction('read', [item.thread.id], { announce: false });
    }
  }, [item, attention, showsWholeThread, hasNewUpdates]);

  if (thread === null) {
    return (
      <div className={styles.pane}>
        <LinkFailureBanner />
        <Stack justify="center" padding="normal" gap="none" className={styles.empty}>
          <Blankslate size="small">
            <Blankslate.Heading>Select {noun === 'item' ? 'an item' : 'a thread'} to read it</Blankslate.Heading>
          </Blankslate>
        </Stack>
      </div>
    );
  }

  let body;
  if (conversation?.kind === 'none') {
    body = (
      <Stack justify="center" gap="none" className={styles.centered}>
        <Blankslate size="small">
          <Blankslate.Heading>Notification details aren&apos;t available</Blankslate.Heading>
          <Blankslate.Description>GitHub sends only a title for this kind of notification.</Blankslate.Description>
          {/* PrimaryAction passes its props to Primer's Button, but its types leave out leadingVisual. */}
          <Blankslate.PrimaryAction {...({ leadingVisual: MarkGithubIcon } as object)} onClick={() => openItemOnGithub(itemKey(thread.id, attention?.category))}>
            Open on GitHub
          </Blankslate.PrimaryAction>
        </Blankslate>
      </Stack>
    );
  } else if (conversation?.kind === 'ciRun') {
    if (conversation.ciRun === null) {
      throw new Error('A ciRun conversation has no ciRun.');
    }
    body = <CiRunView ciRun={conversation.ciRun} />;
  } else if (conversation) {
    body =
      attention !== null && eventCategory !== null ? (
        <ConversationTimeline key={item?.key} conversation={conversation} collapse={{ events: attention.events, expanded: expansion.expanded, onExpand: expansion.expand }} />
      ) : (
        <>
          <ConversationTimeline key={thread.id} conversation={conversation} newSince={dividerSince?.threadId === threadId ? dividerSince.since : null} endBreak={conversation.kind === 'pullRequest'} />
          {conversation.kind === 'pullRequest' && <PrChecks key={thread.id} threadId={thread.id} />}
        </>
      );
  } else if (error?.kind === 'offline') {
    body = (
      <Stack justify="center" gap="none" className={styles.centered}>
        <Blankslate size="small">
          <Blankslate.Heading>This conversation hasn&apos;t been loaded yet</Blankslate.Heading>
          <Blankslate.Description>It&apos;ll load when you&apos;re back online.</Blankslate.Description>
        </Blankslate>
      </Stack>
    );
  } else if (error?.kind === 'restricted') {
    body = (
      <Banner title={LOAD_FAILED_TITLE} variant="warning" primaryAction={onUseToken ? <Banner.PrimaryAction onClick={(event) => onUseToken(event.currentTarget)}>Use a token</Banner.PrimaryAction> : undefined}>
        <Banner.Description>{restrictedReason(error.org)}</Banner.Description>
      </Banner>
    );
  } else if (error) {
    body = (
      <Banner
        title={LOAD_FAILED_TITLE}
        variant="critical"
        primaryAction={autoRetryAt === null ? <Banner.PrimaryAction onClick={retry}>Try again</Banner.PrimaryAction> : <Banner.PrimaryAction onClick={stopAutoRetry}>Stop retrying</Banner.PrimaryAction>}
      >
        <Banner.Description>{errorReason(error, authMethod, autoRetryAt)}</Banner.Description>
      </Banner>
    );
  } else if (loading) {
    body = (
      <div role="status">
        <VisuallyHidden>Loading conversation</VisuallyHidden>
        <SkeletonText lines={4} aria-hidden="true" />
      </div>
    );
  }

  const unavailableReason = offline ? 'Unavailable offline' : null;

  return (
    <div className={styles.pane}>
      <LinkFailureBanner />
      <NewUpdatesBanner threadId={thread.id} shown={hasNewUpdates} />
      <ConversationHeader thread={thread} attention={item?.attention} conversation={conversation} unavailableReason={unavailableReason} />
      <div className={styles.body}>
        {eventCategory !== null && <AttentionPrompt thread={thread} category={eventCategory} expansion={expansion} unavailableReason={unavailableReason} />}
        <DeleteBranchBanner threadId={thread.id} conversation={conversation} unavailableReason={unavailableReason} />
        {body}
      </div>
    </div>
  );
}
