// eslint-disable-next-line no-restricted-imports -- the shared wrapper every other link goes through
import { Link as PrimerLink } from '@primer/react';
import type { ComponentProps } from 'react';
import styles from './link.module.css';

/**
 * How a link looks, chosen by where it sits. On hover, a link that is already blue changes its underline, and any other turns blue:
 * - `standalone`: on its own, not in a sentence. Accent color, underlined on hover.
 * - `inline`: inside running text. Accent color, underlined, with no underline on hover.
 * - `text`: what a timeline event names, such as `#12`. Default text color, underlined, accent color on hover.
 * - `muted`: secondary, such as a commit hash. Muted text, underlined, accent color on hover.
 */
export type LinkVariant = 'standalone' | 'inline' | 'text' | 'muted';

const VARIANT_CLASS: Record<LinkVariant, string | undefined> = {
  standalone: undefined,
  inline: `${styles.underlined} ${styles.inline}`,
  text: `${styles.underlined} ${styles.text}`,
  muted: `${styles.underlined} ${styles.muted}`,
};

type LinkProps = { variant: LinkVariant } & ((ComponentProps<'a'> & { as?: 'a' }) | (ComponentProps<'button'> & { as: 'button' }));

export function Link({ variant, className, ...props }: LinkProps) {
  const classes = [props.as === 'button' && styles.button, VARIANT_CLASS[variant], className].filter(Boolean).join(' ') || undefined;
  return <PrimerLink {...props} className={classes} />;
}
