import { createAdminAuthExchanges } from './urql/adminAuthExchange';
import { Client, fetchExchange } from 'urql';
import { retryExchange } from '@urql/exchange-retry';
import type { Exchange } from 'urql';
import { urqlCacheExchange } from './urql/urqlCacheExchange';
import { withBasePath } from './helpers/baseHref';
import { createGlobalErrorExchange } from './urql/globalErrorExchange';
import {
  getPublicLinkPasscode,
  publicLinkPasscodeHeader,
} from './helpers/publicLinkPasscode';
import { visibilityHeader } from '@shared/realVisit';
import type { ClientIdentity } from './urql/clientIdentity';

const retry: Exchange = retryExchange({ initialDelayMs: 500 });

/**
 * A client acts for exactly one identity for its whole life (#150): the admin
 * of one sign-in, or one share link with one passcode. Its credentials are
 * bound when it is created, except the admin access token, which still rotates
 * within its sign-in. Graphcache builds a separate store for each client.
 */
export const createClient = (identity: ClientIdentity, sessionKey: string) => {
  // Bound once: a changed passcode gets a new client (see clientIdentity.ts).
  const passcode =
    identity.kind === 'link' ? getPublicLinkPasscode(identity.uuid) : null;
  return new Client({
    url: withBasePath(identity.kind === 'admin' ? 'admin/graphql' : 'graphql'),
    // Admin queries always POST: an auth gateway in front of `/admin` (Authelia
    // behind Caddy's forward_auth, nginx auth_request) copies the request URL
    // into its own check, and a query in the URL overflows its header buffer
    // (Authelia's default is 4 KB: HTTP 431). Admin responses are never
    // cached, so GET gains nothing there (#150).
    preferGetMethod: identity.kind === 'admin' ? false : 'within-url-limit',
    suspense: true,
    exchanges: [
      urqlCacheExchange,
      createGlobalErrorExchange(identity),
      ...(identity.kind === 'admin'
        ? createAdminAuthExchanges(identity.generation, identity.principal)
        : []),
      retry,
      fetchExchange,
    ],
    fetchOptions: () => {
      const headers: Record<string, string> = { sessionId: sessionKey };
      if (typeof document !== 'undefined') {
        headers[visibilityHeader] = document.visibilityState;
      }
      if (identity.kind === 'link') {
        headers['uuid'] = identity.uuid;
        if (passcode) headers[publicLinkPasscodeHeader] = passcode;
      }
      return {
        headers,
      };
    },
  });
};
