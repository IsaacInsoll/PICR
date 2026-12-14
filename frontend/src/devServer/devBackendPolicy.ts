import { Kind, parse } from 'graphql';

// Read-only rules for the Vite dev server when VITE_PICR_DEV_BACKEND_URL
// points it at another PICR backend, which may be a production server. Used by
// `vite.config.ts`; kept here so it is type-checked and unit tested.

export const stripBasePrefix = (requestPath: string, basePrefix: string) => {
  if (!basePrefix) return requestPath;
  if (requestPath === basePrefix) return '/';
  if (requestPath.startsWith(`${basePrefix}/`)) {
    return requestPath.slice(basePrefix.length);
  }
  return requestPath;
};

// Every request under `/admin/api` is checked, so a variant such as
// `/admin/API/auth/change` is refused here rather than left to the backend.
const adminApiPrefix = '/admin/api';
const authRoutePrefix = `${adminApiPrefix}/auth`;

// Signing in, refreshing, signing out and reading security status are allowed.
// Everything else under the auth routes changes security settings (MFA,
// passwords, policy, native sign-in) and is refused.
const allowedAuthPaths = new Set(
  ['login', 'verify', 'refresh', 'logout', 'security'].map(
    (name) => `${authRoutePrefix}/${name}`,
  ),
);

export type DevAuthRequestPolicy = 'not_auth' | 'allow' | 'block';

export const devAuthRequestPolicy = (
  method: string | undefined,
  pathname: string,
  basePrefix: string,
): DevAuthRequestPolicy => {
  const localPath = stripBasePrefix(pathname, basePrefix);
  // Lowercased only for this check: any spelling of `/admin/api` is held to
  // the allowlist, which matches exact lowercase paths.
  const lowered = localPath.toLowerCase();
  if (lowered !== adminApiPrefix && !lowered.startsWith(`${adminApiPrefix}/`))
    return 'not_auth';
  return method === 'POST' && allowedAuthPaths.has(localPath)
    ? 'allow'
    : 'block';
};

// Both endpoints: the admin one runs mutations too (#150).
const graphqlEndpoints = ['/graphql', '/admin/graphql'];

export const devGraphqlPaths = (basePrefix: string): ReadonlySet<string> =>
  new Set(
    graphqlEndpoints.flatMap((endpoint) => [
      endpoint,
      ...(basePrefix ? [`${basePrefix}${endpoint}`] : []),
    ]),
  );

export type GraphqlRequestPolicy = 'allow' | 'block' | 'unknown';

export const graphqlRequestPolicy = (
  query: unknown,
  operationName?: unknown,
): GraphqlRequestPolicy => {
  if (typeof query !== 'string') return 'unknown';

  try {
    const parsed = parse(query);
    const operations = parsed.definitions.filter(
      (definition) => definition.kind === Kind.OPERATION_DEFINITION,
    );
    if (typeof operationName === 'string' && operationName) {
      const operation = operations.find(
        (definition) => definition.name?.value === operationName,
      );
      if (!operation) return 'unknown';
      return operation.operation === 'mutation' ? 'block' : 'allow';
    }

    return operations.some((operation) => operation.operation === 'mutation')
      ? 'block'
      : 'allow';
  } catch {
    return /^\s*mutation\b/i.test(query) ? 'block' : 'allow';
  }
};

export const isMutationPayload = (
  body: string,
  contentType: string | undefined,
) => {
  if (contentType?.includes('application/json')) {
    let payload: unknown;
    try {
      payload = JSON.parse(body) as unknown;
    } catch {
      return true;
    }

    const operations = Array.isArray(payload) ? payload : [payload];
    return operations.some((operation: unknown) => {
      if (
        operation === null ||
        typeof operation !== 'object' ||
        !('query' in operation)
      ) {
        return true;
      }
      const policy = graphqlRequestPolicy(
        operation.query,
        'operationName' in operation ? operation.operationName : undefined,
      );
      return policy !== 'allow';
    });
  }

  return graphqlRequestPolicy(body) !== 'allow';
};

/** Whether a GET or HEAD GraphQL request (query in the URL) must be refused. */
export const isBlockedGraphqlQueryString = (search: URLSearchParams) =>
  graphqlRequestPolicy(search.get('query'), search.get('operationName')) !==
  'allow';
