import { afterEach, expect, test, vi } from 'vitest';
import type { FolderHash } from '../../backend/helpers/zip.js';

const gallery = (id: number): FolderHash => ({
  hash: 'a'.repeat(64),
  key: id + 'a'.repeat(64),
  folder: {
    id,
    name: `Gallery ${id}`,
    title: null,
    subtitle: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    relativePath: `Gallery ${id}`,
    folderHash: null,
    stIno: null,
    exists: true,
    existsRescan: true,
    folderLastModified: new Date(),
    parentId: 1,
    heroImageId: null,
    bannerImageId: null,
    bannerSize: null,
    bannerTextHAlign: null,
    bannerTextVAlign: null,
    brandingId: null,
  },
});

const loadQueue = async (exists = false) => {
  const cached = { value: exists };
  vi.resetModules();
  const zipFolder = vi.fn(async (_folder: FolderHash) => {});
  const log = vi.fn();
  vi.doMock('../../backend/helpers/zip.js', () => ({
    zipFolder,
    zipPath: () => '/cache/gallery.zip',
  }));
  vi.doMock('../../backend/helpers/selectedZips.js', () => ({
    isSelectedZip: () => false,
  }));
  vi.doMock('../../backend/logger.js', () => ({ log }));
  vi.doMock('node:fs', () => ({ existsSync: () => cached.value }));
  const queue = await import('../../backend/helpers/zipQueue.js');
  return { queue, zipFolder, log, cached };
};

afterEach(() => {
  vi.doUnmock('node:fs');
  vi.restoreAllMocks();
  vi.resetModules();
});

test('deduplicates running jobs, serializes galleries, continues after errors, and permits retry', async () => {
  const { queue, zipFolder, log, cached } = await loadQueue();
  const first = gallery(2);
  const second = gallery(3);
  const pending = Promise.withResolvers<void>();
  zipFolder.mockImplementationOnce(() => pending.promise);
  queue.addToZipQueue(first);
  queue.addToZipQueue(first);
  queue.addToZipQueue(second);
  expect(zipFolder).toHaveBeenCalledTimes(1);
  const status = (job: FolderHash) => queue.zipTaskStatus(job.folder, job.hash);
  expect(status(first)?.status).toBe('In Progress');
  expect(status(second)?.status).toBe('Queued');
  expect(queue.zipInProgress(second)).toBe(true);

  cached.value = true; // The second gallery's file exists once it is built.
  pending.reject(
    Object.assign(new Error('ENOSPC: disk full'), { code: 'ENOSPC' }),
  );
  await vi.waitFor(() => expect(status(second)?.status).toBe('Complete'));
  expect(status(first)).toMatchObject({
    status: 'Error',
    errorCode: 'NO_SPACE',
  });
  expect(queue.zipInProgress(first)).toBe(false);
  expect(log).toHaveBeenCalledWith(
    'error',
    expect.stringContaining('ENOSPC: disk full'),
  );

  cached.value = false;
  queue.addToZipQueue(first);
  cached.value = true;
  await vi.waitFor(() => expect(status(first)?.status).toBe('Complete'));
  expect(status(first)?.errorCode).toBeUndefined();
  expect(zipFolder).toHaveBeenCalledTimes(3);
});

test('a completed ZIP is reused without generating it again', async () => {
  const { queue, zipFolder } = await loadQueue(true);
  const { folder, hash } = gallery(2);
  queue.addToZipQueue(gallery(2));
  expect(queue.zipTaskStatus(folder, hash)?.status).toBe('Complete');
  expect(zipFolder).not.toHaveBeenCalled();
});

test('status is unknown for a ZIP that does not exist or an invalid ID', async () => {
  const missing = await loadQueue(false);
  const { folder, hash } = gallery(2);
  expect(missing.queue.zipTaskStatus(folder, hash)).toBeUndefined();
  const existing = await loadQueue(true);
  expect(existing.queue.zipTaskStatus(folder, '../x')).toBeUndefined();
});

test.each([
  ['ENOSPC', 'NO_SPACE'],
  ['EDQUOT', 'NO_SPACE'],
  ['EACCES', 'PERMISSION_DENIED'],
  ['EROFS', 'PERMISSION_DENIED'],
  ['ENOENT', 'FILE_MISSING'],
  ['EIO', 'ZIP_FAILED'],
])(
  'classifies %s without exposing server paths to clients',
  async (code, expected) => {
    const { queue } = await loadQueue();
    expect(
      queue.zipErrorCode(
        Object.assign(new Error('/private/media/file.cr3'), { code }),
      ),
    ).toBe(expected);
  },
);
