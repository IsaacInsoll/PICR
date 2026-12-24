import { MantineProvider } from '@mantine/core';
import { createInstance } from 'i18next';
import { createStore, Provider } from 'jotai';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, expect, test, vi } from 'vitest';
import type * as Urql from 'urql';
import galleryEnglish from '@shared/i18n/locales/en/gallery.json';
import {
  isPreparing,
  isSameZip,
  zipDownloadsAtom,
  type ZipDownload,
} from '../atoms/zipDownloadsAtom';
import { ZipDownloads } from './ZipDownloads';

const query = vi.hoisted(() => ({ result: {} as object }));
vi.mock('urql', async (importOriginal) => ({
  ...(await importOriginal<typeof Urql>()),
  useQuery: () => [query.result, vi.fn()],
  useMutation: () => [{}, vi.fn()],
}));
vi.mock('../helpers/shareOrDownload', () => ({ anchorDownload: vi.fn() }));
vi.mock('../hooks/useGenerateZip', () => ({
  currentZipIdentity: () => 'link:mine:0',
  useRequestZip: () => vi.fn(),
}));

const i18n = createInstance();
await i18n.init({
  lng: 'en',
  resources: { en: { gallery: galleryEnglish } },
});

const download: ZipDownload = {
  id: 1,
  folder: { id: '2', name: 'Wedding' },
  hash: 'a'.repeat(64),
  identity: 'link:mine:0',
};
const render = (change: Partial<ZipDownload> = {}) => {
  const store = createStore();
  store.set(zipDownloadsAtom, [{ ...download, ...change }]);
  return renderToStaticMarkup(
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <ZipDownloads />
        </MantineProvider>
      </I18nextProvider>
    </Provider>,
  );
};

beforeEach(() => {
  query.result = {};
});

test('a ZIP being built shows its translated progress', () => {
  query.result = {
    data: { tasks: [{ status: 'In Progress', step: 1, totalSteps: 4 }] },
  };
  const html = render();
  expect(html).toContain('Preparing Wedding');
  expect(html).toContain('1/4');
});

test('a dropped connection keeps waiting instead of failing', () => {
  query.result = { error: { networkError: new Error(), graphQLErrors: [] } };
  expect(render()).not.toContain(galleryEnglish.download.failed);
});

test.each([
  ['NO_SPACE', galleryEnglish.download.zipError.noSpace],
  ['FUTURE_ERROR', galleryEnglish.download.zipError.generic],
])('a %s failure shows a safe reason and Retry', (errorCode, reason) => {
  const html = render({ failure: { code: errorCode } });
  expect(html).toContain('Wedding');
  expect(html).toContain(reason);
  expect(html).toContain(galleryEnglish.error.retry);
  expect(html).not.toContain('role="status"');
});

test('a failed ZIP no longer counts as being prepared, so it can be requested again', () => {
  const { folder, identity } = download;
  const request = { folder, identity };
  expect(isPreparing([download], request)).toBe(true);
  expect(isPreparing([{ ...download, failure: {} }], request)).toBe(false);
});

test('a ZIP requested under another link or login is not shown', () => {
  expect(render({ identity: 'link:other:0' })).not.toContain('Wedding');
});

test('a ZIP left behind by another login does not block this one', () => {
  const { folder } = download;
  expect(isPreparing([download], { folder, identity: 'admin:2:1' })).toBe(
    false,
  );
});

test('requests match by folder and files, in any order', () => {
  const { folder, identity } = download;
  const ids = (...fileIds: string[]) => ({ folder, identity, fileIds });
  const whole = { folder, identity };
  expect(isSameZip(ids('1', '2'), ids('2', '1'))).toBe(true);
  expect(isSameZip(whole, whole)).toBe(true);
  expect(isSameZip(whole, ids('1'))).toBe(false);
  expect(isSameZip(ids('1', '2'), ids('1', '3'))).toBe(false);
});
