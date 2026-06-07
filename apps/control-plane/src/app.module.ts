import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller.js';
import { AuthGuard } from './common/auth.guard.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { DatabaseHealthService } from './health/db.health.js';
import { AuthModule } from './modules/auth/auth.module.js';

/**
 * Root module. Built dynamically from the validated {@link Env} so config + the
 * shared Prisma client are available DI-wide. The global app-level auth guard
 * (FR-2) is registered here so every route is denied unless authenticated,
 * except the `@Public()` allow-list — enforced by construction, even behind the
 * tunnel.
 */
@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [ConfigModule.forRoot(env), DbModule, AuthModule],
      controllers: [AppController],
      providers: [DatabaseHealthService, { provide: APP_GUARD, useClass: AuthGuard }],
    };
  }
}
