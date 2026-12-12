import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getDefaultStore } from 'jotai';
import { authKeyAtom } from '../atoms/authAtom';
import {
  authenticatedRequest,
  authRequest,
  AuthRequestError,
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
    code: 'server_error',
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
  new Headers(fetchMock.mock.calls[call]?.[1]?.headers).get('authorization');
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
  fetchMock.mockImplementationOnce(reply);
  await expect(authenticatedRequest('change')).rejects.toBeInstanceOf(
    AuthRequestError,
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
