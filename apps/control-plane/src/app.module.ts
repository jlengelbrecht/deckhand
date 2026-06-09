import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller.js';
import { AuthGuard } from './common/auth.guard.js';
import { ScopedTokenGuard } from './common/scoped-token.guard.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { DatabaseHealthService } from './health/db.health.js';
import { AgentsModule } from './modules/agents/agents.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CoPilotModule } from './modules/co-pilot/co-pilot.module.js';
import { HostsModule } from './modules/hosts/hosts.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { RemoteDesktopModule } from './modules/remote-desktop/remote-desktop.module.js';
import { SessionsModule } from './modules/sessions/sessions.module.js';
import { TerminalModule } from './modules/terminal/terminal.module.js';

/**
 * Root module. Built dynamically from the validated {@link Env} so config + the
 * shared Prisma client are available DI-wide. Two global guards run in order:
 * {@link AuthGuard} authenticates every request (session or scoped token) unless
 * `@Public()`, then {@link ScopedTokenGuard} enforces `@RequireScopes()` /
 * `@OperatorOnly()` — enforced by construction, even behind the tunnel.
 */
@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(env),
        DbModule,
        AuthModule,
        HostsModule,
        ProjectsModule,
        RealtimeModule,
        AgentsModule,
        SessionsModule,
        TerminalModule,
        RemoteDesktopModule,
        CoPilotModule,
      ],
      controllers: [AppController],
      providers: [
        DatabaseHealthService,
        // Order matters: authenticate (attach principal) before authorizing.
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: ScopedTokenGuard },
      ],
    };
  }
}
