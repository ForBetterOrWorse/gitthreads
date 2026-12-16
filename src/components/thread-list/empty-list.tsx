import { Button, Stack } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import styles from './empty-list.module.css';

type EmptyListProps = { heading: string; action?: { label: string; onClick: () => void } };

/** A way out of an empty list is never the action the view exists for, so it is a plain button, not `Blankslate.PrimaryAction`. */
export function EmptyList({ heading, action }: EmptyListProps) {
  return (
    <Stack justify="center" gap="none" className={styles.empty}>
      <Blankslate size="small">
        <Blankslate.Heading as="h3">{heading}</Blankslate.Heading>
        {action ? (
          <Button size="small" onClick={action.onClick} className={styles.action}>
            {action.label}
          </Button>
        ) : null}
      </Blankslate>
    </Stack>
  );
}
