import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import {
  AdminRecoveryError,
  findRecoveryAccount,
  recoverAdmin,
} from '../auth/adminRecovery.js';
import { initDb } from '../db/picrDb.js';
import { createRecoveryTerminal } from './helpers/recoveryTerminal.js';
import {
  promptAdminRecovery,
  readRecoveryPassword,
  type RecoveryInput,
} from './helpers/passwordRecoveryInput.js';
import { recoveryErrorDetail } from './helpers/recoveryErrors.js';

const help = `PICR administrator tools (server access required).

  picr-admin recover [options]   Recover a password, 2FA, or both.
  picr-admin --help              Show this help.

Docker:
  docker exec -it <picr-container> picr-admin recover
Source checkout:
  npm --prefix backend run auth:recover

Recovery options:
  --username <name>   Select an exact administrator username (required if ambiguous).
  --disable-policy    Explicitly disable the server-wide 2FA requirement while resetting 2FA; root-scoped admins only.
  --password-stdin    Read one new password line from stdin instead of prompting.
  --reset-2fa         Reset 2FA without prompts (can be combined with --password-stdin).
  --confirm <name>    Required without prompts; must match --username.
  --help             Show this help without connecting to the database.

The wizard asks which credentials to reset. Enter at the new-password prompt
generates a password, displayed only after success. All successful recoveries
invalidate existing sessions. With --disable-policy, type the username to confirm.
Run after PICR has completed its database migrations. No restart is normally
needed. If login is still rate-limited, wait for expiry or restart PICR.
`;

let password: string | undefined;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv.at(0);
  const args = argv.slice(1);
  if (command === undefined || command === '--help') {
    process.stdout.write(help);
    return;
  }
  if (command !== 'recover')
    throw new AdminRecoveryError(
      'Unknown command. Use picr-admin recover or picr-admin --help.',
    );
  const { values } = parseArgs({
    args,
    options: {
      username: { type: 'string' },
      confirm: { type: 'string' },
      'disable-policy': { type: 'boolean', default: false },
      'password-stdin': { type: 'boolean', default: false },
      'reset-2fa': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }
  const automated =
    values['password-stdin'] ||
    values['reset-2fa'] ||
    values.confirm !== undefined;
  if (automated) {
    if (!values.username || values.confirm !== values.username)
      throw new AdminRecoveryError(
        'Recovery without prompts requires --username <name> --confirm <same-name>.',
      );
    if (!values['password-stdin'] && !values['reset-2fa'])
      throw new AdminRecoveryError(
        'Select --password-stdin, --reset-2fa, or both.',
      );
    if (values['disable-policy'] && !values['reset-2fa'])
      throw new AdminRecoveryError(
        '--disable-policy also requires --reset-2fa.',
      );
  } else if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new AdminRecoveryError(
      'Interactive recovery needs a terminal. Use docker exec -it, or use --password-stdin and/or --reset-2fa with --username and --confirm. Use --help for details.',
    );
  }
  // A missing or unreadable MFA key must never block local recovery.
  config();
  if (!process.env['DATABASE_URL'])
    throw new AdminRecoveryError('DATABASE_URL is required for recovery.');
  const pool = initDb();
  try {
    const account = await findRecoveryAccount(values.username);
    let input: RecoveryInput | undefined;
    if (automated) {
      password = values['password-stdin']
        ? await readRecoveryPassword(process.stdin)
        : undefined;
      input = {
        changes: {
          ...(password === undefined ? {} : { password }),
          resetMfa: values['reset-2fa'],
          disablePolicy: values['disable-policy'],
        },
        generatedPassword: false,
      };
    } else {
      const terminal = createRecoveryTerminal();
      try {
        input = await promptAdminRecovery(
          account,
          terminal,
          values['disable-policy'],
        );
      } finally {
        terminal.close();
      }
    }
    if (!input) return;
    password = input.changes.password;
    await recoverAdmin(account, input.changes);
    process.stdout.write(
      `Recovery complete. Password ${password === undefined ? 'preserved' : 'updated'}; 2FA ${input.changes.resetMfa ? 'reset' : 'preserved'}. All existing sessions invalidated.\n`,
    );
    // Never route the generated credential through the audit logger.
    if (input.generatedPassword)
      process.stdout.write(`Generated password (save it now): ${password}\n`);
    if (
      !input.changes.disablePolicy &&
      account.requireAdminMfa &&
      (input.changes.resetMfa || !account.mfaEnabled)
    )
      process.stdout.write(
        'Set up a new authenticator at your next sign-in.\n',
      );
    process.stdout.write(
      'If login is still rate-limited, wait for expiry or restart the PICR application container.\n',
    );
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const detail = recoveryErrorDetail(
    error,
    password === undefined ? [] : [password],
  );
  const expected =
    error instanceof AdminRecoveryError ||
    (error instanceof Error &&
      'code' in error &&
      String(error.code).startsWith('ERR_PARSE_ARGS'));
  const message =
    error instanceof Error && error.name === 'AbortError'
      ? 'Recovery cancelled. No changes were made.'
      : expected
        ? detail
        : `Recovery could not be confirmed: ${detail}\nCheck sign-in before retrying.`;
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
