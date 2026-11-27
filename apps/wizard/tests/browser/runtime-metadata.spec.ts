import { expect, test } from '@playwright/test';
import { readWizardBuildMetadata } from '../../src/runtime/buildMetadata';

test('running metadata follows the Controller independently of the Wizard build on every page', async ({
  page,
  request,
  baseURL,
}) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.context().addCookies([{ name: 'unrelated', value: 'secret', url: baseURL! }]);
  let controllerVersion: string | null = '3.4.5';
  await page.route('**/controller-runtime.json', async (route) => {
    const headers = await route.request().allHeaders();
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    await route.fulfill(
      controllerVersion ? { json: { version: controllerVersion } } : { status: 502, body: '' },
    );
  });
  const output = await request.get('/wizard-build.json');
  const wizard = output.headers()['content-type']?.startsWith('application/json')
    ? readWizardBuildMetadata(await output.json())
    : undefined;
  const footer = page.getByRole('contentinfo').locator('dl[aria-label="Running versions"]');
  const controller = footer
    .locator('div')
    .filter({ hasText: 'System Bootstrapper version' })
    .locator('dd');
  const wizardVersion = footer.locator('div').filter({ hasText: 'Wizard version' }).locator('dd');
  for (const path of ['/configuration', '/', '/docs', '/privacy', '/imprint']) {
    await page.goto(path);
    await expect(footer).toBeVisible();
    await expect(controller).toHaveText('3.4.5');
    await expect(wizardVersion).toHaveText(wizard?.version ?? 'Version unavailable');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
  if (wizard) {
    await expect(footer.locator('code')).toHaveText(wizard.revision.slice(0, 8));
    await expect(footer.locator('code')).toHaveAttribute('title', wizard.revision);
    await expect(footer.locator('time')).toHaveAttribute('datetime', wizard.createdAt);
    await expect(footer.locator('time')).toContainText('UTC');
    if (wizard.buildId) await expect(footer).toContainText(wizard.buildId);
  }

  for (const next of ['3.5.0', '3.4.5', null]) {
    controllerVersion = next;
    await page.reload();
    await expect(controller).toHaveText(next ?? 'Version unavailable');
    await expect(wizardVersion).toHaveText(wizard?.version ?? 'Version unavailable');
  }
});
