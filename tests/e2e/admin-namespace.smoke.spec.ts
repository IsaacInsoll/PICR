import { expect, test, type Page } from '@playwright/test';
import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { photoFolderId } from '../api/testVariables';
import { adminAuthHeader, gqlRequest } from './graphqlClient';
import { deleteUserMutationText, editUserMutationText } from './mutations';
import { expectDashboardReady } from './dashboardReady';

// #150: everything admin lives under `/admin`, so a reverse proxy can guard it.
// Gallery and not-found pages must never touch it, or a gallery visitor would
// meet the proxy's login prompt. A proxy's own replies must never sign the
// administrator out.

const fillLogin = async (page: Page) => {
  await page.getByLabel('Username').fill(defaultCredentials.username);
  await page
    .getByRole('textbox', { name: 'Password' })
    .fill(defaultCredentials.password);
  await page.getByRole('button', { name: 'Login' }).click();
};

const signIn = async (page: Page) => {
  await page.goto('/admin', { waitUntil: 'domcontentloaded' });
  await fillLogin(page);
  await expectDashboardReady(page);
};

/** Every request under `/admin`, and any carrying an admin token. */
const trackAdminRequests = (page: Page) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/admin' || pathname.startsWith('/admin/'))
      requests.push(pathname);
    else if (request.headers()['picr-authorization'] !== undefined)
      requests.push(`${pathname} with an admin token`);
  });
  return requests;
};

const editLink = async (variables: Record<string, unknown>) => {
  const result = await gqlRequest<{ editUser?: { id: string } }>(
    editUserMutationText,
    {
      folderId: photoFolderId,
      enabled: true,
      commentPermissions: 'read',
      ...variables,
    },
    await adminAuthHeader(),
  );
  expect(result.errors).toBeUndefined();
  return result.data?.editUser?.id ?? '';
};

test('gallery and not-found pages never contact the admin area, even across a version check', async ({
  page,
}) => {
  const suffix = Math.random().toString(36).slice(2, 8);
  const links = {
    plain: `ns-plain-${suffix}`,
    passcode: `ns-passcode-${suffix}`,
    expired: `ns-expired-${suffix}`,
    comingSoon: `ns-soon-${suffix}`,
  };
  const ids: string[] = [];
  try {
    ids.push(await editLink({ name: 'Plain', uuid: links.plain }));
    ids.push(
      await editLink({
        name: 'Passcode',
        uuid: links.passcode,
        galleryPasscode: `p-${suffix}`,
      }),
    );
    ids.push(
      await editLink({
        name: 'Expired',
        uuid: links.expired,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    ids.push(
      await editLink({
        name: 'Soon',
        uuid: links.comingSoon,
        publicationState: 'coming_soon',
        estimatedDeliveryAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );

    // A signed-in administrator's browser: it holds a refresh cookie.
    await page.clock.install();
    await signIn(page);
    const adminRequests = trackAdminRequests(page);

    const pages: Array<[string, () => Promise<void>]> = [
      [
        `/s/${links.plain}/${photoFolderId}`,
        () =>
          expect(page.locator('#ReactGridGallery')).toBeVisible({
            timeout: 15_000,
          }),
      ],
      [
        `/s/${links.passcode}/${photoFolderId}`,
        () => expect(page.getByLabel('Passcode')).toBeVisible(),
      ],
      [
        `/s/${links.expired}/${photoFolderId}`,
        () =>
          expect(
            page.getByRole('heading', { name: 'Gallery link expired' }),
          ).toBeVisible(),
      ],
      [
        `/s/${links.comingSoon}`,
        () =>
          expect(
            page.getByRole('button', { name: 'Check for photos' }),
          ).toBeVisible(),
      ],
      [
        '/no-such-page',
        () =>
          expect(page.getByText('Login to PICR')).toHaveCount(0, {
            timeout: 2000,
          }),
      ],
    ];
    for (const [path, ready] of pages) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(
        path === '/no-such-page' ? 404 : 200,
      );
      await ready();
      // Past a version-watcher poll and an access-token lifetime.
      await page.clock.fastForward(16 * 60 * 1000);
      await page.waitForTimeout(500);
      expect(adminRequests, path).toEqual([]);
    }
  } finally {
    const header = await adminAuthHeader();
    for (const id of ids)
      await gqlRequest(deleteUserMutationText, { id }, header);
  }
});

test('a deep link into the admin area survives signing in', async ({
  page,
}) => {
  await page.goto(`/admin/f/${photoFolderId}`);
  await fillLogin(page);
  await expect(
    page.locator('[data-testid="folder-contents-toolbar"]'),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/admin/f/${photoFolderId}$`));
});

for (const status of [200, 401]) {
  test(`a proxy's HTML page (${status}) on GraphQL keeps the session`, async ({
    page,
  }) => {
    await signIn(page);
    await page.route('**/admin/graphql**', (route) =>
      route.fulfill({
        status,
        contentType: 'text/html',
        body: '<html><body>Proxy sign-in</body></html>',
      }),
    );
    await page.evaluate((target) => {
      window.history.pushState(null, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/admin/f/${photoFolderId}`);
    await page.waitForTimeout(1500);
    await expect(page.getByText('Login to PICR')).toHaveCount(0);

    // Once the proxy lets requests through again, the same session works.
    await page.unroute('**/admin/graphql**');
    await page.reload();
    await expect(
      page.locator('[data-testid="folder-contents-toolbar"]'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Login to PICR')).toHaveCount(0);
  });

  test(`a proxy's HTML page (${status}) on refresh keeps the session`, async ({
    page,
  }) => {
    await page.clock.install();
    await signIn(page);
    await page.route('**/admin/api/auth/refresh', (route) =>
      route.fulfill({
        status,
        contentType: 'text/html',
        body: '<html><body>Proxy sign-in</body></html>',
      }),
    );
    let refreshes = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/admin/api/auth/refresh')
        refreshes += 1;
    });
    // Past the access token's lifetime: the next request refreshes first.
    await page.clock.fastForward(16 * 60 * 1000);
    await page.evaluate((target) => {
      window.history.pushState(null, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/admin/f/${photoFolderId}`);
    await expect.poll(() => refreshes, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    await expect(page.getByText('Login to PICR')).toHaveCount(0);

    await page.unroute('**/admin/api/auth/refresh');
    await page.reload();
    await expect(
      page.locator('[data-testid="folder-contents-toolbar"]'),
    ).toBeVisible({ timeout: 15_000 });
  });

  test(`a proxy's HTML page (${status}) at sign-in explains itself`, async ({
    page,
  }) => {
    await page.route('**/admin/api/auth/login', (route) =>
      route.fulfill({
        status,
        contentType: 'text/html',
        body: '<html><body>Proxy sign-in</body></html>',
      }),
    );
    await page.goto('/admin');
    await fillLogin(page);
    await expect(
      page.getByText(
        "Couldn't reach PICR's admin service. Reload, or check your proxy.",
      ),
    ).toBeVisible();
  });
}
