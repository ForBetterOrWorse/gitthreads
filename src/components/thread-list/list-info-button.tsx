import { AnchoredOverlay, IconButton, Stack, Text } from '@primer/react';
import { InfoIcon, XIcon } from '@primer/octicons-react';
import { useId, useState } from 'react';
import styles from './list-info-button.module.css';

type ListInfoButtonProps = {
  /** The list's name, as the sidebar shows it. */
  name: string;
  /** What the list holds and when the app removes threads from it. */
  paragraphs: string[];
};

/** Opens a message about the list on click, not on hover, so keyboard, touch, and screen reader users can all read it. */
export function ListInfoButton({ name, paragraphs }: ListInfoButtonProps) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const close = () => setOpen(false);

  return (
    <AnchoredOverlay
      open={open}
      onOpen={() => setOpen(true)}
      onClose={close}
      align="end"
      width="medium"
      renderAnchor={(props) => <IconButton {...props} icon={InfoIcon} aria-label="About" variant="invisible" size="small" />}
      focusZoneSettings={{ disabled: true }}
      overlayProps={{ role: 'dialog', 'aria-label': `About ${name}`, 'aria-describedby': textId, 'aria-modal': true }}
    >
      <div className={styles.panel}>
        <Stack id={textId} gap="condensed" className={styles.text}>
          {paragraphs.map((paragraph) => (
            <Text key={paragraph} as="p" className={styles.paragraph}>
              {paragraph}
            </Text>
          ))}
        </Stack>
        {/* It has focus when the panel opens, and a tooltip would take the first Escape. */}
        <IconButton icon={XIcon} aria-label="Close" variant="invisible" size="small" unsafeDisableTooltip onClick={close} />
      </div>
    </AnchoredOverlay>
  );
}
