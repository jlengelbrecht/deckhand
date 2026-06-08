import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { SafetyModule } from '../safety/safety.module.js';
import { SESSION_RECONCILER } from '../agents/session-reconciler.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

/**
 * Session control feature module (FR-5/FR-6; Story 2.2/2.3). Self-contained per
 * the enforcement rule — it consumes only exported services: RegistryService
 * (resolve host+project), AgentConnectionRegistry (command the live Agent),
 * SafetyService (unattended spawn precondition, AR-16), AuditService (audit
 * trail), RealtimeGateway (live `session.status.changed` events). PrismaService +
 * the validated ENV are global. Stands up the `/api/v1/sessions` surface.
 *
 * It also binds SessionsService to the {@link SESSION_RECONCILER} token so the
 * agents' health lifecycle (AgentGateway) can drive reconcile-of-exited-sessions
 * WITHOUT AgentsModule importing SessionsModule (sessions depends on agents, not
 * the reverse — the token keeps the dependency one-directional).
 */
@Module({
  imports: [ProjectsModule, AgentsModule, SafetyModule, AuditModule, RealtimeModule],
  controllers: [SessionsController],
  providers: [SessionsService, { provide: SESSION_RECONCILER, useExisting: SessionsService }],
  // Exported so TerminalModule (Story 2.4) can resolve operator-scoped session
  // ownership before opening a terminal stream.
  exports: [SessionsService],
})
export class SessionsModule {}
