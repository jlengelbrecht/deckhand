import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { HostsModule } from '../hosts/hosts.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { AgentGateway } from './agent-gateway.js';
import { AgentsService } from './agents.service.js';

/**
 * Per-Host Agent connection feature module (FR-4, AR-7; Story 2.1). Self-contained
 * per the enforcement rule — it reaches no other module's internals, only their
 * exported services: HostsService (reachability write), ApiTokenService (upgrade
 * auth), AuditService (reject/accept trail), RealtimeGateway (live event). Stands
 * up the dedicated `/api/v1/agents/connect` WS surface.
 */
@Module({
  imports: [HostsModule, AuthModule, AuditModule, RealtimeModule],
  providers: [AgentGateway, AgentsService],
})
export class AgentsModule {}
