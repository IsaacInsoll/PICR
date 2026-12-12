import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PasswordBusyError } from '../../backend/auth/passwordLimiter';

const legacyWrapped = `$picr-pbkdf2-argon2id$v=19$m=65536,t=3,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;
const directHash = `$argon2id$v=19$m=65536,t=3,p=1$${'C'.repeat(22)}$${'D'.repeat(43)}`;

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  lockAdmin: vi.fn(),
  createAdminSession: vi.fn(async () => ({
    accessToken: 'access',
    refreshToken: 'refresh',
  })),
  createAuthChallenge: vi.fn(async () => 'challenge'),
  verifyPassword: vi.fn(),
  scheduleRehash: vi.fn(),
  recordFailedLoginAttempt: vi.fn(),
  recordSuccessfulLogin: vi.fn(),
  securityRows: [] as { enabled: boolean }[],
  requireAdminMfa: false,
}));

vi.mock('../../backend/db/picrDb.js', () => {
  const tx = {
    select: () => ({ from: () => ({ where: async () => mocks.securityRows }) }),
  };
  return {
    db: {
      query: { dbUser: { findFirst: mocks.findFirst } },
      transaction: async (work: (t: typeof tx) => Promise<unknown>) => work(tx),
    },
    getServerOptions: async () => ({ requireAdminMfa: mocks.requireAdminMfa }),
  };
});
vi.mock('../../backend/auth/adminSessions.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../backend/auth/adminSessions.js')
  >()),
  lockAdmin: mocks.lockAdmin,
  createAdminSession: mocks.createAdminSession,
  createAuthChallenge: mocks.createAuthChallenge,
  revokeAdminSessions: vi.fn(),
}));
vi.mock('../../backend/auth/passwordHash.js', () => ({
  verifyPassword: mocks.verifyPassword,
}));
vi.mock('../../backend/auth/passwordRehash.js', () => ({
  scheduleRehash: mocks.scheduleRehash,
}));
vi.mock('../../backend/auth/loginRateLimit.js', () => ({
  isLoginBlocked: () => false,
  recordFailedLoginAttempt: mocks.recordFailedLoginAttempt,
  recordSuccessfulLogin: mocks.recordSuccessfulLogin,
}));
vi.mock('../../backend/config/picrConfig.js', () => ({
  picrConfig: { mfaEncryptionKey: 'a'.repeat(64) },
}));
vi.mock('../../backend/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  log: vi.fn(),
}));

const { passwordLogin, changeMfa } =
  await import('../../backend/auth/adminFactors.js');

function admin(props: Record<string, unknown> = {}) {
  return {
    id: 5,
    userType: 'Admin',
    enabled: true,
    deleted: false,
    username: 'owner',
    hashedPassword: legacyWrapped,
    authVersion: 1,
    folderId: 1,
    ...props,
  };
}

beforeEach(() => {
  mocks.securityRows = [];
  mocks.requireAdminMfa = false;
  mocks.findFirst.mockResolvedValue(admin());
  mocks.lockAdmin.mockResolvedValue(admin());
  mocks.verifyPassword.mockResolvedValue({ valid: true, needsRehash: true });
});

afterEach(() => {
  vi.clearAllMocks();
});

test('a password change between verification and the lock fails the login', async () => {
  mocks.lockAdmin.mockResolvedValue(admin({ hashedPassword: directHash }));
  await expect(passwordLogin('owner', 'secret')).rejects.toMatchObject({
    code: 'invalid_credentials',
  });
  expect(mocks.createAdminSession).not.toHaveBeenCalled();
  expect(mocks.scheduleRehash).not.toHaveBeenCalled();
});

test('an authVersion change between verification and the lock fails the login', async () => {
  mocks.lockAdmin.mockResolvedValue(admin({ authVersion: 2 }));
  await expect(passwordLogin('owner', 'secret')).rejects.toMatchObject({
    code: 'invalid_credentials',
  });
  expect(mocks.createAdminSession).not.toHaveBeenCalled();
});

test('the password is verified once, outside the transaction', async () => {
  const signal = new AbortController().signal;
  await passwordLogin('owner', 'secret', '203.0.113.1', signal);
  expect(mocks.verifyPassword).toHaveBeenCalledTimes(1);
  expect(mocks.verifyPassword).toHaveBeenCalledWith(
    legacyWrapped,
    'secret',
    signal,
  );
});

test('a legacy hash is upgraded after an authenticated login', async () => {
  const result = await passwordLogin('owner', 'secret');
  expect(result.status).toBe('authenticated');
  expect(mocks.scheduleRehash).toHaveBeenCalledWith(5, legacyWrapped, 'secret');
});

test('the password step upgrades storage when a second factor is still required, without a session', async () => {
  mocks.securityRows = [{ enabled: true }];
  const result = await passwordLogin('owner', 'secret');
  expect(result).toEqual({
    status: 'second_factor_required',
    challenge: 'challenge',
  });
  expect(mocks.createAdminSession).not.toHaveBeenCalled();
  expect(mocks.scheduleRehash).toHaveBeenCalledWith(5, legacyWrapped, 'secret');
});

test('the password step upgrades storage when enrollment is required, without a session', async () => {
  mocks.requireAdminMfa = true;
  const result = await passwordLogin('owner', 'secret');
  expect(result.status).toBe('enrollment_required');
  expect(mocks.createAdminSession).not.toHaveBeenCalled();
  expect(mocks.scheduleRehash).toHaveBeenCalledWith(5, legacyWrapped, 'secret');
});

test('direct hashes are not rehashed', async () => {
  mocks.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
  await passwordLogin('owner', 'secret');
  expect(mocks.scheduleRehash).not.toHaveBeenCalled();
});

test.each([
  ['unknown', undefined],
  ['disabled', admin({ enabled: false })],
  ['passwordless', admin({ hashedPassword: null })],
])('an %s account pays the verification cost and fails', async (_name, row) => {
  mocks.findFirst.mockResolvedValue(row);
  mocks.verifyPassword.mockResolvedValue({ valid: false, needsRehash: false });
  await expect(passwordLogin('owner', 'secret')).rejects.toMatchObject({
    code: 'invalid_credentials',
  });
  expect(mocks.verifyPassword).toHaveBeenCalledWith(
    undefined,
    'secret',
    undefined,
  );
  expect(mocks.recordFailedLoginAttempt).toHaveBeenCalledTimes(1);
});

test('busy is not counted as a failed login attempt', async () => {
  mocks.verifyPassword.mockRejectedValue(new PasswordBusyError('queue_full'));
  await expect(passwordLogin('owner', 'secret')).rejects.toBeInstanceOf(
    PasswordBusyError,
  );
  expect(mocks.recordFailedLoginAttempt).not.toHaveBeenCalled();
});

test('changing MFA verifies the password outside the lock and rechecks it', async () => {
  mocks.lockAdmin.mockResolvedValue(admin({ hashedPassword: directHash }));
  await expect(
    changeMfa(5, 'secret', '123456', 'recovery'),
  ).rejects.toMatchObject({ code: 'invalid_credentials' });
  expect(mocks.verifyPassword).toHaveBeenCalledWith(
    legacyWrapped,
    'secret',
    undefined,
  );
});
