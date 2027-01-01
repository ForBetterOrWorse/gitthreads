import { TriangleDownIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, Label, SelectPanel, Spinner, Stack } from '@primer/react';
import { FeatureFlags } from '@primer/react/experimental';
import { useEffect, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { lookUpBot } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { BotLogo, OwnerLogo } from '../nav-icons';
import { authorValue, labelId, repositoryId, repositoryValue, splitId, typedLogin, TYPES, type DraftField } from './auto-done-draft';
import { authorName, cased, repositoryName, STATUS_WORDS, TYPE_WORDS } from './auto-done-sentence';
import { ChosenValue } from './chosen-value';

const LOOKUP_DELAY_MS = 400;
const CHECKING = 'Checking GitHub…';
// Primer lists the chosen values first, as its guidelines ask, only with this flag.
const CHOSEN_FIRST = { primer_react_select_panel_order_selected_at_top: true };
const GROUP_IDS = ['group:you', 'group:people', 'group:bots'];

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How a chosen value reads, with GitHub's casing where the stored threads know it. */
export function valueName(field: DraftField, id: string, choices: AutoDoneFilterChoices): string {
  switch (field) {
    case 'author':
    case 'except-author':
      return authorName(authorValue(id), choices);
    case 'label':
      return cased(splitId(id).name, choices.labels);
    case 'repository':
      return repositoryName(repositoryValue(id), choices);
    case 'type':
      return capitalized(TYPE_WORDS[id as keyof typeof TYPE_WORDS]);
    case 'status':
      return capitalized(STATUS_WORDS[id as keyof typeof STATUS_WORDS]);
    case 'activity':
      return ATTENTION_LABELS[id as keyof typeof ATTENTION_LABELS];
  }
}

type AnchorProps = {
  /** The button's accessible name: the condition, then its values. */
  name: string;
  describedBy: string | undefined;
  /** What the button shows. */
  children: ReactNode;
};

type ChooseProps = {
  /** Names the open list, such as "Choose labels". */
  title: string;
  anchor: AnchorProps;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The values checked in the open list. */
  selection: string[];
  onSelect: (values: string[]) => void;
  choices: AutoDoneFilterChoices;
};

type ShortListField = 'type' | 'status' | 'activity';

/** A short, fixed list, so a menu with no search. */
function ShortListPicker({ field, anchor, open, onOpenChange, selection, options, descriptions, onSelect, choices }: ChooseProps & { field: ShortListField; options: string[]; descriptions?: Record<string, string> }) {
  function toggle(option: string) {
    onSelect(selection.includes(option) ? selection.filter((value) => value !== option) : options.filter((value) => value === option || selection.includes(value)));
  }

  return (
    <ActionMenu open={open} onOpenChange={onOpenChange}>
      <ActionMenu.Button type="button" size="small" block labelWrap alignContent="start" aria-label={anchor.name} aria-describedby={anchor.describedBy} data-choose>
        {anchor.children}
      </ActionMenu.Button>
      <ActionMenu.Overlay width={field === 'status' ? 'medium' : 'small'}>
        <ActionList selectionVariant="multiple">
          {options.map((option) => (
            <ActionList.Item
              key={option}
              selected={selection.includes(option)}
              onSelect={(event) => {
                // Keeps the menu open for the next choice.
                event.preventDefault();
                toggle(option);
              }}
            >
              {valueName(field, option, choices)}
              {descriptions ? <ActionList.Description variant="block">{descriptions[option]}</ActionList.Description> : null}
            </ActionList.Item>
          ))}
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}

type SearchKind = 'author' | 'except-author' | 'label' | 'repository';

type PickerItem = {
  id: string;
  text: string;
  leadingVisual?: () => React.JSX.Element;
  groupId?: string;
  disabled?: boolean;
  selected?: undefined;
  description?: string;
  descriptionVariant?: 'inline';
};

// Primer types a description as text, and it is the only slot beside an item's name. It renders any node.
const BOT_LABEL = (<Label variant="secondary">Bot</Label>) as unknown as string;

const SEARCH_LABELS: Record<SearchKind, string> = {
  author: 'Search or type a login',
  'except-author': 'Search or type a login',
  label: 'Search or type a label',
  repository: 'Search or type owner/name',
};

function authorItem(kind: 'person' | 'bot', login: string, avatarUrl: string): PickerItem {
  return {
    id: `${kind}:${login.toLowerCase()}`,
    text: login,
    groupId: 'people',
    leadingVisual: kind === 'bot' ? () => <BotLogo avatarUrl={avatarUrl} /> : () => <OwnerLogo avatarUrl={avatarUrl} square={false} />,
    ...(kind === 'bot' ? { description: BOT_LABEL, descriptionVariant: 'inline' as const } : {}),
  };
}

/** A repository, or all of an owner's, behind the owner's logo. */
function repositoryItem(id: string, text: string, choices: AutoDoneFilterChoices): PickerItem {
  const owner = splitId(id).name.split('/')[0];
  const known = choices.owners.find(({ login }) => login.toLowerCase() === owner);
  return { id, text, leadingVisual: () => <OwnerLogo avatarUrl={known?.avatarUrl ?? ''} square={known?.isOrganization ?? true} /> };
}

/** Everything the stored threads offer for a field, and every chosen value they don't. */
function knownItems(field: SearchKind, choices: AutoDoneFilterChoices, values: string[]): Map<string, PickerItem> {
  let offered: PickerItem[];
  if (field === 'label') {
    offered = choices.labels.map((label) => ({ id: `label:${label.toLowerCase()}`, text: label }));
  } else if (field === 'repository') {
    const owners = choices.repositories.map((repository) => repository.split('/')[0]);
    offered = [...owners.map((owner) => repositoryItem(`owner:${owner.toLowerCase()}`, `${owner}/*`, choices)), ...choices.repositories.map((repository) => repositoryItem(`repo:${repository.toLowerCase()}`, repository, choices))].sort((a, b) =>
      a.text.localeCompare(b.text)
    );
  } else {
    const groups = field === 'author' ? GROUP_IDS.map((id) => ({ id, text: valueName(field, id, choices), groupId: 'groups' })) : [];
    offered = [...groups, ...choices.authors.map(({ kind, login, avatarUrl }) => authorItem(kind, login, avatarUrl))];
  }
  const items = new Map(offered.map((item) => [item.id, item]));
  values
    .filter((id) => !items.has(id))
    .forEach((id) => {
      const { kind, name } = splitId(id);
      if (kind === 'person' || kind === 'bot') {
        items.set(id, authorItem(kind, name, ''));
      } else if (field === 'repository') {
        items.set(id, repositoryItem(id, valueName(field, id, choices), choices));
      } else {
        items.set(id, { id, text: valueName(field, id, choices) });
      }
    });
  return items;
}

/** The answer for the login being typed, or `null` until GitHub answers. An answer for earlier text is dropped. */
function useBotLookup(login: string | null): BotLookup | null {
  const [lookup, setLookup] = useState<{ login: string; result: BotLookup } | null>(null);

  useEffect(() => {
    if (login === null) {
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      void lookUpBot(login).then((result) => {
        if (current) {
          setLookup({ login, result });
        }
      });
    }, LOOKUP_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [login]);

  return lookup !== null && lookup.login === login ? lookup.result : null;
}

function emptyMessage(field: SearchKind, typed: string, ownLogin: boolean): { title: string; body: string; variant: 'empty' } {
  if (typed === '') {
    const [title, body] = {
      author: ['No authors yet', 'Type a login to add it.'],
      'except-author': ['No authors yet', 'Type a login to add it.'],
      label: ['No labels yet', 'Type a label to add it.'],
      repository: ['No repositories yet', 'Type owner/name to add it.'],
    }[field];
    return { title, body, variant: 'empty' };
  }
  let body = field === 'repository' ? 'Type a repository as owner/name, or an owner.' : 'Use only letters, numbers, hyphens, and underscores.';
  // Only the list of excluded authors has nothing for the user's own login.
  if (ownLogin) {
    body = 'Your own threads are left out unless "Author is any of" includes You.';
  }
  return { title: 'No matches', body, variant: 'empty' };
}

function SearchPicker({ field, title, anchor, open, onOpenChange, values, selection, onSelect, choices }: ChooseProps & { field: SearchKind; values: string[] }) {
  const [filter, setFilter] = useState('');
  const viewer = useSessionStore((state) => state.session?.account?.login.toLowerCase());
  const typed = filter.trim();
  const query = typed.toLowerCase();
  const isAuthor = field === 'author' || field === 'except-author';

  // Memoized, because new items remount every avatar and make Primer scroll the list again.
  // The saved values stay listed after they are unchecked, so a slip can be undone.
  const known = useMemo(() => knownItems(field, choices, [...new Set([...values, ...selection])]), [field, choices, values, selection]);
  const login = useMemo(() => (isAuthor ? typedLogin(typed) : null), [isAuthor, typed]);
  // A listed name answers the typing. "[bot]" asks for the bot, so a person with that login doesn't.
  const offersLogin = login !== null && login.login !== viewer && !known.has(`bot:${login.login}`) && !(login.person && known.has(`person:${login.login}`));
  const lookupLogin = open && offersLogin && login.bot ? login.login : null;
  const result = useBotLookup(lookupLogin);
  const checking = lookupLogin !== null && result === null;
  useAnnounceOnShow(checking ? CHECKING : null);

  const items = useMemo(() => {
    // A login typed with "[bot]" names a bot whose listed name has no suffix.
    const suffixed = login !== null && !login.person && login.bot ? `bot:${login.login}` : null;
    const listed = [...known.values()].filter((item) => item.text.toLowerCase().includes(query) || item.id === suffixed || (item.id === 'group:you' && query === viewer));

    if (field === 'label' || field === 'repository') {
      const id = field === 'label' ? labelId(typed) : repositoryId(typed);
      if (id !== null && !known.has(id)) {
        listed.push({ id, text: `Add '${typed}'` });
      }
    } else if (offersLogin) {
      const addAs = (kind: 'person' | 'bot'): PickerItem => ({ id: `${kind}:${login.login}`, text: `Add '${login.login}' as a ${kind}`, groupId: 'people' });
      if (!login.bot) {
        listed.push(addAs('person'));
      } else if (checking) {
        listed.push({ id: 'checking', text: CHECKING, groupId: 'people', disabled: true, selected: undefined, leadingVisual: () => <Spinner size="small" srText={null} /> });
      } else if (result?.kind === 'found') {
        listed.push(authorItem('bot', result.login, result.avatarUrl));
      } else if (result !== null) {
        listed.push(addAs('bot'), ...(login.person ? [addAs('person')] : []));
      }
    }
    return listed;
  }, [field, known, typed, query, viewer, login, offersLogin, checking, result]);

  const groups = [
    { groupId: 'groups', header: { title: 'Groups' } },
    { groupId: 'people', header: { title: 'People and bots' } },
  ].filter(({ groupId }) => items.some((item) => item.groupId === groupId));

  return (
    <FeatureFlags flags={CHOSEN_FIRST}>
      <SelectPanel
        title={title}
        placeholderText={SEARCH_LABELS[field]}
        open={open}
        onOpenChange={(next: boolean) => {
          onOpenChange(next);
          if (!next) {
            setFilter('');
          }
        }}
        items={items}
        groupMetadata={field === 'author' && groups.length > 0 ? groups : undefined}
        selected={selection.map((id) => ({ id, text: known.get(id)?.text }))}
        onSelectedChange={(selected: { id?: string | number }[]) => onSelect(selected.map((item) => String(item.id)))}
        filterValue={filter}
        onFilterChange={setFilter}
        loading={false}
        message={items.length === 0 ? emptyMessage(field, typed, isAuthor && query === viewer) : undefined}
        width="medium"
        renderAnchor={({ children: _selected, 'aria-labelledby': _labelledBy, ...anchorProps }: ComponentPropsWithoutRef<'button'>) => (
          <Button {...anchorProps} type="button" size="small" block labelWrap alignContent="start" trailingAction={TriangleDownIcon} aria-label={anchor.name} aria-describedby={anchor.describedBy} data-choose>
            {anchor.children}
          </Button>
        )}
      />
    </FeatureFlags>
  );
}

type ValuePickerProps = {
  field: DraftField;
  /** The condition's name, such as "Label", which starts the button's accessible name. */
  label: string;
  /** Names the open list, and fills the button while nothing is chosen. */
  title: string;
  describedBy: string | undefined;
  values: string[];
  statuses: string[];
  /** The text under each status's name. */
  statusDescriptions: Record<string, string>;
  activities: string[];
  choices: AutoDoneFilterChoices;
  onChange: (values: string[]) => void;
};

/**
 * One button that shows a condition's values and opens the list to change them.
 * The changes apply when the list closes, because Primer doesn't move an open list when its button grows.
 */
export function ValuePicker({ field, label, title, describedBy, values, statuses, statusDescriptions, activities, choices, onChange }: ValuePickerProps) {
  const [selection, setSelection] = useState<string[] | null>(null);
  const names = values.map((id) => valueName(field, id, choices));
  const shared: ChooseProps = {
    title,
    anchor: {
      name: `${label}: ${names.length > 0 ? names.join(', ') : title}`,
      describedBy,
      children:
        names.length > 0 ? (
          <Stack as="span" direction="horizontal" gap="tight" wrap="wrap">
            {names.map((name, index) => (
              <ChosenValue key={values[index]} field={field === 'except-author' ? 'author' : field}>
                {name}
              </ChosenValue>
            ))}
          </Stack>
        ) : (
          title
        ),
    },
    open: selection !== null,
    onOpenChange: (open) => {
      if (open) {
        setSelection(values);
      } else if (selection !== null) {
        onChange(selection);
        setSelection(null);
      }
    },
    selection: selection ?? values,
    onSelect: setSelection,
    choices,
  };

  return field === 'type' || field === 'status' || field === 'activity' ? (
    <ShortListPicker field={field} options={{ type: TYPES, status: statuses, activity: activities }[field]} descriptions={field === 'status' ? statusDescriptions : undefined} {...shared} />
  ) : (
    <SearchPicker field={field} values={values} {...shared} />
  );
}
