import { DrizzleQueryError } from 'drizzle-orm';

export function recoveryErrorDetail(
  error: unknown,
  secrets: string[] = [],
): string {
  // ORM messages contain SQL/parameters. Only expose the underlying driver
  // message (not its detail/query/parameters), or a safe fallback.
  const seen = new Set<Error>();
  while (error instanceof DrizzleQueryError) {
    if (seen.has(error) || !error.cause)
      return 'Database query failed without a driver error message.';
    seen.add(error);
    error = error.cause;
  }
  if (!(error instanceof Error)) return 'Unexpected recovery error.';
  let message = error.message;
  for (const secret of [process.env['DATABASE_URL'], ...secrets])
    if (secret) message = message.replaceAll(secret, '[redacted]');
  message = message
    .replace(/\bpostgres(?:ql)?:\/\/[^\s]+/gi, '[redacted database URL]')
    .replace(
      /\$(?:argon2id|picr-pbkdf2-argon2id)\$[^\s;]+/g,
      '[redacted password hash]',
    );
  const code =
    'code' in error &&
    typeof error.code === 'string' &&
    /^[A-Z0-9_]+$/.test(error.code)
      ? ` (${error.code})`
      : '';
  return `${message}${code}`;
}
