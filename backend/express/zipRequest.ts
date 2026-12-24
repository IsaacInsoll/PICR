import type { Request, Response } from 'express';
import { zipPath } from '../helpers/zip.js';
import { holdSelectedZip, isSelectedZip } from '../helpers/selectedZips.js';
import { existsSync } from 'node:fs';
import { zipInProgress } from '../helpers/zipQueue.js';
import { dbFolderForId } from '../db/picrDb.js';
import { log } from '../logger.js';

export const zipRequest = async (
  req: Request<{ folderId: number; hash: string; filename: string }>,
  res: Response,
) => {
  const { folderId, hash } = req.params;
  const selected = isSelectedZip(hash);
  if (!selected && !/^[a-f0-9]{64}$/.test(hash)) {
    res.set('Cache-Control', 'no-store');
    res.sendStatus(400);
    return;
  }
  const folder = await dbFolderForId(folderId);
  if (!folder) {
    res.sendStatus(404);
    return;
  }
  const zPath = zipPath({ folder, hash });
  if (zipInProgress({ folder, hash })) {
    res.set('Cache-Control', 'no-store');
    res.set('Retry-After', '2');
    res.sendStatus(503);
    return;
  }
  if (!existsSync(zPath)) {
    res.set('Cache-Control', 'no-store');
    res.sendStatus(404);
    return;
  }
  const release = selected ? holdSelectedZip(hash) : undefined;
  // Selected ZIPs are temporary and belong to one requester, so shared caches
  // must not keep them. Both kinds support range requests, so a large folder
  // download resumes after a lost connection. A selection may start again: its
  // modification time records last use, which fails a client's If-Range check.
  res.set(
    'Cache-Control',
    selected ? 'private, no-cache' : 'public, max-age=31536000, immutable',
  );
  res.sendFile(zPath, (error?: Error) => {
    release?.();
    if (!error) return;
    log(
      'error',
      `ZIP download failed for folder ${folderId} (${hash}): ${String(error)}`,
    );
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.removeHeader('Cache-Control');
    res.set('Cache-Control', 'no-store');
    res.sendStatus(500);
  });
};
