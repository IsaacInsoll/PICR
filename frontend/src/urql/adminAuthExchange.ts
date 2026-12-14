import { authExchange } from '@urql/exchange-auth';
import { AUTH_REASON } from '@shared/auth/authErrorContract';
import { adminCredentialHeader } from '@shared/auth/adminAuth';
import { isAuthExpiredError } from '@shared/urql/errorClassification';
import { GraphQLError } from 'graphql';
import { CombinedError, mapExchange } from 'urql';
import type { Exchange, Operation } from 'urql';
import { getDefaultStore } from 'jotai';
import { authKeyAtom } from '../atoms/authAtom';
import {
  adminAccessTokenNeedsRefresh,
  currentAdminPrincipal,
  currentAdminSessionGeneration,
  isSessionExpiredReply,
  refreshSession,
} from '../helpers/adminSession';

/**
 * Keep PICR's result conventions beside URQL's standard refresh/queue
 * machinery, for the admin client of one account in one sign-in generation
 * (#150). Once either changes, its queued and retried operations carry no
 * token, never the next session's or another account's, and never trigger a
 * refresh. Ownership is checked when each operation is sent.
 */
export function createAdminAuthExchanges(
  generation: number,
  principal: string,
): Exchange[] {
  const store = getDefaultStore();
  const owned = () =>
    generation === currentAdminSessionGeneration() &&
    principal === currentAdminPrincipal();
  const partiallySucceeded = new WeakSet<Operation>();
  const normalizeResults = mapExchange({
    onResult: (result) => {
      if (!owned()) return result;
      const data: unknown = result.data;
      if (
        result.operation.kind === 'mutation' &&
        data &&
        typeof data === 'object' &&
        Object.values(data).some((value) => value != null)
      ) {
        partiallySucceeded.add(result.operation);
      }
      // A missing admin principal makes Query.me return null rather than an error.
      if (
        result.operation.kind !== 'query' ||
        !data ||
        typeof data !== 'object' ||
        !('me' in data) ||
        data.me !== null
      )
        return result;
      return {
        ...result,
        error: new CombinedError({
          graphQLErrors: [
            ...(result.error?.graphQLErrors ?? []),
            new GraphQLError('Not logged in', {
              extensions: {
                code: 'UNAUTHENTICATED',
                reason: AUTH_REASON.NOT_LOGGED_IN,
              },
            }),
          ],
        }),
      };
    },
  });
  const authentication = authExchange(async (utilities) => ({
    addAuthToOperation: (operation) => {
      const token = owned() ? store.get(authKeyAtom) : '';
      // Replace any header left on a queued operation, including after logout.
      return utilities.appendHeaders(operation, {
        [adminCredentialHeader]: token ? `Bearer ${token}` : '',
      });
    },
    willAuthError: () =>
      owned() && !!store.get(authKeyAtom) && adminAccessTokenNeedsRefresh(),
    didAuthError: (error, operation) =>
      owned() &&
      !!store.get(authKeyAtom) &&
      !partiallySucceeded.has(operation) &&
      isAuthExpiredError(error),
    refreshAuth: async () => {
      if (!owned()) return;
      try {
        await refreshSession(true);
      } catch (error) {
        // A rejected refresh has already cleared the session. Let the queued
        // operation finish once unauthenticated so normal logout handling runs.
        // Any other failure (a proxy page, an unexpected reply, the network)
        // fails the queued operations as a network error and keeps the session.
        if (!isSessionExpiredReply(error)) throw error;
      }
    },
  }));
  return [authentication, normalizeResults];
}
