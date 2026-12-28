import { AnchoredOverlay, IconButton, Stack, Text, Tooltip } from '@primer/react';
import type { Icon } from '@primer/octicons-react';
import { useRef, useState } from 'react';
import styles from './info-popup-button.module.css';
import { announce } from './live-region/announce';
import { Title } from './title';

/** Primer's medium overlay width, and the overlay's gap to its button, in px. */
const MEDIUM_WIDTH = 320;
const GAP = 4;

type InfoPopupButtonProps = {
  icon: Icon;
  /** The button's accessible name and tooltip. It says what the popup explains. */
  label: string;
  /** Shown above the text. It isn't announced, so it only repeats what the label says. */
  title?: string;
  paragraphs: string[];
  /** `below` suits a toolbar button. `before` suits a button at the end of a row, which is then as tall as the row and keeps its popup beside it. */
  placement?: 'below' | 'before';
};

/**
 * An icon button that shows a short explanation, known as a toggletip. It opens on click, not on hover, so keyboard, touch, and
 * screen reader users can all read it. The popup holds only text, so it is not a dialog: focus stays on the button, and the live
 * region reads the text. Escape, a second click, a click outside, and moving focus away close it.
 */
export function InfoPopupButton({ icon, label, title, paragraphs, placement = 'below' }: InfoPopupButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** The popup's width while it is open, and `null` while it is closed. */
  const [width, setWidth] = useState<'small' | 'medium' | null>(null);
  const before = placement === 'before';
  const isOpen = width !== null;

  const open = () => {
    const button = buttonRef.current!;
    const pane = before ? button.closest('[data-pane-body]') : null;
    // In a narrow conversation pane, a medium popup before its button would run over the thread list.
    const room = pane === null ? MEDIUM_WIDTH : button.getBoundingClientRect().left - GAP - pane.getBoundingClientRect().left;
    setWidth(room < MEDIUM_WIDTH ? 'small' : 'medium');
    // WebKit may not focus a button on click, and Tab closes the popup only from the button.
    button.focus();
    announce(paragraphs.join(' '));
  };
  const close = () => setWidth(null);

  return (
    <AnchoredOverlay
      open={isOpen}
      onOpen={open}
      onClose={(gesture) => {
        close();
        if (gesture === 'escape') {
          // A click on the popup's text takes focus off the button.
          buttonRef.current!.focus();
        }
      }}
      side={before ? 'outside-left' : 'outside-bottom'}
      align={before ? 'start' : 'end'}
      anchorOffset={GAP}
      width={width ?? 'medium'}
      anchorRef={buttonRef}
      renderAnchor={(props) => (
        // An open popup needs no tooltip, which would cover it. Empty text hides the tooltip, and the button then names itself.
        <Tooltip text={isOpen ? '' : label} type="label">
          <IconButton
            {...props}
            // Primer's value announces a menu.
            aria-haspopup={undefined}
            // The type requires a name, but while the tooltip gives it, Primer warns about a second one.
            aria-label={(isOpen ? label : undefined) as string}
            icon={icon}
            variant="invisible"
            size="small"
            className={before ? styles.rowButton : undefined}
            // Replaces Primer's handler, which also opens on the up and down arrows, as a menu does. Enter and Space click the button.
            onKeyDown={(event) => {
              // Tab from the last control leaves the page, so nothing receives focus and `onBlur` can't tell.
              if (event.key === 'Tab') {
                close();
              }
            }}
            onBlur={(event) => {
              // Nothing receives focus when the user clicks the popup's text or switches windows, and the popup stays open then.
              if (event.relatedTarget !== null) {
                close();
              }
            }}
          />
        </Tooltip>
      )}
      focusZoneSettings={{ disabled: true }}
      focusTrapSettings={{ disabled: true }}
      overlayProps={{ preventFocusOnOpen: true, preventFocusOnClose: true }}
    >
      <Stack gap="condensed" padding="normal">
        {title !== undefined && (
          <Title level="box" as="h4">
            {title}
          </Title>
        )}
        <Stack gap="condensed">
          {paragraphs.map((paragraph) => (
            <Text key={paragraph} as="p" className={styles.paragraph}>
              {paragraph}
            </Text>
          ))}
        </Stack>
      </Stack>
    </AnchoredOverlay>
  );
}
