import { AnchoredOverlay, IconButton, Stack, Text } from '@primer/react';
import type { Icon } from '@primer/octicons-react';
import { useId, useRef, useState } from 'react';
import styles from './info-popup-button.module.css';
import { Title } from './title';

/** Primer's medium overlay width, and the overlay's gap to its button, in px. */
const MEDIUM_WIDTH = 320;
const GAP = 4;

type InfoPopupButtonProps = {
  icon: Icon;
  /** The button's accessible name and tooltip. */
  label: string;
  /** The popup's accessible name. */
  popupLabel: string;
  /** Shown above the text. */
  title?: string;
  paragraphs: string[];
  /** `below` suits a toolbar button. `before` suits a button at the end of a row, which is then as tall as the row and keeps its popup beside it. */
  placement?: 'below' | 'before';
};

/**
 * An icon button that opens a short explanation. It opens on click, not on hover, so keyboard, touch, and screen reader users can
 * all read it. The popup has no Close button: Escape, a click outside, and a second click on the button close it.
 */
export function InfoPopupButton({ icon, label, popupLabel, title, paragraphs, placement = 'below' }: InfoPopupButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** The popup's width while it is open, and `null` while it is closed. */
  const [width, setWidth] = useState<'small' | 'medium' | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const textId = useId();
  const before = placement === 'before';

  const open = () => {
    const button = buttonRef.current!;
    const pane = before ? button.closest('[data-pane-body]') : null;
    // In a narrow conversation pane, a medium popup before its button would run over the thread list.
    const room = pane === null ? MEDIUM_WIDTH : button.getBoundingClientRect().left - GAP - pane.getBoundingClientRect().left;
    setWidth(room < MEDIUM_WIDTH ? 'small' : 'medium');
  };

  return (
    <AnchoredOverlay
      open={width !== null}
      onOpen={open}
      onClose={() => setWidth(null)}
      side={before ? 'outside-left' : 'outside-bottom'}
      align={before ? 'start' : 'end'}
      anchorOffset={GAP}
      width={width ?? 'medium'}
      anchorRef={buttonRef}
      renderAnchor={(props) => <IconButton {...props} icon={icon} aria-label={label} variant="invisible" size="small" className={before ? styles.rowButton : undefined} />}
      focusZoneSettings={{ disabled: true }}
      // Nothing in the popup takes focus on its own, and without focus inside it a screen reader wouldn't read it.
      focusTrapSettings={{ initialFocusRef: contentRef }}
      overlayProps={{ role: 'dialog', 'aria-label': popupLabel, 'aria-describedby': textId, 'aria-modal': true }}
    >
      <div ref={contentRef} tabIndex={-1} className={styles.content}>
        <Stack gap="condensed" padding="normal">
          {title !== undefined && (
            <Title level="box" as="h4">
              {title}
            </Title>
          )}
          <Stack id={textId} gap="condensed">
            {paragraphs.map((paragraph) => (
              <Text key={paragraph} as="p" className={styles.paragraph}>
                {paragraph}
              </Text>
            ))}
          </Stack>
        </Stack>
      </div>
    </AnchoredOverlay>
  );
}
