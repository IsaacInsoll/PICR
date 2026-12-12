import { argon2, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { maxAdminPasswordLength } from '@shared/auth/adminAuth.js';
import { picrConfig } from '../config/picrConfig.js';
import { logger } from '../logger.js';
import { runPasswordTask } from './passwordLimiter.js';

/**
 * Admin password storage.
 *
 * Three stored formats are recognised, each with exactly one cost profile, so a
 * stored string can never ask for arbitrary memory or CPU:
 *
 * - direct:  `$argon2id$v=19$m=65536,t=3,p=1$<salt>$<tag>`, Argon2id of the password.
 * - wrapped: `$picr-pbkdf2-argon2id$v=19$m=65536,t=3,p=1$<salt>$<tag>`, Argon2id of
 *   the legacy PBKDF2 hex digest. Boot converts every raw legacy hash to this
 *   form; a successful password check replaces it with a direct hash.
 * - raw legacy: 128 lowercase hex characters, PBKDF2-HMAC-SHA512 with 1,000
 *   iterations salted with the install-wide legacy salt. Only exists until the
 *   boot migration wraps it.
 *
 * Salts and tags use unpadded standard base64, as in the PHC string format.
 * Passwords are hashed exactly as received (UTF-8), never trimmed, normalized
 * or truncated: the wrapped verifier depends on matching the legacy encoding.
 */
export const maxPasswordLength = maxAdminPasswordLength;

const memoryKiB = 65_536;
const passes = 3;
const parallelism = 1;
const saltBytes = 16;
const tagBytes = 32;
const costProfile = `v=19$m=${memoryKiB},t=${passes},p=${parallelism}`;
const directPrefix = `$argon2id$${costProfile}$`;
const wrappedPrefix = `$picr-pbkdf2-argon2id$${costProfile}$`;
const encodedSalt = `[A-Za-z0-9+/]{22}`; // 16 bytes
const encodedTag = `[A-Za-z0-9+/]{43}`; // 32 bytes
const escape = (value: string) => value.replace(/[$]/g, '\\$');
const directPattern = new RegExp(
  `^${escape(directPrefix)}(${encodedSalt})\\$(${encodedTag})$`,
);
const wrappedPattern = new RegExp(
  `^${escape(wrappedPrefix)}(${encodedSalt})\\$(${encodedTag})$`,
);
const rawLegacyPattern = /^[0-9a-f]{128}$/;

export type StoredPasswordFormat =
  'direct' | 'wrapped' | 'raw_legacy' | 'none' | 'unknown';

export const storedPasswordFormat = (
  stored: string | null | undefined,
): StoredPasswordFormat => {
  if (!stored) return 'none';
  if (directPattern.test(stored)) return 'direct';
  if (wrappedPattern.test(stored)) return 'wrapped';
  if (rawLegacyPattern.test(stored)) return 'raw_legacy';
  return 'unknown';
};

export class PasswordTooLongError extends Error {
  constructor() {
    super(`Passwords must be at most ${maxPasswordLength} characters`);
  }
}

const assertPasswordLength = (password: string) => {
  if (password.length > maxPasswordLength) throw new PasswordTooLongError();
};

const toBase64 = (value: Buffer) => value.toString('base64').replace(/=+$/, '');

const derive = (message: string, nonce: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message,
        nonce,
        parallelism,
        tagLength: tagBytes,
        memory: memoryKiB,
        passes,
      },
      (error, derivedKey) => (error ? reject(error) : resolve(derivedKey)),
    );
  });

const legacyDigest = (password: string, salt: string): Promise<string> =>
  new Promise((resolve, reject) => {
    pbkdf2(password, salt, 1000, 64, 'sha512', (error, key) =>
      error ? reject(error) : resolve(key.toString('hex')),
    );
  });

const encode = async (prefix: string, message: string): Promise<string> => {
  const salt = randomBytes(saltBytes);
  const tag = await derive(message, salt);
  return `${prefix}${toBase64(salt)}$${toBase64(tag)}`;
};

// Unknown usernames are checked against this so their timing matches a real
// account. Random salt and tag: it never matches anything.
const dummySalt = randomBytes(saltBytes);
const dummyTag = randomBytes(tagBytes);

type VerificationPlan =
  | { kind: 'direct'; salt: Buffer; tag: Buffer }
  | { kind: 'wrapped'; salt: Buffer; tag: Buffer; legacySalt: string }
  | { kind: 'raw_legacy'; digest: Buffer; legacySalt: string }
  | { kind: 'dummy' };

const decodePair = (
  match: RegExpExecArray | null,
): { salt: Buffer; tag: Buffer } | undefined => {
  if (!match?.[1] || !match[2]) return undefined;
  const salt = Buffer.from(match[1], 'base64');
  const tag = Buffer.from(match[2], 'base64');
  return salt.length === saltBytes && tag.length === tagBytes
    ? { salt, tag }
    : undefined;
};

const planFor = (
  stored: string | null | undefined,
  legacySalt: string | undefined,
): VerificationPlan => {
  const format = storedPasswordFormat(stored);
  if (!stored || format === 'none') return { kind: 'dummy' };
  if (format === 'unknown') {
    logger.warn('Stored password hash has an unsupported format');
    return { kind: 'dummy' };
  }
  if (format === 'direct') {
    const pair = decodePair(directPattern.exec(stored));
    if (pair) return { kind: 'direct', ...pair };
    logger.warn('Stored password hash has invalid salt or tag lengths');
    return { kind: 'dummy' };
  }
  if (!legacySalt) {
    logger.error(
      'Legacy password hash cannot be verified: no legacy salt is stored',
    );
    return { kind: 'dummy' };
  }
  if (format === 'raw_legacy')
    return {
      kind: 'raw_legacy',
      digest: Buffer.from(stored, 'hex'),
      legacySalt,
    };
  const pair = decodePair(wrappedPattern.exec(stored));
  if (pair) return { kind: 'wrapped', ...pair, legacySalt };
  logger.warn('Stored password hash has invalid salt or tag lengths');
  return { kind: 'dummy' };
};

const tagMatches = async (message: string, salt: Buffer, tag: Buffer) =>
  timingSafeEqual(await derive(message, salt), tag);

/** Hash a new password. Runs through the shared limiter. */
export async function hashPassword(
  password: string,
  signal?: AbortSignal,
): Promise<string> {
  assertPasswordLength(password);
  return runPasswordTask(() => encode(directPrefix, password), signal);
}

/** Wrap a raw legacy digest. Used only by the boot migration. */
export async function wrapLegacyHash(legacyHex: string): Promise<string> {
  if (!rawLegacyPattern.test(legacyHex))
    throw new Error('Not a raw legacy password hash');
  return runPasswordTask(() => encode(wrappedPrefix, legacyHex));
}

export interface PasswordCheck {
  valid: boolean;
  /** The stored value should be replaced with a direct hash. */
  needsRehash: boolean;
}

/**
 * Check `password` against a stored value. Missing, malformed and unverifiable
 * records run the same Argon2id work against a dummy record and fail, so an
 * unknown or disabled account cannot be told apart by timing.
 */
export async function verifyPassword(
  stored: string | null | undefined,
  password: string,
  signal?: AbortSignal,
): Promise<PasswordCheck> {
  assertPasswordLength(password);
  const plan = planFor(stored, picrConfig.legacyPasswordSalt);
  const valid = await runPasswordTask(async () => {
    switch (plan.kind) {
      case 'dummy':
        await tagMatches(password, dummySalt, dummyTag);
        return false;
      case 'direct':
        return tagMatches(password, plan.salt, plan.tag);
      case 'wrapped':
        return tagMatches(
          await legacyDigest(password, plan.legacySalt),
          plan.salt,
          plan.tag,
        );
      case 'raw_legacy': {
        // Still pay the Argon2id cost so timing matches the other formats.
        await tagMatches(password, dummySalt, dummyTag);
        const digest = await legacyDigest(password, plan.legacySalt);
        return timingSafeEqual(Buffer.from(digest, 'hex'), plan.digest);
      }
    }
  }, signal);
  return { valid, needsRehash: valid && plan.kind !== 'direct' };
}
