import { IssueLabel } from '@primer/react/experimental';
import type { CSSProperties } from 'react';
import type { ConversationLabel } from '../../ipc/bindings/ConversationLabel';
import styles from './repository-label.module.css';

/** How bright a color looks, from 0 (black) to 1 (white). Green counts most, because the eye is most sensitive to it. */
function perceivedLightness(hex: string): number {
  const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16) / 255;
  return channel(0) * 0.2126 + channel(2) * 0.7152 + channel(4) * 0.0722;
}

/** A label drawn in the color its repository chose. The color is data, so it reaches the stylesheet as a custom property. */
export function RepositoryLabel({ label }: { label: ConversationLabel }) {
  const color = { '--repo-label-color': `#${label.color}`, '--repo-label-lightness': perceivedLightness(label.color) } as CSSProperties;
  return (
    <IssueLabel className={styles.label} style={color}>
      {label.name}
    </IssueLabel>
  );
}
