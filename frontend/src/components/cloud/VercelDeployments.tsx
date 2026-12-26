import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { vercelApi } from '../../api/vercel';
import { useAuth } from '../../auth/OIDCProvider';
import type { VercelSnapshot } from '../../types/vercel';
import { timeAgo } from '../../utils/time';
import { vercelDeploymentStatus, vercelDeploymentURL, vercelSyncStatus } from '../../utils/vercel';
import Badge from '../ui/Badge';
import Panel from '../ui/Panel';
import { Actions, Field, FormError, Select } from '../ui/form';
import VercelLandingPublish from './VercelLandingPublish';
import VercelCoverage from './VercelCoverage';
import IntegrationAccess from '../catalog/IntegrationAccess';
import { DependencyDirectory } from '../catalog/DependencyMap';
import { useDirectoryVisit } from '../catalog/connectionReturn';
import './vercel.css';

export default function VercelDeployments() {
  const { user } = useAuth();
  const admin = user?.roles.includes('admin');
  const [snapshot, setSnapshot] = useState<VercelSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [selection, setSelection] = useState<{ connectionFilter: string; projectFilter: string }>();
  const [params, setParams] = useSearchParams();
  const connectionsOpen = params.get('view') === 'connections';
  function showConnections(open: boolean) {
    setSelection({ connectionFilter, projectFilter });
    const next = new URLSearchParams(params);
    if (open) next.set('view', 'connections');
    else next.delete('view');
    setParams(next, { replace: true });
  }
  const request = useRef(0);
  const mounted = useRef(false);
  const fetch = useCallback(async () => {
    const current = ++request.current;
    try {
      const result = await vercelApi.snapshot();
      if (!mounted.current || current !== request.current) return false;
      setSnapshot(result);
      setError('');
      return true;
    } catch (e) {
      if (mounted.current && current === request.current) {
        const transient = e instanceof TypeError || (e instanceof ApiError && (e.status === 408 || e.status === 429 || e.status >= 500));
        if (!transient) setSnapshot(null);
        setError(e instanceof Error ? e.message : 'Could not refresh Vercel history.');
      }
      return false;
    } finally { if (mounted.current && current === request.current) setLoading(false); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void fetch();
    const timer = window.setInterval(() => void fetch(), 30_000);
    return () => { mounted.current = false; window.clearInterval(timer); };
  }, [fetch]);

  async function sync(id: string) {
    setBusy(id); setError('');
    try {
      const result = await vercelApi.sync(id);
      const refreshed = await fetch();
      if (refreshed && mounted.current && result.connection.syncError) setError(result.connection.syncError);
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : 'Could not sync Vercel.'); }
    finally { if (mounted.current) setBusy(''); }
  }
  const connections = snapshot?.connections ?? [];
  const workstation = connections.find((connection) => connection.workstationCli);
  const visit = useDirectoryVisit(workstation?.lastSuccessAt);
  const restored = connectionsOpen && visit && workstation && visit.accountId === workstation.identity.id &&
    workstation.projectIds.includes(visit.projectId) &&
    (!visit.connectionFilter || visit.connectionFilter === workstation.id) &&
    (!visit.projectFilter || visit.projectFilter === workstation.id + ':' + visit.projectId) ? visit : undefined;
  const { connectionFilter = '', projectFilter = '' } = selection ?? restored ?? {};
  const tokenConnections = connections.filter((connection) => !connection.workstationCli);
  const projects = (snapshot?.projects ?? []).filter((project) => !connectionFilter || project.connectionId === connectionFilter);
  const deployments = (snapshot?.deployments ?? []).filter((deployment) => (!connectionFilter || deployment.connectionId === connectionFilter) && (!projectFilter || `${deployment.connectionId}:${deployment.projectId}` === projectFilter));

  return <><Panel className="cloud-deployments-panel" title="Vercel deployments" aside={admin && <Link to="/settings#vercel-connections">Manage connections</Link>}>
    <p>Recent deployments imported from your selected projects. The status on each record comes from Vercel.</p>
    <FormError>{error ? `${error}${snapshot ? ' Showing the last retrieved snapshot.' : ''}` : ''}</FormError>
    {error && <button type="button" className="hud-btn" onClick={() => void fetch()}>Retry Vercel history</button>}
    {loading && <p role="status">Loading Vercel history…</p>}
    {!loading && !connections.length && !error && <div className="vercel-card vercel-stack"><strong>Bring your Vercel projects into view</strong><p>{admin ? 'Connect an account or team, then choose the projects you want to follow.' : 'Ask an administrator to connect Vercel and select projects.'}</p>{admin && <Link className="hud-btn hud-link" to="/settings#vercel-connections">Connect Vercel in settings</Link>}</div>}
    {connections.length > 0 && <>
      {workstation && (!connectionFilter || connectionFilter === workstation.id) && <section className="vercel-workstation" aria-label="Workstation Vercel projects">
        <div className="vercel-heading">
          <div>
            <h3>Project DAGs</h3>
            <p className="vercel-meta">Read-only · {workstation.lastSuccessAt ? `Last synced ${timeAgo(workstation.lastSuccessAt)}` : 'Waiting for the first sync'}</p>
          </div>
          {admin && <button className="hud-btn hud-btn-primary" type="button"
            disabled={!!busy || workstation.syncing || !workstation.enabled || Date.parse(workstation.retryAt ?? '') > Date.now()}
            onClick={() => void sync(workstation.id)}>{busy === workstation.id || workstation.syncing ? 'Syncing…' : 'Sync now'}</button>}
        </div>
        {workstation.syncError && <p className="vercel-hint">The last sync failed. Previously imported data may be out of date.</p>}
        {admin && <div className="catalog-flow-tabs" role="group" aria-label="Project inventory display">
          <button type="button" className="hud-btn" aria-pressed={!connectionsOpen} onClick={() => showConnections(false)}>Project cards</button>
          <button type="button" className="hud-btn" aria-pressed={connectionsOpen} onClick={() => showConnections(true)}>Service connections</button>
        </div>}
        {admin && connectionsOpen ? (
          <DependencyDirectory key={JSON.stringify([user?.sub, workstation.identity.id, workstation.lastSuccessAt])}
            revision={workstation.lastSuccessAt} accountId={workstation.identity.id} restored={restored}
            connectionFilter={connectionFilter} projectFilter={projectFilter}
            onClearScope={() => setSelection({ connectionFilter: '', projectFilter: '' })}
            scope={workstation.projectIds.filter(id => !projectFilter || projectFilter === workstation.id + ':' + id)} />
        ) : <div className="vercel-project-cards">
          {projects.filter((project) => project.connectionId === workstation.id && workstation.projectIds.includes(project.id)
            && (!projectFilter || projectFilter === `${project.connectionId}:${project.id}`)).map((project) => {
            const history = deployments.filter((deployment) => deployment.connectionId === project.connectionId && deployment.projectId === project.id);
            const current = history.find((deployment) => deployment.target === 'production') ?? history[0];
            const status = current && vercelDeploymentStatus(current.state);
            return <article className="vercel-card" key={project.id}>
              <div className="vercel-heading"><h4>{project.name}</h4>{status && <Badge variant={status.variant}>{status.label}</Badge>}</div>
              <span className="vercel-meta">{history.length} recorded {history.length === 1 ? 'deployment' : 'deployments'}{current && ` · ${current.target || 'preview'}`}</span>
              {project.catalogPipelineId && <Link className="vercel-inline-link" aria-label={`Open ${project.name} project DAG`}
                to={`/pipelines/synced/${encodeURIComponent(project.catalogPipelineId)}${current ? `?deployment=${encodeURIComponent(current.id)}` : ''}`}>Open project DAG <span aria-hidden="true">→</span></Link>}
            </article>;
          })}
        </div>}
      </section>}
      <div className="vercel-filters">
        <Field label="Vercel account or team"><Select value={connectionFilter} onChange={(e) => setSelection({ connectionFilter: e.target.value, projectFilter: '' })} options={[{ value: '', label: 'All connections' }, ...connections.map((connection) => ({ value: connection.id, label: connection.name }))]} /></Field>
        <Field label="Vercel project"><Select value={projectFilter} onChange={(e) => setSelection({ connectionFilter, projectFilter: e.target.value })} options={[{ value: '', label: 'All selected projects' }, ...projects.map((project) => ({ value: `${project.connectionId}:${project.id}`, label: `${project.name}${connectionFilter ? '' : ` · ${connections.find((connection) => connection.id === project.connectionId)?.name ?? project.connectionId}`}` }))]} /></Field>
      </div>
      {deployments.length > 4 && <a className="vercel-sync-jump" href="#vercel-sync-details">Jump to connection and sync details</a>}
      <ul className="vercel-history" aria-label="Vercel deployment history">
        {deployments.map((deployment) => {
          const status = vercelDeploymentStatus(deployment.state);
          const url = vercelDeploymentURL(deployment.url);
          const connection = connections.find((item) => item.id === deployment.connectionId);
          const project = projects.find((item) => item.id === deployment.projectId && item.connectionId === deployment.connectionId);
          const flowId = connection?.projectIds.includes(deployment.projectId) && project?.catalogPipelineId;
          return <li key={`${deployment.connectionId}:${deployment.id}`} className="vercel-card">
            <div className="vercel-heading"><h3>{project?.name ?? deployment.name}</h3><Badge variant={status.variant}>{status.label}</Badge></div>
            <div className="vercel-meta">{connection?.name ?? deployment.connectionId} · {deployment.target || 'preview'} · <time dateTime={deployment.createdAt} title={deployment.createdAt}>{timeAgo(deployment.createdAt)}</time></div>
            {(deployment.gitBranch || deployment.gitCommitSHA) && <div className="vercel-meta">{deployment.gitBranch}{deployment.gitBranch && deployment.gitCommitSHA ? ' · ' : ''}<code title={deployment.gitCommitSHA}>{deployment.gitCommitSHA?.slice(0, 12)}</code></div>}
            <div className="vercel-meta">Deployment <code>{deployment.id}</code></div>
            <div className="vercel-history-links">
              {flowId && deployment.id && (
                <Link to={`/pipelines/synced/${encodeURIComponent(flowId)}?deployment=${encodeURIComponent(deployment.id)}`}
                  aria-label={`View project DAG for ${project?.name} · ${deployment.id}`}>
                  View project DAG <span aria-hidden="true">→</span>
                </Link>
              )}
              {url ? <a href={url} target="_blank" rel="noopener noreferrer">Open deployment ↗</a> : <span className="vercel-meta">Deployment link unavailable</span>}
            </div>
          </li>;
        })}
      </ul>
      {!deployments.length && <p>{connections.some((connection) => connection.lastSuccessAt) ? 'No deployments match these filters.' : 'History will appear after a successful sync.'}</p>}
      <section className="vercel-sync-details" id="vercel-sync-details" tabIndex={-1} aria-labelledby="vercel-sync-title">
        <h3 id="vercel-sync-title">Connection and sync details</h3>
        <p className="vercel-hint">{tokenConnections.length > 0 && <>Cooker checks token connections every {snapshot?.syncIntervalSeconds ?? 120} seconds. </>}This view refreshes every 30 seconds. Up to {snapshot?.historyLimit ?? 100} recent deployments are retained per selected project.</p>
        <div className="panel-grid">
          {connections.map((connection) => {
            const status = vercelSyncStatus(connection, snapshot?.syncIntervalSeconds);
            return <article key={connection.id} className="vercel-card vercel-stack" aria-label={connection.name}>
              <div className="vercel-heading"><h3>{connection.name}</h3><Badge variant={status.variant}>{status.label}</Badge></div>
              <p className="vercel-meta">{connection.identity.name} · {connection.identity.scope === 'team' ? 'Team' : 'Personal account'} · {connection.projectIds.length} selected projects</p>
              <p className="vercel-meta" title={connection.lastSuccessAt}>Last successful sync: {connection.lastSuccessAt ? timeAgo(connection.lastSuccessAt) : 'Never'}</p>
              <VercelCoverage connection={connection} />
              {!connection.workstationCli && <IntegrationAccess inventory={connection.integrations} compact scope="connection" projects={(snapshot?.projects ?? []).filter((project) => project.connectionId === connection.id)} />}
              {connection.retryAt && <p className="vercel-meta">Retry available {timeAgo(connection.retryAt)}</p>}
              {connection.syncError && <FormError>{connection.syncError} Previous results may be out of date.</FormError>}
              {!connection.projectIds.length && <p className="vercel-hint">Choose projects in settings to start importing history.</p>}
              {admin && !connection.workstationCli && <Actions><button type="button" className="hud-btn" disabled={!!busy || connection.syncing || !connection.enabled || !connection.hasToken || !connection.projectIds.length || Date.parse(connection.retryAt ?? '') > Date.now()} onClick={() => void sync(connection.id)}>{busy === connection.id || connection.syncing ? 'Syncing…' : 'Sync now'}</button></Actions>}
            </article>;
          })}
        </div>
      </section>
    </>}
  </Panel>
    {snapshot && (!workstation || tokenConnections.length > 0) && <VercelLandingPublish connections={tokenConnections} connectionsLoading={loading} />}
  </>;
}
