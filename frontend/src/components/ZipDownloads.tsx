import { useCallback, useEffect, useState } from 'react';
import { useAtom } from 'jotai';
import { useQuery } from 'urql';
import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { zipStatusQuery } from '@shared/urql/queries/taskQuery';
import { zipDownloadsAtom, type ZipDownload } from '../atoms/zipDownloadsAtom';
import { withBasePath } from '../helpers/baseHref';
import { anchorDownload } from '../helpers/shareOrDownload';
import { currentZipIdentity, useRequestZip } from '../hooks/useGenerateZip';
import { TaskProgress } from './TaskSummary';

/** Progress, errors and delivery for every ZIP this browser has requested. */
export const ZipDownloads = () => {
  const [downloads, setDownloads] = useAtom(zipDownloadsAtom);
  const remove = useCallback(
    (id: number) =>
      setDownloads((list) => list.filter((other) => other.id !== id)),
    [setDownloads],
  );
  const fail = useCallback(
    (id: number, code?: string | null) =>
      setDownloads((list) =>
        list.map((other) =>
          other.id === id ? { ...other, failure: { code } } : other,
        ),
      ),
    [setDownloads],
  );
  const identity = currentZipIdentity();
  const mine = downloads.filter((download) => download.identity === identity);
  if (!mine.length) return null;
  return (
    <Stack gap="xs" p="xs">
      {mine.map((download) =>
        download.hash && !download.failure ? (
          <PendingZip
            key={download.id}
            download={download}
            hash={download.hash}
            onRemove={remove}
            onFail={fail}
          />
        ) : (
          <ZipError key={download.id} download={download} onRemove={remove} />
        ),
      )}
    </Stack>
  );
};

const queryContext = { suspense: false };
// Effects can run twice for one download (React strict mode).
const delivered = new WeakSet<ZipDownload>();

const PendingZip = ({
  download,
  hash,
  onRemove,
  onFail,
}: {
  download: ZipDownload;
  hash: string;
  onRemove: (id: number) => void;
  onFail: (id: number, code?: string | null) => void;
}) => {
  const { t } = useTranslation('gallery');
  const { id, folder } = download;
  const [{ data, error }, requery] = useQuery({
    query: zipStatusQuery,
    variables: { folderId: folder.id, downloadId: hash },
    requestPolicy: 'network-only',
    context: queryContext,
  });
  const task = data?.tasks[0];
  const complete = task?.status === 'Complete';
  // A dropped connection is not a failure: keep polling until it returns.
  const failed =
    task?.status === 'Error' ||
    !!error?.graphQLErrors.length ||
    (!!data && !task);

  useEffect(() => {
    if (complete || failed) return;
    const timer = setInterval(
      () => requery({ requestPolicy: 'network-only' }),
      1000,
    );
    return () => clearInterval(timer);
  }, [complete, failed, requery]);

  useEffect(() => {
    if (!complete) return;
    if (!delivered.has(download)) {
      delivered.add(download);
      const filename = `${folder.name || 'Gallery'}.zip`;
      anchorDownload(
        withBasePath(
          `/zip/${folder.id}/${hash}/${encodeURIComponent(filename)}`,
        ),
        filename,
      );
    }
    onRemove(id);
  }, [complete, download, folder.id, folder.name, hash, id, onRemove]);

  const errorCode = task?.errorCode;
  useEffect(() => {
    if (failed) onFail(id, errorCode);
  }, [failed, errorCode, id, onFail]);

  const label = t('download.preparing', { name: folder.name });
  return (
    <Group gap="sm" role="status">
      <Text size="sm">{label}</Text>
      <TaskProgress
        name={label}
        step={task?.step}
        totalSteps={task?.totalSteps}
      />
    </Group>
  );
};

const ZipError = ({
  download,
  onRemove,
}: {
  download: ZipDownload;
  onRemove: (id: number) => void;
}) => {
  const { t } = useTranslation('gallery');
  const requestZip = useRequestZip();
  const [retrying, setRetrying] = useState(false);
  const reasons: Record<string, string> = {
    NO_SPACE: t('download.zipError.noSpace'),
    PERMISSION_DENIED: t('download.zipError.permissionDenied'),
    FILE_MISSING: t('download.zipError.fileMissing'),
  };
  const retry = async () => {
    setRetrying(true);
    await requestZip(download); // Replaces this entry, whatever the outcome.
    setRetrying(false);
  };
  return (
    <Alert
      color="red"
      title={t('download.failed')}
      withCloseButton
      closeButtonLabel={t('error.closeWarning')}
      onClose={() => onRemove(download.id)}
    >
      <Text size="sm">{download.folder.name}</Text>
      <Text size="sm">
        {reasons[download.failure?.code ?? ''] ??
          t('download.zipError.generic')}
      </Text>
      <Button
        mt="xs"
        size="compact-sm"
        variant="default"
        loading={retrying}
        onClick={() => void retry()}
      >
        {t('error.retry')}
      </Button>
    </Alert>
  );
};
