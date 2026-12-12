import { argon2Sync, pbkdf2Sync } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../backend/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  log: vi.fn(),
}));

const { picrConfig } = await import('../../backend/config/picrConfig.js');
const {
  hashPassword,
  maxPasswordLength,
  PasswordTooLongError,
  storedPasswordFormat,
  verifyPassword,
  wrapLegacyHash,
} = await import('../../backend/auth/passwordHash.js');

const legacySalt = 'a'.repeat(128);
// The pre-1.8 helper, verbatim: PBKDF2-HMAC-SHA512, 1,000 iterations.
const legacyHash = (password: string) =>
  pbkdf2Sync(password, legacySalt, 1000, 64, 'sha512').toString('hex');

beforeEach(() => {
  picrConfig.legacyPasswordSalt = legacySalt;
});

test('new hashes are Argon2id at the fixed cost profile and verify', async () => {
  const stored = await hashPassword('correct horse');
  expect(stored).toMatch(
    /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
  );
  expect(storedPasswordFormat(stored)).toBe('direct');
  expect(await verifyPassword(stored, 'correct horse')).toEqual({
    valid: true,
    needsRehash: false,
  });
  expect((await verifyPassword(stored, 'wrong')).valid).toBe(false);
  expect(await hashPassword('correct horse')).not.toBe(stored);
});

test('the stored tag is an independent Argon2id derivation', async () => {
  const stored = await hashPassword('independent');
  const [, , , , salt, tag] = stored.split('$');
  const expected = argon2Sync('argon2id', {
    message: 'independent',
    nonce: Buffer.from(salt, 'base64'),
    parallelism: 1,
    tagLength: 32,
    memory: 65536,
    passes: 3,
  });
  expect(Buffer.from(tag, 'base64').equals(expected)).toBe(true);
});

test('raw legacy and wrapped hashes verify and ask for a rehash', async () => {
  const raw = legacyHash('legacy-password');
  expect(storedPasswordFormat(raw)).toBe('raw_legacy');
  expect(await verifyPassword(raw, 'legacy-password')).toEqual({
    valid: true,
    needsRehash: true,
  });
  expect((await verifyPassword(raw, 'nope')).valid).toBe(false);

  const wrapped = await wrapLegacyHash(raw);
  expect(wrapped).toMatch(/^\$picr-pbkdf2-argon2id\$v=19\$m=65536,t=3,p=1\$/);
  expect(storedPasswordFormat(wrapped)).toBe('wrapped');
  expect(await verifyPassword(wrapped, 'legacy-password')).toEqual({
    valid: true,
    needsRehash: true,
  });
  expect((await verifyPassword(wrapped, 'nope')).valid).toBe(false);
});

test('legacy formats fail without a legacy salt', async () => {
  const wrapped = await wrapLegacyHash(legacyHash('salted'));
  picrConfig.legacyPasswordSalt = undefined;
  expect((await verifyPassword(wrapped, 'salted')).valid).toBe(false);
  expect((await verifyPassword(legacyHash('salted'), 'salted')).valid).toBe(
    false,
  );
});

test('missing, malformed and unsupported records never verify', async () => {
  const direct = await hashPassword('password');
  const parts = direct.split('$');
  const prefix = `${parts.slice(0, 4).join('$')}$`;
  const [salt, tag] = [parts[4], parts[5]];
  const records = [
    null,
    undefined,
    '',
    'plaintext-password',
    legacyHash('password').toUpperCase(),
    direct.replace('m=65536', 'm=1048576'),
    direct.replace('t=3', 't=1'),
    direct.replace('$argon2id$', '$argon2i$'),
    `${prefix}${salt.slice(0, 20)}$${tag}`,
    `${prefix}${salt}$${tag.slice(0, 40)}`,
  ];
  for (const record of records) {
    expect(['none', 'unknown']).toContain(storedPasswordFormat(record));
    expect(await verifyPassword(record, 'password')).toEqual({
      valid: false,
      needsRehash: false,
    });
  }
});

test('passwords over the maximum length are rejected before any work', async () => {
  const long = 'x'.repeat(maxPasswordLength + 1);
  await expect(hashPassword(long)).rejects.toBeInstanceOf(PasswordTooLongError);
  await expect(verifyPassword(null, long)).rejects.toBeInstanceOf(
    PasswordTooLongError,
  );
  const atLimit = 'y'.repeat(maxPasswordLength);
  expect(
    (await verifyPassword(await hashPassword(atLimit), atLimit)).valid,
  ).toBe(true);
});

test.each([
  ['unicode', 'pässwörd-密码-🔑'],
  ['decomposed unicode', 'pässwörd'],
  ['surrounding whitespace', '  spaced password\t'],
  ['embedded NUL', 'before\u0000after'],
])(
  '%s survives raw legacy → wrapped → direct unchanged',
  async (_name, password) => {
    const raw = legacyHash(password);
    const wrapped = await wrapLegacyHash(raw);
    const direct = await hashPassword(password);
    for (const stored of [raw, wrapped, direct])
      expect((await verifyPassword(stored, password)).valid).toBe(true);
    // No trimming, normalization or truncation: altered inputs do not match.
    if (password !== password.normalize('NFC'))
      expect(
        (await verifyPassword(direct, password.normalize('NFC'))).valid,
      ).toBe(false);
    if (password !== password.trim())
      expect((await verifyPassword(direct, password.trim())).valid).toBe(false);
    if (password.includes('\u0000'))
      expect(
        (await verifyPassword(direct, password.split('\u0000')[0])).valid,
      ).toBe(false);
  },
);
