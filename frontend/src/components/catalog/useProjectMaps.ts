import { get, getOptional } from '../../api/client';
import { useAuth } from '../../auth/OIDCProvider';
import { useRef } from 'react';
import { useCatalog } from '../../hooks/useCatalog';
import { sameSync, type ProjectMaps } from './projectMap';

const endpoint = '/admin/integrations/vercel/dependencies';

// Keep the optional observation separate from the deployment list. A new
// user or sync cannot briefly see a previously selected person's resources.
export function useProjectMaps(revision: string | undefined, enabled = true) {
  const user = useAuth().user;
  const permitted = !!(enabled && user?.roles.includes('admin'));
  const request = useRef(false);
  const key = JSON.stringify([permitted, user?.sub, revision]);
  const state = useCatalog<ProjectMaps>(() => {
    if (!permitted) return Promise.resolve({ projects: [], refreshFailed: false });
    const read = request.current ? get : getOptional;
    request.current = false;
    return read<ProjectMaps>(endpoint);
  }, key);
  const data = permitted ? state.data : undefined;
  const outOfDate = !!data?.projects?.length && !sameSync(data.lastSuccessAt, revision);
  return {
    permitted, loading: permitted && state.loading,
    error: !!state.error, outOfDate, failed: !!data?.refreshFailed,
    projects: !outOfDate && Array.isArray(data?.projects) ? data.projects : [],
    retry: () => { request.current = true; state.refresh(); },
  };
}
