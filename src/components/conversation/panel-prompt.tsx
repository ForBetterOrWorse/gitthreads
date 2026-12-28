import type { ReactNode, Ref } from 'react';
import { Title } from '../title';
import styles from './panel-prompt.module.css';

const TILE_TONES = { done: '', neutral: styles.tileNeutral, critical: styles.tileCritical } as const;

type PanelPromptProps = {
  /** A colored icon tile beside the box. */
  tile?: { icon: ReactNode; tone: keyof typeof TILE_TONES };
  /** Colors the box's border to match the tile. */
  borderTone?: 'done';
  title: string;
  description?: ReactNode;
  descriptionId?: string;
  actions?: ReactNode;
  /** A section inside the box, below the title and actions. */
  footer?: ReactNode;
  /** For a result that replaces the button that held focus: the box takes focus and is named by `label`. */
  focus?: { ref: Ref<HTMLElement>; label: string };
};

/** A bordered box with a title, an optional description, and actions, with an optional icon tile. The tile sits inside the box's start edge when the pane is narrow and outside it from 768px. */
export function PanelPrompt({ tile, borderTone, title, description, descriptionId, actions, footer, focus }: PanelPromptProps) {
  const boxClass = borderTone === 'done' ? `${styles.box} ${styles.boxDone}` : styles.box;
  const content = (
    <>
      <div className={styles.header}>
        {tile && (
          <span className={`${styles.tile} ${TILE_TONES[tile.tone]}`} aria-hidden="true">
            {tile.icon}
          </span>
        )}
        <div className={styles.text}>
          <Title level="section" as="h3">
            {title}
          </Title>
          {description !== undefined && (
            <p id={descriptionId} className={styles.description}>
              {description}
            </p>
          )}
        </div>
        {actions !== undefined && <div className={styles.actions}>{actions}</div>}
      </div>
      {footer !== undefined && <div className={styles.footer}>{footer}</div>}
    </>
  );
  return (
    <div className={styles.root}>
      {focus ? (
        <section ref={focus.ref} tabIndex={-1} aria-label={focus.label} aria-describedby={descriptionId} className={boxClass}>
          {content}
        </section>
      ) : (
        <div className={boxClass}>{content}</div>
      )}
    </div>
  );
}
