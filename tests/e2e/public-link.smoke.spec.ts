import { expect, test } from '@playwright/test';
import { adminAuthHeader } from './graphqlClient';
import { photoFolderId } from '../api/testVariables';
import {
  expectNoBrowserFailures,
  trackBrowserFailures,
} from './browserFailures';
import {
  deleteBrandingMutationText,
  deleteUserMutationText,
  editBrandingMutationText,
  editUserMutationText,
  setFolderBrandingMutationText,
} from './mutations';

type GqlResult<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

const testUrl = 'http://localhost:6901/';

test('Coming Soon link remains private until published', async ({ page }) => {
  const suffix = Math.random().toString(36).slice(2, 8);
  const uuid = `coming-soon-${suffix}`;
  const estimatedDeliveryAt = new Date(
    Date.now() + 2 * 24 * 60 * 60 * 1000,
  ).toISOString();
  const authHeader = await adminAuthHeader();
  let linkId: string | undefined;
  const failures = trackBrowserFailures(page);

  try {
    const created = await gqlRequest<{ editUser?: { id: string } }>(
      editUserMutationText,
      {
        folderId: photoFolderId,
        name: 'Coming Soon visitor',
        uuid,
        enabled: true,
        commentPermissions: 'read',
        publicationState: 'coming_soon',
        estimatedDeliveryAt,
        comingSoonMessage: 'We are preparing your photos.',
      },
      authHeader,
    );
    expect(created.errors).toBeUndefined();
    linkId = created.data?.editUser?.id;
    expect(linkId).toBeTruthy();

    await page.goto(`/s/${uuid}`);
    await expect(page.getByText('We are preparing your photos.')).toBeVisible();
    await expect(
      page.getByText('The moments are being prepared. Please check back soon.'),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Check for photos' }),
    ).toBeVisible();

    const published = await gqlRequest(
      editUserMutationText,
      {
        id: linkId,
        folderId: photoFolderId,
        name: 'Coming Soon visitor',
        uuid,
        enabled: true,
        commentPermissions: 'read',
        publicationState: 'published',
      },
      authHeader,
    );
    expect(published.errors).toBeUndefined();
    await page.getByRole('button', { name: 'Check for photos' }).click();
    await expect(
      page.getByRole('button', { name: 'Check for photos' }),
    ).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/s/${uuid}/${photoFolderId}`));
    expectNoBrowserFailures(failures);
  } finally {
    if (linkId) {
      await gqlRequest(deleteUserMutationText, { id: linkId }, authHeader);
    }
  }
});

async function gqlRequest<T>(
  query: string,
  variables: Record<string, unknown>,
  headers: HeadersInit = {},
) {
  // Admin credentials go to the admin endpoint (#150).
  const endpoint = new Headers(headers).has('picr-authorization')
    ? 'admin/graphql'
    : 'graphql';
  const response = await fetch(testUrl + endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ query, variables }),
  });
  return (await response.json()) as GqlResult<T>;
}

test('public link and login routes load with no browser/runtime errors', async ({
  page,
}) => {
  const suffix = Math.random().toString(36).slice(2, 8);
  const uuid = `frontend-smoke-${suffix}`;
  const folderId = photoFolderId;
  const username = `frontend-smoke-${suffix}@example.com`;
  const galleryPasscode = `smoke-${suffix}`;
  const authHeader = await adminAuthHeader();
  let createdUserId: string | undefined;
  let brandingId: string | undefined;

  const failures = trackBrowserFailures(page);

  try {
    const createBrandingResult = await gqlRequest<{
      editBranding?: { id: string };
    }>(
      editBrandingMutationText,
      {
        name: `Public Link Smoke Branding ${suffix}`,
        galleryLayout: 'masonry',
        thumbnailSize: 150,
        thumbnailSpacing: 12,
        thumbnailBorderRadius: 16,
        availableViews: ['gallery'],
      },
      authHeader,
    );
    expect(createBrandingResult.errors).toBeUndefined();
    brandingId = createBrandingResult.data?.editBranding?.id;
    expect(brandingId).toBeTruthy();

    const assignBrandingResult = await gqlRequest(
      setFolderBrandingMutationText,
      { folderId, brandingId },
      authHeader,
    );
    expect(assignBrandingResult.errors).toBeUndefined();

    const createUserResult = await gqlRequest<{
      editUser?: { id: string };
    }>(
      editUserMutationText,
      {
        folderId,
        name: 'Frontend Smoke User',
        username,
        uuid,
        enabled: true,
        commentPermissions: 'read',
        galleryPasscode,
      },
      authHeader,
    );

    expect(createUserResult.errors).toBeUndefined();
    createdUserId = createUserResult.data?.editUser?.id;
    expect(createdUserId).toBeTruthy();

    const response = await page.goto(`/s/${uuid}/${folderId}`, {
      waitUntil: 'domcontentloaded',
    });
    expect(response?.ok()).toBeTruthy();

    await page.waitForTimeout(1500);
    await expect(page).toHaveTitle(/PICR/i);
    await expect(page.locator('#root')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Dog Photos' }),
    ).toBeVisible();
    await expect(page.getByLabel('Passcode')).toBeVisible();
    await page.getByLabel('Passcode').fill('wrong-passcode');
    await page.getByRole('button', { name: 'Open gallery' }).click();
    await expect(page.getByText('Incorrect passcode')).toBeVisible();
    await page.getByLabel('Passcode').fill(galleryPasscode);
    await page.getByRole('button', { name: 'Open gallery' }).click();
    await expect(page.getByLabel('Passcode')).toHaveCount(0);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/s/${uuid}/${folderId}`));

    const gallery = page.locator('#ReactGridGallery');
    await expect(gallery).toBeVisible();
    await expect(
      gallery.locator('.ReactGridGallery_masonry-column').first(),
    ).toBeVisible();
    await expect(
      gallery.locator('[data-testid="grid-gallery-item_viewport"]').first(),
    ).toHaveCSS('border-radius', '16px');
    await expect(
      page.locator('[data-testid="folder-contents-toolbar"]'),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sort' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Filter Files' }),
    ).toBeVisible();
    expectNoBrowserFailures(failures);

    let signalExpiryRefresh!: () => void;
    const expiryRefreshStarted = new Promise<void>((resolve) => {
      signalExpiryRefresh = resolve;
    });
    let releaseExpiryRefresh!: () => void;
    const expiryRefreshReleased = new Promise<void>((resolve) => {
      releaseExpiryRefresh = resolve;
    });
    let holdNextPublicLinkInfo = true;
    await page.route('**/graphql*', async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as {
        operationName?: string;
      } | null;
      const operationName =
        request.method() === 'GET'
          ? new URL(request.url()).searchParams.get('operationName')
          : body?.operationName;
      if (holdNextPublicLinkInfo && operationName === 'PublicLinkInfoQuery') {
        holdNextPublicLinkInfo = false;
        signalExpiryRefresh();
        await expiryRefreshReleased;
      }
      await route.continue();
    });

    const expireDuringRaceResult = await gqlRequest(
      editUserMutationText,
      {
        id: createdUserId,
        folderId,
        name: 'Frontend Smoke User',
        username,
        uuid,
        enabled: true,
        commentPermissions: 'read',
        galleryPasscode,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
      authHeader,
    );
    expect(expireDuringRaceResult.errors).toBeUndefined();

    await expiryRefreshStarted;
    await expect(
      page.getByRole('heading', { name: 'Gallery link expired' }),
    ).toBeVisible();

    const extendDuringRefreshResult = await gqlRequest(
      editUserMutationText,
      {
        id: createdUserId,
        folderId,
        name: 'Frontend Smoke User',
        username,
        uuid,
        enabled: true,
        commentPermissions: 'read',
        galleryPasscode,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      authHeader,
    );
    expect(extendDuringRefreshResult.errors).toBeUndefined();
    releaseExpiryRefresh();

    await expect(gallery).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Gallery link expired' }),
    ).toHaveCount(0);
    await page.unroute('**/graphql*');

    const expireLinkResult = await gqlRequest(
      editUserMutationText,
      {
        id: createdUserId,
        folderId,
        name: 'Frontend Smoke User',
        username,
        uuid,
        enabled: true,
        commentPermissions: 'read',
        galleryPasscode,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
      authHeader,
    );
    expect(expireLinkResult.errors).toBeUndefined();

    // The open gallery has several polling queries (including its one-second
    // task poll). The first rejected query should route through the public-link
    // gate instead of opening the global error overlay.
    await expect(
      page.getByRole('heading', { name: 'Gallery link expired' }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByText(/contact the photographer for a new link/i),
    ).toBeVisible();
    await expect(page.getByText('You do not have permission')).toHaveCount(0);
    expectNoBrowserFailures(failures);

    const expiredPageResponse = await page.goto(`/s/${uuid}/${folderId}`, {
      waitUntil: 'domcontentloaded',
    });
    expect(expiredPageResponse?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: 'Gallery link expired' }),
    ).toBeVisible();
    await expect(page).toHaveTitle('PICR');
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      'content',
      'PICR',
    );
    await expect(
      page.locator('meta[property="og:description"]'),
    ).toHaveAttribute('content', 'PICR File Sharing');
    await expect(page.locator('meta[property="og:image"]')).not.toHaveAttribute(
      'content',
      /\/image\//,
    );
    expectNoBrowserFailures(failures);

    await page.goto('/admin/route-that-should-hit-login', {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByText(/^Login to PICR$/)).toBeVisible();
    await expect(page.getByLabel('Username')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await page.waitForTimeout(300);
    expectNoBrowserFailures(failures);

    // Outside `/admin` and `/s/`: a real 404 and the not-found page, never
    // the login form (#150). Last, because the browser reports the 404 status
    // as a console error.
    const missing = await page.goto('/route-that-does-not-exist', {
      waitUntil: 'domcontentloaded',
    });
    expect(missing?.status()).toBe(404);
    await expect(page.getByText('Page not found')).toBeVisible();
    await expect(page.getByText(/^Login to PICR$/)).toHaveCount(0);
  } finally {
    if (createdUserId) {
      await gqlRequest<{ deleteUser?: boolean }>(
        deleteUserMutationText,
        { id: createdUserId },
        authHeader,
      );
    }
    await gqlRequest(
      setFolderBrandingMutationText,
      { folderId, brandingId: null },
      authHeader,
    );
    if (brandingId) {
      await gqlRequest(
        deleteBrandingMutationText,
        { id: brandingId },
        authHeader,
      );
    }
  }
});

test('mobile gallery keeps folder picks after reopening the link and clearing can be undone', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const auth = await adminAuthHeader();
  const uuid = 'selection-' + Math.random().toString(36).slice(2);
  const created = await gqlRequest<{ editUser: { id: string } }>(
    editUserMutationText,
    {
      folderId: photoFolderId,
      name: 'Selection test',
      uuid,
      enabled: true,
      commentPermissions: 'none',
      linkMode: 'final_delivery',
    },
    auth,
  );
  expect(created.errors).toBeUndefined();
  const id = created.data?.editUser.id;
  try {
    await context.addInitScript(() =>
      localStorage.setItem('SelectedView', JSON.stringify('gallery')),
    );
    const url = '/s/' + uuid + '/' + photoFolderId;
    await page.goto(url);
    const openMenu = (target: typeof page) =>
      target.getByRole('button', { name: 'Download', exact: true }).click();
    await openMenu(page);
    await expect(
      page.getByRole('menuitem', { name: 'Download all' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // Outside selection mode, the viewer has no selection control.
    await page.getByTestId('grid-gallery-item_viewport').first().click();
    await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Select', exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    // The viewer has its own Download button until it has finished closing.
    await expect(page.getByRole('button', { name: 'Close' })).toHaveCount(0);

    // In selection mode, a pick made in the viewer can be downloaded.
    await openMenu(page);
    await page.getByRole('menuitem', { name: 'Choose photos…' }).click();
    await page.getByTestId('grid-gallery-item_viewport').first().click();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    await page.keyboard.press('Escape');
    const downloadOne = page.getByRole('button', { name: 'Download selected' });
    await expect(page.getByText('1 / 10 selected')).toBeVisible();
    await expect(downloadOne).toBeInViewport();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      downloadOne.click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    expect(await download.failure()).toBeNull();

    // A failed ZIP frees the button, and Retry downloads it.
    await page.route(/graphql/, async (route) => {
      const request =
        decodeURIComponent(route.request().url()) +
        (route.request().postData() ?? '');
      if (!request.includes('ZipStatus')) return route.fallback();
      const task = {
        __typename: 'Task',
        id: 'failed',
        name: 'Zip',
        status: 'Error',
        step: null,
        totalSteps: null,
        errorCode: 'NO_SPACE',
      };
      return route.fulfill({ json: { data: { tasks: [task] } } });
    });
    await downloadOne.click();
    await expect(page.getByText('Download failed')).toBeVisible();
    await expect(downloadOne).toBeEnabled();
    await page.unroute(/graphql/);
    await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Retry' }).click(),
    ]);
    await expect(page.getByText('Download failed')).toHaveCount(0);

    // The menu offers the same download while selecting.
    await openMenu(page);
    await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Download selected' }).click(),
    ]);

    // Done puts the gallery back to normal and remembers the picks.
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(downloadOne).toHaveCount(0);
    await expect(page.locator('.picr-pick-tile')).toHaveCount(0);
    await openMenu(page);
    await page
      .getByRole('menuitem', { name: 'Choose photos (1 selected)' })
      .click();
    await expect(downloadOne).toBeEnabled();
    await page.getByRole('button', { name: 'Clear selection' }).click();

    const tiles = page.locator('.picr-pick-tile button');
    // Outside the circle, a photo still opens instead of being picked.
    await page.getByTestId('grid-gallery-item_viewport').first().click();
    await expect(
      page.getByRole('button', { name: 'Select', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(downloadOne).toBeDisabled();
    // Shift-click picks everything between, then clears it the same way.
    await tiles.nth(0).click();
    await tiles.nth(3).click({ modifiers: ['Shift'] });
    await expect(page.getByText('4 / 10 selected')).toBeVisible();
    await tiles.nth(2).click({ modifiers: ['Shift'] });
    await expect(page.getByText('2 / 10 selected')).toBeVisible();
    await page
      .getByRole('button', { name: 'View selected', exact: true })
      .click();
    await expect(page.getByTestId('grid-gallery-item')).toHaveCount(2);
    await page.getByTestId('grid-gallery-item_viewport').first().click();
    await page.getByRole('button', { name: 'Selected', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Select', exact: true }),
    ).toBeVisible();
    const reopened = await context.newPage();
    await page.close();
    await reopened.goto(url);
    await openMenu(reopened);
    await reopened
      .getByRole('menuitem', { name: 'Choose photos (1 selected)' })
      .click();
    await expect(reopened.getByText('1 / 10 selected')).toBeVisible();
    // The new page is desktop-sized, where the label is shorter.
    await reopened.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(
      reopened.getByRole('button', { name: 'Download selected' }),
    ).toBeDisabled();
    await reopened.getByRole('button', { name: 'Undo clear' }).click();
    await expect(reopened.getByText('1 / 10 selected')).toBeVisible();
  } finally {
    if (id) await gqlRequest(deleteUserMutationText, { id }, auth);
  }
});
