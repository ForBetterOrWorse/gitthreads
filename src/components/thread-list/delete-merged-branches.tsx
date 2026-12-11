import { Button, Dialog, Stack, Text } from '@primer/react';
import { useEffect, useId, useRef } from 'react';
import { focusWithRing } from '../../hooks/focus-pane';
import { ExternalButton } from '../external-button';
import { openItemOnGithub } from '../conversation/open-on-github';
import { CONFIRM_CANCEL, CONFIRM_DELETE, CONFIRM_RESTORE, CONFIRM_SCOPE_BEFORE, CONFIRM_SCOPE_EMPHASIS, CONFIRM_TITLE, DELETE_MERGED_BRANCHES_LABEL, NOT_DELETED_LABEL, OPEN_ON_GITHUB, openOnGithubName } from './delete-merged-branches-copy';
import styles from './delete-merged-branches.module.css';
import type { DeleteMergedBranches } from './use-delete-merged-branches';

type ButtonProps = { action: DeleteMergedBranches; reasonId: string };

/** The reason a stopped run left behind sits in the result strip, linked here while the button waits. */
export function DeleteMergedBranchesButton({ action, reasonId }: ButtonProps) {
  const { count, running, blocked, result, confirming, openConfirm, closeConfirm, confirm } = action;
  if (count === 0) {
    return null;
  }
  return (
    <>
      <Button size="small" count={count} loading={running} aria-disabled={blocked} aria-describedby={blocked && result?.stopMessage ? reasonId : undefined} onClick={openConfirm}>
        {DELETE_MERGED_BRANCHES_LABEL}
      </Button>
      {confirming ? (
        <Dialog
          role="alertdialog"
          title={CONFIRM_TITLE}
          width="large"
          onClose={closeConfirm}
          footerButtons={[
            { buttonType: 'default', content: CONFIRM_CANCEL, autoFocus: true, onClick: closeConfirm },
            { buttonType: 'danger', content: CONFIRM_DELETE, onClick: confirm },
          ]}
        >
          <Stack gap="condensed">
            <Text as="p" size="medium" className={styles.line}>
              {CONFIRM_SCOPE_BEFORE}
              <strong>{CONFIRM_SCOPE_EMPHASIS}</strong>
              {'.'}
            </Text>
            <Text as="p" size="medium" className={styles.line}>{`Branches to delete: ${confirming.length}`}</Text>
            <Text as="p" size="medium" className={styles.line}>
              {CONFIRM_RESTORE}
            </Text>
          </Stack>
        </Dialog>
      ) : null}
    </>
  );
}

type ResultProps = { action: DeleteMergedBranches; reasonId: string };

/** The outcome of the last run, under the toolbar that holds the button. The status region is always rendered so a screen reader announces the result when it appears. */
export function DeleteMergedBranchesResult({ action, reasonId }: ResultProps) {
  const { result, count } = action;
  const regionRef = useRef<HTMLDivElement>(null);
  const headingId = useId();

  // When the run removed the last deletable branch, the button that held focus is gone, so focus moves to the result.
  useEffect(() => {
    if (result !== null && (document.activeElement === null || document.activeElement === document.body)) {
      focusWithRing(regionRef.current);
    }
  }, [result, count]);

  const hasContent = result !== null && (result.deleted > 0 || result.alreadyGone > 0 || result.notDeleted.length > 0 || result.stopMessage !== null);
  return (
    <div role="status" ref={regionRef} tabIndex={-1} className={styles.region}>
      {result !== null && hasContent ? (
        <Stack gap="condensed" paddingBlock="condensed" paddingInline="cozy" className={styles.result}>
          {result.stopMessage === null ? null : (
            <Text id={reasonId} as="p" className={styles.line}>
              {result.stopMessage}
            </Text>
          )}
          {result.deleted > 0 ? <Text as="p" className={styles.line}>{`Deleted: ${result.deleted}`}</Text> : null}
          {result.alreadyGone > 0 ? <Text as="p" className={styles.line}>{`Already deleted: ${result.alreadyGone}`}</Text> : null}
          {result.notDeleted.length > 0 ? (
            <Stack gap="condensed">
              <Text as="p" id={headingId} className={styles.line}>{`${NOT_DELETED_LABEL}: ${result.notDeleted.length}`}</Text>
              <ul className={styles.list} aria-labelledby={headingId}>
                {result.notDeleted.map(({ threadId, title, reason }) => (
                  <li key={threadId}>
                    <Stack direction="horizontal" align="center" justify="space-between" gap="condensed">
                      <Stack gap="none">
                        <Text className={styles.title}>{title}</Text>
                        <Text className={styles.reason}>{reason}</Text>
                      </Stack>
                      <ExternalButton size="small" variant="invisible" aria-label={openOnGithubName(title)} onClick={() => openItemOnGithub(threadId)}>
                        {OPEN_ON_GITHUB}
                      </ExternalButton>
                    </Stack>
                  </li>
                ))}
              </ul>
            </Stack>
          ) : null}
        </Stack>
      ) : null}
    </div>
  );
}
