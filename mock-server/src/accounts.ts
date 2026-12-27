/**
 * The mock server's accounts. Each has its own user, inbox, and tokens. `mainuser` and `otheruser` get generated
 * inboxes, so switching between them shows different threads. `emptyuser` starts with no notifications, like an
 * account that just signed up.
 */
export const accountNames = ['mainuser', 'otheruser', 'emptyuser'] as const;

export type AccountName = (typeof accountNames)[number];

export interface AccountProfile {
  login: string;
  /** GitHub user id of the account. */
  userId: number;
  /** Added to the server seed so each account gets a different generated inbox. */
  seedOffset: number;
  /** Starts with no threads, whatever thread count the server uses. Ticks that name no account leave it empty. */
  startsEmpty: boolean;
  /** Holds the `mock-org/mock-cases` threads, each of which shows one case, such as a request that always fails. */
  mockCases: boolean;
}

export const accountProfiles: Record<AccountName, AccountProfile> = {
  mainuser: { login: 'mainuser', userId: 1001, seedOffset: 0, startsEmpty: false, mockCases: true },
  otheruser: { login: 'otheruser', userId: 1002, seedOffset: 1000, startsEmpty: false, mockCases: false },
  emptyuser: { login: 'emptyuser', userId: 1003, seedOffset: 2000, startsEmpty: true, mockCases: false },
};

/** The accounts a tick changes when it names none. */
export const defaultTickAccounts: readonly AccountName[] = accountNames.filter((name) => !accountProfiles[name].startsEmpty);

export function isAccountName(value: unknown): value is AccountName {
  return typeof value === 'string' && (accountNames as readonly string[]).includes(value);
}
