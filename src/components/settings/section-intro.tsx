import { Stack, Text } from '@primer/react';
import styles from './section-intro.module.css';

/** The text under a section's title, one paragraph per item. */
export function SectionIntro({ paragraphs }: { paragraphs: string[] }) {
  return (
    <Stack gap="condensed">
      {paragraphs.map((paragraph) => (
        <Text key={paragraph} as="p" size="medium" className={styles.paragraph}>
          {paragraph}
        </Text>
      ))}
    </Stack>
  );
}
