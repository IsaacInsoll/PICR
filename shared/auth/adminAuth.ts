/** Dedicated admin-auth HTTP contract. Public gallery authentication is separate. */
export type AdminAuthResult =
  | { status: 'authenticated'; accessToken: string }
  | {
      status: 'second_factor_required' | 'enrollment_required';
      challenge: string;
    };

export interface AdminSecurityStatus {
  available: boolean;
  enabled: boolean;
  required: boolean;
  canManagePolicy: boolean;
  unenrolledAdmins: number;
  recoveryCodesRemaining: number;
}

export interface AuthenticatorSetup {
  secret: string;
  qrCode: string;
}

/** Longest admin password accepted anywhere, checked before any hashing. */
export const maxAdminPasswordLength = 1024;
/** Minimum length for a newly set admin password; existing logins are unchanged. */
export const minAdminPasswordLength = 8;

export const adminAuthErrorCodes = [
  'refresh_in_progress',
  'invalid_credentials',
  'invalid_code',
  'challenge_expired',
  'rate_limited',
  'busy',
  'mfa_unavailable',
  'enrollment_required',
  'invalid_request',
  'session_expired',
  'server_error',
] as const;
export type AdminAuthErrorCode = (typeof adminAuthErrorCodes)[number];

/**
 * The header carrying an admin access token (`Bearer <token>`) or an
 * enrollment challenge (`Enrollment <challenge>`). Not `Authorization`, so a
 * reverse proxy's own Basic credentials pass through untouched (#150). Header
 * names are case-insensitive; Node lowercases them.
 */
export const adminCredentialHeader = 'picr-authorization';
