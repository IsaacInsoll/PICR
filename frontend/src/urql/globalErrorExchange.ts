import {
  classifyGlobalUrqlError,
  isAuthExpiredError,
  isPublicLinkExpiredError,
} from '@shared/urql/errorClassification';
import { pushGlobalError } from '@shared/globalErrorAtom';
import { authKeyAtom } from '../atoms/authAtom';
import { getDefaultStore } from 'jotai';
import { Kind, type OperationDefinitionNode } from 'graphql';
import type { Exchange, OperationResult } from 'urql';
import { pipe, tap } from 'wonka';
import { reportExpiredPublicLink } from '../atoms/publicLinkAccessAtom';
import { isCurrentIdentity, type ClientIdentity } from './clientIdentity';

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
 * App-wide reactions to a result belong to the client that sent the request,
 * never to whatever page or session is current when the reply lands (#150). A
 * late reply from a superseded identity (an older sign-in, or a passcode that
 * has since changed) is ignored entirely.
 */
export const createGlobalErrorExchange =
  (identity: ClientIdentity): Exchange =>
  ({ forward }) =>
  (ops$) =>
    pipe(
      forward(ops$),
      tap((result) => {
        if (!isCurrentIdentity(identity)) return;
        if (identity.kind === 'admin' && isAuthExpiredError(result.error)) {
          getDefaultStore().set(authKeyAtom, '');
          return;
        }
        if (
          identity.kind === 'link' &&
          isPublicLinkExpiredError(result.error)
        ) {
          reportExpiredPublicLink(identity.uuid);
          return;
        }
        const match = classifyGlobalUrqlError(result.error);
        if (!match) return;
        pushGlobalError({ ...match, ...getOperationMetadata(result) });
      }),
    );
