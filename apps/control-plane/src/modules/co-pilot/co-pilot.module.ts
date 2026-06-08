import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { ApprovalAwaitCoordinator } from './approval-await.coordinator.js';
import { ApprovalsService } from './approvals.service.js';
import { CoPilotController } from './co-pilot.controller.js';

/**
 * Co-pilot hook-gating feature module (FR-13 / AR-17; Story 2.5) — the
 * architecture-designated FR-13 backend home. Self-contained per the enforcement
 * rule: it consumes only exported services — AgentConnectionRegistry (the typed
 * MCP `awaitApproval`/`resolveApproval` edge), SessionsService (ownership +
 * blocked-status mutation), RealtimeGateway (live `session.approval.*` events),
 * AuditService (the append-only decision record). PrismaService + ENV are global.
 * Stands up the `/api/v1/sessions/:id/approvals` surface and the per-host
 * await-loop coordinator. Dependency direction is one-way (co-pilot → agents/
 * sessions/realtime/audit); nothing imports co-pilot. It spawns NO process and
 * runs NO command — it only brokers typed MCP calls + REST + WS (AC5 trust edge).
 */
@Module({
  imports: [AgentsModule, SessionsModule, RealtimeModule, AuditModule],
  controllers: [CoPilotController],
  providers: [ApprovalsService, ApprovalAwaitCoordinator],
})
export class CoPilotModule {}
