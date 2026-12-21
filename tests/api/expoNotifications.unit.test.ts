import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const where = vi.fn(async () => undefined);
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  return {
    fetch: vi.fn<typeof globalThis.fetch>(),
    error: vi.fn(),
    info: vi.fn(),
    eq: vi.fn((column: unknown, token: string) => ({ column, token })),
    where,
    set,
    update,
  };
});

vi.mock('../../backend/db/picrDb.js', () => ({
  db: { update: mocks.update },
}));
vi.mock('../../backend/db/models/index.js', () => ({
  dbUserDevice: { notificationToken: 'notificationToken' },
}));
vi.mock('../../backend/node_modules/drizzle-orm/index.js', () => ({
  eq: mocks.eq,
}));
vi.mock('../../backend/logger.js', () => ({
  logger: { error: mocks.error, info: mocks.info },
}));

// Keep the real SDK: the v8 transport must serialize PICR's messages and
// interpret Expo responses using Node's global fetch, without contacting Expo.
const { sendExpoNotifications } =
  await import('../../backend/notifications/sendExpoNotification.js');

const token = 'ExpoPushToken[picr-test-device]';
const payload = {
  title: 'Client',
  message: 'commented on photo.jpg',
  type: 'commented' as const,
  url: 'https://gallery.example/s/link/2/3',
  imageUrl: 'https://gallery.example/image/3',
};
const receiptDelay = 60 * 60 * 1000;

const requestAt = (index: number) => {
  const request = mocks.fetch.mock.calls[index];
  if (!request) throw new Error(`Missing fetch request ${index}`);
  const [url, options] = request;
  const headers = new Headers(options?.headers);
  const body = options?.body;
  let json: string;
  if (typeof body === 'string') {
    json = body;
  } else if (body instanceof Uint8Array) {
    json = gunzipSync(body).toString('utf8');
  } else {
    throw new Error('Expected a JSON or gzip request body');
  }
  const parsed: unknown = JSON.parse(json);
  return { url, headers, body: parsed, method: options?.method };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.fetch.mockReset();
  vi.stubGlobal('fetch', mocks.fetch);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('sends PICR payloads through the SDK and checks the returned receipt', async () => {
  mocks.fetch
    .mockResolvedValueOnce(
      Response.json({ data: [{ status: 'ok', id: 'receipt-1' }] }),
    )
    .mockResolvedValueOnce(
      Response.json({ data: { 'receipt-1': { status: 'ok' } } }),
    );

  await sendExpoNotifications([{ token, payload }]);

  expect(requestAt(0)).toMatchObject({
    url: 'https://exp.host/--/api/v2/push/send',
    method: 'post',
    body: [
      {
        to: token,
        title: payload.title,
        body: payload.message,
        sound: 'default',
        data: { url: 'picr://gallery.example/s/link/2/3' },
        richContent: { image: payload.imageUrl },
      },
    ],
  });
  expect(requestAt(0).headers.get('Content-Type')).toBe('application/json');
  expect(requestAt(0).headers.has('Authorization')).toBe(false);

  await vi.advanceTimersByTimeAsync(receiptDelay);

  expect(requestAt(1)).toMatchObject({
    url: 'https://exp.host/--/api/v2/push/getReceipts',
    body: { ids: ['receipt-1'] },
  });
  expect(mocks.error).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

test('retains Unicode and image/deep-link fields in compressed requests', async () => {
  mocks.fetch.mockResolvedValueOnce(
    Response.json({ data: [{ status: 'ok', id: 'receipt-1' }] }),
  );
  const message = '写真へのコメント 📷 '.repeat(100);

  await sendExpoNotifications([{ token, payload: { ...payload, message } }]);

  const request = requestAt(0);
  expect(request.headers.get('Content-Encoding')).toBe('gzip');
  expect(request.body).toEqual([
    expect.objectContaining({
      body: message,
      data: { url: 'picr://gallery.example/s/link/2/3' },
      richContent: { image: payload.imageUrl },
    }),
  ]);
});

test('filters invalid tokens without shifting ticket-to-device matching', async () => {
  mocks.fetch.mockResolvedValueOnce(
    Response.json({
      data: [
        {
          status: 'error',
          message: 'Device is no longer registered',
          details: { error: 'DeviceNotRegistered' },
        },
      ],
    }),
  );

  await sendExpoNotifications([
    { token: 'invalid', payload },
    { token, payload },
  ]);

  expect(mocks.error).toHaveBeenCalledWith(
    'Push token invalid is not a valid Expo push token',
  );
  expect(mocks.eq).toHaveBeenCalledWith('notificationToken', token);
  expect(mocks.set).toHaveBeenCalledWith({ enabled: false });
  expect(mocks.where).toHaveBeenCalledWith({
    column: 'notificationToken',
    token,
  });
});

test('logs send transport failures without failing the originating action', async () => {
  mocks.fetch.mockRejectedValueOnce(new TypeError('fetch failed'));

  await expect(
    sendExpoNotifications([{ token, payload }]),
  ).resolves.toBeUndefined();

  expect(mocks.error).toHaveBeenCalledWith(
    'Error sending Expo push notifications: TypeError: fetch failed',
  );
  expect(mocks.update).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('logs HTTP send failures and preserves registered devices', async () => {
  mocks.fetch.mockResolvedValueOnce(
    Response.json(
      { errors: [{ code: 'UNAUTHORIZED', message: 'Invalid access token' }] },
      { status: 401 },
    ),
  );

  await sendExpoNotifications([{ token, payload }]);

  expect(mocks.error).toHaveBeenCalledWith(
    'Error sending Expo push notifications: Error: Invalid access token',
  );
  expect(mocks.update).not.toHaveBeenCalled();
});

test('logs delayed receipt transport failures without an unhandled rejection', async () => {
  mocks.fetch
    .mockResolvedValueOnce(
      Response.json({ data: [{ status: 'ok', id: 'receipt-1' }] }),
    )
    .mockRejectedValueOnce(new TypeError('receipt request failed'));

  await sendExpoNotifications([{ token, payload }]);
  await vi.advanceTimersByTimeAsync(receiptDelay);

  expect(mocks.error).toHaveBeenCalledWith(
    'Error checking Expo push receipts: TypeError: receipt request failed',
  );
  expect(mocks.update).not.toHaveBeenCalled();
});

test('disables a device when its delayed receipt reports DeviceNotRegistered', async () => {
  mocks.fetch
    .mockResolvedValueOnce(
      Response.json({ data: [{ status: 'ok', id: 'receipt-1' }] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: {
          'receipt-1': {
            status: 'error',
            message: 'Device is no longer registered',
            details: { error: 'DeviceNotRegistered', expoPushToken: token },
          },
        },
      }),
    );

  await sendExpoNotifications([{ token, payload }]);
  await vi.advanceTimersByTimeAsync(receiptDelay);

  expect(mocks.eq).toHaveBeenCalledWith('notificationToken', token);
  expect(mocks.set).toHaveBeenCalledWith({ enabled: false });
});
