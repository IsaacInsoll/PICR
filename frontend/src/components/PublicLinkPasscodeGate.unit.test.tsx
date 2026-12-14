import { MantineProvider } from '@mantine/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type * as Urql from 'urql';
import galleryEnglish from '@shared/i18n/locales/en/gallery.json';
import { PublicLinkAccessStatus } from '@shared/gql/graphql';
import { usePublicLinkPasscodeGate } from './PublicLinkPasscodeGate.js';

// Some imported modules read browser globals when they load.
const sessionStorageValues = vi.hoisted(() => new Map<string, string>());
const browser = vi.hoisted(() => {
  const window = {
    location: { pathname: '/s/link-a/1' },
    sessionStorage: {
      getItem: (key: string) => sessionStorageValues.get(key) ?? null,
      setItem: (key: string, value: string) =>
        sessionStorageValues.set(key, value),
      removeItem: (key: string) => sessionStorageValues.delete(key),
    },
  };
  const document = { baseURI: 'http://localhost/' };
  Object.assign(globalThis, { window, document });
  return { window, document };
});

type GateResult = {
  data?: { publicLinkInfo: { status: PublicLinkAccessStatus } };
  fetching: boolean;
  error?: Error;
};
const queryState = vi.hoisted(() => ({
  result: { fetching: true } as GateResult,
  requestPolicy: undefined as string | undefined,
}));
vi.mock('urql', async (importOriginal) => ({
  ...(await importOriginal<typeof Urql>()),
  useQuery: (args: { requestPolicy?: string }) => {
    queryState.requestPolicy = args.requestPolicy;
    return [queryState.result, vi.fn()];
  },
}));

// The real formatters load the app's i18n setup, which needs a full browser.
vi.mock('../i18n/useDateFormatters', () => ({
  useDateFormatters: () => ({ formatDate: (value: string) => value }),
}));

beforeEach(() => {
  vi.stubGlobal('window', browser.window);
  vi.stubGlobal('document', browser.document);
});
afterEach(() => {
  sessionStorageValues.clear();
  queryState.result = { fetching: true };
  vi.unstubAllGlobals();
});

const testI18n = createInstance();
await testI18n.init({
  lng: 'en',
  resources: { en: { gallery: galleryEnglish } },
});

// Reports the gate's decisions in the markup: whether the gallery's own
// queries are paused, and whether the gate replaces the gallery.
const Probe = () => {
  const gate = usePublicLinkPasscodeGate();
  return (
    <div
      data-pause={String(gate.pauseMe)}
      data-gate={gate.element ? 'shown' : 'none'}
    >
      {gate.element}
    </div>
  );
};
const render = () =>
  renderToStaticMarkup(
    <I18nextProvider i18n={testI18n}>
      <MantineProvider>
        <Probe />
      </MantineProvider>
    </I18nextProvider>,
  );
const info = (status: PublicLinkAccessStatus) => ({
  data: { publicLinkInfo: { status } },
  fetching: false,
});

test('access is always checked with the server, never from cache', () => {
  render();
  expect(queryState.requestPolicy).toBe('network-only');
});

const hidden = 'data-pause="true" data-gate="shown"';

test('the gallery stays hidden while the access check is pending', () => {
  queryState.result = { fetching: true };
  expect(render()).toContain(hidden);
});

test('the gallery stays hidden when the access check fails', () => {
  queryState.result = { fetching: false, error: new Error('offline') };
  expect(render()).toContain(hidden);
});

test('the gallery is shown once the check succeeds', () => {
  queryState.result = info(PublicLinkAccessStatus.Available);
  expect(render()).toContain('data-pause="false" data-gate="none"');
});

test('a link that expired meanwhile shows the expired page', () => {
  queryState.result = info(PublicLinkAccessStatus.Expired);
  const html = render();
  expect(html).toContain(galleryEnglish.expired.title);
  expect(html).toContain(hidden);
});

test('a stored passcode that still leaves the link locked is shown as incorrect', () => {
  sessionStorageValues.set('picr:gallery-passcode:link-a', 'wrong');
  queryState.result = info(PublicLinkAccessStatus.PasscodeRequired);
  expect(render()).toContain(galleryEnglish.passcode.incorrect);
});

test('a first visit to a locked link does not claim a wrong passcode', () => {
  queryState.result = info(PublicLinkAccessStatus.PasscodeRequired);
  const html = render();
  expect(html).toContain(galleryEnglish.passcode.fieldLabel);
  expect(html).not.toContain(galleryEnglish.passcode.incorrect);
});
