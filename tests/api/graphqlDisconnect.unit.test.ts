import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, vi } from 'vitest';

// Authentication is held open until the client has disconnected, so the
// disconnect happens while the GraphQL context is still awaiting lookups.
const gate = vi.hoisted(() => {
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release: () => release() };
});

vi.mock('../../backend/graphql/schema.js', () => ({ schema: {} }));
vi.mock('../../backend/auth/jwt-auth.js', () => ({
  getUserFromToken: async () => {
    await gate.opened;
    return undefined;
  },
}));
vi.mock('../../backend/db/picrDb.js', () => ({
  dbFolderForId: async () => undefined,
}));
vi.mock('../../backend/filesystem/onViewScan.js', () => ({
  createOnViewScanSet: () => new Set<number>(),
}));
vi.mock('../../backend/auth/publicLinkAttempt.js', () => ({
  resolvePublicLinkAttempt: async () => undefined,
}));

const { graphqlContext } = await import('../../backend/graphql/gqlServer.js');

test('a client that disconnects during authentication aborts the context signal', async () => {
  let context: Promise<Record<string, unknown>> | undefined;
  const server = createServer((req, res) => {
    req.resume();
    // Express exposes the response on the request; graphql-http passes it as raw.
    context = graphqlContext({
      headers: req.headers,
      raw: Object.assign(req, { res }),
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    await new Promise<void>((resolve) => {
      const req = request({
        port: (server.address() as AddressInfo).port,
        method: 'POST',
      });
      req.on('error', () => resolve());
      req.end('{"query":"{ me { id } }"}');
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 50);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    gate.release();
    if (!context) throw new Error('No request reached the server');
    const { signal } = await context;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(true);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
