import { CheckIcon, CommentIcon, DotFillIcon, FileDiffIcon, PeopleIcon, ShieldLockIcon, type Icon } from '@primer/octicons-react';
import { Avatar, BranchName, Stack, VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { useGithubFetch } from '../../hooks/use-github-fetch';
import { useProjectSettingChanges } from '../../hooks/use-project-setting-changes';
import { useRevisionWhileVisible } from '../../hooks/use-revision-while-visible';
import type { LinkedItem } from '../../ipc/bindings/LinkedItem';
import type { Reviewer } from '../../ipc/bindings/Reviewer';
import type { ReviewerStatus } from '../../ipc/bindings/ReviewerStatus';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadDetails as Details } from '../../ipc/bindings/ThreadDetails';
import { fetchThreadDetails } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { ExternalTitleButton } from '../external-button';
import { type ActionId, type DescribableError, describeGithubError } from '../feedback/github-errors';
import type { MessageAction } from '../feedback/message';
import { MessageBanner } from '../feedback/message-banner';
import { Link } from '../link';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { pullRequestVisual, subjectVisual, ToneIcon } from '../thread-list/subject-icon';
import { Title } from '../title';
import styles from './thread-details.module.css';

const STATUSES: Record<ReviewerStatus, { icon: Icon; tone: 'attention' | 'success' | 'danger' | 'muted'; label: string }> = {
  awaiting: { icon: DotFillIcon, tone: 'attention', label: 'Awaiting review' },
  approved: { icon: CheckIcon, tone: 'success', label: 'Approved' },
  changesRequested: { icon: FileDiffIcon, tone: 'danger', label: 'Requested changes' },
  commented: { icon: CommentIcon, tone: 'muted', label: 'Commented' },
};

/** A line sets it apart from the section above, unless it is `joined` to that one. */
function Section({ title, joined = false, children }: { title: string; joined?: boolean; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className={joined ? styles.section : `${styles.section} ${styles.divided}`} aria-labelledby={headingId}>
      <Title level="box" as="h4" id={headingId} className={styles.heading}>
        {title}
      </Title>
      {children}
    </section>
  );
}

function List({ children }: { children: ReactNode }) {
  return (
    <Stack as="ul" gap="condensed" padding="none" className={styles.list}>
      {children}
    </Stack>
  );
}

/** An icon that says something no text beside it does: a name for screen readers and a tooltip, with nothing to focus. */
function NamedIcon({ icon, tone, label }: { icon: Icon; tone: 'attention' | 'success' | 'danger' | 'muted' | 'open' | 'done' | 'closed'; label: string }) {
  return (
    <span className={styles.icon} title={label}>
      <ToneIcon icon={icon} tone={tone} label={label} />
    </span>
  );
}

/** A person or team. A team can have no picture. */
function Person({ name, avatarUrl, children }: { name: string; avatarUrl: string | null; children?: ReactNode }) {
  return (
    <Stack as="li" direction="horizontal" align="center" gap="condensed">
      {avatarUrl === null ? (
        <span className={styles.noAvatar} aria-hidden="true">
          <PeopleIcon size={12} />
        </span>
      ) : (
        <Avatar src={sizedAvatarUrl(avatarUrl)} size={20} alt="" />
      )}
      <span className={styles.name}>{name}</span>
      {children}
    </Stack>
  );
}

function ReviewerRow({ reviewer: { name, avatarUrl, status, asCodeOwner } }: { reviewer: Reviewer }) {
  return (
    <Person name={name} avatarUrl={avatarUrl}>
      {asCodeOwner && <NamedIcon icon={ShieldLockIcon} tone="muted" label="Code owner" />}
      <NamedIcon {...STATUSES[status]} />
    </Person>
  );
}

/** An issue links to the pull requests that close it, and a pull request to the issues it closes. */
function LinkedRow({ item, isPullRequest }: { item: LinkedItem; isPullRequest: boolean }) {
  const visual = isPullRequest ? pullRequestVisual(item.state, item.isDraft) : subjectVisual({ subjectType: 'Issue', subjectState: item.state, isDraft: item.isDraft, closeReason: item.closeReason, ciOutcome: null });
  return (
    <Stack as="li" direction="horizontal" align="center" gap="condensed">
      <NamedIcon icon={visual.icon} tone={visual.tone} label={visual.state ?? 'Open'} />
      <ExternalTitleButton link={{ url: item.url }} title={item.title} number={item.number} />
    </Stack>
  );
}

function openPermissions() {
  const { closeDetails, openSettings } = useViewStore.getState();
  closeDetails();
  openSettings('permissions');
}

function Sections({ details, isIssue, hasHiddenProjectChanges }: { details: Details; isIssue: boolean; hasHiddenProjectChanges: boolean }) {
  const { reviewers, assignees, projects, milestone, linkedItems, branches } = details;
  const projectsOff = projects === null && hasHiddenProjectChanges;
  if (reviewers.length === 0 && assignees.length === 0 && !projects?.length && !projectsOff && milestone === null && linkedItems.length === 0 && branches === null) {
    return <p className={styles.empty}>No details</p>;
  }
  return (
    <Stack gap="normal" className={styles.sections}>
      {reviewers.length > 0 && (
        <Section title="Reviewers">
          <List>
            {reviewers.map((reviewer, index) => (
              <ReviewerRow key={index} reviewer={reviewer} />
            ))}
          </List>
        </Section>
      )}
      {assignees.length > 0 && (
        <Section title="Assignees" joined>
          <List>
            {assignees.map(({ login, avatarUrl }) => (
              <Person key={login} name={login} avatarUrl={avatarUrl} />
            ))}
          </List>
        </Section>
      )}
      {projects !== null && projects.length > 0 && (
        <Section title="Projects">
          <List>
            {projects.map(({ title, status, url }) => (
              <li key={url}>
                <ExternalTitleButton link={{ url }} title={title} />
                {status !== null && (
                  <div className={styles.meta}>
                    <VisuallyHidden>Status: </VisuallyHidden>
                    {status}
                  </div>
                )}
              </li>
            ))}
          </List>
        </Section>
      )}
      {projectsOff && (
        <Section title="Projects">
          <p className={styles.note}>
            Projects aren&apos;t shown because Read project changes is off.{' '}
            <Link variant="inline" as="button" type="button" onClick={openPermissions}>
              Open Permissions settings
            </Link>
          </p>
        </Section>
      )}
      {milestone !== null && (
        <Section title="Milestone">
          <ExternalTitleButton link={{ url: milestone.url }} title={milestone.title} />
        </Section>
      )}
      {linkedItems.length > 0 && (
        <Section title={isIssue ? 'Linked pull requests' : 'Linked issues'}>
          <List>
            {linkedItems.map((item) => (
              <LinkedRow key={item.url} item={item} isPullRequest={isIssue} />
            ))}
          </List>
        </Section>
      )}
      {branches !== null && (
        <Section title="Branches">
          <dl className={styles.branches}>
            <dt>Into</dt>
            <dd>
              <BranchName as="span">{branches.base}</BranchName>
            </dd>
            <dt>From</dt>
            <dd>
              <BranchName as="span">{branches.head}</BranchName>
            </dd>
          </dl>
        </Section>
      )}
    </Stack>
  );
}

export type ThreadDetailsProps = {
  /** An issue or pull request. */
  thread: Thread;
  /** The list item Open on GitHub opens. */
  openKey: string;
  /** The conversation left out project changes because Read project changes is off. */
  hasHiddenProjectChanges: boolean;
  /** Errors that the app's banners already state, so the drawer doesn't say the same reason again. */
  statedAbove: DescribableError[];
  /** Called before Try again removes its own button, to put focus somewhere that stays. */
  onRetry: () => void;
};

/** The open thread's details, fetched when the drawer opens and again when the thread updates while it is open. It stores none of them. */
export function ThreadDetails({ thread, openKey, hasHiddenProjectChanges, statedAbove, onRetry }: ThreadDetailsProps) {
  const settingChanges = useProjectSettingChanges();
  const updatedAt = useRevisionWhileVisible(thread.id, thread.updatedAt);
  const { data, error, loading, autoRetryAt, retriesUsedUp, retry, retriedByReader } = useGithubFetch(thread.id, fetchThreadDetails, { fetchName: 'threadDetails', revision: `${updatedAt}:${settingChanges}` });
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const messageRef = useRef<HTMLElement>(null);

  const entry =
    error === null ? null : describeGithubError(error, { target: 'details', itemType: thread.subjectType }, { authMethod, contentShown: data !== null, savedCopy: data !== null, autoRetryAt, retriesUsedUp, canUseToken: false, statedAbove });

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
            onRetry();
            retry();
          },
        };
      case 'openOnGithub':
        return { label: 'Open on GitHub', link: { itemKey: openKey } };
      case 'useToken':
        throw new Error('The details never offer Use a token.');
    }
  }

  return (
    <Stack gap="normal">
      <MessageBanner ref={messageRef} message={entry === null ? null : { ...entry, action: entry.action === null ? undefined : toAction(entry.action) }} />
      {data !== null ? (
        <Sections details={data} isIssue={thread.subjectType === 'Issue'} hasHiddenProjectChanges={hasHiddenProjectChanges} />
      ) : (
        // A read that waits for the saved sign-in has no error of its own, so it keeps loading.
        (loading || error === null) && (
          <div role="status">
            <VisuallyHidden>Loading details</VisuallyHidden>
            <SkeletonText lines={4} aria-hidden="true" />
          </div>
        )
      )}
    </Stack>
  );
}
