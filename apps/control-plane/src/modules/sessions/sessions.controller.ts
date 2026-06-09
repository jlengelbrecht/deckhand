import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type SessionSpawnRequest,
  sessionSpawnRequestSchema,
  type SessionSummary,
} from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { RequireScopes } from '../../common/scopes.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { SessionsService } from './sessions.service.js';

/**
 * Session control surface (FR-5/FR-6; Story 2.2/2.3). Mounted at
 * `/api/v1/sessions`, dual-auth (operator session or scoped token). Spawn +
 * terminate need `sessions:write`; list + get need `sessions:read`; an operator
 * session holds full authority. Refusals (unknown/unbound host+project,
 * unreachable host, missing Safety Envelope, per-project cap, already-finished
 * session) are RFC 9457 from the service.
 */
@Controller({ path: 'sessions', version: '1' })
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  @Post()
  @RequireScopes('sessions:write')
  @HttpCode(201)
  async spawn(
    @Body(new ZodValidationPipe(sessionSpawnRequestSchema)) body: SessionSpawnRequest,
    @CurrentPrincipal() principal: Principal,
  ): Promise<SessionSummary> {
    return this.sessions.spawn(principal.operatorId, body);
  }

  @Get()
  @RequireScopes('sessions:read')
  async list(@CurrentPrincipal() principal: Principal): Promise<SessionSummary[]> {
    return this.sessions.list(principal.operatorId);
  }

  @Get(':sessionId')
  @RequireScopes('sessions:read')
  async get(
    @Param('sessionId') sessionId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<SessionSummary> {
    return this.sessions.get(principal.operatorId, sessionId);
  }

  @Delete(':sessionId')
  @RequireScopes('sessions:write')
  @HttpCode(204)
  async terminate(
    @Param('sessionId') sessionId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    await this.sessions.terminate(principal.operatorId, sessionId);
  }
}
