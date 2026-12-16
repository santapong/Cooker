import { useRef } from 'react';
import { get, getOptional } from '../../api/client';
import { useAuth } from '../../auth/OIDCProvider';
import { useCatalog } from '../../hooks/useCatalog';
import { timeAgo } from '../../utils/time';
import { CloudIcon, DatabaseIcon, RegistryIcon } from '../icons';

type StorageReport = {
  storage:
    | { engine: 'postgresql'; database: string; version: string; appliedMigrations: number; pageChecksums: boolean; transport: 'unix_socket' | 'tcp' }
    | { engine: 'memory' };
  cookerVersion: string;
  checkedAt: string;
};

const endpoint = '/admin/system/storage';

type Props = { syncedAt?: string; count: number };

export default function CookerStorage(props: Props) {
  const { user } = useAuth();
  if (!user?.roles.includes('admin')) return null;
  return <StoragePath key={user.sub} {...props} />;
}

function StoragePath({ syncedAt, count }: Props) {
  // Opening a read-only graph must not prompt for MFA. A user-initiated
  // retry can request the usual step-up if the server requires it.
  const requested = useRef(false);
  const state = useCatalog(() => (requested.current ? get : getOptional)<StorageReport>(endpoint), endpoint);
  const retry = () => {
    requested.current = true;
    state.refresh();
  };
  const data = state.data;
  const db = data?.storage;
  const postgres = db?.engine === 'postgresql';
  return (
    <section className="inventory-map" aria-label="Cooker storage">
      <details open={!postgres}>
        <summary>
          <span><DatabaseIcon /> Cooker storage</span>
          {postgres && <strong>PostgreSQL {db.version}</strong>}
          {data && <span>Checked <time dateTime={data.checkedAt} title={data.checkedAt}>{new Date(data.checkedAt).toLocaleString()}</time></span>}
        </summary>
        <ol className="inventory-path" aria-label="How Cooker stores deployment records">
          <li>
            <CloudIcon />
            <div>
              <strong>Vercel inventory</strong>
              <span>{count} {count === 1 ? 'record' : 'records'}{syncedAt && <> · synced <time dateTime={syncedAt} title={syncedAt}>{timeAgo(syncedAt)}</time></>}</span>
            </div>
          </li>
          <li>
            <RegistryIcon />
            <div><strong>Cooker API</strong><span>{data?.cookerVersion || 'Catalog service'}</span></div>
          </li>
          <li>
            <DatabaseIcon />
            {postgres ? <div>
              <strong>Record database</strong>
              <code>{db.database}</code>
            </div> : db?.engine === 'memory' ? <div>
              <strong>In memory</strong><span>Cleared on restart</span>
            </div> : <div>
              <strong>{state.loading ? 'Checking storage…' : 'Storage unavailable'}</strong>
              {!state.loading && <button type="button" className="hud-btn" onClick={retry}>Retry storage check</button>}
            </div>}
          </li>
        </ol>
        {postgres && <div className="inventory-checks">
          <span className="inventory-connected">Connected</span>
          {db.transport === 'unix_socket' && <span>Unix socket</span>}
          {db.transport === 'tcp' && <span>TCP</span>}
          {Number.isInteger(db.appliedMigrations) && <span>{db.appliedMigrations} migrations applied</span>}
          {typeof db.pageChecksums === 'boolean' && <span>Page checksums {db.pageChecksums ? 'on' : 'off'}</span>}
        </div>}
        <p className="workspace-note">Cooker stores deployment history here. Use Connections to inspect storage attached to the app itself.</p>
      </details>
    </section>
  );
}
