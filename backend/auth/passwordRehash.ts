import { and, eq } from 'drizzle-orm';
import { db } from '../db/picrDb.js';
import { dbUser } from '../db/models/index.js';
import { logger } from '../logger.js';
import { hashPassword } from './passwordHash.js';
import { PasswordBusyError } from './passwordLimiter.js';

async function rehash(
  userId: number,
  previousHash: string,
  password: string,
): Promise<void> {
  const next = await hashPassword(password);
  // Compare-and-set: a concurrent password change always wins, so a rehash can
  // never restore a password that was replaced or revoked meanwhile.
  const updated = await db
    .update(dbUser)
    .set({ hashedPassword: next })
    .where(and(eq(dbUser.id, userId), eq(dbUser.hashedPassword, previousHash)))
    .returning({ id: dbUser.id });
  if (updated.length > 0)
    logger.info('Admin password hash upgraded', { userId });
}

/**
 * Replace a legacy-format hash once the password has been verified. Runs after
 * the current request's response, through the shared limiter. The password is
 * held only by this pending job. A skipped or failed rehash is retried at the
 * next successful password check.
 */
export function scheduleRehash(
  userId: number,
  previousHash: string | null,
  password: string,
): void {
  if (!previousHash) return;
  setImmediate(() => {
    rehash(userId, previousHash, password).catch((error: unknown) => {
      if (error instanceof PasswordBusyError)
        logger.info('Admin password hash upgrade deferred: hashing is busy', {
          userId,
        });
      else
        logger.error('Admin password hash upgrade failed', {
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
    });
  });
}
