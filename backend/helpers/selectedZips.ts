import { statSync, utimesSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { picrConfig } from '../config/picrConfig.js';
import { log } from '../logger.js';

// Whole-folder ZIPs are a reusable cache. ZIPs of selected files are rarely
// requested twice, so they are deleted once nobody has used them for a while.
// The file's modification time records its last use, which means cleanup needs
// no other state and still works for files left behind by a restart.
export const selectedZipRetentionMs = 30 * 60 * 1000;

const selectedZipPattern = /^s-[a-f0-9]{64}$/;
export const isSelectedZip = (hash: string) => selectedZipPattern.test(hash);

const directory = () => join(picrConfig.cachePath, 'zip', 'selections');
export const selectedZipPath = (hash: string) =>
  join(directory(), `${hash}.zip`);

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

export const touchSelectedZip = (hash: string) => {
  try {
    const now = new Date();
    utimesSync(selectedZipPath(hash), now, now);
  } catch (error) {
    if (!isMissing(error))
      log('error', `Unable to mark ZIP ${hash} as used: ${String(error)}`);
  }
};

const transfers = new Map<string, number>();

/** Keeps the ZIP during a transfer. Call the result when the transfer ends. */
export const holdSelectedZip = (hash: string) => {
  transfers.set(hash, (transfers.get(hash) ?? 0) + 1);
  touchSelectedZip(hash);
  return () => {
    const remaining = (transfers.get(hash) ?? 1) - 1;
    if (remaining > 0) transfers.set(hash, remaining);
    else transfers.delete(hash);
    // An interrupted download gets the full retention period to resume.
    touchSelectedZip(hash);
  };
};

export const sweepSelectedZips = async (
  isBuilding: (hash: string) => boolean,
) => {
  let names: string[];
  try {
    names = await readdir(directory());
  } catch (error) {
    if (!isMissing(error))
      log('error', `Unable to clean up selected ZIPs: ${String(error)}`);
    return;
  }
  for (const name of names) {
    // Also matches `<hash>.zip.<uuid>.partial` left by an interrupted write.
    const hash = name.split('.')[0];
    if (!isSelectedZip(hash) || isBuilding(hash) || transfers.has(hash))
      continue;
    const path = join(directory(), name);
    try {
      if (statSync(path).mtimeMs < Date.now() - selectedZipRetentionMs)
        await rm(path, { force: true });
    } catch (error) {
      if (!isMissing(error))
        log('error', `Unable to remove selected ZIP ${path}: ${String(error)}`);
    }
  }
};
