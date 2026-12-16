import { useId, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import DependencyMap from './DependencyMap';
import { databaseSummary, type ProjectMap } from './projectMap';
import type { useProjectMaps } from './useProjectMaps';
import type { CatalogDeployment, CatalogPipeline } from '../../types/catalog';
import { deploymentLabel } from '../../utils/catalog';
import { timeAgo } from '../../utils/time';
import { vercelDeploymentStatus } from '../../utils/vercel';
import { AppsIcon, CloudIcon, PipelinesIcon } from '../icons';
import Badge from '../ui/Badge';
import { DeploymentLinks, DeploymentMetadata } from './CatalogShared';
import CookerStorage from './CookerStorage';
import './provider-flow.css';

type Props = {
  maps: ReturnType<typeof useProjectMaps>;
  pipeline: CatalogPipeline;
  deployment?: CatalogDeployment;
  deployments: CatalogDeployment[];
  productionId?: string;
  framework?: string;
  onSelect: (deploymentId: string) => void;
};

// The picker prepends the production record, which may fall outside the
// history window. Keep one head per target and an exact older selection.
function branchesFor({ deployment, deployments, productionId }: Props) {
  const heads = new Map<string, CatalogDeployment>();
  const counts = new Map<string, number>();
  for (const item of deployments) {
    const target = item.environment;
    counts.set(target, (counts.get(target) ?? 0) + 1);
    const current = heads.get(target);
    if (!current || item.id === productionId ||
        (current.id !== productionId && Date.parse(item.createdAt) > Date.parse(current.createdAt))) {
      heads.set(target, item);
    }
  }
  const rank = (item: CatalogDeployment) => item.environment === 'preview' ? 0 : item.environment === 'production' ? 2 : 1;
  const branches = [...heads.values()].sort((a, b) => rank(a) - rank(b) || (a.environment || '').localeCompare(b.environment || ''));
  if (deployment && !branches.some(d => d.id === deployment.id)) branches.push(deployment);
  return { branches, counts, heads };
}

function gitRef(item: CatalogDeployment) {
  const branch = item.gitBranch === item.gitCommitSHA ? undefined : item.gitBranch;
  return [branch, item.gitCommitSHA?.slice(0, 12)].filter(Boolean).join(' · ');
}

function ProjectGraph(props: Props & { map?: ProjectMap; inspect: () => void }) {
  const { pipeline, deployment, onSelect } = props;
  const { branches, counts, heads } = branchesFor(props);
  const id = useId();
  return (
    <ol className="catalog-flow-nodes project-dag" aria-label="Vercel project deployment graph">
      <li className="project-dag-root" style={{ gridRowEnd: `span ${branches.length}` }}>
        <div className="project-dag-card">
          <span className="project-dag-caption"><AppsIcon /> Project</span>
          <strong>{pipeline.appName || pipeline.name}</strong>
          <span className="project-dag-note">Vercel{props.framework && ` · ${props.framework}`}</span>
          <span className="project-dag-note">{counts.size} {counts.size === 1 ? 'environment' : 'environments'}</span>
          <div className="project-dag-database">
            <span>Vercel app database{props.map && ' · ' + (deployment?.environment || 'production')}</span>
            <strong>{props.map ? databaseSummary(props.map, deployment?.environment || 'production') : 'Not reported'}</strong>
            {props.map && <button type="button" className="map-view-action" onClick={props.inspect}>View connections →</button>}
          </div>
        </div>
      </li>
      {branches.map((item, index) => {
        const active = item.id === deployment?.id;
        const status = vercelDeploymentStatus(item.status);
        const records = counts.get(item.environment) ?? 0;
        const ref = gitRef(item);
        const targetId = `${id}-target-${index}`;
        return (
          <li key={item.id} className={`project-dag-branch${active ? ' is-selected' : ''}`}>
            <button type="button" className="project-dag-card project-dag-release"
              aria-pressed={active} aria-describedby={targetId}
              onClick={() => { if (!active) onSelect(item.id); }}>
              <span className="project-dag-caption"><PipelinesIcon /> Deployment</span>
              <code className="project-dag-id">{item.id}</code>
              {ref && <span className="project-dag-revision">Git · {ref}</span>}
              <span className="project-dag-observation">
                <Badge variant={status.variant}>{status.label}</Badge>
                <time dateTime={item.createdAt} title={item.createdAt}>{timeAgo(item.createdAt)}</time>
              </span>
            </button>
            <div className="project-dag-target">
              <span className="project-dag-arrow" aria-hidden="true" />
              <div id={targetId} className="project-dag-card">
                <span className="project-dag-caption"><CloudIcon /> Target</span>
                <strong>{item.environment || 'Unclassified'}</strong>
                <span className="project-dag-note">{heads.get(item.environment)?.id !== item.id
                  ? 'Earlier selection' : `${records} ${records === 1 ? 'record' : 'records'}`}</span>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function RecordedHistory({ deployments, deployment, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [environment, setEnvironment] = useState('');
  const targets = [...new Set(deployments.map(d => d.environment).filter(Boolean))];
  const term = query.trim().toLowerCase();
  const matches = deployments.filter(d =>
    (!environment || d.environment === environment) &&
    [d.id, d.gitBranch, d.gitCommitSHA, d.environment, d.status].some(field => field?.toLowerCase().includes(term))
  ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return (
    <section className="recorded-history" aria-label="Deployment history">
      <div className="history-search">
        <label className="field">Find a deployment
          <input className="input" type="search" value={query} placeholder="Deployment, branch or commit"
            onChange={event => setQuery(event.target.value)} />
        </label>
        <label className="field">Environment
          <select className="input" value={environment} onChange={event => setEnvironment(event.target.value)}>
            <option value="">All environments</option>
            {targets.map(target => <option key={target} value={target}>{target}</option>)}
          </select>
        </label>
        <button className="hud-btn" type="button" onClick={() => { setQuery(''); setEnvironment(''); }}
          disabled={!query && !environment}>Clear filters</button>
      </div>
      <p role="status" className="workspace-note">
        {matches.length ? matches.length + ' of ' + deployments.length + ' records' : 'No matching deployments.'}
        {!matches.some(d => d.id === deployment?.id) && ' Your selected deployment is outside this filter.'}
      </p>
      <div className="history-records">
        {matches.map(d => {
          const status = vercelDeploymentStatus(d.status);
          const selected = d.id === deployment?.id;
          return (
            <button key={d.id} type="button" className="history-record" aria-pressed={selected}
              onClick={() => { if (!selected) onSelect(d.id); }}>
              <span><strong>{d.environment || 'Unclassified'}</strong><code>{d.id}</code></span>
              <span>{gitRef(d) || d.sourceLabel || 'Source not reported'}</span>
              <Badge variant={status.variant}>{status.label}</Badge>
              <time dateTime={d.createdAt} title={d.createdAt}>{timeAgo(d.createdAt)}</time>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export default function ProviderFlow(props: Props) {
  const { pipeline, deployment, maps } = props;
  const [params, setParams] = useSearchParams();
  const map = maps.projects.find(p => p.flowId === pipeline.id);
  const [panel, setPanel] = useState<'flow' | 'list' | 'history'>('flow');
  const view = maps.permitted && params.get('view') === 'connections' ? 'connections' : panel;
  function setView(next: 'flow' | 'list' | 'history' | 'connections') {
    if (next !== 'connections') setPanel(next);
    if (next === 'connections' || params.has('view')) {
      const updated = new URLSearchParams(params);
      if (next === 'connections') {
        updated.set('view', next);
        updated.set('target', deployment?.environment || 'production');
      } else { updated.delete('view'); updated.delete('target'); }
      setParams(updated);
    }
  }
  const [connection, setConnection] = useState<'source' | 'destination'>('source');
  const id = useId();
  const hasGit = deployment?.gitCommitSHA || deployment?.gitBranch;
  const source = deployment?.sourceLabel || (hasGit ? 'Git source reported by Vercel' : 'Source not reported');
  const hash = deployment?.artifactSha256;
  const sourceKnown = !!(hash || hasGit || (deployment?.sourceLabel && !['Source not reported', 'Source unavailable'].includes(deployment.sourceLabel)));
  const sourceExplanation = sourceKnown
    ? 'Source used by → Vercel deployment: the provider records this repository revision or uploaded bundle as deployment input.'
    : 'Source relationship unknown: the available record does not identify this deployment’s source.';
  const sourceDetails = (
    <>
      <span>{source}</span>
      {hash && <span className="catalog-hash">Uploaded bundle SHA-256 <code>{hash}</code></span>}
      {hasGit && deployment && <code>{gitRef(deployment)}</code>}
    </>
  );

  return (
    <section className="panel catalog-flow-panel provider-flow" aria-labelledby={id + '-title'}>
      <div className={view === 'connections' ? 'map-hidden-title' : 'workspace-section-head'}>
        <h2 id={id + '-title'}>{pipeline.provider} deployment flow</h2>
        <span className="badge">Read-only</span>
      </div>
      <div className="provider-flow-bar">
        {(deployment || map || view === 'connections') && (
          <div className="catalog-flow-tabs" role="group" aria-label="Flow display">
            <button className="hud-btn" aria-pressed={view === 'flow'} onClick={() => setView('flow')}>Flow</button>
            {deployment && <button className="hud-btn" aria-pressed={view === 'list'} onClick={() => setView('list')}>Step list</button>}
            {deployment && <button className="hud-btn" aria-pressed={view === 'history'} onClick={() => setView('history')}>History</button>}
            {(map || view === 'connections') && <button className="hud-btn" aria-pressed={view === 'connections'} onClick={() => setView('connections')}>Connections</button>}
          </div>
        )}
        <CookerStorage count={props.deployments.length} syncedAt={pipeline.freshness?.observedAt} />
      </div>
      {view === 'connections' ? map ? (
        <DependencyMap key={map.projectId + '/' + params.get('target')} project={map} projects={maps.projects}
          initialEnvironment={params.get('target') || undefined} failed={maps.failed} />
      ) : (
        <div className="map-warning" role="status">
          {maps.loading ? 'Reading connection details…' : maps.outOfDate ? 'Refresh the project to match the newest snapshot.' :
            'Connection details unavailable. Check the saved inventory in Cloud.'}
          {!maps.loading && <button type="button" className="hud-btn" onClick={maps.retry}>Retry details</button>}
        </div>
      ) : !deployment ? <p>No deployment records are available for this project.</p> : <>
        {view === 'flow' ? <ProjectGraph {...props} map={map} inspect={() => setView('connections')} /> : view === 'history' ? <RecordedHistory {...props} /> : (
          <ol className="provider-step-list">
            <li><strong>Source</strong>{sourceDetails}</li>
            <li><strong>Vercel deployment</strong>{deploymentLabel(deployment.status)} <code>{deployment.id}</code></li>
            <li><strong>Destination</strong>{deployment.environment || 'Environment unclassified'}</li>
          </ol>
        )}
        <div className="provider-selection" aria-live="polite">
          {view !== 'list' && <div className="provider-source"><strong>Selected source</strong>{sourceDetails}</div>}
          {view === 'history' && (
            <div className="provider-source"><strong>Selected deployment</strong><code>{deployment.id}</code>
              <span>{deployment.environment || 'Unclassified'} · {deploymentLabel(deployment.status)}</span>
              <button className="hud-btn" onClick={() => setView('flow')}>Show selection in DAG</button>
            </div>
          )}
          <p className="workspace-note">{deployment.status.toLowerCase() === 'ready'
            ? 'Vercel reports this deployment ready. Application health has not been checked.'
            : 'The target shows the intended environment. Check deployment status before opening the application.'}</p>
          <DeploymentMetadata deployment={deployment} />
          <DeploymentLinks deployment={deployment} />
        </div>
        <details className="provider-relationships" open>
          <summary>Deployment relationships</summary>
          <div className="catalog-flow-connections">
            <button aria-describedby={id + '-explanation'} aria-pressed={connection === 'source'} onClick={() => setConnection('source')}>
              1 · {sourceKnown ? 'Source used by deployment →' : 'Source relationship unknown →'}
            </button>
            <button aria-describedby={id + '-explanation'} aria-pressed={connection === 'destination'} onClick={() => setConnection('destination')}>
              2 · Deployment targets destination →
            </button>
          </div>
          <p id={id + '-explanation'} className="catalog-connection-explanation" role="status">
            {connection === 'source' ? sourceExplanation
              : 'A target describes where Vercel routes this deployment. Only confirmed production aliases are listed. A URL may require authentication.'}
          </p>
        </details>
      </>}
    </section>
  );
}
