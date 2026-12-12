import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  existing: {} as Record<string, unknown>,
  updates: [] as { set: Record<string, unknown>; where: unknown }[],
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
    ne: (column: { name: string }, value: unknown) => ({
      ne: [column.name, value],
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
            returning: async () => [{ ...mocks.existing, ...set }],
          };
        },
      }),
    }),
  },
  dbUserForId: async () => mocks.existing,
  dbFolderForId: async () => ({ id: 3 }),
}));
vi.mock('../../backend/auth/contextPermissions.js', () => ({
  contextPermissions: async () => ({ user: { folderId: 1 } }),
}));
vi.mock('../../backend/helpers/folderIsUnderFolderId.js', () => ({
  folderIsUnderFolderId: async () => true,
}));

const { editUser } =
  await import('../../backend/graphql/mutations/editUser.js');

const edit = () =>
  editUser.resolve(
    {},
    {
      id: '7',
      folderId: '3',
      name: 'Client gallery',
      uuid: 'client-gallery',
      enabled: true,
      commentPermissions: 'read',
    },
    {} as never,
  );

afterEach(() => {
  mocks.updates = [];
});

test('refuses to edit an admin account and writes nothing', async () => {
  mocks.existing = {
    id: 7,
    folderId: 3,
    userType: 'Admin',
    hashedPassword: 'admin-hash',
    authVersion: 4,
  };
  await expect(edit()).rejects.toThrow('No public link found');
  expect(mocks.updates).toEqual([]);
});

test('a link edit writes named link columns only, guarded by user type', async () => {
  mocks.existing = {
    id: 7,
    folderId: 3,
    userType: 'Link',
    uuid: 'client-gallery',
    publicationState: 'published',
    hashedPassword: null,
    authVersion: 0,
  };
  await edit();
  expect(mocks.updates).toHaveLength(1);
  const { set, where } = mocks.updates[0];
  for (const column of ['hashedPassword', 'authVersion', 'userType', 'id'])
    expect(set).not.toHaveProperty(column);
  // Optional fields the request omitted keep their stored values.
  for (const column of [
    'publicationState',
    'galleryPasscode',
    'expiresAt',
    'comingSoonMessage',
    'estimatedDeliveryAt',
  ])
    expect(set).not.toHaveProperty(column);
  expect(set).toMatchObject({ name: 'Client gallery', uuid: 'client-gallery' });
  expect(where).toEqual({
    and: [{ eq: ['id', 7] }, { eq: ['userType', 'Link'] }],
  });
});
