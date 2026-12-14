import { expect, test, type Page } from '@playwright/test';
import { defaultCredentials } from '../../backend/auth/defaultCredentials';
import { photoFolderId } from '../api/testVariables';
import { adminAuthHeader, gqlRequest } from './graphqlClient';
import { deleteUserMutationText, editUserMutationText } from './mutations';
import { expectDashboardReady } from './dashboardReady';
import {
  expectNoBrowserFailures,
  trackBrowserFailures,
} from './browserFailures';

// #150: the admin and every share link get their own GraphQL client and cache.
// These tests navigate inside one tab (no reload), which is where a shared
// cache used to leak the admin's view into a share link.

const navigateInApp = async (page: Page, path: string) => {
  await page.evaluate((target) => {
    window.history.pushState(null, '', target);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
};

const signIn = async (page: Page) => {
  await page.goto('/admin', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username').fill(defaultCredentials.username);
  await page
    .getByRole('textbox', { name: 'Password' })
    .fill(defaultCredentials.password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expectDashboardReady(page);
};

/** Admin requests a gallery page must never make (a proxy may guard them). */
const trackAdminRequests = (page: Page) => {
  const adminRequests: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/admin' || pathname.startsWith('/admin/'))
      adminRequests.push(pathname);
    else if (request.headers()['picr-authorization'] !== undefined)
      adminRequests.push(`${pathname} with an admin token`);
  });
  return adminRequests;
};

const createLink = async (uuid: string) => {
  const created = await gqlRequest<{ editUser?: { id: string } }>(
    editUserMutationText,
    {
      folderId: photoFolderId,
      name: `Identity ${uuid}`,
      uuid,
      enabled: true,
      commentPermissions: 'read',
    },
    await adminAuthHeader(),
  );
  expect(created.errors).toBeUndefined();
  const id = created.data?.editUser?.id;
  expect(id).toBeTruthy();
  return id ?? '';
};

const deleteLink = async (id: string | undefined) => {
  if (!id) return;
  await gqlRequest(deleteUserMutationText, { id }, await adminAuthHeader());
};

test("an admin opening a share link in the same tab sees only the client's view", async ({
  page,
}) => {
  const uuid = `identity-${Math.random().toString(36).slice(2, 8)}`;
  const failures = trackBrowserFailures(page);
  let linkId: string | undefined;
  try {
    linkId = await createLink(uuid);
    await signIn(page);

    await navigateInApp(page, `/admin/f/${photoFolderId}`);
    const adminToolbar = page.locator(
      '[data-testid="folder-contents-toolbar"]',
    );
    await expect(adminToolbar).toBeVisible({ timeout: 15_000 });

    const adminRequests = trackAdminRequests(page);
    await navigateInApp(page, `/s/${uuid}/${photoFolderId}`);
    await expect(page.locator('#ReactGridGallery')).toBeVisible({
      timeout: 15_000,
    });
    // The same folder, but the client's view: no admin toolbar or actions.
    await expect(adminToolbar).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Create Link' })).toHaveCount(
      0,
    );
    await expect(page.getByRole('link', { name: 'Manage folder' })).toHaveCount(
      0,
    );
    expect(adminRequests).toEqual([]);

    // Back to the admin side: still signed in, admin view restored.
    await navigateInApp(page, `/admin/f/${photoFolderId}`);
    await expect(adminToolbar).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Login to PICR')).toHaveCount(0);
    expectNoBrowserFailures(failures);
  } finally {
    await deleteLink(linkId);
  }
});

test('a gallery page loaded directly makes no admin requests', async ({
  page,
}) => {
  const uuid = `identity-${Math.random().toString(36).slice(2, 8)}`;
  let linkId: string | undefined;
  try {
    linkId = await createLink(uuid);
    // A signed-in admin's browser still holds a refresh cookie.
    await signIn(page);
    const adminRequests = trackAdminRequests(page);
    await page.goto(`/s/${uuid}/${photoFolderId}`);
    await expect(page.locator('#ReactGridGallery')).toBeVisible({
      timeout: 15_000,
    });
    // Long enough for a session restore or proactive refresh to show up.
    await page.waitForTimeout(2000);
    expect(adminRequests).toEqual([]);
  } finally {
    await deleteLink(linkId);
  }
});

test('returning to a gallery disabled meanwhile shows the gate, not cached photos', async ({
  page,
}) => {
  const uuid = `identity-${Math.random().toString(36).slice(2, 8)}`;
  let linkId: string | undefined;
  try {
    linkId = await createLink(uuid);
    await page.goto(`/s/${uuid}/${photoFolderId}`);
    const gallery = page.locator('#ReactGridGallery');
    await expect(gallery).toBeVisible({ timeout: 15_000 });

    // Leave the gallery in the same tab, then disable the link.
    await navigateInApp(page, '/admin');
    await expect(page.getByText('Login to PICR')).toBeVisible({
      timeout: 15_000,
    });
    const disabled = await gqlRequest(
      editUserMutationText,
      {
        id: linkId,
        folderId: photoFolderId,
        name: `Identity ${uuid}`,
        uuid,
        enabled: false,
        commentPermissions: 'read',
      },
      await adminAuthHeader(),
    );
    expect(disabled.errors).toBeUndefined();

    await navigateInApp(page, `/s/${uuid}/${photoFolderId}`);
    await expect(
      page.getByRole('heading', {
        name: /Gallery unavailable|Gallery link expired/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(gallery).toHaveCount(0);
  } finally {
    await deleteLink(linkId);
  }
});
