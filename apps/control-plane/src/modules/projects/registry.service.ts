import { Injectable, NotFoundException } from '@nestjs/common';
import type { HostSummary, ProjectSummary } from '@deckhand/contracts';
import { HostsService } from '../hosts/hosts.service.js';
import { ProjectsService } from './projects.service.js';
import { problem } from '../../common/problem.js';

/**
 * The single resolution point for "every session/gate/git/board action must
 * resolve to a registered host + project, or be refused" (FR-3, AC3). Today the
 * registry's own endpoints are the only callers; from Epic 2 onward the session,
 * gate, git, and board surfaces call {@link resolve} before acting. An unknown
 * host or project — or a host + project that exist but are not bound to each
 * other — throws an RFC 9457 404: the action is refused with a clear reason,
 * never silently queued.
 */
@Injectable()
export class RegistryService {
  constructor(
    private readonly hosts: HostsService,
    private readonly projects: ProjectsService,
  ) {}

  /**
   * Resolve a host + project for the operator, or throw RFC 9457 if either is
   * unknown or the project is not bound to that host. Two individually-valid ids
   * that are not bound to each other are NOT a valid resolution — an action runs
   * a project on a host it is bound to (the `ProjectHost` join, AC2), so a
   * mismatched pair is refused, never resolved.
   */
  async resolve(
    operatorId: string,
    hostId: string,
    projectId: string,
  ): Promise<{ host: HostSummary; project: ProjectSummary }> {
    const [host, project] = await Promise.all([
      this.hosts.get(operatorId, hostId),
      this.projects.get(operatorId, projectId),
    ]);
    if (!project.hostIds.includes(hostId)) {
      throw new NotFoundException(
        problem(404, 'Not Found', 'Project is not bound to that host.'),
      );
    }
    return { host, project };
  }
}
