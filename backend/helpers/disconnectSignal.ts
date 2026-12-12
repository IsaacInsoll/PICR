import type { ServerResponse } from 'node:http';

/**
 * Aborts when the client disconnects before the response is sent, so queued
 * password work is dropped (see auth/passwordLimiter.ts). Uses the response's
 * `close`: a request's own `close` fires once its body has been read. Create it
 * before any asynchronous work so an early disconnect is not missed; a response
 * that has already closed aborts immediately.
 */
export const disconnectSignal = (res: ServerResponse): AbortSignal => {
  const disconnected = new AbortController();
  const abortIfUnfinished = () => {
    if (!res.writableFinished) disconnected.abort();
  };
  // The client may already be gone: `close` will not fire again.
  if (res.closed) abortIfUnfinished();
  else res.on('close', abortIfUnfinished);
  return disconnected.signal;
};
