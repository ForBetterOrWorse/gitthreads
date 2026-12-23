import { Banner } from '@primer/react';
import { useEffect, useRef } from 'react';
import { useOfflineCause, type OfflineCause } from '../../hooks/use-offline-cause';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import { runCounts, useDeleteMergedBranchesStore, type EndNotice, type Run } from '../../store/delete-merged-branches-store';
import { describeDeleteMergedBranches } from '../feedback/github-errors';
import type { Message } from '../feedback/message';
import { announce } from '../live-region/announce';
import { BannerSlot } from './banner-slot';

const SHOW_DETAILS = 'Show details';

/** The dialog's top-banner copy for how the run ended. */
function describeEnd({ end }: EndNotice, run: Run, rateLimitResumeAt: string | null, offlineCause: OfflineCause): Message | null {
  const counts = runCounts(run);
  switch (end) {
    case 'allDeleted':
      return describeDeleteMergedBranches({ kind: 'allDeleted', count: counts.deleted });
    case 'someNotDeleted':
      return describeDeleteMergedBranches({ kind: 'someNotDeleted', count: counts.refused.length });
    case 'stopped':
      switch (run.stopped?.kind) {
        case 'offline':
          return describeDeleteMergedBranches({ kind: 'offline', cause: offlineCause });
        case 'rateLimited':
          return describeDeleteMergedBranches({ kind: 'rateLimited', resumeAt: rateLimitResumeAt ?? run.stopped.resumeAt });
        case 'serverError':
        case 'other':
          return describeDeleteMergedBranches({ kind: 'serverError' });
        default:
          return null;
      }
  }
}

type DeleteMergedBranchesEndBannerProps = {
  /** Called after the banner is dismissed, so focus lands somewhere stable. */
  onDismissed: () => void;
};

/**
 * Says how a Delete merged branches run ended when its dialog was closed, from any view. The dialog shows the same results, so a run that ends with the dialog open raises no banner.
 * When focus was on the toolbar button as the run ended, focus moves here and the move reads the banner. The button often hides once the list reloads, a moment after the run's answer, so focus moves at once instead of waiting to see whether it hides. Otherwise the banner is announced politely.
 */
export function DeleteMergedBranchesEndBanner({ onDismissed }: DeleteMergedBranchesEndBannerProps) {
  const notice = useDeleteMergedBranchesStore((state) => state.endNotice);
  const run = useDeleteMergedBranchesStore((state) => state.run);
  const showResults = useDeleteMergedBranchesStore((state) => state.showResults);
  const dismissEndNotice = useDeleteMergedBranchesStore((state) => state.dismissEndNotice);
  const rateLimitResumeAt = useShownRateLimit();
  const offlineCause = useOfflineCause();
  const bannerRef = useRef<HTMLElement>(null);

  const message = notice !== null && run !== null ? describeEnd(notice, run, rateLimitResumeAt, offlineCause) : null;
  const text = typeof message?.description === 'string' ? message.description : null;

  // A later change of the text, such as a new rate limit time or offline cause, does not announce or move focus again.
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);
  useEffect(() => {
    if (notice === null || textRef.current === null) {
      return;
    }
    if (notice.buttonFocused && bannerRef.current !== null) {
      bannerRef.current.focus();
      return;
    }
    announce(textRef.current);
  }, [notice]);

  function handleDismiss() {
    dismissEndNotice();
    onDismissed();
  }

  return (
    <BannerSlot>
      {message !== null && text !== null ? (
        <Banner
          ref={bannerRef}
          tabIndex={-1}
          title={message.title}
          aria-label={text}
          hideTitle
          variant={message.variant === 'success' ? 'success' : 'warning'}
          flush
          onDismiss={handleDismiss}
          primaryAction={message.variant === 'success' ? undefined : <Banner.PrimaryAction onClick={showResults}>{SHOW_DETAILS}</Banner.PrimaryAction>}
        >
          <Banner.Description>{text}</Banner.Description>
        </Banner>
      ) : null}
    </BannerSlot>
  );
}
