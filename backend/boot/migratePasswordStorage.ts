import { and, eq } from 'drizzle-orm';
import { lt, valid } from 'semver';
import type { IPicrConfiguration } from '../config/IPicrConfiguration.js';
import {
  db,
  setServerOptions,
  type ServerOptionsFields,
} from '../db/picrDb.js';
import { dbUser } from '../db/models/index.js';
import { log } from '../logger.js';
import { storedPasswordFormat, wrapLegacyHash } from '../auth/passwordHash.js';

/**
 * The first release that writes Argon2id password hashes. Older releases
 * cannot verify them, so a database that may hold them carries this as its
 * `minimumPicrVersion` floor, which every release since 1.1.0 enforces.
 */
export const PASSWORD_FORMAT_VERSION = '1.8.0';

export type FloorDecision =
  | { action: 'raise' }
  | { action: 'keep' }
  | { action: 'skip_lower'; version: string }
  | { action: 'skip_invalid'; version: string | undefined };

/**
 * Release images report at least {@link PASSWORD_FORMAT_VERSION}. Development,
 * CI and `commit-*` builds report the previous release until `npm run release`
 * bumps package.json, and a floor above the running version would stop them
 * booting, so they skip it. That leaves a downgrade hazard on testing builds
 * only; see docs/development/release.md.
 */
export const passwordFormatFloorDecision = (
  currentVersion: string | undefined,
  existingFloor: string | null | undefined,
): FloorDecision => {
  if (!currentVersion || !valid(currentVersion))
    return { action: 'skip_invalid', version: currentVersion };
  if (lt(currentVersion, PASSWORD_FORMAT_VERSION))
    return { action: 'skip_lower', version: currentVersion };
  if (
    existingFloor &&
    valid(existingFloor) &&
    !lt(existingFloor, PASSWORD_FORMAT_VERSION)
  )
    return { action: 'keep' };
  return { action: 'raise' };
};

const raisePasswordFormatFloor = async (
  currentVersion: string | undefined,
  existingFloor: string | null | undefined,
) => {
  const decision = passwordFormatFloorDecision(currentVersion, existingFloor);
  switch (decision.action) {
    case 'raise':
      await setServerOptions({ minimumPicrVersion: PASSWORD_FORMAT_VERSION });
      log(
        'info',
        `🔐 Database now requires PICR ${PASSWORD_FORMAT_VERSION} or newer (new password hash format). Downgrading below it requires restoring a backup taken before this upgrade.`,
        true,
      );
      return;
    case 'keep':
      return;
    case 'skip_lower':
      log(
        'info',
        `🔐 Minimum PICR version not raised: this build reports ${decision.version}, below ${PASSWORD_FORMAT_VERSION}. Expected for development and commit builds only.`,
        true,
      );
      return;
    case 'skip_invalid':
      log(
        'warn',
        `⚠️ Minimum PICR version not raised: this build's version (${String(decision.version)}) is not valid semver. Older PICR releases will not be prevented from starting against this database.`,
        true,
      );
  }
};

const loadLegacyPasswordSalt = async (
  config: IPicrConfiguration,
  storedSalt: string | null | undefined,
  legacyUserIds: number[],
) => {
  const fromEnv = config.tokenSecretEnv;
  if (storedSalt) {
    config.legacyPasswordSalt = storedSalt;
  } else if (fromEnv && legacyUserIds.length > 0) {
    // Installs before 0.7.11 salted passwords with TOKEN_SECRET and never
    // stored it. Keep it so those passwords stay verifiable.
    await setServerOptions({ tokenSecret: fromEnv });
    config.legacyPasswordSalt = fromEnv;
    log(
      'info',
      'ℹ️ Saved TOKEN_SECRET to the database for existing passwords. You can remove TOKEN_SECRET from your environment.',
      true,
    );
    return;
  }
  if (fromEnv)
    log(
      'warn',
      '⚠️ TOKEN_SECRET is set but no longer used: PICR now generates its signing key at startup. Remove TOKEN_SECRET from your environment.',
      true,
    );
  if (legacyUserIds.length > 0 && !config.legacyPasswordSalt)
    log(
      'error',
      `🔐 Accounts ${legacyUserIds.join(', ')} have legacy password hashes but no legacy salt is stored, so they cannot sign in. Another administrator can set a new password for them.`,
      true,
    );
};

/**
 * Convert every raw legacy hash (any user type, including disabled and
 * deleted accounts) into a wrapped Argon2id hash. Hashing runs outside any
 * transaction; the writes commit together, each only if the row still holds
 * the value that was wrapped. Idempotent: wrapped and direct hashes are left
 * alone.
 */
const wrapLegacyPasswordHashes = async (
  rows: { id: number; hashedPassword: string }[],
) => {
  const legacy = rows.filter(
    (row) => storedPasswordFormat(row.hashedPassword) === 'raw_legacy',
  );
  if (legacy.length === 0) return;
  const wrapped: { id: number; from: string; to: string }[] = [];
  for (const row of legacy)
    wrapped.push({
      id: row.id,
      from: row.hashedPassword,
      to: await wrapLegacyHash(row.hashedPassword),
    });
  await db.transaction(async (tx) => {
    for (const row of wrapped)
      await tx
        .update(dbUser)
        .set({ hashedPassword: row.to })
        .where(and(eq(dbUser.id, row.id), eq(dbUser.hashedPassword, row.from)));
  });
  log(
    'info',
    `🔐 Upgraded storage for ${wrapped.length} legacy password hash(es). Passwords are unchanged.`,
    true,
  );
};

/** Boot step, before the server listens and before any hash is written. */
export const migratePasswordStorage = async (
  config: IPicrConfiguration,
  opts: Pick<ServerOptionsFields, 'minimumPicrVersion' | 'tokenSecret'>,
) => {
  await raisePasswordFormatFloor(config.version, opts.minimumPicrVersion);
  const rows = (
    await db
      .select({ id: dbUser.id, hashedPassword: dbUser.hashedPassword })
      .from(dbUser)
  ).flatMap(({ id, hashedPassword }) =>
    hashedPassword ? [{ id, hashedPassword }] : [],
  );
  const legacyUserIds = rows
    .filter(({ hashedPassword }) => {
      const format = storedPasswordFormat(hashedPassword);
      return format === 'raw_legacy' || format === 'wrapped';
    })
    .map(({ id }) => id);
  await loadLegacyPasswordSalt(config, opts.tokenSecret, legacyUserIds);
  await wrapLegacyPasswordHashes(rows);
};
