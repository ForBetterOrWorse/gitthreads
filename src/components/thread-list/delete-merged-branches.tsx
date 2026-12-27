import { CheckCircleIcon } from '@primer/octicons-react';
import { Button, Dialog, Stack, Text, Tooltip, type DialogButtonProps } from '@primer/react';
import { useEffect, useId, useRef } from 'react';
import { DELETE_MERGED_BRANCHES_BUTTON_ID, runCounts, useDeleteMergedBranchesStore } from '../../store/delete-merged-branches-store';
import { ProgressRing } from '../progress-ring/progress-ring';
import { MessageBanner } from '../feedback/message-banner';
import { Title } from '../title';
import {
  BRANCHES_TO_DELETE_LABEL,
  CLOSE,
  CONFIRM_CANCEL,
  CONFIRM_DELETE,
  CONFIRM_RESTORE,
  CONFIRM_SCOPE_BEFORE,
  CONFIRM_SCOPE_EMPHASIS,
  CONFIRM_TITLE,
  countdownLabel,
  countLine,
  DELETE_MERGED_BRANCHES_LABEL,
  DELETED_LABEL,
  deletedResult,
  DETAILS_HEADING,
  NOT_DELETED_LABEL,
  NOT_TRIED_LABEL,
  progressName,
  REMAINING_LABEL,
  SUMMARY_HEADING,
} from './delete-merged-branches-copy';
import styles from './delete-merged-branches.module.css';
import { NotDeletedTable } from './not-deleted-table';
import type { DeleteMergedBranches } from './use-delete-merged-branches';
import { useDeleteMergedBranchesDialogView } from './use-delete-merged-branches-dialog';

/** Stays until the user leaves Your PRs, so there is nothing to dismiss. */
function DeletedResult({ deleted, takesFocus }: { deleted: number; takesFocus: boolean }) {
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // A search can bring the result back while the user types in the search box, which keeps its focus.
    if (takesFocus && document.activeElement === document.body) {
      resultRef.current?.focus();
    }
  }, [takesFocus]);
  return (
    <p ref={resultRef} tabIndex={-1} className={styles.result}>
      <span className={styles.resultIcon}>
        <CheckCircleIcon />
      </span>
      {deletedResult(deleted)}
    </p>
  );
}

/** Opens the dialog: the run while it goes or when it stopped with branches not tried, else the confirmation. While a run goes, a ring that fills replaces the count. After a run that deleted every branch, the result takes its place. */
export function DeleteMergedBranchesButton({ action }: { action: DeleteMergedBranches }) {
  const { count, visible, progress, unavailableReason, open, result } = action;
  if (result !== null) {
    return <DeletedResult {...result} />;
  }
  if (!visible) {
    return null;
  }
  if (progress !== null) {
    return (
      <Button id={DELETE_MERGED_BRANCHES_BUTTON_ID} size="small" aria-label={progressName(progress)} trailingVisual={<ProgressRing percent={progress} />} onClick={open}>
        {DELETE_MERGED_BRANCHES_LABEL}
      </Button>
    );
  }
  const unavailable = unavailableReason !== null;
  const button = (
    <Button
      id={DELETE_MERGED_BRANCHES_BUTTON_ID}
      size="small"
      count={count}
      aria-disabled={unavailable}
      onClick={() => {
        if (!unavailable) {
          open();
        }
      }}
    >
      {DELETE_MERGED_BRANCHES_LABEL}
    </Button>
  );
  return unavailable ? <Tooltip text={unavailableReason}>{button}</Tooltip> : button;
}

/** The confirmation and the progress and results of a run, in one dialog. It sits at the app's top level so the run's results are there from any view. */
export function DeleteMergedBranchesDialog() {
  const dialogOpen = useDeleteMergedBranchesStore((state) => state.dialogOpen);
  return dialogOpen ? <OpenDialog /> : null;
}

/** Wider than Primer's widest named size, so the table's three text columns wrap less. It fits the smallest window. */
const TABLE_WIDTH = '50rem';

function OpenDialog() {
  const { confirming, run, running, closeDialog, confirm, retryNotTried } = useDeleteMergedBranchesStore();
  const { banner, deleteButton } = useDeleteMergedBranchesDialogView();
  const bannerId = useId();
  const detailsId = useId();
  const counts = runCounts(run);
  const showsRun = confirming === null && run !== null;

  const deleteAction = confirming === null ? retryNotTried : confirm;
  const footerButtons: DialogButtonProps[] = [{ buttonType: 'default', content: confirming === null ? CLOSE : CONFIRM_CANCEL, autoFocus: true, onClick: closeDialog }];
  if (deleteButton !== null) {
    const { unavailable, loading, countdownSeconds } = deleteButton;
    footerButtons.push({
      buttonType: 'danger',
      content: countdownSeconds === null ? CONFIRM_DELETE : countdownLabel(countdownSeconds),
      loading,
      'aria-disabled': unavailable,
      'aria-describedby': unavailable && banner !== null ? bannerId : undefined,
      onClick: () => {
        if (!unavailable) {
          deleteAction();
        }
      },
    });
  }

  return (
    <Dialog
      role={confirming === null ? 'dialog' : 'alertdialog'}
      title={confirming === null ? DELETE_MERGED_BRANCHES_LABEL : CONFIRM_TITLE}
      width={counts.refused.length > 0 ? TABLE_WIDTH : 'large'}
      onClose={closeDialog}
      footerButtons={footerButtons}
    >
      <Stack gap="normal">
        <MessageBanner message={banner} id={bannerId} />
        <Stack gap="condensed">
          <Text as="p" size="medium" className={styles.line}>
            {CONFIRM_SCOPE_BEFORE}
            <strong>{CONFIRM_SCOPE_EMPHASIS}</strong>
            {'.'}
          </Text>
          <Text as="p" size="medium" className={styles.line}>
            {CONFIRM_RESTORE}
          </Text>
          {confirming === null ? null : (
            <Text as="p" size="medium" className={styles.line}>
              {countLine(BRANCHES_TO_DELETE_LABEL, confirming.threadIds.length)}
            </Text>
          )}
        </Stack>
        {showsRun ? (
          <>
            <hr className={styles.divider} />
            <Stack gap="condensed">
              <Title level="box" as="h2">
                {SUMMARY_HEADING}
              </Title>
              <Text as="p" size="medium" className={styles.line}>
                {countLine(DELETED_LABEL, counts.deleted)}
              </Text>
              {counts.refused.length > 0 ? (
                <Text as="p" size="medium" className={styles.line}>
                  {countLine(NOT_DELETED_LABEL, counts.refused.length)}
                </Text>
              ) : null}
              {counts.pending > 0 ? (
                <Text as="p" size="medium" className={styles.line}>
                  {countLine(running ? REMAINING_LABEL : NOT_TRIED_LABEL, counts.pending)}
                </Text>
              ) : null}
            </Stack>
            {counts.refused.length > 0 ? (
              <>
                <hr className={styles.divider} />
                <Stack gap="condensed" className={styles.details}>
                  <Title level="box" as="h2" id={detailsId}>
                    {DETAILS_HEADING}
                  </Title>
                  <NotDeletedTable refused={counts.refused} titles={run.titles} labelledBy={detailsId} />
                </Stack>
              </>
            ) : null}
          </>
        ) : null}
      </Stack>
    </Dialog>
  );
}
