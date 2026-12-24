import type { ButtonProps } from '@mantine/core';
import { Button, Tooltip } from '@mantine/core';
import { copyToClipboard, publicURLFor } from '../../helpers/copyToClipboard';
import { notifications } from '@mantine/notifications';
import { ClipboardIcon } from '../../PicrIcons';
import { useBaseUrl } from '../../hooks/useMe';
import { useTranslation } from 'react-i18next';

export const CopyPublicLinkButton = ({
  disabled,
  hash,
  iconOnly = false,
  ...props
}: {
  disabled: boolean;
  hash?: string;
  iconOnly?: boolean;
} & ButtonProps) => {
  const { t } = useTranslation('admin');
  const baseUrl = useBaseUrl();
  const url = hash ? publicURLFor(baseUrl ?? '', hash) : undefined;
  const button = (
    <Button
      {...props}
      disabled={disabled || !url}
      leftSection={iconOnly ? undefined : <ClipboardIcon />}
      aria-label={iconOnly ? t('links.copy') : undefined}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!url) return;
        const copied = copyToClipboard(url);
        notifications.show({
          title: copied ? t('links.copied') : t('links.copyFailed'),
          message: url,
          color: copied ? undefined : 'red',
          icon: <ClipboardIcon />,
        });
      }}
    >
      {iconOnly ? <ClipboardIcon /> : t('links.copy')}
    </Button>
  );

  return iconOnly ? (
    <Tooltip label={t('links.copy')}>
      <span>{button}</span>
    </Tooltip>
  ) : (
    button
  );
};
