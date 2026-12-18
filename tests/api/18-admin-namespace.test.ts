import { expect, test } from 'vitest';
import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { getAdminAccessToken } from '../adminAuth';
import { testUrl } from './testVariables';

// #150, against the real server: every admin route lives under `/admin` and
// takes its token from `PICR-Authorization`; `/graphql` serves share links
// only. Probes carry valid admin credentials, so a route that wrongly reached
// admin code would succeed rather than hide behind a failed sign-in.

const meQuery = '{ me { id userType } }';

const graphql = (
  path: string,
  headers: Record<string, string>,
  query = meQuery,
) =>
  fetch(testUrl + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query }),
  });

type GraphqlBody = {
  data?: { me?: { id: string; userType: string } | null } | null;
  errors?: Array<{ extensions?: { reason?: string } }>;
};

const adminToken = () => getAdminAccessToken(testUrl, defaultCredentials);

test('the admin endpoint serves a valid admin token in PICR-Authorization', async () => {
  const response = await graphql('admin/graphql', {
    'picr-authorization': `Bearer ${await adminToken()}`,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = (await response.json()) as GraphqlBody;
  expect(body.data?.me?.userType).toBe('Admin');
});

test("a proxy's Basic credentials beside the admin token change nothing", async () => {
  const response = await graphql('admin/graphql', {
    authorization: 'Basic dXNlcjpwYXNz',
    'picr-authorization': `Bearer ${await adminToken()}`,
  });
  const body = (await response.json()) as GraphqlBody;
  expect(body.data?.me?.userType).toBe('Admin');
});

test('a share-link UUID sent to the admin endpoint is ignored', async () => {
  const response = await graphql('admin/graphql', {
    'picr-authorization': `Bearer ${await adminToken()}`,
    uuid: 'does-not-exist',
  });
  const body = (await response.json()) as GraphqlBody;
  expect(body.data?.me?.userType).toBe('Admin');
});

test('the admin endpoint refuses missing, malformed and misplaced tokens', async () => {
  const token = await adminToken();
  for (const headers of [
    {},
    { 'picr-authorization': '' },
    { 'picr-authorization': 'Bearer not-a-token' },
    { 'picr-authorization': token },
    { authorization: `Bearer ${token}` },
  ]) {
    const response = await graphql('admin/graphql', headers);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = (await response.json()) as GraphqlBody;
    expect(body.data).toBeUndefined();
    expect(body.errors?.[0]?.extensions?.reason).toBe('NOT_LOGGED_IN');
  }
});

test('the share-link endpoint refuses any PICR-Authorization header', async () => {
  for (const value of [`Bearer ${await adminToken()}`, '', 'garbage']) {
    const response = await graphql('graphql', { 'picr-authorization': value });
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(((await response.json()) as GraphqlBody).data).toBeUndefined();
  }
});

test('an admin token in Authorization grants nothing on the share-link endpoint', async () => {
  const response = await graphql('graphql', {
    authorization: `Bearer ${await adminToken()}`,
  });
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = (await response.json()) as GraphqlBody;
  expect(body.data?.me ?? null).toBeNull();
});

test('admin sign-in works with a proxy Basic header and sets its cookie under /admin', async () => {
  const response = await fetch(testUrl + 'admin/api/auth/login', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-picr-auth': '1',
      authorization: 'Basic dXNlcjpwYXNz',
    },
    body: JSON.stringify(defaultCredentials),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('set-cookie')).toContain('Path=/admin/api/auth');
});

test('the pre-1.8.2 routes are gone', async () => {
  for (const path of ['api/auth/login', 'api/auth/refresh']) {
    const response = await fetch(testUrl + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-picr-auth': '1' },
      body: JSON.stringify(defaultCredentials),
    });
    expect(response.status, path).toBe(404);
    expect(response.headers.get('set-cookie')).toBeNull();
  }
  expect((await fetch(testUrl + 'app-sign-in')).status).toBe(404);
});

test('the root redirects to /admin with no login form of its own', async () => {
  const response = await fetch(testUrl, { redirect: 'manual' });
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/admin');
  expect(await response.text()).not.toContain('id="root"');
});

test('unknown pages are 404s; share links and the admin area are not', async () => {
  for (const path of ['unknown', 'ADMIN', 'administrator', 'S/abc/1']) {
    expect((await fetch(testUrl + path)).status, path).toBe(404);
  }
  for (const path of ['admin', 'admin/f/1', 's/abc/1']) {
    expect((await fetch(testUrl + path)).status, path).toBe(200);
  }
});

test('non-canonical admin paths never reach admin code, even with valid credentials', async () => {
  const token = await adminToken();
  const { request } = await import('node:http');
  const { port } = new URL(testUrl);
  // Raw paths: fetch would normalise `..` and `//`.
  const send = (path: string, headers: Record<string, string>, body: string) =>
    new Promise<string>((resolve, reject) => {
      const req = request(
        {
          port,
          path,
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => resolve(text));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  for (const path of [
    '/ADMIN/graphql',
    '/Admin/GraphQL',
    '/%61dmin/graphql',
    '//admin/graphql',
    '/admin//graphql',
    '/s/../admin/graphql',
    '/administrator/graphql',
  ]) {
    const text = await send(
      path,
      { 'picr-authorization': `Bearer ${token}` },
      JSON.stringify({ query: meQuery }),
    );
    expect(text, path).not.toContain('"Admin"');
  }
  for (const path of [
    '/admin/API/auth/login',
    '/ADMIN/api/auth/login',
    '/%61dmin/api/auth/login',
    '//admin/api/auth/login',
  ]) {
    const text = await send(
      path,
      { 'x-picr-auth': '1' },
      JSON.stringify(defaultCredentials),
    );
    expect(text, path).not.toContain('accessToken');
  }
});
