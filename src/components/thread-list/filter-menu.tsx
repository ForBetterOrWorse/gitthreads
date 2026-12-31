import {
  CheckCircleIcon,
  CheckIcon,
  ClockIcon,
  DotFillIcon,
  DotIcon,
  FilterIcon,
  GitMergeIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  HistoryIcon,
  HubotIcon,
  IssueClosedIcon,
  IssueDraftIcon,
  IssueOpenedIcon,
  PeopleIcon,
  PersonIcon,
  SquirrelIcon,
  XCircleIcon,
  XIcon,
  type Icon,
} from '@primer/octicons-react';
import { ActionList, ActionMenu } from '@primer/react';
import { type SyntheticEvent } from 'react';
import type { ListFilters } from '../../store/view-store';
import { ShortcutIconButton } from '../shortcut-icon-button';
import styles from './filter-menu.module.css';

/** The trigger's id. The filter menu shortcut clicks it to open the menu. */
export const FILTER_BUTTON_ID = 'filter-menu-button';

export type IconTone = 'muted' | 'open' | 'done' | 'closed' | 'accent' | 'success' | 'danger' | 'attention';

export type FilterOption = { value: string; label: string; icon: Icon; tone: IconTone };

export type FilterGroup = { id: string; heading: string; options: FilterOption[] };

/** The groups with fixed choices that the inbox lists share. Team choices come from the list. */
type InboxGroupId = Exclude<keyof ListFilters, 'teams' | 'reminders'>;

/** Status and check icons and colors match those on thread rows, so each reads the same in both places. Mixed lists use the issue icon for states shared by pull requests and issues; authored lists use their subject's draft icon. */
const INBOX_OPTIONS: Record<InboxGroupId, FilterOption[]> = {
  types: [
    { value: 'pull-request', label: 'Pull requests', icon: GitPullRequestIcon, tone: 'muted' },
    { value: 'issue', label: 'Issues', icon: IssueOpenedIcon, tone: 'muted' },
    { value: 'other', label: 'Other', icon: SquirrelIcon, tone: 'muted' },
  ],
  statuses: [
    { value: 'open', label: 'Open', icon: CheckCircleIcon, tone: 'open' },
    { value: 'draft', label: 'Draft', icon: IssueDraftIcon, tone: 'muted' },
    { value: 'merged', label: 'Merged', icon: GitMergeIcon, tone: 'done' },
    { value: 'completed', label: 'Completed', icon: IssueClosedIcon, tone: 'done' },
    { value: 'closed', label: 'Closed', icon: XCircleIcon, tone: 'closed' },
  ],
  checks: [
    { value: 'failing', label: 'Failing', icon: XIcon, tone: 'danger' },
    { value: 'running', label: 'Running', icon: DotFillIcon, tone: 'attention' },
    { value: 'passing', label: 'Passing', icon: CheckIcon, tone: 'success' },
  ],
  authors: [
    { value: 'people', label: 'People', icon: PersonIcon, tone: 'muted' },
    { value: 'bot', label: 'Bots', icon: HubotIcon, tone: 'muted' },
  ],
  readStates: [
    { value: 'read', label: 'Read', icon: DotIcon, tone: 'accent' },
    { value: 'unread', label: 'Unread', icon: DotFillIcon, tone: 'accent' },
  ],
};

const INBOX_HEADINGS: Record<InboxGroupId, string> = { types: 'Type', statuses: 'Status', checks: 'Checks', authors: 'Author', readStates: 'Read' };

/** Your PRs and Your issues hold one type, so they hide the Type group and offer only the statuses that type can have. */
const AUTHORED_STATUSES: Record<'pr' | 'issue', readonly string[]> = {
  pr: ['open', 'draft', 'merged', 'closed'],
  issue: ['open', 'draft', 'completed', 'closed'],
};

/**
 * The inbox's filter groups. Pass the subject of a Your PRs or Your issues view to narrow them.
 * `teams` are the team handles a team list can narrow to. The Team group shows when there are two or more, since one choice would narrow nothing, or while one is chosen, so the user can turn it off.
 */
export function inboxFilterGroups(authoredSubject: 'pr' | 'issue' | null, teams: readonly string[] = [], chosenTeams: readonly string[] = []): FilterGroup[] {
  const groups = (Object.keys(INBOX_HEADINGS) as InboxGroupId[])
    .map((id) => {
      const options = INBOX_OPTIONS[id];
      if (authoredSubject === null) {
        return { id, heading: INBOX_HEADINGS[id], options };
      }
      if (id === 'statuses') {
        const filteredOptions = options.filter((option) => AUTHORED_STATUSES[authoredSubject].includes(option.value));
        return {
          id,
          heading: INBOX_HEADINGS[id],
          options: filteredOptions.map((option) => {
            if (option.value !== 'draft') {
              return option;
            }
            return { ...option, icon: authoredSubject === 'pr' ? GitPullRequestDraftIcon : IssueDraftIcon };
          }),
        };
      }
      // Only pull requests have checks.
      const shown = id === 'readStates' || (id === 'checks' && authoredSubject === 'pr');
      return { id, heading: INBOX_HEADINGS[id], options: shown ? options : [] };
    })
    .filter((group) => group.options.length > 0);
  if (teams.length < 2 && chosenTeams.length === 0) {
    return groups;
  }
  const teamGroup: FilterGroup = { id: 'teams', heading: 'Team', options: teams.map((team) => ({ value: team, label: team, icon: PeopleIcon, tone: 'muted' })) };
  // Read stays last in every list.
  return [...groups.slice(0, -1), teamGroup, ...groups.slice(-1)];
}

const REMINDER_GROUP: FilterGroup = {
  id: 'reminders',
  heading: 'Reminder',
  options: [
    { value: 'upcoming', label: 'Upcoming', icon: ClockIcon, tone: 'muted' },
    { value: 'past', label: 'Past due', icon: HistoryIcon, tone: 'muted' },
  ],
};

/** The groups of the Reminders view. A search of all repositories started there takes only Type, so `listShown` is false for it. */
export function reminderFilterGroups(listShown: boolean): FilterGroup[] {
  const types: FilterGroup = { id: 'types', heading: INBOX_HEADINGS.types, options: INBOX_OPTIONS.types };
  return listShown ? [REMINDER_GROUP, types] : [types];
}

/** The groups of the Done view. Its threads are all finished with, so Read and Checks don't apply. */
export function doneFilterGroups(): FilterGroup[] {
  return (['types', 'statuses', 'authors'] as const).map((id) => ({ id, heading: INBOX_HEADINGS[id], options: INBOX_OPTIONS[id] }));
}

type FilterMenuProps<Selection extends Record<string, readonly string[]>> = {
  groups: FilterGroup[];
  /** The chosen values of each group, by group id. */
  selection: Selection;
  onSelectionChange: (selection: Selection) => void;
};

/** An icon-only trigger, so the search field gets the room. A dot marks a narrowed list without opening the menu, and the name says how many choices are on. */
export function FilterMenu<Selection extends Record<string, readonly string[]>>({ groups, selection, onSelectionChange }: FilterMenuProps<Selection>) {
  const activeCount = groups.reduce((total, group) => total + (selection[group.id]?.length ?? 0), 0);

  // Picking several choices is the point of the menu, so it stays open after each one.
  function select(event: SyntheticEvent, groupId: string, value: string) {
    event.preventDefault();
    const values = selection[groupId] ?? [];
    const next = values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
    onSelectionChange({ ...selection, [groupId]: next });
  }

  return (
    <ActionMenu>
      <ActionMenu.Anchor id={FILTER_BUTTON_ID}>
        <ShortcutIconButton icon={FilterIcon} aria-label={activeCount > 0 ? `Filter, ${activeCount} on` : 'Filter'} shortcut="filterMenu" notificationIndicator={activeCount > 0 ? 'icon' : undefined} />
      </ActionMenu.Anchor>
      <ActionMenu.Overlay align="end" className={styles.overlay}>
        <ActionList aria-label="Filter">
          {groups.map((group) => (
            <ActionList.Group key={group.id} selectionVariant="multiple">
              <ActionList.GroupHeading>{group.heading}</ActionList.GroupHeading>
              {group.options.map((option) => (
                <ActionList.Item key={option.value} role="menuitemcheckbox" selected={selection[group.id]?.includes(option.value) === true} onSelect={(event) => select(event, group.id, option.value)}>
                  <ActionList.LeadingVisual>
                    <option.icon className={styles.icon} data-tone={option.tone} />
                  </ActionList.LeadingVisual>
                  {option.label}
                </ActionList.Item>
              ))}
            </ActionList.Group>
          ))}
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}
