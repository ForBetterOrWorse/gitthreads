import { AnchoredOverlay, Button, IconButton, VisuallyHidden } from '@primer/react';
import { XIcon } from '@primer/octicons-react';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { ConversationLabel } from '../../ipc/bindings/ConversationLabel';
import { placeLabelPanel } from './place-label-panel';
import { RepositoryLabel } from './repository-label';
import styles from './repository-labels.module.css';
import { visibleLabelCount } from './visible-label-count';

/** The gap between labels in the stylesheet, in px. */
const GAP = 4;
/** The room the header keeps for the "+N" button when it decides whether the first label fits beside the repository name, in px. */
const MORE_BUTTON_ROOM = 48;

/** The boxes of the labels in the row, hidden ones included. */
function labelRects(row: HTMLUListElement, count: number): DOMRect[] {
  return Array.from(row.children)
    .slice(0, count)
    .map((item) => item.firstElementChild!.getBoundingClientRect());
}

/**
 * One row of labels. The ones that don't fit are behind a "+N" button, which opens a panel with all of them. Primer's LabelGroup
 * does the same, but its panel can cover the repository name and the thread list.
 */
export function RepositoryLabels({ labels }: { labels: ConversationLabel[] }) {
  const rowRef = useRef<HTMLUListElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [visibleCount, setVisibleCount] = useState(labels.length);
  /** Where the panel is, or `null` while it is closed. */
  const [panel, setPanel] = useState<ReturnType<typeof placeLabelPanel> | null>(null);
  const hiddenCount = labels.length - visibleCount;

  useLayoutEffect(() => {
    const row = rowRef.current!;
    const measure = () => {
      setVisibleCount(visibleLabelCount({ labelWidths: labelRects(row, labels.length).map(({ width }) => width), rowWidth: row.getBoundingClientRect().width, gap: GAP, moreButtonRoom: MORE_BUTTON_ROOM }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [labels]);

  const open = () => {
    const row = rowRef.current!;
    setPanel(
      placeLabelPanel({
        button: moreButtonRef.current!.getBoundingClientRect(),
        rowLeft: row.getBoundingClientRect().left,
        labelTop: labelRects(row, 1)[0].top,
        paneRight: row.closest('header')!.getBoundingClientRect().right,
      })
    );
  };
  const close = () => setPanel(null);

  return (
    <ul ref={rowRef} className={styles.row}>
      {labels.map((label, index) => (
        <li key={label.name} className={index < visibleCount ? styles.item : `${styles.item} ${styles.hidden}`}>
          <RepositoryLabel label={label} />
        </li>
      ))}
      {hiddenCount > 0 ? (
        <li>
          <AnchoredOverlay
            open={panel !== null}
            onOpen={open}
            onClose={close}
            anchorRef={moreButtonRef}
            alignmentOffset={panel?.alignmentOffset}
            anchorOffset={panel?.anchorOffset}
            renderAnchor={(props) => (
              <Button variant="invisible" size="small" {...props}>
                <VisuallyHidden>{`Show +${hiddenCount} more`}</VisuallyHidden>
                <span aria-hidden="true">{`+${hiddenCount}`}</span>
              </Button>
            )}
            focusZoneSettings={{ disabled: true }}
            overlayProps={{ role: 'dialog', 'aria-label': `All ${labels.length} labels`, 'aria-modal': true }}
          >
            <div className={styles.panel} style={{ '--panel-width': `${panel?.width}px` } as CSSProperties}>
              <ul className={styles.panelLabels}>
                {labels.map((label) => (
                  <li key={label.name}>
                    <RepositoryLabel label={label} />
                  </li>
                ))}
              </ul>
              {/* It has focus when the panel opens, and a tooltip would take the first Escape. */}
              <IconButton icon={XIcon} aria-label="Close" variant="invisible" unsafeDisableTooltip onClick={close} />
            </div>
          </AnchoredOverlay>
        </li>
      ) : null}
    </ul>
  );
}
