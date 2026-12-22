import { type AccountName, accountNames, accountProfiles } from './accounts';
import { generateInbox, type GenerateInboxOptions, type MockInbox } from './data/generate-inbox';

export const scenarios = ['none', 'rate-limited', 'server-error', 'empty', 'slow', 'auth-revoked', 'action-failure', 'forbidden-repo', 'ci-runs-error'] as const;

export type Scenario = (typeof scenarios)[number];

/** What GitHub's status summary shows. `down` makes the status endpoint itself fail. */
export const githubStatusStates = ['normal', 'degraded-actions', 'incident-unlisted', 'partial-pulls', 'two-incidents', 'major-api', 'maintenance', 'down'] as const;

export type GithubStatusState = (typeof githubStatusStates)[number];

export function isGithubStatusState(value: unknown): value is GithubStatusState {
  return typeof value === 'string' && (githubStatusStates as readonly string[]).includes(value);
}

/** What the next device-flow code does once the app polls it. */
export const deviceOutcomes = ['approve', 'pending-then-approve', 'slow-down', 'deny', 'expire', 'hold', 'disabled', 'server-error', 'other'] as const;

export type DeviceOutcome = (typeof deviceOutcomes)[number];

/** Outcomes that sign an account in, so the command that sets one must name the account. */
export const accountDeviceOutcomes: readonly DeviceOutcome[] = ['approve', 'pending-then-approve', 'slow-down'];

export function isDeviceOutcome(value: unknown): value is DeviceOutcome {
  return typeof value === 'string' && (deviceOutcomes as readonly string[]).includes(value);
}

/** A device code the mock issued. `polls` counts token requests so far. */
export interface DeviceCodeRecord {
  outcome: DeviceOutcome;
  /** The account the code signs in. Null for outcomes that issue no token. */
  account: AccountName | null;
  /** The scopes the code request asked for. */
  scopes: string[];
  polls: number;
}

/** GitHub's access-token lifetime for an OAuth App with expiring tokens: 8 hours. */
export const DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS = 28_800;

/**
 * OAuth tokens the mock issued. Only these can expire or be revoked: any other `gho_*` value stays
 * accepted with no expiry, like before refresh existed.
 */
export interface OAuthTokens {
  /** Lifetime given to access tokens issued from now on, and reported as `expires_in`. */
  accessTokenLifetime: number;
  /** Each issued access token and the time (ms since epoch) it stops working. A rotated-out token keeps an entry at 0. */
  accessTokens: Map<string, number>;
  /** Live refresh tokens and the access token issued with each. A refresh removes the one it used. */
  refreshTokens: Map<string, string>;
  /** Counter that keeps each issued pair unique. */
  issued: number;
  /** Every scope a device flow has granted each account so far. GitHub keeps them all, so a later flow gets the union. */
  grantedScopes: Map<AccountName, string[]>;
  /** The scopes each issued access token carries. A refreshed token keeps its predecessor's. */
  tokenScopes: Map<string, string[]>;
}

/** The first answer to an error case that changes after it: a refresh case, or a pull request whose branch changes. */
export interface FirstAnswer {
  /** When the first answer went out (ms since epoch, from `MockState.now`). */
  at: number;
  /** For a refresh case: a notifications listing has shown the thread's moved `updated_at` since, so its requests fail. */
  listed: boolean;
}

/** One account's data. Its version changes only when that account's inbox does. */
export interface AccountData {
  inbox: MockInbox;
  /** Bumped by every mutation a notifications listing can show; REST handlers derive the ETag from it. */
  version: number;
  lastModified: Date;
  /** The error cases answered once, by thread id. Kept apart from the inbox, which stays as generated; `reset()` clears it. */
  firstAnswers: Map<string, FirstAnswer>;
}

export interface MockStateOptions extends Omit<GenerateInboxOptions, 'login' | 'userId' | 'errorCases'> {
  pollInterval?: number;
  now?: () => Date;
}

export interface MockState {
  accounts: Record<AccountName, AccountData>;
  pollInterval: number;
  scenario: Scenario;
  githubStatus: GithubStatusState;
  /** The outcome given to each device code issued from now on. Not tied to the inbox, so `reset()` restores the default. */
  deviceOutcome: DeviceOutcome;
  /** The account that outcome signs in. Set whenever the outcome is one of `accountDeviceOutcomes`. */
  deviceAccount: AccountName | null;
  deviceCodes: Map<string, DeviceCodeRecord>;
  /** True while the API listener is closed. `reset()` leaves it alone because it describes the listener, not the inbox. */
  offline: boolean;
  /** `reset()` restores the default lifetime but keeps issued tokens, so a signed-in app stays signed in. */
  oauth: OAuthTokens;
  now: () => Date;
  /** Records a change to one account's inbox. */
  touch(account: AccountName): void;
  /** Records a change that every account sees, such as a scenario or a reset. */
  touchAll(): void;
  reset(): void;
}

const SECOND_MS = 1000;

/** A time later than every thread of the account and its last change, so the app's next sync reads a thread updated to it as new activity. */
export function nextUpdateTime(data: AccountData): string {
  const latestUpdate = data.inbox.threads.reduce((latest, thread) => Math.max(latest, Date.parse(thread.notification.updated_at)), 0);
  const ms = Math.max(Date.now(), data.lastModified.getTime(), latestUpdate) + SECOND_MS;
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

export function isScenario(value: unknown): value is Scenario {
  return typeof value === 'string' && (scenarios as readonly string[]).includes(value);
}

export const DEFAULT_DEVICE_OUTCOME: DeviceOutcome = 'hold';

export function createMockState({ pollInterval = 60, now = () => new Date(), ...inboxOptions }: MockStateOptions = {}): MockState {
  const buildAccounts = () =>
    Object.fromEntries(
      accountNames.map((name) => {
        const { login, userId, seedOffset, startsEmpty, errorCases } = accountProfiles[name];
        const threadCount = startsEmpty ? 0 : inboxOptions.threadCount;
        const inbox = generateInbox({ ...inboxOptions, seed: (inboxOptions.seed ?? 1) + seedOffset, threadCount, login, userId, errorCases });
        return [name, { inbox, version: 0, lastModified: now(), firstAnswers: new Map() }];
      })
    ) as Record<AccountName, AccountData>;
  const state: MockState = {
    accounts: buildAccounts(),
    pollInterval,
    scenario: 'none',
    githubStatus: 'normal',
    deviceOutcome: DEFAULT_DEVICE_OUTCOME,
    deviceAccount: null,
    deviceCodes: new Map(),
    offline: false,
    oauth: { accessTokenLifetime: DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS, accessTokens: new Map(), refreshTokens: new Map(), issued: 0, grantedScopes: new Map(), tokenScopes: new Map() },
    now,
    touch(account) {
      const data = state.accounts[account];
      data.version += 1;
      data.lastModified = now();
    },
    touchAll() {
      for (const name of accountNames) {
        state.touch(name);
      }
    },
    reset() {
      for (const [name, data] of Object.entries(buildAccounts()) as [AccountName, AccountData][]) {
        state.accounts[name].inbox = data.inbox;
        state.accounts[name].firstAnswers.clear();
      }
      state.scenario = 'none';
      state.githubStatus = 'normal';
      state.deviceOutcome = DEFAULT_DEVICE_OUTCOME;
      state.deviceAccount = null;
      state.deviceCodes.clear();
      state.pollInterval = pollInterval;
      state.oauth.accessTokenLifetime = DEFAULT_ACCESS_TOKEN_LIFETIME_SECONDS;
      state.touchAll();
    },
  };
  return state;
}
