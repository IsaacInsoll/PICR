import { createServerOrigin } from './authenticatedServerOrigin';
import {
  adminAuthErrorCodes,
  type AdminAuthErrorCode,
} from '@shared/auth/adminAuth';

type NativeAuthErrorCode =
  | AdminAuthErrorCode
  | 'invalid_server'
  /** A genuine PICR reply proves the server is older than this app supports. */
  | 'server_upgrade_required'
  /** A genuine PICR reply proves the server is newer than this app supports. */
  | 'app_upgrade_required'
  /** Not a PICR reply: a proxy page, another site, or an old server's HTML. */
  | 'invalid_response'
  | 'network_error'
  | 'invalid_callback';

export class NativeAuthError extends Error {
  constructor(
    public code: NativeAuthErrorCode,
    public status = 0,
  ) {
    super(code);
  }
}
/** PICR's admin sign-in endpoints, under `/admin` since 1.8.2 (#150). */
export const nativeAuthPath = (path: string) => `admin/api/auth/${path}`;

export async function nativeAuthRequest(
  server: string,
  path: string,
  body: object = {},
  /** Only for recognising an older PICR; never to sign in. */
  url: (path: string) => string = nativeAuthPath,
): Promise<unknown> {
  const origin = createServerOrigin(server);
  if (!origin) throw new NativeAuthError('invalid_server');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(origin.urlForPath(url(path)), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-picr-auth': '1',
        'x-picr-client': 'native',
      },
      credentials: 'omit',
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // A 404 alone proves nothing (a wrong address, a proxy, an old server):
    // PICR's own replies are JSON, so anything else is `invalid_response`.
    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new NativeAuthError('invalid_response', response.status);
    }
    if (!response.ok) {
      const code =
        result &&
        typeof result === 'object' &&
        'error' in result &&
        typeof result.error === 'string'
          ? result.error
          : 'server_error';
      throw new NativeAuthError(
        adminAuthErrorCodes.find((value) => value === code) ?? 'server_error',
        response.status,
      );
    }
    return result;
  } catch (error) {
    if (error instanceof NativeAuthError) throw error;
    throw new NativeAuthError('network_error');
  } finally {
    clearTimeout(timer);
  }
}
export const isRejectedNativeSession = (
  error: unknown,
): error is NativeAuthError =>
  error instanceof NativeAuthError &&
  error.status === 401 &&
  error.code === 'session_expired';

export function nativeAuthErrorMessage(error: unknown): string {
  if (!(error instanceof NativeAuthError))
    return 'Unable to finish signing in. Please try again.';
  switch (error.code) {
    case 'server_upgrade_required':
      return 'Your server runs an older version of PICR. Update PICR on your server to version 1.8.2 or later, then try again.';
    case 'app_upgrade_required':
      return 'Your server runs a newer version of PICR than this app supports. Update the PICR app, then try again.';
    case 'invalid_response':
      return 'The reply did not come from a compatible PICR server. Check the server address, any proxy in front of PICR, and that the server runs PICR 1.8.2 or later.';
    case 'network_error':
      return 'Unable to reach your server. Check the server address, your connection, and any proxy in front of PICR, then try again.';
    case 'invalid_server':
      return 'Enter the address of your PICR server.';
    case 'session_expired':
      return 'Your sign-in has expired. Please sign in again.';
    case 'invalid_callback':
      return 'The sign-in response could not be verified. Please try again.';
    case 'rate_limited':
      return 'Too many sign-in attempts. Please wait a few minutes and try again.';
    case 'busy':
      return 'Your server is busy. Wait a few seconds and try again.';
    case 'refresh_in_progress':
    case 'invalid_credentials':
    case 'invalid_code':
    case 'challenge_expired':
    case 'mfa_unavailable':
    case 'enrollment_required':
    case 'invalid_request':
    case 'server_error':
      return 'The server could not finish signing in. Please try again.';
  }
}
