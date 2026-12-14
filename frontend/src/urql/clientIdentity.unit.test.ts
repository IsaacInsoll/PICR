import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getDefaultStore } from 'jotai';
import { gql } from 'urql';
import { AUTH_REASON } from '@shared/auth/authErrorContract';
import { authKeyAtom } from '../atoms/authAtom';
import {
  acceptAdminSession,
  currentAdminPrincipal,
  currentAdminSessionGeneration,
  logoutAdmin,
  setAdminAccessToken,
} from '../helpers/adminSession';
import {
  clearPublicLinkPasscode,
  publicLinkPasscodeVersion,
  setPublicLinkPasscode,
} from '../helpers/publicLinkPasscode';
import { publicLinkAccessIncidentAtom } from '../atoms/publicLinkAccessAtom';
import { clientKey, type ClientIdentity } from './clientIdentity';
import {
  clientForIdentity,
  resetGraphqlClients,
} from './GraphqlClientProvider';

const store = getDefaultStore();
const fetchMock = vi.fn<typeof fetch>();
const sessionStorageValues = new Map<string, string>();

const admin = (): ClientIdentity => ({
  kind: 'admin',
  generation: currentAdminSessionGeneration(),
  principal: currentAdminPrincipal(),
});
const link = (uuid: string): ClientIdentity => ({
  kind: 'link',
  uuid,
  passcodeVersion: publicLinkPasscodeVersion(uuid),
});
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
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
const headersOf = (call: number) =>
  new Headers(fetchMock.mock.calls[call]?.[1]?.headers);
const folderQuery = gql`
  query Folder {
    folder(id: "1") {
      id
      name
    }
  }
`;
const expired = {
  errors: [
    {
      message: 'Link expired',
      extensions: {
        code: 'FORBIDDEN',
        reason: AUTH_REASON.PUBLIC_LINK_EXPIRED,
      },
    },
  ],
};
const notLoggedIn = {
  errors: [
    {
      message: 'Not logged in',
      extensions: {
        code: 'UNAUTHENTICATED',
        reason: AUTH_REASON.NOT_LOGGED_IN,
      },
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('window', {
    location: { pathname: '/admin' },
    sessionStorage: {
      getItem: (key: string) => sessionStorageValues.get(key) ?? null,
      setItem: (key: string, value: string) =>
        sessionStorageValues.set(key, value),
      removeItem: (key: string) => sessionStorageValues.delete(key),
    },
  });
  vi.stubGlobal('document', {
    baseURI: 'http://localhost/',
    visibilityState: 'visible',
  });
});
afterEach(() => {
  resetGraphqlClients();
  sessionStorageValues.clear();
  store.set(authKeyAtom, '');
  store.set(publicLinkAccessIncidentAtom, null);
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

test('token rotation keeps the admin client and its cache', () => {
  acceptAdminSession({ status: 'authenticated', accessToken: token(1, 'a') });
  const before = clientForIdentity(admin(), 'tab');
  setAdminAccessToken(token(1, 'rotated'));
  expect(clientForIdentity(admin(), 'tab')).toBe(before);
});

test('logging out and in again as the same account starts a new client', async () => {
  acceptAdminSession({ status: 'authenticated', accessToken: token(1, 'a') });
  const first = clientForIdentity(admin(), 'tab');
  fetchMock.mockResolvedValueOnce(json({ success: true }));
  await logoutAdmin();
  acceptAdminSession({ status: 'authenticated', accessToken: token(1, 'b') });
  const second = clientForIdentity(admin(), 'tab');
  expect(second).not.toBe(first);
});

test('visiting galleries keeps the admin client; each link has its own', () => {
  const adminClient = clientForIdentity(admin(), 'tab');
  const a = clientForIdentity(link('link-a'), 'tab');
  const b = clientForIdentity(link('link-b'), 'tab');
  expect(a).not.toBe(b);
  expect(clientForIdentity(admin(), 'tab')).toBe(adminClient);
  expect(clientForIdentity(link('link-a'), 'tab')).toBe(a);
});

test('setting, changing or clearing a passcode replaces only that link client', () => {
  const a = clientForIdentity(link('link-a'), 'tab');
  const b = clientForIdentity(link('link-b'), 'tab');
  setPublicLinkPasscode('link-a', 'first');
  const corrected = clientForIdentity(link('link-a'), 'tab');
  expect(corrected).not.toBe(a);
  setPublicLinkPasscode('link-a', 'second');
  expect(clientForIdentity(link('link-a'), 'tab')).not.toBe(corrected);
  clearPublicLinkPasscode('link-a');
  expect(clientForIdentity(link('link-a'), 'tab')).not.toBe(corrected);
  expect(clientForIdentity(link('link-b'), 'tab')).toBe(b);
});

test('client keys never contain a passcode', () => {
  setPublicLinkPasscode('link-a', 'secret-passcode');
  expect(clientKey(link('link-a'))).not.toContain('secret-passcode');
});

test('a link client sends its own link and passcode, never admin credentials', async () => {
  setAdminAccessToken(token(1, 'admin'));
  setPublicLinkPasscode('link-a', 'first');
  const client = clientForIdentity(link('link-a'), 'tab');
  // Changing the stored passcode later does not alter this client's binding.
  sessionStorageValues.set('picr:gallery-passcode:link-a', 'tampered');
  fetchMock.mockResolvedValueOnce(json({ data: { folder: null } }));
  await client.query(folderQuery, {}).toPromise();
  const headers = headersOf(0);
  expect(headers.get('uuid')).toBe('link-a');
  expect([...headers.values()]).toContain('first');
  expect([...headers.values()]).not.toContain('tampered');
  expect(headers.has('authorization')).toBe(false);
  expect(headers.has('picr-authorization')).toBe(false);
});

test('the admin client never sends a link UUID, even from a gallery page', async () => {
  vi.stubGlobal('window', { location: { pathname: '/s/link-a/1' } });
  setAdminAccessToken(token(1, 'admin'));
  const client = clientForIdentity(admin(), 'tab');
  fetchMock.mockResolvedValueOnce(json({ data: { folder: null } }));
  await client.query(folderQuery, {}).toPromise();
  expect(headersOf(0).has('uuid')).toBe(false);
});

test('admin queries POST to the admin endpoint; share links use /graphql', async () => {
  setAdminAccessToken(token(1, 'admin'));
  fetchMock.mockResolvedValue(json({ data: { folder: null } }));
  await clientForIdentity(admin(), 'tab').query(folderQuery, {}).toPromise();
  const [adminUrl, adminInit] = fetchMock.mock.calls[0] ?? [];
  // Never GET: an auth gateway copies the URL into a size-limited header.
  expect(adminInit?.method).toBe('POST');
  expect(String(adminUrl)).toBe('/admin/graphql');
  await clientForIdentity(link('link-a'), 'tab')
    .query(folderQuery, {})
    .toPromise();
  expect(String(fetchMock.mock.calls[1]?.[0]).split('?')[0]).toBe('/graphql');
});

test("a link's late expiry marks that link, not the gallery now open", async () => {
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => pending.promise);
  const result = clientForIdentity(link('link-a'), 'tab')
    .query(folderQuery, {})
    .toPromise();
  // The visitor has moved on to link B before link A's reply arrives.
  vi.stubGlobal('window', { location: { pathname: '/s/link-b/1' } });
  pending.resolve(json(expired));
  await result;
  expect(store.get(publicLinkAccessIncidentAtom)?.uuid).toBe('link-a');
});

test('a late rejection from a replaced passcode is ignored', async () => {
  setPublicLinkPasscode('link-a', 'wrong');
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => pending.promise);
  const result = clientForIdentity(link('link-a'), 'tab')
    .query(folderQuery, {})
    .toPromise();
  // The visitor corrects the passcode before the old reply arrives.
  setPublicLinkPasscode('link-a', 'right');
  pending.resolve(json(expired));
  await result;
  expect(store.get(publicLinkAccessIncidentAtom)).toBeNull();
});

test("a retired sign-in's late rejection leaves the new session alone", async () => {
  acceptAdminSession({ status: 'authenticated', accessToken: token(1, 'a') });
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => pending.promise);
  const result = clientForIdentity(admin(), 'tab')
    .query(folderQuery, {})
    .toPromise();
  const replacement = token(2, 'b');
  acceptAdminSession({ status: 'authenticated', accessToken: replacement });
  pending.resolve(json(notLoggedIn));
  await result;
  expect(store.get(authKeyAtom)).toBe(replacement);
});

test('a refresh that returns another account starts a new client', async () => {
  // Another tab signed in as account 2, replacing the shared refresh cookie.
  acceptAdminSession({ status: 'authenticated', accessToken: token(1, 'a') });
  const accountA = clientForIdentity(admin(), 'tab');
  setAdminAccessToken(token(2, 'from-another-tab'));
  const accountB = clientForIdentity(admin(), 'tab');
  expect(accountB).not.toBe(accountA);
  // Account A's client never sends account B's token.
  fetchMock.mockResolvedValueOnce(json({ data: { folder: null } }));
  await accountA.query(folderQuery, {}).toPromise();
  expect(headersOf(0).get('picr-authorization')).toBe('');
});
