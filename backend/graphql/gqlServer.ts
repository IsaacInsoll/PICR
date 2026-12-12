import { createHandler } from 'graphql-http/lib/use/express';
import { schema } from './schema.js';
import type { IncomingCustomHeaders } from '../types/incomingCustomHeaders.js';
import { getUserFromToken } from '../auth/jwt-auth.js';
import type { PicrRequestContext } from '../types/PicrRequestContext.js';
import { dbFolderForId } from '../db/picrDb.js';
import { extraUserProps } from '@shared/extraUserProps.js';
import { UserType } from '@shared/gql/graphql.js';
import { galleryPasscodeHeader } from '@shared/auth/galleryPasscode.js';
import { visibilityHeader } from '@shared/realVisit.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { disconnectSignal } from '../helpers/disconnectSignal.js';
import { createOnViewScanSet } from '../filesystem/onViewScan.js';
import { resolvePublicLinkAttempt } from '../auth/publicLinkAttempt.js';
import {
  principalUser,
  requestAuthentication,
  type PublicLinkAttempt,
} from '../types/RequestAuthentication.js';

type GraphqlHttpContextRequest = {
  headers: IncomingCustomHeaders;
  // Express's request, which also carries its response.
  raw?: IncomingMessage & { ip?: string; res?: ServerResponse };
};

const firstHeader = (
  value: string | string[] | undefined,
): string | undefined => (Array.isArray(value) ? value[0] : value);

const normalizedHeader = (value: string | undefined): string | undefined => {
  if (value == null) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

/** Builds the per-request GraphQL context. Exported for tests. */
export const graphqlContext = async (req: unknown) => {
  const request = req as GraphqlHttpContextRequest;
  // Before any await: a disconnect during the lookups below must still count.
  const signal = request.raw?.res
    ? disconnectSignal(request.raw.res)
    : undefined;
  const headers = request.headers;
  // Express applies the same trust-proxy policy used by REST authentication.
  const ipAddress = normalizedHeader(
    request.raw?.ip ?? request.raw?.socket.remoteAddress,
  );

  const h: PicrRequestContext['headers'] = {
    auth: normalizedHeader(firstHeader(headers.authorization)),
    uuid: normalizedHeader(firstHeader(headers.uuid)),
    galleryPasscode: normalizedHeader(
      firstHeader(headers[galleryPasscodeHeader]),
    ),
    host: firstHeader(headers.host),
    sessionId: normalizedHeader(firstHeader(headers['sessionid'])), //note: header field is lower case
    userAgent: firstHeader(headers['user-agent']),
    ipAddress,
    visibility: normalizedHeader(firstHeader(headers[visibilityHeader])),
  };

  const jwtUser = await getUserFromToken(h);
  let publicLinkAttempt: PublicLinkAttempt | undefined;
  // Resolve a supplied UUID even when the JWT is valid: the JWT remains the
  // principal, while publicLinkInfo reuses this attempt without a second
  // lookup. Browser requests normally send authorization or UUID, not both.
  if (h.uuid) {
    publicLinkAttempt = await resolvePublicLinkAttempt(
      h.uuid,
      h.galleryPasscode,
      new Date(),
    );
  }
  const authentication = requestAuthentication(jwtUser, publicLinkAttempt);
  const user = principalUser(authentication);
  const userHomeFolder =
    authentication.principal.kind === 'public_link'
      ? publicLinkAttempt?.homeFolder
      : await dbFolderForId(user?.folderId);
  const extra = extraUserProps(
    user?.userType ? { userType: UserType[user.userType] } : undefined,
  );

  const scanFolderIds = request.raw
    ? createOnViewScanSet(request.raw)
    : undefined;

  return {
    headers: h,
    authentication,
    user,
    userHomeFolder,
    scanFolderIds,
    signal,
    ...extra,
  } as Record<string, unknown>;
};

export const gqlServer = createHandler({
  schema: schema,
  context: graphqlContext,
});
