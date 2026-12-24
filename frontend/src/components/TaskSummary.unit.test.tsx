import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type * as Urql from 'urql';
import galleryEnglish from '@shared/i18n/locales/en/gallery.json';
import {
  determinateTaskProgress,
  mediaTaskTranslationKey,
  TaskProgress,
  TaskSummary,
} from './TaskSummary.js';

const queryState = vi.hoisted(() => ({
  tasks: [] as {
    id: string;
    name: string;
    status: string;
    errorCode?: string;
  }[],
}));
vi.mock('urql', async (importOriginal) => ({
  ...(await importOriginal<typeof Urql>()),
  useQuery: () => [{ data: { tasks: queryState.tasks } }, vi.fn()],
}));
afterEach(() => {
  queryState.tasks = [];
});

const testI18n = createInstance();
await testI18n.init({
  lng: 'en',
  resources: { en: { gallery: galleryEnglish } },
});

const renderSummary = () =>
  renderToStaticMarkup(
    <I18nextProvider i18n={testI18n}>
      <MantineProvider>
        <TaskSummary folderId="2" />
      </MantineProvider>
    </I18nextProvider>,
  );

const renderProgress = (props: Parameters<typeof TaskProgress>[0]): string =>
  renderToStaticMarkup(
    <MantineProvider>
      <TaskProgress {...props} />
    </MantineProvider>,
  );

test('zero completed steps render determinate progress with an accessible label', () => {
  expect(determinateTaskProgress(0, 4)).toEqual({ step: 0, totalSteps: 4 });

  const html = renderProgress({
    name: 'Import files',
    step: 0,
    totalSteps: 4,
  });

  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Import files"');
  expect(html).toContain('aria-valuenow="0"');
  expect(html).toContain('0/4');
});

test('no tasks renders no empty panel', () => {
  expect(renderSummary()).not.toContain('mantine-Paper-root');
});

test('tasks without steps render the indeterminate loader', () => {
  expect(determinateTaskProgress(undefined, undefined)).toBeNull();

  const html = renderProgress({ name: 'Checking for new media' });

  expect(html).not.toContain('role="progressbar"');
  expect(html).toContain('mantine-Loader-root');
});

test('known backend task IDs select translated labels', () => {
  expect(mediaTaskTranslationKey('image-dimension-backfill')).toBe(
    'task.imageDimensionBackfill',
  );
  expect(mediaTaskTranslationKey('media-scan')).toBe('task.mediaScan');
  expect(mediaTaskTranslationKey('media-import')).toBe('task.mediaImport');
  expect(mediaTaskTranslationKey('zip-task')).toBeNull();
});
