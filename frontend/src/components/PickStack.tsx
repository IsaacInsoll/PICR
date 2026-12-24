import type { ViewFolderFile } from '@shared/files/sortFiles';
import { thumbnailUrlForWidth } from '../helpers/thumbnailVariantImages';
import { useThumbnailVariants } from '../hooks/useMe';
import styles from './FolderSelection.module.css';

const visiblePicks = 3;

/** A decorative pile of the latest picks; each new one drops on top. */
export const PickStack = ({ files }: { files: ViewFolderFile[] }) => {
  const variants = useThumbnailVariants();
  const latest = files
    .filter((file) => file.type !== 'File')
    .slice(-visiblePicks);
  if (!latest.length) return null;
  return (
    <div className={styles.stack} data-size={latest.length} aria-hidden>
      {latest.map((file) => (
        <div key={file.id} className={styles.stackItem}>
          <img
            src={thumbnailUrlForWidth(file, 80, variants)}
            alt=""
            draggable={false}
          />
        </div>
      ))}
    </div>
  );
};
