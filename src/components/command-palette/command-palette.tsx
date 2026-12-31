import { CheckIcon, OrganizationIcon, RepoIcon, SearchIcon, XCircleFillIcon } from '@primer/octicons-react';
import { ActionList, Dialog, Label, Stack, TextInput } from '@primer/react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { OpenInput } from '../../hooks/focus-pane';
import { isClearChord } from '../../hooks/use-keyboard-shortcuts';
import { openSearchResult } from '../../inbox/open-search-result';
import type { SearchLevel } from '../../ipc/bindings/SearchLevel';
import type { Thread } from '../../ipc/bindings/Thread';
import { searchThreads } from '../../ipc/commands';
import { actionForKey, shortcutKey, worksInTextFields } from '../../keyboard/shortcut-keys';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import { OPENS_BROWSER_ICON } from '../external-button';
import { InlineCode } from '../inline-code';
import { announce } from '../live-region/announce';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { openPage, pageLinkHandlers } from '../page-link';
import { SubjectIcon, subjectVisual } from '../thread-list/subject-icon';
import styles from './command-palette.module.css';
import { completionFor, defaultRowOf, hasNoResults, levelName, rowsOf, type Answer, type Row } from './palette-rows';

const PLACEHOLDER = 'Search or jump to...';
const LEVEL_PLACEHOLDER = 'Search...';
const NO_RESULTS = 'No matches in GitThreads';
// `TextInput.Action` hands this on to its button, but its types leave it out.
const CLEAR_HINT = { keybindingHint: 'Mod+Backspace' };
const OpensBrowserIcon = OPENS_BROWSER_ICON;

/** An answer, with the number of the request that asked and the level change to announce with it. */
type Received = Answer & { request: number; note: string | null };

function resultsMessage(answer: Answer): string | null {
  if (hasNoResults(answer)) {
    return NO_RESULTS;
  }
  const count = answer.threads.length + answer.suggestions.length;
  if (count === 0) {
    return null;
  }
  return count === 1 ? '1 result' : `${count} results`;
}

function levelMessage(level: SearchLevel | null): string {
  return level === null ? 'Searching all repositories.' : `Searching in ${levelName(level)}.`;
}

/** The repository the inbox shows, which a search starts inside. */
function selectedRepository(): SearchLevel | null {
  const { screen, nav } = useViewStore.getState();
  if (screen !== 'inbox' || nav.kind !== 'repo') {
    return null;
  }
  const [owner, repo] = nav.repo.split('/');
  return { owner, repo };
}

function isCursorAtEnd(input: HTMLInputElement): boolean {
  return input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
}

/** Opens any stored thread, or searches GitHub, from a title, a number, a reference, or a link. */
export function CommandPalette() {
  const open = useViewStore((state) => state.paletteOpen);
  return open ? <Palette /> : null;
}

function close() {
  useViewStore.getState().closePalette();
}

function Palette() {
  const [level, setLevel] = useState(selectedRepository);
  const [text, setText] = useState('');
  const [cursorAtEnd, setCursorAtEnd] = useState(true);
  const [answer, setAnswer] = useState<Received | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const completionRef = useRef<HTMLSpanElement>(null);
  // Read before the dialog moves focus. The dialog's own record of it is lost when strict mode mounts it twice.
  const returnFocusRef = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const latestRequest = useRef(0);
  // Enter was pressed before the answer to the typed text arrived.
  const enterWaiting = useRef(false);
  // A level change not yet announced. It waits for the results, whose announcement would replace it.
  const pendingNote = useRef<string | null>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const rows = answer === null ? [] : rowsOf(answer);
  const hasRows = rows.length > 0;
  const completion = answer !== null && cursorAtEnd && answer.suggestions.length > 0 ? completionFor(text, level, answer.suggestions[0]) : null;

  useAnnounceOnShow(answer === null ? null : [answer.note, resultsMessage(answer)].filter(Boolean).join(' ') || null);

  // Primer describes the field with its leading visual, which would read the level a second time after the field's name.
  // Hiding the visual isn't enough: a description takes in hidden content.
  const fieldRef = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input;
    input?.removeAttribute('aria-describedby');
  }, []);

  useEffect(() => {
    // Inside a repository, its threads show before anything is typed.
    if (level !== null) {
      search('', level);
    }
    // A closed palette takes no answer, so a waiting Enter can't act after the user left.
    return () => {
      latestRequest.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- for the level the palette opens with.
  }, []);

  // The gray text has no room once it, or the typed text, runs past the field.
  useLayoutEffect(() => {
    const ghost = completionRef.current;
    if (ghost !== null && inputRef.current !== null) {
      ghost.dataset.clipped = String(ghost.offsetWidth > inputRef.current.clientWidth);
    }
  });

  useEffect(() => {
    function closeOnChord(event: globalThis.KeyboardEvent) {
      const key = shortcutKey(event);
      // Any other key is for the palette's field.
      if (key === null || !worksInTextFields(key) || actionForKey(key, usePreferencesStore.getState().shortcutKeys) !== 'commandPalette') {
        return;
      }
      event.preventDefault();
      // The press that opened the palette repeats while the keys are held.
      if (!event.repeat) {
        close();
      }
    }
    document.addEventListener('keydown', closeOnChord);
    return () => document.removeEventListener('keydown', closeOnChord);
  }, []);

  useEffect(() => {
    // The default row can sit below suggestions, which should show with it.
    if (highlighted <= defaultRowOf(answer === null ? [] : rowsOf(answer)) && scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
    // The group's title sits above the first row.
    if (highlighted !== 0) {
      document.getElementById(`${listId}-option-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [answer, highlighted, listId]);

  function search(value: string, within: SearchLevel | null) {
    enterWaiting.current = false;
    latestRequest.current += 1;
    const request = latestRequest.current;
    const query = value.trim();
    if (query === '' && within === null) {
      setAnswer(null);
      if (pendingNote.current !== null) {
        announce(pendingNote.current);
        pendingNote.current = null;
      }
      return;
    }
    void searchThreads(query, within).then((result) => {
      if (request !== latestRequest.current) {
        return;
      }
      const next = { ...result, query, level: within, request, note: pendingNote.current };
      pendingNote.current = null;
      const first = defaultRowOf(rowsOf(next));
      setAnswer(next);
      setHighlighted(first);
      if (enterWaiting.current) {
        enterWaiting.current = false;
        choose(next, first, 'key');
      }
    });
  }

  function changeText(value: string) {
    setText(value);
    search(value, level);
  }

  function changeLevel(next: SearchLevel | null, value: string) {
    pendingNote.current = levelMessage(next);
    setLevel(next);
    setText(value);
    search(value, next);
  }

  function choose(from: Answer, index: number, input: OpenInput) {
    const row: Row | undefined = rowsOf(from)[index];
    switch (row?.kind) {
      case 'suggestion':
        changeLevel(row.level, '');
        break;
      case 'thread':
        // The dialog gives focus back as it unmounts, which has to happen before the thread takes it.
        flushSync(close);
        openSearchResult(row.thread, input);
        break;
      case 'everywhere':
        // The field's text, which can be newer than the answer.
        changeLevel(null, inputRef.current?.value ?? '');
        break;
      case 'github':
        openPage({ url: from.github.url });
        close();
        break;
    }
  }

  /** The level Tab takes: the highlighted suggestion, else the one that completes the typed text. */
  function levelForTab(input: HTMLInputElement): SearchLevel | null {
    if (answer === null) {
      return null;
    }
    const row: Row | undefined = rows[highlighted];
    // An older answer's highlight says nothing about the text now in the field.
    if (row?.kind === 'suggestion' && answer.request === latestRequest.current) {
      return row.level;
    }
    const [first] = answer.suggestions;
    return first !== undefined && isCursorAtEnd(input) && completionFor(text, level, first) !== null ? first : null;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // WebKit sends the Enter that ends an IME composition after the composition, marked only by key code 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (isClearChord(event.nativeEvent)) {
      event.preventDefault();
      handleClear();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      return;
    }
    const input = event.currentTarget;
    if (event.key === 'Tab') {
      const accepted = levelForTab(input);
      if (accepted !== null) {
        event.preventDefault();
        changeLevel(accepted, '');
      }
    } else if (event.key === 'Backspace') {
      if (level !== null && input.selectionStart === 0 && input.selectionEnd === 0) {
        event.preventDefault();
        changeLevel(level.repo === null ? null : { owner: level.owner, repo: null }, text);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (text.trim() === '' && level === null) {
        return;
      }
      if (answer !== null && answer.request === latestRequest.current) {
        choose(answer, highlighted, 'key');
      } else {
        enterWaiting.current = true;
      }
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && hasRows) {
      event.preventDefault();
      setHighlighted((highlighted + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    }
  }

  function handleClear() {
    if (level === null) {
      changeText('');
    } else {
      changeLevel(null, '');
    }
    inputRef.current?.focus();
  }

  // Keeps focus in the field while the pointer picks a row.
  function keepFieldFocus(event: MouseEvent) {
    event.preventDefault();
  }

  function rowProps(index: number) {
    return {
      id: optionId(index),
      role: 'option' as const,
      tabIndex: -1,
      'aria-selected': index === highlighted,
      // Primer draws its highlight for a row that a field controls from this attribute.
      'data-is-active-descendant': index === highlighted ? '' : undefined,
    };
  }

  function renderSuggestion(from: Answer, suggestion: SearchLevel, index: number) {
    const name = levelName(suggestion);
    return (
      <ActionList.Item
        key={name}
        {...rowProps(index)}
        // Says which kind the icon shows.
        aria-label={`${name}, ${suggestion.repo === null ? 'owner' : 'repository'}`}
        aria-labelledby={undefined}
        onSelect={() => choose(from, index, 'pointer')}
      >
        <ActionList.LeadingVisual>{suggestion.repo === null ? <OrganizationIcon /> : <RepoIcon />}</ActionList.LeadingVisual>
        <span className={styles.title}>{name}</span>
      </ActionList.Item>
    );
  }

  function renderThread(from: Answer, thread: Thread, index: number) {
    const { state } = subjectVisual(thread);
    const reference = thread.number === null ? thread.advisoryId : `#${thread.number}`;
    const name = reference === null ? thread.title : `${thread.title} ${reference}`;
    return (
      <ActionList.Item
        key={thread.rowKey}
        {...rowProps(index)}
        // Primer's own name would leave out the state and take in "Jump to".
        aria-label={[state, name, thread.repoFullName, thread.isDone ? 'Done' : null].filter(Boolean).join(', ')}
        aria-labelledby={undefined}
        aria-describedby={undefined}
        onSelect={() => choose(from, index, 'pointer')}
      >
        <ActionList.LeadingVisual>
          <SubjectIcon thread={thread} />
        </ActionList.LeadingVisual>
        <span className={styles.title}>{thread.title}</span>
        {reference === null ? null : <span className={styles.number}> {reference}</span>}
        <ActionList.Description variant="block">
          {thread.repoFullName}
          {thread.isDone ? (
            <Label variant="secondary" className={styles.done}>
              <CheckIcon size={12} />
              Done
            </Label>
          ) : null}
        </ActionList.Description>
        {/* Holds its place on every row, so titles don't rewrap as the highlight moves. */}
        <ActionList.TrailingVisual>
          <span className={styles.jump} data-shown={index === highlighted}>
            Jump to
          </span>
        </ActionList.TrailingVisual>
      </ActionList.Item>
    );
  }

  function githubLabel({ github, query, level: within }: Answer): string {
    if (github.item !== null) {
      return `Open ${github.item} on GitHub`;
    }
    return within === null ? `Search '${query}' on GitHub` : `Search '${query}' in ${levelName(within)} on GitHub`;
  }

  function renderRow(from: Answer, row: Row, index: number) {
    switch (row.kind) {
      case 'suggestion':
        return renderSuggestion(from, row.level, index);
      case 'thread':
        return renderThread(from, row.thread, index);
      case 'everywhere':
        return (
          <ActionList.Item key="everywhere" {...rowProps(index)} onSelect={() => choose(from, index, 'pointer')}>
            Search all repositories
          </ActionList.Item>
        );
      case 'github':
        return (
          <ActionList.Item key="github" {...rowProps(index)} onSelect={() => choose(from, index, 'pointer')} onContextMenu={pageLinkHandlers({ url: from.github.url }).onContextMenu}>
            <span className={styles.title}>{githubLabel(from)}</span>
            <span className={styles.external}>
              <OpensBrowserIcon />
            </span>
          </ActionList.Item>
        );
    }
  }

  function renderResults(from: Answer) {
    // `rowsOf` puts the suggestions first, then the threads.
    const items = rows.map((row, index) => renderRow(from, row, index));
    const suggestionsEnd = from.suggestions.length;
    const threadsEnd = suggestionsEnd + from.threads.length;
    return (
      <>
        {hasNoResults(from) ? (
          <Stack gap="none" paddingBlock="condensed" paddingInline="normal">
            <p className={styles.note}>{NO_RESULTS}</p>
          </Stack>
        ) : null}
        {hasRows ? (
          <ActionList id={listId} role="listbox" aria-label="Results" disableFocusZone onMouseDown={keepFieldFocus}>
            {suggestionsEnd === 0 ? null : (
              <ActionList.Group>
                <ActionList.GroupHeading>Search in</ActionList.GroupHeading>
                {items.slice(0, suggestionsEnd)}
              </ActionList.Group>
            )}
            {from.threads.length === 0 ? null : (
              <ActionList.Group>
                <ActionList.GroupHeading>Threads</ActionList.GroupHeading>
                {items.slice(suggestionsEnd, threadsEnd)}
              </ActionList.Group>
            )}
            {threadsEnd > 0 && items.length > threadsEnd ? <ActionList.Divider /> : null}
            {items.slice(threadsEnd)}
          </ActionList>
        ) : null}
      </>
    );
  }

  return (
    <Dialog
      title="Command palette"
      width="xlarge"
      className={styles.dialog}
      align="top"
      initialFocusRef={inputRef}
      returnFocusRef={returnFocusRef}
      onClose={close}
      renderHeader={({ dialogLabelId }) => (
        <Dialog.Header>
          <Dialog.Title id={dialogLabelId} className={styles.visuallyHidden}>
            Command palette
          </Dialog.Title>
          <TextInput
            ref={fieldRef}
            block
            className={styles.field}
            role="combobox"
            aria-label={level === null ? PLACEHOLDER : `Search in ${levelName(level)}`}
            aria-expanded={hasRows}
            aria-controls={hasRows ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={hasRows ? optionId(highlighted) : undefined}
            placeholder={level === null ? PLACEHOLDER : LEVEL_PLACEHOLDER}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setCursorAtEnd(isCursorAtEnd(event.target));
              changeText(event.target.value);
            }}
            onSelect={(event) => setCursorAtEnd(isCursorAtEnd(event.currentTarget))}
            onKeyDown={handleKeyDown}
            // The completion repeats the typed text, unseen, so the gray rest of the name starts right after the cursor.
            leadingVisual={
              <span className={styles.lead} aria-hidden="true">
                <SearchIcon />
                {level === null ? null : (
                  <span className={styles.level}>
                    <span className={styles.name}>{level.owner}</span>
                    <span>/</span>
                    {level.repo === null ? null : (
                      <>
                        <span className={styles.name}>{level.repo}</span>
                        <span>/</span>
                      </>
                    )}
                  </span>
                )}
                {completion ? (
                  <span ref={completionRef} className={styles.completion}>
                    <span className={styles.typed}>{text}</span>
                    {completion}
                  </span>
                ) : null}
              </span>
            }
            trailingAction={level === null && text === '' ? undefined : <TextInput.Action icon={XCircleFillIcon} aria-label="Clear search" onClick={handleClear} {...CLEAR_HINT} />}
          />
        </Dialog.Header>
      )}
      renderBody={() => (
        <div ref={scrollerRef} className={styles.scroller}>
          {answer === null ? (
            // Inside a level, the answer is on its way.
            level === null ? (
              <Stack gap="none" padding="normal">
                <p className={styles.note}>
                  Type a title or <InlineCode>owner/repo#123</InlineCode>, or paste a GitHub link.
                </p>
              </Stack>
            ) : null
          ) : (
            renderResults(answer)
          )}
        </div>
      )}
    />
  );
}
