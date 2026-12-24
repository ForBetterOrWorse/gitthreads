import { IconButton, VisuallyHidden } from '@primer/react';
import { DataTable, Table } from '@primer/react/experimental';
import { useId } from 'react';
import type { RefusedBranch } from '../../ipc/bindings/RefusedBranch';
import { describeBranchRefusal } from '../feedback/github-errors';
import { openThreadOnGithub } from '../conversation/open-on-github';
import { OPENS_BROWSER_ICON } from '../external-button';
import { COLUMN_ACTIONS, COLUMN_BRANCH, COLUMN_PULL_REQUEST, COLUMN_REASON, OPEN_ON_GITHUB } from './delete-merged-branches-copy';
import styles from './delete-merged-branches.module.css';

type Row = { id: string; repo: string; title: string; branch: string | null; reason: string };

type Group = { owner: string; rows: Row[] };

/** One group per owner (an organization or the user's account), owners in alphabetical order, rows in the order the run finished them. */
function groupByOwner(refused: RefusedBranch[], titles: Record<string, string>): Group[] {
  const groups = new Map<string, Row[]>();
  for (const entry of refused) {
    const rows = groups.get(entry.owner) ?? [];
    rows.push({ id: entry.threadId, repo: entry.repo, title: titles[entry.threadId], branch: entry.branch, reason: describeBranchRefusal(entry.reason) });
    groups.set(entry.owner, rows);
  }
  return [...groups.entries()].map(([owner, rows]) => ({ owner, rows })).sort((a, b) => a.owner.localeCompare(b.owner, undefined, { sensitivity: 'base' }));
}

/** Names the pull request an Open on GitHub button belongs to, so the tooltip can say only "Open on GitHub". */
function pullRequestId(threadId: string): string {
  return `not-deleted-${threadId}`;
}

type OwnerTableProps = { owner: string; rows: Row[] };

function OwnerTable({ owner, rows }: OwnerTableProps) {
  const titleId = useId();
  return (
    <Table.Container>
      <Table.Title as="h3" id={titleId}>
        {owner}
      </Table.Title>
      <DataTable
        aria-labelledby={titleId}
        cellPadding="condensed"
        data={rows}
        columns={[
          { header: COLUMN_PULL_REQUEST, id: 'pullRequest', width: 'auto', rowHeader: true, renderCell: (row) => <span id={pullRequestId(row.id)}>{`${row.repo} · ${row.title}`}</span> },
          { header: COLUMN_BRANCH, id: 'branch', width: 'auto', renderCell: (row) => (row.branch === null ? null : <span className={styles.branch}>{row.branch}</span>) },
          { header: COLUMN_REASON, id: 'reason', renderCell: (row) => <span className={styles.reason}>{row.reason}</span> },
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

type NotDeletedTablesProps = { refused: RefusedBranch[]; titles: Record<string, string> };

/** The branches a run left in place, one small table per owner. */
export function NotDeletedTables({ refused, titles }: NotDeletedTablesProps) {
  return (
    <>
      {groupByOwner(refused, titles).map(({ owner, rows }) => (
        <OwnerTable key={owner} owner={owner} rows={rows} />
      ))}
    </>
  );
}
