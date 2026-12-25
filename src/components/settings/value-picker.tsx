import { TriangleDownIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, SelectPanel, Spinner } from '@primer/react';
import { useEffect, useMemo, useState, type ComponentPropsWithoutRef } from 'react';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { lookUpBot } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { BotLogo, OwnerLogo } from '../nav-icons';
import { authorValue, labelId, repositoryId, repositoryValue, splitId, typedLogin, TYPES, type DraftField } from './auto-done-draft';
import { authorName, cased, repositoryName, STATUS_WORDS, TYPE_WORDS } from './auto-done-sentence';

const LOOKUP_DELAY_MS = 400;
const CHECKING = 'Checking GitHub…';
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
  }
}

type ChooseProps = {
  /** The button's accessible name, which starts with its visible word. */
  name: string;
  describedBy: string | undefined;
  values: string[];
  onChange: (values: string[]) => void;
};

/** A short, fixed list, so a menu with no search. */
function ShortListPicker({ field, name, describedBy, values, options, onChange, choices }: ChooseProps & { field: 'type' | 'status'; options: string[]; choices: AutoDoneFilterChoices }) {
  function toggle(option: string) {
    onChange(values.includes(option) ? values.filter((value) => value !== option) : options.filter((value) => value === option || values.includes(value)));
  }

  return (
    <ActionMenu>
      <ActionMenu.Button type="button" size="small" aria-label={name} aria-describedby={describedBy} data-choose>
        Choose
      </ActionMenu.Button>
      <ActionMenu.Overlay width="small">
        <ActionList selectionVariant="multiple">
          {options.map((option) => (
            <ActionList.Item
              key={option}
              selected={values.includes(option)}
              onSelect={(event) => {
                // Keeps the menu open for the next choice.
                event.preventDefault();
                toggle(option);
              }}
            >
              {valueName(field, option, choices)}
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
};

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
  };
}

/** Everything the stored threads offer for a field, and every chosen value they don't. */
function knownItems(field: SearchKind, choices: AutoDoneFilterChoices, values: string[]): Map<string, PickerItem> {
  let offered: PickerItem[];
  if (field === 'label') {
    offered = choices.labels.map((label) => ({ id: `label:${label.toLowerCase()}`, text: label }));
  } else if (field === 'repository') {
    const owners = choices.repositories.map((repository) => repository.split('/')[0]);
    offered = [...owners.map((owner) => ({ id: `owner:${owner.toLowerCase()}`, text: `${owner}/*` })), ...choices.repositories.map((repository) => ({ id: `repo:${repository.toLowerCase()}`, text: repository }))].sort((a, b) =>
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
      items.set(id, kind === 'person' || kind === 'bot' ? authorItem(kind, name, '') : { id, text: valueName(field, id, choices) });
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
    body = 'Your own threads are left out unless Author includes You.';
  }
  return { title: 'No matches', body, variant: 'empty' };
}

function SearchPicker({ field, name, describedBy, values, onChange, choices }: ChooseProps & { field: SearchKind; choices: AutoDoneFilterChoices }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const viewer = useSessionStore((state) => state.session?.account?.login.toLowerCase());
  const typed = filter.trim();
  const query = typed.toLowerCase();
  const isAuthor = field === 'author' || field === 'except-author';

  // Memoized, because new items remount every avatar and make Primer scroll the list again.
  const known = useMemo(() => knownItems(field, choices, values), [field, choices, values]);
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
        listed.push({ id, text: `Use '${typed}'` });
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
    <SelectPanel
      title={name}
      placeholderText={SEARCH_LABELS[field]}
      open={open}
      onOpenChange={(next: boolean) => {
        setOpen(next);
        if (!next) {
          setFilter('');
        }
      }}
      items={items}
      groupMetadata={field === 'author' && groups.length > 0 ? groups : undefined}
      selected={values.map((id) => ({ id, text: known.get(id)?.text }))}
      onSelectedChange={(selected: { id?: string | number }[]) => onChange(selected.map((item) => String(item.id)))}
      filterValue={filter}
      onFilterChange={setFilter}
      loading={false}
      message={items.length === 0 ? emptyMessage(field, typed, isAuthor && query === viewer) : undefined}
      width="medium"
      renderAnchor={({ children: _selected, 'aria-labelledby': _labelledBy, ...anchor }: ComponentPropsWithoutRef<'button'>) => (
        <Button {...anchor} type="button" size="small" trailingAction={TriangleDownIcon} aria-label={name} aria-describedby={describedBy} data-choose>
          Choose
        </Button>
      )}
    />
  );
}

/** The "Choose" button of a condition, and the list it opens. Choosing changes only the draft. */
export function ValuePicker({ field, statuses, ...props }: ChooseProps & { field: DraftField; statuses: string[]; choices: AutoDoneFilterChoices }) {
  return field === 'type' || field === 'status' ? <ShortListPicker field={field} options={field === 'type' ? TYPES : statuses} {...props} /> : <SearchPicker field={field} {...props} />;
}
