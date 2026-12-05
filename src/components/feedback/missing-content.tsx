import { LinkExternalIcon } from '@primer/octicons-react';
import { Button } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, type Ref } from 'react';
import type { Message } from './message';
import styles from './missing-content.module.css';

/** What a non-error state needs: no banner variant, and the title, description, and icon are all optional. */
type MissingContentMessage = Omit<Message, 'variant' | 'title' | 'description' | 'icon'> & Partial<Pick<Message, 'title' | 'description' | 'icon'>>;

type MissingContentProps = MissingContentMessage & {
  /** `pane` centers it in the pane's body; `section` leaves it in the flow. */
  placement: 'pane' | 'section';
  /** The heading level in the surrounding outline. */
  headingLevel?: 'h2' | 'h3' | 'h4';
  /** The root takes focus programmatically, so a caller can move focus to the message. */
  ref?: Ref<HTMLDivElement>;
};

/** Shown in place of content that is not there: an error, a state with nothing to show, or details that are not available. */
export function MissingContent({ title, description, icon: Icon, primaryAction, secondaryAction, placement, headingLevel = 'h2', ref }: MissingContentProps) {
  const headingId = useId();
  const descriptionId = useId();
  // A caller can move focus here, so the root carries the title as its name and the description, which a screen reader reads on focus.
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-labelledby={title ? headingId : undefined}
      aria-describedby={description ? descriptionId : undefined}
      className={[styles.root, placement === 'pane' ? styles.pane : undefined].filter(Boolean).join(' ')}
    >
      <Blankslate size="small">
        {Icon && (
          <Blankslate.Visual className={styles.visual}>
            <Icon size="medium" aria-hidden="true" />
          </Blankslate.Visual>
        )}
        {title && (
          <Blankslate.Heading id={headingId} as={headingLevel} className={styles.heading}>
            {title}
          </Blankslate.Heading>
        )}
        {description && <Blankslate.Description id={descriptionId}>{description}</Blankslate.Description>}
        {primaryAction && (
          // PrimaryAction passes its props to Primer's Button, but its types leave out the visuals.
          <Blankslate.PrimaryAction {...(primaryAction.external ? ({ trailingVisual: LinkExternalIcon } as object) : {})} onClick={primaryAction.onClick}>
            {primaryAction.label}
          </Blankslate.PrimaryAction>
        )}
        {/* SecondaryAction takes only an href, and an external page must open through the app's own link command. */}
        {secondaryAction && (
          <Button variant="invisible" trailingVisual={secondaryAction.external ? LinkExternalIcon : undefined} onClick={secondaryAction.onClick}>
            {secondaryAction.label}
          </Button>
        )}
      </Blankslate>
    </div>
  );
}
