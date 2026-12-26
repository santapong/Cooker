import { useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { AppsIcon, CloudIcon, DatabaseIcon, PipelinesIcon, RegistryIcon } from '../icons';
import { timeAgo } from '../../utils/time';
import { buildNodes, connectionURL, currentReview, database, databaseSummary, peerCheckFor, possiblePeers, serviceNames,
  storesIn, targets, type MapNode, type ProjectMap } from './projectMap';
import { useProjectMaps } from './useProjectMaps';
import { DirectoryContext, type DirectoryVisit } from './connectionReturn';
import { useAuth } from '../../auth/OIDCProvider';
import './dependency-map.css';

function DatabaseName({ project, env }: { project: ProjectMap; env: string }) {
  const rows = storesIn(project, env).filter(database);
  return <span className="map-database">
    <strong>{databaseSummary(project, env)}</strong>
    {rows.length > 0 && <small>{[...new Set(rows.map(s => s.kind === 'postgresql' ? s.product + ' PostgreSQL' : s.product))].join(', ')}</small>}
  </span>;
}

interface DirectoryProps {
  revision?: string;
  scope: string[];
  accountId: string;
  connectionFilter: string;
  projectFilter: string;
  onClearScope: () => void;
  restored?: DirectoryVisit;
}

export function DependencyDirectory({ revision, scope, accountId, connectionFilter, projectFilter, onClearScope, restored }: DirectoryProps) {
  const state = useProjectMaps(revision);
  const { user } = useAuth();
  const directory = useContext(DirectoryContext);
  const key = useId();
  const [env, setEnv] = useState(restored?.env ?? 'production');
  const [search, setSearch] = useState(restored?.search ?? '');
  const [group, setGroup] = useState(restored?.group ?? 'all');
  const searchBox = useRef<HTMLInputElement>(null);
  const origin = useRef<HTMLAnchorElement>(null);
  const focusPending = useRef(!!restored);
  useLayoutEffect(() => {
    if (!focusPending.current || state.loading || !state.projects.length) return;
    focusPending.current = false;
    origin.current?.focus({ preventScroll: true });
    origin.current?.scrollIntoView({ block: 'nearest' });
  }, [state.loading, state.projects]);

  function clearFilters() {
    setSearch('');
    setGroup('all');
    setEnv('production');
    onClearScope();
    searchBox.current?.focus();
  }
  if (!state.permitted) return null;
  if (state.loading) return <p role="status">Reading saved connections…</p>;
  if (state.error || state.outOfDate) return <p role="status" className="workspace-note">
    {state.outOfDate ? 'The deployment snapshot changed. Refresh Cloud to match both views.' : 'Connection details are unavailable.'}
    <button type="button" className="hud-btn" onClick={state.retry}>Retry details</button>
  </p>;
  const projects = state.projects.filter(p => scope.includes(p.projectId));
  if (!projects.length) return <p role="status">No saved connection map. Use Sync now to request project metadata.</p>;
  const options = [...new Set(projects.flatMap(targets))];
  const needle = search.trim().toLowerCase();
  const hasDB = (p: ProjectMap) => storesIn(p, env).some(database);
  const visible = projects.filter(p => {
    const checked = p.storageState === 'observed';
    if (group === 'linked' && (!checked || !hasDB(p))) return false;
    if (group === 'other' && (!checked || hasDB(p))) return false;
    if (group === 'incomplete' && checked) return false;
    return [p.name, p.framework, ...serviceNames(p, env), ...possiblePeers(p, env, projects).map(peer => peer.name), ...storesIn(p, env).flatMap(s => [s.name, s.product, s.kind])]
      .some(v => v?.toLowerCase().includes(needle));
  });
  const incomplete = projects.filter(p => p.storageState !== 'observed').length;
  const filtered = group !== 'all' || search !== '' || env !== 'production' || !!projectFilter || !!connectionFilter;
  const count = projects.filter(p => hasDB(p) && p.storageState === 'observed').length;
  return (
    <section className="map-directory" aria-label="Project connections">
      <div className="map-controls">
        <label>Environment<select value={env} className="input" onChange={e => setEnv(e.target.value)}>
          {options.map(v => <option key={v} value={v}>{v}</option>)}
        </select></label>
        <label>Database<select value={group} className="input" onChange={e => setGroup(e.target.value)}>
          <option value="all">All projects</option><option value="linked">With a reported link</option>
          <option value="other">Without a reported link</option>
          <option value="incomplete">Incomplete checks</option>
        </select></label>
        <label>Find a project or service<input ref={searchBox} type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Name or store" className="input" /></label>
      </div>
      <div className="map-summary">
        <p className="workspace-note" role="status">
          <strong>{visible.length ? `Showing ${visible.length} of ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}` : 'No matching projects'}</strong>
          {' · '}{count} of {projects.length} with a database link at last check
          {incomplete > 0 && <> · {incomplete} incomplete storage {incomplete === 1 ? 'check' : 'checks'}</>}
        </p>
        {incomplete > 0 && group !== 'incomplete' && !search && <button type="button" className="hud-btn"
          onClick={() => { setGroup('incomplete'); searchBox.current?.focus(); }}>Review incomplete checks</button>}
        {filtered && <button type="button" className="hud-btn" onClick={clearFilters}>Clear filters</button>}
      </div>
      {state.failed && <p role="status" className="map-warning">The latest sync failed. These are retained observations.</p>}
      {env !== 'production' && <p className="workspace-note">Service and source details are available for production. Storage links are filtered by environment.</p>}
      {visible.length > 0 && <div className="map-table">
        <div className="map-columns" aria-hidden="true"><span>Project</span><span>Services</span><span>Database</span><span>Other stores</span><span /></div>
        {visible.map(p => {
          const services = serviceNames(p, env);
          const other = storesIn(p, env).filter(s => !database(s));
          return <Link key={p.projectId} to={connectionURL(p.flowId, env)} className="map-columns map-record"
            ref={p.projectId === restored?.projectId ? origin : undefined}
            state={{ directoryKey: key }} onClick={event => {
              if (!user || !revision || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              directory?.remember({ key, owner: user.sub, revision, accountId, projectId: p.projectId, connectionFilter, projectFilter, env, group, search });
            }}>
            <span><strong>{p.name}</strong><small>{p.framework || (p.productionId ? 'Vercel' : 'No production deployment')}</small></span>
            <span><span className="map-cell-heading">Services</span>
              {services.length ? services.join(' · ') : env !== 'production' ? 'Production only' : p.serviceState === 'application' ? 'Application' : 'Not reported'}
              {possiblePeers(p, env, projects).map(peer => <small key={peer.projectId}>
                {peerCheckFor(p, peer) ? 'Verified link to ' : 'Possible link to '}{peer.name}
              </small>)}
              {env === 'production' && p.serviceState === 'stale' && <small>Last observed</small>}
            </span>
            <span><span className="map-cell-heading">Database</span><DatabaseName project={p} env={env} /></span>
            <span><span className="map-cell-heading">Other stores</span>
              {other.length ? other.map(s => <span key={s.id}>{s.name}<small>{s.product}</small></span>) : p.storageState === 'unavailable' ? 'Unknown' : 'None reported'}
            </span>
            <span className="map-view-action">View map →</span>
          </Link>;
        })}
      </div>}
      <p className="workspace-note">Vercel reports configured store links. External databases may be absent from this list. File storage is listed separately.</p>
    </section>
  );
}

interface Item extends MapNode { depth: number; row: number; span: number }

function arrange(nodes: MapNode[]) {
  const result: Item[] = [];
  let row = 1;
  function visit(node: MapNode, depth: number) {
    const start = row;
    const item = { ...node, row: start, depth, span: 1 };
    result.push(item);
    const children = nodes.filter(n => n.parent === node.id);
    if (!children.length) row++;
    children.forEach(c => visit(c, depth + 1));
    item.span = row - start;
  }
  visit(nodes[0], 1);
  return result;
}

function Diagram({ nodes, selected, onSelect }: { nodes: MapNode[]; selected: string; onSelect: (id: string) => void }) {
  const surface = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<{ id: string; path: string; candidate: boolean }[]>([]);
  const marker = useId().replace(/:/g, '');
  const arranged = arrange(nodes);
  const columns = Math.max(...arranged.map(n => n.depth));
  const signature = JSON.stringify(arranged.map(n => [n.id, n.parent, n.row, n.span, n.via, n.kind, n.peerCheck?.method]));
  useLayoutEffect(() => {
    const area = surface.current!;
    const controls = [...area.querySelectorAll<HTMLButtonElement>('button[data-node]')];
    const draw = () => {
      const bounds = area.getBoundingClientRect();
      const rects = new Map(controls.map(c => [c.dataset.node, c.getBoundingClientRect()]));
      const edges = controls.flatMap(c => {
        const a = rects.get(c.dataset.parent), b = rects.get(c.dataset.node);
        if (!a || !b) return [];
        const x = a.right - bounds.left, y = a.top + a.height / 2 - bounds.top;
        const x2 = b.left - bounds.left - 3, y2 = b.top + b.height / 2 - bounds.top;
        if (x2 <= x) return [];
        const middle = (x + x2) / 2;
        return [{ id: c.dataset.node!, candidate: c.dataset.kind === 'peer' && !c.dataset.verified,
          path: 'M' + x + ',' + y + ' C' + middle + ',' + y + ' ' + middle + ',' + y2 + ' ' + x2 + ',' + y2 }];
      });
      setLines(edges);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(area);
    controls.forEach(c => observer.observe(c));
    draw();
    return () => observer.disconnect();
  }, [signature]);
  return (
    <div className={'map-diagram' + (columns > 4 ? ' map-tree' : '')} ref={surface} style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}
      role="group" aria-label="Service and storage connections">
      <svg aria-hidden="true" className="map-lines">
        <defs><marker id={marker} markerWidth="6" markerHeight="8" refX="5" refY="4" orient="auto"><path d="M0 1 L5 4 L0 7" /></marker></defs>
        {lines.map(l => <path key={l.id} className={l.id === selected ? 'active' : undefined} d={l.path} markerEnd={'url(#' + marker + ')'} strokeDasharray={l.candidate ? '4 4' : undefined} />)}
      </svg>
      {arranged.map(n => {
        const Icon = n.kind === 'database' ? DatabaseIcon : n.kind === 'project' ? AppsIcon : n.kind === 'service' ? PipelinesIcon : n.kind === 'files' ? RegistryIcon : CloudIcon;
        return <button type="button" key={n.id} data-node={n.id} data-parent={n.parent} data-kind={n.kind} data-verified={n.peerCheck?.method}
          className="map-node" onClick={() => onSelect(n.id)} aria-pressed={selected === n.id}
          style={{ gridColumn: n.depth, gridRow: n.row + ' / span ' + n.span }}>
          <span className="map-via"><Icon />{n.via}</span>
          <strong>{n.name}</strong><span className="map-type">{n.label}</span>
          {n.parent && <span className="map-origin">From {nodes.find(item => item.id === n.parent)?.name}</span>}
          {n.kind === 'peer' && (n.peerCheck && n.peer
            ? <span className="map-verified">{n.peer.name} · Verified</span>
            : <span className="map-candidate">{n.peer ? n.peer.name + ' · Unverified' : 'Destination unverified'}</span>)}
        </button>;
      })}
    </div>
  );
}

interface Props { project: ProjectMap; projects: ProjectMap[]; initialEnvironment?: string; failed: boolean }

export default function DependencyMap({ project, projects, initialEnvironment, failed }: Props) {
  const options = targets(project);
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const env = initialEnvironment && /^[a-zA-Z0-9_-]{1,64}$/.test(initialEnvironment) ? initialEnvironment : 'production';
  if (!options.includes(env)) options.push(env);
  function changeEnvironment(value: string) {
    const next = new URLSearchParams(params);
    next.set('target', value);
    setParams(next, { replace: true, state });
  }
  const nodes = buildNodes(project, env, projects);
  const [picked, pick] = useState('');
  const node = nodes.find(n => n.id === picked) ?? nodes.find(n => n.kind === 'database') ?? nodes.find(n => n.kind === 'files') ?? nodes[1] ?? nodes[0];
  const parent = nodes.find(n => n.id === node.parent);
  const review = currentReview(project);
  const callers = projects.filter(p => possiblePeers(p, env, projects).includes(project));
  const stores = storesIn(project, env);
  const otherTargets = project.storageState === 'observed' ? project.stores.filter(database).filter(s => !stores.includes(s)) : [];
  return <section className="dependency-map" aria-label="Project service map">
    {(failed || project.storageState !== 'observed' || (env === 'production' && ['unavailable', 'stale'].includes(project.serviceState))) &&
      <p className="map-warning" role="status">
        {failed && 'The latest sync failed. '}
        {project.storageState === 'stale' && 'Storage links are from an earlier sync. '}
        {project.storageState === 'unavailable' && 'Storage could not be checked. '}
        {env === 'production' && project.serviceState === 'stale' && 'Service records are from an earlier sync. '}
        {env === 'production' && project.serviceState === 'unavailable' && 'Production service details are unavailable.'}
      </p>}
    {project.reviewOutdated && env === 'production' && <p role="status" className="map-warning">The production release no longer matches the source review. Earlier code connections are hidden.</p>}
    <div className="map-storage">
      <DatabaseIcon /><span>App database</span><DatabaseName project={project} env={env} />
      <label>Environment<select aria-label="Map environment" className="input" value={env} onChange={e => { changeEnvironment(e.target.value); pick(''); }}>
        {options.map(t => <option key={t} value={t}>{t}</option>)}
      </select></label>
      {otherTargets.length > 0 && <span>Linked elsewhere · {otherTargets.map(s => s.name + ' (' + s.environments.join(', ') + ')').join(' · ')}</span>}
    </div>
    {env !== 'production' && <p className="workspace-note">This environment shows its own store bindings. Service and source details are available for production only.</p>}
    {env === 'production' && !project.productionId && <p className="workspace-note">No production deployment reported. Service relationships are unknown.</p>}
    {env === 'production' && project.productionId && !review && project.serviceState === 'application' &&
      <p className="workspace-note">Vercel reported the application deployment without a component list. No reviewed service paths are available for this release.</p>}
    <Diagram nodes={nodes} selected={node.id} onSelect={pick} />
    <div className="map-inspector" aria-live="polite">
      <div><strong>{parent ? parent.name + ' → ' : ''}{node.name}</strong>
        <p>{node.detail}</p>
        {node.peer && <Link state={state} to={connectionURL(node.peer.flowId, 'production')}>
          {node.peerCheck ? 'Inspect verified destination' : 'Inspect possible destination'} · {node.peer.name} →
        </Link>}
      </div>
      <div>
        {node.observed && <span>{node.peerCheck ? 'Verified on' : 'Observed'} <time dateTime={node.observed}>{new Date(node.observed).toLocaleString()}</time></span>}
        {node.source && review && <><span>Reviewed source {review.revision && <code>{review.revision.slice(0, 12)}</code>}</span><code>{node.source}</code></>}
      </div>
    </div>
    {callers.length > 0 && <div className="map-callers">
      <strong>Related callers</strong>
      {callers.map(c => {
        const check = peerCheckFor(c, project);
        return <span key={c.projectId}>
          <Link state={state} to={connectionURL(c.flowId, env)}>{c.name} →</Link>
          {check ? ' Verified on ' + new Date(check.checkedAt).toLocaleString() : ' Unverified destination'}
        </span>;
      })}
    </div>}
    {env === 'production' && review?.note && <p className="workspace-note">{review.note}</p>}
    <p className="map-release">Current project configuration
      {project.storageObservedAt && <> · Storage checked <time dateTime={project.storageObservedAt} title={project.storageObservedAt}>{timeAgo(project.storageObservedAt)}</time></>}
      {env === 'production' && project.productionId && <> · Production <code>{project.productionId}</code></>}
      {' · '}<Link to="/cloud?view=connections">All project connections</Link>
    </p>
  </section>;
}
