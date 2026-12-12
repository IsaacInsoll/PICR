import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PasswordBusyError } from '../../backend/auth/passwordLimiter';

const mocks = vi.hoisted(() => ({
  hashPassword: vi.fn(async (password: string) => `hashed(${password})`),
  updates: [] as { set: Record<string, unknown>; where: unknown }[],
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Backend resolves drizzle-orm from its own package; the repo root has none.
vi.mock(
  '../../backend/node_modules/drizzle-orm/index.js',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    and: (...conditions: unknown[]) => ({ and: conditions }),
    eq: (column: { name: string }, value: unknown) => ({
      eq: [column.name, value],
    }),
  }),
);
vi.mock('../../backend/db/picrDb.js', () => ({
  db: {
    query: { dbUser: { findFirst: async () => undefined } },
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          mocks.updates.push({ set, where });
          return {
            returning: async () => [{ id: 7, folderId: 3, ...set }],
          };
        },
      }),
    }),
  },
  dbUserForId: async () => ({
    id: 7,
    folderId: 3,
    enabled: true,
    hashedPassword: 'stale-hash-read-before-the-edit',
    ntfyEmail: false,
    commentPermissions: 'edit',
  }),
  dbFolderForId: async () => ({ id: 3 }),
}));
vi.mock('../../backend/auth/contextPermissions.js', () => ({
  contextPermissions: async () => ({ user: { folderId: 1 } }),
}));
vi.mock('../../backend/helpers/folderIsUnderFolderId.js', () => ({
  folderIsUnderFolderId: async () => true,
}));
vi.mock('../../backend/auth/passwordHash.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../backend/auth/passwordHash.js')
  >()),
  hashPassword: mocks.hashPassword,
}));
vi.mock('../../backend/logger.js', () => ({
  logger: mocks.logger,
  log: vi.fn(),
}));

const { editAdminUser } =
  await import('../../backend/graphql/mutations/editAdminUser.js');
const { scheduleRehash } = await import('../../backend/auth/passwordRehash.js');

const edit = (params: Record<string, unknown>, signal?: AbortSignal) =>
  editAdminUser.resolve(
    {},
    { id: '7', folderId: '3', name: 'Ed', ...params },
    // contextPermissions is mocked; only the disconnect signal is read.
    { signal } as never,
  );
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  mocks.updates = [];
});
afterEach(() => {
  vi.clearAllMocks();
});

test('a profile-only edit never writes a password hash or revokes sessions', async () => {
  await edit({ name: 'Renamed', username: 'ed' });
  expect(mocks.updates).toHaveLength(1);
  const { set } = mocks.updates[0];
  expect(set).not.toHaveProperty('hashedPassword');
  expect(set).not.toHaveProperty('authVersion');
  expect(set).toMatchObject({ name: 'Renamed', username: 'ed', folderId: '3' });
  // Fields the request did not send are not written from the stale read.
  expect(set).not.toHaveProperty('enabled');
  expect(set).not.toHaveProperty('ntfyEmail');
  expect(set).not.toHaveProperty('commentPermissions');
  expect(mocks.hashPassword).not.toHaveBeenCalled();
});

test('a password edit writes the new hash and revokes sessions', async () => {
  await edit({ password: 'a-new-password' });
  const { set } = mocks.updates[0];
  expect(set.hashedPassword).toBe('hashed(a-new-password)');
  expect(set).toHaveProperty('authVersion');
});

test('changing enabled revokes sessions without touching the hash', async () => {
  await edit({ enabled: false });
  const { set } = mocks.updates[0];
  expect(set).toMatchObject({ enabled: false });
  expect(set).toHaveProperty('authVersion');
  expect(set).not.toHaveProperty('hashedPassword');
});

test('passwords outside the length limits are rejected before hashing', async () => {
  await expect(edit({ password: 'short' })).rejects.toThrow('at least 8');
  await expect(edit({ password: 'x'.repeat(1025) })).rejects.toThrow(
    'at most 1024',
  );
  expect(mocks.hashPassword).not.toHaveBeenCalled();
  expect(mocks.updates).toEqual([]);
});

test('a busy hasher returns a retryable GraphQL error and writes nothing', async () => {
  mocks.hashPassword.mockRejectedValueOnce(new PasswordBusyError('timeout'));
  await expect(edit({ password: 'a-new-password' })).rejects.toMatchObject({
    extensions: { code: 'PASSWORD_HASH_BUSY' },
  });
  expect(mocks.updates).toEqual([]);
});

test('a password edit passes the request disconnect signal to the hasher', async () => {
  const signal = new AbortController().signal;
  await edit({ password: 'a-new-password' }, signal);
  expect(mocks.hashPassword).toHaveBeenCalledWith('a-new-password', signal);
});

test('a disconnected password edit is dropped and writes nothing', async () => {
  mocks.hashPassword.mockRejectedValueOnce(new PasswordBusyError('cancelled'));
  await expect(edit({ password: 'a-new-password' })).rejects.toMatchObject({
    extensions: { code: 'PASSWORD_HASH_BUSY' },
  });
  expect(mocks.updates).toEqual([]);
});

test('a rehash only replaces the exact hash that was verified', async () => {
  scheduleRehash(7, 'verified-hash', 'secret');
  expect(mocks.updates).toEqual([]); // Not before the response.
  await flush();
  await flush();
  expect(mocks.updates).toEqual([
    {
      set: { hashedPassword: 'hashed(secret)' },
      where: {
        and: [{ eq: ['id', 7] }, { eq: ['hashedPassword', 'verified-hash'] }],
      },
    },
  ]);
});

test('a busy rehash is deferred quietly and writes nothing', async () => {
  mocks.hashPassword.mockRejectedValueOnce(new PasswordBusyError('queue_full'));
  scheduleRehash(7, 'verified-hash', 'secret');
  await flush();
  await flush();
  expect(mocks.updates).toEqual([]);
  expect(mocks.logger.error).not.toHaveBeenCalled();
  expect(mocks.logger.info).toHaveBeenCalledWith(
    expect.stringContaining('deferred'),
    { userId: 7 },
  );
});
