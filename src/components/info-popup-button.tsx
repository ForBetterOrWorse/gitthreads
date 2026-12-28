import { AnchoredOverlay, IconButton, Stack, Text } from '@primer/react';
import { XIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { useId, useState } from 'react';
import styles from './info-popup-button.module.css';
import { Title } from './title';

type InfoPopupButtonProps = {
  icon: Icon;
  /** The button's accessible name and tooltip. */
  label: string;
  /** The popup's accessible name. */
  popupLabel: string;
  /** Shown above the text. */
  title?: string;
  paragraphs: string[];
  width?: 'small' | 'medium';
};

/** Opens a short explanation on click, not on hover, so keyboard, touch, and screen reader users can all read it. */
export function InfoPopupButton({ icon, label, popupLabel, title, paragraphs, width = 'medium' }: InfoPopupButtonProps) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const close = () => setOpen(false);

  return (
    <AnchoredOverlay
      open={open}
      onOpen={() => setOpen(true)}
      onClose={close}
      align="end"
      width={width}
      renderAnchor={(props) => <IconButton {...props} icon={icon} aria-label={label} variant="invisible" size="small" />}
      focusZoneSettings={{ disabled: true }}
      overlayProps={{ role: 'dialog', 'aria-label': popupLabel, 'aria-describedby': textId, 'aria-modal': true }}
    >
      <div className={styles.panel}>
        <Stack gap="condensed" className={styles.text}>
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
        {/* It has focus when the panel opens, and a tooltip would take the first Escape. */}
        <IconButton icon={XIcon} aria-label="Close" variant="invisible" size="small" unsafeDisableTooltip onClick={close} />
      </div>
    </AnchoredOverlay>
  );
}
