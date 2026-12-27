import { Stack } from '@primer/react';
import { Title } from '../title';
import type { ReleaseNotes } from './release-notes';
import styles from './release-notes-groups.module.css';

type ReleaseNotesGroupsProps = {
  groups: ReleaseNotes['groups'];
  /** The heading level in the surrounding outline. */
  headingLevel: 'h2' | 'h4';
};

/** The changes of one release, one list per kind of change. The caller sets the space between the lists. */
export function ReleaseNotesGroups({ groups, headingLevel }: ReleaseNotesGroupsProps) {
  return groups.map((group) => (
    <Stack key={group.title} gap="condensed">
      <Title level="box" as={headingLevel}>
        {group.title}
      </Title>
      <ul className={styles.items}>
        {group.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </Stack>
  ));
}
