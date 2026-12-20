import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { createRecoveryTerminal } from '../../backend/scripts/helpers/recoveryTerminal';

test('terminal hides secrets, preserves visible questions and never recalls passwords from history', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let displayed = '';
  output.on('data', (chunk: Buffer) => {
    displayed += chunk.toString();
  });
  const terminal = createRecoveryTerminal(input, output);
  try {
    const hidden = terminal.ask('New password: ', true);
    input.write('private-password\n');
    expect(await hidden).toBe('private-password');
    expect(displayed).toContain('New password: ');
    expect(displayed).not.toContain('private-password');
    const visible = terminal.ask('Type the username: ');
    input.write('\u001b[A');
    expect(displayed).not.toContain('private-password');
    input.write('owner\n');
    expect(await visible).toBe('owner');
    // Readline redraws a visible prompt after clearing the current line.
    expect(displayed).toContain('\u001b[0JType the username: ');
  } finally {
    terminal.close();
  }
});

test.each(['\u0003', '\u0004'])(
  'Ctrl+C/EOF cancels a hidden prompt and cleanup removes signal listeners',
  async (key) => {
    const input = new PassThrough();
    const before = process.listenerCount('SIGTERM');
    const terminal = createRecoveryTerminal(input, new PassThrough());
    try {
      const pending = terminal.ask('New password: ', true);
      const rejected = expect(pending).rejects.toMatchObject({
        name: 'AbortError',
      });
      input.write(key);
      await rejected;
    } finally {
      terminal.close();
    }
    expect(process.listenerCount('SIGTERM')).toBe(before);
  },
);
