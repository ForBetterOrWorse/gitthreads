import { Autocomplete, Avatar, FormControl, Spinner, Stack } from '@primer/react';
import { useEffect, useId, useState } from 'react';
import type { Ref } from 'react';
import type { AutocompleteMenuProps } from '@primer/react';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import { knownBots, lookUpBot } from '../../ipc/commands';
import { BOT_LOOKUP_UNAVAILABLE, BOT_NAME_INVALID, describeBotNotFound } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import styles from './add-bot-field.module.css';
import { SettingSaveError } from './setting-save-error';

const LOOKUP_DELAY_MS = 400;
const STATUS_ID = 'lookup-status';

/** The same name rule the core applies: trimmed, lowercase, without a trailing "[bot]". */
function normalizeBotLogin(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/, '');
}

function isValidBotLogin(login: string): boolean {
  return /^[a-z0-9-]+$/.test(login);
}

type Props = {
  /** Normalized logins that already have their own section. */
  listed: string[];
  /** Resolves true when the bot was added. */
  onAdd: (login: string) => Promise<boolean>;
  failed: boolean;
  inputRef: Ref<HTMLInputElement>;
};

export function AddBotField({ listed, onAdd, failed, inputRef }: Props) {
  const labelId = useId();
  const invalidId = useId();
  const errorId = useId();
  const [text, setText] = useState('');
  const [known, setKnown] = useState<string[]>([]);
  const [lookup, setLookup] = useState<{ name: string; result: BotLookup } | null>(null);

  const name = normalizeBotLogin(text);
  const invalid = name !== '' && !isValidBotLogin(name);
  const isListed = listed.includes(name);
  const lookupName = name !== '' && !invalid && !isListed && !known.includes(name) ? name : null;
  const result = lookup?.name === name ? lookup.result : null;

  useEffect(() => {
    void knownBots().then(setKnown);
  }, []);

  useEffect(() => {
    if (lookupName === null) {
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      void lookUpBot(lookupName).then((found) => {
        if (current) {
          setLookup({ name: lookupName, result: found });
        }
      });
    }, LOOKUP_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [lookupName]);

  const foundLogin = result?.kind === 'found' ? result.login : null;
  const foundAvatarUrl = result?.kind === 'found' ? result.avatarUrl : null;
  const logins = known.filter((login) => !listed.includes(login) && login.startsWith(name));
  if (foundLogin !== null && !logins.includes(foundLogin)) {
    logins.push(foundLogin);
  }
  // A name row already answers the typing, so a lookup that found nothing or failed adds only noise beside it.
  const statusMessage = invalid
    ? null
    : isListed
      ? `'${name}' already has its own settings.`
      : lookupName === null || result === null
        ? null
        : result.kind === 'found'
          ? `Found '${result.login}' on GitHub.`
          : logins.length > 0
            ? null
            : result.kind === 'notFound'
              ? describeBotNotFound(lookupName)
              : BOT_LOOKUP_UNAVAILABLE;
  useAnnounceOnShow(invalid ? BOT_NAME_INVALID : statusMessage);

  const items: AutocompleteMenuProps['items'] = logins.sort().map((login) => ({
    id: login,
    // Primer completes the typed text into the first item whose `text` starts with it, which hijacks the field.
    // A leading zero-width space keeps `text` from matching, and `children` is what shows and what screen readers read.
    text: `\u200b${login}`,
    children: login,
    leadingVisual: login === foundLogin && foundAvatarUrl !== null ? () => <Avatar src={foundAvatarUrl} size={16} alt="" /> : undefined,
  }));
  const checking = lookupName !== null && result === null;
  if ((statusMessage !== null && foundLogin === null) || checking) {
    items.push({ id: STATUS_ID, text: statusMessage ?? 'Checking GitHub…', disabled: true, leadingVisual: checking ? <Spinner size="small" /> : undefined });
  }

  async function add(login: string) {
    if (await onAdd(login)) {
      setText('');
    }
  }

  // With no text and no suggestions, the menu would show and announce an empty list.
  const hasMenu = !invalid && (name !== '' || items.length > 0);

  return (
    <Stack gap="none">
      <FormControl>
        <FormControl.Label id={labelId}>Bot name</FormControl.Label>
        <Autocomplete>
          <Autocomplete.Input
            ref={inputRef}
            block
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            validationStatus={invalid ? 'error' : undefined}
            aria-describedby={[invalid ? invalidId : null, failed ? errorId : null].filter(Boolean).join(' ') || undefined}
          />
          {hasMenu ? (
            <Autocomplete.Overlay className={styles.overlay}>
              <Autocomplete.Menu
                aria-labelledby={labelId}
                items={items}
                selectedItemIds={[]}
                filterFn={() => true}
                onSelectedChange={(selected) => {
                  const item = Array.isArray(selected) ? selected[selected.length - 1] : selected;
                  if (item && item.id !== STATUS_ID) {
                    void add(item.id);
                  }
                }}
                addNewItem={
                  name !== '' && !invalid && !isListed && !logins.includes(name)
                    ? {
                        id: 'add-new',
                        className: styles.addNew,
                        text: `Add '${name}'`,
                        handleAddItem: () => void add(name),
                      }
                    : undefined
                }
              />
            </Autocomplete.Overlay>
          ) : null}
        </Autocomplete>
        {invalid ? (
          <FormControl.Validation id={invalidId} variant="error">
            {BOT_NAME_INVALID}
          </FormControl.Validation>
        ) : null}
      </FormControl>
      <SettingSaveError id={errorId} failed={failed} />
    </Stack>
  );
}
