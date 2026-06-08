import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { AgentTerminalGateway } from './agent-terminal.gateway.js';
import { BrowserTerminalGateway } from './browser-terminal.gateway.js';
import { TerminalRelayService } from './terminal-relay.service.js';

/**
 * Web-terminal feature module (FR-7; Story 2.4). Mounts the two raw-WebSocket
 * surfaces of the agent-brokered terminal relay — the operator's browser socket
 * (`/api/v1/terminal`) and the Agent's dial-back (`/api/v1/agents/terminal`) —
 * and the relay that pumps bytes between them.
 *
 * Dependencies are one-directional (terminal → {auth, agents, sessions, audit};
 * none import terminal): AuthModule for the shared SessionService + ApiTokenService
 * (WS handshake auth), AgentsModule for AgentConnectionRegistry (signal the Agent
 * to open the stream), SessionsModule for SessionsService (operator-scoped session
 * ownership), AuditModule for the append-only attach audit.
 */
@Module({
  imports: [AuthModule, AgentsModule, SessionsModule, AuditModule],
  providers: [TerminalRelayService, BrowserTerminalGateway, AgentTerminalGateway],
})
export class TerminalModule {}
