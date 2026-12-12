import { randomBytes } from 'node:crypto';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { hashPassword, verifyPassword } from '../auth/passwordHash.js';
import { PasswordBusyError } from '../auth/passwordLimiter.js';
import { defaultCredentials } from '../auth/defaultCredentials.js';
import { picrConfig } from '../config/picrConfig.js';
import { db } from '../db/picrDb.js';
import { dbUser } from '../db/models/index.js';
import { log } from '../logger.js';

// On first boot (no users yet) create the initial admin account. Returns
// whether it did. We never force a change or alter an existing login.
export const envPassword = async (): Promise<boolean> => {
  const totalUsers = await db.$count(dbUser);
  if (totalUsers > 0) return false;
  await createInitialAdmin();
  return true;
};

const generatePassword = () => randomBytes(18).toString('base64url');

const createInitialAdmin = async () => {
  const username = picrConfig.adminUsername ?? defaultCredentials.username;
  const fromEnv = picrConfig.adminPassword;
  const password = fromEnv ?? generatePassword();

  await db.insert(dbUser).values({
    name: 'PICR Admin',
    username,
    hashedPassword: await hashPassword(password),
    enabled: true,
    folderId: 1,
    commentPermissions: 'edit',
    createdAt: new Date(),
    updatedAt: new Date(),
    userType: 'Admin',
  });

  if (fromEnv) {
    log(
      'info',
      `🔐 No users found, so admin user "${username}" was created using ADMIN_PASSWORD from the environment.`,
      true,
    );
  } else {
    log(
      'warn',
      `\n🔐 No users found, so admin user "${username}" was created with a generated password:\n\n    ${password}\n\nLog in and change it now, or set ADMIN_PASSWORD in your environment to choose your own.\n`,
      true,
    );
  }
};

// Loudly warn if any enabled account still uses the legacy default password.
// Hashes are individually salted, so each eligible account is verified in turn
// through the shared limiter. Run after the server is listening so the cost
// (one verification per account) never delays readiness.
export const warnIfDefaultPassword = async () => {
  const candidates = await db
    .select({
      username: dbUser.username,
      hashedPassword: dbUser.hashedPassword,
    })
    .from(dbUser)
    .where(
      and(
        eq(dbUser.enabled, true),
        eq(dbUser.deleted, false),
        isNotNull(dbUser.hashedPassword),
        ne(dbUser.hashedPassword, ''),
      ),
    );
  const insecure: typeof candidates = [];
  try {
    for (const candidate of candidates)
      if (
        (
          await verifyPassword(
            candidate.hashedPassword,
            defaultCredentials.password,
          )
        ).valid
      )
        insecure.push(candidate);
  } catch (error) {
    if (!(error instanceof PasswordBusyError)) throw error;
    log(
      'warn',
      'Skipped the default-password check because password hashing was busy; it runs again at the next start.',
    );
    return;
  }

  if (insecure.length === 0) return;

  const names = insecure
    .map((u) => u.username)
    .filter(Boolean)
    .join(', ');
  log(
    'warn',
    `\n⚠️  SECURITY: ${insecure.length} user account(s) still use the default PICR password${names ? ` (${names})` : ''}.\n    Anyone who can reach this server can sign in with it — log in and change the password now.\n`,
    true,
  );
};
