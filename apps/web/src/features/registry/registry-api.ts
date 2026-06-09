import type {
  HostCreateRequest,
  HostSummary,
  ProjectCreateRequest,
  ProjectSummary,
} from '@deckhand/contracts';
import { api } from '@/lib/api/client';

// Host & project registry over the generated Secure API client (AC4): types come
// from the OpenAPI contract, transport is openapi-fetch.

interface ProblemLike {
  detail?: string;
  title?: string;
}

/** Unwrap an openapi-fetch result → data, or throw the RFC 9457 detail/title (AC3). */
async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok || error !== undefined) {
    const problem = error as ProblemLike | undefined;
    throw new Error(problem?.detail ?? problem?.title ?? response.statusText);
  }
  return data as T;
}

export const getHosts = (): Promise<HostSummary[]> =>
  unwrap<HostSummary[]>(api.GET('/api/v1/hosts'));

/** A single host — carries `remoteDesktopType`, which gates the desktop pane (Story 2.6). */
export const getHost = (hostId: string): Promise<HostSummary> =>
  unwrap<HostSummary>(api.GET('/api/v1/hosts/{hostId}', { params: { path: { hostId } } }));

export const createHost = (body: HostCreateRequest): Promise<HostSummary> =>
  unwrap<HostSummary>(api.POST('/api/v1/hosts', { body }));

export const deleteHost = (hostId: string): Promise<void> =>
  unwrap(api.DELETE('/api/v1/hosts/{hostId}', { params: { path: { hostId } } }));

export const getProjects = (): Promise<ProjectSummary[]> =>
  unwrap<ProjectSummary[]>(api.GET('/api/v1/projects'));

export const createProject = (body: ProjectCreateRequest): Promise<ProjectSummary> =>
  unwrap<ProjectSummary>(api.POST('/api/v1/projects', { body }));

export const deleteProject = (projectId: string): Promise<void> =>
  unwrap(api.DELETE('/api/v1/projects/{projectId}', { params: { path: { projectId } } }));
