import styles from './scope-illustration.module.css';

type Scope = {
  name: string;
  description: string;
  checked: boolean;
  children?: Scope[];
};

// A simplified copy of the scope list on GitHub's new-token page, in GitHub's order.
const SCOPES: Scope[] = [
  {
    name: 'repo',
    description: 'Full control of private repositories',
    checked: true,
    children: [
      { name: 'repo:status', description: 'Access commit status', checked: true },
      { name: 'repo_deployment', description: 'Access deployment status', checked: true },
      { name: 'public_repo', description: 'Access public repositories', checked: true },
      { name: 'repo:invite', description: 'Access repository invitations', checked: true },
      { name: 'security_events', description: 'Read and write security events', checked: true },
    ],
  },
  { name: 'admin:org', description: 'Full control of orgs and teams', checked: false, children: [{ name: 'read:org', description: 'Read org and team membership', checked: true }] },
  { name: 'notifications', description: 'Access notifications', checked: true },
];

// Follows `notifications` in GitHub's list.
const PROJECT_GROUP: Scope = { name: 'project', description: 'Full control of projects', checked: false, children: [{ name: 'read:project', description: 'Read access of projects', checked: true }] };

// Fits the sign-in column, the narrowest place it shows, so the text there keeps its real size. `max-inline-size` in the CSS module matches it.
const WIDTH = 432;
const ROW_HEIGHT = 28;
const GROUP_PADDING = 6;
const BOX = 14;
const DESCRIPTION_X = 196;
const INDENT = 24;
const MARGIN = 16;

type Row = { scope: Scope; depth: number; y: number };
type Divider = { y: number };

function layout(scopes: Scope[]): { rows: Row[]; dividers: Divider[]; height: number } {
  const rows: Row[] = [];
  const dividers: Divider[] = [];
  let y = 0;
  scopes.forEach((group, index) => {
    if (index > 0) {
      dividers.push({ y });
    }
    y += GROUP_PADDING;
    for (const [depth, scope] of [[0, group] as const, ...(group.children ?? []).map((child) => [1, child] as const)]) {
      rows.push({ scope, depth, y });
      y += ROW_HEIGHT;
    }
    y += GROUP_PADDING;
  });
  return { rows, dividers, height: y };
}

const PICTURE = { ...layout(SCOPES), label: 'GitHub’s scope list with repo, read:org, and notifications checked' };
const PROJECT_PICTURE = { ...layout([...SCOPES, PROJECT_GROUP]), label: 'GitHub’s scope list with repo, read:org, notifications, and read:project checked' };

/** A picture of the scope list on GitHub's new-token page. It is an image, so nothing in it can be focused or changed. */
export function ScopeIllustration({ keepProjectScope }: { keepProjectScope: boolean }) {
  const { rows, dividers, height, label } = keepProjectScope ? PROJECT_PICTURE : PICTURE;
  return (
    <svg className={styles.image} viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={label}>
      <rect className={styles.frame} x="0.5" y="0.5" width={WIDTH - 1} height={height - 1} rx="6" />
      {dividers.map(({ y }) => (
        <line key={y} className={styles.divider} x1="0" x2={WIDTH} y1={y} y2={y} />
      ))}
      {rows.map(({ scope, depth, y }) => {
        const boxX = MARGIN + depth * INDENT;
        const boxY = y + (ROW_HEIGHT - BOX) / 2;
        return (
          <g key={scope.name}>
            <rect className={scope.checked ? styles.boxChecked : styles.box} x={boxX + 0.5} y={boxY + 0.5} width={BOX - 1} height={BOX - 1} rx="3" />
            {scope.checked ? <path className={styles.check} d={`M${boxX + 3.5} ${boxY + 7.5} L${boxX + 6} ${boxY + 10} L${boxX + 10.5} ${boxY + 4.5}`} /> : null}
            <text className={styles.name} x={boxX + BOX + 8} y={y + ROW_HEIGHT / 2} dominantBaseline="central">
              {scope.name}
            </text>
            <text className={styles.description} x={DESCRIPTION_X} y={y + ROW_HEIGHT / 2} dominantBaseline="central">
              {scope.description}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
