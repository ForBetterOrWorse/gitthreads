import { Stack, Text, ToggleSwitch } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useEffect, useId, useMemo, useState } from 'react';
import { ATTENTION_LABELS, ATTENTION_ORDER, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import type { AlertRule } from '../../ipc/bindings/AlertRule';
import type { AlertScope } from '../../ipc/bindings/AlertScope';
import { getAlertRules, setAlertRule } from '../../ipc/commands';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import type { AlertPage } from '../../store/view-store';
import styles from './alert-settings.module.css';

type RuleNode = {
  scope: AlertScope;
  key: string;
  name: string;
  caption?: string;
  children: RuleNode[];
};

const GROUPS_CAPTION = 'Turning this off stops alerts for every group below.';

/** Each group's switch names its own group, so it never reads as every repository in the inbox. */
const OWNER_GROUP_SWITCHES = {
  viewer: { name: 'All your repositories', caption: 'Turning this off stops alerts for every repository below.' },
  organizations: { name: 'All organizations', caption: 'Turning this off stops alerts for every organization below.' },
  people: { name: 'All people', caption: "Turning this off stops alerts for every person's repositories below." },
};

type RuleWrite = { node: RuleNode; enabled: boolean };

/** Owner and repo keys compare case-insensitively, as they do in the database. */
function ruleId(scope: AlertScope, key: string): string {
  return `${scope}:${key.toLowerCase()}`;
}

function ownerNode(owner: OwnerNode): RuleNode {
  return {
    scope: 'owner',
    key: owner.login,
    name: owner.login,
    children: owner.repos.map((repo) => ({ scope: 'repo', key: repo.fullName, name: repo.name, children: [] })),
  };
}

/** A group's own switch heads its page and gates every owner below it. */
function ownerGroup(key: keyof typeof OWNER_GROUP_SWITCHES, owners: OwnerNode[]): RuleNode[] {
  return [{ scope: 'group', key, ...OWNER_GROUP_SWITCHES[key], children: owners.map(ownerNode) }];
}

/** Each page lists its rules in the order the inbox sidebar shows them. */
function buildRuleTree(groups: ReturnType<typeof buildNavTree>['groups']): Record<AlertPage, RuleNode[]> {
  return {
    priority: [
      { scope: 'group', key: 'bookmarked', name: 'Bookmarked', children: [] },
      {
        scope: 'group',
        key: 'need-attention',
        name: 'Need attention',
        caption: GROUPS_CAPTION,
        children: ATTENTION_ORDER.map((category) => ({ scope: 'category', key: category, name: ATTENTION_LABELS[category], children: [] })),
      },
      { scope: 'group', key: 'your-prs', name: 'Your PRs', children: [] },
      { scope: 'group', key: 'your-issues', name: 'Your issues', children: [] },
    ],
    viewer: ownerGroup('viewer', groups.viewer),
    organizations: ownerGroup('organizations', groups.organizations),
    people: ownerGroup('people', groups.people),
  };
}

/** Rust lists every group and category rule. A missing owner or repo rule means On. */
function isOn(enabled: Map<string, boolean>, node: RuleNode): boolean {
  return enabled.get(ruleId(node.scope, node.key)) ?? true;
}

/**
 * The writes one switch causes. A parent is on only while some row under it is on: turning off the
 * last child turns its parents off, and turning on a parent whose rows are all off turns them on.
 */
function writesFor(enabled: Map<string, boolean>, ancestors: RuleNode[], node: RuleNode, next: boolean): RuleWrite[] {
  const writes: RuleWrite[] = [{ node, enabled: next }];
  if (next) {
    if (node.children.length > 0 && node.children.every((child) => !isOn(enabled, child))) {
      writes.push(...node.children.map((child) => ({ node: child, enabled: true })));
    }
    return writes;
  }
  let changed = node;
  for (const parent of [...ancestors].reverse()) {
    const siblingsOff = parent.children.every((child) => child === changed || !isOn(enabled, child));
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
  enabled: Map<string, boolean>;
  onChange: (ancestors: RuleNode[], node: RuleNode, enabled: boolean) => void;
};

function RuleRow({ node, ancestors, parentLabelIds, enabled, onChange }: RuleRowProps) {
  const labelId = useId();
  const captionId = useId();
  const isBlock = node.scope === 'group' || node.scope === 'owner';
  const checked = isOn(enabled, node);
  const labelIds = node.scope === 'repo' ? [...parentLabelIds, labelId] : [labelId];
  // Owners sit level with their group switch, each as its own block, as groups do in the inbox sidebar.
  const childrenAreBlocks = node.children.some((child) => child.scope === 'owner');

  return (
    <li className={isBlock ? styles.group : undefined}>
      <Stack gap="none">
        <Stack direction="horizontal" align="center" justify="space-between" gap="spacious">
          <Text id={labelId} size="medium" weight={isBlock ? 'semibold' : 'normal'}>
            {node.name}
          </Text>
          <ToggleSwitch aria-labelledby={labelIds.join(' ')} aria-describedby={node.caption ? captionId : undefined} size="small" checked={checked} onChange={(next) => onChange(ancestors, node, next)} />
        </Stack>
        {node.caption ? (
          <Text id={captionId} size="small" className={styles.caption}>
            {node.caption}
          </Text>
        ) : null}
      </Stack>
      {node.children.length > 0 ? (
        <div className={styles.reveal} data-open={checked} inert={!checked} aria-hidden={!checked}>
          <ul className={childrenAreBlocks ? styles.blocks : styles.children}>
            {node.children.map((child) => (
              <RuleRow key={ruleId(child.scope, child.key)} node={child} ancestors={[...ancestors, node]} parentLabelIds={[labelId]} enabled={enabled} onChange={onChange} />
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

const EMPTY_GROUPS = {
  viewer: { heading: 'No repositories yet', description: 'Repositories you own show here when your inbox has notifications from them.' },
  organizations: { heading: 'No organizations yet', description: 'Organizations show here when your inbox has notifications from their repositories.' },
  people: { heading: 'No people yet', description: 'People show here when your inbox has notifications from their repositories.' },
};

function EmptyGroup({ page }: { page: keyof typeof EMPTY_GROUPS }) {
  const { heading, description } = EMPTY_GROUPS[page];
  return (
    <Blankslate border size="small">
      <Blankslate.Heading as="h3">{heading}</Blankslate.Heading>
      <Blankslate.Description>{description}</Blankslate.Description>
    </Blankslate>
  );
}

export function AlertSettings({ page }: { page: AlertPage }) {
  const [rules, setRules] = useState<AlertRule[] | null>(null);
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const tree = useMemo(() => buildRuleTree(buildNavTree(applyPending(threads, pending), accountLogin).groups)[page], [threads, pending, accountLogin, page]);
  const enabled = useMemo(() => new Map((rules ?? []).map((rule) => [ruleId(rule.scope, rule.key), rule.enabled])), [rules]);

  useEffect(() => {
    let active = true;
    void getAlertRules().then((loaded) => {
      if (active) {
        setRules(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function change(ancestors: RuleNode[], node: RuleNode, next: boolean) {
    const writes = writesFor(enabled, ancestors, node, next);
    await Promise.all(writes.map((write) => setAlertRule(write.node.scope, write.node.key, write.enabled)));
    const written = new Set(writes.map((write) => ruleId(write.node.scope, write.node.key)));
    setRules((current) => [...(current ?? []).filter((rule) => !written.has(ruleId(rule.scope, rule.key))), ...writes.map((write) => ({ scope: write.node.scope, key: write.node.key, enabled: write.enabled }))]);
  }

  if (!rules) {
    return null;
  }

  return (
    <div className={styles.tree}>
      <ul className={styles.list}>
        {tree.map((node) => (
          <RuleRow key={ruleId(node.scope, node.key)} node={node} ancestors={[]} parentLabelIds={[]} enabled={enabled} onChange={(ancestors, changed, next) => void change(ancestors, changed, next)} />
        ))}
      </ul>
      {page !== 'priority' && tree[0].children.length === 0 ? <EmptyGroup page={page} /> : null}
    </div>
  );
}
