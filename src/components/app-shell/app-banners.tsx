import { Banner } from '@primer/react';
import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Session } from '../../ipc/bindings/Session';
import { useOfflineCause, type OfflineCause } from '../../hooks/use-offline-cause';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import { useQueueFailingStore } from '../../store/queue-failing-store';
import { useSessionStore } from '../../store/session-store';
import { refreshInbox } from '../../ipc/commands';
import { selectCurrentStatus, useGithubStatusStore } from '../../store/github-status-store';
import { useViewStore } from '../../store/view-store';
import { selectFailingRetryAt, selectLoadingInbox, selectSyncFailureBanner, useSyncStore } from '../../store/sync-store';
import { NO_EXPIRY_DISMISSED_KEY } from '../../store/storage-keys';
import { signOutErrorText } from '../sign-in/sign-out-error-text';
import { describeGithubOutage, describeQueueFailing, describeSyncFailure } from '../feedback/github-errors';
import { announce } from '../live-region/announce';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { focusPane } from '../../hooks/focus-pane';
import { ActionFailureBanner } from './action-failure-banner';
import styles from './app-banners.module.css';
import { BannerSlot } from './banner-slot';
import { DeleteMergedBranchesEndBanner } from './delete-merged-branches-end-banner';
import { formatDate, formatTime } from './format-time';
import { InstallFailedBanner } from './install-failed-banner';
import { useDelayedShow } from './use-delayed-show';

const FIRST_SYNC_TEXT = 'Loading your inbox from GitHub. This can take a few minutes.';

function firstSyncText(left: number): string {
  return left > 0 ? `Loading your inbox from GitHub. Notifications left: ${left.toLocaleString()}.` : FIRST_SYNC_TEXT;
}
/** A first sync shorter than this finishes before the banner would show, so the inbox does not jump. */
const FIRST_SYNC_BANNER_DELAY_MS = 1000;
const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

type AppBannersProps = {
  session: Session;
  /** Without it, the Replace token button does not render. Receives the button so focus can return to it. */
  onReplaceToken?: (trigger: HTMLElement) => void;
  /** Called after a dismissible banner that has no control left to hold focus is dismissed: the no-expiration banner, the Delete merged branches banner, or the install failure banner. */
  onBannerDismissed: () => void;
};

function readDismissed(): boolean {
  try {
    return localStorage.getItem(NO_EXPIRY_DISMISSED_KEY) !== null;
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  try {
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, '1');
  } catch {
    // Storage is unavailable, so the banner returns on the next launch.
  }
}

/** `key` names what holds requests back, so new wording for the same one is not announced again. */
type Connection = { key: 'offline' | 'rateLimited'; title: string; text: string; exit?: string };

/**
 * The banner for a lost connection or a rate limit. Both hold back every GitHub request, so the banner spans the window and the panes
 * leave the reason to it. The same text goes to screen readers when it appears.
 */
function connectionNotice(offlineCause: OfflineCause | null, rateLimitResumeAt: string | null): Connection | null {
  if (offlineCause === 'githubUnreachable') {
    return {
      key: 'offline',
      title: "Can't reach GitHub",
      text: "Can't reach GitHub. GitThreads will keep trying. If this continues, check your VPN, firewall, or Wi-Fi sign-in page.",
      exit: 'Connected to GitHub.',
    };
  }
  if (offlineCause === 'noInternet') {
    return { key: 'offline', title: 'Offline', text: "You're offline. Check your internet connection. GitThreads will update your inbox when you're back online.", exit: 'Back online.' };
  }
  if (rateLimitResumeAt !== null) {
    return { key: 'rateLimited', title: 'Rate limited', text: `GitHub's rate limit was reached. You don't need to do anything. GitThreads will try again at ${formatTime(rateLimitResumeAt)}.` };
  }
  return null;
}

export function AppBanners({ session, onReplaceToken, onBannerDismissed }: AppBannersProps) {
  // Primitives only, so a check that finishes with nothing new does not render the banners again.
  const statusKnown = useSyncStore((store) => store.syncStatus !== null);
  const offline = useSyncStore((store) => store.syncStatus?.state === 'offline');
  const hasSynced = useSyncStore((store) => (store.syncStatus?.lastUpdatedAt ?? null) !== null);
  const firstSyncLeft = useSyncStore((store) => store.syncStatus?.firstSyncLeft ?? null);
  const loadingInbox = useSyncStore(selectLoadingInbox);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [readForSession, setReadForSession] = useState(session);

  // A replaced token arrives as a new session; re-read the dismissal, which the replace may have cleared.
  if (session !== readForSession) {
    setReadForSession(session);
    setDismissed(readDismissed());
  }

  function handleDismiss() {
    writeDismissed();
    setDismissed(true);
    onBannerDismissed();
  }

  // Offline and a rate limit are other states of the same sync, so they never show beside these.
  const failureKind = useSyncStore(selectSyncFailureBanner);
  const failingRetryAt = useSyncStore(selectFailingRetryAt);
  const incidents = useGithubStatusStore(useShallow((store) => selectCurrentStatus(store)?.incidents.map((incident) => incident.name) ?? []));
  const appOutage = useGithubStatusStore(useShallow((store) => selectCurrentStatus(store)?.appOutage ?? []));
  const openStatus = useViewStore((store) => store.openStatus);
  const [dismissedOutage, setDismissedOutage] = useState<string | null>(null);
  const outageKey = appOutage.join('\n');
  const outageShown = appOutage.length > 0 && !offline && outageKey !== dismissedOutage;
  const syncFailureNotice = failureKind === 'none' ? null : describeSyncFailure(failureKind, { retryAt: failingRetryAt, hasInbox: hasSynced, incidents });
  // The outage banner states a failing sync itself, so the failing banner would only repeat it.
  const failingInOutage = outageShown && failureKind === 'failing';
  const syncFailure = failingInOutage ? null : syncFailureNotice;
  const outage = outageShown ? describeGithubOutage(appOutage, failingInOutage ? failingRetryAt : null) : null;
  // The key keeps a new retry time from announcing again.
  useAnnounceOnShow(!statusKnown ? undefined : (syncFailure?.text ?? null), { key: failureKind, skipInitial: true });
  useAnnounceOnShow(!statusKnown ? undefined : (outage?.text ?? null), { key: failingInOutage, skipInitial: true });

  const rateLimitResumeAt = useShownRateLimit();
  const offlineCause = useOfflineCause();
  const connection = connectionNotice(offline ? offlineCause : null, rateLimitResumeAt);
  // The first status found is not announced. A new resume time or offline cause updates the text without a second announcement.
  useAnnounceOnShow(!statusKnown ? undefined : (connection?.text ?? null), { key: connection?.key, exit: connection?.exit, skipInitial: true });

  // Offline, a rate limit, and a failing sync all stop the queue from sending, so its retry time would be stale and the reason is already stated.
  const queueFailing = useQueueFailingStore((store) => store.failing);
  const queueDismissed = useQueueFailingStore((store) => store.dismissed);
  const queueText = !statusKnown || queueDismissed || connection !== null || syncFailureNotice !== null || queueFailing === null ? null : describeQueueFailing(queueFailing);
  // The key keeps a new retry time from announcing again.
  useAnnounceOnShow(!statusKnown ? undefined : queueText, { key: 'queue-failing' });

  // Going offline or rate limited drops this banner without an announcement; the connection banner takes over.
  const firstSync = useDelayedShow(loadingInbox, FIRST_SYNC_BANNER_DELAY_MS);
  const firstSyncBannerText = firstSync && firstSyncLeft !== null ? firstSyncText(firstSyncLeft) : null;
  // The key keeps a new count from announcing again.
  useAnnounceOnShow(!statusKnown ? undefined : firstSyncBannerText, { key: 'first-sync' });
  const wasFirstSync = useRef(false);
  const firstSyncDone = firstSyncLeft === null;
  useEffect(() => {
    if (wasFirstSync.current && firstSyncDone) {
      announce('Inbox loaded');
    }
    wasFirstSync.current = firstSync;
  }, [firstSync, firstSyncDone]);

  const signOutError = useSessionStore((state) => state.signOutError);
  const signOut = useSessionStore((state) => state.signOut);
  const signOutText = signOutError ? signOutErrorText(signOutError) : null;
  useAnnounceOnShow(signOutText, { key: signOutError });

  const actions = {
    primaryAction: onReplaceToken ? <Banner.PrimaryAction onClick={(event) => onReplaceToken(event.currentTarget)}>Replace token</Banner.PrimaryAction> : undefined,
  };

  let tokenBanner = null;
  // OAuth refreshes silently and keeps no token expiry, so these banners describe a classic token only.
  if (session.authMethod !== 'pat') {
    tokenBanner = null;
  } else if (session.tokenExpiresAt !== null) {
    const msLeft = Date.parse(session.tokenExpiresAt) - Date.now();
    if (msLeft <= EXPIRY_WARNING_MS) {
      const verb = msLeft > 0 ? 'expires' : 'expired';
      tokenBanner = (
        <Banner className={styles.endPadded} title="Token expiring" hideTitle variant="warning" flush {...actions}>
          <Banner.Description>{`Your GitHub token ${verb} on ${formatDate(session.tokenExpiresAt)}.`}</Banner.Description>
        </Banner>
      );
    }
  } else if (session.status === 'signedIn' && !dismissed) {
    tokenBanner = (
      <Banner title="Token never expires" hideTitle variant="warning" flush onDismiss={handleDismiss} {...actions}>
        <Banner.Description>Your GitHub token never expires. If it leaks, someone can read your private repositories until you revoke it.</Banner.Description>
      </Banner>
    );
  }

  return (
    <>
      <BannerSlot>
        {firstSyncBannerText ? (
          <Banner title="Loading inbox" hideTitle variant="info" flush>
            <Banner.Description>{firstSyncBannerText}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      <BannerSlot>
        {connection ? (
          <Banner title={connection.title} hideTitle variant="warning" flush>
            <Banner.Description>{connection.text}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      <BannerSlot>
        {outage ? (
          <Banner
            title={outage.title}
            hideTitle
            variant="warning"
            flush
            onDismiss={() => {
              setDismissedOutage(outageKey);
              onBannerDismissed();
            }}
            primaryAction={<Banner.PrimaryAction onClick={openStatus}>View GitHub status</Banner.PrimaryAction>}
          >
            <Banner.Description>{outage.text}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      <BannerSlot>
        {syncFailure ? (
          <Banner
            title={syncFailure.title}
            hideTitle
            variant={syncFailure.variant}
            flush
            primaryAction={
              syncFailure.tryAgain ? (
                <Banner.PrimaryAction onClick={() => void refreshInbox().catch(() => undefined)}>Try again</Banner.PrimaryAction>
              ) : syncFailure.viewStatus ? (
                <Banner.PrimaryAction onClick={openStatus}>View GitHub status</Banner.PrimaryAction>
              ) : undefined
            }
          >
            <Banner.Description>{syncFailure.text}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      <BannerSlot>
        {queueText ? (
          <Banner title="Changes not sent" hideTitle variant="warning" flush onDismiss={() => useQueueFailingStore.getState().dismiss()}>
            <Banner.Description>{queueText}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      {/* The press came from the list or the pane, so dismissing returns to the list. */}
      <ActionFailureBanner onDismiss={() => focusPane('list')} />
      <DeleteMergedBranchesEndBanner onDismissed={onBannerDismissed} />
      <InstallFailedBanner onDismissed={onBannerDismissed} />
      <BannerSlot>
        {signOutText ? (
          <Banner title="Couldn't sign out" hideTitle variant="critical" flush primaryAction={<Banner.PrimaryAction onClick={() => void signOut()}>Try again</Banner.PrimaryAction>}>
            <Banner.Description>{signOutText}</Banner.Description>
          </Banner>
        ) : null}
      </BannerSlot>
      <BannerSlot>{tokenBanner}</BannerSlot>
    </>
  );
}
