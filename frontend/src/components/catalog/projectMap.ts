interface ServiceDefinition { name: string; type?: string; framework?: string; runtime?: string }

export interface StoreBinding {
  id: string;
  name: string;
  product: string;
  kind: 'postgresql' | 'database' | 'redis' | 'files' | 'configuration' | 'resource';
  environments: string[];
}
export interface PeerCheck {
  deploymentId: string;
  method: 'public-client' | 'health-correlation';
  checkedAt: string;
}
export interface ReviewedComponent {
  name: string;
  kind: string;
  parent?: string;
  via?: string;
  reference: string;
  possiblePeer?: string;
  peerCheck?: PeerCheck;
}
export interface ProjectMap {
  projectId: string;
  flowId: string;
  name: string;
  framework?: string;
  productionId?: string;
  serviceState: 'observed' | 'application' | 'no-production' | 'unavailable' | 'stale';
  serviceObservedAt?: string;
  services: ServiceDefinition[];
  storageState: 'observed' | 'stale' | 'unavailable';
  storageObservedAt?: string;
  stores: StoreBinding[];
  review?: {
    projectId: string;
    deploymentId: string;
    revision?: string;
    components: ReviewedComponent[];
    consumers: { storeId: string; service: string; reference: string }[];
    note?: string;
  };
  reviewOutdated?: boolean;
}
export interface ProjectMaps { projects: ProjectMap[]; lastSuccessAt?: string; refreshFailed: boolean }

export function currentReview(row: ProjectMap) {
  const review = row.review;
  return !row.reviewOutdated && row.productionId && review?.projectId === row.projectId && review.deploymentId === row.productionId
    ? review : undefined;
}

export function targets(row: ProjectMap) {
  return Array.from(new Set(['production', 'preview', 'development', ...row.stores.flatMap(item => item.environments)]));
}

export function storesIn(row: ProjectMap, env: string) {
  return row.storageState === 'unavailable' ? [] : row.stores.filter(s => s.environments.includes(env));
}
export const database = (item: StoreBinding) => ['postgresql', 'database', 'redis'].includes(item.kind);
export const storeType = (item: StoreBinding) =>
  item.kind === 'postgresql' ? item.product + ' · PostgreSQL' : item.product;
export function databaseSummary(row: ProjectMap, env: string) {
  if (row.storageState === 'unavailable') return 'Storage unavailable';
  const stores = storesIn(row, env).filter(database);
  const summary = stores.length ? stores.map(store => store.name).join(', ') : 'No database link reported';
  return row.storageState === 'stale' ? 'Last observed · ' + summary : summary;
}
export function serviceNames(row: ProjectMap, env: string) {
  if (env !== 'production') return [];
  const components = currentReview(row)?.components.filter(s => !s.possiblePeer) ?? [];
  return Array.from(new Set([...row.services.map(s => s.name), ...components.map(s => s.name)]));
}

export function possiblePeers(row: ProjectMap, env: string, directory: ProjectMap[]) {
  if (env !== 'production') return [];
  const candidates = new Set(currentReview(row)?.components.map(c => c.possiblePeer));
  return directory.filter(p => candidates.has(p.projectId) && p.projectId !== row.projectId);
}

export function peerCheckFor(caller: ProjectMap, destination: ProjectMap, component?: ReviewedComponent) {
  const review = currentReview(caller);
  if (!review?.revision || !destination.productionId || destination.projectId === caller.projectId) return;
  const n = component ?? review.components.find(item => item.possiblePeer === destination.projectId && item.peerCheck);
  const check = n?.peerCheck;
  if (!check || n?.possiblePeer !== destination.projectId || !review.components.includes(n)) return;
  if (check.deploymentId !== destination.productionId || !Number.isFinite(Date.parse(check.checkedAt))) return;
  if (check.method === 'public-client' || check.method === 'health-correlation') return check;
}

export function connectionURL(flowId: string, env: string) {
  return '/pipelines/synced/' + encodeURIComponent(flowId) + '?view=connections&target=' + encodeURIComponent(env);
}
export function sameSync(observed?: string, current?: string) {
  return !!observed && !!current && (observed === current || Date.parse(observed) === Date.parse(current));
}

export interface MapNode {
  id: string;
  parent?: string;
  name: string;
  kind: 'project' | 'service' | 'database' | 'files' | 'other' | 'peer';
  label: string;
  via: string;
  detail: string;
  source?: string;
  peer?: ProjectMap;
  peerCheck?: PeerCheck;
  observed?: string;
}

export function buildNodes(project: ProjectMap, env: string, directory: ProjectMap[]): MapNode[] {
  const production = env === 'production';
  const review = production && currentReview(project) || undefined;
  const components = review?.components ?? [];
  const services = production ? project.services : [];
  const root: MapNode = { id: 'project', kind: 'project', name: project.name,
    label: project.framework || 'Vercel project', via: env, observed: production ? project.serviceObservedAt : project.storageObservedAt,
    detail: production && project.productionId
      ? 'Vercel identifies this project’s current production deployment. Open History for past releases.'
      : production ? 'No production deployment was reported for this project.' : 'This view shows current storage links for the selected environment. Service details are scoped to production.' };
  const nodes: MapNode[] = [root];
  for (const c of components) {
    const verified = services.find(s => s.name === c.name);
    const peer = c.possiblePeer ? directory.find(p => p.projectId === c.possiblePeer && p.projectId !== project.projectId) : undefined;
    const parent = nodes.find(node => node.id === 'service:' + c.parent);
    const via = c.via || 'Includes';
    const check = peer && peerCheckFor(project, peer, c);
    const peerDetails = check?.method === 'public-client'
      ? 'The deployed client targets this API. A signed-out request to its public route passed.'
      : check?.method === 'health-correlation'
        ? 'Repeated health checks reached this API. Only the health route was tested.'
        : 'The code calls a configurable service. The exact destination has not been verified.';
    nodes.push({
      id: 'service:' + c.name, parent: parent?.id ?? root.id, name: c.name,
      kind: c.possiblePeer ? 'peer' : 'service', label: c.kind,
      via, source: c.reference, peer, peerCheck: check,
      detail: c.possiblePeer
        ? peerDetails
        : verified
          ? 'Both the production service inventory and the reviewed source identify this component.'
          : 'The reviewed production source defines this component. Live network traffic is unverified.',
      observed: check?.checkedAt ?? (verified ? project.serviceObservedAt : undefined),
    });
  }
  for (const svc of services) {
    if (nodes.some(n => n.id === 'service:' + svc.name)) continue;
    nodes.push({ id: 'service:' + svc.name, parent: root.id, name: svc.name, kind: 'service',
      label: svc.framework || svc.runtime || svc.type || 'Service', via: 'Includes',
      detail: 'Vercel listed this service on the production deployment.', observed: project.serviceObservedAt });
  }
  for (const store of storesIn(project, env)) {
    const binding = project.storageState === 'observed'
      ? review?.consumers.find(c => c.storeId === store.id) : undefined;
    const parent = binding && nodes.find(n => n.id === 'service:' + binding.service && n.kind === 'service');
    nodes.push({
      id: 'resource:' + store.id, name: store.name,
      kind: database(store) ? 'database' : store.kind === 'files' ? 'files' : 'other',
      via: parent ? 'Storage client' : 'Linked store', parent: parent?.id ?? root.id, label: storeType(store),
      detail: (parent ? 'The code for ' + parent.name + ' has a storage client. ' : '')
        + (project.storageState === 'stale' ? 'Vercel previously linked this resource to ' : 'Vercel links this resource to ') + project.name + ' for ' + store.environments.join(', ') + '. '
        + (database(store) ? 'This is the resource name. The logical database and live queries are unverified.' : 'Live reads and writes are unverified.'),
      source: parent ? binding?.reference : undefined, observed: project.storageObservedAt,
    });
  }
  return nodes;
}
