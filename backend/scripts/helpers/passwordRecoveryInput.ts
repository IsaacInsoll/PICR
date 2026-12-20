import {
  AdminRecoveryError,
  validateRecoveryPassword,
  type RecoveryAccount,
  type RecoveryChanges,
} from '../../auth/adminRecovery.js';
import { maxPasswordLength } from '../../auth/passwordHash.js';
import { generateAdminPassword } from '../../auth/generatedPassword.js';
import type { RecoveryPrompt } from './recoveryTerminal.js';

export interface RecoveryInput {
  changes: RecoveryChanges;
  generatedPassword: boolean;
}

async function askYesNo(
  prompt: RecoveryPrompt,
  label: string,
  defaultYes = false,
): Promise<boolean> {
  for (;;) {
    const answer = (await prompt.ask(label)).trim().toLowerCase();
    if (answer === '') return defaultYes;
    if (answer === 'y' || answer === 'yes') return true;
    if (answer === 'n' || answer === 'no') return false;
    prompt.write('Please answer yes or no.\n');
  }
}

async function askPassword(
  prompt: RecoveryPrompt,
): Promise<{ password: string; generated: boolean }> {
  for (;;) {
    const password = await prompt.ask(
      'New password (Enter to generate): ',
      true,
    );
    if (password === '') {
      prompt.write(
        'A generated password will be displayed once after recovery succeeds.\n',
      );
      return { password: generateAdminPassword(), generated: true };
    }
    try {
      validateRecoveryPassword(password);
    } catch (error) {
      if (!(error instanceof AdminRecoveryError)) throw error;
      prompt.write(`${error.message}\n`);
      continue;
    }
    if (password === (await prompt.ask('Confirm new password: ', true)))
      return { password, generated: false };
    prompt.write('Passwords do not match. Try again.\n');
  }
}

export async function promptAdminRecovery(
  account: RecoveryAccount,
  prompt: RecoveryPrompt,
  disablePolicy: boolean,
): Promise<RecoveryInput | undefined> {
  if (disablePolicy && account.user.folderId !== 1)
    throw new AdminRecoveryError(
      '--disable-policy requires a root-scoped administrator.',
    );
  prompt.write(
    `Administrator: ${account.user.username} (${account.user.name})\n`,
  );
  const resetPassword = await askYesNo(
    prompt,
    'Reset this account’s password? [Y/n] ',
    true,
  );
  const chosen = resetPassword ? await askPassword(prompt) : undefined;
  let resetMfa = false;
  if (account.mfaEnabled || disablePolicy) {
    prompt.write(
      'Resetting 2FA removes this account’s authenticator and recovery codes.\n',
    );
    resetMfa = await askYesNo(
      prompt,
      'Reset this account’s two-factor authentication? [y/N] ',
    );
  }
  if (disablePolicy && !resetMfa)
    throw new AdminRecoveryError(
      '--disable-policy requires resetting 2FA. No changes were made.',
    );
  if (!chosen && !resetMfa) {
    prompt.write('No changes selected.\n');
    return;
  }
  prompt.write(
    `\nPassword will be ${chosen ? 'reset' : 'preserved'}.\n2FA will be ${resetMfa ? 'reset' : 'preserved'}.\nThis account will be signed out on all devices.\n`,
  );
  if (disablePolicy)
    prompt.write(
      'The server-wide 2FA requirement will be disabled for ALL administrators.\n',
    );
  else if (account.requireAdminMfa && (resetMfa || !account.mfaEnabled))
    prompt.write(
      'The server-wide 2FA requirement stays enabled. Set up a new authenticator at your next sign-in.\n',
    );
  const confirmed = disablePolicy
    ? (await prompt.ask(
        'Type the administrator username to apply these changes: ',
      )) === account.user.username
    : await askYesNo(
        prompt,
        `Apply these changes to ${account.user.username}? [y/N] `,
      );
  if (!confirmed) {
    prompt.write('Recovery cancelled. No changes were made.\n');
    return;
  }
  return {
    changes: {
      ...(chosen ? { password: chosen.password } : {}),
      resetMfa,
      disablePolicy,
    },
    generatedPassword: chosen?.generated ?? false,
  };
}

export async function readRecoveryPassword(
  input: AsyncIterable<Buffer>,
): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size > maxPasswordLength * 4 + 2)
      throw new AdminRecoveryError('Password input is too long.');
    chunks.push(chunk);
  }
  // Allow one terminal newline, preserving all password whitespace.
  const password = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '');
  if (/[\r\n]/.test(password))
    throw new AdminRecoveryError(
      '--password-stdin accepts exactly one password line.',
    );
  validateRecoveryPassword(password);
  return password;
}
