import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getDefaultStore } from 'jotai';
import { authKeyAtom } from '../atoms/authAtom';
import {
  acceptAdminSession,
  authenticatedRequest,
  authRequest,
  AuthRequestError,
  logoutAdmin,
  refreshSession,
  restoreAdminSession,
  setAdminAccessToken,
} from './adminSession';

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('window', { location: { pathname: '/admin' } });
  vi.stubGlobal('document', {
    baseURI: 'http://localhost/',
    visibilityState: 'visible',
  });
  vi.stubGlobal('localStorage', { removeItem: vi.fn() });
});
afterEach(() => {
  getDefaultStore().set(authKeyAtom, '');
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

test('non-JSON proxy errors become typed errors and do not reject startup restoration', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response('<html>Bad gateway</html>', { status: 502 }),
  );
  await expect(authRequest('security')).rejects.toMatchObject({
    code: 'unexpected_response',
    status: 502,
  });
  fetchMock.mockResolvedValueOnce(
    new Response('<html>Unavailable</html>', { status: 503 }),
  );
  await expect(restoreAdminSession()).resolves.toBeUndefined();
});
test('unexpected successful HTML is normalized too', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response('<html>Proxy login</html>', { status: 200 }),
  );
  await expect(authRequest('login')).rejects.toBeInstanceOf(AuthRequestError);
});

const token = (userId: number, nonce: string) => {
  const encode = (value: object) =>
    btoa(JSON.stringify(value))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  const iat = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'HS256' })}.${encode({ userId, iat, exp: iat + 900, nonce })}.sig`;
};
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const bearerOf = (call: number) =>
  new Headers(fetchMock.mock.calls[call]?.[1]?.headers).get(
    'picr-authorization',
  );
const pathOf = (call: number) => String(fetchMock.mock.calls[call]?.[0]);

test('a session rejected after a server restart is refreshed and retried once', async () => {
  const before = token(1, 'before-restart');
  const after = token(1, 'after-restart');
  setAdminAccessToken(before);
  fetchMock
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401))
    .mockResolvedValueOnce(json({ accessToken: after }))
    .mockResolvedValueOnce(json({ enabled: true }));
  await expect(authenticatedRequest('security')).resolves.toEqual({
    enabled: true,
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(pathOf(1)).toContain('api/auth/refresh');
  expect(bearerOf(0)).toBe(`Bearer ${before}`);
  expect(bearerOf(2)).toBe(`Bearer ${after}`);
});

test('a second rejection is surfaced, not retried again', async () => {
  setAdminAccessToken(token(1, 'a'));
  fetchMock
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401))
    .mockResolvedValueOnce(json({ accessToken: token(1, 'b') }))
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401));
  await expect(authenticatedRequest('change')).rejects.toMatchObject({
    code: 'session_expired',
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('an operation is never replayed under a different account', async () => {
  setAdminAccessToken(token(1, 'first-account'));
  fetchMock
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401))
    .mockResolvedValueOnce(json({ accessToken: token(2, 'other-account') }));
  await expect(authenticatedRequest('change')).rejects.toMatchObject({
    code: 'session_expired',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('an operation is not replayed after logout', async () => {
  setAdminAccessToken(token(1, 'signed-in'));
  fetchMock
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401))
    .mockResolvedValueOnce(json({ status: 'anonymous' }));
  await expect(authenticatedRequest('change')).rejects.toMatchObject({
    code: 'session_expired',
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each([
  ['busy', async () => json({ error: 'busy' }, 503)],
  ['wrong password', async () => json({ error: 'invalid_credentials' }, 401)],
  ['server error', async () => json({ error: 'server_error' }, 500)],
  [
    'network failure',
    async (): Promise<Response> => {
      throw new TypeError('offline');
    },
  ],
])('%s is never retried', async (_name, reply) => {
  setAdminAccessToken(token(1, 'signed-in'));
  fetchMock.mockImplementationOnce(async () => reply());
  await expect(authenticatedRequest('change')).rejects.toBeInstanceOf(
    AuthRequestError,
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

/** The refresh call stays pending until the test settles it. */
function pendingRefresh() {
  let settle: (response: Response) => void = () => undefined;
  const refresh = new Promise<Response>((resolve) => {
    settle = resolve;
  });
  fetchMock.mockImplementation(async (input) => {
    const path = String(input);
    if (path.includes('api/auth/refresh')) return refresh;
    if (path.includes('api/auth/logout')) return json({ success: true });
    return json({ error: 'session_expired' }, 401);
  });
  return settle;
}
const callsTo = (path: string) =>
  fetchMock.mock.calls.filter(([input]) => String(input).includes(path)).length;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test.each([
  ['succeeds', () => json({ accessToken: token(1, 'late-for-a') })],
  ['is rejected', () => json({ error: 'session_expired' }, 401)],
])(
  'switching account while a refresh is pending: a late refresh that %s cannot touch the new session or replay',
  async (_name, lateReply) => {
    setAdminAccessToken(token(1, 'account-a'));
    const settle = pendingRefresh();
    const request = authenticatedRequest('change');
    await flush();
    expect(callsTo('api/auth/refresh')).toBe(1);

    const accountB = token(2, 'account-b');
    acceptAdminSession({ status: 'authenticated', accessToken: accountB });
    settle(lateReply());

    await expect(request).rejects.toBeInstanceOf(AuthRequestError);
    expect(getDefaultStore().get(authKeyAtom)).toBe(accountB);
    // The original request only: nothing was replayed.
    expect(callsTo('api/auth/change')).toBe(1);
  },
);

test('logging out while a refresh is pending: a late success does not sign back in or replay', async () => {
  setAdminAccessToken(token(1, 'signed-in'));
  const settle = pendingRefresh();
  const request = authenticatedRequest('change');
  await flush();

  await logoutAdmin();
  settle(json({ accessToken: token(1, 'late') }));

  await expect(request).rejects.toBeInstanceOf(AuthRequestError);
  expect(getDefaultStore().get(authKeyAtom)).toBe('');
  expect(callsTo('api/auth/change')).toBe(1);
});

// Only PICR's own expiry reply ends a session. Everything below is what a
// reverse proxy, login gateway or broken network can send instead (#150).
const notPicr: [string, () => Response | Promise<Response>][] = [
  [
    'an HTML 401 from a proxy',
    () =>
      new Response('<html>Authorization required</html>', {
        status: 401,
        headers: { 'content-type': 'text/html' },
      }),
  ],
  [
    'an HTML 200 login page',
    () =>
      new Response('<html>Sign in</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
  ],
  [
    'malformed JSON',
    () =>
      new Response('{"accessToken":', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  ],
  ['an unfamiliar JSON 401', () => json({ error: 'unauthorized' }, 401)],
  ['a JSON 401 without an error code', () => json({ message: 'no' }, 401)],
  ['a generic 403', () => json({ error: 'forbidden' }, 403)],
  [
    'session_expired without JSON content type',
    () => new Response('{"error":"session_expired"}', { status: 401 }),
  ],
  [
    'a network failure or cross-origin gateway redirect',
    () => Promise.reject(new TypeError('Failed to fetch')),
  ],
];

// A refresh reply must also have PICR's refresh shape.
const notPicrRefresh: typeof notPicr = [
  ...notPicr,
  ['a successful reply of the wrong shape', () => json({ ok: true })],
  ['an empty access token', () => json({ accessToken: '' })],
  [
    'a token that is not a PICR access token',
    () => json({ accessToken: 'proxy-token-not-a-jwt' }),
  ],
  [
    'a token without an account',
    () =>
      json({
        accessToken: `${btoa('{}')}.${btoa('{"iat":1,"exp":2}')}.sig`,
      }),
  ],
];

test.each(notPicrRefresh)(
  'a refresh answered by %s keeps the session',
  async (_name, reply) => {
    const current = token(1, 'current');
    setAdminAccessToken(current);
    fetchMock.mockImplementationOnce(async () => reply());
    await expect(restoreAdminSession()).resolves.toBeUndefined();
    expect(getDefaultStore().get(authKeyAtom)).toBe(current);
  },
);

test.each(notPicr)(
  'a request answered by %s is surfaced without a retry and keeps the session',
  async (_name, reply) => {
    const current = token(1, 'current');
    setAdminAccessToken(current);
    fetchMock.mockImplementationOnce(async () => reply());
    const failure = await authenticatedRequest('security').catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AuthRequestError);
    expect((failure as AuthRequestError).code).not.toBe('session_expired');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getDefaultStore().get(authKeyAtom)).toBe(current);
  },
);

test.each([
  ['PICR rejecting the refresh', () => json({ error: 'session_expired' }, 401)],
  ['PICR reporting no session', () => json({ status: 'anonymous' })],
])('%s ends the session', async (_name, reply) => {
  setAdminAccessToken(token(1, 'current'));
  fetchMock.mockImplementationOnce(async () => reply());
  await expect(restoreAdminSession()).resolves.toBeUndefined();
  expect(getDefaultStore().get(authKeyAtom)).toBe('');
});

test('a proxy page during the retry refresh keeps the session', async () => {
  const current = token(1, 'current');
  setAdminAccessToken(current);
  fetchMock
    .mockResolvedValueOnce(json({ error: 'session_expired' }, 401))
    .mockResolvedValueOnce(
      new Response('<html>Sign in</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
  await expect(authenticatedRequest('security')).rejects.toBeInstanceOf(
    AuthRequestError,
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(getDefaultStore().get(authKeyAtom)).toBe(current);
});

test('a logout that finishes after a new sign-in leaves the new session alone', async () => {
  setAdminAccessToken(token(1, 'a'));
  const logout = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => logout.promise);
  const pending = logoutAdmin();
  const replacement = token(2, 'b');
  acceptAdminSession({ status: 'authenticated', accessToken: replacement });
  logout.resolve(json({ success: true }));
  await pending;
  expect(getDefaultStore().get(authKeyAtom)).toBe(replacement);
});

const leaveForGallery = () =>
  vi.stubGlobal('window', { location: { pathname: '/s/link-a/1' } });

test('a refresh queued behind the cross-tab lock is dropped once the page leaves /admin', async () => {
  const signedIn = token(1, 'a');
  setAdminAccessToken(signedIn);
  // Another tab holds the lock; this tab's refresh waits for it.
  const lockFree = Promise.withResolvers<void>();
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_name: string, callback: () => Promise<unknown>) => {
        await lockFree.promise;
        return callback();
      },
    },
  });
  fetchMock.mockResolvedValue(json({ accessToken: token(1, 'b') }));
  const pending = refreshSession(true);
  leaveForGallery();
  lockFree.resolve();
  // No request under /admin from a gallery page: a proxy would prompt for it.
  await expect(pending).rejects.toMatchObject({ code: 'session_changed' });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(getDefaultStore().get(authKeyAtom)).toBe(signedIn);
});

test('the retry after a refresh conflict is dropped once the page leaves /admin', async () => {
  const signedIn = token(1, 'a');
  setAdminAccessToken(signedIn);
  fetchMock.mockImplementationOnce(async () => {
    // The conflict reply arrives; the user opens a gallery during the wait.
    leaveForGallery();
    return json({ error: 'refresh_in_progress' }, 409);
  });
  fetchMock.mockResolvedValue(json({ accessToken: token(1, 'b') }));
  await expect(refreshSession(true)).rejects.toMatchObject({
    code: 'session_changed',
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(getDefaultStore().get(authKeyAtom)).toBe(signedIn);
});
