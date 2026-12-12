import { argon2Sync, pbkdf2Sync } from 'node:crypto';
import { picrConfig } from '../config/picrConfig.js';
import {
  hashPassword,
  storedPasswordFormat,
  verifyPassword,
  wrapLegacyHash,
} from '../auth/passwordHash.js';

/**
 * Release check, run inside each built image before it is published
 * (.github/actions/publish-image). If an image cannot compute Argon2id
 * correctly, every administrator would be locked out after upgrading.
 */
const fail = (message: string): never => {
  throw new Error(`Password hashing check failed: ${message}`);
};

// RFC 9106 section 5.3 Argon2id test vector.
const rfcTag = argon2Sync('argon2id', {
  message: Buffer.alloc(32, 0x01),
  nonce: Buffer.alloc(16, 0x02),
  secret: Buffer.alloc(8, 0x03),
  associatedData: Buffer.alloc(12, 0x04),
  memory: 32,
  passes: 3,
  parallelism: 4,
  tagLength: 32,
}).toString('hex');
if (
  rfcTag !== '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659'
)
  fail(`RFC 9106 vector mismatch (${rfcTag})`);

// PICR's own code path at production cost, including legacy wrapping.
const password = 'release-check-pässwörd';
const direct = await hashPassword(password);
if (storedPasswordFormat(direct) !== 'direct') fail('unexpected hash format');
if (!(await verifyPassword(direct, password)).valid)
  fail('direct hash did not verify');
if ((await verifyPassword(direct, `${password}!`)).valid)
  fail('wrong password verified');

picrConfig.legacyPasswordSalt = 'release-check-legacy-salt';
const wrapped = await wrapLegacyHash(
  pbkdf2Sync(
    password,
    picrConfig.legacyPasswordSalt,
    1000,
    64,
    'sha512',
  ).toString('hex'),
);
if (!(await verifyPassword(wrapped, password)).valid)
  fail('wrapped legacy hash did not verify');

process.stdout.write(`Password hashing verified on ${process.arch}\n`);
process.exit(0);
