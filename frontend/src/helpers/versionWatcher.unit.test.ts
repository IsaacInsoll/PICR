import { afterEach, expect, test, vi } from 'vitest';
import { deployedIndexUrl, fetchDeployedEntryHash } from './versionWatcher';

afterEach(() => {
  vi.unstubAllGlobals();
});

// Gallery visitors run the version check too. `/` belongs to the admin side,
// which a reverse proxy may guard, so the check must fetch the static file.
test.each([
  ['http://localhost/', '/index.html?_versionCheck=1'],
  ['http://localhost/picr/', '/picr/index.html?_versionCheck=1'],
])('with base %s the check fetches %s', (baseURI, expected) => {
  vi.stubGlobal('document', { baseURI });
  expect(deployedIndexUrl(1)).toBe(expected);
});

test('the version check never requests the site root', async () => {
  vi.stubGlobal('document', { baseURI: 'http://localhost/' });
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response('<script type="module" src="./assets/index-Abc_1.js">'),
  );
  vi.stubGlobal('fetch', fetchMock);
  await expect(fetchDeployedEntryHash()).resolves.toBe('index-Abc_1.js');
  const requested = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://x');
  expect(requested.pathname).toBe('/index.html');
});
