import { test, expect } from '@playwright/test';

test('a slow first answer shows that the server is waking, and then the page', async ({page}) => {
  const wake = Promise.withResolvers();
  await page.route('**/iac/**', async route => { await wake.promise; await route.fulfill({json:{spec:{items:[]}}}); });
  await page.goto('/#profile=primary&section=namespaces');
  const message = page.getByText('Waking the server. This can take up to a minute.');
  await expect(message).toHaveCount(0);
  await expect(message).toBeVisible();
  wake.resolve();
  await expect(message).toHaveCount(0);
  await expect(page.getByText('This is a canary.')).toHaveCount(0);
});
