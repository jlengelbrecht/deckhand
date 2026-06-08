import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { RealtimeGateway } from './realtime.gateway.js';

/**
 * The realtime WS surface (AR-16). Imports AuthModule for the shared
 * SessionService + ApiTokenService so the gateway authenticates the handshake
 * with the same identities as the REST surface (FR-9, single ingress).
 */
@Module({
  imports: [AuthModule],
  providers: [RealtimeGateway],
  // Exported so owning modules (e.g. AgentsModule, Story 2.1) can broadcast their
  // domain events to connected browser clients.
  exports: [RealtimeGateway],
})
export class RealtimeModule {}
