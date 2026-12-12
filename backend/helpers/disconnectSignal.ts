import type { ServerResponse } from 'node:http';

/**
 * Aborts when the client disconnects before the response is sent, so queued
 * password work is dropped (see auth/passwordLimiter.ts). Uses the response's
 * `close`: a request's own `close` fires once its body has been read.
 */
export const disconnectSignal = (res: ServerResponse): AbortSignal => {
  const disconnected = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) disconnected.abort();
  });
  return disconnected.signal;
};
