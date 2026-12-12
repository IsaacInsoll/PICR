import { afterEach, expect, test, vi } from 'vitest';
import {
  PasswordBusyError,
  passwordLimiterState,
  passwordMaxQueued,
  passwordMaxWaitMs,
  runPasswordTask,
} from '../../backend/auth/passwordLimiter';

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

afterEach(() => {
  vi.useRealTimers();
});

test('runs one task at a time, in order', async () => {
  const first = deferred();
  const order: string[] = [];
  const a = runPasswordTask(async () => {
    order.push('a:start');
    await first.promise;
    order.push('a:end');
  });
  const b = runPasswordTask(async () => {
    order.push('b:start');
  });
  await Promise.resolve();
  expect(passwordLimiterState()).toEqual({ running: 1, waiting: 1 });
  expect(order).toEqual(['a:start']);
  first.resolve();
  await Promise.all([a, b]);
  expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  expect(passwordLimiterState()).toEqual({ running: 0, waiting: 0 });
});

test('a full queue is busy immediately', async () => {
  const gate = deferred();
  const running = runPasswordTask(() => gate.promise);
  const queued = Array.from({ length: passwordMaxQueued }, () =>
    runPasswordTask(async () => 'ok'),
  );
  await expect(runPasswordTask(async () => 'late')).rejects.toEqual(
    new PasswordBusyError('queue_full'),
  );
  gate.resolve();
  await running;
  expect(await Promise.all(queued)).toEqual(
    Array(passwordMaxQueued).fill('ok'),
  );
});

test('work that waits too long is busy and never runs', async () => {
  vi.useFakeTimers();
  const gate = deferred();
  const running = runPasswordTask(() => gate.promise);
  const task = vi.fn(async () => undefined);
  const waiting = runPasswordTask(task);
  const outcome = expect(waiting).rejects.toEqual(
    new PasswordBusyError('timeout'),
  );
  await vi.advanceTimersByTimeAsync(passwordMaxWaitMs);
  await outcome;
  gate.resolve();
  await running;
  expect(task).not.toHaveBeenCalled();
  expect(passwordLimiterState()).toEqual({ running: 0, waiting: 0 });
});

test('a disconnected client loses its queued work, a running task keeps its slot', async () => {
  const gate = deferred();
  const runningAbort = new AbortController();
  const running = runPasswordTask(() => gate.promise, runningAbort.signal);
  const queuedAbort = new AbortController();
  const task = vi.fn(async () => undefined);
  const queued = runPasswordTask(task, queuedAbort.signal);
  const next = runPasswordTask(async () => 'next');

  queuedAbort.abort();
  await expect(queued).rejects.toEqual(new PasswordBusyError('cancelled'));
  runningAbort.abort();
  await Promise.resolve();
  expect(passwordLimiterState()).toEqual({ running: 1, waiting: 1 });

  gate.resolve();
  await running;
  expect(await next).toBe('next');
  expect(task).not.toHaveBeenCalled();
});

test('an already-aborted request does not queue', async () => {
  const abort = new AbortController();
  abort.abort();
  await expect(
    runPasswordTask(async () => undefined, abort.signal),
  ).rejects.toEqual(new PasswordBusyError('cancelled'));
});

test('a failing task releases its slot', async () => {
  await expect(
    runPasswordTask(async () => {
      throw new Error('boom');
    }),
  ).rejects.toThrow('boom');
  expect(await runPasswordTask(async () => 'after')).toBe('after');
});
