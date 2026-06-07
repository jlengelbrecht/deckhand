import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from '@deckhand/db';

// Thin database readiness probe (FR-1). Owns a single Prisma client (backed by
// the node-postgres driver adapter) and answers a cheap `SELECT 1` so the
// /health endpoint can report true readiness — not just liveness — and the
// compose healthcheck can gate `depends_on`. Connects with the least-privilege
// runtime role at runtime; no schema/business queries belong here.
// A reachable-but-unresponsive database must not hang the readiness probe — cap
// the ping so /health returns a fast 503 instead of blocking the event loop.
const PING_TIMEOUT_MS = 3000;

@Injectable()
export class DatabaseHealthService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseHealthService.name);
  private readonly prisma: PrismaClient = createPrismaClient();

  /** Returns true when the database answers a trivial query, false otherwise. */
  async isReady(): Promise<boolean> {
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('readiness ping timed out')), PING_TIMEOUT_MS),
        ),
      ]);
      return true;
    } catch (error) {
      this.logger.warn(`Database readiness check failed: ${(error as Error).message}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma.$disconnect();
  }
}
