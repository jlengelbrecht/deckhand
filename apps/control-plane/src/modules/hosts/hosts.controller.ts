import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type HostCreateRequest,
  hostCreateRequestSchema,
  type HostSummary,
} from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { RequireScopes } from '../../common/scopes.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { HostsService } from './hosts.service.js';

/**
 * Host registry surface (FR-3; Story 1.6). Mounted at `/api/v1/hosts`, dual-auth
 * (operator session or scoped token). Reads need `hosts:read`, mutations need
 * `hosts:write`; an operator session holds full authority. Unknown ids are
 * refused with RFC 9457 by the service (AC3).
 */
@Controller({ path: 'hosts', version: '1' })
export class HostsController {
  constructor(private readonly hosts: HostsService) {}

  @Post()
  @RequireScopes('hosts:write')
  async create(
    @Body(new ZodValidationPipe(hostCreateRequestSchema)) body: HostCreateRequest,
    @CurrentPrincipal() principal: Principal,
  ): Promise<HostSummary> {
    return this.hosts.create(principal.operatorId, body);
  }

  @Get()
  @RequireScopes('hosts:read')
  async list(@CurrentPrincipal() principal: Principal): Promise<HostSummary[]> {
    return this.hosts.list(principal.operatorId);
  }

  @Get(':hostId')
  @RequireScopes('hosts:read')
  async get(
    @Param('hostId') hostId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<HostSummary> {
    return this.hosts.get(principal.operatorId, hostId);
  }

  @Delete(':hostId')
  @RequireScopes('hosts:write')
  @HttpCode(204)
  async remove(
    @Param('hostId') hostId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    await this.hosts.remove(principal.operatorId, hostId);
  }
}
