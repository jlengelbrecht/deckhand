import { Body, Controller, HttpCode, Post } from '@nestjs/common';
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
 * Session control surface (FR-5; Story 2.2). Mounted at `/api/v1/sessions`,
 * dual-auth (operator session or scoped token). Spawn needs `sessions:write`; an
 * operator session holds full authority. Refusals (unknown/unbound host+project,
 * unreachable host, missing Safety Envelope, per-project cap) are RFC 9457 from the
 * service. List/attach/terminate land in Story 2.3.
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
}
