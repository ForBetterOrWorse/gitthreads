import { Link as PrimerLink } from '@primer/react';
import type { ComponentProps } from 'react';
import styles from './link.module.css';

type LinkProps = { underline?: boolean } & ((ComponentProps<'a'> & { as?: 'a' }) | (ComponentProps<'button'> & { as: 'button' }));

/** Primer underlines a link only on hover. `underline` keeps it underlined at rest, for links inside running text. */
export function Link({ underline = false, className, ...props }: LinkProps) {
  const classes = [props.as === 'button' && styles.button, underline && styles.underline, className].filter(Boolean).join(' ') || undefined;
  return <PrimerLink {...props} className={classes} />;
}
