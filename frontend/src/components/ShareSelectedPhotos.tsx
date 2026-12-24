import { Button, Group, Modal, Progress, Stack, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  canUseShareSheet,
  fetchFileWithProgress,
} from '../helpers/shareOrDownload';
import { ShareIcon } from '../PicrIcons';
import { imageURL } from '../helpers/imageURL';
import type { ViewFolderFile } from '@shared/files/sortFiles';

// The share sheet needs every original in memory at once. This limit is a
// conservative starting point; larger selections use the ZIP instead.
const shareBudget = 64 * 1024 * 1024;

const totalSize = (files: ViewFolderFile[]) =>
  files.reduce((total, file) => total + Number(file.fileSize), 0);

const canShare = (files: ViewFolderFile[]) =>
  canUseShareSheet() &&
  files.length > 0 &&
  files.every((file) => file.type === 'Image' && Number(file.fileSize) > 0) &&
  totalSize(files) <= shareBudget;

export const ShareSelectedPhotos = ({ files }: { files: ViewFolderFile[] }) => {
  const { t } = useTranslation('gallery');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{
    index: number;
    percent: number;
  }>();
  const [prepared, setPrepared] = useState<File[]>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const close = () => {
    controller.current?.abort();
    setProgress(undefined);
    setPrepared(undefined);
  };

  const prepare = async () => {
    const { signal } = (controller.current = new AbortController());
    const expected = totalSize(files);
    const batch: File[] = [];
    let bytes = 0;
    setError('');
    setProgress({ index: 1, percent: 0 });
    try {
      for (const file of files) {
        const index = batch.length + 1;
        const response = await fetch(imageURL(file, 'raw'), { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const photo = await fetchFileWithProgress(
          response,
          file.name,
          ({ received }) => {
            if (!signal.aborted)
              setProgress({
                index,
                percent: Math.min(100, (100 * (bytes + received)) / expected),
              });
          },
          shareBudget - bytes,
        );
        bytes += photo.size;
        batch.push(photo);
      }
      if (signal.aborted) return;
      if (!navigator.canShare({ files: batch }))
        throw new Error('These files cannot be shared');
      setPrepared(batch);
    } catch {
      if (!signal.aborted) setError(t('selection.shareFailed'));
    } finally {
      if (!signal.aborted) setProgress(undefined);
    }
  };

  // Must run directly from a tap: iOS rejects share() without one.
  const share = async () => {
    if (!prepared) return;
    try {
      await navigator.share({ files: prepared });
      close();
    } catch (e) {
      // Closing the share sheet, or a tap iOS did not accept, leaves the photos
      // ready so they do not have to be downloaded again.
      if (
        e instanceof DOMException &&
        (e.name === 'AbortError' || e.name === 'NotAllowedError')
      )
        return;
      close();
      setError(t('selection.shareFailed'));
    }
  };

  if (!canShare(files)) return null;
  const progressLabel = t('selection.shareProgress', {
    index: progress?.index ?? files.length,
    total: files.length,
  });
  return (
    <>
      <Button
        variant="default"
        leftSection={<ShareIcon />}
        onClick={() => void prepare()}
      >
        {t('selection.share')}
      </Button>
      {error ? (
        <Text size="sm" role="alert">
          {error}
        </Text>
      ) : null}
      <Modal
        opened={!!progress || !!prepared}
        onClose={close}
        title={t('selection.share')}
      >
        <Stack>
          {progress ? (
            <>
              <Text role="status">{progressLabel}</Text>
              <Progress value={progress.percent} aria-label={progressLabel} />
            </>
          ) : null}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t('selection.cancel')}
            </Button>
            <Button disabled={!prepared} onClick={() => void share()}>
              {t('download.saveToPhotos')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
};
