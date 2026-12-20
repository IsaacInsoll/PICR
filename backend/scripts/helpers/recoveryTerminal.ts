import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export interface RecoveryPrompt {
  ask: (label: string, hidden?: boolean) => Promise<string>;
  write: (text: string) => void;
}

// Readline owns raw mode and editing. Suppress all output while reading a
// password, and disable history so a later up-arrow cannot reveal a secret.
export function createRecoveryTerminal(
  input: NodeJS.ReadableStream = process.stdin,
  destination: NodeJS.WritableStream = process.stdout,
) {
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!hidden) destination.write(chunk);
      callback();
    },
  });
  const controller = new AbortController();
  const terminal = createInterface({
    input,
    output,
    terminal: true,
    historySize: 0,
  });
  terminal.on('SIGINT', () => controller.abort());
  terminal.on('close', () => controller.abort());
  const terminate = () => {
    controller.abort();
    terminal.close();
  };
  process.once('SIGTERM', terminate);
  return {
    write: (text: string) => {
      destination.write(text);
    },
    ask: async (label: string, secret = false): Promise<string> => {
      hidden = secret;
      if (secret) destination.write(label);
      try {
        return await terminal.question(secret ? '' : label, {
          signal: controller.signal,
        });
      } finally {
        hidden = false;
        if (secret) destination.write('\n');
      }
    },
    close: () => {
      process.removeListener('SIGTERM', terminate);
      terminal.close();
      output.end();
    },
  };
}
