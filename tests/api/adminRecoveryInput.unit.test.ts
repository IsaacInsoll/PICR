import { expect, test, vi } from 'vitest';
import type { RecoveryAccount } from '../../backend/auth/adminRecovery';
import {
  promptAdminRecovery,
  readRecoveryPassword,
} from '../../backend/scripts/helpers/passwordRecoveryInput';

vi.mock('../../backend/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  log: vi.fn(),
}));

const account: RecoveryAccount = {
  user: {
    id: 5,
    name: 'Owner',
    username: 'owner',
    folderId: 1,
    hashedPassword: 'stored-hash',
    authVersion: 2,
  },
  mfaEnabled: true,
  requireAdminMfa: true,
};
const password = '  my-new-password  ';
function prompt(answers: string[]) {
  return {
    ask: vi.fn(async (_label: string, _hidden?: boolean) => {
      const answer = answers.shift();
      if (answer === undefined) throw new Error('Unexpected prompt');
      return answer;
    }),
    write: vi.fn(),
  };
}

test('ordinary password recovery hides typed input, preserves spaces/2FA, and uses yes/no confirmation', async () => {
  const terminal = prompt(['', password, password, '', 'yes']);
  await expect(promptAdminRecovery(account, terminal, false)).resolves.toEqual({
    changes: { password, resetMfa: false, disablePolicy: false },
    generatedPassword: false,
  });
  expect(terminal.ask.mock.calls).toEqual([
    ['Reset this account’s password? [Y/n] '],
    ['New password (Enter to generate): ', true],
    ['Confirm new password: ', true],
    ['Reset this account’s two-factor authentication? [y/N] '],
    ['Apply these changes to owner? [y/N] '],
  ]);
  expect(terminal.write.mock.calls.flat().join('')).not.toContain(password);
});

test.each(['y', 'YES', ' yes '])(
  'explicit %s selects combined recovery and explains re-enrollment',
  async (answer) => {
    const terminal = prompt(['y', password, password, answer, 'y']);
    await expect(
      promptAdminRecovery(account, terminal, false),
    ).resolves.toEqual({
      changes: { password, resetMfa: true, disablePolicy: false },
      generatedPassword: false,
    });
    expect(terminal.write.mock.calls.flat().join('')).toContain(
      'Set up a new authenticator',
    );
  },
);

test('MFA-only recovery never asks for or returns a password', async () => {
  const terminal = prompt(['n', 'y', 'y']);
  await expect(promptAdminRecovery(account, terminal, false)).resolves.toEqual({
    changes: { resetMfa: true, disablePolicy: false },
    generatedPassword: false,
  });
  expect(terminal.ask.mock.calls.some((call) => call[1] === true)).toBe(false);
});

test('accounts without 2FA skip the factor question', async () => {
  const terminal = prompt(['y', password, password, 'y']);
  const result = await promptAdminRecovery(
    { ...account, mfaEnabled: false },
    terminal,
    false,
  );
  expect(result?.changes.resetMfa).toBe(false);
  expect(terminal.ask).toHaveBeenCalledTimes(4);
});

test('invalid passwords, mismatches and invalid yes/no answers are retried in the same wizard', async () => {
  const terminal = prompt([
    'maybe',
    'y',
    'short',
    password,
    'different-password',
    password,
    password,
    'maybe',
    'n',
    'maybe',
    'y',
  ]);
  const result = await promptAdminRecovery(account, terminal, false);
  expect(result?.changes.password).toBe(password);
  const text = terminal.write.mock.calls.flat().join('');
  expect(text).toContain('8–1024');
  expect(text).toContain('Passwords do not match');
  expect(text).toContain('Please answer yes or no');
});

test.each([
  ['n', 'n'],
  ['y', password, password, 'n', ''],
])(
  'no changes or default-No confirmation returns no operation',
  async (...answers) => {
    await expect(
      promptAdminRecovery(account, prompt(answers), false),
    ).resolves.toBeUndefined();
  },
);

test('generated passwords are valid, distinct, not echoed before success, and skip the password confirmation', async () => {
  const first = prompt(['y', '', 'n', 'y']);
  const second = prompt(['y', '', 'n', 'y']);
  const a = await promptAdminRecovery(account, first, false);
  const b = await promptAdminRecovery(account, second, false);
  expect(a?.generatedPassword).toBe(true);
  expect(a?.changes.password).toMatch(/^[A-Za-z0-9_-]{24}$/);
  expect(a?.changes.password).not.toBe(b?.changes.password);
  expect(first.ask).toHaveBeenCalledTimes(4);
  expect(first.write.mock.calls.flat().join('')).not.toContain(
    a?.changes.password,
  );
});

test('cancellation propagates without returning an operation', async () => {
  const terminal = prompt(['y']);
  terminal.ask.mockRejectedValueOnce(
    new DOMException('cancelled', 'AbortError'),
  );
  await expect(
    promptAdminRecovery(account, terminal, false),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

test('only disabling the server-wide policy requires typed username confirmation', async () => {
  const terminal = prompt(['n', 'y', 'owner']);
  await expect(
    promptAdminRecovery(account, terminal, true),
  ).resolves.toMatchObject({
    changes: { resetMfa: true, disablePolicy: true },
  });
  expect(terminal.ask.mock.calls.at(-1)?.[0]).toContain(
    'Type the administrator username',
  );
  expect(terminal.write.mock.calls.flat().join('')).toContain(
    'ALL administrators',
  );
  await expect(
    promptAdminRecovery(account, prompt(['n', 'y', 'wrong']), true),
  ).resolves.toBeUndefined();
  await expect(
    promptAdminRecovery(account, prompt(['n', 'n']), true),
  ).rejects.toThrow('requires resetting 2FA');
  await expect(
    promptAdminRecovery(
      { ...account, user: { ...account.user, folderId: 2 } },
      prompt([]),
      true,
    ),
  ).rejects.toThrow('root-scoped');
});

async function* input(value: string) {
  for (const byte of Buffer.from(value)) yield Buffer.from([byte]);
}
test.each(['', '\n', '\r\n'])(
  'stdin accepts optional %j newline and preserves Unicode/spaces',
  async (ending) => {
    await expect(
      readRecoveryPassword(input(`  café password  ${ending}`)),
    ).resolves.toBe('  café password  ');
  },
);
test.each(['short', 'a'.repeat(1025), 'password-one\npassword-two\n', ''])(
  'stdin rejects invalid input',
  async (value) => {
    await expect(readRecoveryPassword(input(value))).rejects.toThrow();
  },
);
test('stdin bounds bytes before buffering unbounded input', async () => {
  await expect(readRecoveryPassword(input('a'.repeat(5000)))).rejects.toThrow(
    'too long',
  );
});
