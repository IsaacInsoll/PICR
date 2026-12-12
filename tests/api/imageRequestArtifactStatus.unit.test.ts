import { afterEach, expect, test, vi } from 'vitest';
import type { Response } from 'express';

// Exercises the branch that answers a request when generation did not produce a
// file. Every branch routes through one responder so a status cannot be added
// without each caller handling it — video once fell through to sendCachedFile
// with a path that had never been written, answering an error while the
// day-long success Cache-Control header was still attached.
const loadImageRequest = async () => {
  vi.resetModules();
  vi.doMock('../../backend/db/picrDb.js', () => ({ db: {} }));
  vi.doMock('../../backend/logger.js', () => ({ log: vi.fn() }));
  return import('../../backend/express/imageRequest.js');
};

const mockResponse = () => {
  const headers = new Map<string, string>();
  const res = {
    headersSent: false,
    sendStatus: vi.fn(),
    set: vi.fn((name: string, value: string) => {
      headers.set(name, value);
      return res;
    }),
    removeHeader: vi.fn((name: string) => headers.delete(name)),
    attachment: vi.fn((filename: string) => {
      headers.set('Content-Disposition', `attachment; filename="${filename}"`);
      return res;
    }),
    sendFile: vi.fn(),
  };
  return { headers, res: res as unknown as Response & typeof res };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

test('an ok status hands back to the caller without responding', async () => {
  const { respondToArtifactStatus } = await loadImageRequest();
  const { res } = mockResponse();

  expect(respondToArtifactStatus(res, 'ok', 404)).toBe(false);
  expect(res.sendStatus).not.toHaveBeenCalled();
  expect(res.sendFile).not.toHaveBeenCalled();
});

test('a missing artifact keeps its media-specific status code', async () => {
  const { respondToArtifactStatus } = await loadImageRequest();
  const { res } = mockResponse();

  // Video: generation legitimately produced nothing to serve.
  expect(respondToArtifactStatus(res, 'missing', 404)).toBe(true);
  expect(res.sendStatus).toHaveBeenLastCalledWith(404);

  // Image: a thumbnail missing after a successful generate is a server fault.
  expect(respondToArtifactStatus(res, 'missing', 500)).toBe(true);
  expect(res.sendStatus).toHaveBeenLastCalledWith(500);
});

test('a failed generation is always a 500', async () => {
  const { respondToArtifactStatus } = await loadImageRequest();
  const { res } = mockResponse();

  expect(respondToArtifactStatus(res, 'failed', 404)).toBe(true);
  expect(res.sendStatus).toHaveBeenLastCalledWith(500);
});

test('generic RAW originals download even when previews are unavailable', async () => {
  vi.resetModules();
  vi.doMock('../../backend/db/picrDb.js', () => ({
    db: {
      query: {
        dbFile: {
          findFirst: vi.fn(async () => ({
            id: 7,
            type: 'File',
            name: 'photo.cr3',
            relativePath: 'RAW',
            fileHash: 'hash',
          })),
        },
      },
    },
  }));
  vi.doMock('../../backend/logger.js', () => ({ log: vi.fn() }));
  vi.doMock('../../backend/media/generateImageThumbnail.js', () => ({
    fullPathFor: () => '/media/RAW/photo.cr3',
    generateThumbnailVariant: vi.fn(),
  }));
  const { imageRequest } =
    await import('../../backend/express/imageRequest.js');
  const { res } = mockResponse();
  await imageRequest(
    {
      params: { id: 7, hash: 'hash', filename: 'photo.cr3', size: 'raw' },
    } as never,
    res,
  );
  expect(res.sendFile).toHaveBeenCalledWith(
    '/media/RAW/photo.cr3',
    expect.any(Function),
  );
  expect(res.sendStatus).not.toHaveBeenCalled();
  // Generic files are never rendered inline from PICR's origin.
  expect(res.attachment).toHaveBeenCalledWith('photo.cr3');

  const { res: preview } = mockResponse();
  await imageRequest(
    {
      params: { id: 7, hash: 'hash', filename: 'photo.cr3', size: 'md' },
    } as never,
    preview,
  );
  expect(preview.sendStatus).toHaveBeenCalledWith(404);
  expect(preview.sendFile).not.toHaveBeenCalled();
});

test('every media response is sandboxed so originals cannot run script', async () => {
  const { sendCachedFile } = await loadImageRequest();
  const { headers, res } = mockResponse();

  sendCachedFile(res, '/media/Logos/client.svg', 'raw');

  expect(headers.get('Content-Security-Policy')).toBe(
    "sandbox; frame-ancestors 'none'",
  );
  // Displayable originals (images, SVG, video) stay inline for the lightbox.
  expect(res.attachment).not.toHaveBeenCalled();
});

test('a failed download drops its attachment header before answering', async () => {
  const { sendCachedFile } = await loadImageRequest();
  const { headers, res } = mockResponse();

  sendCachedFile(res, '/media/Docs/missing.html', 'raw', {
    downloadName: 'missing.html',
  });
  expect(headers.get('Content-Disposition')).toBe(
    'attachment; filename="missing.html"',
  );

  const [, callback] = res.sendFile.mock.calls[0] as [
    string,
    (error?: Error) => void,
  ];
  callback(new Error('ENOENT'));

  expect(headers.has('Content-Disposition')).toBe(false);
  expect(res.sendStatus).toHaveBeenCalledWith(404);
});

test('a failed send drops the success cache header before answering', async () => {
  const { sendCachedFile } = await loadImageRequest();
  const { headers, res } = mockResponse();

  sendCachedFile(res, '/cache/thumbs/missing.jpg', 'variant');
  expect(headers.get('Cache-Control')).toBe('public, max-age=86400');

  const [, callback] = res.sendFile.mock.calls[0] as [
    string,
    (error?: Error) => void,
  ];
  callback(new Error('ENOENT'));

  expect(headers.has('Cache-Control')).toBe(false);
  expect(res.sendStatus).toHaveBeenCalledWith(404);
});

test('a cached video artifact is served without waiting on generation', async () => {
  // The regression this guards: a warm cache hit used to await any in-flight
  // generation for the same video, so it could block behind unrelated
  // background work - or fail outright if that work errored - for a file that
  // was ready the whole time.
  vi.resetModules();
  const generateVideoThumbnail = vi.fn();
  const awaitVideoThumbnailGeneration = vi.fn();
  vi.doMock('../../backend/db/picrDb.js', () => ({ db: {} }));
  vi.doMock('../../backend/logger.js', () => ({ log: vi.fn() }));
  vi.doMock('node:fs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:fs')>()),
    existsSync: vi.fn(() => true),
  }));
  vi.doMock('../../backend/media/generateVideoThumbnail.js', () => ({
    generateVideoThumbnail,
    generateVideoThumbnailVariant: vi.fn(),
    awaitVideoThumbnailGeneration,
  }));

  const { ensureVideoArtifact } =
    await import('../../backend/express/imageRequest.js');
  const file = { id: 1, name: 'clip.mp4' } as never;

  await expect(
    ensureVideoArtifact(file, 'md', '/cache/poster.jpg', 'poster'),
  ).resolves.toBe('ok');
  expect(generateVideoThumbnail).not.toHaveBeenCalled();
  expect(awaitVideoThumbnailGeneration).not.toHaveBeenCalled();
});
