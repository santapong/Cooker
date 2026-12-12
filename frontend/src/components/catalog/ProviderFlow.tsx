import { useId, useState } from 'react';
import type { CatalogDeployment, CatalogPipeline } from '../../types/catalog';
import { deploymentLabel } from '../../utils/catalog';
import { timeAgo } from '../../utils/time';
import { vercelDeploymentStatus } from '../../utils/vercel';
import { AppsIcon, CloudIcon, PipelinesIcon } from '../icons';
import Badge from '../ui/Badge';
import { DeploymentLinks, DeploymentMetadata } from './CatalogShared';
import './provider-flow.css';

type Props = {
  pipeline: CatalogPipeline;
  deployment?: CatalogDeployment;
  deployments: CatalogDeployment[];
  productionId?: string;
  onSelect: (deploymentId: string) => void;
};

// Include the selected revision even when it predates both branch heads.
// A deployment targeting Production is not proof of the active alias binding.
function branchesFor({ deployment, deployments, productionId }: Props) {
  const preview = deployments.find(d => d.environment === 'preview');
  const production = deployments.find(d => d.id === productionId)
    ?? deployments.find(d => d.environment === 'production');
  const branches = [preview, production].filter((d): d is CatalogDeployment => !!d);
  if (deployment && !branches.some(d => d.id === deployment.id)) branches.push(deployment);
  return branches;
}

function ProjectGraph(props: Props) {
  const { pipeline, deployment, onSelect } = props;
  const branches = branchesFor(props);
  const id = useId();
  return (
    <ol className="catalog-flow-nodes project-dag" aria-label="Vercel project deployment graph">
      <li className="project-dag-root" style={{ gridRowEnd: `span ${branches.length}` }}>
        <div className="project-dag-card">
          <span className="project-dag-caption"><AppsIcon /> Project</span>
          <strong>{pipeline.appName || pipeline.name}</strong>
          <span className="project-dag-note">Vercel</span>
        </div>
      </li>
      {branches.map((item, index) => {
        const active = item.id === deployment?.id;
        const status = vercelDeploymentStatus(item.status);
        const targetId = `${id}-target-${index}`;
        return (
          <li key={item.id} className={`project-dag-branch${active ? ' is-selected' : ''}`}>
            <button type="button" className="project-dag-card project-dag-release"
              aria-pressed={active} aria-describedby={targetId}
              onClick={() => { if (!active) onSelect(item.id); }}>
              <span className="project-dag-caption"><PipelinesIcon /> Deployment</span>
              <code>{item.id}</code>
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
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default function ProviderFlow(props: Props) {
  const { pipeline, deployment } = props;
  const [view, setView] = useState<'flow' | 'list'>('flow');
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
      {hasGit && <code>{[deployment?.gitBranch, deployment?.gitCommitSHA?.slice(0, 12)].filter(Boolean).join(' · ')}</code>}
    </>
  );

  return (
    <section className="panel catalog-flow-panel provider-flow" aria-labelledby={id + '-title'}>
      <div className="workspace-section-head">
        <h2 id={id + '-title'}>{pipeline.provider} deployment flow</h2>
        <span className="badge">Read-only</span>
      </div>
      {!deployment ? <p>No deployment records are available for this project.</p> : <>
        <div className="provider-flow-bar">
          <p className="workspace-note">Select a deployment to inspect its source and target.</p>
          <div className="catalog-flow-tabs" role="group" aria-label="Flow display">
            <button className="hud-btn" aria-pressed={view === 'flow'} onClick={() => setView('flow')}>Flow</button>
            <button className="hud-btn" aria-pressed={view === 'list'} onClick={() => setView('list')}>Step list</button>
          </div>
        </div>
        {view === 'flow' ? <ProjectGraph {...props} /> : (
          <ol className="provider-step-list">
            <li><strong>Source</strong>{sourceDetails}</li>
            <li><strong>Vercel deployment</strong>{deploymentLabel(deployment.status)} <code>{deployment.id}</code></li>
            <li><strong>Destination</strong>{deployment.environment || 'Environment unclassified'}</li>
          </ol>
        )}
        <div className="provider-selection" aria-live="polite">
          {view === 'flow' && <div className="provider-source"><strong>Selected source</strong>{sourceDetails}</div>}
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
