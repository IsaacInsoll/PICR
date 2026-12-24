import type { FolderHash } from './zip.js';
import { zipFolder, zipPath } from './zip.js';
import {
  isSelectedZip,
  selectedZipRetentionMs,
  sweepSelectedZips,
  touchSelectedZip,
} from './selectedZips.js';
import { existsSync } from 'node:fs';
import type { Task } from '@shared/gql/graphql.js';
import type { FolderFields } from '../db/picrDb.js';
import { log } from '../logger.js';

interface ZipQueueItem {
  hash: string;
  status: 'Queued' | 'In Progress' | 'Error';
  //only relevant if status=inprogress
  filesDone?: number;
  filesTotal?: number;
  errorCode?: string;
  failedAt?: number;
}

const zipQueue = new Map<string, ZipQueueItem>();
const pending: FolderHash[] = [];
let running = false;

export const addToZipQueue = (folderHash: FolderHash) => {
  // already in progress (maybe a double tap of download button?)
  if (zipInProgress(folderHash)) {
    log('info', `ZIP already in progress for folder ${folderHash.folder.id}`);
    return;
  }
  //check if file exists and 'instant finish' if it already exists
  const zPath = zipPath(folderHash);
  if (existsSync(zPath)) {
    log(
      'info',
      `Returning existing ZIP file for folder ${folderHash.folder.id}`,
    );
    zipQueue.delete(folderHash.key);
    if (isSelectedZip(folderHash.hash)) touchSelectedZip(folderHash.hash);
  } else {
    log('info', `Queueing ZIP generation for folder ${folderHash.folder.id}`);
    zipQueue.set(folderHash.key, {
      status: 'Queued',
      hash: folderHash.hash,
    });
    pending.push(folderHash);
    void drainZipQueue();
  }
};

// Serialize ZIP assembly and disk writes on modest self-hosted hardware.
const drainZipQueue = async () => {
  if (running) return;
  running = true;
  try {
    let folderHash: FolderHash | undefined;
    while ((folderHash = pending.shift())) {
      updateZipQueue(folderHash, { status: 'In Progress' });
      try {
        await zipFolder(folderHash);
        zipQueue.delete(folderHash.key);
      } catch (error) {
        const errorCode = zipErrorCode(error);
        updateZipQueue(folderHash, {
          status: 'Error',
          errorCode,
          failedAt: Date.now(),
        });
        log(
          'error',
          `🗜️ ZIP failed for folder ${folderHash.folder.id} (${folderHash.hash}) [${errorCode}]: ${String(error)}`,
        );
      }
    }
  } finally {
    running = false;
  }
};

export const zipErrorCode = (error: unknown): string => {
  const code =
    error instanceof Error && 'code' in error ? error.code : undefined;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'NO_SPACE';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return 'PERMISSION_DENIED';
  if (code === 'ENOENT') return 'FILE_MISSING';
  return 'ZIP_FAILED';
};

export const updateZipQueue = (
  folderHash: FolderHash,
  item: Partial<ZipQueueItem>,
) => {
  const current = zipQueue.get(folderHash.key);
  if (!current) throw new Error(`ZIP task ${folderHash.key} was not queued`);
  zipQueue.set(folderHash.key, { ...current, ...item });
};

export const zipTaskStatus = (
  folder: FolderFields,
  hash: string,
): Task | undefined => {
  if (!isSelectedZip(hash) && !/^[a-f0-9]{64}$/.test(hash)) return;
  const id = folder.id + hash;
  const name = 'Zip ' + folder.name;
  const item = zipQueue.get(id);
  if (item)
    return {
      id,
      name,
      status: item.status,
      step: item.filesDone,
      totalSteps: item.filesTotal,
      errorCode: item.errorCode,
    };
  // Finished ZIPs leave the queue: the file itself records completion, so a
  // client that was asleep or lived through a restart still gets its download.
  if (existsSync(zipPath({ folder, hash })))
    return { id, name, status: 'Complete' };
};

export const zipInProgress = (
  folderHash: Pick<FolderHash, 'hash' | 'folder'>,
) => {
  const status = zipQueue.get(folderHash.folder.id + folderHash.hash)?.status;
  return status === 'Queued' || status === 'In Progress';
};

const cleanUpZips = async () => {
  const oldest = Date.now() - selectedZipRetentionMs;
  zipQueue.forEach((item, key) => {
    if (item.failedAt && item.failedAt < oldest) zipQueue.delete(key);
  });
  const building = new Set([...zipQueue.values()].map(({ hash }) => hash));
  await sweepSelectedZips((hash) => building.has(hash));
};

export const startZipCleanup = () => {
  void cleanUpZips();
  setInterval(() => void cleanUpZips(), 5 * 60 * 1000).unref();
};
