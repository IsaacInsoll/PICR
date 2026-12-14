import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

// #150 routing, with and without a base path: only the exact lowercase
// `/admin` reaches admin code. The real Express app, gates and auth router run;
// the database, GraphQL execution and media handlers are stubbed. Every probe
// carries valid admin credentials, so a request that reached an admin handler
// would succeed rather than hide behind an authentication failure.

const validToken = 'Bearer valid-admin-token';
const admin = { id: 1, folderId: 1, userType: 'Admin' };

const publicDir = vi.hoisted(() => ({ path: '' }));
// Counts resolver runs: a refused request must never reach GraphQL at all.
const executed = vi.hoisted(() => ({ count: 0 }));

// A one-field schema reporting which endpoint ran the request: the admin
// context carries the gate's verified user, the share-link context never does.
// Built from the backend's own `graphql`, the copy graphql-http uses.
vi.mock('../../backend/graphql/schema.js', async () => {
  const { GraphQLObjectType, GraphQLSchema, GraphQLString } =
    await import('../../backend/node_modules/graphql/index.js');
  return {
    schema: new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          handler: {
            type: GraphQLString,
            resolve: (_: unknown, __: unknown, context: { user?: unknown }) => {
              executed.count += 1;
              return context.user ? 'admin' : 'public';
            },
          },
        },
      }),
    }),
  };
});
vi.mock('../../backend/auth/adminSessions.js', () => ({
  AdminAuthError: class extends Error {
    status = 401;
    constructor(public code: string) {
      super(code);
    }
  },
  getAdminSession: async (header?: string) =>
    header === validToken ? { user: admin, session: {} } : undefined,
  getAuthChallenge: vi.fn(),
  refreshAdminSession: vi.fn(),
  refreshLifetimeMs: 60_000,
  revokeRefreshSession: vi.fn(),
}));
vi.mock('../../backend/auth/adminFactors.js', () => ({
  passwordLogin: async () => ({
    status: 'authenticated',
    accessToken: 'access',
    refreshToken: 'refresh',
  }),
  changeMfa: vi.fn(),
  completeSecondFactor: vi.fn(),
  confirmAuthenticator: vi.fn(),
  setupAuthenticator: vi.fn(),
}));
vi.mock('../../backend/auth/loginRateLimit.js', () => ({
  isLoginBlocked: () => false,
  recordFailedLoginAttempt: vi.fn(),
  recordSuccessfulLogin: vi.fn(),
}));
vi.mock('../../backend/db/picrDb.js', () => ({
  db: {},
  getServerOptions: vi.fn(),
  dbFolderForId: async () => undefined,
}));
vi.mock('../../backend/express/health.js', () => ({
  healthz: vi.fn(),
  createReadyz: () => vi.fn(),
}));
vi.mock('../../backend/express/mediaChanged.js', () => ({
  registerMediaChangedRoute: vi.fn(),
}));
vi.mock('../../backend/express/imageRequest.js', () => ({
  imageRequest: vi.fn(),
}));
vi.mock('../../backend/express/zipRequest.js', () => ({ zipRequest: vi.fn() }));
vi.mock('../../backend/filesystem/onViewScan.js', () => ({
  createOnViewScanSet: () => new Set(),
  drainOnViewScanRequests: vi.fn(),
}));
vi.mock('../../backend/auth/publicLinkAttempt.js', () => ({
  resolvePublicLinkAttempt: async () => ({
    uuid: 'x',
    outcome: { status: 'rejected', reason: 'invalid' },
  }),
}));
vi.mock('../../backend/express/resolvePublicDir.js', () => ({
  resolvePublicDir: () => publicDir.path,
}));

const { picrConfig } = await import('../../backend/config/picrConfig.js');
const { expressServer } = await import('../../backend/express/express.js');

const serve = async (base: string) => {
  picrConfig.baseUrl = `http://localhost${base}/`;
  picrConfig.baseUrlOrigin = 'http://localhost';
  picrConfig.baseUrlPathname = `${base}/`;
  const server = expressServer().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return server;
};

// A raw path, sent as-is: `fetch` would normalise `..` and `//`.
const send = async (
  server: Server,
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) => {
  const { port } = server.address() as AddressInfo;
  const { request } = await import('node:http');
  return new Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      { port, path, method: init.method ?? 'GET', headers: init.headers },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on('error', reject);
    req.end(init.body);
  });
};

const graphqlPost = (headers: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: '{"query":"{ handler }"}',
});

const loginPost = {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-picr-auth': '1' },
  body: '{"username":"admin","password":"password"}',
};

beforeAll(() => {
  publicDir.path = mkdtempSync(join(tmpdir(), 'picr-routing-'));
  writeFileSync(
    join(publicDir.path, 'index.html'),
    '<html><title>{title}</title><div id="root"></div></html>',
  );
});

describe.each(['', '/picr'])('base path "%s"', (base) => {
  let server: Server;
  beforeAll(async () => {
    server = await serve(base);
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('the admin endpoint admits a valid admin session', async () => {
    const response = await send(
      server,
      `${base}/admin/graphql`,
      graphqlPost({ 'picr-authorization': validToken }),
    );
    expect(JSON.parse(response.body)).toEqual({ data: { handler: 'admin' } });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  test('the admin endpoint refuses anything else before the handler runs', async () => {
    const before = executed.count;
    for (const headers of [
      {},
      { 'picr-authorization': '' },
      { 'picr-authorization': 'Bearer forged' },
      { 'picr-authorization': 'valid-admin-token' },
      // The right token in the wrong header.
      { authorization: validToken },
    ]) {
      const response = await send(
        server,
        `${base}/admin/graphql`,
        graphqlPost(headers),
      );
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body).errors[0].extensions).toEqual({
        code: 'UNAUTHENTICATED',
        reason: 'NOT_LOGGED_IN',
      });
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(executed.count).toBe(before);
  });

  test('both gates answer before the document is parsed', async () => {
    const malformed = (headers: Record<string, string>) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{"query":"{ handler"}',
    });
    // Control: once admitted, this document fails to parse.
    const admitted = await send(
      server,
      `${base}/admin/graphql`,
      malformed({ 'picr-authorization': validToken }),
    );
    expect(admitted.body).toContain('Syntax Error');
    // Refused requests get the gate's answer, never a parse error.
    const admin = await send(server, `${base}/admin/graphql`, malformed({}));
    expect(admin.body).not.toContain('Syntax Error');
    expect(JSON.parse(admin.body).errors[0].extensions.reason).toBe(
      'NOT_LOGGED_IN',
    );
    const shareLink = await send(
      server,
      `${base}/graphql`,
      malformed({ 'picr-authorization': '' }),
    );
    expect(shareLink.status).toBe(400);
    expect(shareLink.body).not.toContain('Syntax Error');
  });

  test("a proxy's Basic credentials beside the admin header still work", async () => {
    const response = await send(
      server,
      `${base}/admin/graphql`,
      graphqlPost({
        authorization: 'Basic dXNlcjpwYXNz',
        'picr-authorization': validToken,
      }),
    );
    expect(JSON.parse(response.body)).toEqual({ data: { handler: 'admin' } });
  });

  test('the share-link endpoint refuses any admin credential header', async () => {
    const before = executed.count;
    for (const value of [validToken, '', 'garbage']) {
      const response = await send(
        server,
        `${base}/graphql`,
        graphqlPost({ 'picr-authorization': value, uuid: 'x' }),
      );
      expect(response.status).toBe(400);
      expect(response.body).not.toContain('data');
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(executed.count).toBe(before);
  });

  test('the share-link endpoint ignores Authorization', async () => {
    for (const authorization of ['Basic dXNlcjpwYXNz', validToken]) {
      const response = await send(
        server,
        `${base}/graphql`,
        graphqlPost({ authorization, uuid: 'x' }),
      );
      expect(JSON.parse(response.body)).toEqual({
        data: { handler: 'public' },
      });
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  test('non-canonical admin paths never reach an admin handler', async () => {
    for (const path of [
      '/ADMIN/graphql',
      '/Admin/GraphQL',
      '/admin/GRAPHQL',
      '/%61dmin/graphql',
      '/admin%2Fgraphql',
      '//admin/graphql',
      '/admin//graphql',
      '/s/../admin/graphql',
      '/administrator/graphql',
    ]) {
      const response = await send(
        server,
        `${base}${path}`,
        graphqlPost({ 'picr-authorization': validToken }),
      );
      expect(response.body, path).not.toContain('"admin"');
    }
    for (const path of [
      '/admin/API/auth/login',
      '/ADMIN/api/auth/login',
      '/admin/api/AUTH/login',
      '/admin/api/auth/LOGIN',
      '/%61dmin/api/auth/login',
      '//admin/api/auth/login',
      '/api/auth/login',
    ]) {
      const response = await send(server, `${base}${path}`, loginPost);
      expect(response.body, path).not.toContain('access');
      expect(response.headers['set-cookie'], path).toBeUndefined();
    }
  });

  test('the base path itself is case-sensitive', async () => {
    if (!base) return;
    const response = await send(
      server,
      `${base.toUpperCase()}/admin/graphql`,
      graphqlPost({ 'picr-authorization': validToken }),
    );
    expect(response.body).not.toContain('"admin"');
  });

  test('sign-in sets the refresh cookie under the admin auth path', async () => {
    const response = await send(
      server,
      `${base}/admin/api/auth/login`,
      loginPost,
    );
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(String(response.headers['set-cookie'])).toContain(
      `Path=${base}/admin/api/auth`,
    );
  });

  test('old and unknown API paths are JSON 404s that are never cached', async () => {
    for (const path of [
      '/api/auth/login',
      '/api/auth/refresh',
      '/api/anything',
      '/admin/api/other',
    ]) {
      const response = await send(server, `${base}${path}`, loginPost);
      expect(response.status, path).toBe(404);
      expect(JSON.parse(response.body)).toEqual({ error: 'Not found' });
      expect(response.headers['cache-control'], path).toBe('no-store');
    }
  });

  test('the root redirects to the admin area without a login form', async () => {
    const response = await send(server, `${base}/`);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${base}/admin`);
    expect(response.body).not.toContain('id="root"');
  });

  test('the app is served for the admin area and share links only', async () => {
    for (const path of ['/admin', '/admin/', '/admin/f/1', '/s/abc/1']) {
      const response = await send(server, `${base}${path}`);
      expect(response.status, path).toBe(200);
      expect(response.body).toContain('id="root"');
    }
    for (const path of [
      '/app-sign-in',
      '/unknown',
      '/ADMIN',
      '/Admin/f/1',
      '/administrator',
      '/S/abc/1',
      '/s/',
    ]) {
      const response = await send(server, `${base}${path}`);
      expect(response.status, path).toBe(404);
    }
  });

  test('the app sign-in page is never cached and sends no referrer', async () => {
    const response = await send(server, `${base}/admin/app-sign-in?state=x`);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
  });

  test('a share link pasted through Messenger still redirects', async () => {
    const response = await send(server, `${base}/s/abc/1%E2%81%A9`);
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${base}/s/abc/1`);
  });

  test('the app reports version 2 of its sign-in contract', async () => {
    const response = await send(
      server,
      `${base}/admin/api/auth/native/config`,
      { ...loginPost, body: '{}' },
    );
    expect(JSON.parse(response.body)).toEqual({ version: 2 });
  });
});
