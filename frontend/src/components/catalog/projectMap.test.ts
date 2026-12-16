import { describe, expect, it } from 'vitest';
import { buildNodes, connectionURL, currentReview, databaseSummary, possiblePeers, sameSync, serviceNames,
  storesIn, targets, type ProjectMap } from './projectMap';

const fixture: ProjectMap = {
  name: 'Shop', projectId: 'prj_shop', flowId: 'vflow_shop', productionId: 'dpl_one',
  services: [{ name: 'web' }, { name: 'worker' }], serviceState: 'observed',
  storageState: 'observed', stores: [
    { id: 'db', kind: 'postgresql', product: 'Neon', name: 'shop', environments: ['production', 'preview'] },
    { id: 'files', kind: 'files', product: 'Vercel Blob', name: 'shop', environments: ['production'] },
    { id: 'dev', kind: 'database', product: 'Turso', name: 'sandbox', environments: ['development', 'test-stage'] },
  ],
  review: {
    projectId: 'prj_shop', deploymentId: 'dpl_one', components: [
      { name: 'web', kind: 'React', reference: 'web/index.ts' },
      { name: 'api', kind: 'Go', parent: 'web', via: 'Calls /api', reference: 'api/main.go' },
      { name: 'Billing', kind: 'API', parent: 'api', via: 'Calls billing', reference: 'api/payment.go', possiblePeer: 'prj_billing' },
    ],
    consumers: [{ storeId: 'db', service: 'api', reference: 'api/db.go:4' }],
  },
};

describe('project connections', () => {
  it('combines the reviewed deployment and reported components once and distinguishes two stores with the same name', () => {
    const nodes = buildNodes(fixture, 'production', []);
    expect(serviceNames(fixture, 'production')).toEqual(['web', 'worker', 'api']);
    expect(nodes.filter(n => n.name === 'web')).toHaveLength(1);
    expect(nodes.find(n => n.name === 'api')?.parent).toBe('service:web');
    expect(nodes.find(n => n.kind === 'database')).toMatchObject({
      name: 'shop', parent: 'service:api', source: 'api/db.go:4', label: 'Neon · PostgreSQL',
    });
    expect(nodes.find(n => n.kind === 'files')).toMatchObject({ name: 'shop', parent: 'project', label: 'Vercel Blob' });
    expect(databaseSummary(fixture, 'production')).toBe('shop');
  });

  it('never lends production services or storage clients to other environments', () => {
    expect(targets(fixture)).toEqual(['production', 'preview', 'development', 'test-stage']);
    expect(buildNodes(fixture, 'preview', []).map(n => n.id)).toEqual(['project', 'resource:db']);
    expect(buildNodes(fixture, 'preview', [])[1]).toMatchObject({ parent: 'project', via: 'Linked store' });
    expect(serviceNames(fixture, 'test-stage')).toEqual([]);
    expect(databaseSummary(fixture, 'development')).toBe('sandbox');
    expect(storesIn(fixture, 'unknown')).toEqual([]);
  });

  it('drops links to reviewed code after a deployment, project or revision mismatch', () => {
    for (const row of [{ ...fixture, reviewOutdated: true }, { ...fixture, productionId: 'dpl_two' }, { ...fixture, projectId: 'prj_other' }]) {
      expect(currentReview(row)).toBeUndefined();
      const nodes = buildNodes(row, 'production', []);
      expect(nodes.some(n => n.source)).toBe(false);
      expect(nodes.find(n => n.kind === 'database')?.parent).toBe('project');
    }
  });

  it('retains stale store identities with a warning, without binding a current code path', () => {
    const stale = { ...fixture, storageState: 'stale' as const };
    expect(databaseSummary(stale, 'production')).toBe('Last observed · shop');
    expect(buildNodes(stale, 'production', []).find(n => n.kind === 'database')).toMatchObject({
      parent: 'project', via: 'Linked store', source: undefined,
    });
    const unknown = { ...fixture, storageState: 'unavailable' as const };
    expect(storesIn(unknown, 'production')).toEqual([]);
    expect(databaseSummary(unknown, 'production')).toBe('Storage unavailable');
    expect(databaseSummary({ ...fixture, stores: fixture.stores.slice(1) }, 'production')).toBe('No database link reported');
  });

  it('only links a possible peer from the same directory and never imports its database', () => {
    const billing = { ...fixture, projectId: 'prj_billing', flowId: 'vflow_billing', name: 'Billing project' };
    const row = { ...fixture, stores: [] };
    expect(buildNodes(row, 'production', [row]).find(n => n.kind === 'peer')?.peer).toBeUndefined();
    expect(possiblePeers(row, 'production', [row, billing])).toEqual([billing]);
    expect(possiblePeers(row, 'preview', [row, billing])).toEqual([]);
    const nodes = buildNodes(row, 'production', [row, billing]);
    expect(nodes.find(n => n.kind === 'peer')?.peer?.flowId).toBe('vflow_billing');
    expect(nodes.some(n => n.kind === 'database')).toBe(false);
    expect(connectionURL(billing.flowId, 'production')).toBe('/pipelines/synced/vflow_billing?view=connections&target=production');
  });

  it('keeps a peer check tied to both production deployments and the exact destination', () => {
    const peer = { ...fixture, projectId: 'prj_billing', flowId: 'vflow_billing', name: 'Billing', productionId: 'dpl_bill' };
    for (const method of ['public-client', 'health-correlation'] as const) {
      const check = { deploymentId: peer.productionId, method, checkedAt: '2026-01-03T20:05:00Z' };
      const source = { ...fixture, review: { ...fixture.review!, revision: 'a'.repeat(40), components: fixture.review!.components.map(n =>
        n.possiblePeer ? { ...n, peerCheck: check } : n) } };
      const find = (a: ProjectMap, b: ProjectMap) => buildNodes(a, 'production', [a, b]).find(n => n.kind === 'peer');
      expect(find(source, peer)).toMatchObject({ peerCheck: check, observed: check.checkedAt });
      expect(find({ ...source, review: { ...source.review, revision: undefined } }, peer)?.peerCheck).toBeUndefined();
      expect(find(source, { ...peer, productionId: 'dpl_next' })?.peerCheck).toBeUndefined();
      expect(find(source, { ...peer, projectId: 'prj_other' })?.peer).toBeUndefined();
      expect(find({ ...source, productionId: 'dpl_next' }, peer)).toBeUndefined();
      expect(buildNodes(source, 'preview', [source, peer]).some(n => n.peerCheck)).toBe(false);
    }
  });

  it('requires matching sync evidence before joining a project with its map', () => {
    expect(sameSync('2026-11-20T04:00:00Z', '2026-11-20T11:00:00+07:00')).toBe(true);
    expect(sameSync('2026-11-20T04:00:00Z', '2026-11-20T04:00:01Z')).toBe(false);
    expect(sameSync(undefined, undefined)).toBe(false);
  });
});
