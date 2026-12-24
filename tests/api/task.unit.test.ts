import { afterEach, expect, test, vi } from 'vitest';
import type { FolderPermissions } from '../../backend/types/FolderPermissions.js';

const loadTaskResolver = async (
  permissions: FolderPermissions,
  downloadId?: string,
) => {
  vi.resetModules();
  const folder = { id: 2 };
  const contextPermissions = vi.fn(async () => ({ folder, permissions }));
  const zipTaskStatus = vi.fn((_folder: unknown, id: string) =>
    id === 'known'
      ? { id: 'zip-task', name: 'Zip Clients', status: 'Queued' }
      : undefined,
  );
  const mediaScanTaskStatus = vi.fn(() => ({
    id: 'media-scan',
    name: 'Checking for new media…',
  }));
  const queueTaskStatus = vi.fn(() => ({
    id: 'media-import',
    name: 'Import Files and Generate Thumbnails',
    step: 0,
    totalSteps: 2,
  }));
  const postBootMaintenanceTaskStatus = vi.fn(() => ({
    id: 'image-dimension-backfill',
    name: 'Updating image dimensions',
    step: 1,
    totalSteps: 3,
  }));

  vi.doMock('../../backend/auth/contextPermissions.js', () => ({
    contextPermissions,
  }));
  vi.doMock('../../backend/helpers/zipQueue.js', () => ({
    zipTaskStatus,
  }));
  vi.doMock('../../backend/filesystem/mediaScanActivity.js', () => ({
    mediaScanTaskStatus,
  }));
  vi.doMock('../../backend/filesystem/fileQueue.js', () => ({
    queueTaskStatus,
  }));
  vi.doMock('../../backend/boot/postBootMaintenanceStatus.js', () => ({
    postBootMaintenanceTaskStatus,
  }));

  const { taskResolver } =
    await import('../../backend/graphql/queries/task.js');
  const result = await taskResolver(
    {},
    { folderId: 2, downloadId },
    {} as never,
    {} as never,
  );
  return {
    mediaScanTaskStatus,
    postBootMaintenanceTaskStatus,
    queueTaskStatus,
    zipTaskStatus,
    result,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

test('folder-scoped admins receive scan, import, and maintenance tasks', async () => {
  const result = await loadTaskResolver('Admin');

  expect(result.result).toEqual([
    expect.objectContaining({ id: 'media-scan' }),
    expect.objectContaining({ id: 'media-import' }),
    expect.objectContaining({ id: 'image-dimension-backfill' }),
  ]);
  expect(result.mediaScanTaskStatus).toHaveBeenCalledOnce();
  expect(result.queueTaskStatus).toHaveBeenCalledOnce();
  expect(result.postBootMaintenanceTaskStatus).toHaveBeenCalledOnce();
});

test('the general list never reveals ZIPs, because their ID allows a download', async () => {
  const result = await loadTaskResolver('View');

  expect(result.result).toEqual([]);
  expect(result.zipTaskStatus).not.toHaveBeenCalled();
  expect(result.mediaScanTaskStatus).not.toHaveBeenCalled();
  expect(result.queueTaskStatus).not.toHaveBeenCalled();
  expect(result.postBootMaintenanceTaskStatus).not.toHaveBeenCalled();
});

test('a client holding a download ID receives only that ZIP', async () => {
  const known = await loadTaskResolver('Admin', 'known');
  expect(known.result).toEqual([expect.objectContaining({ id: 'zip-task' })]);
  expect(known.zipTaskStatus).toHaveBeenCalledWith({ id: 2 }, 'known');

  const unknown = await loadTaskResolver('Admin', 'unknown');
  expect(unknown.result).toEqual([]);
});
