import useMeasure from 'react-use-measure';
import {
  ActionIcon,
  Button,
  Checkbox,
  Group,
  Menu,
  RollingNumber,
  Text,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewFolder, ViewFolderFile } from '@shared/files/sortFiles';
import { useGenerateZip, useIsPreparing } from '../hooks/useGenerateZip';
import {
  CheckIcon,
  CircleCheckIcon,
  CloseIcon,
  DownloadIcon,
  EyeIcon,
} from '../PicrIcons';
import type { PicrFolder } from '@shared/types/picr';
import { useIsMobile } from '../hooks/useIsMobile';
import { ZipDownloads } from './ZipDownloads';
import styles from './FolderSelection.module.css';
import './picks.css';
import { PickStack } from './PickStack';
import { ShareSelectedPhotos } from './ShareSelectedPhotos';
import { pickRange } from '../helpers/pickRange';
import { getBaseHrefPathname } from '../helpers/baseHref';

function read(key: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    return undefined;
  }
}
/** Files in the order shown, which is what a shift-click range follows. */
type VisibleFiles = readonly { id: string }[];
interface Selection {
  active: boolean;
  review: boolean;
  /** Pass the visible files to extend from the last pick (shift-click). */
  toggle: (id: string, extendThrough?: VisibleFiles) => void;
  switchMode: () => void;
  switchView: () => void;
  clear: () => void;
}
interface Picks {
  ids: ReadonlySet<string>;
  /** Picks that are still in the folder, in folder order. */
  fileIds: string[];
  count: number;
  undo: (() => void) | undefined;
}
// Two contexts, because every pick re-renders everything that reads the picks.
// The gallery and its tiles read only the first: redrawing hundreds of photos
// for each tap takes over a second on a slow phone.
const SelectionContext = createContext<Selection | null>(null);
export const PicksContext = createContext<Picks>({
  ids: new Set(),
  fileIds: [],
  count: 0,
  undo: undefined,
});
/** The mode and its actions; null where selection is unavailable. */
export const useFolderSelection = () => useContext(SelectionContext);
/** Re-renders on every pick, so keep it in small components. */
export const usePicks = () => useContext(PicksContext);

/**
 * Holds one visitor's picks for one folder. Mount it with a `key` made of the
 * same owner and folder. `enabled` hides selection without losing its state.
 */
export function SelectionProvider({
  owner,
  folderId,
  files,
  enabled,
  children,
}: {
  owner: string;
  folderId: string;
  files: ViewFolderFile[];
  enabled: boolean;
  children: ReactNode;
}) {
  const key = JSON.stringify([
    'picr.selection',
    getBaseHrefPathname(),
    owner,
    folderId,
  ]);
  const [ids, setIds] = useState(() => read(key) ?? []);
  const [active, setActive] = useState(false);
  const [review, setReview] = useState(false);
  const [cleared, setCleared] = useState<string[]>([]);
  const storageWritable = useRef(true);
  const scroll = useRef(0);
  const lastToggled = useRef<string>(undefined);
  // Lets the actions see the latest picks without changing on every pick.
  const latestIds = useRef(ids);
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === key || e.key === null) {
        latestIds.current = read(key) ?? [];
        setIds(latestIds.current);
        setCleared([]);
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  // The offer to undo is only for a slip just made.
  useEffect(() => {
    if (!cleared.length) return;
    const timer = setTimeout(() => setCleared([]), 10_000);
    return () => clearTimeout(timer);
  }, [cleared]);
  const save = useCallback(
    (update: (old: string[]) => string[]) => {
      const memory = latestIds.current;
      const next = update(
        storageWritable.current ? (read(key) ?? memory) : memory,
      );
      try {
        if (next.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
      } catch {
        storageWritable.current = false;
        /* Keep picks in memory when storage is unavailable. */
      }
      latestIds.current = next;
      setIds(next);
    },
    [key],
  );
  const selection = useMemo<Selection>(() => {
    const leaveReview = () => {
      setReview(false);
      requestAnimationFrame(() => window.scrollTo(0, scroll.current));
    };
    return {
      active,
      review,
      toggle(id, extendThrough) {
        const changed = extendThrough
          ? pickRange(
              extendThrough.map((file) => file.id),
              lastToggled.current,
              id,
            )
          : [id];
        lastToggled.current = id;
        setCleared([]);
        // The whole range follows the clicked file: all picked, or all unpicked.
        save((old) =>
          old.includes(id)
            ? old.filter((other) => !changed.includes(other))
            : [...new Set([...old, ...changed])],
        );
      },
      switchMode() {
        if (review) leaveReview();
        setActive(!active);
      },
      switchView() {
        if (review) leaveReview();
        else {
          scroll.current = window.scrollY;
          setReview(true);
          window.scrollTo(0, 0);
        }
      },
      clear() {
        lastToggled.current = undefined;
        setCleared(latestIds.current);
        save(() => []);
        if (review) leaveReview();
      },
    };
  }, [active, review, save]);
  const picks = useMemo<Picks>(() => {
    const picked = new Set(ids);
    const fileIds = files.map((file) => file.id).filter((id) => picked.has(id));
    return {
      ids: picked,
      fileIds,
      count: fileIds.length,
      undo: cleared.length
        ? () => {
            save((old) => [...new Set([...old, ...cleared])]);
            setCleared([]);
          }
        : undefined,
    };
  }, [ids, files, cleared, save]);
  return (
    <SelectionContext.Provider value={enabled ? selection : null}>
      <PicksContext.Provider value={picks}>{children}</PicksContext.Provider>
    </SelectionContext.Provider>
  );
}
/** Starts selection mode, then becomes the download for what was picked. */
export function SelectionMenuItem({ folder }: { folder: PicrFolder }) {
  const s = useFolderSelection();
  const { count } = usePicks();
  const { t } = useTranslation('gallery');
  const { busy, download } = useDownloadSelected(folder);
  if (!s) return null;
  if (s.active)
    return (
      <Menu.Item
        leftSection={<CircleCheckIcon />}
        disabled={!count || busy}
        onClick={() => void download()}
      >
        {t('selection.download')}
      </Menu.Item>
    );
  return (
    <Menu.Item leftSection={<CircleCheckIcon />} onClick={s.switchMode}>
      {count
        ? t('selection.chooseAgain', { total: count })
        : t('selection.choose')}
    </Menu.Item>
  );
}
/** A round pick button over a photo. The rest of the photo still opens it. */
export function PickTile(props: PickButtonProps) {
  const selection = useFolderSelection();
  if (!selection?.active || selection.review) return null;
  return <PickTileState {...props} toggle={selection.toggle} />;
}
interface PickButtonProps {
  id: string;
  name: string;
  files: VisibleFiles;
  borderRadius: number;
}
type PickTileProps = PickButtonProps & Pick<Selection, 'toggle'>;
// Every tile checks its own state on a pick, but only a changed one redraws.
const PickTileState = ({ id, ...props }: PickTileProps) => (
  <PickButton {...props} id={id} checked={usePicks().ids.has(id)} />
);
const PickButton = memo(function PickButton({
  id,
  name,
  files,
  borderRadius,
  toggle,
  checked,
}: PickTileProps & { checked: boolean }) {
  const { t } = useTranslation('gallery');
  return (
    <div
      className="picr-pick-tile"
      data-picked={checked}
      style={{ borderRadius }}
    >
      <button
        type="button"
        aria-label={t('selection.pick', { name })}
        aria-pressed={checked}
        onClick={(event) => {
          event.stopPropagation();
          toggle(id, event.shiftKey ? files : undefined);
        }}
      >
        <span>{checked && <CheckIcon />}</span>
      </button>
    </div>
  );
});
type PickCheckboxProps = Omit<PickButtonProps, 'borderRadius'>;
export function PickCheckbox(props: PickCheckboxProps) {
  const selection = useFolderSelection();
  if (!selection?.active) return null;
  return <PickCheckboxState {...props} toggle={selection.toggle} />;
}
type PickCheckboxStateProps = PickCheckboxProps & Pick<Selection, 'toggle'>;
const PickCheckboxState = ({ id, ...props }: PickCheckboxStateProps) => (
  <PickCheckboxInput {...props} id={id} checked={usePicks().ids.has(id)} />
);
const PickCheckboxInput = memo(function PickCheckboxInput({
  id,
  name,
  files,
  toggle,
  checked,
}: PickCheckboxStateProps & { checked: boolean }) {
  const { t } = useTranslation('gallery');
  return (
    <Checkbox
      checked={checked}
      aria-label={t('selection.pick', { name })}
      onChange={({ nativeEvent }) =>
        toggle(
          id,
          nativeEvent instanceof MouseEvent && nativeEvent.shiftKey
            ? files
            : undefined,
        )
      }
    />
  );
});

/**
 * Fixed to the bottom of the screen, within thumb reach. The bar belongs to
 * selection mode: leaving it returns to the plain gallery and keeps the picks.
 * ZIP progress stays either way.
 */
export function SelectionDock({ folder }: { folder?: ViewFolder }) {
  const [ref, { height }] = useMeasure({ offsetSize: true });
  return (
    <>
      {/* Lets the end of the page scroll clear of the dock. */}
      <div style={{ height }} />
      <div ref={ref} className={styles.dock}>
        <ZipDownloads />
        {folder ? <SelectionBar folder={folder} /> : null}
      </div>
    </>
  );
}

/** The current picks as a download, shared by the bar and the menus. */
function useDownloadSelected(folder: PicrFolder) {
  const { fileIds } = usePicks();
  const generateZip = useGenerateZip(folder);
  const preparing = useIsPreparing({ folder, fileIds });
  const [requesting, setRequesting] = useState(false);
  return {
    busy: requesting || preparing,
    download: async () => {
      setRequesting(true);
      await generateZip?.(fileIds);
      setRequesting(false);
    },
  };
}

function SelectionBar({ folder }: { folder: ViewFolder }) {
  const s = useFolderSelection();
  const picks = usePicks();
  const { t } = useTranslation('gallery');
  const isMobile = useIsMobile();
  const { busy, download } = useDownloadSelected(folder);
  if (!s?.active) return null;

  const files = folder.files.filter((file) => picks.ids.has(file.id));
  const byId = new Map(files.map((file) => [file.id, file]));
  const inPickOrder = [...picks.ids].flatMap((id) => byId.get(id) ?? []);
  const ofTotal = t('selection.ofTotal', { total: folder.files.length });
  const viewLabel = s.review ? t('selection.all') : t('selection.view');
  const view = {
    variant: s.review ? 'light' : 'default',
    disabled: !picks.count && !s.review,
    onClick: s.switchView,
  };
  return (
    <Group className={styles.bar} px="md" py="xs" gap="xs">
      <PickStack files={inPickOrder} />
      <div className={styles.summary}>
        <VisuallyHidden role="status">{`${picks.count} ${ofTotal}`}</VisuallyHidden>
        <div className={styles.count} aria-hidden>
          <RollingNumber value={picks.count} animationDuration={350} />
          <Text span size="sm" fw={500} opacity={0.8}>
            {ofTotal}
          </Text>
        </div>
        {picks.undo ? (
          <Button
            className={styles.clear}
            variant="subtle"
            size="compact-sm"
            onClick={picks.undo}
          >
            {t('selection.undo')}
          </Button>
        ) : picks.count ? (
          <Button
            className={styles.clear}
            variant="subtle"
            size="compact-sm"
            onClick={s.clear}
          >
            {isMobile ? t('selection.clear') : t('selection.clearShort')}
          </Button>
        ) : null}
      </div>
      <Group gap="xs" className={styles.actions}>
        {isMobile ? (
          <ActionIcon size={36} aria-label={viewLabel} {...view}>
            <EyeIcon />
          </ActionIcon>
        ) : (
          <Button leftSection={<EyeIcon />} {...view}>
            {viewLabel}
          </Button>
        )}
        <ShareSelectedPhotos files={files} />
        <Button
          className={styles.download}
          leftSection={<DownloadIcon />}
          aria-label={t('selection.download')}
          disabled={!picks.count}
          loading={busy}
          onClick={() => void download()}
        >
          {t('download.button')}
        </Button>
      </Group>
      <Tooltip label={t('selection.done')} withArrow>
        <ActionIcon
          className={styles.done}
          size={36}
          variant="subtle"
          c="inherit"
          aria-label={t('selection.done')}
          onClick={s.switchMode}
        >
          <CloseIcon size={20} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
