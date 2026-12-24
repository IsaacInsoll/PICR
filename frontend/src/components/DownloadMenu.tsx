import { Button, Menu } from '@mantine/core';
import { ChevronDownIcon, DownloadIcon } from '../PicrIcons';
import { useGenerateZip, useIsPreparing } from '../hooks/useGenerateZip';
import type { PicrFolder } from '@shared/types/picr';
import { useTranslation } from 'react-i18next';
import { SelectionMenuItem } from './FolderSelection';

/** The gallery's one download control: the whole folder, or chosen photos. */
export const DownloadMenu = ({ folder }: { folder: PicrFolder }) => {
  const { t } = useTranslation('gallery');
  const generateZip = useGenerateZip(folder);
  const preparing = useIsPreparing({ folder });

  if (!generateZip) return null;
  return (
    <Menu shadow="md" position="bottom-end">
      <Menu.Target>
        <Button
          leftSection={<DownloadIcon />}
          rightSection={<ChevronDownIcon />}
        >
          {t('download.button')}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<DownloadIcon />}
          disabled={preparing}
          onClick={() => void generateZip()}
        >
          {t('download.all')}
        </Menu.Item>
        <SelectionMenuItem folder={folder} />
      </Menu.Dropdown>
    </Menu>
  );
};
