import { Autocomplete, FormControl, Spinner, Stack } from '@primer/react';
import { useEffect, useId, useState } from 'react';
import type { Ref } from 'react';
import type { AutocompleteMenuProps } from '@primer/react';
import type { BotLookup } from '../../ipc/bindings/BotLookup';
import type { KnownBot } from '../../ipc/bindings/KnownBot';
import { knownBots, lookUpBot } from '../../ipc/commands';
import { BotLogo } from '../nav-icons';
import { BOT_LOOKUP_UNAVAILABLE, BOT_NAME_INVALID, describeBotAlreadyAdded, describeBotNotFound } from '../feedback/github-errors';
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
  const [known, setKnown] = useState<KnownBot[]>([]);
  const [lookup, setLookup] = useState<{ name: string; result: BotLookup } | null>(null);

  const name = normalizeBotLogin(text);
  const invalid = name !== '' && !isValidBotLogin(name);
  const isListed = listed.includes(name);
  const lookupName = name !== '' && !invalid && !isListed && !known.some((bot) => bot.login === name) ? name : null;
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
  const suggestions = known.filter((bot) => !listed.includes(bot.login) && bot.login.startsWith(name));
  if (result?.kind === 'found' && !suggestions.some((bot) => bot.login === result.login)) {
    suggestions.push({ login: result.login, avatarUrl: result.avatarUrl });
  }
  const logins = suggestions.map((bot) => bot.login);
  // A name row already answers the typing, so a lookup that found nothing or failed adds only noise beside it.
  const statusMessage = lookupName === null || result === null ? null : result.kind === 'found' ? `Found '${result.login}' on GitHub.` : logins.length > 0 ? null : result.kind === 'notFound' ? describeBotNotFound(lookupName) : BOT_LOOKUP_UNAVAILABLE;
  // A name that can't be added shows under the field. The drop-down only holds what the user can choose or what GitHub said.
  const fieldMessage = invalid ? BOT_NAME_INVALID : isListed ? describeBotAlreadyAdded(name) : null;
  useAnnounceOnShow(fieldMessage ?? statusMessage);

  const items: AutocompleteMenuProps['items'] = suggestions
    .sort((a, b) => a.login.localeCompare(b.login))
    .map(({ login, avatarUrl }) => ({
      id: login,
      // Primer completes the typed text into the first item whose `text` starts with it, which hijacks the field.
      // A leading zero-width space keeps `text` from matching, and `children` is what shows and what screen readers read.
      text: `\u200b${login}`,
      children: login,
      leadingVisual: () => <BotLogo avatarUrl={avatarUrl} />,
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
  const hasMenu = fieldMessage === null && (name !== '' || items.length > 0);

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
            validationStatus={fieldMessage !== null ? 'error' : undefined}
            aria-describedby={[fieldMessage !== null ? invalidId : null, failed ? errorId : null].filter(Boolean).join(' ') || undefined}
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
        {fieldMessage !== null ? (
          <FormControl.Validation id={invalidId} variant="error">
            {fieldMessage}
          </FormControl.Validation>
        ) : null}
      </FormControl>
      <SettingSaveError id={errorId} failed={failed} />
    </Stack>
  );
}
