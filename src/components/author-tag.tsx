import { Label } from '@primer/react';
import type { AuthorAssociation } from '../ipc/bindings/AuthorAssociation';

export const AUTHOR_TAG_LABELS: Record<AuthorAssociation, string> = {
  owner: 'Owner',
  member: 'Member',
  collaborator: 'Collaborator',
  contributor: 'Contributor',
};

/** How an author relates to the repository. Draws nothing for an author with no tie that earns a tag. */
export function AuthorTag({ association }: { association: AuthorAssociation | null }) {
  return association === null ? null : <Label variant="secondary">{AUTHOR_TAG_LABELS[association]}</Label>;
}
