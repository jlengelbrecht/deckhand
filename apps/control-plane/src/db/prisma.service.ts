import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from '@deckhand/db';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/**
 * The single shared Prisma client for the Control Plane (AR-2). Wraps the
 * Prisma 7 node-postgres adapter client and connects with the validated
 * `DATABASE_URL` (the least-privilege `deckhand_app` role at runtime). All
 * persistence flows through this one client/pool — no module constructs its own.
 */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;

  constructor(@Inject(ENV) env: Env) {
    this.client = createPrismaClient(env.databaseUrl);
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
