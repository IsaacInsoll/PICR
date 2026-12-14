import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { testUrl } from '../api/testVariables';
import { getAdminAccessToken } from '../adminAuth';

// Minimal fetch-based GraphQL caller for Playwright specs that need to set up
// server state before driving the browser. Operations stay local to tests/e2e/
// (see tests/AGENTS.md) rather than importing shared/urql documents.
export type GqlResult<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

export async function gqlRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  headers: HeadersInit = {},
) {
  // Admin credentials go to the admin endpoint (#150).
  const endpoint = new Headers(headers).has('picr-authorization')
    ? 'admin/graphql'
    : 'graphql';
  const response = await fetch(testUrl + endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as GqlResult<T>;
}

export async function adminAuthHeader() {
  const token = await getAdminAccessToken(testUrl, defaultCredentials);
  return { 'picr-authorization': `Bearer ${token}` };
}
