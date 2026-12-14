import {
  createServer,
  request,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import { expect, test, vi } from 'vitest';

// Authentication is held open until the client has disconnected, so the
// disconnect happens while the gate or the GraphQL context is still awaiting
// lookups.
const gate = vi.hoisted(() => {
  let release: () => void = () => undefined;
  let opened = Promise.resolve();
  return {
    reset: () => {
      opened = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    wait: () => opened,
    release: () => release(),
  };
});

vi.mock('../../backend/graphql/schema.js', () => ({ schema: {} }));
vi.mock('../../backend/auth/adminSessions.js', () => ({
  getAdminSession: async () => {
    await gate.wait();
    return { user: { id: 1, folderId: 1, userType: 'Admin' } };
  },
}));
vi.mock('../../backend/db/picrDb.js', () => ({
  dbFolderForId: async () => undefined,
}));
vi.mock('../../backend/filesystem/onViewScan.js', () => ({
  createOnViewScanSet: () => new Set<number>(),
}));
vi.mock('../../backend/auth/publicLinkAttempt.js', () => ({
  resolvePublicLinkAttempt: async () => {
    await gate.wait();
    return { uuid: 'link', outcome: { status: 'rejected', reason: 'invalid' } };
  },
}));

const { adminGraphqlContext, adminGraphqlGate, graphqlContext } =
  await import('../../backend/graphql/gqlServer.js');

/**
 * Starts a request, disconnects it while authentication is pending, then
 * releases authentication and returns the context built for it.
 */
const disconnectDuringAuthentication = async (
  handle: (
    req: IncomingMessage,
    res: ServerResponse,
  ) => Promise<Record<string, unknown>> | undefined,
  headers: Record<string, string>,
) => {
  gate.reset();
  let context: Promise<Record<string, unknown> | undefined> | undefined;
  const server = createServer((req, res) => {
    req.resume();
    context = Promise.resolve(handle(req, res));
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    await new Promise<void>((resolve) => {
      const req = request({
        port: (server.address() as AddressInfo).port,
        method: 'POST',
        headers,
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
    return await context;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

const expectAborted = (context: Record<string, unknown> | undefined) => {
  const signal = context?.['signal'];
  expect(signal).toBeInstanceOf(AbortSignal);
  expect((signal as AbortSignal).aborted).toBe(true);
};

test('a share-link client that disconnects during authentication aborts the context signal', async () => {
  const context = await disconnectDuringAuthentication(
    (req, res) =>
      // Express exposes the response on the request; graphql-http passes it as raw.
      graphqlContext({
        headers: req.headers,
        raw: Object.assign(req, { res }),
      }),
    { uuid: 'link' },
  );
  expectAborted(context);
});

test('an admin client that disconnects in the gate aborts the context signal', async () => {
  const context = await disconnectDuringAuthentication(
    async (req, res) => {
      const raw = Object.assign(req, {
        res,
        get: (name: string) => req.headers[name.toLowerCase()],
      });
      let passed = false;
      await adminGraphqlGate(
        raw as unknown as Request,
        res as unknown as Response,
        () => {
          passed = true;
        },
      );
      if (!passed) return undefined;
      return adminGraphqlContext({ headers: req.headers, raw });
    },
    { 'picr-authorization': 'Bearer token' },
  );
  // The gate created the signal before its lookup, so the context reuses it.
  expectAborted(context);
});
