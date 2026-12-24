import { atom } from 'jotai';
import type { PicrFolder } from '@shared/types/picr';

/** A ZIP this browser asked for, kept until its download starts. */
export interface ZipDownload {
  id: number;
  folder: Pick<PicrFolder, 'id' | 'name'>;
  /** The chosen files, or undefined for the whole folder. */
  fileIds?: string[];
  /** Undefined when the server did not accept the request. */
  hash?: string;
  /** Set once the ZIP has failed; `code` is the server's `Task.errorCode`. */
  failure?: { code?: string | null };
  /** Who asked: a ZIP is never delivered under another login or link. */
  identity: string;
}

export const zipDownloadsAtom = atom<ZipDownload[]>([]);

type ZipRequest = Pick<ZipDownload, 'folder' | 'fileIds' | 'identity'>;

/** Whether the same visitor is already waiting for the same files. */
export const isPreparing = (downloads: ZipDownload[], request: ZipRequest) =>
  downloads.some(
    (download) => !download.failure && isSameZip(download, request),
  );

/** Whether both requests are from the same visitor for the same files. */
export const isSameZip = (a: ZipRequest, b: ZipRequest) =>
  a.identity === b.identity &&
  a.folder.id === b.folder.id &&
  sameFiles(a.fileIds, b.fileIds);

const sameFiles = (a?: string[], b?: string[]) => {
  if (!a || !b) return a === b;
  const other = new Set(b);
  return a.length === other.size && a.every((id) => other.has(id));
};
