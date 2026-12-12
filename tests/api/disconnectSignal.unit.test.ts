import { createServer, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { disconnectSignal } from '../../backend/helpers/disconnectSignal';

// Real sockets: the signal must follow the response, not the request, whose
// own `close` fires as soon as its body has been read.
async function withServer(
  handle: (res: ServerResponse, signal: AbortSignal) => void,
  client: (port: number) => Promise<void>,
): Promise<AbortSignal> {
  let captured: AbortSignal | undefined;
  const server = createServer((req, res) => {
    req.resume();
    captured = disconnectSignal(res);
    handle(res, captured);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    await client((server.address() as AddressInfo).port);
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (!captured) throw new Error('No request reached the server');
  return captured;
}

test('aborts when the client disconnects before the response', async () => {
  const signal = await withServer(
    () => undefined, // Never responds, like work waiting in the queue.
    (port) =>
      new Promise((resolve) => {
        const req = request({ port, method: 'POST' });
        req.on('error', () => resolve());
        req.end('{"body":"read in full"}');
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 50);
      }),
  );
  expect(signal.aborted).toBe(true);
});

test('does not abort after a completed response or once the body is read', async () => {
  const signal = await withServer(
    (res) => setTimeout(() => res.end('ok'), 30),
    (port) =>
      new Promise((resolve, reject) => {
        const req = request({ port, method: 'POST' }, (res) => {
          res.resume();
          res.on('end', () => resolve());
        });
        req.on('error', reject);
        req.end('{"body":"read in full"}');
      }),
  );
  expect(signal.aborted).toBe(false);
});

test('a response that already closed aborts immediately', async () => {
  let late: AbortSignal | undefined;
  await withServer(
    (res) => {
      // Simulates async work (authentication, lookups) finishing after the
      // client left: a listener attached now would never see `close`.
      res.on('close', () => {
        late = disconnectSignal(res);
      });
    },
    (port) =>
      new Promise((resolve) => {
        const req = request({ port, method: 'POST' });
        req.on('error', () => resolve());
        req.end('{}');
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 50);
      }),
  );
  expect(late?.aborted).toBe(true);
});
