import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

// Serve the public sources in this browser tab only. No real site, provider
// account or additional server is needed by the frontend Playwright suite.
const pages = new Map([['/', 'index.html'], ['/workspace', 'workspace.html'], ['/docs', 'docs.html']]);
test.beforeEach(async ({ page, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== baseURL || request.method() !== 'GET') return route.abort();
    const file = pages.get(url.pathname) ?? url.pathname.slice(1);
    if (!pages.has(url.pathname) && !/^(assets\/)?[\w-]+\.(css|js|svg|png)$/.test(file)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../../website/' + file, import.meta.url)) });
  });
});

test('the sample release fits on a phone and exposes both prerequisites without panning', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' || ['fetch', 'xhr'].includes(request.resourceType())) requests.push(request.url());
  });
  await page.goto('/');
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('link', { name: 'Explore sample run' }).click();
    await expect(page.locator('[data-step="review"]')).toBeInViewport();
    await expect(page.locator('#step-description')).toContainText('reviewer');
    const steps = page.locator('[data-step]');
    await expect(steps).toHaveCount(7);
    expect(await steps.evaluateAll(items => items.every(item => {
      const rect = item.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
    }))).toBe(true);
    await page.locator('[data-step="push"]').press('Enter');
    await expect(page.locator('#step-requires')).toHaveText('Requires Checkout tests + API tests');
    await expect(page.locator('path.selected-edge')).toHaveCount(2);
    await page.getByRole('button', { name: 'Step list' }).click();
    await expect(page.locator('[data-step="push"]')).toContainText('Requires Checkout tests + API tests');
    await page.getByRole('button', { name: 'Graph', exact: true }).click();
  }
  expect(requests).toEqual([]);
});

test('the selected example and theme carry through to the editable DAG and guide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Use dark theme').click();
  await page.getByRole('link', { name: 'Explore sample run' }).click();
  await expect(page.getByRole('link', { name: 'Open editor' })).toHaveAttribute('href', '/workspace#pipeline/storefront');
  await page.getByRole('tab', { name: /release/i }).press('ArrowRight');
  await expect(page.getByRole('tab', { name: /n8n/ })).toBeFocused();
  await expect(page.locator('path[data-edge-target=worker]')).toHaveCount(3);
  await page.getByRole('link', { name: 'Open editor' }).click();
  await expect(page).toHaveURL(/\/workspace#pipeline\/n8n$/);
  await expect(page.locator('html')).toHaveAttribute('data-workspace-theme', 'dark');
  await expect(page.locator('.dag-node')).toHaveCount(4);
  await expect(page.locator('.dag-connection')).toHaveCount(5);
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(page.locator('#dag-feedback')).toContainText('DAG is valid');
  await page.goto('/');
  await page.locator('#step-guide').click();
  await expect(page.locator('html')).toHaveAttribute('data-doc-theme', 'dark');
});

test('a narrow editor accounts for the sidebar and reveals the requested step in a large plan', async ({ page }) => {
  await page.setViewportSize({ width: 781, height: 844 });
  await page.goto('/workspace#pipeline/storefront');
  await expect(page.locator('.dag-node')).toHaveCount(6);
  await expect(page.locator('.dag-node').first()).toBeInViewport();
  const canvas = page.locator('#dag-viewport');
  expect(await canvas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Examples and reading guide' }).click();
  await page.locator('.dag-demo-picker a[href="#pipeline/saas-platform"]').click();
  const picker = page.locator('#dag-jump');
  await expect(picker).toBeVisible();
  await picker.selectOption({ index: (await picker.locator('option').count()) - 1 });
  const stage = page.locator('.dag-node[aria-pressed=true]');
  await expect(stage).toHaveAttribute('data-dag-node', await picker.inputValue());
  await expect(stage).toBeInViewport();
});
