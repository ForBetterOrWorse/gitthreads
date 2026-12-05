import { Button, VisuallyHidden } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, type Ref } from 'react';
import { OPENS_BROWSER_ICON } from '../external-button';
import type { Message } from './message';
import styles from './missing-content.module.css';

/** What a non-error state needs: no banner variant, and the title, description, and icon are all optional. */
type MissingContentMessage = Omit<Message, 'variant' | 'title' | 'description' | 'icon'> & Partial<Pick<Message, 'title' | 'description' | 'icon'>>;

type MissingContentProps = MissingContentMessage & {
  /** The heading level in the surrounding outline. */
  headingLevel?: 'h2' | 'h3' | 'h4';
  /** The root takes focus programmatically, so a caller can move focus to the message. */
  ref?: Ref<HTMLDivElement>;
};

/** Centered in a pane's body in place of its main content: an error, a state with nothing to show, or details that are not available. */
export function MissingContent({ title, description, icon: Icon, action, headingLevel = 'h2', ref }: MissingContentProps) {
  const headingId = useId();
  const descriptionId = useId();
  const reasonId = useId();
  const reason = action?.unavailableReason;
  // A caller can move focus here, so the root carries the title as its name and the description, which a screen reader reads on focus.
  return (
    <div ref={ref} tabIndex={-1} role="group" aria-labelledby={title ? headingId : undefined} aria-describedby={description ? descriptionId : undefined} className={styles.root}>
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
        {/* Blankslate.PrimaryAction is always a primary button, and a way out of missing content is never the action a view exists for. */}
        {action && (
          <>
            <Button
              size="small"
              aria-disabled={reason !== undefined}
              aria-describedby={reason === undefined ? undefined : reasonId}
              trailingVisual={action.external ? OPENS_BROWSER_ICON : undefined}
              onClick={reason === undefined ? action.onClick : undefined}
              className={styles.action}
            >
              {action.label}
            </Button>
            {reason !== undefined && <VisuallyHidden id={reasonId}>{reason}</VisuallyHidden>}
          </>
        )}
      </Blankslate>
    </div>
  );
}
