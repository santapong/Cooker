import { createContext, useContext } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../auth/OIDCProvider';
import { sameSync } from './projectMap';

// Keep just the last visited directory in the signed-in shell. History gets
// an opaque marker, never project names, search terms or inventory records.
export interface DirectoryVisit {
  key: string;
  owner: string;
  revision: string;
  accountId: string;
  projectId: string;
  connectionFilter: string;
  projectFilter: string;
  env: string;
  group: string;
  search: string;
}

export const DirectoryContext = createContext<{
  visit?: DirectoryVisit;
  remember: (visit: DirectoryVisit) => void;
} | null>(null);

export function useDirectoryVisit(revision?: string) {
  const { user } = useAuth();
  const { state } = useLocation();
  const visit = useContext(DirectoryContext)?.visit;
  return user?.roles.includes('admin') && visit && visit.owner === user.sub &&
    visit.key === state?.directoryKey && sameSync(visit.revision, revision) ? visit : undefined;
}
