import { useCallback } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useMutation } from 'urql';
import { generateZipMutation } from '@shared/urql/mutations/generateZipMutation';
import type { PicrFolder } from '@shared/types/picr';
import {
  isPreparing,
  isSameZip,
  zipDownloadsAtom,
  type ZipDownload,
} from '../atoms/zipDownloadsAtom';
import {
  currentAdminPrincipal,
  currentAdminSessionGeneration,
} from '../helpers/adminSession';
import { getUUID } from '../helpers/getUUID';
import { publicLinkPasscodeVersion } from '../helpers/publicLinkPasscode';
import { clientKey } from '../urql/clientIdentity';
import { useCanDownload } from './useMe';

/**
 * Safe to read while rendering: a changed login or link remounts the page (see
 * `GraphqlClientProvider`).
 */
export const currentZipIdentity = () => {
  const uuid = getUUID();
  return clientKey(
    uuid
      ? { kind: 'link', uuid, passcodeVersion: publicLinkPasscodeVersion(uuid) }
      : {
          kind: 'admin',
          generation: currentAdminSessionGeneration(),
          principal: currentAdminPrincipal(),
        },
  );
};

/** Whether this visitor is already waiting for the same files. */
export const useIsPreparing = (
  request: Pick<ZipDownload, 'folder' | 'fileIds'>,
) =>
  isPreparing(useAtomValue(zipDownloadsAtom), {
    ...request,
    identity: currentZipIdentity(),
  });

let nextId = 1;

/**
 * Asks the server for a ZIP. `ZipDownloads` shows its progress, starts the
 * download, and reports failures (including a rejected request), so callers
 * have nothing further to handle.
 */
export const useRequestZip = () => {
  const setDownloads = useSetAtom(zipDownloadsAtom);
  const [, mutate] = useMutation(generateZipMutation);

  return useCallback(
    async ({ folder, fileIds }: Pick<ZipDownload, 'folder' | 'fileIds'>) => {
      const identity = currentZipIdentity();
      const { data } = await mutate({ folderId: folder.id, fileIds });
      if (identity !== currentZipIdentity()) return;
      const download: ZipDownload = {
        id: nextId++,
        folder: { id: folder.id, name: folder.name },
        fileIds,
        hash: data?.generateZip,
        failure: data ? undefined : {},
        identity,
      };
      setDownloads((list) => [
        ...list.filter((other) => !isSameZip(other, download)),
        download,
      ]);
    },
    [mutate, setDownloads],
  );
};

export const useGenerateZip = (folder: PicrFolder) => {
  const canDownload = useCanDownload();
  const requestZip = useRequestZip();
  if (!canDownload) return null;
  return (fileIds?: string[]) => requestZip({ folder, fileIds });
};
