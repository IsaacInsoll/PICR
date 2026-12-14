import { execFile } from 'node:child_process';
import { createHmac, pbkdf2Sync, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { initDb } from '../../backend/db/picrDb';
import {
  PASSWORD_FORMAT_VERSION,
  passwordFormatFloorDecision,
} from '../../backend/boot/migratePasswordStorage';
import rootPackage from '../../package.json';
import { editAdminUserMutation } from '../../shared/urql/mutations/editAdminUserMutation';
import { deleteUserMutation } from '../../shared/urql/mutations/deleteUserMutation';
import { editUserMutation } from '../../shared/urql/mutations/editUserMutation';
import { CommentPermissions } from '../../shared/gql/graphql';
import type {
  AdminAuthResult,
  AuthenticatorSetup,
} from '../../shared/auth/adminAuth';
import { authenticatorCode as totp } from '../authenticator';
import { requestAdminLogin } from '../adminAuth';
import { createTestGraphqlClient, getUserHeader } from './testGraphqlClient';
import { testUrl } from './testVariables';

// Restarts the backend container. Every test here signs in again afterwards:
// access tokens are signed with a per-process key, so a restart invalidates
// them by design. Other files are unaffected because files run sequentially.

const run = promisify(execFile);
const legacySalt = `legacy-salt-${'x'.repeat(116)}`;
const legacyHash = (password: string) =>
  pbkdf2Sync(password, legacySalt, 1000, 64, 'sha512').toString('hex');
const wrappedPrefix = '$picr-pbkdf2-argon2id$v=19$m=65536,t=3,p=1$';
const directPrefix = '$argon2id$v=19$m=65536,t=3,p=1$';

let pool: ReturnType<typeof initDb>;
beforeAll(() => {
  process.env['DATABASE_URL'] = 'postgres://user:pass@localhost:54313/picr';
  pool = initDb();
});
afterAll(async () => {
  await pool.end();
});

/** Restart the backend and wait until it accepts a login. */
async function restartServer(): Promise<string> {
  const since = new Date().toISOString();
  await run('docker', ['restart', 'test-picr']);
  await expect
    .poll(
      async () => (await requestAdminLogin(testUrl, defaultCredentials)).status,
      { timeout: 60_000, interval: 500 },
    )
    .toBe(200);
  return since;
}

const serverLogs = async (since: string) => {
  const { stdout, stderr } = await run('docker', [
    'logs',
    '--since',
    since,
    'test-picr',
  ]);
  return stdout + stderr;
};

const storedHash = async (id: string) =>
  (
    await pool.query<{ hashedPassword: string | null }>(
      'SELECT "hashedPassword" FROM "Users" WHERE id = $1',
      [id],
    )
  ).rows[0]?.hashedPassword;

const ownerClient = async () =>
  createTestGraphqlClient(await getUserHeader(defaultCredentials));

async function createAdmin(
  password: string,
  props: { enabled?: boolean } = {},
): Promise<{ id: string; username: string; password: string }> {
  const owner = await ownerClient();
  const username = `pw-${randomUUID()}`;
  const created = await owner
    .mutation(editAdminUserMutation, {
      name: 'Password storage test',
      username,
      password,
      folderId: '1',
      enabled: props.enabled ?? true,
    })
    .toPromise();
  const id = created.data?.editAdminUser.id;
  if (!id) throw new Error(`Could not create admin: ${created.error?.message}`);
  return { id, username, password };
}

async function post(
  path: string,
  body: object = {},
  authorization?: string,
): Promise<Response> {
  return fetch(`${testUrl}admin/api/auth/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-picr-auth': '1',
      'x-picr-client': 'native',
      ...(authorization ? { 'picr-authorization': authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

const login = async (username: string, password: string) =>
  post('login', { username, password });

test('legacy hashes are wrapped at boot and upgraded after the password step, without a reset', async () => {
  const active = await createAdmin('active-legacy-password');
  const disabled = await createAdmin('disabled-legacy-password', {
    enabled: false,
  });
  const deleted = await createAdmin('deleted-legacy-password');
  const mfa = await createAdmin('mfa-legacy-password');
  const enrolling = await createAdmin('enrolling-legacy-password');
  const legacyDefault = await createAdmin(defaultCredentials.password);
  const directDefault = await createAdmin(defaultCredentials.password);
  const changed = await createAdmin('not-the-default-password');
  const owner = await ownerClient();
  await owner.mutation(deleteUserMutation, { id: deleted.id }).toPromise();

  // Emulate a pre-1.8 database: an install-wide salt and raw PBKDF2 digests.
  await pool.query('UPDATE "ServerOptions" SET "tokenSecret" = $1', [
    legacySalt,
  ]);
  for (const user of [active, disabled, deleted, mfa, enrolling, legacyDefault])
    await pool.query('UPDATE "Users" SET "hashedPassword" = $1 WHERE id = $2', [
      legacyHash(user.password),
      user.id,
    ]);
  await pool.query(
    'INSERT INTO "AdminSecurity" ("userId", enabled, secret) VALUES ($1, true, $2)',
    [mfa.id, 'not-decrypted-by-the-password-step'],
  );
  const directBefore = await storedHash(directDefault.id);

  const since = await restartServer();

  for (const user of [active, disabled, deleted, mfa, enrolling, legacyDefault])
    expect(await storedHash(user.id)).toMatch(
      new RegExp(`^${wrappedPrefix.replace(/[$]/g, '\\$')}`),
    );
  expect(await storedHash(directDefault.id)).toBe(directBefore);
  // Before a release bump, test images report the previous version and skip
  // the floor; release builds raise it.
  const expectedFloor =
    passwordFormatFloorDecision(rootPackage.version, null).action === 'raise'
      ? PASSWORD_FORMAT_VERSION
      : null;
  expect(
    (
      await pool.query<{ minimumPicrVersion: string | null }>(
        'SELECT "minimumPicrVersion" FROM "ServerOptions"',
      )
    ).rows[0]?.minimumPicrVersion,
  ).toBe(expectedFloor);

  // The default-password warning sees every format, and only real matches.
  await expect
    .poll(() => serverLogs(since), { timeout: 30_000, interval: 500 })
    .toContain('still use the default PICR password');
  const logs = await serverLogs(since);
  expect(logs).toContain(legacyDefault.username);
  expect(logs).toContain(directDefault.username);
  expect(logs).not.toContain(changed.username);
  expect(logs).not.toContain(legacySalt);

  expect((await login(active.username, 'wrong-password')).status).toBe(401);
  const signedIn = await login(active.username, active.password);
  expect(signedIn.status).toBe(200);
  expect(((await signedIn.json()) as AdminAuthResult).status).toBe(
    'authenticated',
  );
  await expect
    .poll(() => storedHash(active.id), { timeout: 10_000, interval: 200 })
    .toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
  expect((await login(active.username, active.password)).status).toBe(200);

  // MFA: the password step alone upgrades storage and grants no session.
  const challenged = await login(mfa.username, mfa.password);
  expect(challenged.status).toBe(200);
  const challenge: AdminAuthResult = await challenged.json();
  expect(challenge.status).toBe('second_factor_required');
  expect(challenge).not.toHaveProperty('accessToken');
  await expect
    .poll(() => storedHash(mfa.id), { timeout: 10_000, interval: 200 })
    .toMatch(/^\$argon2id\$/);

  // Mandatory enrollment: the same, while the policy is briefly enabled.
  await pool.query('UPDATE "ServerOptions" SET "requireAdminMfa" = true');
  try {
    const enrollment = await login(enrolling.username, enrolling.password);
    expect(enrollment.status).toBe(200);
    const result: AdminAuthResult = await enrollment.json();
    expect(result.status).toBe('enrollment_required');
    expect(result).not.toHaveProperty('accessToken');
  } finally {
    await pool.query('UPDATE "ServerOptions" SET "requireAdminMfa" = false');
  }
  await expect
    .poll(() => storedHash(enrolling.id), { timeout: 10_000, interval: 200 })
    .toMatch(/^\$argon2id\$/);

  expect((await login(disabled.username, disabled.password)).status).toBe(401);

  // A second boot is a no-op.
  const before = await Promise.all(
    [active, disabled, deleted, mfa, enrolling, legacyDefault].map(({ id }) =>
      storedHash(id),
    ),
  );
  expect(before[1]?.startsWith(wrappedPrefix)).toBe(true);
  await restartServer();
  expect(
    await Promise.all(
      [active, disabled, deleted, mfa, enrolling, legacyDefault].map(({ id }) =>
        storedHash(id),
      ),
    ),
  ).toEqual(before);

  const cleanup = await ownerClient();
  for (const user of [
    active,
    disabled,
    mfa,
    enrolling,
    legacyDefault,
    directDefault,
    changed,
  ])
    await cleanup.mutation(deleteUserMutation, { id: user.id }).toPromise();
});

const security = (accessToken: string) =>
  post('security', {}, `Bearer ${accessToken}`);

const claimsOf = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));

function signWith(key: string, claims: object): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
}

test('a restart invalidates access tokens while refresh sessions survive, with and without MFA', async () => {
  type Session = { accessToken: string; refreshToken: string };
  const plain: Session = await (
    await requestAdminLogin(testUrl, defaultCredentials)
  ).json();
  const revoked: Session = await (
    await requestAdminLogin(testUrl, defaultCredentials)
  ).json();
  const expired: Session = await (
    await requestAdminLogin(testUrl, defaultCredentials)
  ).json();
  expect(
    (await post('logout', { refreshToken: revoked.refreshToken })).ok,
  ).toBe(true);
  await pool.query(
    'UPDATE "AuthSessions" SET "expiresAt" = now() - interval \'1 minute\' WHERE id = $1',
    [claimsOf(expired.accessToken).sessionId],
  );

  const mfaUser = await createAdmin('mfa-restart-password');
  const first: Session = await (
    await login(mfaUser.username, mfaUser.password)
  ).json();
  const setup: AuthenticatorSetup = await (
    await post(
      'setup',
      { password: mfaUser.password },
      `Bearer ${first.accessToken}`,
    )
  ).json();
  const confirmed = await post(
    'confirm',
    { code: totp(setup.secret) },
    `Bearer ${first.accessToken}`,
  );
  expect(confirmed.status).toBe(200);
  const mfa: Session = await confirmed.json();

  // An access token signed with the old database-stored key is useless,
  // even with valid session claims.
  const stored = (
    await pool.query<{ tokenSecret: string | null }>(
      'SELECT "tokenSecret" FROM "ServerOptions"',
    )
  ).rows[0]?.tokenSecret;
  const oldKey = stored ?? 'x'.repeat(128);
  const now = Math.floor(Date.now() / 1000);
  const forged = signWith(oldKey, {
    ...claimsOf(plain.accessToken),
    iat: now,
    exp: now + 600,
  });
  expect((await security(forged)).status).toBe(401);
  expect((await security(plain.accessToken)).status).toBe(200);
  expect((await security(mfa.accessToken)).status).toBe(200);

  await restartServer();

  for (const session of [plain, mfa]) {
    const stale = await security(session.accessToken);
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ error: 'session_expired' });
    const refreshed = await post('refresh', {
      refreshToken: session.refreshToken,
    });
    expect(refreshed.status).toBe(200);
    const next: Session = await refreshed.json();
    expect((await security(next.accessToken)).status).toBe(200);
  }
  for (const session of [revoked, expired]) {
    const rejected = await post('refresh', {
      refreshToken: session.refreshToken,
    });
    expect(rejected.status).toBe(401);
  }

  const owner = await ownerClient();
  await owner.mutation(deleteUserMutation, { id: mfaUser.id }).toPromise();
});

test('the public-link editor cannot modify an admin account', async () => {
  const target = await createAdmin('link-editor-target-password');
  const before = (
    await pool.query<{
      hashedPassword: string;
      authVersion: number;
      username: string;
      uuid: string | null;
    }>(
      'SELECT "hashedPassword", "authVersion", username, uuid FROM "Users" WHERE id = $1',
      [target.id],
    )
  ).rows[0];
  const owner = await ownerClient();
  const attempt = await owner
    .mutation(editUserMutation, {
      id: target.id,
      folderId: '1',
      name: 'Not a link',
      commentPermissions: CommentPermissions.Read,
      enabled: true,
      uuid: `not-a-link-${randomUUID()}`,
    })
    .toPromise();
  expect(attempt.error?.message).toContain('No public link found');
  expect(
    (
      await pool.query(
        'SELECT "hashedPassword", "authVersion", username, uuid FROM "Users" WHERE id = $1',
        [target.id],
      )
    ).rows[0],
  ).toEqual(before);
  expect((await login(target.username, target.password)).status).toBe(200);
  await owner.mutation(deleteUserMutation, { id: target.id }).toPromise();
});
