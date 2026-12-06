import { BellIcon, CheckCircleIcon, DotFillIcon, DotIcon, FilterIcon, GitMergeIcon, GitPullRequestDraftIcon, GitPullRequestIcon, IssueClosedIcon, IssueOpenedIcon, XCircleIcon, type Icon } from '@primer/octicons-react';
import { ActionList, ActionMenu, IconButton, Text } from '@primer/react';
import { KeybindingHint } from '@primer/react/experimental';
import { useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { usePreferencesStore } from '../../store/preferences-store';
import type { ListFilters } from '../../store/view-store';
import styles from './filter-menu.module.css';

/** The trigger's id. The Shift+S shortcut clicks it to open the menu. */
export const FILTER_BUTTON_ID = 'filter-menu-button';

type IconTone = 'muted' | 'open' | 'done' | 'closed' | 'accent';

type FilterGroup = keyof ListFilters;

/**
 * `key` is the number that toggles the option while the menu is open. Each option keeps its number in every list,
 * so a number does the same thing in Your PRs, where the Type group is hidden, as in Inbox.
 */
type FilterOption = { group: FilterGroup; value: string; label: string; icon: Icon; tone: IconTone; key: string };

/** Status icons and colors match the state icons on thread rows, so a status reads the same in both places. */
const OPTIONS: FilterOption[] = [
  { group: 'types', value: 'pull-request', label: 'Pull requests', icon: GitPullRequestIcon, tone: 'muted', key: '1' },
  { group: 'types', value: 'issue', label: 'Issues', icon: IssueOpenedIcon, tone: 'muted', key: '2' },
  { group: 'types', value: 'other', label: 'Other', icon: BellIcon, tone: 'muted', key: '3' },
  { group: 'statuses', value: 'open', label: 'Open', icon: CheckCircleIcon, tone: 'open', key: '4' },
  { group: 'statuses', value: 'draft', label: 'Draft', icon: GitPullRequestDraftIcon, tone: 'muted', key: '5' },
  { group: 'statuses', value: 'merged', label: 'Merged', icon: GitMergeIcon, tone: 'done', key: '6' },
  { group: 'statuses', value: 'completed', label: 'Completed', icon: IssueClosedIcon, tone: 'done', key: '7' },
  { group: 'statuses', value: 'closed', label: 'Closed', icon: XCircleIcon, tone: 'closed', key: '8' },
  { group: 'readStates', value: 'read', label: 'Read', icon: DotIcon, tone: 'accent', key: '9' },
  { group: 'readStates', value: 'unread', label: 'Unread', icon: DotFillIcon, tone: 'accent', key: '0' },
];

const GROUP_HEADINGS: Record<FilterGroup, string> = { types: 'Type', statuses: 'Status', readStates: 'Read' };

/** Your PRs and Your issues hold one type, so they hide the Type group and offer only the statuses that type can have. */
const AUTHORED_STATUSES: Record<'pr' | 'issue', readonly string[]> = {
  pr: ['open', 'draft', 'merged', 'closed'],
  issue: ['open', 'completed', 'closed'],
};

function offeredOptions(authoredSubject: 'pr' | 'issue' | null): FilterOption[] {
  if (authoredSubject === null) {
    return OPTIONS;
  }
  return OPTIONS.filter((option) => option.group === 'readStates' || (option.group === 'statuses' && AUTHORED_STATUSES[authoredSubject].includes(option.value)));
}

function isOn(filters: ListFilters, option: FilterOption): boolean {
  return (filters[option.group] as readonly string[]).includes(option.value);
}

function toggled(filters: ListFilters, option: FilterOption): ListFilters {
  const values = filters[option.group] as readonly string[];
  const next = values.includes(option.value) ? values.filter((value) => value !== option.value) : [...values, option.value];
  return { ...filters, [option.group]: next };
}

type FilterMenuProps = {
  /** Set in a Your PRs or Your issues view, which hides the Type group. */
  authoredSubject: 'pr' | 'issue' | null;
  filters: ListFilters;
  onFiltersChange: (filters: ListFilters) => void;
};

/** An icon-only trigger, so the search field gets the room. A dot marks a narrowed list without opening the menu, and the name says how many choices are on. */
export function FilterMenu({ authoredSubject, filters, onFiltersChange }: FilterMenuProps) {
  const activeCount = filters.types.length + filters.statuses.length + filters.readStates.length;
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const options = offeredOptions(authoredSubject);
  const groups = (Object.keys(GROUP_HEADINGS) as FilterGroup[]).map((group) => ({ group, options: options.filter((option) => option.group === group) })).filter(({ options: inGroup }) => inGroup.length > 0);

  // Picking several choices is the point of the menu, so it stays open after each one.
  function select(event: SyntheticEvent, option: FilterOption) {
    event.preventDefault();
    onFiltersChange(toggled(filters, option));
  }

  /**
   * A number toggles its option and moves focus there, so the check mark the user just set is where focus is.
   * The menu runs it in the capture phase because Primer's menu stops every letter and digit in the bubble phase for its type-ahead.
   * The trigger runs it too, because Primer leaves focus on the trigger when a mouse click opens the menu.
   */
  function handleNumberKey(event: KeyboardEvent<HTMLElement>) {
    if (!singleKeyShortcuts || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const option = options.find((candidate) => candidate.key === event.key);
    if (option === undefined) {
      return;
    }
    select(event, option);
    event.stopPropagation();
    listRef.current?.querySelector<HTMLElement>(`[aria-keyshortcuts="${option.key}"]`)?.focus();
  }

  return (
    <ActionMenu open={open} onOpenChange={setOpen}>
      <ActionMenu.Anchor id={FILTER_BUTTON_ID}>
        <IconButton icon={FilterIcon} aria-label={activeCount > 0 ? `Filter, ${activeCount} on` : 'Filter'} notificationIndicator={activeCount > 0 ? 'icon' : undefined} onKeyDown={open ? handleNumberKey : undefined} />
      </ActionMenu.Anchor>
      <ActionMenu.Overlay align="end" className={styles.menu} onKeyDownCapture={handleNumberKey}>
        <ActionList ref={listRef} aria-label="Filter">
          {groups.map(({ group, options: inGroup }) => (
            <ActionList.Group key={group} selectionVariant="multiple">
              <ActionList.GroupHeading>{GROUP_HEADINGS[group]}</ActionList.GroupHeading>
              {inGroup.map((option) => (
                <ActionList.Item key={option.value} role="menuitemcheckbox" selected={isOn(filters, option)} aria-keyshortcuts={singleKeyShortcuts ? option.key : undefined} onSelect={(event) => select(event, option)}>
                  <ActionList.LeadingVisual>
                    <option.icon className={styles.icon} data-tone={option.tone} />
                  </ActionList.LeadingVisual>
                  {option.label}
                  {singleKeyShortcuts ? (
                    <ActionList.TrailingVisual>
                      <KeybindingHint keys={option.key} />
                    </ActionList.TrailingVisual>
                  ) : null}
                </ActionList.Item>
              ))}
            </ActionList.Group>
          ))}
        </ActionList>
        {singleKeyShortcuts ? (
          <Text as="p" className={styles.footer}>
            Use <KeybindingHint keys="Shift+S" /> to open this menu.
          </Text>
        ) : null}
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}
