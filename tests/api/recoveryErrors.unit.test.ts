import { afterEach, expect, test, vi } from 'vitest';
import { DrizzleQueryError } from '../../backend/node_modules/drizzle-orm/index.js';
import { recoveryErrorDetail } from '../../backend/scripts/helpers/recoveryErrors';

afterEach(() => vi.unstubAllEnvs());

test('database errors expose the driver message/code without the ORM query and parameters', () => {
  const cause = Object.assign(
    new Error('column "authVersion" does not exist'),
    { code: '42703' },
  );
  const wrapped = new DrizzleQueryError(
    'UPDATE "Users" SET "hashedPassword" = $1',
    ['sensitive-stored-hash'],
    cause,
  );
  const nested = new DrizzleQueryError(
    'outer query',
    ['more-sensitive-values'],
    wrapped,
  );
  expect(recoveryErrorDetail(nested)).toBe(
    'column "authVersion" does not exist (42703)',
  );
});

test('an ORM error without a driver cause never falls back to its query/parameters', () => {
  expect(
    recoveryErrorDetail(new DrizzleQueryError('secret query', ['secret'])),
  ).toBe('Database query failed without a driver error message.');
});

test('connection errors retain the useful cause while redacting URLs, known passwords and hashes', () => {
  const url = 'postgres://owner:database-secret@wrong-host/picr';
  vi.stubEnv('DATABASE_URL', url);
  const message = recoveryErrorDetail(
    new Error(
      `Failed ${url}; postgres://other:another-secret@host/db; supplied-password; $argon2id$v=19$m=65536,t=3,p=1$salt$tag; ENOTFOUND wrong-host`,
    ),
    ['supplied-password'],
  );
  expect(message).toContain('ENOTFOUND wrong-host');
  for (const secret of [
    'database-secret',
    'another-secret',
    'supplied-password',
    '$argon2id$',
    'salt$tag',
  ])
    expect(message).not.toContain(secret);
});

test('refused connections remain actionable', () => {
  const cause = Object.assign(
    new Error('connect ECONNREFUSED 127.0.0.1:5432'),
    { code: 'ECONNREFUSED' },
  );
  expect(recoveryErrorDetail(cause)).toContain(
    'connect ECONNREFUSED 127.0.0.1:5432',
  );
});
