import { RepoIcon } from '@primer/octicons-react';
import { Stack } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, useMemo, type ReactNode } from 'react';
import { ATTENTION_LABELS, ATTENTION_ORDER, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import type { AttentionCategory } from '../../ipc/bindings/AttentionCategory';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import type { AlertPage, SidebarPage } from '../../store/view-store';
import { ATTENTION_ICONS, OwnerLogo, PRIORITY_ICONS } from '../nav-icons';
import styles from './inbox-group-settings.module.css';
import { SettingBox } from './setting-box';
import { SettingSwitchRow } from './setting-switch-row';

export type SwitchNode = {
  scope: AlertScope;
  key: string;
  name: string;
  description?: string;
  /** The inbox sidebar's icon or avatar for this row. A category or repository has one only here, because nested sidebar rows are text only. */
  icon?: ReactNode;
  children: SwitchNode[];
  /** Shown in the children's place while there are none. */
  empty?: EmptyMessage;
};

type EmptyMessage = { heading: string; description: string };

export type SwitchWrite = { node: SwitchNode; enabled: boolean };

type OwnerGroupKey = 'viewer' | 'organizations' | 'people';

export type GroupWording = {
  /** Only Desktop alerts describes it. Sidebar explains it in the page intro. */
  bookmarked?: string;
  /** Only Desktop alerts has a Reminders page. */
  reminders?: string;
  /** Only Sidebar has a Done page. */
  done?: string;
  needAttention: string;
  /** Only Desktop alerts describes these two. */
  yourPrs?: string;
  yourIssues?: string;
  /** Each group's switch names its own group, so it never reads as every repository in the inbox. */
  ownerGroups: Record<OwnerGroupKey, { name: string; description: string }>;
};

/** Only a category whose name doesn't explain itself. */
const CATEGORY_DESCRIPTIONS: Partial<Record<AttentionCategory, string>> = {
  'approval-requested': 'Deployments waiting for your approval.',
};

const EMPTY_GROUPS: Record<OwnerGroupKey, EmptyMessage> = {
  viewer: { heading: 'No repositories yet', description: 'Repositories you own show here when your inbox has notifications from them.' },
  organizations: { heading: 'No organizations yet', description: 'Organizations show here when your inbox has notifications from their repositories.' },
  people: { heading: 'No people yet', description: 'People show here when your inbox has notifications from their repositories.' },
};

type IsOn = (scope: AlertScope, key: string) => boolean;
type HasFailed = (scope: AlertScope, key: string) => boolean;

function ownerNode(owner: OwnerNode, square: boolean): SwitchNode {
  return {
    scope: 'owner',
    key: owner.login,
    name: owner.login,
    icon: <OwnerLogo avatarUrl={owner.avatarUrl} square={square} />,
    children: owner.repos.map((repo) => ({ scope: 'repo', key: repo.fullName, name: repo.name, icon: <RepoIcon />, children: [] })),
  };
}

/** A group's own switch heads its page and gates every owner below it. */
function ownerGroup(key: OwnerGroupKey, owners: OwnerNode[], wording: GroupWording): SwitchNode[][] {
  return [[{ scope: 'group', key, ...wording.ownerGroups[key], children: owners.map((owner) => ownerNode(owner, key === 'organizations')), empty: EMPTY_GROUPS[key] }]];
}

/** The boxes on each page, each with its rows in the order the inbox sidebar shows them. */
function buildSwitchTree(groups: ReturnType<typeof buildNavTree>['groups'], wording: GroupWording, categories: readonly AttentionCategory[]): Record<AlertPage | SidebarPage, SwitchNode[][]> {
  return {
    bookmarked: [[{ scope: 'group', key: 'bookmarked', name: 'Bookmarked', icon: PRIORITY_ICONS.bookmarked, description: wording.bookmarked, children: [] }]],
    reminders: [[{ scope: 'group', key: 'reminders', name: 'Reminders', icon: PRIORITY_ICONS.reminders, description: wording.reminders, children: [] }]],
    done: [[{ scope: 'group', key: 'done', name: 'Done', icon: PRIORITY_ICONS.done, description: wording.done, children: [] }]],
    priority: [
      [
        { scope: 'group', key: 'your-prs', name: 'Your PRs', icon: PRIORITY_ICONS['your-prs'], description: wording.yourPrs, children: [] },
        { scope: 'group', key: 'your-issues', name: 'Your issues', icon: PRIORITY_ICONS['your-issues'], description: wording.yourIssues, children: [] },
      ],
      [
        {
          scope: 'group',
          key: 'need-attention',
          name: 'Need attention',
          icon: PRIORITY_ICONS['need-attention'],
          description: wording.needAttention,
          children: ATTENTION_ORDER.filter((category) => categories.includes(category)).map((category) => ({
            scope: 'category',
            key: category,
            name: ATTENTION_LABELS[category],
            icon: ATTENTION_ICONS[category],
            description: CATEGORY_DESCRIPTIONS[category],
            children: [],
          })),
        },
      ],
    ],
    viewer: ownerGroup('viewer', groups.viewer, wording),
    organizations: ownerGroup('organizations', groups.organizations, wording),
    people: ownerGroup('people', groups.people, wording),
  };
}

/**
 * The writes one switch causes. A parent is on only while some row under it is on: turning off the
 * last child turns its parents off, and turning on a parent whose rows are all off turns them on.
 */
function writesFor(isOn: IsOn, ancestors: SwitchNode[], node: SwitchNode, next: boolean): SwitchWrite[] {
  const childOn = (child: SwitchNode) => isOn(child.scope, child.key);
  const writes: SwitchWrite[] = [{ node, enabled: next }];
  if (next) {
    if (node.children.length > 0 && node.children.every((child) => !childOn(child))) {
      writes.push(...node.children.map((child) => ({ node: child, enabled: true })));
    }
    return writes;
  }
  let changed = node;
  for (const parent of [...ancestors].reverse()) {
    const siblingsOff = parent.children.every((child) => child === changed || !childOn(child));
    if (!siblingsOff) {
      break;
    }
    writes.push({ node: parent, enabled: false });
    changed = parent;
  }
  return writes;
}

type SwitchNodeRowProps = {
  node: SwitchNode;
  ancestors: SwitchNode[];
  /** Label ids of the rows above, so a repo switch reads as "acme frontend". */
  parentLabelIds: string[];
  isOn: IsOn;
  hasFailed?: HasFailed;
  onChange: (ancestors: SwitchNode[], node: SwitchNode, enabled: boolean) => void;
};

function SwitchNodeRow({ node, ancestors, parentLabelIds, isOn, hasFailed, onChange }: SwitchNodeRowProps) {
  const labelId = useId();
  const isBlock = node.scope === 'group' || node.scope === 'owner';
  const checked = isOn(node.scope, node.key);
  const empty = node.children.length === 0 ? node.empty : undefined;
  // Owners sit level with their group switch, each as its own block, as groups do in the inbox sidebar. The empty message takes their place.
  const childrenAreBlocks = empty !== undefined || node.children.some((child) => child.scope === 'owner');

  return (
    <SettingSwitchRow
      label={node.name}
      labelId={labelId}
      contextIds={node.scope === 'repo' ? parentLabelIds : undefined}
      description={node.description}
      icon={node.icon}
      strong={isBlock}
      checked={checked}
      failed={hasFailed?.(node.scope, node.key)}
      onChange={(next) => onChange(ancestors, node, next)}
    >
      {node.children.length > 0 || empty ? (
        <div className={styles.reveal} data-open={checked} inert={!checked} aria-hidden={!checked}>
          <SettingBox nesting={childrenAreBlocks ? 'blocks' : 'indented'}>
            {node.children.map((child) => (
              <SwitchNodeRow key={ruleId(child.scope, child.key)} node={child} ancestors={[...ancestors, node]} parentLabelIds={[labelId]} isOn={isOn} hasFailed={hasFailed} onChange={onChange} />
            ))}
            {empty ? (
              <li>
                <Blankslate size="small">
                  <Blankslate.Heading as="h3">{empty.heading}</Blankslate.Heading>
                  <Blankslate.Description>{empty.description}</Blankslate.Description>
                </Blankslate>
              </li>
            ) : null}
          </SettingBox>
        </div>
      ) : null}
    </SettingSwitchRow>
  );
}

type InboxGroupSettingsProps = {
  page: AlertPage | SidebarPage;
  isOn: IsOn;
  hasFailed?: HasFailed;
  onChange: (writes: SwitchWrite[]) => void | Promise<void>;
  wording: GroupWording;
  /** The Need attention categories that get a row, in any order. Every category when absent. */
  categories?: readonly AttentionCategory[];
};

export function InboxGroupSettings({ page, isOn, hasFailed, onChange, wording, categories = ATTENTION_ORDER }: InboxGroupSettingsProps) {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const boxes = useMemo(() => buildSwitchTree(buildNavTree(applyPending(threads, pending), accountLogin).groups, wording, categories)[page], [threads, pending, accountLogin, page, wording, categories]);

  return (
    <Stack gap="normal">
      {boxes.map((nodes) => (
        <SettingBox key={ruleId(nodes[0].scope, nodes[0].key)}>
          {nodes.map((node) => (
            <SwitchNodeRow key={ruleId(node.scope, node.key)} node={node} ancestors={[]} parentLabelIds={[]} isOn={isOn} hasFailed={hasFailed} onChange={(ancestors, changed, next) => void onChange(writesFor(isOn, ancestors, changed, next))} />
          ))}
        </SettingBox>
      ))}
    </Stack>
  );
}
