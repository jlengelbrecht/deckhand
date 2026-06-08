import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { type Health, healthSchema, type ProblemDetails } from '@deckhand/contracts';
import { Public } from './common/public.decorator.js';
import { DatabaseHealthService } from './health/db.health.js';

@Controller()
export class AppController {
  private readonly startedAt = Date.now();

  constructor(private readonly dbHealth: DatabaseHealthService) {}

  // Readiness probe (FR-1): 200 + Health when the database is reachable; 503 +
  // RFC 9457 problem-details otherwise. The 503 lets a `curl -f` compose
  // healthcheck mark the container unhealthy and gate `depends_on` correctly.
  // No internals/connection strings are leaked (NFR-1). Public — the probe must
  // be reachable without a credential (the docker healthcheck has none).
  @Public()
  @Get('health')
  async getHealth(): Promise<Health> {
    if (!(await this.dbHealth.isReady())) {
      const problem: ProblemDetails = {
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        detail: 'Database is not reachable.',
      };
      throw new ServiceUnavailableException(problem);
    }
    return healthSchema.parse({
      status: 'ok',
      version: process.env.npm_package_version ?? '0.0.0',
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
    });
  }
}
