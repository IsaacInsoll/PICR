import { urqlCacheExchange } from './urqlCacheExchange';
import {
  classifyGlobalUrqlError,
  isAuthExpiredError,
  type GlobalErrorMatch,
} from './errorClassification';
import { Kind, type OperationDefinitionNode } from 'graphql';
import { Client, fetchExchange } from 'urql';
import { retryExchange } from '@urql/exchange-retry';
import type { Exchange, OperationResult } from 'urql';
import { pipe, tap } from 'wonka';

const retry = retryExchange({ initialDelayMs: 500 });

interface PicrUrqlClientOptions {
  authExchanges?: Exchange[];
  onGlobalError?: (
    message: GlobalErrorMatch & {
      operationName?: string;
      operationKind?: string;
    },
  ) => void;
  onAuthExpired?: () => void;
}

const getOperationMetadata = (result: OperationResult) => {
  const definition = result.operation.query.definitions.find(
    (entry): entry is OperationDefinitionNode =>
      entry.kind === Kind.OPERATION_DEFINITION,
  );

  return {
    operationName: definition?.name?.value,
    operationKind: result.operation.kind,
  };
};

/**
 * The mobile app's admin GraphQL client. `url` is the server's base URL; admin
 * GraphQL lives at `admin/graphql` (#150), and the caller's auth exchange adds
 * the `PICR-Authorization` header.
 */
export const picrUrqlClient = (
  url: string,
  headers: HeadersInit,
  options?: PicrUrqlClientOptions,
) => {
  const onGlobalError = options?.onGlobalError;
  const onAuthExpired = options?.onAuthExpired;
  const globalErrorExchange: Exchange =
    ({ forward }) =>
    (ops$) =>
      pipe(
        forward(ops$),
        tap((result) => {
          if (onAuthExpired && isAuthExpiredError(result.error)) {
            onAuthExpired();
            return;
          }
          if (!onGlobalError) return;
          const match = classifyGlobalUrqlError(result.error);
          if (!match) return;
          onGlobalError({ ...match, ...getOperationMetadata(result) });
        }),
      );

  return new Client({
    url: url + 'admin/graphql',
    // Always POST, like the web admin client: an auth gateway in front of
    // `/admin` copies the URL into a size-limited header, and admin responses
    // are never cached, so GET gains nothing.
    preferGetMethod: false,
    suspense: true,
    exchanges: [
      urqlCacheExchange,
      globalErrorExchange,
      ...(options?.authExchanges ?? []),
      retry,
      fetchExchange,
    ],
    fetchOptions: () => {
      return { headers };
    },
  });
};
