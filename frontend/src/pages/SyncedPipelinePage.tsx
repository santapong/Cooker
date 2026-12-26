import { useLayoutEffect } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { catalogApi } from '../api/catalog';
import { useCatalog } from '../hooks/useCatalog';
import { usePageHeading } from '../hooks/usePageHeading';
import type { CatalogDeployment } from '../types/catalog';
import { catalogAppHref, catalogHref } from '../utils/catalog';
import { useProjectMaps } from '../components/catalog/useProjectMaps';
import { useDirectoryVisit } from '../components/catalog/connectionReturn';
import { connectionURL } from '../components/catalog/projectMap';
import ProviderFlow from '../components/catalog/ProviderFlow';
import { Freshness, SourceNotices } from '../components/catalog/CatalogShared';
import { ServiceGroups } from '../components/catalog/ServiceGroups';
import IntegrationAccess from '../components/catalog/IntegrationAccess';

export default function SyncedPipelinePage() {
  const { catalogId = '' } = useParams();
  const heading = usePageHeading();
  const state = useCatalog(() => catalogApi.pipeline(catalogId), catalogId);
  const detail = state.data;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const maps = useProjectMaps(detail?.pipeline.freshness?.observedAt, detail?.pipeline.management === 'vercel');
  const visit = useDirectoryVisit(detail?.pipeline.freshness?.observedAt);
  const returnState = visit && { directoryKey: visit.key };
  const selected = params.get('deployment') ?? '';
  const production = detail?.app?.productionDeployment;
  const candidates = [production, detail?.pipeline.latestDeployment, ...(detail?.deployments ?? [])];
  const deployments = candidates.filter((item, index): item is CatalogDeployment =>
    !!item && candidates.findIndex(other => other?.id === item.id) === index);
  const deployment = selected ? deployments.find(d => d.id === selected) : deployments[0];
  const connections = maps.permitted && params.get('view') === 'connections' && (!selected || !!deployment);
  const selectDeployment = (id: string) => setParams({ deployment: id });

  useLayoutEffect(() => {
    const main = heading.current?.closest('.shell-main');
    if (main) main.scrollTop = 0;
  }, [catalogId, heading]);

  if (detail && detail.pipeline.management !== 'vercel') {
    return <Navigate to={catalogHref(detail.pipeline.href, '/pipelines')} replace />;
  }

  return (
    <div className={'workspace-page synced-pipeline' + (connections ? ' viewing-connections' : '')}>
      <header className="workspace-page-head">
        <div>
          <p className="workspace-eyebrow">Vercel project DAG{connections && ' · Current connections'}</p>
          <h1 ref={heading} tabIndex={-1}>{detail?.pipeline.name ?? 'Provider flow'}</h1>
          {detail && <Freshness freshness={detail.pipeline.freshness} unavailable={detail.pipeline.sourceUnavailable} />}
        </div>
        <div className="provider-picker">
          {connections && visit && maps.projects.some(p => p.projectId === visit.projectId) &&
            <Link to="/cloud?view=connections" state={returnState} replace>← Back to results</Link>}
          {connections && maps.projects.some(p => p.flowId === catalogId) && (
            <label className="field">Project
              <select aria-label="Switch project" className="input" value={catalogId} onChange={e =>
                navigate(connectionURL(e.target.value, params.get('target') || 'production'), { state: returnState })}>
                {maps.projects.map(p => <option key={p.flowId} value={p.flowId}>{p.name}</option>)}
              </select>
            </label>
          )}
          {!connections && detail && <label className="field">Deployment to inspect
            <select aria-label="Deployment to inspect" className="input" value={selected || deployment?.id || ''}
              onChange={event => selectDeployment(event.target.value)}>
              {selected && !deployment && <option value={selected}>Requested deployment unavailable</option>}
              {deployments.length ? deployments.map(d =>
                <option key={d.id} value={d.id}>{d.environment || 'Unclassified'} · {d.status} · {d.id}</option>
              ) : <option value="">No deployment records</option>}
            </select>
          </label>}
          {detail?.app && <Link to={catalogAppHref(detail.app)}>Inspect {detail.app.name} →</Link>}
          <button className="hud-btn" onClick={state.refresh} disabled={state.loading}>Refresh</button>
        </div>
      </header>
      {state.loading && <p role="status">Loading provider flow…</p>}
      {state.error && <p className="workspace-error" role="alert">{state.error}</p>}
      {detail && <>
        <SourceNotices sources={detail.sources} />
        {selected && !deployment ? (
          <p className="workspace-error" role="status">The requested deployment is not in the available records. Choose a recorded deployment above; another deployment’s source will not be substituted.</p>
        ) : (
          <ProviderFlow key={catalogId} maps={maps} pipeline={detail.pipeline} deployment={deployment} deployments={deployments}
            productionId={production?.id} framework={detail.app?.framework} onSelect={selectDeployment} />
        )}
        <IntegrationAccess inventory={detail.integrations} />
        <section className="panel">
          <h2>Services sharing this deployment flow</h2>
          <p className="workspace-note">Production and latest preview records are grouped below. Vercel deploys these services together.</p>
          {detail.services?.length ? <ServiceGroups services={detail.services} /> : <p>No service records available.</p>}
        </section>
      </>}
    </div>
  );
}
