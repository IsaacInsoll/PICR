import { ActionIcon, Button, Group, Modal, Text, Tooltip } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { useRef, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { useTranslation } from 'react-i18next';
import styles from './PublicLinkQrButton.module.css';
import { ClipboardIcon, DownloadIcon, QrIcon } from '../../PicrIcons';

// Maximum byte-mode payload at QR error correction level L. The editor can preview unsaved IDs.
const maxQrBytes = 2953;

export const PublicLinkQrButton = ({
  url,
  unsaved = false,
  inEditorFooter = false,
}: {
  url?: string;
  unsaved?: boolean;
  inEditorFooter?: boolean;
}) => {
  const [opened, { open, close }] = useDisclosure(false);
  const { t } = useTranslation('admin');
  const label = t('links.viewQr');
  const canEncode = !!url && new TextEncoder().encode(url).length <= maxQrBytes;

  return (
    <>
      <Tooltip label={label}>
        <ActionIcon
          variant={inEditorFooter ? 'filled' : 'subtle'}
          size={inEditorFooter ? 'input-sm' : 'sm'}
          aria-label={label}
          disabled={!canEncode}
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
        >
          <QrIcon size={16} />
        </ActionIcon>
      </Tooltip>
      {opened && canEncode ? (
        <Modal
          opened
          onClose={close}
          centered
          size="xs"
          title={label}
          closeButtonProps={{ 'aria-label': t('common.close') }}
        >
          <QrImage url={url} unsaved={unsaved} />
        </Modal>
      ) : null}
    </>
  );
};

const QrImage = ({ url, unsaved }: { url: string; unsaved: boolean }) => {
  const { t } = useTranslation('admin');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [copyResult, setCopyResult] = useState<'copied' | 'failed'>();
  const canCopy =
    'clipboard' in navigator &&
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator.clipboard.write === 'function';

  const copyImage = async () => {
    const image = canvas.current;
    if (!image) return;
    try {
      // Start the clipboard write during the click, even if PNG encoding takes longer.
      const png = new Promise<Blob>((resolve, reject) => {
        image.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(new Error('PNG encoding failed')),
          'image/png',
        );
      });
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': png }),
      ]);
      setCopyResult('copied');
    } catch {
      setCopyResult('failed');
    }
  };

  const saveImage = () => {
    if (!canvas.current) return;
    const anchor = document.createElement('a');
    anchor.href = canvas.current.toDataURL('image/png');
    anchor.download = (url.split('/').pop() || 'gallery') + '-qr.png';
    anchor.click();
  };

  return (
    <>
      <QRCodeCanvas
        ref={canvas}
        className={styles.code}
        value={url}
        level="L"
        size={1024}
        style={{ width: 'min(100%, 256px)', height: 'auto' }}
        marginSize={4}
        aria-label={t('links.viewQr')}
      />
      <Text className={styles.url} dir="ltr">
        {url}
      </Text>
      {unsaved && (
        <Text size="xs" mt="sm" ta="center" c="orange">
          {t('links.qrUnsaved')}
        </Text>
      )}
      <Group justify="center" gap="xs" mt="sm">
        <Button
          size="compact-sm"
          variant="subtle"
          leftSection={<ClipboardIcon size={16} />}
          disabled={!canCopy}
          onClick={() => void copyImage()}
        >
          {t('links.qrCopy')}
        </Button>
        <Button
          size="compact-sm"
          variant="subtle"
          leftSection={<DownloadIcon size={16} />}
          onClick={saveImage}
        >
          {t('links.qrSave')}
        </Button>
      </Group>
      <Text size="xs" ta="center" role="status">
        {!canCopy || copyResult === 'failed'
          ? t('links.qrCopyUnavailable')
          : copyResult === 'copied'
            ? t('security.copied')
            : null}
      </Text>
    </>
  );
};
