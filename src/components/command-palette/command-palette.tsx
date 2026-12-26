import { XCircleFillIcon } from '@primer/octicons-react';
import { ActionList, Dialog, Stack, TextInput } from '@primer/react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { OpenInput } from '../../hooks/focus-pane';
import { isPaletteChord } from '../../hooks/use-keyboard-shortcuts';
import { openSearchResult } from '../../inbox/open-search-result';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadSearch } from '../../ipc/bindings/ThreadSearch';
import { searchThreads } from '../../ipc/commands';
import { useViewStore } from '../../store/view-store';
import { OPENS_BROWSER_ICON } from '../external-button';
import { InlineCode } from '../inline-code';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { openPage, pageLinkHandlers } from '../page-link';
import { SubjectIcon, subjectVisual } from '../thread-list/subject-icon';
import styles from './command-palette.module.css';

const PLACEHOLDER = 'Search or jump to...';
const NO_RESULTS = 'No results matched your search';
const OpensBrowserIcon = OPENS_BROWSER_ICON;

/** A search's answer, with the query it is for and the number of the request that asked. */
type Answer = ThreadSearch & { query: string; request: number };

function resultsMessage(count: number): string {
  if (count === 0) {
    return NO_RESULTS;
  }
  return count === 1 ? '1 result' : `${count} results`;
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
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  // The threads in order, then the GitHub row.
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  // Read before the dialog moves focus. The dialog's own record of it is lost when strict mode mounts it twice.
  const returnFocusRef = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const latestRequest = useRef(0);
  // Enter was pressed before the answer to the typed text arrived.
  const enterWaiting = useRef(false);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;

  useAnnounceOnShow(answer === null ? null : resultsMessage(answer.threads.length));

  // A closed palette takes no answer, so a waiting Enter can't act after the user left.
  useEffect(
    () => () => {
      latestRequest.current += 1;
    },
    []
  );

  useEffect(() => {
    function closeOnChord(event: globalThis.KeyboardEvent) {
      if (!isPaletteChord(event)) {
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
    if (highlighted === 0) {
      // The group's title sits above the first row.
      if (scrollerRef.current) {
        scrollerRef.current.scrollTop = 0;
      }
    } else {
      document.getElementById(`${listId}-option-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [answer, highlighted, listId]);

  function choose(from: Answer, index: number, input: OpenInput) {
    if (index === from.threads.length) {
      openPage({ url: from.github.url });
      close();
      return;
    }
    const thread = from.threads[index];
    // The dialog gives focus back as it unmounts, which has to happen before the thread takes it.
    flushSync(close);
    openSearchResult(thread, input);
  }

  function changeText(value: string) {
    setText(value);
    enterWaiting.current = false;
    latestRequest.current += 1;
    const request = latestRequest.current;
    const query = value.trim();
    if (query === '') {
      setAnswer(null);
      return;
    }
    void searchThreads(query, null).then((result) => {
      if (request !== latestRequest.current) {
        return;
      }
      const next = { ...result, query, request };
      setAnswer(next);
      setHighlighted(0);
      if (enterWaiting.current) {
        choose(next, 0, 'key');
      }
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // WebKit sends the Enter that ends an IME composition after the composition, marked only by key code 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (text.trim() === '') {
        return;
      }
      if (answer !== null && answer.request === latestRequest.current) {
        choose(answer, highlighted, 'key');
      } else {
        enterWaiting.current = true;
      }
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && answer !== null) {
      event.preventDefault();
      const rows = answer.threads.length + 1;
      setHighlighted((highlighted + (event.key === 'ArrowDown' ? 1 : rows - 1)) % rows);
    }
  }

  function handleClear() {
    changeText('');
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

  function renderThread(from: Answer, thread: Thread, index: number) {
    const { state } = subjectVisual(thread);
    const name = thread.number === null ? thread.title : `${thread.title} #${thread.number}`;
    return (
      <ActionList.Item
        key={thread.rowKey}
        {...rowProps(index)}
        // Primer's own name would leave out the state and take in "Jump to".
        aria-label={[state, name, thread.repoFullName].filter(Boolean).join(', ')}
        aria-labelledby={undefined}
        aria-describedby={undefined}
        onSelect={() => choose(from, index, 'pointer')}
      >
        <ActionList.LeadingVisual>
          <SubjectIcon thread={thread} />
        </ActionList.LeadingVisual>
        <span className={styles.title}>{thread.title}</span>
        {thread.number === null ? null : <span className={styles.number}> #{thread.number}</span>}
        <ActionList.Description variant="block">{thread.repoFullName}</ActionList.Description>
        {/* Holds its place on every row, so titles don't rewrap as the highlight moves. */}
        <ActionList.TrailingVisual>
          <span className={styles.jump} data-shown={index === highlighted}>
            Jump to
          </span>
        </ActionList.TrailingVisual>
      </ActionList.Item>
    );
  }

  function renderResults(from: Answer) {
    const { threads, github, query } = from;
    return (
      <>
        {threads.length === 0 ? (
          <Stack gap="none" paddingBlock="condensed" paddingInline="normal">
            <p className={styles.note}>{NO_RESULTS}</p>
          </Stack>
        ) : null}
        <ActionList id={listId} role="listbox" aria-label="Results" disableFocusZone onMouseDown={keepFieldFocus}>
          {threads.length === 0 ? null : (
            <>
              <ActionList.Group>
                <ActionList.GroupHeading>Issues, pull requests, and discussions</ActionList.GroupHeading>
                {threads.map((thread, index) => renderThread(from, thread, index))}
              </ActionList.Group>
              <ActionList.Divider />
            </>
          )}
          <ActionList.Item {...rowProps(threads.length)} onSelect={() => choose(from, threads.length, 'pointer')} onContextMenu={pageLinkHandlers({ url: github.url }).onContextMenu}>
            <span className={styles.title}>{github.item === null ? `Search '${query}' on GitHub` : `Open ${github.item} on GitHub`}</span>
            <ActionList.TrailingVisual>
              <OpensBrowserIcon />
            </ActionList.TrailingVisual>
          </ActionList.Item>
        </ActionList>
      </>
    );
  }

  return (
    <Dialog
      title="Command palette"
      width="xlarge"
      align="top"
      position={{ narrow: 'fullscreen', regular: 'center' }}
      initialFocusRef={inputRef}
      returnFocusRef={returnFocusRef}
      onClose={close}
      renderHeader={({ dialogLabelId }) => (
        <Dialog.Header>
          <Stack direction="horizontal" align="center" gap="condensed">
            <Dialog.Title id={dialogLabelId} className={styles.visuallyHidden}>
              Command palette
            </Dialog.Title>
            <Stack.Item grow>
              <TextInput
                ref={inputRef}
                block
                role="combobox"
                aria-label={PLACEHOLDER}
                aria-expanded={answer !== null}
                aria-controls={answer === null ? undefined : listId}
                aria-autocomplete="list"
                aria-activedescendant={answer === null ? undefined : optionId(highlighted)}
                placeholder={PLACEHOLDER}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={text}
                onChange={(event) => changeText(event.target.value)}
                onKeyDown={handleKeyDown}
                trailingAction={text === '' ? undefined : <TextInput.Action icon={XCircleFillIcon} aria-label="Clear" onClick={handleClear} />}
              />
            </Stack.Item>
            <Dialog.CloseButton onClose={close} />
          </Stack>
        </Dialog.Header>
      )}
      renderBody={() => (
        <div ref={scrollerRef} className={styles.scroller}>
          {answer === null ? (
            <Stack gap="none" padding="normal">
              <p className={styles.note}>
                Type a title or <InlineCode>owner/repo#123</InlineCode>, or paste a GitHub link.
              </p>
            </Stack>
          ) : (
            renderResults(answer)
          )}
        </div>
      )}
    />
  );
}
