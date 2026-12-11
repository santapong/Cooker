import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { preview } from 'vite';
import { mockApi, mockSignedOut } from './fixtures/api';

test.describe('airlock — signed-out session', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
    await mockSignedOut(page);
  });

  test('default build offers local sign-in without advertising an unconfigured SSO provider', async ({ page }, testInfo) => {
    await page.goto('/signin');
    await expect(page).toHaveURL(/\/signin$/);
    const card = page.locator('.airlock-card');
    await expect(card.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Continue with single sign-on' })).toHaveCount(0);
    await expect(card.getByLabel('Email')).toBeVisible();
    await expect(card.getByLabel('Password', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup');
    await expect(page.getByText('Example pipeline', { exact: true })).toBeVisible();
    await expect(page.locator('.auth-pipeline-step')).toHaveCount(3);
    await expect(page.locator('.airlock .starfield')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('signin.png') });
    await testInfo.attach('signin', { path: testInfo.outputPath('signin.png'), contentType: 'image/png' });
  });

  test('sign-up renders the account form and the card rises only under full motion', async ({ page }, testInfo) => {
    // A direct /signup visit boots as the dev user and bounces to /signin; take the real path via the link.
    await page.goto('/signin');
    await page.locator('.airlock-card').getByRole('link', { name: 'Create an account' }).click();
    await expect(page).toHaveURL(/\/signup$/);
    const card = page.locator('.airlock-card');
    await expect(card.getByRole('heading', { level: 1, name: 'Create an account' })).toBeVisible();
    await expect(card.getByLabel('Confirm password', { exact: true })).toBeVisible();
    expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe('airlock-in');
    await page.screenshot({ path: testInfo.outputPath('signup.png') });
    await testInfo.attach('signup', { path: testInfo.outputPath('signup.png'), contentType: 'image/png' });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe('airlock-fade');
  });

  test('a protected route bounces to the airlock and returns after sign-in', async ({ page }) => {
    await page.route('**/api/v1/auth/local/signin', (route) =>
      route.fulfill({ json: { token: 'e2e-fresh', expiresAt: '2099-01-01T00:00:00Z', user: { id: 'u1', email: 'e2e@cooker.local', name: 'E2E', role: 'admin', roles: ['admin'] } } }),
    );
    await page.goto('/pipelines');
    await expect(page).toHaveURL(/\/signin$/);
    await page.getByLabel('Email').fill('e2e@cooker.local');
    await page.getByLabel('Password', { exact: true }).fill('correct horse');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/pipelines$/);
    await expect(page.locator('a.chart-name').first()).toBeVisible();
  });
});

test('configured airlock offers both methods and starts the intended SSO flow', async ({ page }) => {
  test.setTimeout(75_000);
  const root = resolve(import.meta.dirname, '..');
  const outDir = await mkdtemp(join(tmpdir(), 'cooker-oidc-build-'));
  let site: Awaited<ReturnType<typeof preview>> | undefined;
  try {
    site = await preview({ root, envDir: false, logLevel: 'error', build: { outDir }, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
    const address = site.httpServer.address();
    if (!address || typeof address === 'string') throw new Error('The isolated OIDC preview did not bind a TCP port');
    const origin = `http://127.0.0.1:${address.port}`;
    const issuer = origin + '/fixture-oidc';
    // OIDC settings are compile-time. Use the real app with an isolated build
    // and a same-origin fixture issuer, without loading local .env files.
    const define = Object.fromEntries(Object.entries({
      VITE_OIDC_ENABLED: 'true', VITE_LOCAL_AUTH_ENABLED: 'true', VITE_OIDC_AUTHORITY: issuer, VITE_OIDC_CLIENT_ID: 'cooker-e2e',
    }).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)]));
    const options = { root, envDir: false, envPrefix: [], define, logLevel: 'error', build: { outDir } };
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
      "import { build } from 'vite'; await build(JSON.parse(process.argv[1]));", JSON.stringify(options)],
    { cwd: root, timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
    await mockApi(page);
    await page.route('**/api/v1/auth/methods', (route) => route.fulfill({
      json: { oidc: { enabled: true }, local: { enabled: true, allowSignup: true } },
    }));
    const requests: string[] = [];
    await page.route(issuer + '/**', (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      requests.push(`${req.method()} ${path}`);
      if (path === '/fixture-oidc/.well-known/openid-configuration') return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': origin },
        json: { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/keys' },
      });
      if (path === '/fixture-oidc/authorize') return route.fulfill({ contentType: 'text/html', body: '<title>Fixture sign-in</title>' });
      return route.abort();
    });
    await page.goto(origin + '/signin');
    const card = page.locator('.airlock-card');
    await expect(card.getByLabel('Email')).toBeVisible();
    await expect(card.getByLabel('Password', { exact: true })).toBeVisible();
    const sso = card.getByRole('button', { name: 'Continue with single sign-on' });
    await expect(sso).toBeVisible();
    await sso.click();
    await page.waitForURL((url) => url.origin === origin && url.pathname === '/fixture-oidc/authorize', { timeout: 8_000 });
    const params = new URL(page.url()).searchParams;
    expect(params.get('client_id')).toBe('cooker-e2e');
    expect(params.get('redirect_uri')).toBe(origin + '/callback');
    expect(params.get('response_type')).toBe('code');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toBeTruthy();
    expect(params.get('state')).toBeTruthy();
    expect(requests).toEqual(['GET /fixture-oidc/.well-known/openid-configuration', 'GET /fixture-oidc/authorize']);
  } finally {
    try { await site?.close(); } finally { await rm(outDir, { recursive: true, force: true }); }
  }
});
