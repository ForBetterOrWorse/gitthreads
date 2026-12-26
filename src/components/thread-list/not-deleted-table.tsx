import { IconButton, VisuallyHidden } from '@primer/react';
import { DataTable, Table } from '@primer/react/experimental';
import type { RefusedBranch } from '../../ipc/bindings/RefusedBranch';
import { describeBranchRefusal } from '../feedback/github-errors';
import { openThreadOnGithub } from '../conversation/open-on-github';
import { OPENS_BROWSER_ICON } from '../external-button';
import { COLUMN_ACTIONS, COLUMN_BRANCH, COLUMN_PULL_REQUEST, COLUMN_REASON, OPEN_ON_GITHUB } from './delete-merged-branches-copy';
import styles from './delete-merged-branches.module.css';

type Row = { id: string; repoFullName: string; title: string; branch: string | null; reason: string };

/** Rows of one repository sit together, repositories in alphabetical order, each in the order the run finished them. */
function toRows(refused: RefusedBranch[], titles: Record<string, string>): Row[] {
  return refused
    .map((entry) => ({ id: entry.threadId, repoFullName: `${entry.owner}/${entry.repo}`, title: titles[entry.threadId], branch: entry.branch, reason: describeBranchRefusal(entry.reason) }))
    .sort((a, b) => a.repoFullName.localeCompare(b.repoFullName, undefined, { sensitivity: 'base' }));
}

/** Names the pull request an Open on GitHub button belongs to, so the tooltip can say only "Open on GitHub". */
function pullRequestId(threadId: string): string {
  return `not-deleted-${threadId}`;
}

type NotDeletedTableProps = { refused: RefusedBranch[]; titles: Record<string, string>; labelledBy: string };

/** The branches a run left in place. */
export function NotDeletedTable({ refused, titles, labelledBy }: NotDeletedTableProps) {
  return (
    <Table.Container>
      <DataTable
        aria-labelledby={labelledBy}
        cellPadding="condensed"
        data={toRows(refused, titles)}
        columns={[
          {
            header: COLUMN_PULL_REQUEST,
            id: 'pullRequest',
            width: 'growCollapse',
            rowHeader: true,
            renderCell: (row) => (
              <div id={pullRequestId(row.id)} className={styles.pullRequest}>
                <div>{row.title}</div>
                <div className={styles.repo}>{row.repoFullName}</div>
              </div>
            ),
          },
          { header: COLUMN_BRANCH, id: 'branch', width: 'growCollapse', renderCell: (row) => (row.branch === null ? null : <span className={styles.branch}>{row.branch}</span>) },
          { header: COLUMN_REASON, id: 'reason', width: 'growCollapse', renderCell: (row) => <span className={styles.reason}>{row.reason}</span> },
          {
            header: () => <VisuallyHidden>{COLUMN_ACTIONS}</VisuallyHidden>,
            id: 'actions',
            width: 'auto',
            renderCell: (row) => <IconButton size="small" variant="invisible" icon={OPENS_BROWSER_ICON} aria-label={OPEN_ON_GITHUB} aria-describedby={pullRequestId(row.id)} onClick={() => openThreadOnGithub(row.id)} />,
          },
        ]}
      />
    </Table.Container>
  );
}
