import { getDefaultStore } from 'jotai';
import {
  adminAuthErrorCodes,
  adminCredentialHeader,
} from '@shared/auth/adminAuth';
import { adminSessionGenerationAtom, authKeyAtom } from '../atoms/authAtom';
import { withBasePath } from './baseHref';
import { onAdminPage } from './pageSide';
import type {
  AdminAuthErrorCode,
  AdminAuthResult,
} from '@shared/auth/adminAuth';

export class AuthRequestError extends Error {
  constructor(
    public code:
      | AdminAuthErrorCode
      | 'network_error'
      | 'session_changed'
      | 'unexpected_response',
    public status = 0,
  ) {
    super(code);
  }
}
const store = getDefaultStore();
let refreshPromise: Promise<string> | undefined;
// Work started under an older sign-in generation (a slow refresh, a retry, a
// queued GraphQL operation) must not store, clear or use credentials for the
// session that replaced it. See adminSessionGenerationAtom.
export const currentAdminSessionGeneration = () =>
  store.get(adminSessionGenerationAtom);
const beginSessionGeneration = () => {
  store.set(adminSessionGenerationAtom, (generation) => generation + 1);
  refreshPromise = undefined;
  // The previous session's token never carries over: a client created for the
  // new generation must not send it, even while the server logout is pending.
  tokenTiming = undefined;
  store.set(authKeyAtom, '');
};
let lastActivity = Date.now();
export const markAdminActivity = () => {
  lastActivity = Date.now();
};

let tokenTiming:
  { token: string; refreshAt: number; principal: string } | undefined;

/**
 * Reads the account and lifetime from a PICR access token's claims. Only the
 * structure is checked here; the server verifies the signature. Anything that
 * is not a three-part token with an integer `userId` and numeric `iat` < `exp`
 * is not a PICR access token.
 */
export function parseAccessToken(
  token: string,
): { principal: string; lifetimeMs: number } | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const claims: unknown = JSON.parse(
      atob(parts[1].replaceAll('-', '+').replaceAll('_', '/')),
    );
    if (
      claims &&
      typeof claims === 'object' &&
      'userId' in claims &&
      typeof claims.userId === 'number' &&
      Number.isInteger(claims.userId) &&
      'exp' in claims &&
      'iat' in claims &&
      typeof claims.exp === 'number' &&
      typeof claims.iat === 'number' &&
      claims.exp > claims.iat
    )
      return {
        principal: String(claims.userId),
        lifetimeMs: (claims.exp - claims.iat) * 1000,
      };
  } catch {
    /* Not a PICR access token. */
  }
  return undefined;
}

export function setAdminAccessToken(token: string): void {
  // A malformed token gets no principal and requires a refresh before use.
  const parsed = parseAccessToken(token);
  tokenTiming = {
    token,
    principal: parsed?.principal ?? '',
    refreshAt:
      performance.now() + Math.max(0, (parsed?.lifetimeMs ?? 0) - 30_000),
  };
  store.set(authKeyAtom, token);
}

export function adminAccessTokenNeedsRefresh(): boolean {
  return (
    tokenTiming?.token !== store.get(authKeyAtom) ||
    performance.now() >= tokenTiming.refreshAt
  );
}

/**
 * True only for PICR's own reply that the session is over. A proxy login page,
 * an HTML error, malformed or unfamiliar JSON, a generic 401 or a network
 * failure is not PICR saying so, and must never clear the session.
 */
export const isSessionExpiredReply = (error: unknown) =>
  error instanceof AuthRequestError &&
  error.status === 401 &&
  error.code === 'session_expired';

/** PICR answers every auth route with JSON; anything else came from elsewhere. */
async function picrJson(response: Response): Promise<unknown> {
  if (!response.headers.get('content-type')?.includes('application/json'))
    return undefined;
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

export async function authRequest<T>(
  path: string,
  body: object = {},
  authorization?: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(withBasePath(`admin/api/auth/${path}`), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-picr-auth': '1',
        // Not `Authorization`: a reverse proxy's credentials stay untouched.
        ...(authorization ? { [adminCredentialHeader]: authorization } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthRequestError('network_error');
  }
  const data = await picrJson(response);
  if (!response.ok) {
    const code =
      data &&
      typeof data === 'object' &&
      'error' in data &&
      typeof data.error === 'string'
        ? adminAuthErrorCodes.find((value) => value === data.error)
        : undefined;
    throw new AuthRequestError(code ?? 'unexpected_response', response.status);
  }
  if (data === undefined || data === null || typeof data !== 'object')
    throw new AuthRequestError('unexpected_response', response.status);
  return data as T;
}

/** A refresh reply: a new access token, or PICR saying there is no session. */
const refreshedAccessToken = (result: unknown): string => {
  if (result && typeof result === 'object') {
    if (
      'accessToken' in result &&
      typeof result.accessToken === 'string' &&
      parseAccessToken(result.accessToken)
    )
      return result.accessToken;
    if ('status' in result && result.status === 'anonymous')
      throw new AuthRequestError('session_expired', 401);
  }
  throw new AuthRequestError('unexpected_response');
};

// The account a token belongs to. With the sign-in generation it identifies the
// admin GraphQL client; token rotation for the same account preserves it.
export function adminSessionPrincipal(token: string): string {
  return tokenTiming?.token === token ? tokenTiming.principal : '';
}

/** The account of the current access token, or '' when signed out. */
export const currentAdminPrincipal = () =>
  adminSessionPrincipal(store.get(authKeyAtom));

export const acceptAdminSession = (result: AdminAuthResult) => {
  if (result.status !== 'authenticated') return;
  beginSessionGeneration();
  setAdminAccessToken(result.accessToken);
};

export async function refreshSession(force = false): Promise<string> {
  if (!onAdminPage()) return '';
  const token = store.get(authKeyAtom);
  if (!force && !adminAccessTokenNeedsRefresh()) return token;
  if (refreshPromise) return refreshPromise;
  const generation = currentAdminSessionGeneration();
  const refresh = async () => {
    // Cross-tab Web Locks serializes cookie rotation. Each tab obtains its own fresh access token.
    try {
      // Checked again right before each request, not just when the refresh
      // was queued: waiting for the Web Lock or the 409 retry can outlast a
      // navigation to a gallery, where a request under `/admin` could raise a
      // reverse proxy's login prompt (#150). Abandoning it keeps the session.
      const request = () => {
        if (!onAdminPage() || generation !== currentAdminSessionGeneration())
          return Promise.reject(new AuthRequestError('session_changed'));
        return authRequest<unknown>('refresh', {
          active:
            document.visibilityState === 'visible' &&
            Date.now() - lastActivity < 15 * 60 * 1000,
        });
      };
      let result: unknown;
      try {
        result = await request();
      } catch (error) {
        if (
          !(error instanceof AuthRequestError) ||
          error.code !== 'refresh_in_progress'
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
        result = await request();
      }
      // Signed in or out meanwhile: this result belongs to the old session.
      if (generation !== currentAdminSessionGeneration())
        throw new AuthRequestError('session_changed');
      const accessToken = refreshedAccessToken(result);
      setAdminAccessToken(accessToken);
      return accessToken;
    } catch (error) {
      // Only PICR's own expiry reply ends the session; see isSessionExpiredReply.
      if (
        generation === currentAdminSessionGeneration() &&
        isSessionExpiredReply(error)
      )
        store.set(authKeyAtom, '');
      throw error;
    }
  };
  const browserNavigator: Partial<Navigator> = navigator;
  const pending = (
    browserNavigator.locks
      ? browserNavigator.locks.request(`picr-auth:${withBasePath('')}`, refresh)
      : refresh()
  ).finally(() => {
    // A newer session may already have started its own refresh.
    if (refreshPromise === pending) refreshPromise = undefined;
  });
  refreshPromise = pending;
  return pending;
}

let restored: Promise<void> | undefined;
/**
 * Restores the admin session once per page load, on the first visit to the
 * admin side. Gallery pages never call it: a reverse proxy may guard the admin
 * routes, and a gallery visitor must not trigger its login prompt (#150).
 */
export const ensureAdminSessionRestored = (): Promise<void> => {
  restored ??= restoreAdminSession();
  return restored;
};

export async function restoreAdminSession(): Promise<void> {
  if (!onAdminPage()) return;
  // Access tokens now live in memory; old password-only sessions require a fresh login.
  try {
    localStorage.removeItem('authKey');
  } catch {
    /* Storage can be disabled; sessions no longer depend on it. */
  }
  try {
    await refreshSession(true);
  } catch (error) {
    if (!(error instanceof AuthRequestError)) throw error;
  }
}

/**
 * A server restart invalidates every access token (the signing key lives only
 * in memory), so a rejected session is refreshed and the request retried once.
 * That is safe because every authenticated route checks the session before any
 * side effect, so the rejection proves nothing ran. The retry happens only for
 * the same account and the same sign-in: after a logout, sign-in or account
 * switch, even one made while the refresh was pending, the error is surfaced.
 * Timeouts, network errors, `busy` and every other reply are never retried.
 */
export async function authenticatedRequest<T>(
  path: string,
  body: object = {},
): Promise<T> {
  const generation = currentAdminSessionGeneration();
  const token = await refreshSession();
  const principal = adminSessionPrincipal(token);
  try {
    return await authRequest<T>(path, body, `Bearer ${token}`);
  } catch (error) {
    if (!isSessionExpiredReply(error) || !principal) throw error;
    const refreshed = await refreshSession(true);
    if (
      generation !== currentAdminSessionGeneration() ||
      adminSessionPrincipal(refreshed) !== principal
    )
      throw error;
    return authRequest<T>(path, body, `Bearer ${refreshed}`);
  }
}

export async function logoutAdmin(): Promise<void> {
  beginSessionGeneration();
  const generation = currentAdminSessionGeneration();
  await authRequest('logout');
  // A sign-in completed while the logout was pending is a newer session.
  if (generation === currentAdminSessionGeneration())
    store.set(authKeyAtom, '');
}
