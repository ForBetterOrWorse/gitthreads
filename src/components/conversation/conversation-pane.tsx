import { VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { type SyntheticEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { isNotificationEvent, isThreadUnread, isWholeThread } from '../../inbox/home-of';
import { runTriageAction } from '../../inbox/run-triage-action';
import { itemKey, listNoun, resolveItem } from '../../inbox/select-items';
import { lookupThreads, useInboxStore } from '../../store/inbox-store';
import { isRestoring, useRestoredContentScroll, useRestoreStore } from '../../store/restore-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { type MarkedRead, useViewStore } from '../../store/view-store';
import { useWhatsNewStore } from '../../store/whats-new-store';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { type ActionId, type DescribableError, type ErrorEntry, describeGithubError, REPLIES_MISSING } from '../feedback/github-errors';
import type { Message, MessageAction } from '../feedback/message';
import { MessageBanner } from '../feedback/message-banner';
import { MissingContent } from '../feedback/missing-content';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Link } from '../link';
import { ScrollContent } from '../scroll-content/scroll-content';
import { AttentionPrompt } from './attention-prompt';
import { CiRunView } from './ci-run-view';
import { ConversationHeader } from './conversation-header';
import styles from './conversation-pane.module.css';
import { ConversationTimeline } from './conversation-timeline';
import { firstNewItemId } from './first-new-item';
import { showImageFailed } from './timeline-comments';
import { DetailsDrawer, hasDetails } from './details-drawer';
import type { HeadCommit } from './commit-rows';
import { ClosedPrompt } from './closed-prompt';
import { DeleteBranchBanner } from './delete-branch-banner';
import { MergedPrompt } from './merged-prompt';
import { NewUpdatesBanner } from './new-updates-banner';
import { NothingOpen } from './nothing-open';
import { PrChecks } from './pr-checks';
import { StackBox, StackSection } from './stack-box';
import type { StackReport } from './stack-box';
import { useAttentionExpansion } from './use-attention-expansion';
import { useConversation } from './use-conversation';
import type { FetchError } from '../../hooks/use-github-fetch';
import { useGithubUnavailableReason, useShownRateLimit } from '../../hooks/use-rate-limit-hold';

/** GitHub serves uploaded images from here, at signed addresses that expire. */
const UPLOADED_IMAGE_PREFIX = 'https://private-user-images.githubusercontent.com/';

function ProjectChangesFooter({ kind }: { kind: 'issue' | 'pullRequest' }) {
  return (
    <p className={styles.footer}>
      This {kind === 'pullRequest' ? 'pull request' : 'issue'} has project changes that aren&apos;t shown because Read project changes is off.{' '}
      <Link variant="inline" as="button" type="button" onClick={() => useViewStore.getState().openSettings('permissions')}>
        Open Permissions settings
      </Link>
    </p>
  );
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
  const openedThread = useInboxStore((state) => state.openedThread);
  const doneThreads = useInboxStore((state) => state.doneThreads);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const item = useMemo(() => (openId === null ? null : resolveItem(lookupThreads(threads, pending, doneThreads, openedThread), openId)), [threads, pending, doneThreads, openedThread, openId]);
  const thread = item?.thread ?? null;
  // Requests, and the errors and results they bring, go by the notification that stands for the row. What the reader opened goes by
  // the row's key, which stays the same when that notification changes.
  const threadId = thread?.id ?? null;
  const rowKey = thread?.rowKey ?? null;
  const [prChecksError, setPrChecksError] = useState<{ threadId: string; error: FetchError } | null>(null);
  const reportPullRequestError = useCallback((error: FetchError | null) => setPrChecksError(error === null || threadId === null ? null : { threadId, error }), [threadId]);
  const [liveHead, setLiveHead] = useState<{ threadId: string; headCommit: HeadCommit } | null>(null);
  const reportHeadCommit = useCallback((headCommit: HeadCommit | null) => setLiveHead(headCommit === null || threadId === null ? null : { threadId, headCommit }), [threadId]);
  const [liveStack, setLiveStack] = useState<{ threadId: string; report: StackReport } | null>(null);
  const reportStack = useCallback((report: StackReport | null) => setLiveStack(report === null || threadId === null ? null : { threadId, report }), [threadId]);
  // An item of an event category shows only its events. A whole-thread item, an item whose events only the notification shows
  // (a mention on a commit or release has no entry in the conversation), and a thread item show the whole conversation.
  const attention = item?.attention ?? null;
  const eventCategory = attention !== null && !isWholeThread(attention.category) && !attention.events.every(isNotificationEvent) ? attention.category : null;
  const { conversation, savedCopy, savedSettled, error, waitingForSignIn, loading, autoRetryAt, retriesUsedUp, retry, retriedByReader, reloadExpiredImages, imageReloadEnded } = useConversation(threadId, thread?.updatedAt ?? null);
  const openFetch = useRef({ threadId, retry });
  openFetch.current = { threadId, retry };
  // The copy on screen stays until the new one arrives. An answer about a thread that is no longer open needs nothing, because opening it fetches.
  const reloadOutdated = useCallback((id: string) => {
    if (openFetch.current.threadId === id) {
      openFetch.current.retry();
    }
  }, []);
  const titleId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const detailsOpen = useViewStore((state) => state.detailsOpen);
  const showsDetails = thread !== null && hasDetails(thread);
  // A sync can take the open thread away. The drawer closes with it, so it doesn't come back with a later thread.
  useEffect(() => {
    if (detailsOpen && !showsDetails) {
      useViewStore.getState().closeDetails();
    }
  }, [detailsOpen, showsDetails]);
  // Opening a thread ends the announcement of an update, so closing the thread leaves the prompt.
  useEffect(() => {
    if (rowKey !== null) {
      useWhatsNewStore.getState().dismiss();
    }
  }, [rowKey]);
  const missingRef = useRef<HTMLDivElement>(null);
  useRestoredContentScroll(savedSettled, bodyRef);
  // A restored thread has no row until the inbox is read.
  const restoring = useRestoreStore((state) => state.content !== null);
  const hasNewUpdates = useInboxStore((state) => rowKey !== null && state.hasNewUpdates(rowKey));
  const loadedItems = conversation === null || conversation.kind === 'none' ? null : conversation.items;
  const expansion = useAttentionExpansion(item?.key ?? null, eventCategory === null ? null : loadedItems, eventCategory === null ? null : (attention?.events ?? null));
  const collapse = useMemo(() => (attention !== null && eventCategory !== null ? { events: attention.events, expanded: expansion.expanded, onExpand: expansion.expand } : undefined), [attention, eventCategory, expansion.expanded, expansion.expand]);
  // An event item shows the whole thread once every hidden run is expanded, or when its events leave nothing hidden.
  const showsWholeThread = eventCategory === null || expansion.view === 'expanded' || expansion.view === 'nothing-hidden';
  // A pane that mounts in a restored page goes on from what the replaced page had marked, so a thread the user marked unread stays unread.
  const [restored] = useState(() => isRestoring(useRestoreStore.getState()));
  const markedFor = useRef<MarkedRead | null>(restored ? useViewStore.getState().markedRead : null);
  const setMarkedFor = useCallback((marked: MarkedRead | null) => {
    markedFor.current = marked;
    useViewStore.setState({ markedRead: marked });
  }, []);
  const userReturned = useRef(!restored);
  const windowFocused = useWindowFocusStore((state) => state.focused);
  const heldRead = useRef<{ key: string; lastGoodSync: string | null } | null>(null);
  const lastGoodSync = useSyncStore((state) => state.syncStatus?.lastUpdatedAt ?? null);
  const capturedWhileHeld = useRef(false);
  const dividerSince = useViewStore((state) => state.dividerSince);
  const setDividerSince = useViewStore((state) => state.setDividerSince);
  const login = useSessionStore((state) => state.session?.account?.login ?? null);

  // The app banner says when GitHub's rate limit holds every request, so the pane leaves that reason to it. Offline replaces that banner, so then the pane says it.
  const rateLimitResumeAt = useShownRateLimit();
  const unavailableReason = useGithubUnavailableReason();
  const statedByApp = useMemo<DescribableError[]>(() => (rateLimitResumeAt === null ? [] : [{ kind: 'rateLimited', resumeAt: rateLimitResumeAt }]), [rateLimitResumeAt]);
  // With nothing to show, the error replaces the conversation. With a conversation, it is a warning banner above it.
  // The reader's Try again moves focus to the body so it is not lost with the button, and a failed retry moves it to the new message.
  const shownError: DescribableError | null = error ?? (waitingForSignIn ? { kind: 'signInUnreadable' } : null);
  const entry =
    thread !== null && shownError !== null
      ? describeGithubError(
          shownError,
          { target: 'conversation', itemType: thread.subjectType },
          { authMethod, contentShown: conversation !== null, savedCopy, autoRetryAt, retriesUsedUp, canUseToken: onUseToken !== undefined, statedAbove: statedByApp }
        )
      : null;
  const missing = conversation === null ? entry : null;
  // An error that appears beside the conversation: the refresh's, or the one PR checks found about the pull request. Both describe the same item, so the refresh's replaces the other.
  const prChecksEntry =
    thread !== null && prChecksError?.threadId === thread.id
      ? describeGithubError(
          prChecksError.error,
          { target: 'pullRequest', itemType: thread.subjectType },
          { authMethod, contentShown: true, savedCopy, autoRetryAt: null, retriesUsedUp: false, canUseToken: onUseToken !== undefined, statedAbove: statedByApp }
        )
      : null;
  // The pane shows one message at a time. New updates already say the copy on screen isn't current, and loading them fetches again,
  // so they hide the error, which shows again if that fetch fails too.
  const paneError = conversation === null || hasNewUpdates ? null : (entry ?? prChecksEntry ?? (conversation.repliesMissing ? REPLIES_MISSING : null));
  // PR checks render only while the error box isn't about the pull request, so an error box above them is the refresh's.
  const statedAboveChecks = paneError !== null && error !== null ? [...statedByApp, error] : statedByApp;

  // An error nobody asked for is announced once. After the reader's Try again, the focus move to the new message reads it instead.
  const announced = missing !== null ? (retriedByReader ? null : missing) : paneError;
  useAnnounceOnShow(announced === null ? null : [announced.title, announced.description].filter((text) => text !== null).join(' '));

  useEffect(() => {
    if (retriedByReader && conversation === null && error !== null) {
      missingRef.current?.focus();
    }
  }, [retriedByReader, conversation, error]);

  // Failed images waiting for a reload to end. One still on the page then won't load. One the reload redrew has left the page,
  // so replacing it shows nothing, and the new image tries its new link.
  const awaitingReload = useRef(new Set<HTMLImageElement>());
  useEffect(() => {
    awaitingReload.current.forEach(showImageFailed);
    awaitingReload.current.clear();
  }, [imageReloadEnded]);

  // Captured once per opened thread, before the mark-read effect below changes the thread. Declared first so it runs first.
  // A thread opened with new updates is not marked read, so loading them captures again from the loaded thread.
  useEffect(() => {
    if (rowKey === null) {
      if (!restoring) {
        setDividerSince(null);
      }
    } else if (useViewStore.getState().dividerSince?.rowKey !== rowKey || capturedWhileHeld.current) {
      setDividerSince({ rowKey, since: thread?.unread ? thread.newSince : null });
    }
    capturedWhileHeld.current = hasNewUpdates;
  }, [rowKey, thread, hasNewUpdates, restoring, setDividerSince]);

  // The ref outlives StrictMode's simulated remount, so each open marks read once. An event item that shows only its events marks
  // only them read; anything that shows the whole thread marks the thread read, which marks all its events read too. An event item
  // that comes to show the whole thread marks the thread read then, and collapsing it again marks nothing.
  // The reader asked to see it, so marking it read is a side effect and is not announced.
  // While the thread has new updates, marking it read would mark activity the reader has not seen, so loading them
  // counts as a new open, even for a thread already marked read when it opened.
  // GitHub can't take the read while offline or rate limited. It goes out after the first good sync once GitHub is reachable again,
  // so activity that arrived meanwhile has reached the inbox and the new-updates check sees it. A thread closed before then sends none.
  // The read also waits for a conversation GitHub confirmed, because a failed load or a saved copy it never confirmed may lack the
  // activity that made the thread unread. So may a conversation whose replies didn't load. A thread closed before its conversation loads sends none.
  // A restored page opened its thread while the user was away, so nothing in it is marked read until the window has focus.
  const confirmed = conversation !== null && !savedCopy && !conversation.repliesMissing;
  useEffect(() => {
    if (windowFocused) {
      userReturned.current = true;
    }
    if (item === null || hasNewUpdates) {
      if (!restoring) {
        setMarkedFor(null);
      }
      return;
    }
    const marked = markedFor.current;
    if (marked?.key === item.key && (marked.wholeThread || !showsWholeThread)) {
      return;
    }
    if (!userReturned.current) {
      return;
    }
    const held = heldRead.current;
    if (unavailableReason !== null) {
      if (held?.key !== item.key) {
        heldRead.current = { key: item.key, lastGoodSync };
      }
      return;
    }
    if ((held?.key === item.key && held.lastGoodSync === lastGoodSync) || !confirmed) {
      return;
    }
    heldRead.current = null;
    setMarkedFor({ key: item.key, wholeThread: showsWholeThread });
    if (!showsWholeThread) {
      if (attention?.unread) {
        runTriageAction('read', [item.key], { announce: false });
      }
    } else if (isThreadUnread(item.thread)) {
      if (item.thread.isDone) {
        // A Done thread offers no Read action, so `runTriageAction` would leave it out. Rust stores this read without a request.
        void useInboxStore.getState().applyAction('read', [item.thread.rowKey], { announce: false });
      } else {
        runTriageAction('read', [item.thread.rowKey], { announce: false });
      }
    }
  }, [item, attention, showsWholeThread, hasNewUpdates, unavailableReason, lastGoodSync, confirmed, restoring, windowFocused, setMarkedFor]);

  if (thread === null) {
    return (
      <div className={styles.pane}>
        <div className={styles.empty}>
          <NothingOpen prompt={`Select ${noun === 'item' ? 'an item' : 'a thread'} to read it`} />
        </div>
      </div>
    );
  }

  const openKey = itemKey(thread, attention?.category);
  // The kind of item whose project changes the conversation left out because Read project changes is off.
  const hiddenChangesKind = (conversation?.kind === 'issue' || conversation?.kind === 'pullRequest') && conversation.projectEvents?.kind === 'hidden' && conversation.projectEvents.count > 0 ? conversation.kind : null;

  function messageFor(shown: ErrorEntry): Message {
    const { action, ...rest } = shown;
    return { ...rest, action: action === null ? undefined : toAction(action) };
  }

  function toAction(id: ActionId): MessageAction {
    switch (id) {
      case 'retry':
        return {
          label: 'Try again',
          onClick: () => {
            bodyRef.current?.focus();
            retry();
          },
        };
      case 'openOnGithub':
        return { label: 'Open on GitHub', link: { itemKey: openKey } };
      case 'useToken':
        if (onUseToken === undefined) {
          throw new Error('The catalog offers Use a token only when the pane can open the token panel.');
        }
        return { label: 'Use a token', onClick: (event) => onUseToken(event.currentTarget) };
    }
  }

  // Only images in comments: an avatar keeps its own fallback. With new updates held, a fetch would show the activity the
  // banner still holds back, so nothing is asked. Loading them fetches again anyway.
  function handleImageError({ target }: SyntheticEvent) {
    if (!(target instanceof HTMLImageElement) || target.closest('.markdown-body') === null) {
      return;
    }
    if (!hasNewUpdates && target.src.startsWith(UPLOADED_IMAGE_PREFIX) && reloadExpiredImages()) {
      awaitingReload.current.add(target);
    } else {
      showImageFailed(target);
    }
  }

  let body;
  if (conversation?.kind === 'none') {
    body = <MissingContent headingLevel="h3" title="Details for this notification aren't available" action={{ label: 'Open on GitHub', link: { itemKey: openKey } }} />;
  } else if (conversation?.kind === 'ciRun') {
    if (conversation.ciRun === null) {
      throw new Error('A ciRun conversation has no ciRun.');
    }
    body = <CiRunView ciRun={conversation.ciRun} />;
  } else if (conversation) {
    const newSince = dividerSince?.rowKey === rowKey ? dividerSince.since : null;
    const isPullRequest = conversation.kind === 'pullRequest';
    const isFinished = isPullRequest && (conversation.state === 'merged' || conversation.state === 'closed');
    // With a branch to delete, the Delete branch box at the top already says how the pull request ended.
    const showsFinishedPrompt = isFinished && conversation.branch === null;
    const shownStack = liveStack?.threadId === thread.id ? liveStack.report : null;
    const stackFooter = shownStack === null ? undefined : <StackSection stack={shownStack.stack} result={shownStack.result} />;
    body =
      collapse !== undefined ? (
        <ConversationTimeline key={item?.key} itemKey={item?.key} conversation={conversation} collapse={collapse} />
      ) : (
        <>
          {/* The break separates the timeline from the box that follows it. PR checks show nothing while they report an error about the whole pull request. */}
          <ConversationTimeline
            key={thread.id}
            itemKey={item?.key}
            conversation={conversation}
            newSince={newSince}
            confirmed={confirmed}
            headCommit={liveHead?.threadId === thread.id ? liveHead.headCommit : null}
            endBreak={showsFinishedPrompt || shownStack !== null || (isPullRequest && !isFinished && prChecksEntry === null)}
          />
          {isPullRequest && (
            <PrChecks
              key={`checks:${thread.id}`}
              className={styles.endBox}
              shown={!isFinished}
              isDraft={thread.isDraft}
              workflowsNeedApproval={thread.workflowsNeedApproval}
              threadId={thread.id}
              updatedAt={thread.updatedAt}
              checksUrl={`${conversation.htmlUrl}/checks`}
              changedSince={firstNewItemId(conversation.items, newSince, login) === null ? (newSince?.time ?? null) : null}
              onPullRequestError={reportPullRequestError}
              onHeadCommit={reportHeadCommit}
              onStack={reportStack}
              onConversationOutdated={reloadOutdated}
              statedAbove={statedAboveChecks}
            />
          )}
          {showsFinishedPrompt && <div className={conversation.state === 'merged' ? styles.mergedPrompt : styles.endBox}>{conversation.state === 'merged' ? <MergedPrompt footer={stackFooter} /> : <ClosedPrompt footer={stackFooter} />}</div>}
          {shownStack !== null && !showsFinishedPrompt && <StackBox className={styles.endBox} stack={shownStack.stack} result={shownStack.result} />}
        </>
      );
  } else if (missing) {
    body = <MissingContent ref={missingRef} headingLevel="h3" title={missing.title} description={missing.description} icon={missing.icon} action={messageFor(missing).action} />;
  } else if (loading) {
    body = (
      <div role="status">
        <VisuallyHidden>Loading conversation</VisuallyHidden>
        <SkeletonText lines={4} aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className={styles.pane}>
      <NewUpdatesBanner rowKey={thread.rowKey} shown={hasNewUpdates} />
      <ConversationHeader thread={thread} attention={item?.attention} conversation={conversation} unavailableReason={unavailableReason} titleId={titleId} />
      <div className={styles.bodyFrame}>
        {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1). */}
        <div ref={bodyRef} role="region" aria-labelledby={titleId} tabIndex={0} data-pane-body className={styles.body} onErrorCapture={handleImageError}>
          <ScrollContent contentKey={conversation === null ? null : rowKey}>
            <MessageBanner className={styles.errorBox} message={paneError === null ? null : messageFor(paneError)} />
            {eventCategory !== null && <AttentionPrompt thread={thread} category={eventCategory} expansion={expansion} unavailableReason={unavailableReason} />}
            <DeleteBranchBanner threadId={thread.id} conversation={conversation} unavailableReason={unavailableReason} />
            {body}
            {showsWholeThread && hiddenChangesKind !== null && <ProjectChangesFooter kind={hiddenChangesKind} />}
          </ScrollContent>
        </div>
      </div>
      {showsDetails && <DetailsDrawer thread={thread} openKey={openKey} hasHiddenProjectChanges={hiddenChangesKind !== null} statedAbove={statedByApp} />}
    </div>
  );
}
