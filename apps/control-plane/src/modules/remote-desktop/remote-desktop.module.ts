import { Module } from '@nestjs/common';
import { AuditModule } from '../../common/audit.module.js';
import { AgentsModule } from '../agents/agents.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { HostsModule } from '../hosts/hosts.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { AgentDesktopGateway } from './agent-desktop.gateway.js';
import { BrowserDesktopGateway } from './browser-desktop.gateway.js';
import { DesktopRelayService } from './desktop-relay.service.js';

/**
 * Remote-desktop feature module (FR-8, AR-12; Story 2.6). Mounts the two
 * raw-WebSocket surfaces of the agent-brokered noVNC relay — the operator's
 * browser socket (`/api/v1/remote-desktop`) and the Agent's dial-back
 * (`/api/v1/agents/remote-desktop`) — and the relay that pumps RFB bytes between
 * them. It spawns no process and runs no command (AC6 trust edge); all VNC I/O
 * happens on the Agent.
 *
 * Dependencies are one-directional (remote-desktop → {auth, agents, hosts,
 * sessions, audit}; nothing imports remote-desktop): AuthModule for the WS
 * handshake auth, AgentsModule for AgentConnectionRegistry (signal the Agent),
 * HostsModule for the AC3 capability check, SessionsModule for operator-scoped
 * session ownership, AuditModule for the append-only attach audit.
 */
@Module({
  imports: [AuthModule, AgentsModule, HostsModule, SessionsModule, AuditModule],
  providers: [DesktopRelayService, BrowserDesktopGateway, AgentDesktopGateway],
})
export class RemoteDesktopModule {}
