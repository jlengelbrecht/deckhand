import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { SafetyModule } from '../safety/safety.module.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

/**
 * Session control feature module (FR-5; Story 2.2). Self-contained per the
 * enforcement rule — it consumes only exported services: RegistryService (resolve
 * host+project), AgentConnectionRegistry (command the live Agent), SafetyService
 * (unattended spawn precondition, AR-16), AuditService (spawn trail). PrismaService
 * + the validated ENV are global. Stands up `POST /api/v1/sessions`.
 */
@Module({
  imports: [ProjectsModule, AgentsModule, SafetyModule, AuditModule],
  controllers: [SessionsController],
  providers: [SessionsService],
})
export class SessionsModule {}
