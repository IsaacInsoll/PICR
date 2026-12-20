import { and, eq, sql } from 'drizzle-orm';
import { minAdminPasswordLength } from '@shared/auth/adminAuth.js';
import { db, type UserFields } from '../db/picrDb.js';
import {
  dbAdminSecurity,
  dbServerOptions,
  dbUser,
} from '../db/models/index.js';
import { revokeAdminSessions } from './adminSessions.js';
import { hashPassword, maxPasswordLength } from './passwordHash.js';
import { log } from '../logger.js';

export class AdminRecoveryError extends Error {}

export interface RecoveryChanges {
  password?: string;
  resetMfa: boolean;
  disablePolicy: boolean;
}

export interface RecoveryAccount {
  user: Pick<
    UserFields,
    'id' | 'name' | 'username' | 'folderId' | 'authVersion' | 'hashedPassword'
  >;
  mfaEnabled: boolean;
  requireAdminMfa: boolean;
}

export function validateRecoveryPassword(password: string): void {
  if (
    password.length < minAdminPasswordLength ||
    password.length > maxPasswordLength
  )
    throw new AdminRecoveryError(
      `The new password must contain ${minAdminPasswordLength}–${maxPasswordLength} characters.`,
    );
}

export async function findRecoveryAccount(
  username?: string,
): Promise<RecoveryAccount> {
  const users = await db.query.dbUser.findMany({
    where: and(
      eq(dbUser.userType, 'Admin'),
      eq(dbUser.deleted, false),
      eq(dbUser.enabled, true),
      username === undefined ? undefined : eq(dbUser.username, username),
    ),
  });
  if (users.length === 0)
    throw new AdminRecoveryError('No enabled administrator found.');
  if (users.length !== 1)
    throw new AdminRecoveryError(
      username === undefined
        ? `Multiple administrators found: ${users.map((user) => user.username).join(', ')}. Run again with --username <exact-username>.`
        : 'Multiple administrators have that username. Resolve the duplicate usernames before recovering this account.',
    );
  const user = users[0];
  if (!user.username)
    throw new AdminRecoveryError('This administrator has no login username.');
  const security = await db.query.dbAdminSecurity.findFirst({
    where: eq(dbAdminSecurity.userId, user.id),
  });
  const options = await db.query.dbServerOptions.findFirst({
    where: eq(dbServerOptions.id, 1),
  });
  if (!options)
    throw new AdminRecoveryError('Let PICR finish starting before recovery.');
  return {
    user,
    mfaEnabled: security?.enabled ?? false,
    requireAdminMfa: options.requireAdminMfa,
  };
}

export async function recoverAdmin(
  account: RecoveryAccount,
  { password, resetMfa, disablePolicy }: RecoveryChanges,
): Promise<void> {
  if (password === undefined && !resetMfa)
    throw new AdminRecoveryError('No recovery changes selected.');
  if (password !== undefined) validateRecoveryPassword(password);
  if (disablePolicy && (!resetMfa || account.user.folderId !== 1))
    throw new AdminRecoveryError(
      '--disable-policy requires resetting 2FA on a root-scoped administrator.',
    );
  // Password work must never hold an account lock or transaction open.
  const hashedPassword =
    password === undefined ? undefined : await hashPassword(password);
  await db.transaction(async (tx) => {
    const user = (
      await tx
        .select()
        .from(dbUser)
        .where(eq(dbUser.id, account.user.id))
        .for('update')
    ).at(0);
    const security = await tx.query.dbAdminSecurity.findFirst({
      where: eq(dbAdminSecurity.userId, account.user.id),
    });
    const options = (
      await tx
        .select()
        .from(dbServerOptions)
        .where(eq(dbServerOptions.id, 1))
        .for('update')
    ).at(0);
    if (
      user?.userType !== 'Admin' ||
      !user.enabled ||
      user.deleted ||
      user.username !== account.user.username ||
      user.folderId !== account.user.folderId ||
      user.authVersion !== account.user.authVersion ||
      user.hashedPassword !== account.user.hashedPassword ||
      (security?.enabled ?? false) !== account.mfaEnabled ||
      options?.requireAdminMfa !== account.requireAdminMfa
    )
      throw new AdminRecoveryError(
        'The account or security policy changed during recovery. No changes were made; run the command again.',
      );
    await tx
      .update(dbUser)
      .set({
        ...(hashedPassword === undefined ? {} : { hashedPassword }),
        authVersion: sql`${dbUser.authVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(dbUser.id, user.id));
    if (resetMfa)
      await tx
        .delete(dbAdminSecurity)
        .where(eq(dbAdminSecurity.userId, user.id));
    if (disablePolicy)
      await tx
        .update(dbServerOptions)
        .set({ requireAdminMfa: false })
        .where(eq(dbServerOptions.id, 1));
    await revokeAdminSessions(tx, user.id);
  });
  log(
    'warn',
    `Local administrator recovery completed for administrator ID ${account.user.id}; password ${password === undefined ? 'preserved' : 'reset'}; sessions revoked; 2FA ${resetMfa ? 'reset' : 'preserved'}; server-wide enforcement ${disablePolicy ? 'explicitly disabled' : 'unchanged'}.`,
  );
}
