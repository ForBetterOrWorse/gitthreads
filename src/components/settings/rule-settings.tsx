import { RepoIcon } from '@primer/octicons-react';
import { Stack, Text, ToggleSwitch } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, useMemo, type ReactNode } from 'react';
import { ATTENTION_LABELS, ATTENTION_ORDER, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import { ruleId } from '../../inbox/rule-id';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import type { AttentionCategory } from '../../ipc/bindings/AttentionCategory';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import type { AlertPage } from '../../store/view-store';
import { ATTENTION_ICONS, OwnerLogo, PRIORITY_ICONS } from '../nav-icons';
import styles from './rule-settings.module.css';
import { SettingSaveError } from './setting-save-error';

export type RuleNode = {
  scope: AlertScope;
  key: string;
  name: string;
  caption?: string;
  /** The icon or avatar the inbox sidebar shows for this row. */
  icon?: ReactNode;
  children: RuleNode[];
};

export type RuleWrite = { node: RuleNode; enabled: boolean };

type OwnerGroupKey = 'viewer' | 'organizations' | 'people';

export type RuleWording = {
  attentionCaption: string;
  /** Each group's switch names its own group, so it never reads as every repository in the inbox. */
  ownerGroups: Record<OwnerGroupKey, { name: string; caption: string }>;
  categoryCaptions?: Partial<Record<AttentionCategory, string>>;
};

type IsOn = (scope: AlertScope, key: string) => boolean;
type HasFailed = (scope: AlertScope, key: string) => boolean;

function ownerNode(owner: OwnerNode, square: boolean): RuleNode {
  return {
    scope: 'owner',
    key: owner.login,
    name: owner.login,
    icon: <OwnerLogo avatarUrl={owner.avatarUrl} square={square} />,
    children: owner.repos.map((repo) => ({ scope: 'repo', key: repo.fullName, name: repo.name, icon: <RepoIcon />, children: [] })),
  };
}

/** A group's own switch heads its page and gates every owner below it. */
function ownerGroup(key: OwnerGroupKey, owners: OwnerNode[], wording: RuleWording): RuleNode[] {
  return [{ scope: 'group', key, ...wording.ownerGroups[key], children: owners.map((owner) => ownerNode(owner, key === 'organizations')) }];
}

/** Each page lists its rules in the order the inbox sidebar shows them. */
function buildRuleTree(groups: ReturnType<typeof buildNavTree>['groups'], wording: RuleWording, categories: readonly AttentionCategory[]): Record<AlertPage, RuleNode[]> {
  return {
    bookmarked: [{ scope: 'group', key: 'bookmarked', name: 'Bookmarked', icon: PRIORITY_ICONS.bookmarked, children: [] }],
    priority: [
      {
        scope: 'group',
        key: 'need-attention',
        name: 'Need attention',
        icon: PRIORITY_ICONS['need-attention'],
        caption: wording.attentionCaption,
        children: ATTENTION_ORDER.filter((category) => categories.includes(category)).map((category) => ({
          scope: 'category',
          key: category,
          name: ATTENTION_LABELS[category],
          icon: ATTENTION_ICONS[category],
          caption: wording.categoryCaptions?.[category],
          children: [],
        })),
      },
      { scope: 'group', key: 'your-prs', name: 'Your PRs', icon: PRIORITY_ICONS['your-prs'], children: [] },
      { scope: 'group', key: 'your-issues', name: 'Your issues', icon: PRIORITY_ICONS['your-issues'], children: [] },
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
function writesFor(isOn: IsOn, ancestors: RuleNode[], node: RuleNode, next: boolean): RuleWrite[] {
  const childOn = (child: RuleNode) => isOn(child.scope, child.key);
  const writes: RuleWrite[] = [{ node, enabled: next }];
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

type RuleRowProps = {
  node: RuleNode;
  ancestors: RuleNode[];
  /** Label ids of the rows above, so a repo switch reads as "acme frontend". */
  parentLabelIds: string[];
  isOn: IsOn;
  hasFailed?: HasFailed;
  onChange: (ancestors: RuleNode[], node: RuleNode, enabled: boolean) => void;
};

function RuleRow({ node, ancestors, parentLabelIds, isOn, hasFailed, onChange }: RuleRowProps) {
  const labelId = useId();
  const captionId = useId();
  const errorId = useId();
  const isBlock = node.scope === 'group' || node.scope === 'owner';
  const checked = isOn(node.scope, node.key);
  const failed = hasFailed?.(node.scope, node.key) ?? false;
  const labelIds = node.scope === 'repo' ? [...parentLabelIds, labelId] : [labelId];
  // Owners sit level with their group switch, each as its own block, as groups do in the inbox sidebar.
  const childrenAreBlocks = node.children.some((child) => child.scope === 'owner');

  return (
    <li className={isBlock ? styles.group : undefined}>
      <Stack gap="none">
        <Stack gap="tight">
          <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
            <Stack direction="horizontal" align="center" gap="condensed">
              {node.icon ? <span className={styles.icon}>{node.icon}</span> : null}
              <Text id={labelId} size="medium" weight={isBlock ? 'semibold' : 'normal'}>
                {node.name}
              </Text>
            </Stack>
            <ToggleSwitch
              aria-labelledby={labelIds.join(' ')}
              aria-describedby={failed ? (node.caption ? `${captionId} ${errorId}` : errorId) : node.caption ? captionId : undefined}
              size="small"
              checked={checked}
              onChange={(next) => onChange(ancestors, node, next)}
            />
          </Stack>
          {node.caption ? (
            <Text id={captionId} size="small" className={styles.caption}>
              {node.caption}
            </Text>
          ) : null}
        </Stack>
        {hasFailed ? <SettingSaveError id={errorId} failed={failed} /> : null}
      </Stack>
      {node.children.length > 0 ? (
        <div className={styles.reveal} data-open={checked} inert={!checked} aria-hidden={!checked}>
          <ul className={childrenAreBlocks ? styles.blocks : styles.children}>
            {node.children.map((child) => (
              <RuleRow key={ruleId(child.scope, child.key)} node={child} ancestors={[...ancestors, node]} parentLabelIds={[labelId]} isOn={isOn} hasFailed={hasFailed} onChange={onChange} />
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

/** The owner group pages, which list owners and say so when there are none yet. */
const EMPTY_GROUPS: Partial<Record<AlertPage, { heading: string; description: string }>> = {
  viewer: { heading: 'No repositories yet', description: 'Repositories you own show here when your inbox has notifications from them.' },
  organizations: { heading: 'No organizations yet', description: 'Organizations show here when your inbox has notifications from their repositories.' },
  people: { heading: 'No people yet', description: 'People show here when your inbox has notifications from their repositories.' },
};

function EmptyGroup({ heading, description }: { heading: string; description: string }) {
  return (
    <Blankslate size="small">
      <Blankslate.Heading as="h3">{heading}</Blankslate.Heading>
      <Blankslate.Description>{description}</Blankslate.Description>
    </Blankslate>
  );
}

type RuleSettingsProps = {
  page: AlertPage;
  isOn: IsOn;
  hasFailed?: HasFailed;
  onChange: (writes: RuleWrite[]) => void | Promise<void>;
  wording: RuleWording;
  /** The Need attention categories that get a row, in any order. Every category when absent. */
  categories?: readonly AttentionCategory[];
};

export function RuleSettings({ page, isOn, hasFailed, onChange, wording, categories = ATTENTION_ORDER }: RuleSettingsProps) {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const tree = useMemo(() => buildRuleTree(buildNavTree(applyPending(threads, pending), accountLogin).groups, wording, categories)[page], [threads, pending, accountLogin, page, wording, categories]);

  const empty = EMPTY_GROUPS[page];

  return (
    <div>
      <ul className={styles.list}>
        {tree.map((node) => (
          <RuleRow key={ruleId(node.scope, node.key)} node={node} ancestors={[]} parentLabelIds={[]} isOn={isOn} hasFailed={hasFailed} onChange={(ancestors, changed, next) => void onChange(writesFor(isOn, ancestors, changed, next))} />
        ))}
      </ul>
      {empty !== undefined && tree[0].children.length === 0 ? <EmptyGroup {...empty} /> : null}
    </div>
  );
}
