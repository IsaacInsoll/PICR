import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { initDb } from '../../backend/db/picrDb';
import {
  findRecoveryAccount,
  recoverAdmin,
} from '../../backend/auth/adminRecovery';
import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { editAdminUserMutation } from '../../shared/urql/mutations/editAdminUserMutation';
import { deleteUserMutation } from '../../shared/urql/mutations/deleteUserMutation';
import type {
  AdminAuthResult,
  AuthenticatorSetup,
} from '../../shared/auth/adminAuth';
import { authenticatorCode } from '../authenticator';
import { createTestGraphqlClient, getUserHeader } from './testGraphqlClient';
import { photoFolderId, testUrl } from './testVariables';

let pool: ReturnType<typeof initDb>;
beforeAll(() => {
  process.env['DATABASE_URL'] = 'postgres://user:pass@localhost:54313/picr';
  pool = initDb();
});
afterAll(async () => {
  await pool.end();
});

async function post(path: string, body: object, accessToken?: string) {
  return fetch(`${testUrl}admin/api/auth/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-picr-auth': '1',
      'x-picr-client': 'native',
      ...(accessToken ? { 'picr-authorization': `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function createAdmin(enabled = true, folderId = '1') {
  const owner = await createTestGraphqlClient(
    await getUserHeader(defaultCredentials),
  );
  const username = `recovery-${randomUUID()}`;
  const password = `original-${randomUUID()}`;
  const created = await owner
    .mutation(editAdminUserMutation, {
      name: 'Recovery test',
      username,
      password,
      folderId,
      enabled,
    })
    .toPromise();
  const id = created.data?.editAdminUser.id;
  if (!id)
    throw new Error(
      `Could not create recovery fixture: ${created.error?.message}`,
    );
  return {
    id,
    username,
    password,
    cleanup: async () => {
      const result = await owner
        .mutation(deleteUserMutation, { id })
        .toPromise();
      if (result.error) throw result.error;
    },
  };
}

function command(
  args: string[],
  input = '',
  environment: string[] = [],
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    // Deliberately broken MFA configuration: recovery must not read the key.
    const child = spawn('docker', [
      'exec',
      '-i',
      '-e',
      'MFA_ENCRYPTION_KEY_FILE=/missing/recovery-test-key',
      ...environment.flatMap((value) => ['-e', value]),
      'test-picr',
      'picr-admin',
      'recover',
      ...args,
    ]);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, output });
    });
    child.stdin.end(input);
  });
}

const recover = (username: string, password: string, flags: string[] = []) =>
  command(
    [
      '--password-stdin',
      '--username',
      username,
      '--confirm',
      username,
      ...flags,
    ],
    `${password}\n`,
  );

test('connection failures show an actionable cause without connection credentials', async () => {
  const result = await command(
    ['--reset-2fa', '--username', 'admin', '--confirm', 'admin'],
    '',
    ['DATABASE_URL=postgres://fixture:do-not-leak-password@127.0.0.1:1/no-db'],
  );
  expect(result.code).toBe(1);
  expect(result.output).toContain('Recovery could not be confirmed');
  expect(result.output).toContain('ECONNREFUSED');
  expect(result.output).not.toContain('do-not-leak-password');
  expect(result.output).not.toContain('postgres://');
});

test('MFA-only recovery preserves the password and revokes pending native authorizations', async () => {
  const user = await createAdmin();
  let passed = false;
  try {
    const initial: AdminAuthResult = await (await post('login', user)).json();
    if (initial.status !== 'authenticated')
      throw new Error('Expected initial login');
    const session = (
      await pool.query<{ id: string }>(
        'SELECT id FROM "AuthSessions" WHERE "userId" = $1 AND revoked = false',
        [user.id],
      )
    ).rows[0];
    await pool.query(
      'INSERT INTO "AdminSecurity" ("userId", enabled, secret) VALUES ($1, true, $2)',
      [user.id, 'inaccessible-old-key'],
    );
    const before = await findRecoveryAccount(user.username);
    await pool.query(
      'INSERT INTO "NativeAuthorizations" (hash, "sessionId", "codeChallenge", "redirectUri", "expiresAt") VALUES ($1, $2, $3, $4, NOW() + INTERVAL \'1 minute\')',
      ['b'.repeat(64), session.id, 'b'.repeat(43), 'picr://auth/callback'],
    );
    const result = await command([
      '--reset-2fa',
      '--username',
      user.username,
      '--confirm',
      user.username,
    ]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('Password preserved; 2FA reset');
    expect(result.output).not.toContain('Local administrator recovery');
    const after = await findRecoveryAccount(user.username);
    expect(after.user.hashedPassword).toBe(before.user.hashedPassword);
    expect(after.user.authVersion).toBe(before.user.authVersion + 1);
    expect(after.mfaEnabled).toBe(false);
    expect(
      (
        await pool.query(
          'SELECT * FROM "NativeAuthorizations" WHERE "sessionId" = $1',
          [session.id],
        )
      ).rows,
    ).toHaveLength(0);
    const login: AdminAuthResult = await (await post('login', user)).json();
    expect(login.status).toBe(
      after.requireAdminMfa ? 'enrollment_required' : 'authenticated',
    );
    passed = true;
  } finally {
    await user.cleanup().catch((error: unknown) => {
      if (passed) throw error;
    });
  }
});

test('a sole administrator is selected among public links, which recovery leaves unchanged', async () => {
  const user = await createAdmin();
  let otherIds: number[] = [];
  let linkId: number | undefined;
  let passed = false;
  try {
    const link = await pool.query<{ id: number }>(
      'INSERT INTO "Users" (name, enabled, "userType", "folderId", "commentPermissions", uuid, "updatedAt") VALUES ($1, true, \'Link\', 1, \'edit\', $2, NOW()) RETURNING id',
      ['Recovery public link', randomUUID()],
    );
    linkId = link.rows[0].id;
    const linkBefore = (
      await pool.query('SELECT * FROM "Users" WHERE id = $1', [linkId])
    ).rows;
    otherIds = (
      await pool.query<{ id: number }>(
        'UPDATE "Users" SET enabled = false WHERE "userType" = \'Admin\' AND enabled = true AND deleted = false AND id <> $1 RETURNING id',
        [user.id],
      )
    ).rows.map((row) => row.id);
    const account = await findRecoveryAccount();
    expect(account.user.username).toBe(user.username);
    await recoverAdmin(account, {
      password: 'single-owner-new-password',
      resetMfa: false,
      disablePolicy: false,
    });
    expect(
      (await pool.query('SELECT * FROM "Users" WHERE id = $1', [linkId])).rows,
    ).toEqual(linkBefore);
    expect(
      (
        await post('login', {
          username: user.username,
          password: 'single-owner-new-password',
        })
      ).status,
    ).toBe(200);
    passed = true;
  } finally {
    await pool.query(
      'UPDATE "Users" SET enabled = true WHERE id = ANY($1::integer[])',
      [otherIds],
    );
    if (linkId !== undefined)
      await pool.query('DELETE FROM "Users" WHERE id = $1', [linkId]);
    await user.cleanup().catch((error: unknown) => {
      if (passed) throw error;
    });
  }
});

test('disabling enforcement requires a 2FA reset and a root-scoped administrator', async () => {
  const user = await createAdmin(true, photoFolderId);
  let passed = false;
  try {
    const noReset = await recover(user.username, 'new-password', [
      '--disable-policy',
    ]);
    expect(noReset.code).toBe(1);
    expect(noReset.output).toContain('also requires --reset-2fa');
    const scoped = await recover(user.username, 'new-password', [
      '--reset-2fa',
      '--disable-policy',
    ]);
    expect(scoped.code).toBe(1);
    expect(scoped.output).toContain('root-scoped');
    expect((await post('login', user)).status).toBe(200);
    passed = true;
  } finally {
    await user.cleanup().catch((error: unknown) => {
      if (passed) throw error;
    });
  }
});

test('built recovery command validates terminal, confirmation and disabled accounts without writes', async () => {
  const user = await createAdmin();
  const disabled = await createAdmin(false);
  let passed = false;
  try {
    const before = (
      await pool.query(
        'SELECT "hashedPassword", "authVersion" FROM "Users" WHERE id = $1',
        [user.id],
      )
    ).rows;
    for (const [args, message] of [
      [[], 'needs a terminal'],
      [['--password-stdin'], 'requires --username'],
      [
        ['--password-stdin', '--username', user.username, '--confirm', 'wrong'],
        'requires --username',
      ],
      [['--reset-2fa'], 'requires --username'],
    ] satisfies [string[], string][]) {
      const result = await command(args);
      expect(result.code).toBe(1);
      expect(result.output).toContain(message);
    }
    const short = await recover(user.username, 'short');
    expect(short.code).toBe(1);
    expect(short.output).toContain('8–1024');
    const missing = await recover(`unknown-${randomUUID()}`, 'new-password');
    expect(missing.code).toBe(1);
    expect(missing.output).toContain('No enabled administrator');
    const inactive = await recover(disabled.username, 'new-password');
    expect(inactive.code).toBe(1);
    expect(inactive.output).toContain('No enabled administrator');
    await expect(findRecoveryAccount()).rejects.toThrow(
      'Multiple administrators',
    );
    expect(
      (
        await pool.query(
          'SELECT "hashedPassword", "authVersion" FROM "Users" WHERE id = $1',
          [user.id],
        )
      ).rows,
    ).toEqual(before);
    passed = true;
  } finally {
    await Promise.all([user.cleanup(), disabled.cleanup()]).catch(
      (error: unknown) => {
        if (passed) throw error;
      },
    );
  }
});

test('recovery refuses stale credentials and rolls back password and factor changes if session revocation fails', async () => {
  const user = await createAdmin();
  const suffix = randomUUID().replaceAll('-', '');
  const trigger = `recovery_failure_${suffix}`;
  let triggerInstalled = false;
  let passed = false;
  try {
    const snapshot = await findRecoveryAccount(user.username);
    await pool.query(
      'UPDATE "Users" SET "authVersion" = "authVersion" + 1 WHERE id = $1',
      [user.id],
    );
    await expect(
      recoverAdmin(snapshot, {
        password: 'new-recovery-password',
        resetMfa: false,
        disablePolicy: false,
      }),
    ).rejects.toThrow('changed during recovery');
    expect(
      (
        await pool.query('SELECT "hashedPassword" FROM "Users" WHERE id = $1', [
          user.id,
        ])
      ).rows[0].hashedPassword,
    ).toBe(snapshot.user.hashedPassword);
    const signedIn: AdminAuthResult = await (await post('login', user)).json();
    expect(signedIn.status).toBe('authenticated');
    await pool.query(
      'INSERT INTO "AdminSecurity" ("userId", enabled, secret) VALUES ($1, true, $2)',
      [user.id, 'inaccessible-old-secret'],
    );
    const fresh = await findRecoveryAccount(user.username);
    // Fail after the password and factor writes: all must roll back together.
    await pool.query(
      `CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'recovery rollback fixture'; END; $$`,
    );
    await pool.query(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON "AuthSessions" FOR EACH ROW WHEN (NEW."userId" = ${Number(user.id)}) EXECUTE FUNCTION ${trigger}()`,
    );
    triggerInstalled = true;
    const failure = await recover(user.username, 'new-recovery-password', [
      '--reset-2fa',
    ]);
    expect(failure.code).toBe(1);
    expect(failure.output).toContain('recovery rollback fixture');
    expect(failure.output).not.toContain('completed');
    expect(failure.output).not.toContain('new-recovery-password');
    expect(
      (
        await pool.query(
          'SELECT "hashedPassword", "authVersion" FROM "Users" WHERE id = $1',
          [user.id],
        )
      ).rows[0],
    ).toEqual({
      hashedPassword: fresh.user.hashedPassword,
      authVersion: fresh.user.authVersion,
    });
    expect(
      (
        await pool.query(
          'SELECT enabled FROM "AdminSecurity" WHERE "userId" = $1',
          [user.id],
        )
      ).rows[0].enabled,
    ).toBe(true);
    passed = true;
  } finally {
    if (triggerInstalled)
      await pool.query(`DROP TRIGGER ${trigger} ON "AuthSessions"`);
    await pool.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
    await user.cleanup().catch((error: unknown) => {
      if (passed) throw error;
    });
  }
});

test('password recovery invalidates sessions and native handoffs, preserves 2FA, then resets it with policy intact', async () => {
  const user = await createAdmin();
  let passed = false;
  try {
    const initial: AdminAuthResult = await (await post('login', user)).json();
    if (initial.status !== 'authenticated')
      throw new Error('Expected initial sign-in');
    const setup: AuthenticatorSetup = await (
      await post('setup', { password: user.password }, initial.accessToken)
    ).json();
    const enrollment: AdminAuthResult = await (
      await post(
        'confirm',
        { code: authenticatorCode(setup.secret, -1) },
        initial.accessToken,
      )
    ).json();
    if (enrollment.status !== 'authenticated')
      throw new Error('Expected enrollment');
    const sessionsBefore = (
      await pool.query(
        'SELECT id FROM "AuthSessions" WHERE "userId" = $1 AND revoked = false',
        [user.id],
      )
    ).rows;
    const sessionId = sessionsBefore[0]?.id;
    if (!sessionId) throw new Error('Expected session');
    // A pending native handoff must not survive recovery, even if not exchanged.
    await pool.query(
      'INSERT INTO "NativeAuthorizations" (hash, "sessionId", "codeChallenge", "redirectUri", "expiresAt") VALUES ($1, $2, $3, $4, NOW() + INTERVAL \'1 minute\')',
      ['a'.repeat(64), sessionId, 'a'.repeat(43), 'picr://auth/callback'],
    );
    const challenge: AdminAuthResult = await (await post('login', user)).json();
    if (challenge.status !== 'second_factor_required')
      throw new Error('Expected 2FA challenge');
    const newPassword = `  recovered-${randomUUID()}  `;
    const securityBefore = (
      await pool.query('SELECT * FROM "AdminSecurity" WHERE "userId" = $1', [
        user.id,
      ])
    ).rows;
    const first = await recover(user.username, newPassword);
    expect(first.code, first.output).toBe(0);
    expect(first.output).not.toContain(newPassword);
    expect((await post('login', user)).status).toBe(401);
    expect(
      (await post('refresh', { refreshToken: enrollment.refreshToken })).status,
    ).toBe(401);
    expect(
      (await post('setup', { password: newPassword }, enrollment.accessToken))
        .status,
    ).toBe(401);
    expect(
      (await post('verify', { challenge: challenge.challenge, code: '123456' }))
        .status,
    ).toBe(401);
    expect(
      (
        await pool.query('SELECT * FROM "AdminSecurity" WHERE "userId" = $1', [
          user.id,
        ])
      ).rows,
    ).toEqual(securityBefore);
    expect(
      (
        await pool.query(
          'SELECT * FROM "NativeAuthorizations" WHERE "sessionId" = $1',
          [sessionId],
        )
      ).rows,
    ).toHaveLength(0);
    const next: AdminAuthResult = await (
      await post('login', { username: user.username, password: newPassword })
    ).json();
    expect(next.status).toBe('second_factor_required');

    const policyBefore = (
      await pool.query(
        'SELECT "requireAdminMfa" FROM "ServerOptions" WHERE id = 1',
      )
    ).rows[0].requireAdminMfa;
    try {
      await pool.query(
        'UPDATE "ServerOptions" SET "requireAdminMfa" = true WHERE id = 1',
      );
      const second = await recover(user.username, newPassword, ['--reset-2fa']);
      expect(second.code, second.output).toBe(0);
      expect(
        (
          await pool.query(
            'SELECT * FROM "AdminSecurity" WHERE "userId" = $1',
            [user.id],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await pool.query(
            'SELECT "requireAdminMfa" FROM "ServerOptions" WHERE id = 1',
          )
        ).rows[0].requireAdminMfa,
      ).toBe(true);
      const reenroll: AdminAuthResult = await (
        await post('login', { username: user.username, password: newPassword })
      ).json();
      expect(reenroll.status).toBe('enrollment_required');
      const third = await recover(user.username, newPassword, [
        '--reset-2fa',
        '--disable-policy',
      ]);
      expect(third.code, third.output).toBe(0);
      const restored: AdminAuthResult = await (
        await post('login', { username: user.username, password: newPassword })
      ).json();
      expect(restored.status).toBe('authenticated');
    } finally {
      await pool.query(
        'UPDATE "ServerOptions" SET "requireAdminMfa" = $1 WHERE id = 1',
        [policyBefore],
      );
    }
    passed = true;
  } finally {
    await user.cleanup().catch((error: unknown) => {
      if (passed) throw error;
    });
  }
});
