import { getResponse } from 'msw';
import type { AccountName } from '../accounts';
import { accountDeviceOutcomes, createMockState, type DeviceOutcome } from '../mock-state';
import { createRestHandlers } from './rest';
import { createOAuthHandlers, DEVICE_GRANT_TYPE, expireAccessTokens, GRANTED_SCOPES, MOCK_CLIENT_ID, POLL_INTERVAL_SECONDS, REFRESH_GRANT_TYPE } from './oauth';

const ORIGIN = 'http://127.0.0.1:4010';

const START = Date.parse('2026-11-17T12:00:00Z');

function setup() {
  let now = START;
  const state = createMockState({ seed: 3, threadCount: 10, now: () => new Date(now) });
  const advance = (seconds: number) => {
    now += seconds * 1000;
  };
  const handlers = [...createOAuthHandlers(state), ...createRestHandlers(state)];
  const send = async (path: string, init: RequestInit) => {
    const response = await getResponse(handlers, new Request(`${ORIGIN}${path}`, init), { baseUrl: ORIGIN });
    if (!response) {
      throw new Error(`No handler matched ${path}`);
    }
    return response;
  };
  const form = (path: string, fields: Record<string, string>) => send(path, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  const requestCode = async (clientId = MOCK_CLIENT_ID) => {
    const response = await form('/login/device/code', { client_id: clientId, scope: 'notifications read:org repo' });
    return { response, body: (await response.json()) as Record<string, unknown> };
  };
  const poll = async (deviceCode: unknown, extra: Record<string, string> = {}) => {
    const response = await form('/login/oauth/access_token', { client_id: MOCK_CLIENT_ID, device_code: String(deviceCode), grant_type: DEVICE_GRANT_TYPE, ...extra });
    return (await response.json()) as Record<string, unknown>;
  };
  const issue = async (outcome: DeviceOutcome, account: AccountName = 'mainuser') => {
    state.deviceOutcome = outcome;
    state.deviceAccount = accountDeviceOutcomes.includes(outcome) ? account : null;
    const { body } = await requestCode();
    return body.device_code;
  };
  const refresh = async (refreshToken: unknown, extra: Record<string, string> = {}) => {
    const response = await form('/login/oauth/access_token', { client_id: MOCK_CLIENT_ID, grant_type: REFRESH_GRANT_TYPE, refresh_token: String(refreshToken), ...extra });
    return (await response.json()) as Record<string, unknown>;
  };
  const signIn = async (account: AccountName = 'mainuser') => poll(await issue('approve', account));
  const userStatus = async (token: unknown) => (await send('/user', { headers: { authorization: `Bearer ${String(token)}` } })).status;
  return { state, advance, send, form, requestCode, poll, issue, refresh, signIn, userStatus };
}

/** A freshly issued pair, shaped like GitHub's answer for an app with expiring user tokens. */
const approved = {
  access_token: expect.stringMatching(/^gho_\d+_mainuser$/),
  token_type: 'bearer',
  scope: GRANTED_SCOPES,
  refresh_token: expect.stringMatching(/^ghr_\d+_mainuser$/),
  expires_in: 28_800,
  refresh_token_expires_in: 15_897_600,
};

describe('hold outcome', () => {
  it('should keep a code pending until another outcome is set, then follow that outcome', async () => {
    const { state, poll, issue } = setup();
    const code = await issue('hold');
    expect(await poll(code)).toMatchObject({ error: 'authorization_pending' });
    expect(await poll(code)).toMatchObject({ error: 'authorization_pending' });
    state.deviceOutcome = 'approve';
    state.deviceAccount = 'mainuser';
    expect(await poll(code)).toMatchObject(approved);
  });
});

describe('POST /login/device/code', () => {
  it('should issue a device code with the user code, verification URI, expiry, and interval', async () => {
    const { requestCode } = setup();

    const { response, body } = await requestCode();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      device_code: expect.stringMatching(/^mock-device-code-/),
      user_code: 'MOCK-0000',
      verification_uri: `${ORIGIN}/login/device`,
      expires_in: 900,
      interval: POLL_INTERVAL_SECONDS,
    });
  });

  it.each([
    ['disabled', 200, { error: 'device_flow_disabled' }],
    ['other', 200, { error: 'unexpected_error' }],
  ] as const)('should answer the %s outcome with an OAuth error and no code', async (outcome, status, expected) => {
    const { state, requestCode } = setup();
    state.deviceOutcome = outcome;

    const { response, body } = await requestCode();

    expect(response.status).toBe(status);
    expect(body).toMatchObject(expected);
    expect(body).not.toHaveProperty('device_code');
  });

  it('should answer the server-error outcome with a 503', async () => {
    const { state, form } = setup();
    state.deviceOutcome = 'server-error';

    const response = await form('/login/device/code', { client_id: MOCK_CLIENT_ID });

    expect(response.status).toBe(503);
  });

  it('should accept a JSON body', async () => {
    const { send } = setup();

    const response = await send('/login/device/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: MOCK_CLIENT_ID }) });

    expect(await response.json()).toHaveProperty('device_code');
  });

  it('should reject an unknown client_id with incorrect_client_credentials', async () => {
    const { requestCode } = setup();

    const { body } = await requestCode('someone-else');

    expect(body).toMatchObject({ error: 'incorrect_client_credentials' });
    expect(body).not.toHaveProperty('device_code');
  });
});

describe('POST /login/oauth/access_token', () => {
  it('should answer authorization_pending and then approve for pending-then-approve', async () => {
    const { issue, poll } = setup();
    const code = await issue('pending-then-approve');

    expect(await poll(code)).toMatchObject({ error: 'authorization_pending' });
    expect(await poll(code)).toEqual(approved);
  });

  it.each([
    ['mainuser', 'mainuser'],
    ['otheruser', 'otheruser'],
  ] as const)('should issue a token for the account the approval names (%s)', async (account, login) => {
    const { issue, poll, send } = setup();
    const { access_token: token } = await poll(await issue('approve', account));

    expect(token).toMatch(new RegExp(`^gho_\\d+_${account}$`));
    const user = await send('/user', { headers: { authorization: `Bearer ${String(token)}` } });
    expect(await user.json()).toMatchObject({ login });
  });

  it('should answer slow_down with a longer interval and then approve', async () => {
    const { issue, poll } = setup();
    const code = await issue('slow-down');

    expect(await poll(code)).toMatchObject({ error: 'slow_down', interval: POLL_INTERVAL_SECONDS + 5 });
    expect(await poll(code)).toEqual(approved);
  });

  it('should answer access_denied for deny', async () => {
    const { issue, poll } = setup();

    expect(await poll(await issue('deny'))).toMatchObject({ error: 'access_denied' });
  });

  it('should answer expired_token for expire', async () => {
    const { issue, poll } = setup();

    expect(await poll(await issue('expire'))).toMatchObject({ error: 'expired_token' });
  });

  it('should give each code the outcome that was set when it was issued', async () => {
    const { state, issue, poll } = setup();
    const denied = await issue('deny');
    state.deviceOutcome = 'approve';

    expect(await poll(denied)).toMatchObject({ error: 'access_denied' });
  });

  it('should spend a code once it is approved', async () => {
    const { issue, poll } = setup();
    const code = await issue('approve');
    await poll(code);

    expect(await poll(code)).toMatchObject({ error: 'bad_verification_code' });
  });

  it('should reject an unknown device code', async () => {
    const { poll } = setup();

    expect(await poll('nope')).toMatchObject({ error: 'bad_verification_code' });
  });

  it('should reject an unknown client_id with incorrect_client_credentials', async () => {
    const { issue, poll } = setup();
    const code = await issue('approve');

    expect(await poll(code, { client_id: 'someone-else' })).toMatchObject({ error: 'incorrect_client_credentials' });
  });

  it('should reject the wrong grant_type', async () => {
    const { issue, poll } = setup();
    const code = await issue('approve');

    expect(await poll(code, { grant_type: 'authorization_code' })).toMatchObject({ error: 'unsupported_grant_type' });
  });

  it('should return a token that GET /user accepts with all scopes and no expiry header', async () => {
    const { issue, poll, send } = setup();
    const token = (await poll(await issue('approve'))).access_token;

    const response = await send('/user', { headers: { authorization: `Bearer ${String(token)}` } });

    expect(response.status).toBe(200);
    expect(response.headers.get('x-oauth-scopes')).toBe('notifications, read:org, repo');
    expect(response.headers.get('github-authentication-token-expiration')).toBeNull();
  });
});

describe('scopes of issued tokens', () => {
  const scopesOf = async (send: (path: string, init: RequestInit) => Promise<Response>, token: unknown) => (await send('/user', { headers: { authorization: `Bearer ${String(token)}` } })).headers.get('x-oauth-scopes');

  it('should issue a token with the requested read:project scope and keep it for a later base-scope flow', async () => {
    const { state, form, poll, issue, send } = setup();
    state.deviceOutcome = 'approve';
    state.deviceAccount = 'mainuser';
    const withProject = await form('/login/device/code', { client_id: MOCK_CLIENT_ID, scope: 'notifications read:org read:project repo' });
    const first = await poll(((await withProject.json()) as Record<string, unknown>).device_code);

    expect(first.scope).toBe('notifications,read:org,read:project,repo');
    expect(await scopesOf(send, first.access_token)).toBe('notifications, read:org, read:project, repo');

    const later = await poll(await issue('approve'));

    expect(later.scope).toBe('notifications,read:org,read:project,repo');
    expect(await scopesOf(send, later.access_token)).toBe('notifications, read:org, read:project, repo');
  });

  it('should not give another account the scope, and should keep it on a refreshed token', async () => {
    const { state, form, poll, issue, send, refresh, signIn } = setup();
    state.deviceOutcome = 'approve';
    state.deviceAccount = 'mainuser';
    const code = ((await (await form('/login/device/code', { client_id: MOCK_CLIENT_ID, scope: 'read:project' })).json()) as Record<string, unknown>).device_code;
    const first = await poll(code);

    const refreshed = await refresh(first.refresh_token);
    const other = await poll(await issue('approve', 'otheruser'));

    expect(await scopesOf(send, refreshed.access_token)).toBe('notifications, read:org, read:project, repo');
    expect(await scopesOf(send, other.access_token)).toBe('notifications, read:org, repo');
    expect(await scopesOf(send, (await signIn('emptyuser')).access_token)).toBe('notifications, read:org, repo');
  });
});

describe('POST /login/oauth/access_token with grant_type=refresh_token', () => {
  it('should issue a new pair that GET /user accepts', async () => {
    const { signIn, refresh, userStatus } = setup();
    const first = await signIn();

    const second = await refresh(first.refresh_token);

    expect(second).toEqual(approved);
    expect(second.access_token).not.toBe(first.access_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await userStatus(second.access_token)).toBe(200);
  });

  it('should rotate both tokens: the old refresh token gets bad_refresh_token and the old access token gets 401', async () => {
    const { signIn, refresh, userStatus } = setup();
    const first = await signIn();
    await refresh(first.refresh_token);

    expect(await refresh(first.refresh_token)).toMatchObject({ error: 'bad_refresh_token' });
    expect(await userStatus(first.access_token)).toBe(401);
  });

  it('should keep the account of the pair it rotates', async () => {
    const { signIn, refresh, send } = setup();
    const first = await signIn('otheruser');

    const second = await refresh(first.refresh_token);

    expect(second.access_token).toMatch(/_otheruser$/);
    expect(second.refresh_token).toMatch(/_otheruser$/);
    const user = await send('/user', { headers: { authorization: `Bearer ${String(second.access_token)}` } });
    expect(await user.json()).toMatchObject({ login: 'otheruser' });
  });

  it('should answer bad_refresh_token for a refresh token it never issued', async () => {
    const { refresh } = setup();

    expect(await refresh('ghr_unknown')).toMatchObject({ error: 'bad_refresh_token' });
  });

  it('should reject an unknown client_id before reading the refresh token', async () => {
    const { signIn, refresh } = setup();
    const first = await signIn();

    expect(await refresh(first.refresh_token, { client_id: 'someone-else' })).toMatchObject({ error: 'incorrect_client_credentials' });
    expect(await refresh(first.refresh_token)).toEqual(approved);
  });

  it('should report the configured lifetime as expires_in', async () => {
    const { state, signIn, refresh } = setup();
    const first = await signIn();
    state.oauth.accessTokenLifetime = 120;

    expect(await refresh(first.refresh_token)).toMatchObject({ expires_in: 120 });
  });
});

describe('access-token expiry', () => {
  it('should answer 401 once an issued access token outlives its lifetime, and accept the refreshed one', async () => {
    const { state, advance, signIn, refresh, userStatus } = setup();
    state.oauth.accessTokenLifetime = 60;
    const first = await signIn();

    advance(59);
    expect(await userStatus(first.access_token)).toBe(200);
    advance(1);
    expect(await userStatus(first.access_token)).toBe(401);

    const second = await refresh(first.refresh_token);
    expect(await userStatus(second.access_token)).toBe(200);
  });

  it('should expire every issued access token at once and keep refresh tokens valid', async () => {
    const { state, signIn, refresh, userStatus } = setup();
    const first = await signIn();

    expect(expireAccessTokens(state)).toBe(1);

    expect(await userStatus(first.access_token)).toBe(401);
    expect(await refresh(first.refresh_token)).toEqual(approved);
  });

  it('should keep accepting a gho_ token it never issued, with no expiry', async () => {
    const { advance, userStatus } = setup();
    advance(10 * 28_800);

    expect(await userStatus('gho_mainuser')).toBe(200);
  });
});
