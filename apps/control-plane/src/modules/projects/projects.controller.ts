import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type ProjectCreateRequest,
  projectCreateRequestSchema,
  type ProjectSummary,
} from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { RequireScopes } from '../../common/scopes.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ProjectsService } from './projects.service.js';

/**
 * Project registry surface (FR-3; Story 1.6). Mounted at `/api/v1/projects`,
 * dual-auth. Reads need `projects:read`, mutations need `projects:write`; an
 * operator session holds full authority. Binding to an unknown host, or
 * operating on an unknown project, is refused with RFC 9457 by the service (AC3).
 */
@Controller({ path: 'projects', version: '1' })
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Post()
  @RequireScopes('projects:write')
  async create(
    @Body(new ZodValidationPipe(projectCreateRequestSchema)) body: ProjectCreateRequest,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ProjectSummary> {
    return this.projects.create(principal.operatorId, body);
  }

  @Get()
  @RequireScopes('projects:read')
  async list(@CurrentPrincipal() principal: Principal): Promise<ProjectSummary[]> {
    return this.projects.list(principal.operatorId);
  }

  @Get(':projectId')
  @RequireScopes('projects:read')
  async get(
    @Param('projectId') projectId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ProjectSummary> {
    return this.projects.get(principal.operatorId, projectId);
  }

  @Delete(':projectId')
  @RequireScopes('projects:write')
  @HttpCode(204)
  async remove(
    @Param('projectId') projectId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    await this.projects.remove(principal.operatorId, projectId);
  }
}
