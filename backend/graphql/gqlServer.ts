import { createHandler } from 'graphql-http/lib/use/express';
import type { NextFunction, Request, Response } from 'express';
import { schema } from './schema.js';
import type { IncomingCustomHeaders } from '../types/incomingCustomHeaders.js';
import type { PicrRequestContext } from '../types/PicrRequestContext.js';
import { dbFolderForId, type UserFields } from '../db/picrDb.js';
import { extraUserProps } from '@shared/extraUserProps.js';
import { UserType } from '@shared/gql/graphql.js';
import { galleryPasscodeHeader } from '@shared/auth/galleryPasscode.js';
import { adminCredentialHeader } from '@shared/auth/adminAuth.js';
import { authErrorCatalog } from '@shared/auth/authErrorContract.js';
import { visibilityHeader } from '@shared/realVisit.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { disconnectSignal } from '../helpers/disconnectSignal.js';
import { createOnViewScanSet } from '../filesystem/onViewScan.js';
import { resolvePublicLinkAttempt } from '../auth/publicLinkAttempt.js';
import { getAdminSession } from '../auth/adminSessions.js';
import {
  principalUser,
  requestAuthentication,
  type PublicLinkAttempt,
} from '../types/RequestAuthentication.js';

// #150: two GraphQL endpoints share one schema. `/admin/graphql` serves only a
// verified admin session from `PICR-Authorization`; `/graphql` serves only
// share links (`uuid` + passcode). Each gate runs as Express middleware before
// graphql-http, so a rejected request is never parsed or executed.

type GateState = { signal: AbortSignal; adminUser?: UserFields };

// Shared between a gate and the context builder of the same request.
const gateState = new WeakMap<IncomingMessage, GateState>();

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

const notLoggedIn = authErrorCatalog.NOT_LOGGED_IN;

/** The GraphQL error body the web app and the mobile app treat as signed out. */
const notLoggedInBody = {
  errors: [
    {
      message: notLoggedIn.message,
      extensions: { code: notLoggedIn.code, reason: 'NOT_LOGGED_IN' },
    },
  ],
};

/** Responses vary by credential headers, and queries are GET requests. */
export const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/** Admits only a valid admin session; never reads `uuid` or a passcode. */
export const adminGraphqlGate = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  // Before any await: a disconnect during the lookup below must still count.
  const signal = disconnectSignal(res);
  const session = await getAdminSession(req.get(adminCredentialHeader));
  if (!session) {
    res.status(200).json(notLoggedInBody);
    return;
  }
  gateState.set(req, { signal, adminUser: session.user });
  next();
};

/** Share links only: any admin credential header is refused, even empty. */
export const publicGraphqlGate = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (req.headers[adminCredentialHeader] !== undefined) {
    res.status(400).json({
      errors: [
        {
          message: 'Admin requests must use the admin endpoint',
          extensions: { code: 'BAD_USER_INPUT' },
        },
      ],
    });
    return;
  }
  gateState.set(req, { signal: disconnectSignal(res) });
  next();
};

const requestHeaders = (
  request: GraphqlHttpContextRequest,
  kind: 'admin' | 'public',
): PicrRequestContext['headers'] => {
  const headers = request.headers;
  return {
    // A share link's identity is ignored on the admin endpoint.
    uuid:
      kind === 'public'
        ? normalizedHeader(firstHeader(headers.uuid))
        : undefined,
    galleryPasscode:
      kind === 'public'
        ? normalizedHeader(firstHeader(headers[galleryPasscodeHeader]))
        : undefined,
    host: firstHeader(headers.host),
    sessionId: normalizedHeader(firstHeader(headers['sessionid'])), //note: header field is lower case
    userAgent: firstHeader(headers['user-agent']),
    // Express applies the same trust-proxy policy used by REST authentication.
    ipAddress: normalizedHeader(
      request.raw?.ip ?? request.raw?.socket.remoteAddress,
    ),
    visibility: normalizedHeader(firstHeader(headers[visibilityHeader])),
  };
};

const buildContext = async (req: unknown, kind: 'admin' | 'public') => {
  const request = req as GraphqlHttpContextRequest;
  const state = request.raw ? gateState.get(request.raw) : undefined;
  // The gate created the signal before its own awaits; fall back for callers
  // that skip the gate (tests).
  const signal =
    state?.signal ??
    (request.raw?.res ? disconnectSignal(request.raw.res) : undefined);
  const h = requestHeaders(request, kind);

  let publicLinkAttempt: PublicLinkAttempt | undefined;
  if (kind === 'public' && h.uuid) {
    publicLinkAttempt = await resolvePublicLinkAttempt(
      h.uuid,
      h.galleryPasscode,
      new Date(),
    );
  }
  const authentication = requestAuthentication(
    kind === 'admin' ? state?.adminUser : undefined,
    publicLinkAttempt,
  );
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

/** Builds the per-request GraphQL context for share links. Exported for tests. */
export const graphqlContext = (req: unknown) => buildContext(req, 'public');

/** The admin endpoint's context: the session the gate verified. */
export const adminGraphqlContext = (req: unknown) => buildContext(req, 'admin');

export const gqlServer = createHandler({
  schema: schema,
  context: graphqlContext,
});

export const adminGqlServer = createHandler({
  schema: schema,
  context: adminGraphqlContext,
});
