import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';

// Thin database readiness probe (FR-1). Answers a cheap `SELECT 1` over the
// shared Prisma client so /health reports true readiness — not just liveness —
// and the compose healthcheck can gate `depends_on`. Connects with the
// least-privilege runtime role; no schema/business queries belong here.
// A reachable-but-unresponsive database must not hang the readiness probe — cap
// the ping so /health returns a fast 503 instead of blocking the event loop.
const PING_TIMEOUT_MS = 3000;

@Injectable()
export class DatabaseHealthService {
  private readonly logger = new Logger(DatabaseHealthService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Returns true when the database answers a trivial query, false otherwise. */
  async isReady(): Promise<boolean> {
    try {
      await Promise.race([
        this.prisma.client.$queryRaw`SELECT 1`,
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
}
