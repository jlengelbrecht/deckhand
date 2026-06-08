import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  approvalStatusSchema,
  type ResolveApprovalRequest,
  resolveApprovalRequestSchema,
  type SessionApprovalSummary,
} from '@deckhand/contracts';
import { CurrentPrincipal, type Principal } from '../../common/principal.js';
import { RequireScopes } from '../../common/scopes.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ApprovalsService } from './approvals.service.js';

/**
 * Co-pilot hook-gate approval surface (FR-13 / AR-17; Story 2.5). Nested under
 * `/api/v1/sessions/:sessionId/approvals`, dual-auth. Listing needs
 * `sessions:read`; resolving an approve/deny needs `sessions:approve` (distinct
 * least-privilege scope). Ownership + 404/409 refusals come from the service as
 * RFC 9457. The inline prompt that drives these calls lives in the terminal
 * (UX-DR6); the result reconciles via the `session.approval.*` WS events.
 */
@Controller({ path: 'sessions', version: '1' })
export class CoPilotController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get(':sessionId/approvals')
  @RequireScopes('sessions:read')
  async list(
    @Param('sessionId') sessionId: string,
    @Query('status') status: string | undefined,
    @CurrentPrincipal() principal: Principal,
  ): Promise<SessionApprovalSummary[]> {
    const parsed = approvalStatusSchema.safeParse(status);
    return this.approvals.listApprovals(principal.operatorId, sessionId, parsed.success ? parsed.data : undefined);
  }

  @Post(':sessionId/approvals/:approvalId')
  @RequireScopes('sessions:approve')
  async resolve(
    @Param('sessionId') sessionId: string,
    @Param('approvalId') approvalId: string,
    @Body(new ZodValidationPipe(resolveApprovalRequestSchema)) body: ResolveApprovalRequest,
    @CurrentPrincipal() principal: Principal,
  ): Promise<SessionApprovalSummary> {
    return this.approvals.resolve(principal.operatorId, sessionId, approvalId, body.decision, body.scope);
  }
}
