import { Heading } from '@primer/react';
import type { ComponentPropsWithRef } from 'react';
import styles from './title.module.css';

/** `page` titles a screen or pane, `section` a section of a page, and `box` a box, a group in a list, or a part of a dialog. */
const LEVELS = {
  page: { variant: 'medium', className: undefined },
  section: { variant: 'small', className: undefined },
  box: { variant: 'small', className: styles.box },
} as const;

type TitleProps = Omit<ComponentPropsWithRef<typeof Heading>, 'as' | 'variant'> & {
  level: keyof typeof LEVELS;
  /** The heading's place in the page outline, which `level` doesn't decide. */
  as: 'h1' | 'h2' | 'h3' | 'h4';
};

/** Every visible title, so that titles of one level look alike. */
export function Title({ level, className, ...props }: TitleProps) {
  const look = LEVELS[level];
  return <Heading {...props} variant={look.variant} className={[look.className, className].filter(Boolean).join(' ')} />;
}
