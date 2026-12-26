import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mockApi } from './fixtures/api';
import type { VercelConnection } from '../src/types/vercel';
import type { CatalogApp, CatalogDeployment, CatalogPipeline, CatalogService } from '../src/types/catalog';

test('a native pipeline opens its own run history and returns to its graph', async ({ page }) => {
  await mockApi(page);
  // The catalog row is available, but its pipeline falls outside the picker's first page.
  await page.route('**/api/v1/pipelines?*', (route) => route.fulfill({ json: [] }));
  await page.goto('/pipelines');
  await page.getByRole('link', { name: 'Run history for gates', exact: true }).click();
  await expect(page).toHaveURL(/\/runs\?pipeline=gates$/);
  await expect(page.getByRole('combobox', { name: 'Pipeline', exact: true })).toHaveValue('gates');
  const graph = page.getByRole('link', { name: 'Open pipeline graph', exact: true });
  await expect(graph).toHaveAttribute('href', '/pipelines/gates/edit');
  await graph.click();
  await expect(page).toHaveURL(/\/pipelines\/gates\/edit$/);
});

test('Runs clears the selected pipeline and its links when the list is denied on refresh', async ({ page }) => {
  await mockApi(page);
  await page.goto('/runs?pipeline=gates');
  const graph = page.getByRole('link', { name: 'Open pipeline graph', exact: true });
  await expect(graph).toBeVisible();
  await page.route('**/api/v1/pipelines?*', (route) => route.fulfill({ status: 403, json: { error: 'Access denied' } }));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(graph).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'gates', exact: true })).toHaveCount(0);
  await expect(page.locator('.workspace-run-row')).toHaveCount(0);
});

const capabilities = { edit: false, deploy: false, inspect: true, logs: false };
const production: CatalogDeployment = { id: 'prod-old-outside-history', provider: 'vercel', status: 'READY', environment: 'production', createdAt: '2026-10-01T00:00:00Z', url: 'https://cook-prod.vercel.app', productionUrls: ['https://cooker.example.com'], inspectorUrl: 'https://vercel.com/fixture/cooker/prod', sourceLabel: 'Uploaded Cooker landing bundle', artifactSha256: 'a'.repeat(64), aliasFreshness: { state: 'stale', observedAt: '2026-09-30T00:00:00Z', error: 'Production aliases could not be refreshed; any previous observation is retained' }, metadataFreshness: { state: 'stale', observedAt: '2026-10-01T00:00:00Z', error: 'Retained service metadata; provider detail lookup failed.' } };
const preview: CatalogDeployment = { id: 'preview-new', provider: 'vercel', status: 'BUILDING', environment: 'preview', createdAt: '2026-10-02T00:00:00Z', inspectorUrl: 'https://vercel.com/fixture/cooker/preview' };
const imported: CatalogApp = { id: 'vapp_fixture', name: 'Cooker landing', provider: 'vercel', management: 'vercel', href: '/apps/synced/vapp_fixture', pipelineId: 'vflow_fixture', framework: 'static', health: 'unknown', sourceLabel: production.sourceLabel, artifactSha256: production.artifactSha256, latestDeployment: preview, productionDeployment: production, freshness: { state: 'fresh', observedAt: '2026-10-02T00:00:00Z' }, metadataFreshness: { state: 'stale', observedAt: '2026-09-30T00:00:00Z', error: 'Retained project metadata; repository lookup failed.' }, capabilities };
const native: CatalogApp = { id: 'native', nativeAppId: 'native', name: 'n8n queue', provider: 'docker-host', management: 'cooker', href: '/apps/native', health: 'unknown', repository: 'fixture/n8n', branch: 'main', freshness: { state: 'recorded' }, capabilities: { ...capabilities, edit: true, deploy: true } };
const flow: CatalogPipeline = { id: 'vflow_fixture', name: 'Cooker landing flow', provider: 'vercel', management: 'vercel', kind: 'provider-flow', href: '/pipelines/synced/vflow_fixture', appId: imported.id, appName: imported.name, latestDeployment: preview, sourceLabel: production.sourceLabel, artifactSha256: production.artifactSha256, freshness: imported.freshness, capabilities };
const services: CatalogService[] = [
  { id: 'aggregate', appId: imported.id, appName: imported.name, appHref: imported.href, name: 'Application', provider: 'vercel', management: 'vercel', environment: 'production', status: 'ready', health: 'unknown', definition: 'aggregate', deploymentId: production.id, inspectorUrl: production.inspectorUrl, error: 'This is the application deployment. Vercel did not report its detailed component inventory.' },
  { id: 'site', appId: imported.id, appName: imported.name, appHref: imported.href, name: 'Landing site', provider: 'vercel', management: 'vercel', environment: 'production', status: 'ready', health: 'unknown', definition: 'deployed', deploymentId: production.id, inspectorUrl: production.inspectorUrl },
  { id: 'preview', appId: imported.id, appName: imported.name, appHref: imported.href, name: 'Preview site', provider: 'vercel', management: 'vercel', environment: 'preview', status: 'building', health: 'unknown', definition: 'deployed', deploymentId: preview.id, inspectorUrl: preview.inspectorUrl },
  { id: 'worker', appId: native.id, appName: native.name, appHref: native.href, name: 'n8n worker', provider: 'docker-host', management: 'cooker', environment: 'team-staging', status: 'configured', health: 'unknown', definition: 'configured' },
];
async function catalog(page: Page, partial = false) {
  await mockApi(page);
  await page.route('**/api/v1/admin/system/storage', route => route.fulfill({ json: {
    storage: { engine: 'postgresql', database: 'catalog_fixture', version: '16.8', appliedMigrations: 39, pageChecksums: false, transport: 'tcp' },
    cookerVersion: 'v0.3.0-test', checkedAt: '2026-10-02T02:00:00Z',
  } }));
  const writes: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/v1/') && !['GET', 'HEAD'].includes(r.method()) && !r.url().includes('ws-tickets')) writes.push(r.method() + ' ' + new URL(r.url()).pathname); });
  await page.route('**/api/v1/catalog/**', (route) => {
    const u = new URL(route.request().url()); const path = u.pathname; const q = u.searchParams;
    const sources = [{ provider: 'cooker', available: true }, { provider: 'vercel', available: !partial, error: partial ? 'Synchronization temporarily unavailable; retained records shown.' : undefined }];
    if (path.endsWith('/apps/vapp_fixture')) return route.fulfill({ json: { app: imported, pipeline: flow, services: services.filter((s) => s.appId === imported.id), deployments: [preview], sources } });
    if (path.endsWith('/pipelines/vflow_fixture')) return route.fulfill({ json: { pipeline: flow, app: imported, services, deployments: [preview], sources } });
    let items: (CatalogApp | CatalogPipeline | CatalogService)[] = path.endsWith('/apps') ? [native, imported] : path.endsWith('/services') ? services : [flow];
    items = items.filter((item) => (!q.get('management') || q.get('management') === item.management) && (!q.get('provider') || q.get('provider') === item.provider) && (!q.get('q') || item.name.toLowerCase().includes(q.get('q')!.toLowerCase())));
    if (path.endsWith('/services')) items = (items as CatalogService[]).filter((s) => (!q.get('appId') || q.get('appId') === s.appId) && (!q.get('status') || q.get('status') === s.status) && (!q.get('environment') || (q.get('environment') === 'production_first' ? s.management === 'cooker' || s.environment === 'production' : s.environment === q.get('environment'))));
    const limit = Number(q.get('limit')) || 24; const offset = Number(q.get('offset')) || 0;
    return route.fulfill({ json: { items: items.slice(offset, offset + limit), total: items.length, limit, offset, sources } });
  });
  return writes;
}

test('Apps combines native and imported ownership with isolated stale-source warning', async ({ page }) => {
  const writes = await catalog(page, true);
  await page.goto('/apps');
  await expect(page.getByRole('heading', { name: 'n8n queue', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cooker landing', exact: true })).toBeVisible();
  await expect(page.getByText('Some sources are unavailable')).toBeVisible();
  await expect(page.getByText('Project metadata', { exact: true })).toBeVisible();
  await expect(page.getByText(/Retained project metadata; repository lookup failed/)).toContainText('stale · observed');
  await expect(page.getByRole('link', { name: 'Manage app →' })).toHaveAttribute('href', '/apps/native');
  await page.getByLabel('Managed by', { exact: true }).selectOption('vercel');
  await expect(page.getByRole('heading', { name: 'n8n queue', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Inspect app →' }).click();
  await expect(page).toHaveURL(/\/apps\/synced\/vapp_fixture$/);
  await expect(page.getByRole('heading', { name: 'Production deployment', exact: true })).toBeVisible();
  await expect(page.getByText('Production alias observation', { exact: true })).toBeVisible();
  await expect(page.getByText('Last-observed production aliases', { exact: true })).toBeVisible();
  await expect(page.getByText(/Production aliases could not be refreshed/)).toContainText('stale · observed');
  await expect(page.getByText('Project metadata', { exact: true })).toBeVisible();
  await expect(page.getByText(/Retained project metadata; repository lookup failed/)).toContainText('stale · observed');
  await expect(page.getByRole('link', { name: 'cooker.example.com ↗' })).toHaveAttribute('href', 'https://cooker.example.com/');
  await expect(page.getByRole('button', { name: /Deploy|Delete|Edit/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Inspect / logs in Vercel ↗' }).first()).toHaveAttribute('href', production.inspectorUrl!);
  expect(writes).toEqual([]);
});

test('Services defaults to production plus native records and explicitly opts into previews', async ({ page }) => {
  await catalog(page);
  const request = page.waitForRequest((r) => r.url().includes('/catalog/services?'));
  await page.goto('/services');
  expect(new URL((await request).url()).searchParams.get('environment')).toBe('production_first');
  await expect(page.getByRole('heading', { name: 'Landing site', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Application', exact: true })).toBeVisible();
  await expect(page.getByText('Application deployment', { exact: true })).toBeVisible();
  await expect(page.getByText('This is the application deployment. Vercel did not report its detailed component inventory.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'n8n worker', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Preview site', exact: true })).toHaveCount(0);
  await expect(page.getByText('docker-host · team-staging')).toBeVisible();
  await page.getByLabel('Environment', { exact: true }).selectOption('');
  await expect(page.getByRole('heading', { name: 'Latest previews' })).toBeVisible();
  await page.getByLabel('App', { exact: true }).selectOption('vapp_fixture');
  await expect(page.getByRole('heading', { name: 'n8n worker', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/appId=vapp_fixture/);
  await page.reload();
  await expect(page.getByLabel('App', { exact: true })).toHaveValue('vapp_fixture');
  await expect(page.getByRole('heading', { name: 'n8n worker', exact: true })).toHaveCount(0);
  await page.getByLabel('App', { exact: true }).selectOption('native');
  await expect(page).toHaveURL(/appId=native/);
  await expect(page.getByRole('heading', { name: 'n8n worker', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('App', { exact: true })).toHaveValue('vapp_fixture');
  await expect(page.getByRole('heading', { name: 'n8n worker', exact: true })).toHaveCount(0);
});

test('flow source belongs to selected deployment, with production outside history retained', async ({ page }) => {
  const writes = await catalog(page);
  await page.goto('/pipelines/synced/vflow_fixture');
  const graph = page.locator('.catalog-flow-panel');
  await expect(graph.getByText('Uploaded Cooker landing bundle', { exact: true })).toBeVisible();
  await expect(graph.getByText('a'.repeat(64), { exact: true })).toBeVisible();
  await expect(graph.getByText(/Retained service metadata/)).toContainText('stale · observed');
  await expect(graph.getByText(/Production aliases could not be refreshed/)).toContainText('stale · observed');
  await expect(graph.getByRole('link', { name: 'Deployment URL ↗' })).toHaveAttribute('href', new URL(production.url!).href);
  await expect(graph.getByRole('link', { name: 'cooker.example.com ↗' })).toHaveAttribute('href', 'https://cooker.example.com/');
  await graph.getByRole('button', { name: /2 · Deployment targets/ }).focus();
  await page.keyboard.press('Enter');
  await expect(graph.locator('.catalog-connection-explanation')).toContainText('Only confirmed production aliases');
  await page.getByLabel('Deployment to inspect').selectOption(preview.id);
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  await graph.getByRole('button', { name: /1 · Source relationship unknown/ }).click();
  await expect(graph.locator('.catalog-connection-explanation')).toContainText('does not identify this deployment’s source');
  await graph.getByRole('button', { name: 'Step list', exact: true }).click();
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  await expect(graph.locator('.catalog-connection-explanation')).toContainText('Source relationship unknown');
  await expect(graph.getByText('a'.repeat(64), { exact: true })).toHaveCount(0);
  await expect(graph.getByRole('link', { name: 'Deployment URL ↗' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Run|Save|Deploy|Approve)$/ })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('Cloud opens the exact scoped deployment and the DAG switches targets without writes', async ({ page }) => {
  const writes = await catalog(page);
  const connections = ['east', 'west'].map(id => ({
    id, name: id, identity: { id, name: id, scope: 'team' }, enabled: true, hasToken: true,
    version: 1, projectIds: ['same-project'], lastSuccessAt: new Date().toISOString(),
  }));
  const projects = connections.map(c => ({
    connectionId: c.id, id: 'same-project', name: 'Storefront',
    catalogPipelineId: c.id === 'west' ? flow.id : 'vflow_east',
  }));
  await page.route('**/api/v1/cloud/inventory', route => route.fulfill({ json: { enabled: false, results: [] } }));
  await page.route('**/api/v1/integrations/vercel', route => route.fulfill({ json: {
    connections, projects,
    deployments: connections.map(c => ({
      connectionId: c.id, id: preview.id, projectId: 'same-project', name: 'Storefront',
      target: 'preview', state: 'BUILDING', url: '', createdAt: preview.createdAt,
    })),
  } }));
  await page.goto('/cloud');
  const links = page.getByRole('link', { name: /View project DAG for Storefront/ });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute('href', '/pipelines/synced/vflow_east?deployment=preview-new');
  await page.getByRole('combobox', { name: 'Vercel account or team', exact: true }).selectOption('west');
  await links.click();
  await expect(page).toHaveURL('/pipelines/synced/vflow_fixture?deployment=preview-new');
  const graph = page.getByRole('region', { name: /vercel deployment flow/i });
  await expect(graph.getByRole('button', { name: /Deployment preview-new/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  const productionAlias = graph.getByRole('link', { name: 'cooker.example.com ↗', exact: true });
  await expect(productionAlias).toHaveCount(0);
  const prod = graph.getByRole('button', { name: /Deployment prod-old-outside-history/ });
  await prod.focus();
  await page.keyboard.press('Enter');
  await expect(prod).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(production.id);
  await expect(graph.getByText('Uploaded Cooker landing bundle', { exact: true })).toBeVisible();
  await expect(productionAlias).toHaveAttribute('href', 'https://cooker.example.com/');
  await page.goBack();
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(preview.id);
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  await expect(productionAlias).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('imported pipeline list navigates only to read-only flow', async ({ page }) => {
  const writes = await catalog(page);
  await page.goto('/pipelines');
  await page.getByLabel('Managed by', { exact: true }).selectOption('vercel');
  await page.getByRole('button', { name: 'Inspect provider flow →' }).click();
  await expect(page).toHaveURL(/\/pipelines\/synced\/vflow_fixture$/);
  expect(writes).toEqual([]);
});

test('catalog request failure remains retryable', async ({ page }) => {
  await catalog(page);
  let fail = true;
  await page.route('**/api/v1/catalog/apps?*', (route) => fail ? route.fulfill({ status: 503, json: { error: 'Catalog temporarily unavailable' } }) : route.fallback());
  await page.goto('/apps');
  await expect(page.getByRole('alert')).toContainText('Catalog temporarily unavailable');
  fail = false;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cooker landing', exact: true })).toBeVisible();
});

test('provider detail remains readable at 320px and has no serious accessibility violations', async ({ page }) => {
  await catalog(page);
  await page.setViewportSize({ width: 320, height: 820 });
  await page.goto('/pipelines/synced/vflow_fixture');
  await expect(page.locator('.catalog-flow-nodes>li')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Cooker landing flow', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((v) => ['critical', 'serious'].includes(v.impact ?? ''))).toEqual([]);
});

test('the DAG distinguishes Cooker storage from project dependencies and shows every target', async ({ page }) => {
  const writes = await catalog(page);
  const stage = { ...preview, id: 'stage-new', environment: 'staging', gitBranch: 'next', gitCommitSHA: 'cb14f1ad87234600' };
  const old = { ...stage, id: 'stage-old', createdAt: '2026-09-27T04:00:00Z' };
  await page.route('**/api/v1/catalog/pipelines/vflow_fixture', route => route.fulfill({ json: {
    pipeline: flow, app: imported, services: [], deployments: [old, stage, preview], sources: [],
  } }));
  await page.goto('/pipelines/synced/vflow_fixture?deployment=stage-old');
  const graph = page.getByLabel('Vercel project deployment graph');
  await expect(graph).toContainText('3 environments');
  await expect(graph).toContainText('Not reported');
  await expect(graph).not.toContainText('catalog_fixture');
  await expect(graph.getByRole('button', { name: /Deployment stage-old/ })).toHaveAttribute('aria-pressed','true');
  const newer = graph.getByRole('button', { name: /Deployment stage-new/ });
  await expect(newer).toContainText('next · cb14f1ad8723');
  await newer.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(stage.id);
  await expect(graph.getByRole('button', { name: /Deployment stage-old/ })).toHaveCount(0);
  await expect(graph).toContainText('2 records');
  const storage = page.getByRole('region', { name: 'Cooker storage' });
  await expect(storage).toContainText('PostgreSQL 16.8');
  await expect(storage).toContainText('catalog_fixture');
  await expect(storage).toContainText('39 migrations applied');
  await expect(storage).toContainText('Page checksums off');
  await expect(storage).toContainText('TCP');
  await expect(storage).toContainText('v0.3.0-test');
  await page.getByRole('button', { name: 'Step list', exact: true }).click();
  await expect(storage).toContainText('catalog_fixture');
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(stage.id);
  expect(writes).toEqual([]);
});

test('storage failures do not lose the DAG, reveal driver errors or imply a database', async ({ page }) => {
  const writes = await catalog(page);
  let failing = true;
  await page.route('**/api/v1/admin/system/storage', route => failing
    ? route.fulfill({ status: 503, json: { error: 'private-database-canary' } })
    : route.fulfill({ json: { storage: { engine: 'memory' }, cookerVersion: 'dev', checkedAt: new Date().toISOString() } }));
  await page.goto('/pipelines/synced/vflow_fixture');
  await expect(page.getByText('Storage unavailable')).toBeVisible();
  await expect(page.getByText('private-database-canary')).toHaveCount(0);
  await page.getByLabel('Deployment to inspect').selectOption(preview.id);
  failing = false;
  await page.getByRole('button', { name: 'Retry storage check' }).click();
  await expect(page.getByText('Cleared on restart')).toBeVisible();
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(preview.id);
  await expect(page.getByText('PostgreSQL', { exact: false })).toHaveCount(0);
  expect(writes).toEqual([]);
});

async function projectConnections(page: Page) {
  const writes = await catalog(page);
  const endpoint = '**/api/v1/admin/integrations/vercel/dependencies';
  const project = {
    name: imported.name, projectId: 'prj_web', flowId: flow.id, productionId: production.id,
    services: [{ name: 'web' }], serviceState: 'observed', storageState: 'observed',
    stores: [
      { id: 's1', name: 'shop', product: 'Neon', kind: 'postgresql', environments: ['production'] },
      { id: 's2', name: 'shop', product: 'Vercel Blob', kind: 'files', environments: ['production', 'preview'] },
    ],
    review: {
      projectId: 'prj_web', deploymentId: production.id, revision: 'd'.repeat(40),
      components: [
        { name: 'web', kind: 'Next.js', reference: 'index.ts' },
        { name: 'feedback', parent: 'web', via: 'Calls /api', kind: 'Function', reference: 'api/feedback.ts' },
        { name: 'Search', parent: 'web', via: 'Searches', kind: 'API', reference: 'api/search.ts', possiblePeer: 'prj_other' },
      ],
      consumers: [{ storeId: 's1', service: 'feedback', reference: 'api/feedback.ts:51' }],
    },
  };
  const other = {
    projectId: 'prj_other', flowId: 'vflow_other', name: 'Search API', services: [], serviceState: 'no-production',
    storageState: 'observed', stores: [{ id: 's3', name: 'dev-only', product: 'Neon', kind: 'postgresql', environments: ['development'] }],
  };
  const pending = { ...other, projectId: 'prj_fail', flowId: 'vflow_fail', name: 'Unconfirmed', storageState: 'unavailable', stores: [] };
  const inventory = { lastSuccessAt: flow.freshness.observedAt, projects: [project, other, pending], refreshFailed: false };
  await page.route(endpoint, route => route.fulfill({ json: inventory }));
  await page.route('**/api/v1/catalog/pipelines/vflow_other', route => route.fulfill({ json: {
    pipeline: { ...flow, id: other.flowId, name: other.name, appName: other.name, latestDeployment: undefined }, services: [], deployments: [], sources: [],
  } }));
  await page.route('**/api/v1/integrations/vercel', route => route.fulfill({ json: {
    connections: [{ id: 'workstation-cli', name: 'Fixture', enabled: true, workstationCli: true, hasToken: false,
      identity: { id: 'team_fixture', name: 'Fixture', scope: 'team' }, teamId: 'team_fixture', version: 1, syncing: false,
      createdAt: '2026-10-01T12:00:00Z', updatedAt: '2026-10-02T00:00:00Z',
      lastSuccessAt: inventory.lastSuccessAt, projectIds: inventory.projects.map(p => p.projectId) } satisfies VercelConnection],
    projects: inventory.projects.map(p => ({ id: p.projectId, name: p.name, connectionId: 'workstation-cli', catalogPipelineId: p.flowId })),
    deployments: [], historyLimit: 100, syncIntervalSeconds: 120,
  } }));
  return { writes, endpoint, inventory };
}

test('Cloud filters database links separately from unavailable checks and opens the matching DAG', async ({ page }) => {
  const { writes } = await projectConnections(page);
  await page.goto('/cloud');
  await page.getByRole('button', { name: 'Service connections', exact: true }).click();
  const list = page.getByRole('region', { name: 'Project connections' });
  await expect(list.locator('.map-record')).toHaveCount(3);
  await expect(list.getByRole('status')).toContainText('1 incomplete storage check');
  const db = list.getByRole('combobox', { name: 'Database', exact: true });
  await db.selectOption('other');
  await expect(list.locator('.map-record')).toHaveCount(1);
  await expect(list.locator('.map-record')).toContainText('Search API');
  await db.selectOption('incomplete');
  await expect(list.locator('.map-record')).toContainText('Unconfirmed');
  await db.selectOption('linked');
  await list.getByRole('searchbox').fill('feedback');
  await list.getByRole('link', { name: /Cooker landing/ }).click();
  await expect(page).toHaveURL(/vflow_fixture\?view=connections&target=production$/);
  await expect(page.locator('.map-node[data-kind=database]')).toHaveAttribute('data-parent', 'service:feedback');
  await expect(page.locator('.map-node[data-kind=files]')).toHaveAttribute('data-parent', 'project');
  await expect(page.locator('.map-inspector')).toContainText('api/feedback.ts:51');
  await page.locator('.map-node[data-kind=peer]').press('Enter');
  await expect(page.locator('.map-inspector')).toContainText('exact destination has not been verified');
  await expect(page.getByRole('link', { name: /Inspect possible destination/ })).toHaveAttribute('href', '/pipelines/synced/vflow_other?view=connections&target=production');
  await page.goBack();
  await expect(list.locator('.map-record')).toHaveCount(3);
  await page.getByRole('combobox', { name: 'Vercel project', exact: true }).selectOption('workstation-cli:prj_other');
  await expect(list.locator('.map-record')).toHaveCount(1);
  await expect(list.locator('.map-record')).toContainText('Search API');
  expect(writes).toEqual([]);
});

test('Back to results restores the connection search and keyboard position in this tab only', async ({ page }) => {
  const { writes } = await projectConnections(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/cloud?view=connections');
  const list = page.getByRole('region', { name: 'Project connections' });
  const account = page.getByRole('combobox', { name: 'Vercel account or team', exact: true });
  const project = page.getByRole('combobox', { name: 'Vercel project', exact: true });
  await account.selectOption('workstation-cli');
  await project.selectOption('workstation-cli:prj_other');
  const env = list.getByLabel('Environment');
  const db = list.getByLabel('Database');
  const search = list.getByRole('searchbox');
  const row = list.getByRole('link', { name: /^Search API\b/ });
  await env.selectOption('development');
  await db.selectOption('linked');
  await search.fill('dev-only');
  await row.press('Enter');
  await expect(page.getByLabel('Map environment')).toHaveValue('development');
  await page.getByLabel('Map environment').selectOption('preview');
  await page.getByLabel('Switch project').selectOption('vflow_fixture');
  await expect(page.getByLabel('Switch project')).toHaveValue('vflow_fixture');
  await page.getByRole('link', { name: /Back to results/ }).press('Enter');
  await expect(page).toHaveURL(/\/cloud\?view=connections$/);
  await expect(row).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const focus = await new AxeBuilder({ page }).include('.map-directory').analyze();
  expect(focus.violations.filter(v => ['critical', 'serious'].includes(v.impact ?? ''))).toEqual([]);
  await expect(env).toHaveValue('development');
  await expect(db).toHaveValue('linked');
  await expect(search).toHaveValue('dev-only');
  await expect(account).toHaveValue('workstation-cli');
  await expect(project).toHaveValue('workstation-cli:prj_other');
  expect(await page.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]).includes('dev-only'))).toBe(false);
  await page.reload();
  await expect(search).toHaveValue('');
  await expect(list.getByRole('link')).toHaveCount(3);
  expect(writes).toEqual([]);
});

test('returning after a new sync drops the previous snapshot selection', async ({ page }) => {
  const { inventory, writes } = await projectConnections(page);
  await page.goto('/cloud?view=connections');
  const list = page.getByRole('region', { name: 'Project connections' });
  await list.getByRole('searchbox').fill('landing');
  await list.getByRole('link', { name: /Cooker landing/ }).click();
  const back = page.getByRole('link', { name: /Back to results/ });
  await expect(back).toBeVisible();
  inventory.lastSuccessAt = '2026-10-03T15:00:00Z';
  await back.click();
  await expect(list.getByRole('searchbox')).toHaveValue('');
  await expect(list.getByRole('link')).toHaveCount(3);
  await expect(list.getByRole('link').first()).not.toBeFocused();
  expect(writes).toEqual([]);
});

test('incomplete checks and empty connection searches have an accessible way out on mobile', async ({ page }) => {
  const { writes } = await projectConnections(page);
  await page.setViewportSize({ width: 320, height: 800 });
  const error = 'inventory_unavailable_for_this_workspace_until_the_next_refresh';
  await page.route('**/api/v1/cloud/inventory', route => route.fulfill({ status: 503, json: { error } }));
  await page.goto('/cloud?view=connections');
  const list = page.getByRole('region', { name: 'Project connections' });
  await list.getByRole('button', { name: 'Review incomplete checks' }).click();
  await expect(list.getByRole('link')).toContainText('Unconfirmed');
  await list.getByRole('searchbox').fill('no-such-service');
  await expect(list.getByRole('status')).toContainText('No matching projects');
  await expect(list.getByRole('link')).toHaveCount(0);
  await list.getByRole('button', { name: 'Clear filters' }).press('Enter');
  await expect(list.getByRole('searchbox')).toBeFocused();
  await expect(list.getByRole('link')).toHaveCount(3);
  await expect(page.locator('.cloud-inventory-section [role="alert"]')).toHaveText(error);
  expect(await page.locator('.shell-main').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await list.getByRole('link', { name: /^Search API\b/ }).click();
  await expect(page.getByRole('link', { name: /Back to results/ })).toBeInViewport();
  await expect(page.locator('.map-node[data-kind=project]')).toBeInViewport();
  expect(writes).toEqual([]);
});

test('the map switches projects and environments without mixing environments or requiring a deployment', async ({ page }) => {
  const { writes } = await projectConnections(page);
  await page.goto('/pipelines/synced/vflow_fixture?view=connections');
  const env = page.getByLabel('Map environment');
  await env.selectOption('preview');
  await expect(page.locator('.map-node[data-kind=files]')).toHaveCount(1);
  await expect(page.locator('.map-node[data-kind=database], .map-node[data-kind=service]')).toHaveCount(0);
  await page.getByLabel('Switch project').selectOption('vflow_other');
  await expect(env).toHaveValue('preview');
  await expect(page.locator('.map-node')).toHaveCount(1);
  await env.selectOption('production');
  await expect(page.locator('.dependency-map')).toContainText('No production deployment reported');
  await expect(page.locator('.map-storage')).toContainText('dev-only (development)');
  await expect(page.locator('.map-callers a')).toHaveText('Cooker landing →');
  await env.selectOption('development');
  await expect(page.locator('.map-node[data-kind=database]')).toContainText('dev-only');
  await page.reload();
  await expect(env).toHaveValue('development');
  expect(writes).toEqual([]);
});

test('verified API links revert to a candidate after a new destination deployment', async ({ page }) => {
  const { endpoint, inventory, writes } = await projectConnections(page);
  const check = { method: 'health-correlation', deploymentId: 'dpl_api', checkedAt: '2026-01-10T10:00:00Z' };
  let target = check.deploymentId;
  await page.route(endpoint, route => route.fulfill({ json: {
    ...inventory, projects: inventory.projects.map(row => {
      if (row.projectId === 'prj_other') return { ...row, productionId: target, serviceState: 'application' };
      if (!('review' in row)) return row;
      return { ...row, review: { ...row.review,
        components: row.review.components.map(n => n.possiblePeer ? { ...n, peerCheck: check } : n) } };
    }),
  } }));
  await page.goto('/cloud?view=connections');
  await expect(page.getByText('Verified link to Search API')).toBeVisible();
  await page.locator('.map-record').first().click();
  const api = page.locator('.map-node[data-kind=peer]');
  await expect(api).toContainText('Search API · Verified');
  await expect(page.locator('.map-lines path[stroke-dasharray]')).toHaveCount(0);
  await api.press('Enter');
  await expect(page.locator('.map-inspector')).toContainText('Only the health route was tested');
  await expect(page.locator('.map-inspector time')).toHaveAttribute('datetime', check.checkedAt);
  await page.getByRole('link', { name: /Inspect verified destination/ }).click();
  await expect(page.locator('.map-callers')).toContainText('Verified on');
  target = 'dpl_next';
  await page.locator('.map-callers a').click();
  await expect(api).toContainText('Unverified');
  await expect(page.locator('.map-lines path[stroke-dasharray]')).toHaveCount(1);
  expect(writes).toEqual([]);
});

test('the map fences a mismatched refresh and labels previous data after failed sync', async ({ page }) => {
  const { endpoint, inventory, writes } = await projectConnections(page);
  await page.route(endpoint, route => route.fulfill({ json: { ...inventory, lastSuccessAt: '2026-01-01T00:00:00Z' } }));
  await page.goto('/pipelines/synced/vflow_fixture?view=connections');
  await expect(page.getByText(/Refresh the project to match/)).toBeVisible();
  await expect(page.locator('.map-node')).toHaveCount(0);
  await page.route(endpoint, route => route.fulfill({ json: { ...inventory, refreshFailed: true } }));
  await page.getByRole('button', { name: 'Retry details' }).click();
  await expect(page.locator('.map-warning')).toContainText('latest sync failed');
  await expect(page.locator('.map-node[data-kind=database]')).toHaveCount(1);
  expect(writes).toEqual([]);
});

test('connection maps are readable with narrow screens, both themes and reduced motion', async ({ page }) => {
  const { writes } = await projectConnections(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/pipelines/synced/vflow_fixture?view=connections');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    await expect(page.locator('.map-node')).toHaveCount(6);
    if (width === 320) await expect(page.locator('.map-node[data-kind=database] .map-origin')).toHaveText('From feedback');
    else {
      await page.locator('.strip button[aria-label*=theme]').click();
      await expect(page.locator('.map-lines > path')).toHaveCount(5);
    }
    for (const area of ['.shell-main', '.map-diagram', '.map-inspector']) {
      expect(await page.locator(area).evaluate(el => el.scrollWidth <= el.clientWidth + 1), area).toBe(true);
    }
    const results = await new AxeBuilder({ page }).include('.provider-flow').analyze();
    expect(results.violations.filter(v => ['critical', 'serious'].includes(v.impact ?? ''))).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'All project connections' }).click();
  await expect(page.locator('.map-record')).toHaveCount(3);
  expect(await page.locator('.shell-main').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const directory = await new AxeBuilder({ page }).include('.map-directory').analyze();
  expect(directory.violations.filter(v => ['critical', 'serious'].includes(v.impact ?? ''))).toEqual([]);
  expect(writes).toEqual([]);
});

test('viewers can inspect the DAG without requesting administrator storage details', async ({ page }) => {
  const writes = await catalog(page);
  await page.addInitScript(() => localStorage.setItem('cooker.local.token', 'viewer-fixture'));
  await page.route('**/api/v1/auth/local/me', route => route.fulfill({ json: {
    id: 'viewer', email: 'viewer@fixture.invalid', name: 'Viewer', role: 'viewer', roles: ['viewer'],
  } }));
  let reads = 0;
  await page.route('**/api/v1/admin/system/storage', route => { reads++; return route.fulfill({ status: 403 }); });
  await page.route('**/api/v1/admin/integrations/vercel/dependencies', route => { reads++; return route.fulfill({ status: 403 }); });
  await page.goto('/pipelines/synced/vflow_fixture');
  await expect(page.getByLabel('Vercel project deployment graph')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Cooker storage' })).toHaveCount(0);
  await page.goto('/pipelines/synced/vflow_fixture?view=connections');
  await expect(page.getByLabel('Vercel project deployment graph')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connections', exact: true })).toHaveCount(0);
  expect(reads).toBe(0);
  expect(writes).toEqual([]);
});

test('deployment deep links select exact history and missing ids never substitute production', async ({ page }) => {
  await catalog(page);
  await page.goto('/pipelines/synced/vflow_fixture?deployment=preview-new');
  const graph = page.getByRole('region', { name: 'vercel deployment flow', exact: true });
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  await expect(graph.getByText('Uploaded Cooker landing bundle', { exact: true })).toHaveCount(0);
  await page.goto('/pipelines/synced/vflow_fixture?deployment=not-retained');
  await expect(page.getByRole('status').filter({ hasText: 'another deployment’s source will not be substituted' })).toContainText('another deployment’s source will not be substituted');
  await expect(graph).toHaveCount(0);
  await page.getByLabel('Deployment to inspect').selectOption(production.id);
  await expect(graph.getByText('Uploaded Cooker landing bundle', { exact: true })).toBeVisible();
});

test('an older selected release has its own DAG branch and keeps its own source', async ({ page }) => {
  const writes = await catalog(page);
  const prior = { ...preview, id: 'previous-preview', gitBranch: 'release/previous', createdAt: '2026-09-25T09:00:00Z' };
  await page.route('**/api/v1/catalog/pipelines/vflow_fixture', route => route.fulfill({ json: {
    pipeline: flow, app: imported, services: [], deployments: [preview, prior], sources: [],
  } }));
  await page.goto('/pipelines/synced/vflow_fixture?deployment=previous-preview');
  const graph = page.getByRole('region', { name: /vercel deployment flow/i });
  await expect(graph.getByRole('button', { name: /Deployment previous-preview/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(graph.getByText('release/previous', { exact: true })).toBeVisible();
  await expect(graph.getByRole('button', { name: /Deployment prod-old-outside-history/ })).toBeVisible();
  await graph.getByRole('button', { name: /Deployment preview-new/ }).click();
  await expect(graph.getByText('Source not reported', { exact: true })).toBeVisible();
  await expect(graph.getByText('release/previous', { exact: true })).toHaveCount(0);
  await expect(graph.getByRole('button', { name: /Deployment previous-preview/ })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a slow old filter response cannot overwrite the current catalog query', async ({ page }) => {
  await catalog(page);
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let started = false;
  await page.route('**/api/v1/catalog/apps?*', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q !== 'old') return route.fallback();
    started = true;
    await blocked;
    return route.fulfill({ json: { items: [{ ...native, name: 'Obsolete slow result' }], total: 1, limit: 24, offset: 0, sources: [] } });
  });
  await page.goto('/apps');
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('old');
  await expect.poll(() => started).toBe(true);
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('Cooker');
  await expect(page.getByRole('heading', { name: 'Cooker landing', exact: true })).toBeVisible();
  const oldResponse = page.waitForResponse((r) => new URL(r.url()).searchParams.get('q') === 'old');
  release();
  await oldResponse;
  await expect(page.getByRole('heading', { name: 'Obsolete slow result' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Cooker landing', exact: true })).toBeVisible();
});


test('provider choices survive empty filtered pages and selected dynamic filters remain visible', async ({ page }) => {
  await catalog(page);
  await page.goto('/services?environment=custom-retained&status=draining');
  await expect(page.getByRole('heading', { name: 'No service records in this view.' })).toBeVisible();
  await expect(page.getByLabel('Environment', { exact: true })).toHaveValue('custom-retained');
  await expect(page.getByLabel('Environment', { exact: true }).locator('option:checked')).toHaveText('custom-retained');
  await expect(page.getByLabel('Status', { exact: true }).locator('option:checked')).toHaveText('draining');
  const provider = page.getByLabel('Provider', { exact: true });
  await expect(provider.locator('option[value="docker-host"]')).toHaveCount(1);
  await expect(provider.locator('option[value="kubernetes"]')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('no results');
  await expect(page.getByRole('heading', { name: 'No service records in this view.' })).toBeVisible();
  await provider.selectOption('docker-host');
  await expect(provider).toHaveValue('docker-host');
  await expect(provider.locator('option[value="vercel"]')).toHaveCount(1);
  await page.goto('/pipelines');
  await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('no results');
  await expect(page.getByRole('heading', { name: 'No pipelines match this view.' })).toBeVisible();
  await expect(provider.locator('option[value="cooker"]')).toHaveCount(1);
  await expect(provider.locator('option[value="vercel"]')).toHaveCount(1);
});


test('native resource ids in synced routes redirect to canonical Cooker pages', async ({ page }) => {
  const writes = await catalog(page);
  await page.route('**/api/v1/catalog/apps/native', (route) => route.fulfill({ json: { app: native, services: [], deployments: [], sources: [] } }));
  await page.route('**/api/v1/apps/native', (route) => route.fulfill({ json: { id: 'native', name: 'n8n queue', githubRepo: 'fixture/n8n', branch: 'main', healthStatus: 'unknown', deployTarget: { kind: 'docker-host' }, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' } }));
  await page.goto('/apps/synced/native');
  await expect(page).toHaveURL(/\/apps\/native$/);
  await expect(page.getByRole('heading', { name: 'n8n queue', exact: true })).toBeVisible();
  await expect(page.getByText('Synced app · read-only', { exact: true })).toHaveCount(0);
  await page.route('**/api/v1/catalog/pipelines/gates', (route) => route.fulfill({ json: { pipeline: { id: 'gates', name: 'gates', management: 'cooker', provider: 'cooker', kind: 'cooker-dag', href: '/pipelines/gates/edit', freshness: { state: 'recorded' }, capabilities }, services: [], deployments: [], sources: [] } }));
  await page.goto('/pipelines/synced/gates');
  await expect(page).toHaveURL(/\/pipelines\/gates\/edit$/);
  await expect(page.getByText('Vercel provider flow', { exact: true })).toHaveCount(0);
  await expect(page.locator('.catalog-flow-panel')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a saved deployment can be filtered and reopened with on-demand storage details', async ({ page }) => {
  const writes = await catalog(page);
  await page.goto('/pipelines/synced/vflow_fixture');
  const storage = page.getByRole('region', { name: 'Cooker storage' });
  await expect(storage.getByText('PostgreSQL 16.8')).toBeVisible();
  await expect(storage.getByText('catalog_fixture')).toBeHidden();
  await storage.locator('summary').press('Enter');
  await expect(storage.getByText('catalog_fixture')).toBeVisible();
  await storage.locator('summary').press('Space');
  const group = page.getByRole('group', { name: 'Flow display' });
  await group.getByRole('button', { name: 'History', exact: true }).click();
  const list = page.getByRole('region', { name: 'Deployment history' });
  await list.getByRole('combobox', { name: 'Environment', exact: true }).selectOption(preview.environment);
  await expect(list.getByText(/outside this filter/)).toBeVisible();
  await list.getByRole('searchbox').fill('not-present');
  await expect(list.getByRole('status')).toContainText('No matching deployments');
  await list.getByRole('button', { name: 'Clear filters' }).click();
  await list.getByRole('button', { name: /preview-new/ }).click();
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(preview.id);
  await page.getByRole('button', { name: 'Show selection in DAG' }).click();
  await expect(page.locator('.project-dag-release[aria-pressed=true]')).toContainText(preview.id);
  await page.goBack();
  await expect(page.getByLabel('Deployment to inspect')).toHaveValue(production.id);
  expect(writes).toEqual([]);
});
