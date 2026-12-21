import { accountProfiles } from '../accounts';
import type { MockAuthor } from './generate-inbox';

/**
 * How each login relates to a repository, as GitHub's `authorAssociation` and `viewerPermission` report it. Both come from fixed
 * tables, so a person keeps one association across a repository and no random draw moves the generated inbox.
 */

type MockAuthorAssociation = 'OWNER' | 'MEMBER' | 'COLLABORATOR' | 'CONTRIBUTOR' | 'FIRST_TIME_CONTRIBUTOR' | 'FIRST_TIMER' | 'NONE' | 'MANNEQUIN';

type MockRepoPermission = 'ADMIN' | 'WRITE' | 'READ';

/** What each generated person is to a repository they don't own. A personal repository has no members, so `MEMBER` reads as `COLLABORATOR` there. */
const associations: Record<string, MockAuthorAssociation> = {
  'alice-dev': 'MEMBER',
  'bob-codes': 'COLLABORATOR',
  'carol-eng': 'CONTRIBUTOR',
  'dave-ops': 'FIRST_TIME_CONTRIBUTOR',
  'erin-ui': 'MEMBER',
  'frank-qa': 'FIRST_TIMER',
  'grace-docs': 'NONE',
  'henry-sec': 'MANNEQUIN',
  'iris-design': 'COLLABORATOR',
  'jack-infra': 'CONTRIBUTOR',
};

const viewerLogins: readonly string[] = Object.values(accountProfiles).map((profile) => profile.login);

/** `owner/name` of the repository a GitHub web URL points into. */
export function repoOfUrl(htmlUrl: string): string {
  return new URL(htmlUrl).pathname.split('/').slice(1, 3).join('/');
}

function ownerOf(repo: string): string {
  return repo.split('/')[0];
}

/** Whether another person's account owns the repository, which the signed-in user can then only read. */
function isAnotherPersons(repo: string, viewer: string): boolean {
  return ownerOf(repo) !== viewer && ownerOf(repo) in associations;
}

export function viewerPermissionOf(repo: string, viewer: string): MockRepoPermission {
  if (ownerOf(repo) === viewer) {
    return 'ADMIN';
  }
  return isAnotherPersons(repo, viewer) ? 'READ' : 'WRITE';
}

export function authorAssociationOf(repo: string, { login, isBot }: MockAuthor): MockAuthorAssociation {
  const owner = ownerOf(repo);
  if (login === owner) {
    return 'OWNER';
  }
  if (viewerLogins.includes(login)) {
    return isAnotherPersons(repo, login) ? 'CONTRIBUTOR' : 'MEMBER';
  }
  if (isBot) {
    return 'CONTRIBUTOR';
  }
  const association = associations[login] ?? 'NONE';
  const personal = owner in associations || viewerLogins.includes(owner);
  return association === 'MEMBER' && personal ? 'COLLABORATOR' : association;
}
