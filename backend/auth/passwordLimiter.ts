/**
 * Bounds memory-hard password work so a burst of logins cannot exhaust a small
 * server. Each Argon2id operation holds about 64 MiB, so operations run one at
 * a time. Waiting work is capped in count and age; beyond either limit callers
 * get a retryable {@link PasswordBusyError} instead of queueing indefinitely.
 */
export const passwordConcurrency = 1;
export const passwordMaxQueued = 8;
export const passwordMaxWaitMs = 10_000;

export type PasswordBusyReason = 'queue_full' | 'timeout' | 'cancelled';

export class PasswordBusyError extends Error {
  constructor(public reason: PasswordBusyReason) {
    super(`Password hashing is busy (${reason})`);
  }
}

interface Waiter {
  start: () => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

let running = 0;
const waiting: Waiter[] = [];

const settleWaiter = (waiter: Waiter) => {
  clearTimeout(waiter.timer);
  if (waiter.onAbort)
    waiter.signal?.removeEventListener('abort', waiter.onAbort);
  const index = waiting.indexOf(waiter);
  if (index !== -1) waiting.splice(index, 1);
};

const release = () => {
  running--;
  const next = waiting.at(0);
  if (next) {
    settleWaiter(next);
    next.start();
  }
};

/**
 * Run `task` when a slot is free. A queued task whose `signal` aborts (the
 * client disconnected) is removed without running. A running task keeps its
 * slot until it settles: the crypto work cannot be interrupted.
 */
export function runPasswordTask<T>(
  task: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted)
    return Promise.reject(new PasswordBusyError('cancelled'));
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      task().finally(release).then(resolve, reject);
    };
    if (running < passwordConcurrency && waiting.length === 0) {
      start();
      return;
    }
    if (waiting.length >= passwordMaxQueued) {
      reject(new PasswordBusyError('queue_full'));
      return;
    }
    const waiter: Waiter = {
      start,
      signal,
      timer: setTimeout(() => {
        settleWaiter(waiter);
        reject(new PasswordBusyError('timeout'));
      }, passwordMaxWaitMs),
    };
    if (signal) {
      waiter.onAbort = () => {
        settleWaiter(waiter);
        reject(new PasswordBusyError('cancelled'));
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }
    waiting.push(waiter);
  });
}

/** Test helper: current limiter occupancy. */
export const passwordLimiterState = () => ({
  running,
  waiting: waiting.length,
});
