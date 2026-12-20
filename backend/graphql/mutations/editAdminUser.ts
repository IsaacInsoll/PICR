import { contextPermissions } from '../../auth/contextPermissions.js';
import { GraphQLError } from 'graphql/error/index.js';
import { hashPassword, maxPasswordLength } from '../../auth/passwordHash.js';
import { PasswordBusyError } from '../../auth/passwordLimiter.js';
import { minAdminPasswordLength } from '@shared/auth/adminAuth.js';

import {
  GraphQLBoolean,
  GraphQLID,
  GraphQLNonNull,
  GraphQLString,
} from 'graphql';
import { userType } from '../types/userType.js';
import { folderIsUnderFolderId } from '../../helpers/folderIsUnderFolderId.js';
import type { UserFields } from '../../db/picrDb.js';
import { db, dbFolderForId, dbUserForId } from '../../db/picrDb.js';
import { and, eq, ne, sql } from 'drizzle-orm';
import { dbUser } from '../../db/models/index.js';
import { UserType } from '@shared/gql/graphql.js';
import { commentPermissionsEnum } from '../types/enums.js';
import type { PicrResolver } from '../helpers/picrResolver.js';
import type { MutationEditAdminUserArgs } from '@shared/gql/graphql.js';
import { parseNumericId } from '../helpers/parseNumericId.js';

const resolver: PicrResolver<object, MutationEditAdminUserArgs> = async (
  _,
  params,
  context,
) => {
  if (params.folderId == null) {
    throw new GraphQLError('Missing required folderId');
  }
  if (!params.name) {
    throw new GraphQLError('Missing required name');
  }

  const { user } = await contextPermissions(context, params.folderId, 'Admin');
  let adminUser: UserFields | undefined;
  const adminUserId = params.id ? parseNumericId(params.id, 'id') : undefined;

  const pass = params.password;
  const username = params.username;
  if (pass && pass.length < minAdminPasswordLength) {
    throw new GraphQLError(
      `Password must be at least ${minAdminPasswordLength} characters long`,
    );
  }
  if (pass && pass.length > maxPasswordLength) {
    throw new GraphQLError(
      `Password must be at most ${maxPasswordLength} characters long`,
    );
  }

  if (username) {
    const existingUsername = await db.query.dbUser.findFirst({
      where: and(
        eq(dbUser.username, username),
        ne(dbUser.userType, 'Link'),
        eq(dbUser.deleted, false),
      ),
    });

    if (existingUsername) {
      if (existingUsername.id !== adminUserId || !adminUserId) {
        throw new GraphQLError(`Username "${username} already exists`);
      }
    }
  }

  if (adminUserId) {
    adminUser = await dbUserForId(adminUserId);
    if (!adminUser)
      throw new GraphQLError('No user found for ID: ' + params.id);
    const userFolder = await dbFolderForId(adminUser.folderId);
    if (!userFolder)
      throw new GraphQLError('User has invalid folder: ' + adminUser.folderId);
    if (!(await folderIsUnderFolderId(userFolder, user.folderId))) {
      throw new GraphQLError(
        'You cant edit this user as they are above your level of access',
      );
    }
  } else {
    if (!pass || !username) {
      throw new GraphQLError(
        'Cannot create new user without username and password',
      );
    }
  }

  // Hash before writing, outside any transaction: Argon2id is slow by design.
  const hashedPassword = pass
    ? await hashForMutation(pass, context.signal)
    : undefined;

  if (adminUser) {
    const invalidateSessions =
      !!hashedPassword ||
      (params.enabled != null && params.enabled !== adminUser.enabled);
    // Name every column written. Never write back a previously read row: a
    // stale hashedPassword would undo a concurrent password change or rehash.
    const updated = (
      await db
        .update(dbUser)
        .set({
          folderId: params.folderId,
          name: params.name,
          username: params.username ?? null,
          ntfy: params.ntfy ?? null,
          ...(params.enabled != null ? { enabled: params.enabled } : {}),
          ...(params.ntfyEmail != null ? { ntfyEmail: params.ntfyEmail } : {}),
          ...(params.commentPermissions != null
            ? { commentPermissions: params.commentPermissions }
            : {}),
          ...(hashedPassword ? { hashedPassword } : {}),
          ...(invalidateSessions
            ? { authVersion: sql`${dbUser.authVersion} + 1` }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(dbUser.id, adminUser.id))
        .returning()
    ).at(0);
    if (!updated) throw new GraphQLError('No user found for ID: ' + params.id);
    return { ...updated, folder: dbFolderForId(updated.folderId) };
  }

  if (!hashedPassword) {
    throw new GraphQLError(
      'Cannot create new user without username and password',
    );
  }
  const newAdminUser = await db
    .insert(dbUser)
    .values({
      folderId: params.folderId,
      name: params.name,
      username: params.username ?? null,
      hashedPassword,
      enabled: params.enabled ?? true,
      ntfy: params.ntfy ?? null,
      ntfyEmail: params.ntfyEmail ?? false,
      commentPermissions: params.commentPermissions ?? 'edit',
      createdAt: new Date(),
      updatedAt: new Date(),
      userType: UserType.Admin,
    })
    .returning();

  const created = newAdminUser[0];
  return { ...created, folder: dbFolderForId(created.folderId) };
};

const hashForMutation = async (
  password: string,
  signal?: AbortSignal,
): Promise<string> => {
  try {
    return await hashPassword(password, signal);
  } catch (error) {
    if (error instanceof PasswordBusyError)
      throw new GraphQLError(
        'PICR is busy. Wait a few seconds and save again.',
        { extensions: { code: 'PASSWORD_HASH_BUSY' } },
      );
    throw error;
  }
};

export const editAdminUser = {
  type: new GraphQLNonNull(userType),
  resolve: resolver,
  args: {
    id: { type: GraphQLID },
    folderId: { type: GraphQLID },
    name: { type: GraphQLString },
    username: { type: GraphQLString },
    password: { type: GraphQLString },
    enabled: { type: GraphQLBoolean },
    commentPermissions: { type: commentPermissionsEnum },
    ntfy: { type: GraphQLString },
    ntfyEmail: { type: GraphQLBoolean },
  },
};
