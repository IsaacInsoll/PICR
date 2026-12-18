import { describe, expect, test } from 'vitest';
import {
  devAuthRequestPolicy,
  devGraphqlPaths,
  graphqlRequestPolicy,
  isBlockedGraphqlQueryString,
  isMutationPayload,
  stripBasePrefix,
} from './devBackendPolicy';

const basePrefixes = ['', '/picr'];

describe('dev auth request policy', () => {
  test.each(basePrefixes)(
    'allows signing in, refreshing, signing out and reading status (base "%s")',
    (base) => {
      for (const name of ['login', 'verify', 'refresh', 'logout', 'security']) {
        expect(
          devAuthRequestPolicy('POST', `${base}/admin/api/auth/${name}`, base),
        ).toBe('allow');
      }
    },
  );

  test.each(basePrefixes)(
    'blocks security-setting writes and unknown auth routes (base "%s")',
    (base) => {
      for (const name of [
        'change',
        'setup',
        'mfa',
        'mfa/disable',
        'policy',
        'native/authorize',
        'native/exchange',
        'login/',
        'LOGIN',
        '',
      ]) {
        expect(
          devAuthRequestPolicy('POST', `${base}/admin/API/auth/${name}`, base),
        ).toBe('block');
        expect(
          devAuthRequestPolicy('POST', `${base}/admin/api/auth/${name}`, base),
        ).toBe('block');
      }
      for (const path of [
        '/admin/api/auth',
        '/admin/api',
        '/admin/api/other',
      ]) {
        expect(devAuthRequestPolicy('POST', `${base}${path}`, base)).toBe(
          'block',
        );
      }
    },
  );

  test('blocks every method except POST, even on allowed routes', () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', undefined]) {
      expect(devAuthRequestPolicy(method, '/admin/api/auth/login', '')).toBe(
        'block',
      );
    }
  });

  test('leaves other paths alone', () => {
    for (const path of [
      '/graphql',
      '/image/1/sm/abc/x.jpg',
      '/admin',
      '/admin/apix',
      '/',
      // The pre-1.8.2 routes: the dev server no longer forwards them.
      '/api/auth/login',
    ]) {
      expect(devAuthRequestPolicy('POST', path, '')).toBe('not_auth');
    }
  });

  test('checks unprefixed auth requests when a base path is set', () => {
    // The dev proxy forwards both `/admin/api/auth` and `<base>/admin/api/auth`.
    expect(
      devAuthRequestPolicy('POST', '/admin/api/auth/change', '/picr'),
    ).toBe('block');
    expect(devAuthRequestPolicy('POST', '/admin/api/auth/login', '/picr')).toBe(
      'allow',
    );
  });
});

describe('dev GraphQL policy', () => {
  test('guards the GraphQL path with and without the base path', () => {
    expect([...devGraphqlPaths('')].sort()).toEqual([
      '/admin/graphql',
      '/graphql',
    ]);
    expect([...devGraphqlPaths('/picr')].sort()).toEqual([
      '/admin/graphql',
      '/graphql',
      '/picr/admin/graphql',
      '/picr/graphql',
    ]);
  });

  test('allows queries and blocks mutations', () => {
    expect(graphqlRequestPolicy('query Q { me { id } }')).toBe('allow');
    expect(graphqlRequestPolicy('{ me { id } }')).toBe('allow');
    expect(graphqlRequestPolicy('mutation M { logout }')).toBe('block');
  });

  test('uses the named operation from a multi-operation document', () => {
    const document = 'query Q { me { id } } mutation M { logout }';
    expect(graphqlRequestPolicy(document, 'Q')).toBe('allow');
    expect(graphqlRequestPolicy(document, 'M')).toBe('block');
    expect(graphqlRequestPolicy(document, 'Missing')).toBe('unknown');
    expect(graphqlRequestPolicy(document)).toBe('block');
  });

  test('treats unparseable mutations and non-string queries as unsafe', () => {
    expect(graphqlRequestPolicy('mutation {')).toBe('block');
    expect(graphqlRequestPolicy(undefined)).toBe('unknown');
  });

  test('blocks JSON bodies containing any mutation or anything unparseable', () => {
    const json = 'application/json';
    const query = { query: 'query Q { me { id } }' };
    const mutation = { query: 'mutation M { logout }' };
    expect(isMutationPayload(JSON.stringify(query), json)).toBe(false);
    expect(isMutationPayload(JSON.stringify(mutation), json)).toBe(true);
    expect(isMutationPayload(JSON.stringify([query, mutation]), json)).toBe(
      true,
    );
    expect(isMutationPayload(JSON.stringify({ variables: {} }), json)).toBe(
      true,
    );
    expect(isMutationPayload('{not json', json)).toBe(true);
  });

  test('blocks raw GraphQL bodies containing a mutation', () => {
    expect(isMutationPayload('query Q { me { id } }', 'text/plain')).toBe(
      false,
    );
    expect(isMutationPayload('mutation M { logout }', undefined)).toBe(true);
  });

  test('blocks mutations sent in a GET query string', () => {
    const search = (query: string, operationName?: string) =>
      new URLSearchParams({
        query,
        ...(operationName ? { operationName } : {}),
      });
    expect(isBlockedGraphqlQueryString(search('query Q { me { id } }'))).toBe(
      false,
    );
    expect(isBlockedGraphqlQueryString(search('mutation M { logout }'))).toBe(
      true,
    );
    expect(isBlockedGraphqlQueryString(new URLSearchParams())).toBe(true);
  });
});

test('strips only a whole base-path segment', () => {
  expect(stripBasePrefix('/picr/admin/api/auth/login', '/picr')).toBe(
    '/admin/api/auth/login',
  );
  expect(stripBasePrefix('/picr', '/picr')).toBe('/');
  expect(stripBasePrefix('/picrx/admin/api/auth/login', '/picr')).toBe(
    '/picrx/admin/api/auth/login',
  );
  expect(stripBasePrefix('/admin/api/auth/login', '')).toBe(
    '/admin/api/auth/login',
  );
});
