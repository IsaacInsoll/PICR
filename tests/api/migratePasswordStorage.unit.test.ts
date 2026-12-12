import { afterEach, expect, test, vi } from 'vitest';
import type { IPicrConfiguration } from '../../backend/config/IPicrConfiguration.js';

const raw = (char: string) => char.repeat(128);
const wrapped = (id: number) =>
  `$picr-pbkdf2-argon2id$v=19$m=65536,t=3,p=1$${'A'.repeat(22)}$${String(id).padStart(43, 'B')}`;
const direct = `$argon2id$v=19$m=65536,t=3,p=1$${'C'.repeat(22)}$${'D'.repeat(43)}`;

const load = async ({
  rows,
  failTransaction = false,
}: {
  rows: { id: number; hashedPassword: string | null }[];
  failTransaction?: boolean;
}) => {
  vi.resetModules();
  const setServerOptions = vi.fn();
  const log = vi.fn();
  const directUpdate = vi.fn();
  const txWrites: { set: unknown; where: unknown }[] = [];
  const tx = {
    update: vi.fn(() => ({
      set: (set: unknown) => ({
        where: async (where: unknown) => {
          txWrites.push({ set, where });
        },
      }),
    })),
  };
  // Backend resolves drizzle-orm from its own package; the repo root has none.
  vi.doMock(
    '../../backend/node_modules/drizzle-orm/index.js',
    async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      and: (...conditions: unknown[]) => ({ and: conditions }),
      eq: (column: { name: string }, value: unknown) => ({
        eq: [column.name, value],
      }),
    }),
  );
  vi.doMock('../../backend/db/picrDb.js', () => ({
    db: {
      select: () => ({ from: async () => rows }),
      update: directUpdate,
      transaction: async (work: (t: typeof tx) => Promise<void>) => {
        await work(tx);
        if (failTransaction) throw new Error('commit failed');
      },
    },
    setServerOptions,
  }));
  vi.doMock('../../backend/logger.js', () => ({ log, logger: {} }));
  vi.doMock('../../backend/auth/passwordHash.js', async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../backend/auth/passwordHash.js')
      >();
    return {
      ...actual,
      wrapLegacyHash: vi.fn(async (hex: string) => `wrapped(${hex.at(0)})`),
    };
  });
  const module = await import('../../backend/boot/migratePasswordStorage.js');
  return { ...module, setServerOptions, log, directUpdate, txWrites };
};

const config = (props: Partial<IPicrConfiguration>) =>
  ({ version: '1.8.0', ...props }) as IPicrConfiguration;

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

test('floor decisions depend on the running version only', async () => {
  const { passwordFormatFloorDecision } = await load({ rows: [] });
  expect(passwordFormatFloorDecision('1.8.0', null)).toEqual({
    action: 'raise',
  });
  expect(passwordFormatFloorDecision('1.9.2', '1.1.0')).toEqual({
    action: 'raise',
  });
  expect(passwordFormatFloorDecision('2.0.0', '1.9.0')).toEqual({
    action: 'keep',
  });
  expect(passwordFormatFloorDecision('1.8.0', '1.8.0')).toEqual({
    action: 'keep',
  });
  // Development, CI and commit images report the previous release.
  expect(passwordFormatFloorDecision('1.7.3', null)).toEqual({
    action: 'skip_lower',
    version: '1.7.3',
  });
  expect(passwordFormatFloorDecision('1.8.0-rc.1', null)).toEqual({
    action: 'skip_lower',
    version: '1.8.0-rc.1',
  });
  expect(passwordFormatFloorDecision(undefined, null)).toEqual({
    action: 'skip_invalid',
    version: undefined,
  });
  expect(passwordFormatFloorDecision('dev', '1.2.0')).toEqual({
    action: 'skip_invalid',
    version: 'dev',
  });
});

test('a release boot raises the floor before anything else, on a fresh install too', async () => {
  const { migratePasswordStorage, setServerOptions, txWrites } = await load({
    rows: [],
  });
  await migratePasswordStorage(config({}), {
    minimumPicrVersion: null,
    tokenSecret: null,
  });
  expect(setServerOptions).toHaveBeenCalledWith({
    minimumPicrVersion: '1.8.0',
  });
  expect(txWrites).toEqual([]);
});

test('a higher floor is never lowered and lower builds do not set one', async () => {
  for (const [version, floor] of [
    ['2.1.0', '2.0.0'],
    ['1.7.3', null],
    ['not-semver', null],
  ] as const) {
    const { migratePasswordStorage, setServerOptions, log } = await load({
      rows: [],
    });
    await migratePasswordStorage(config({ version }), {
      minimumPicrVersion: floor,
      tokenSecret: null,
    });
    expect(setServerOptions).not.toHaveBeenCalled();
    if (version === 'not-semver')
      expect(log).toHaveBeenCalledWith(
        'warn',
        expect.stringContaining('not valid semver'),
        true,
      );
  }
});

test('wraps every raw legacy hash in one transaction with compare-and-set', async () => {
  const rows = [
    { id: 1, hashedPassword: raw('a') },
    { id: 2, hashedPassword: wrapped(2) },
    { id: 3, hashedPassword: direct },
    { id: 4, hashedPassword: null },
    { id: 5, hashedPassword: raw('b') },
  ];
  const { migratePasswordStorage, txWrites, directUpdate } = await load({
    rows,
  });
  const cfg = config({});
  await migratePasswordStorage(cfg, {
    minimumPicrVersion: '1.8.0',
    tokenSecret: 'stored-salt',
  });
  expect(cfg.legacyPasswordSalt).toBe('stored-salt');
  expect(directUpdate).not.toHaveBeenCalled();
  expect(txWrites.map(({ set }) => set)).toEqual([
    { hashedPassword: 'wrapped(a)' },
    { hashedPassword: 'wrapped(b)' },
  ]);
  // Each write is conditional on the row still holding the wrapped value.
  expect(txWrites.map(({ where }) => where)).toEqual([
    { and: [{ eq: ['id', 1] }, { eq: ['hashedPassword', raw('a')] }] },
    { and: [{ eq: ['id', 5] }, { eq: ['hashedPassword', raw('b')] }] },
  ]);
});

test('already migrated databases are left alone', async () => {
  const { migratePasswordStorage, txWrites } = await load({
    rows: [
      { id: 2, hashedPassword: wrapped(2) },
      { id: 3, hashedPassword: direct },
    ],
  });
  await migratePasswordStorage(config({}), {
    minimumPicrVersion: '1.8.0',
    tokenSecret: 'stored-salt',
  });
  expect(txWrites).toEqual([]);
});

test('a failed commit propagates and writes nothing outside the transaction', async () => {
  const { migratePasswordStorage, directUpdate } = await load({
    rows: [{ id: 1, hashedPassword: raw('a') }],
    failTransaction: true,
  });
  await expect(
    migratePasswordStorage(config({}), {
      minimumPicrVersion: '1.8.0',
      tokenSecret: 'stored-salt',
    }),
  ).rejects.toThrow('commit failed');
  expect(directUpdate).not.toHaveBeenCalled();
});

test('TOKEN_SECRET is adopted only as a missing legacy salt', async () => {
  const adopted = await load({ rows: [{ id: 1, hashedPassword: raw('a') }] });
  const preStorage = config({ tokenSecretEnv: 'env-salt' });
  await adopted.migratePasswordStorage(preStorage, {
    minimumPicrVersion: '1.8.0',
    tokenSecret: null,
  });
  expect(preStorage.legacyPasswordSalt).toBe('env-salt');
  expect(adopted.setServerOptions).toHaveBeenCalledWith({
    tokenSecret: 'env-salt',
  });

  for (const [rows, stored] of [
    [[], null],
    [[{ id: 1, hashedPassword: raw('a') }], 'stored-salt'],
  ] as const) {
    const ignored = await load({ rows: [...rows] });
    const cfg = config({ tokenSecretEnv: 'env-salt' });
    await ignored.migratePasswordStorage(cfg, {
      minimumPicrVersion: '1.8.0',
      tokenSecret: stored,
    });
    expect(cfg.legacyPasswordSalt).toBe(stored ?? undefined);
    expect(ignored.setServerOptions).not.toHaveBeenCalledWith({
      tokenSecret: 'env-salt',
    });
    expect(ignored.log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('TOKEN_SECRET is set but no longer used'),
      true,
    );
    expect(JSON.stringify(ignored.log.mock.calls)).not.toContain('env-salt');
  }
});

test('legacy hashes without a salt are reported by account id', async () => {
  const { migratePasswordStorage, log } = await load({
    rows: [
      { id: 7, hashedPassword: wrapped(7) },
      { id: 9, hashedPassword: raw('c') },
    ],
  });
  await migratePasswordStorage(config({}), {
    minimumPicrVersion: '1.8.0',
    tokenSecret: null,
  });
  expect(log).toHaveBeenCalledWith(
    'error',
    expect.stringContaining('Accounts 7, 9'),
    true,
  );
});
