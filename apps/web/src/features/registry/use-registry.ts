import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HostCreateRequest,
  HostSummary,
  ProjectCreateRequest,
  ProjectSummary,
} from '@deckhand/contracts';
import {
  createHost,
  createProject,
  deleteHost,
  deleteProject,
  getHosts,
  getProjects,
} from './registry-api';

export const HOSTS_QUERY_KEY = ['registry', 'hosts'] as const;
export const PROJECTS_QUERY_KEY = ['registry', 'projects'] as const;

/** Read the registered hosts via TanStack Query (AR-13). */
export function useHosts(): { hosts: HostSummary[]; loading: boolean } {
  const query = useQuery({ queryKey: HOSTS_QUERY_KEY, queryFn: getHosts, staleTime: 30_000 });
  return { hosts: query.data ?? [], loading: query.isPending };
}

/** Read the registered projects via TanStack Query (AR-13). */
export function useProjects(): { projects: ProjectSummary[]; loading: boolean } {
  const query = useQuery({ queryKey: PROJECTS_QUERY_KEY, queryFn: getProjects, staleTime: 30_000 });
  return { projects: query.data ?? [], loading: query.isPending };
}

/** Register a host; invalidates the hosts list on success. */
export function useCreateHost(): {
  register: (body: HostCreateRequest) => Promise<HostSummary>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: createHost,
    onSuccess: () => qc.invalidateQueries({ queryKey: HOSTS_QUERY_KEY }),
  });
  return {
    register: (body) => m.mutateAsync(body),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}

/** Bind a project; invalidates the projects list on success. */
export function useCreateProject(): {
  bind: (body: ProjectCreateRequest) => Promise<ProjectSummary>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: createProject,
    onSuccess: () => qc.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY }),
  });
  return {
    bind: (body) => m.mutateAsync(body),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}

/** Deregister a host; invalidates the hosts list on success. */
export function useDeleteHost(): {
  remove: (hostId: string) => Promise<void>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: deleteHost,
    onSuccess: () => qc.invalidateQueries({ queryKey: HOSTS_QUERY_KEY }),
  });
  return {
    remove: (hostId) => m.mutateAsync(hostId),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}

/** Delete a project; invalidates the projects list on success. */
export function useDeleteProject(): {
  remove: (projectId: string) => Promise<void>;
  pending: boolean;
  error: string | null;
} {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: deleteProject,
    onSuccess: () => qc.invalidateQueries({ queryKey: PROJECTS_QUERY_KEY }),
  });
  return {
    remove: (projectId) => m.mutateAsync(projectId),
    pending: m.isPending,
    error: m.error ? (m.error as Error).message : null,
  };
}
