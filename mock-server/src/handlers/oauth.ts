import { randomUUID } from 'node:crypto';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { AccountName } from '../accounts';
import type { DeviceOutcome, MockState } from '../mock-state';
import { accountOfToken, BASE_SCOPES } from './accepted-token';

export const MOCK_CLIENT_ID = 'mock-client-id';
/** Issued tokens are these prefixes plus a counter and the account, as in `gho_3_mainuser`. The `_` keeps them clear of the real-token shape that mock mode refuses. */
export const ACCESS_TOKEN_PREFIX = 'gho_';
export const REFRESH_TOKEN_PREFIX = 'ghr_';
export const GRANTED_SCOPES = BASE_SCOPES.join(',');
export const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
export const REFRESH_GRANT_TYPE = 'refresh_token';
/** GitHub's refresh-token lifetime: about 6 months. */
export const REFRESH_TOKEN_EXPIRES_IN = 15_897_600;
const USER_CODE = 'MOCK-0000';
/** Short on purpose: GitHub's real default is 5, which makes a mock sign-in drag. */
export const POLL_INTERVAL_SECONDS = 1;
const SLOW_DOWN_STEP_SECONDS = 5;
const DEVICE_CODE_EXPIRES_IN = 900;

type Fields = Record<string, string>;

/** GitHub accepts form-encoded bodies, and JSON when `Content-Type` says so. */
async function readFields(request: Request): Promise<Fields> {
  const text = await request.text();
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      const body: unknown = JSON.parse(text);
      return typeof body === 'object' && body !== null ? Object.fromEntries(Object.entries(body).map(([key, value]) => [key, String(value)])) : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** GitHub answers these errors with `200` and an `error` field when the client sends `Accept: application/json`. */
function oauthError(error: string, description: string, extra: Record<string, unknown> = {}) {
  return HttpResponse.json({ error, error_description: description, ...extra });
}

function incorrectClient() {
  return oauthError('incorrect_client_credentials', 'The client_id and/or client_secret passed are incorrect.');
}

/** The scopes in a device code request's `scope` field, which GitHub reads as space-separated (or comma-separated). */
function requestedScopes(scope: string | undefined): string[] {
  return (scope ?? '').split(/[\s,]+/).filter(Boolean);
}

/** Issues a new pair, like GitHub does for an app with expiring user tokens. The token carries `scopes`; a device flow first adds the scopes it asked for to the account's granted ones. */
function issueTokens(state: MockState, account: AccountName, scopes: string[]) {
  const { oauth } = state;
  oauth.issued += 1;
  const accessToken = `${ACCESS_TOKEN_PREFIX}${oauth.issued}_${account}`;
  const refreshToken = `${REFRESH_TOKEN_PREFIX}${oauth.issued}_${account}`;
  oauth.accessTokens.set(accessToken, state.now().getTime() + oauth.accessTokenLifetime * 1000);
  oauth.refreshTokens.set(refreshToken, accessToken);
  oauth.tokenScopes.set(accessToken, scopes);
  return HttpResponse.json({
    access_token: accessToken,
    token_type: 'bearer',
    scope: scopes.join(','),
    refresh_token: refreshToken,
    expires_in: oauth.accessTokenLifetime,
    refresh_token_expires_in: REFRESH_TOKEN_EXPIRES_IN,
  });
}

/** Rotates the pair: the used refresh token and its access token stop working at once. The new pair belongs to the same account. */
function refreshTokens(state: MockState, refreshToken: string) {
  const accessToken = state.oauth.refreshTokens.get(refreshToken);
  if (accessToken === undefined) {
    return oauthError('bad_refresh_token', 'The refresh token passed is incorrect or expired.');
  }
  state.oauth.refreshTokens.delete(refreshToken);
  state.oauth.accessTokens.set(accessToken, 0);
  const account = accountOfToken(accessToken);
  if (account === null) {
    throw new Error(`Issued access token ${accessToken} names no account`);
  }
  return issueTokens(state, account, state.oauth.tokenScopes.get(accessToken) ?? BASE_SCOPES);
}

/** Adds the requested scopes to what the account has been granted and returns the union, sorted. */
function grantScopes(state: MockState, account: AccountName, requested: string[]): string[] {
  const union = [...new Set([...BASE_SCOPES, ...(state.oauth.grantedScopes.get(account) ?? []), ...requested])].sort();
  state.oauth.grantedScopes.set(account, union);
  return union;
}

/** Ends every access token issued so far, as if each one's 8 hours ran out. Refresh tokens stay valid. */
export function expireAccessTokens(state: MockState): number {
  const now = state.now().getTime();
  let expired = 0;
  for (const [token, expiresAt] of state.oauth.accessTokens) {
    if (expiresAt > now) {
      state.oauth.accessTokens.set(token, now);
      expired += 1;
    }
  }
  return expired;
}

interface PollAnswer {
  response: Response;
  /** True when the code is spent: approved, denied, or expired. */
  final: boolean;
}

/** The answer to one poll of a code, given how many polls it has had (this one included). */
function pollAnswer(state: MockState, outcome: DeviceOutcome, account: AccountName | null, poll: number, requested: string[]): PollAnswer {
  const approvedToken = () => {
    if (account === null) {
      throw new Error(`The ${outcome} outcome needs an account`);
    }
    return issueTokens(state, account, grantScopes(state, account, requested));
  };
  const pending = (response: Response): PollAnswer => ({ response, final: false });
  const done = (response: Response): PollAnswer => ({ response, final: true });
  switch (outcome) {
    case 'approve':
      return done(approvedToken());
    case 'pending-then-approve':
      return poll === 1 ? pending(oauthError('authorization_pending', 'The authorization request is still pending.')) : done(approvedToken());
    case 'slow-down':
      return poll === 1 ? pending(oauthError('slow_down', 'Too many requests have been made in the same timeframe.', { interval: POLL_INTERVAL_SECONDS + SLOW_DOWN_STEP_SECONDS })) : done(approvedToken());
    case 'hold':
      return pending(oauthError('authorization_pending', 'The authorization request is still pending.'));
    case 'deny':
      return done(oauthError('access_denied', 'The user has denied your application access.'));
    case 'expire':
      return done(oauthError('expired_token', 'The device_code has expired.'));
    case 'disabled':
    case 'server-error':
    case 'other':
      // These fail when the code is requested, so a code never reaches a poll.
      return done(oauthError('bad_verification_code', 'The device_code provided is not valid.'));
  }
}

/** The answer to a code request that fails on purpose, or undefined when the request should succeed. */
function codeRequestFailure(outcome: DeviceOutcome): Response | undefined {
  switch (outcome) {
    case 'disabled':
      return oauthError('device_flow_disabled', 'Device Flow must be explicitly enabled for this App.');
    case 'server-error':
      return new HttpResponse(null, { status: 503 });
    case 'other':
      return oauthError('unexpected_error', 'The mock server answers with an error the app does not know.');
    default:
      return undefined;
  }
}

export function createOAuthHandlers(state: MockState): RequestHandler[] {
  return [
    http.get(
      '/login/device',
      () =>
        new HttpResponse(`<!doctype html><meta charset="utf-8"><title>Mock device login</title><p>Mock GitHub device login. The mock server approves or denies on its own, so there is nothing to enter. Code: ${USER_CODE}.</p>`, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
    ),

    http.post('/login/device/code', async ({ request }) => {
      const fields = await readFields(request);
      if (fields.client_id !== MOCK_CLIENT_ID) {
        return incorrectClient();
      }
      const failure = codeRequestFailure(state.deviceOutcome);
      if (failure) {
        return failure;
      }
      const deviceCode = `mock-device-code-${randomUUID()}`;
      state.deviceCodes.set(deviceCode, { outcome: state.deviceOutcome, account: state.deviceAccount, scopes: requestedScopes(fields.scope), polls: 0 });
      return HttpResponse.json({
        device_code: deviceCode,
        user_code: USER_CODE,
        verification_uri: `${new URL(request.url).origin}/login/device`,
        expires_in: DEVICE_CODE_EXPIRES_IN,
        interval: POLL_INTERVAL_SECONDS,
      });
    }),

    http.post('/login/oauth/access_token', async ({ request }) => {
      const fields = await readFields(request);
      if (fields.client_id !== MOCK_CLIENT_ID) {
        return incorrectClient();
      }
      if (fields.grant_type === REFRESH_GRANT_TYPE) {
        return refreshTokens(state, fields.refresh_token ?? '');
      }
      if (fields.grant_type !== DEVICE_GRANT_TYPE) {
        return oauthError('unsupported_grant_type', 'The grant type must be urn:ietf:params:oauth:grant-type:device_code or refresh_token.');
      }
      const record = state.deviceCodes.get(fields.device_code ?? '');
      if (!record) {
        return oauthError('bad_verification_code', 'The device_code provided is not valid.');
      }
      record.polls += 1;
      const held = record.outcome === 'hold';
      const { response, final } = pollAnswer(state, held ? state.deviceOutcome : record.outcome, held ? state.deviceAccount : record.account, record.polls, record.scopes);
      if (final) {
        state.deviceCodes.delete(fields.device_code);
      }
      return response;
    }),
  ];
}
